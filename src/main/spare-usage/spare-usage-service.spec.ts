import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NO_STORE_NOTE, PASS_DEBOUNCE_MS } from './spare-usage-service';
import { FORCED_READING_INTERVAL_MS } from './spare-usage-constants';
import { Harness, MIN, profile, reading } from './spare-usage-service.test-helpers';

let h: Harness;

beforeEach(() => {
  vi.useFakeTimers();
  h = new Harness();
});
afterEach(() => {
  h.close();
  vi.useRealTimers();
});

describe('spare usage service: when nothing may start', () => {
  it('claims nothing and reads no queue or ticket with every switch off, whatever the readings say', async () => {
    h.profiles = [profile('claude', 'legacy', { useSpareUsage: false }), profile('codex', 'acct-2', { useSpareUsage: false })];
    h.approve(1, 2);
    await h.open();
    h.roomyClaude();
    h.setReading(reading('codex', 'acct-2', { used: 5, hoursToReset: 2, takenAt: h.now }));
    h.emitReading(reading('claude', null, { used: 0, hoursToReset: 1, takenAt: h.now }));
    await h.service.pass();
    expect(h.started).toEqual([]);
    expect(h.claims.list()).toEqual([]);
    expect(h.queueReads).toEqual([]);
    expect(h.ticketReads).toEqual([]);
    expect(h.refreshes).toEqual([]);
  });

  it('starts nothing in the first 30 minutes after Harness opens, then starts', async () => {
    h.approve(1);
    await h.service.start();
    h.roomyClaude();
    await h.service.pass();
    expect(h.service.accountStatuses()[0].decision.reason).toBe('in-use');
    h.advance(29 * MIN);
    h.roomyClaude();
    await h.service.pass();
    expect(h.started).toHaveLength(0);
    h.advance(1 * MIN);
    h.roomyClaude();
    await h.service.pass();
    expect(h.started).toHaveLength(1);
  });

  it('does nothing and says so when the claim table is not available', async () => {
    h.approve(1);
    await h.open();
    h.roomyClaude();
    h.claimsAvailable = false;
    await h.service.pass();
    expect(h.started).toEqual([]);
    expect(h.queueReads).toEqual([]);
    expect(h.service.accountStatuses()[0]).toMatchObject({ noTicketStore: true });
    expect(NO_STORE_NOTE).toMatch(/spare time claims/);
    expect(await h.service.stopTicket('lin-ORC-1')).toEqual({ kind: 'refused', reason: NO_STORE_NOTE });
  });

  it('starts nothing while "Pause everything" or the workload check is closed, and says which', async () => {
    h.approve(1);
    await h.open();
    h.roomyClaude();
    h.admissionClosed = 'Everything is paused.';
    await h.service.pass();
    expect(h.started).toEqual([]);
    expect(h.queueReads).toEqual([]);
    expect(h.service.accountStatuses()[0].held).toEqual({ reason: 'Everything is paused.' });
    h.admissionClosed = null;
    await h.service.pass();
    expect(h.started).toHaveLength(1);
    expect(h.service.accountStatuses()[0].held).toBeNull();
  });

  it('keeps a never-use account from starting anything', async () => {
    h.rules = { never: [{ provider: 'claude', accountId: 'legacy' }], last: [] };
    h.approve(1);
    await h.open();
    h.roomyClaude();
    await h.service.pass();
    expect(h.started).toEqual([]);
    expect(h.service.accountStatuses()[0].decision.reason).toBe('account-not-allowed');
  });

  it('starts nothing on any account while paid extra credits are allowed', async () => {
    h.profiles = [profile('claude', 'legacy'), profile('codex', 'acct-2')];
    h.approve(1, 2);
    await h.open();
    h.paidCredits = true;
    h.roomyClaude();
    h.setReading(reading('codex', 'acct-2', { takenAt: h.now - MIN }));
    await h.service.pass();
    expect(h.started).toEqual([]);
    expect(h.queueReads).toEqual([]);
    expect(h.service.accountStatuses().map((status) => status.decision.reason)).toEqual(['paid-credits-on', 'paid-credits-on']);
  });
});

