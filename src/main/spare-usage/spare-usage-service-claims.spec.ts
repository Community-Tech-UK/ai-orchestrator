/**
 * The ticket side of the spare-usage service: taking the most urgent approved ticket for an account, one run per account,
 * and every way a claim ends or is stopped (an edit, a person's move, a usage stop line, "Stop", the run's own end). The
 * Plan Queue, Linear and the clock are fakes (`spare-usage-service.test-helpers.ts`); the claim and outbox tables are real, and
 * so is the sender that writes to the fake Linear, so what a test reads at the end is what Linear would hold.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BRIEF_TOO_LONG_SKIP, LINEAR_UNREADABLE, MAX_TICKETS_TRIED_PER_ACCOUNT, STOPPED_BY_YOU, STOP_REASONS, TICKET_GONE_SKIP, TICKET_NOT_READY_SKIP,
  TICKET_OTHER_TEAM_SKIP, TICKET_PROJECT_CHANGED_SKIP, TICKET_STATUS_UNKNOWN_SKIP, TICKET_TEAM_NOT_READY_SKIP, TIED_JOB_RETIRED_REASON,
} from './spare-usage-service';
import { RUNNING_TICKET_RECHECK_MS, TICKET_CHANGED_REASON, TICKET_MOVED_REASON } from './spare-usage-running';
import { SPARE_RUN_VANISHED_REASON } from './spare-time-outcome';
import { HAND_BACK, Harness, LANDED, MIN, READY, STARTED, profile, reading, team } from './spare-usage-service.test-helpers';
import type { Automation, AutomationRun } from '../../shared/types/automation.types';

let h: Harness;

beforeEach(() => {
  vi.useFakeTimers();
  h = new Harness();
});
afterEach(() => {
  h.close();
  vi.useRealTimers();
});

/** The comments Harness has posted on a ticket, in Linear. */
const commentsOn = (n: number): string[] => h.linear.comments.get(`ORC-${n}`) ?? [];
const FIVE = 5 * MIN;

