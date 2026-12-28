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
import { PlanQueueUsageWaits, takeUsageHold } from './plan-queue-usage-wait';
import { usageHoldOf } from './plan-queue-run-hold';
import { recordVerdictReceipt } from './plan-queue-verdict-receipts';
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
let store: PlanQueueStore;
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
  store = new PlanQueueStore(db, () => Date.now());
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
      listRunsWithRelaxation: () => [], jamesAnswers: { forItem: () => [] }, capabilities: { forRepairItem: () => undefined }, checkerHealth: { holdExpired: () => [], outProviders: () => [] } } as unknown as PlanQueueFlowHost['store'],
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

describe('a worker the provider stopped at a limit mid-turn (LT-1287)', () => {
  it('goes back to waiting for usage, with no reminder and no round counted', async () => {
    item = { ...item, state: 'working', workerInstanceId: 'worker' };
    Object.assign(host, { roleOf: () => ({ role: 'worker', runId: 'run', itemId: 'item' }) });
    const round = item.round;
    await flow.onWorkerOutcome('worker', { kind: 'provider-limit', notice: 'provider_limit: claude usage limit reached; it is expected to reset at 2026-12-11T22:00:00.000Z', resumeAt: null });
    expect(item.state).toBe('queued');
    expect(item.detail).toMatch(/^Waiting for usage: .*Next try at \d\d:\d\d\.$/);
    expect(item.round).toBe(round);
    expect(flow.isWaitingForUsage('item')).toBe(true);
    expect(host.instances.sendInput).not.toHaveBeenCalled();
  });

  it('tries again at the time its note gives, however long stopping and saving the worker took (verifier, 15 December)', async () => {
    item = { ...item, state: 'working', workerInstanceId: 'worker' };
    Object.assign(host, { roleOf: () => ({ role: 'worker', runId: 'run', itemId: 'item' }) });
    vi.mocked(host.instances.terminateInstance).mockImplementationOnce(async () => { vi.setSystemTime(Date.now() + 2 * MIN); });
    const reset = T0 + 3 * MIN;
    await flow.onWorkerOutcome('worker', { kind: 'provider-limit', notice: 'provider_limit: claude usage limit reached', resumeAt: reset });
    expect(Date.now()).toBe(T0 + 2 * MIN);
    const shown = new Date(reset).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false });
    expect(item.detail).toMatch(new RegExp(`Next try at ${shown}\\.$`));
    vi.setSystemTime(reset - 1);
    expect(flow.isWaitingForUsage('item')).toBe(true);
    vi.setSystemTime(reset);
    expect(flow.isWaitingForUsage('item')).toBe(false);
  });

  // Verifier, third round of 15 December 2026: a worker fixing failed checks kept the note "the worker is fixing them", so the
  // Queue page showed neither the usage wait nor its next try.
  it('shows the usage wait and its next try in place of the note on a worker fixing failed checks', async () => {
    item = { ...item, state: 'fixing', workerInstanceId: 'worker', detail: 'Harness checks did not pass; the worker is fixing them.' };
    Object.assign(host, { roleOf: () => ({ role: 'worker', runId: 'run', itemId: 'item' }) });
    const reset = T0 + 3 * MIN;
    await flow.onWorkerOutcome('worker', { kind: 'provider-limit', notice: 'provider_limit: claude usage limit reached', resumeAt: reset });
    expect(item.state).toBe('queued');
    expect(usageHoldOf(item.detail)).toEqual({ kind: 'usage', nextTry: new Date(reset).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false }) });
  });
});

