/**
 * `aio-mcp loop close` against a real in-memory `LoopStore`, so the status, end
 * time and checkpoint changes that make a closed run unresumable are the real
 * ones. The coordinator is a stub: only what close consults is faked.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import type { SqliteDriver } from '../db/sqlite-driver';
import { defaultLoopConfig, type LoopState } from '../../shared/types/loop.types';
import type { LoopCliCloseResult } from '../mcp/loop-cli-contracts';
import { createLoopCliOperations } from './default-loop-cli-operations';
import type { LoopCheckpoint } from './loop-checkpoint';
import { resumeLoopRun } from './loop-resume';
import { runLoopMigrations } from './loop-schema';
import { LoopStore } from './loop-store';

vi.mock('./loop-coordinator', () => ({ getLoopCoordinator: vi.fn() }));
vi.mock('./loop-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./loop-store')>()),
  getLoopStore: vi.fn(),
}));

const STARTED_AT = 1_700_000_000_000;

function makeState(overrides: Partial<LoopState> = {}): LoopState {
  return {
    id: 'loop-1',
    chatId: 'chat-1',
    config: defaultLoopConfig('/tmp/project', 'Work through all the livetests.\n\nThen stop.'),
    status: 'paused',
    startedAt: STARTED_AT,
    endedAt: null,
    totalIterations: 0,
    totalTokens: 0,
    totalCostCents: 0,
    currentStage: 'IMPLEMENT',
    completedFileRenameObserved: false,
    doneSentinelPresentAtStart: false,
    planChecklistFullyCheckedAtStart: false,
    uncompletedPlanFilesAtStart: [],
    manualReviewOnly: false,
    highestTestPassCount: 0,
    endReason: undefined,
    pendingInterventions: [],
    tokensSinceLastTestImprovement: 0,
    iterationsOnCurrentStage: 0,
    recentWarnIterationSeqs: [],
    completionAttempts: 0,
    loopTasksLedgerResolvedAtStart: false,
    ...overrides,
  };
}

function checkpointFor(state: LoopState): LoopCheckpoint {
  return {
    version: 1,
    loopRunId: state.id,
    chatId: state.chatId,
    status: state.status,
    state,
    historyTail: [],
    convergenceNote: null,
    planRegenerationCount: 0,
    pendingContextReset: false,
    updatedAt: 1,
  };
}

describe('loop CLI operations — close', () => {
  let db: SqliteDriver;
  let store: LoopStore;
  let live: Map<string, LoopState>;
  let restoring: Promise<LoopState> | undefined;

  const coordinator = {
    resumeLoop: vi.fn(() => false),
    getLoop: vi.fn((id: string) => live.get(id)),
    restoreLoopFromCheckpoint: vi.fn(async (checkpoint: LoopCheckpoint) => {
      restoring ??= Promise.resolve(checkpoint.state);
      return restoring;
    }),
    getActiveLoops: vi.fn(() => [...live.values()]),
  };

  function operations() {
    return createLoopCliOperations({ getCoordinator: () => coordinator, getStore: () => store });
  }

  function seed(state: LoopState): void {
    store.upsertRun(state);
    store.upsertCheckpoint(checkpointFor(state));
  }

  function rowOf(id = 'loop-1') {
    return db.prepare('SELECT status, ended_at, end_reason FROM loop_runs WHERE id = ?').get(id);
  }

  beforeEach(() => {
    db = new Database(':memory:') as unknown as SqliteDriver;
    runLoopMigrations(db);
    store = new LoopStore(db);
    live = new Map();
    restoring = undefined;
    vi.clearAllMocks();
  });

  afterEach(() => db.close());

  it.each(['paused', 'provider-limit'] as const)('closes a stored %s run that the app does not hold', (status) => {
    seed(makeState({ status }));

    const result = operations().close({ loopRunId: 'loop-1' }) as LoopCliCloseResult;

    expect(result).toEqual({
      loopRunId: 'loop-1',
      closed: true,
      previousStatus: status,
      status: 'cancelled',
      startedAt: STARTED_AT,
      endedAt: STARTED_AT,
      goal: 'Work through all the livetests. Then stop.',
    });
    expect(rowOf()).toEqual({ status: 'cancelled', ended_at: STARTED_AT, end_reason: 'closed: stranded after app restart' });
    expect(store.getCheckpoint('loop-1')?.status).toBe('cancelled');
  });

  it('leaves the closed run unresumable, and list --all shows it ended', async () => {
    seed(makeState());
    const ops = operations();
    ops.close({ loopRunId: 'loop-1' });

    const outcome = await resumeLoopRun(coordinator, store, 'loop-1');

    expect(outcome.ok).toBe(false);
    expect(coordinator.restoreLoopFromCheckpoint).not.toHaveBeenCalled();
    const listed = ops.list({ all: true, limit: 50 }) as { runs: Array<{ status: string; endedAt: number | null; resumable: boolean }> };
    expect(listed.runs).toEqual([expect.objectContaining({ status: 'cancelled', endedAt: STARTED_AT, resumable: false })]);
    expect(ops.list({ all: false, limit: 50 })).toEqual({ count: 0, runs: [] });
  });

  it('refuses a run the app holds live, and does not cancel it', () => {
    // The stored row still says paused, as it does while the app resumes a run: memory is what counts.
    const state = makeState({ status: 'running' });
    live.set('loop-1', state);
    seed(makeState());

    expect(() => operations().close({ loopRunId: 'loop-1' })).toThrow(/held by this app \(status running\)/);

    expect(state.status).toBe('running');
    expect(rowOf()).toEqual({ status: 'paused', ended_at: null, end_reason: null });
    expect(store.getCheckpoint('loop-1')?.status).toBe('paused');
  });

  it('refuses a paused run the app holds in memory', () => {
    const state = makeState();
    live.set('loop-1', state);
    seed(state);

    expect(() => operations().close({ loopRunId: 'loop-1' })).toThrow(/held by this app \(status paused\)/);
    expect(rowOf()).toMatchObject({ status: 'paused', ended_at: null });
  });

  it('refuses a run that is being restored, and leaves it unchanged', async () => {
    const state = makeState();
    seed(state);
    // Start a real restore through the same path resume uses, and leave it unfinished.
    let finishRestore: (value: LoopState) => void = () => undefined;
    restoring = new Promise<LoopState>((resolve) => { finishRestore = resolve; });
    const resume = resumeLoopRun(coordinator, store, 'loop-1');

    expect(() => operations().close({ loopRunId: 'loop-1' })).toThrow(/being restored/);
    expect(rowOf()).toMatchObject({ status: 'paused', ended_at: null });

    finishRestore(state);
    await resume;
  });

  it.each([['cancelled', 300], ['completed', 300], ['provider-limit', 300]] as const)(
    'refuses an already ended %s run and leaves it unchanged',
    (status, endedAt) => {
      seed(makeState({ status, endedAt, endReason: 'earlier end' }));

      expect(() => operations().close({ loopRunId: 'loop-1' })).toThrow(/not parked .*already ended/);

      expect(rowOf()).toEqual({ status, ended_at: endedAt, end_reason: 'earlier end' });
    },
  );

  it('refuses a stored run that claims to be running', () => {
    seed(makeState({ status: 'running' }));

    expect(() => operations().close({ loopRunId: 'loop-1' })).toThrow(/not parked \(status running\)/);
    expect(rowOf()).toMatchObject({ status: 'running', ended_at: null });
  });

  it('refuses an unknown id', () => {
    seed(makeState());

    expect(() => operations().close({ loopRunId: 'loop-nope' })).toThrow(/No loop run loop-nope is recorded/);
    expect(rowOf()).toMatchObject({ status: 'paused', ended_at: null });
  });

  it('reports a store that declines the close after the checks passed', () => {
    seed(makeState());
    vi.spyOn(store, 'closeStoredRun').mockReturnValue(false);

    expect(() => operations().close({ loopRunId: 'loop-1' })).toThrow(/could not be closed/);
  });
});
