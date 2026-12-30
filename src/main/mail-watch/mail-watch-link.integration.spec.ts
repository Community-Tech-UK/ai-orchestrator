import { EventEmitter } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MailLinkOperation } from '@contracts/schemas/mail-watch';
import type { Instance } from '../../shared/types/instance.types';
import type { MailEnvelope, MailWatchReceipt, MailWatchRequest } from '../../shared/types/mail-watch.types';
import type { SqliteDriver } from '../db/sqlite-driver';
import { useSqliteTemplate } from '../db/sqlite-template.test-helpers';
import { HomeBaseRefusedError, HomeBaseService } from '../home-base/home-base-service';
import { HomeBaseStore } from '../home-base/home-base-store';
import { InstanceAsyncWorkRegistry } from '../instance/instance-async-work-registry';
import { InstanceContinuationRuntime } from '../instance/instance-continuation-runtime';
import { MobileDeviceRegistry } from '../mobile-gateway/mobile-device-registry';
import { MobileGatewayHomeBaseHandlers } from '../mobile-gateway/mobile-gateway-home-base-handlers';
import { routeErrorStatus } from '../mobile-gateway/mobile-gateway-http-utils';
import { MailDeviceAccess } from './mail-device-access';
import { MailRefusal } from './mail-refusal';
import { createMailToolOperations } from './mail-tool-operations';
import { MailWatchHarness } from './mail-watch-harness.test-helpers';
import { MailWatchLink } from './mail-watch-link';
import { MailWatchViews } from './mail-watch-views';
import { addLiveSource, buildMailWatchTemplate, fakeCipher, mail, MINUTE, otherCipher, session, T0, waitRequest } from './mail-watch.test-helpers';

vi.mock('../logging/prompt-injection-log', () => ({ logPromptInjection: vi.fn() }));
const template = useSqliteTemplate(buildMailWatchTemplate);
const HOME = 'https://home.tail0000.ts.net:4879';

interface SendOptions { beforeProviderDispatch?: () => void; onProviderInputDelivered?: () => void }

