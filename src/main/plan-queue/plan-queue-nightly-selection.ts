/**
 * Which live-check files the nightly run leaves out, and the one result line it keeps per file.
 *
 * A file is left out when nothing in it could be run: every open check waits for James or for an open defect, the job
 * that last worked on it stopped for setup or for James less than a week ago, or that job found nothing new to run.
 * Files that finished drop out of discovery by themselves; a file cut off by the end time is not left out, so it goes
 * first the next night.
 */
import { getLogger } from '../logging/logger';
import { countMarks, markLines, uncheckedChecks } from './plan-queue-livetest-notes';

const logger = getLogger('PlanQueueNightlySelection');

const DAY_MS = 24 * 60 * 60 * 1000;
/** Rules 2 and 3: how long a file that stopped, or found nothing to run, is left alone. */
export const NIGHTLY_RETRY_DAYS = 7;
/** A defect with no row in the register's root copy counts as open for this long from its `Failed` date. */
export const UNFILED_DEFECT_OPEN_DAYS = 14;
/** The result line of a job that found nothing new to run. */
export const NOTHING_NEW_RESULT = 'passed 0; failed 0; needs you 0';
const FIRST_NAMES_SHOWN = 5;

const OPEN_STATUS = /^\*\*(OPEN|REPRODUCED|REOPENED|NOT FIXED)/;

const cellsOf = (line: string): string[] => line.trim().replace(/^\|/, '').split('|').map(cell => cell.trim());

/**
 * True while the register says the defect is unfinished. Rows are the lines of its tables whose first cell is the id, or a
 * comma-separated list that includes it; a row is open when one of its cells begins `**OPEN`, `**REPRODUCED`, `**REOPENED`
 * or `**NOT FIXED`. An id may have several rows (an old table and the current one): any open row makes it open. With no
 * row at all the defect is open for 14 days from `failedDate`, and closed after that, so a filing that never landed cannot
 * hold a check for ever; with no `failedDate` there is nothing to count from, so it is open.
 */
export function defectIsOpen(registerText: string, ltId: string, failedDate?: string, now: number = Date.now()): boolean {
  const wanted = ltId.trim().toUpperCase();
  let found = false;
  for (const line of registerText.split(/\r?\n/)) {
    if (!line.trimStart().startsWith('|')) continue;
    const cells = cellsOf(line);
    if (!cells[0].split(',').some(id => id.trim().toUpperCase() === wanted)) continue;
    found = true;
    if (cells.slice(1).some(cell => OPEN_STATUS.test(cell))) return true;
  }
  if (found) return false;
  const failedAt = failedDate === undefined ? Number.NaN : Date.parse(failedDate);
  return Number.isNaN(failedAt) || now - failedAt < UNFILED_DEFECT_OPEN_DAYS * DAY_MS;
}

/** True when the check's block carries a `Needs you` line, or a `Failed` line for a defect that is still open. */
function checkIsWaiting(block: string, registerText: string, now: number): boolean {
  return markLines(block).some(mark => mark.kind === 'needs-you'
    || (mark.kind === 'failed' && (mark.text.match(/LT-\d+/gi) ?? []).some(id => defectIsOpen(registerText, id, mark.date, now))));
}

export interface NightlyAttempt {
  /** The earlier job was in a run that had an end time. */
  hadWindow: boolean;
  /** Why it is set aside now; null when it is not set aside. */
  parkReason: string | null;
  /** When it was set aside. */
  parkedAt: number | null;
}

export interface NightlyInput<T extends { ref: string }> {
  documents: readonly T[];
  /** The root checkout's copy of the file. */
  readText(ref: string): Promise<string>;
  /** `docs/plans/livetest-remediation-register.md` as read from the root checkout. */
  registerText: string;
  latestAttempt(ref: string): NightlyAttempt | null;
  /** The result line of the latest earlier job for the file and when it was written, or null. */
  latestResult(ref: string): { text: string; at: number } | null;
  now: number;
}

export interface NightlySelection<T> { kept: T[]; leftOut: { path: string; reason: string }[] }

/** The reason this file is left out, or null when the nightly run should take it. */
async function whyLeftOut<T extends { ref: string }>(input: NightlyInput<T>, document: T): Promise<string | null> {
  const retryWindow = NIGHTLY_RETRY_DAYS * DAY_MS;
  let text: string | null = null;
  try { text = await input.readText(document.ref); }
  catch (error) { logger.warn('A live-check file could not be read for the nightly selection', { document: document.ref, error: error instanceof Error ? error.message : String(error) }); }
  if (text !== null) {
    const open = uncheckedChecks(text);
    if (open.length > 0 && open.every(check => checkIsWaiting(check.block, input.registerText, input.now))) {
      return 'every open check waits for James or for an open defect';
    }
  }
  const attempt = input.latestAttempt(document.ref);
  if (attempt?.hadWindow && (attempt.parkReason === 'needs-setup' || attempt.parkReason === 'needs-james')
    && attempt.parkedAt !== null && input.now - attempt.parkedAt < retryWindow) {
    return `its last nightly job was set aside as ${attempt.parkReason} less than ${NIGHTLY_RETRY_DAYS} days ago`;
  }
  const result = input.latestResult(document.ref);
  if (attempt?.hadWindow && result && result.text === NOTHING_NEW_RESULT && input.now - result.at < retryWindow) {
    return `its last nightly job found nothing new to run less than ${NIGHTLY_RETRY_DAYS} days ago`;
  }
  return null;
}

/** Splits the discovered live-check files into those the nightly run takes and those it leaves out, each with its reason. */
export async function leaveOutOfNightly<T extends { ref: string }>(input: NightlyInput<T>): Promise<NightlySelection<T>> {
  const kept: T[] = [];
  const leftOut: { path: string; reason: string }[] = [];
  for (const document of input.documents) {
    const reason = await whyLeftOut(input, document);
    if (reason === null) kept.push(document); else leftOut.push({ path: document.ref, reason });
  }
  return { kept, leftOut };
}

/** The start result's note about files left out: the count, and the first five names. */
export function describeLeftOut(leftOut: readonly { path: string }[]): string {
  const names = leftOut.slice(0, FIRST_NAMES_SHOWN).map(file => file.path.split(/[\\/]/).pop() ?? file.path);
  const more = leftOut.length > names.length ? ` and ${leftOut.length - names.length} more` : '';
  return `${leftOut.length} live-check ${leftOut.length === 1 ? 'file was' : 'files were'} left out of this run because nothing in ${leftOut.length === 1 ? 'it' : 'them'} could be run tonight: ${names.join(', ')}${more}.`;
}

type Counts = ReturnType<typeof countMarks>;

/** `passed 3; failed 1; needs you 0`: what a night's job added to the file, from the counts before and after, never below zero. */
export function describeLivetestChange(before: Counts, after: Counts): string {
  const gained = (now: number, then: number): number => Math.max(0, now - then);
  return `passed ${gained(after.passed, before.passed)}; failed ${gained(after.failed, before.failed)}; needs you ${gained(after.needsYou, before.needsYou)}`;
}
