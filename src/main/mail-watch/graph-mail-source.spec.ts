import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SqliteDriver } from '../db/sqlite-driver';
import { useSqliteTemplate } from '../db/sqlite-template.test-helpers';
import { GraphClient } from '../graph/graph-client';
import type { MailWatchStore } from './mail-watch-store';
import { GraphMailSource } from './graph-mail-source';
import { MailSourceError } from './mail-source';
import { MailWatchRuntime } from './mail-watch-runtime';
import { addLiveSource, buildMailWatchTemplate, MINUTE, openStore, session, T0, waitRequest } from './mail-watch.test-helpers';

const BASE = 'https://graph.example.test/v1.0';
const template = useSqliteTemplate(buildMailWatchTemplate);
interface Reply { status?: number; body?: unknown; headers?: Record<string, string> }
interface Seen { account: string; url: URL; prefer: string }

function graphMessage(id: string, subject = 'Build web-4821 succeeded', extra: Record<string, unknown> = {}) {
  return {
    id, subject, receivedDateTime: new Date(T0 + 30_000).toISOString(), from: { emailAddress: { address: 'Builds@CI.example.test' } },
    toRecipients: [{ emailAddress: { address: 'me@example.test' } }], ccRecipients: [], internetMessageId: `<${id}@example.test>`,
    conversationId: `conversation-${id}`, isDraft: false, ...extra,
  };
}

