/**
 * Resume checks a job's branch out again and brings the base branch into it before its worker starts.
 *
 * Without the merge, a job set aside for weeks restarted on the files as they stood when its branch was cut, and the
 * base branch only arrived later, at the check. On 3 Dec 2026 a worker resumed on a branch cut on 30 Oct stopped with a
 * setup gap because it could not bring its own branch up to date, in place of doing the work.
 */
import { unresolvedMergeFiles } from './plan-queue-git';
import { syncItemWithBase } from './plan-queue-landing';
import type { PlanQueueFlowHost } from './plan-queue-host';
import type { PlanQueueWorktreeService } from './plan-queue-worktree';
import type { PlanQueueItem, PlanQueueRun } from './plan-queue.types';

/** A merge that fails without a conflict throws, so the job is set aside with the reason and no worker starts on old files. */
export async function reattachOnCurrentBase(
  worktrees: Pick<PlanQueueWorktreeService, 'reattach' | 'checkpoint'>,
  item: PlanQueueItem,
  run: Pick<PlanQueueRun, 'workspaceCwd' | 'config'>,
): Promise<PlanQueueItem> {
  const reattached = await worktrees.reattach(item, run.workspaceCwd);
  const baseBranch = run.config.baseBranch;
  // A turn still on another computer is copied back onto the commit it started from, which a merge here would move.
  if (!baseBranch || !reattached.worktreePath || reattached.remote?.turnId) return reattached;
  // A merge the worker has not finished resolving stays exactly as it is; the resume prompt sends it the conflict again.
  if ((await unresolvedMergeFiles(reattached.worktreePath))?.length) return reattached;
  const saved = await worktrees.checkpoint(reattached, 'before resume');
  const sync = await syncItemWithBase(saved, baseBranch, run.workspaceCwd);
  // A conflict stays in the folder for the worker, as at the check; the resume prompt carries the conflict prompt.
  return sync.status === 'merged' ? worktrees.checkpoint(saved, `merge ${baseBranch}`) : saved;
}

/**
 * Who a Resume is credited to in the job's history line. The actor is the string the control check returns
 * (`authorizePlanQueueControl`): "James" for the page, "the Set aside agent
 * (session ...)" for the agent, "session ..." for any other session, and "Harness" for Harness's own retries.
 */
export type PlanQueueResumedBy = 'Harness' | 'the Set aside agent' | 'you' | 'another session';

export function resumedByLabel(actor: string): PlanQueueResumedBy {
  if (actor === 'James') return 'you';
  if (actor.startsWith('the Set aside agent')) return 'the Set aside agent';
  if (actor.startsWith('Harness')) return 'Harness';
  return 'another session';
}

/**
 * Puts a resumed job back in the queue, crediting who resumed it in the history line of that move. The credit is not
 * left as the job's note: the queue writes its current wait there (a work folder, a computer) only over an empty note,
 * and a later pause keeps any other note and hands it to the worker as an instruction. Both go in one write: a second
 * one that failed would leave the job queued in a run that is never reopened.
 */
export function requeueResumed(
  host: Pick<PlanQueueFlowHost, 'transition'>,
  item: PlanQueueItem,
  by: string,
  patch: Partial<PlanQueueItem>,
): PlanQueueItem {
  const actor = by.startsWith('session ') || by.startsWith('the Set aside agent (session ') ? by : resumedByLabel(by);
  return host.transition(item, 'queued', { ...patch, detail: null }, `Resumed by ${actor}.`);
}