describe('taking an approved ticket (acceptance 1)', () => {
  it('moves the ticket to In Progress, comments, and starts one run on that account in the linked folder', async () => {
    h.approve(1);
    await h.open();
    h.roomyClaude();
    await h.service.pass();

    expect(h.started).toHaveLength(1);
    expect(h.started[0]).toMatchObject({
      identifier: 'ORC-1', linearId: 'lin-ORC-1', provider: 'claude', accountProfileId: 'legacy', folder: '/work/project',
      claim: { accountLabel: 'claude legacy' },
    });
    // The text the run is built from is the text read just now.
    expect(h.started[0].ticket).toMatchObject({ title: 'Ticket 1', hash: 'hash-1', statusId: READY, teamId: 't-orc', projectId: 'p-1' });
    expect(h.claimOf(1)).toMatchObject({ state: 'running', provider: 'claude', accountProfileId: 'legacy', lastSetStatusId: STARTED });
    // The claim and its two writes were recorded together, and the pass sent them.
    expect(h.rowsOf(1)).toEqual(['move:sent', 'comment:sent']);
    expect(h.linear.status.get('ORC-1')).toBe(STARTED);
    expect(commentsOn(1)).toHaveLength(1);
    expect(commentsOn(1)[0]).toContain('Harness has started on this using spare usage on claude legacy.');
  });

  it('reads the queue afresh and the ticket live before it takes anything', async () => {
    h.approve(1);
    await h.open();
    h.roomyClaude();
    await h.service.pass();
    // A cached read first (to see whether anything waits), then one forced read, then the ticket itself.
    expect(h.queueReads).toEqual([{ refresh: false }, { refresh: true }]);
    expect(h.ticketReads).toEqual(['ORC-1']);
  });

  it('does not read the queue again when the first read was already a fresh one', async () => {
    h.cachedAgeMs = 0;
    h.approve(1);
    await h.open();
    h.roomyClaude();
    await h.service.pass();
    expect(h.queueReads).toEqual([{ refresh: false }]);
    expect(h.started).toHaveLength(1);
  });

  it('takes the most urgent ticket first (acceptance 4)', async () => {
    h.approveTicket(1, { priority: 4 });
    h.approveTicket(2, { priority: 1 });
    await h.open();
    h.roomyClaude();
    await h.service.pass();
    expect(h.started.map((input) => input.identifier)).toEqual(['ORC-2']);
  });

  it('lets one run go on each account, never two, and never the same ticket twice', async () => {
    h.profiles = [profile('claude', 'legacy'), profile('codex', 'acct-2')];
    h.approve(1, 2, 3);
    await h.open();
    h.roomyClaude();
    h.setReading(reading('codex', 'acct-2', { takenAt: h.now - MIN }));
    await h.service.pass();
    expect(h.started.map((input) => [input.identifier, input.provider, input.accountProfileId])).toEqual([
      ['ORC-1', 'claude', 'legacy'], ['ORC-2', 'codex', 'acct-2'],
    ]);
    // Both accounts are busy: the third ticket waits, however many passes go by.
    h.advance(FIVE);
    h.roomyClaude();
    h.setReading(reading('codex', 'acct-2', { takenAt: h.now - MIN }));
    await h.service.pass();
    await h.service.pass();
    expect(h.started).toHaveLength(2);
    expect(h.claims.running().map((claim) => claim.linearId).sort()).toEqual(['lin-ORC-1', 'lin-ORC-2']);
  });

  it('takes no ticket for an account that already has a run, and takes one again when that run ends', async () => {
    await h.startOneRun();
    h.approve(2);
    h.advance(FIVE);
    h.roomyClaude();
    await h.service.pass();
    expect(h.started).toHaveLength(1);
    h.endRun(h.claimOf(1).runId, 'landed');
    h.roomyClaude();
    await h.service.pass();
    expect(h.started.map((input) => input.identifier)).toEqual(['ORC-1', 'ORC-2']);
  });

  it('does not take a ticket whose start is still waiting to be sent, nor one whose last writes are', async () => {
    // The ticket is still in the ready status in Linear until the move is sent, so the queue still lists it.
    h.linear.downFor.add('ORC-1');
    h.approve(1, 2);
    await h.open();
    h.roomyClaude();
    await h.service.pass();
    expect(h.rowsOf(1)).toEqual(['move:pending', 'comment:pending']);
    expect(h.queueRowsListed()).toContain('ORC-1');
    h.profiles = [profile('claude', 'legacy'), profile('claude', 'acct-b')];
    h.setReading(reading('claude', 'acct-b', { takenAt: h.now - MIN }));
    h.advance(31 * MIN);
    h.roomyClaude();
    h.setReading(reading('claude', 'acct-b', { takenAt: h.now - MIN }));
    await h.service.pass();
    // acct-b takes ORC-2 (not the one claimed), and ORC-1 is not claimed again.
    expect(h.started.map((input) => [input.identifier, input.accountProfileId])).toEqual([['ORC-1', 'legacy'], ['ORC-2', 'acct-b']]);
  });

  it('does not take a ticket back that was handed back while its writes are still unsent', async () => {
    const { runId } = await h.startOneRun();
    h.linear.downFor.add('ORC-1');
    h.advance(FIVE);
    h.endRun(runId, 'parked');
    h.roomyClaude();
    await h.service.pass();
    expect(h.claimOf(1).state).toBe('handed-back');
    expect(h.outbox.listForTicket('lin-ORC-1').some((row) => row.state === 'pending')).toBe(true);
    // The hand-back's move to Todo has not been made, so the ticket still reads as ready: it is not claimed again.
    h.linear.status.set('ORC-1', READY);
    h.advance(31 * MIN);
    h.roomyClaude();
    await h.service.pass();
    expect(h.started).toHaveLength(1);
  });
});

