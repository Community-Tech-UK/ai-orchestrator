import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  HELD_WHILE_QUEUED,
  LINEAR_UNREADABLE,
  NO_STORE_NOTE,
  PASS_DEBOUNCE_MS,
  STOPPED_BY_YOU,
  STOP_REASONS,
} from './spare-usage-service';
import { NO_SESSION_REASON } from './spare-usage-settle';
import { TIED_JOB_NOT_STARTED_REASON } from '../automations/automation-account-tied';
import { FORCED_READING_INTERVAL_MS, SPARE_TICKET_RESULT_MAX_CHARS } from './spare-usage-constants';
import { Harness, HOUR, MIN, confirmedTicket, profile, reading, team } from './spare-usage-service.test-helpers';

let h: Harness;

beforeEach(() => {
  vi.useFakeTimers();
  h = new Harness();
});
afterEach(() => {
  h.close();
  vi.useRealTimers();
});

/** One ticket running on the original Claude sign-in, with its run started. */
async function startOneJob(): Promise<{ automationId: string; runId: string }> {
  h.confirm(1);
  await h.open();
  h.roomyClaude();
  await h.service.pass();
  const row = h.store.get('lin-1')!;
  expect(row.state).toBe('running');
  return { automationId: row.automationId!, runId: row.runId! };
}

describe('spare usage service: when nothing may start', () => {
  it('creates no automation and reads no Linear ticket with every switch off, whatever the readings say', async () => {
    h.profiles = [profile('claude', 'legacy', { useSpareUsage: false }), profile('codex', 'acct-2', { useSpareUsage: false })];
    h.confirm(1, 2);
    await h.open();
    h.roomyClaude();
    h.setReading(reading('codex', 'acct-2', { used: 5, hoursToReset: 2, takenAt: h.now }));
    h.emitReading(reading('claude', null, { used: 0, hoursToReset: 1, takenAt: h.now }));
    await h.service.pass();
    expect(h.created).toEqual([]);
    expect(h.fired).toEqual([]);
    expect(h.checked).toEqual([]);
    expect(h.refreshes).toEqual([]);
  });

  it('starts nothing in the first 30 minutes after Harness opens, then starts', async () => {
    h.confirm(1);
    await h.service.start();
    h.roomyClaude();
    await h.service.pass();
    expect(h.service.accountStatuses()[0].decision.reason).toBe('in-use');
    h.advance(29 * MIN);
    h.roomyClaude();
    await h.service.pass();
    expect(h.created).toHaveLength(0);
    h.advance(1 * MIN);
    h.roomyClaude();
    await h.service.pass();
    expect(h.created).toHaveLength(1);
  });

  it('does nothing and says so when the ticket table is not available', async () => {
    h.confirm(1);
    await h.open();
    h.roomyClaude();
    h.storeAvailable = false;
    await h.service.pass();
    expect(h.created).toEqual([]);
    expect(h.checked).toEqual([]);
    expect(h.service.accountStatuses()[0]).toMatchObject({ noTicketStore: true });
    expect(NO_STORE_NOTE).toMatch(/Spare time tickets/);
  });

  it('starts no job while Linear cannot be read, and the status says why', async () => {
    h.confirm(1, 2);
    h.checkResults.set('lin-1', 'throw');
    await h.open();
    h.roomyClaude();
    await h.service.pass();
    expect(h.created).toEqual([]);
    expect(h.checked).toHaveLength(1);
    expect(h.service.accountStatuses()[0].linearProblem).toBe(LINEAR_UNREADABLE);

    h.checkResults.set('lin-1', { kind: 'unavailable', reason: 'Linear is not connected.' });
    await h.service.pass();
    expect(h.created).toEqual([]);
    expect(h.service.accountStatuses()[0].linearProblem).toBe('Linear is not connected.');

    h.checkResults.delete('lin-1');
    await h.service.pass();
    expect(h.created).toHaveLength(2);
    expect(h.service.accountStatuses()[0].linearProblem).toBeNull();
  });

  it('reads no ticket when no confirmed ticket is waiting, and says so', async () => {
    await h.open();
    h.roomyClaude();
    await h.service.pass();
    expect(h.checked).toEqual([]);
    expect(h.service.accountStatuses()[0].noConfirmedTickets).toBe(true);
  });

  it('starts nothing while "Pause everything" or the workload check is closed, and says which', async () => {
    h.confirm(1);
    await h.open();
    h.roomyClaude();
    h.admissionClosed = 'Holding new work. It will start after Release.';
    await h.service.pass();
    expect(h.created).toEqual([]);
    expect(h.service.accountStatuses()[0].held).toEqual({ reason: 'Holding new work. It will start after Release.' });
    h.admissionClosed = null;
    await h.service.pass();
    expect(h.created).toHaveLength(1);
  });

  it('leaves no automation and no attempt when a fire still comes back queued', async () => {
    h.confirm(1, 2);
    h.fireOutcome = 'queued';
    await h.open();
    h.roomyClaude();
    await h.service.pass();
    expect(h.created).toHaveLength(1);
    expect(h.fired).toHaveLength(1);
    expect(h.removed).toEqual(['auto-1']);
    expect(h.store.get('lin-1')).toMatchObject({ state: 'confirmed', attempts: 0, automationId: null, runId: null, provider: null });
    expect(h.service.accountStatuses()[0].held).toEqual({ reason: HELD_WHILE_QUEUED });
  });

  it('deletes the automation and records a stopped attempt when a fire is skipped', async () => {
    h.confirm(1);
    h.fireOutcome = 'skipped';
    await h.open();
    h.roomyClaude();
    await h.service.pass();
    expect(h.removed).toEqual(['auto-1']);
    expect(h.store.get('lin-1')).toMatchObject({ state: 'confirmed', attempts: 1, lastStopReason: 'This job is run by Harness', automationId: null });
  });

  it('records one attempt and deletes the automation when the fire throws before any run exists', async () => {
    h.confirm(1);
    h.fireOutcome = 'throw';
    await h.open();
    h.roomyClaude();
    await h.service.pass();
    expect(h.removed).toEqual(['auto-1']);
    expect(h.store.get('lin-1')).toMatchObject({ state: 'confirmed', attempts: 1 });
  });
});

