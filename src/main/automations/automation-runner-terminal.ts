/**
 * Terminal-run bookkeeping for AutomationRunner.
 *
 * Extracted from `automation-runner.ts` so the runner stays inside its LOC
 * ceiling. Callers pass the live runner host; this module does not own
 * runner state. Behaviour matches the previous private method.
 */

import { getLogger } from '../logging/logger';
import { getNotificationService } from '../notifications/notification-service';
import { MISSED_WHILE_OFFLINE, isProviderLimitRunError, presentAutomationFailure } from '../../shared/copy/automation-failure-copy';
import { renderUserMessage } from '../../shared/copy/user-message';
import type {
  Automation,
  AutomationRun,
  AutomationRunStatus,
} from '../../shared/types/automation.types';
import { emitPluginHook } from '../plugins/hook-emitter';
import { computeRetryDelayMs } from './automation-retry';
import { classifyAutomationRunFailure } from './automation-run-failure-class';
import { getAutomationCheckStore } from './automation-check-store';
import { deliverRunSummaryToChannel } from './automation-runner-helpers';
import type { RetrySchedulerCallback } from './automation-runner-types';
import type { RecordedRunOutcome } from './automation-store-outcome-ops';

const logger = getLogger('AutomationRunner');

/** Best-effort breaker notice; notification failure never changes run bookkeeping. */
export function notifyAutomationDisabled(automationId: string, consecutiveFailures?: number, reason?: string): void {
  try {
    getNotificationService().notify({
      kind: 'automation-breaker',
      title: 'Automation paused after repeated failures',
      body: `Disabled after ${consecutiveFailures ?? 'repeated'} consecutive failures`
        + `. ${reason ? renderUserMessage(presentAutomationFailure(reason)) + ' ' : ''}Re-enable it from the Automations page.`,
      urgency: 'critical',
      fingerprintFields: { automationId },
    });
  } catch {
    // Notification failure must never affect run bookkeeping.
  }
}

/**
 * Sent once, when a repeating job's fifth failure in a row starts its grace period. It uses the breaker notice's kind
 * and fingerprint, so the real switch-off 14 days later folds into the same entry instead of adding a second one.
 */
export function notifyAutomationInGrace({ id, name, trigger }: Pick<Automation, 'id' | 'name' | 'trigger'>): void {
  const scheduled = trigger.kind === 'schedule';
  try {
    getNotificationService().notify({
      kind: 'automation-breaker',
      title: scheduled ? 'A scheduled job keeps failing' : 'A job keeps failing',
      body: scheduled
        ? `${name} has failed 5 times in a row. Harness will keep trying it, at most once a day, for up to 14 more days `
          + 'and then switch it off. It goes back to its own timing the first time a run works.'
        : `${name} has failed 5 times in a row. It still starts as usual, and Harness will switch it off if it keeps failing for 14 more days.`,
      urgency: 'normal',
      fingerprintFields: { automationId: id },
    });
  } catch {
    // Notification failure must never affect run bookkeeping.
  }
}

export interface AutomationTerminalRunHost {
  events: {
    emitRunChanged(event: { automationId: string; run: AutomationRun }): void;
    emitRunTerminal(event: {
      automationId: string;
      runId: string;
      status: Exclude<AutomationRunStatus, 'pending' | 'running'>;
    }): void;
    emitScheduleDeactivated(event: { automationId: string }): void;
    emitChanged(event: {
      automation: Automation | null;
      automationId: string;
      type: 'created' | 'updated' | 'deleted';
    }): void;
  };
  store: {
    markDeliveryStarted(runId: string, now: number): boolean;
    recordRunOutcome(
      automationId: string,
      status: AutomationRunStatus,
      reason: string | undefined,
      now?: number,
    ): RecordedRunOutcome;
    delete(id: string): Promise<{ runningInstanceIds: string[] }>;
    setNextFireAt(automationId: string, nextFireAt: number | null, now?: number): void;
  };
  retryScheduler: RetrySchedulerCallback | null;
  now(): number;
  isOneTimeRun(run: AutomationRun): boolean;
  notifyAutoDisabled(automationId: string, consecutiveFailures?: number, reason?: string): void;
  notifyInGrace(automation: Automation): void;
  emitAutomationState(automationId: string): void;
  untrackInstances(instanceIds: string[]): void;
  promotePendingIfAny(automationId?: string): Promise<void>;
  baseRetryDelayMs: number;
}

/**
 * The time a one-time provider-limit resume job (a session's or a loop's timer made by Harness) is due, or null for any other
 * run. Read from the run's snapshot, as `isOneTimeRun` does, so it is the time the job had when this run started.
 */
