/**
 * Logs when each run stops working and when it works again. A run on hold or paused costs a queue pass almost nothing, so
 * the freeze count's live check needs to know when each run was really working (LT-1482).
 *
 * Saving a run logs a pause, a hold or an end as it happens: requests made during a pass are merged, so a pass can miss a
 * pause that was over before it looked. Only a pass logs that a run is working, because the source of the work can hold it
 * too, and a pass asks the source only when a job could start.
 */
import { getLogger } from '../logging/logger';
import type { PlanQueueStore } from './plan-queue-store';
import type { PlanQueueRun } from './plan-queue.types';

const logger = getLogger('PlanQueueRunState');

/** The state last logged for each run. Kept per store, so each start of the app logs every working run again. */
const logged = new WeakMap<PlanQueueStore, Map<string, string>>();

/** `sourceHolds` is what the source of the work told a pass; leave it out when it was not asked. */
export function logRunState(store: PlanQueueStore, run: PlanQueueRun, sourceHolds?: boolean): void {
  let state: string = run.status;
  if (run.status === 'running') {
    if (run.holdReason) state = 'on-hold';
    else if (sourceHolds === undefined) return;
    else if (sourceHolds) state = 'source-on-hold';
  }
  const states = logged.get(store) ?? new Map<string, string>();
  logged.set(store, states);
  if (states.get(run.id) === state) return;
  states.set(run.id, state);
  logger.info('Plan queue run state', { runId: run.id, state });
}