describe('GraphMailSource with the runtime', () => {
  let db: SqliteDriver;
  let store: MailWatchStore;
  let requests: Seen[];
  let revoked: Set<string>;
  let answer: (seen: Seen) => Reply | Promise<Reply>;
  let runtime: MailWatchRuntime;
  let token: (account: string) => Promise<string>;

  const source = () => new GraphMailSource({
    client: (requestContext) => new GraphClient({
      baseUrl: BASE, requestContext, tokenProvider: { getAccessToken: (account) => token(account) },
      fetch: async (url, init) => {
        const headers = init?.headers as Record<string, string>;
        const seen = { account: headers['authorization'].slice('Bearer token-'.length), url: new URL(String(url)), prefer: headers['prefer'] };
        requests.push(seen);
        const { status = 200, body = {}, headers: extra = {} } = await answer(seen);
        return new Response(JSON.stringify(body), { status, headers: extra });
      },
    }),
    assertGranted: (scope) => { if (revoked.has(scope.accountKey)) throw new MailSourceError('permission-lost', 'not-allowed'); },
  });
  const deltaLink = (folder: string, state = 'later') => `${BASE}/me/mailFolders('${folder}')/messages/delta?$deltatoken=${state}`;
  const nextLink = (folder: string, page: number) => `${BASE}/me/mailFolders('${folder}')/messages/delta?$skiptoken=${page}`;
  const empty = (folder: string): Reply => ({ body: { value: [], '@odata.deltaLink': deltaLink(folder) } });
  const folderOf = (seen: Seen) => /mailFolders(?:\/|\(')([^/')]+)/.exec(seen.url.pathname)![1];
  const run = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  const matched = () => db.prepare(`SELECT w.owner_key, w.source_id FROM mail_deliveries d JOIN mail_watches w ON w.id = d.watch_id WHERE d.purpose = 'build'`)
    .all<{ owner_key: string; source_id: string }>();

  beforeEach(() => {
    vi.useFakeTimers({ now: T0 });
    db = template.open();
    store = openStore(db);
    requests = [];
    revoked = new Set();
    token = async (account) => `token-${account}`;
    answer = (seen) => empty(folderOf(seen));
    runtime = new MailWatchRuntime({ store, sources: { graph: source() }, isPaused: () => false, deliver: async () => null, random: () => 0.5 });
  });
  afterEach(async () => { await runtime.stop(); db.close(); vi.useRealTimers(); });

  it('asks only for headers, with lasting ids, and follows the saved place next time', async () => {
    addLiveSource(store);
    store.register(session(), waitRequest(store.listSources()[0].scopeRef), T0);
    runtime.start();
    await run(61_000);
    expect(requests).toHaveLength(2);
    const [first, second] = requests;
    expect(first.url.pathname).toBe('/v1.0/me/mailFolders/inbox-dingley/messages/delta');
    expect(first.url.searchParams.get('$select')).not.toMatch(/body/i);
    expect(first.url.searchParams.get('$filter')).toBe(`receivedDateTime ge ${new Date(T0 - 10 * MINUTE).toISOString()}`);
    expect(first.prefer).toContain('IdType="ImmutableId"');
    expect(second.url.href).toBe(new URL(deltaLink('inbox-dingley')).href);
    expect(second.prefer).toContain('IdType="ImmutableId"');
  });

  it('reads more than 100 messages over several pages, including an empty one, before saying it is covered', async () => {
    const scopeRef = addLiveSource(store);
    const wait = store.register(session(), waitRequest(scopeRef), T0);
    answer = (seen) => {
      const page = Number(seen.url.searchParams.get('$skiptoken') ?? 0);
      if (seen.url.searchParams.has('$deltatoken')) return empty('inbox-dingley');
      const rows = page === 1 ? [] : Array.from({ length: 50 }, (_, i) => graphMessage(`m-${page}-${i}`, page === 3 && i === 49 ? undefined : 'Newsletter'));
      return { body: { value: rows, ...(page < 3 ? { '@odata.nextLink': nextLink('inbox-dingley', page + 1) } : { '@odata.deltaLink': deltaLink('inbox-dingley') }) } };
    };
    runtime.start();
    await run(1_000);
    expect(requests).toHaveLength(4);
    expect(matched()).toEqual([{ owner_key: 'thread-1', source_id: scopeRef }]);
    expect(store.receipt(wait.watchId)).toMatchObject({ state: 'matched' });
  });

  it('treats read marks, moves away and deletions as something other than new mail', async () => {
    const page = await (async () => {
      const scopeRef = addLiveSource(store);
      store.register(session(), waitRequest(scopeRef), T0);
      answer = () => ({ body: { value: [{ id: 'read-only-change' }, { id: 'gone', '@removed': { reason: 'deleted' } }, graphMessage('new')], '@odata.deltaLink': deltaLink('inbox-dingley') } });
      const target = store.beginRead(scopeRef, T0)!;
      return source().readPage(target.scope, target.position, new AbortController().signal);
    })();
    expect(page.rows.map((row) => row.change)).toEqual(['changed', 'removed', 'arrival']);
    expect(page.rows[2]).toMatchObject({ from: 'builds@ci.example.test', receivedAt: T0 + 30_000 });
  });

  it('makes the same requests for twenty waits as for one', async () => {
    const scopeRef = addLiveSource(store);
    for (let i = 0; i < 20; i += 1) store.register(session(`thread-${i}`), waitRequest(scopeRef, { filters: { senders: ['builds@ci.example.test'], reference: `web-${i}00` } }), T0);
    runtime.start();
    await run(5 * MINUTE + 1_000);
    expect(requests).toHaveLength(6);
  });

  it('makes no request when nothing is waiting, and checks a short wait every five seconds for two minutes', async () => {
    const scopeRef = addLiveSource(store);
    runtime.start();
    await run(5 * MINUTE);
    expect(requests).toHaveLength(0);
    store.register(session(), waitRequest(scopeRef, { urgent: true, expiresAt: T0 + 60 * MINUTE }), T0 + 5 * MINUTE);
    runtime.wake();
    await run(2 * MINUTE);
    expect(requests.length).toBeGreaterThanOrEqual(24);
    expect(requests.length).toBeLessThanOrEqual(26);
    const fast = requests.length;
    await run(2 * MINUTE);
    expect(requests.length - fast).toBeLessThanOrEqual(3);
  });

  it('keeps two Inboxes apart, and one losing its permission leaves the other running', async () => {
    const a = addLiveSource(store, 'dingley');
    const b = addLiveSource(store, 'comtech');
    store.register(session('thread-a'), waitRequest(a), T0);
    store.register(session('thread-b'), waitRequest(b), T0);
    runtime.start();
    await run(1_000);
    revoked.add('account-dingley');
    answer = (seen) => ({ body: { value: [graphMessage('result')], '@odata.deltaLink': deltaLink(folderOf(seen)) } });
    await run(MINUTE);
    expect(matched()).toEqual([{ owner_key: 'thread-b', source_id: b }]);
    expect(requests.every((seen) => folderOf(seen) === `inbox-${seen.account.replace('account-', '')}`)).toBe(true);
    expect(store.getSource(a)).toMatchObject({ health: 'permission-lost', health_reason: 'not-allowed' });
    expect(store.getSource(b)).toMatchObject({ health: 'ok' });
    revoked.clear();
    await run(MINUTE);
    expect(matched()).toHaveLength(2);
  });

  it('waits as long as Microsoft asks, and never less because something else woke it', async () => {
    const scopeRef = addLiveSource(store);
    store.register(session(), waitRequest(scopeRef), T0);
    answer = () => ({ status: 429, headers: { 'retry-after': '1200' } });
    runtime.start();
    await run(1_000);
    expect(requests).toHaveLength(1);
    runtime.wake({ retryNow: true });
    await run(19 * MINUTE);
    expect(requests).toHaveLength(1);
    answer = (seen) => empty(folderOf(seen));
    await run(2 * MINUTE);
    expect(store.getSource(scopeRef)).toMatchObject({ health: 'ok', failures: 0 });
  });

  it('backs off a failing connection up to fifteen minutes and tries at once when the network returns', async () => {
    const scopeRef = addLiveSource(store);
    store.register(session(), waitRequest(scopeRef, { expiresAt: T0 + 24 * 60 * MINUTE }), T0);
    answer = () => ({ status: 500 });
    runtime.start();
    await run(2 * 60 * MINUTE);
    const [failures, next] = [store.getSource(scopeRef)!.failures, store.getSource(scopeRef)!.retry_at!];
    expect(failures).toBeLessThan(20);
    expect(next - Date.now()).toBeLessThanOrEqual(15 * MINUTE);
    answer = (seen) => empty(folderOf(seen));
    runtime.wake({ retryNow: true });
    await run(100);
    expect(store.getSource(scopeRef)).toMatchObject({ health: 'ok' });
  });

  it('starts again from the last complete check when Microsoft forgets the place, and asks about what it finds late', async () => {
    const scopeRef = addLiveSource(store);
    store.register(session(), waitRequest(scopeRef), T0);
    runtime.start();
    await run(90_000);
    let expired = true;
    answer = (seen) => {
      if (seen.url.searchParams.has('$deltatoken') && expired) { expired = false; return { status: 410, body: { error: { code: 'syncStateNotFound' } } }; }
      return { body: { value: [graphMessage('late')], '@odata.deltaLink': deltaLink('inbox-dingley') } };
    };
    await run(MINUTE);
    expect(requests.at(-1)!.url.searchParams.has('$filter') || requests.at(-2)!.url.searchParams.has('$filter')).toBe(true);
    expect(store.reviews()).toMatchObject([{ reason: 'found-after-reset', scopeRef }]);
    expect(store.getSource(scopeRef)).toMatchObject({ health: 'ok' });
  });

  it.each([
    ['another site', 'https://elsewhere.example.test/v1.0/me/mailFolders/inbox-dingley/messages/delta?$skiptoken=1'],
    ['another folder', `${BASE}/me/mailFolders/archive/messages/delta?$skiptoken=1`],
    ['another kind of request', `${BASE}/me/messages?$search=x`],
    ['a folder smuggled into the query', `${BASE}/me/messages?x=/mailFolders/inbox-dingley/messages/delta`],
  ])('refuses a continuation link to %s', async (_name, link) => {
    const scopeRef = addLiveSource(store);
    store.register(session(), waitRequest(scopeRef), T0);
    answer = () => ({ body: { value: [graphMessage('x')], '@odata.nextLink': link } });
    const target = store.beginRead(scopeRef, T0)!;
    await expect(source().readPage(target.scope, target.position, new AbortController().signal)).rejects.toMatchObject({ kind: 'position-lost' });
    await expect(source().readPage(target.scope, { link }, new AbortController().signal)).rejects.toMatchObject({ kind: 'position-lost' });
    expect(requests).toHaveLength(1);
  });

  it('sends nothing when watching stops while the sign-in is being renewed', async () => {
    const scopeRef = addLiveSource(store);
    store.register(session(), waitRequest(scopeRef), T0);
    let renewed!: (value: string) => void;
    token = () => new Promise((resolve) => { renewed = resolve; });
    runtime.start();
    await run(10);
    const stopped = runtime.stop();
    renewed('token-account-dingley');
    await stopped;
    expect(requests).toHaveLength(0);
    expect(store.getSource(scopeRef)).toMatchObject({ failures: 0, covered_through: null });
  });

  it('ignores an answer that arrives after the folder was switched off', async () => {
    const scopeRef = addLiveSource(store);
    store.register(session(), waitRequest(scopeRef), T0);
    let reply!: (value: Reply) => void;
    answer = () => new Promise<Reply>((resolve) => { reply = resolve; });
    runtime.start();
    await run(10);
    store.setMode(scopeRef, 'off', T0 + 10);
    reply({ body: { value: [graphMessage('late')], '@odata.deltaLink': deltaLink('inbox-dingley') } });
    await run(10);
    expect(matched()).toEqual([]);
  });

  it('starts a fresh list before Microsoft would begin leaving messages out', async () => {
    const scopeRef = addLiveSource(store);
    store.register(session(), waitRequest(scopeRef), T0);
    const { scope } = store.beginRead(scopeRef, T0)!;
    const link = deltaLink('inbox-dingley');
    const reader = source();
    const signal = new AbortController().signal;
    await expect(reader.readPage(scope, { link, rows: 3_999 }, signal)).resolves.toMatchObject({ next: { rows: 3_999 } });
    await expect(reader.readPage(scope, { link, rows: 4_000 }, signal)).resolves.toMatchObject({ next: { since: Date.now() - 10 * MINUTE } });
    await expect(reader.readPage(scope, { link, rows: 5_000 }, signal)).resolves.toMatchObject({ truncated: true });
  });

  it('checks once more at the deadline, so "nothing came" is only said when the folder was read', async () => {
    const scopeRef = addLiveSource(store);
    const quiet = store.register(session(), waitRequest(scopeRef, { expiresAt: T0 + 90_000 }), T0);
    runtime.start();
    await run(91_000);
    expect(store.receipt(quiet.watchId)).toMatchObject({ state: 'expired', end: 'no-match' });
    const blind = store.register(session(), waitRequest(scopeRef, { requestKey: 'second', expiresAt: T0 + 5 * MINUTE }), Date.now());
    answer = () => ({ status: 500 });
    await run(10 * MINUTE);
    expect(store.receipt(blind.watchId)).toMatchObject({ state: 'expired', end: 'incomplete-check' });
  });

  it('reads first after a sleep that ran past the deadline, so an email that came meanwhile still counts', async () => {
    const scopeRef = addLiveSource(store);
    store.register(session(), waitRequest(scopeRef, { expiresAt: T0 + 30 * MINUTE }), T0);
    runtime.start();
    await run(MINUTE);
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => { release = resolve; });
    answer = async (seen) => {
      await held;
      return { body: { value: [graphMessage('came-while-asleep')], '@odata.deltaLink': deltaLink(folderOf(seen)) } };
    };
    vi.setSystemTime(T0 + 90 * MINUTE);
    runtime.wake({ retryNow: true });
    await run(1_000);
    expect(store.listWatches({ ownerKey: 'thread-1' })[0].state).toBe('watching');
    release();
    await run(1_000);
    expect(matched()).toHaveLength(1);
  });

  it('asks for nothing without a network, and looks again at once when it returns', async () => {
    let online = true;
    await runtime.stop();
    const reconnected = vi.fn();
    runtime = new MailWatchRuntime({ store, sources: { graph: source() }, isPaused: () => false, isOnline: () => online, reconnected, deliver: async () => null, random: () => 0.5 });
    store.register(session(), waitRequest(addLiveSource(store)), T0);
    runtime.start();
    await run(1_000);
    online = false;
    await run(20 * MINUTE);
    const before = requests.length;
    expect(before).toBeLessThanOrEqual(2);
    online = true;
    await run(MINUTE);
    expect(requests.length).toBeGreaterThan(before);
    expect(reconnected).toHaveBeenCalledOnce();
    expect(store.listSources()[0].health).toBe('ok');
  });
});
