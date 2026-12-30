import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MailFolderScope, MailPage, MailPosition } from '../../shared/types/mail-watch.types';
import { MailboxReaderError } from '../browser-gateway/browser-email-code-reader';
import { createImapMailSource, ImapMailSource, type ImapMailSourceDeps } from './imap-mail-source';
import { MailSourceError } from './mail-source';

const { logged } = vi.hoisted(() => ({ logged: [] as unknown[] }));
vi.mock('../logging/logger', () => {
  const write = (...args: unknown[]) => void logged.push(args);
  return { getLogger: () => ({ debug: write, info: write, warn: write, error: write }) };
});

const NOON = Date.UTC(2027, 0, 11, 12, 0);
const HOUR = 3_600_000;

interface FakeMail { uid: number; receivedAt: number | null; subject?: string; from?: string[]; to?: string[]; isDraft?: boolean; seen?: boolean }
interface FakeFolder { uidValidity: number; uidNext: number; mail: FakeMail[] }
interface PageArgs {
  account: string; mailbox: string; limit: number; since?: string;
  position?: { uidValidity: number; afterUid: number; throughUid?: number };
}

/** Answers the way the mail server's `read_mailbox_page` does. */
class FakeServer {
  tools = ['list_accounts', 'search_messages', 'read_mailbox_page'];
  version = 1;
  readonly calls: { name: string; args: PageArgs }[] = [];
  listed = 0;
  folders = new Map<string, FakeFolder>();
  /** Replaces the answer to the next call. */
  answerWith: ((args: PageArgs, signal: AbortSignal) => unknown) | null = null;

  add(account: string, mailbox: string, mail: FakeMail[], uidNext = (mail.at(-1)?.uid ?? 0) + 1): FakeFolder {
    const folder = { uidValidity: 700, uidNext, mail };
    this.folders.set(`${account}/${mailbox}`, folder);
    return folder;
  }

  readonly listTools = async (): Promise<string[]> => { this.listed += 1; return this.tools; };

  readonly callTool = async (name: string, raw: Record<string, unknown>, signal: AbortSignal): Promise<unknown> => {
    const args = raw as unknown as PageArgs;
    this.calls.push({ name, args });
    if (this.answerWith) return this.answerWith(args, signal);
    const base = { mailPageVersion: this.version, account: args.account };
    const folder = this.folders.get(`${args.account}/${args.mailbox}`);
    if (!folder) return { ...base, outcome: 'folder-missing' };
    const { uidValidity, uidNext, mail } = folder;
    const place = { mailbox: args.mailbox, uidValidity, uidNext };
    const { position } = args;
    if (position && (position.uidValidity !== uidValidity || Math.max(position.afterUid, position.throughUid ?? 0) >= uidNext)) {
      return { ...base, outcome: 'position-invalid', ...place };
    }
    // The real start is found by whole days, so it can begin with older mail.
    const day = args.since ? Date.parse(args.since.slice(0, 10)) : 0;
    const afterUid = position?.afterUid ?? (mail.find((m) => m.receivedAt !== null && m.receivedAt >= day)?.uid ?? uidNext) - 1;
    const throughUid = position?.throughUid ?? uidNext - 1;
    if (afterUid >= throughUid) return { ...base, outcome: 'page', ...place, covered: null, complete: true, next: { uidValidity, afterUid }, messages: [] };
    const due = mail.filter((m) => m.uid > afterUid && m.uid <= throughUid);
    const rows = due.slice(0, args.limit);
    const complete = due.length <= args.limit;
    const toUid = complete ? throughUid : rows.at(-1)!.uid;
    return {
      ...base, outcome: 'page', ...place, covered: { fromUid: afterUid + 1, toUid }, complete,
      next: { uidValidity, afterUid: toUid, ...(complete ? {} : { throughUid }) },
      messages: rows.map((m) => ({
        uid: m.uid, receivedAt: m.receivedAt === null ? null : new Date(m.receivedAt).toISOString(), from: m.from ?? ['Builds@CI.example.test'], to: m.to ?? ['Me@one.example.test'],
        cc: ['Team@one.example.test'], subject: m.subject ?? `Subject ${m.uid}`, messageId: `<m${m.uid}@example.test>`,
        conversationKey: '<root@example.test>', isDraft: m.isDraft ?? false,
      })),
    };
  };
}