describe('spare usage service: readings', () => {
  it('does not treat a header reading as a fresh weekly figure, and a header reading asks for no pass', async () => {
    h.approve(1);
    await h.open();
    h.emitReading(reading('claude', null, { takenAt: h.now - 20 * MIN }));
    const asked = vi.spyOn(h.service, 'requestPass');
    h.emitReading(reading('claude', null, { takenAt: h.now, source: 'header' }));
    expect(asked).not.toHaveBeenCalled();
    await h.service.pass();
    expect(h.started).toEqual([]);
    expect(h.service.accountStatuses()[0].decision.reason).toBe('stale-reading');
    expect(h.refreshes).toEqual([{ provider: 'claude', accountProfileId: 'legacy' }]);
  });

  it('takes the reading\'s own time as the read time, so a failed probe after a good one is not fresh and asks for no pass', async () => {
    h.approve(1);
    await h.open();
    const good = reading('claude', null, { takenAt: h.now - 14 * MIN });
    h.emitReading(good);
    h.advance(2 * MIN);
    const asked = vi.spyOn(h.service, 'requestPass');
    // A failed probe comes back with the same figures, the old time and ok: true.
    h.emitReading({ ...good });
    expect(asked).not.toHaveBeenCalled();
    await h.service.pass();
    expect(h.started).toEqual([]);
    expect(h.service.accountStatuses()[0].decision.reason).toBe('stale-reading');
  });

  it('asks for a pass when a reading moves the read time forward', async () => {
    await h.open();
    const asked = vi.spyOn(h.service, 'requestPass');
    h.emitReading(reading('claude', null, { takenAt: h.now - 5 * MIN }));
    expect(asked).toHaveBeenCalledTimes(1);
    h.emitReading(reading('claude', null, { takenAt: h.now - 5 * MIN }));
    expect(asked).toHaveBeenCalledTimes(1);
    h.emitReading(reading('claude', null, { takenAt: h.now }));
    expect(asked).toHaveBeenCalledTimes(2);
  });

  it('asks for one forced reading in five minutes, not a loop, when forced readings keep failing', async () => {
    h.refreshImpl = async () => { throw new Error('the probe failed'); };
    h.approve(1);
    await h.open();
    h.emitReading(reading('claude', null, { takenAt: h.now - 20 * MIN }));
    await h.service.pass();
    expect(h.refreshes).toHaveLength(1);
    await h.service.pass();
    h.advance(FORCED_READING_INTERVAL_MS - MIN);
    await h.service.pass();
    expect(h.refreshes).toHaveLength(1);
    h.advance(MIN);
    await h.service.pass();
    expect(h.refreshes).toHaveLength(2);
    expect(h.started).toEqual([]);
  });

  it('asks for a first reading when an account has none', async () => {
    await h.open();
    await h.service.pass();
    expect(h.refreshes).toEqual([{ provider: 'claude', accountProfileId: 'legacy' }]);
    expect(h.service.accountStatuses()).toHaveLength(1);
    expect(h.service.accountStatuses()[0].decision.reason).toBe('no-reading');
  });

  it('asks for no forced reading from an account far from its reset', async () => {
    await h.open();
    h.setReading(reading('claude', null, { hoursToReset: 100, takenAt: h.now - 40 * MIN }));
    await h.service.pass();
    expect(h.refreshes).toEqual([]);
  });

  it('asks for a stale reading of another account it compares with, once in five minutes', async () => {
    h.profiles = [profile('claude', 'legacy'), profile('claude', 'acct-b', { useSpareUsage: false })];
    await h.open();
    h.roomyClaude();
    h.setReading(reading('claude', 'acct-b', { takenAt: h.now - 45 * MIN }));
    await h.service.pass();
    await h.service.pass();
    expect(h.refreshes).toEqual([{ provider: 'claude', accountProfileId: 'acct-b' }]);
  });

  it('uses the original sign-in\'s reading, which carries no account id, for the legacy account', async () => {
    h.profiles = [profile('claude', 'legacy'), profile('codex', 'legacy', { useSpareUsage: false })];
    h.approve(1);
    await h.open();
    h.emitReading(reading('claude', null, { takenAt: h.now - MIN }));
    await h.service.pass();
    expect(h.started).toHaveLength(1);
    expect(h.started[0]).toMatchObject({ provider: 'claude', accountProfileId: 'legacy' });
  });

  it('keeps the same account id under two providers apart', async () => {
    h.profiles = [profile('claude', 'legacy'), profile('codex', 'legacy')];
    h.approve(1, 2, 3);
    await h.open();
    // Only Codex has a fresh reading; Claude's is stale.
    h.setReading(reading('claude', null, { takenAt: h.now - 40 * MIN }));
    h.emitReading(reading('codex', null, { takenAt: h.now - MIN }));
    await h.service.pass();
    expect(h.started.map((input) => input.provider)).toEqual(['codex']);
  });

  it('judges the fullest weekly window, including a model-specific one', async () => {
    h.approve(1);
    await h.open();
    h.roomyClaude({ used: 40, modelWeekly: 95 });
    await h.service.pass();
    expect(h.started).toEqual([]);
    expect(h.service.accountStatuses()[0].decision).toMatchObject({ usageLeftPercent: 5, reason: 'kept-back' });
  });

  it('does not count a spent allowance of a model the run does not work on', async () => {
    h.approve(1);
    await h.open();
    h.roomyClaude({ used: 40, modelWeekly: 100, modelWeeklyName: 'fable' });
    await h.service.pass();
    expect(h.started).toHaveLength(1);
    expect(h.service.accountStatuses()[0].decision.usageLeftPercent).toBe(60);
  });

  it('counts that allowance when James\'s default model for the provider is that model', async () => {
    h.workerModels = { claude: 'claude-fable-5-2' };
    h.approve(1);
    await h.open();
    h.roomyClaude({ used: 40, modelWeekly: 100, modelWeeklyName: 'fable' });
    await h.service.pass();
    expect(h.started).toEqual([]);
    expect(h.service.accountStatuses()[0].decision).toMatchObject({ usageLeftPercent: 0, reason: 'week-full' });
  });

  it('counts another account with only another model\'s allowance spent as usage to fall back on', async () => {
    // 25 left at 20 hours: kept back at 2 points an hour alone (40), free at 1 with another account (20).
    h.profiles = [profile('claude', 'legacy'), profile('claude', 'acct-b', { useSpareUsage: false })];
    h.approve(1);
    await h.open();
    h.setReading(reading('claude', 'acct-b', { used: 30, modelWeekly: 100, modelWeeklyName: 'fable', takenAt: h.now - MIN }));
    h.roomyClaude({ used: 75, hoursToReset: 20 });
    await h.service.pass();
    expect(h.started).toHaveLength(1);
  });

  it('does not fall back on a temporary live-test account, which James\'s work never moves to', async () => {
    h.profiles = [profile('codex', 'legacy'), profile('codex', 'lt-codex-a', { useSpareUsage: false, liveTestFixture: true })];
    h.approve(1);
    await h.open();
    h.setReading(reading('codex', 'lt-codex-a', { used: 30, takenAt: h.now - MIN }));
    h.emitReading(reading('codex', null, { used: 75, hoursToReset: 20, takenAt: h.now - MIN }));
    await h.service.pass();
    expect(h.started).toEqual([]);
    expect(h.service.accountStatuses()[0].decision.reason).toBe('kept-back');
  });

  it('does not fall back on another account whose allowance for the run\'s model is spent', async () => {
    h.profiles = [profile('claude', 'legacy'), profile('claude', 'acct-b', { useSpareUsage: false })];
    h.approve(1);
    await h.open();
    h.setReading(reading('claude', 'acct-b', { used: 30, modelWeekly: 100, modelWeeklyName: 'opus', takenAt: h.now - MIN }));
    h.roomyClaude({ used: 75, hoursToReset: 20 });
    await h.service.pass();
    expect(h.started).toEqual([]);
    expect(h.service.accountStatuses()[0].decision.reason).toBe('kept-back');
  });
});


