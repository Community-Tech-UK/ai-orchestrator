import { capabilityLinks } from './plan-queue-capability-links';
import type { PlanQueueFlowHost } from './plan-queue-host';
import { waitsForJames } from './plan-queue-james-answer';
import { isHeldForJames } from './plan-queue-state';
import type { PlanQueueItem } from './plan-queue.types';

/**
 * Capture the particular park, not just the job id. Preflight and retained-work recovery
 * can both yield. Recheck under the item lock before stopping any session and before
 * requeueing, even if a competing request has already run and parked the job again.
 */
export function guardParkedResume(host: PlanQueueFlowHost, job: PlanQueueItem, caller: string | undefined, fromPhone: boolean): () => boolean {
  const { store } = host;
  const lastMove = () => host.history.lastMoves([job.id]).get(job.id)?.id;
  const move = lastMove();
  const check = (): boolean => {
    const item = host.getItem(job.id);
    if (item.state !== 'parked' || lastMove() !== move) throw new Error('This job is no longer set aside as it was. Check its current state before resuming.');
    if (store.newerAttemptLanded(item)) throw new Error('A newer attempt at this document has already merged.');
    if (store.documentInPlay(item)) throw new Error('Another attempt at this document is in progress.');
    if (item.remote?.launchPending || (item.remote?.returned === false && !item.remote.turnId)) {
      throw new Error('The previous handover needs checking before this job can resume. Both copies have been kept.');
    }
    // The desktop also uses Resume to recover a discarded checkout. A phone tap or session cannot undo a discard.
    if (item.discardedAt != null && (caller !== undefined || fromPhone)) {
      throw new Error('This job was discarded. Restore it before resuming.');
    }
    if (caller !== undefined && caller !== host.getRun(item.runId).parentInstanceId) {
      if (isHeldForJames(item) || item.question) throw new Error('This job needs an answer before it can resume.');
      const resumedAt = host.history.lastResumed([item.id]).get(item.id) ?? 0;
      for (const link of capabilityLinks(store, [item.id]).get(item.id) ?? []) {
        if (!link.open) continue;
        if (waitsForJames(link, resumedAt)) throw new Error('This job needs a decision or information from James before it can resume.');
        if (link.corrective && !link.corrective.done) throw new Error('The work this repair needs must finish and pass its checks first.');
        // A technical repair holds the original check even before its job exists.
        if (link.role === 'origin' && !link.human && link.job?.activity !== 'landed') {
          throw new Error('This job is waiting for a repair to finish. If the repair is set aside, resume it first.');
        }
      }
    }
    return true;
  };
  check();
  return check;
}
