import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PLAN_QUEUE_CONFIG } from '@contracts/schemas/plan-queue';
import { configForReopen, endRunsPastTheirWindow, nextClockTimeInZone, nextLocalClockTime, windowHasEnded, type WindowEndHost } from './plan-queue-run-window';
import { inspectSetAsideWork, type SetAsideHolding } from './plan-queue-set-aside';
import { newPlanQueueItem, WINDOW_END_ACTOR } from './plan-queue-state';
import type { PlanQueueItem, PlanQueueRun } from './plan-queue.types';

vi.mock('./plan-queue-set-aside', () => ({ inspectSetAsideWork: vi.fn() }));

const originalZone = process.env['TZ'];
beforeEach(() => { process.env['TZ'] = 'Europe/London'; });
afterEach(() => {
  if (originalZone === undefined) delete process.env['TZ']; else process.env['TZ'] = originalZone;
  vi.clearAllMocks();
});

const local = (year: number, month: number, day: number, hours: number, minutes = 0): number => new Date(year, month - 1, day, hours, minutes, 0, 0).getTime();
const clock = (epochMs: number): string => {
  const at = new Date(epochMs);
  return `${at.getFullYear()}-${at.getMonth() + 1}-${at.getDate()} ${at.getHours()}:${String(at.getMinutes()).padStart(2, '0')}`;
};

describe('nextLocalClockTime', () => {
  it('gives 01:30 of the next day from 21:00', () => {
    expect(clock(nextLocalClockTime(local(2026, 12, 8, 21), '01:30'))).toBe('2026-12-9 1:30');
  });

  it('gives 01:30 of the same day from 00:10', () => {
    expect(clock(nextLocalClockTime(local(2026, 12, 9, 0, 10), '01:30'))).toBe('2026-12-9 1:30');
  });

  it('never gives the moment it was asked at: the same minute means tomorrow', () => {
    const now = local(2026, 12, 9, 1, 30);
    expect(clock(nextLocalClockTime(now, '01:30'))).toBe('2026-12-10 1:30');
  });

  it('keeps the local clock over the spring clock change (27 to 28 March 2027)', () => {
    const now = local(2027, 3, 27, 21);
    const endsAt = nextLocalClockTime(now, '03:00');
    expect(clock(endsAt)).toBe('2027-3-28 3:00');
    // The night is an hour short: 5 hours of real time, not 6.
    expect(endsAt - now).toBe(5 * 60 * 60 * 1000);
  });

  it('keeps the local clock over the autumn clock change (30 to 31 October 2027)', () => {
    const now = local(2027, 10, 30, 21);
    const endsAt = nextLocalClockTime(now, '03:00');
    expect(clock(endsAt)).toBe('2027-10-31 3:00');
    // The night is an hour long: 7 hours of real time.
    expect(endsAt - now).toBe(7 * 60 * 60 * 1000);
  });

  it('refuses text that is not a 24-hour time', () => {
    expect(() => nextLocalClockTime(0, '25:00')).toThrow(/HH:MM/);
  });
});