const mail = (uid: number, extra: Partial<FakeMail> = {}): FakeMail => ({ uid, receivedAt: NOON, ...extra });
const scopeOf = (accountKey = 'one', folderId = 'INBOX'): MailFolderScope => ({
  scopeRef: `scope-${accountKey}`, provider: 'imap', connectorId: 'imap', accountKey, folderId, grantVersion: 1,
});
const live = () => new AbortController().signal;

let server: FakeServer;
let source: ImapMailSource;
const make = (overrides: Partial<ImapMailSourceDeps> = {}) =>
  new ImapMailSource({ callTool: server.callTool, listTools: server.listTools, failed: () => undefined, assertGranted: () => undefined, ...overrides });

beforeEach(() => {
  server = new FakeServer();
  source = make();
  logged.length = 0;
});

async function readRound(position: MailPosition, scope = scopeOf()): Promise<MailPage[]> {
  const pages = [await source.readPage(scope, position, live())];
  while (!pages.at(-1)!.complete) pages.push(await source.readPage(scope, pages.at(-1)!.next, live()));
  return pages;
}
const failure = (work: Promise<unknown>) => work.then(() => { throw new Error('expected a failure'); }, (error: unknown) => error);

describe('ImapMailSource.readPage', () => {
  it('turns headers into an envelope with lower-case addresses and a key holding the folder numbering and message number', async () => {
    server.add('one', 'INBOX', [mail(9, { isDraft: true })]);
    const page = await source.readPage(scopeOf(), { since: NOON - HOUR }, live());
    expect(page).toEqual({
      complete: true,
      next: { uidValidity: 700, afterUid: 9 },
      rows: [{
        key: '700:9', change: 'arrival', receivedAt: NOON, from: 'builds@ci.example.test',
        recipients: ['me@one.example.test', 'team@one.example.test'], subject: 'Subject 9',
        internetMessageId: '<m9@example.test>', conversationId: '<root@example.test>', isDraft: true,
      }],
    });
  });

  it('does not guess a sender when there are two, or keep an address that is not one', async () => {
    server.add('one', 'INBOX', [mail(1, { from: ['a@example.test', 'b@example.test'], to: ['undisclosed-recipients@', 'me@one.example.test'] }), mail(2, { from: [] })]);
    const { rows } = await source.readPage(scopeOf(), { since: NOON }, live());
    expect(rows.map((row) => row.from)).toEqual([null, null]);
    expect(rows[0].recipients).toEqual(['me@one.example.test', 'team@one.example.test']);
  });

  it('reads a same-day burst over 100 with gaps between numbers, once each and in order', async () => {
    const burst = Array.from({ length: 130 }, (_, i) => mail(i * 7 + 3));
    server.add('one', 'INBOX', burst, 5_000);
    const pages = await readRound({ since: NOON });
    expect(pages.map((page) => page.rows.length)).toEqual([50, 50, 30]);
    expect(pages.flatMap((page) => page.rows.map((row) => row.key))).toEqual(burst.map((m) => `700:${m.uid}`));
    expect(pages.at(-1)!.next).toEqual({ uidValidity: 700, afterUid: 4_999 });
    expect(server.calls.every(({ name, args }) => name === 'read_mailbox_page' && args.limit === 50)).toBe(true);
  });

  it('leaves out mail from before the start time in every page of the first round, then stops comparing', async () => {
    const early = Array.from({ length: 60 }, (_, i) => mail(i + 1, { receivedAt: NOON - HOUR }));
    const folder = server.add('one', 'INBOX', [...early, mail(61)]);
    const pages = await readRound({ since: NOON });
    expect(pages.flatMap((page) => page.rows.map((row) => row.key))).toEqual(['700:61']);
    folder.mail.push(mail(62, { receivedAt: NOON - HOUR }));
    folder.uidNext = 63;
    expect((await source.readPage(scopeOf(), pages.at(-1)!.next, live())).rows).toHaveLength(1);
  });

  it('passes on a message with no received date, so that somebody can be asked about it', async () => {
    server.add('one', 'INBOX', [mail(1), mail(2, { receivedAt: null })]);
    expect((await readRound({ since: NOON })).flatMap((page) => page.rows)).toMatchObject([{ key: '700:1' }, { key: '700:2', receivedAt: null }]);
  });

  it('keeps the end of a round fixed while mail keeps arriving', async () => {
    const folder = server.add('one', 'INBOX', Array.from({ length: 60 }, (_, i) => mail(i + 1)));
    const first = await source.readPage(scopeOf(), { since: NOON }, live());
    folder.mail.push(mail(61));
    folder.uidNext = 62;
    const second = await source.readPage(scopeOf(), first.next, live());
    expect(second.complete).toBe(true);
    expect(second.rows.at(-1)!.key).toBe('700:60');
    expect((await source.readPage(scopeOf(), second.next, live())).rows.map((row) => row.key)).toEqual(['700:61']);
  });

  it('includes mail someone has already read', async () => {
    server.add('one', 'INBOX', [mail(1, { seen: true }), mail(2)]);
    expect((await source.readPage(scopeOf(), { since: NOON }, live())).rows).toHaveLength(2);
  });

  it('reports a renumbered folder as a lost place with new identities, never as an empty folder', async () => {
    server.add('one', 'INBOX', [mail(1)]).uidValidity = 701;
    const error = await failure(source.readPage(scopeOf(), { uidValidity: 700, afterUid: 1 }, live()));
    expect(error).toMatchObject({ kind: 'position-lost', reason: 'folder-renumbered', options: { identitiesChanged: true } });
  });

  it('reports a saved place it cannot read as lost without asking the server', async () => {
    for (const position of [{}, { link: 'x' }, { uidValidity: 700 }, { uidValidity: 700, afterUid: '4' }] as MailPosition[]) {
      expect(await failure(source.readPage(scopeOf(), position, live()))).toMatchObject({ kind: 'position-lost', reason: 'position-unreadable' });
    }
    expect(server.calls).toHaveLength(0);
  });

  it('keeps two accounts with equal message numbers apart', async () => {
    server.add('one', 'INBOX', [mail(1, { subject: 'For one' })]);
    server.add('two', 'INBOX', [mail(1, { subject: 'For two' })]);
    const [one, two] = await Promise.all(['one', 'two'].map((account) => source.readPage(scopeOf(account), { since: NOON }, live())));
    expect([one.rows[0].subject, two.rows[0].subject]).toEqual(['For one', 'For two']);
  });

  it('refuses an answer from a different account than the approved one', async () => {
    server.answerWith = () => ({ mailPageVersion: 1, account: 'two', outcome: 'folder-missing' });
    expect(await failure(source.readPage(scopeOf('tw'), { since: NOON }, live()))).toMatchObject({ kind: 'temporary', reason: 'wrong-account' });
  });

  it('reads the approved folder, including one alerts are filed into', async () => {
    server.add('one', 'INBOX', [mail(1)]);
    server.add('one', 'Filed/Alerts', [mail(1, { subject: 'Filed alert' })]);
    const { rows } = await source.readPage(scopeOf('one', 'Filed/Alerts'), { since: NOON }, live());
    expect(rows.map((row) => row.subject)).toEqual(['Filed alert']);
  });

  it('refuses a server that can only search, without searching, and notices when it is replaced', async () => {
    server.add('one', 'INBOX', [mail(1)]);
    server.tools = ['list_accounts', 'search_messages', 'read_message'];
    expect(await failure(source.readPage(scopeOf(), { since: NOON }, live()))).toMatchObject({ kind: 'temporary', reason: 'server-too-old' });
    expect(server.calls).toHaveLength(0);
    server.tools = ['read_mailbox_page'];
    await source.readPage(scopeOf(), { since: NOON }, live());
    await source.readPage(scopeOf(), { since: NOON }, live());
    expect(server.listed).toBe(2);
  });

  it('refuses an answer in a version it was not written for', async () => {
    server.add('one', 'INBOX', [mail(1)]);
    server.version = 2;
    expect(await failure(source.readPage(scopeOf(), { since: NOON }, live()))).toMatchObject({ kind: 'temporary', reason: 'server-version-unsupported' });
  });

  it('refuses an answer it cannot read, or one that skips part of the folder', async () => {
    server.add('one', 'INBOX', [mail(1), mail(2), mail(3)]);
    const read = () => failure(source.readPage(scopeOf(), { uidValidity: 700, afterUid: 1 }, live()));
    server.answerWith = () => ({ mailPageVersion: 1, account: 'one', outcome: 'page', messages: 'secret' });
    expect(await read()).toMatchObject({ kind: 'temporary', reason: 'unreadable-answer' });
    server.answerWith = () => ({
      mailPageVersion: 1, account: 'one', outcome: 'page', mailbox: 'INBOX', uidValidity: 700, uidNext: 4,
      covered: { fromUid: 3, toUid: 3 }, complete: true, next: { uidValidity: 700, afterUid: 3 }, messages: [],
    });
    expect(await read()).toMatchObject({ kind: 'temporary', reason: 'unexpected-range' });
  });

  it('gives each failure its kind and a fixed reason with nothing from the message or the server', async () => {
    const cases: [() => unknown, string, string][] = [
      [() => ({ mailPageVersion: 1, account: 'one', outcome: 'sign-in-refused' }), 'permission-lost', 'sign-in-refused'],
      [() => ({ mailPageVersion: 1, account: 'one', outcome: 'folder-missing' }), 'folder-missing', 'folder-not-found'],
      [() => { throw new MailboxReaderError('mailbox_timeout', 'tools/call:read_mailbox_page'); }, 'temporary', 'timed-out'],
      [() => { throw new MailboxReaderError('mailbox_unavailable', 'tool_error'); }, 'temporary', 'server-refused'],
      [() => { throw new Error('login as me@one.example.test failed'); }, 'temporary', 'no-connection'],
    ];
    for (const [answer, kind, reason] of cases) {
      server.answerWith = answer;
      const error = await failure(source.readPage(scopeOf(), { since: NOON }, live()));
      expect(error).toBeInstanceOf(MailSourceError);
      expect(error).toMatchObject({ kind, reason });
    }
  });

  it('checks the operator\'s approval before every request and passes a refusal on', async () => {
    server.add('one', 'INBOX', [mail(1)]);
    const refused = new MailSourceError('permission-lost', 'not-approved');
    let checks = 0;
    source = make({ assertGranted: () => { checks += 1; if (checks > 1) throw refused; } });
    expect(await failure(source.readPage(scopeOf(), { since: NOON }, live()))).toBe(refused);
    expect(server.listed).toBe(1);
    expect(server.calls).toHaveLength(0);
  });

  it('passes a cancellation on as the reason it was given, and drops an answer that arrives after it', async () => {
    const controller = new AbortController();
    server.answerWith = (_args, signal) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('stopped'))));
    const reading = failure(source.readPage(scopeOf(), { since: NOON }, controller.signal));
    await vi.waitFor(() => expect(server.calls).toHaveLength(1));
    controller.abort();
    expect(await reading).toMatchObject({ name: 'AbortError' });

    const late = new AbortController();
    server.answerWith = () => { late.abort(); return { mailPageVersion: 1, account: 'one', outcome: 'folder-missing' }; };
    expect(await failure(source.readPage(scopeOf(), { since: NOON }, late.signal))).toMatchObject({ name: 'AbortError' });
  });
});