describe('spare usage service: starting jobs', () => {
  it('starts jobs on an account inside the window up to two, and a third waits', async () => {
    h.confirm(1, 2, 3);
    await h.open();
    h.roomyClaude();
    await h.service.pass();
    expect(h.created).toHaveLength(2);
    expect(h.store.list().map((row) => [row.linearId, row.state])).toEqual([['lin-1', 'running'], ['lin-2', 'running'], ['lin-3', 'confirmed']]);
    await h.service.pass();
    expect(h.created).toHaveLength(2);
    expect(h.service.accountStatuses()[0]).toMatchObject({ runningJobs: 2, decision: { mayStart: false, reason: 'at-capacity' } });
  });

  it('checks the ticket before anything is created, and creates nothing for a ticket that changed', async () => {
    h.confirm(1, 2);
    h.checkResults.set('lin-1', { kind: 'changed' });
    await h.open();
    h.roomyClaude();
    await h.service.pass();
    expect(h.checked.map((entry) => entry.linearId)).toEqual(['lin-1', 'lin-2']);
    expect(h.checked[0]).toEqual({ linearId: 'lin-1', provider: 'claude' });
    // The ticket that passed the check is the only one made into a job.
    expect(h.created).toHaveLength(1);
    expect(h.store.get('lin-2')?.state).toBe('running');
  });

  it('writes the row as running, with the automation id, before the job is fired, and stores the run id', async () => {
    h.confirm(1);
    await h.open();
    h.roomyClaude();
    await h.service.pass();
    expect(h.fired).toHaveLength(1);
    expect(h.fired[0]).toMatchObject({ rowState: 'running', options: { trigger: 'providerRuntime', maxAttempts: 1, deliveryMode: 'silent' } });
    const row = h.store.get('lin-1')!;
    expect(row).toMatchObject({ state: 'running', automationId: h.fired[0].automationId, provider: 'claude', accountProfileId: 'legacy', startedAt: h.now });
    expect(row.runId).toBe(h.runOf(h.fired[0].automationId).id);
  });

  it('builds each job from the stored brief and ties it to its account', async () => {
    h.confirm(1);
    await h.open();
    h.roomyClaude();
    await h.service.pass();
    expect(h.created[0]).toMatchObject({
      name: 'Spare time: ORC-1 Ticket 1',
      action: { provider: 'claude', accountProfileId: 'legacy', yoloMode: true, workingDirectory: '/tmp/spare/ORC-1' },
    });
    expect(h.created[0].action.prompt).toContain('Brief 1');
  });

  it('gives each of two accounts its own jobs, tied to itself, and never runs one ticket twice', async () => {
    h.profiles = [profile('claude', 'legacy'), profile('claude', 'acct-b'), profile('codex', 'legacy')];
    h.confirm(1, 2, 3, 4, 5, 6, 7);
    await h.open();
    h.setReading(reading('claude', null, { takenAt: h.now - MIN }));
    h.setReading(reading('claude', 'acct-b', { takenAt: h.now - MIN }));
    h.setReading(reading('codex', null, { takenAt: h.now - MIN }));
    await h.service.pass();
    await h.service.pass();
    const accounts = h.created.map((input) => `${input.action.provider}:${input.action.accountProfileId}`);
    expect(accounts).toEqual(['claude:legacy', 'claude:legacy', 'claude:acct-b', 'claude:acct-b', 'codex:legacy', 'codex:legacy']);
    const rows = h.store.runningRows();
    expect(rows.map((row) => `${row.linearId}=${row.provider}:${row.accountProfileId}`)).toEqual(
      ['lin-1=claude:legacy', 'lin-2=claude:legacy', 'lin-3=claude:acct-b', 'lin-4=claude:acct-b', 'lin-5=codex:legacy', 'lin-6=codex:legacy']);
    expect(new Set(h.created.map((input) => input.action.prompt)).size).toBe(6);
    expect(h.store.get('lin-7')?.state).toBe('confirmed');
  });

  it('does not run a ticket that another writer started while it was being checked', async () => {
    h.confirm(1);
    // The folder is made after the last look at the row and before the row is written, so another writer can get in between.
    h.deps.resolveFolder = async (ticket) => {
      h.store.markRunning(ticket.linearId, { automationId: 'someone-else', provider: 'codex', accountProfileId: 'acct-x', startedAt: h.now });
      return '/tmp/spare/folder';
    };
    await h.open();
    h.roomyClaude();
    await h.service.pass();
    expect(h.fired).toEqual([]);
    expect(h.removed).toEqual(['auto-1']);
    expect(h.store.get('lin-1')).toMatchObject({ state: 'running', automationId: 'someone-else', provider: 'codex' });
  });

  it('starts nothing for a ticket James confirmed again, or took back, while it was being checked', async () => {
    h.confirm(1, 2);
    h.deps.confirm.checkBeforeStart = async (row) => {
      h.checked.push({ linearId: row.linearId, provider: 'claude' });
      if (row.linearId === 'lin-1') h.store.confirm(confirmedTicket(1, { brief: 'A newer brief', hash: 'hash-newer' }));
      if (row.linearId === 'lin-2') h.store.unconfirm('lin-2');
      return { kind: 'ok' };
    };
    await h.open();
    h.roomyClaude();
    await h.service.pass();
    expect(h.created).toEqual([]);
    expect(h.store.get('lin-1')).toMatchObject({ state: 'confirmed', approvedBrief: 'A newer brief' });
    expect(h.store.get('lin-2')).toBeUndefined();
  });

  it('passes over a ticket whose team does not allow the account\'s provider', async () => {
    h.teams = [team('team-own', ['claude']), team('team-codex', ['codex'])];
    h.store.confirm(confirmedTicket(1, { teamId: 'team-codex' }));
    h.store.confirm(confirmedTicket(2));
    await h.open();
    h.roomyClaude();
    await h.service.pass();
    expect(h.checked.map((entry) => entry.linearId)).toEqual(['lin-2']);
    expect(h.store.get('lin-1')?.state).toBe('confirmed');
    expect(h.store.get('lin-2')?.state).toBe('running');
  });

  it('passes over a ticket the pre-start check says is not on this account, and takes the next', async () => {
    h.confirm(1, 2);
    h.checkResults.set('lin-1', { kind: 'not-on-this-account' });
    await h.open();
    h.roomyClaude();
    await h.service.pass();
    expect(h.store.get('lin-1')?.state).toBe('confirmed');
    expect(h.store.get('lin-2')?.state).toBe('running');
  });

  it('keeps a never-use account from starting jobs', async () => {
    h.rules = { never: [{ provider: 'claude', accountId: 'legacy' }], last: [] } as never;
    h.confirm(1);
    await h.open();
    h.roomyClaude();
    await h.service.pass();
    expect(h.created).toEqual([]);
    expect(h.service.accountStatuses()[0].decision.reason).toBe('account-not-allowed');
  });

  it('starts nothing on any account while paid extra credits are allowed', async () => {
    h.profiles = [profile('claude', 'legacy'), profile('codex', 'legacy')];
    h.paidCredits = true;
    h.confirm(1, 2);
    await h.open();
    h.roomyClaude();
    h.setReading(reading('codex', null, { takenAt: h.now - MIN }));
    await h.service.pass();
    expect(h.created).toEqual([]);
    expect(h.service.accountStatuses().map((status) => status.decision.reason)).toEqual(['paid-credits-on', 'paid-credits-on']);
  });
});

