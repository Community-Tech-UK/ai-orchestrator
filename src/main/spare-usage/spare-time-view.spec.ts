import { describe, expect, it } from 'vitest';
import { SpareTimeListSchema } from '@contracts/schemas/spare-time';
import type { SpareTimeClaim } from './spare-time-claim-store';
import type { SpareQueue, SpareQueueRow } from './spare-time-queue';
import {
  buildSpareTimeList, EVERY_ACCOUNT_BUSY_NOTE, NO_ACCOUNT_SWITCHED_ON_NOTE, NO_SPARE_USAGE_YET_NOTE, SPARE_LIST_FINISHED_SHOWN, startNote,
  type SpareTimeViewInput,
} from './spare-time-view';
import type { SpareAccountStatus } from './spare-usage-service-types';

const status = (over: Partial<Omit<SpareAccountStatus, 'decision'>> & { decision?: Partial<SpareAccountStatus['decision']> } = {}): SpareAccountStatus => {
  const { decision, ...rest } = over;
  return {
    provider: 'claude', accountProfileId: 'acc-1', label: 'Work Claude',
    decision: { mayStart: false, reason: 'outside-window', keptBackPercent: null, usageLeftPercent: 60, windowOpensAt: 1_000, estimatedStartAt: null, stop: null, ...decision },
    held: null, noApprovedTickets: false, linearProblem: null, noTicketStore: false, runningJobs: 0, finishedThisWeek: 0, ...rest,
  };
};

const row = (identifier: string, queued: boolean, position = 1): SpareQueueRow => ({
  ticket: {
    identifier, linearId: `lin-${identifier}`, team: { id: 't-1', key: 'ORC' }, project: { id: 'p-1', name: 'Website' }, priority: 2,
    title: `Title of ${identifier}`, folder: '/work/project', readySince: null,
  },
  verdict: queued ? { queued: true, position } : { queued: false, code: 'no-folder', reason: 'No linked folder.' },
});

const read = (rows: SpareQueueRow[], over: Partial<Extract<SpareQueue, { status: 'read' }>> = {}): SpareQueue =>
  ({ status: 'read', rows, teams: [{ teamId: 't-1', teamKey: 'ORC', teamName: 'Own team', ready: true, reasons: [] }], readAt: 9_000, ageMs: 1_500, ...over });

const claim = (n: number, state: SpareTimeClaim['state'], over: Partial<SpareTimeClaim> = {}): SpareTimeClaim => ({
  id: `c${n}`, linearId: `lin-ORC-${n}`, identifier: `ORC-${n}`, attempt: 1, teamId: 't-1', projectId: 'p-1', priority: 2, provider: 'claude', accountProfileId: 'acc-1',
  runId: `run-${n}`, itemId: `item-${n}`, state, reason: state === 'handed-back' ? 'Because.' : null, lastSetStatusId: 's', claimedAt: n, finishedAt: state === 'running' ? null : n + 1, updatedAt: n,
  ...over,
});

const input = (over: Partial<SpareTimeViewInput> = {}): SpareTimeViewInput => ({
  queue: read([]), claims: [], accountStatuses: [status()],
  accountLabel: (provider, id) => (provider === 'claude' && id === 'acc-1' ? 'Work Claude' : null),
  teamName: (teamId) => (teamId === 't-1' ? 'Own team' : null),
  ticketTitle: (itemId) => `Frozen ${itemId}`,
  skipReason: () => null,
  linearWriteGaveUp: () => false,
  ...over,
});

