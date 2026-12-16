import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PLAN_QUEUE_CONFIG } from '@contracts/schemas/plan-queue';
import type { SqliteDriver } from '../db/sqlite-driver';
import { createSqliteWasmDatabase, initSqliteWasm } from '../db/sqlite-wasm-driver';
import { runLoopMigrations } from '../orchestration/loop-schema';
import { PlanQueueSpawnOutOfUsage, USAGE_RECHECK_MS } from './plan-queue-spawn';
import { newPlanQueueItem } from './plan-queue-state';
import { PlanQueueStore } from './plan-queue-store';
import { readQueueHealth } from './plan-queue-health';
import { recordSessionStart } from './plan-queue-timings';
import { nextUsageWait, PlanQueueUsageWaits, USAGE_LONG_RECHECK_MS, usageWaitPlan, type UsageWaitHost, type UsageWaitInput } from './plan-queue-usage-wait';

const HOUR = 60 * 60_000;
const now = 1_000 * HOUR;

describe('nextUsageWait', () => {
  it('waits longer each time, up to an hour', () => {
    expect(nextUsageWait([], now)).toBe(USAGE_RECHECK_MS);
    expect(nextUsageWait([now - 1], now)).toBe(USAGE_RECHECK_MS * 2);
    expect(nextUsageWait(Array.from({ length: 12 }, (_, index) => now - index), now)).toBe(HOUR);
  });

  it('keeps waiting through a whole day of holds', () => {
    expect(nextUsageWait(Array.from({ length: 23 }, (_, index) => now - (index + 1) * HOUR), now)).toBe(HOUR);
  });

  it('gives up once a limit has held the job for a day', () => {
    expect(nextUsageWait(Array.from({ length: 24 }, (_, index) => now - (index + 1) * HOUR), now)).toBeNull();
  });

  it('gives up only on an unbroken stretch, so one old wait does not park a job on a new limit', () => {
    expect(nextUsageWait([now - 25 * HOUR], now)).toBe(USAGE_RECHECK_MS);
    expect(nextUsageWait([now - 72 * HOUR], now)).toBe(USAGE_RECHECK_MS);
  });

  it('counts a day of hourly waits as one stretch', () => {
    expect(nextUsageWait(Array.from({ length: 25 }, (_, index) => now - index * HOUR), now)).toBeNull();
  });
});

const MIN = 60_000;
const DAY = 24 * HOUR;