describe('spare usage service: readings', () => {
  it('does not treat a header reading as a fresh weekly figure, and a header reading asks for no pass', async () => {
    h.confirm(1);
    await h.open();
    h.emitReading(reading('claude', null, { takenAt: h.now - 20 * MIN }));
    const asked = vi.spyOn(h.service, 'requestPass');
    h.emitReading(reading('claude', null, { takenAt: h.now, source: 'header' }));
    expect(asked).not.toHaveBeenCalled();
    await h.service.pass();
    expect(h.created).toEqual([]);
    expect(h.service.accountStatuses()[0].decision.reason).toBe('stale-reading');
    expect(h.refreshes).toEqual([{ provider: 'claude', accountProfileId: 'legacy' }]);
  });

  it('takes the reading\'s own time as the read time, so a failed probe after a good one is not fresh and asks for no pass', async () => {
    h.confirm(1);
    await h.open();
    const good = reading('claude', null, { takenAt: h.now - 14 * MIN });
    h.emitReading(good);
    h.advance(2 * MIN);
    const asked = vi.spyOn(h.service, 'requestPass');
    // A failed probe comes back with the same figures, the old time and ok: true.
    h.emitReading({ ...good });
    expect(asked).not.toHaveBeenCalled();
    await h.service.pass();
    expect(h.created).toEqual([]);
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
    h.confirm(1);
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
    expect(h.created).toEqual([]);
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
    h.confirm(1);
    await h.open();
    h.emitReading(reading('claude', null, { takenAt: h.now - MIN }));
    await h.service.pass();
    expect(h.created).toHaveLength(1);
    expect(h.created[0].action).toMatchObject({ provider: 'claude', accountProfileId: 'legacy' });
  });

  it('keeps the same account id under two providers apart', async () => {
    h.profiles = [profile('claude', 'legacy'), profile('codex', 'legacy')];
    h.confirm(1, 2, 3);
    await h.open();
    // Only Codex has a fresh reading; Claude's is stale.
    h.setReading(reading('claude', null, { takenAt: h.now - 40 * MIN }));
    h.emitReading(reading('codex', null, { takenAt: h.now - MIN }));
    await h.service.pass();
    expect(h.created.map((input) => input.action.provider)).toEqual(['codex', 'codex']);
  });

  it('judges the fullest weekly window, including a model-specific one', async () => {
    h.confirm(1);
    await h.open();
    h.roomyClaude({ used: 40, modelWeekly: 95 });
    await h.service.pass();
    expect(h.created).toEqual([]);
    expect(h.service.accountStatuses()[0].decision).toMatchObject({ usageLeftPercent: 5, reason: 'kept-back' });
  });
});

