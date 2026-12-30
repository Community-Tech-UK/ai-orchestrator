import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Instance } from '../../shared/types/instance.types';
import type { MailEnvelope, MailWatchReceipt } from '../../shared/types/mail-watch.types';
import type { SqliteDriver } from '../db/sqlite-driver';
import { useSqliteTemplate } from '../db/sqlite-template.test-helpers';
import { recordInstanceTurnEnding } from '../instance/instance-turn-ending-state';
import { InstanceAsyncWorkRegistry } from '../instance/instance-async-work-registry';
import { InstanceContinuationRuntime } from '../instance/instance-continuation-runtime';
import { RECIPIENT_GONE_AFTER_MS } from './mail-delivery-store';
import { createMailToolOperations } from './mail-tool-operations';
import { MailWatchHarness } from './mail-watch-harness.test-helpers';
import { mailFolderLabel } from './mail-watch-store';
import { addLiveSource, buildMailWatchTemplate, mail, MINUTE, operator, projectRequest, session, T0, waitRequest } from './mail-watch.test-helpers';

vi.mock('../logging/prompt-injection-log', () => ({ logPromptInjection: vi.fn() }));
const template = useSqliteTemplate(buildMailWatchTemplate);

interface SendOptions { beforeProviderDispatch?: () => void; onProviderInputDelivered?: () => void }

