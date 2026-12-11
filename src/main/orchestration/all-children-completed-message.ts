import type { CompletedChildSummary } from './orchestration-handler.types';
import { formatCommandResponse, type OrchestratorAction } from './orchestration-protocol';

/** How the parent reads a finished helper's stored findings; the helper itself is already closed. */
export function storedFindingsCommand(childId: string): string {
  return `{"action": "get_child_artifacts", "childId": "${childId}"}`;
}

export interface AllChildrenCompletedOptions {
  othersStillRunning?: boolean;
  /** Results left out of `summaries` that stay in result storage. */
  moreStored?: number;
}

/** The data sent to a parent when its helpers have all finished, including the prompt that asks for a report. */
export function buildAllChildrenCompletedData(
  childSummaries: readonly CompletedChildSummary[],
  options?: AllChildrenCompletedOptions,
): Record<string, unknown> {
  const total = childSummaries.length + (options?.moreStored ?? 0);
  const lead = options?.othersStillRunning
    ? `These ${total} helper agents, started together, have completed. Other helper agents are still running.`
    : `All ${total} child instances have completed.`;
  const more = options?.moreStored ? ` ${options.moreStored} more results are stored and not listed here.` : '';
  const findings = childSummaries.some((entry) => (entry.artifactCount ?? 0) > 0)
    ? ` A result with an \`artifactCount\` also stored that many findings; read them with ${storedFindingsCommand('<childId>')}.`
    : '';
  const message = `${lead} Their results are in \`summaries\`, listed once.${more}${findings} Please synthesize them into a report for the user. Highlight key findings, any failures, and recommended next steps.`;
  return {
    totalChildren: total,
    summaries: childSummaries,
    ...(options?.othersStillRunning ? { othersStillRunning: true } : {}),
    message,
  };
}

/** The exact text the parent receives, envelope and indentation included. */
export function formatAllChildrenCompleted(
  childSummaries: readonly CompletedChildSummary[],
  options?: AllChildrenCompletedOptions,
): string {
  return formatCommandResponse('all_children_completed' as OrchestratorAction, true, buildAllChildrenCompletedData(childSummaries, options));
}
