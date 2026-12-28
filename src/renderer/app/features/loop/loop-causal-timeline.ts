/**
 * B5 — loop status as four steps and a reason, instead of a status word.
 *
 * `paused`, `cap-reached`, `provider-limit`, `needs-human-arbitration` are
 * accurate and they do not answer the two questions an operator actually has:
 * what is it stuck on, and what happens next without me. This reduces a loop
 * state to four stable steps — work, verify, independent review, terminal
 * decision — marks which one is blocking, and names the next automatic action
 * and the recovery the operator can take.
 *
 * Four steps, always the same four, in the same order. A timeline whose shape
 * changes with the status is a second status display; the point of fixed steps
 * is that the operator learns the shape once.
 *
 * Pure: takes a state snapshot, returns view data. No IPC, no store, no
 * Electron — so the seeded UI states in the spec are the real reducer output,
 * not a mock of it.
 */

import { describeLoopEnd } from '../../../../shared/loop/loop-end-wording';

export type LoopTimelineStepId = 'work' | 'verify' | 'review' | 'decision';

export type LoopTimelineStepState =
  /** Finished and moved past. */
  | 'done'
  /** Where the loop is right now. */
  | 'active'
  /** Where it is stuck. */
  | 'blocked'
  /** Finished work, waiting for the person's sign-off. Nothing is wrong. */
  | 'waiting'
  /** Not reached yet. */
  | 'pending'
  /** The run ended before any round finished. The first round may have started, so this is neither done nor not reached. */
  | 'unfinished'
  /** Not part of this run's configuration at all. */
  | 'skipped';

export interface LoopTimelineStep {
  id: LoopTimelineStepId;
  label: string;
  state: LoopTimelineStepState;
  /** Why this step is where it is. Present on the blocking step at minimum. */
  detail?: string;
}

/** What the operator can do about a blocked step. */
export interface LoopRecoveryAction {
  /**
   * Stable id so a host can wire a button without matching on prose.
   * `loop-control-timeline.ts#timelineRecoveryTarget` is the single place
   * that decides which of these has a real handler behind it; the widget
   * renders a button only for the ones that do (see
   * `LoopCausalTimelineComponent`), never for `wait-or-switch-provider` or
   * `review-now`.
   */
  id: 'resume' | 'answer' | 'raise-cap' | 'wait-or-switch-provider' | 'review-now' | 'retry-failed-step' | 'none';
  label: string;
  /** What pressing it does, in one sentence. */
  description: string;
}

export interface LoopTimelineInput {
  status: string;
  verifyStatus?: string;
  /** `null` while a provider-limit park is resumable; set once it is terminal. */
  endedAt?: number | null;
  pausedForInput?: boolean;
  /** Paused because a step failed (a loop James started; LT-1087), not because the run asked something. */
  stepFailed?: boolean;
  /** The work is finished and unchecked: a person's sign-off is what is left, or (once ended) was given. */
  signOff?: 'waiting' | 'accepted';
  iteration?: number;
  maxIterations?: number | null;
  /** Whether this run has a verify command configured at all. */
  hasVerifyCommand?: boolean;
  /** Whether independent review is part of this run. */
  hasIndependentReview?: boolean;
  /** Spend so far, in cents. */
  spentCents?: number;
  maxCostCents?: number | null;
  /**
   * True when the spend figure came from the provider rather than being
   * estimated from token counts. Labelled, never blended: an estimate presented
   * as a measurement is how a cost display stops being trusted.
   */
  spendIsProviderReported?: boolean;
  spendProvenance?: { label: 'provider-reported' | 'partly-estimated' | 'estimated' | 'unknown' | 'none'; knownCents: number; totalCents: number };
  /** Terminal reason. Used to distinguish a degraded replay-unsafe pause. */
  endReason?: string | null;
}

export interface LoopTimeline {
  steps: LoopTimelineStep[];
  /** The step the run is stuck on, or null when it is simply progressing. */
  blockingStepId: LoopTimelineStepId | null;
  /** What happens next WITHOUT the operator. */
  nextAutomaticAction: string;
  recovery: LoopRecoveryAction;
  /** One sentence for a screen reader; changes only when the state changes. */
  announcement: string;
  spend: LoopSpendMeter;
}

