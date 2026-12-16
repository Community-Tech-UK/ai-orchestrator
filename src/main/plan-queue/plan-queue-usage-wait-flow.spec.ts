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
import { PlanQueueCheckerStarts, spawnQueueChecker } from './plan-queue-checker-spawn';
import { REVIEW_MOVED_OFF_REASON, selectCurrentQueueVerifier } from './plan-queue-checker-routing';
import { PlanQueueUsageWaits } from './plan-queue-usage-wait';
import type { VerifierSelection } from './plan-queue-verifier-select';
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
/** The providers the usage check finds usage on now. */
let usable: Set<string>;
let usageCheckFails = false;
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
  usable = new Set(); usageCheckFails = false;
  host = {
    assertCanPass: () => undefined,
    routing: { routeUsage: async choice => { if (usageCheckFails) throw new Error('usage data unavailable'); return { usable: usable.has(choice.provider), resumeAt: null }; }, isProviderExcluded: () => false,
      listInstalledProviders: async () => ['claude', 'codex', 'copilot'] },
    store: { listActiveRuns: () => [run], listItems: () => [item], listWorkspaceRoots: () => [directory], listAutomaticLandingsInEndedRuns: () => [],
      listRunsWithRelaxation: () => [], capabilities: { forRepairItem: () => undefined }, checkerHealth: { holdExpired: () => [], outProviders: () => [] } } as unknown as PlanQueueFlowHost['store'],
    history: store.history, checksAdmitted: () => true, setRunHold: vi.fn(), getRun: () => run, getItem: () => item,
    save: vi.fn((next) => (item = next)), transition: vi.fn((next, state, patch) => (item = { ...next, ...patch, state })),
    instances: { createInstance: vi.fn(async () => ({ id: 'fresh' })), sendInput: vi.fn(), restartFreshInstance: vi.fn(), terminateInstance: vi.fn(async () => undefined),
      getInstance: vi.fn((id: string) => ({ id, status: 'idle' as const, outputBuffer: [] })), getAllInstances: () => [] },
    worktrees: { checkpoint: vi.fn(async (next: PlanQueueItem) => (item = next)), reattach: vi.fn(async (next: PlanQueueItem) => next),
      cleanupScratchCopies: vi.fn(async () => undefined) } as unknown as PlanQueueFlowHost['worktrees'],
    tracker: { untrack: vi.fn(), track: vi.fn(), beginTurn: vi.fn(), isShuttingDown: vi.fn(() => false) } as unknown as PlanQueueFlowHost['tracker'],
    registerRole: vi.fn(), unregisterRole: vi.fn(), roleOf: () => undefined,
    notifyParent: vi.fn(), liveParentId: () => 'parent', resolveRunParent: () => 'parent', requestPump: vi.fn(), livetestPortsInUse: () => [],
    selectVerifier: vi.fn(async (input): Promise<VerifierSelection> => ({ ok: true, choice: { provider: ['codex', 'claude'].find(provider => provider !== input.workerProvider && !input.excludedProviders?.includes(provider))! } })),
  };
  flow = new PlanQueueItemFlow(host);
});
afterEach(() => { db.close(); rmSync(directory, { recursive: true, force: true }); vi.useRealTimers(); vi.restoreAllMocks(); vi.clearAllMocks(); });

const countOf = (reason: string) => (db.prepare('SELECT COUNT(*) AS n FROM plan_queue_item_events WHERE item_id = ? AND reason = ?').get<{ n: number }>('item', reason))!.n;
const resetRows = () => db.prepare("SELECT detail_head FROM plan_queue_item_events WHERE item_id = ? AND reason = 'usage-wait-reset' ORDER BY rowid").all<{ detail_head: string }>('item').map(row => JSON.parse(row.detail_head));
const refuse = (resumeAt: number | null, provider = 'claude', blocked?: string) => vi.mocked(host.instances.createInstance).mockRejectedValueOnce(new PlanQueueSpawnOutOfUsage(resumeAt, provider, blocked, provider));
const tryStart = async (at: number, resumeAt: number | null, blocked?: string) => {
  vi.setSystemTime(at);
  expect(flow.isWaitingForUsage('item')).toBe(false);
  refuse(resumeAt, 'claude', blocked);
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
      forgetCheck: vi.fn(), erroredRound: vi.fn(), park: vi.fn(), ticketHeld: vi.fn(), onVerifierOutcome: vi.fn(), starts: new PlanQueueCheckerStarts(() => true) };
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