/** Real storage, matching, hand-over and waking. Only the mailbox, the sessions' AI and the clock are invented. */
describe('waiting for an email', () => {
  let db: SqliteDriver;
  let harness: MailWatchHarness;
  let events: EventEmitter;
  let sessions: Map<string, Instance>;
  let runtime: InstanceContinuationRuntime;
  let paused: boolean;
  let source: string;
  const registry = new InstanceAsyncWorkRegistry();
  const notices = vi.fn();
  const settling = vi.fn<(id: string) => void>();
  const sendInput = vi.fn<(id: string, prompt: string, attachments: undefined, options?: SendOptions) => Promise<void>>();
  const delivers = async (_id: string, _prompt: string, _attachments: undefined, options?: SendOptions) => {
    options?.beforeProviderDispatch?.();
    options?.onProviderInputDelivered?.();
  };

  const open = (thread: string, status: Instance['status'] = 'idle'): Instance => {
    const instance = { id: `instance-${thread}`, historyThreadId: thread, parentId: null, launchMode: 'orchestrated', provider: 'claude', sessionId: `s-${thread}`,
      adapterGeneration: 1, status, requestCount: 1, outputBuffer: [] } as unknown as Instance;
    sessions.set(instance.id, instance);
    events.emit('instance:state-changed', { instanceId: instance.id, status });
    return instance;
  };
  const startSessions = () => {
    runtime = new InstanceContinuationRuntime(registry, {
      on: events.on.bind(events), off: events.off.bind(events), getInstance: (id: string) => sessions.get(id),
      waitForInstanceSettled: async (id: string) => { settling(id); return sessions.get(id)!; }, sendInput, emitSystemMessage: notices,
      wakeInstance: async (id: string) => { sessions.get(id)!.status = 'idle'; },
    } as never, () => false, () => paused);
    runtime.start();
    harness.connectSessions(runtime.mail, () => [...sessions.values()]);
  };
  const waitFor = (thread: string, reference: string, key = `request-${reference}`): MailWatchReceipt =>
    harness.service.register(session(thread), waitRequest(source, { requestKey: key, filters: { senders: ['builds@ci.example.test'], reference } }));
  const build = (reference: string, outcome = 'succeeded', extra: Partial<MailEnvelope> = {}) =>
    mail({ key: `mail-${reference}-${outcome}`, subject: `Build ${reference} ${outcome}`, ...extra });
  const woken = () => sendInput.mock.calls.map(([id]) => id);

  beforeEach(async () => {
    vi.useFakeTimers({ now: T0 });
    db = template.open();
    events = new EventEmitter();
    sessions = new Map();
    paused = false;
    notices.mockReset();
    settling.mockReset();
    sendInput.mockReset().mockImplementation(delivers);
    harness = new MailWatchHarness(db, () => paused);
    source = addLiveSource(harness.store);
    startSessions();
    harness.host.start();
    harness.host.startHandingOver();
  });
  afterEach(async () => { runtime.stop(); await harness.host.stop(); db.close(); vi.useRealTimers(); });
  const minutes = (count: number) => vi.advanceTimersByTimeAsync(count * MINUTE);

  it('wakes only the conversation whose build finished, whatever order the results come in', async () => {
    open('one'); open('two'); open('bystander');
    waitFor('one', 'web-4821');
    waitFor('two', 'web-4822');
    await minutes(1);
    harness.arrive(source, build('web-4822', 'failed'), build('web-9999'));
    await minutes(2);
    expect(woken()).toEqual(['instance-two']);
    harness.arrive(source, build('web-4821'));
    await minutes(2);
    expect(woken()).toEqual(['instance-two', 'instance-one']);
    // The prompt is Harness's own words and an opaque reference. Nothing of the email is in it.
    for (const [, prompt] of sendInput.mock.calls) expect(prompt).not.toMatch(/web-48|ci\.example|succeeded|failed/i);
  });

  it('gives the woken session the result, including a failed one, and nothing to anyone else', async () => {
    open('one'); open('two');
    waitFor('one', 'web-4821');
    await minutes(1);
    harness.arrive(source, build('web-4821', 'failed'));
    await minutes(2);
    const { batchId, items } = harness.service.collect(session('one'));
    expect(items).toMatchObject([{ purpose: 'build', state: 'received' }]);
    const read = await harness.service.readMatch(session('one'), items[0].matchId, new AbortController().signal);
    expect(read).toMatchObject({ reference: 'web-4821', buildOutcome: 'failed' });
    expect(read).not.toHaveProperty('messageId');
    await expect(harness.service.readMatch(session('two'), items[0].matchId, new AbortController().signal)).rejects.toThrow('no such email wait');
    expect(() => harness.service.acknowledge(session('two'), { batchId: batchId!, items: [{ matchId: items[0].matchId, outcome: 'handled' }] })).toThrow('no such email wait');
    harness.service.acknowledge(session('one'), { batchId: batchId!, items: [{ matchId: items[0].matchId, outcome: 'handled' }] });
    expect(harness.service.collect(session('one')).items).toEqual([]);
  });

  it('treats a repeated request as the same wait, and wakes once', async () => {
    open('one');
    expect(waitFor('one', 'web-4821').watchId).toBe(waitFor('one', 'web-4821').watchId);
    await minutes(1);
    harness.arrive(source, build('web-4821'), build('web-4821', 'succeeded', { key: 'second-copy' }));
    await minutes(5);
    expect(sendInput).toHaveBeenCalledTimes(1);
  });

  it('says nothing came when the mailbox was fully checked, and says so once', async () => {
    open('one');
    waitFor('one', 'web-4821');
    await minutes(65);
    expect(sendInput).toHaveBeenCalledTimes(1);
    expect(sendInput.mock.calls[0][1]).toContain('Nothing arrived');
    harness.arrive(source, build('web-4821'));
    await minutes(5);
    expect(sendInput).toHaveBeenCalledTimes(1);
  });

  it('never claims that nothing came while the mailbox could not be read', async () => {
    open('one');
    waitFor('one', 'web-4821');
    await minutes(1);
    harness.breakMailbox(source);
    await minutes(70);
    expect(sendInput).toHaveBeenCalledTimes(1);
    expect(sendInput.mock.calls[0][1]).toContain('could not be fully checked');
  });

  it.each([false, true])('reads for a new short wait at once, however long the mailbox had been failing (with a rule on it: %s)', async (ruled) => {
    open('one');
    if (ruled) harness.service.register(operator, projectRequest(source));
    else harness.service.register(session('earlier'), waitRequest(source, { expiresAt: Date.now() + 25 * MINUTE }));
    await minutes(1);
    harness.breakMailbox(source);
    await minutes(26);
    harness.mendMailbox(source);
    harness.service.register(session('one'), waitRequest(source, { requestKey: 'request-short', expiresAt: Date.now() + 5 * MINUTE, urgent: true }));
    harness.arrive(source, build('web-4821'));
    await minutes(1);
    expect(woken()).toEqual(['instance-one']);
  });

  it('stays silent after the wait is cancelled', async () => {
    open('one');
    const wait = waitFor('one', 'web-4821');
    await minutes(1);
    expect(harness.service.cancel(session('one'), wait.watchId).state).toBe('cancelled');
    harness.arrive(source, build('web-4821'));
    await minutes(70);
    expect(sendInput).not.toHaveBeenCalled();
  });

  it('gives up the waits of a session the person stops', async () => {
    const one = open('one');
    const wait = waitFor('one', 'web-4821');
    await minutes(1);
    events.emit('instance:interrupt-requested', { instanceId: one.id, origin: 'renderer-ipc' });
    harness.arrive(source, build('web-4821'));
    await minutes(3);
    expect(harness.service.status(session('one'), wait.watchId).state).toBe('cancelled');
    expect(sendInput).not.toHaveBeenCalled();
  });

  it('keeps the wait when the person only sends a queued message at once, and shows them the news', async () => {
    const one = open('one', 'busy');
    waitFor('one', 'web-4821');
    await minutes(1);
    harness.arrive(source, build('web-4821'));
    await minutes(1);
    events.emit('instance:interrupt-requested', { instanceId: one.id, origin: 'queued-send' });
    events.emit('instance:input-started', { instanceId: one.id, autoContinuation: false });
    await minutes(3);
    expect(sendInput).not.toHaveBeenCalled();
    expect(notices).toHaveBeenCalledTimes(1);
    expect(notices.mock.calls[0][1]).toContain('has arrived');
  });

  it.each(['pause', 'usage-overage'])('keeps the wait when Harness itself interrupts a turn (%s), and still wakes the session once it is free', async (origin) => {
    const one = open('one', 'busy');
    waitFor('one', 'web-4821');
    await minutes(1);
    paused = true;
    events.emit('instance:interrupt-requested', { instanceId: one.id, origin });
    for (const status of ['interrupting', 'idle'] as const) { one.status = status; events.emit('instance:state-changed', { instanceId: one.id, status }); }
    harness.arrive(source, build('web-4821'));
    await minutes(5);
    expect(sendInput).not.toHaveBeenCalled();
    // Harness carries the interrupted turn on by itself: nobody has typed anything.
    paused = false;
    events.emit('instance:input-started', { instanceId: one.id, autoContinuation: true });
    one.requestCount += 1;
    await minutes(3);
    expect(woken()).toEqual(['instance-one']);
    expect(sendInput.mock.calls[0][1]).toContain('Arrived: build result');
  });

  it('wakes the conversation people can see after a message was edited and resent, and closing it ends the wait', async () => {
    const old = open('one');
    waitFor('one', 'web-4821');
    waitFor('one', 'web-4822');
    await minutes(1);
    // Harness keeps the copy it replaced, under the same lasting id.
    old.status = 'superseded';
    old.supersededBy = 'instance-edited';
    const edited = { ...old, id: 'instance-edited', status: 'idle', supersededBy: undefined } as Instance;
    sessions.set(edited.id, edited);
    events.emit('instance:state-changed', { instanceId: edited.id, status: 'idle' });
    harness.arrive(source, build('web-4821'));
    await minutes(3);
    expect(woken()).toEqual(['instance-edited']);
    events.emit('instance:input-started', { instanceId: edited.id, autoContinuation: false });
    sessions.delete(edited.id);
    events.emit('instance:removed', edited.id);
    await minutes(3);
    expect(harness.store.listWatches({ liveOnly: true })).toEqual([]);
  });

  it.each(['retryable', 'empty_result', 'unknown_error', 'truncated_transport', 'max_output'] as const)('still hands over an email when the last turn ended badly but not for good (%s)', async (ending) => {
    const one = open('one');
    waitFor('one', 'web-4821');
    recordInstanceTurnEnding(one.id, ending);
    await minutes(1);
    harness.arrive(source, build('web-4821'));
    await minutes(3);
    expect(woken()).toEqual(['instance-one']);
  });

  it.each(['quota', 'auth', 'billing', 'context_overflow', 'doom_loop'] as const)('holds the email, and says that the session needs a person, after an ending like %s', async (ending) => {
    const one = open('one');
    waitFor('one', 'web-4821');
    recordInstanceTurnEnding(one.id, ending);
    await minutes(1);
    harness.arrive(source, build('web-4821'));
    await minutes(30);
    expect(sendInput).not.toHaveBeenCalled();
    expect(runtime.mail.needsPerson(one.id)).toBe(true);
    // A limit that Harness is already waiting out needs nobody.
    harness.limited.add(one.id);
    expect(runtime.mail.needsPerson(one.id)).toBe(false);
    events.emit('instance:input-started', { instanceId: one.id, autoContinuation: false });
    await minutes(3);
    expect(notices).toHaveBeenCalledTimes(1);
  });

  it('gives up the waits when the person stops a loop running in the session', async () => {
    const one = open('one');
    const wait = waitFor('one', 'web-4821');
    events.emit('instance:interrupt-requested', { instanceId: one.id, origin: 'loop-stop' });
    expect(harness.service.status(session('one'), wait.watchId).state).toBe('cancelled');
  });

  it('shows that a wait has ended, without starting a turn, when the person wrote before the session could be told', async () => {
    const one = open('one', 'busy');
    waitFor('one', 'web-4821');
    await minutes(65);
    expect(sendInput).not.toHaveBeenCalled();
    events.emit('instance:input-started', { instanceId: one.id, autoContinuation: false });
    one.status = 'idle';
    events.emit('instance:state-changed', { instanceId: one.id, status: 'idle' });
    await minutes(3);
    expect(sendInput).not.toHaveBeenCalled();
    expect(notices.mock.calls.map(([, text]) => text)).toEqual([expect.stringContaining('has ended without one')]);
  });

  it('tells the person everything that ended, and never that nothing came when the mailbox could not be read', async () => {
    const one = open('one', 'busy');
    waitFor('one', 'web-4821');
    waitFor('one', 'web-4822');
    await minutes(1);
    harness.arrive(source, build('web-4821'));
    await minutes(2);
    harness.breakMailbox(source);
    await minutes(75);
    events.emit('instance:input-started', { instanceId: one.id, autoContinuation: false });
    await minutes(3);
    expect(sendInput).not.toHaveBeenCalled();
    const told = notices.mock.calls.map(([, text]) => text as string).join('\n');
    expect(told).toContain('has arrived');
    expect(told).toContain('Harness can\'t say whether it came');
    expect(told).not.toContain('ended without one');
  });

  it('shows the match without starting a turn once the person has written something else', async () => {
    const one = open('one');
    waitFor('one', 'web-4821');
    await minutes(1);
    events.emit('instance:input-started', { instanceId: one.id, autoContinuation: false });
    harness.arrive(source, build('web-4821'));
    await minutes(2);
    expect(sendInput).not.toHaveBeenCalled();
    expect(notices).toHaveBeenCalledTimes(1);
    expect(notices.mock.calls[0][1]).toContain('has arrived');
    // Nothing is lost: the session finds it when asked.
    expect(harness.service.collect(session('one')).items).toHaveLength(1);
  });

  it.each(['asks about the wait', 'lists its waits', 'repeats the request'])('wakes the session again once it %s in the turn the person started', async (how) => {
    const one = open('one');
    const tools = createMailToolOperations({ host: () => harness.host, callerOf: () => session('one') });
    const ask = () => tools.wait(one.id, { requestKey: 'request-web-4821', mailbox: harness.store.getSource(source)!.label, purpose: 'build',
      filters: { senders: ['builds@ci.example.test'], reference: 'web-4821' }, waitMinutes: 60 } as never) as { watchId: string };
    const { watchId } = ask();
    await minutes(1);
    events.emit('instance:input-started', { instanceId: one.id, autoContinuation: false });
    if (how === 'asks about the wait') tools.status(one.id, { watchId });
    else if (how === 'lists its waits') expect(tools.status(one.id, {})).toMatchObject({ waits: [{ watchId, state: 'watching' }] });
    else expect(ask().watchId).toBe(watchId);
    harness.arrive(source, build('web-4821'));
    await minutes(2);
    expect(woken()).toEqual([one.id]);
    expect(notices).not.toHaveBeenCalled();
  });

  it('does not count a different, new wait as asking about the earlier one', async () => {
    const one = open('one');
    waitFor('one', 'web-4821');
    await minutes(1);
    events.emit('instance:input-started', { instanceId: one.id, autoContinuation: false });
    waitFor('one', 'web-4822');
    harness.arrive(source, build('web-4821'));
    await minutes(2);
    expect(sendInput).not.toHaveBeenCalled();
    expect(notices).toHaveBeenCalledTimes(1);
  });

  it('waits for a busy session, a provider limit and "Pause everything", then delivers once', async () => {
    const one = open('one', 'busy');
    waitFor('one', 'web-4821');
    await minutes(1);
    harness.arrive(source, build('web-4821'));
    await minutes(3);
    expect(sendInput).not.toHaveBeenCalled();
    harness.limited.add(one.id);
    one.status = 'idle';
    events.emit('instance:state-changed', { instanceId: one.id, status: 'idle' });
    await minutes(3);
    expect(sendInput).not.toHaveBeenCalled();
    harness.limited.clear();
    paused = true;
    await minutes(3);
    expect(sendInput).not.toHaveBeenCalled();
    paused = false;
    await minutes(3);
    expect(sendInput).toHaveBeenCalledTimes(1);
  });

  it('tries a refused hand-over once a minute, however often the refusal itself updates the session, and at once after a real change', async () => {
    const one = open('one');
    waitFor('one', 'web-4821');
    await minutes(1);
    sendInput.mockImplementation(async (id) => { setTimeout(() => events.emit('instance:batch-update', { updates: [{ instanceId: id, status: 'idle' }] }), 50); });
    harness.arrive(source, build('web-4821'));
    await minutes(5);
    expect(sendInput.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(sendInput.mock.calls.length).toBeLessThanOrEqual(5);
    const tried = sendInput.mock.calls.length;
    sendInput.mockImplementation(delivers);
    one.requestCount += 1;
    events.emit('instance:batch-update', { updates: [{ instanceId: one.id, status: 'idle' }] });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sendInput).toHaveBeenCalledTimes(tried + 1);
    expect(harness.service.collect(session('one')).items).toHaveLength(1);
  });

  it.each(['the email', 'the news that none came'])('keeps %s back while the conversation is being shortened, and hands it over once afterwards', async (news) => {
    const one = open('one');
    waitFor('one', 'web-4821');
    await minutes(1);
    harness.compacting.add(one.id);
    if (news === 'the email') harness.arrive(source, build('web-4821'));
    else await vi.advanceTimersByTimeAsync(24 * 60 * 60_000);
    await minutes(5);
    expect(sendInput).not.toHaveBeenCalled();
    harness.compacting.clear();
    await minutes(3);
    expect(sendInput).toHaveBeenCalledTimes(1);
  });

  it('shows a person who has written since their notice only once the conversation has been shortened', async () => {
    const one = open('one');
    waitFor('one', 'web-4821');
    await minutes(1);
    events.emit('instance:input-started', { instanceId: one.id, autoContinuation: false });
    harness.compacting.add(one.id);
    harness.arrive(source, build('web-4821'));
    await minutes(5);
    expect(notices).not.toHaveBeenCalled();
    harness.compacting.clear();
    await minutes(3);
    expect(notices).toHaveBeenCalledTimes(1);
    expect(sendInput).not.toHaveBeenCalled();
  });

  it('takes an email back when shortening starts just before it is sent', async () => {
    const one = open('one');
    waitFor('one', 'web-4821');
    await minutes(1);
    settling.mockImplementationOnce(() => { harness.compacting.add(one.id); });
    harness.arrive(source, build('web-4821'));
    await minutes(3);
    expect(sendInput).not.toHaveBeenCalled();
    harness.compacting.clear();
    await minutes(3);
    expect(sendInput).toHaveBeenCalledTimes(1);
  });

  it('doesn\'t wake a session whose account is already used up, and hands the email over once that lifts', async () => {
    const one = open('one', 'hibernated');
    waitFor('one', 'web-4821');
    await minutes(1);
    harness.accountLimited.add(one.id);
    harness.arrive(source, build('web-4821'));
    await minutes(20);
    expect(sendInput).not.toHaveBeenCalled();
    expect(one.status).toBe('hibernated');
    expect(runtime.mail.needsPerson(one.id)).toBe(false);
    harness.accountLimited.clear();
    await minutes(2);
    expect(sendInput).toHaveBeenCalledTimes(1);
    expect(harness.service.collect(session('one')).items).toHaveLength(1);
  });

  describe('when Harness restarts a chat under a new lasting id', () => {
    /** What compacting does to the open session. */
    const compact = (one: Instance) => {
      const before = one.historyThreadId;
      Object.assign(one, { historyThreadId: `${before}-compacted`, sessionId: 'fresh', requestCount: one.requestCount + 1 });
      events.emit('instance:state-changed', { instanceId: one.id, status: 'idle' });
      runtime.mail.conversationMoved(before, one.historyThreadId);
    };

    it('still wakes it for an email that arrives afterwards, and for one that had already arrived', async () => {
      const one = open('one');
      const wait = waitFor('one', 'web-4821');
      const busy = open('two', 'busy');
      waitFor('two', 'web-4822');
      await minutes(1);
      compact(one);
      expect(runtime.mail.ownsWait(one.id)).toBe(true);
      expect(harness.service.status(session('one-compacted'), wait.watchId).state).toBe('watching');
      harness.arrive(source, build('web-4821'), build('web-4822'));
      await minutes(2);
      expect(woken()).toEqual([one.id]);
      busy.status = 'idle';
      compact(busy);
      await minutes(2);
      expect(woken()).toEqual([one.id, busy.id]);
      expect(harness.service.collect(session('two-compacted')).items).toHaveLength(1);
    });

    it('leaves an email it was already given readable', async () => {
      const one = open('one');
      waitFor('one', 'web-4821');
      await minutes(1);
      harness.arrive(source, build('web-4821'));
      await minutes(2);
      const [{ matchId }] = harness.service.collect(session('one')).items;
      compact(one);
      expect(await harness.service.readMatch(session('one-compacted'), matchId, new AbortController().signal)).toMatchObject({ reference: 'web-4821' });
    });

    it('still says that nothing came', async () => {
      const one = open('one');
      waitFor('one', 'web-4821');
      await minutes(1);
      compact(one);
      await minutes(70);
      expect(woken()).toEqual([one.id]);
    });

    it('gives an email that had arrived to James at once when a person started the session again from nothing', async () => {
      const one = open('one', 'busy');
      waitFor('one', 'web-4821');
      await minutes(1);
      harness.arrive(source, build('web-4821'));
      await minutes(2);
      one.historyThreadId = 'one-again';
      one.status = 'idle';
      runtime.mail.conversationEnded('one');
      await minutes(2);
      expect(sendInput).not.toHaveBeenCalled();
      expect(harness.store.reviews()).toMatchObject([{ reason: 'recipient-gone' }]);
    });
  });

  it.each(['error', 'failed', 'cancelled'] as const)('says that a session in state "%s" needs a person, and hands the email over once it runs again', async (status) => {
    const one = open('one');
    waitFor('one', 'web-4821');
    await minutes(1);
    one.status = status;
    harness.arrive(source, build('web-4821'));
    await minutes(20);
    expect(sendInput).not.toHaveBeenCalled();
    expect(runtime.mail.needsPerson(one.id)).toBe(true);
    one.status = 'idle';
    events.emit('instance:state-changed', { instanceId: one.id, status: 'idle' });
    await minutes(1);
    expect(runtime.mail.needsPerson(one.id)).toBe(false);
    expect(sendInput).toHaveBeenCalledTimes(1);
  });

  it('doesn\'t look again for every update from a busy session', async () => {
    const one = open('one', 'busy');
    waitFor('one', 'web-4821');
    await minutes(1);
    harness.arrive(source, build('web-4821'));
    await minutes(2);
    const due = vi.spyOn(harness.deliveries, 'dueSessions');
    for (let update = 0; update < 300; update += 1) {
      events.emit('instance:batch-update', { updates: [{ instanceId: one.id, status: 'busy' }] });
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(due.mock.calls.length).toBeLessThan(5);
  });

  it('never tells an agent that a paused folder, or a paused Harness, is being checked', async () => {
    open('one');
    const tools = createMailToolOperations({ host: () => harness.host, callerOf: () => session('one') });
    const ask = (requestKey: string) => tools.wait('instance-one', { requestKey: `request-${requestKey}`, mailbox: harness.store.getSource(source)!.label, purpose: 'build',
      filters: { senders: ['builds@ci.example.test'], reference: requestKey }, waitMinutes: 60 } as never) as { watchId: string; state: string; meaning: string };
    const status = (watchId: string) => tools.status('instance-one', { watchId }) as { state: string; meaning: string };
    const mailbox = () => (tools.status('instance-one', {}) as { mailboxes: object[] }).mailboxes;
    const first = ask('web-1');
    await minutes(1);
    expect(status(first.watchId)).toMatchObject({ state: 'watching' });
    expect(mailbox()).toMatchObject([{ working: true }]);

    harness.store.setSourcePaused(source, true, Date.now());
    const second = ask('web-2');
    expect(second).toMatchObject({ state: 'paused', meaning: expect.stringContaining('paused this mailbox folder') as string });
    expect(harness.store.receipt(second.watchId)?.state).toBe('pending');
    expect(status(first.watchId)).toMatchObject({ state: 'paused' });
    expect(mailbox()).toMatchObject([{ working: false, paused: true }]);

    harness.store.setSourcePaused(source, false, Date.now());
    harness.runtime.wake();
    await minutes(2);
    expect(status(second.watchId)).toMatchObject({ state: 'watching' });
    harness.breakMailbox(source);
    await minutes(3);
    expect(status(first.watchId)).toMatchObject({ state: 'pending', meaning: expect.stringContaining('can\'t reach it') as string });
    expect(mailbox()).toMatchObject([{ working: false }]);
    harness.mendMailbox(source);
    await minutes(10);
    expect(status(first.watchId)).toMatchObject({ state: 'watching' });

    paused = true;
    expect(ask('web-3')).toMatchObject({ state: 'paused', meaning: expect.stringContaining('Harness is paused') as string });
    expect(mailbox()).toMatchObject([{ working: false, paused: true }]);
  });

  it.each(['given to the other account', 'swapped with the other account'])('waits on the account that has the name today, after a connection\'s name is %s', async (how) => {
    const one = open('one');
    const tools = createMailToolOperations({ host: () => harness.host, callerOf: () => session('one') });
    const add = (account: string, name: string) => {
      const connectorId = `connector-${account}`;
      harness.connectionNames.set(connectorId, name);
      const scopeRef = harness.store.addSource({ provider: 'graph', connectorId, accountKey: `account-${account}`, mailboxAddress: `me@${account}.example.test`, folderId: 'inbox', label: mailFolderLabel(name, 'Inbox') }, Date.now());
      harness.store.setMode(scopeRef, 'live', Date.now());
      return scopeRef;
    };
    const community = add('community', 'work');
    if (how.startsWith('swapped')) add('comtech', 'other');
    harness.connectionNames.set('connector-community', 'renamed');
    harness.connectionNames.set('connector-comtech', 'work');
    const comtech = harness.store.listSources().find(({ label, scopeRef }) => label === 'work: Inbox' && scopeRef !== community)?.scopeRef ?? add('comtech', 'work');
    expect(harness.store.getSource(community)!.label).toBe('renamed: Inbox');

    const ask = (mailbox: string, reference: string) => tools.wait(one.id, { requestKey: `request-${reference}`, mailbox, purpose: 'build', filters: { senders: ['builds@ci.example.test'], reference }, waitMinutes: 60 } as never) as { watchId: string; mailbox: string };
    const { watchId, mailbox } = ask('work: Inbox', 'web-4821');
    expect(mailbox).toBe('work: Inbox');
    expect(harness.store.getWatch(watchId)!.source_id).toBe(comtech);
    expect(harness.store.getWatch(ask('renamed: Inbox', 'web-4822').watchId)!.source_id).toBe(community);
  });

  it('refuses a mailbox name that two folders share, and keeps the last name once a connection has gone', () => {
    open('one');
    const tools = createMailToolOperations({ host: () => harness.host, callerOf: () => session('one') });
    for (const account of ['community', 'comtech']) {
      const scopeRef = harness.store.addSource({ provider: 'graph', connectorId: `connector-${account}`, accountKey: `account-${account}`, mailboxAddress: `me@${account}.example.test`, folderId: 'inbox', label: mailFolderLabel('work', 'Inbox') }, Date.now());
      harness.store.setMode(scopeRef, 'live', Date.now());
      expect(harness.store.getSource(scopeRef)!.label).toBe('work: Inbox');
    }
    expect(() => tools.wait('instance-one', { requestKey: 'request-web-4821', mailbox: 'Work: Inbox', purpose: 'build', filters: { senders: ['builds@ci.example.test'], reference: 'web-4821' }, waitMinutes: 60 } as never)).toThrow('Two mailbox folders are called work: Inbox');
    expect(tools.status('instance-one', {})).toMatchObject({ waits: [] });
  });

  it('never sends a working session to collect a match it has not been given yet', async () => {
    const one = open('one', 'busy');
    const tools = createMailToolOperations({ host: () => harness.host, callerOf: () => session('one') });
    const { watchId } = waitFor('one', 'web-4821');
    await minutes(1);
    expect(tools.matches(one.id)).toEqual({ batchId: null, matches: [] });
    harness.arrive(source, build('web-4821'));
    await minutes(2);
    const soon = 'once this turn has finished';
    expect(tools.status(one.id, { watchId })).toMatchObject({ state: 'matched', meaning: expect.stringContaining(soon) as string });
    expect(tools.matches(one.id)).toMatchObject({ matches: [], note: expect.stringContaining(soon) as string });
    one.status = 'idle';
    events.emit('instance:state-changed', { instanceId: one.id, status: 'idle' });
    await minutes(2);
    expect(woken()).toEqual([one.id]);
    expect(tools.matches(one.id)).toMatchObject({ matches: [{ purpose: 'build' }] });
  });

  it('tells the session when the connection to its mailbox goes after the email was found', async () => {
    const one = open('one', 'busy');
    waitFor('one', 'web-4821');
    await minutes(1);
    harness.arrive(source, build('web-4821'));
    await minutes(2);
    harness.refused.add(source);
    await minutes(2);
    one.status = 'idle';
    events.emit('instance:state-changed', { instanceId: one.id, status: 'idle' });
    await minutes(2);
    expect(sendInput).toHaveBeenCalledTimes(1);
    expect(sendInput.mock.calls[0][1]).toContain('Stopped');
    expect(runtime.mail.ownsWait(one.id)).toBe(false);
  });

  it('wakes a sleeping session', async () => {
    open('one', 'hibernated');
    waitFor('one', 'web-4821');
    await minutes(1);
    harness.arrive(source, build('web-4821'));
    await minutes(2);
    expect(woken()).toEqual(['instance-one']);
  });

  it('delivers after a restart to the reopened conversation, not to a new one', async () => {
    open('one');
    waitFor('one', 'web-4821');
    await minutes(1);
    runtime.stop();
    await harness.host.stop();
    sessions.clear();
    harness.arrive(source, build('web-4821'));
    // A new process over the same saved data.
    harness = harness.restart();
    startSessions();
    harness.host.start();
    harness.host.startHandingOver();
    open('unrelated');
    await minutes(3);
    expect(sendInput).not.toHaveBeenCalled();
    open('one');
    await minutes(3);
    expect(woken()).toEqual(['instance-one']);
  });

  it('asks a person when the conversation never comes back', async () => {
    open('one');
    const gone = waitFor('one', 'web-4821');
    await minutes(1);
    sessions.clear();
    harness.arrive(source, build('web-4821'));
    await minutes(2);
    expect(harness.store.reviews()).toEqual([]);
    vi.setSystemTime(Date.now() + RECIPIENT_GONE_AFTER_MS);
    await minutes(2);
    expect(harness.store.reviews()).toMatchObject([{ reason: 'recipient-gone' }]);
    // Given to another session's wait, it leaves nothing on its way to the one that has gone.
    open('two');
    const other = harness.service.register(session('two'), waitRequest(source, { requestKey: 'request-two', expiresAt: Date.now() + 60 * MINUTE }));
    harness.host.deliveries.resolveReview(harness.store.reviews()[0].matchId, { action: 'send', watchId: other.watchId }, Date.now());
    expect(harness.store.receipt(gone.watchId)?.state).toBe('cancelled');
    expect(harness.store.receipt(other.watchId)?.state).toBe('matched');
    expect(sendInput).not.toHaveBeenCalled();
  });

  it('closes the waits of a session that is closed on purpose', async () => {
    const one = open('one');
    waitFor('one', 'web-4821');
    await minutes(1);
    sessions.delete(one.id);
    events.emit('instance:removed', one.id);
    await minutes(2);
    expect(harness.store.listWatches({ liveOnly: true })).toEqual([]);
  });

  it('asks a person about an email that was found for a session that is then closed', async () => {
    const one = open('one', 'busy');
    waitFor('one', 'web-4821');
    await minutes(1);
    harness.arrive(source, build('web-4821'));
    await minutes(2);
    sessions.delete(one.id);
    events.emit('instance:removed', one.id);
    await minutes(2);
    expect(sendInput).not.toHaveBeenCalled();
    expect(harness.store.reviews()).toMatchObject([{ reason: 'recipient-gone' }]);
  });

  it('wakes everyone else while one session takes for ever to answer', async () => {
    open('one'); open('two');
    waitFor('one', 'web-4821');
    waitFor('two', 'web-4822');
    await minutes(1);
    sendInput.mockImplementationOnce(async (_id, _prompt, _attachments, options) => { options?.beforeProviderDispatch?.(); await new Promise(() => undefined); });
    harness.arrive(source, build('web-4821'));
    await minutes(2);
    harness.arrive(source, build('web-4822'));
    await minutes(2);
    expect(woken()).toEqual(['instance-one', 'instance-two']);
    const reads = harness.readsOf(source);
    waitFor('three', 'web-4823');
    await minutes(3);
    expect(harness.readsOf(source)).toBeGreaterThan(reads);
  });

  it('tells a session at once that emails may have been missed, instead of leaving it waiting', async () => {
    open('one');
    const wait = waitFor('one', 'web-4821');
    await minutes(1);
    harness.overfill(source);
    await minutes(2);
    expect(harness.service.status(session('one'), wait.watchId)).toMatchObject({ state: 'expired', end: 'incomplete-check' });
    expect(sendInput).toHaveBeenCalledTimes(1);
    expect(sendInput.mock.calls[0][1]).toContain('could not be fully checked');
  });

  it('keeps going, slowly, while nothing can be saved, and carries on when it can', async () => {
    open('one');
    waitFor('one', 'web-4821');
    await minutes(1);
    const commit = vi.spyOn(harness.store, 'commitPage').mockImplementation(() => { throw new Error('disk is full'); });
    const record = vi.spyOn(harness.store, 'recordFailure').mockImplementation(() => { throw new Error('disk is full'); });
    const before = harness.readsOf(source);
    await minutes(10);
    expect(harness.readsOf(source) - before).toBeLessThan(12);
    commit.mockRestore();
    record.mockRestore();
    harness.arrive(source, build('web-4821'));
    await minutes(16);
    expect(woken()).toEqual(['instance-one']);
  });

  it('takes few turns while its own records can\'t be read', async () => {
    open('one');
    waitFor('one', 'web-4821');
    await minutes(1);
    const due = vi.spyOn(harness.store, 'expireDue').mockImplementation(() => { throw new Error('disk is full'); });
    await minutes(10);
    expect(due.mock.calls.length).toBeLessThan(20);
    due.mockRestore();
    harness.arrive(source, build('web-4821'));
    await minutes(3);
    expect(woken()).toEqual(['instance-one']);
  });

  it('never sends twice when it can’t tell whether the message arrived, and accepts the conversation as proof', async () => {
    const one = open('one');
    waitFor('one', 'web-4821');
    await minutes(1);
    sendInput.mockImplementation(async (_id, _prompt, _attachments, options) => { options?.beforeProviderDispatch?.(); throw new Error('connection dropped'); });
    harness.arrive(source, build('web-4821'));
    await minutes(5);
    expect(sendInput).toHaveBeenCalledTimes(1);
    expect(harness.store.reviews()).toMatchObject([{ reason: 'delivery-uncertain' }]);
    one.outputBuffer.push(
      { id: 'u', timestamp: 0, type: 'user', content: sendInput.mock.calls[0][1], metadata: { internalInput: { source: 'mail-match' } } } as never,
      { id: 'a', timestamp: 0, type: 'assistant', content: 'Thanks.' } as never,
    );
    events.emit('instance:state-changed', { instanceId: one.id, status: 'idle' });
    await minutes(1);
    expect(harness.store.reviews()).toEqual([]);
    expect(sendInput).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['the person', { type: 'user' }], ['Harness', { type: 'system', metadata: { internalInput: { source: 'waiting-check-in' } } }],
  ])('doesn\'t take an answer to a later message from %s as proof', async (_who, later) => {
    const one = open('one');
    waitFor('one', 'web-4821');
    await minutes(1);
    sendInput.mockImplementation(async (_id, _prompt, _attachments, options) => { options?.beforeProviderDispatch?.(); throw new Error('connection dropped'); });
    harness.arrive(source, build('web-4821'));
    await minutes(5);
    one.outputBuffer.push(
      { id: 'u', timestamp: 0, type: 'system', content: sendInput.mock.calls[0][1], metadata: { internalInput: { source: 'mail-match' } } } as never,
      { id: 'v', timestamp: 0, content: 'Carry on.', ...later } as never, { id: 'a', timestamp: 0, type: 'assistant', content: 'Done.' } as never,
    );
    events.emit('instance:state-changed', { instanceId: one.id, status: 'idle' });
    await minutes(2);
    expect(harness.store.reviews()).toMatchObject([{ reason: 'delivery-uncertain' }]);
  });

  it('offers it again when the message certainly was not sent', async () => {
    open('one');
    waitFor('one', 'web-4821');
    await minutes(1);
    sendInput.mockImplementationOnce(async () => { throw new Error('provider not ready'); });
    harness.arrive(source, build('web-4821'));
    await minutes(5);
    expect(sendInput).toHaveBeenCalledTimes(2);
    expect(harness.store.reviews()).toEqual([]);
  });

  it('offers it again when something else wakes the hand-over during a send that is then refused', async () => {
    open('one');
    open('two');
    waitFor('one', 'web-4821');
    await minutes(1);
    sendInput.mockImplementationOnce(async () => {
      waitFor('two', 'web-4822');
      harness.runtime.wake();
      await new Promise((resolve) => setTimeout(resolve, 3_000));
      throw new Error('refused before it was sent');
    });
    harness.arrive(source, build('web-4821'));
    await minutes(5);
    expect(sendInput).toHaveBeenCalledTimes(2);
    expect(harness.service.collect(session('one')).items).toHaveLength(1);
  });

  it('lets ordinary check-ins carry on while a paused folder holds an email back', async () => {
    const one = open('one', 'busy');
    waitFor('one', 'web-4821');
    await minutes(1);
    harness.arrive(source, build('web-4821'));
    await minutes(2);
    expect(runtime.mail.ownsWait(one.id)).toBe(true);
    harness.store.setSourcePaused(source, true, Date.now());
    expect(runtime.mail.ownsWait(one.id)).toBe(false);
  });

  it('stops ordinary check-ins only while the wait can really wake the session', async () => {
    const one = open('one');
    expect(runtime.mail.ownsWait(one.id)).toBe(false);
    const wait = waitFor('one', 'web-4821');
    expect(runtime.mail.ownsWait(one.id)).toBe(false);
    await minutes(1);
    expect(runtime.mail.ownsWait(one.id)).toBe(true);
    harness.breakMailbox(source);
    await minutes(8);
    expect(runtime.mail.ownsWait(one.id)).toBe(false);
    harness.mendMailbox(source);
    await minutes(16);
    expect(runtime.mail.ownsWait(one.id)).toBe(true);
    harness.service.cancel(session('one'), wait.watchId);
    expect(runtime.mail.ownsWait(one.id)).toBe(false);
  });

  it('keeps two mailboxes apart when both receive the same build reference', async () => {
    const other = addLiveSource(harness.store, 'community');
    open('one'); open('two');
    waitFor('one', 'web-4821');
    harness.service.register(session('two'), waitRequest(other, { requestKey: 'community-1', filters: { reference: 'web-4821' } }));
    await minutes(1);
    harness.arrive(other, build('web-4821'));
    await minutes(2);
    expect(woken()).toEqual(['instance-two']);
    harness.breakMailbox(other);
    harness.arrive(source, build('web-4821'));
    await minutes(2);
    expect(woken()).toEqual(['instance-two', 'instance-one']);
  });

  it('reads a folder once a minute whether one session waits or twenty', async () => {
    open('one');
    waitFor('one', 'web-1000');
    await minutes(10);
    const single = harness.readsOf(source);
    for (let index = 1; index < 20; index += 1) waitFor(`many-${index}`, `web-10${10 + index}`);
    await minutes(10);
    // The first of the new waits brings one read forward. After that the pace is the same.
    expect(harness.readsOf(source) - single).toBeLessThanOrEqual(single + 1);
  });

  it.each([
    ['no filter at all', { filters: {} }, 'Say which messages to match'],
    ['a build without its reference', { filters: { senders: ['builds@ci.example.test'] } }, 'exact reference'],
    ['looking back without a reference', { purpose: 'reply' as const, filters: { senders: ['ann@customer.test'] }, lookBackSeconds: 60 }, 'exact reference'],
    ['no end time', { expiresAt: undefined }, 'end time'],
  ])('refuses a wait with %s, which could wake the session for the wrong email', (_name, overrides, reason) => {
    open('one');
    expect(() => harness.service.register(session('one'), waitRequest(source, overrides))).toThrow(reason);
    expect(harness.store.listWatches({ ownerKey: 'one' })).toEqual([]);
  });

  it('refuses a mailbox the session may not use, and hides a possible sign-in code', async () => {
    open('one');
    harness.refused.add(source);
    expect(() => waitFor('one', 'web-4821')).toThrow('may not use that mailbox');
    harness.refused.clear();
    waitFor('one', 'web-4821');
    await minutes(1);
    harness.arrive(source, build('web-4821', 'verification code PLACEHOLDER'));
    await minutes(2);
    expect(sendInput).not.toHaveBeenCalled();
    expect(harness.store.reviews()).toMatchObject([{ reason: 'possible-sign-in-code' }]);
    // Dismissing it does not make it true that nothing came.
    harness.host.deliveries.resolveReview(harness.store.reviews()[0].matchId, { action: 'dismiss' }, Date.now());
    await minutes(65);
    expect(sendInput).toHaveBeenCalledTimes(1);
    expect(sendInput.mock.calls[0][1]).not.toContain('Nothing arrived');
  });

  describe('when one email fits more than one wait', () => {
    const told = (thread: string) => sendInput.mock.calls.filter(([id]) => id === `instance-${thread}`).map(([, prompt]) => prompt).join();
    const broad = (thread: string, key = 'request-broad') =>
      harness.service.register(session(thread), waitRequest(source, { requestKey: key, purpose: 'reply', filters: { senders: ['builds@ci.example.test'] } }));

    it('never tells the wait that lost to a narrower one that nothing came', async () => {
      open('one'); open('two');
      waitFor('one', 'web-4821');
      broad('two');
      await minutes(1);
      harness.arrive(source, build('web-4821'));
      await minutes(65);
      expect(told('one')).toContain('Arrived');
      expect(told('two')).toContain('Not known');
    });

    it('says the same to one session with two waits', async () => {
      const one = open('one');
      waitFor('one', 'web-4821');
      broad('one');
      await minutes(1);
      harness.arrive(source, build('web-4821'));
      await minutes(2);
      // The turn that the first message started.
      one.requestCount += 1;
      await minutes(65);
      expect(told('one')).toContain('Arrived');
      expect(told('one')).toContain('Not known');
      expect(told('one')).not.toContain('Nothing arrived');
    });

    it('and to the one James did not choose', async () => {
      open('one'); open('two');
      const { watchId } = broad('one');
      broad('two');
      await minutes(1);
      harness.arrive(source, build('web-4821'));
      await minutes(2);
      harness.host.deliveries.resolveReview(harness.store.reviews()[0].matchId, { action: 'send', watchId }, Date.now());
      harness.runtime.wake();
      await minutes(65);
      expect(told('one')).toContain('Arrived');
      expect(told('two')).toContain('Not known');
    });
  });

  it('will not open a matched email whose subject has come to look like a sign-in message', async () => {
    open('one');
    waitFor('one', 'web-4821');
    await minutes(1);
    harness.arrive(source, build('web-4821'));
    await minutes(2);
    const [{ matchId }] = harness.service.collect(session('one')).items;
    harness.mailboxes.mail.get(source)![0].subject = 'Build web-4821 verification code PLACEHOLDER';
    await expect(harness.service.readMatch(session('one'), matchId, new AbortController().signal)).rejects.toThrow('sign-in code');
  });
});