function providerLimitResumeRunAt(host: AutomationTerminalRunHost, run: AutomationRun): number | null {
  const type = run.configSnapshot?.action.systemAction?.type;
  const schedule = run.configSnapshot?.schedule;
  if (!host.isOneTimeRun(run) || schedule?.type !== 'oneTime') return null;
  return type === 'instanceProviderLimitResume' || type === 'loopProviderLimitResume' ? schedule.runAt : null;
}

/**
 * A run of a resume job that the limit reconciler started before the job's own time. If it does not succeed the job must
 * stay armed, so it never counts toward switching the job off.
 */
export function isEarlyProviderLimitResumeRun(host: AutomationTerminalRunHost, run: AutomationRun): boolean {
  const runAt = providerLimitResumeRunAt(host, run);
  return runAt !== null && runAt > host.now();
}

/**
 * Ends a final run of a one-time provider-limit resume job, once no retry is coming. The job is deleted when the run
 * succeeded, or when it did not and the job's own time has passed. An early run that did not succeed leaves the job in place
 * and arms it again for its own time: a final run of a one-time job clears its next time and the scheduler drops its
 * timer, so without this the session would never be resumed and nothing on the page would show the job. A run missed
 * while this computer was asleep or offline never tried, so the job stays too and waits for the network again.
 */
export function settleProviderLimitResumeRun(host: AutomationTerminalRunHost, run: AutomationRun): void {
  const runAt = providerLimitResumeRunAt(host, run);
  if (runAt === null) return;
  const succeeded = run.status === 'succeeded';
  const missed = run.status === 'skipped' && run.error === MISSED_WHILE_OFFLINE;
  if (missed || (!succeeded && runAt > host.now())) {
    host.store.setNextFireAt(run.automationId, Math.max(runAt, host.now()), host.now());
    host.emitAutomationState(run.automationId);
    return;
  }
  if (!succeeded) {
    logger.warn('Deleting provider-limit resume automation whose run did not succeed', {
      automationId: run.automationId,
      runId: run.id,
      finalState: run.status,
    });
  }
  host.store.delete(run.automationId)
    .then(({ runningInstanceIds }) => {
      host.untrackInstances(runningInstanceIds);
      host.events.emitChanged({ automation: null, automationId: run.automationId, type: 'deleted' });
    })
    .catch((deleteError) => {
      logger.warn('Failed to delete fired provider-limit resume automation', {
        automationId: run.automationId,
        error: deleteError instanceof Error ? deleteError.message : String(deleteError),
      });
    });
}

/**
 * Bookkeeping for a failed run whose retry was given up on by the concurrency rule. It counts as a failure, except a
 * resume job's early run, and a resume job is then settled like any other final run.
 */
export function recordGiveUpOutcomeImpl(host: AutomationTerminalRunHost, originalRun: AutomationRun): void {
  if (originalRun.configSnapshot?.action.preCheck) getAutomationCheckStore().clearPending(originalRun.id);
  if (isEarlyProviderLimitResumeRun(host, originalRun)) {
    logger.info('Early provider-limit resume run was given up; not counted toward switching the job off', {
      automationId: originalRun.automationId,
      runId: originalRun.id,
    });
  } else {
    const outcome = host.store.recordRunOutcome(
      originalRun.automationId,
      'failed',
      originalRun.error ?? 'Retry skipped due to concurrency policy (skip)',
      host.now(),
    );
    if (outcome.autoDisabled) {
      logger.warn('Automation auto-disabled after repeated failures (give-up via concurrency skip)', {
        automationId: originalRun.automationId,
        consecutiveFailures: outcome.automation?.consecutiveFailures,
      });
      host.notifyAutoDisabled(originalRun.automationId, outcome.automation?.consecutiveFailures, originalRun.error ?? undefined);
      host.emitAutomationState(originalRun.automationId);
      host.events.emitScheduleDeactivated({ automationId: originalRun.automationId });
    } else if (outcome.automation?.failureGraceStartedAt != null) {
      if (outcome.enteredGrace) host.notifyInGrace(outcome.automation);
      host.emitAutomationState(originalRun.automationId);
    }
  }
  settleProviderLimitResumeRun(host, originalRun);
}

