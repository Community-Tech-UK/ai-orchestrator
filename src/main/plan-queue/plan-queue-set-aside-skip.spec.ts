import { EventEmitter } from 'node:events';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_PLAN_QUEUE_CONFIG } from '@contracts/schemas/plan-queue';
import { createSqliteWasmDatabase, initSqliteWasm } from '../db/sqlite-wasm-driver';
import type { SqliteDriver } from '../db/sqlite-driver';
import { InputTurnRegistry } from '../instance/input-turn-registry';
import { runLoopMigrations } from '../orchestration/loop-schema';
import { WorkAdmission } from '../work-admission/work-admission';
import { PlanQueueCoordinator, type PlanQueueInstanceManagerPort } from './plan-queue-coordinator';
import { SET_ASIDE_FOLDER_METADATA } from '../../shared/utils/plan-queue-set-aside-agent';
import { newPlanQueueItem } from './plan-queue-state';
import { PlanQueueStore } from './plan-queue-store';
import type { PlanQueueRun } from './plan-queue.types';

// A Set aside agent skips a job that has not started, such as a fresh attempt that blocks an older one, without waiting for James.
let db: SqliteDriver;
let store: PlanQueueStore;
let coordinator: PlanQueueCoordinator;
let personTurns: InputTurnRegistry;
const run: PlanQueueRun = { id: 'run', parentInstanceId: 'parent', parentHistoryThreadId: null, kind: 'plans', workspaceCwd: '/repo',
  status: 'paused', config: DEFAULT_PLAN_QUEUE_CONFIG.plans,
  relaxation: null, workerProvider: null, workerModel: null, startedAt: 1, endedAt: null };
const sessions: Record<string, { id: string; status: string; metadata?: Record<string, unknown> }> = {
  parent: { id: 'parent', status: 'idle' },
  agent: { id: 'agent', status: 'idle', metadata: { [SET_ASIDE_FOLDER_METADATA]: '/repo' } },
};

beforeAll(() => initSqliteWasm());
beforeEach(() => {
  db = createSqliteWasmDatabase(':memory:'); runLoopMigrations(db); store = new PlanQueueStore(db);
  store.upsertRun(run);
  personTurns = new InputTurnRegistry();
  coordinator = new PlanQueueCoordinator();
  const instances: PlanQueueInstanceManagerPort = Object.assign(new EventEmitter(), {
    createInstance: async () => { throw new Error('No session expected'); },
    sendInput: async () => undefined, terminateInstance: async () => undefined,
    restartFreshInstance: async () => undefined,
    getInstance: (id: string) => sessions[id] as never,
    getAllInstances: () => Object.values(sessions) as never[], adoptOrphanInstance: () => false, interruptInstance: () => false,
  });
  coordinator.initialize({ store, instances, personTurns,
    worktreeCreator: { getAllSessions: () => [], createWorktree: async () => { throw new Error('No checkout expected'); }, cleanupWorktree: async () => undefined },
    loadAverage: () => [0, 0, 0], pumpIntervalMs: null });
});
afterEach(async () => {
  coordinator.shutdown(); await coordinator._whenSettledForTesting();
  db.close(); vi.restoreAllMocks(); WorkAdmission._resetForTesting();
});

function queued(id: string) {
  store.upsertItem(newPlanQueueItem(id, run.id, `/repo/docs/plans/${id}_plan.md`, 1, { state: 'queued' }));
  return id;
}

it('skips a job that has not started without a message from James, and names itself', async () => {
  const itemId = queued('fresh');
  await coordinator.control({ action: 'skip-item', itemId }, 'agent');
  expect(store.getItem(itemId)).toMatchObject({ state: 'skipped', detail: 'Skipped by the Set aside agent (session agent).' });
});

it('still cannot skip a job that has started or been set aside', async () => {
  const itemId = 'parked';
  store.upsertItem(newPlanQueueItem(itemId, run.id, '/repo/docs/plans/parked_plan.md', 1, { state: 'parked', parkReason: 'round-limit', branchName: 'queue/parked' }));
  await expect(coordinator.control({ action: 'skip-item', itemId }, 'agent')).rejects.toThrow('only an item that has not started can be skipped');
});

it('still names James when he skips a job from the page', async () => {
  const itemId = queued('fresh');
  await coordinator.control({ action: 'skip-item', itemId });
  expect(store.getItem(itemId)!.detail).toBe('Skipped by James.');
});
