/**
 * WS5 — stop or interactively pause a loop because a
 * degraded/failed attempt cannot be safely replayed (writes were observed, or
 * the workspace state is unprovable). A stop is a truthful `attempt-failed`
 * terminal: nothing is merged and successful completion is never claimed.
 *
 * Extracted from `loop-coordinator.ts` to keep that file inside its size
 * ceiling. The attempt evidence is sealed into
 * `endEvidence` so changed paths and the observer-failure reason survive a
 * restart, and the iteration is never replayed.
 */

import { getLogger } from '../logging/logger';
import {
  buildAttemptReviewEndEvidence,
  decideDegradedRetry,
  iterationTimeoutLimitMs,
  unreplayableAttemptResult,
  type LoopInvocationAttemptEvidence,
} from './loop-invocation-attempt';
import { createLoopPendingInput, type LoopState, type ProgressSignalEvidence } from '../../shared/types/loop.types';
import { notifyLoopFailedStepPause } from './loop-terminal-notification';
import { formatTurnDuration } from '../../shared/summarise-turn';

const logger = getLogger('LoopCoordinator');

interface FailedAttemptArgs {
  state: LoopState;
  seq: number;
  evidence: LoopInvocationAttemptEvidence;
  reason: string;
  terminate: (status: LoopState['status'], reason: string) => void;
}

function effectWording(evidence: LoopInvocationAttemptEvidence): string {
  if (evidence.workspaceEffect === 'writes-observed') {
    return `the failed attempt was observed writing these files: ${evidence.filesChanged.map((change) => change.path).join(', ')}`;
  }
  return evidence.workspaceEffect === 'none-observed'
    ? 'no file changes were seen'
    : "Harness can't tell what it changed in the files";
}

/** The first sentence of the check-files direction the resumed attempt receives. */
function effectDirection(evidence: LoopInvocationAttemptEvidence): string {
  if (evidence.workspaceEffect === 'writes-observed') {
    return `These files changed while it ran: ${evidence.filesChanged.map((change) => change.path).join(', ')}.`;
  }
  return evidence.workspaceEffect === 'none-observed'
    ? 'No file changes were seen, but check anyway.'
    : "Harness can't tell what it changed.";
}

function stopFailedAttempt(args: FailedAttemptArgs): 'stopped' {
  const { state, seq, evidence } = args;
  state.endEvidence = { ...state.endEvidence, ...buildAttemptReviewEndEvidence(evidence, seq) };
  logger.warn('Stopping loop after failed attempt (side-effect-aware retry)', {
    loopRunId: state.id,
    seq,
    workspaceEffect: evidence.workspaceEffect,
    changedPathCount: evidence.filesChanged.length,
  });
  const fullReason = `Stopped: step ${seq + 1} failed (${args.reason}) and ${effectWording(evidence)}. `
    + `Nothing was merged. Check Step ${seq + 1}'s files, then start a new loop.`;
  args.terminate('attempt-failed', fullReason);
  return 'stopped';
}

export function handleFailedAttempt(args: FailedAttemptArgs & {
  emit: (eventName: string, payload: unknown) => void;
  pause?: (reason: string, signal: ProgressSignalEvidence) => void;
  notify?: (state: LoopState, reason: string) => void;
}): 'stopped' | 'paused' {
  const { state, seq, evidence } = args;
  if (state.config?.onFailedStep !== 'pause') {
    return stopFailedAttempt(args);
  }
  const fullReason = `Step ${seq + 1} stopped without finishing (${args.reason}) and ${effectWording(evidence)}. `
    + 'Nothing was merged. Check the files, then Resume or Stop.';
  state.endEvidence = { ...state.endEvidence, ...buildAttemptReviewEndEvidence(evidence, seq) };
  logger.warn('Loop step failed (side-effect-aware retry)', {
    loopRunId: state.id,
    seq,
    workspaceEffect: evidence.workspaceEffect,
    changedPathCount: evidence.filesChanged.length,
  });
  state.status = 'paused';
  state.endReason = fullReason;
  state.pausedForInput = true;
  state.pendingInterventions.push(createLoopPendingInput(
    `The previous attempt at step ${seq + 1} stopped without finishing (${args.reason}). ${effectDirection(evidence)} `
    + 'Before you continue, run `git status` and `git diff`, '
    + 'keep what is correct, undo anything half-finished, then carry on with the task.',
    { source: 'failed-step' },
  ));
  const signal: ProgressSignalEvidence = { id: 'STEP_FAILED', verdict: 'CRITICAL', message: fullReason,
    detail: { seq, workspaceEffect: evidence.workspaceEffect, changedPaths: evidence.filesChanged.map((file) => file.path) } };
  if (args.pause) args.pause(fullReason, signal);
  else {
    args.emit('loop:paused-no-progress', { loopRunId: state.id, reason: fullReason, signal });
    args.emit('loop:state-changed', { loopRunId: state.id, state });
  }
  (args.notify ?? notifyLoopFailedStepPause)(state, fullReason);
  return 'paused';
}

/**
 * LT-1087 (James, 16 December 2026): a loop James started himself pauses when a
 * step has used up its retries by timing out, instead of ending with an error.
 * Returns the reason for {@link handleFailedAttempt}, or null when the run ends
 * as before: an unattended loop (automation, campaign, no `onFailedStep: 'pause'`),
 * a loop that is no longer running, or a failure that is not a timeout.
 */
export function timedOutStepPauseReason(state: LoopState, invocationError: string | null, tries: number): string | null {
  const limitMs = iterationTimeoutLimitMs(invocationError);
  // Only a running loop pauses: one stopped while its timed-out step settled stays stopped.
  if (state.status !== 'running' || state.config?.onFailedStep !== 'pause' || limitMs === null) return null;
  const limit = formatTurnDuration(limitMs) || `${limitMs} ms`;
  return `timed out after ${limit}, tried ${tries} ${tries === 1 ? 'time' : 'times'}`;
}

/**
 * LT-1087: what a timed-out step that has used up its retries does. A loop James
 * started pauses, unless the step changed files: then it counts as a spent step
 * and the loop carries on, exactly as a timed-out step with retries left does
 * (see `decideDegradedRetry`). Null when the run ends as before (see
 * {@link timedOutStepPauseReason}).
 */
export function timedOutStepOutcome(
  state: LoopState,
  invocationError: string | null,
  tries: number,
  evidence: LoopInvocationAttemptEvidence,
):
  | { action: 'pause'; reason: string; evidence: LoopInvocationAttemptEvidence }
  | { action: 'carry-on'; result: ReturnType<typeof unreplayableAttemptResult> }
  | null {
  const reason = timedOutStepPauseReason(state, invocationError, tries);
  if (!reason) return null;
  if (evidence.workspaceEffect !== 'writes-observed') return { action: 'pause', reason, evidence };
  const decision = decideDegradedRetry({ evidence, degradedReason: 'invocation-error', attemptsSoFar: tries, maxRetries: tries });
  const spent = decision.action === 'continue-without-replay' ? decision.reason : reason;
  return { action: 'carry-on', result: unreplayableAttemptResult(evidence, invocationError, spent) };
}

/** Stop a failed attempt that cannot be safely replayed (unattended callers). */
export function stopRunForFailedAttempt(args: FailedAttemptArgs): void {
  stopFailedAttempt(args);
}
