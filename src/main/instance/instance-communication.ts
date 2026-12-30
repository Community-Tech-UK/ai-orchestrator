import { getWorkAdmission } from '../work-admission/work-admission';
/**
 * Instance Communication Manager - Handles adapter events and message passing
 */

import type { ContinuityPreambleOptions } from './instance-continuity-input-queue';
import type { InputContextDelivery } from '../../shared/types/input-context-delivery.types';
import { recordInstanceContextCall } from '../context/instance-cache-usage';
import { isOccupancyPressureReading } from '../../shared/utils/context-occupancy';
import { clearToolOutcomes, recordToolOutcome } from '../learning/tool-outcome-store';
import { EventEmitter } from 'events';
import type { CliAdapter } from '../cli/adapters/adapter-factory';
import type { CliMcpServerStatus } from '../../shared/types/cli.types';
import type { DeferredToolUse } from '../cli/adapters/claude-cli-adapter.types';
import { RemoteCliAdapter } from '../cli/adapters/remote-cli-adapter';
import { remoteContextDetails } from '../remote-node/instance-interaction-schemas';
import { BaseCliAdapter, type CliResponse } from '../cli/adapters/base-cli-adapter';
// History archiving moved exclusively to instance-lifecycle.ts terminateInstance()
import { getSettingsManager } from '../core/config/settings-manager';
import { getOrchestrationActivityBridge } from '../orchestration/orchestration-activity-bridge';
import { getLogger } from '../logging/logger';
import { errorDiagnostic, textDiagnostic } from '../logging/source-diagnostics';
import { memberProfileIdOf } from '../../shared/utils/mobile-profile-stamp';
import { getOutputStorageManager } from '../memory/output-storage';
import { clearTurnCostTag, setTurnCostTag } from './turn-cost-tag';
import { noteTurnStart, turnStartLabel } from './turn-start-registry';
import { InstanceCompletionTasks, captureCompletedTurnIdentity, toProviderCompleteEvent, waitForCompletionUsage, type CompletionCostIdentity, recordCompletionCost as recordCompletionCostImpl, recordEstimationTelemetry as recordEstimationTelemetryImpl } from './communication-completion-cost';
import { getHandoffStateService } from '../session/handoff-state-service';
import { noteSandboxDenialOnExit } from './lifecycle/sandbox-exit-advice';
import { buildProcessExitError, describeProcessCrash } from './instance-crash-notice';
import { getHookManager } from '../hooks/hook-manager';
import type {
  FileAttachment,
  Instance,
  InstanceStatus,
  ContextUsage,
  OutputMessage,
} from '../../shared/types/instance.types';
import {
  buildUnsupportedAttachmentWarnings,
  isUnsupportedOrchestratorAttachmentError,
} from './orchestrator-attachment-fallback';
import { IllegalTransitionError, isInstanceSettledStatus } from './instance-state-machine';
import { mergeRetainedPrompts } from './prompt-retention';
import { generateId } from '../../shared/utils/id-generator';
import { classifyContextOverflow, extractOverflowTokenCount } from '../context/ptl-retry';
import { BudgetAction } from '../context/token-budget-tracker.js';
import { getTokenStatsService } from '../memory/token-stats';
import { getTokenCounter } from '../rlm/token-counter';
import { getTodoManager } from '../tasks/todo-manager';
import type {
  ProviderName,
  ProviderRuntimeEvent,
  ProviderRuntimeEventRaw,
} from '@contracts/types/provider-runtime-events';
import { toJsonSafeProviderEventPayload } from '../providers/provider-event-raw-payload';
import { toProviderOutputEvent } from '../providers/provider-output-event';
import type { CommunicationDependencies } from './instance-communication.types';
import { getPauseCoordinator } from '../pause/pause-coordinator';
import { OrchestratorPausedError } from '../pause/orchestrator-paused-error';
import { extractTodoToolItems } from './todo-tool-parser';
import { detectCompletionProviderLimit, readAdapterRateLimitTelemetry } from './instance-provider-limit-detection';
import { reportAuthFailureTurn } from './instance-auth-repair-runtime';
import {
  applyPlanModeTurnHint,
  shouldSkipKnownProviderLimitDispatch,
  tryParkOnProviderLimit as tryParkOnProviderLimitImpl,
} from './instance-communication-provider-limit';
import { deferExitToRecoveryOwner, scheduleSuppressedAutoRespawnRetry } from './instance-communication-recent-respawn-retry';
import { notePendingRecoveryExit, settleExitRecoveryFailure } from './instance-communication-recovery-safety';
import {
  assertInstanceLifecycleHookAllowed,
  dispatchInstanceLifecycleHook,
} from './instance-lifecycle-hooks';
import {
  getAdapterRuntimeCapabilities,
  getAdapterCurrentTurnId,
  isAggregateOnlyOccupancy,
  isContextOverflowMessage,
  isCorruptedSessionMessage,
  isRecoveringStatus,
  isStatelessExecAdapter,
} from './instance-communication-adapter-helpers';
import { isSessionNotFoundText } from '../cli/adapters/resume-error-classifier';
import { buildRepeatedErrorDiagnosticFields } from './repeated-error-diagnostics';
import {
  createInvalidSessionNotice,
  getRecoverySensitiveValues,
  isCrashRecoveryInstance,
  recoverySessionDiagnostic,
  redactRecoveryIdentityValue,
  redactRecoveryOutputMessage,
  redactRecoveryText,
} from './instance-recovery-redaction';
import { getSessionContinuityManagerIfInitialized } from '../session/session-continuity';
import { getOrCreateTurnSupervisor } from '../session/session-turn-supervisor';
import { stabilizeThinkingBlocks } from '../../shared/utils/thinking-extractor';
import { getStreamingStatusMergePolicy, nextMonotonicStreamingContent } from '../../shared/utils/streaming-content';
import {
  ACTIVE_CHILD_TURN_STATUSES,
  CHILD_TURN_COMPLETE_STATUSES,
  resolveSettledTurnOutcome,
  summarizeInputResponse,
  getAccumulatedStreamingContent,
} from './instance-communication.constants';
import { InstanceCommunicationCircuitBreakers } from './instance-communication-circuit-breaker';
import { InstanceCommunicationOverflowTracker } from './instance-communication-overflow-tracker';
import { InstanceCommunicationOverflowPolicy } from './instance-communication-overflow-policy';
import { reconcileClaudeSafetyRouteModel } from './claude-model-routing';
import { bindRawAdapterProviderEvents } from './instance-communication-provider-events';
import { InstanceContinuityInputQueue, noteModelReplied } from './instance-continuity-input-queue';
import { InstanceToolResultProcessor } from './instance-tool-result-processor';
import { readClaudeSelfWakeupNotice } from '../cli/adapters/claude-cli-self-wakeup';
import { getSelfWakeupTracker, appendLostSelfWakeupNotice } from './self-wakeup-tracker';
import { getInstanceAsyncWorkRegistry } from './instance-async-work-registry';
import { bindBackgroundWorkTerminationReporter, observeInstanceBackgroundWork } from './instance-background-work-runtime';
import { isAutomaticInstanceInput, throwIfInstanceInputAborted, type InstanceSendInputOptions } from './instance-input-cancellation';
import { assertQueuedInputProviderReady } from './instance-provider-limit-runtime';
import { InstanceInputFailureScopes, type InstanceInputFailureScope } from './instance-input-failure-scope';
import { OutputPublicationOrder, type OutputPublicationTicket } from './instance-communication-output-order';
import { handleInstanceAdapterError, recentlyShownError } from './instance-adapter-error-handler';
import { createInstanceAdapterInputDispatch, createInstanceInputReceipt } from './instance-adapter-input-dispatch';
import { buildSpawnStallNotice } from './stall-notices';
import { bindInstanceAcpHistoryReplay } from './instance-acp-history-replay';
import { getHarnessGuidance } from '../orchestration/harness-guidance';
import { assertGlobalPauseInputCurrent, runWithGlobalPauseInput, waitForGlobalPauseInput } from '../global-pause/global-pause-input';
import { isAdapterStopping } from '../providers/adapter-stop-state';
import { InstanceQueuedInputHandoff, transitionQueuedAdapterStatus } from './instance-queued-input-handoff';
import { getInputTurnRegistry } from './input-turn-registry';
import type { AdapterCapabilities } from '../cli/adapters/base-cli-adapter.types';
import { errorMessageText } from '../util/error-utils';
import { getTurnFileBaselineService, type TurnBaselineDispatchReservation } from '../vcs/turn-file-baseline';
import { projectToolOutcome, safeToolOutcome } from './turn-tool-outcome-projection';
export type { CommunicationDependencies } from './instance-communication.types';
const logger = getLogger('InstanceCommunication');
export class InstanceCommunicationManager extends EventEmitter {
  private settings = getSettingsManager();
  private outputStorage = getOutputStorageManager();
  private hookManager = getHookManager();
  private deps: CommunicationDependencies;
  private continuityInputQueue = new InstanceContinuityInputQueue();
  private queuedInputHandoff = new InstanceQueuedInputHandoff();
  private toolResultProcessor: InstanceToolResultProcessor;
  private interruptedInstances = new Set<string>();
  private readonly completionTasks = new InstanceCompletionTasks(id => this.deps.getInstance(id)?.parentId);

  private circuitBreakers = new InstanceCommunicationCircuitBreakers();
  private overflow = new InstanceCommunicationOverflowTracker();
  private inputFailureScopes: InstanceInputFailureScopes;
  private overflowPolicy = new InstanceCommunicationOverflowPolicy(this.overflow, {
    getCompactContext: () => this.deps.compactContext,
    addToOutputBuffer: (inst, msg) => this.addToOutputBuffer(inst, msg),
    emitOutput: (id, msg) => this.emit('output', { instanceId: id, message: msg }),
    transitionInstanceStatus: (inst, status) => this.transitionInstanceStatus(inst, status),
    queueUpdate: (id, status) => this.deps.queueUpdate(id, status),
    getAdapter: (id) => this.deps.getAdapter(id),
    resetCircuitBreaker: (id) => this.resetCircuitBreaker(id),
  });

  /**
   * Monotonic count of estimate-vs-actual telemetry samples recorded, used only
   * to throttle the periodic drift log. NOT the retained-sample count (that is
   * bounded in {@link TokenCounter}), so this keeps incrementing and the log
   * cadence stays correct instead of firing on every turn once the buffer fills.
   */
  private estimationSampleCount = 0;

  // Repeated error suppression
  private lastErrorContent = new Map<string, { content: string; count: number }>();

  constructor(deps: CommunicationDependencies) {
    super();
    this.deps = deps;
    this.inputFailureScopes = new InstanceInputFailureScopes(deps.getInstance, deps.getAdapter);
    this.toolResultProcessor = new InstanceToolResultProcessor({
      captureContextEvidenceToolResult: deps.captureContextEvidenceToolResult,
      getContextEvidenceMode: deps.getContextEvidenceMode,
      createSnapshot: deps.createSnapshot,
      getDiffTracker: deps.getDiffTracker,
      hookManager: this.hookManager,
    });
  }

  private getMessageTurnId(message: OutputMessage): string | undefined {
    const turnId = message.metadata?.['turnId'];
    return typeof turnId === 'string' ? turnId : undefined;
  }

  /** Stops an instance whose CLI reported context overflow with no recovery owner. */
  private stopForOutputOverflow(instanceId: string, instance: Instance, message?: OutputMessage): void {
    // Force the instance to stop — don't let the CLI keep retrying. Stop first,
    // so the notice below never claims a stop the lifecycle refused.
    const alreadyStopped = instance.status === 'error' || instance.status === 'terminated';
    if (!alreadyStopped) {
      try {
        this.transitionInstanceStatus(instance, 'error');
      } catch (err) {
        if (err instanceof IllegalTransitionError) {
          // A lifecycle-owned status (hibernating, superseded, ...) settles itself.
          // Callers include a send's success path, which must not turn into a failure.
          logger.warn('Context-overflow stop rejected by the lifecycle state machine — ignoring', {
            instanceId,
            from: instance.status,
          });
          if (message) {
            this.addToOutputBuffer(instance, message, { countAsProcessOutput: true });
            this.emit('output', { instanceId, message });
          }
          return;
        }
        // The lifecycle sets the status before notifying listeners, so a failing
        // listener can leave the instance stopped: finish the stop in that case.
        if (instance.status !== 'error') throw err;
        logger.error('Status listener failed while stopping for context overflow', undefined, { instanceId, ...errorDiagnostic(err) });
        this.markTurnInactiveIfSettled(instance, 'error');
      }
    }

    // Only show the first occurrence; suppress duplicates
    if (!this.overflow.hasSeen(instanceId)) {
      this.overflow.markSeen(instanceId);
      if (message) {
        this.addToOutputBuffer(instance, message, { countAsProcessOutput: true });
        this.emit('output', { instanceId, message });
      }

      // Add guidance message
      const guidanceMessage: OutputMessage = {
        id: generateId(),
        timestamp: Date.now(),
        type: 'system',
        content: 'The conversation is too long for the model, so the session stopped. Start a new session, or hand big tasks to helper agents.',
        metadata: { contextOverflow: true, fatal: true }
      };
      this.addToOutputBuffer(instance, guidanceMessage);
      this.emit('output', { instanceId, message: guidanceMessage });
    }

    if (!alreadyStopped) {
      this.deps.queueUpdate(instanceId, 'error');
      this.forceCleanupAdapter(instanceId).catch((err) => {
        logger.error('Failed to cleanup adapter after context overflow', undefined, { instanceId, ...errorDiagnostic(err) });
      });
    }
  }

  private reconcileCompletedCodexContent(
    instance: Instance,
    response: CliResponse,
    adapterGeneration: number,
  ): void {
    const canonicalContent = response.content;
    if (!canonicalContent?.trim()) {
      return;
    }

    for (let index = instance.outputBuffer.length - 1; index >= 0; index--) {
      const candidate = instance.outputBuffer[index];
      if (
        candidate.type !== 'assistant'
        || candidate.metadata?.['adapterGeneration'] !== adapterGeneration
        || typeof candidate.metadata?.['streaming'] !== 'boolean'
      ) {
        continue;
      }

      const visibleContent = candidate.content ?? '';
      if (
        !visibleContent.trim()
        || canonicalContent.length <= visibleContent.length
        || !canonicalContent.startsWith(visibleContent)
      ) {
        return;
      }

      logger.warn('Repairing truncated Codex output from canonical completion', {
        instanceId: instance.id,
        messageId: candidate.id,
        visibleLength: visibleContent.length,
        canonicalLength: canonicalContent.length,
      });
      this.addToOutputBuffer(instance, {
        ...candidate,
        content: canonicalContent,
        metadata: {
          ...candidate.metadata,
          streaming: false,
          accumulatedContent: canonicalContent,
          completionReconciled: true,
        },
      });
      return;
    }
  }