describe('what stops a claim from being taken', () => {
  beforeEach(async () => {
    await h.open();
    h.roomyClaude();
  });

  it('skips a ticket that is no longer in the ready status when it is read live, and says so', async () => {
    h.approve(1);
    h.queueRows = h.snapshotRows();
    h.linear.status.set('ORC-1', 'st-backlog');
    await h.service.pass();
    expect(h.started).toEqual([]);
    expect(h.claims.list()).toEqual([]);
    expect(h.service.skipReasonFor('lin-ORC-1', null)).toBe(TICKET_NOT_READY_SKIP);
    expect(h.ticketReads).toEqual(['ORC-1']);
  });

  it('skips a ticket whose live read names no status: a status Linear did not name is not "still ready"', async () => {
    h.approve(1);
    h.statusUnknown.add('ORC-1');
    await h.service.pass();
    expect(h.started).toEqual([]);
    expect(h.service.skipReasonFor('lin-ORC-1', null)).toBe(TICKET_STATUS_UNKNOWN_SKIP);
  });

  it.each([
    ['gone from Linear', (): void => { h.gone.add('ORC-1'); }, TICKET_GONE_SKIP],
    ['moved to another team', (): void => { h.tickets.set('ORC-1', { ...h.tickets.get('ORC-1')!, teamId: 't-other' }); }, TICKET_OTHER_TEAM_SKIP],
    ['moved to another project', (): void => { h.tickets.set('ORC-1', { ...h.tickets.get('ORC-1')!, projectId: 'p-2' }); }, TICKET_PROJECT_CHANGED_SKIP],
    ['moved out of any project', (): void => { h.tickets.set('ORC-1', { ...h.tickets.get('ORC-1')!, projectId: null }); }, TICKET_PROJECT_CHANGED_SKIP],
    ['too long for a prompt', (): void => { h.tickets.set('ORC-1', { ...h.tickets.get('ORC-1')!, description: 'x'.repeat(20_000) }); }, BRIEF_TOO_LONG_SKIP],
  ])('skips a ticket %s between the queue read and the live read, writing nothing', async (_name, change, reason) => {
    h.approve(1);
    h.queueRows = h.snapshotRows();
    change();
    await h.service.pass();
    expect(h.started).toEqual([]);
    expect(h.claims.list()).toEqual([]);
    expect(h.outbox.openCount()).toBe(0);
    expect(h.service.skipReasonFor('lin-ORC-1', null)).toBe(reason);
  });

  it('skips the tickets of a team that is not ready when the queue is read, and gives the team\'s reasons', async () => {
    h.approve(1);
    h.queueRows = h.snapshotRows();
    h.teamReady = false;
    h.teamReasons = ['1 other person is a member of this team and is not on its list.'];
    await h.service.pass();
    expect(h.started).toEqual([]);
    expect(h.ticketReads).toEqual(['ORC-1']);
    expect(h.service.skipReasonFor('lin-ORC-1', null)).toBe(`${TICKET_TEAM_NOT_READY_SKIP} 1 other person is a member of this team and is not on its list.`);
  });

  it('starts nothing for a team that has a third member: its tickets are not in the queue at all (acceptance 2)', async () => {
    h.approve(1);
    h.teamReady = false;
    h.teamReasons = ['1 other person is a member of this team and is not on its list.'];
    await h.service.pass();
    expect(h.started).toEqual([]);
    expect(h.ticketReads).toEqual([]);
    expect(h.service.accountStatuses()[0].noApprovedTickets).toBe(true);
  });

  it('writes nothing and skips with the refusal\'s own words when the Plan Queue refuses the run', async () => {
    h.approve(1);
    h.startRefusal = 'ORC-1 is already in a run.';
    await h.service.pass();
    expect(h.started).toEqual([]);
    expect(h.claims.list()).toEqual([]);
    expect(h.outbox.openCount()).toBe(0);
    expect(h.service.skipReasonFor('lin-ORC-1', null)).toBe('ORC-1 is already in a run.');
  });

  it('goes on to the next ticket when the top one is passed over, and tries only a few', async () => {
    h.approve(1, 2);
    h.gone.add('ORC-1');
    await h.service.pass();
    expect(h.started.map((input) => input.identifier)).toEqual(['ORC-2']);

    const later = new Harness();
    try {
      later.approve(1, 2, 3, 4, 5, 6, 7);
      for (let n = 1; n <= 7; n++) later.gone.add(`ORC-${n}`);
      await later.open();
      later.roomyClaude();
      await later.service.pass();
      expect(later.ticketReads).toHaveLength(MAX_TICKETS_TRIED_PER_ACCOUNT);
    } finally {
      later.close();
    }
  });

  it('passes over a ticket whose team does not let this provider see it, and takes none', async () => {
    h.teams = [team(['codex'])];
    h.approve(1);
    await h.service.pass();
    expect(h.started).toEqual([]);
    expect(h.ticketReads).toEqual([]);
    expect(h.service.accountStatuses()[0].noApprovedTickets).toBe(true);
  });

  it('lists a ticket whose project has no linked folder as skipped, and never starts it', async () => {
    h.approveTicket(1, { folder: null });
    await h.service.pass();
    expect(h.started).toEqual([]);
    expect(h.ticketReads).toEqual([]);
    expect(h.service.accountStatuses()[0].noApprovedTickets).toBe(true);
  });

  it('starts nothing while Linear cannot be read, and the status says why', async () => {
    h.approve(1);
    h.queueMode = 'throw';
    await h.service.pass();
    expect(h.started).toEqual([]);
    expect(h.service.accountStatuses()[0].linearProblem).toBe(LINEAR_UNREADABLE);
    expect(h.readFailureNotes).toHaveLength(1);
    h.queueMode = 'held';
    await h.service.pass();
    expect(h.service.accountStatuses()[0].linearProblem).toBe(h.heldReason);
    h.queueMode = 'read';
    h.ticketReadFails.add('ORC-1');
    await h.service.pass();
    expect(h.started).toEqual([]);
    expect(h.service.accountStatuses()[0].linearProblem).toBe(LINEAR_UNREADABLE);
    h.ticketReadFails.clear();
    await h.service.pass();
    expect(h.started).toHaveLength(1);
    expect(h.service.accountStatuses()[0].linearProblem).toBeNull();
  });
});

