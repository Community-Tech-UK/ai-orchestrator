import type { Automation, AutomationRun } from '../../../../shared/types/automation.types';
import { AUTOMATION_FAILURE_GRACE_MS } from '../../../../shared/automations/automation-failure-grace';
import { otherStart } from './schedule-format';

export function isQuietRun(run: AutomationRun): boolean {
  return run.status === 'succeeded' && run.result?.outcome === 'no_change' && !run.result.notify;
}
export function monitorSuggestion(automation: Automation): boolean {
  const state = automation.monitorState;
  // A job Harness moved (or moved and put back) has its own note and is never moved again, so it gets no suggestion.
  return Boolean(state && state.quietRuns >= 10 && !state.modelHintDismissed && !state.modelMove
    && !(automation.action.model === 'sonnet' && automation.action.reasoningEffort === 'low'));
}
/** The suggestion for a job that keeps its model, with what its quiet runs used in the last 30 days when that is known. */
export function monitorSuggestionText(automation: Automation): string {
  const tokens = automation.monitorState?.quietTokens;
  const millions = tokens === undefined ? null : Math.round(tokens / 1_000_000);
  const used = millions === null ? '' : `, and the quiet runs used ${millions === 0 ? 'under 1 million' : `about ${millions} million`} tokens in the last 30 days`;
  return `The last ten checks needed no action${used}. Consider Sonnet at low effort for this job. Harness will leave the model as you chose it.`;
}
export function nextCheckExplanation(automation: Automation, now = Date.now()): string | null {
  if (otherStart(automation) !== null) return null;
  if (automation.nextFireAt === null) return 'No check scheduled';
  const minutes = Math.max(0, Math.ceil((automation.nextFireAt - now) / 60_000));
  const state = automation.monitorState;
  return `Next check in ${minutes} min${state && state.intervalMultiplier > 1 ? ` (nothing to report for ${state.quietRuns} runs in a row)` : ''}`;
}
/** What a run says started it. */
export function runStartLabel(run: AutomationRun): string {
  return run.triggerSource?.eventType === 'mail.match' ? 'email' : run.trigger;
}
/** The page's line for a job that keeps failing. One on a schedule is still tried, but at most once a day. */
export function failureGraceLine(automation: Automation): string | null {
  const startedAt = automation.failureGraceStartedAt ?? null;
  if (startedAt === null || !automation.enabled) return null;
  const until = new Date(startedAt + AUTOMATION_FAILURE_GRACE_MS).toLocaleString();
  return otherStart(automation) === null ? `Failing: trying at most once a day until ${until}` : `Failing: it will be switched off if it still fails after ${until}`;
}
