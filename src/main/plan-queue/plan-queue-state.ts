/**
 * Plan Queue item state machine — pure functions, no I/O.
 *
 * Every item ends in exactly one of `landed`, `parked` or `skipped`. Any
 * non-terminal state may park, so a failure anywhere still reaches a terminal
 * state whose teardown checkpoints the work first.
 */
import type { PlanQueueItemState } from '@contracts/schemas/plan-queue';
import { SPARE_TIME_ACTOR } from '../../shared/utils/spare-time-run';
import type { PlanQueueItem, PlanQueueRun } from './plan-queue.types';

/** The actor when Harness controls a run for a reason of its own. */
export const HARNESS_ACTOR = 'Harness';
/** What Harness writes as the actor when it cancels, and discards, a job because its run's end time passed. */
export const WINDOW_END_ACTOR = 'the end time';
const HARNESS_ACTORS: ReadonlySet<string> = new Set([HARNESS_ACTOR, SPARE_TIME_ACTOR, WINDOW_END_ACTOR]);
export const isHarnessActor = (actor: string): boolean => HARNESS_ACTORS.has(actor);

/** What each job of a cancelled run records. */
export const runCancelledDetail = (actor: string): string => `Run cancelled by ${actor}.`;
const HARNESS_CANCELS = [...HARNESS_ACTORS].map(runCancelledDetail);
/** Whether a job's move to Set aside was Harness cancelling its run. The run itself can't say: resuming one of its jobs starts it afresh. */
const isHarnessCancel = (moveDetail: string | null | undefined): boolean => HARNESS_CANCELS.some(text => moveDetail?.startsWith(text));

/** The start of the actor's name for the session James starts from the Set aside tab. */
export const SET_ASIDE_AGENT_ACTOR = 'the Set aside agent';
const byPerson = (actor: string): boolean => !isHarnessActor(actor) && !actor.startsWith(SET_ASIDE_AGENT_ACTOR);
/** What James choosing "leave it for now" in answer to a job's question records. */
export const LEFT_FOR_NOW = 'James chose to leave this document for now.';
/** What his answer "Stop work on this ticket" records on a ticket that had not started. */
export const TICKET_STOPPED_UNSTARTED = 'James chose to stop work on this ticket.';
/** The history line of a person stopping a job in a way its own move does not show: see `noteStop`. */
export const STOP_NOTED = 'stopped-by-person';
const SKIPPED_BY = 'Skipped by ';
export const skippedDetail = (actor: string): string => `${SKIPPED_BY}${actor}.`;

/** When a person stopped, skipped or discarded this job and has not resumed it since. Null when nobody did, or Harness or the Set aside agent did. */
export function personEndedAt(item: Pick<PlanQueueItem, 'state' | 'parkReason' | 'discardedAt' | 'discardedBy'>, lastMove: { at: number; detailHead: string | null; reason: string | null } | null | undefined): number | null {
  if (item.state === 'parked' && item.discardedAt) return byPerson(item.discardedBy ?? '') ? item.discardedAt : null;
  const detail = lastMove?.detailHead ?? '';
  const ended = item.state === 'parked' ? lastMove?.reason === STOP_NOTED || (item.parkReason === 'cancelled' && !isHarnessCancel(detail))
    : item.state === 'skipped' && (detail === LEFT_FOR_NOW || detail === TICKET_STOPPED_UNSTARTED || (detail.startsWith(SKIPPED_BY) && byPerson(detail.slice(SKIPPED_BY.length).replace(/\.$/, ''))));
  return ended ? lastMove?.at ?? 0 : null;
}

/** A repair of something other jobs lack, or a run that builds what such a repair needs first. */
const isRepairRun = ({ config }: Pick<PlanQueueRun, 'config'>): boolean =>
  config.capabilityRepairId !== undefined || config.correctsRepairId !== undefined;
/** Sorts repairs first: other jobs wait for them, so they get the next check, worker and folder. */
export const repairsFirst = (a: Pick<PlanQueueRun, 'config'>, b: Pick<PlanQueueRun, 'config'>): number =>
  Number(isRepairRun(b)) - Number(isRepairRun(a));

/** A person cancelled the run. Harness's own cancels, such as at a nightly run's end time, decide nothing about its jobs. */
export const personCancelledRun = (run: Pick<PlanQueueRun, 'status' | 'config'> | null | undefined): boolean =>
  run?.status === 'cancelled' && run.config.cancelledByHarness !== true;