describe('buildSpareTimeList', () => {
  it('lists queued tickets in order, with the numbered position, then the ones that cannot be taken with their reason', () => {
    const list = buildSpareTimeList(input({ queue: read([row('ORC-1', true, 1), row('ORC-2', true, 2), row('ORC-3', false)]) }));
    expect(list.waiting.map((entry) => [entry.identifier, entry.position, entry.reason])).toEqual([
      ['ORC-1', 1, null], ['ORC-2', 2, null], ['ORC-3', null, 'No linked folder.'],
    ]);
    expect(list.waiting[0]).toMatchObject({ title: 'Title of ORC-1', teamName: 'Own team', priority: 2, linearId: 'lin-ORC-1' });
    expect(list).toMatchObject({ status: 'read', note: null, readAt: 9_000, ageMs: 1_500 });
    expect(list.teams).toEqual([{ teamName: 'Own team', ready: true, reasons: [] }]);
    expect(SpareTimeListSchema.safeParse(list).success).toBe(true);
  });

  it('renumbers positions without gaps when a running ticket is still listed by the queue', () => {
    const list = buildSpareTimeList(input({
      queue: read([row('ORC-1', true, 1), row('ORC-2', true, 2)]),
      claims: [claim(1, 'running')],
    }));
    expect(list.waiting.map((entry) => [entry.identifier, entry.position])).toEqual([['ORC-2', 1]]);
    expect(list.running.map((entry) => entry.identifier)).toEqual(['ORC-1']);
  });

  it('shows the why from the service for a ticket it passed over, and only for a queued one', () => {
    const list = buildSpareTimeList(input({
      queue: read([row('ORC-1', true, 1), row('ORC-2', false)]),
      skipReason: (linearId, readAt) => (readAt === 9_000 ? `passed over ${linearId}` : null),
    }));
    expect(list.waiting.map((entry) => entry.reason)).toEqual(['passed over lin-ORC-1', 'No linked folder.']);
  });

  it('puts the claims in their lists: running oldest first, finished newest first, handed-back with its reason', () => {
    const list = buildSpareTimeList(input({
      claims: [claim(6, 'handed-back'), claim(5, 'landed'), claim(4, 'running'), claim(3, 'running'), claim(2, 'landed'), claim(1, 'handed-back', { reason: 'Stopped by you' })],
    }));
    expect(list.running.map((entry) => entry.identifier)).toEqual(['ORC-3', 'ORC-4']);
    expect(list.landed.map((entry) => [entry.identifier, entry.reason])).toEqual([['ORC-5', null], ['ORC-2', null]]);
    expect(list.handedBack.map((entry) => [entry.identifier, entry.reason])).toEqual([['ORC-6', 'Because.'], ['ORC-1', 'Stopped by you']]);
    expect(list.running[0]).toMatchObject({ title: 'Frozen item-3', teamName: 'Own team', account: { provider: 'claude', accountProfileId: 'acc-1', label: 'Work Claude' }, runId: 'run-3', finishedAt: null });
  });

  it('falls back to the identifier when no title is held, and to a null label for an account that is gone', () => {
    const list = buildSpareTimeList(input({ claims: [claim(1, 'landed', { accountProfileId: 'gone' })], ticketTitle: () => null }));
    expect(list.landed[0]).toMatchObject({ title: 'ORC-1', account: { label: null } });
  });

  it('marks the claims whose Linear writes were given up on', () => {
    const list = buildSpareTimeList(input({
      claims: [claim(1, 'running'), claim(2, 'handed-back')], linearWriteGaveUp: (claimId) => claimId === 'c2',
    }));
    expect(list.running[0]?.linearWriteFailed).toBe(false);
    expect(list.handedBack[0]?.linearWriteFailed).toBe(true);
  });

  it('lists only the latest of each finished kind', () => {
    const many = Array.from({ length: SPARE_LIST_FINISHED_SHOWN + 5 }, (_, n) => claim(n + 1, 'landed')).reverse();
    expect(buildSpareTimeList(input({ claims: many })).landed).toHaveLength(SPARE_LIST_FINISHED_SHOWN);
  });

  it('gives no waiting tickets or teams when Linear is held or unreadable, but still lists the claims', () => {
    const held = buildSpareTimeList(input({ queue: { status: 'held', reason: 'Linear work is paused.' }, claims: [claim(1, 'running')] }));
    expect(held).toMatchObject({ status: 'held', note: 'Linear work is paused.', waiting: [], teams: [], readAt: null, ageMs: null, startNote: null });
    expect(held.running).toHaveLength(1);
    const unreadable = buildSpareTimeList(input({ queue: { status: 'unreadable', note: 'Linear could not be read just now.' } }));
    expect(unreadable).toMatchObject({ status: 'unreadable', note: 'Linear could not be read just now.', waiting: [] });
    expect(SpareTimeListSchema.safeParse(unreadable).success).toBe(true);
  });

  it('says why nothing starts only while a queued ticket is waiting', () => {
    expect(buildSpareTimeList(input({ queue: read([]) })).startNote).toBeNull();
    expect(buildSpareTimeList(input({ queue: read([row('ORC-1', false)]) })).startNote).toBeNull();
    expect(buildSpareTimeList(input({ queue: read([row('ORC-1', true)]) })).startNote).toBe(NO_SPARE_USAGE_YET_NOTE);
  });

  it('carries only titles of a ticket: no address, description or comment field exists on a row', () => {
    const list = buildSpareTimeList(input({ queue: read([row('ORC-1', true)]), claims: [claim(2, 'running')] }));
    for (const entry of [...list.waiting, ...list.running]) {
      expect(Object.keys(entry).some((key) => /url|address|description|brief|comment|text/i.test(key))).toBe(false);
    }
  });
});

describe('startNote', () => {
  it('names the switch when no account has it on', () => {
    expect(startNote([status({ decision: { reason: 'off' } })])).toEqual({ note: NO_ACCOUNT_SWITCHED_ON_NOTE, nextStartAt: null });
    expect(startNote([])).toEqual({ note: NO_ACCOUNT_SWITCHED_ON_NOTE, nextStartAt: null });
  });

  it('gives a held gate\'s own sentence, then a Linear problem', () => {
    expect(startNote([status({ held: { reason: 'Everything is paused.' } })])).toEqual({ note: 'Everything is paused.', nextStartAt: null });
    expect(startNote([status({ linearProblem: 'Linear could not be read just now.' })])).toEqual({ note: 'Linear could not be read just now.', nextStartAt: null });
  });

  it('says nothing when an account may start now', () => {
    expect(startNote([status({ decision: { mayStart: true, reason: null } })])).toEqual({ note: null, nextStartAt: null });
  });

  it('says every account is busy when each one that is on has a run', () => {
    expect(startNote([status({ runningJobs: 1 }), status({ accountProfileId: 'b', runningJobs: 1 })])).toEqual({ note: EVERY_ACCOUNT_BUSY_NOTE, nextStartAt: null });
  });

  it('gives the earliest expected start of an account that is waiting for its window', () => {
    const result = startNote([status({ decision: { estimatedStartAt: 9_000 } }), status({ accountProfileId: 'b', decision: { estimatedStartAt: 5_000 } }), status({ accountProfileId: 'c' })]);
    expect(result).toEqual({ note: NO_SPARE_USAGE_YET_NOTE, nextStartAt: 5_000 });
  });

  it('ignores an account whose switch is off when judging the others', () => {
    const result = startNote([status({ decision: { reason: 'off' } }), status({ accountProfileId: 'b', decision: { estimatedStartAt: 7_000 } })]);
    expect(result).toEqual({ note: NO_SPARE_USAGE_YET_NOTE, nextStartAt: 7_000 });
  });
});