describe('spare usage service: James\'s own use', () => {
  it('holds new starts after a message of his on the account, and leaves a running ticket alone', async () => {
    const { runId } = await h.startOneRun();
    h.addSession('s1', { provider: 'claude' });
    for (const listener of h.inputListeners) listener({ instanceId: 's1', autoContinuation: false });
    h.roomyClaude();
    await h.service.pass();
    expect(h.started).toHaveLength(1);
    expect(h.stops).toEqual([]);
    expect(h.runs.get(runId)?.status).toBe('running');
    expect(h.service.accountStatuses()[0].decision.reason).toBe('in-use');
    // Once his quiet 30 minutes are over, the account still has its one run: a second ticket waits for it.
    h.approve(2);
    h.advance(31 * MIN);
    h.roomyClaude();
    await h.service.pass();
    expect(h.started).toHaveLength(1);
    expect(h.service.accountStatuses()[0].decision.reason).toBe('at-capacity');
  });

  it('holds new starts after the first message of a new session of his', async () => {
    h.approve(1);
    await h.open();
    h.addSession('s2', { provider: 'claude', status: 'initializing' });
    h.firstMessage.add('s2');
    for (const listener of h.createdListeners) listener('s2');
    h.changeState('s2', 'idle');
    h.roomyClaude();
    await h.service.pass();
    expect(h.started).toEqual([]);
    expect(h.service.accountStatuses()[0].decision.reason).toBe('in-use');
  });

  it('holds the account the pool picked after the session was created, not the one it was created with', async () => {
    h.profiles = [profile('claude', 'legacy', { useSpareUsage: false }), profile('claude', 'acct-2')];
    h.approve(1);
    await h.open();
    // Created with no account chosen and on no account yet; the pool routes it to acct-2 while it starts.
    h.addSession('fresh', { provider: 'claude', status: 'initializing', accountProfileId: undefined });
    h.firstMessage.add('fresh');
    for (const listener of h.createdListeners) listener('fresh');
    h.changeState('fresh', 'idle', 'acct-2');
    const pass = async (): Promise<void> => {
      h.setReading(reading('claude', 'acct-2', { takenAt: h.now - MIN }));
      await h.service.pass();
    };
    await pass();
    expect(h.started).toEqual([]);
    h.advance(29 * MIN);
    await pass();
    expect(h.started).toEqual([]);
    h.advance(2 * MIN);
    await pass();
    expect(h.started).toHaveLength(1);
    expect(h.started[0]).toMatchObject({ accountProfileId: 'acct-2' });
  });

  it('records the first message when a pass finds the session already started, and none for one that failed to start', async () => {
    h.profiles = [profile('claude', 'legacy'), profile('claude', 'acct-b')];
    h.approve(1);
    await h.open();
    h.addSession('missed', { provider: 'claude', status: 'initializing' });
    h.addSession('broken', { provider: 'claude', status: 'initializing', accountProfileId: 'acct-b' });
    h.firstMessage.add('missed');
    h.firstMessage.add('broken');
    for (const id of ['missed', 'broken']) for (const listener of h.createdListeners) listener(id);
    h.sessions.get('broken')!.status = 'error';
    h.sessions.get('missed')!.status = 'idle';
    h.roomyClaude();
    h.setReading(reading('claude', 'acct-b', { used: 10, hoursToReset: 20, takenAt: h.now - MIN }));
    await h.service.pass();
    const reasons = Object.fromEntries(h.service.accountStatuses().map((status) => [status.accountProfileId, status.decision.reason]));
    // The session that started holds its account; the one that failed to start holds nothing.
    expect(reasons['legacy']).toBe('in-use');
    expect(reasons['acct-b']).not.toBe('in-use');
  });

  it('does not count a new session that was created with no first message', async () => {
    h.approve(1);
    await h.open();
    h.addSession('s3', { provider: 'claude', status: 'initializing' });
    for (const listener of h.createdListeners) listener('s3');
    h.changeState('s3', 'idle');
    h.roomyClaude();
    await h.service.pass();
    expect(h.started).toHaveLength(1);
  });

  it('counts a session of his that is busy on the account right now', async () => {
    h.approve(1);
    await h.open();
    h.addSession('s4', { provider: 'claude', status: 'busy' });
    h.roomyClaude();
    await h.service.pass();
    expect(h.started).toEqual([]);
    // His turn ends: the 30 quiet minutes begin now, not when the turn began.
    h.sessions.get('s4')!.status = 'idle';
    h.advance(10 * MIN);
    h.roomyClaude();
    await h.service.pass();
    expect(h.started).toEqual([]);
    h.advance(31 * MIN);
    h.roomyClaude();
    await h.service.pass();
    expect(h.started).toHaveLength(1);
  });

  it('does not count a busy session on another account, or an unattended one', async () => {
    h.approve(1);
    await h.open();
    h.addSession('other', { provider: 'claude', status: 'busy', accountProfileId: 'acct-b' });
    h.addSession('auto', { provider: 'claude', status: 'busy', metadata: { automationId: 'a-1' } });
    h.roomyClaude();
    await h.service.pass();
    expect(h.started).toHaveLength(1);
  });

  it('does not count an automatic send, or a send in an unattended session or its helper', async () => {
    h.approve(1);
    await h.open();
    h.addSession('plain', { provider: 'claude' });
    h.addSession('queue', { provider: 'claude', metadata: { planQueueRunId: 'run-1' } });
    h.addSession('route', { provider: 'claude', accountRouteOrigin: 'automation' });
    h.addSession('loop', { provider: 'claude' });
    h.machineSessions.add('loop');
    h.addSession('parent', { provider: 'claude', metadata: { loopRunId: 'l-1' } });
    h.addSession('helper', { provider: 'claude', parentId: 'parent' });
    const send = (instanceId: string, autoContinuation: boolean) => { for (const listener of h.inputListeners) listener({ instanceId, autoContinuation }); };
    send('plain', true);
    for (const id of ['queue', 'route', 'loop', 'helper']) send(id, false);
    h.firstMessage.add('queue');
    for (const listener of h.createdListeners) listener('queue');
    h.changeState('queue', 'idle');
    h.roomyClaude();
    await h.service.pass();
    expect(h.started).toHaveLength(1);
  });

  it('counts the use of the right account only', async () => {
    h.profiles = [profile('claude', 'legacy'), profile('claude', 'acct-b')];
    h.approve(1, 2);
    await h.open();
    h.setReading(reading('claude', null, { takenAt: h.now - MIN }));
    h.setReading(reading('claude', 'acct-b', { takenAt: h.now - MIN }));
    h.addSession('b', { provider: 'claude', accountProfileId: 'acct-b' });
    for (const listener of h.inputListeners) listener({ instanceId: 'b', autoContinuation: false });
    await h.service.pass();
    expect(h.started.map((input) => input.accountProfileId)).toEqual(['legacy']);
  });
});