const TERMINAL_STATES: ReadonlySet<PlanQueueItemState> = new Set<PlanQueueItemState>([
  'landed',
  'parked',
  'skipped',
]);

const TRANSITIONS: Readonly<Record<PlanQueueItemState, readonly PlanQueueItemState[]>> = {
  discovered: ['queued', 'needs-answer', 'skipped'],
  'needs-answer': ['discovered', 'queued', 'skipped'],
  queued: ['preparing', 'skipped'],
  preparing: ['working', 'queued'],
  working: ['awaiting-slot', 'queued'],
  fixing: ['awaiting-slot', 'queued'],
  'awaiting-slot': ['verifying', 'fixing'],
  verifying: ['landing', 'fixing', 'awaiting-slot'],
  landing: ['landed', 'fixing', 'awaiting-slot'],
  landed: [],
  // Resume and "Land anyway" are operator actions on a parked branch. A verified
  // capability repair sends an untouched parked item back to readiness checks.
  parked: ['discovered', 'queued', 'landing'],
  skipped: [],
};

export function isTerminalItemState(state: PlanQueueItemState): boolean {
  return TERMINAL_STATES.has(state);
}

/** States in which the item owns a worktree directory on disk. */
export function itemHoldsWorktree(state: PlanQueueItemState): boolean {
  return (
    state === 'preparing'
    || state === 'working'
    || state === 'fixing'
    || state === 'awaiting-slot'
    || state === 'verifying'
    || state === 'landing'
  );
}

/** A landing that is waiting for the root checkout's uncommitted code to clear; it holds no lock and runs nothing. */
export function isLandingWait(item: Pick<PlanQueueItem, 'state' | 'landingWaitPaths'>): boolean {
  return item.state === 'landing' && (item.landingWaitPaths?.length ?? 0) > 0;
}

/** The start of the note on a job held because its plan changed here while it ran on another computer; the computer's name follows. */
export const PLAN_CHANGED_HOLD_PREFIX = 'the plan changed here while the job was on ';

/**
 * A job held for James to choose (its plan changed here while it was away), which Pause and Resume do not start again.
 * Only his Resume, which clears the hold, lets it go on. A usage wait or a pause also sets `heldAt`, and those do start again.
 */
export function isHeldForJames(item: Pick<PlanQueueItem, 'heldAt' | 'detail'>): boolean {
  return item.heldAt != null && !!item.detail?.startsWith(PLAN_CHANGED_HOLD_PREFIX);
}

/**
 * Counts toward a run's worker slots. A waiting landing still keeps its folder (it counts toward the app-wide
 * limit through `itemHoldsWorktree`) but frees its slot for the next document.
 */
export function itemHoldsWorkerSlot(item: Pick<PlanQueueItem, 'state' | 'landingWaitPaths'>): boolean {
  return itemHoldsWorktree(item.state) && !isLandingWait(item);
}

export function canTransitionItem(from: PlanQueueItemState, to: PlanQueueItemState): boolean {
  if (to === 'parked') {
    return !TERMINAL_STATES.has(from);
  }
  return TRANSITIONS[from].includes(to);
}

export function assertItemTransition(from: PlanQueueItemState, to: PlanQueueItemState): void {
  if (!canTransitionItem(from, to)) {
    throw new Error(`Illegal plan queue item transition: ${from} -> ${to}`);
  }
}

/** A fresh item row; `patch` sets the starting state (and question, if any). */
export function newPlanQueueItem(
  id: string,
  runId: string,
  sourceRef: string,
  createdAt: number,
  patch: Partial<PlanQueueItem> = {},
): PlanQueueItem {
  return {
    id,
    runId,
    sourceRef,
    sourceKind: 'markdown',
    sortKey: '',
    state: 'discovered',
    heldAt: null,
    pendingInstruction: null,
    round: 0,
    erroredRounds: 0,
    landingRefusals: 0,
    baseConflicts: 0,
    branchName: null,
    worktreePath: null,
    baseCommit: null,
    checkpointCommit: null,
    verifiedMainCommit: null,
    landedCommit: null,
    workerInstanceId: null,
    verifierInstanceId: null,
    question: null,
    answer: null,
    parkReason: null,
    detail: null,
    verdict: null,
    createdAt,
    updatedAt: createdAt,
    ...patch,
  };
}
