/**
 * Shared "resume a parked loop" sequence.
 *
 * A loop can be parked in two ways that outlive the process that started it:
 * `paused` (operator pause, or a boot-time running→paused reconcile) and
 * `provider-limit` with `endedAt === null` (usage-aware throttling). Both are
 * resumable, but only while the coordinator holds the state in memory —
 * after an app restart the state lives in the checkpoint table and has to be
 * re-hydrated first.
 *
 * That two-step dance used to live only in the `LOOP_RESUME` IPC handler,
 * which made the renderer the single surface able to restart a parked loop.
 * It is extracted here so the IPC handler and the `aio-mcp loop resume` CLI
 * share one implementation and cannot drift.
 */

import type { LoopState } from '../../shared/types/loop.types';
import type { LoopCheckpoint } from './loop-checkpoint';
import type { LoopResumeTrigger } from './loop-coordinator.types';
import { isWaitingOnTimer } from './loop-runtime-status';

export interface LoopResumeCoordinator {
  resumeLoop(loopRunId: string, trigger?: LoopResumeTrigger): boolean;
  getLoop(loopRunId: string): LoopState | undefined;
  restoreLoopFromCheckpoint(checkpoint: LoopCheckpoint): Promise<LoopState>;
}

export interface LoopResumeStore {
  getCheckpoint(loopRunId: string): LoopCheckpoint | null;
  upsertRun(state: LoopState): void;
}

/**
 * A restore awaits the worktree check and the repository baseline, and the loop is only registered at the end. Two callers
 * restoring the same saved loop at once (two readers of a paused run after a restart) would each restore it and leave a
 * second file watcher running, so they share one restore. Keyed by coordinator so separate coordinators never share one.
 */
const restoresInFlight = new WeakMap<object, Map<string, Promise<LoopState>>>();

function restoreOnce(coordinator: Pick<LoopResumeCoordinator, 'restoreLoopFromCheckpoint'>, checkpoint: LoopCheckpoint): Promise<LoopState> {
  const forCoordinator = restoresInFlight.get(coordinator) ?? new Map<string, Promise<LoopState>>();
  restoresInFlight.set(coordinator, forCoordinator);
  const id = checkpoint.loopRunId;
  const inFlight = forCoordinator.get(id);
  if (inFlight) return inFlight;
  const restoring = coordinator.restoreLoopFromCheckpoint(checkpoint).finally(() => forCoordinator.delete(id));
  forCoordinator.set(id, restoring);
  return restoring;
}

/** The unfinished restore of this saved loop, when one is running. */
export function restoreInFlight(coordinator: object, loopRunId: string): Promise<LoopState> | undefined {
  return restoresInFlight.get(coordinator)?.get(loopRunId);
}

export interface LoopResumeOutcome {
  /** True when the loop is running again. */
  ok: boolean;
  /** Post-attempt coordinator snapshot; undefined when nothing was hydrated. */
  state: LoopState | undefined;
  /** True when the loop had to be re-hydrated from its stored checkpoint. */
  restoredFromCheckpoint: boolean;
  /** Present only when `ok` is false: why the loop could not be resumed. */
  reason?: string;
  /** A timer asked, and the loop stays as it is because it is not waiting for a time. */
  held?: boolean;
}

/**
 * Resume `loopRunId`, re-hydrating it from its checkpoint when the coordinator
 * has no live state for it. `trigger` is `limit-wake` only for the durable
 * provider-limit wake, which must not clear a saved limit still in force.
 *
 * Restore failures (a missing isolated worktree, a terminal provider-limit
 * checkpoint) throw, matching `restoreLoopFromCheckpoint` — those are faults
 * the caller must surface, not a plain "not resumable" answer.
 */
