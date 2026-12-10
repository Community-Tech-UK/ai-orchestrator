/**
 * The folders that belong to a scripted Plan Queue checker, in a live-test copy only.
 *
 * A live test of Plan Queue cannot make a real checker model return a chosen verdict. A scripted checker is a live-test
 * question session (the real ACP adapter with an in-process stand-in for the provider's process) whose one prompt makes it
 * report a verdict through the queue's own verdict path and end its turn. The adapter finds that behaviour by the session's
 * folder, as every spawn path (first start, respawn, wake) reaches the adapter factory with only a working directory.
 *
 * The folder is also claimed as a question-session folder, so it counts against the same limit and the same "live-test copy
 * only" test. In memory only: after a restart a restored session is an ordinary one, and the queue claims the folder again
 * when it next starts a scripted checker.
 */
import { resolve } from 'node:path';
import { isHarnessLiveTest } from '../../app/live-test-context';
import { claimLiveTestQuestionFolder, releaseLiveTestQuestionFolder } from './live-test-question-fixtures';

/** Reports the scripted verdict for the session with this id and returns one line saying what happened. */
export type ScriptedCheckerReport = (instanceId: string | undefined) => Promise<string>;

const reports = new Map<string, ScriptedCheckerReport>();

/** False when the question-session limit is reached; the caller must not create the session then. */
export function claimScriptedCheckerFolder(folder: string, report: ScriptedCheckerReport): boolean {
  if (!isHarnessLiveTest() || !claimLiveTestQuestionFolder(folder)) return false;
  reports.set(resolve(folder), report);
  return true;
}

/** The report for a scripted checker's folder; null for any other folder, and always null outside a live-test copy. */
export function scriptedCheckerReportFor(folder: string | undefined): ScriptedCheckerReport | null {
  if (!isHarnessLiveTest() || folder === undefined) return null;
  return reports.get(resolve(folder)) ?? null;
}

export function releaseScriptedCheckerFolder(folder: string): void {
  reports.delete(resolve(folder));
  releaseLiveTestQuestionFolder(folder);
}

export function _resetScriptedCheckerFoldersForTesting(): void {
  reports.clear();
}