describe('nextClockTimeInZone', () => {
  // The app's own clock is put in a third zone (UTC+05:30), behind Tokyo and ahead of New York and London, so an answer
  // read from it would be wrong.
  beforeEach(() => { process.env['TZ'] = 'Asia/Kolkata'; });

  const utc = (year: number, month: number, day: number, hours: number, minutes = 0): number => Date.UTC(year, month - 1, day, hours, minutes);

  it('reads the clock of a zone ahead', () => {
    // 09:00 UTC is 18:00 in Tokyo, so the next 05:30 there is 9 December: 20:30 UTC on the 8th.
    expect(nextClockTimeInZone(utc(2026, 12, 8, 9), '05:30', 'Asia/Tokyo')).toBe(utc(2026, 12, 8, 20, 30));
  });

  it('reads the clock of a zone behind', () => {
    // 09:00 UTC is 04:00 in New York, so 05:30 is still to come that day.
    expect(nextClockTimeInZone(utc(2026, 12, 8, 9), '05:30', 'America/New_York')).toBe(utc(2026, 12, 8, 10, 30));
  });

  it('gives tomorrow\'s for a time already past today there, and for the minute it was asked at', () => {
    expect(nextClockTimeInZone(utc(2026, 12, 8, 9), '17:00', 'Asia/Tokyo')).toBe(utc(2026, 12, 9, 8));
    expect(nextClockTimeInZone(utc(2026, 12, 8, 9), '18:00', 'Asia/Tokyo')).toBe(utc(2026, 12, 9, 9));
  });

  it('gives the first moment after the gap when the London clocks go forward over the time', () => {
    // On 28 March 2027 London goes from 01:00 GMT straight to 02:00 BST, so no clock there reads 01:30.
    const evening = utc(2027, 3, 27, 21);
    expect(nextClockTimeInZone(evening, '01:30', 'Europe/London')).toBe(utc(2027, 3, 28, 1));
    expect(nextClockTimeInZone(evening, '03:00', 'Europe/London')).toBe(utc(2027, 3, 28, 2));
    // Once the gap has passed, the next 01:30 is the 29th, in BST.
    expect(nextClockTimeInZone(utc(2027, 3, 28, 1), '01:30', 'Europe/London')).toBe(utc(2027, 3, 29, 0, 30));
  });

  it('gives the first of the two when the London clocks go back over the time', () => {
    // On 31 October 2027 London reads 01:30 twice: 00:30 UTC (BST), then 01:30 UTC (GMT).
    expect(nextClockTimeInZone(utc(2027, 10, 30, 21), '01:30', 'Europe/London')).toBe(utc(2027, 10, 31, 0, 30));
    // Between the two, the next moment a London clock reads 01:30 is the second.
    expect(nextClockTimeInZone(utc(2027, 10, 31, 0, 45), '01:30', 'Europe/London')).toBe(utc(2027, 10, 31, 1, 30));
    expect(nextClockTimeInZone(utc(2027, 10, 30, 21), '03:00', 'Europe/London')).toBe(utc(2027, 10, 31, 3));
  });

  it('gives the moment of the jump itself when the clocks go forward between two minutes', () => {
    // Liberia's clocks went forward 44 minutes 30 seconds at 00:44:30 UTC on 7 January 1972, over 00:15.
    const jump = Date.UTC(1972, 0, 7, 0, 44, 30);
    expect(nextClockTimeInZone(utc(1972, 1, 6, 12), '00:15', 'Africa/Monrovia')).toBe(jump);
    expect(nextClockTimeInZone(jump + 15_000, '00:15', 'Africa/Monrovia')).toBe(utc(1972, 1, 8, 0, 15));
  });

  // Newfoundland used to put its clocks back at 00:01: on 1 November 2009 (02:31 UTC) St John's went from 00:01 back
  // to 23:01 on 31 October, so it read both dates in turn twice over.
  it('finds a time on the previous date that the clocks are about to go back to', () => {
    // 02:30:30 UTC is 00:00:30 on 1 November there; the second 23:45 of 31 October is 45 minutes later.
    expect(nextClockTimeInZone(Date.UTC(2009, 10, 1, 2, 30, 30), '23:45', 'America/St_Johns')).toBe(utc(2009, 11, 1, 3, 15));
  });

  it('never gives a moment already past when the clocks have gone back to the previous date', () => {
    // 03:00 UTC is 23:30 on 31 October there, after the change; the first midnight of 1 November has already gone.
    expect(nextClockTimeInZone(utc(2009, 11, 1, 3), '00:00', 'America/St_Johns')).toBe(utc(2009, 11, 1, 3, 30));
  });

  it('refuses an unknown zone and text that is not a 24-hour time', () => {
    expect(() => nextClockTimeInZone(0, '05:30', 'Not/AZone')).toThrow(RangeError);
    expect(() => nextClockTimeInZone(0, '25:00', 'Europe/London')).toThrow(/HH:MM/);
  });
});