describe('spare usage service: James\'s own use', () => {
  it('holds new starts after a message of his on the account, and leaves a running job alone', async () => {
    const { runId } = await startOneJob();
    h.confirm(2);
    h.addSession('s1', { provider: 'claude' });
    for (const listener of h.inputListeners) listener({ instanceId: 's1', autoContinuation: false });
    h.roomyClaude();
    await h.service.pass();
    expect(h.created).toHaveLength(1);
    expect(h.stopped).toEqual([]);
    expect(h.runs.get(runId)?.status).toBe('running');
    expect(h.service.accountStatuses()[0].decision.reason).toBe('in-use');
    h.advance(31 * MIN);
    h.roomyClaude();
    await h.service.pass();
    expect(h.created).toHaveLength(2);
  });

  it('holds new starts after the first message of a new session of his', async () => {
    h.confirm(1);
    await h.open();
    h.addSession('s2', { provider: 'claude', status: 'initializing' });
    h.firstMessage.add('s2');
    for (const listener of h.createdListeners) listener('s2');
    h.changeState('s2', 'idle');
    h.roomyClaude();
    await h.service.pass();
    expect(h.created).toEqual([]);
    expect(h.service.accountStatuses()[0].decision.reason).toBe('in-use');
  });

  it('holds the account the pool picked after the session was created, not the one it was created with', async () => {
    h.profiles = [profile('claude', 'legacy', { useSpareUsage: false }), profile('claude', 'acct-2')];
    h.confirm(1);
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
    expect(h.created).toEqual([]);
    h.advance(29 * MIN);
    await pass();
    expect(h.created).toEqual([]);
    h.advance(2 * MIN);
    await pass();
    expect(h.created).toHaveLength(1);
    expect(h.created[0].action).toMatchObject({ accountProfileId: 'acct-2' });
  });

  it('records the first message when a pass finds the session already started, and none for one that failed to start', async () => {
    h.profiles = [profile('claude', 'legacy'), profile('claude', 'acct-b')];
    h.confirm(1);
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
    h.confirm(1);
    await h.open();
    h.addSession('s3', { provider: 'claude', status: 'initializing' });
    for (const listener of h.createdListeners) listener('s3');
    h.changeState('s3', 'idle');
    h.roomyClaude();
    await h.service.pass();
    expect(h.created).toHaveLength(1);
  });

  it('counts a session of his that is busy on the account right now', async () => {
    h.confirm(1);
    await h.open();
    h.addSession('s4', { provider: 'claude', status: 'busy' });
    h.roomyClaude();
    await h.service.pass();
    expect(h.created).toEqual([]);
    // His turn ends: the 30 quiet minutes begin now, not when the turn began.
    h.sessions.get('s4')!.status = 'idle';
    h.advance(10 * MIN);
    h.roomyClaude();
    await h.service.pass();
    expect(h.created).toEqual([]);
    h.advance(31 * MIN);
    h.roomyClaude();
    await h.service.pass();
    expect(h.created).toHaveLength(1);
  });

  it('does not count a busy session on another account, or an unattended one', async () => {
    h.confirm(1);
    await h.open();
    h.addSession('other', { provider: 'claude', status: 'busy', accountProfileId: 'acct-b' });
    h.addSession('auto', { provider: 'claude', status: 'busy', metadata: { automationId: 'a-1' } });
    h.roomyClaude();
    await h.service.pass();
    expect(h.created).toHaveLength(1);
  });

  it('does not count an automatic send, or a send in an unattended session or its helper', async () => {
    h.confirm(1);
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
    expect(h.created).toHaveLength(1);
  });

  it('counts the use of the right account only', async () => {
    h.profiles = [profile('claude', 'legacy'), profile('claude', 'acct-b')];
    h.confirm(1, 2);
    await h.open();
    h.setReading(reading('claude', null, { takenAt: h.now - MIN }));
    h.setReading(reading('claude', 'acct-b', { takenAt: h.now - MIN }));
    h.addSession('b', { provider: 'claude', accountProfileId: 'acct-b' });
    for (const listener of h.inputListeners) listener({ instanceId: 'b', autoContinuation: false });
    await h.service.pass();
    expect(h.created.map((input) => input.action.accountProfileId)).toEqual(['legacy', 'legacy']);
  });
});

