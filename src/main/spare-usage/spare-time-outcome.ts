/**
 * What the end of a spare-time run means for its Linear ticket (spec 2.5, plan step 7).
 *
 * `outcomeOfSpareRun` reads a run and its one item and says whether the run landed, was set aside, was cancelled or is
 * still going. `settleSpareClaims` walks the `running` claims, and for each one that has an outcome it moves the claim to
 * `landed` or `handed-back` and records that event's Linear writes in the outbox, in one transaction (the claim store's
 * `recordLanded` / `recordHandedBack` do both). `handBackClaim` is the same hand-back for the endings the run does not
 * report itself: the ticket's text changed, a person pressed Stop, a usage stop line, a person moved the ticket.
 *
 * This file makes rows only. It calls no Linear tool, and it logs nothing. Every status it names comes from the team's
 * saved rules at the moment of settling, and never the done status: a landed ticket goes to the landed status and a person
 * moves it to Done. A claim a team cannot take writes for (its rules are gone, it is not one of James's own, or a status is
 * the done one) is still settled, with a comment row alone, which the sender drops for a team that is not James's own.
 *
 * An item "paused" by Pause everything is held in `queued` or `awaiting-slot`, which is not an ending: it carries on when
 * resumed, so its claim stays `running`.
 */
import type { PlanQueueLinearStatus, PlanQueueLinearTeam, PlanQueueParkReason } from '@contracts/schemas/plan-queue';
import type { PlanQueueItem, PlanQueueRun } from '../plan-queue/plan-queue.types';
import type { HandBackWrites, SpareTimeClaim, SpareTimeClaimStore } from './spare-time-claim-store';
import { landedComment, safeCommentField, setAsideComment, stoppedFromLinearComment, ticketChangedComment } from './spare-time-comments';

export type SpareRunOutcome =
  | { kind: 'running' }
  | { kind: 'landed'; commit: string; branch: string; summary: string; deferredChecks: string[] }
  | { kind: 'set-aside'; reason: string }
  | { kind: 'cancelled'; reason: string };

/** Why a ticket was handed back by something other than the run's own ending. */
export type HandBackKind = 'changed' | 'stopped-by-you' | 'stop-line' | 'person-moved';

export const SPARE_RUN_VANISHED_REASON = 'Harness could not find the run for this ticket, so it handed the ticket back.';
export const SPARE_RUN_CANCELLED_REASON = 'The run was stopped before it finished, and its work was set aside.';
const NO_SUMMARY = 'The worker did not leave a summary.';
const NOT_RECORDED = 'not recorded';
const DETAIL_MAX_CHARS = 200;
const REASON_MAX_CHARS = 500;

/** Plain words for each way a job is set aside. A new reason in the contract is a compile error here. */
const PARK_REASON_WORDS: Record<PlanQueueParkReason, string> = {
  'round-limit': 'The work used all its rounds without passing its checks.',
  'verifier-unreliable': 'The reviewer stopped twice without giving a verdict.',
  'no-diverse-verifier': 'No second model that is allowed to check this work was available.',
  'worker-error': 'The worker stopped with an error.',
  'triage-failed': 'Harness could not run its readiness check.',
  'worktree-error': 'Harness could not set up or restore a working copy for the job.',
  'merge-conflict': 'The work clashed with changes already on the main branch.',
  'land-blocked': 'Harness could not merge the work into the main branch.',
  'provider-limit': 'The account ran out of usage before the work finished.',
  cancelled: SPARE_RUN_CANCELLED_REASON,
  'no-progress': 'Nothing changed since the last check failed.',
  'restart-loop': 'The work restarted three times without making progress.',
  'stuck-on-same-finding': 'The same finding kept failing the checks.',
  'check-hung': 'The checks kept running out of time.',
  'missing-document': 'The ticket text the job was working from could not be found.',
  'stopped-by-harness': 'Harness stopped the job at a usage limit.',
  'needs-setup': 'Something the job needs is missing on this computer.',
  'needs-james': 'The job needs an answer that only a person can give.',
  'undoes-direct-change': 'The work would undo a change made directly on the main branch.',
};

/**
 * Where a spare run stands. A spare run has one item. Only the item's own state decides: a run or item that is paused is
 * waiting, not finished. `cancelled` is a job parked by a cancel or skipped before it started.
 */
export function outcomeOfSpareRun(run: PlanQueueRun, items: readonly PlanQueueItem[]): SpareRunOutcome {
  const item = items[0];
  if (!item) return run.status === 'cancelled' ? { kind: 'cancelled', reason: SPARE_RUN_CANCELLED_REASON } : { kind: 'running' };
  switch (item.state) {
    case 'landed':
      return {
        kind: 'landed',
        commit: item.landedCommit ?? NOT_RECORDED,
        branch: item.branchName ?? NOT_RECORDED,
        summary: item.workerReport?.summary ?? NO_SUMMARY,
        deferredChecks: item.workerReport?.deferredChecks.map((check) => check.title) ?? [],
      };
    case 'parked':
      return item.parkReason === 'cancelled'
        ? { kind: 'cancelled', reason: SPARE_RUN_CANCELLED_REASON }
        : { kind: 'set-aside', reason: setAsideReason(item, run.workspaceCwd) };
    case 'skipped':
      return { kind: 'cancelled', reason: SPARE_RUN_CANCELLED_REASON };
    default:
      return { kind: 'running' };
  }
}

function setAsideReason(item: PlanQueueItem, projectRoot: string): string {
  const words = item.parkReason ? PARK_REASON_WORDS[item.parkReason] : 'The job was set aside.';
  const detail = item.detail ? safeCommentField(item.detail, DETAIL_MAX_CHARS, projectRoot) : '';
  return detail ? `${words} ${detail}` : words;
}