describe('ImapMailSource.readOne', () => {
  it('reads just the message its key names', async () => {
    server.add('one', 'INBOX', [mail(1), mail(2), mail(3)]);
    const page = await source.readPage(scopeOf(), { since: NOON }, live());
    expect(await source.readOne(scopeOf(), page.rows[1].key, live())).toEqual(page.rows[1]);
    expect(server.calls.at(-1)!.args).toEqual({
      account: 'one', mailbox: 'INBOX', limit: 1, position: { uidValidity: 700, afterUid: 1, throughUid: 2 },
    });
  });

  it('answers null when the message has left the folder', async () => {
    server.add('one', 'INBOX', [mail(1), mail(3)]);
    expect(await source.readOne(scopeOf(), '700:2', live())).toBeNull();
  });

  it('answers null when the folder has been renumbered, even if another message now has that number', async () => {
    server.add('one', 'INBOX', [mail(1), mail(2)]).uidValidity = 701;
    expect(await source.readOne(scopeOf(), '700:2', live())).toBeNull();
  });

  it('answers null for a key it did not make, without asking the server', async () => {
    for (const key of ['AAMk-graph-id', '700:0', '']) expect(await source.readOne(scopeOf(), key, live())).toBeNull();
    expect(server.calls).toHaveLength(0);
  });

  it('checks approval first and does not call a missing folder a missing message', async () => {
    expect(await failure(source.readOne(scopeOf(), '700:1', live()))).toMatchObject({ kind: 'folder-missing' });
    const refused = new MailSourceError('permission-lost', 'not-approved');
    source = make({ assertGranted: () => { throw refused; } });
    expect(await failure(source.readOne(scopeOf(), '700:1', live()))).toBe(refused);
  });
});