describe('a worker the provider keeps stopping at a limit mid-turn', () => {
  const NOTICE = 'provider_limit: claude usage limit reached; it is expected to reset at 2026-12-11T22:00:00.000Z';
  const movedEvents = () => db.prepare("SELECT detail_head FROM plan_queue_item_events WHERE item_id = ? AND reason = 'usage-moved' ORDER BY rowid").all<{ detail_head: string }>('item').map(row => row.detail_head);
  const hitLimit = async (at: number, provider: string) => {
    vi.setSystemTime(at);
    item = { ...item, state: 'working', workerInstanceId: 'worker' };
    vi.mocked(host.instances.getInstance).mockReturnValue({ id: 'worker', status: 'idle' as const, outputBuffer: [], provider } as never);
    await flow.onWorkerOutcome('worker', { kind: 'provider-limit', notice: NOTICE, resumeAt: null });
  };
  beforeEach(() => { Object.assign(host, { roleOf: () => ({ role: 'worker', runId: 'run', itemId: 'item' }) }); });

  it('is not moved before its limits have gone on for two hours, and is moved by the first one after, once', async () => {
    usable = new Set(['codex']);
    for (const minutes of [0, 30, 60, 119]) {
      await hitLimit(T0 + minutes * MIN, 'claude');
      expect(item.state).toBe('queued');
      expect(item.usageMove).toBeUndefined();
    }
    await hitLimit(T0 + 3 * HOUR, 'claude');
    expect(item.usageMove).toEqual({ worker: { provider: 'codex' } });
    expect(movedEvents()).toEqual(['Moved from claude to codex after waiting for usage']);
    expect(item.state).toBe('queued');
    expect(item.detail).toMatch(/^Moving to another provider: claude had no usage for two hours, so this is starting on codex\.$/);
    expect(flow.isWaitingForUsage('item')).toBe(false);
    expect(host.requestPump).toHaveBeenCalled();
    // The new provider's first limit starts its own stretch: the holds on claude do not count against it.
    await hitLimit(T0 + 3 * HOUR + MIN, 'codex');
    expect(movedEvents()).toHaveLength(1);
    expect(item.detail).toMatch(/^Waiting for usage: .*Next try at \d\d:\d\d\.$/);
    expect(flow.isWaitingForUsage('item')).toBe(true);
  });

  it('keeps waiting when nothing qualifies to take it, however long its limits have gone on', async () => {
    usable = new Set();
    for (const hours of [0, 1, 2, 3]) await hitLimit(T0 + hours * HOUR, 'claude');
    expect(item.usageMove).toBeUndefined();
    expect(movedEvents()).toEqual([]);
    expect(item.state).toBe('queued');
    expect(flow.isWaitingForUsage('item')).toBe(true);
  });

  it('moves a check by keeping its review off the provider that ran out', async () => {
    usable = new Set(['claude']);
    item = { ...item, state: 'awaiting-slot', workerProvider: 'copilot' };
    const usageWaits = new PlanQueueUsageWaits(() => undefined, host);
    const hold = vi.fn(async (current: PlanQueueItem, note: string) => { item = { ...current, detail: note }; });
    for (const at of [T0, T0 + 3 * HOUR]) {
      vi.setSystemTime(at);
      expect(await usageWaits.holdAfterLimit(item, new PlanQueueSpawnOutOfUsage(null, "this reviewer's provider", undefined, 'codex'), 'check', 'awaiting-slot', hold)).toBe(true);
    }
    expect(item.usageMove).toEqual({ avoidCheckers: ['codex'] });
    expect(movedEvents()).toEqual(['Moved its check from codex to claude after waiting for usage']);
    expect(usageWaits.isWaiting('item')).toBe(false);
  });

  // Verifier, round 2 of 15 December 2026: with Claude and Codex both out, a reviewer's limit after two hours "moved" the check
  // to Codex, which its start then refused, and kept Claude ruled out for good, so once Claude's usage returned the review
  // still went to Codex.
  it('does not move a check to a reviewer with no usage, so the provider that ran out is chosen again once its usage returns', async () => {
    usable = new Set();
    item = { ...item, state: 'awaiting-slot', workerProvider: 'copilot' };
    const usageWaits = new PlanQueueUsageWaits(() => undefined, host);
    const hold = vi.fn(async (current: PlanQueueItem, note: string) => { item = { ...current, detail: note }; });
    for (const at of [T0, T0 + 3 * HOUR]) {
      vi.setSystemTime(at);
      expect(await usageWaits.holdAfterLimit(item, new PlanQueueSpawnOutOfUsage(null, "this reviewer's provider", undefined, 'claude'), 'check', 'awaiting-slot', hold)).toBe(true);
    }
    expect(item.usageMove).toBeUndefined();
    expect(movedEvents()).toEqual([]);
    expect(item.detail).toMatch(/^Waiting for usage: .*Next try at \d\d:\d\d\.$/);
    expect(usageWaits.isWaiting('item')).toBe(true);
    // The next reviewer choice may take Claude again once its usage returns: nothing rules it out.
    await selectCurrentQueueVerifier(host, item);
    expect(vi.mocked(host.selectVerifier).mock.lastCall![0].excludedProviders ?? []).not.toContain('claude');
  });
});