describe('a ticket that is edited while it runs (acceptance 5)', () => {
  it('stops the run, hands the ticket back with the "changed" comment, and builds nothing more from the old text', async () => {
    const { runId } = await h.startOneRun();
    h.advance(FIVE);
    h.edit(1);
    h.roomyClaude();
    await h.service.pass();

    expect(h.stops).toEqual([{ runId, reason: TICKET_CHANGED_REASON, claimStateAtStop: 'handed-back' }]);
    expect(h.claimOf(1)).toMatchObject({ state: 'handed-back', reason: TICKET_CHANGED_REASON });
    expect(h.linear.status.get('ORC-1')).toBe(HAND_BACK);
    expect(commentsOn(1).at(-1)).toContain('This ticket changed while Harness was working on it, so the work stopped.');
    // It is in Todo now, not in the ready status: nothing takes it again until a person moves it back.
    h.advance(31 * MIN);
    h.roomyClaude();
    await h.service.pass();
    expect(h.started).toHaveLength(1);
  });

  it.each([
    ['its team changes', (): void => { h.tickets.set('ORC-1', { ...h.tickets.get('ORC-1')!, teamId: 't-other' }); }],
    ['its project changes', (): void => { h.tickets.set('ORC-1', { ...h.tickets.get('ORC-1')!, projectId: 'p-2' }); }],
    ['it is deleted', (): void => { h.gone.add('ORC-1'); }],
  ])('stops the run when %s', async (_name, change) => {
    await h.startOneRun();
    h.advance(FIVE);
    change();
    await h.service.pass();
    expect(h.stops).toHaveLength(1);
    expect(h.claimOf(1)).toMatchObject({ state: 'handed-back', reason: TICKET_CHANGED_REASON });
  });

  it('leaves a ticket whose text is unchanged alone, and does not count Harness\'s own comment as an edit', async () => {
    await h.startOneRun();
    h.advance(FIVE);
    await h.service.pass();
    expect(h.stops).toEqual([]);
    expect(h.claimOf(1).state).toBe('running');
    expect(h.ticketReads.filter((identifier) => identifier === 'ORC-1')).toHaveLength(2);
  });

  it('reads a running ticket at most once in four minutes, however many passes there are', async () => {
    await h.startOneRun();
    const reads = (): number => h.ticketReads.length;
    const before = reads();
    h.advance(RUNNING_TICKET_RECHECK_MS - 1000);
    await h.service.pass();
    await h.service.pass();
    expect(reads()).toBe(before);
    h.advance(1000);
    await h.service.pass();
    expect(reads()).toBe(before + 1);
  });

  it('stops the run once when the Plan Queue\'s own check finds the change first, and the pass finds nothing more to do', async () => {
    const { runId } = await h.startOneRun();
    const itemId = h.claimOf(1).itemId;
    h.changeHandler!(itemId, 'changed');
    await vi.advanceTimersByTimeAsync(10);
    h.changeHandler!(itemId, 'changed');
    await vi.advanceTimersByTimeAsync(10);
    expect(h.stops).toEqual([{ runId, reason: TICKET_CHANGED_REASON, claimStateAtStop: 'handed-back' }]);
    h.edit(1);
    h.advance(FIVE);
    await h.service.pass();
    expect(h.stops).toHaveLength(1);
    expect(h.outbox.listForTicket('lin-ORC-1').filter((row) => row.op === 'comment')).toHaveLength(2);
  });

  it('ignores the Plan Queue\'s word for a job that has no running claim', async () => {
    await h.startOneRun();
    h.changeHandler!('item-unknown', 'changed');
    await vi.advanceTimersByTimeAsync(10);
    expect(h.stops).toEqual([]);
  });

  it('skips the edit check, and holds nothing, while Linear cannot be read', async () => {
    const { runId } = await h.startOneRun();
    h.advance(FIVE);
    h.edit(1);
    h.linear.down = true;
    await h.service.pass();
    expect(h.stops).toEqual([]);
    expect(h.runs.get(runId)?.status).toBe('running');
    expect(h.readFailureNotes.length).toBeGreaterThan(0);
    // Linear comes back: the edit is found on the next look, and the writes it queued are sent in order.
    h.linear.down = false;
    h.advance(FIVE);
    await h.service.pass();
    expect(h.stops).toHaveLength(1);
    expect(h.linear.status.get('ORC-1')).toBe(HAND_BACK);
  });
});