export interface SpareHandBackDependencies {
  claims: Pick<SpareTimeClaimStore, 'get' | 'recordLanded' | 'recordHandedBack'>;
  /** The run, or null or undefined when it is gone. Only its folder is read here, to keep paths out of comments. */
  getRun(runId: string): PlanQueueRun | null | undefined;
  /** The team's saved rules as they are now. */
  getTeam(teamId: string): PlanQueueLinearTeam | undefined;
  now(): number;
}

export interface SpareSettleDependencies extends SpareHandBackDependencies {
  claims: Pick<SpareTimeClaimStore, 'get' | 'running' | 'recordLanded' | 'recordHandedBack'>;
  getItem(itemId: string): PlanQueueItem | null | undefined;
}

export interface SettledSpareClaim {
  claimId: string;
  state: 'landed' | 'handed-back';
}

/** Settles every running claim whose run has ended. Safe to call as often as wanted: a settled claim is never settled again. */
export function settleSpareClaims(deps: SpareSettleDependencies): SettledSpareClaim[] {
  const settled: SettledSpareClaim[] = [];
  for (const claim of deps.claims.running()) {
    const state = settleClaim(deps, claim);
    if (state) settled.push({ claimId: claim.id, state });
  }
  return settled;
}

function settleClaim(deps: SpareSettleDependencies, claim: SpareTimeClaim): SettledSpareClaim['state'] | null {
  const run = deps.getRun(claim.runId);
  const item = run ? deps.getItem(claim.itemId) : null;
  if (!run || !item) return handBack(deps, claim, 'set-aside', SPARE_RUN_VANISHED_REASON, '') ? 'handed-back' : null;
  const outcome = outcomeOfSpareRun(run, [item]);
  switch (outcome.kind) {
    case 'running':
      return null;
    case 'landed':
      return land(deps, claim, run.workspaceCwd, outcome) ? 'landed' : null;
    case 'set-aside':
    case 'cancelled':
      return handBack(deps, claim, 'set-aside', outcome.reason, run.workspaceCwd) ? 'handed-back' : null;
  }
}

/**
 * Hands a running claim's ticket back for an ending the run did not report. `changed` posts the fixed "changed" comment,
 * `stopped-by-you` and `stop-line` post `reasonText` as the reason, and `person-moved` only comments, never moves, because
 * a person has already moved the ticket. Returns false when the claim is not running (already settled or unknown).
 *
 * Call it before stopping the run: a run's own cancel parks its item, and a settle pass that sees that first hands the
 * ticket back with the generic stopped reason instead.
 */
export function handBackClaim(deps: SpareHandBackDependencies, claimId: string, kind: HandBackKind, reasonText: string): boolean {
  const claim = deps.claims.get(claimId);
  if (claim?.state !== 'running') return false;
  const root = deps.getRun(claim.runId)?.workspaceCwd ?? '';
  return handBack(deps, claim, kind, safeCommentField(reasonText, REASON_MAX_CHARS, root), root);
}

function handBack(
  deps: SpareHandBackDependencies, claim: SpareTimeClaim, kind: HandBackKind | 'set-aside', reason: string, projectRoot: string,
): boolean {
  const writes = handBackWrites(deps.getTeam(claim.teamId), kind, reason, projectRoot);
  return deps.claims.recordHandedBack(claim.id, reason, writes, deps.now());
}

function handBackWrites(
  team: PlanQueueLinearTeam | undefined, kind: HandBackKind | 'set-aside', reason: string, projectRoot: string,
): HandBackWrites {
  const build = (ref: string, notMoved: boolean): string => {
    if (kind === 'changed') return ticketChangedComment({ ref, notMoved });
    if (kind === 'person-moved') return stoppedFromLinearComment({ ref, notMoved });
    return setAsideComment({ ref, notMoved, projectRoot, reason });
  };
  const statusId = kind === 'person-moved' ? undefined : usableStatusId(team, team?.handBackStatus);
  return statusId === undefined
    ? { comment: (ref) => build(ref, false) }
    : { handBackStatusId: statusId, comment: (ref) => build(ref, false), fallbackComment: (ref) => build(ref, true) };
}

function land(
  deps: SpareSettleDependencies, claim: SpareTimeClaim, projectRoot: string, outcome: Extract<SpareRunOutcome, { kind: 'landed' }>,
): boolean {
  const build = (ref: string, notMoved: boolean): string => landedComment({
    ref, notMoved, projectRoot, summary: outcome.summary, commit: outcome.commit, branch: outcome.branch, deferredChecks: outcome.deferredChecks,
  });
  const team = deps.getTeam(claim.teamId);
  const landedStatusId = usableStatusId(team, team?.landedStatus);
  if (landedStatusId !== undefined) {
    return deps.claims.recordLanded(claim.id, {
      landedStatusId, comment: (ref) => build(ref, false), fallbackComment: (ref) => build(ref, true),
    }, deps.now());
  }
  // The team cannot take a move: say what landed in a comment alone, and say so in the reason.
  return deps.claims.recordHandedBack(
    claim.id, 'The work landed, but this team cannot be written to, so the ticket was not moved.', { comment: (ref) => build(ref, false) }, deps.now(),
  );
}

/** A status Harness may move a ticket to: one of James's own teams' started, landed or hand-back statuses, never the done one. */
function usableStatusId(team: PlanQueueLinearTeam | undefined, status: PlanQueueLinearStatus | undefined): string | undefined {
  if (team?.ownership !== 'own' || !status) return undefined;
  if (status.kind === 'completed' || status.id === team.doneStatus?.id) return undefined;
  return status.id;
}