  /**
   * §3.2: Surface a definitive invalid/expired session as a TYPED system notice
   * (carried in `metadata.notice`) instead of leaving the raw provider error
   * text in the message stream. The renderer can key off `notice.kind` to show
   * a clear banner with honest recovery actions rather than a cryptic error.
  * Emitted once per blacklist transition (callers guard on the transition).
  */
  /** Add a line to the session's transcript and show it. */
  private postTranscriptNotice(instance: Instance, notice: OutputMessage): void {
    this.addToOutputBuffer(instance, notice);
    this.emit('output', { instanceId: instance.id, message: notice });
  }

  private emitInvalidSessionNotice(instanceId: string, instance: Instance): void {
    const message = createInvalidSessionNotice(instance, generateId(), Date.now());
    this.addToOutputBuffer(instance, message);
    this.emit('output', { instanceId, message });
  }

  private withRuntimeMetadata(
    message: OutputMessage,
    adapterGeneration: number,
    turnId?: string,
  ): OutputMessage {
    return {
      ...message,
      // History, recovery and the renderer all key on these; an adapter that
      // omits them must not leave an unreadable message in the transcript.
      id: typeof message.id === 'string' && message.id ? message.id : generateId(),
      timestamp: Number.isFinite(message.timestamp) ? message.timestamp : Date.now(),
      metadata: {
        ...message.metadata,
        adapterGeneration,
        ...(turnId ? { turnId } : {}),
      },
    };
  }
  /**
   * Record per-turn provider token usage into the cost tracker.
   *
   * This is the seam that makes live spend actually flow somewhere: the cost
   * tracker's `recordUsage` had no runtime caller, so budget alerts, the cost
   * analytics page, and the action/cost circuit breaker (which keys off the
   * `cost-recorded` event) never saw real usage. Each completed turn carries an
   * authoritative `CliResponse.usage`; we route it through the shared
   * {@link normalizeUsage} entry point (covering the 15+ provider field
   * conventions) and record one cost entry per turn.
   *
   * Provider-supplied cost (e.g. Claude's `total_cost_usd`) is trusted when
   * present. Fail-soft by design — cost accounting must never break the
   * turn-complete path.
   */
  private recordCompletionCost(instanceId: string, instance: Instance, response: CliResponse, identity?: CompletionCostIdentity): void {
    const publish = (): void => this.deps.queueUpdate(instanceId, instance.status, instance.contextUsage);
    // A completion whose usage is still settling publishes once it is booked, not before.
    if (recordCompletionCostImpl(instanceId, instance, response, publish, identity)) publish();
  }

  /**
   * Feed an estimate-vs-actual token telemetry sample from a completed turn.
   *
   * A completion's `content` is the exact text the provider tokenized into
   * `usage.outputTokens`, so the (text, actual-output-tokens) pair is clean —
   * this is the one place a genuinely-paired sample is available. Turns that
   * carry tool calls are skipped: their `output_tokens` include tool-call /
   * structured-output tokens NOT present in `content`, which would skew the pair.
   *
   * Pure observability — this never mutates token counts (it does NOT enable or
   * feed calibration). It records the heuristic estimator's real-world drift so
   * the accuracy of {@link TokenCounter} is measurable. Fail-soft by design.
   *
   * LT-100 guard: `response.usage.outputTokens` must be a real provider
   * measurement here. When `isEstimated` is set (ACP turns whose server sent
   * no usage), `outputTokens` is itself `estimateTokens(response.content)` —
   * feeding it back in as "actual" would compare the heuristic against
   * itself and silently corrupt the calibration with a perfect, fake sample.
   */
  private recordEstimationTelemetry(instance: Instance, response: CliResponse): void {
    const sampleCount = { value: this.estimationSampleCount };
    recordEstimationTelemetryImpl(instance, response, sampleCount);
    this.estimationSampleCount = sampleCount.value;
  }

  private recordResponse(instanceId: string, hasContent: boolean): boolean {
    return this.circuitBreakers.recordResponse(instanceId, hasContent);
  }

  /**
   * Check if circuit is currently tripped for an instance
   */
  isCircuitTripped(instanceId: string): boolean {
    return this.circuitBreakers.isTripped(instanceId);
  }

  /**
   * Manually reset circuit breaker for an instance
   */
  resetCircuitBreaker(instanceId: string): void {
    this.circuitBreakers.reset(instanceId);
  }

  /**
   * Clean up circuit breaker state for an instance
   */
  cleanupCircuitBreaker(instanceId: string): void {
    this.queuedInputHandoff.clear(instanceId);
    this.circuitBreakers.delete(instanceId);
    this.overflow.cleanup(instanceId);
    this.inputFailureScopes.cleanup(instanceId);
    this.continuityInputQueue.cleanup(instanceId);
    this.lastErrorContent.delete(instanceId);
    this.toolResultProcessor.cleanup(instanceId);
    clearToolOutcomes(instanceId); // LT-196: already archived by now.
    getInstanceAsyncWorkRegistry().clearInstance(instanceId);
  }

  cleanupToolResultDedup(instanceId: string): void {
    this.toolResultProcessor.cleanupDedup(instanceId);
  }

  private transitionInstanceStatus(instance: Instance, status: InstanceStatus): void {
    if (instance.status === status) {
      this.markTurnInactiveIfSettled(instance, status);
      return;
    }

    const wasWorking = ACTIVE_CHILD_TURN_STATUSES.has(instance.status);
    if (this.deps.transitionState) {
      this.deps.transitionState(instance, status);
      this.markTurnInactiveIfSettled(instance, status, wasWorking);
      return;
    }

    instance.status = status;
    this.markTurnInactiveIfSettled(instance, status, wasWorking);
  }

  /**
   * `wasWorking`: the session was busy just before this status. Providers that report no turn id (Claude)
   * never have an `activeTurnId`, so that is the only sign a turn just ended; without it their last
   * outcome stayed on whatever an earlier interrupt set (LT-1155).
   */
  private markTurnInactiveIfSettled(instance: Instance, status: InstanceStatus, wasWorking = false): void {
    const isReadyForInput = CHILD_TURN_COMPLETE_STATUSES.has(status);
    const turnWasActive = Boolean(instance.activeTurnId) || wasWorking;

    if (isReadyForInput || isInstanceSettledStatus(status)) {
      instance.activeTurnId = undefined;
    }

    if (isReadyForInput && turnWasActive) {
      const outcome = resolveSettledTurnOutcome(instance);
      instance.lastTurnOutcome = outcome;
      getOrCreateTurnSupervisor(instance.id).recordTurnEnd(outcome);
    }

    if (isReadyForInput && instance.interruptPhase === 'completed') {
      instance.interruptPhase = undefined;
      instance.interruptRequestId = undefined;
      instance.interruptRequestedAt = undefined;
    }
  }

  private transitionAdapterStatus = (instanceId: string, instance: Instance, status: InstanceStatus): InstanceStatus =>
    transitionQueuedAdapterStatus(instanceId, instance, status, (target, next) => this.transitionInstanceStatus(target, next));

  private shouldNotifyChildTurnCompleted(
    instance: Instance,
    previousStatus: InstanceStatus,
    nextStatus: InstanceStatus,
  ): boolean {
    return Boolean(
      instance.parentId
      && this.deps.onChildExit
      && ACTIVE_CHILD_TURN_STATUSES.has(previousStatus)
      && CHILD_TURN_COMPLETE_STATUSES.has(nextStatus)
    );
  }

  /** `heldOutput` settles once output queued before the child finished (a report_result among it) is handled (LT-1293). */
  private notifyChildFinished(instanceId: string, instance: Instance, exitCode: number | null, heldOutput: Promise<void> | undefined): void {
    try {
      const result = heldOutput
        ? heldOutput.then(() => this.deps.onChildExit?.(instanceId, instance, exitCode))
        : this.deps.onChildExit?.(instanceId, instance, exitCode);
      Promise.resolve(result).catch((error: unknown) => {
        logger.error('Failed to notify parent about a finished child', undefined, {
          ...errorDiagnostic(error),
          instanceId,
          parentId: instance.parentId,
        });
      });
    } catch (error) {
      logger.error('Failed to notify parent about a finished child', undefined, {
        ...errorDiagnostic(error),
        instanceId,
        parentId: instance.parentId,
      });
    }
  }

  queueContinuityPreamble(instanceId: string, preamble: string, options: ContinuityPreambleOptions = { userOnly: false }): void {
    this.continuityInputQueue.queueContinuity(instanceId, preamble, options);
  }

  queueRetrievedContext(instanceId: string, context: string, retrievedContextTokens: number | null = null): void {
    this.continuityInputQueue.queueRetrievedContext(instanceId, context, retrievedContextTokens);
  }

  /** History sent straight to the adapter (with any images) rides with the next input until the model replies. */
  holdContinuityUntilAnswered(instanceId: string, text: string, attachments?: FileAttachment[]): void {
    this.continuityInputQueue.holdUntilAnswered(instanceId, text, attachments);
  }

  private emitAttachmentDropWarnings(
    instanceId: string,
    instance: Instance,
    adapterName: string,
    attachments: FileAttachment[],
  ): void {
    const warnings = buildUnsupportedAttachmentWarnings(adapterName, attachments);
    for (const warning of warnings) {
      this.addToOutputBuffer(instance, warning);
      this.emit('output', { instanceId, message: warning });
    }
  }

  /**
   * Attempt to park a regular session on a provider rate/usage limit.
   * Shared by two turn-outcome paths that both need it: the adapter's
   * `on('error')` event, and a thrown `sendInput()` rejection (the Codex
   * app-server path — it fails the turn by rejecting the promise rather than
   * emitting `'error'`, so the event hook never fires for it). Returns `true`
   * when the turn was handled — parked fresh, or a send arrived while already
   * parked — and the caller should stop instead of surfacing a normal error.
   */
  private tryParkOnProviderLimit(
    instanceId: string,
    instance: Instance,
    adapter: CliAdapter,
    error: unknown,
    errorMessage: string,
    resumePrompt?: string,
  ): boolean {
    return tryParkOnProviderLimitImpl(
      {
        onProviderLimitTurn: this.deps.onProviderLimitTurn,
        getResumePrompt: (id) => resumePrompt ?? this.overflow.getResumePrompt(id),
        addToOutputBuffer: (inst, msg) => this.addToOutputBuffer(inst, msg),
        emitOutput: (id, msg) => this.emit('output', { instanceId: id, message: msg }),
        transitionInstanceStatus: (inst, status) => this.transitionInstanceStatus(inst, status),
        queueUpdate: (id, status, contextUsage) => this.deps.queueUpdate(id, status, contextUsage),
      },
      instanceId,
      instance,
      adapter,
      error,
      errorMessage,
    );
  }

  /**
   * Provider-limit handling for a turn dispatched straight to the adapter,
   * outside sendInput() — the create-time initial prompt. Without it an
   * automation's first turn skipped both the known-limit preflight and the
   * park/account-failover funnel. `holdBeforeSend` returns true when a known
   * limit took the turn; `handleSendError` when a limit error was parked or
   * handed to an account switch. `prompt` is the turn to re-send.
   */
  readonly providerLimitGateForDirectTurn = {
    holdBeforeSend: (instance: Instance, prompt: string): boolean => {
      try {
        return shouldSkipKnownProviderLimitDispatch(this.deps.checkKnownProviderLimitBeforeSend, {
          instanceId: instance.id,
          provider: instance.provider,
          model: instance.currentModel ?? null,
          prompt,
        });
      } catch (error) {
        // An unreadable ledger must not cost the session its first turn; the
        // send-error funnel still catches a real limit.
        logger.warn('Known provider-limit preflight failed; sending the turn', {
          instanceId: instance.id,
          ...errorDiagnostic(error),
        });
        return false;
      }
    },
    handleSendError: (instance: Instance, adapter: CliAdapter, error: unknown, prompt: string): boolean =>
      this.tryParkOnProviderLimit(
        instance.id,
        instance,
        adapter,
        error,
        error instanceof Error ? error.message : String(error),
        prompt,
      ),
  };

  /**
   * Flags a failed turn whose text reads as a provider sign-out, so the
   * auth-repair handler can confirm it with a live probe and offer a repair.
   * Purely additive: the caller still surfaces the error and still errors the
   * instance, so a false positive costs a stray banner, never a swallowed
   * failure.
   */
  private reportAuthFailureTurn(instanceId: string, error: unknown): void {
    reportAuthFailureTurn(this.deps, id => this.overflow.getLastSent(id), instanceId, error);
  }

  // ============================================
  // Message Sending
  // ============================================