describe('a person moving a running ticket (spec acceptance 12)', () => {
  it('stops the run with a comment and does not move the ticket', async () => {
    const { runId } = await h.startOneRun();
    h.linear.status.set('ORC-1', HAND_BACK);
    h.advance(FIVE);
    await h.service.pass();

    expect(h.stops).toEqual([{ runId, reason: TICKET_MOVED_REASON, claimStateAtStop: 'handed-back' }]);
    expect(h.claimOf(1)).toMatchObject({ state: 'handed-back', reason: TICKET_MOVED_REASON });
    expect(h.outbox.listForTicket('lin-ORC-1').slice(2).map((row) => row.op)).toEqual(['comment']);
    expect(h.linear.applied.filter((write) => write.startsWith('move'))).toEqual([`move ORC-1 ${STARTED}`]);
    expect(h.linear.status.get('ORC-1')).toBe(HAND_BACK);
    expect(commentsOn(1).at(-1)).toContain('Someone moved this ticket while Harness was working on it');
  });

  it.each([['Done', 'st-done'], ['Ready for QA/Test', LANDED], ['Backlog', 'st-backlog']])('treats a move to %s as an instruction to stop', async (_name, statusId) => {
    await h.startOneRun();
    h.linear.status.set('ORC-1', statusId);
    h.advance(FIVE);
    await h.service.pass();
    expect(h.stops).toHaveLength(1);
    expect(h.claimOf(1).reason).toBe(TICKET_MOVED_REASON);
  });

  it('does not take a ticket that is still in the ready status because Harness\'s own move has not been sent yet for a move by a person', async () => {
    h.linear.downFor.add('ORC-1');
    await h.startOneRun();
    expect(h.rowsOf(1)).toEqual(['move:pending', 'comment:pending']);
    // Live, the ticket still says ready: that is Harness's unsent move, not a person's.
    h.advance(FIVE);
    h.roomyClaude();
    await h.service.pass();
    expect(h.stops).toEqual([]);
    expect(h.claimOf(1).state).toBe('running');
  });

  it('does not take the ticket still being in the ready status as a person\'s move when Harness gave up on its start move', async () => {
    h.linear.downFor.add('ORC-1');
    await h.startOneRun();
    for (const row of h.outbox.listForTicket('lin-ORC-1')) h.outbox.markDropped(row.id, row.op === 'move' ? 'gave-up' : 'move-not-made', h.now);
    expect(h.rowsOf(1)).toEqual(['move:dropped', 'comment:dropped']);
    h.advance(FIVE);
    h.roomyClaude();
    await h.service.pass();
    expect(h.stops).toEqual([]);
    expect(h.claimOf(1).state).toBe('running');
  });

  it('does nothing when Linear names no status for the ticket', async () => {
    await h.startOneRun();
    h.statusUnknown.add('ORC-1');
    h.advance(FIVE);
    await h.service.pass();
    expect(h.stops).toEqual([]);
  });
});

