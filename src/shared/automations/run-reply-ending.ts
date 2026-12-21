/**
 * The closing lines a scheduled job's AI ends its final reply with, read both by the runner (which files a quiet run
 * and strips the line from the run's summary) and by the desktop (which closes the job's session). The contract that
 * teaches them is `src/main/automations/automation-run-reply-ending.ts`.
 *
 * - `[[HARNESS:QUIET_RUN]]`: nothing to tell James.
 * - `[[HARNESS:NOTHING_TO_DO]]`: it reported something, but James has nothing to answer, decide or do.
 */

import type { AutomationRun } from '../types/automation.types';

export const QUIET_RUN_SENTINEL = '[[HARNESS:QUIET_RUN]]';
export const NOTHING_TO_DO_SENTINEL = '[[HARNESS:NOTHING_TO_DO]]';

export type RunReplyEnding = 'quiet' | 'nothingToDo';

const SENTINEL_ENDINGS = new Map<string, RunReplyEnding>([
  [QUIET_RUN_SENTINEL, 'quiet'],
  [NOTHING_TO_DO_SENTINEL, 'nothingToDo'],
]);

/** The ending the reply declares, only when its last non-empty line is exactly a sentinel. */
export function runReplyEnding(text: string | null | undefined): RunReplyEnding | null {
  const lastLine = text?.split('\n').map((line) => line.trim()).filter((line) => line.length > 0).at(-1);
  return lastLine === undefined ? null : SENTINEL_ENDINGS.get(lastLine) ?? null;
}

/** The reply with its closing sentinel line removed (what the run keeps as its summary). */
export function stripRunReplySentinel(text: string): string {
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (lines[i]!.trim().length === 0) {
      continue;
    }
    if (SENTINEL_ENDINGS.has(lines[i]!.trim())) {
      lines.splice(i, 1);
    }
    break;
  }
  return lines.join('\n').trim();
}

/** A run taught the closing lines: scheduled or catch-up, starting its own session, not a loop. */
export function wasTaughtReplyEnding(run: Pick<AutomationRun, 'trigger' | 'configSnapshot'>): boolean {
  return (run.trigger === 'scheduled' || run.trigger === 'catchUp')
    && run.configSnapshot?.destination.kind === 'newInstance' && !run.configSnapshot.action.loop;
}
