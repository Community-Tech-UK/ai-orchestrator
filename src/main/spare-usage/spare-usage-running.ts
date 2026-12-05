/**
 * What the spare-usage service does about a claim whose run is going: hand its ticket back and stop the run, and look at
 * the ticket in Linear to see whether it still says what the run was started with.
 *
 * - `handBackAndStop` records the hand-back first (the claim, and the ticket's Linear writes, in one transaction) and
 *   then stops the run. The order matters: a stopped run parks its job, and a settle pass that saw that first would hand
 *   the ticket back with the generic "stopped" reason instead of the real one. Nothing can run between the two calls.
 * - `checkRunningTickets` reads each running claim's ticket and stops the run for an edit (the text, team or project
 *   differs from the frozen text, or the ticket is gone) or for a person moving the ticket out of the status Harness put
 *   it in. The Plan Queue's own check only runs before a session is told, so a long turn can pass with an edit unseen;
 *   this is what catches it. It reads each ticket at most once in `RUNNING_TICKET_RECHECK_MS`, however often passes run,
 *   and a read that fails just leaves the ticket for the next pass.
 *
 * Nothing here moves a ticket or writes to Linear: it records outbox rows only, and a person's move is answered with a
 * comment, never a move. No ticket text reaches a log line or a reason.
 */
import { getLogger } from '../logging/logger';
import type { SpareTimeClaim, SpareTimeClaimStore } from './spare-time-claim-store';
import { handBackClaim, type HandBackKind, type SpareSettleDependencies } from './spare-time-outcome';
import type { SpareUsageDependencies } from './spare-usage-service-types';

const logger = getLogger('SpareUsageRunning');

/** A running ticket is read again at most this often. A little under the five-minute pass, so each timer pass reads it. */
export const RUNNING_TICKET_RECHECK_MS = 4 * 60 * 1000;

export const TICKET_CHANGED_REASON = 'The ticket changed while Harness was working on it.';
export const TICKET_MOVED_REASON = 'Someone moved the ticket while Harness was working on it.';

export function claimDependencies(deps: SpareUsageDependencies, claims: SpareTimeClaimStore): SpareSettleDependencies {
  return {
    claims,
    getRun: (runId) => deps.planQueue.getRun(runId),
    getItem: (itemId) => deps.planQueue.getItem(itemId),
    getTeam: (teamId) => deps.settings.teams().find((team) => team.teamId === teamId),
    now: () => deps.now(),
  };
}

/** True when this call handed the claim back (and asked for the run to stop); false when it was no longer running. */
export async function handBackAndStop(
  deps: SpareUsageDependencies, claims: SpareTimeClaimStore, claimId: string, kind: HandBackKind, reason: string,
): Promise<boolean> {
  const claim = claims.get(claimId);
  if (!claim || !handBackClaim(claimDependencies(deps, claims), claimId, kind, reason)) return false;
  try {
    await deps.planQueue.stopRun(claim.runId, reason);
  } catch (error) {
    // The ticket is already handed back. A run that would not stop is the Plan Queue's to show, by its own state.
    logger.warn('A spare time run could not be stopped after its ticket was handed back', { runId: claim.runId, errorName: error instanceof Error ? error.name : 'unknown' });
  }
  return true;
}

/**
 * Whether the ticket's start move has not been made: still waiting in the outbox, or given up on after it kept failing.
 * Either way the ticket is legitimately still in its old status, so that is not a person moving it.
 */
function startMoveNotMade(deps: SpareUsageDependencies, claim: SpareTimeClaim): boolean {
  const isStartMove = (write: { claimId: string; op: 'move' | 'comment' }): boolean => write.claimId === claim.id && write.op === 'move';
  return deps.outbox.openWrites(claim.linearId).some(isStartMove) || deps.outbox.gaveUpWrites(claim.linearId).some(isStartMove);
}

/** Returns true when it handed at least one claim back. */
export async function checkRunningTickets(
  deps: SpareUsageDependencies, claims: SpareTimeClaimStore, lastChecked: Map<string, number>,
): Promise<boolean> {
  let handedBack = false;
  const running = claims.running();
  for (const gone of Array.from(lastChecked.keys())) if (!running.some((claim) => claim.id === gone)) lastChecked.delete(gone);
  for (const claim of running) {
    const last = lastChecked.get(claim.id);
    if (last !== undefined && deps.now() - last < RUNNING_TICKET_RECHECK_MS) continue;
    let read;
    try {
      read = await deps.linear.readTicket(claim.identifier);
    } catch (error) {
      deps.linear.noteReadFailure();
      logger.warn('A running spare time ticket could not be read in Linear', { errorName: error instanceof Error ? error.name : 'unknown' });
      continue;
    }
    lastChecked.set(claim.id, deps.now());
    const verdict = judge(deps, claim, read);
    if (verdict && await handBackAndStop(deps, claims, claim.id, verdict.kind, verdict.reason)) handedBack = true;
  }
  return handedBack;
}

function judge(
  deps: SpareUsageDependencies, claim: SpareTimeClaim, read: Awaited<ReturnType<SpareUsageDependencies['linear']['readTicket']>>,
): { kind: HandBackKind; reason: string } | null {
  const changed = { kind: 'changed', reason: TICKET_CHANGED_REASON } as const;
  if (read.kind === 'gone') return changed;
  const record = deps.planQueue.ticketRecord(claim.itemId);
  // Without the frozen text there is nothing to compare with; the Plan Queue's own check still guards every session.
  if (!record) return null;
  const live = read.ticket;
  if (live.hash !== record.approvedHash || live.teamId !== record.teamId || live.projectId !== record.projectId) return changed;
  // A person moved the ticket out of the status Harness put it in. Linear sent no status at all: nothing to conclude.
  if (live.statusId !== null && live.statusId !== claim.lastSetStatusId && !startMoveNotMade(deps, claim)) {
    return { kind: 'person-moved', reason: TICKET_MOVED_REASON };
  }
  return null;
}