describe('usageWaitPlan', () => {
  const plan = (age: number, resumeIn: number | null, extra: Partial<UsageWaitInput> = {}) => usageWaitPlan({
    now, startedAt: now - age, resumeAt: resumeIn === null ? null : now + resumeIn, lastResetAt: null, noAccount: false, ...extra });

  it('in a stretch under two hours old waits for a reset under two hours away, and otherwise five minutes', () => {
    expect(plan(10 * MIN, 30 * MIN).waitMs).toBe(30 * MIN);
    expect(plan(10 * MIN, 3 * HOUR).waitMs).toBe(USAGE_RECHECK_MS);
    expect(plan(10 * MIN, null).waitMs).toBe(USAGE_RECHECK_MS);
    expect(plan(10 * MIN, -MIN).waitMs).toBe(USAGE_RECHECK_MS); // a reset that has passed is "none known"
    expect(plan(10 * MIN, 10_000).waitMs).toBe(MIN);
    expect(plan(10 * MIN, 30 * MIN, { noAccount: true }).waitMs).toBe(USAGE_RECHECK_MS);
  });

  it('in a stretch two hours old or more waits for a nearer reset, and otherwise two hours', () => {
    expect(plan(3 * HOUR, null).waitMs).toBe(USAGE_LONG_RECHECK_MS);
    expect(plan(3 * HOUR, 40 * MIN).waitMs).toBe(40 * MIN);
    expect(plan(3 * HOUR, 5 * HOUR).waitMs).toBe(2 * HOUR);
    expect(plan(3 * HOUR, 10_000).waitMs).toBe(MIN);
    expect(plan(3 * HOUR, null, { noAccount: true }).waitMs).toBe(2 * HOUR);
  });

  it('is due to move once the stretch is two hours old, unless a reset under two hours away is coming', () => {
    expect(plan(119 * MIN, null).moveDue).toBe(false);
    expect(plan(121 * MIN, null).moveDue).toBe(true);
    expect(plan(3 * HOUR, 40 * MIN).moveDue).toBe(false);
    expect(plan(3 * HOUR, 5 * HOUR).moveDue).toBe(true);
    expect(plan(3 * HOUR, null, { lastResetAt: now - HOUR }).moveDue).toBe(true);
    expect(plan(3 * HOUR, 40 * MIN, { noAccount: true }).moveDue).toBe(true);
    expect(plan(119 * MIN, null, { noAccount: true }).moveDue).toBe(false);
  });

  it('names a wait a day after the latest reset the stretch knows, or three days when it never had one', () => {
    expect(plan(2 * DAY, null, { lastResetAt: now - 23 * HOUR }).longWait).toBe(false);
    expect(plan(2 * DAY, null, { lastResetAt: now - 25 * HOUR }).longWait).toBe(true);
    expect(plan(2 * DAY, 1 * HOUR, { lastResetAt: now - 25 * HOUR }).longWait).toBe(false); // the later of the two counts
    expect(plan(4 * DAY, null, { lastResetAt: now - 2 * HOUR }).longWait).toBe(false); // three days is only for a stretch never given a reset
    expect(plan(2 * DAY, null).longWait).toBe(false);
    expect(plan(4 * DAY, null).longWait).toBe(true);
    expect(plan(4 * DAY, null, { noAccount: true }).longWait).toBe(false);
    expect(plan(4 * DAY, null, { noAccount: true, lastResetAt: now - 3 * DAY }).longWait).toBe(false);
  });
});

