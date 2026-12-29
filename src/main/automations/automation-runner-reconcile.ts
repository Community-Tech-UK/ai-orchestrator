import type { Instance } from '../../shared/types/instance.types';
import type { AutomationResult } from '@contracts/schemas/automation';
import { isVisibleOutputMessage } from '../../shared/types/tool-outcome';
import { FAILURE_STATUSES, WAIT_STATUSES } from './automation-runner-snapshots';
import type { RunTracking } from './automation-runner-helpers';
import { classifyFinalOutputProviderLimit } from './automation-run-provider-limit';
import { CLAUDE_API_ERROR_REPLY } from '../cli/adapters/claude-api-error-reply';
import { ACCOUNT_RULES_REFUSED_PREFIX, AI_SERVICE_FAILED } from '../../shared/copy/automation-failure-copy';
import { getInstanceProviderLimitHandler } from '../instance/instance-provider-limit-handler';

/** Stored run error for a job whose automation_result call failed and that recorded no result. */
export const RESULT_REPORT_FAILED = 'Automation could not report its result';

/**
 * A failed automation_result call in the session history. Claude's outcome is folded into its tool_use record
 * (turn-tool-outcome-projection.ts); Codex records a separate tool_result named after the tool.
 */
function resultReportFailed(instance: Instance | undefined): boolean {
  return instance?.outputBuffer.some((message) => {
    const name = message.metadata?.['name'] ?? message.metadata?.['toolName'];
    return (message.type === 'tool_use' || message.type === 'tool_result') && message.metadata?.['is_error'] === true
      && typeof name === 'string' && /(?:^|__|\.)automation_result$/.test(name);
  }) === true;
}

/** Evaluate the final output only after the caller has established settled completion. */
export function completedAutomationTurnError(tracking: RunTracking, result: AutomationResult | null, instance: Instance | undefined): string | null {
  return classifyFinalOutputProviderLimit(tracking.lastAssistantOutput)
    ?? (!result && resultReportFailed(instance) ? RESULT_REPORT_FAILED : null)
    ?? (!result && tracking.serviceErrorReply ? AI_SERVICE_FAILED : null)
    ?? (!result && !tracking.seenAssistantOutput ? 'No result or assistant text was returned' : null);
}

/** Notes the run's newest reply, and whether Claude Code wrote it to report a failed call. */
export function noteAssistantReply(tracking: RunTracking, content: string, metadata: Record<string, unknown> | undefined): void {
  tracking.seenAssistantOutput = true;
  tracking.lastAssistantOutput = content;
  tracking.serviceErrorReply = metadata?.[CLAUDE_API_ERROR_REPLY] === true;
}

/**
 * Whether a run that ended on `error` may start again by itself. Only one the AI service failed before it did anything:
 * no tool call and no reply of its own. A run that had started work might do it twice.
 */
export function mayRestartEndedTurn(error: string, instance: Instance | undefined): boolean {
  return error === AI_SERVICE_FAILED && instance !== undefined && !instance.outputBuffer.some((message) =>
    message.type === 'tool_use' || message.type === 'tool_result'
    || (message.type === 'assistant' && message.content.trim().length > 0 && message.metadata?.[CLAUDE_API_ERROR_REPLY] !== true));
}

/**
 * A turn that ended on a usage limit (its last reply, or its error) goes to the session's limit handling straight after
 * the event that ends it, in the same task. That handling may move the session to another account and send the turn
 * again there, so the run ends only once it has had its say: a move that sent the turn on leaves the run to that turn's
 * completion, a park is left to the runner's held-on-limit handling, a move that went nowhere ends the run as a
 * usage-limit stop, and a limit nothing took charge of ends it through `untouched`. That is decided directly, not by
 * judging the turn again: a move rebuilds the session's process, which makes the old completion stale, and a stale
 * completion is ignored. A sent-on turn whose send fails ends the run through the runner's account-resend-failed
 * listener. While it waits, the run takes no completion as its end (an errored turn may complete after its error).
 * When the run carries on (sent on, or parked and later resumed), its next turn is judged on what it says itself, so
 * the notice is forgotten: a turn that ends with only a reported result must not be read as the limit again.
 */
export function settleTurnEndedOnLimit(instanceId: string, tracking: RunTracking, stillTracked: () => boolean,
  limitStop: () => void, untouched: () => void): void {
  const limits = getInstanceProviderLimitHandler();
  tracking.limitHandlingPending = true;
  const carryOn = () => {
    tracking.limitHandlingPending = false;
    tracking.lastAssistantOutput = undefined;
    tracking.seenAssistantOutput = false;
    tracking.serviceErrorReply = false;
  };
  const settle = (end: () => void) => {
    if (!stillTracked()) return;
    if (limits.isParked(instanceId)) carryOn();
    else end();
  };
  setImmediate(() => {
    const move = stillTracked() ? limits.accountMoveSettled(instanceId) : null;
    if (!move) return settle(untouched);
    move.then((moved) => (moved ? carryOn() : settle(limitStop))).catch(() => settle(limitStop));
  });
}

/**
 * Why a session that entered a failure status ended the run. The start notice records when the account rules refused
 * every account; that is a decision, not a crash, so the run says so plainly and is not retried until the rules change.
 */
export function failedInstanceReason(
  instance: Instance | undefined,
  status: string,
): { reason: string; options?: { retryable: false } } {
  const refusal = [...(instance?.outputBuffer ?? [])].reverse().find((message) =>
    message.metadata?.['source'] === 'session-start-failed' && message.metadata['accountRouteFailure'] === 'automation-disallowed');
  const presentation = refusal?.metadata?.['errorPresentation'] as { rawDetail?: unknown } | undefined;
  return typeof presentation?.rawDetail === 'string'
    ? { reason: `${ACCOUNT_RULES_REFUSED_PREFIX}${presentation.rawDetail}`, options: { retryable: false } }
    : { reason: `Instance entered ${status}` };
}

export function reconcileAutomationInstance(instance: Instance, tracking: RunTracking,
  fail: (reason: string, options?: { retryable?: boolean }) => void, complete: () => void,
  held: (provider: string, resumeAt: number, assumedReset: boolean) => void): void {
  const assistant = [...instance.outputBuffer].reverse().find((message) =>
    message.type === 'assistant' && message.content.trim().length > 0
  );
  if (assistant) noteAssistantReply(tracking, assistant.content, assistant.metadata);
  // LT-196: miner-only records are not automation output.
  tracking.outputChunks.push(...instance.outputBuffer
    .filter(isVisibleOutputMessage)
    .slice(-20).map((message) => ({
    kind: message.type,
    content: message.content,
    timestamp: message.timestamp,
  })));

  if (FAILURE_STATUSES.has(instance.status)) {
    const { reason, options } = failedInstanceReason(instance, instance.status);
    fail(reason, options);
    return;
  }

  if (WAIT_STATUSES.has(instance.status)) {
    // See handleInstanceEvent: parking for human approval/input is not a
    // transient failure, so it must not trigger the retry loop.
    fail(
      instance.status === 'waiting_for_permission'
        ? 'Automation requires unattended permission approval'
        : 'Automation requires unattended user input',
      { retryable: false },
    );
    return;
  }

  // Held on a provider usage limit before tracking began (the first prompt can
  // park within a second of spawn): the runner decides whether to end the run.
  if (instance.waitReason?.kind === 'quota-park') {
    held(instance.waitReason.provider, instance.waitReason.resumeAt, instance.waitReason.assumedReset === true);
    return;
  }

  if (instance.status === 'idle' && tracking.seenAssistantOutput) {
    complete();
  }
}