describe('spare usage service: status for the pages', () => {
  it('reports the account, its decision, running tickets and tickets landed this week', async () => {
    h.profiles = [profile('claude', 'legacy'), profile('codex', 'acct-2')];
    h.approve(1, 2);
    await h.open();
    h.roomyClaude();
    h.setReading(reading('codex', 'acct-2', { takenAt: h.now - MIN }));
    await h.service.pass();
    expect(h.started.map((input) => input.provider).sort()).toEqual(['claude', 'codex']);
    h.endRun(h.claimOf(1).runId, 'landed');
    h.admissionClosed = 'Holding new work.';
    await h.service.pass();
    const statuses = h.service.accountStatuses();
    expect(statuses[0]).toMatchObject({
      provider: 'claude', accountProfileId: 'legacy', label: 'claude legacy', runningJobs: 0, finishedThisWeek: 1,
      noTicketStore: false, linearProblem: null, held: { reason: 'Holding new work.' },
    });
    expect(statuses[0].decision.usageLeftPercent).toBe(90);
    expect(statuses[1]).toMatchObject({ provider: 'codex', runningJobs: 1, finishedThisWeek: 0 });
  });

  it('lists a switched-off account only when it has a weekly reading', async () => {
    h.profiles = [profile('claude', 'legacy', { useSpareUsage: false }), profile('codex', 'legacy', { useSpareUsage: false })];
    await h.open();
    h.roomyClaude();
    expect(h.service.accountStatuses().map((status) => status.provider)).toEqual(['claude']);
    expect(h.service.accountStatuses()[0].decision.reason).toBe('off');
  });

  it('says there are no approved tickets when an account may start and none waits that its provider may see', async () => {
    h.teams = [{ ...h.teams[0], providers: ['codex'] }];
    h.approve(1);
    await h.open();
    h.roomyClaude();
    await h.service.pass();
    expect(h.started).toEqual([]);
    expect(h.service.accountStatuses()[0]).toMatchObject({ noApprovedTickets: true, linearProblem: null });
    // A ticket the team lets Claude see is waiting: the line clears.
    h.teams = [{ ...h.teams[0], providers: ['claude'] }];
    await h.service.pass();
    expect(h.started).toHaveLength(1);
    expect(h.service.accountStatuses()[0].noApprovedTickets).toBe(false);
  });

  it('announces a change when a ticket is taken or an account status changes', async () => {
    h.approve(1);
    await h.open();
    h.roomyClaude();
    const changed = vi.fn();
    h.service.on('changed', changed);
    await h.service.pass();
    expect(changed).toHaveBeenCalled();
  });
});