describe('spare usage service: stopping', () => {
  it.each([
    ['five-hour', { fiveHour: 90 }],
    ['week', { used: 98 }],
  ] as const)('stops running jobs when a reading crosses the %s stop line, and the ticket goes back as an attempt', async (stop, over) => {
    const { runId } = await startOneJob();
    h.roomyClaude(over);
    await h.service.pass();
    expect(h.stopped).toEqual([{ runId, reason: STOP_REASONS[stop] }]);
    await h.service.pass();
    expect(h.store.get('lin-1')).toMatchObject({ state: 'confirmed', attempts: 1, lastStopReason: STOP_REASONS[stop], automationId: null });
    expect(h.removed).toEqual(['auto-1']);
  });

  it('stops running jobs when paid extra credits are switched on', async () => {
    const { runId } = await startOneJob();
    h.paidCredits = true;
    await h.service.pass();
    expect(h.stopped).toEqual([{ runId, reason: STOP_REASONS['paid-credits'] }]);
    await h.service.pass();
    expect(h.store.get('lin-1')).toMatchObject({ state: 'confirmed', attempts: 1, lastStopReason: STOP_REASONS['paid-credits'] });
    expect(h.created).toHaveLength(1);
  });

  it('stops a job whose account switch has been turned off when a limit is reached, but not before', async () => {
    const { runId } = await startOneJob();
    h.profiles = [profile('claude', 'legacy', { useSpareUsage: false })];
    h.roomyClaude();
    await h.service.pass();
    expect(h.stopped).toEqual([]);
    h.roomyClaude({ fiveHour: 95 });
    await h.service.pass();
    expect(h.stopped).toEqual([{ runId, reason: STOP_REASONS['five-hour'] }]);
  });

  it('marks a ticket stopped after three stopped attempts and does not start it again', async () => {
    h.confirm(1);
    await h.open();
    for (let attempt = 1; attempt <= 3; attempt++) {
      h.roomyClaude();
      await h.service.pass();
      const row = h.store.get('lin-1')!;
      expect(row).toMatchObject({ state: 'running', attempts: attempt - 1 });
      h.endRun(row.runId!, 'failed', 'The provider stopped the session.');
      await h.service.pass();
    }
    expect(h.store.get('lin-1')).toMatchObject({ state: 'stopped', attempts: 3, lastStopReason: 'The provider stopped the session.' });
    h.roomyClaude();
    await h.service.pass();
    expect(h.created).toHaveLength(3);
  });

  it('leaves a job running and starts no new one when the weekly reset passes mid-job', async () => {
    const { runId } = await startOneJob();
    h.giveSession(runId, 'session-1');
    h.confirm(2);
    h.advance(21 * HOUR);
    h.snapshots.clear();
    await h.service.pass();
    expect(h.stopped).toEqual([]);
    expect(h.runs.get(runId)?.status).toBe('running');
    expect(h.created).toHaveLength(1);
    // The old reading, whose reset time is now in the past, changes nothing either.
    h.setReading(reading('claude', null, { takenAt: h.now - MIN }));
    await h.service.pass();
    expect(h.stopped).toEqual([]);
    expect(h.created).toHaveLength(1);
  });

  it('stops a job by hand, and the next pass records it as an attempt', async () => {
    const { runId } = await startOneJob();
    expect(h.service.stopTicket('lin-1')).toEqual({ kind: 'stopping' });
    expect(h.stopped).toEqual([{ runId, reason: STOPPED_BY_YOU }]);
    h.admissionClosed = 'Holding new work.';
    await h.service.pass();
    expect(h.store.get('lin-1')).toMatchObject({ state: 'confirmed', attempts: 1, lastStopReason: STOPPED_BY_YOU });
  });

  it('refuses to stop a ticket that is not running', async () => {
    h.confirm(1);
    await h.open();
    expect(h.service.stopTicket('lin-1')).toEqual({ kind: 'refused', reason: 'This ticket is not running.' });
    expect(h.service.stopTicket('nope')).toEqual({ kind: 'refused', reason: 'This ticket is not running.' });
    h.storeAvailable = false;
    expect(h.service.stopTicket('lin-1')).toEqual({ kind: 'refused', reason: NO_STORE_NOTE });
  });
});

