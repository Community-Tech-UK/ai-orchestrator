import type { AutomationRun, AutomationSchedule } from '../../../../shared/types/automation.types';
import { estimateDailyRuns } from '../../../../shared/automations/automation-cadence';
import { automationRunLabel, isProviderLimitRunError, presentAutomationFailure } from '../../../../shared/copy/automation-failure-copy';
import { renderUserMessage } from '../../../../shared/copy/user-message';
import { isQuietRun } from './automation-run-presentation';

export interface AutomationRunDisplay {
  label: string;
  /** What went wrong, in words and what to do, or why a waiting run has not started. */
  text: string | null;
  /** The raw text, shown under "Details". */
  detail: string | null;
  quiet: boolean;
}

/** A run that started this long after its scheduled time is labelled "Ran late". */
const LATE_START_MS = 60 * 60 * 1000;

function statusLabel(run: AutomationRun): string {
  if (run.status === 'succeeded' && run.startedAt !== null && run.startedAt - run.scheduledAt > LATE_START_MS) return 'Ran late';
  return automationRunLabel(run);
}

const PARTIAL_RUN_TEXT = 'The run reached its token limit and was stopped. Its last reply is kept.';
const CHECKED_FIRST_NO_CHANGE_TEXT = 'Checked first: nothing had changed. Started on request, so it ran anyway.';

/** A plain label and sentence for each run, with the raw error or result kept under Details. */
export function describeRun(run: AutomationRun): AutomationRunDisplay {
  const detail = run.error || run.outputSummary || null;
  // A run still waiting to start keeps the reason in its note, for example "Waiting for the test Mac: ...".
  const text = run.error ? renderUserMessage(presentAutomationFailure(run.error)) : run.status === 'pending' ? run.outputSummary : null;
  // Stopped at its token limit: never quiet, even if the job had already reported that nothing needed action.
  if (run.outcome === 'partial') return { label: 'Stopped at its limit', text: PARTIAL_RUN_TEXT, detail, quiet: false };
  // The agent itself reported nothing needed action (automation_result), independent of any pre-check.
  if (isQuietRun(run)) return { label: 'Nothing needed action', text, detail, quiet: true };
  // Stopped at a usage limit no other account took over: nothing for a person to act on, so it is not shown as a failure.
  if (run.status === 'failed' && isProviderLimitRunError(run.error)) return { label: statusLabel(run), text, detail, quiet: true };
  switch (run.outcome) {
    case 'no-change':
      // Only a manual or webhook run can have a no-change result and not be skipped: it ran the job anyway.
      return run.status === 'skipped'
        ? { label: 'Nothing changed', text, detail, quiet: true }
        : { label: statusLabel(run), text: text ?? CHECKED_FIRST_NO_CHANGE_TEXT, detail, quiet: false };
    case 'quiet': return { label: 'Quiet', text, detail, quiet: true };
    case 'check-failed': return { label: 'Check failed', text, detail, quiet: false };
    default: return { label: statusLabel(run), text, detail, quiet: false };
  }
}

export function runRowClass(run: AutomationRun): string {
  return `run-row run-row--${run.status}${describeRun(run).quiet ? ' run-row--quiet' : ''}`;
}

/** The backend records outcome only when a pre-check or quiet rule ran. */
export function describeCheckStatsLine(runs: AutomationRun[]): string {
  const counted = runs.slice(0, 50);
  let checked = 0;
  let started = 0;
  let unknown = 0;
  for (const run of counted) {
    // Outcome records a check result, not whether creation returned an AI.
    // The durable attachment survives terminal failures and session removal.
    if (run.configSnapshot?.destination.kind === 'thread') {
      if (run.threadPromptDelivered === true) started += 1;
      else if (run.instanceId && run.threadPromptDelivered == null) unknown += 1;
    } else if (run.instanceId || run.loopRunId) started += 1;
    // A run stopped at its token limit is counted like a quiet one: it records no check result of its own.
    const quietLike = run.outcome === 'quiet' || run.outcome === 'partial';
    const quietAfterCheck = quietLike
      && (run.trigger === 'scheduled' || run.trigger === 'catchUp')
      && (run.attempt ?? 1) === 1 && Boolean(run.configSnapshot?.action.preCheck);
    if ((run.outcome && !quietLike) || quietAfterCheck) checked += 1;
  }
  const coverage = unknown ? ` (${unknown} ${unknown === 1 ? 'run' : 'runs'} could not be confirmed)` : '';
  return `Last ${counted.length} ${counted.length === 1 ? 'run' : 'runs'}: checked ${checked} ${checked === 1 ? 'time' : 'times'}, started the AI ${unknown ? 'at least ' : ''}${started} ${started === 1 ? 'time' : 'times'}${coverage}`;
}

export function describeDailyRunsLine(schedule: AutomationSchedule): string {
  try {
    const estimate = estimateDailyRuns(schedule);
    return `Starts the AI about ${estimate} ${estimate === 1 ? 'time' : 'times'} a day`;
  } catch {
    return 'Enter a valid schedule to estimate how often the AI starts.';
  }
}