describe('a stretch of waiting for usage, through the real history', () => {
  let db: SqliteDriver;
  beforeAll(() => initSqliteWasm());
  afterEach(() => { db?.close(); vi.useRealTimers(); });

  const T0 = 5_000 * HOUR;
  function setup() {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(T0);
    db = createSqliteWasmDatabase(':memory:'); runLoopMigrations(db);
    const store = new PlanQueueStore(db, () => Date.now());
    const run = { id: 'run', parentInstanceId: 'parent', parentHistoryThreadId: null, kind: 'plans' as const, workspaceCwd: '/repo',
      status: 'running' as const, config: DEFAULT_PLAN_QUEUE_CONFIG.plans, relaxation: null, workerProvider: 'claude', workerModel: null, startedAt: 1, endedAt: null };
    store.upsertRun(run);
    const item = newPlanQueueItem('job', 'run', '/repo/job_plan.md', 1, { state: 'queued' });
    store.upsertItem(item);
    const host = { getItem: () => item, getRun: () => run, history: store.history, notifyParent: vi.fn() };
    const ended: unknown[] = [];
    const make = () => new PlanQueueUsageWaits((id, kind, waitedMs) => ended.push({ id, kind, waitedMs }), host as unknown as UsageWaitHost);
    const rows = (reason: string) => db.prepare('SELECT detail_head FROM plan_queue_item_events WHERE item_id = ? AND reason = ? ORDER BY rowid')
      .all<{ detail_head: string | null }>('job', reason).map(row => (row.detail_head ? JSON.parse(row.detail_head) as Record<string, unknown> : null));
    const count = (reason: string) => (db.prepare('SELECT COUNT(*) AS n FROM plan_queue_item_events WHERE item_id = ? AND reason = ?').get<{ n: number }>('job', reason))!.n;
    const failure = (resumeAt: number | null, blocked?: string) => new PlanQueueSpawnOutOfUsage(resumeAt, 'claude', blocked, 'claude');
    const at = (ms: number) => vi.setSystemTime(ms);
    return { store, host, make, ended, rows, count, failure, at };
  }

  it('writes one usage-wait-began event and no usage-wait row however many tries it takes', () => {
    const { make, count, failure, at, store } = setup();
    const waits = make();
    for (let i = 0; i < 3; i += 1) { waits.start('job', failure(null), 'worker', Date.now()); at(T0 + (i + 1) * 5 * MIN + 1); expect(waits.isWaiting('job')).toBe(false); }
    expect(count('usage-wait-began')).toBe(1);
    expect(count('usage-wait')).toBe(0);
    expect(store.history.listEvents('job').map(event => event.reason).filter(reason => reason?.startsWith('usage-wait'))).toEqual(['usage-wait-began']);
  });

  it('waits for a reset 90 minutes away instead of asking every five minutes, and says when', () => {
    const { make, failure, at } = setup();
    const waits = make();
    const error = failure(T0 + 90 * MIN);
    expect(waits.nextTryAt('job', error, 'worker', Date.now())).toBe(T0 + 90 * MIN);
    waits.start('job', error, 'worker', Date.now());
    at(T0 + 89 * MIN);
    expect(waits.isWaiting('job')).toBe(true);
    at(T0 + 90 * MIN + 1);
    expect(waits.isWaiting('job')).toBe(false);
  });

  it('closes the stretch with one row for its whole length when a session starts, and the next failure opens a new stretch', () => {
    const { make, host, rows, count, failure, at } = setup();
    const waits = make();
    waits.start('job', failure(null), 'worker', Date.now());
    at(T0 + 12 * MIN); waits.start('job', failure(null), 'worker', Date.now());
    at(T0 + 25 * MIN);
    recordSessionStart(host as never, 'job', 'worker', 'w1', 'claude', null);
    expect(rows('usage-wait')).toEqual([{ kind: 'worker', waitedMs: 25 * MIN }]);
    recordSessionStart(host as never, 'job', 'checker', 'c1', 'claude', null); // nothing open: no second row
    expect(count('usage-wait')).toBe(1);
    at(T0 + 40 * MIN); waits.start('job', failure(null), 'check', Date.now());
    expect(count('usage-wait-began')).toBe(2);
  });

  it('closes a checker stretch with kind check', () => {
    const { make, host, rows, failure, at } = setup();
    make().start('job', failure(null), 'check', Date.now());
    at(T0 + 7 * MIN);
    recordSessionStart(host as never, 'job', 'checker', 'c1', 'codex', null);
    expect(rows('usage-wait')).toEqual([{ kind: 'check', waitedMs: 7 * MIN }]);
  });

  it('carries on a stretch that was open before a restart, and counts from the reset it recorded', () => {
    const { make, rows, count, failure, at } = setup();
    make().start('job', failure(T0 + 90 * MIN), 'worker', Date.now());
    at(T0 + 3 * HOUR);
    const restarted = make();
    restarted.start('job', failure(null), 'worker', Date.now());
    expect(count('usage-wait-began')).toBe(1);
    expect(rows('usage-wait-reset')).toEqual([{ resetAt: T0 + 90 * MIN }]);
    // 2 hours old and no reset known: it waits two hours.
    expect(restarted.nextTryAt('job', failure(null), 'worker', Date.now())).toBe(T0 + 3 * HOUR + 2 * HOUR);
  });

  it('clearing the wait closes the stretch with its whole length, even after a restart', () => {
    const { make, rows, failure, at } = setup();
    make().start('job', failure(null), 'worker', Date.now());
    at(T0 + 9 * MIN);
    make().clear('job');
    expect(rows('usage-wait')).toEqual([{ kind: 'worker', waitedMs: 9 * MIN }]);
  });

  it('records the reset once, and again only when it moves at least an hour later', () => {
    const { make, rows, failure, at } = setup();
    const waits = make();
    waits.start('job', failure(T0 + 3 * HOUR), 'worker', Date.now());
    for (let i = 1; i <= 5; i += 1) { at(T0 + i * 6 * MIN); waits.start('job', failure(T0 + 3 * HOUR + i * 10 * MIN), 'worker', Date.now()); }
    expect(rows('usage-wait-reset')).toEqual([{ resetAt: T0 + 3 * HOUR }]);
    at(T0 + 40 * MIN); waits.start('job', failure(T0 + 5 * HOUR + 30 * MIN), 'worker', Date.now());
    expect(rows('usage-wait-reset')).toEqual([{ resetAt: T0 + 3 * HOUR }, { resetAt: T0 + 5 * HOUR + 30 * MIN }]);
  });

  it('writes no reset row for an account wait, and never names it as long', () => {
    const { make, host, rows, count, failure, at } = setup();
    const waits = make();
    waits.start('job', failure(T0 + HOUR, 'The accounts are gone.'), 'worker', Date.now());
    at(T0 + 4 * DAY); waits.start('job', failure(null, 'The accounts are gone.'), 'worker', Date.now());
    expect(rows('usage-wait-reset')).toEqual([]);
    expect(count('usage-wait-long')).toBe(0);
    expect(host.notifyParent).not.toHaveBeenCalled();
  });

  it('names a stretch given a reset a day after it passed, once, and one never given a reset after three days', () => {
    const { make, host, count, failure, at } = setup();
    const waits = make();
    const reset = T0 + 90 * MIN;
    waits.start('job', failure(reset), 'worker', Date.now());
    for (const [hours, named] of [[23, 0], [25, 1], [26, 1], [30, 1]] as const) {
      at(reset + hours * HOUR); waits.start('job', failure(null), 'worker', Date.now());
      expect(count('usage-wait-long')).toBe(named);
      expect(host.notifyParent).toHaveBeenCalledTimes(named);
    }
    expect(host.notifyParent).toHaveBeenCalledWith(expect.objectContaining({ id: 'run' }), expect.stringContaining('claude'), undefined, true);
    expect(vi.mocked(host.notifyParent).mock.calls[0]![1]).toMatch(/waited 26 hours .*due back 25 hours ago.*keeps waiting/s);
  });

  it('names a stretch that was never given a reset at the first try after three days', () => {
    const { make, host, count, failure, at } = setup();
    const waits = make();
    waits.start('job', failure(null), 'worker', Date.now());
    at(T0 + 2 * DAY); waits.start('job', failure(null), 'worker', Date.now());
    expect(count('usage-wait-long')).toBe(0);
    at(T0 + 3 * DAY + MIN); waits.start('job', failure(null), 'worker', Date.now());
    expect(count('usage-wait-long')).toBe(1);
    expect(host.notifyParent).toHaveBeenCalledTimes(1);
    expect(vi.mocked(host.notifyParent).mock.calls[0]![1]).toContain('never given a time');
  });

  it('keeps a hold from a limit hit mid-turn as its own usage-wait row with no stretch', () => {
    const { make, rows, count, ended, failure, at } = setup();
    const waits = make();
    waits.start('job', failure(null), 'worker', Date.now(), 10 * MIN);
    at(T0 + 11 * MIN);
    expect(waits.isWaiting('job')).toBe(false);
    expect(ended).toEqual([{ id: 'job', kind: 'worker', waitedMs: 10 * MIN }]);
    expect(count('usage-wait-began')).toBe(0);
    expect(rows('usage-wait')).toEqual([]); // the flow's callback writes that row; the class opens no stretch
  });

  it('adds up in Queue health to the length of the stretch, not to the number of tries', () => {
    const { make, host, store, failure, at } = setup();
    store.upsertItem(newPlanQueueItem('job', 'run', '/repo/job_plan.md', 1, { state: 'preparing' }));
    const waits = make();
    for (let i = 0; i < 4; i += 1) { at(T0 + i * 6 * MIN); waits.start('job', failure(null), 'worker', Date.now()); }
    at(T0 + 30 * MIN);
    recordSessionStart(host as never, 'job', 'worker', 'w1', 'claude', null);
    expect(readQueueHealth(db, T0 + HOUR).waiting.waitingMs).toBe(30 * MIN);
  });
});
