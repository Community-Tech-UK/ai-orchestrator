import { describe, expect, it, vi } from 'vitest';
import type { LoopState } from '../../shared/types/loop.types';
import type { LoopCheckpoint } from './loop-checkpoint';
import { cancelLoopOrCloseStoredRun } from './loop-cancel-or-close';
import { loopStateRestoringPaused, resumeLoopRun } from './loop-resume';

function loopState(overrides: Partial<LoopState> = {}): LoopState {
  return {
    id: 'loop-1',
    chatId: 'chat-1',
    status: 'paused',
    endedAt: null,
    ...overrides,
  } as unknown as LoopState;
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

function coordinatorStub(states: Map<string, LoopState>) {
  return {
    resumeLoop: vi.fn((id: string) => {
      const state = states.get(id);
      if (!state) return false;
      if (state.status !== 'paused'
        && !(state.status === 'provider-limit' && state.endedAt == null)) {
        return false;
      }
      state.status = 'running';
      return true;
    }),
    getLoop: vi.fn((id: string) => states.get(id)),
    restoreLoopFromCheckpoint: vi.fn(async (checkpoint: LoopCheckpoint) => {
      states.set(checkpoint.loopRunId, checkpoint.state);
      return checkpoint.state;
    }),
  };
}

function storeStub(checkpoints: Record<string, LoopCheckpoint> = {}) {
  return {
    getCheckpoint: vi.fn((id: string) => checkpoints[id] ?? null),
    upsertRun: vi.fn(),
  };
}

describe('resumeLoopRun', () => {
  it('resumes a live paused loop without touching the checkpoint table', async () => {
    const states = new Map([['loop-1', loopState()]]);
    const coordinator = coordinatorStub(states);
    const store = storeStub();

    const outcome = await resumeLoopRun(coordinator, store, 'loop-1');

    expect(outcome).toMatchObject({ ok: true, restoredFromCheckpoint: false });
    expect(outcome.state?.status).toBe('running');
    expect(store.getCheckpoint).not.toHaveBeenCalled();
    expect(store.upsertRun).toHaveBeenCalledWith(outcome.state);
  });

  it('re-hydrates a parked provider-limit loop from its checkpoint after a restart', async () => {
    const parked = loopState({ id: 'loop-2', status: 'provider-limit', endedAt: null });
    const coordinator = coordinatorStub(new Map());
    const store = storeStub({ 'loop-2': checkpointFor(parked) });

    const outcome = await resumeLoopRun(coordinator, store, 'loop-2');

    expect(outcome).toMatchObject({ ok: true, restoredFromCheckpoint: true });
    expect(coordinator.restoreLoopFromCheckpoint).toHaveBeenCalledTimes(1);
    expect(outcome.state?.status).toBe('running');
    expect(coordinator.resumeLoop).toHaveBeenLastCalledWith('loop-2', 'user');
  });

  it('passes a provider-limit wake through to the resume after a restore', async () => {
    const parked = loopState({ id: 'loop-9', status: 'provider-limit', endedAt: null });
    const coordinator = coordinatorStub(new Map());

    const outcome = await resumeLoopRun(coordinator, storeStub({ 'loop-9': checkpointFor(parked) }), 'loop-9', 'limit-wake');

    expect(outcome).toMatchObject({ ok: true, restoredFromCheckpoint: true });
    expect(coordinator.resumeLoop.mock.calls).toEqual([['loop-9', 'limit-wake'], ['loop-9', 'limit-wake']]);
  });

  it('reports a missing loop instead of throwing', async () => {
    const coordinator = coordinatorStub(new Map());
    const store = storeStub();

    const outcome = await resumeLoopRun(coordinator, store, 'loop-missing');

    expect(outcome.ok).toBe(false);
    expect(outcome.restoredFromCheckpoint).toBe(false);
    expect(outcome.reason).toContain('no stored checkpoint');
  });

  it('explains why a terminal loop cannot resume', async () => {
    const states = new Map([['loop-3', loopState({ id: 'loop-3', status: 'cap-reached', endedAt: 10 })]]);
    const coordinator = coordinatorStub(states);

    const outcome = await resumeLoopRun(coordinator, storeStub(), 'loop-3');

    expect(outcome.ok).toBe(false);
    expect(outcome.reason).toContain('cap-reached');
  });

  it('calls out a terminal provider-limit loop specifically', async () => {
    const states = new Map([
      ['loop-4', loopState({ id: 'loop-4', status: 'provider-limit', endedAt: 99 })],
    ]);
    const coordinator = coordinatorStub(states);

    const outcome = await resumeLoopRun(coordinator, storeStub(), 'loop-4');

    expect(outcome.ok).toBe(false);
    expect(outcome.reason).toContain('no resume window');
  });

  // LT-642: a terminal loop that only exists as a checkpoint (e.g. after a
  // restart) got the restore path's internal error instead of this message.
  it('explains a terminal checkpoint-only loop without trying to restore it', async () => {
    const coordinator = coordinatorStub(new Map());
    const done = loopState({ id: 'loop-7', status: 'completed', endedAt: 50 });
    const store = storeStub({ 'loop-7': checkpointFor(done) });

    const outcome = await resumeLoopRun(coordinator, store, 'loop-7');

    expect(outcome.ok).toBe(false);
    expect(outcome.reason).toBe(
      'Loop loop-7 is completed, which is terminal. '
      + 'Only paused loops and provider-limit loops parked with no end time can resume.',
    );
    expect(coordinator.restoreLoopFromCheckpoint).not.toHaveBeenCalled();
  });

  it('still restores a checkpoint left running by a crash (restore reconciles it to paused)', async () => {
    const coordinator = coordinatorStub(new Map());
    coordinator.restoreLoopFromCheckpoint.mockImplementationOnce(async (checkpoint: LoopCheckpoint) => {
      checkpoint.state.status = 'paused';
      return checkpoint.state;
    });
    // The stub's restore stores the state; reuse it for resumeLoop.
    const crashed = loopState({ id: 'loop-8', status: 'running' });
    const store = storeStub({ 'loop-8': checkpointFor(crashed) });

    await resumeLoopRun(coordinator, store, 'loop-8');

    expect(coordinator.restoreLoopFromCheckpoint).toHaveBeenCalledOnce();
  });

  it('propagates a restore failure rather than reporting "not resumable"', async () => {
    const parked = loopState({ id: 'loop-5', status: 'paused' });
    const coordinator = coordinatorStub(new Map());
    coordinator.restoreLoopFromCheckpoint.mockRejectedValueOnce(
      new Error('isolateLoopWorkspaces: worktree missing on restore (fail-closed)'),
    );
    const store = storeStub({ 'loop-5': checkpointFor(parked) });

    await expect(resumeLoopRun(coordinator, store, 'loop-5'))
      .rejects.toThrow(/worktree missing on restore/);
  });

  it('still reports success when persisting the resumed run fails', async () => {
    const states = new Map([['loop-6', loopState({ id: 'loop-6' })]]);
    const coordinator = coordinatorStub(states);
    const store = storeStub();
    store.upsertRun.mockImplementation(() => {
      throw new Error('database is locked');
    });

    await expect(resumeLoopRun(coordinator, store, 'loop-6'))
      .resolves.toMatchObject({ ok: true });
  });
});

describe('resumeLoopRun for a timer (LT-1370)', () => {
  it.each([
    ['paused by request', loopState({ id: 'loop-15', status: 'paused', endReason: 'Paused by request' })],
    ['waiting for sign-off', loopState({ id: 'loop-15', status: 'paused', endReason: 'Finish checks need your sign-off.' })],
    ['interrupted mid-run', loopState({ id: 'loop-15', status: 'running' })],
  ])('does not restore or start a stored loop that is %s', async (_label, saved) => {
    const coordinator = coordinatorStub(new Map());
    const store = storeStub({ 'loop-15': checkpointFor(saved) });

    const outcome = await resumeLoopRun(coordinator, store, 'loop-15', 'limit-wake');

    expect(outcome).toMatchObject({ ok: false, held: true });
    expect(coordinator.restoreLoopFromCheckpoint).not.toHaveBeenCalled();
  });

  it.each([
    ['sleeping until a time it asked for', loopState({ id: 'loop-16', status: 'paused', endReason: 'scheduled wakeup: next step' })],
    ['parked on a provider limit', loopState({ id: 'loop-16', status: 'provider-limit' })],
  ])('restores and starts a stored loop that is %s', async (_label, saved) => {
    const coordinator = coordinatorStub(new Map());

    const outcome = await resumeLoopRun(coordinator, storeStub({ 'loop-16': checkpointFor(saved) }), 'loop-16', 'limit-wake');

    expect(outcome.ok).toBe(true);
  });
});

describe('loopStateRestoringPaused (LT-1313)', () => {
  const summaryStore = (checkpoints: Record<string, LoopCheckpoint>, status: string | null) => ({
    ...storeStub(checkpoints),
    getRunSummary: vi.fn(() => (status ? { status } : null)),
  });

  it('puts a run saved as paused back in the coordinator after a restart and returns it', async () => {
    const paused = loopState({ id: 'loop-9', status: 'paused' });
    const coordinator = coordinatorStub(new Map());
    const store = summaryStore({ 'loop-9': checkpointFor(paused) }, 'paused');

    const state = await loopStateRestoringPaused(coordinator, store, 'loop-9');

    expect(state?.id).toBe('loop-9');
    expect(coordinator.restoreLoopFromCheckpoint).toHaveBeenCalledOnce();
    // It stays paused: showing a run must not start it.
    expect(coordinator.resumeLoop).not.toHaveBeenCalled();
  });

  it('returns the live state without reading the checkpoint', async () => {
    const coordinator = coordinatorStub(new Map([['loop-1', loopState()]]));
    const store = summaryStore({}, 'paused');

    expect((await loopStateRestoringPaused(coordinator, store, 'loop-1'))?.id).toBe('loop-1');
    expect(store.getCheckpoint).not.toHaveBeenCalled();
  });

  it.each(['completed', 'cancelled', 'provider-limit', null])('does not restore a run saved as %s', async (status) => {
    const saved = loopState({ id: 'loop-10', status: 'paused' });
    const coordinator = coordinatorStub(new Map());
    const store = summaryStore({ 'loop-10': checkpointFor(saved) }, status);

    expect(await loopStateRestoringPaused(coordinator, store, 'loop-10')).toBeUndefined();
    expect(coordinator.restoreLoopFromCheckpoint).not.toHaveBeenCalled();
  });

  it('returns nothing for a paused run that has no checkpoint', async () => {
    const coordinator = coordinatorStub(new Map());
    expect(await loopStateRestoringPaused(coordinator, summaryStore({}, 'paused'), 'loop-11')).toBeUndefined();
  });

  it('shares one restore between two callers asking for the same saved loop at once', async () => {
    const paused = loopState({ id: 'loop-13', status: 'paused' });
    const live = new Map<string, LoopState>();
    const coordinator = coordinatorStub(live);
    let finishRestore: () => void = () => undefined;
    coordinator.restoreLoopFromCheckpoint.mockImplementationOnce(async (checkpoint: LoopCheckpoint) => {
      await new Promise<void>((resolve) => { finishRestore = resolve; });
      live.set(checkpoint.state.id, checkpoint.state);
      return checkpoint.state;
    });
    const store = summaryStore({ 'loop-13': checkpointFor(paused) }, 'paused');

    const first = loopStateRestoringPaused(coordinator, store, 'loop-13');
    const second = resumeLoopRun(coordinator, store, 'loop-13');
    await Promise.resolve();
    finishRestore();
    const [state] = await Promise.all([first, second]);

    expect(coordinator.restoreLoopFromCheckpoint).toHaveBeenCalledTimes(1);
    expect(state?.id).toBe('loop-13');
  });

  it('does not let a restore bring a run back after Close reported success', async () => {
    const paused = loopState({ id: 'loop-14', status: 'paused' });
    const live = new Map<string, LoopState>();
    const coordinator = coordinatorStub(live);
    let finishRestore: () => void = () => undefined;
    coordinator.restoreLoopFromCheckpoint.mockImplementationOnce(async (checkpoint: LoopCheckpoint) => {
      await new Promise<void>((resolve) => { finishRestore = resolve; });
      live.set(checkpoint.state.id, checkpoint.state);
      return checkpoint.state;
    });
    const cancelLoop = vi.fn(async (id: string) => {
      const state = live.get(id);
      if (!state || state.status === 'cancelled') return false;
      state.status = 'cancelled';
      return true;
    });
    const closeStoredRun = vi.fn(() => true);
    const store = summaryStore({ 'loop-14': checkpointFor(paused) }, 'paused');

    const reading = loopStateRestoringPaused(coordinator, store, 'loop-14');
    const closing = cancelLoopOrCloseStoredRun('loop-14', Object.assign(coordinator, { cancelLoop }), { closeStoredRun });
    await new Promise((resolve) => setImmediate(resolve));
    finishRestore();
    await reading;

    expect(await closing).toBe(true);
    expect(live.get('loop-14')?.status).toBe('cancelled');
    expect(closeStoredRun).not.toHaveBeenCalled();
  });

  it('propagates a restore failure', async () => {
    const coordinator = coordinatorStub(new Map());
    coordinator.restoreLoopFromCheckpoint.mockRejectedValueOnce(new Error('worktree missing on restore'));
    const store = summaryStore({ 'loop-12': checkpointFor(loopState({ id: 'loop-12' })) }, 'paused');

    await expect(loopStateRestoringPaused(coordinator, store, 'loop-12')).rejects.toThrow(/worktree missing/);
  });
});