describe('spare usage service: starting and stopping', () => {
  it('listens after start and stops listening at shutdown', async () => {
    await h.service.start();
    expect(h.quotaListeners.size).toBe(1);
    expect(h.inputListeners.size).toBe(1);
    expect(h.createdListeners.size).toBe(1);
    expect(h.stateListeners.size).toBe(1);
    expect(h.planQueueListeners.size).toBe(1);
    expect(h.changeHandler).not.toBeNull();
    h.service.shutdown();
    expect(h.quotaListeners.size).toBe(0);
    expect(h.inputListeners.size).toBe(0);
    expect(h.createdListeners.size).toBe(0);
    expect(h.stateListeners.size).toBe(0);
    expect(h.planQueueListeners.size).toBe(0);
    expect(h.changeHandler).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('thinks every five minutes', async () => {
    h.approve(1);
    await h.open();
    h.roomyClaude();
    await vi.advanceTimersByTimeAsync(5 * MIN + PASS_DEBOUNCE_MS + 10);
    expect(h.started).toHaveLength(1);
  });

  it('thinks again when a Plan Queue run changes', async () => {
    await h.open();
    h.roomyClaude();
    h.approve(1);
    for (const listener of h.planQueueListeners) listener();
    await vi.advanceTimersByTimeAsync(PASS_DEBOUNCE_MS + 10);
    expect(h.started).toHaveLength(1);
  });

  it('never runs two passes at once', async () => {
    h.profiles = [profile('claude', 'legacy'), profile('codex', 'acct-2')];
    h.approve(1, 2);
    await h.open();
    h.roomyClaude();
    h.setReading(reading('codex', 'acct-2', { takenAt: h.now - MIN }));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const read = h.deps.linear.readTicket;
    let active = 0;
    let overlapped = false;
    h.deps.linear.readTicket = async (identifier) => {
      active++;
      overlapped ||= active > 1;
      await gate;
      const result = await read(identifier);
      active--;
      return result;
    };
    const first = h.service.pass();
    const second = h.service.pass();
    const third = h.service.pass();
    expect(third).toBe(second);
    release();
    await Promise.all([first, second, third]);
    expect(overlapped).toBe(false);
    expect(h.started).toHaveLength(2);
  });
});
