/** A stretch of waiting for usage through the real worker and checker starts, on a real history and a clock the test moves. */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PLAN_QUEUE_CONFIG } from '@contracts/schemas/plan-queue';
import type { SqliteDriver } from '../db/sqlite-driver';
import { createSqliteWasmDatabase, initSqliteWasm } from '../db/sqlite-wasm-driver';
import { runLoopMigrations } from '../orchestration/loop-schema';
import type { PlanQueueFlowHost } from './plan-queue-host';
import { PlanQueueItemFlow } from './plan-queue-item-flow';
import { newPlanQueueItem } from './plan-queue-state';
import { PlanQueueStore } from './plan-queue-store';
import { PlanQueueSpawnOutOfUsage } from './plan-queue-spawn';
import { spawnQueueChecker } from './plan-queue-checker-spawn';
import { PlanQueueUsageWaits } from './plan-queue-usage-wait';
import type { PlanQueueItem, PlanQueueRun } from './plan-queue.types';

vi.mock('./plan-queue-spawn-guard', () => ({ requireOwnWorkFolder: async (item: { worktreePath: string | null }) => item.worktreePath ?? '/unused' }));
vi.mock('./plan-queue-git', async original => ({
  ...await original<typeof import('./plan-queue-git')>(),
  branchExists: vi.fn(async () => true), unresolvedMergeFiles: vi.fn(async () => []),
  snapshotTree: vi.fn(async () => ({ head: 'checkpoint', status: [] })), revertToSnapshot: vi.fn(async () => undefined),
}));
vi.mock('./plan-queue-planning-files', async original => ({
  ...await original<typeof import('./plan-queue-planning-files')>(), describePlanningMoves: vi.fn(async () => null),
}));

vi.mock('./plan-queue-landing', async original => ({
  ...await original<typeof import('./plan-queue-landing')>(), syncItemWithBase: vi.fn(async () => ({ status: 'current' })),
}));

const MIN = 60_000;
const HOUR = 60 * MIN;
const T0 = 5_000 * HOUR;

let db: SqliteDriver;
let directory: string;
let run: PlanQueueRun;
let item: PlanQueueItem;
let host: PlanQueueFlowHost;
let flow: PlanQueueItemFlow;
beforeAll(() => initSqliteWasm());
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(T0);
  db = createSqliteWasmDatabase(':memory:'); runLoopMigrations(db);
  const store = new PlanQueueStore(db, () => Date.now());
  directory = mkdtempSync(join(tmpdir(), 'queue-usage-wait-'));
  run = { id: 'run', parentInstanceId: 'parent', parentHistoryThreadId: null, kind: 'plans', workspaceCwd: directory, status: 'running',
    config: { ...DEFAULT_PLAN_QUEUE_CONFIG.plans, checkBatchSize: 1, baseBranch: 'main' }, relaxation: null,
    workerProvider: 'claude', workerModel: null, startedAt: 1, endedAt: null };
  store.upsertRun(run);
  item = newPlanQueueItem('item', run.id, join(directory, 'example_plan.md'), 1, { state: 'queued', branchName: 'queue/example', worktreePath: directory, checkpointCommit: 'checkpoint' });
  store.upsertItem(item);
  writeFileSync(item.sourceRef, '# Test plan\n');
  host = {
    store: { listActiveRuns: () => [run], listItems: () => [item], listWorkspaceRoots: () => [directory], listAutomaticLandingsInEndedRuns: () => [],
      listRunsWithRelaxation: () => [], capabilities: { forRepairItem: () => undefined } } as unknown as PlanQueueFlowHost['store'],
    history: store.history, checksAdmitted: () => true, setRunHold: vi.fn(), getRun: () => run, getItem: () => item,
    save: vi.fn((next) => (item = next)), transition: vi.fn((next, state, patch) => (item = { ...next, ...patch, state })),
    instances: { createInstance: vi.fn(async () => ({ id: 'fresh' })), sendInput: vi.fn(), restartFreshInstance: vi.fn(), terminateInstance: vi.fn(async () => undefined),
      getInstance: vi.fn((id: string) => ({ id, status: 'idle' as const, outputBuffer: [] })), getAllInstances: () => [] },
    worktrees: { checkpoint: vi.fn(async (next: PlanQueueItem) => (item = next)), reattach: vi.fn(async (next: PlanQueueItem) => next),
      cleanupScratchCopies: vi.fn(async () => undefined) } as unknown as PlanQueueFlowHost['worktrees'],
    tracker: { untrack: vi.fn(), track: vi.fn(), beginTurn: vi.fn(), isShuttingDown: vi.fn(() => false) } as unknown as PlanQueueFlowHost['tracker'],
    registerRole: vi.fn(), unregisterRole: vi.fn(), roleOf: () => undefined,
    notifyParent: vi.fn(), liveParentId: () => 'parent', resolveRunParent: () => 'parent', requestPump: vi.fn(), selectVerifier: vi.fn(), livetestPortsInUse: () => [],
  };
  flow = new PlanQueueItemFlow(host);
});
afterEach(() => { db.close(); rmSync(directory, { recursive: true, force: true }); vi.useRealTimers(); vi.restoreAllMocks(); vi.clearAllMocks(); });

