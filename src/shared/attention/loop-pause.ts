/** Why a loop is paused, and whether that needs the user: one set of rules for the desktop and the phone. */

/**
 * The finish phase paused the run for sign-off. Main stages the finish checks as
 * `endEvidence.finishChecks` and marks the outcome `unverifiable` only for this
 * pause; a preflight or BLOCKED.md pause sets no finish checks. Read from run
 * state, so it still holds when no banner event has been seen.
 */
export function isFinishSignOffPause(state: {
  status: string;
  lastCompletionOutcome?: string;
  endEvidence?: Record<string, unknown>;
}): boolean {
  return state.status === 'paused' && state.lastCompletionOutcome === 'unverifiable'
    && Array.isArray(state.endEvidence?.['finishChecks']);
}

export type LoopPauseReason = 'step-failed' | 'awaiting-review' | 'no-progress' | 'blocked' | 'paused';

/**
 * Classify *why* a paused loop is paused, from data the store already has.
 * A BLOCKED signal wins (except the finish sign-off, which is awaiting operator
 * sign-off); an unverifiable completion is awaiting operator
 * sign-off; a no-progress banner is structural; otherwise it's a plain pause.
 * `manualReviewOnly` by itself is just startup config, not evidence that the
 * loop has declared completion.
 */
export function loopPauseReason(input: {
  manualReviewOnly?: boolean;
  lastCompletionOutcome?: string;
  /** The pause is the finish phase asking for sign-off (it also raises a BLOCKED signal). */
  finishSignOff?: boolean;
  bannerKind?: 'no-progress' | 'claimed-failed' | null;
  bannerSignalId?: string | null;
}): LoopPauseReason {
  if (input.bannerSignalId === 'STEP_FAILED') return 'step-failed';
  // The finish sign-off raises a BLOCKED signal only to carry its text. It is a sign-off
  // (Accept re-runs the check), unlike a preflight or BLOCKED.md pause, which stays blocked.
  if (input.finishSignOff && input.lastCompletionOutcome === 'unverifiable') return 'awaiting-review';
  if (input.bannerKind === 'no-progress' && input.bannerSignalId === 'BLOCKED') return 'blocked';
  if (input.lastCompletionOutcome === 'unverifiable') return 'awaiting-review';
  if (input.bannerKind === 'no-progress') return 'no-progress';
  return 'paused';
}

/** Plain words for each reason a loop pauses for a person. */
export const LOOP_PAUSE_LABELS = {
  'sign-off': 'Needs your sign-off',
  blocked: 'Blocked: the agent asked for help',
  'step-failed': 'Paused: a step failed',
  stuck: 'Stuck: needs your decision',
} as const;

export type LoopPauseForYou = keyof typeof LOOP_PAUSE_LABELS;

/**
 * What a paused loop needs from the user, or undefined when it needs nothing (running, paused by hand, or sleeping
 * until a set time). `signalId` is the signal the pause was raised with, if any.
 */
export function loopPauseForYou(
  state: { status: string; lastCompletionOutcome?: string; endEvidence?: Record<string, unknown> },
  signalId: string | null | undefined,
): LoopPauseForYou | undefined {
  if (state.status !== 'paused') return undefined;
  const reason = loopPauseReason({
    lastCompletionOutcome: state.lastCompletionOutcome,
    finishSignOff: isFinishSignOffPause(state),
    bannerKind: signalId ? 'no-progress' : null,
    bannerSignalId: signalId,
  });
  switch (reason) {
    case 'awaiting-review': return 'sign-off';
    case 'no-progress': return 'stuck';
    case 'paused': return undefined;
    default: return reason;
  }
}