describe('a job that has waited two hours for usage', () => {
  const movedEvents = () => db.prepare("SELECT detail_head FROM plan_queue_item_events WHERE item_id = ? AND reason = 'usage-moved' ORDER BY rowid").all<{ detail_head: string }>('item').map(row => row.detail_head);

  it('is not moved before two hours, and is moved by the first try after, to a provider with usage, with a line in its history', async () => {
    await tryStart(T0, null);
    usable = new Set(['codex', 'claude']);
    await tryStart(T0 + 119 * MIN, null);
    expect(item.usageMove).toBeUndefined();
    expect(flow.isWaitingForUsage('item')).toBe(true);
    await tryStart(T0 + 5 * HOUR, null);
    expect(item.usageMove).toEqual({ worker: { provider: 'codex' } });
    expect(movedEvents()).toEqual(['Moved from claude to codex after waiting for usage']);
    // It starts at once: no wait is left, its note says so, and its stretch is closed with its whole length.
    expect(flow.isWaitingForUsage('item')).toBe(false);
    expect(item.detail).toMatch(/^Moving to another provider: claude had no usage for two hours, so this is starting on codex\.$/);
    expect(host.requestPump).toHaveBeenCalled();
    expect(db.prepare("SELECT detail_head FROM plan_queue_item_events WHERE item_id = 'item' AND reason = 'usage-wait'").all<{ detail_head: string }>().map(row => JSON.parse(row.detail_head).waitedMs)).toEqual([5 * HOUR]);
  });

  it('keeps waiting when nothing qualifies, tries again in two hours or at the reset when that is sooner, and that try moves it', async () => {
    await tryStart(T0, null);
    await tryStart(T0 + 3 * HOUR, null);
    expect(movedEvents()).toEqual([]);
    expect(item.detail).toMatch(/Next try at \d\d:\d\d\.$/);
    vi.setSystemTime(T0 + 5 * HOUR - MIN);
    expect(flow.isWaitingForUsage('item')).toBe(true);
    usable = new Set(['codex', 'claude']);
    await tryStart(T0 + 5 * HOUR + MIN, T0 + 5 * HOUR + 41 * MIN);
    // A reset 40 minutes away is not two hours away: the job waits for it, and the try after it moves the job.
    expect(movedEvents()).toEqual([]);
    vi.setSystemTime(T0 + 5 * HOUR + 40 * MIN);
    expect(flow.isWaitingForUsage('item')).toBe(true);
    await tryStart(T0 + 5 * HOUR + 42 * MIN, null);
    expect(item.usageMove?.worker).toEqual({ provider: 'codex' });
    expect(movedEvents()).toHaveLength(1);
  });

  it('keeps waiting, and asks again at its next try, when looking for somewhere to move it fails', async () => {
    await tryStart(T0, null);
    usageCheckFails = true;
    await tryStart(T0 + 3 * HOUR, null);
    expect(item.usageMove).toBeUndefined();
    expect(flow.isWaitingForUsage('item')).toBe(true);
    usageCheckFails = false; usable = new Set(['codex', 'claude']);
    await tryStart(T0 + 5 * HOUR + MIN, null);
    expect(item.usageMove?.worker).toEqual({ provider: 'codex' });
  });

  it('is never moved when its run is a spare-time run', async () => {
    run = { ...run, kind: 'tickets', config: { ...run.config, linear: { spareTime: true } as never } };
    usable = new Set(['codex', 'claude']);
    await tryStart(T0, null);
    await tryStart(T0 + 3 * HOUR, null);
    expect(item.usageMove).toBeUndefined();
    expect(flow.isWaitingForUsage('item')).toBe(true);
  });

  it('names a wait for an account once, saying it keeps waiting, when nothing allowed could take the job over', async () => {
    const blocked = 'The Claude account "Work" is signed out.';
    await tryStart(T0, null, blocked);
    await tryStart(T0 + 3 * HOUR, null, blocked);
    await tryStart(T0 + 6 * HOUR, null, blocked);
    expect(countOf('usage-wait-account-none')).toBe(1);
    expect(host.notifyParent).toHaveBeenCalledTimes(1);
    expect(host.notifyParent).toHaveBeenCalledWith(run, expect.stringMatching(/signed out.*keeps waiting/), undefined, true);
    expect(countOf('usage-wait-began')).toBe(1);
  });

  it('moves a check by keeping its review off the provider that ran out, and the next reviewer choice leaves it out with that reason', async () => {
    item = { ...item, state: 'awaiting-slot', workerProvider: 'copilot' };
    const usageWaits = new PlanQueueUsageWaits(() => undefined, host);
    const deps = { host, snapshots: new Map(), checkedBase: () => 'tip', usageWaits, prompt: async () => 'p', hold: vi.fn(), select: vi.fn(), stop: vi.fn(),
      forgetCheck: vi.fn(), erroredRound: vi.fn(), park: vi.fn(), ticketHeld: vi.fn(), onVerifierOutcome: vi.fn(), starts: new PlanQueueCheckerStarts(() => true) };
    const choice = { provider: 'codex' } as never;
    for (const at of [T0, T0 + 3 * HOUR]) {
      vi.setSystemTime(at);
      refuse(null, 'codex');
      await spawnQueueChecker(deps as never, item, run, 'main', choice);
    }
    expect(item.usageMove).toEqual({ avoidCheckers: ['codex'] });
    expect(movedEvents()).toEqual(['Moved its check from codex to claude after waiting for usage']);
    expect(item.state).toBe('awaiting-slot');
    expect(item.detail).toMatch(/^Moving to another provider: codex had no usage for two hours, so this is starting on claude\.$/);
    expect(usageWaits.isWaiting('item')).toBe(false);
    await selectCurrentQueueVerifier(host, item);
    expect(host.selectVerifier).toHaveBeenLastCalledWith(expect.objectContaining({
      excludedProviders: ['codex'], excludedBecause: { codex: REVIEW_MOVED_OFF_REASON } }));
  });

  it('keeps a check waiting when no other reviewer is left', async () => {
    item = { ...item, state: 'awaiting-slot' };
    vi.mocked(host.selectVerifier).mockResolvedValue({ ok: false, reason: 'no reviewer' });
    const usageWaits = new PlanQueueUsageWaits(() => undefined, host);
    const deps = { host, snapshots: new Map(), checkedBase: () => 'tip', usageWaits, prompt: async () => 'p', hold: vi.fn(), select: vi.fn(), stop: vi.fn(),
      forgetCheck: vi.fn(), erroredRound: vi.fn(), park: vi.fn(), ticketHeld: vi.fn(), onVerifierOutcome: vi.fn(), starts: new PlanQueueCheckerStarts(() => true) };
    for (const at of [T0, T0 + 3 * HOUR]) {
      vi.setSystemTime(at);
      refuse(null, 'codex');
      await spawnQueueChecker(deps as never, item, run, 'main', { provider: 'codex' } as never);
    }
    expect(item.usageMove).toBeUndefined();
    expect(usageWaits.isWaiting('item')).toBe(true);
  });
});
