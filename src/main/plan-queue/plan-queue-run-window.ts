/**
 * The end time of a nightly live-check run. `plan_queue_start` takes a local clock time (`window_ends_at`); the run keeps
 * the moment as `config.scheduledWindow.endsAt`, and the coordinator's pump ends the run once that moment has passed.
 * Jobs the end time cut off are cleared away the same night when their branch holds nothing, because the next night makes
 * a new job for the same file.
 */
import { getLogger } from '../logging/logger';
import type { PlanQueueItem, PlanQueueRun } from './plan-queue.types';
import { isTerminalItemState } from './plan-queue-state';
import { inspectSetAsideWork } from './plan-queue-set-aside';

const logger = getLogger('PlanQueueRunWindow');

/** What Harness writes as the actor when it cancels, and discards, a job for this reason. */
export const WINDOW_END_ACTOR = 'the end time';

/** The next moment after `now` at which the local clock reads `hhmm` (24-hour `HH:MM`). */
export function nextLocalClockTime(now: number, hhmm: string): number {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hhmm);
  if (!match) throw new Error(`Not a 24-hour HH:MM time: ${hhmm}`);
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  const at = new Date(now);
  at.setHours(hours, minutes, 0, 0);
  if (at.getTime() <= now) {
    // Add a calendar day, then set the clock again, so a clock change in between does not move the time.
    at.setDate(at.getDate() + 1);
    at.setHours(hours, minutes, 0, 0);
  }
  return at.getTime();
}

/** True when the run has an end time and it has passed. A run without one never ends this way. */
export function windowHasEnded(run: Pick<PlanQueueRun, 'config'>, now: number): boolean {
  const endsAt = run.config.scheduledWindow?.endsAt;
  return endsAt !== undefined && now >= endsAt;
}

/**
 * The settings a finished run reopens with (a resumed job, a retried or forced merge). A run whose end time has passed
 * loses it: the next pump would otherwise cancel the run again at once, and the resume or merge would never happen.
 */
export function configForReopen(run: Pick<PlanQueueRun, 'config'>, now: number): PlanQueueRun['config'] {
  if (!windowHasEnded(run, now)) return run.config;
  const config = { ...run.config };
  delete config.scheduledWindow;
  return config;
}

/** The ports the end-time step uses; the coordinator supplies them. */
export interface WindowEndHost {
  listActiveRuns(): PlanQueueRun[];
  listItems(runId: string): PlanQueueItem[];
  getItem(id: string): PlanQueueItem;
  getRun(id: string): PlanQueueRun;
  now(): number;
  cancelRun(run: PlanQueueRun, actor: string): Promise<void>;
  discard(id: string, actor: string): Promise<void>;
  lastCheckOfUnfinishedRepair(id: string): boolean;
}

/**
 * A cut-off job is discarded only when nothing is lost: it is still set aside as `cancelled` (a job set aside for another
 * reason during the night is left alone), it was not placed on another computer (Discard drops work kept there), its saved
 * verdict is not a PASS, its branch holds nothing to land, and it is not the last open check of an unfinished repair.
 */
async function discardIfNothingIsLost(host: WindowEndHost, itemId: string): Promise<void> {
  const item = host.getItem(itemId);
  if (item.state !== 'parked' || item.parkReason !== 'cancelled' || item.remote || item.verdict?.verdict === 'PASS') return;
  const { holding } = await inspectSetAsideWork(item, host.getRun(item.runId));
  if (holding !== 'nothing' && holding !== 'nothing-new') return;
  if (host.lastCheckOfUnfinishedRepair(item.id)) return;
  await host.discard(item.id, WINDOW_END_ACTOR);
}

/** For each active run whose end time has passed: cancel it, then clear away the cut-off jobs that hold nothing. */
export async function endRunsPastTheirWindow(host: WindowEndHost): Promise<void> {
  const now = host.now();
  for (const run of host.listActiveRuns()) {
    if (!windowHasEnded(run, now)) continue;
    const open = host.listItems(run.id).filter(item => !isTerminalItemState(item.state)).map(item => item.id);
    try { await host.cancelRun(run, WINDOW_END_ACTOR); }
    catch (error) {
      logger.error('Could not end a run at its end time', error instanceof Error ? error : undefined, { runId: run.id });
      continue;
    }
    for (const id of open) {
      try { await discardIfNothingIsLost(host, id); }
      catch (error) { logger.warn('Could not discard a job the end time cut off', { itemId: id, error: error instanceof Error ? error.message : String(error) }); }
    }
  }
}