describe('limits mid-turn are counted for one role on one provider (verifier round 2)', () => {
  const NOTICE = 'provider_limit: usage limit reached';
  const movedEvents = () => db.prepare("SELECT detail_head FROM plan_queue_item_events WHERE item_id = ? AND reason = 'usage-moved' ORDER BY rowid").all<{ detail_head: string }>('item').map(row => row.detail_head);
  const workerHits = async (at: number, provider: string) => {
    vi.setSystemTime(at);
    item = { ...item, state: 'working', workerInstanceId: 'worker' };
    vi.mocked(host.instances.getInstance).mockReturnValue({ id: 'worker', status: 'idle' as const, outputBuffer: [], provider } as never);
    Object.assign(host, { roleOf: () => ({ role: 'worker', runId: 'run', itemId: 'item' }) });
    await flow.onWorkerOutcome('worker', { kind: 'provider-limit', notice: NOTICE, resumeAt: null });
  };

  it('moves a reviewer whose limits go on for two hours even though closing its session removes the instance', async () => {
    usable = new Set(['claude']);
    let alive = true;
    vi.mocked(host.instances.terminateInstance).mockImplementation(async () => { alive = false; });
    vi.mocked(host.instances.getInstance).mockImplementation(((id: string) => (alive ? { id, status: 'idle' as const, outputBuffer: [], provider: 'codex' } : undefined)) as never);
    Object.assign(host, { roleOf: () => ({ role: 'verifier', runId: 'run', itemId: 'item' }) });
    for (const at of [T0, T0 + 3 * HOUR]) {
      vi.setSystemTime(at);
      alive = true;
      item = { ...item, state: 'verifying', verifierInstanceId: 'checker', workerProvider: 'copilot' };
      await flow.onVerifierOutcome('checker', { kind: 'provider-limit', notice: NOTICE, resumeAt: null });
      expect(item.state).toBe('awaiting-slot');
    }
    expect(item.usageMove).toEqual({ avoidCheckers: ['codex'] });
    expect(movedEvents()).toEqual(['Moved its check from codex to claude after waiting for usage']);
  });

  it('does not charge another provider\'s waiting time to a newly chosen provider', async () => {
    usable = new Set(['claude']);
    await workerHits(T0, 'claude');
    await workerHits(T0 + HOUR, 'claude');
    await workerHits(T0 + 121 * MIN, 'codex');
    expect(movedEvents()).toEqual([]);
    expect(item.usageMove).toBeUndefined();
    expect(item.detail).toMatch(/^Waiting for usage: /);
    expect(flow.isWaitingForUsage('item')).toBe(true);
  });

  it('does not charge a finished worker\'s waiting time to its first reviewer', async () => {
    usable = new Set(['claude', 'codex']);
    await workerHits(T0, 'claude');
    await workerHits(T0 + HOUR, 'claude');
    const usageWaits = new PlanQueueUsageWaits(() => undefined, host);
    item = { ...item, state: 'awaiting-slot' };
    const hold = vi.fn(async (current: PlanQueueItem, note: string) => { item = { ...current, detail: note }; });
    expect(await usageWaits.holdAfterLimit(item, new PlanQueueSpawnOutOfUsage(null, "this reviewer's provider", undefined, 'claude'), 'check', 'awaiting-slot', hold)).toBe(true);
    vi.setSystemTime(T0 + 121 * MIN);
    expect(await usageWaits.holdAfterLimit(item, new PlanQueueSpawnOutOfUsage(null, "this reviewer's provider", undefined, 'claude'), 'check', 'awaiting-slot', hold)).toBe(true);
    expect(movedEvents()).toEqual([]);
    expect(item.usageMove).toBeUndefined();
  });
});