describe('the usage stop lines', () => {
  const lines: [keyof typeof STOP_REASONS, () => void][] = [
    ['five-hour', () => h.roomyClaude({ fiveHour: 91 })],
    ['week', () => h.roomyClaude({ used: 98.5 })],
    ['paid-credits', () => { h.paidCredits = true; h.roomyClaude(); }],
  ];

  it.each(lines)('cancels the run and hands the ticket back with its reason at the %s line', async (line, reach) => {
    const { runId } = await h.startOneRun();
    h.advance(MIN);
    reach();
    await h.service.pass();
    expect(h.stops).toEqual([{ runId, reason: STOP_REASONS[line], claimStateAtStop: 'handed-back' }]);
    expect(h.claimOf(1)).toMatchObject({ state: 'handed-back', reason: STOP_REASONS[line] });
    expect(commentsOn(1).at(-1)).toContain(STOP_REASONS[line]);
    expect(commentsOn(1).at(-1)).toContain('Move it to Ready for Harness to try again.');
    expect(h.linear.status.get('ORC-1')).toBe(HAND_BACK);
  });

  it('stops a claim on an account whose switch has been turned off once a limit is reached, but not before', async () => {
    await h.startOneRun();
    h.profiles = [profile('claude', 'legacy', { useSpareUsage: false })];
    h.advance(MIN);
    h.roomyClaude();
    await h.service.pass();
    expect(h.stops).toEqual([]);
    h.roomyClaude({ fiveHour: 95 });
    await h.service.pass();
    expect(h.stops).toHaveLength(1);
  });

  it('stops a claim whose account has been removed when a limit is reached', async () => {
    await h.startOneRun();
    h.profiles = [];
    h.advance(MIN);
    h.paidCredits = true;
    await h.service.pass();
    expect(h.stops).toHaveLength(1);
  });

  it('leaves a run going and starts nothing new when the weekly reset passes mid-run', async () => {
    await h.startOneRun();
    h.approve(2);
    h.advance(21 * 60 * MIN);
    h.roomyClaude({ hoursToReset: -1 });
    await h.service.pass();
    expect(h.stops).toEqual([]);
    expect(h.started).toHaveLength(1);
  });

  it('records a stopped run as handed back even when the Plan Queue will not stop it', async () => {
    h.stopFails = true;
    await h.startOneRun();
    h.advance(MIN);
    h.paidCredits = true;
    h.roomyClaude();
    await h.service.pass();
    expect(h.stops).toHaveLength(1);
    expect(h.claimOf(1).state).toBe('handed-back');
  });
});

