import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PLAN_QUEUE_CONFIG } from '@contracts/schemas/plan-queue';
import type { LoopRunSummary } from '../../shared/types/loop-stream.types';
import type { SqliteDriver } from '../db/sqlite-driver';
import { createSqliteWasmDatabase, initSqliteWasm } from '../db/sqlite-wasm-driver';
import { runLoopMigrations } from '../orchestration/loop-schema';
import { newPlanQueueItem } from '../plan-queue/plan-queue-state';
import { PlanQueueStore } from '../plan-queue/plan-queue-store';
import type { PlanQueueItem } from '../plan-queue/plan-queue.types';
import { SinceLastLookedStore } from './since-last-looked-store';
import { buildSinceLastLooked, getSinceLastLookedSummary, type SinceLastLookedSummaryDeps } from './since-last-looked-summary';

const mocks = vi.hoisted(() => ({ queue: vi.fn(), looked: vi.fn(), listRuns: vi.fn() }));
vi.mock('../plan-queue/plan-queue-bootstrap', () => ({ getPlanQueueStoreIfInitialized: mocks.queue }));
vi.mock('./index', () => ({ getSinceLastLookedStore: mocks.looked }));
vi.mock('../orchestration/loop-store-service', () => ({ getLoopStoreService: () => ({ store: { listRuns: mocks.listRuns } }) }));

const DAY = 24 * 3_600_000;
const NOW = 100 * DAY;

let db: SqliteDriver;
let queue: PlanQueueStore;
let looked: SinceLastLookedStore;
let runs: LoopRunSummary[];
/** The queue store's clock: saving a job records its move at this time. */
let clock: number;
beforeAll(() => initSqliteWasm());
beforeEach(() => {
  db = createSqliteWasmDatabase(':memory:');
  runLoopMigrations(db);
  clock = NOW;
  queue = new PlanQueueStore(db, () => clock);
  looked = new SinceLastLookedStore(db);
  looked.markLooked(NOW - DAY);
  runs = [];
  mocks.queue.mockReset().mockReturnValue(queue);
  mocks.looked.mockReset().mockReturnValue(looked);
  mocks.listRuns.mockReset().mockImplementation(() => runs);
});
afterEach(() => db.close());

const deps = (): SinceLastLookedSummaryDeps => ({ looked, queue, history: queue.history, loops: { listRuns: mocks.listRuns } });

function addRun(id: string, workspaceCwd: string): void {
  queue.upsertRun({
    id, parentInstanceId: 'parent', parentHistoryThreadId: null, kind: 'plans', workspaceCwd,
    status: 'running', config: DEFAULT_PLAN_QUEUE_CONFIG.plans, relaxation: null,
    workerProvider: 'claude', workerModel: null, startedAt: 1, endedAt: null,
  });
}

/** Saves a job as landed at a time, as the app does: the store records the move itself. */
function land(id: string, at: number, runId = 'run', overrides: Partial<PlanQueueItem> = {}): void {
  clock = at;
  queue.upsertItem(newPlanQueueItem(id, runId, `/repo/${id}_plan.md`, 1, { state: 'landed', ...overrides }));
}

function loopRun(id: string, endedAt: number): LoopRunSummary {
  return { id, chatId: 'chat', status: 'completed', totalIterations: 1, totalTokens: 0, totalCostCents: 0, startedAt: endedAt - 1000,
    endedAt, endReason: null, workspaceCwd: '/repo', initialPrompt: 'Tidy up', iterationPrompt: null };
}

describe('buildSinceLastLooked', () => {
  it('lists landings from every run since the stored time, newest first, with the folder of each', () => {
    addRun('run', '/repo');
    addRun('other', '/other');
    land('before', NOW - 2 * DAY);
    land('a', NOW - 200);
    land('b', NOW - 100, 'other');
    const summary = buildSinceLastLooked(deps(), NOW);
    expect(summary).toMatchObject({ since: NOW - DAY, now: NOW, lines: [], loops: [] });
    expect(summary.finished.total).toBe(2);
    expect(summary.finished.jobs.map(job => [job.item.id, job.at, job.workspaceCwd]))
      .toEqual([['b', NOW - 100, '/other'], ['a', NOW - 200, '/repo']]);
    expect(summary.finished.jobs[1].item).not.toHaveProperty('step');
  });

  it('shows 30 jobs and the true total', () => {
    addRun('run', '/repo');
    for (let index = 0; index < 34; index += 1) land(`job-${index}`, NOW - 1000 + index);
    const { finished } = buildSinceLastLooked(deps(), NOW);
    expect(finished.total).toBe(34);
    expect(finished.jobs).toHaveLength(30);
    expect(finished.jobs[0].item.id).toBe('job-33');
  });

  it('skips a job whose row is gone', () => {
    addRun('run', '/repo');
    land('kept', NOW - 2);
    queue.history.recordEvent({ itemId: 'gone', runId: 'run', at: NOW - 1, fromState: 'landing', toState: 'landed', reason: null, detailHead: null, round: 0, tokens: 0 });
    expect(buildSinceLastLooked(deps(), NOW).finished.jobs.map(job => job.item.id)).toEqual(['kept']);
  });

  it('gives a step job its step, worked out from the jobs of its run', () => {
    addRun('run', '/repo');
    land('step-1', NOW - 2 * DAY, 'run', { sourceRef: '/repo/big_plan.md', section: 1, sortKey: 'a' });
    land('step-2', NOW - 1, 'run', { sourceRef: '/repo/big_plan.md', section: 2, sortKey: 'b' });
    expect(buildSinceLastLooked(deps(), NOW).finished.jobs[0].item.step).toEqual({ number: 2, position: 2, of: 2, waitingFor: null });
  });

  it('passes through added lines and the loop runs that ended since', () => {
    looked.addLine({ key: 'k', text: 'Something happened.', at: NOW }, NOW);
    runs = [loopRun('new', NOW - 10), loopRun('old', NOW - 2 * DAY)];
    const summary = buildSinceLastLooked(deps(), NOW);
    expect(summary.lines).toEqual([{ key: 'k', text: 'Something happened.', at: NOW }]);
    expect(summary.loops.map(card => card.runId)).toEqual(['new']);
    expect(mocks.listRuns).toHaveBeenCalledWith(200);
  });
});

describe('getSinceLastLookedSummary', () => {
  it('reads the running stores', () => {
    addRun('run', '/repo');
    land('a', NOW - 1);
    expect(getSinceLastLookedSummary(NOW).finished.total).toBe(1);
  });

  it.each(['queue', 'looked'] as const)('cannot answer while the %s store has not started', missing => {
    mocks[missing].mockReturnValue(null);
    expect(() => getSinceLastLookedSummary(NOW)).toThrow('The Plan Queue has not started');
  });

  it('does not open the loop database when the Plan Queue never started', () => {
    mocks.queue.mockReturnValue(null);
    mocks.looked.mockImplementation(() => { throw new Error('database could not be opened'); });
    expect(() => getSinceLastLookedSummary(NOW)).toThrow('The Plan Queue has not started');
    expect(mocks.looked).not.toHaveBeenCalled();
  });
});