export async function resumeLoopRun(
  coordinator: LoopResumeCoordinator,
  store: LoopResumeStore,
  loopRunId: string,
  trigger: LoopResumeTrigger = 'user',
): Promise<LoopResumeOutcome> {
  let ok = coordinator.resumeLoop(loopRunId, trigger);
  let state = coordinator.getLoop(loopRunId);
  let restoredFromCheckpoint = false;
  if (!ok && trigger === 'limit-wake' && isHeldFromTimer(state, store, loopRunId)) {
    return { ok: false, held: true, state, restoredFromCheckpoint, reason: `Loop ${loopRunId} stays paused: a timer does not override a pause.` };
  }

  if (!ok && !state) {
    const checkpoint = store.getCheckpoint(loopRunId);
    if (!checkpoint) {
      return {
        ok: false,
        state: undefined,
        restoredFromCheckpoint: false,
        reason: `No loop ${loopRunId} is running and no stored checkpoint exists for it.`,
      };
    }
    if (!isRestorableCheckpointState(checkpoint.state)) {
      // A terminal loop is answered like a live one (LT-642); the restore path
      // would only throw its own internal "non-paused checkpoint" error.
      return {
        ok: false,
        state: undefined,
        restoredFromCheckpoint: false,
        reason: notResumableReason(loopRunId, checkpoint.state),
      };
    }
    await restoreOnce(coordinator, checkpoint);
    restoredFromCheckpoint = true;
    ok = coordinator.resumeLoop(loopRunId, trigger);
    state = coordinator.getLoop(loopRunId);
  }

  if (state) {
    try {
      store.upsertRun(state);
    } catch {
      // Best-effort: the loop is already running again in memory, and the
      // next iteration checkpoint re-persists it.
    }
  }

  if (ok) {
    return { ok: true, state, restoredFromCheckpoint };
  }
  return {
    ok: false,
    state,
    restoredFromCheckpoint,
    reason: notResumableReason(loopRunId, state),
  };
}

/**
 * The live state of a run, putting a run saved as paused back in the coordinator
 * first. After a restart the coordinator is empty, so nothing could show or
 * control a paused run until something resumed it by id. Restoring does not
 * start the run: it stays paused until `resumeLoopRun` is called.
 *
 * Only `paused` runs are restored here. A parked provider-limit run is not:
 * its automatic resume timer is not re-armed on restore, so showing it as
 * waiting would be wrong. Restore failures throw, as in `resumeLoopRun`.
 */
export async function loopStateRestoringPaused(
  coordinator: Pick<LoopResumeCoordinator, 'getLoop' | 'restoreLoopFromCheckpoint'>,
  store: Pick<LoopResumeStore, 'getCheckpoint'> & { getRunSummary(loopRunId: string): { status: string } | null },
  loopRunId: string,
): Promise<LoopState | undefined> {
  const live = coordinator.getLoop(loopRunId);
  if (live) return live;
  if (store.getRunSummary(loopRunId)?.status !== 'paused') return undefined;
  const checkpoint = store.getCheckpoint(loopRunId);
  return checkpoint ? restoreOnce(coordinator, checkpoint) : undefined;
}

/** Paused, or stored as interrupted mid-run (which restores as paused), and not sleeping until a time. */
function isHeldFromTimer(live: LoopState | undefined, store: Pick<LoopResumeStore, 'getCheckpoint'>, loopRunId: string): boolean {
  if (live) return live.status === 'paused' && !isWaitingOnTimer(live);
  const stored = store.getCheckpoint(loopRunId)?.state;
  return !!stored && (stored.status === 'paused' || stored.status === 'running') && !isWaitingOnTimer(stored);
}

/**
 * Mirrors `restoreLoopFromCheckpoint`: a crash leaves `running`, which the
 * restore reconciles to `paused`; only `paused` and a provider-limit park with
 * no end time come back.
 */
function isRestorableCheckpointState(state: LoopState): boolean {
  return state.status === 'paused'
    || state.status === 'running'
    || (state.status === 'provider-limit' && state.endedAt == null);
}

function notResumableReason(loopRunId: string, state: LoopState | undefined): string {
  if (!state) {
    return `Loop ${loopRunId} could not be resumed.`;
  }
  if (state.status === 'running') {
    return `Loop ${loopRunId} is already running.`;
  }
  if (state.status === 'provider-limit' && state.endedAt != null) {
    return `Loop ${loopRunId} ended on a provider limit with no resume window, `
      + 'so it is terminal. Start a new loop instead.';
  }
  return `Loop ${loopRunId} is ${state.status}, which is terminal. `
    + 'Only paused loops and provider-limit loops parked with no end time can resume.';
}