/** Two computers with their own databases. Pairing, routes, storage, matching and waking are real; the mailbox, network and clock are invented. */
describe('waiting on a laptop for an email the home base reads', () => {
  let homeDb: SqliteDriver;
  let laptopDb: SqliteDriver;
  let home: MailWatchHarness;
  let laptop: MailWatchHarness;
  let registry: MobileDeviceRegistry;
  let access: MailDeviceAccess;
  let homeBases: HomeBaseService;
  /** The laptop's saved list of home bases. */
  let saved: string | undefined;
  let link: MailWatchLink;
  let runtime: InstanceContinuationRuntime;
  let events: EventEmitter;
  let sessions: Map<string, Instance>;
  let inbox: string;
  let device: string;
  let online: boolean;
  let laptopPaused: boolean;
  let homePaused: boolean;
  /** Everything said over the connection, and replies to lose once the home base has already acted. */
  let requests: { operation: string; body: string }[];
  let replies: { operation: string; status: number; body: string }[];
  let losing: Set<MailLinkOperation>;
  let beforeReply: ((operation: string) => void) | null;
  const sendInput = vi.fn<(id: string, prompt: string, attachments: undefined, options?: SendOptions) => Promise<void>>();

  /** One request through the home base's real sign-in check and route. */
  const route = async (path: string, init: RequestInit, token: string | undefined): Promise<{ status: number; body: string }> => {
    const segments = path.split('/').filter(Boolean);
    const caller = registry.validateToken(token);
    if (!caller) return { status: 401, body: '{}' };
    const handlers = new MobileGatewayHomeBaseHandlers({
      issuePhoneCode: () => { throw new Error('unused'); }, getInvitations: () => { throw new Error('unused'); }, getSignInsEnding: () => [], getMailHealth: () => null, getMailAccess: () => access,
    });
    if (!handlers.permits(caller, init.method!, segments)) return { status: 403, body: '{"error":"refused"}' };
    if (path === '/api/devices/me') return { status: 200, body: JSON.stringify({ revoked: registry.revokeDevice(caller.deviceId) }) };
    const answer = { status: 0, body: '' };
    const res = { writeHead: (status: number) => { answer.status = status; }, end: (body: string) => { answer.body = body; } } as unknown as ServerResponse;
    const req = Object.assign(Readable.from([Buffer.from(String(init.body))]), { headers: {} }) as unknown as IncomingMessage;
    try {
      if (!await handlers.handle(req, res, segments, init.method!, caller)) return { status: 404, body: '{}' };
    } catch (error) {
      return { status: routeErrorStatus(error) ?? 500, body: JSON.stringify({ error: (error as Error).message }) };
    }
    return answer;
  };
  const network = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const { pathname } = new URL(String(input));
    if (!online) throw new Error('unreachable');
    if (pathname === '/pair') {
      const { pairingToken, label } = JSON.parse(String(init!.body)) as { pairingToken: string; label: string };
      const paired = registry.pair({ pairingToken, label });
      return new Response(JSON.stringify(paired.status === 'paired' ? { deviceId: paired.device.deviceId, token: paired.device.token } : {}), { status: paired.status === 'paired' ? 200 : 403 });
    }
    const operation = pathname.split('/').at(-1)!;
    requests.push({ operation, body: String(init!.body) });
    const { status, body } = await route(pathname, init!, new Headers(init!.headers).get('authorization')?.replace('Bearer ', ''));
    replies.push({ operation, status, body });
    beforeReply?.(operation);
    if (losing.delete(operation as MailLinkOperation)) throw new Error('connection reset');
    return new Response(body, { status });
  }) as typeof fetch;

  const open = (thread: string): Instance => {
    const instance = { id: `instance-${thread}`, historyThreadId: thread, parentId: null, launchMode: 'orchestrated', provider: 'claude', sessionId: `s-${thread}`,
      adapterGeneration: 1, status: 'idle', requestCount: 1, outputBuffer: [] } as unknown as Instance;
    sessions.set(instance.id, instance);
    return instance;
  };
  const minutes = (count: number) => vi.advanceTimersByTimeAsync(count * MINUTE);
  const seconds = (count: number) => vi.advanceTimersByTimeAsync(count * 1_000);
  /** The home base's folder as the laptop knows it. */
  const mirrored = () => laptop.service.mailboxesFor(session()).map((folder) => folder.scopeRef);
  const waitFor = (thread = 'one', overrides: Partial<MailWatchRequest> = {}): MailWatchReceipt => {
    const { expiresAt = Date.now() + 60 * MINUTE, ...rest } = overrides;
    return laptop.service.register(session(thread), waitRequest(mirrored()[0], { requestKey: `request-${thread}`, expiresAt, ...rest }));
  };
  const stateOf = (wait: MailWatchReceipt) => laptop.store.receipt(wait.watchId)!;
  const result = (extra: Partial<MailEnvelope> = {}) => mail({ key: 'provider-message-77', ...extra });
  const count = (operation: string) => requests.filter((entry) => entry.operation === operation).length;
  const homeWaits = () => home.store.listWatches({ ownerKey: `device:${device}` });
  const tokenOf = (deviceId: string) => [...(registry as unknown as { devicesByToken: Map<string, { deviceId: string }> }).devicesByToken].find(([, entry]) => entry.deviceId === deviceId)![0];
  const ask = (deviceId: string, operation: string, body: object) => route(`/api/mail-watch/${operation}`, { method: 'POST', body: JSON.stringify({ v: 1, ...body }) }, tokenOf(deviceId));
  const pair = (options: Parameters<MobileDeviceRegistry['issuePairing']>[0], label: string): string => {
    const paired = registry.pair({ pairingToken: registry.issuePairing(options).pairingToken, label });
    if (paired.status !== 'paired') throw new Error('expected pairing');
    return paired.device.deviceId;
  };
  const startLaptop = () => {
    runtime = new InstanceContinuationRuntime(new InstanceAsyncWorkRegistry(), {
      on: events.on.bind(events), off: events.off.bind(events), getInstance: (id: string) => sessions.get(id),
      waitForInstanceSettled: async (id: string) => sessions.get(id)!, sendInput, emitSystemMessage: vi.fn(),
    } as never, () => false, () => laptopPaused);
    runtime.start();
    laptop.connectSessions(runtime.mail, () => [...sessions.values()]);
    link = new MailWatchLink({ db: laptopDb, store: laptop.store, homeBases, isPaused: () => laptopPaused, wake: () => laptop.runtime.wake(), random: () => 0.5 });
    laptop.host.connectRemote(link);
    laptop.host.start();
    laptop.host.startHandingOver();
    link.start();
  };

  beforeEach(async () => {
    vi.useFakeTimers({ now: T0 });
    [homeDb, laptopDb] = [template.open(), template.open()];
    events = new EventEmitter();
    sessions = new Map();
    homePaused = false;
    [online, laptopPaused, requests, replies, losing, beforeReply] = [true, false, [], [], new Set(), null];
    sendInput.mockReset().mockImplementation(async (_id, _prompt, _attachments, options) => { options?.beforeProviderDispatch?.(); options?.onProviderInputDelivered?.(); });

    let devices: string | undefined;
    let profiles: string | undefined;
    registry = new MobileDeviceRegistry({ load: () => devices, save: (json) => { devices = json; }, loadProfiles: () => profiles, saveProfiles: (json) => { profiles = json; } });
    home = new MailWatchHarness(homeDb, () => homePaused);
    laptop = new MailWatchHarness(laptopDb, () => laptopPaused);
    inbox = addLiveSource(home.store);
    access = new MailDeviceAccess({ db: homeDb, host: home.host, registry });
    access.start();
    home.host.start();

    saved = undefined;
    homeBases = new HomeBaseService({
      store: new HomeBaseStore({ load: () => saved, save: (json) => { saved = json; } }, { ...fakeCipher, decrypt: (stored) => { if (stored === 'unreadable') throw new Error('locked'); return fakeCipher.decrypt(stored); } }), fetch: network, enabled: () => true,
      logger: { info: () => undefined, warn: () => undefined },
    });
    device = (await homeBases.pair({ name: 'Test Mac', baseUrl: HOME, code: registry.issuePairing({ role: 'operator' }).pairingToken, actor: 'test' })).deviceId;
    access.grant(device, inbox);
    open('one');
    startLaptop();
    await seconds(1);
  });
  afterEach(async () => {
    runtime.stop();
    await link.stop();
    access.stop();
    await Promise.all([laptop.host.stop(), home.host.stop()]);
    homeDb.close();
    laptopDb.close();
    vi.useRealTimers();
  });

  it('starts using a home base paired while Harness is running, without a restart', async () => {
    await homeBases.revoke('Test Mac', 'test');
    await link.stop();
    link.start();
    await minutes(10);
    expect(mirrored()).toEqual([]);
    const paired = await homeBases.pair({ name: 'Test Mac', baseUrl: HOME, code: registry.issuePairing({ role: 'operator' }).pairingToken, actor: 'test' });
    access.grant(paired.deviceId, inbox);
    await minutes(1);
    expect(mirrored()).toHaveLength(1);
  });

  it('asks the home base again when a session wants a mailbox it has only just been allowed to use', async () => {
    access.revoke(device, inbox);
    await minutes(6);
    expect(mirrored()).toEqual([]);
    access.grant(device, inbox);
    await seconds(30);
    const asked = count('folders');
    const tools = createMailToolOperations({ host: () => laptop.host, callerOf: () => session('one') });
    const ask = () => tools.wait('instance-one', { requestKey: 'request-one', mailbox: home.store.getSource(inbox)!.label, purpose: 'build', filters: { senders: ['builds@ci.example.test'], reference: 'web-4821' }, waitMinutes: 60 } as never);
    expect(tools.status('instance-one', {})).toMatchObject({ mailboxes: [], note: expect.stringContaining('asking the home base again') as string });
    expect(ask).toThrow('No mailbox is set up for this session to wait on. Harness is asking the home base again');
    await seconds(1);
    expect(count('folders')).toBeLessThanOrEqual(asked + 2);
    expect(ask()).toMatchObject({ mailbox: home.store.getSource(inbox)!.label });
  });

  it.each([[true, 7], [false, 7], [false, 2]])('looks at a saved list that has become unreadable about once a minute, and recovers (waiting: %s, for %i minutes)', async (waiting, long) => {
    if (waiting) waitFor();
    await seconds(20);
    const [good, before] = [saved!, laptop.store.listSources()[0].health];
    saved = '{"cut';
    const looks = vi.spyOn(homeBases, 'mailWatchHomeBases');
    await minutes(long);
    expect(laptop.store.listSources()).toMatchObject([{ health: 'retrying' }]);
    expect(looks.mock.calls.length).toBeGreaterThanOrEqual(long - 1);
    expect(looks.mock.calls.length).toBeLessThan(2 * long + 3);
    saved = good;
    await seconds(61);
    expect(laptop.store.listSources()).toMatchObject([{ health: before }]);
  });

  it('can wait for email again after this computer loses its key and is paired again', async () => {
    online = false;
    waitFor();
    runtime.stop();
    await link.stop();
    await laptop.host.stop();
    laptop = laptop.restart(otherCipher);
    startLaptop();
    online = true;
    await seconds(30);
    // The old wait can't be read, and must not hold up a new one.
    open('two');
    const second = waitFor('two');
    await minutes(1);
    expect(stateOf(second).state).toBe('watching');

    await homeBases.revoke('Test Mac', 'test');
    await minutes(1);
    const paired = await homeBases.pair({ name: 'Test Mac', baseUrl: HOME, code: registry.issuePairing({ role: 'operator' }).pairingToken, actor: 'test' });
    access.grant(paired.deviceId, inbox);
    await minutes(1);
    open('three');
    const third = waitFor('three');
    await seconds(20);
    expect(stateOf(third).state).toBe('watching');
    expect(() => addLiveSource(laptop.store, 'local')).not.toThrow();
  });

  /** What the laptop says is wrong. */
  const faults = (linkBroken = false) => new MailWatchViews(laptopDb, laptop.store)
    .faults([], [], { paused: false, lastTurnAt: Date.now(), ableSince: laptop.runtime.ableSince(), linkBroken, now: Date.now() }, () => null).map(({ kind, message }) => [kind, message]);

  it('raises no alarm about a folder that was idle until a session began to wait', async () => {
    await minutes(30);
    home.mailboxes.takesMs = 2_000;
    const wait = waitFor();
    for (let second = 0; second < 25; second += 1) {
      expect(faults()).toEqual([]);
      await seconds(1);
    }
    expect(stateOf(wait).state).toBe('watching');
  });

  it.each([
    ['refused', () => { throw new HomeBaseRefusedError('Email watching has not started.', 503); }],
    ['was not understood', async () => ({ v: 1, surprise: true })],
  ])('does not say the home base is out of reach when its answer %s', async (_what, answer) => {
    waitFor();
    await seconds(20);
    vi.spyOn(homeBases, 'mailWatch').mockImplementation(answer as never);
    await minutes(2);
    expect(faults()).toEqual([]);
    await minutes(12);
    expect(faults()).toEqual([['connection-lost', expect.stringContaining('Test Mac reads dingley Inbox, and is on, but can\'t answer') as string]]);
    // The broken link is reported by itself.
    expect(faults(true)).toEqual([]);
  });

  it('blames the home base, not this computer, when it is out of reach or can\'t read the mailbox', async () => {
    waitFor();
    await seconds(20);
    online = false;
    await minutes(12);
    expect(faults()).toEqual([['connection-lost', expect.stringContaining('This computer can\'t reach Test Mac, which reads dingley Inbox.') as string]]);
    online = true;
    home.mailboxes.signedOut.add(inbox);
    link.reconnected();
    await minutes(3);
    expect(faults()).toEqual([['permission-changed', 'Test Mac may no longer read dingley Inbox. Open Automations in Harness on Test Mac to see what to do.']]);
  });

  it.each(['the saved list', 'the saved sign-in'])('keeps its waits while %s can\'t be read, says so, and carries on once it can', async (which) => {
    open('two');
    const [wait, short] = [waitFor(), waitFor('two', { filters: { reference: 'web-9999' }, expiresAt: Date.now() + 2 * MINUTE })];
    await seconds(20);
    const good = saved!;
    const [entry] = JSON.parse(good) as object[];
    saved = which === 'the saved list' ? '{"cut' : JSON.stringify([{ ...entry, encryptedToken: 'unreadable' }]);
    await link.stop();
    expect(() => link.start()).not.toThrow();
    laptop.runtime.wake();
    home.arrive(inbox, result());
    await minutes(8);
    expect(laptop.store.getSource(mirrored()[0])).toMatchObject({ health: 'retrying' });
    expect(stateOf(wait).state).toBe('watching');
    expect(stateOf(short).state).toBe('expired');
    const tools = createMailToolOperations({ host: () => laptop.host, callerOf: () => session('one') });
    expect(() => tools.wait('instance-one', { requestKey: 'request-other', mailbox: 'Other', purpose: 'build', filters: { reference: 'web-1' }, waitMinutes: 60 } as never)).toThrow(/Tell the user: Harness can't read its saved/);
    sendInput.mockClear();
    saved = good;
    // Otherwise it tries again within 15 minutes.
    if (which === 'the saved sign-in') link.reconnected();
    await minutes(2);
    expect(sendInput).toHaveBeenCalledTimes(1);
    expect(laptop.store.getSource(mirrored()[0])).toMatchObject({ health: 'ok' });
  });

  it('can repeat a hand-over on the laptop that may not have arrived, because the home base still has the email', async () => {
    const one = open('one');
    await seconds(5);
    waitFor();
    await seconds(40);
    sendInput.mockImplementationOnce(async (_id, _prompt, _attachments, options) => { options?.beforeProviderDispatch?.(); one.requestCount += 1; throw new Error('connection dropped'); });
    home.arrive(inbox, result());
    await minutes(3);
    const [uncertain] = laptop.store.reviews();
    expect(uncertain).toMatchObject({ reason: 'delivery-uncertain' });
    laptop.deliveries.resolveReview(uncertain.matchId, { action: 'send' }, Date.now());
    laptop.runtime.wake();
    await minutes(2);
    expect(sendInput).toHaveBeenCalledTimes(2);
    expect(laptop.service.collect(session('one')).items).toHaveLength(1);
    expect(laptop.store.reviews()).toEqual([]);
  });

  it('wakes the session once with nothing from the email, and passes its report back', async () => {
    const wait = waitFor();
    expect(wait.state).toBe('pending');
    await seconds(20);
    expect(stateOf(wait).state).toBe('watching');
    expect(runtime.mail.ownsWait('instance-one')).toBe(true);
    home.arrive(inbox, result());
    await minutes(2);
    expect(sendInput).toHaveBeenCalledTimes(1);

    const { batchId, items } = laptop.service.collect(session('one'));
    const read = await laptop.service.readMatch(session('one'), items[0].matchId, new AbortController().signal);
    expect(read).toEqual({ matchId: items[0].matchId, purpose: 'build', receivedAt: expect.any(Number), reference: 'web-4821', buildOutcome: 'succeeded' });
    laptop.service.acknowledge(session('one'), { batchId: batchId!, items: [{ matchId: items[0].matchId, outcome: 'handled' }] });
    await seconds(1);
    expect(homeDb.prepare('SELECT state, outcome, message_enc FROM mail_deliveries').all()).toEqual([{ state: 'completed', outcome: 'handled', message_enc: null }]);

    // The home base never sends an address, a subject or a message id. The laptop's own filters are the only ones to cross.
    const secrets = /ci\.example|@|succeeded in|Build web|provider-message|conversation-/i;
    for (const reply of replies) expect(reply.body).not.toMatch(secrets);
    for (const { body } of requests.filter((entry) => entry.operation !== 'register')) expect(body).not.toMatch(secrets);
    expect(laptop.readsOf(mirrored()[0])).toBe(0);
  });

  it('registers once when the reply to the registration is lost', async () => {
    losing.add('register');
    const wait = waitFor();
    await minutes(1);
    expect(count('register')).toBe(2);
    expect(homeWaits()).toHaveLength(1);
    expect(stateOf(wait).state).toBe('watching');
    home.arrive(inbox, result());
    await minutes(2);
    expect(sendInput).toHaveBeenCalledTimes(1);
  });

  it('keeps a match for a laptop that is away, and wakes the session once when it is back', async () => {
    waitFor();
    await seconds(20);
    online = false;
    home.arrive(inbox, result());
    await minutes(30);
    expect(sendInput).not.toHaveBeenCalled();
    expect(runtime.mail.ownsWait('instance-one')).toBe(false);
    online = true;
    link.reconnected();
    await seconds(5);
    expect(sendInput).toHaveBeenCalledTimes(1);
    await minutes(60);
    expect(sendInput).toHaveBeenCalledTimes(1);
  });

  it('finds an email that came between the request and a late registration', async () => {
    online = false;
    const wait = waitFor();
    // Somebody else's wait keeps the folder read all along, so this email is already old news to the reader.
    home.service.register(session('at-home'), waitRequest(inbox, { filters: { reference: 'other-1' } }));
    await minutes(2);
    home.arrive(inbox, result());
    await minutes(3);
    expect(stateOf(wait).state).toBe('pending');
    online = true;
    link.reconnected();
    await minutes(1);
    expect(sendInput).toHaveBeenCalledTimes(1);
    expect(sendInput.mock.calls[0][1]).toContain('Arrived');
  });

  it('gets the same batch again after losing a batch and a confirmation, and still wakes once', async () => {
    waitFor();
    await seconds(20);
    home.arrive(inbox, result());
    beforeReply = (operation) => {
      if (operation !== 'pull' || replies.at(-1)!.body.includes('"batch":null')) return;
      losing.add('pull').add('confirm');
      beforeReply = null;
    };
    await minutes(10);
    const batches = replies.filter((entry) => entry.operation === 'pull').map((entry) => (JSON.parse(entry.body) as { batch: { batchId: string } | null }).batch?.batchId).filter(Boolean);
    expect(batches.length).toBeGreaterThanOrEqual(2);
    expect(new Set(batches).size).toBe(1);
    expect(count('confirm')).toBe(2);
    expect(sendInput).toHaveBeenCalledTimes(1);
    expect(laptopDb.prepare('SELECT COUNT(*) AS n FROM mail_deliveries').get()).toEqual({ n: 1 });
    expect(homeDb.prepare('SELECT state FROM mail_deliveries').all()).toEqual([{ state: 'received' }]);
  });

  it('repeats a report whose reply was lost, until the home base has it', async () => {
    waitFor();
    await seconds(20);
    home.arrive(inbox, result());
    await minutes(2);
    const { batchId, items } = laptop.service.collect(session('one'));
    losing.add('acknowledge');
    laptop.service.acknowledge(session('one'), { batchId: batchId!, items: [{ matchId: items[0].matchId, outcome: 'handled' }] });
    await minutes(1);
    expect(count('acknowledge')).toBe(2);
    await minutes(30);
    expect(count('acknowledge')).toBe(2);
    expect(sendInput).toHaveBeenCalledTimes(1);
  });

  it('stays silent after a wait is cancelled offline, and tells the home base before collecting', async () => {
    const wait = waitFor();
    await seconds(20);
    online = false;
    home.arrive(inbox, result());
    await minutes(2);
    expect(laptop.service.cancel(session('one'), wait.watchId).state).toBe('cancelled');
    waitFor('two');
    open('two');
    await minutes(1);
    online = true;
    requests = [];
    link.reconnected();
    await seconds(5);
    expect(requests[0].operation).toBe('cancel');
    await minutes(5);
    expect(sendInput.mock.calls.map(([id]) => id)).not.toContain('instance-one');
    expect(homeWaits().find((entry) => entry.end === 'cancelled')).toBeDefined();
  });

  it('leaves an email for a person when its session closed on the laptop before the laptop could collect it', async () => {
    const one = open('one');
    await seconds(5);
    waitFor();
    await seconds(20);
    events.emit('instance:state-changed', { instanceId: one.id, status: 'idle' });
    online = false;
    home.arrive(inbox, result());
    await minutes(2);
    sessions.delete(one.id);
    events.emit('instance:removed', one.id);
    await minutes(3);
    expect(home.store.reviews()).toEqual([]);
    online = true;
    link.reconnected();
    await minutes(1);
    expect(home.store.reviews()).toMatchObject([{ reason: 'recipient-gone' }]);
    expect(sendInput).not.toHaveBeenCalled();
  });

  it('cancels a wait whose registration reply was lost', async () => {
    losing.add('register');
    const wait = waitFor();
    await seconds(1);
    expect(homeWaits()).toMatchObject([{ state: expect.stringMatching(/pending|watching/) }]);
    laptop.service.cancel(session('one'), wait.watchId);
    await minutes(1);
    expect(homeWaits()).toMatchObject([{ state: 'cancelled' }]);
  });

  it('says once that the check was incomplete when the time runs out offline', async () => {
    const wait = waitFor('one', { expiresAt: Date.now() + 10 * MINUTE });
    await seconds(20);
    online = false;
    home.arrive(inbox, result());
    await minutes(12);
    expect(sendInput).not.toHaveBeenCalled();
    await minutes(5);
    expect(sendInput).toHaveBeenCalledTimes(1);
    expect(sendInput.mock.calls[0][1]).toContain('could not be fully checked');
    expect(stateOf(wait)).toMatchObject({ state: 'expired', end: 'incomplete-check' });
    online = true;
    open('two');
    waitFor('two', { filters: { reference: 'other-1' } });
    await minutes(10);
    // The match it missed is not turned into a second message, and nothing is left on its way on the home base.
    expect(sendInput).toHaveBeenCalledTimes(1);
    expect(homeWaits().map(({ state }) => state).sort()).toEqual(['cancelled', 'watching']);
    expect(homeDb.prepare(`SELECT COUNT(*) AS n FROM mail_deliveries WHERE state IN ('held', 'pending', 'claimed')`).get()).toEqual({ n: 0 });
  });

  it('tells the session straight away when the home base was out of reach too long to look back, and does not ask again', async () => {
    online = false;
    const wait = waitFor('one', { expiresAt: Date.now() + 20 * 24 * 60 * MINUTE });
    await minutes(26 * 60);
    expect(sendInput).not.toHaveBeenCalled();
    online = true;
    await minutes(20);
    expect(stateOf(wait)).toMatchObject({ state: 'expired', end: 'incomplete-check' });
    expect(sendInput).toHaveBeenCalledTimes(1);
    expect(sendInput.mock.calls[0][1]).toContain('could not be fully checked');
    await minutes(30);
    expect(replies.filter((reply) => reply.operation === 'register')).toMatchObject([{ status: 410 }]);
  }, 90_000); // It goes through a whole day minute by minute, which takes a while on a busy computer.

  it('offers a wait again at an easy pace while the home base has no room for it, without holding up the others', async () => {
    const full = vi.spyOn(home.service, 'register').mockImplementationOnce(() => { throw new MailRefusal('No room.'); });
    const wait = waitFor();
    await minutes(4);
    expect(count('register')).toBe(1);
    open('two');
    waitFor('two', { filters: { reference: 'other-1' } });
    await seconds(30);
    expect(homeWaits()).toHaveLength(1);
    await minutes(3);
    expect(homeWaits()).toHaveLength(2);
    expect(full).toHaveBeenCalledTimes(3);
    expect(stateOf(wait).state).toBe('watching');
  });

  it('asks the home base first when the laptop wakes after the deadline', async () => {
    waitFor('one', { expiresAt: Date.now() + 10 * MINUTE });
    await seconds(20);
    home.arrive(inbox, result());
    await vi.advanceTimersByTimeAsync(1);
    // Asleep: the laptop's own timers stop, the network is slow to return, and the home base carries on.
    online = false;
    await link.stop();
    await minutes(60);
    link.start();
    await seconds(30);
    expect(sendInput).not.toHaveBeenCalled();
    online = true;
    link.reconnected();
    await seconds(5);
    expect(sendInput).toHaveBeenCalledTimes(1);
    expect(sendInput.mock.calls[0][1]).toContain('Arrived');
  });

  it('gives the home base another chance after a sleep nobody announced', async () => {
    waitFor('one', { expiresAt: Date.now() + 10 * MINUTE });
    await seconds(20);
    home.arrive(inbox, result());
    online = false;
    await minutes(2);
    vi.setSystemTime(Date.now() + 60 * MINUTE);
    await seconds(30);
    expect(sendInput).not.toHaveBeenCalled();
    online = true;
    await minutes(4);
    expect(sendInput).toHaveBeenCalledTimes(1);
    expect(sendInput.mock.calls[0][1]).toContain('Arrived');
  });

  it('passes on the home base\'s word that nothing came', async () => {
    const wait = waitFor('one', { expiresAt: Date.now() + 10 * MINUTE });
    await minutes(12);
    expect(sendInput).toHaveBeenCalledTimes(1);
    expect(sendInput.mock.calls[0][1]).toContain('Nothing arrived');
    expect(stateOf(wait).end).toBe('no-match');
    await minutes(30);
    expect(sendInput).toHaveBeenCalledTimes(1);
  });

  it('only asks which folders it may use when it has nothing to do, checks urgent waits faster, and stops for "Pause everything"', async () => {
    requests = [];
    await minutes(60);
    expect(new Set(requests.map((entry) => entry.operation))).toEqual(new Set(['folders']));
    expect(requests.length).toBeLessThanOrEqual(12);
    const wait = waitFor('one', { urgent: true, expiresAt: Date.now() + 20 * MINUTE });
    await minutes(1);
    expect(count('pull')).toBeGreaterThanOrEqual(11);
    await minutes(2);
    requests = [];
    await minutes(4);
    expect(count('pull')).toBeGreaterThanOrEqual(15);
    expect(count('pull')).toBeLessThanOrEqual(17);
    laptopPaused = true;
    requests = [];
    await minutes(20);
    expect(requests).toEqual([]);
    expect(stateOf(wait).end).toBe('incomplete-check');
  });

  it('learns of a folder it may now use, or no longer may, without anything waiting', async () => {
    const other = addLiveSource(home.store, 'comtech');
    access.grant(device, other);
    await minutes(6);
    expect(mirrored()).toHaveLength(2);
    access.revoke(device, other);
    await minutes(6);
    expect(mirrored()).toHaveLength(1);
  });

  it('offers a session the home base\'s Microsoft 365 folder, which it has no connection for itself, and no other computer\'s', () => {
    expect(laptop.store.getSource(mirrored()[0])).toMatchObject({ provider: 'graph', remote_ref: inbox });
    expect(laptop.connectors).not.toContain(laptop.store.getSource(mirrored()[0])!.connector_id);
    laptop.connectors.length = 0;
    addLiveSource(laptop.store, 'dingley');
    expect(mirrored()).toHaveLength(1);
    expect(waitFor()).toMatchObject({ state: 'pending' });
  });

  it('says that nothing is being checked while the home base is paused', async () => {
    const paused = () => laptop.service.mailboxesFor(session()).map((folder) => laptop.service.pausedBy(folder));
    waitFor();
    await seconds(20);
    expect(paused()).toEqual([null]);
    homePaused = true;
    await minutes(2);
    expect(paused()).toEqual(['folder']);
    homePaused = false;
    await minutes(2);
    expect(paused()).toEqual([null]);
  });

  it('slows down while the home base is unreachable', async () => {
    waitFor('one', { expiresAt: Date.now() + 600 * MINUTE });
    await seconds(20);
    let tries = 0;
    vi.spyOn(homeBases, 'mailWatch').mockImplementation(async () => { tries += 1; throw new Error('unreachable'); });
    await minutes(120);
    expect(tries).toBeGreaterThan(8);
    expect(tries).toBeLessThan(20);
    expect(laptop.store.getSource(mirrored()[0])).toMatchObject({ health: 'retrying' });
  });

  it('leaves the home base idle while a laptop is away with something to collect, and keeps ongoing rules there', async () => {
    waitFor();
    await seconds(20);
    online = false;
    home.arrive(inbox, result());
    await minutes(2);
    expect(homeDb.prepare('SELECT state FROM mail_deliveries').all()).toEqual([{ state: 'pending' }]);
    expect(home.deliveries.nextDue(Date.now())).toBeNull();
    expect(() => laptop.service.register({ kind: 'operator', ownerKey: 'operator' }, waitRequest(mirrored()[0], { route: 'digest', jobId: 'job-1', expiresAt: undefined })))
      .toThrow('Another computer reads this mailbox');
  });

  it('carries on after the laptop restarts', async () => {
    waitFor();
    await seconds(20);
    runtime.stop();
    await link.stop();
    await laptop.host.stop();
    home.arrive(inbox, result());
    await minutes(2);
    laptop = laptop.restart();
    startLaptop();
    await seconds(5);
    expect(sendInput).toHaveBeenCalledTimes(1);
  });

  it('gives an approved computer only its approved folder, and a paired one nothing by itself', async () => {
    const other = addLiveSource(home.store, 'community');
    link.refreshFolders();
    await seconds(1);
    expect(laptop.service.mailboxesFor(session()).map((folder) => folder.label)).toEqual(['dingley Inbox']);
    expect(access.listDevices()).toMatchObject([{ deviceId: device, folders: [inbox] }]);
    const register = { requestKey: 'direct-request', purpose: 'build', filters: { reference: 'web-4821' }, startsAt: T0, expiresAt: T0 + 60 * MINUTE, urgent: false };
    expect((await ask(device, 'register', { ...register, scopeRef: other })).status).toBe(404);

    const unapproved = pair({ role: 'operator' }, 'Another Harness');
    expect(JSON.parse((await ask(unapproved, 'folders', {})).body)).toEqual({ v: 1, folders: [] });
    expect((await ask(unapproved, 'register', { ...register, scopeRef: inbox })).status).toBe(404);
  });

  it('refuses phones and other people, even if someone tries to approve them', async () => {
    const phone = pair({}, 'iPhone');
    const member = pair({ profileId: registry.addMember('Someone else').profileId, role: 'operator' }, 'Their computer');
    for (const refused of [phone, member]) {
      expect(() => access.grant(refused, inbox)).toThrow('Only another Harness');
      for (const operation of ['folders', 'pull']) expect((await ask(refused, operation, {})).status).toBe(403);
    }
  });

  it('keeps one computer\'s matches from another', async () => {
    const other = pair({ role: 'operator' }, 'Another Harness');
    access.grant(other, inbox);
    const wait = waitFor();
    await seconds(20);
    home.arrive(inbox, result());
    await minutes(2);
    const { batch_id: batchId, id: matchId } = homeDb.prepare('SELECT id, batch_id FROM mail_deliveries').get<{ id: string; batch_id: string }>()!;
    for (const [operation, body] of [
      ['read-match', { matchId }], ['confirm', { batchId }], ['acknowledge', { items: [{ matchId, outcome: 'handled' }] }], ['status', { requestKey: wait.watchId }],
    ] as const) expect((await ask(other, operation, body)).status).toBe(404);
    expect(JSON.parse((await ask(other, 'pull', {})).body)).toMatchObject({ batch: null, waits: [] });
    expect((await ask(device, 'read-match', { matchId })).status).toBe(200);
  });

  it('refuses unknown fields, other versions and operations that do not exist', async () => {
    expect((await ask(device, 'pull', { path: '/tmp' })).status).toBe(400);
    expect((await ask(device, 'pull', { v: 2 })).status).toBe(400);
    expect((await ask(device, 'search', {})).status).toBe(403);
  });

  it('ends the wait when the owner withdraws the folder while a match is on its way', async () => {
    waitFor();
    await seconds(20);
    home.arrive(inbox, result());
    beforeReply = (operation) => {
      if (operation !== 'pull' || homeDb.prepare(`SELECT 1 AS found FROM mail_deliveries WHERE state = 'claimed'`).get() === undefined) return;
      access.revoke(device, inbox);
      beforeReply = null;
    };
    await minutes(3);
    expect(beforeReply).toBeNull();
    expect(homeDb.prepare('SELECT state FROM mail_deliveries').all()).toEqual([{ state: 'cancelled' }]);
    expect(sendInput).toHaveBeenCalledTimes(1);
    expect(sendInput.mock.calls[0][1]).toContain('may no longer watch');
    expect(sendInput.mock.calls[0][1]).not.toContain('Arrived');
    expect(mirrored()).toEqual([]);
  });

  it('refuses the details of a match once the folder is withdrawn, even while the mailbox is answering', async () => {
    waitFor();
    await seconds(20);
    home.arrive(inbox, result());
    await minutes(2);
    const [{ matchId }] = laptop.service.collect(session('one')).items;
    const readMatch = home.service.readMatch.bind(home.service);
    vi.spyOn(home.service, 'readMatch').mockImplementation(async (...args) => {
      const answer = await readMatch(...args);
      access.revoke(device, inbox);
      return answer;
    });
    await expect(laptop.service.readMatch(session('one'), matchId, new AbortController().signal)).rejects.toThrow('may not use');
  });

  it('ends its waits when the home base removes the pairing', async () => {
    const wait = waitFor();
    await seconds(20);
    registry.revokeDevice(device);
    expect(homeWaits()).toMatchObject([{ state: 'cancelled' }]);
    expect(homeDb.prepare('SELECT COUNT(*) AS n FROM mail_device_grants').get()).toEqual({ n: 0 });
    home.arrive(inbox, result());
    await minutes(3);
    expect(stateOf(wait)).toMatchObject({ state: 'cancelled', end: 'permission-lost' });
    expect(sendInput).toHaveBeenCalledTimes(1);
    expect(sendInput.mock.calls[0][1]).toContain('may no longer watch');
    requests = [];
    await minutes(30);
    expect(requests).toEqual([]);
  });

  it('wakes both conversations, or asks a person, but never tells one that nothing came', async () => {
    open('two');
    const [one, two] = [waitFor('one', { expiresAt: Date.now() + 10 * MINUTE }), waitFor('two', { expiresAt: Date.now() + 10 * MINUTE })];
    await seconds(20);
    home.arrive(inbox, result());
    await minutes(20);
    expect(home.store.reviews()).toMatchObject([{ reason: 'two-rules-match' }]);
    expect([stateOf(one).end, stateOf(two).end]).toEqual(['incomplete-check', 'incomplete-check']);
  });

  it('leaves one reader when a folder changes hands', async () => {
    // The laptop used to read this mailbox itself. Its last page is still being fetched when the home base takes over.
    const old = addLiveSource(laptop.store, 'dingley');
    laptop.service.register(session('old'), waitRequest(old, { requestKey: 'old-request', expiresAt: Date.now() + 600 * MINUTE }));
    await seconds(1);
    const late = laptop.store.beginRead(old, Date.now())!;
    laptop.store.setMode(old, 'off', Date.now());
    waitFor();
    await seconds(20);
    expect(laptop.store.commitPage({ scope: late.scope, expectedRev: late.rev, now: Date.now(), page: { rows: [result()], next: { seen: 1 }, complete: true } })).toEqual({ advanced: false });
    const before = laptop.readsOf(old);
    const homeBefore = home.readsOf(inbox);
    laptop.arrive(old, result());
    home.arrive(inbox, result());
    await minutes(5);
    expect(laptop.readsOf(old)).toBe(before);
    expect(home.readsOf(inbox)).toBeGreaterThan(homeBefore);
    expect(laptop.store.readableSources(Date.now())).toEqual([]);
    expect(sendInput.mock.calls.map(([id]) => id)).toEqual(['instance-one']);
  });
});