describe('spare usage service: when a job ends', () => {
  it('stores the final answer from the output file, marks the ticket done, and deletes the automation on a later pass, never inside the listener', async () => {
    const { automationId, runId } = await startOneJob();
    h.answers.set(runId, 'The answer, with sources.');
    h.endRun(runId, 'succeeded', null, { outputSummary: 'short' });
    expect(h.removed).toEqual([]);
    expect(h.store.get('lin-1')?.state).toBe('running');
    await vi.advanceTimersByTimeAsync(PASS_DEBOUNCE_MS + 10);
    expect(h.removed).toEqual([automationId]);
    expect(h.store.get('lin-1')).toMatchObject({ state: 'done', resultText: 'The answer, with sources.', approvedBrief: null, automationId: null });
  });

  it('falls back to the run summary when the output file is missing, and cuts a long answer to the limit', async () => {
    const { runId } = await startOneJob();
    h.endRun(runId, 'succeeded', null, { outputSummary: 'Summary of the work.' });
    await h.service.pass();
    expect(h.store.get('lin-1')?.resultText).toBe('Summary of the work.');

    h.confirm(2);
    h.roomyClaude();
    await h.service.pass();
    const second = h.store.get('lin-2')!;
    h.answers.set(second.runId!, 'x'.repeat(SPARE_TICKET_RESULT_MAX_CHARS + 5000));
    h.endRun(second.runId!, 'succeeded');
    await h.service.pass();
    expect(h.store.get('lin-2')?.resultText).toHaveLength(SPARE_TICKET_RESULT_MAX_CHARS);
  });

  it('copies the run and the session to the row as soon as the run has a session', async () => {
    const { runId } = await startOneJob();
    expect(h.store.get('lin-1')).toMatchObject({ runId, instanceId: null });
    h.giveSession(runId, 'session-1');
    await h.service.pass();
    expect(h.store.get('lin-1')?.instanceId).toBe('session-1');
  });

  it('records any other end as a stopped attempt with the run\'s own reason', async () => {
    const { runId } = await startOneJob();
    h.giveSession(runId, 'session-1');
    h.endRun(runId, 'failed', 'The provider stopped the session.');
    h.admissionClosed = 'Holding new work.';
    await h.service.pass();
    expect(h.store.get('lin-1')).toMatchObject({ state: 'confirmed', attempts: 1, lastStopReason: 'The provider stopped the session.' });
    expect(h.removed).toEqual(['auto-1']);
  });

  it('stops a started run that has no session after five minutes, and puts its ticket back with no attempt', async () => {
    const { runId } = await startOneJob();
    h.advance(1 * MIN);
    await h.service.pass();
    h.advance(1 * MIN);
    await h.service.pass();
    expect(h.stopped).toEqual([]);
    h.advance(3 * MIN);
    await h.service.pass();
    expect(h.stopped).toEqual([{ runId, reason: NO_SESSION_REASON }]);
    h.admissionClosed = 'Holding new work.';
    await h.service.pass();
    expect(h.store.get('lin-1')).toMatchObject({ state: 'confirmed', attempts: 0, automationId: null, runId: null });
    expect(h.removed).toEqual(['auto-1']);
  });

  it('puts the ticket back with no attempt when Resume everything stopped its job before it got a session', async () => {
    const { runId } = await startOneJob();
    h.endRun(runId, 'failed', TIED_JOB_NOT_STARTED_REASON);
    h.admissionClosed = 'Holding new work.';
    await h.service.pass();
    expect(h.store.get('lin-1')).toMatchObject({ state: 'confirmed', attempts: 0, automationId: null, runId: null });
    expect(h.removed).toEqual(['auto-1']);
  });

  it('leaves a run alone after five minutes when it has a session', async () => {
    const { runId } = await startOneJob();
    h.giveSession(runId, 'session-1');
    h.advance(30 * MIN);
    h.roomyClaude();
    await h.service.pass();
    expect(h.stopped).toEqual([]);
  });

  it('stops the session and records one attempt when the automation vanished from under a live session', async () => {
    const { automationId, runId } = await startOneJob();
    h.giveSession(runId, 'session-1');
    await h.service.pass();
    h.addSession('session-1');
    h.automationsById.delete(automationId);
    h.runs.delete(runId);
    h.admissionClosed = 'Holding new work.';
    await h.service.pass();
    expect(h.stoppedSessions).toEqual(['session-1']);
    expect(h.store.get('lin-1')).toMatchObject({ state: 'confirmed', attempts: 1 });
  });

  it('retries a failed delete on the next pass', async () => {
    const { automationId, runId } = await startOneJob();
    h.endRun(runId, 'succeeded', null, { outputSummary: 'done' });
    h.removeFails = true;
    await h.service.pass();
    expect(h.store.get('lin-1')?.state).toBe('done');
    expect(h.automationsById.has(automationId)).toBe(true);
    h.removeFails = false;
    await h.service.pass();
    expect(h.removed).toEqual([automationId]);
  });
});