describe('Stop on the page', () => {
  it('sets the run aside and hands the ticket back with "Stopped by you"', async () => {
    const { runId } = await h.startOneRun();
    expect(await h.service.stopTicket('lin-ORC-1')).toEqual({ kind: 'stopping' });
    expect(h.stops).toEqual([{ runId, reason: STOPPED_BY_YOU, claimStateAtStop: 'handed-back' }]);
    expect(h.claimOf(1)).toMatchObject({ state: 'handed-back', reason: STOPPED_BY_YOU });
    await vi.advanceTimersByTimeAsync(2000);
    expect(h.linear.status.get('ORC-1')).toBe(HAND_BACK);
    expect(commentsOn(1).at(-1)).toContain('Reason: Stopped by you');
    expect(h.linear.applied.some((write) => write.startsWith('move ORC-1 st-done'))).toBe(false);
  });

  it('refuses a ticket that is not running, and one that has already ended', async () => {
    expect(await h.service.stopTicket('lin-ORC-9')).toEqual({ kind: 'refused', reason: 'This ticket is not running.' });
    await h.startOneRun();
    await h.service.stopTicket('lin-ORC-1');
    expect(await h.service.stopTicket('lin-ORC-1')).toEqual({ kind: 'refused', reason: 'This ticket is not running.' });
    expect(h.stops).toHaveLength(1);
  });
});

describe('when a run ends', () => {
  it('moves a landed ticket to Ready for QA/Test with the commit, and never to Done (acceptance 6)', async () => {
    const { runId } = await h.startOneRun();
    h.advance(MIN);
    h.endRun(runId, 'landed');
    h.roomyClaude();
    await h.service.pass();
    expect(h.claimOf(1).state).toBe('landed');
    expect(h.linear.status.get('ORC-1')).toBe(LANDED);
    expect(commentsOn(1).at(-1)).toContain('abc1234def');
    expect([...h.linear.status.values()]).not.toContain('st-done');
    expect(h.service.accountStatuses()[0].finishedThisWeek).toBe(1);
  });

  it('hands a set-aside ticket back with the run\'s own reason', async () => {
    const { runId } = await h.startOneRun();
    h.advance(MIN);
    h.endRun(runId, 'parked', 'round-limit');
    h.roomyClaude();
    await h.service.pass();
    expect(h.claimOf(1)).toMatchObject({ state: 'handed-back', reason: 'The work used all its rounds without passing its checks.' });
    expect(h.linear.status.get('ORC-1')).toBe(HAND_BACK);
  });

  it('hands a ticket back, with a fixed reason, when its run has vanished', async () => {
    const { runId } = await h.startOneRun();
    h.runs.delete(runId);
    h.advance(MIN);
    h.roomyClaude();
    await h.service.pass();
    expect(h.claimOf(1)).toMatchObject({ state: 'handed-back', reason: SPARE_RUN_VANISHED_REASON });
  });
});