const countOf = (reason: string) => (db.prepare('SELECT COUNT(*) AS n FROM plan_queue_item_events WHERE item_id = ? AND reason = ?').get<{ n: number }>('item', reason))!.n;
const resetRows = () => db.prepare("SELECT detail_head FROM plan_queue_item_events WHERE item_id = ? AND reason = 'usage-wait-reset' ORDER BY rowid").all<{ detail_head: string }>('item').map(row => JSON.parse(row.detail_head));
const refuse = (resumeAt: number | null) => vi.mocked(host.instances.createInstance).mockRejectedValueOnce(new PlanQueueSpawnOutOfUsage(resumeAt, 'claude', undefined, 'claude'));
const tryStart = async (at: number, resumeAt: number | null) => {
  vi.setSystemTime(at);
  expect(flow.isWaitingForUsage('item')).toBe(false);
  refuse(resumeAt);
  await flow.startItem(item);
};

describe('a worker that finds no usage, through the real start', () => {
  it('waits for the reset it was given, then is named once a day after it passed, with no reset time on the later tries', async () => {
    const reset = T0 + 90 * MIN;
    await tryStart(T0, reset);
    expect(resetRows()).toEqual([{ resetAt: reset }]);
    expect(item.detail).toMatch(/^Waiting for usage: claude has no usage left until .*\. Next try at \d\d:\d\d\.$/);
    vi.setSystemTime(reset - MIN);
    expect(flow.isWaitingForUsage('item')).toBe(true);
    await tryStart(reset + MIN, null);
    for (const [hours, named] of [[23, 0], [25, 1], [28, 1]] as const) {
      await tryStart(reset + hours * HOUR, null);
      expect(countOf('usage-wait-long')).toBe(named);
      expect(host.notifyParent).toHaveBeenCalledTimes(named);
    }
    expect(host.notifyParent).toHaveBeenCalledWith(run, expect.stringContaining('keeps waiting'), undefined, true);
    expect(countOf('usage-wait-began')).toBe(1);
    expect(countOf('usage-wait')).toBe(0);
    expect(resetRows()).toHaveLength(1);
  });
});

describe('a checker that finds no usage, through the real start', () => {
  it('shares the same stretch rules and says when the next try is', async () => {
    item = { ...item, state: 'awaiting-slot' };
    const usageWaits = new PlanQueueUsageWaits(() => undefined, host);
    const deps = { host, snapshots: new Map(), checkedBase: () => 'tip', usageWaits, prompt: async () => 'p', hold: vi.fn(), select: vi.fn(), stop: vi.fn(),
      forgetCheck: vi.fn(), erroredRound: vi.fn(), park: vi.fn(), ticketHeld: vi.fn(), onVerifierOutcome: vi.fn() };
    const choice = { provider: 'codex', reasoningEffort: 'high' } as never;
    const resetAt = T0 + 30 * MIN;
    refuse(resetAt);
    await spawnQueueChecker(deps as never, item, run, 'main', choice);
    expect(item.detail).toMatch(/^Waiting for usage: .*Next try at \d\d:\d\d\.$/);
    expect(resetRows()).toEqual([{ resetAt }]);
    expect(countOf('usage-wait-began')).toBe(1);
    vi.setSystemTime(resetAt + MIN);
    refuse(null);
    await spawnQueueChecker(deps as never, item, run, 'main', choice);
    expect(countOf('usage-wait-began')).toBe(1);
    expect(countOf('usage-wait')).toBe(0);
  });
});