export function handleTerminalRun(
  host: AutomationTerminalRunHost,
  run: AutomationRun,
  options?: { retryable?: boolean },
): void {
  // A provider-limit failure is never auto-retried: a retry would hit the same limit, and
  // could duplicate an opt-in park-resume. The next scheduled fire is the recovery.
  const retryable = (options?.retryable ?? true)
    && !isProviderLimitRunError(run.error)
    && classifyAutomationRunFailure(run.error) !== 'never';
  const willRetry = run.status === 'failed'
    && retryable
    && (run.attempt ?? 1) < (run.maxAttempts ?? 1)
    && host.retryScheduler !== null;
  host.events.emitRunChanged({ automationId: run.automationId, run });
  host.events.emitRunTerminal({
    automationId: run.automationId,
    runId: run.id,
    status: run.status as Exclude<AutomationRunStatus, 'pending' | 'running'>,
  });
  if (run.status === 'failed') {
    emitPluginHook('automation.run.failed', {
      automationId: run.automationId,
      runId: run.id,
      status: run.status,
      error: run.error ?? undefined,
      outputFullRef: run.outputFullRef ?? undefined,
      timestamp: Date.now(),
    });
  } else {
    emitPluginHook('automation.run.completed', {
      automationId: run.automationId,
      runId: run.id,
      status: run.status,
      outputSummary: run.outputSummary ?? undefined,
      outputFullRef: run.outputFullRef ?? undefined,
      timestamp: Date.now(),
    });
  }

  if (run.status === 'failed') {
    const attempt = run.attempt ?? 1;
    const maxAttempts = run.maxAttempts ?? 1;
    if (retryable && attempt < maxAttempts && host.retryScheduler) {
      const delayMs = computeRetryDelayMs(run.automationId, attempt, host.baseRetryDelayMs);
      logger.info('Scheduling automation retry', {
        automationId: run.automationId,
        runId: run.id,
        attempt,
        nextAttempt: attempt + 1,
        maxAttempts,
        delayMs,
      });
      host.retryScheduler(run, attempt + 1, maxAttempts, delayMs);
    } else if (isEarlyProviderLimitResumeRun(host, run)) {
      logger.info('Early provider-limit resume run failed; not counted toward switching the job off', {
        automationId: run.automationId,
        runId: run.id,
      });
    } else {
      const outcome = host.store.recordRunOutcome(
        run.automationId,
        run.status,
        run.error ?? undefined,
        host.now(),
      );
      if (outcome.autoDisabled) {
        logger.warn('Automation auto-disabled after repeated failures', {
          automationId: run.automationId,
          consecutiveFailures: outcome.automation?.consecutiveFailures,
          lastFailureReason: run.error ?? undefined,
        });
        host.notifyAutoDisabled(run.automationId, outcome.automation?.consecutiveFailures, run.error ?? undefined);
        host.emitAutomationState(run.automationId);
        host.events.emitScheduleDeactivated({ automationId: run.automationId });
      } else if (outcome.automation?.failureGraceStartedAt != null) {
        // Still being tried: the spaced-out next run needs its timer re-armed, and the page's line needs updating.
        if (outcome.enteredGrace) host.notifyInGrace(outcome.automation);
        host.emitAutomationState(run.automationId);
      }
    }
  } else if (run.status === 'succeeded') {
    const outcome = host.store.recordRunOutcome(
      run.automationId,
      run.status,
      undefined,
      host.now(),
    );
    if (outcome.autoDisabled) {
      host.emitAutomationState(run.automationId);
      host.events.emitScheduleDeactivated({ automationId: run.automationId });
    }
  }

  if (run.configSnapshot?.action.preCheck) {
    const checkStore = getAutomationCheckStore();
    // A handled thread wakeup can succeed without dispatching its prompt.
    // Only explicit no-delivery evidence excludes that check from the baseline;
    // legacy/unknown receipts and system actions retain their existing semantics.
    const threadPromptNotDelivered = run.configSnapshot.destination.kind === 'thread'
      && !run.configSnapshot.action.systemAction
      && run.threadPromptDelivered === false;
    // A run stopped at its token limit saw only part of what the check saw: its capture never becomes the baseline.
    if (run.status === 'succeeded' && !threadPromptNotDelivered && run.outcome !== 'partial') {
      checkStore.promotePending(run.id);
    } else if (!willRetry) {
      checkStore.clearPending(run.id);
    }
  }

  if (run.status === 'succeeded') host.emitAutomationState(run.automationId);
  if (host.isOneTimeRun(run)) {
    host.emitAutomationState(run.automationId);
    if (!willRetry) {
      host.events.emitScheduleDeactivated({ automationId: run.automationId });
    }
  }
  if (!willRetry) settleProviderLimitResumeRun(host, run);
  deliverRunSummaryToChannel(run, () => host.store.markDeliveryStarted(run.id, host.now())).catch((deliveryError) => {
    logger.warn('Failed to deliver automation run summary to channel', {
      automationId: run.automationId,
      runId: run.id,
      error: deliveryError instanceof Error ? deliveryError.message : String(deliveryError),
    });
  });
  host.promotePendingIfAny(run.automationId).catch((promoteError) => {
    logger.warn('Failed to promote pending automation run', {
      automationId: run.automationId,
      error: promoteError instanceof Error ? promoteError.message : String(promoteError),
    });
  });
}