describe('a stretch of limits ends when work gets through or James pauses, and carries into a start (verifier round 3)', () => {
  const NOTICE = 'provider_limit: usage limit reached';
  const movedEvents = () => db.prepare("SELECT detail_head FROM plan_queue_item_events WHERE item_id = ? AND reason = 'usage-moved' ORDER BY rowid").all<{ detail_head: string }>('item').map(row => row.detail_head);
  const live = (provider: string) => vi.mocked(host.instances.getInstance).mockReturnValue({ id: 'worker', status: 'idle' as const, outputBuffer: [], provider } as never);
  const workerHits = async (at: number, provider: string, state: 'working' | 'fixing' = 'working') => {
    vi.setSystemTime(at);
    item = { ...item, state, workerInstanceId: 'worker' };
    store.upsertItem(item);
    live(provider);
    await flow.onWorkerOutcome('worker', { kind: 'provider-limit', notice: NOTICE, resumeAt: null });
  };
  beforeEach(() => {
    // State changes go through the real store here, so the history has the rows a finished turn writes.
    vi.mocked(host.transition).mockImplementation((next, state, patch) => { item = { ...next, ...patch, state }; store.upsertItem(item); return item; });
    Object.assign(host, { roleOf: () => ({ role: 'worker', runId: 'run', itemId: 'item' }) });
    usable = new Set(['claude']);
  });

  it('does not count a limit from before the worker finished a turn toward the two-hour move', async () => {
    await workerHits(T0, 'codex');
    // The worker comes back, reports its work ready and finishes its turn: the queue saves it and hands the job to its checks.
    vi.setSystemTime(T0 + 12 * MIN);
    item = { ...item, state: 'working', workerInstanceId: 'worker', workerReport: { summary: 'done' } as never }; store.upsertItem(item);
    Object.assign(host.tracker, { getTurnActivity: () => null, isConnectionFailureTurn: () => false });
    live('codex');
    await flow.onWorkerOutcome('worker', { kind: 'turn-complete', lastAssistantOutput: 'Done.' } as never);
    expect(item.state).toBe('awaiting-slot');
    // A fix round starts, and its first limit comes more than two hours after the earlier one.
    await workerHits(T0 + 135 * MIN, 'codex', 'fixing');
    expect(movedEvents()).toEqual([]);
    expect(item.usageMove).toBeUndefined();
    expect(item.detail).toMatch(/^Waiting for usage: /);
    expect(flow.isWaitingForUsage('item')).toBe(true);
  });

  it('moves a job refused at the start once its limits mid-turn have gone on for two hours', async () => {
    run = { ...run, workerProvider: 'codex' };
    for (const minutes of [0, 5, 15, 35, 119]) await workerHits(T0 + minutes * MIN, 'codex');
    expect(item.usageMove).toBeUndefined();
    vi.setSystemTime(T0 + 180 * MIN);
    expect(flow.isWaitingForUsage('item')).toBe(false);
    refuse(null, 'codex');
    await flow.startItem(item);
    expect(item.usageMove).toEqual({ worker: { provider: 'claude' } });
    expect(movedEvents()).toEqual(['Moved from codex to claude after waiting for usage']);
    expect(item.detail).toMatch(/^Moving to another provider: codex had no usage for two hours, so this is starting on claude\.$/);
  });

  it('starts counting afresh after James pauses the job, so a start refused after it opens a new two-hour wait', async () => {
    run = { ...run, workerProvider: 'codex' };
    for (const minutes of [0, 30, 60, 100]) await workerHits(T0 + minutes * MIN, 'codex');
    vi.setSystemTime(T0 + 104 * MIN);
    // A hold that no longer applies (an account-rule change the job has already left behind) clears nothing.
    await flow.hold('item', 'Account rules changed', () => false);
    expect(countOf('usage-wait-cleared')).toBe(0);
    vi.setSystemTime(T0 + 105 * MIN);
    await flow.hold('item');
    expect(countOf('usage-wait-cleared')).toBe(1);
    item = { ...item, state: 'queued', heldAt: null, detail: null }; store.upsertItem(item);
    vi.setSystemTime(T0 + 130 * MIN);
    refuse(null, 'codex');
    await flow.startItem(item);
    expect(item.usageMove).toBeUndefined();
    expect(item.detail).toMatch(/^Waiting for usage: /);
    // Its later limits count from the pause: one two hours after the refusal moves it.
    vi.setSystemTime(T0 + 4 * HOUR + 11 * MIN);
    refuse(null, 'codex');
    await flow.startItem(item);
    expect(item.usageMove).toEqual({ worker: { provider: 'claude' } });
  });

  it('does not count a reviewer limit from before its verdict toward the two-hour move, but does after a verdict Harness wrote', async () => {
    usable = new Set(['claude', 'codex']);
    item = { ...item, state: 'awaiting-slot', workerProvider: 'copilot' };
    const usageWaits = new PlanQueueUsageWaits(() => undefined, host);
    const hold = vi.fn(async (current: PlanQueueItem, note: string) => { item = { ...current, detail: note }; });
    const reviewerHits = (at: number) => { vi.setSystemTime(at); return usageWaits.holdAfterLimit(item, new PlanQueueSpawnOutOfUsage(null, "this reviewer's provider", undefined, 'codex'), 'check', 'awaiting-slot', hold); };
    await reviewerHits(T0);
    // A reviewer sends its verdict: the call's receipt is what the queue writes when it accepts one.
    vi.setSystemTime(T0 + 30 * MIN);
    recordVerdictReceipt(store.history, item, 'checker', { verdict: 'FAIL', findings: [] });
    await reviewerHits(T0 + 150 * MIN);
    expect(item.usageMove).toBeUndefined();
    expect(movedEvents()).toEqual([]);
    // A FAIL Harness writes itself because its own checks failed is not a reviewer getting through.
    vi.setSystemTime(T0 + 160 * MIN);
    store.history.recordVerdict({ itemId: 'item', runId: 'run', round: 2, verdict: 'FAIL', findings: [], gatesRun: [], notChecked: ['Independent review was not started because Harness checks did not pass.'], worktreeHead: 'head', documentSha256: null });
    await reviewerHits(T0 + 150 * MIN + 125 * MIN);
    expect(item.usageMove).toEqual({ avoidCheckers: ['codex'] });
  });
});