describe('spare usage service: start-up', () => {
  function runningRowWithAutomation(over: { run?: 'none' | 'succeeded' | 'failed'; storeRunId?: boolean; instanceId?: string } = {}): string {
    h.confirm(1);
    h.store.markRunning('lin-1', { automationId: 'auto-old', provider: 'claude', accountProfileId: 'legacy', startedAt: h.now - HOUR });
    h.automationsById.set('auto-old', { id: 'auto-old', name: 'x', action: { accountProfileId: 'legacy', prompt: 'p' }, enabled: true, active: true } as never);
    if (over.run && over.run !== 'none') {
      h.runs.set('run-old', { id: 'run-old', automationId: 'auto-old', status: over.run, createdAt: h.now - HOUR, startedAt: h.now - HOUR, instanceId: null,
        error: over.run === 'failed' ? 'Interrupted by a restart' : null, outputSummary: 'Old summary', outputFullRef: null } as never);
      h.answers.set('run-old', 'The old answer.');
    }
    if (over.storeRunId) h.store.recordRun('lin-1', { runId: 'run-old', ...(over.instanceId ? { instanceId: over.instanceId } : {}) }, h.now);
    return 'auto-old';
  }

  it('records the result once when a run finished while the app was down', async () => {
    runningRowWithAutomation({ run: 'succeeded' });
    await h.service.start();
    expect(h.store.get('lin-1')).toMatchObject({ state: 'done', resultText: 'The old answer.' });
    expect(h.removed).toEqual(['auto-old']);
    const before = h.store.get('lin-1')!.updatedAt;
    h.advance(MIN);
    await h.service.pass();
    expect(h.store.get('lin-1')!.updatedAt).toBe(before);
    expect(h.removed).toEqual(['auto-old']);
  });

  it('records a stopped attempt when the run ended badly while the app was down', async () => {
    runningRowWithAutomation({ run: 'failed' });
    await h.service.start();
    expect(h.store.get('lin-1')).toMatchObject({ state: 'confirmed', attempts: 1, lastStopReason: 'Interrupted by a restart' });
  });

  it('puts the ticket back, and deletes its automation, when the automation never got a run', async () => {
    runningRowWithAutomation({ run: 'none' });
    await h.service.start();
    expect(h.store.get('lin-1')).toMatchObject({ state: 'confirmed', attempts: 0, automationId: null });
    expect(h.removed).toEqual(['auto-old']);
  });

  it('puts the ticket back when a running row has neither automation nor run', async () => {
    h.confirm(1);
    h.store.markRunning('lin-1', { automationId: 'auto-gone', provider: 'claude', accountProfileId: 'legacy', startedAt: h.now - HOUR });
    await h.service.start();
    expect(h.store.get('lin-1')).toMatchObject({ state: 'confirmed', attempts: 0 });
  });

  it('deletes a leftover tied automation that no row names, and leaves the others alone', async () => {
    runningRowWithAutomation({ run: 'none', storeRunId: false });
    h.store.recordRun('lin-1', { runId: 'run-old' }, h.now);
    h.runs.set('run-old', { id: 'run-old', automationId: 'auto-old', status: 'running', createdAt: h.now, startedAt: h.now, instanceId: 'inst-1', error: null } as never);
    h.automationsById.set('auto-leftover', { id: 'auto-leftover', name: 'y', action: { accountProfileId: 'codex-1', prompt: 'p' }, enabled: true, active: true } as never);
    h.automationsById.set('auto-ordinary', { id: 'auto-ordinary', name: 'z', action: { prompt: 'p' }, enabled: true, active: true } as never);
    await h.service.start();
    expect(h.removed).toEqual(['auto-leftover']);
    expect(h.store.get('lin-1')?.state).toBe('running');
    expect(h.automationsById.has('auto-old')).toBe(true);
    expect(h.automationsById.has('auto-ordinary')).toBe(true);
  });
});