  /**
   * Send input to an instance.
   *
   * `options.autoContinuation`: when true, the token-budget gate hard-blocks
   * at >=90% context (intended for future agentic auto-continuation loops).
   * When false/undefined (user-typed input), the gate becomes a non-blocking
   * warning: the user sees a system message advising a new conversation, but
   * the message is still delivered to the CLI.
   */
  async sendInput(
    instanceId: string,
    message: string,
    attachments?: FileAttachment[],
    contextBlock?: string | null,
    options?: Pick<InstanceSendInputOptions, 'autoContinuation' | 'automatedInput' | 'queuedAdmissionId' | 'signal' | 'beforeProviderDispatch' | 'onProviderInputDelivered' | 'turnCostTag' | 'assertProviderDispatchCurrent' | 'internalSource' | 'providerNativeCommandId' | 'crossSessionSourceId' | 'inputMessageId' | 'inputContextDelivery'>,
  ): Promise<void> {
    getWorkAdmission().assertNotInMaintenance();
    await waitForGlobalPauseInput(instanceId, options);
    throwIfInstanceInputAborted(options?.signal);
    let baselineReservation: TurnBaselineDispatchReservation | undefined;
    const dispatch = () => runWithGlobalPauseInput(instanceId, options, async () => {
      await baselineReservation?.release();
      baselineReservation = await getTurnFileBaselineService().beforeDispatch(instanceId, instance!, deferredDispatch && !committed);
      throwIfInstanceInputAborted(options?.signal);
      getWorkAdmission().assertNotInMaintenance();
      return deferredDispatch
      ? adapter!.sendInput(finalMessage, attachments, { internalSource: options?.internalSource, dispatch: inputDispatch })
      : options?.internalSource
        ? adapter!.sendInput(finalMessage, attachments, { internalSource: options.internalSource })
        : adapter!.sendInput(finalMessage, attachments);
    });
    logger.info('sendInput called', { instanceId, autoContinuation: options?.autoContinuation === true });
    const instance = this.deps.getInstance(instanceId);
    let adapter = this.deps.getAdapter(instanceId);

    logger.info('sendInput state check', { instanceId, instanceExists: !!instance, adapterExists: !!adapter, status: instance?.status });

    // Check instance exists first
    if (!instance) {
      logger.error('Instance not found in state', undefined, { instanceId });
      throw new Error(`Instance ${instanceId} not found`);
    }

    // Check instance status for better error messages
    if (instance.status === 'error') {
      throw new Error(`Instance ${instanceId} is in error state and cannot accept input`);
    }

    if (instance.status === 'terminated') {
      throw new Error(`Instance ${instanceId} has been terminated`);
    }

    const isInterruptRecoveryState =
      instance.status === 'respawning'
      || instance.status === 'interrupting'
      || instance.status === 'cancelling'
      || instance.status === 'interrupt-escalating';

    // If the instance is interrupting or respawning, wait for it to finish
    // rather than rejecting. The renderer has queued the message and we should
    // deliver it once the new adapter is ready (inspired by t3code's pattern
    // of only accepting input when session status === "ready").
    if (isInterruptRecoveryState && instance.respawnPromise) {
      logger.info('sendInput: instance is recovering from interrupt, waiting before send', {
        instanceId,
        status: instance.status,
      });
      // A5/A6: Capture the adapter generation BEFORE the await.  After the
      // wait we always re-fetch the adapter to guarantee we send to the
      // replacement (not the pre-respawn one).
      const adapterGenerationBefore = instance.adapterGeneration;
      const respawnTimeout = new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('Instance interrupt recovery timed out after 30s')), 30_000)
      );
      await Promise.race([instance.respawnPromise, respawnTimeout]);
      // After respawn, re-check status — it may have gone to 'error'.
      // Cast via string to bypass TS narrowing (status was mutated during await).
      const postRespawnStatus = instance.status as string;
      if (postRespawnStatus === 'error' || postRespawnStatus === 'failed' || postRespawnStatus === 'cancelled') {
        throw new Error(`Instance ${instanceId} failed to recover after interrupt`);
      }
      if (postRespawnStatus === 'terminated') {
        throw new Error(`Instance ${instanceId} was terminated during interrupt recovery`);
      }
      // A6: Always re-fetch the adapter after respawn — the old reference in
      // `adapter` may point to the now-dead pre-respawn process.
      const adapterAfterRespawn = this.deps.getAdapter(instanceId);
      if (adapterAfterRespawn !== null && adapterAfterRespawn !== undefined) {
        adapter = adapterAfterRespawn;
      }
      if (instance.adapterGeneration !== adapterGenerationBefore) {
        logger.info('sendInput: adapter replaced during respawn (generation fence)', {
          instanceId,
          oldGeneration: adapterGenerationBefore,
          newGeneration: instance.adapterGeneration,
        });
      }
      logger.info('sendInput: interrupt recovery complete, proceeding with send', { instanceId, status: postRespawnStatus });
    } else if (isInterruptRecoveryState) {
      throw new Error(`Instance ${instanceId} is recovering from interrupt. Please wait for it to be ready.`);
    }

    // Now check adapter
    if (!adapter) {
      logger.error('No adapter found for instance', undefined, { instanceId, status: instance.status });
      // Instance exists but adapter is missing - this is a bug state
      // Mark instance as error to prevent further confusion
      this.transitionInstanceStatus(instance, 'error');
      this.deps.queueUpdate(instanceId, 'error');
      throw new Error(`Instance ${instanceId} is in an inconsistent state (no adapter). Please restart the instance.`);
    }

    if (this.deps.refreshAdapterRuntimeConfig) {
      await this.deps.refreshAdapterRuntimeConfig(instanceId);
      throwIfInstanceInputAborted(options?.signal);
      adapter = this.deps.getAdapter(instanceId);
      if (!adapter) {
        logger.error('Adapter disappeared after runtime config refresh', undefined, {
          instanceId,
          status: instance.status,
        });
        this.transitionInstanceStatus(instance, 'error');
        this.deps.queueUpdate(instanceId, 'error');
        throw new Error(`Instance ${instanceId} lost its adapter while refreshing runtime config. Please restart the instance.`);
      }
    }

    // Validate that the final message will be non-empty.
    // Empty user messages get stored in CLI session history and cause
    // API 400 "user messages must have non-empty content" on --resume.
    const hasAttachments = attachments && attachments.length > 0;
    if (!message.trim() && !contextBlock?.trim() && !hasAttachments) {
      throw new Error('Cannot send empty message: no text content and no attachments');
    }

    if (options?.queuedAdmissionId) await assertQueuedInputProviderReady(instanceId, options);
    if (!options?.queuedAdmissionId && shouldSkipKnownProviderLimitDispatch(this.deps.checkKnownProviderLimitBeforeSend, {
      instanceId,
      provider: instance.provider,
      model: instance.currentModel ?? null,
      prompt: message, autoContinuation: options?.autoContinuation,
      resumeTurn: { message, attachments, contextBlock, internalSource: options?.internalSource,
        inputMessageId: options?.inputMessageId, inputContextDelivery: options?.inputContextDelivery },
    })) {
      logger.info('Skipped adapter dispatch because the provider has an active known limit', { instanceId });
      return;
    }
    const preparedContext = options?.providerNativeCommandId ? { contextBlock: null, attachments, commit: () => undefined } : this.continuityInputQueue.prepare(instanceId, contextBlock, attachments,
      options?.internalSource ? 'internal' : isAutomaticInstanceInput(options) ? 'automated' : 'user');
    const finalContextBlock = preparedContext.contextBlock;
    attachments = preparedContext.attachments;
    const queuedTokens = 'retrievedContextTokens' in preparedContext ? preparedContext.retrievedContextTokens : undefined;
    const inputContextDelivery: InputContextDelivery | undefined = options?.inputContextDelivery
      ?? (options?.inputMessageId && queuedTokens !== undefined
        ? { messageId: options.inputMessageId, deliveryId: generateId(), tokens: queuedTokens } : undefined);

    const isAutoContinuation = options?.autoContinuation === true;
    const finalMessageBase = finalContextBlock ? `${finalContextBlock}\n\n${message}` : message;
    const finalMessage = options?.providerNativeCommandId ? message : applyPlanModeTurnHint(instance, finalMessageBase, isAutoContinuation);
    await assertInstanceLifecycleHookAllowed(
      'PreSampling',
      instance,
      {
        userPrompt: message,
        content: finalMessage,
        estimatedTokens: instance.contextUsage?.inputTokens ?? instance.contextUsage?.used,
      },
      this.hookManager,
    );
    throwIfInstanceInputAborted(options?.signal);

    // Budget gate: silent. Never throws a message at the user; the CLI
    // handles its own context and the CompactionCoordinator auto-compacts
    // at 80/95% thresholds. For auto-continuation loops we still hard-block
    // (runaway protection), but silently. An arrived email the session asked for goes through like typed input.
    const budgetTracker = this.deps.getBudgetTracker?.(instanceId);
    if (budgetTracker) {
      const contextUsage = this.deps.getContextUsage?.(instanceId);
      const turnTokens = contextUsage?.used ?? 0;
      const contextTotal = contextUsage?.total;
      const budgetCheck = budgetTracker.checkBudget({
        turnTokens,
        totalBudget: contextTotal && contextTotal > 0 ? contextTotal : undefined,
      });

      if (budgetCheck.action === BudgetAction.STOP && isAutoContinuation && options?.internalSource !== 'mail-match') {
        logger.warn('[BUDGET_GATE] hard-block (auto-continuation)', {
          instanceId,
          reason: budgetCheck.reason,
          turnTokens,
          contextTotal,
          fillPercentage: budgetCheck.fillPercentage,
        });
        // Clear the renderer's optimistic 'busy' so the UI does not hang.
        this.deps.queueUpdate(instanceId, 'idle', instance.contextUsage);
        return;
      }

      if (budgetCheck.action === BudgetAction.STOP) {
        logger.info('[BUDGET_GATE] high context on user input — letting CLI handle', {
          instanceId,
          turnTokens,
          contextTotal,
          fillPercentage: budgetCheck.fillPercentage,
        });
        // Background compaction is already coordinated by
        // CompactionCoordinator.onContextUpdate at 80/95% thresholds — but
        // only for adapters that can actually DO something about it. An
        // adapter with `compactionProof: 'none'` has no native compaction
        // AND no local transcript to build a restart-summary from
        // (`transcriptControl: 'none'`), so nothing ever runs and this
        // instance's usage can climb far past 100% completely silently
        // (observed: a copilot-acp session at 829% of its reported budget).
        // Worse, `sameThreadContinuation: false` means the provider's own
        // backend is not guaranteed to keep serving the same thread once
        // its real limit is hit — it can silently start a fresh one, which
        // reads to the user as "the session lost all context" with zero
        // warning. Surface that risk instead of staying silent.
        const capabilities = adapter instanceof BaseCliAdapter
          ? adapter.getContextCapabilities()
          : undefined;
        if (capabilities?.compactionProof === 'none' && !capabilities.sameThreadContinuation) {
          const adapterName = adapter instanceof BaseCliAdapter ? adapter.getName() : 'This provider';
          logger.warn('[BUDGET_GATE] high context with no compaction mechanism and no continuation guarantee', {
            instanceId,
            turnTokens,
            contextTotal,
            fillPercentage: budgetCheck.fillPercentage,
          });
          const warning: OutputMessage = {
            id: generateId(),
            type: 'system',
            content:
              `${adapterName} context usage is critically high (${Math.round(budgetCheck.fillPercentage)}% ` +
              'of budget) and this provider cannot compact or guarantee it will keep the same session ' +
              'thread. It may silently lose earlier context on this turn. Consider starting a fresh ' +
              'session for further work.',
            timestamp: Date.now(),
          };
          instance.outputBuffer.push(warning);
          this.emit('output', { instanceId, message: warning });
        }
        // No early return — the CLI still gets the turn either way.
      }
    }

    // Pre-validate attachments against adapter capabilities
    if (attachments && attachments.length > 0 && adapter instanceof BaseCliAdapter) {
      const caps = adapter.getCapabilities();
      const imageAttachments = attachments.filter(a => a.type.startsWith('image/'));
      const fileAttachments = attachments.filter(a => !a.type.startsWith('image/'));

      if (imageAttachments.length > 0 && !caps.vision) {
        const adapterName = adapter.getName();
        const warning: OutputMessage = {
          id: generateId(),
          type: 'system',
          content: `${adapterName} can't take image attachments, so ${imageAttachments.length} image${imageAttachments.length === 1 ? ' was' : 's were'} left out.`,
          timestamp: Date.now(),
        };
        instance.outputBuffer.push(warning);
        this.emit('output', { instanceId, message: warning });
        // Filter out images, keep file attachments
        attachments = fileAttachments.length > 0 ? fileAttachments : undefined;
      }

      if (fileAttachments.length > 0 && !caps.fileAccess) {
        const adapterName = adapter.getName();
        const warning: OutputMessage = {
          id: generateId(),
          type: 'system',
          content: `${adapterName} can't take file attachments, so ${fileAttachments.length} file${fileAttachments.length === 1 ? ' was' : 's were'} left out.`,
          timestamp: Date.now(),
        };
        instance.outputBuffer.push(warning);
        this.emit('output', { instanceId, message: warning });
        attachments = imageAttachments.length > 0 && caps.vision ? imageAttachments : undefined;
      }
    }

    getWorkAdmission().assertNotInMaintenance();
    await waitForGlobalPauseInput(instanceId, options);
    logger.info('Sending message to adapter');
    // Observe admitted sends; commit context and watchdog state only while dispatch remains eligible.
    const receipt = createInstanceInputReceipt(instanceId, () => ({ message: finalMessage, attachments, contextBlock: finalContextBlock }), options?.queuedAdmissionId, () => {
      if (committed) options?.onProviderInputDelivered?.();
      if (inputContextDelivery) this.emit('input-context-delivered', { instanceId, ...inputContextDelivery });
    });
    let committed = false;
    const deferredDispatch = adapter instanceof BaseCliAdapter || adapter instanceof RemoteCliAdapter;
    const deferReceipt = Boolean(options?.queuedAdmissionId || options?.signal || options?.beforeProviderDispatch || options?.assertProviderDispatchCurrent || isAutomaticInstanceInput(options));
    const commitDispatch = (): void => {
      throwIfInstanceInputAborted(options?.signal);
      if (committed) return;
      baselineReservation?.activate();
      options?.beforeProviderDispatch?.();
      receipt.record();
      throwIfInstanceInputAborted(options?.signal);
      committed = true;
      // Set at commit, not delivery: some adapters return only after the turn completes.
      setTurnCostTag(instanceId, options?.turnCostTag);
      noteTurnStart(instanceId, turnStartLabel(options));
      // A finished interrupt belongs to the turn it stopped. It is marked 'completed' after that turn's idle,
      // so it would still be there when this new turn settles and be read as this turn's own stop (LT-1155).
      if (instance.interruptPhase === 'completed') {
        instance.interruptPhase = undefined;
        instance.interruptRequestId = undefined;
        instance.interruptRequestedAt = undefined;
      }
      preparedContext.commit();
      this.overflow.rememberLastSent(instanceId, { message, attachments, contextBlock: finalContextBlock, internalSource: options?.internalSource, inputMessageId: options?.inputMessageId, inputContextDelivery }, !isAutomaticInstanceInput(options) ? instance.requestCount : undefined);
      this.overflow.rememberDispatch(instanceId, inputDispatch, finalMessage);
      // Cancelled admissions keep a failed receipt without consuming context or starting watchdog state.
      if (this.deps.createSnapshot) {
        const name = `Before: ${message.slice(0, 50)}`;
        try {
          this.deps.createSnapshot(instanceId, name, undefined, 'checkpoint');
        } catch (err) {
          logger.debug('Failed to create checkpoint snapshot', { instanceId, ...errorDiagnostic(err) });
        }
      }
      this.toolResultProcessor.resetAutonomousCount(instanceId);
      this.deps.onToolStateChange?.(instanceId, 'generating');
    };
    const failureScope = this.inputFailureScopes.open(instance, adapter, options?.signal);
    const inputDispatch = createInstanceAdapterInputDispatch(instance, adapter, options, () => {
      commitDispatch();
      failureScope.activate();
    }, () => receipt.delivered(), this.deps.getInstance, this.deps.getAdapter);
    try {
      // Ordinary attempts retain failed receipts even when provider setup rejects before native dispatch.
      if (!deferReceipt) receipt.record();
      if (!deferredDispatch) {
        commitDispatch();
        failureScope.activate();
      }
      await dispatch();
      logger.info('Message sent to adapter');
      receipt.delivered();
      // A printed overflow whose send still succeeded has no failure owner.
      if (failureScope.overflowOutput && !failureScope.hasRecovery && failureScope.isCurrent()) {
        // The send is already delivered: a failed stop must not reach the
        // send-failure catch below, which would compact and resend it.
        try {
          this.stopForOutputOverflow(instanceId, instance);
        } catch (error) {
          logger.error('Context-overflow stop failed after a delivered send', undefined, { instanceId, ...errorDiagnostic(error) });
        }
      }
    } catch (initialError) {
      receipt.failed(initialError);
      if (options?.autoContinuation && initialError instanceof Error && initialError.name === 'AbortError') return;
      const eventRecovery = await failureScope.joinRejected(receipt.delivered);
      if (eventRecovery === 'handled') return;
      if (eventRecovery === 'failed') throw initialError;
      let sendError = initialError;
      if (attachments?.length && isUnsupportedOrchestratorAttachmentError(sendError)) {
        if (options?.queuedAdmissionId && !message.trim()) {
          await runWithGlobalPauseInput(instanceId, options, async () => {
            assertGlobalPauseInputCurrent(instanceId, options);
            inputDispatch.assertCurrent?.();
            receipt.record();
            receipt.failed(initialError);
            this.emitAttachmentDropWarnings(instanceId, instance, adapter.getName(), attachments!);
          });
        } else this.emitAttachmentDropWarnings(instanceId, instance, adapter.getName(), attachments);
        attachments = undefined;
        this.overflow.rememberLastSent(instanceId, { message, attachments, contextBlock: finalContextBlock, internalSource: options?.internalSource, inputMessageId: options?.inputMessageId, inputContextDelivery }, !isAutomaticInstanceInput(options) ? instance.requestCount : undefined);

        if (!message.trim()) {
          logger.info('Dropped unsupported attachments from empty user input; skipping adapter retry', {
            instanceId,
            adapter: adapter.getName(),
          });
          this.deps.onToolStateChange?.(instanceId, 'idle');
          this.deps.queueUpdate(instanceId, instance.status, instance.contextUsage);
          return;
        }

        try {
          throwIfInstanceInputAborted(options?.signal);
          if (inputDispatch.runInputRetry) await inputDispatch.runInputRetry('unsupported-attachments', dispatch);
          else await dispatch();
          receipt.delivered();
          logger.info('Message sent to adapter after dropping unsupported attachments', {
            instanceId,
            adapter: adapter.getName(),
          });
          return;
        } catch (retryError) {
          if (options?.autoContinuation && retryError instanceof Error && retryError.name === 'AbortError') return;
          sendError = retryError;
        }
      }

      // Check if this is a context overflow error thrown from sendInput.
      // The adapter's on('error') handler won't fire for thrown errors,
      // so we must handle context overflow recovery inline.
      const errorMsg = sendError instanceof Error ? sendError.message : String(sendError);
      const classifyOverflow = (errorText: string) => classifyContextOverflow({
        errorText,
        promptTokens: instance.contextUsage?.inputTokens ?? instance.contextUsage?.used,
        contextWindowTokens: instance.contextUsage?.total,
      });
      // An exec CLI may reject with a bare exit code after printing the overflow.
      // A stopped or superseded send leaves it to whatever now owns the instance.
      const printedOverflow = failureScope.isCurrent() ? failureScope.overflowOutput : undefined;
      let overflowEvidence = classifyOverflow(errorMsg);
      let overflowText = errorMsg;
      if (!overflowEvidence.matched && printedOverflow) {
        overflowEvidence = classifyOverflow(printedOverflow);
        overflowText = printedOverflow;
      }

      if (overflowEvidence.matched && this.deps.compactContext) {
        const handled = await this.overflowPolicy.recoverSendInputOverflow({
          instanceId,
          instance,
          errorText: overflowText,
          message,
          attachments,
          contextBlock: finalContextBlock,
          internalSource: options?.internalSource,
          adapter,
          finalMessage,
          dispatch: inputDispatch,
          onRetryDelivered: receipt.delivered,
          extraFields: { reason: overflowEvidence.reason, detail: overflowEvidence.detail },
        });
        if (handled) return;
      }

      // Regular-session provider-limit auto-resume (opt-in). Some adapters
      // (Codex app-server) fail a throttled turn by rejecting sendInput()
      // directly rather than emitting 'error' — the on('error') hook never
      // fires for it. Catch that here too so the park still runs instead of
      // the instance falling into 'error'.
      //
      // Captured adapter events join their existing recovery above. Only a
      // rejection with no event-owned recovery reaches this fallback owner.
      if (this.tryParkOnProviderLimit(instanceId, instance, adapter, sendError, errorMsg)) {
        this.deps.onToolStateChange?.(instanceId, 'idle');
        this.deps.queueUpdate(instanceId, instance.status, instance.contextUsage);
        return;
      }

      this.reportAuthFailureTurn(instanceId, sendError);

      // Recovery could not take the printed overflow, so stop as the output path used to.
      // A failed stop is logged so the caller still sees the provider's own error.
      if (printedOverflow && failureScope.isCurrent()) {
        try {
          this.stopForOutputOverflow(instanceId, instance);
        } catch (error) {
          logger.error('Context-overflow stop failed after a failed send', undefined, { instanceId, ...errorDiagnostic(error) });
        }
      }
      throw sendError;
    } finally { failureScope.close(); await baselineReservation?.release(); }
  }

  /**
   * Send a raw input response (for permission prompts, etc.)
   */
  async sendInputResponse(
    instanceId: string,
    response: string,
    permissionKey?: string
  ): Promise<void> {
    const instance = this.deps.getInstance(instanceId);
    const adapter = this.deps.getAdapter(instanceId);

    if (!instance) {
      throw new Error(`Instance ${instanceId} not found`);
    }

    if (!adapter) {
      // Instance exists but adapter is missing
      if (instance.status === 'respawning' || instance.status === 'interrupting' || instance.status === 'cancelling') {
        throw new Error(`Instance ${instanceId} is recovering. Please wait for it to be ready.`);
      }
      throw new Error(`Instance ${instanceId} is in an inconsistent state. Please restart the instance.`);
    }

    if (getPauseCoordinator().isPaused()) {
      throw new OrchestratorPausedError('Permission response refused while Harness is paused');
    }

    instance.lastActivity = Date.now();

    logger.info('Sending input response', {
      instanceId,
      ...summarizeInputResponse(response, permissionKey),
    });

    const capabilities = getAdapterRuntimeCapabilities(adapter);
    if (!capabilities.supportsPermissionPrompts) {
      throw new Error('This provider does not support interactive permission prompts.');
    }

    if ('sendRaw' in adapter && typeof (adapter as { sendRaw?: (...args: unknown[]) => Promise<void> }).sendRaw === 'function') {
      await (adapter as { sendRaw: (response: string, permissionKey?: string) => Promise<void> }).sendRaw(response, permissionKey);
    } else {
      throw new Error('Permission prompt response is not supported by this adapter.');
    }
  }

  // ============================================
  // Adapter Event Setup
  // ============================================

  /**
   * Set up event handlers for a CLI adapter.
   * Cleans up listeners on any previously-attached adapter to prevent leaks.
   */
  setupAdapterEvents(instanceId: string, adapter: CliAdapter): void {
    // Clean up listeners on the old adapter to prevent memory leaks
    // when adapters are replaced (e.g., toggleYoloMode, changeModel, changeAgentMode)
    const oldAdapter = this.deps.getAdapter(instanceId);
    if (oldAdapter && oldAdapter !== adapter) {
      oldAdapter.removeAllListeners();
    }
    const instanceAtSubscribe = this.deps.getInstance(instanceId);
    const epochAtSubscribe = instanceAtSubscribe?.restartEpoch ?? 0;
    const adapterGenerationAtSubscribe = (instanceAtSubscribe?.adapterGeneration ?? 0) + 1;
    if (instanceAtSubscribe) {
      instanceAtSubscribe.adapterGeneration = adapterGenerationAtSubscribe;
    }
    bindBackgroundWorkTerminationReporter(instanceId, adapter, this.deps,
      (message) => this.emitSystemOutput(instanceId, this.withRuntimeMetadata(message, adapterGenerationAtSubscribe)));
    // Notify the turn supervisor so it mirrors the generation for the interruptSeq fence.
    getOrCreateTurnSupervisor(instanceId).recordAdapterSetup(adapterGenerationAtSubscribe);
    const isStaleAdapterEvent = (eventName: string, completedBeforeDetach = false): boolean => {
      const currentAdapter = this.deps.getAdapter(instanceId);
      if (currentAdapter !== adapter && !(completedBeforeDetach && !currentAdapter)) {
        return true;
      }
      const instance = this.deps.getInstance(instanceId);
      if (!instance) {
        return true;
      }
      if (instance.restartEpoch !== epochAtSubscribe) {
        logger.debug('Dropping stale adapter event from prior restart epoch', {
          instanceId,
          eventName,
          eventEpoch: epochAtSubscribe,
          currentEpoch: instance.restartEpoch,
        });
        return true;
      }
      if (instance.adapterGeneration !== adapterGenerationAtSubscribe) {
        logger.debug('Dropping stale adapter event from prior adapter generation', {
          instanceId,
          eventName,
          eventGeneration: adapterGenerationAtSubscribe,
          currentGeneration: instance.adapterGeneration,
        });
        return true;
      }
      return false;
    };

    const emitProviderRuntimeEvent = (
      event: ProviderRuntimeEvent,
      options?: {
        provider?: ProviderName;
        sessionId?: string;
        timestamp?: number;
        raw?: ProviderRuntimeEventRaw;
      },
    ): void => {
      this.deps.emitProviderRuntimeEvent?.(instanceId, event, options);
    };

    const handleOutput = async (
      message: OutputMessage,
      failureScope: InstanceInputFailureScope | undefined,
      ticket: OutputPublicationTicket,
    ): Promise<void> => {
      if (ticket.turn) await ticket.turn;
      if (message.type === 'tool_outcome') {
        const instance = this.deps.getInstance(instanceId);
        if (!instance) return;
        const outcome = safeToolOutcome(this.withRuntimeMetadata(message, adapterGenerationAtSubscribe,
          this.getMessageTurnId(message) ?? getAdapterCurrentTurnId(adapter)));
        if (!instance.parentId) recordToolOutcome(instanceId, safeToolOutcome(message));
        const call = projectToolOutcome(instance.outputBuffer, outcome);
        if (call) {
          this.addToOutputBuffer(instance, call); // same-id update publishes once
        }
        return;
      }
      // Capture original adapter provenance before generation/turn tags are added.
      const selfWakeup = readClaudeSelfWakeupNotice(message.metadata);
      if (selfWakeup) getSelfWakeupTracker().observe(instanceId, selfWakeup);
      let rawAdapterPayload = toJsonSafeProviderEventPayload(message);

      // Skip user messages echoed back by the CLI — we add them explicitly
      // in InstanceManager.sendInput() and InstanceLifecycle.createInstance().
      // Without this filter, every user message appears twice (our emit + CLI echo),
      // and during --resume replays, historical user messages are re-added.
      if (message.type === 'user') {
        this.deps.captureProviderRuntimeEvent?.(instanceId, toProviderOutputEvent(message), {
          timestamp: message.timestamp,
          raw: { source: 'adapter-event:output', payload: rawAdapterPayload },
        });
        return;
      }

      const instance = this.deps.getInstance(instanceId);
      if (instance) {
        if (message.type === 'error' && isCrashRecoveryInstance(instance)) {
          message = redactRecoveryOutputMessage(instance, message);
          rawAdapterPayload = redactRecoveryIdentityValue(
            rawAdapterPayload,
            getRecoverySensitiveValues(instance),
          ) as ProviderRuntimeEventRaw['payload'];
        }
        const turnId = this.getMessageTurnId(message) ?? getAdapterCurrentTurnId(adapter);
        const wasActiveBefore = Boolean(instance.activeTurnId);
        if (turnId) {
          instance.activeTurnId = turnId;
          if (!wasActiveBefore) {
            getOrCreateTurnSupervisor(instanceId).recordTurnStart(turnId);
          }
        }
        message = this.withRuntimeMetadata(message, adapterGenerationAtSubscribe, turnId);
        this.toolResultProcessor.captureParsedEvidence(instance, message);
        reconcileClaudeSafetyRouteModel(instanceId, instance, message, this.deps.queueUpdate);

        if (message.type === 'error' && isSessionNotFoundText(errorMessageText(message))) {
          const firstBlacklist = !instance.sessionResumeBlacklisted;
          instance.sessionResumeBlacklisted = true;
          logger.warn('Session id blacklisted due to resume failure output', {
            instanceId,
            ...recoverySessionDiagnostic(instance, 'sessionId', instance.sessionId),
          });
          message = redactRecoveryOutputMessage(instance, message);
          if (firstBlacklist) this.emitInvalidSessionNotice(instanceId, instance);
          // B4/C1: Persist blacklist immediately so a crash cannot replay the
          // doomed session ID. Awaited so the save completes before this handler
          // returns — eliminates the crash window between in-memory update and disk.
          ticket.hold();
          try {
            await getSessionContinuityManagerIfInitialized()?.writeThroughIdentity(instanceId, {
              nativeResumeFailedAt: Date.now(),
            });
          } catch (err: unknown) {
            logger.warn('writeThroughIdentity failed after blacklist set (output)', {
              instanceId,
              ...errorDiagnostic(err),
            });
          }
        }

        // Sync CLI-assigned session ID back to instance for accurate history archiving.
        // The adapter receives the real CLI session ID via system messages (session_id field),
        // which may differ from the orchestrator-generated UUID after forks/interrupts.
        const cliSessionId = adapter.getSessionId();
        if (cliSessionId && cliSessionId !== instance.providerSessionId) {
          const previousSessionId = instance.sessionId;
          const previousProviderSessionId = instance.providerSessionId;
          instance.providerSessionId = cliSessionId;
          instance.sessionId = cliSessionId;
          getHarnessGuidance().adoptProviderSessionId(instance, previousProviderSessionId, cliSessionId);
          this.inputFailureScopes.adoptSessionId(instanceId, adapter, previousSessionId, cliSessionId);
          if (previousSessionId !== cliSessionId) {
            getTodoManager().copyTodos(previousSessionId, cliSessionId);
          }
          // Persist BEFORE notifying the UI — ensures disk is consistent if the
          // process crashes in the window between in-memory adoption and save.
          // A crash after queueUpdate but before the save would leave disk with the
          // old session ID while the renderer had already stored the new one;
          // the correct order is: save first, then tell the UI (B4/C1). Messages
          // emitted during the save queue behind this one instead of overtaking it.
          ticket.hold();
          try {
            await getSessionContinuityManagerIfInitialized()?.writeThroughIdentity(instanceId, {
              sessionId: cliSessionId,
            });
          } catch (err: unknown) {
            logger.warn('writeThroughIdentity failed after session ID update', {
              instanceId,
              ...errorDiagnostic(err),
            });
          }
          this.deps.queueUpdate(
            instanceId,
            instance.status,
            instance.contextUsage,
            instance.diffStats,
            undefined,
            undefined,
            undefined,
            {
              providerSessionId: instance.providerSessionId,
              restartEpoch: instance.restartEpoch,
              adapterGeneration: instance.adapterGeneration,
              activeTurnId: instance.activeTurnId,
              recoveryMethod: instance.recoveryMethod,
              archivedUpToMessageId: instance.archivedUpToMessageId,
              historyThreadId: instance.historyThreadId,
            }
          );
        }

        if (isAdapterStopping(adapter)) {
          this.addToOutputBuffer(instance, message, { countAsProcessOutput: true });
          this.emit('output', { instanceId, message, raw: { source: 'adapter-event:output', payload: rawAdapterPayload } });
          return;
        }
        // Reset circuit breaker counter on tool activity — tool-use sequences
        // naturally produce empty assistant text between calls and shouldn't trip it
        if (message.type === 'tool_use' || message.type === 'tool_result') {
          this.circuitBreakers.noteToolActivity(instanceId);
          // Cancellation can settle before the CLI flushes its last tool output.
          // Keep that output without restarting the watchdog for a finished turn.
          if (ACTIVE_CHILD_TURN_STATUSES.has(instance.status)) {
            this.deps.onToolStateChange?.(instanceId, message.type === 'tool_use' ? 'tool_executing' : 'generating');
          }
        }

        // Check circuit breaker for assistant messages
        if (message.type === 'assistant') {
          const accumulatedContent = getAccumulatedStreamingContent(message);
          const hasContent = !!(
            (message.content && message.content.trim()) ||
            (accumulatedContent && accumulatedContent.trim()) ||
            (message.thinking && message.thinking.length > 0)
          );
          // Successful response means overflow retry worked — allow future retries
          if (hasContent) {
            this.overflow.clearRetry(instanceId);
          }
          if (!hasContent) {
            const overflowEvidence = classifyContextOverflow({
              outputText: accumulatedContent || message.content,
              promptTokens: instance.contextUsage?.inputTokens ?? instance.contextUsage?.used,
              contextWindowTokens: instance.contextUsage?.total,
            });
            if (overflowEvidence.matched && this.deps.compactContext) {
              // Compaction drives the adapter, whose output must not queue behind it.
              ticket.release();
              await this.overflowPolicy.compactSilentEmptyResponse({
                instanceId,
                instance,
                reason: overflowEvidence.reason,
                detail: overflowEvidence.detail,
              });
              return;
            }
          }
          const circuitOk = this.recordResponse(instanceId, hasContent);

          if (!circuitOk) {
            // Circuit tripped - attempt context compaction
            logger.warn('Circuit breaker tripped, attempting context compaction', { instanceId });

            // Add warning message
            const warningMessage: OutputMessage = {
              id: generateId(),
              timestamp: Date.now(),
              type: 'system',
              content: 'Detected multiple empty responses. Attempting to recover by compacting context...',
              metadata: { circuitBreakerTripped: true }
            };
            this.addToOutputBuffer(instance, warningMessage);
            this.emit('output', { instanceId, message: warningMessage });

            // Attempt compaction if available
            if (this.deps.compactContext) {
              ticket.release();
              try {
                const outcome = await this.deps.compactContext(instanceId);
                this.resetCircuitBreaker(instanceId);
                if (outcome?.method === 'native' || outcome?.method === 'restart-with-summary') {
                  const recoveryMessage: OutputMessage = {
                    id: generateId(),
                    timestamp: Date.now(),
                    type: 'system',
                    content: 'Context compacted. You can continue the conversation.',
                    metadata: { circuitBreakerRecovered: true }
                  };
                  this.addToOutputBuffer(instance, recoveryMessage);
                  this.emit('output', { instanceId, message: recoveryMessage });
                }
              } catch (compactErr) {
                logger.error('Compaction failed during circuit breaker recovery', undefined, { instanceId, ...errorDiagnostic(compactErr) });
              }
            }

            // Don't add empty messages to buffer when circuit is tripped
            if (!hasContent) {
              return;
            }
          }
        }

        const todoItems = extractTodoToolItems(message, () => getTodoManager().getTodos(instance.sessionId));
        if (todoItems !== null) {
          getTodoManager().writeTodos(instance.sessionId, todoItems);
        }

        // Detect corrupted session errors (empty user messages stored in CLI history).
        // These surface as API 400 "user messages must have non-empty content" on --resume.
        // Show a clear recovery message instead of a cryptic API error.
        if (message.type === 'error' && isCorruptedSessionMessage(errorMessageText(message))) {
          logger.warn('Corrupted session detected via output path', { instanceId, ...textDiagnostic(errorMessageText(message)) });

          const recoveryMessage: OutputMessage = {
            id: generateId(),
            timestamp: Date.now(),
            type: 'system',
            content: "This session's saved history is damaged, so it can't be resumed. Restart the session to start fresh.",
            metadata: { corruptedSession: true, fatal: true }
          };
          this.addToOutputBuffer(instance, message, { countAsProcessOutput: true });
          this.addToOutputBuffer(instance, recoveryMessage);
          this.emit('output', { instanceId, message });
          this.emit('output', { instanceId, message: recoveryMessage });

          if (instance.status !== 'error' && instance.status !== 'terminated') {
            this.transitionInstanceStatus(instance, 'error');
            this.deps.queueUpdate(instanceId, 'error');
            this.forceCleanupAdapter(instanceId).catch((err) => {
              logger.error('Failed to cleanup adapter after corrupted session', undefined, { instanceId, ...errorDiagnostic(err) });
            });
          }
          return;
        }

        // Detect context-overflow errors arriving via NDJSON stdout path
        // (these bypass the adapter 'error' event and need explicit handling).
        // A native send owns recovery even when stdout arrives before its error
        // event: an active scope keeps the printed text for that owner instead
        // of stopping the instance. Only unscoped output needs the terminal
        // fallback below.
        if (message.type === 'error' && isContextOverflowMessage(errorMessageText(message)) && !failureScope?.hasRecovery) {
          const tokenInfo = extractOverflowTokenCount(errorMessageText(message));
          logger.warn('Context overflow detected via output path', {
            instanceId,
            ...textDiagnostic(errorMessageText(message)),
            observedTokens: tokenInfo.observed,
            maximumTokens: tokenInfo.maximum,
            inFlightSend: Boolean(failureScope?.active),
          });
          if (failureScope?.active) {
            // An exec CLI prints this before its process exits. The send is still
            // in flight, and its error event or rejection owns compact-and-retry;
            // stopping here would remove the adapter that recovery is about to use.
            failureScope.noteOverflowOutput(errorMessageText(message));
          } else {
            this.stopForOutputOverflow(instanceId, instance, message);
            return; // Don't add duplicate errors to buffer
          }
        }

        // The turn's error event may already have shown this failure in plain words, with the same reason under Details.
        if (message.type === 'error' && recentlyShownError(instance.outputBuffer, errorMessageText(message), { plainOnly: true })) return;
        this.addToOutputBuffer(instance, message, { countAsProcessOutput: true, emitStreamingUpdate: false });
        this.emit('output', {
          instanceId,
          message,
          raw: {
            source: 'adapter-event:output',
            payload: rawAdapterPayload,
          },
        });

        // Check for orchestration commands in assistant output
        if (message.type === 'assistant' && message.content) {
          this.deps.processOrchestrationOutput(instanceId, message.content);
        }
        ticket.release();

        // Publish before awaiting tool hooks so a synchronous answer cannot overtake its results.
        if (message.type === 'tool_use' || message.type === 'tool_result') {
          await this.toolResultProcessor.processToolLifecycle(instanceId, instance, message);
        }
      }
    };
    // Publication follows emit order; stale and failure-scope checks judge the emitting moment.
    const outputOrder = new OutputPublicationOrder();
    bindInstanceAcpHistoryReplay(adapter, {
        isStale: () => isStaleAdapterEvent('history_replay'),
        getInstance: () => this.deps.getInstance(instanceId),
        limit: () => this.settings.getAll().outputBufferSize,
        markIncomplete: () => getSessionContinuityManagerIfInitialized()?.markConversationIncomplete(instanceId),
        storeOverflow: (messages) => { if (this.settings.getAll().enableDiskStorage) void this.outputStorage.storeMessages(instanceId, messages).catch((error) => logger.warn('Replayed history overflow storage failed', { instanceId, ...errorDiagnostic(error) })); },
        publish: (messages) => this.emit('history-replayed', { instanceId, messages, adapterGeneration: adapterGenerationAtSubscribe, restartEpoch: epochAtSubscribe }),
    });
    adapter.on('output', (message: OutputMessage) => {
      if (isStaleAdapterEvent('output')) {
        return;
      }
      const failureScope = message.type === 'error' ? this.inputFailureScopes.find(instanceId, adapter) : undefined;
      if (failureScope && !failureScope.isCurrent()) return;
      if (message.type === 'assistant' || message.type === 'tool_use') noteModelReplied(this.continuityInputQueue, instanceId, this.deps.getInstance(instanceId));
      const ticket = outputOrder.enter();
      void handleOutput(message, failureScope, ticket).finally(ticket.release);
    });
    bindRawAdapterProviderEvents({
      adapter,
      isStale: isStaleAdapterEvent,
      getInstance: () => this.deps.getInstance(instanceId),
      emit: emitProviderRuntimeEvent,
      observeAvailableCommands: () => this.emit('commands-changed', { instanceId }),
      captureToolResult: (toolCall) => {
        const instance = this.deps.getInstance(instanceId);
        if (!instance) return;
        this.toolResultProcessor.captureRawEvidence(instance, toolCall);
      },
      observeSelfWakeup: (event) => getSelfWakeupTracker().observe(instanceId, event),
      observeAsyncWork: (event) => observeInstanceBackgroundWork(instanceId, event, this.deps),
      observeTurnStarted: (source) => getInputTurnRegistry().noteTurnStarted(instanceId, source),
    });
    // Asked at each check, not now: a Codex adapter attached here has not spawned yet, so it does not know it is resident.
    getInputTurnRegistry().setReportsTurnStarts(instanceId, () => (adapter as { getAdapterCapabilities?: () => AdapterCapabilities }).getAdapterCapabilities?.()?.reportsTurnStarts === true);

    const onAdapterStatus = (status: InstanceStatus): void => {
      if (isStaleAdapterEvent('status')) {
        return;
      }
      const normalizedStatus = status === 'error' && isStatelessExecAdapter(adapter) ? 'idle' : status;

      if (normalizedStatus !== status) {
        logger.info('Downgrading stateless exec adapter error status to idle', { instanceId, adapter: adapter.getName(), originalStatus: status, normalizedStatus });
      }

      emitProviderRuntimeEvent(
        { kind: 'status', status: normalizedStatus },
        { raw: { source: 'adapter-event:status', payload: toJsonSafeProviderEventPayload(status) } },
      );

      const instance = this.deps.getInstance(instanceId);
      // A woken turn starts from rest. Busy also repeats on every frame of a running turn, including the one that
      // set the wake-up, so only the step from idle counts. Local and remote adapters both report it here.
      if (normalizedStatus === 'busy' && (instance?.status === 'idle' || instance?.status === 'ready')) {
        getSelfWakeupTracker().noteTurnStarted(instanceId);
      }
      // Mirror of the adapter-error handler's recovery guard: an advisory
      // `error` status must not flip a recovering instance terminal (plan 2026-09-26).
      if (instance && normalizedStatus === 'error' && isRecoveringStatus(instance.status)) {
        logger.info('Ignoring advisory error status during recovery', { instanceId, adapter: adapter.getName(), status: instance.status });
        return;
      }
      if (instance && this.queuedInputHandoff.retainBusy(instance, normalizedStatus,
        this.deps.getQueuedInputReadyId, () => isStaleAdapterEvent('queued-input-handoff'),
        payload => this.emit('queued-input-ready', payload), () => onAdapterStatus('idle'))) { this.deps.getDiffTracker?.(instanceId)?.endTurn(instance.outputBuffer); return; }
      // A new busy edge proves dispatch; watchdog processing/thinking updates
      // do not. Keep the expiry armed across those advisory updates.
      if (normalizedStatus === 'busy' || !ACTIVE_CHILD_TURN_STATUSES.has(normalizedStatus)) this.queuedInputHandoff.clear(instanceId);
      if (instance && instance.status === normalizedStatus) {
        this.transitionInstanceStatus(instance, normalizedStatus);
        if (normalizedStatus === 'idle' || normalizedStatus === 'ready' || normalizedStatus === 'waiting_for_input') {
          this.deps.onToolStateChange?.(instanceId, 'idle');
        }
        return;
      }
      if (instance && instance.status !== normalizedStatus) {
        // Guard: ignore stale watchdog/stream-idle events that arrive after
        // the instance has transitioned to idle. The remote worker's watchdog
        // and stream:idle handlers can emit 'processing' or 'thinking_deeply'
        // after the definitive 'idle' event, causing the spinner to reappear.
        const isIdleLike = instance.status === 'idle' || instance.status === 'ready' || instance.status === 'waiting_for_input';
        const isWatchdogStatus = normalizedStatus === 'processing' || normalizedStatus === 'thinking_deeply';
        if (isIdleLike && isWatchdogStatus) {
          return;
        }

        // An adapter status event is advisory. Throwing out of this listener
        // aborts whatever the adapter was doing when it emitted — a status
        // emitted from spawn() would otherwise fail the whole hibernate-wake.
        const statusBeforeTransition = instance.status;
        let previousStatus: InstanceStatus;
        try {
          previousStatus = this.transitionAdapterStatus(instanceId, instance, normalizedStatus);
        } catch (error) {
          if (error instanceof IllegalTransitionError) {
            logger.warn('Adapter status rejected by the lifecycle state machine — ignoring', {
              instanceId,
              adapter: adapter.getName(),
              from: statusBeforeTransition,
              to: normalizedStatus,
            });
            return;
          }
          throw error;
        }
        instance.lastActivity = Date.now();

        const wasActiveTurn = ACTIVE_CHILD_TURN_STATUSES.has(previousStatus);
        const isTurnComplete = CHILD_TURN_COMPLETE_STATUSES.has(normalizedStatus);

        // A settled turn (active → ready-for-input) proves the provider has
        // flushed this session to disk, so a later `--resume <sessionId>` is
        // safe. Flip the fresh-session guard exactly once; `undefined` (restored
        // / woken sessions) is left untouched. See Instance.providerSessionPersisted.
        if (
          instance.providerSessionPersisted === false
          && wasActiveTurn
          && isTurnComplete
        ) {
          instance.providerSessionPersisted = true;
        }
        if (isAdapterStopping(adapter)) { this.deps.queueUpdate(instanceId, normalizedStatus, instance.contextUsage); return; }
        const notifyChildTurnCompleted = this.shouldNotifyChildTurnCompleted(
          instance,
          previousStatus,
          normalizedStatus,
        );

        if (normalizedStatus === 'idle' || normalizedStatus === 'ready' || normalizedStatus === 'waiting_for_input') {
          this.deps.onToolStateChange?.(instanceId, 'idle');
          this.deps.onStatusSettled?.(instanceId);
          // If the CLI settled back to idle while we were still interrupting in
          // place (resident CLI, no process exit, no completion promise), tell the
          // interrupt machinery to disarm its force-abort net — otherwise it would
          // force-cancel this healthy idle session ~30s later. Only the in-place
          // states qualify; 'respawning' is owned by the respawn flow.
          if (previousStatus === 'interrupting' || previousStatus === 'cancelling') {
            this.deps.onInterruptSettled?.(instanceId);
          }
        }

        // On active→settled transition, compute diff stats and include them in the update.
        // Codex can enter processing/thinking_deeply while a turn is still active;
        // restricting this to exact busy→idle misses those completed turns.
        if (
          wasActiveTurn &&
          isTurnComplete &&
          this.deps.getDiffTracker
        ) {
          const tracker = this.deps.getDiffTracker(instanceId);
          if (tracker) {
            try {
              const diffStats = tracker.computeDiff(instance.outputBuffer);
              instance.diffStats = diffStats;
              this.deps.queueUpdate(instanceId, normalizedStatus, instance.contextUsage, diffStats);
              if (notifyChildTurnCompleted) {
                this.notifyChildFinished(instanceId, instance, 0, outputOrder.pending());
              }
            } catch (err) {
              logger.debug('computeDiff failed', { instanceId, ...errorDiagnostic(err) });
              this.deps.queueUpdate(instanceId, normalizedStatus, instance.contextUsage);
              if (notifyChildTurnCompleted) {
                this.notifyChildFinished(instanceId, instance, 0, outputOrder.pending());
              }
            }
            return;
          }
        }

        this.deps.queueUpdate(instanceId, normalizedStatus, instance.contextUsage);
        if (notifyChildTurnCompleted) {
          this.notifyChildFinished(instanceId, instance, 0, outputOrder.pending());
        }
      }
    };
    adapter.on('status', onAdapterStatus);

    adapter.on('context', (usage: ContextUsage) => {
      if (isStaleAdapterEvent('context')) {
        logger.info('[CONTEXT_EVENT] dropped from replaced adapter', {
          instanceId,
          incomingUsed: usage.used,
          incomingTotal: usage.total,
        });
        return;
      }
      // LT-018: decide ONCE, before either transport, whether this event is a
      // real occupancy measurement. `instance.contextUsage` and the
      // `ProviderContextEvent` are two independent paths carrying the same
      // numbers to the UI — the diagnostics panel renders the latter — so
      // computing this separately per path is exactly how they drift.
      //
      // Two different events share the shape `{used: 0, isEstimated: true}`:
      //   - Codex app-server's "no per-call occupancy yet AND no prior
      //     occupancy" (`codex-app-server-notification-adapter.ts`), and
      //   - a genuine provider-observed compaction reset
      //     (`codex/compaction-presentation.ts`, `source: 'thread-compacted'`).
      // They are indistinguishable by shape, so discriminate on history
      // instead: a reset cannot *un*-report occupancy. Same rule
      // `buildPostCompactionUsage` applies to AIO-driven compaction.
      if (!recordInstanceContextCall(this.deps.getInstance(instanceId), usage)) return;
      const isNoReadingShape = usage.isEstimated === true && usage.used === 0;
      const alreadyReported =
        this.deps.getInstance(instanceId)?.contextUsage?.occupancyReported === true;
      const occupancyReported = !isNoReadingShape || alreadyReported;
      // LT-034: `occupancyReported` says the number is known; it does not say
      // the number is occupancy. Providers declaring anything other than
      // `occupancyReporting: 'current'` have no window reading, so their
      // adapters publish cumulative turn spend in `used` — which renders as a
      // window percentage climbing to a pinned 100 % over a near-empty context.
      //
      // Derived here, once, from the adapter's own declaration rather than in
      // each adapter: the declarations already exist and are the thing that is
      // true, so a future provider cannot silently reacquire a fake percentage
      // by forgetting to set a flag. See `isAggregateOnlyOccupancy` for the
      // exact gate and why remote adapters are deliberately excluded.
      const occupancyIsAggregate = isAggregateOnlyOccupancy(adapter);
      const copilotUsage = remoteContextDetails(usage).copilotUsage;

      emitProviderRuntimeEvent(
        {
          kind: 'context',
          used: usage.used,
          total: usage.total,
          percentage: usage.percentage,
          occupancyReported,
          ...(copilotUsage !== undefined ? { copilotUsage } : {}),
          ...(occupancyIsAggregate ? { occupancyIsAggregate: true } : {}),
          ...(usage.inputTokens !== undefined ? { inputTokens: usage.inputTokens } : {}),
          ...(usage.outputTokens !== undefined ? { outputTokens: usage.outputTokens } : {}),
          ...(usage.source !== undefined ? { source: usage.source } : {}),
          ...(usage.promptWeight !== undefined ? { promptWeight: usage.promptWeight } : {}),
        },
        { raw: { source: 'adapter-event:context', payload: toJsonSafeProviderEventPayload(usage) } },
      );

      const instance = this.deps.getInstance(instanceId);
      if (instance) {
        const previous = instance.contextUsage;
        if (previous?.used !== usage.used || previous?.total !== usage.total) {
          logger.debug('[CONTEXT_EVENT] applying', {
            instanceId,
            previousUsed: previous?.used,
            previousTotal: previous?.total,
            incomingUsed: usage.used,
            incomingTotal: usage.total,
          });
        }
        // LT-018: this is the moment the numbers stop being a placeholder —
        // unless the event itself says it has no reading.
        //
        // `isEstimated: true` with `used === 0` is the shape the Codex
        // app-server adapter emits specifically to mean "no per-call occupancy
        // yet and no prior occupancy"
        // (`codex-app-server-notification-adapter.ts`, `!hasAccurateOccupancy
        // && used === 0`). Flagging that as reported would republish the exact
        // confident zero this whole fix exists to remove, straight from the
        // source. An *estimated* reading with `used > 0` is still a real
        // measurement and keeps its "~" badge.
        // Uses the single decision made above, so this and the
        // ProviderContextEvent cannot disagree.
        instance.contextUsage = {
          ...usage,
          // Recorded turn deltas own session cost, independently of occupancy.
          costEstimate: instance.contextUsage.costEstimate,
          ...(occupancyReported ? { occupancyReported: true } : {}),
          // LT-034: must travel with the numbers, not be re-derived downstream.
          // The renderer only ever sees what is queued here.
          ...(occupancyIsAggregate ? { occupancyIsAggregate: true } : {}),
        };
        // Prefer the lifetime spend counter; fall back to occupancy for
        // adapters that don't emit cumulativeTokens (e.g. Claude).
        instance.totalTokensUsed = usage.cumulativeTokens ?? usage.used;
        // Must be `instance.contextUsage`, NOT `usage`: the line above clones
        // rather than assigning, so the two are no longer the same object. The
        // renderer's context ring reads what is queued here, and the raw `usage`
        // carries no `occupancyReported` — pushing it would make a *reporting*
        // provider render as "no data" for most of an active turn.
        this.deps.queueUpdate(instanceId, instance.status, instance.contextUsage);
        if (!isAdapterStopping(adapter) && !isStatelessExecAdapter(adapter)) {
          // Must be `instance.contextUsage`, NOT the raw `usage`: the assignment
          // above clones, so only the clone carries `occupancyIsAggregate`.
          // Passing `usage` here would leave the LT-034 guard reading undefined
          // and firing the false warning anyway — the same clone-vs-raw trap
          // that broke the LT-018 fix at `queueUpdate`.
          this.checkContextWarningThreshold(instanceId, instance, instance.contextUsage);
        }
      }
    });

    adapter.on('model', (model: string) => {
      if (isStaleAdapterEvent('model')) return;
      const instance = this.deps.getInstance(instanceId);
      if (!instance || !model) return;
      // Reconcile the displayed model to what the agent actually bound only for
      // Cursor, and only when the UI doesn't already track a concrete model
      // (the `auto` sentinel / empty). Explicit picks are forwarded verbatim and
      // honored by the agent, and Cursor's ACP id form diverges from the
      // catalog scheme for reasoning variants — so overwriting them would
      // corrupt the chip. See normalizeAcpModelId.
      if (instance.provider !== 'cursor') return;
      const current = instance.currentModel;
      const isUnknown = !current || current.toLowerCase() === 'auto';
      if (!isUnknown || current === model) return;
      instance.currentModel = model;
      this.deps.queueUpdate(
        instanceId,
        instance.status,
        instance.contextUsage,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        model,
      );
    });

    adapter.on('usage', (usage: CliResponse['usage'], metadata?: CliResponse['metadata']) => {
      if (isStaleAdapterEvent('usage')) return;
      const instance = this.deps.getInstance(instanceId);
      if (instance) this.recordCompletionCost(instanceId, instance, { id: generateId(), content: '', role: 'assistant', usage, ...(metadata ? { metadata } : {}) });
    });

    adapter.on('complete', (response: CliResponse) => {
      let releaseCleanup!: () => void;
      const cleanupReady = new Promise<void>(resolve => { releaseCleanup = resolve; });
      const run = (async () => {
        if (isStaleAdapterEvent('complete')) {
          return;
        }
        getTurnFileBaselineService().settleTurn(instanceId, `${adapterGenerationAtSubscribe}:${response.id}`);
        const instanceAtCompletion = this.deps.getInstance(instanceId);
        const requestCountAtProviderCompletion = instanceAtCompletion?.requestCount;
        const billingIdentity = instanceAtCompletion ? captureCompletedTurnIdentity(instanceAtCompletion) : undefined;
        clearTurnCostTag(instanceId);
        // A completion follows the outputs emitted before it, including any
        // still queued behind a session-identity save.
        const heldOutput = outputOrder.pending();
        if (heldOutput) await heldOutput;
        if (this.deps.drainContextEvidence) {
          await this.deps.drainContextEvidence(instanceId);
        }
        if (isStaleAdapterEvent('complete')) {
          return;
        }
        const providerLimitSignal = detectCompletionProviderLimit(
          response,
          readAdapterRateLimitTelemetry(adapter),
          { provider: this.deps.getInstance(instanceId)?.provider },
        );
        // A3: when the adapter-layer classifier tagged this turn as degraded
        // (only possible with `detectDegradedAdapterOutput` enabled), surface it
        // as an observable warning. The normalized event below also carries the
        // reason for renderer/coordinator consumers.
        if (response.degradedReason) {
          logger.warn('Adapter reported degraded output for completed turn', {
            instanceId,
            degradedReason: response.degradedReason,
            contentLength: response.content?.length ?? 0,
          });
        }
        const completedInstance = this.deps.getInstance(instanceId);
        // LT-105: an errored turn still records its cost and hooks, but is not a success.
        const turnErrored = response.metadata?.['turnErrored'] === true;
        if (completedInstance?.provider === 'codex') {
          this.reconcileCompletedCodexContent(
            completedInstance,
            response,
            adapterGenerationAtSubscribe,
          );
        }
        // Accounting observers enforce run-wide caps before any success listener runs.
        if (completedInstance) this.recordCompletionCost(instanceId, completedInstance, response, billingIdentity);
        releaseCleanup();
        const settledUsage = waitForCompletionUsage(response);
        if (settledUsage) await settledUsage;
        let descendants: Promise<void> | undefined;
        while ((descendants = this.completionTasks.descendants(instanceId))) await descendants;
        // Cleanup may have detached the completed adapter while finalizing usage.
        // Preserve its completion only if the instance's epoch/generation still match.
        if (isStaleAdapterEvent('complete', true)) return;
        emitProviderRuntimeEvent(toProviderCompleteEvent(
          response,
          requestCountAtProviderCompletion,
        ), {
          raw: {
            source: 'adapter-event:complete',
            payload: toJsonSafeProviderEventPayload(response),
          },
        });
        if (isAdapterStopping(adapter)) return;
        const isCurrentRequest = completedInstance?.requestCount === requestCountAtProviderCompletion;
        if (completedInstance) {
          this.recordEstimationTelemetry(completedInstance, response);
          // Spec item 5 / LT-046: maintain the rolling handoff document as turns
          // complete (cheap, no LLM; only when the feature is enabled). Keep this
          // independent of cost/usage settlement. Before A#158, recordCompletionCost
          // returned early on turns without billable `response.usage`: a resident
          // Claude CLI session with 14 completed turns and correctly growing
          // `contextUsage`/`totalTokensUsed` still recorded zero cost entries,
          // which silently starved handoff state when maintenance lived there.
          // A#158 now books zero-cost turns; handoff maintenance remains separate.
          if (getSettingsManager().getAll().sessionHandoffStateEnabled) {
            getHandoffStateService().noteTurnCompleted(completedInstance);
          }
          if (isCurrentRequest && !providerLimitSignal && !turnErrored && completedInstance.provider !== 'auto') {
            this.deps.clearProviderLimitAfterSuccessfulTurn?.({
              provider: completedInstance.provider,
              model: completedInstance.currentModel ?? null,
              accountProfileId: completedInstance.accountProfileId ?? null,
              now: Date.now(),
            });
          }
          dispatchInstanceLifecycleHook('PostSampling', completedInstance, {
            modelResponse: response.content,
            responseTokens: response.usage?.outputTokens,
            modelId: completedInstance.currentModel,
          }, logger, this.hookManager);
          dispatchInstanceLifecycleHook('Stop', completedInstance, {
            stopReason: turnErrored ? 'error' : response.degradedReason ? `degraded:${response.degradedReason}` : 'complete',
            transcript: response.content,
          }, logger, this.hookManager);
        }
        if (isCurrentRequest) {
          this.deps.onToolStateChange?.(instanceId, 'idle');
          this.deps.onAuthRepairReplayComplete?.(instanceId);
        }

        // Regular-session provider-limit auto-resume (opt-in). A throttled CLI
        // often exits 0 with the limit *notice as the assistant content*
        // ("You've hit your session limit · resets 6:30pm") rather than throwing.
        // Park + schedule a resume so the turn is re-sent after the window resets.
        if (isCurrentRequest && this.deps.onProviderLimitTurn) {
          if (providerLimitSignal) {
            this.deps.onProviderLimitTurn({
              instanceId,
              resetAtHint: providerLimitSignal.resetAtHint,
              quotaBlind: providerLimitSignal.quotaBlind,
              reason: providerLimitSignal.reason,
              resumePrompt: this.overflow.getResumePrompt(instanceId),
            });
          }
        }
      })();
      // Teardown may itself settle deferred usage. Wait for capture and billing
      // registration before cleanup, never for usage that needs that cleanup.
      void run.then(releaseCleanup, (error: unknown) => {
        releaseCleanup();
        logger.error('Adapter completion failed', undefined, { instanceId, ...errorDiagnostic(error) });
      });
      this.completionTasks.track(instanceId, run, cleanupReady);
    });

    adapter.on('input_required', (payload: { id: string; prompt: string; timestamp: number; metadata?: Record<string, unknown> }) => {
      if (isStaleAdapterEvent('input_required') || isAdapterStopping(adapter)) {
        return;
      }
      if (this.deps.isInstancePublished?.(instanceId) === false) return;
      const payloadMetadata = payload.metadata || {};
      const approvalTraceId = typeof payloadMetadata['approvalTraceId'] === 'string'
        ? String(payloadMetadata['approvalTraceId'])
        : `approval-forward-${payload.id}`;

      const capabilities = getAdapterRuntimeCapabilities(adapter);
      if (!capabilities.supportsPermissionPrompts) {
        logger.info('[APPROVAL_TRACE] communication_drop_input_required', {
          approvalTraceId,
          instanceId,
          requestId: payload.id,
          reason: 'provider_does_not_support_permission_prompts'
        });
        const instance = this.deps.getInstance(instanceId);
        if (instance) {
          const message: OutputMessage = {
            id: generateId(),
            timestamp: Date.now(),
            type: 'system',
            content: 'Provider does not support interactive permission prompts. Adjust permissions or switch provider.',
            metadata: { inputRequiredIgnored: true },
          };
          this.addToOutputBuffer(instance, message);
          this.emit('output', { instanceId, message });
        }
        return;
      }

      const metadata: Record<string, unknown> = {
        ...payloadMetadata,
        approvalTraceId,
        traceStage: 'main:instance-communication:forwarded'
      };
      logger.info('[APPROVAL_TRACE] communication_receive_input_required', {
        approvalTraceId,
        instanceId,
        requestId: payload.id,
        metadataType: typeof metadata['type'] === 'string' ? textDiagnostic(metadata['type']) : undefined
      });

      this.emit('input-required', {
        instanceId,
        requestId: payload.id,
        prompt: payload.prompt,
        timestamp: payload.timestamp,
        metadata
      });

      logger.info('[APPROVAL_TRACE] communication_emit_input_required', {
        approvalTraceId,
        instanceId,
        requestId: payload.id
      });
    });

    // A request settled without the user (timeout, auto-approve, cancel, exit): drop its card.
    adapter.on('input_required_resolved', (payload: { id: string; reason: string }) => {
      if (isStaleAdapterEvent('input_required_resolved')) return;
      this.emit('input-required-resolved', { instanceId, requestId: payload.id, reason: payload.reason });
    });

    adapter.on('error', (error: Error) => {
      if (isStaleAdapterEvent('error')) return;
      const scope = this.inputFailureScopes.find(instanceId, adapter);
      const recover = () => handleInstanceAdapterError({
        deps: this.deps, hookManager: this.hookManager, overflowPolicy: this.overflowPolicy,
        emitInvalidSessionNotice: (id, instance) => this.emitInvalidSessionNotice(id, instance),
        tryParkOnProviderLimit: (id, instance, currentAdapter, failure, message) => this.tryParkOnProviderLimit(id, instance, currentAdapter, failure, message),
        reportAuthFailureTurn: (id, failure) => this.reportAuthFailureTurn(id, failure),
        addToOutputBuffer: (instance, message) => this.addToOutputBuffer(instance, message),
        emitOutput: (id, message) => this.emit('output', { instanceId: id, message }),
        transitionInstanceStatus: (instance, status) => this.transitionInstanceStatus(instance, status),
        forceCleanupAdapter: (id) => this.forceCleanupAdapter(id),
      }, instanceId, adapter, error, emitProviderRuntimeEvent, scope);
      return scope ? scope.capture(recover) : recover();
    });

    adapter.on('reasoning-headline', (text: string) => {
      if (isStaleAdapterEvent('reasoning-headline') || typeof text !== 'string') return;
      getOrchestrationActivityBridge().reportReasoning(instanceId, text);
    });

    // Heartbeat events from adapters that block inside sendInput() (e.g.
    // Codex app-server). These prove the adapter is alive and processing
    // without adding messages to the output buffer.
    adapter.on('heartbeat', () => {
      if (isStaleAdapterEvent('heartbeat')) {
        return;
      }
      this.deps.onOutput?.(instanceId);
    });

    adapter.on('spawn:stall', async ({ timeoutMs }: { timeoutMs: number }) => {
      if (isStaleAdapterEvent('spawn:stall')) return;
      const instance = this.deps.getInstance(instanceId);
      if (!instance) return;
      logger.warn('Adapter spawn stall — no output within watchdog window', {
        instanceId,
        timeoutMs,
      });
      const activityAt = instance.lastActivity;
      const stallMessage = await buildSpawnStallNotice({ timeoutMs, pid: adapter.getPid() });
      if (isStaleAdapterEvent('spawn:stall') || instance.lastActivity !== activityAt) return;
      const current = this.deps.getInstance(instanceId);
      if (!current || current !== instance) return;
      this.addToOutputBuffer(current, stallMessage);
      this.emit('output', { instanceId, message: stallMessage });
    });

    adapter.on('mcp_servers', (servers: CliMcpServerStatus[]) => {
      if (isStaleAdapterEvent('mcp_servers') || isAdapterStopping(adapter)) return;
      this.deps.onMcpServersStatus?.(instanceId, adapterGenerationAtSubscribe, servers);
    });

    adapter.on('slot:wait-start', ({ provider, startedAt, deadlineAt }: { provider: string; startedAt: number; deadlineAt?: number }) => {
      if (isStaleAdapterEvent('slot:wait-start')) return;
      const instance = this.deps.getInstance(instanceId);
      if (!instance) return;
      this.deps.queueUpdate(instanceId, instance.status, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, {
        kind: 'provider-slot',
        provider,
        startedAt,
        deadlineAt,
      });
    });

    adapter.on('slot:wait-end', () => {
      if (isStaleAdapterEvent('slot:wait-end')) return;
      const instance = this.deps.getInstance(instanceId);
      if (!instance) return;
      this.deps.queueUpdate(instanceId, instance.status, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, null);
    });

    const handleExit = (code: number | null, signal: string | null): void => {
      // Claude's wake-up timer dies with this process whatever the reason, including the restart, model-swap and
      // agent-mode paths whose exits are dropped below as stale or expected.
      const exitedInstance = this.deps.getInstance(instanceId);
      const wakeupNotice = exitedInstance ? appendLostSelfWakeupNotice(exitedInstance) : null;
      if (wakeupNotice) this.emit('output', { instanceId, message: wakeupNotice });
      if (isStaleAdapterEvent('exit')) {
        return;
      }
      // The process's turn ends with it, completion or not.
      clearTurnCostTag(instanceId);
      if (isAdapterStopping(adapter)) {
        emitProviderRuntimeEvent({ kind: 'exit', code, signal }, { raw: { source: 'adapter-event:exit', payload: { code, signal } } });
        const instance = this.deps.getInstance(instanceId);
        if (instance) instance.processId = null;
        this.interruptedInstances.delete(instanceId);
        getInstanceAsyncWorkRegistry().clearInstance(instanceId);
        return;
      }
      if (this.deps.isInstancePublished?.(instanceId) === false) {
        logger.info('Pending recovery adapter exited before publication', { instanceId, recoverySession: true });
        notePendingRecoveryExit(this.deps.getInstance(instanceId), code, signal);
        getInstanceAsyncWorkRegistry().clearInstance(instanceId);
        return;
      }
      if (deferExitToRecoveryOwner(instanceId, this.deps.getInstance, () => handleExit(code, signal))) return;
      emitProviderRuntimeEvent(
        { kind: 'exit', code, signal },
        { raw: { source: 'adapter-event:exit', payload: { code, signal } } },
      );
      logger.info('Adapter exit event', { instanceId, code, signal });
      getInstanceAsyncWorkRegistry().clearInstance(instanceId);

      const instance = this.deps.getInstance(instanceId);
      if (!instance) {
        logger.info('Adapter exit event but instance not found - ignoring', { instanceId });
        return;
      }

      const buildCrashError = (reason: string, detail?: string) =>
        buildProcessExitError(code, signal, reason, detail, text => redactRecoveryText(instance, text));

      // Hibernation kills the adapter on purpose to free memory; the instance
      // survives in the store and comes back through wakeInstance(). Treating
      // that exit as a crash would both mark a healthy session failed and throw
      // an IllegalTransitionError out of this synchronous listener.
      if (instance.status === 'hibernating' || instance.status === 'hibernated') {
        logger.info('Adapter exit during hibernation — expected, not a crash', {
          instanceId,
          status: instance.status,
          code,
          signal,
        });
        this.interruptedInstances.delete(instanceId);
        return;
      }

      if (isStatelessExecAdapter(adapter)) {
        logger.info('Ignoring per-turn process exit for stateless exec adapter', {
          instanceId,
          adapter: adapter.getName(),
          code,
          signal,
          status: instance.status,
        });
        this.interruptedInstances.delete(instanceId);
        return;
      }

      // Check if this exit is from a deferred tool use (defer-pause).
      // The CLI exits with code 0 after a hook returns `defer`. Don't trigger
      // respawn — the resume flow handles this when the user approves/denies.
      if (adapter.getName() === 'claude-cli') {
        // Narrow via a structural guard rather than `as any` — avoids a
        // concrete ClaudeCliAdapter import here while keeping the shape typed.
        const claudeAdapter = adapter as CliAdapter & {
          getDeferredToolUse?: () => DeferredToolUse | null;
        };
        const deferred = claudeAdapter.getDeferredToolUse?.();
        if (deferred) {
          logger.info('Adapter exit with deferred tool use pending — skipping respawn', {
            instanceId,
            code,
            toolName: typeof deferred.toolName === 'string' ? textDiagnostic(deferred.toolName) : undefined,
          });
          return;
        }
      }

      // Check if this was an interrupted instance that needs respawning
      if (this.interruptedInstances.has(instanceId)) {
        logger.info('Instance was interrupted, will respawn with --resume', { instanceId });
        this.interruptedInstances.delete(instanceId);
        this.deps.onInterruptedExit(instanceId).catch((err) => {
          settleExitRecoveryFailure({
            queueUpdate: this.deps.queueUpdate,
            transitionInstanceStatus: (current, status) => this.transitionInstanceStatus(current, status),
            buildCrashError,
            postNotice: (current, notice) => this.postTranscriptNotice(current, notice),
          }, instanceId, instance, err,
          'Failed to respawn instance after interrupt', 'Failed to respawn after interrupt');
        });
        return;
      }

      if (instance.status !== 'terminated') {
        // Auto-respawn root instances that exit unexpectedly while idle/ready.
        // This handles CLI processes dying from sleep/wake, pipe errors, or
        // idle timeouts — keeping sessions alive like standalone CLI tools do.
        //
        // Suppress within a short window after a user-triggered respawn
        // (interrupt or prior auto-respawn). Otherwise a CLI that dies
        // seconds after its replacement came up stacks "Session reconnected
        // automatically" on top of "Interrupted — waiting for input" and can
        // loop on a bad session id.
        const RECENT_RESPAWN_SUPPRESS_MS = 5_000;
        const lastRespawn = instance.lastRespawnAt ?? 0;
        const withinRecentRespawnWindow =
          lastRespawn > 0 && Date.now() - lastRespawn < RECENT_RESPAWN_SUPPRESS_MS;
        const autoRespawnSuppressed =
          (instance.autoRespawnSuppressedUntil ?? 0) > Date.now();

        // LT-023: same eligibility as canAutoRespawn below, but without the
        // recent-respawn-window term — used to decide whether a *suppressed*
        // exit should be deferred and retried rather than left terminal.
        const wouldAutoRespawnIfNotRecent =
          this.deps.onUnexpectedExit &&
          !instance.parentId &&                        // Only root instances
          instance.restartCount < 5 &&                 // Don't loop forever
          !autoRespawnSuppressed &&                    // Owner flow is probing resume/fallback
          (instance.status === 'idle' || instance.status === 'ready' || instance.status === 'busy') &&
          instance.outputBuffer.some(m => m.type === 'user'); // Has conversation worth preserving

        const canAutoRespawn = wouldAutoRespawnIfNotRecent && !withinRecentRespawnWindow;

        if (withinRecentRespawnWindow) {
          logger.info('Suppressing auto-respawn: another respawn completed very recently', {
            instanceId,
            msSinceLastRespawn: Date.now() - lastRespawn,
          });
        }
        if (autoRespawnSuppressed) {
          logger.info('Suppressing auto-respawn: owner flow is probing native resume', {
            instanceId,
            suppressedUntil: instance.autoRespawnSuppressedUntil,
          });
        }

        if (canAutoRespawn) {
          logger.info('Auto-respawning instance after unexpected exit', {
            instanceId,
            code,
            signal,
            restartCount: instance.restartCount,
            previousStatus: instance.status,
          });
          this.transitionInstanceStatus(instance, 'respawning');
          instance.processId = null;
          instance.restartCount++;
          this.deps.queueUpdate(instanceId, 'respawning');
          // NOTE: deleteAdapter is called INSIDE respawnAfterUnexpectedExit
          // AFTER capabilities are read. Previously it was called here, which
          // meant the respawn method couldn't read adapter capabilities and
          // resume was never attempted.

          this.deps.onUnexpectedExit!(instanceId).catch((err) => {
            settleExitRecoveryFailure({
              queueUpdate: this.deps.queueUpdate,
              transitionInstanceStatus: (current, status) => this.transitionInstanceStatus(current, status),
              buildCrashError,
              postNotice: (current, notice) => this.postTranscriptNotice(current, notice),
            }, instanceId, instance, err, 'Auto-respawn failed', 'Auto-respawn failed');
          });
          return;
        }

        // LT-023: a suppressed-but-otherwise-eligible exit used to fall straight
        // into the terminal branch below with no retry and no waitReason. Defer
        // it and retry through the normal auto-respawn path once the
        // suppression window elapses (see instance-communication-recent-respawn-retry.ts).
        if (withinRecentRespawnWindow && wouldAutoRespawnIfNotRecent) {
          const remainingSuppressMs = Math.max(0, RECENT_RESPAWN_SUPPRESS_MS - (Date.now() - lastRespawn));
          scheduleSuppressedAutoRespawnRetry(
            {
              getInstance: this.deps.getInstance,
              queueUpdate: this.deps.queueUpdate,
              onUnexpectedExit: (id) => isAdapterStopping(adapter) ? Promise.resolve() : this.deps.onUnexpectedExit!(id),
              transitionInstanceStatus: (inst, status) => this.transitionInstanceStatus(inst, status),
              buildCrashError,
            },
            instanceId,
            instance,
            remainingSuppressMs,
          );
          return;
        }

        const newStatus = code === 0 ? 'terminated' : 'error';
        logger.info('Instance exited unexpectedly', { instanceId, newStatus, code, signal });
        // WS13 slice 3: hardened-denial classification + notification (see
        // lifecycle/sandbox-exit-advice.ts). Empty string when not a denial.
        const crash = newStatus === 'error' ? describeProcessCrash(instance.provider, code, signal, noteSandboxDenialOnExit(instanceId, code, instance.outputBuffer)) : undefined;
        if (crash) {
          dispatchInstanceLifecycleHook('StopFailure', instance, {
            errorMessage: crash.rawDetail,
            errorProvider: instance.provider,
            stopReason: 'process-exit',
          }, logger, this.hookManager);
        }
        // A session on another computer stops when that computer's worker dies or its program is killed; nothing else
        // in the transcript says so, and the connection loss is only announced later (see node-failover.ts).
        if (crash && instance.executionLocation?.type === 'remote') {
          const exitNotice: OutputMessage = {
            id: generateId(),
            timestamp: Date.now(),
            type: 'error',
            content: crash.message,
            metadata: { source: 'remote-session-exit', errorPresentation: crash.presentation },
          };
          this.postTranscriptNotice(instance, exitNotice);
        }
        this.transitionInstanceStatus(instance, newStatus);
        instance.processId = null;
        this.deps.queueUpdate(instanceId, instance.status, undefined, undefined, undefined,
          crash ? buildCrashError(crash.message, crash.rawDetail) : undefined);

        this.deps.deleteAdapter(instanceId);

        // Notify parent when a child instance exits
        if (instance.parentId && this.deps.onChildExit) {
          this.notifyChildFinished(instanceId, instance, code, outputOrder.pending());
        }

        // NOTE: History archiving is handled exclusively by terminateInstance()
        // in instance-lifecycle.ts. Previously this exit handler also archived,
        // which caused a race condition: both paths would call archiveInstance()
        // concurrently, leading to duplicate entries and corrupted index saves
        // (the same index.json.tmp file was written by concurrent operations).
      }
    };
    adapter.on('exit', handleExit);
  }

  // ============================================
  // Interrupt Handling
  // ============================================

  /**
   * Mark an instance as interrupted
   */
  markInterrupted(instanceId: string): void {
    this.interruptedInstances.add(instanceId);
  }

  /**
   * Remove interrupt marking
   */
  clearInterrupted(instanceId: string): void {
    this.interruptedInstances.delete(instanceId);
  }

  /**
   * Check if an instance was interrupted
   */
  isInterrupted(instanceId: string): boolean {
    return this.interruptedInstances.has(instanceId);
  }

  // ============================================
  // Output Buffer Management
  // ============================================

  /** Append a message to the conversation and publish it to observers. */
  emitSystemOutput(instanceId: string, message: OutputMessage): void {
    const instance = this.deps.getInstance(instanceId);
    if (!instance) return;
    this.addToOutputBuffer(instance, message);
    this.emit('output', { instanceId, message });
  }

  /**
   * Add message to instance output buffer
   */
  addToOutputBuffer(
    instance: Instance,
    message: OutputMessage,
    options?: { countAsProcessOutput?: boolean; emitStreamingUpdate?: boolean }
  ): void {
    message = redactRecoveryOutputMessage(instance, message);
    // A watchdog's own "this looks stuck" notice is not the process making
    // progress. Feeding it to the stuck detector resets `lastOutputAt` and
    // clears `softWarningEmitted`, so a repeating watchdog would indefinitely
    // postpone the escalation it exists to trigger. instance-manager.ts adds
    // its own stuck notice without `countAsProcessOutput` for the same reason.
    const isWatchdogNotice = message.metadata?.['watchdogWarning'] === true;
    if (options?.countAsProcessOutput && !isWatchdogNotice) {
      // Pass content so the stuck detector's evidence-hash fence (P4.5) can tell
      // genuine progress from repeated identical output.
      this.deps.onOutput?.(instance.id, message.content);
    }
    // Suppress repeated identical error messages (e.g., "Prompt is too long" spam). Errors shown in
    // plain words are compared by the real reason behind them, so different failures are never merged.
    if (message.type === 'error') {
      const lastError = this.lastErrorContent.get(instance.id);
      if (lastError && lastError.content === errorMessageText(message)) {
        lastError.count++;
        if (lastError.count > 3) {
          logger.warn('Suppressing repeated error', buildRepeatedErrorDiagnosticFields({ instanceId: instance.id, content: message.content, count: lastError.count, status: instance.status, adapter: this.deps.getAdapter(instance.id) }));
          return;
        }
      } else {
        this.lastErrorContent.set(instance.id, { content: errorMessageText(message), count: 1 });
      }
    } else {
      // Non-error message resets the repeated error tracker
      this.lastErrorContent.delete(instance.id);
    }

    if (!this.toolResultProcessor.acceptForBuffer(instance, message)) return;

    const streamingState = message.metadata && 'streaming' in message.metadata
      ? message.metadata['streaming']
      : undefined;

    if (streamingState === true || streamingState === false) {
      const existingIndex = instance.outputBuffer.findIndex(m => m.id === message.id);
      if (existingIndex >= 0) {
        const accumulatedContent = getAccumulatedStreamingContent(message);
        const previous = instance.outputBuffer[existingIndex];
        const previousContent = previous.content ?? '';
        const statusPolicy = getStreamingStatusMergePolicy(previous, message);
        if (statusPolicy === 'ignore') return;
        const replaceStatus = statusPolicy === 'replace';
        if (!replaceStatus && streamingState === true && accumulatedContent.length < previousContent.length) {
          logger.warn('[STREAMING_DROP] streaming update shrank content', {
            instanceId: instance.id,
            messageId: message.id,
            previousLength: previousContent.length,
            newLength: accumulatedContent.length,
            hasAccumulatedContentMeta: !!(message.metadata && 'accumulatedContent' in message.metadata),
          });
        }
        // Assistant snapshots must not rewind committed text after a provider reset.
        // ACP status notices replace their prose; metadata/thinking still update.
        const nextContent = replaceStatus ? accumulatedContent : nextMonotonicStreamingContent(previousContent, accumulatedContent);
        instance.outputBuffer[existingIndex] = {
          ...previous,
          content: nextContent,
          metadata: message.metadata,
          thinking: message.thinking
            ? stabilizeThinkingBlocks(previous.thinking, message.thinking)
            : previous.thinking,
          thinkingExtracted: message.thinkingExtracted ?? previous.thinkingExtracted,
        };
        // Adapter output publishes once, with raw provenance, after the buffer update.
        if (options?.emitStreamingUpdate !== false) this.emit('output', {
          instanceId: instance.id, message: instance.outputBuffer[existingIndex]
        });
        return;
      }
    }

    const messageToStore = streamingState === true || streamingState === false
      ? { ...message, content: getAccumulatedStreamingContent(message) }
      : message;

    instance.outputBuffer.push(messageToStore);

    // Record token stats (best-effort)
    try {
      const statsService = getTokenStatsService();
      const contentText = typeof messageToStore.content === 'string'
        ? messageToStore.content
        : JSON.stringify(messageToStore.content);
      statsService.record({
        instanceId: instance.id,
        toolType: statsService.classifyToolType(messageToStore),
        tokenCount: getTokenCounter().countTokens(contentText),
        charCount: contentText.length,
        truncated: !!(messageToStore.metadata?.['truncated']),
        metadata: messageToStore.metadata ? { toolName: messageToStore.metadata['toolName'] } : undefined
      });
    } catch (error) {
      // Stats are best-effort: never fail the message flow over telemetry,
      // but make failures observable instead of disappearing entirely.
      logger.debug('Token stats recording failed (best-effort)', {
        instanceId: instance.id,
        ...errorDiagnostic(error),
      });
    }

    const settings = this.settings.getAll();
    const bufferSize = settings.outputBufferSize;

    if (instance.outputBuffer.length > bufferSize) {
      getSessionContinuityManagerIfInitialized()?.markConversationIncomplete(instance.id);
      // Move a batch of the oldest messages at once. Moving one per new message wrote one file per message to disk
      // storage and rewrote the session's whole storage index each time.
      const keep = bufferSize - Math.min(100, Math.max(1, Math.floor(bufferSize / 10))) + 1;
      const overflow = instance.outputBuffer.slice(0, instance.outputBuffer.length - keep);
      if (settings.enableDiskStorage) {
        this.outputStorage.storeMessages(instance.id, overflow).catch((err) => {
          logger.error('Failed to store output to disk', undefined, { instanceId: instance.id, ...errorDiagnostic(err) });
        });
      }

      // The prompts are the task. Keep a bounded copy beside the buffer so a
      // swapped or restarted session can still state the original request —
      // this survives disk storage being off, and a failed disk write. It is
      // deliberately not re-seated into outputBuffer, which is addressed by
      // position by fork and rewind.
      instance.retainedPrompts = mergeRetainedPrompts(instance.retainedPrompts, overflow);
      instance.outputBuffer = instance.outputBuffer.slice(-keep);
    }

    // Ingest to context systems through the B3 ContextEngine boundary. A phone-app member's conversation stays out of
    // the owner's shared memory and learning.
    if (memberProfileIdOf(instance.metadata)) return;
    if (this.deps.ingestContext) {
      this.deps.ingestContext(instance, message);
    } else {
      this.deps.ingestToRLM(instance.id, message);
      this.deps.ingestToUnifiedMemory(instance, message);
    }
  }

  // ============================================
  // Context Overflow Failsafe
  // ============================================

  /**
   * Check if context usage has crossed the warning threshold and send delegation guidance
   */
  private checkContextWarningThreshold(
    instanceId: string,
    instance: Instance,
    usage: ContextUsage,
  ): void {
    if (usage.source === 'thread-compacted') return;
    // Skip if already warned
    if (this.overflow.hasWarning(instanceId)) return;
    // Skip child instances — they don't spawn children
    if (instance.parentId !== null) return;
    // Skip if not busy
    if (instance.status !== 'busy') return;
    // LT-034: `percentage` is only a context-window figure when the provider
    // reports occupancy. For aggregate-only providers it is cumulative spend,
    // so this threshold fires on total tokens billed rather than on context
    // pressure — injecting "your context is at 85% capacity, delegate to
    // children" into a session whose context is nearly empty. That guidance
    // goes into the conversation, so a false positive actively degrades the
    // run rather than merely misinforming the UI.
    //
    // Deliberately checked before the threshold, not folded into it: there is
    // no correct threshold for a number that is not measuring this.
    if (!isOccupancyPressureReading(usage)) return;
    // Skip if under threshold
    if (usage.percentage < 80) return;
    // Skip adapters that auto-compact internally (Claude CLI, Codex
    // app-server): the provider owns compaction, so Harness does not coach it.
    const adapter = this.deps.getAdapter(instanceId);
    if (adapter) {
      const capabilities = getAdapterRuntimeCapabilities(adapter);
      if (capabilities.selfManagedAutoCompaction === true) {
        return;
      }
    }

    this.overflow.markWarning(instanceId);

    // At most two decimals; whole numbers stay whole (85%, not 85.00%).
    const percentage = Number(usage.percentage.toFixed(2));
    const warningMessage: OutputMessage = {
      id: generateId(),
      timestamp: Date.now(),
      type: 'system',
      content: `Context usage at ${percentage}% (${usage.used} / ${usage.total} tokens). Sending delegation guidance.`,
      metadata: { contextWarning: true }
    };
    this.addToOutputBuffer(instance, warningMessage);
    this.emit('output', { instanceId, message: warningMessage });

    const guidance = [
      '[SYSTEM: Context Usage Warning]',
      `Your context is at ${percentage}% capacity (${usage.used} / ${usage.total} tokens).`,
      'To avoid hitting the limit:',
      '1. Do NOT read large files directly — spawn child instances for file reading.',
      '2. Use get_child_summary instead of get_child_output for results.',
      '3. Summarize rather than copying full file contents.',
      '[END SYSTEM WARNING]'
    ].join('\n');

    this.continuityInputQueue.queueContextWarning(instanceId, guidance);
  }

  // ============================================
  // Cleanup
  // ============================================
  /**
   * Force cleanup an adapter when errors occur.
   * A completion emitted in the same turn is recorded first (LT-674).
   */
  async forceCleanupAdapter(instanceId: string): Promise<void> {
    await Promise.resolve();
    const pending = this.completionTasks.cleanupReady(instanceId);
    if (pending.length > 0) await Promise.all(pending);
    const adapter = this.deps.getAdapter(instanceId);
    if (!adapter || isAdapterStopping(adapter)) return;

    logger.info('Force cleaning up adapter', { instanceId });

    try {
      await adapter.terminate(false);
    } catch (error) {
      logger.error('Error during force cleanup', undefined, { instanceId, ...errorDiagnostic(error) });
    } finally {
      this.deps.deleteAdapter(instanceId);
    }
  }

}
