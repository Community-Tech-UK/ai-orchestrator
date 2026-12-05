/**
 * The "Spare time" list as the page gets it: what Harness may take from Linear, in order, and what it has taken. Pure: no
 * Linear read, no database, no clock.
 *
 * Ticket text is other people's text. A row carries a ticket's title and nothing else of it (the queue holds no more, and
 * the held ticket table's title is the only thing taken from it); the brief, the description and the comments are never
 * here. Every sentence is Harness's own.
 */
import type { SpareTimeClaimRow, SpareTimeList, SpareTimeWaitingRow } from '@contracts/schemas/spare-time';
import type { SpareTimeClaim } from './spare-time-claim-store';
import type { SpareQueue } from './spare-time-queue';
import type { SpareAccountStatus } from './spare-usage-service-types';

/** The most landed, and the most handed-back, tickets listed: this is a page, not the record. */
export const SPARE_LIST_FINISHED_SHOWN = 20;

export const NO_ACCOUNT_SWITCHED_ON_NOTE = 'No account has "Use what\'s left before the weekly reset" switched on. Turn it on for an account on the Accounts page.';
export const EVERY_ACCOUNT_BUSY_NOTE = 'Every account that is switched on is already working on a ticket.';
export const NO_SPARE_USAGE_YET_NOTE = 'No account has spare usage to use yet.';

export interface SpareTimeViewInput {
  /** The queue, or `unreadable` when Linear could not be read (the note is Harness's own sentence). */
  queue: SpareQueue | { status: 'unreadable'; note: string };
  /** Every claim, newest first. */
  claims: readonly SpareTimeClaim[];
  accountStatuses: readonly SpareAccountStatus[];
  /** The account's name on the Accounts page, or null when it is gone. */
  accountLabel(provider: string, accountProfileId: string): string | null;
  /** A team's name from James's saved team rules, or null when the team is not saved. */
  teamName(teamId: string): string | null;
  /** The claimed ticket's title as it was frozen, or null when no row is held. */
  ticketTitle(itemId: string): string | null;
  /** Whether Harness gave up on a Linear write for this claim's ticket. */
  linearWriteGaveUp(claimId: string): boolean;
  /** Why the service passed a queued ticket over at its last live look, or null. */
  skipReason(linearId: string, queueReadAt: number | null): string | null;
}

/** Why nothing is starting now, and the earliest time an account is expected to be able to. Only said while a ticket is waiting. */
export function startNote(statuses: readonly SpareAccountStatus[]): { note: string | null; nextStartAt: number | null } {
  const switchedOn = statuses.filter((status) => status.decision.reason !== 'off');
  if (switchedOn.length === 0) return { note: NO_ACCOUNT_SWITCHED_ON_NOTE, nextStartAt: null };
  const held = switchedOn.find((status) => status.held);
  if (held?.held) return { note: held.held.reason, nextStartAt: null };
  const problem = switchedOn.find((status) => status.linearProblem);
  if (problem?.linearProblem) return { note: problem.linearProblem, nextStartAt: null };
  if (switchedOn.some((status) => status.decision.mayStart)) return { note: null, nextStartAt: null };
  if (switchedOn.every((status) => status.runningJobs > 0)) return { note: EVERY_ACCOUNT_BUSY_NOTE, nextStartAt: null };
  const times = switchedOn.flatMap((status) => (status.decision.estimatedStartAt === null ? [] : [status.decision.estimatedStartAt]));
  return { note: NO_SPARE_USAGE_YET_NOTE, nextStartAt: times.length > 0 ? Math.min(...times) : null };
}

export function buildSpareTimeList(input: SpareTimeViewInput): SpareTimeList {
  const { queue } = input;
  const claimedNow = new Set(input.claims.filter((claim) => claim.state === 'running').map((claim) => claim.linearId));
  const readAt = queue.status === 'read' ? queue.readAt : null;

  let position = 0;
  const waiting: SpareTimeWaitingRow[] = queue.status !== 'read' ? [] : queue.rows
    .filter((row) => !claimedNow.has(row.ticket.linearId))
    .map((row): SpareTimeWaitingRow => ({
      linearId: row.ticket.linearId,
      identifier: row.ticket.identifier,
      title: row.ticket.title,
      teamName: input.teamName(row.ticket.team.id),
      priority: row.ticket.priority,
      position: row.verdict.queued ? (position += 1) : null,
      reason: row.verdict.queued ? input.skipReason(row.ticket.linearId, readAt) : row.verdict.reason,
    }));

  const claimRow = (claim: SpareTimeClaim): SpareTimeClaimRow => ({
    claimId: claim.id,
    linearId: claim.linearId,
    identifier: claim.identifier,
    title: input.ticketTitle(claim.itemId) ?? claim.identifier,
    teamName: input.teamName(claim.teamId),
    priority: claim.priority,
    account: { provider: claim.provider, accountProfileId: claim.accountProfileId, label: input.accountLabel(claim.provider, claim.accountProfileId) },
    runId: claim.runId,
    reason: claim.state === 'handed-back' ? claim.reason : null,
    linearWriteFailed: input.linearWriteGaveUp(claim.id),
    claimedAt: claim.claimedAt,
    finishedAt: claim.finishedAt,
  });
  const finished = (state: SpareTimeClaim['state']): SpareTimeClaimRow[] =>
    input.claims.filter((claim) => claim.state === state).slice(0, SPARE_LIST_FINISHED_SHOWN).map(claimRow);

  const queuedWaiting = waiting.some((row) => row.position !== null);
  const start = queuedWaiting ? startNote(input.accountStatuses) : { note: null, nextStartAt: null };
  return {
    status: queue.status === 'read' ? 'read' : queue.status,
    note: queue.status === 'held' ? queue.reason : queue.status === 'unreadable' ? queue.note : null,
    readAt,
    ageMs: queue.status === 'read' ? queue.ageMs : null,
    startNote: start.note,
    nextStartAt: start.nextStartAt,
    teams: queue.status !== 'read' ? [] : queue.teams.map((team) => ({ teamName: team.teamName, ready: team.ready, reasons: team.reasons })),
    waiting,
    running: input.claims.filter((claim) => claim.state === 'running').slice().reverse().map(claimRow),
    landed: finished('landed'),
    handedBack: finished('handed-back'),
  };
}
