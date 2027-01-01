import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PLAN_QUEUE_CONFIG } from '@contracts/schemas/plan-queue';
import type { SqliteDriver } from '../db/sqlite-driver';
import { runLoopMigrations } from '../orchestration/loop-schema';
import { PlanQueueRunControl, type PlanQueueRunControlHost } from './plan-queue-run-control';
import { logRunState } from './plan-queue-run-state-log';
import { PlanQueueStore } from './plan-queue-store';
import type { PlanQueueRun } from './plan-queue.types';

const { info } = vi.hoisted(() => ({ info: vi.fn() }));
vi.mock('../logging/logger', () => ({ getLogger: () => ({ info, warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));

const run = (id: string, patch: Partial<PlanQueueRun> = {}): PlanQueueRun => ({
  id, parentInstanceId: 'chat', parentHistoryThreadId: null, kind: 'plans', workspaceCwd: '/repo', status: 'running',
  config: DEFAULT_PLAN_QUEUE_CONFIG.plans, relaxation: null, workerProvider: null, workerModel: null, startedAt: 1, endedAt: null, ...patch,
});
const states = (): string[] => info.mock.calls.splice(0)
  .filter(([message]) => message === 'Plan queue run state').map(([, data]) => `${data.runId} ${data.state}`);

describe('the log of what state each run is in', () => {
  let db: Database.Database;
  let store: PlanQueueStore;
  /** What a queue pass does with a working run: it asks the source, then logs. */
  const pass = (id: string, sourceHolds = false): void => logRunState(store, store.getRun(id)!, sourceHolds);

  beforeEach(() => {
    db = new Database(':memory:');
    runLoopMigrations(db as unknown as SqliteDriver);
    store = new PlanQueueStore(db as unknown as SqliteDriver);
    info.mockClear();
  });
  afterEach(() => { db.close(); });

  it('logs a run as working only once a pass has asked its source, and then only when that changes', () => {
    store.upsertRun(run('a'));
    expect(states()).toEqual([]);
    pass('a'); pass('a');
    expect(states()).toEqual(['a running']);
    pass('a', true); pass('a', true); pass('a');
    expect(states()).toEqual(['a source-on-hold', 'a running']);
  });

  it('logs a pause that began and ended between two passes, and works again only from the next pass (LT-1482)', async () => {
    store.upsertRun(run('a'));
    pass('a'); states();
    const host = {
      getRun: (id: string) => store.getRun(id)!, authorize: () => 'James', upsertRun: (next: PlanQueueRun) => store.upsertRun(next),
      holdRun: async () => undefined, preflightResume: async () => undefined, requestPump: () => undefined,
      resumeRun: (next: PlanQueueRun) => store.upsertRun({ ...next, status: 'running', holdReason: null }),
    } as unknown as PlanQueueRunControlHost;
    const control = new PlanQueueRunControl();
    await control.control({ action: 'pause', runId: 'a' }, undefined, host);
    await control.control({ action: 'resume', runId: 'a' }, undefined, host);
    expect(states()).toEqual(['a paused']);
    pass('a');
    expect(states()).toEqual(['a running']);
  });

  it('logs a hold and an end as they are saved, once each', () => {
    store.upsertRun(run('a'));
    pass('a'); states();
    store.upsertRun(run('a', { holdReason: 'three jobs failed' }));
    store.upsertRun(run('a', { holdReason: 'three jobs failed' }));
    store.upsertRun(run('a'));
    expect(states()).toEqual(['a on-hold']);
    pass('a');
    store.upsertRun(run('a', { status: 'completed', endedAt: 2 }));
    expect(states()).toEqual(['a running', 'a completed']);
  });

  it('logs every working run again after a new start of the app', () => {
    store.upsertRun(run('a'));
    pass('a');
    store = new PlanQueueStore(db as unknown as SqliteDriver);
    pass('a');
    expect(states()).toEqual(['a running', 'a running']);
  });
});