describe('a restart', () => {
  it('starts nothing twice for a claim that is still running, and leaves its run alone', async () => {
    const { runId } = await h.startOneRun();
    h.approve(2);
    const service = h.restart();
    await service.start();
    h.advance(31 * MIN);
    h.roomyClaude();
    await service.pass();
    expect(h.started).toHaveLength(1);
    expect(h.claims.running()).toHaveLength(1);
    expect(h.stops).toEqual([]);
    expect(h.runs.get(runId)?.status).toBe('running');
    expect(h.outbox.listForTicket('lin-ORC-1')).toHaveLength(2);
    // The 30 quiet minutes after Harness opens apply again.
    expect(service.accountStatuses()[0].decision.reason).toBe('at-capacity');
  });

  it('sends a write that was recorded but not sent exactly once (acceptance 7)', async () => {
    // Linear takes the reads but not the writes: the claim is recorded and its two writes wait.
    h.linear.downFor.add('ORC-1');
    await h.startOneRun();
    expect(h.rowsOf(1)).toEqual(['move:pending', 'comment:pending']);
    const service = h.restart();
    await service.start();
    h.linear.downFor.clear();
    h.advance(11 * MIN);
    await service.pass();
    await service.pass();
    expect(h.linear.applied).toEqual([`move ORC-1 ${STARTED}`, 'comment ORC-1']);
    expect(h.rowsOf(1)).toEqual(['move:sent', 'comment:sent']);
  });

  it('hands a claim back, with a fixed reason, when its run did not survive the restart', async () => {
    const { runId } = await h.startOneRun();
    h.runs.delete(runId);
    const service = h.restart();
    await service.start();
    h.advance(31 * MIN);
    await service.pass();
    expect(h.claimOf(1)).toMatchObject({ state: 'handed-back', reason: SPARE_RUN_VANISHED_REASON });
  });
});

describe('what stage 1 left behind', () => {
  const run = (over: Partial<AutomationRun>): AutomationRun => ({ id: 'arun-1', automationId: 'auto-1', status: 'running', instanceId: 'sess-1', ...over }) as AutomationRun;

  it('stops the runs and the session of a leftover tied automation, and deletes it', async () => {
    h.tied.push({ id: 'auto-1', name: 'Spare time: ORC-9', action: { accountProfileId: 'legacy' } } as unknown as Automation);
    h.automationRuns.set('auto-1', [run({})]);
    h.addSession('sess-1');
    await h.service.start();
    expect(h.stoppedAutomationRuns).toEqual([{ runId: 'arun-1', reason: TIED_JOB_RETIRED_REASON }]);
    expect(h.stoppedSessions).toEqual(['sess-1']);
    expect(h.removedAutomations).toEqual(['auto-1']);
  });

  it('deletes one that never ran, leaves a finished run\'s ended session alone, and touches no other automation', async () => {
    h.tied.push({ id: 'auto-1', name: 'x', action: { accountProfileId: 'legacy' } } as unknown as Automation);
    h.automationRuns.set('auto-1', [run({ status: 'succeeded', instanceId: 'gone-session' })]);
    await h.service.start();
    expect(h.stoppedAutomationRuns).toEqual([]);
    expect(h.stoppedSessions).toEqual([]);
    expect(h.removedAutomations).toEqual(['auto-1']);
  });

  it('tries a delete that failed again at the next pass', async () => {
    h.tied.push({ id: 'auto-1', name: 'x', action: { accountProfileId: 'legacy' } } as unknown as Automation);
    h.removeFails = true;
    await h.service.start();
    expect(h.removedAutomations).toEqual([]);
    h.removeFails = false;
    await h.service.pass();
    expect(h.removedAutomations).toEqual(['auto-1']);
  });

  it('still starts when the start-up sweep fails', async () => {
    h.deps.automations.listTied = async () => { throw new Error('store unavailable'); };
    h.approve(1);
    await h.open();
    h.roomyClaude();
    await h.service.pass();
    expect(h.started).toHaveLength(1);
  });
});
