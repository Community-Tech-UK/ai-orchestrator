/**
 * The end time of a nightly live-check run. `plan_queue_start` takes a clock time (`window_ends_at`); the run keeps
 * the moment as `config.scheduledWindow.endsAt`, and the coordinator's pump ends the run once that moment has passed.
 * Jobs the end time cut off are cleared away the same night when their branch holds nothing, because the next night makes
 * a new job for the same file.
 */
import { dateInZone, zoneOffsetMs } from '../../shared/automations/automation-end-date';
import { getLogger } from '../logging/logger';
import type { PlanQueueItem, PlanQueueRun } from './plan-queue.types';
import { isTerminalItemState, WINDOW_END_ACTOR } from './plan-queue-state';
import { inspectSetAsideWork } from './plan-queue-set-aside';

const logger = getLogger('PlanQueueRunWindow');

const SECOND_MS = 1000;
const DAY_MS = 24 * 60 * 60 * SECOND_MS;

function parseClockTime(hhmm: string): { hours: number; minutes: number } {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hhmm);
  if (!match) throw new Error(`Not a 24-hour HH:MM time: ${hhmm}`);
  return { hours: Number(match[1]), minutes: Number(match[2]) };
}

/** The next moment after `now` at which the local clock reads `hhmm` (24-hour `HH:MM`). */
export function nextLocalClockTime(now: number, hhmm: string): number {
  const { hours, minutes } = parseClockTime(hhmm);
  const at = new Date(now);
  at.setHours(hours, minutes, 0, 0);
  if (at.getTime() <= now) {
    // Add a calendar day, then set the clock again, so a clock change in between does not move the time.
    at.setDate(at.getDate() + 1);
    at.setHours(hours, minutes, 0, 0);
  }
  return at.getTime();
}

/**
 * The moments a clock in `timeZone` reads a wall time (given as if it were UTC), earliest first: one, or two when the
 * clocks go back over it. When they go forward over it no clock reads it, and the first moment after the gap stands in.
 */
function momentsReading(wallClockAsUtc: number, timeZone: string): number[] {
  // The offsets a day either side are the two sides of any clock change near that time.
  const before = zoneOffsetMs(wallClockAsUtc - DAY_MS, timeZone);
  const after = zoneOffsetMs(wallClockAsUtc + DAY_MS, timeZone);
  const moments = [...new Set([before, after])]
    .map(offset => wallClockAsUtc - offset)
    .filter(at => at + zoneOffsetMs(at, timeZone) === wallClockAsUtc)
    .sort((a, b) => a - b);
  if (moments.length > 0) return moments;
  // Find the moment the clocks jump: the old offset still holds at `low`, the new one already holds at `high`. Zone
  // rules change on a whole second, not always on a whole minute, so narrow it to the second.
  let low = wallClockAsUtc - after;
  let high = wallClockAsUtc - before;
  while (high - low > SECOND_MS) {
    const middle = low + Math.floor((high - low) / (2 * SECOND_MS)) * SECOND_MS;
    if (zoneOffsetMs(middle, timeZone) === before) low = middle; else high = middle;
  }
  return [high];
}

/** The first moment after `now` at which a clock in `timeZone` reads `hhmm`. An unknown zone throws a RangeError. */
export function nextClockTimeInZone(now: number, hhmm: string, timeZone: string): number {
  const { hours, minutes } = parseClockTime(hhmm);
  const [year, month, today] = dateInZone(now, timeZone).split('-').map(Number);
  // Yesterday too: clocks that go back over midnight read yesterday's date again, and then today's first readings are past.
  const moments = [today - 1, today, today + 1]
    .flatMap(day => momentsReading(Date.UTC(year, month - 1, day, hours, minutes), timeZone));
  return Math.min(...moments.filter(at => at > now));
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
  /** The last open check of an unfinished repair, or a job Harness is following for James. */
  stillWanted(id: string): boolean;
}

/**
 * A cut-off job is discarded only when nothing is lost: it is still set aside as `cancelled` (a job set aside for another
 * reason during the night is left alone), it was not placed on another computer (Discard drops work kept there), its saved
 * verdict is not a PASS, its branch holds nothing to land, and nothing still wants it.
 */
async function discardIfNothingIsLost(host: WindowEndHost, itemId: string): Promise<void> {
  const item = host.getItem(itemId);
  if (item.state !== 'parked' || item.parkReason !== 'cancelled' || item.remote || item.verdict?.verdict === 'PASS') return;
  const { holding } = await inspectSetAsideWork(item, host.getRun(item.runId));
  if (holding !== 'nothing' && holding !== 'nothing-new') return;
  if (host.stillWanted(item.id)) return;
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
