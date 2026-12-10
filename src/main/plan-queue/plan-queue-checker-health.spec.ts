import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PLAN_QUEUE_CONFIG } from '@contracts/schemas/plan-queue';
import type { SqliteDriver } from '../db/sqlite-driver';
import { runLoopMigrations } from '../orchestration/loop-schema';
import {
  CHECKER_HELD_OUT, CHECKER_LEFT_OUT, CHECKER_PUT_BACK, noteCheckersHeld, noteCheckerStarted, noteCheckerStartFailed, PlanQueueCheckerHealth,
} from './plan-queue-checker-health';
import type { PlanQueueFlowHost } from './plan-queue-host';
import { newPlanQueueItem } from './plan-queue-state';
import { PlanQueueStore } from './plan-queue-store';
import type { PlanQueueRun } from './plan-queue.types';

const DAY = 24 * 60 * 60 * 1000;
let db: SqliteDriver;
let now: number;
let health: PlanQueueCheckerHealth;
beforeEach(() => {
  db = new Database(':memory:') as unknown as SqliteDriver;
  runLoopMigrations(db);
  now = 1_000_000;
  health = new PlanQueueCheckerHealth(db, () => now);
});
afterEach(() => { db.close(); });

describe('PlanQueueCheckerHealth', () => {
  it('does nothing for one failed start', () => {
    expect(health.recordStartFailed('antigravity')).toEqual({ leftOut: false });
    expect(health.isOut('antigravity', now)).toBe(false);
    expect(health.outProviders()).toEqual([]);
  });

  it('leaves a provider out at its second failed start in a row, once', () => {
    health.recordStartFailed('antigravity');
    expect(health.recordStartFailed('antigravity')).toEqual({ leftOut: true });
    expect(health.isOut('antigravity', now)).toBe(true);
    expect(health.outProviders()).toEqual([{ provider: 'antigravity', held: false }]);
    // A third failure (a failed trial) is not a new leaving-out.
    expect(health.recordStartFailed('antigravity')).toEqual({ leftOut: false });
  });

  it('counts failures in a row: a start in between begins the count again', () => {
    health.recordStartFailed('antigravity');
    expect(health.recordStarted('antigravity')).toEqual({ putBack: false });
    expect(health.recordStartFailed('antigravity')).toEqual({ leftOut: false });
    expect(health.isOut('antigravity', now)).toBe(false);
  });

  it('keeps each provider\'s count to itself', () => {
    health.recordStartFailed('antigravity');
    health.recordStartFailed('cursor');
    expect(health.outProviders()).toEqual([]);
  });

  it('puts a provider back at its first start', () => {
    health.recordStartFailed('antigravity');
    health.recordStartFailed('antigravity');
    expect(health.recordStarted('antigravity')).toEqual({ putBack: true });
    expect(health.isOut('antigravity', now)).toBe(false);
    expect(health.outProviders()).toEqual([]);
  });

  it('has a trial due only after a day, and not after 14 days', () => {
    health.recordStartFailed('antigravity');
    health.recordStartFailed('antigravity');
    expect(health.trialDue('antigravity', now + DAY - 1)).toBe(false);
    expect(health.isOut('antigravity', now + DAY - 1)).toBe(true);
    expect(health.trialDue('antigravity', now + DAY)).toBe(true);
    expect(health.isOut('antigravity', now + DAY)).toBe(false);
    expect(health.trialDue('antigravity', now + 14 * DAY)).toBe(false);
    expect(health.trialDue('claude', now + DAY)).toBe(false);
  });

  it('counts the next trial from the last one: a stamped or failed trial waits another day', () => {
    health.recordStartFailed('antigravity');
    health.recordStartFailed('antigravity');
    now += 2 * DAY;
    expect(health.claimTrial('antigravity', now)).not.toBeNull();
    expect(health.trialDue('antigravity', now + DAY - 1)).toBe(false);
    expect(health.trialDue('antigravity', now + DAY)).toBe(true);
    now += DAY;
    // A failed trial only stamps the time; the provider stays out and is not named again.
    expect(health.recordStartFailed('antigravity')).toEqual({ leftOut: false });
    expect(health.trialDue('antigravity', now + DAY - 1)).toBe(false);
    expect(health.isOut('antigravity', now)).toBe(true);
  });

  it('lets a trial be taken once: a second claim finds none due, and a released one can be taken again', () => {
    health.recordStartFailed('antigravity');
    health.recordStartFailed('antigravity');
    now += DAY;
    const claim = health.claimTrial('antigravity', now);
    expect(claim).not.toBeNull();
    expect(health.claimTrial('antigravity', now)).toBeNull();
    health.releaseTrial(claim!);
    expect(health.claimTrial('antigravity', now)).not.toBeNull();
    expect(health.claimTrial('claude', now)).toBeNull();
  });

  it('leaves a later stamp alone when an old claim is released', () => {
    health.recordStartFailed('antigravity');
    health.recordStartFailed('antigravity');
    now += DAY;
    const claim = health.claimTrial('antigravity', now)!;
    now += 1000;
    health.recordStartFailed('antigravity');
    health.releaseTrial(claim);
    expect(health.trialDue('antigravity', now + DAY - 1)).toBe(false);
  });

  it('holds a provider after 14 days with no start, once, and no trial is due after that', () => {
    health.recordStartFailed('antigravity');
    health.recordStartFailed('antigravity');
    expect(health.holdExpired(now + 14 * DAY - 1)).toEqual([]);
    expect(health.holdExpired(now + 14 * DAY)).toEqual(['antigravity']);
    expect(health.holdExpired(now + 20 * DAY)).toEqual([]);
    expect(health.outProviders()).toEqual([{ provider: 'antigravity', held: true }]);
    expect(health.trialDue('antigravity', now + 20 * DAY)).toBe(false);
    expect(health.isOut('antigravity', now + 20 * DAY)).toBe(true);
  });

  it('does not put a held provider back at a start; only James\'s put-back does', () => {
    health.recordStartFailed('antigravity');
    health.recordStartFailed('antigravity');
    health.holdExpired(now + 14 * DAY);
    expect(health.recordStarted('antigravity')).toEqual({ putBack: false });
    expect(health.isOut('antigravity', now + 15 * DAY)).toBe(true);
  });

  it('putCheckerBack clears the row, held or not, and says whether there was one', () => {
    health.recordStartFailed('antigravity');
    health.recordStartFailed('antigravity');
    health.holdExpired(now + 14 * DAY);
    expect(health.putCheckerBack('antigravity')).toBe(true);
    expect(health.outProviders()).toEqual([]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM plan_queue_checker_health').get<{ n: number }>()!.n).toBe(0);
    expect(health.putCheckerBack('antigravity')).toBe(false);
    // A provider put back starts clean: one failure does not leave it out.
    expect(health.recordStartFailed('antigravity')).toEqual({ leftOut: false });
  });
});

describe('the notices', () => {
  const run: PlanQueueRun = { id: 'run', parentInstanceId: 'chat', parentHistoryThreadId: null, kind: 'plans', workspaceCwd: '/repo', status: 'running',
    config: DEFAULT_PLAN_QUEUE_CONFIG.plans, relaxation: null, workerProvider: null, workerModel: null, startedAt: 1, endedAt: null };
  let store: PlanQueueStore;
  let notifyParent: ReturnType<typeof vi.fn<PlanQueueFlowHost['notifyParent']>>;
  const host = () => ({ store, history: store.history, getItem: (id: string) => store.getItem(id)!, notifyParent });
  const events = (reason: string) => db.prepare('SELECT detail_head AS detail FROM plan_queue_item_events WHERE reason = ?').all<{ detail: string }>(reason).map(row => row.detail);
  beforeEach(() => {
    store = new PlanQueueStore(db, () => now);
    store.upsertRun(run);
    store.upsertItem(newPlanQueueItem('item', 'run', '/repo/a_plan.md', 1, { state: 'verifying' }));
    notifyParent = vi.fn<PlanQueueFlowHost['notifyParent']>();
  });

  it('sends one notice and one event when a reviewer is left out, and none for the first failure', () => {
    noteCheckerStartFailed(host(), run, 'item', 'antigravity');
    expect(notifyParent).not.toHaveBeenCalled();
    noteCheckerStartFailed(host(), run, 'item', 'antigravity');
    expect(notifyParent).toHaveBeenCalledTimes(1);
    const [, message, , modelVisible] = notifyParent.mock.calls[0]!;
    expect(message).toContain('the Antigravity reviewer could not start twice in a row');
    expect(message).toContain('other reviewers are used');
    expect(message).toContain('once a day');
    expect(modelVisible).toBe(true);
    expect(events(CHECKER_LEFT_OUT)).toHaveLength(1);
    noteCheckerStartFailed(host(), run, 'item', 'antigravity');
    expect(notifyParent).toHaveBeenCalledTimes(1);
    expect(events(CHECKER_LEFT_OUT)).toHaveLength(1);
  });

  it('writes one put-back event, without a notice, at the first start after being left out', () => {
    noteCheckerStartFailed(host(), run, 'item', 'antigravity');
    noteCheckerStartFailed(host(), run, 'item', 'antigravity');
    notifyParent.mockClear();
    noteCheckerStarted(host(), run, 'item', 'antigravity');
    noteCheckerStarted(host(), run, 'item', 'antigravity');
    expect(events(CHECKER_PUT_BACK)).toHaveLength(1);
    expect(notifyParent).not.toHaveBeenCalled();
    expect(store.checkerHealth.isOut('antigravity', now)).toBe(false);
  });

  it('records no put-back event for a start that was never in doubt', () => {
    noteCheckerStarted(host(), run, 'item', 'claude');
    expect(events(CHECKER_PUT_BACK)).toEqual([]);
  });

  it('holds a reviewer once, with a notice that says how to put it back', () => {
    noteCheckerStartFailed(host(), run, 'item', 'antigravity');
    noteCheckerStartFailed(host(), run, 'item', 'antigravity');
    notifyParent.mockClear();
    noteCheckersHeld(host(), run, 'item', now + 13 * DAY);
    expect(notifyParent).not.toHaveBeenCalled();
    noteCheckersHeld(host(), run, 'item', now + 14 * DAY);
    noteCheckersHeld(host(), run, 'item', now + 15 * DAY);
    expect(notifyParent).toHaveBeenCalledTimes(1);
    expect(notifyParent.mock.calls[0]![1]).toContain('To put it back, ask any Harness chat to put the Antigravity reviewer back in the Plan Queue.');
    expect(events(CHECKER_HELD_OUT)).toHaveLength(1);
  });

  it('finds the job a notice was written on, by the reviewer it names', () => {
    noteCheckerStartFailed(host(), run, 'item', 'antigravity');
    noteCheckerStartFailed(host(), run, 'item', 'antigravity');
    expect(store.checkerHealth.latestNoticeJob('antigravity')).toMatchObject({ itemId: 'item', runId: 'run' });
    expect(store.checkerHealth.latestNoticeJob('cursor')).toBeNull();
  });

  it('never throws when the note cannot be written', () => {
    store.checkerHealth.recordStartFailed('antigravity');
    expect(() => noteCheckerStartFailed(host(), run, 'no-such-item', 'antigravity')).not.toThrow();
  });
});