describe('windowHasEnded', () => {
  const run = (endsAt?: number): Pick<PlanQueueRun, 'config'> => ({ config: { ...DEFAULT_PLAN_QUEUE_CONFIG.livetests, ...(endsAt === undefined ? {} : { scheduledWindow: { endsAt } }) } });

  it('is false before the end time, true at and after it', () => {
    expect(windowHasEnded(run(1000), 999)).toBe(false);
    expect(windowHasEnded(run(1000), 1000)).toBe(true);
    expect(windowHasEnded(run(1000), 5000)).toBe(true);
  });

  it('is false for a run with no window', () => {
    expect(windowHasEnded(run(), Number.MAX_SAFE_INTEGER)).toBe(false);
  });
});

describe('configForReopen', () => {
  const run = (endsAt?: number): Pick<PlanQueueRun, 'config'> => ({ config: { ...DEFAULT_PLAN_QUEUE_CONFIG.livetests, ...(endsAt === undefined ? {} : { scheduledWindow: { endsAt } }) } });

  it('drops an end time that has passed and keeps every other setting', () => {
    const ended = run(1000);
    const reopened = configForReopen(ended, 1000);
    expect(reopened.scheduledWindow).toBeUndefined();
    expect(reopened).toEqual(run().config);
    expect(ended.config.scheduledWindow).toEqual({ endsAt: 1000 });
  });

  it('keeps an end time still to come, and a run with none is unchanged', () => {
    expect(configForReopen(run(1000), 999).scheduledWindow).toEqual({ endsAt: 1000 });
    expect(configForReopen(run(), 5000)).toEqual(run().config);
  });
});