export interface LoopSpendMeter {
  spentCents: number;
  maxCostCents: number | null;
  /** "provider-reported" or "estimated" — stated, not implied. */
  sourceLabel: 'provider-reported' | 'partly-estimated' | 'estimated' | 'unknown' | 'none';
  knownCents?: number;
  /** 0..1 of the cap, or null when there is no cap to be a fraction of. */
  fractionOfCap: number | null;
}

const TERMINAL_STATUSES = new Set([
  'completed', 'completed-needs-review', 'cancelled', 'failed', 'error', 'attempt-failed',
  'no-progress', 'cap-reached', 'cost-exceeded', 'needs-human-arbitration',
  'reviewer-unreliable', 'reviewer-unavailable', 'builder-unreliable',
]);

const NO_RECOVERY: LoopRecoveryAction = {
  id: 'none',
  label: '',
  description: '',
};

function spendMeter(input: LoopTimelineInput): LoopSpendMeter {
  const spentCents = input.spentCents ?? 0;
  const maxCostCents = input.maxCostCents ?? null;
  return {
    spentCents,
    maxCostCents,
    sourceLabel: input.spendProvenance?.label ?? (input.spendIsProviderReported ? 'provider-reported' : 'estimated'),
    ...(input.spendProvenance ? { knownCents: input.spendProvenance.knownCents } : {}),
    fractionOfCap: maxCostCents && maxCostCents > 0
      ? Math.min(1, spentCents / maxCostCents)
      : null,
  };
}

function isProviderLimitParked(input: LoopTimelineInput): boolean {
  return input.status === 'provider-limit' && (input.endedAt ?? null) === null;
}

function isDegradedAttemptReviewPause(endReason: string | null | undefined): boolean {
  if (!endReason) return false;
  return endReason.includes('paused for review') || /replay is unsafe/i.test(endReason);
}

/** The four steps, with the blocking one marked. */
function buildSteps(
  input: LoopTimelineInput,
  blocking: LoopTimelineStepId | null,
  detail: string,
): LoopTimelineStep[] {
  const terminal = TERMINAL_STATUSES.has(input.status) || (input.status === 'provider-limit' && !isProviderLimitParked(input));
  const completed = input.status === 'completed';
  // An ended run with no finished round did not finish its work, so Work is not "done". It is not "not reached" either:
  // the round count only moves when a round ends, so a Stop during the first round also arrives here.
  const noRoundFinished = terminal && !completed && input.iteration === 0;
  const step = (
    id: LoopTimelineStepId,
    label: string,
    state: LoopTimelineStepState,
  ): LoopTimelineStep => ({
    id,
    label,
    state: id === blocking ? 'blocked' : state,
    ...(id === blocking && detail ? { detail } : {}),
  });

  return [
    step('work', 'Work', noRoundFinished ? 'unfinished' : terminal || input.signOff ? 'done' : 'active'),
    step(
      'verify',
      'Verify',
      input.hasVerifyCommand === false ? 'skipped' : completed || input.verifyStatus === 'passed' ? 'done' : 'pending',
    ),
    step(
      'review',
      'Independent review',
      input.hasIndependentReview === false ? 'skipped' : completed ? 'done' : 'pending',
    ),
    input.signOff
      ? step('decision', 'Your sign-off', input.signOff === 'waiting' ? 'waiting' : 'done')
      : step('decision', 'Terminal decision', completed ? 'done' : 'pending'),
  ];
}

/**
 * Reduce a loop state to the timeline.
 *
 * The blocked cases are enumerated explicitly rather than derived from a
 * category, because each one has a genuinely different answer to "what happens
 * next without me" — and that sentence is the whole point of the component.
 */
