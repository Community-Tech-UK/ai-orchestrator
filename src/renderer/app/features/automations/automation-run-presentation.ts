import type { Automation, AutomationRun } from '../../../../shared/types/automation.types';
import { AUTOMATION_FAILURE_GRACE_MS } from '../../../../shared/automations/automation-failure-grace';

export function isQuietRun(run: AutomationRun): boolean {
  return run.status === 'succeeded' && run.result?.outcome === 'no_change' && !run.result.notify;
}
export function monitorSuggestion(automation: Automation): boolean {
  const state = automation.monitorState;
  return Boolean(state && state.quietRuns >= 10 && !state.modelHintDismissed
    && !(automation.action.model === 'sonnet' && automation.action.reasoningEffort === 'low'));
}
export function nextCheckExplanation(automation: Automation, now = Date.now()): string {
  if (automation.nextFireAt === null) return 'No check scheduled';
  const minutes = Math.max(0, Math.ceil((automation.nextFireAt - now) / 60_000));
  const state = automation.monitorState;
  return `Next check in ${minutes} min${state && state.intervalMultiplier > 1 ? ` (nothing to report for ${state.quietRuns} runs in a row)` : ''}`;
}
/** The page's line for a repeating job that keeps failing: it is still being tried, but at most once a day. */
export function failureGraceLine(automation: Automation): string | null {
  const startedAt = automation.failureGraceStartedAt ?? null;
  if (startedAt === null || !automation.enabled) return null;
  return `Failing: trying at most once a day until ${new Date(startedAt + AUTOMATION_FAILURE_GRACE_MS).toLocaleString()}`;
}