describe('spare usage service: status for the pages', () => {
  it('reports the account, its decision, running jobs and tickets finished this week', async () => {
    h.confirm(1, 2, 3);
    await h.open();
    h.roomyClaude();
    await h.service.pass();
    const first = h.store.get('lin-1')!;
    h.endRun(first.runId!, 'succeeded', null, { outputSummary: 'done' });
    h.admissionClosed = 'Holding new work.';
    await h.service.pass();
    const [status] = h.service.accountStatuses();
    expect(status).toMatchObject({
      provider: 'claude', accountProfileId: 'legacy', label: 'claude legacy', runningJobs: 1, finishedThisWeek: 1,
      noTicketStore: false, linearProblem: null, held: { reason: 'Holding new work.' },
    });
    expect(status.decision.usageLeftPercent).toBe(90);
  });

  it('lists a switched-off account only when it has a weekly reading', async () => {
    h.profiles = [profile('claude', 'legacy', { useSpareUsage: false }), profile('codex', 'legacy', { useSpareUsage: false })];
    await h.open();
    h.roomyClaude();
    expect(h.service.accountStatuses().map((status) => status.provider)).toEqual(['claude']);
    expect(h.service.accountStatuses()[0].decision.reason).toBe('off');
  });

  it('announces a change when a ticket or an account status changes', async () => {
    h.confirm(1);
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
    expect(h.terminalListeners.size).toBe(1);
    h.service.shutdown();
    expect(h.quotaListeners.size).toBe(0);
    expect(h.inputListeners.size).toBe(0);
    expect(h.createdListeners.size).toBe(0);
    expect(h.stateListeners.size).toBe(0);
    expect(h.terminalListeners.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('thinks every five minutes', async () => {
    h.confirm(1);
    await h.open();
    h.roomyClaude();
    await vi.advanceTimersByTimeAsync(5 * MIN + PASS_DEBOUNCE_MS + 10);
    expect(h.created).toHaveLength(1);
  });

  it('never runs two passes at once', async () => {
    h.confirm(1, 2);
    await h.open();
    h.roomyClaude();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const check = h.deps.confirm.checkBeforeStart;
    let active = 0;
    let overlapped = false;
    h.deps.confirm.checkBeforeStart = async (row, provider) => {
      active++;
      overlapped ||= active > 1;
      await gate;
      const result = await check(row, provider);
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
    expect(h.created).toHaveLength(2);
  });
});