describe('a limit mid-turn heeds its reset, a start wait is one provider\'s, and old holds still count (verifier round 4)', () => {
  const NOTICE = 'provider_limit: usage limit reached';
  const movedEvents = () => db.prepare("SELECT detail_head FROM plan_queue_item_events WHERE item_id = ? AND reason = 'usage-moved' ORDER BY rowid").all<{ detail_head: string }>('item').map(row => row.detail_head);
  const workerHits = async (at: number, resumeAt: number | null) => {
    vi.setSystemTime(at);
    item = { ...item, state: 'working', workerInstanceId: 'worker' };
    vi.mocked(host.instances.getInstance).mockReturnValue({ id: 'worker', status: 'idle' as const, outputBuffer: [], provider: 'claude' } as never);
    await flow.onWorkerOutcome('worker', { kind: 'provider-limit', notice: NOTICE, resumeAt });
  };
  beforeEach(() => { Object.assign(host, { roleOf: () => ({ role: 'worker', runId: 'run', itemId: 'item' }) }); usable = new Set(['codex']); });

  it('does not move a job whose limits have gone on for two hours when its provider resets in a few minutes, and waits for that reset', async () => {
    for (const minutes of [0, 30, 60, 90]) await workerHits(T0 + minutes * MIN, null);
    await workerHits(T0 + 2 * HOUR, T0 + 2 * HOUR + 3 * MIN);
    expect(movedEvents()).toEqual([]);
    expect(item.usageMove).toBeUndefined();
    expect(item.detail).toMatch(/^Waiting for usage: this worker's provider has no usage left until .*\. Next try at \d\d:\d\d\.$/);
    vi.setSystemTime(T0 + 2 * HOUR + 2 * MIN);
    expect(flow.isWaitingForUsage('item')).toBe(true);
    vi.setSystemTime(T0 + 2 * HOUR + 4 * MIN);
    expect(flow.isWaitingForUsage('item')).toBe(false);
    // A reset two hours away or more holds nothing back: the next limit moves it.
    await workerHits(T0 + 2 * HOUR + 5 * MIN, T0 + 5 * HOUR);
    expect(movedEvents()).toEqual(['Moved from claude to codex after waiting for usage']);
  });

  it('does not let a reviewer chosen at a start inherit another provider\'s wait, and ends that wait as its own stretch', async () => {
    item = { ...item, state: 'awaiting-slot', workerProvider: 'copilot' };
    const usageWaits = new PlanQueueUsageWaits(() => undefined, host);
    const hold = vi.fn(async (current: PlanQueueItem, note: string) => { item = { ...current, detail: note }; });
    const refused = (provider: string) => new PlanQueueSpawnOutOfUsage(null, provider, undefined, provider);
    usable = new Set();
    for (const minutes of [0, 60, 115]) { vi.setSystemTime(T0 + minutes * MIN); await usageWaits.holdOrMove(item, refused('claude'), 'check', hold); }
    expect(countOf('usage-wait-began')).toBe(1);
    // Claude's usage comes back but the route now picks codex, which is refused at its first start: a new stretch, not a move.
    usable = new Set(['claude']);
    vi.setSystemTime(T0 + 130 * MIN);
    await usageWaits.holdOrMove(item, refused('codex'), 'check', hold);
    expect(movedEvents()).toEqual([]);
    expect(item.usageMove).toBeUndefined();
    expect(item.detail).toMatch(/^Waiting for usage: codex has no usage left\. Next try at \d\d:\d\d\.$/);
    expect(countOf('usage-wait')).toBe(1);
    expect(countOf('usage-wait-began')).toBe(2);
    // Codex's own two hours do move it.
    vi.setSystemTime(T0 + 130 * MIN + 2 * HOUR);
    await usageWaits.holdOrMove(item, refused('codex'), 'check', hold);
    expect(movedEvents()).toEqual(['Moved its check from codex to claude after waiting for usage']);
  });

  it('counts holds recorded before the upgrade for their role, so a day of them still parks the job', async () => {
    for (let hour = 0; hour < 24; hour += 1) {
      store.history.recordEvent({ itemId: 'item', runId: 'run', fromState: 'working', toState: 'queued', reason: 'worker-usage-limit-hold', detailHead: null, round: 0, tokens: 0, at: T0 + hour * HOUR });
    }
    usable = new Set();
    // A reviewer's limit is not the worker's: the old worker holds give it a first, short wait.
    expect(takeUsageHold(store.history, { ...item, state: 'verifying' }, 'awaiting-slot', 'check', 'claude', T0 + 24 * HOUR)).toEqual({ waitMs: 5 * MIN, stretchAgeMs: 0 });
    await workerHits(T0 + 24 * HOUR, null);
    expect(item.state).toBe('parked');
  });

  it('does not date a move from old holds, which may have been on another provider', async () => {
    for (const minutes of [0, 60, 120]) {
      store.history.recordEvent({ itemId: 'item', runId: 'run', fromState: 'working', toState: 'queued', reason: 'worker-usage-limit-hold', detailHead: null, round: 0, tokens: 0, at: T0 + minutes * MIN });
    }
    run = { ...run, workerProvider: 'codex' };
    usable = new Set(['claude']);
    vi.setSystemTime(T0 + 150 * MIN);
    refuse(null, 'codex');
    await flow.startItem(item);
    expect(movedEvents()).toEqual([]);
    expect(item.detail).toMatch(/^Waiting for usage: codex has no usage left\. Next try at /);
    // Nor a limit mid-turn: the first sourced hold starts the stretch.
    await workerHits(T0 + 160 * MIN, null);
    expect(movedEvents()).toEqual([]);
  });
});

describe('a session that starts after a wait and hits the same limit, and a reviewer kept to its accounts (verifier, 16 December 2026)', () => {
  const NOTICE = 'provider_limit: usage limit reached';
  const movedEvents = () => db.prepare("SELECT detail_head FROM plan_queue_item_events WHERE item_id = ? AND reason = 'usage-moved' ORDER BY rowid").all<{ detail_head: string }>('item').map(row => row.detail_head);
  /** Refused at minutes 0, 60 and 110, then a worker session starts at minute 119. */
  const waitThenStart = async () => {
    for (const minutes of [0, 60, 110]) await tryStart(T0 + minutes * MIN, null);
    vi.setSystemTime(T0 + 119 * MIN);
    await flow.startItem(item);
    expect(host.instances.createInstance).toHaveBeenCalledTimes(4);
    expect(countOf('usage-wait')).toBe(1);
  };
  const workerHits = async (at: number) => {
    vi.setSystemTime(at);
    item = { ...item, state: 'working', workerInstanceId: 'fresh' };
    vi.mocked(host.instances.getInstance).mockReturnValue({ id: 'fresh', status: 'idle' as const, outputBuffer: [], provider: 'claude' } as never);
    await flow.onWorkerOutcome('fresh', { kind: 'provider-limit', notice: NOTICE, resumeAt: null });
  };
  beforeEach(() => { Object.assign(host, { roleOf: () => ({ role: 'worker', runId: 'run', itemId: 'item' }) }); usable = new Set(['codex']); });

  it('moves a worker whose session hits the limit straight after starting, counting from its first refused start', async () => {
    await waitThenStart();
    await workerHits(T0 + 121 * MIN);
    expect(item.usageMove).toEqual({ worker: { provider: 'codex' } });
    expect(movedEvents()).toEqual(['Moved from claude to codex after waiting for usage']);
    expect(flow.isWaitingForUsage('item')).toBe(false);
  });

  it('counts afresh after James pauses the wait at starts, so the limit after his resume does not move the job', async () => {
    for (const minutes of [0, 60, 110]) await tryStart(T0 + minutes * MIN, null);
    vi.setSystemTime(T0 + 115 * MIN);
    await flow.hold('item');
    expect(countOf('usage-wait-cleared')).toBe(1);
    item = { ...item, state: 'queued', heldAt: null, detail: null };
    vi.setSystemTime(T0 + 119 * MIN);
    await flow.startItem(item);
    await workerHits(T0 + 121 * MIN);
    expect(item.usageMove).toBeUndefined();
    expect(item.detail).toMatch(/^Waiting for usage: /);
  });

  it('counts afresh after James pauses a worker that has started, so its earlier wait at starts no longer moves the job', async () => {
    await waitThenStart();
    vi.setSystemTime(T0 + 120 * MIN);
    await flow.hold('item');
    expect(countOf('usage-wait-cleared')).toBe(1);
    item = { ...item, state: 'queued', heldAt: null, detail: null };
    await workerHits(T0 + 121 * MIN);
    expect(item.usageMove).toBeUndefined();
    expect(movedEvents()).toEqual([]);
    expect(item.detail).toMatch(/^Waiting for usage: /);
  });

  it('parks a worker whose waiting at starts and the limit straight after it have gone on for a day', async () => {
    usable = new Set();
    for (let hours = 0; hours <= 22; hours += 2) await tryStart(T0 + hours * HOUR, null);
    vi.setSystemTime(T0 + 24 * HOUR - MIN);
    await flow.startItem(item);
    expect(countOf('usage-wait')).toBe(1);
    await workerHits(T0 + 24 * HOUR);
    expect(item.state).toBe('parked');
    expect(movedEvents()).toEqual([]);
  });

  it('does not count a wait at starts that ended in a saved turn', async () => {
    await waitThenStart();
    // The worker's turn is saved: the job goes to its checks, so its earlier wait no longer counts.
    store.history.recordEvent({ itemId: 'item', runId: 'run', fromState: 'working', toState: 'awaiting-slot', reason: null, detailHead: null, round: 0, tokens: 0, at: T0 + 120 * MIN });
    await workerHits(T0 + 121 * MIN);
    expect(item.usageMove).toBeUndefined();
  });

  it('does not move a check to a reviewer whose allowed accounts are all out of usage', async () => {
    // Claude has usage on an account the review may not use; the one it is kept to is spent.
    host.routing!.routeUsage = async choice => ({ usable: choice.provider === 'claude' && !choice.accountProfileIds?.includes('spent'), resumeAt: null });
    vi.mocked(host.selectVerifier).mockResolvedValue({ ok: true, choice: { provider: 'claude', accountProfileIds: ['spent'] } });
    item = { ...item, state: 'awaiting-slot', workerProvider: 'copilot' };
    const usageWaits = new PlanQueueUsageWaits(() => undefined, host);
    const hold = vi.fn(async (current: PlanQueueItem, note: string) => { item = { ...current, detail: note }; });
    for (const at of [T0, T0 + 3 * HOUR]) {
      vi.setSystemTime(at);
      expect(await usageWaits.holdAfterLimit(item, new PlanQueueSpawnOutOfUsage(null, "this reviewer's provider", undefined, 'codex'), 'check', 'awaiting-slot', hold)).toBe(true);
    }
    expect(item.usageMove).toBeUndefined();
    expect(movedEvents()).toEqual([]);
    expect(usageWaits.isWaiting('item')).toBe(true);
    // Kept to an account with usage, the same review does take it over.
    vi.mocked(host.selectVerifier).mockResolvedValue({ ok: true, choice: { provider: 'claude', accountProfileIds: ['fresh'] } });
    vi.setSystemTime(T0 + 4 * HOUR);
    await usageWaits.holdAfterLimit(item, new PlanQueueSpawnOutOfUsage(null, "this reviewer's provider", undefined, 'codex'), 'check', 'awaiting-slot', hold);
    expect(item.usageMove).toEqual({ avoidCheckers: ['codex'] });
  });
});

describe('a start wait saved before stretches named their provider (14 December 2026)', () => {
  const movedEvents = () => db.prepare("SELECT detail_head FROM plan_queue_item_events WHERE item_id = ? AND reason = 'usage-moved' ORDER BY rowid").all<{ detail_head: string }>('item').map(row => row.detail_head);
  const legacyStretch = (at: number) => store.history.recordEvent({ itemId: 'item', runId: 'run', fromState: 'awaiting-slot', toState: 'awaiting-slot',
    reason: 'usage-wait-began', detailHead: 'claude has no usage left', round: 0, tokens: 0, at });

  it('does not move a reviewer refused for the first time, and gives it a stretch of its own', async () => {
    item = { ...item, state: 'awaiting-slot', workerProvider: 'copilot' };
    legacyStretch(T0);
    expect(store.history.openUsageStretchAt('item')).toMatchObject({ startedAt: T0, source: null });
    const usageWaits = new PlanQueueUsageWaits(() => undefined, host);
    const hold = vi.fn(async (current: PlanQueueItem, note: string) => { item = { ...current, detail: note }; });
    usable = new Set(['claude']);
    vi.setSystemTime(T0 + 3 * HOUR);
    await usageWaits.holdOrMove(item, new PlanQueueSpawnOutOfUsage(null, 'codex', undefined, 'codex'), 'check', hold);
    expect(movedEvents()).toEqual([]);
    expect(item.usageMove).toBeUndefined();
    expect(item.detail).toMatch(/^Waiting for usage: codex has no usage left\. Next try at \d\d:\d\d\.$/);
    expect(countOf('usage-wait')).toBe(1);
    expect(store.history.openUsageStretchAt('item')).toMatchObject({ startedAt: T0 + 3 * HOUR, source: 'check:codex' });
    // Its own two hours do move it.
    vi.setSystemTime(T0 + 5 * HOUR);
    await usageWaits.holdOrMove(item, new PlanQueueSpawnOutOfUsage(null, 'codex', undefined, 'codex'), 'check', hold);
    expect(movedEvents()).toEqual(['Moved its check from codex to claude after waiting for usage']);
  });

  it('starts a worker\'s two hours afresh at its first try after the upgrade', async () => {
    legacyStretch(T0);
    usable = new Set(['codex']);
    await tryStart(T0 + 3 * HOUR, null);
    expect(movedEvents()).toEqual([]);
    expect(store.history.openUsageStretchAt('item')).toMatchObject({ startedAt: T0 + 3 * HOUR, source: 'worker:claude' });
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
    usable = new Set(['claude']);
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

  it('keeps a check waiting, through the real start, when the only other reviewer has no usage either', async () => {
    item = { ...item, state: 'awaiting-slot', workerProvider: 'copilot' };
    const usageWaits = new PlanQueueUsageWaits(() => undefined, host);
    const deps = { host, snapshots: new Map(), checkedBase: () => 'tip', usageWaits, prompt: async () => 'p', hold: vi.fn(), select: vi.fn(), stop: vi.fn(),
      forgetCheck: vi.fn(), erroredRound: vi.fn(), park: vi.fn(), ticketHeld: vi.fn(), onVerifierOutcome: vi.fn() };
    for (const at of [T0, T0 + 3 * HOUR]) {
      vi.setSystemTime(at);
      refuse(null, 'codex');
      await spawnQueueChecker(deps as never, item, run, 'main', { provider: 'codex' } as never);
    }
    expect(item.usageMove).toBeUndefined();
    expect(movedEvents()).toEqual([]);
    expect(usageWaits.isWaiting('item')).toBe(true);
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
