/**
 * The "Since you last looked" summary, built in main from records Harness already keeps, so every screen that shows it
 * agrees. No model is called.
 */

import type { SinceLastLookedFinishedJob, SinceLastLookedSummary } from '../../shared/types/since-last-looked.types';
import { buildAwayRecap } from '../orchestration/away-recap';
import type { LoopStore } from '../orchestration/loop-store';
import { getLoopStoreService } from '../orchestration/loop-store-service';
import { getPlanQueueStoreIfInitialized } from '../plan-queue/plan-queue-bootstrap';
import type { PlanQueueHistoryStore } from '../plan-queue/plan-queue-history-store';
import { itemToDto } from '../plan-queue/plan-queue-messages';
import { stepLabelFor } from '../plan-queue/plan-queue-sections';
import type { PlanQueueStore } from '../plan-queue/plan-queue-store';
import { getSinceLastLookedStore } from './index';
import type { SinceLastLookedStore } from './since-last-looked-store';

const FINISHED_JOBS_SHOWN = 30;
/** The newest loop runs of all chats; only those that ended since the last look are listed. */
const LOOP_RUNS_READ = 200;

export interface SinceLastLookedSummaryDeps {
  looked: Pick<SinceLastLookedStore, 'lookedAt' | 'linesSince'>;
  history: Pick<PlanQueueHistoryStore, 'movedSince' | 'countMovedSince'>;
  queue: Pick<PlanQueueStore, 'getItem' | 'getRun' | 'listItems'>;
  loops: Pick<LoopStore, 'listRuns'>;
}

export function buildSinceLastLooked(deps: SinceLastLookedSummaryDeps, now: number): SinceLastLookedSummary {
  const since = deps.looked.lookedAt(now);
  const jobs = deps.history.movedSince('landed', since, FINISHED_JOBS_SHOWN)
    .flatMap(({ itemId, at }): SinceLastLookedFinishedJob[] => {
      const row = deps.queue.getItem(itemId);
      const run = row && deps.queue.getRun(row.runId);
      if (!row || !run) return [];
      const step = stepLabelFor(deps.queue.listItems(row.runId), row);
      return [{ at, workspaceCwd: run.workspaceCwd, item: itemToDto(row, undefined, 0, step) }];
    });
  return {
    since,
    now,
    finished: { total: deps.history.countMovedSince('landed', since), jobs },
    lines: deps.looked.linesSince(since),
    loops: buildAwayRecap({ runs: deps.loops.listRuns(LOOP_RUNS_READ), awaySince: since, now })?.cards ?? [],
  };
}

/**
 * The summary from the running app's stores. Throws while the Plan Queue or the loop database has not started: with no
 * records to read, an empty summary would say that nothing finished.
 */
export function getSinceLastLookedSummary(now = Date.now()): SinceLastLookedSummary {
  const queue = getPlanQueueStoreIfInitialized();
  // Asked only once the queue is up: getting this store opens the loop database, which throws if it cannot.
  const looked = queue && getSinceLastLookedStore();
  if (!queue || !looked) throw new Error('The Plan Queue has not started, so there are no records to read.');
  return buildSinceLastLooked({ looked, queue, history: queue.history, loops: getLoopStoreService().store }, now);
}
