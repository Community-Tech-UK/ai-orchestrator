/**
 * The two history rows that give a nightly job one result line: the file's counts when its worker first started, and what
 * the file gained by the end of the job. A live-check file is in no commit, so its earlier text cannot be read from git;
 * both counts come from the root checkout's copy, which is where the worker writes its marks.
 */
import { readFile } from 'node:fs/promises';
import { getLogger } from '../logging/logger';
import { countMarks } from './plan-queue-livetest-notes';
import { describeLivetestChange } from './plan-queue-nightly-selection';
import type { PlanQueueHistoryStore } from './plan-queue-history-store';
import type { PlanQueueItem } from './plan-queue.types';

const logger = getLogger('PlanQueueNightlyEvents');

/** The reason of the row that holds one file's result line. */
export const NIGHTLY_FILE_RESULT = 'nightly-file-result';
/** The reason of the row that holds one file's counts when its job's worker first started. */
export const NIGHTLY_FILE_START = 'nightly-file-start';
const EVENTS_READ = 1000;

type Counts = ReturnType<typeof countMarks>;

const startRow = (history: Pick<PlanQueueHistoryStore, 'listEvents'>, itemId: string) =>
  history.listEvents(itemId, EVENTS_READ).find(event => event.reason === NIGHTLY_FILE_START);

function record(history: Pick<PlanQueueHistoryStore, 'recordEvent'>, item: PlanQueueItem, reason: string, detailHead: string): void {
  history.recordEvent({ itemId: item.id, runId: item.runId, fromState: item.state, toState: item.state, reason, detailHead, round: item.round, tokens: 0 });
}

/** Records the file's counts when the job's worker first starts, once. Only for a job in a run that has an end time. */
export async function recordNightlyStart(history: Pick<PlanQueueHistoryStore, 'listEvents' | 'recordEvent'>, item: PlanQueueItem): Promise<void> {
  if (startRow(history, item.id)) return;
  try { record(history, item, NIGHTLY_FILE_START, JSON.stringify(countMarks(await readFile(item.sourceRef, 'utf8')))); }
  catch (error) { logger.warn('Could not count the marks in a live-check file at the start of its job', { itemId: item.id, error: error instanceof Error ? error.message : String(error) }); }
}

/**
 * Records what the file gained since the job's worker started, once. A job with no start row, or one that already has its
 * line, gets none. Called where no worker round follows a review: a PASS, and any park except a usage limit or a stop
 * Harness made, which say nothing about the file.
 */
export async function recordNightlyResult(history: Pick<PlanQueueHistoryStore, 'listEvents' | 'recordEvent'>, item: PlanQueueItem): Promise<void> {
  const detail = startRow(history, item.id)?.detailHead;
  if (!detail || history.listEvents(item.id, EVENTS_READ).some(event => event.reason === NIGHTLY_FILE_RESULT)) return;
  try {
    const before = JSON.parse(detail) as Counts;
    record(history, item, NIGHTLY_FILE_RESULT, describeLivetestChange(before, countMarks(await readFile(item.sourceRef, 'utf8'))));
  } catch (error) { logger.warn('Could not count the marks in a live-check file at the end of its job', { itemId: item.id, error: error instanceof Error ? error.message : String(error) }); }
}