export function buildLoopCausalTimeline(input: LoopTimelineInput): LoopTimeline {
  const spend = spendMeter(input);

  let blocking: LoopTimelineStepId | null = null;
  let detail = '';
  let nextAutomaticAction = '';
  let recovery: LoopRecoveryAction = NO_RECOVERY;

  if (input.signOff === 'waiting') {
    nextAutomaticAction = 'Nothing. It waits until you accept it, ask for more work or stop it.';
  } else if (input.signOff === 'accepted') {
    nextAutomaticAction = 'Nothing. You accepted it.';
  } else if (input.status === 'paused' && input.stepFailed) {
    blocking = 'work';
    detail = 'A step stopped without finishing. Nothing was merged.';
    nextAutomaticAction = 'Nothing. It stays paused until you resume or stop it.';
    recovery = {
      id: 'resume',
      label: 'Resume',
      description: 'Tries the step again; the agent checks the files first.',
    };
  } else if (input.status === 'paused' && input.pausedForInput) {
    blocking = 'decision';
    detail = 'The run asked you a question and is waiting for an answer.';
    nextAutomaticAction = 'Nothing. It stays paused until you reply.';
    recovery = {
      id: 'answer',
      label: 'Answer and resume',
      description: 'Send your answer; the run continues from where it paused.',
    };
  } else if (input.status === 'paused') {
    blocking = 'work';
    detail = 'Paused.';
    nextAutomaticAction = 'Nothing. It stays paused until you resume it.';
    recovery = {
      id: 'resume',
      label: 'Resume',
      description: 'Continue the run from where it stopped.',
    };
  } else if (isProviderLimitParked(input)) {
    blocking = 'work';
    detail = 'The provider signalled a usage limit, so the run parked instead of paying overage.';
    // A parked loop always schedules its own resume
    // (`LoopProviderLimitHandler.scheduleResume`); no setting gates it.
    // `instanceProviderLimitResumeEnabled` governs regular sessions only.
    nextAutomaticAction = 'It resumes on its own once the provider window reopens.';
    recovery = {
      id: 'wait-or-switch-provider',
      label: 'Run again on another provider',
      description: 'Stops this waiting run after confirmation, then opens a new loop with the same goal. Choose another provider before starting.',
    };
  } else if (input.status === 'cap-reached' || input.status === 'cost-exceeded') {
    blocking = 'decision';
    // Same wording source as the chat message, so the card names the limit that actually ended the run.
    detail = `${describeLoopEnd({
      status: input.status, endReason: input.endReason,
      roundsFinished: input.iteration ?? 0, endedAt: input.endedAt ?? null,
    }).headline}.`;
    nextAutomaticAction = 'Nothing. The run has stopped.';
    recovery = {
      id: 'raise-cap',
      label: 'Run again',
      description: 'Opens a new loop with the same goal. Set a higher limit before you start.',
    };
  } else if (input.status === 'needs-human-arbitration') {
    blocking = 'review';
    detail = 'The builder and the reviewer disagree and cannot settle it between them.';
    nextAutomaticAction = 'Nothing. It needs your decision.';
    recovery = {
      id: 'review-now',
      label: 'Show the work',
      description: 'Read both positions and decide which one stands.',
    };
  } else if (input.status === 'attempt-failed') {
    blocking = 'work';
    detail = "A step failed and Harness can't tell what it changed. Nothing was merged.";
    nextAutomaticAction = 'Nothing. It has stopped.';
    recovery = {
      id: 'review-now',
      label: 'Check the files',
      description: 'Check what changed, then start a new loop.',
    };
  } else if (input.status === 'completed-needs-review') {
    blocking = 'review';
    if (isDegradedAttemptReviewPause(input.endReason)) {
      detail = 'paused because the failed attempt already changed files — replay unsafe';
      nextAutomaticAction = 'Nothing. Replay is unsafe; it is waiting on you.';
    } else {
      detail = 'The run has ended. Check its notes to see what remains.';
      nextAutomaticAction = 'Nothing. It has ended.';
    }
    recovery = {
      id: 'review-now',
      label: 'Show the work',
      description: 'Read what it produced and close the run out.',
    };
  } else if (TERMINAL_STATUSES.has(input.status) || (input.status === 'provider-limit' && !isProviderLimitParked(input))) {
    nextAutomaticAction = 'Nothing. The run has finished.';
  } else if (input.status === 'running') {
    const at = input.iteration;
    const cap = input.maxIterations ?? null;
    nextAutomaticAction = at !== undefined && cap !== null
      ? `It continues to iteration ${at + 1} of ${cap}.`
      : 'It continues to the next iteration.';
  } else {
    nextAutomaticAction = 'It continues.';
  }

  const steps = buildSteps(input, blocking, detail);
  const blocked = steps.find((s) => s.state === 'blocked');

  return {
    steps,
    blockingStepId: blocking,
    nextAutomaticAction,
    recovery,
    // One sentence, and only about the state — so a host can announce it once
    // per change without reading the whole timeline aloud on every tick.
    // Never the raw status word: the card already shows it in plain words.
    announcement: blocked
      ? `Blocked at ${blocked.label}. ${detail} ${nextAutomaticAction}`.trim()
      : input.signOff === 'waiting' ? `Finished. ${nextAutomaticAction}` : nextAutomaticAction,
    spend,
  };
}