describe('endRunsPastTheirWindow', () => {
  const NOW = 10_000;
  const runOf = (id: string, endsAt?: number): PlanQueueRun => ({ id, parentInstanceId: 'parent', parentHistoryThreadId: null, kind: 'livetests',
    workspaceCwd: '/repo', status: 'running', relaxation: null, workerProvider: null, workerModel: null, startedAt: 1, endedAt: null,
    config: { ...DEFAULT_PLAN_QUEUE_CONFIG.livetests, baseBranch: 'main', ...(endsAt === undefined ? {} : { scheduledWindow: { endsAt } }) } });
  const itemOf = (id: string, runId: string, patch: Partial<PlanQueueItem> = {}): PlanQueueItem => newPlanQueueItem(id, runId, `/repo/docs/plans/${id}_livetest.md`, 1, { state: 'working', ...patch });

  let runs: PlanQueueRun[];
  let items: Map<string, PlanQueueItem>;
  let holding: Record<string, SetAsideHolding>;
  let lastRepairCheck: Set<string>;
  let cancelled: string[];
  let discarded: { id: string; actor: string }[];
  let discardFails: Set<string>;

  function host(): WindowEndHost {
    return {
      listActiveRuns: () => runs.filter(run => run.status === 'running'),
      listItems: runId => [...items.values()].filter(item => item.runId === runId),
      getItem: id => items.get(id)!,
      getRun: id => runs.find(run => run.id === id)!,
      now: () => NOW,
      // What the real cancel does to each job: park it as `cancelled` unless it is already in an end state.
      cancelRun: async (run, actor) => {
        cancelled.push(`${run.id}:${actor}`);
        for (const item of items.values()) {
          if (item.runId === run.id && !['parked', 'landed', 'skipped'].includes(item.state)) items.set(item.id, { ...item, state: 'parked', parkReason: 'cancelled' });
        }
        run.status = 'cancelled';
      },
      discard: async (id, actor) => {
        if (discardFails.has(id)) throw new Error('could not remove the folder');
        discarded.push({ id, actor });
      },
      stillWanted: id => lastRepairCheck.has(id),
    };
  }

  beforeEach(() => {
    runs = [runOf('night', NOW - 1)];
    items = new Map();
    holding = {};
    lastRepairCheck = new Set();
    cancelled = [];
    discarded = [];
    discardFails = new Set();
    vi.mocked(inspectSetAsideWork).mockImplementation(async item => ({ holding: holding[(item as PlanQueueItem).id] ?? 'nothing', mergesCleanly: null, files: [] }));
  });

  it('cancels a run whose end time has passed and discards a cut-off job whose branch holds nothing', async () => {
    items.set('empty', itemOf('empty', 'night'));
    items.set('already-merged', itemOf('already-merged', 'night', { branchName: 'queue/x' }));
    holding['already-merged'] = 'nothing-new';
    await endRunsPastTheirWindow(host());
    expect(cancelled).toEqual([`night:${WINDOW_END_ACTOR}`]);
    expect(discarded).toEqual([{ id: 'empty', actor: 'the end time' }, { id: 'already-merged', actor: 'the end time' }]);
  });

  it.each<[string, SetAsideHolding]>([['a change', 'new-code'], ['documents only', 'documents-only'], ['an unreadable branch', 'unknown']])('keeps a cut-off job whose branch holds %s', async (_name, kind) => {
    items.set('work', itemOf('work', 'night', { branchName: 'queue/work' }));
    holding['work'] = kind;
    await endRunsPastTheirWindow(host());
    expect(cancelled).toHaveLength(1);
    expect(discarded).toEqual([]);
  });

  it('keeps a cut-off job with a saved PASS', async () => {
    items.set('passed', itemOf('passed', 'night', { verdict: { verdict: 'PASS', findings: [], gatesRun: [], documentComplete: true, needJames: [], notChecked: [] } as unknown as PlanQueueItem['verdict'] }));
    await endRunsPastTheirWindow(host());
    expect(discarded).toEqual([]);
  });

  it('keeps a cut-off job that holds the last open check of an unfinished repair', async () => {
    items.set('repair', itemOf('repair', 'night'));
    lastRepairCheck.add('repair');
    await endRunsPastTheirWindow(host());
    expect(discarded).toEqual([]);
  });

  it('keeps a cut-off job placed on another computer', async () => {
    items.set('away', itemOf('away', 'night', { remote: { nodeId: 'pc', label: 'the Windows PC', branch: 'queue/away', lastExchangedCommit: null, turnStartCommit: null, turnId: null } }));
    await endRunsPastTheirWindow(host());
    expect(discarded).toEqual([]);
  });

  it('leaves a job set aside earlier in the night for setup or for James alone', async () => {
    items.set('setup', itemOf('setup', 'night', { state: 'parked', parkReason: 'needs-setup' }));
    items.set('james', itemOf('james', 'night', { state: 'parked', parkReason: 'needs-james' }));
    await endRunsPastTheirWindow(host());
    expect(cancelled).toHaveLength(1);
    expect(discarded).toEqual([]);
    expect(items.get('setup')).toMatchObject({ state: 'parked', parkReason: 'needs-setup' });
  });

  it('logs a discard that fails and carries on with the others', async () => {
    items.set('a', itemOf('a', 'night'));
    items.set('b', itemOf('b', 'night'));
    discardFails.add('a');
    await endRunsPastTheirWindow(host());
    expect(discarded.map(entry => entry.id)).toEqual(['b']);
  });

  it('leaves a run without a window, and a window still open, untouched', async () => {
    runs = [runOf('ordinary'), runOf('early', NOW + 1)];
    items.set('one', itemOf('one', 'ordinary'));
    items.set('two', itemOf('two', 'early'));
    await endRunsPastTheirWindow(host());
    expect(cancelled).toEqual([]);
    expect(discarded).toEqual([]);
  });

  it('does not discard when the run could not be cancelled', async () => {
    items.set('empty', itemOf('empty', 'night'));
    const failing = { ...host(), cancelRun: async () => { throw new Error('stuck'); } };
    await endRunsPastTheirWindow(failing);
    expect(discarded).toEqual([]);
  });
});