describe('createImapMailSource', () => {
  let dir: string;
  let script: string;
  let record: string;
  const open: { dispose(): void }[] = [];

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'imap-mail-source-spec-'));
    script = join(dir, 'fake-server.cjs');
    writeFileSync(script, `
      const fs = require('node:fs');
      const [record, mode] = process.argv.slice(2);
      // Read once, as the real server does.
      const accounts = fs.existsSync(record + '.accounts') ? JSON.parse(fs.readFileSync(record + '.accounts', 'utf8')) : { one: 'right' };
      const starts = fs.existsSync(record) ? fs.readFileSync(record, 'utf8').split('start').length : 1;
      fs.appendFileSync(record, 'start ' + process.pid + '\\n');
      process.stderr.write('server started: me@one.example.test, two\\n');
      const reply = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n');
      require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
        const { id, method, params } = JSON.parse(line);
        if (method === 'notifications/cancelled') fs.appendFileSync(record, 'cancelled ' + params.requestId + '\\n');
        if (method === 'initialize') reply(id, {});
        if (method === 'tools/list') reply(id, { tools: [{ name: 'read_mailbox_page' }] });
        if (method !== 'tools/call') return;
        fs.appendFileSync(record, 'call ' + id + '\\n');
        if (mode === 'silent' && starts === 1) return;
        const { account } = params.arguments;
        const answer = params.name === 'list_accounts' ? Object.keys(accounts).map((id) => ({ id, user: id + '@example.test' }))
          : { mailPageVersion: 1, account, outcome: accounts[account] === 'right' ? 'folder-missing' : 'sign-in-refused' };
        if (account === 'slow') return void setTimeout(() => reply(id, { content: [{ type: 'text', text: JSON.stringify(answer) }] }), 600);
        reply(id, { content: [{ type: 'text', text: JSON.stringify(answer) }] });
      });
    `);
  });
  beforeEach(() => { record = join(dir, `record-${Math.random().toString(36).slice(2)}`); });
  afterEach(() => { for (const reader of open.splice(0)) reader.dispose(); });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const start = (mode = 'ok', callTimeoutMs?: number) => {
    const reader = createImapMailSource({ server: { command: process.execPath, args: [script, record, mode] }, assertGranted: () => undefined, callTimeoutMs });
    open.push(reader);
    return reader;
  };
  const lines = () => { try { return readFileSync(record, 'utf8').trim().split('\n'); } catch { return []; } };
  const read = (reader: ReturnType<typeof start>, signal = live(), account = 'one') => failure(reader.source.readPage(scopeOf(account), { since: NOON }, signal));
  const setAccounts = (accounts: Record<string, 'right' | 'wrong'>) => writeFileSync(`${record}.accounts`, JSON.stringify(accounts));
  const starts = () => lines().filter((line) => line.startsWith('start')).length;

  it('starts the server on the first read, and does not start it again once shut down', async () => {
    const reader = start();
    expect(lines()).toEqual([]);
    expect(await read(reader)).toMatchObject({ reason: 'folder-not-found' });
    reader.dispose();
    expect(await read(reader)).toMatchObject({ kind: 'temporary', reason: 'reader-stopped' });
    await expect(reader.accounts()).rejects.toMatchObject({ reason: 'reader-stopped' });
    expect(starts()).toBe(1);
  });

  it('uses a corrected password at the next read, without a restart of Harness', async () => {
    setAccounts({ one: 'wrong' });
    const reader = start();
    expect(await read(reader)).toMatchObject({ kind: 'permission-lost', reason: 'sign-in-refused' });
    setAccounts({ one: 'right' });
    expect(await read(reader)).toMatchObject({ reason: 'folder-not-found' });
  });

  it('does not cut off another mailbox\'s read to do so', async () => {
    setAccounts({ one: 'wrong', slow: 'right' });
    const reader = start();
    const slow = read(reader, live(), 'slow');
    await vi.waitFor(() => expect(lines().some((line) => line.startsWith('call'))).toBe(true), 5_000);
    expect(await read(reader)).toMatchObject({ reason: 'sign-in-refused' });
    expect(await slow).toMatchObject({ reason: 'folder-not-found' });
    expect(starts()).toBe(1);
    await read(reader);
    expect(starts()).toBe(2);
  });

  it('lists a mailbox added while Harness is running, and can then read it', async () => {
    const reader = start();
    expect(await reader.accounts()).toEqual([{ id: 'one', address: 'one@example.test' }]);
    await read(reader);
    setAccounts({ one: 'right', two: 'right' });
    expect(await reader.accounts()).toHaveLength(2);
    expect(await read(reader, live(), 'two')).toMatchObject({ reason: 'folder-not-found' });
  });

  it('tells the server when a read is cancelled', async () => {
    const reader = start('silent');
    const controller = new AbortController();
    const reading = read(reader, controller.signal);
    await vi.waitFor(() => expect(lines().some((line) => line.startsWith('call'))).toBe(true), 5_000);
    controller.abort();
    expect(await reading).toMatchObject({ name: 'AbortError' });
    const id = lines().find((line) => line.startsWith('call'))!.split(' ')[1];
    await vi.waitFor(() => expect(lines()).toContain(`cancelled ${id}`), 5_000);
  });

  it('replaces a server that stops answering', async () => {
    const reader = start('silent', 1_500);
    expect(await read(reader)).toMatchObject({ kind: 'temporary', reason: 'timed-out' });
    expect(await read(reader)).toMatchObject({ reason: 'folder-not-found' });
    expect(lines().filter((line) => line.startsWith('start'))).toHaveLength(2);
  });

  it('keeps addresses out of the log when the server writes them to its error output', async () => {
    await read(start());
    await vi.waitFor(() => expect(JSON.stringify(logged)).toContain('server started'), 5_000);
    expect(JSON.stringify(logged)).not.toContain('example.test');
  });
});
