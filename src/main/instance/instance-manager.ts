/**
 * Instance Manager - Coordinator for all CLI instances
 *
 * This is a thin coordinator that delegates to specialized managers:
 * - InstanceStateManager: State, adapters, batch updates
 * - InstanceLifecycleManager: Create, terminate, restart, mode changes
 * - InstanceCommunicationManager: Adapter events, message passing
 * - ContextWorkerClient: worker-owned RLM and unified memory context
 * - InstanceOrchestrationManager: Child spawning, fast-path retrieval
 * - InstancePersistenceManager: Session export, import, storage
 */
import type { AuthRepairTurn } from './instance-auth-repair-handler';
import { EventEmitter } from 'events';
import { createHash } from 'node:crypto';
import { ProviderRuntimeEventBus } from '../providers/provider-runtime-event-bus';
import { getLogger } from '../logging/logger';
import { logPromptInjection } from '../logging/prompt-injection-log';
import { errorDiagnostic, textDiagnostic } from '../logging/source-diagnostics';
import { generateChildPrompt, stripOrchestrationMarkers } from '../orchestration/orchestration-protocol';
import { getCommandManager } from '../commands/command-manager';
import { appendActiveGoalContext } from '../commands/goal-command';
import { executeGoalLoopCommandForInstanceInput } from '../commands/goal-loop-command';
import { resolveSessionReferences } from '../session/session-reference-resolver';
import { getActionCircuitBreaker } from '../security/action-circuit-breaker';
import { forgetLspFeedbackInstance } from '../codemem/lsp-feedback-registration';
import { getSettingsManager } from '../core/config/settings-manager';
import { getTaskManager } from '../orchestration/task-manager';
import { isScoutSpawn, scoutReasoningEffort } from '../orchestration/scout-defaults';
import { removeInstanceBrowserToolsMode } from './lifecycle/browser-tool-scoping';
import { removeInstanceComputerUseMode } from './lifecycle/computer-use-scoping';
import { removeInstanceHardened } from './lifecycle/hardened-mode-scoping';
import { removeInstanceSignalFence } from './lifecycle/signal-fence-scoping';
import { removeInstanceContainedExecution } from './lifecycle/contained-execution-scoping';
import { removeInstanceLinearRun } from './lifecycle/linear-run-session-scoping';
import { removeInstanceLivetestBrowserTools } from './lifecycle/livetest-child-browser-tools-scoping';
import { removeInstanceTaskTools } from './lifecycle/task-tools-scoping';
import { getHandoffStateService } from '../session/handoff-state-service';
import { getSessionQueueService } from '../session/session-queue-service';
import { getNotificationService } from '../notifications/notification-service';
import {
  createAccountFailoverCoordinator,
  currentAccountProfileId,
} from '../providers/account-pool/account-failover-wiring';
import { buildParkFailoverOfferNotification } from './instance-failover';
import type { RoutingDecision } from '../routing';
import type { SpawnChildCommand } from '../orchestration/orchestration-protocol';
import { getWorkerNodeRegistry, resolveWorkerNodeTarget } from '../remote-node/worker-node-registry';
import type {
  DesiredRuntime,
  Instance,
  InstanceCreateConfig,
  InstanceStatus,
  ExportedSession,
  FileAttachment,
  ForkConfig,
  IdleInstanceInfo,
  InterruptOrigin,
  OutputMessage,
  RuntimeChangeRequest
} from '../../shared/types/instance.types';
import { generateId, generateInstanceId } from '../../shared/utils/id-generator';
import { addAllowedRoot } from '../security/path-validator';
import {
  resolveCliType,
  type CliAdapter,
} from '../cli/adapters/adapter-factory';
import { InstanceStateManager } from './instance-state';
import { InstanceLifecycleManager, type RestartOutcome } from './instance-lifecycle';
import { InstanceCommunicationManager } from './instance-communication';
import { getContextWorkerClient } from './context-worker-client';
import type { InstanceContextPort } from './instance-context-port';
import { InstanceEventAggregator, type InstanceEventLogQuery } from './instance-event-aggregator';
import type { InstanceEventEnvelope } from '@contracts/types/instance-events';
import { InstanceOrchestrationManager } from './instance-orchestration';
import { adoptInstance } from './instance-adoption';
import { InstancePersistenceManager } from './instance-persistence';
import { forkNativeAdapterSession } from './instance-native-fork';
import { InstanceSettledTracker } from './instance-settled-tracker';
import { InstanceChildCompletionHandler } from './instance-child-completion-handler';
import type {
  InstanceSettledEvent,
  InstanceSettledWaitOptions,
} from './instance-settled-tracker';
import { WarmStartManager } from './warm-start-manager';
import { stopProviderAutoContinuation } from './provider-auto-continuation';
import { adapterHasActiveProviderTurn, adapterHasActiveToolCalls, adapterHasPendingLiveAsk, StuckProcessDetector } from './stuck-process-detector';
import { buildInteractivePromptNotice, buildStuckNotice } from './stall-notices';
import { shouldProbeAdapterProcess, StaleRuntimeReconciler } from './stale-runtime-reconciler';
import { getAutoTitleService } from './auto-title-service';
import { productionCoreDeps } from './instance-deps';
import { getSessionContinuityManager } from '../session/session-continuity';
import type { ResolvedRecoveryCandidate } from '../session/session-recovery-candidate-service';
import type { RecoverSessionResult } from '../../shared/types/session-recovery.types';
import { reviveContinuitySession } from './lifecycle/continuity-revival';
import { InstanceContinuityRecovery } from './lifecycle/instance-continuity-recovery';
import { createInstanceManagerObserverEmitter } from './lifecycle/safe-event-observers';
import { HarnessMcpStartupRecovery } from './lifecycle/harness-mcp-startup-recovery';
import { inheritSubagentPermissions } from './instance-permissions-facade';
import { InstancePermissionRequestFlow } from './instance-permission-request-flow';
import type { ResumeDeferredOptions } from './lifecycle/deferred-permission-options';
import { resumeDeferredPermissionWithPolicy } from './lifecycle/resume-deferred-live-policy';
import { awaitInstanceInputReady, waitForInstanceInputPreparation } from './instance-input-ready';
import { cleanupAdjudicatorBreakerForInstance } from '../security/approval-adjudicator';
import { deleteContextManifest } from '../context/context-manifest-store';
import type { UserActionRequest } from '../orchestration/orchestration-handler';
import { BaseCliAdapter, type AdapterRuntimeCapabilities } from '../cli/adapters/base-cli-adapter';
import { getCompactionCoordinator } from '../context/compaction-coordinator.js';
import { getContextEngine } from '../context/context-engine.js';
import { getProviderQuotaService } from '../core/system/provider-quota-service';
import { getProviderLimitLedgerPort } from '../core/system/provider-limit-ledger';
import { getInstanceProviderLimitHandler } from './instance-provider-limit-handler';
import { createProviderLimitCommunicationCallbacks, holdQueuedInstanceInput, holdRejectedOrchestrationResponse } from './instance-provider-limit-runtime';
import { createAuthRepairAccountDeps, createAuthRepairCommunicationCallbacks } from './instance-auth-repair-runtime';
import { getInstanceAuthRepairHandler } from './instance-auth-repair-handler';
import {
  assertInstanceLifecycleHookAllowed,
  dispatchInstanceLifecycleHook,
} from './instance-lifecycle-hooks';
import type {
  ProviderName,
  ProviderRuntimeEvent,
  ProviderRuntimeEventEnvelope,
} from '@contracts/types/provider-runtime-events';
import { buildProviderRuntimeEventIngress } from './instance-provider-event-ingress';
import { observeToolLoopEvent as observeToolLoopEventWiring, resolveToolLoopWiringDeps, type ToolLoopWiringDeps } from './instance-tool-loop-wiring';
import { configureUsageOverageStop } from './instance-usage-overage-wiring';
import { toProviderOutputEvent } from '../providers/provider-output-event';
import { toJsonSafeProviderEventPayload } from '../providers/provider-event-raw-payload';
import { getProviderRuntimeService } from '../providers/provider-runtime-service';
import { emitPluginHook } from '../plugins/hook-emitter';
import type { PluginRoutingAudit } from '../../shared/types/plugin.types';
import { getPauseCoordinator } from '../pause/pause-coordinator';
import { waitForGlobalPauseInput } from '../global-pause/global-pause-input';
import { OrchestratorPausedError } from '../pause/orchestrator-paused-error';
import { IPC_CHANNELS } from '@contracts/channels';
import type { WindowManager } from '../window-manager';
import {
  getHistoryRestoreCoordinator,
  type HistoryRestoreCoordinatorOptions,
  type HistoryRestoreCoordinatorResult,
} from '../history/history-restore-coordinator';
import { recordSentPrompt } from '../prompt-history/record-sent-prompt';
import { resolveSpawnReasoningEffort } from './lifecycle/reasoning-effort-resolution';
import {
  INPUT_CONTEXT_DEADLINE_MS,
  buildContextBlock,
  buildInputContextMetadata,
  buildInputContexts,
  logInputContexts,
  queueDeferredInputContexts,
  resolveInputContextsBeforeDeadline,
  runInputPreflight,
  type InputContextAssemblyDeps,
} from './instance-input-contexts';
import {
  getResourceGovernorCreationBlockReason,
  sanitizeCreateConfig,
  summarizeInputRequiredPayload,
  summarizeLogText,
} from './instance-manager-logging';
import {
  drainContextEvidenceQueue,
  getContextEvidenceCoordinator,
} from '../context-evidence/context-evidence-coordinator';
import {
  throwIfInstanceInputAborted,
  isAutomaticInstanceInput,
  type InstanceSendInputOptions,
} from './instance-input-cancellation';
import { summarizeCreateInstanceConfig } from './lifecycle/instance-create-logging';
import type { PersonInputOrigin } from '../../shared/types/input-provenance.types';
import { automatedResendInput, formatInternalInputForProvider, heldTurnResendInput, internalInputMetadata } from './internal-input-provenance';
import { WATCHER_APPROVAL_METADATA_KEY } from '../session-watcher/watcher-brief';
import { getInputTurnRegistry } from './input-turn-registry';
import { cancelInstanceProviderLimitResumes } from './instance-provider-limit-resume-scheduler';
import { resolveNativeOpenCodeCommandInput } from '../commands/provider-native-commands';
import { dispatchNativeOpenCodeCommand } from './instance-native-command-input';
import { runInstanceLocalInput } from './instance-local-input';
import { parseSwitchModeApprovalReply } from './instance-switch-mode-reply';
import { InputRequestReceiptRecorder } from './input-request-receipts';
import { bindInputRequestReceipts } from './input-request-receipt-wiring';
import { bindInstanceNativeCommandForwarding } from './instance-native-command-catalog';
import { getHarnessGuidance } from '../orchestration/harness-guidance';
import { findPendingInitialPrompt, takePendingInitialPromptGuidance } from './lifecycle/initial-prompt-recovery';
import { compactForOverflow } from './overflow-compaction-route';
import { captureOverflowRecoveryOwner } from './overflow-recovery-owner';
import { findMessageDeliveryTarget, withMessageDelivery } from './message-delivery';
import { personInputOrigin, withoutInputOrigin } from './person-input-origin';
import { getSendInputTimeoutMs } from '../../shared/utils/send-refusal';
import { getWorkAdmission } from '../work-admission/work-admission';
const logger = getLogger('InstanceManager');
const CHILD_STARTUP_TIMEOUT_MS = 60_000;
const INPUT_PREFLIGHT_DEADLINE_MS = 5_000;
const STEER_INTERRUPT_STATUSES = new Set<InstanceStatus>([
  'busy',
  'processing',
  'thinking_deeply',
  'waiting_for_permission',
]);
export interface InstanceStateChangedEvent {
  instanceId: string;
  status: InstanceStatus;
  previousStatus?: InstanceStatus;
  timestamp: number;
  instance?: Instance;
}

export type { InstanceSettledEvent, InstanceSettledWaitOptions };

export class InstanceManager extends EventEmitter {
  // Sub-managers
  private state: InstanceStateManager;
  private lifecycle: InstanceLifecycleManager;
  private communication: InstanceCommunicationManager;
  private context: InstanceContextPort;
  private orchestrationMgr: InstanceOrchestrationManager;
  private persistence: InstancePersistenceManager;
  private warmStart: WarmStartManager;
  private stuckDetector: StuckProcessDetector;
  private staleReconciler: StaleRuntimeReconciler;
  private settledTracker: InstanceSettledTracker;
  private childCompletion: InstanceChildCompletionHandler;
  private lifecycleEvents = new InstanceEventAggregator();
  private continuityRecovery!: InstanceContinuityRecovery;
  private readonly emitObserversSafely = createInstanceManagerObserverEmitter(this);

  // In-flight create/input preparation, including awaits before an adapter reports a turn.
  private pendingSessionOperations = 0;

  // Tracking
  private hasReceivedFirstMessage = new Set<string>();
  private settings = getSettingsManager();
  private readonly toolLoopWiringDeps: ToolLoopWiringDeps;
  private readonly mcpStartupRecovery = new HarnessMcpStartupRecovery({
    getInstance: (id) => this.state.getInstance(id),
    restartInstance: (id) => this.restartInstance(id),
    emitNotice: (id, message) => this.communication.emitSystemOutput(id, message),
  });
  private readonly permissionRequests = new InstancePermissionRequestFlow({
    getInstance: (id) => this.getInstance(id),
    sendInputResponse: (id, response, permissionKey) => this.sendInputResponse(id, response, permissionKey),
    resumeAfterDeferredPermission: (id, approved, options) => this.resumeAfterDeferredPermission(id, approved, undefined, options),
    addToOutputBuffer: (inst, msg) => this.communication.addToOutputBuffer(inst, msg),
    publishOutput: (id, msg) => this.publishOutput(id, msg),
    emit: (event, payload) => this.emit(event, payload),
    getContext: () => this.context,
  });
  /** Leaves a calm line in the history when a question or approval closes. Never sent to the model. */
  private readonly requestReceipts = new InputRequestReceiptRecorder({
    writeReceipt: (id, content, metadata) => this.emitSystemMessage(id, content, { ...metadata }),
    isYoloOn: (id) => this.state.getInstance(id)?.yoloMode === true,
  });
  private readonly providerEventBus = new ProviderRuntimeEventBus(
    (envelope) => this.emit('provider:normalized-event', envelope),
    {
      onRawBackedEvent: (envelope) => this.emit('provider:raw-event', envelope),
    },
  );
  private readonly handlePause = (): void => {
    this.interruptActiveTurnsForPause();
  };

  constructor(
    private readonly windowManager?: Pick<WindowManager, 'sendToRenderer'>,
    contextPort?: InstanceContextPort,
    injectedToolLoopDeps?: Partial<ToolLoopWiringDeps>,
  ) {
    super();
    this.toolLoopWiringDeps = resolveToolLoopWiringDeps({
      getAutoInterruptSetting: () => this.settings.get('toolLoopAutoInterrupt'),
      getProvider: (instanceId) => this.state.getInstance(instanceId)?.provider,
      interruptInstance: (instanceId) => this.interruptInstance(instanceId, 'tool-loop-auto'),
    }, injectedToolLoopDeps);
    // Session usage-overage stop: live CLI telemetry that says the subscription
    // window is refused (e.g. the Claude 5-hour limit) or paid overage is being
    // consumed stops the session instead of quietly billing API-priced overage.
    configureUsageOverageStop({
      getAllowOverageSetting: () => this.settings.get('sessionAllowProviderOverage') === true,
      interruptInstance: (instanceId) => this.interruptInstance(instanceId, 'usage-overage'),
      holdOnUsageLimit: (instanceId, signal) => getInstanceProviderLimitHandler().maybeParkOnUsageLimit({
        instanceId, resetAtHint: signal.resetAtHint, reason: signal.reason,
      }),
    });

    // Initialize the warm-start manager. The spawnAdapter callback creates a
    // fresh adapter for the given provider and immediately spawns it so that
    // the process is ready when the next createInstance() call arrives.
    this.warmStart = new WarmStartManager({
      spawnAdapter: async (provider, options) => {
        const settingsAll = this.settings.getAll();
        const resolvedCliType = await resolveCliType(
          provider as Parameters<typeof resolveCliType>[0],
          settingsAll.defaultCli
        );
        const adapter: CliAdapter = getProviderRuntimeService().createAdapter({
          cliType: resolvedCliType,
          options: {
            workingDirectory: options.workingDirectory,
            reasoningEffort: resolveSpawnReasoningEffort({}, resolvedCliType),
          },
        });
        await adapter.spawn();
        return adapter;
      },
      killAdapter: async (adapter) => {
        await (adapter as CliAdapter).terminate(false);
      },
    });
    // Initialize sub-managers with dependencies
    this.state = new InstanceStateManager();
    this.settledTracker = new InstanceSettledTracker({
      getInstance: (id) => this.state.getInstance(id),
      emitter: this,
    });
    this.context = contextPort ?? getContextWorkerClient();
    this.orchestrationMgr = new InstanceOrchestrationManager({
      getInstance: (id) => this.state.getInstance(id),
      getInstanceCount: () => this.state.getInstanceCount(),
      createChildInstance: (parentId, cmd, routing) => this.createChildInstance(parentId, cmd, routing),
      sendInput: (id, msg, options) => this.sendInput(id, msg, undefined, options),
      terminateInstance: (id, graceful) => this.terminateInstance(id, graceful),
      getAdapter: (id) => this.state.getAdapter(id),
      recordTaskOutcome: (taskId, success, score) => this.context.recordTaskOutcome(taskId, success, score),
      holdRejectedResponse: (id, adapter, error) => holdRejectedOrchestrationResponse(this.state.getInstance(id), adapter, error),
      holdQueuedResponse: (id) => holdQueuedInstanceInput(id),
    });
    this.childCompletion = new InstanceChildCompletionHandler({
      getInstance: (id) => this.state.getInstance(id),
      addToOutputBuffer: (inst, msg) => this.communication.addToOutputBuffer(inst, msg),
      publishOutput: (instanceId, message) => this.publishOutput(instanceId, message),
      terminateInstance: (id, graceful) => this.terminateInstance(id, graceful),
      getOrchestrationHandler: () => this.orchestrationMgr.getOrchestrationHandler(),
    });
    this.stuckDetector = new StuckProcessDetector({
      isProcessAlive: (id) => {
        const adapter = this.state.getAdapter(id);
        return adapter?.isRunning() ?? false;
      },
      hasExternalActivity: (id) => this.orchestrationMgr.hasActiveWork(id) || adapterHasPendingLiveAsk(this.state.getAdapter(id)),
      hasActiveToolCall: (id) => adapterHasActiveToolCalls(this.state.getAdapter(id)),
      hasActiveProviderTurn: (id) => adapterHasActiveProviderTurn(this.state.getAdapter(id)),
    });
    this.staleReconciler = StaleRuntimeReconciler.getInstance({
      getInstances: () => this.state.getAllInstances(),
      shouldProbeProcess: (id) => shouldProbeAdapterProcess(this.state.getAdapter(id), this.state.getInstance(id)?.processId),
      markRuntimeLost: (id) => {
        const inst = this.state.getInstance(id);
        if (!inst) return;
        inst.processId = null;
        // Surface WHY the instance died instead of leaving a bare "error" badge.
        // The reconciler reached here because the CLI's PID is gone but no exit
        // event fired (crash, OOM, machine sleep). A transcript system note turns
        // the silent death into an actionable one. The status flip to `error`
        // below removes `error` from the reconciler's live-status set, so this
        // note is emitted exactly once.
        const note = {
          id: generateId(),
          timestamp: Date.now(),
          type: 'system' as const,
          content:
            '⚠️ Runtime lost — the CLI process exited unexpectedly without an exit event '
            + '(likely a crash, out-of-memory, or the machine slept). Resume or restart this '
            + 'session to continue.',
          metadata: { runtimeLost: true },
        };
        this.communication.addToOutputBuffer(inst, note);
        this.publishOutput(id, note);
        this.updateInstanceStatus(id, 'error', { reason: 'runtime_lost' });
      },
    });
    // Communication manager needs dependencies
    this.communication = new InstanceCommunicationManager({
      getInstance: (id) => this.state.getRuntimeInstance(id),
      isInstancePublished: (id) => this.state.isInstancePending?.(id) !== true,
      getAdapter: (id) => this.state.getRuntimeAdapter(id),
      getQueuedInputReadyId: (id) => this.settings.get('persistSessionContent')
        ? getSessionQueueService().getReadyHandoffId(id) : undefined,
      setAdapter: (id, adapter) => this.state.setAdapter(id, adapter),
      deleteAdapter: (id) => this.state.deleteRuntimeAdapter(id),
      transitionState: (instance, status) => this.lifecycle.transitionStatePublic(instance, status),
      queueUpdate: (id, status, ctx, diffStats, displayName, error, executionLocation, sessionState, activityState, currentModel, waitReason) => (
        this.state.queueUpdate(
          id,
          status,
          ctx,
          diffStats,
          displayName,
          error,
          executionLocation,
          sessionState,
          activityState,
          currentModel,
          waitReason,
        )
      ),
      getDiffTracker: (id) => this.state.getDiffTracker(id),
      processOrchestrationOutput: (id, content) => this.orchestrationMgr.processOrchestrationOutput(id, content),
      onInterruptedExit: (id) => this.runSessionOperation(() => this.lifecycle.respawnAfterInterrupt(id)),
      onUnexpectedExit: (id) => this.respawnAfterUnexpectedExit(id),
      onInterruptSettled: (id) => this.lifecycle.noteInterruptSettled(id),
      onMcpServersStatus: (id, generation, servers) => this.mcpStartupRecovery.recordStartupStatus(id, generation, servers),
      onStatusSettled: (id) => this.mcpStartupRecovery.noteSettled(id),
      ingestContext: (inst, msg) => getContextEngine().ingest({
        instance: inst,
        message: msg,
        contextPort: this.context,
      }),
      ingestToRLM: (id, msg) => this.context.ingestToRLM(id, msg),
      ingestToUnifiedMemory: (inst, msg) => this.context.ingestToUnifiedMemory(inst, msg),
      compactContext: (id, resumeTurn) => compactForOverflow({
        getInstance: (instanceId) => this.state.getInstance(instanceId),
        getAdapter: (instanceId) => this.state.getAdapter(instanceId),
        compactBuffers: (instanceId, instance) => this.context.compactContext(instanceId, instance),
        compactInstance: (instanceId, options) => getContextEngine().compactInstance(instanceId, options),
        emitSystemNotice: (instance, content) => this.emitSystemMessage(instance.id, content),
      }, id, resumeTurn, captureOverflowRecoveryOwner(
        id, (instanceId) => this.state.getInstance(instanceId), (instanceId) => this.state.getAdapter(instanceId),
      )),
      refreshAdapterRuntimeConfig: (id) => this.lifecycle.refreshAdapterRuntimeConfig(id),
      onChildExit: (childId, child, exitCode) => this.handleChildExit(childId, child, exitCode),
      onOutput: (id, content) => this.stuckDetector.recordOutput(id, content),
      onToolStateChange: (id, state) => this.stuckDetector.updateState(id, state),
      // 2026-07-11 park-fix plan §Phase 5: investigated whether a Loop-Mode
      // iteration could reach this hook and double-park alongside the loop's
      // own LoopProviderLimitHandler (loop-provider-limit-handler.ts). It
      // cannot, today: Loop Mode turns never call InstanceCommunicationManager
      // .sendInput()/setupAdapterEvents() at all. The chain is
      // LoopCoordinator.invokeChild() -> invokeLoopChildIteration()
      // (loop-child-invoker.ts) -> emits 'loop:invoke-iteration' ->
      // registerDefaultLoopInvoker (default-invokers.ts) -> raw
      // `adapter.sendMessage()` on an adapter the invoker owns directly
      // (persistentLoopAdapters), never registered with this instance's
      // InstanceCommunicationManager. So this hook — and `tryParkOnProviderLimit`
      // in instance-communication.ts — never fires for a loop-driven turn; only
      // LoopProviderLimitHandler.handleProviderLimit() can park a loop. If a
      // future change routes loop turns through InstanceManager.sendInput (as
      // the parent/child `message-child` orchestration path already does for
      // non-loop child instances), this comment's premise breaks and this hook
      // needs a loop-ownership guard (e.g. via `this.orchestrationMgr
      // .hasActiveWork(id)`, already used by StuckProcessDetector above) before
      // it fires.
      ...createProviderLimitCommunicationCallbacks((id) => this.state.getInstance(id)),
      ...createAuthRepairCommunicationCallbacks((id) => this.state.getInstance(id)),
      onAuthRepairReplayComplete: (id) => getInstanceAuthRepairHandler().completeReplay(id),
      clearProviderLimitAfterSuccessfulTurn: getProviderLimitLedgerPort().clearAfterSuccessfulTurn,
      createSnapshot: (id, name, desc, trigger) => {
        try {
          getSessionContinuityManager().createSnapshot(id, name, desc, trigger);
        } catch {
          // Non-critical — don't fail the operation
        }
      },
      getBudgetTracker: (id) => {
        try {
          return getCompactionCoordinator().getBudgetTracker(id);
        } catch {
          return undefined;
        }
      },
      getContextUsage: (id) => {
        const inst = this.state.getInstance(id);
        return inst?.contextUsage;
      },
      emitProviderRuntimeEvent: (instanceId, event, options) =>
        this.emitProviderRuntimeEvent(instanceId, event, options),
      captureProviderRuntimeEvent: (instanceId, event, options) =>
        this.captureProviderRuntimeEvent(instanceId, event, options),
      captureContextEvidenceToolResult: (input) =>
        getContextEvidenceCoordinator().captureRuntimeToolResult(input),
      drainContextEvidence: drainContextEvidenceQueue,
    });

    // Wire the opt-in regular-session provider-limit handler to park an instance,
    // drive its countdown chip, and re-send the throttled turn after reset.
    getInstanceProviderLimitHandler().configure({
      isEnabled: () => this.settings.get('instanceProviderLimitResumeEnabled') === true,
      setWaitReason: (id, waitReason) => this.queueInstanceUpdate(id, { waitReason }),
      cancelDurableResumes: (id) => void cancelInstanceProviderLimitResumes({ instanceId: id, historyThreadId: this.state.getInstance(id)?.historyThreadId }),
      resendInput: (id, prompt) => {
        const resend = heldTurnResendInput(this.state.getInstance(id), prompt);
        void this.sendInput(id, resend.message, undefined, resend.options).catch((err) =>
          logger.warn('Provider-limit resume re-send failed', {
            instanceId: id,
            ...errorDiagnostic(err),
          }),
        );
      },
      getQuotaSnapshot: (provider, accountProfileId) => {
        try {
          return getProviderQuotaService().getSnapshot(provider, accountProfileId);
        } catch {
          return null;
        }
      },
      refreshQuotaSnapshot: (provider) => {
        void getProviderQuotaService().refresh(provider).catch((err) => {
          logger.debug('Provider-limit park-miss snapshot refresh failed', {
            provider,
            ...errorDiagnostic(err),
          });
        });
      },
      probeQuotaSnapshot: async (provider, accountProfileId) => {
        try {
          return await getProviderQuotaService().refresh(provider, accountProfileId);
        } catch {
          return null;
        }
      },
      providerLimitLedger: getProviderLimitLedgerPort(),
      accountFailover: createAccountFailoverCoordinator({
        getInstance: (id) => this.state.getInstance(id),
        applyRuntimeChange: (id, desired) => this.applyAccountHandoff(id, desired),
        resendInput: (id, prompt) => {
          const resend = automatedResendInput(prompt);
          // A user's held turn is already in the transcript: re-send it without a second bubble.
          return this.sendInput(id, resend.message, undefined,
            resend.options.internalSource ? resend.options : { ...resend.options, isRetry: true });
        },
        reportResendFailure: (id) => {
          this.emitObserversSafely('instance:account-resend-failed', id);
          this.emitSystemMessage(id,
            'The account switched, but the interrupted message could not be confirmed. Check the conversation before sending it again.',
            { accountFailover: true, accountFailoverOutcome: 'resend-failed' });
        },
      }),
      emitSystemMessage: (id, content, metadata) => this.emitSystemMessage(id, content, metadata),
      // WS7 Phase B offered switch: notify when a long park has fallbacks available.
      onParked: (parked) => {
        this.emitObserversSafely('instance:provider-limit-parked', parked);
        const { instanceId, provider, resumeAt } = parked;
        const offer = buildParkFailoverOfferNotification({
          instance: this.state.getInstance(instanceId), provider, resumeAt,
          offerAfterMinutes: this.settings.get('sessionFailoverOfferAfterMinutes'),
        });
        if (!offer) return;
        try { getNotificationService().notify({ ...offer, urgency: 'normal' }); } catch { /* best-effort */ }
      },
      getWorkspaceCwd: (id) => this.state.getInstance(id)?.workingDirectory,
      getThreadIdentifiers: (id) => {
        const inst = this.state.getInstance(id);
        return inst ? { historyThreadId: inst.historyThreadId, sessionId: inst.sessionId } : null;
      },
      getProviderModel: (id) => {
        const inst = this.state.getInstance(id);
        return inst ? { provider: inst.provider, model: inst.currentModel ?? null, accountProfileId: currentAccountProfileId(inst) } : null;
      },
      isResumable: (id) => { const inst = this.state.getInstance(id); return !!inst && inst.status !== 'terminated' && inst.status !== 'failed'; },
    });

    // In-session auth repair: a signed-out turn moves to another signed-in account
    // when the pool has one; otherwise a banner, resuming once the user signs in.
    getInstanceAuthRepairHandler().configure({
      setWaitReason: (id, waitReason) => this.queueInstanceUpdate(id, { waitReason }),
      ...createAuthRepairAccountDeps((id) => this.state.getInstance(id), (id, text, meta) => this.emitSystemMessage(id, text, meta)),
      revive: async (id) => {
        // Auth failure leaves a live Instance record but force-cleans its
        // adapter. Archive revival cannot find that shape (LT-168); the normal
        // restart path is the in-place primitive that restores its adapter and
        // native provider session.
        const result = await this.restartInstance(id);
        if (!result.success) {
          logger.warn('Auth-repair restart failed', {
            instanceId: id,
            ...errorDiagnostic(result.error),
          });
          return null;
        }
        return id;
      },
      // Re-send the already-resolved provider turn verbatim. Going back through
      // InstanceManager.sendInput() would resolve slash commands and retrieved
      // context a second time, and would lose the original context block.
      resendInput: (id, turn) => this.resendPreparedInput(id, turn),
    });

    // Lifecycle manager needs dependencies
    this.lifecycle = new InstanceLifecycleManager({
      getInstance: (id) => this.state.getRuntimeInstance(id),
      setInstance: (inst) => this.state.setInstance(inst),
      deleteInstance: (id) => this.state.deleteRuntimeInstance(id),
      setPendingInstance: (inst) => this.state.setPendingInstance(inst),
      publishPendingInstance: (id) => this.state.publishPendingInstance(id),
      deleteRuntimeInstance: (id) => this.state.deleteRuntimeInstance(id),
      isInstancePublished: (id) => this.state.isInstancePending?.(id) !== true,
      releasePendingUpdate: (id) => this.state.releasePendingUpdate(id),
      clearPendingInstanceState: (id) => this.state.clearPendingInstanceState(id),
      getAdapter: (id) => this.state.getRuntimeAdapter(id),
      setAdapter: (id, adapter) => this.state.setAdapter(id, adapter),
      deleteAdapter: (id) => this.state.deleteRuntimeAdapter(id),
      setDiffTracker: (id, tracker) => this.state.setDiffTracker(id, tracker),
      deleteDiffTracker: (id) => this.state.deleteDiffTracker(id),
      getInstanceCount: () => this.state.getRuntimeInstanceCount(),
      forEachInstance: (cb) => this.state.forEachRuntimeInstance(cb),
      queueUpdate: (id, status, ctx, diffStats, displayName, error, executionLocation, sessionState, activityState, currentModel, waitReason, extras) => (
        this.state.queueUpdate(
          id,
          status,
          ctx,
          diffStats,
          displayName,
          error,
          executionLocation,
          sessionState,
          activityState,
          currentModel,
          waitReason,
          extras,
        )
      ),
      serializeForIpc: (inst) => this.state.serializeForIpc(inst),
      setupAdapterEvents: (id, adapter) => {
        this.communication.setupAdapterEvents(id, adapter);
        // Recovery runtimes acquire listeners before they become public.
        const instance = this.state.getRuntimeInstance(id);
        const generation = instance?.adapterGeneration;
        const restartEpoch = instance?.restartEpoch;
        adapter.on('stderr', () => {
          const current = this.state.getInstance(id);
          if (this.state.getAdapter(id) === adapter && current === instance
            && current?.adapterGeneration === generation && current?.restartEpoch === restartEpoch) this.stuckDetector.recordStderr(id);
        });
      },
      initializeRlm: (inst) => this.context.initializeRlm(inst),
      endRlmSession: (id) => this.context.endRlmSession(id),
      ingestInitialOutputToRlm: (inst, msgs) => this.context.ingestInitialOutputToRlm(inst, msgs),
      buildObservationContext: (taskContext, instanceId, taskType) =>
        this.context.buildObservationContext(taskContext, instanceId, taskType),
      buildWakeContextText: (wing, recordUsage) => this.context.buildWakeContextText(wing, recordUsage),
      buildMcpRuntimeToolContextSelection: (snapshot, query, maxTools) =>
        this.context.buildMcpRuntimeToolContextSelection(snapshot, query, maxTools),
      registerOrchestration: (id, wd, pid) => this.orchestrationMgr.registerInstance(id, wd, pid),
      unregisterOrchestration: (id) => this.orchestrationMgr.unregisterInstance(id),
      reconcileOrchestrationChildren: (id) => this.orchestrationMgr.reconcileChildrenAfterRestart(id),
      markInterrupted: (id) => this.communication.markInterrupted(id),
      clearInterrupted: (id) => this.communication.clearInterrupted(id),
      addToOutputBuffer: (inst, msg) => this.communication.addToOutputBuffer(inst, msg),
      queueContinuityPreamble: (id, preamble) => this.communication.queueContinuityPreamble(id, preamble, { userOnly: false }),
      queueRetrievedContext: (id, context) => this.communication.queueRetrievedContext(id, context),
      holdContinuityUntilAnswered: (id, text, attachments) => this.communication.holdContinuityUntilAnswered(id, text, attachments),
      clearFirstMessageTracking: (id) => this.hasReceivedFirstMessage.delete(id),
      markFirstMessageReceived: (id) => this.hasReceivedFirstMessage.add(id),
      clearPendingState: (id) => this.clearPendingInteractiveState(id),
      warmStartManager: this.warmStart,
      startStuckTracking: (id) => this.stuckDetector.startTracking(id),
      stopStuckTracking: (id) => this.stuckDetector.stopTracking(id),
      onToolStateChange: (id, state) => this.stuckDetector.updateState(id, state),
      getStateMachine: (id) => this.state.getStateMachine(id),
      setStateMachine: (id, machine) => this.state.setStateMachine(id, machine),
      deleteStateMachine: (id) => this.state.deleteStateMachine(id),
      queueInitialPromptForRenderer: (payload) => this.queueInitialPromptForRenderer(payload),
      initialPromptProviderLimitGate: this.communication.providerLimitGateForDirectTurn,
      coreDeps: (() => {
        try { return productionCoreDeps(); }
        catch (error) { logger.warn('productionCoreDeps() failed; using default wiring', { ...errorDiagnostic(error) }); return undefined; }
      })(),
    });
    this.continuityRecovery = new InstanceContinuityRecovery({
      createInstance: (config) => this.createInstance(config),
      createUnpublishedInstance: (config) => this.lifecycle.createUnpublishedInstance(config),
      getAllInstances: () => this.state.getAllInstances(),
      getInstance: (instanceId) => this.state.getInstance(instanceId),
      queueContinuityPreamble: (instanceId, preamble) => this.queueContinuityPreamble(instanceId, preamble),
      clearCommunication: (instanceId) => this.communication.cleanupCircuitBreaker(instanceId),
      clearPendingState: (instanceId) => this.state.clearPendingInstanceState(instanceId),
      removeProviderEvents: (instanceId) => this.providerEventBus.removeInstance(instanceId),
      clearSettledState: (instanceId) => this.settledTracker.clear(instanceId),
    });

    // Persistence manager needs dependencies
    this.persistence = new InstancePersistenceManager({
      getInstance: (id) => this.state.getInstance(id),
      createInstance: (config) => this.createInstance(config),
      supportsNativeFork: (id) => this.state.getAdapter(id)?.getRuntimeCapabilities?.().supportsForkSession === true,
      forkNativeSession: (id) => forkNativeAdapterSession(this.state.getAdapter(id)),
    });

    // Wire stuck process detector event handlers
    this.stuckDetector.on('process:suspect-stuck', async ({ instanceId, elapsedMs }) => {
      const before = this.state.getInstance(instanceId);
      if (!before) return;
      const adapter = this.state.getAdapter(instanceId);
      const activityAt = before.lastActivity;
      const warningMessage = await buildStuckNotice({ elapsedMs, pid: adapter?.getPid() ?? null,
        sampleProcessFacts: adapter && 'sampleStallProcessFacts' in adapter
          ? (silenceMs) => adapter.sampleStallProcessFacts(silenceMs) : undefined });
      const instance = this.state.getInstance(instanceId);
      if (!instance || instance !== before || this.state.getAdapter(instanceId) !== adapter || instance.lastActivity !== activityAt) return;
      this.communication.addToOutputBuffer(instance, warningMessage);
      this.publishOutput(instanceId, warningMessage);
    });
    this.stuckDetector.on('process:stuck', ({ instanceId }) => {
      this.runSessionOperation(() => this.lifecycle.respawnAfterInterrupt(instanceId)).catch(err => {
        logger.error('Failed to respawn stuck process', undefined, { ...errorDiagnostic(err), instanceId });
      });
    });
    this.stuckDetector.on('process:interactive-prompt', ({ instanceId, stdoutSilentMs }) => {
      const instance = this.state.getInstance(instanceId);
      if (!instance) return;
      const warningMessage = buildInteractivePromptNotice(stdoutSilentMs);
      this.communication.addToOutputBuffer(instance, warningMessage);
      this.publishOutput(instanceId, warningMessage);
    });

    // Set up event forwarding
    this.setupEventForwarding();

    // Set up orchestration handlers
    const settingsAll = this.settings.getAll();
    this.orchestrationMgr.setupOrchestrationHandlers(
      {
        maxTotalInstances: settingsAll.maxTotalInstances,
        maxChildrenPerParent: settingsAll.maxChildrenPerParent,
        allowNestedOrchestration: settingsAll.allowNestedOrchestration,
        maxSpawnDepth: settingsAll.maxSpawnDepth,
      },
      (inst, msg) => this.communication.addToOutputBuffer(inst, msg),
      (instanceId, message) => this.publishOutput(instanceId, message),
    );

    // Start periodic task timeout checking
    getTaskManager().startTimeoutChecker(15000, async (timedOut) => {
      for (const task of timedOut) {
        logger.warn('Task timed out', { taskId: task.taskId, childId: task.childId });
        try {
          const orchestration = this.orchestrationMgr.getOrchestrationHandler();
          await orchestration.notifyError(
            task.parentId,
            `Child task "${task.task}" timed out after ${Math.round((task.timeout || 0) / 1000)}s`
          );
        } catch (err) {
          logger.error('Failed to notify parent about timed out task', undefined, { ...errorDiagnostic(err), parentId: task.parentId, taskId: task.taskId });
        }
      }
    });

    // Listen for settings changes
    this.settings.on('setting-changed', () => {
      const newSettings = this.settings.getAll();
      this.orchestrationMgr.setupOrchestrationHandlers(
        {
          maxTotalInstances: newSettings.maxTotalInstances,
          maxChildrenPerParent: newSettings.maxChildrenPerParent,
          allowNestedOrchestration: newSettings.allowNestedOrchestration,
          maxSpawnDepth: newSettings.maxSpawnDepth,
        },
        (inst, msg) => this.communication.addToOutputBuffer(inst, msg),
        (instanceId, message) => this.publishOutput(instanceId, message),
      );
    });

    getPauseCoordinator().on('pause', this.handlePause);
  }

  // ============================================
  // Event Forwarding
  // ============================================

  private setupEventForwarding(): void {
    // State events
    this.state.on('batch-update', (payload) => this.emit('instance:batch-update', payload));

    // Communication events
    bindInstanceNativeCommandForwarding(this.communication, this);
    this.communication.on('queued-input-ready', (payload) => {
      this.emit('instance:state-update', { ...payload, status: 'busy', timestamp: Date.now() });
    });
    this.communication.on('input-context-delivered', (payload) => this.emit('instance:input-context-delivered', payload));
    this.communication.on('output', (payload) => this.publishOutput(payload.instanceId, payload.message, payload.raw));
    this.communication.on('history-replayed', (payload) => {
      if (this.state.isInstancePending?.(payload.instanceId) !== true) this.emit('history-replayed', payload);
    });
    this.communication.on('input-required', (payload) => {
      if (this.state.isInstancePending?.(payload.instanceId) === true) return;
      logger.info('Input-required event received', summarizeInputRequiredPayload(payload));
      void this.permissionRequests.handleInputRequired(payload);
    });
    this.communication.on('input-required-resolved', (payload: { instanceId: string; requestId: string; reason?: string }) => {
      this.permissionRequests.handleResolved(payload);
      this.emit('instance:input-required-resolved', payload);
    });

    // Lifecycle events
    this.lifecycle.on('created', (payload) => {
      const instanceId = typeof payload['id'] === 'string' ? String(payload['id']) : null;
      if (instanceId) {
        const instance = this.state.getInstance(instanceId);
        if (instance) {
          this.emitObserversSafely('instance:event', this.lifecycleEvents.recordCreated(instance));
        }
      }
      this.emitObserversSafely('instance:created', payload);
    });
    this.lifecycle.on('removed', (instanceId) => {
      this.childCompletion.removeParent(instanceId);
      const instance = this.state.getInstance(instanceId);
      this.continuityRecovery.removeInstance(instanceId);
      this.providerEventBus.removeInstance(instanceId);
      this.settledTracker.clear(instanceId);
      this.mcpStartupRecovery.forget(instanceId);
      removeInstanceBrowserToolsMode(instanceId);
      removeInstanceComputerUseMode(instanceId);
      removeInstanceHardened(instanceId);
      removeInstanceSignalFence(instanceId);
      removeInstanceContainedExecution(instanceId);
      removeInstanceLinearRun(instanceId);
      removeInstanceLivetestBrowserTools(instanceId);
      getInputTurnRegistry().forget(instanceId);
      removeInstanceTaskTools(instanceId);
      getHandoffStateService().removeInstance(instanceId);
      this.emitObserversSafely('instance:event', this.lifecycleEvents.recordRemoved(instanceId, instance?.status));
      this.emitObserversSafely('instance:removed', instanceId);
    });
    this.lifecycle.on('output', (payload) => this.publishOutput(payload.instanceId, payload.message));
    this.lifecycle.on('agent-changed', (payload) => this.emit('instance:agent-changed', payload));
    this.lifecycle.on('yolo-toggled', (payload) => this.emit('instance:yolo-toggled', payload));
    this.lifecycle.on('fast-toggled', (payload) => this.emit('instance:fast-toggled', payload));
    this.lifecycle.on('model-changed', (payload) => this.emit('instance:model-changed', payload));
    this.lifecycle.on('saved-setting-changed', (change) => this.emit('instance:saved-setting-changed', change));
    this.lifecycle.on('state-update', (payload) => {
      this.emit('instance:event', this.lifecycleEvents.recordStateUpdate(payload));
      this.emit('instance:state-update', payload);
      this.publishStateChanged(payload);
    });
    this.lifecycle.on('memory:warning', (stats) => this.emit('memory:warning', stats));
    this.lifecycle.on('memory:critical', (stats) => this.emit('memory:critical', stats));
    this.lifecycle.on('memory:stats', (stats) => this.emit('memory:stats', stats));

    bindInputRequestReceipts(this, this.requestReceipts, this.orchestrationMgr.getOrchestrationHandler());
  }

  /** The recorder that words and writes a receipt for each question or approval, for the handlers that answer them. */
  getRequestReceipts(): InputRequestReceiptRecorder {
    return this.requestReceipts;
  }

  private publishStateChanged(payload: {
    instanceId: string;
    status: InstanceStatus;
    previousStatus?: InstanceStatus;
    timestamp: number;
  }): void {
    const instance = this.state.getInstance(payload.instanceId);
    const event: InstanceStateChangedEvent = {
      instanceId: payload.instanceId,
      status: payload.status,
      previousStatus: payload.previousStatus,
      timestamp: payload.timestamp,
      instance,
    };
    this.emit('instance:state-changed', event);
    if (payload.status === 'idle') {
      this.emit('instance:idle', event);
    }
    this.settledTracker.recordActivity(payload.instanceId, payload.timestamp);
  }

  private getLatestPendingSwitchModeRequest(
    instanceId: string
  ): UserActionRequest | undefined {
    const pending = this.orchestrationMgr
      .getOrchestrationHandler()
      .getPendingUserActionsForInstance(instanceId)
      .filter((request) => request.requestType === 'switch_mode');

    if (pending.length === 0) return undefined;

    return pending.sort((a, b) => b.createdAt - a.createdAt)[0];
  }

  private async maybeHandleSwitchModeReply(
    instanceId: string,
    message: string,
    options: InstanceSendInputOptions | undefined,
  ): Promise<boolean> {
    const pendingRequest = this.getLatestPendingSwitchModeRequest(instanceId);
    if (!pendingRequest) return false;

    const approved = parseSwitchModeApprovalReply(message);
    if (approved === undefined) return false;

    return runInstanceLocalInput(instanceId, options, { message }, async () => {
      const orchestration = this.orchestrationMgr.getOrchestrationHandler();
      if (orchestration.respondToUserAction(pendingRequest.id, approved, undefined, 'typed-reply') !== 'resolved') {
        if (!options?.queuedAdmissionId) return false;
        throw new Error('That request closed before your reply arrived, so nothing was sent. Send your message again.');
      }

      if (approved && pendingRequest.targetMode) {
        await this.changeAgentMode(instanceId, pendingRequest.targetMode);
      }

      return true;
    });
  }

  recordInputRequiredPermissionDecision(params: {
    instanceId: string;
    requestId: string;
    action: 'allow' | 'deny';
    scope: 'once' | 'session' | 'always';
  }): void {
    this.permissionRequests.recordUserDecision(params);
  }

  clearPendingInputRequiredPermission(instanceId: string, requestId: string): void {
    this.permissionRequests.clearPending(instanceId, requestId);
  }

  /** Whether a client reply's requestId matches a request this instance is still waiting on. */
  isPendingInputRequiredPermission(instanceId: string, requestId: string): boolean {
    return this.permissionRequests.isPending(instanceId, requestId);
  }

  private clearPendingInteractiveState(instanceId: string): void {
    this.permissionRequests.clearInstance(instanceId);
  }

  private publishOutput(
    instanceId: string,
    message: OutputMessage,
    raw?: ProviderRuntimeEventEnvelope['raw'],
  ): void {
    if (this.state.isInstancePending?.(instanceId) === true) return;
    this.settledTracker.recordActivity(instanceId, message.timestamp);
    // Without adapter `raw`, Harness produced this output itself. Mark it
    // separately: crash-recovery redaction strips `raw`, and the transcript
    // must still record the user's own input (LT-728).
    this.emitProviderRuntimeEvent(instanceId, toProviderOutputEvent(message), raw ? { raw } : {
      raw: {
        source: 'instance-output',
        payload: toJsonSafeProviderEventPayload(message),
      },
      harnessPublished: true,
    });
  }

  private queueInitialPromptForRenderer(payload: {
    instanceId: string;
    message: string;
    attachments?: FileAttachment[];
    seededAlready: true;
  }): void {
    this.emit('instance:queue-initial-prompt', payload);
    this.windowManager?.sendToRenderer(IPC_CHANNELS.INSTANCE_QUEUE_INITIAL_PROMPT, payload);
  }

  private interruptActiveTurnsForPause(): void {
    const activeStatuses = new Set<InstanceStatus>([
      'busy',
      'processing',
      'thinking_deeply',
      'waiting_for_input',
      'waiting_for_permission',
    ]);

    for (const instance of this.state.getAllInstances()) {
      if (!activeStatuses.has(instance.status)) continue;
      try {
        this.interruptInstance(instance.id, 'pause');
      } catch (error) {
        logger.warn('Failed to interrupt active instance after pause', {
          instanceId: instance.id,
          status: instance.status,
          ...errorDiagnostic(error),
        });
      }
    }
  }

  /** Publish a canonical provider event from any runtime adapter owner. */
  emitProviderRuntimeEvent(
    instanceId: string,
    event: ProviderRuntimeEvent,
    options?: {
      provider?: ProviderName;
      sessionId?: string;
      timestamp?: number;
      raw?: ProviderRuntimeEventEnvelope['raw'];
      /** WS-B10: must-not-persist marker; see `ProviderRuntimeEventEnvelope.ephemeral`. */
      ephemeral?: boolean;
      /** LT-728: see `ProviderRuntimeEventEnvelope.harnessPublished`. */
      harnessPublished?: true;
    },
  ): void {
    if (this.state.isInstancePending?.(instanceId) === true) return;
    observeToolLoopEventWiring(this.toolLoopWiringDeps, instanceId, event);
    const pending = buildProviderRuntimeEventIngress({
      getInstance: (id) => this.state.getInstance(id),
      instanceId,
      event,
      options,
    });
    if (pending) this.providerEventBus.enqueue(this.continuityRecovery.redactProviderEnvelope(pending));
  }

  /** Capture a non-rendering adapter event, such as a duplicate user echo. */
  captureProviderRuntimeEvent(
    instanceId: string,
    event: ProviderRuntimeEvent,
    options: {
      provider?: ProviderName;
      sessionId?: string;
      timestamp?: number;
      raw: ProviderRuntimeEventEnvelope['raw'];
    },
  ): void {
    if (this.state.isInstancePending?.(instanceId) === true) return;
    const pending = buildProviderRuntimeEventIngress({
      getInstance: (id) => this.state.getInstance(id),
      instanceId,
      event,
      options,
    });
    if (pending) {
      this.providerEventBus.captureRawBackedEvent(
        this.continuityRecovery.redactProviderEnvelope(pending),
      );
    }
  }

  // ============================================
  // Public API - Instance Access
  // ============================================

  getInstance(id: string): Instance | undefined {
    return this.state.getInstance(id);
  }

  getTurnFileChanges(id: string, since?: number) { return this.state.getDiffTracker(id)?.getTurnChanges(since) ?? { seq: 0, changedPaths: [], editedPaths: [], outsideCodePaths: [], namedPaths: [] }; }

  /** Published or still-private crash-recovery instance: for spawn-time capability minting and keeping its stored output. */
  hasRuntimeInstance(id: string): boolean {
    return this.state.getInstance(id) !== undefined || this.state.isInstancePending(id);
  }

  getAllInstances(): Instance[] {
    return this.state.getAllInstances();
  }

  /** Nest a live session that lost its parent under a live parent; see instance-adoption.ts. */
  adoptOrphanInstance(childId: string, parentId: string): boolean {
    return adoptInstance({ getInstance: (id) => this.state.getInstance(id), reparentOrchestration: (id, parent) => this.orchestrationMgr.setOrchestrationParent(id, parent),
      queueUpdate: (instance) => this.state.queueUpdate(instance.id, instance.status) }, childId, parentId);
  }

  getLiveRecoveryKeys(): ReadonlySet<string> { return this.continuityRecovery.getLiveRecoveryKeys(); }

  getProviderEventBusMetrics() {
    return this.providerEventBus.metrics();
  }

  getAllInstancesForIpc(): Record<string, unknown>[] {
    return this.state.getAllInstancesForIpc();
  }

  async waitForInstanceSettled(
    instanceId: string,
    options: InstanceSettledWaitOptions = {},
  ): Promise<Instance | undefined> {
    return this.settledTracker.waitForSettled(instanceId, options);
  }

  getInstanceCount(): number {
    return this.state.getInstanceCount();
  }

  /**
   * Read the retained canonical event log for an instance (A8). Returns
   * per-instance-sequenced lifecycle envelopes in chronological order; pass
   * `afterSeq` to resume after the last seq a consumer has seen ("attached
   * from seq N" replay). Events older than the retained window may be absent.
   */
  getInstanceEvents(
    instanceId: string,
    query: InstanceEventLogQuery = {},
  ): InstanceEventEnvelope[] {
    return this.lifecycleEvents.getEvents(instanceId, query);
  }

  /** Return all instances executing on a given worker node */
  getInstancesByNode(nodeId: string): Instance[] {
    return this.state.getAllInstances().filter(
      (i) => i.executionLocation?.type === 'remote' && i.executionLocation.nodeId === nodeId
    );
  }

  /**
   * Suspend the stuck-process watchdog for every instance on a worker node.
   * Called when the node goes degraded/disconnected: the coordinator sees those
   * remote instances fall silent, but their work is usually still running on the
   * node, so respawning them would abort healthy work. Mirrors the
   * SystemLoadMonitor timeout scaling, but keyed on node connection state.
   */
  pauseStuckTrackingForNode(nodeId: string): void {
    for (const inst of this.getInstancesByNode(nodeId)) {
      this.stuckDetector.pauseTracking(inst.id);
    }
  }

  /** Resume the stuck-process watchdog for a node's instances on reconnect. */
  resumeStuckTrackingForNode(nodeId: string): void {
    for (const inst of this.getInstancesByNode(nodeId)) {
      this.stuckDetector.resumeTracking(inst.id);
    }
  }

  /**
   * Instances idle >= `thresholdMs`, oldest first. `idle` means "awaiting the next
   * message", so reclaimers MUST pass a real threshold; 0 picks the live session.
   */
  getIdleInstances(thresholdMs: number): IdleInstanceInfo[] {
    const now = Date.now();
    return this.state.getAllInstances()
      .filter(i => i.status === 'idle' && (now - i.lastActivity) >= thresholdMs)
      .map(i => ({
        id: i.id, lastActivity: i.lastActivity, displayName: i.displayName,
        hasConversation: i.outputBuffer.some(msg => msg.type === 'user'),
      }))
      .sort((a, b) => a.lastActivity - b.lastActivity);
  }

  serializeForIpc(instance: Instance): Record<string, unknown> {
    return this.state.serializeForIpc(instance);
  }

  // ============================================
  // Public API - Instance Lifecycle
  // ============================================

  hasPendingSourceUpdateOperations(): boolean { return this.pendingSessionOperations > 0; }

  /** Keep setup/teardown waits owned before status changes; cleanup remains allowed during handoff. */
  private async runSessionOperation<T>(operation: () => Promise<T>, allowDuringMaintenance = false): Promise<T> {
    if (!allowDuringMaintenance) getWorkAdmission().assertNotInMaintenance();
    this.pendingSessionOperations++;
    try { return await operation(); }
    finally { this.pendingSessionOperations--; }
  }

  hasActiveSessionWork(instanceId: string): boolean {
    const orchestration = this.orchestrationMgr.getOrchestrationHandler();
    // Retained idle children are inspected individually; their existence alone is not running work.
    return orchestration.getActiveConsensusQueryCount(instanceId) > 0
      || orchestration.getPendingUserActionsForInstance(instanceId).length > 0
      || this.state.getInstance(instanceId)?.desiredRuntime !== undefined;
  }

  async createInstance(config: InstanceCreateConfig): Promise<Instance> {
    return this.runSessionOperation(() => this.createAdmittedInstance(config));
  }

  private async createAdmittedInstance(config: InstanceCreateConfig): Promise<Instance> {
    const creationBlockReason = getResourceGovernorCreationBlockReason();
    if (creationBlockReason) {
      logger.warn('Refusing to create instance while resource governor blocks creation', {
        reason: creationBlockReason,
        config: summarizeCreateInstanceConfig(config),
      });
      throw new Error(`Instance creation is paused by the resource governor (${creationBlockReason}).`);
    }

    // Trust this working directory for renderer-facing file reads so VSCode /
    // Finder / "Add files…" drops under it pass the path sandbox.
    if (config.workingDirectory) {
      addAllowedRoot(config.workingDirectory);
    }

    emitPluginHook('instance.spawn.before', {
      parentId: config.parentId ?? null,
      displayName: config.displayName,
      workingDirectory: config.workingDirectory,
      requestedProvider: config.provider,
      requestedModel: config.modelOverride,
      agentId: config.agentId,
      config: sanitizeCreateConfig(config),
      timestamp: Date.now(),
    });

    const instance = await this.lifecycle.createInstance(config);
    const emitAfter = (success: boolean, error?: unknown): void => {
      emitPluginHook('instance.spawn.after', {
        instanceId: instance.id,
        parentId: instance.parentId,
        displayName: instance.displayName,
        workingDirectory: instance.workingDirectory,
        requestedProvider: config.provider,
        requestedModel: config.modelOverride,
        actualProvider: instance.provider,
        actualModel: instance.currentModel,
        agentId: instance.agentId,
        success,
        error: error instanceof Error ? error.message : error ? String(error) : undefined,
        timestamp: Date.now(),
      });
      if (success) {
        dispatchInstanceLifecycleHook('SessionStart', instance, {
          stopReason: 'ready',
        }, logger);
      } else {
        dispatchInstanceLifecycleHook('StopFailure', instance, {
          errorMessage: error instanceof Error ? error.message : error ? String(error) : 'Session failed to start',
          errorProvider: instance.provider,
          stopReason: 'session-start-failed',
        }, logger);
      }
    };

    if (instance.readyPromise) {
      instance.readyPromise.then(() => emitAfter(instance.status !== 'failed')).catch((error: unknown) => emitAfter(false, error));
    } else {
      emitAfter(instance.status !== 'failed');
    }

    return instance;
  }

  async restoreFromHistory(
    entryId: string,
    options: HistoryRestoreCoordinatorOptions = {},
  ): Promise<HistoryRestoreCoordinatorResult> {
    return this.runSessionOperation(() => getHistoryRestoreCoordinator().restore(this, entryId, options));
  }

  /**
   * Restore an archived continuity record into a new instance and seed it with
   * an already-persisted document-review verdict. The old runtime identity is
   * intentionally never resurrected in place: it may have been terminated,
   * removed from state, or belong to a prior app process.
   */
  async reviveFromContinuity(
    request: {
      sourceInstanceId: string;
      initialPrompt: string;
      reason: 'doc-review-submission';
    },
  ): Promise<{ instanceId: string; restoreMode: 'native' | 'replay' }> {
    return this.runSessionOperation(async () => {
      if (getPauseCoordinator().isPaused()) {
        throw new OrchestratorPausedError('Session revival refused while Harness is paused');
      }
      return reviveContinuitySession({
        resumeSession: (instanceId, options) => getSessionContinuityManager().resumeSession(instanceId, options),
        createInstance: (config) => this.createInstance(config),
        queueContinuityPreamble: (instanceId, preamble) => this.queueContinuityPreamble(instanceId, preamble),
        takeStoppedHelpers: (instanceId) => getSessionContinuityManager().takeStoppedHelpers(instanceId),
      }, request);
    });
  }

  async recoverFromContinuity(resolvedCandidate: ResolvedRecoveryCandidate): Promise<RecoverSessionResult> {
    return this.runSessionOperation(() => this.continuityRecovery.recover(resolvedCandidate)); }

  async terminateInstance(instanceId: string, graceful = true, options?: import('./lifecycle/instance-termination').TerminateInstanceOptions): Promise<void> {
    return this.runSessionOperation(async () => {
      const instance = this.state.getInstance(instanceId);
      getAutoTitleService().clearInstance(instanceId);
      // Drop per-instance accumulated state so long-running daemons don't leak.
      getActionCircuitBreaker().reset(instanceId);
      cleanupAdjudicatorBreakerForInstance(instanceId);
      deleteContextManifest(instanceId);
      forgetLspFeedbackInstance(instanceId);
      await this.lifecycle.terminateInstance(instanceId, graceful, options);
      dispatchInstanceLifecycleHook('SessionEnd', instance, {
        instanceId,
        stopReason: graceful ? 'graceful' : 'terminated',
      }, logger);
      emitPluginHook('session.terminated', {
        instanceId,
        parentId: instance?.parentId ?? null,
        graceful,
        timestamp: Date.now(),
      });
    }, true);
  }

  async restartInstance(instanceId: string): Promise<RestartOutcome> {
    return this.runSessionOperation(() => this.lifecycle.restartInstance(instanceId));
  }

  async restartFreshInstance(instanceId: string, assertBeforeRestart?: () => void): Promise<string | undefined> {
    return this.runSessionOperation(() => this.lifecycle.restartFreshInstance(instanceId, assertBeforeRestart));
  }

  async terminateAll(): Promise<void> {
    return this.lifecycle.terminateAll();
  }

  async terminateAllInstances(): Promise<void> { const ids = this.state.getAllInstances().map((instance) => instance.id); await Promise.all(ids.map((id) => this.terminateInstance(id, true))); }

  renameInstance(instanceId: string, displayName: string): void {
    return this.lifecycle.renameInstance(instanceId, displayName);
  }

  setAllowIncomingSessionMessages(instanceId: string, allow: boolean): void {
    return this.lifecycle.setAllowIncomingSessionMessages(instanceId, allow);
  }

  async changeAgentMode(instanceId: string, newAgentId: string): Promise<Instance> {
    return this.runSessionOperation(() => this.lifecycle.changeAgentMode(instanceId, newAgentId));
  }

  async toggleYoloMode(instanceId: string): Promise<Instance> {
    return this.runSessionOperation(() => this.lifecycle.toggleYoloMode(instanceId));
  }

  setComputerUseMode(
    instanceId: string,
    mode: Instance['computerUseMode'],
  ): Instance {
    return this.lifecycle.setComputerUseMode(instanceId, mode);
  }

  /**
   * Queue-aware YOLO toggle for the UI: flips immediately when settled, else
   * parks the request and auto-applies on the next idle. See
   * {@link InstanceLifecycle.requestYoloModeToggle}.
   */
  async requestYoloModeToggle(instanceId: string): Promise<Instance> {
    return this.runSessionOperation(() => this.lifecycle.requestYoloModeToggle(instanceId));
  }

  /** WS7 Phase B — user-initiated provider switch (quota-park banner action). */
  async failoverNow(instanceId: string): Promise<{ switched: boolean; to?: string; note: string }> {
    return this.runSessionOperation(() => this.lifecycle.failoverNow(instanceId));
  }

  async setYoloMode(instanceId: string, desiredYoloMode: boolean): Promise<Instance> {
    return this.runSessionOperation(() => this.lifecycle.setYoloMode(instanceId, desiredYoloMode));
  }

  async toggleFastMode(instanceId: string): Promise<Instance> {
    return this.runSessionOperation(() => this.lifecycle.toggleFastMode(instanceId));
  }

  async setFastMode(
    instanceId: string,
    desiredFastMode: boolean,
    options?: { restart?: boolean; reason?: 'user' | 'unavailable' },
  ): Promise<Instance> {
    return this.runSessionOperation(() => this.lifecycle.setFastMode(instanceId, desiredFastMode, options));
  }

  /**
   * Resume a Claude CLI session after the user approves or denies a deferred tool use.
   * Writes the decision to a file, then resumes the CLI with --resume.
   *
   * @param updatedInput - Optional replacement tool input. When supplied, the decision
   *   is stored as 'modify' (allow + updatedInput) so the hook can forward it to the CLI.
   */
  async resumeAfterDeferredPermission(
    instanceId: string,
    approved: boolean,
    updatedInput?: Record<string, unknown>,
    options?: ResumeDeferredOptions,
  ): Promise<void> {
    return this.runSessionOperation(() => resumeDeferredPermissionWithPolicy(this.state.getAdapter(instanceId), instanceId, approved, updatedInput, options, {
      resume: (id, allowed, input, resumeOptions) => this.lifecycle.resumeAfterDeferredPermission(id, allowed, input, resumeOptions),
      queueYoloMode: (id, enabled) => this.requestModelChange(id, { ...this.state.getInstance(id)?.desiredRuntime, yoloMode: enabled }),
    }));
  }

  async changeModel(
    instanceId: string,
    newModel: string | undefined,
    reasoningEffort?: Instance['reasoningEffort'] | null,
    modelRuntimeTarget?: Instance['modelRuntimeTarget'],
    targetProvider?: Exclude<Instance['provider'], 'auto'>,
  ): Promise<Instance> {
    return this.runSessionOperation(() => this.lifecycle.changeModel(instanceId, newModel, reasoningEffort, modelRuntimeTarget, targetProvider));
  }

  /** Account-pool handoff applied immediately (see InstanceLifecycleManager.applyAccountHandoff). */
  async applyAccountHandoff(instanceId: string, desired: DesiredRuntime): Promise<Instance> {
    return this.runSessionOperation(() => this.lifecycle.applyAccountHandoff(instanceId, desired));
  }

  /**
   * Applies provider/model changes now if settled, or queues them until settlement.
   * See {@link InstanceLifecycleManager.requestModelChange}.
   */
  async requestModelChange(instanceId: string, request: RuntimeChangeRequest): Promise<Instance> {
    return this.runSessionOperation(() => this.lifecycle.requestModelChange(instanceId, request));
  }

  interruptInstance(instanceId: string, origin: InterruptOrigin = 'unknown'): boolean {
    // Cancel pending automatic input even when an idle adapter rejects the interrupt.
    this.emitObserversSafely('instance:interrupt-requested', { instanceId, origin });
    stopProviderAutoContinuation(this.state.getAdapter(instanceId), origin);
    return this.lifecycle.interruptInstance(instanceId, origin);
  }

  async steerInput(
    instanceId: string,
    message: string,
    attachments?: FileAttachment[],
    origin?: PersonInputOrigin,
  ): Promise<void> {
    return this.runSessionOperation(async () => {
      const instance = this.state.getInstance(instanceId);
      if (!instance) {
        throw new Error(`Instance ${instanceId} not found`);
      }

      if (getPauseCoordinator().isPaused()) {
        throw new OrchestratorPausedError('Session steer refused while Harness is paused');
      }

      const adapter = this.state.getAdapter(instanceId) as unknown as {
        isProviderCompacting?: () => boolean;
      } | undefined;
      const providerCompacting = adapter?.isProviderCompacting?.() === true;
      if (STEER_INTERRUPT_STATUSES.has(instance.status) && !providerCompacting) {
        const interrupted = this.interruptInstance(instanceId, 'steer');
        if (!interrupted) {
          throw new Error(`Instance ${instanceId} did not accept steer interrupt`);
        }
      }

      if (providerCompacting) {
        logger.info('Steer input queued behind provider compaction without interrupting', { instanceId });
      }

      await this.sendInput(instanceId, message, attachments, { origin });
    });
  }

  async hibernateInstance(instanceId: string, options?: { workerRestarted?: boolean }): Promise<void> {
    return this.runSessionOperation(() => this.lifecycle.hibernateInstance(instanceId, options));
  }

  async wakeInstance(instanceId: string): Promise<void> {
    return this.runSessionOperation(() => this.lifecycle.wakeInstance(instanceId));
  }

  /**
   * Queue a partial state update for an instance without changing its status.
   * Used by subsystems (loop coordinator, remote heartbeat, background-work
   * registry) to push machine-readable wait state without owning the full
   * lifecycle transition.
   */
  queueInstanceUpdate(
    instanceId: string,
    update: {
      waitReason?: import('../../shared/types/instance.types').InstanceWaitReason | null;
      backgroundWork?: import('../../shared/types/instance.types').InstanceBackgroundWork | null;
      wakeupDueAt?: number | null;
    },
  ): void {
    const instance = this.state.getInstance(instanceId);
    if (!instance) return;
    this.state.queueUpdate(
      instanceId, instance.status, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
      update.waitReason,
      update.backgroundWork !== undefined || update.wakeupDueAt !== undefined
        ? { backgroundWork: update.backgroundWork, wakeupDueAt: update.wakeupDueAt }
        : undefined,
    );
  }

  /**
   * Update an instance's status and broadcast the change.
   * Used by node-failover to mark remote instances as degraded/failed.
   */
  updateInstanceStatus(instanceId: string, status: InstanceStatus, meta?: Record<string, unknown>): void {
    const instance = this.state.getInstance(instanceId);
    if (!instance) {
      logger.warn('updateInstanceStatus: instance not found', { instanceId, status });
      return;
    }

    // Use the lifecycle's transitionState (which validates the state machine)
    this.lifecycle.transitionStatePublic(instance, status);
    this.state.queueUpdate(instanceId, status, instance.contextUsage);

    if (meta) {
      logger.info('Instance status updated', { instanceId, status, ...meta });
    }
  }

  // ============================================
  // Public API - Communication
  // ============================================

  private awaitInputReady(instance: Instance, options?: InstanceSendInputOptions): Promise<void> {
    return awaitInstanceInputReady({
      wake: (id) => this.lifecycle.wakeInstance(id),
      runtimeChangeSettled: (id) => this.lifecycle.whenRuntimeChangeSettled(id),
      waitWithBudget: waitForInstanceInputPreparation,
      getInstance: (id) => this.state.getInstance(id),
    }, instance, options);
  }

  /** Re-deliver the resolved turn without rebuilding retrieval or appending another message. */
  private async resendPreparedInput(instanceId: string, turn: AuthRepairTurn): Promise<void> {
    return this.runSessionOperation(async () => {
      const options = { automatedInput: true, internalSource: turn.internalSource,
        inputMessageId: turn.inputMessageId, inputContextDelivery: turn.inputContextDelivery };
      await waitForGlobalPauseInput(instanceId, options);
      const instance = this.state.getInstance(instanceId);
      if (!instance) throw new Error(`Instance ${instanceId} not found`);
      this.emit('instance:input-started', { instanceId, autoContinuation: true });
      instance.lastActivity = Date.now();
      if (getPauseCoordinator().isPaused()) throw new OrchestratorPausedError('Session input refused while Harness is paused');
      await this.awaitInputReady(instance, options);
      await this.communication.sendInput(instanceId, turn.message, turn.attachments, turn.contextBlock, options);
    });
  }

  async sendInput(
    instanceId: string,
    message: string,
    attachments?: FileAttachment[],
    options?: InstanceSendInputOptions,
  ): Promise<void> {
    return this.runSessionOperation(() => this.sendAdmittedInput(instanceId, message, attachments, options));
  }

  private async sendAdmittedInput(
    instanceId: string,
    message: string,
    attachments?: FileAttachment[],
    options?: InstanceSendInputOptions,
  ): Promise<void> {
    await waitForGlobalPauseInput(instanceId, options);
    const instance = this.state.getInstance(instanceId);
    if (!instance) {
      throw new Error(`Instance ${instanceId} not found`);
    }
    throwIfInstanceInputAborted(options?.signal);
    this.emit('instance:input-started', {
      instanceId,
      autoContinuation: isAutomaticInstanceInput(options),
    });
    throwIfInstanceInputAborted(options?.signal);

    // Stamp activity BEFORE any await: the send can park for seconds on init
    // waits, and a reclaimer sampling mid-send must not cull a live session.
    instance.lastActivity = Date.now();

    if (getPauseCoordinator().isPaused()) {
      throw new OrchestratorPausedError('Session input refused while Harness is paused');
    }

    const inputHookBase = {
      instanceId,
      messageLength: message.length,
      attachmentCount: attachments?.length ?? 0,
    };
    emitPluginHook('instance.input.before', {
      ...inputHookBase,
      messagePreview: summarizeLogText(message, 240) ?? '',
      isRetry: options?.isRetry,
      autoContinuation: options?.autoContinuation,
      timestamp: Date.now(),
    });
    const deferInputCommitUntilDispatch = options?.signal !== undefined && !options?.isRetry;
    let hookError: string | undefined;
    let recordedInputId: string | undefined, delivered = false;
    try {

    await this.awaitInputReady(instance, options);

    // LT-657: Harness-authored text is not a user submission and must never be
    // interpreted as one (hooks, switch-mode replies, slash commands, history).
    const internalSource = options?.internalSource;
    const pendingInitialPrompt = instance.depth === 0 && !internalSource && !options?.autoContinuation
      ? findPendingInitialPrompt(instance, message)
      : undefined;
    if (pendingInitialPrompt) message = pendingInitialPrompt.message;
    if (!options?.isRetry && !options?.autoContinuation && !internalSource) {
      await assertInstanceLifecycleHookAllowed('UserPromptSubmit', instance, {
        userPrompt: message,
        content: message,
      });
      throwIfInstanceInputAborted(options?.signal);
    }

    const handledSwitchModeReply = !internalSource && await (options?.queuedAdmissionId
      ? this.maybeHandleSwitchModeReply(instanceId, message, options)
      : runInputPreflight({
        instanceId,
        phase: 'switch-mode-reply',
        timeoutMs: INPUT_PREFLIGHT_DEADLINE_MS,
        operation: () => this.maybeHandleSwitchModeReply(instanceId, message, options),
        onTimeout: () => false,
      }));
    throwIfInstanceInputAborted(options?.signal);
    if (handledSwitchModeReply) {
      return;
    }

    // Resolve slash commands before we do any context budgeting or send to the provider.
    // This keeps UX consistent (user types `/commit`, instance receives the expanded template).
    let resolvedMessage = message;
    let resolvedCommandName: string | undefined;
    let resolvedCommandMeta: {
      executionType: 'prompt' | 'compact' | 'goal' | 'ui';
      model?: string;
      agent?: string;
      subtask?: boolean;
      source?: string;
      uiActionId?: string;
    } | undefined;
    const isSlashCommandInput = message.trim().startsWith('/');
    const nativeCommand = options?.providerNativeCommandId ? resolveNativeOpenCodeCommandInput(instance.provider,
      this.state.getAdapter(instanceId), options.providerNativeCommandId, message) : undefined;
    if (options?.providerNativeCommandId && !nativeCommand) throw new Error('The selected native command is no longer available in this session.');
    const resolvedCommand = nativeCommand ?? (internalSource ? null : await runInputPreflight({
      instanceId,
      phase: 'command-resolution',
      timeoutMs: INPUT_PREFLIGHT_DEADLINE_MS,
      operation: () => getCommandManager().executeCommandString(
        message,
        instance.workingDirectory,
      ),
      onTimeout: isSlashCommandInput ? undefined : () => null,
      timeoutMessage: `Slash command resolution timed out after ${INPUT_PREFLIGHT_DEADLINE_MS}ms`,
    }));
    throwIfInstanceInputAborted(options?.signal);
    if (resolvedCommand) {
      resolvedCommandName = resolvedCommand.command.name;
      resolvedMessage = resolvedCommand.resolvedPrompt;
      resolvedCommandMeta = {
        executionType: resolvedCommand.execution.type,
        model: resolvedCommand.command.model,
        agent: resolvedCommand.command.agent,
        subtask: resolvedCommand.command.subtask,
        source: resolvedCommand.command.source,
        uiActionId: resolvedCommand.execution.type === 'ui'
          ? resolvedCommand.execution.actionId
          : undefined,
      };
    }

    // Resolve @T-<id> session cross-references (backlog #31): pull the referenced
    // session's title/summary into the prompt so the agent has that context.
    // No-op (no search) unless the message contains an @T- token.
    try {
      const refResolution = await runInputPreflight({
        instanceId,
        phase: 'session-reference-resolution',
        timeoutMs: INPUT_PREFLIGHT_DEADLINE_MS,
        operation: () => resolveSessionReferences(resolvedMessage),
        onTimeout: () => ({
          refs: [],
          contextBlock: '',
          annotatedText: resolvedMessage,
        }),
      });
      if (refResolution.contextBlock) {
        resolvedMessage = `${refResolution.contextBlock}\n\n${refResolution.annotatedText}`;
      }
    } catch (error) {
      logger.debug('Session reference resolution failed', { instanceId, ...errorDiagnostic(error) });
    }
    if (internalSource) resolvedMessage = formatInternalInputForProvider(internalSource, resolvedMessage);
    throwIfInstanceInputAborted(options?.signal);

    const recordPromptHistory = (): void => {
      if (!options?.isRetry && !internalSource) recordSentPrompt(instance, message, Boolean(resolvedCommandName));
    };
    if (!deferInputCommitUntilDispatch) recordPromptHistory();

    // Update activity and request count
    throwIfInstanceInputAborted(options?.signal);
    if (!deferInputCommitUntilDispatch) {
      instance.requestCount++;
      instance.lastActivity = Date.now();
    }
    // Words a person typed or spoke themselves carry their origin and time; Harness-written and
    // cross-session text never does, whatever the caller passed.
    const personOrigin = options?.origin && !internalSource && !options.crossSessionSourceId && !options.autoContinuation
      ? personInputOrigin(options.origin)
      : undefined;
    if (nativeCommand) return await dispatchNativeOpenCodeCommand({ instance, command: nativeCommand, originalInput: message, options, personOrigin,
      deferredCommit: deferInputCommitUntilDispatch, getAdapter: () => this.state.getAdapter(instanceId), recordPromptHistory,
      emitUser: (output) => this.emitOutputMessage(instanceId, output),
      send: (prompt, nativeOptions) => this.communication.sendInput(instanceId, prompt, attachments, null, nativeOptions),
    });

    // Calculate context budget and build contexts. Context retrieval improves
    // answer quality, but it must not hold the renderer's send acknowledgement.
    // Anything slower than the deadline is queued for the next user turn.
    const inputContextDeps: InputContextAssemblyDeps = {
      context: this.context,
      queueRetrievedContext: (id, retrieved, tokens) => this.communication.queueRetrievedContext(id, retrieved, tokens),
    };
    const contextPromise = buildInputContexts(inputContextDeps, instance, resolvedMessage, internalSource ? 'internal' : options?.automatedInput ? 'automated' : 'user');
    const inputContexts = await resolveInputContextsBeforeDeadline(
      instanceId,
      contextPromise,
    );
    throwIfInstanceInputAborted(options?.signal);
    const queueLateInputContexts = (): void => {
      queueDeferredInputContexts(inputContextDeps, instanceId, contextPromise);
    };
    if (inputContexts) {
      logInputContexts(instanceId, inputContexts, 'current');
    } else {
      logger.info('Context generation exceeded send deadline; sending current turn without retrieved context', {
        instanceId,
        deadlineMs: INPUT_CONTEXT_DEADLINE_MS,
      });
      if (!deferInputCommitUntilDispatch) {
        queueLateInputContexts();
      }
    }

    const metadata = buildInputContextMetadata(inputContexts);

    // Add user message to output buffer
    const deliveryTarget = internalSource ? undefined : findMessageDeliveryTarget(instance, options?.userMessageId);
    const userMessage: OutputMessage = deliveryTarget ?? {
      id: options?.userMessageId ?? generateId(),
      timestamp: Date.now(),
      type: internalSource ? 'system' as const : 'user' as const,
      content: message,
      metadata: internalSource
        ? { ...metadata, internalInput: internalInputMetadata(internalSource) }
        : Object.keys(metadata).length > 0 ? metadata : undefined,
      attachments: attachments?.map((a) => ({
        name: a.name,
        type: a.type,
        size: a.size,
        data: a.data
      }))
    };
    if (resolvedCommandName) {
      userMessage.metadata = {
        ...userMessage.metadata,
        command: {
          name: resolvedCommandName,
          resolved: true,
          resolvedPromptLength: resolvedMessage.length,
          source: resolvedCommandMeta?.source,
          model: resolvedCommandMeta?.model,
          agent: resolvedCommandMeta?.agent,
          subtask: resolvedCommandMeta?.subtask,
          executionType: resolvedCommandMeta?.executionType,
          uiActionId: resolvedCommandMeta?.uiActionId,
        },
      };
    }
    if (options?.crossSessionSourceId) {
      userMessage.metadata = {
        ...userMessage.metadata,
        crossSessionMessage: {
          sourceInstanceId: options.crossSessionSourceId,
          sourceDisplayName: options.crossSessionSourceDisplayName ?? options.crossSessionSourceId,
          hopCount: options.crossSessionHopCount ?? 0,
        },
      };
    }
    if (personOrigin) userMessage.metadata = { ...userMessage.metadata, inputOrigin: personOrigin };
    if (options?.watcherApproval) userMessage.metadata = { ...userMessage.metadata, [WATCHER_APPROVAL_METADATA_KEY]: { question: options.watcherApproval.question } };
    // Every input becomes the session's latest input, so a later notice or automation prompt displaces a person's message;
    // a Plan Queue report announced with expectNotice is the exception once that message's turn has begun (input-turn-registry.ts).
    getInputTurnRegistry().noteInput(instanceId, { messageId: userMessage.id, personTypedAt: personOrigin?.typedAt ?? null });
    recordedInputId = userMessage.id;
    if (resolvedCommandMeta?.executionType === 'compact') {
      await runInstanceLocalInput(instanceId, options, { message, attachments }, () => {
        if (!options?.isRetry) {
          this.communication.addToOutputBuffer(instance, userMessage);
          this.publishOutput(instanceId, userMessage);
        }

        // A typed /compact is the user's own action, so the helper limit does not refuse its summary.
        void getContextEngine().compactInstance(instanceId, { trigger: 'manual' }).catch((error: unknown) =>
          logger.error('Typed compaction command failed', error instanceof Error ? error : undefined, { instanceId }));
      });
      return;
    }

    if (resolvedCommandMeta?.executionType === 'ui') {
      await runInstanceLocalInput(instanceId, options, { message, attachments }, () => {
        if (!options?.isRetry) {
          this.communication.addToOutputBuffer(instance, userMessage);
          this.publishOutput(instanceId, userMessage);
        }

        this.emitSystemMessage(
          instanceId,
          `Command /${resolvedCommandName} must be executed through the UI command dispatcher.`,
          {
            source: 'command-dispatch',
            commandName: resolvedCommandName,
            uiActionId: resolvedCommandMeta.uiActionId,
          },
        );
      });
      return;
    }

    if (resolvedCommandMeta?.executionType === 'goal') {
      await runInstanceLocalInput(instanceId, options, { message, attachments }, () => executeGoalLoopCommandForInstanceInput({
        instanceManager: this,
        instanceId,
        instance,
        executed: resolvedCommand,
        attachments,
      }));
      return;
    }

    // If the command requests a subtask (or specifies model/agent), run it in a child instance.
    // This avoids trying to change system prompts/models mid-session.
    const shouldRunAsSubtask =
      !!resolvedCommandName &&
      (resolvedCommandMeta?.subtask === true ||
        !!resolvedCommandMeta?.model ||
        !!resolvedCommandMeta?.agent);
    if (shouldRunAsSubtask) {
      await runInstanceLocalInput(instanceId, options, { message, attachments }, async () => {
        // Emit user message before spawning subtask (subtask path doesn't go through communication.sendInput)
        this.communication.addToOutputBuffer(instance, userMessage);
        this.publishOutput(instanceId, userMessage);
        await this.spawnCommandSubtask(instanceId, resolvedMessage, {
          commandName: resolvedCommandName!,
          model: resolvedCommandMeta?.model,
          agent: resolvedCommandMeta?.agent,
          attachments,
        });
      });
      return;
    }

    let contextBlock = appendActiveGoalContext(buildContextBlock(inputContextDeps, inputContexts), instance);

    const isFirstTrackedInput = !this.hasReceivedFirstMessage.has(instanceId);
    const hasPriorConversationHistory = instance.outputBuffer.some(
      (output) => output.type === 'user' || output.type === 'assistant'
    );
    const commitFirstMessageTracking = (): void => {
      if (!isFirstTrackedInput) return;
      this.hasReceivedFirstMessage.add(instanceId);

      if (!hasPriorConversationHistory && typeof instance.metadata?.['sideChatId'] !== 'string') {
        getAutoTitleService().maybeGenerateTitle(
          instanceId,
          message,
          (id, title, source) => {
            logger.debug('Auto-title callback (sendInput)', { id, title: textDiagnostic(title), source, isRenamed: instance.isRenamed });
            if (!instance.isRenamed) {
              instance.displayName = title;
              if (source === 'ai') {
                instance.aiTitle = title;
              }
              this.state.queueUpdate(id, instance.status, instance.contextUsage, undefined, title);
              getSessionContinuityManager().updateState(id, { displayName: title });
            }
          },
          instance.isRenamed,
          attachments?.map((a) => a.name),
        ).catch(() => { /* non-critical */ });
      }
    };
    if (isFirstTrackedInput && !deferInputCommitUntilDispatch) commitFirstMessageTracking();

    const guidance = pendingInitialPrompt
      ? takePendingInitialPromptGuidance(instance, pendingInitialPrompt)
      : instance.depth === 0 && !internalSource
      && !options?.automatedInput && !options?.autoContinuation
      ? getHarnessGuidance().takeHarnessGuidance(instance, message, 'later-turn')
      : undefined;
    if (guidance?.text) {
      const prefix = contextBlock ? `${contextBlock}\n\n` : '';
      contextBlock = `${prefix}${guidance.text}`;
    }

    const publishUserMessage = !deliveryTarget && (!options?.isRetry || Boolean(options?.userMessageId));
    // Add user message to output buffer BEFORE sending to CLI.
    // Streaming output can arrive during sendInput, so publish user input first.
    // Skip on retries to avoid duplicate user bubbles in the chat.
    if (publishUserMessage && !deferInputCommitUntilDispatch) {
      throwIfInstanceInputAborted(options?.signal);
      this.communication.addToOutputBuffer(instance, userMessage);
      this.publishOutput(instanceId, userMessage);
    }

    throwIfInstanceInputAborted(options?.signal);
    const beforeProviderDispatch = deferInputCommitUntilDispatch || options?.beforeProviderDispatch ? (): void => {
          throwIfInstanceInputAborted(options.signal);
          options.beforeProviderDispatch?.();
          throwIfInstanceInputAborted(options.signal);
          if (deferInputCommitUntilDispatch) {
            recordPromptHistory();
            instance.requestCount++;
            instance.lastActivity = Date.now();
            commitFirstMessageTracking();
            if (publishUserMessage) {
              this.communication.addToOutputBuffer(instance, userMessage);
              this.publishOutput(instanceId, userMessage);
            }
            if (!inputContexts) queueLateInputContexts();
          }
        }
      : undefined;
    const send = () => this.communication.sendInput(instanceId, resolvedMessage, attachments, contextBlock, {
      autoContinuation: options?.autoContinuation === true, automatedInput: options?.automatedInput === true,
      internalSource, crossSessionSourceId: options?.crossSessionSourceId,
      queuedAdmissionId: options?.queuedAdmissionId,
      inputMessageId: options?.inputMessageId ?? (!options?.isRetry && userMessage.type === 'user' ? userMessage.id : undefined),
      inputContextDelivery: options?.inputContextDelivery,
      signal: options?.signal,
      beforeProviderDispatch,
      onProviderInputDelivered: () => {
        delivered = true; guidance?.commit(); options?.onProviderInputDelivered?.();
      },
      turnCostTag: options?.turnCostTag, assertProviderDispatchCurrent: options?.assertProviderDispatchCurrent,
    });
    if ((!options?.isRetry || options?.userMessageId) && !internalSource) await withMessageDelivery(instanceId, getSendInputTimeoutMs(instance.provider), userMessage, output => this.publishOutput(instanceId, output), send);
    else await send();
    } catch (error) {
      hookError = error instanceof Error ? error.message : String(error);
      delivered = false;
      throw error;
    } finally {
      // Failed, or held by a limit: the next turn Harness starts must not be credited to this message.
      if (recordedInputId && !delivered) getInputTurnRegistry().noteInputFailed(instanceId, recordedInputId);
      emitPluginHook('instance.input.after', {
        ...inputHookBase,
        success: hookError === undefined,
        error: hookError,
        timestamp: Date.now(),
      });
    }
  }

  private async spawnCommandSubtask(
    parentId: string,
    task: string,
    options: { commandName: string; model?: string; agent?: string; attachments?: FileAttachment[] }
  ): Promise<void> {
    const parent = this.state.getInstance(parentId);
    if (!parent) throw new Error(`Parent instance ${parentId} not found`);

    const spawnCommand: SpawnChildCommand = {
      action: 'spawn_child',
      task,
      name: `/${options.commandName}`,
      agentId: options.agent,
      model: options.model,
      provider: parent.provider,
    };

    const childAgentId = this.orchestrationMgr.resolveChildAgentId(spawnCommand);
    const routingDecision = this.orchestrationMgr.routeChildModel(
      task,
      spawnCommand.model,
      childAgentId,
      spawnCommand.provider,
    );

    // Best-effort notify the user in the UI that we spawned a subtask.
    const systemNote = {
      id: generateId(),
      timestamp: Date.now(),
      type: 'system' as const,
      content: `Running /${options.commandName} as a subtask (agent: ${options.agent || 'auto'}, model: ${routingDecision.model}).`,
      metadata: { source: 'command-subtask', commandName: options.commandName, model: routingDecision.model, agent: options.agent },
    };
    this.communication.addToOutputBuffer(parent, systemNote);
    this.publishOutput(parentId, systemNote);

    // Create a child instance directly (same internal mechanics as orchestrator-driven spawning).
    // This intentionally does not reference external repos; it uses our own child prompt format.
    const tempChildId = generateInstanceId();
    const childPrompt = generateChildPrompt(tempChildId, parentId, spawnCommand.task);

    const resolvedProvider =
      spawnCommand.provider ||
      parent.provider ||
      'auto';
    const routingAudit: PluginRoutingAudit = {
      requestedProvider: spawnCommand.provider,
      requestedModel: spawnCommand.model,
      actualProvider: resolvedProvider,
      actualModel: routingDecision.model,
      routingSource: spawnCommand.model || spawnCommand.provider ? 'explicit' : 'parent',
      reason: routingDecision.reason,
    };

    // Tag seeded messages so handleChildExit can distinguish them from the
    // child's own output when auto-capturing a result. Without this tag, the
    // child's "last assistant" message could be one of the parent's messages
    // we copied in for context — producing an echo-back result.
    // The parent's typed messages were not typed in the child, so they cannot grant `@session` reads there.
    const seededOutputBuffer = parent.outputBuffer.filter((m) => m.type !== 'tool_outcome').slice(-50).map((msg) => ({
      ...msg,
      metadata: { ...withoutInputOrigin(msg.metadata), seededFromParent: true },
    }));

    const child = await this.createInstance({
      workingDirectory: parent.workingDirectory,
      displayName: spawnCommand.name || `Child of ${parent.displayName}`,
      parentId,
      initialPrompt: childPrompt,
      attachments: options.attachments,
      yoloMode: false,
      agentId: childAgentId,
      modelOverride: routingDecision.model,
      provider: resolvedProvider,
      initialOutputBuffer: seededOutputBuffer,
      metadata: {
        orchestration: {
          role: 'worker',
          parentId,
          commandName: options.commandName,
          task,
          routingAudit,
        },
      },
    });
    logPromptInjection('child', childPrompt, child.id);
    this.armChildStartupWatchdog(parentId, child.id, CHILD_STARTUP_TIMEOUT_MS);
  }

  async sendInputResponse(instanceId: string, response: string, permissionKey?: string): Promise<void> {
    return this.runSessionOperation(async () => {
      // Clear any stored permission request mapping for this input if present.
      // (requestId is only available in IPC payload; best-effort cleanup is done in IPC handler too.)
      return this.communication.sendInputResponse(instanceId, response, permissionKey);
    });
  }

  /**
   * Append a message to the instance output stream and publish the canonical
   * provider runtime envelope.
   */
  emitOutputMessage(instanceId: string, message: OutputMessage): void {
    const instance = this.state.getInstance(instanceId);
    if (!instance) return;
    this.communication.addToOutputBuffer(instance, message);
    this.publishOutput(instanceId, message);
  }

  /**
   * Append a system-level message to the instance's output buffer and publish
   * it through the canonical provider runtime pipeline. Used by orchestration
   * flows (permission grants, policy notices) that run outside the normal
   * CLI-driven output path.
   */
  emitSystemMessage(
    instanceId: string,
    content: string,
    metadata?: Record<string, unknown>,
  ): void {
    const instance = this.state.getInstance(instanceId);
    if (!instance) return;
    const msg = {
      id: generateId(),
      timestamp: Date.now(),
      type: 'system' as const,
      content,
      ...(metadata ? { metadata } : {}),
    };
    this.emitOutputMessage(instanceId, msg);
  }

  /**
   * Append a user-role message to the instance's output buffer as if the user
   * had typed it — but without sending anything to the CLI. Used by the loop
   * coordinator to record its kickoff prompt and intervene nudges in the
   * transcript without triggering a duplicate CLI invocation (the loop owns
   * the CLI lifecycle separately).
   *
   * When `autoTitle: true` is passed, kicks off the same fire-and-forget
   * auto-title flow that a normal first `sendInput()` call would — but only for
   * a session that has no name yet: not renamed, never sent a message, and no
   * prior conversation. A loop started in an existing session must not retitle
   * it from the loop prompt.
   */
  appendSyntheticUserMessage(
    instanceId: string,
    content: string,
    options: {
      metadata?: Record<string, unknown>;
      autoTitle?: boolean;
    } = {},
  ): void {
    const instance = this.state.getInstance(instanceId);
    if (!instance) return;
    const isUnnamedSession = !instance.isRenamed
      && typeof instance.metadata?.['sideChatId'] !== 'string'
      && !this.hasReceivedFirstMessage.has(instanceId)
      && !instance.outputBuffer.some((output) => output.type === 'user' || output.type === 'assistant');
    const msg: OutputMessage = {
      id: generateId(),
      timestamp: Date.now(),
      type: 'user',
      content,
      ...(options.metadata ? { metadata: options.metadata } : {}),
    };
    this.emitOutputMessage(instanceId, msg);

    if (options.autoTitle && isUnnamedSession) {
      getAutoTitleService().maybeGenerateTitle(
        instanceId,
        content,
        (id, title, source) => {
          if (instance.isRenamed) return;
          instance.displayName = title;
          if (source === 'ai') {
            instance.aiTitle = title;
          }
          this.state.queueUpdate(id, instance.status, instance.contextUsage, undefined, title);
          getSessionContinuityManager().updateState(id, { displayName: title });
        },
        instance.isRenamed,
      ).catch(() => { /* non-critical */ });
    }
  }

  queueContinuityPreamble(instanceId: string, preamble: string): void {
    // Conversation continuity for whatever turn comes next (compaction
    // recovery, replay continuity, handoffs), so it is not user-only.
    this.communication.queueContinuityPreamble(instanceId, preamble, { userOnly: false });
  }

  /**
   * Respawn the CLI for an instance using the same resume-or-fresh logic that
   * fires when a process dies unexpectedly. Exposed publicly so orchestration
   * flows (e.g. self-healing permission grants that require the CLI to re-read
   * `~/.claude/settings.json`) can force a reconnect without losing replay
   * continuity. Delegates to the private `lifecycle` manager.
   */
  async respawnAfterUnexpectedExit(instanceId: string): Promise<void> {
    return this.runSessionOperation(() => this.lifecycle.respawnAfterUnexpectedExit(instanceId));
  }

  // ============================================
  // Public API - Plan Mode
  // ============================================

  enterPlanMode(instanceId: string): Instance {
    return this.lifecycle.enterPlanMode(instanceId);
  }

  exitPlanMode(instanceId: string, force = false): Instance {
    return this.lifecycle.exitPlanMode(instanceId, force);
  }

  approvePlan(instanceId: string, planContent?: string): Instance {
    return this.lifecycle.approvePlan(instanceId, planContent);
  }

  updatePlanContent(instanceId: string, planContent: string): Instance {
    return this.lifecycle.updatePlanContent(instanceId, planContent);
  }

  getPlanModeState(instanceId: string): { enabled: boolean; state: string; planContent?: string } {
    return this.lifecycle.getPlanModeState(instanceId);
  }

  // ============================================
  // Public API - Persistence
  // ============================================

  async forkInstance(config: ForkConfig): Promise<Instance> {
    return this.runSessionOperation(async () => {
      const forked = await this.persistence.forkInstance(config);
      const source = this.state.getInstance(config.instanceId);
      if (source && config.supersedeSource === true) {
        await this.supersedeSourceAfterEditFork(source, forked.id);
      }
      return forked;
    });
  }

  private async supersedeSourceAfterEditFork(source: Instance, forkedInstanceId: string): Promise<void> {
    source.supersededBy = forkedInstanceId;
    source.cancelledForEdit = true;
    source.lastTurnOutcome = 'cancelled';
    source.lastActivity = Date.now();

    if (source.status !== 'superseded' && source.status !== 'terminated' && source.status !== 'failed') {
      this.lifecycle.transitionStatePublic(source, 'superseded');
    }

    const sourceAdapter = this.state.getAdapter(source.id);
    if (sourceAdapter) {
      this.state.deleteAdapter(source.id);
      sourceAdapter.removeAllListeners();
      try {
        await sourceAdapter.terminate(false);
      } catch (error) {
        logger.warn('Failed to terminate superseded source adapter after edit fork', {
          instanceId: source.id,
          forkedInstanceId,
          ...errorDiagnostic(error),
        });
      }
      source.processId = null;
    }

    this.state.queueUpdate(
      source.id,
      source.status,
      source.contextUsage,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        supersededBy: source.supersededBy,
        cancelledForEdit: source.cancelledForEdit,
        adapterGeneration: source.adapterGeneration,
        activeTurnId: source.activeTurnId,
        lastTurnOutcome: source.lastTurnOutcome,
      }
    );
  }

  exportSession(instanceId: string): ExportedSession {
    return this.persistence.exportSession(instanceId);
  }

  exportSessionMarkdown(instanceId: string): string {
    return this.persistence.exportSessionMarkdown(instanceId);
  }

  async importSession(session: ExportedSession, workingDirectory?: string): Promise<Instance> {
    return this.runSessionOperation(() => this.persistence.importSession(session, workingDirectory));
  }

  async loadHistoricalOutput(instanceId: string, limit?: number): Promise<OutputMessage[]> {
    return this.persistence.loadHistoricalOutput(instanceId, limit);
  }

  getInstanceStorageStats(instanceId: string) {
    return this.persistence.getInstanceStorageStats(instanceId);
  }

  // ============================================
  // Public API - Orchestration
  // ============================================

  getOrchestrationHandler() {
    return this.orchestrationMgr.getOrchestrationHandler();
  }

  // ============================================
  // Public API - Memory
  // ============================================

  getMemoryStats() {
    return this.lifecycle.getMemoryStats();
  }

  getAdapter(instanceId: string): CliAdapter | undefined {
    return this.state.getAdapter(instanceId);
  }

  getAdapterRuntimeCapabilities(instanceId: string): AdapterRuntimeCapabilities | null {
    const adapter = this.state.getAdapter(instanceId);
    if (!adapter || !(adapter instanceof BaseCliAdapter)) {
      return null;
    }
    return adapter.getRuntimeCapabilities();
  }

  // ============================================
  // Internal - Child Instance Creation
  // ============================================

  private async createChildInstance(
    parentId: string,
    command: SpawnChildCommand,
    routingDecision: RoutingDecision
  ): Promise<Instance> {
    const parent = this.state.getInstance(parentId);
    if (!parent) {
      throw new Error(`Parent instance ${parentId} not found`);
    }

    const tempChildId = generateInstanceId();

    // Extract parent context (limited to reduce token overhead for children)
    // Strip orchestration markers to prevent children from echoing parent commands
    const parentContextMessages = parent.outputBuffer
      .slice(-10)
      .filter((msg) => msg.type === 'assistant' || msg.type === 'user' || msg.type === 'tool_result')
      .map((msg) => {
        const prefix = msg.type === 'assistant' ? '[Assistant]' : msg.type === 'user' ? '[User]' : '[Tool Result]';
        const rawContent = msg.content.length > 500 ? msg.content.substring(0, 500) + '...[truncated]' : msg.content;
        const content = stripOrchestrationMarkers(rawContent);
        return content ? `${prefix} ${content}` : '';
      })
      .filter((msg) => msg.length > 0);
    const parentContext = parentContextMessages.length > 0 ? parentContextMessages.join('\n\n') : undefined;

    const forceNodeId = this.resolveChildNodeId(command, parent);
    const targetNode = forceNodeId ? getWorkerNodeRegistry().getNode(forceNodeId) : undefined;
    const childPrompt = generateChildPrompt(
      tempChildId,
      parentId,
      command.task,
      undefined,
      parentContext,
      targetNode?.capabilities.platform
        ? { executionPlatform: targetNode.capabilities.platform, workerName: targetNode.name || targetNode.id }
        : undefined
    );

    const childAgentId = this.orchestrationMgr.resolveChildAgentId(command);

    // Resolve provider
    const commandProvider = command.provider;
    const resolvedProvider =
      commandProvider ||
      parent.provider ||
      'auto';
    const routingAudit: PluginRoutingAudit = {
      requestedProvider: command.provider,
      requestedModel: command.model,
      actualProvider: resolvedProvider,
      actualModel: routingDecision.model,
      routingSource: command.model || command.provider ? 'explicit' : parent.provider ? 'parent' : 'auto',
      reason: routingDecision.reason,
    };

    // Pass relevant parent output to child for RLM indexing (limited for short-lived children)
    // Strip orchestration markers to prevent children from seeing parent commands.
    // Tag seeded messages so handleChildExit can distinguish them from the child's
    // own output when auto-capturing a result (otherwise a child that produces no
    // output would have its "last assistant" message resolve to one of the parent's
    // messages we copied in — producing an echo-back result). The parent's typed
    // messages were not typed in the child, so they cannot grant `@session` reads there.
    const initialOutputForChild = parent.outputBuffer
      .slice(-20)
      .filter((msg) => msg.type === 'assistant' || msg.type === 'user' || msg.type === 'tool_result')
      .map((msg) => ({
        ...msg,
        content: stripOrchestrationMarkers(msg.content),
        metadata: { ...withoutInputOrigin(msg.metadata), seededFromParent: true },
      }))
      .filter((msg) => msg.content.length > 0);

    const child = await this.createInstance({
      workingDirectory: command.workingDirectory || parent.workingDirectory,
      displayName: command.name || `Child of ${parent.displayName}`,
      // A name the parent chose is kept, as engine-named sessions are; the
      // auto-titler would otherwise replace it from the child prompt's heading.
      ...(command.name ? { isRenamed: true } : {}),
      parentId: parentId,
      initialPrompt: childPrompt,
      yoloMode: command.yoloMode === true, ...(command.hardened === true ? { hardened: true } : {}),
      agentId: childAgentId,
      modelOverride: routingDecision.model,
      provider: resolvedProvider,
      ...(scoutReasoningEffort(command) ? { reasoningEffort: scoutReasoningEffort(command) } : {}),
      initialOutputBuffer: initialOutputForChild,
      forceNodeId,
      metadata: {
        orchestration: {
          role: 'worker',
          ...(isScoutSpawn(command) ? { scout: true } : {}),
          parentId,
          task: command.task,
          spawnPromptHash: createHash('sha256').update(command.task).digest('hex'),
          routingAudit,
        },
      },
    });

    // A7#18: forward the parent's deny constraints onto the child so a subagent
    // cannot exceed the permissions the parent was held to (child ≤ parent).
    // Keyed by the child's instance id — the same key the permission evaluator
    // reads — so the forwarded denies (incl. Plan-Mode write blocks) are actually
    // enforced. Best-effort: a permission failure must not abort the spawn.
    inheritSubagentPermissions({
      childId: child.id,
      parentId: parent.id,
      parentPlanModeActive:
        parent.planMode?.enabled === true && parent.planMode.state === 'planning',
    });

    // Mark this child as already having received its first message
    this.hasReceivedFirstMessage.add(child.id);
    logPromptInjection(targetNode?.capabilities.platform === 'win32' ? 'childWindows' : 'child', childPrompt, child.id);
    this.armChildStartupWatchdog(parentId, child.id, CHILD_STARTUP_TIMEOUT_MS);

    return child;
  }

  /**
   * Resolve which worker node a child should run on.
   * An explicit `node` (worker id or name) on the spawn command wins and must
   * match a currently-connected worker; otherwise the child inherits the
   * parent's remote node (so children of a remote session stay co-located).
   */
  private resolveChildNodeId(command: SpawnChildCommand, parent: Instance): string | undefined {
    const requested = command.node?.trim();
    if (requested) {
      const connected = getWorkerNodeRegistry().getHealthyNodes();
      const result = resolveWorkerNodeTarget(requested, connected);
      if ('error' in result) {
        throw new Error(result.error);
      }
      return result.nodeId;
    }
    return parent.executionLocation?.type === 'remote'
      ? parent.executionLocation.nodeId
      : undefined;
  }

  private armChildStartupWatchdog(parentId: string, childId: string, timeoutMs: number): void {
    const timer = setTimeout(() => {
      void this.failInitializingChild(parentId, childId, timeoutMs);
    }, timeoutMs);
    if (typeof timer.unref === 'function') {
      timer.unref();
    }

    const child = this.state.getInstance(childId);
    child?.readyPromise?.catch(() => {
      clearTimeout(timer);
      void this.notifyFailedChildStartup(parentId, childId);
    });
  }

  private async failInitializingChild(
    parentId: string,
    childId: string,
    timeoutMs: number,
  ): Promise<void> {
    const child = this.state.getInstance(childId);
    if (!child || child.parentId !== parentId) {
      return;
    }

    if (child.status === 'failed' || child.status === 'error') {
      await this.handleChildExit(childId, child, 1);
      return;
    }

    if (child.status !== 'initializing') {
      return;
    }

    child.abortController?.abort();

    const provider = child.provider && child.provider !== 'auto'
      ? child.provider
      : 'selected provider';
    const seconds = Math.round(timeoutMs / 1000);
    const message: OutputMessage = {
      id: `child-startup-timeout-${Date.now()}-${childId.slice(-6)}`,
      timestamp: Date.now(),
      type: 'error',
      content: `Child startup timed out after ${seconds}s while starting ${provider}. The provider CLI did not finish session initialization.`,
      metadata: {
        source: 'child-startup-watchdog',
        parentId,
        timeoutMs,
      },
    };

    this.communication.addToOutputBuffer(child, message);
    this.publishOutput(childId, message);

    try {
      this.lifecycle.transitionStatePublic(child, 'failed');
      this.state.queueUpdate(childId, 'failed', child.contextUsage);
    } catch (error) {
      logger.warn('Failed to mark child startup timeout as failed', {
        childId,
        parentId,
        ...errorDiagnostic(error),
      });
    }

    await this.handleChildExit(childId, child, 1);
  }

  private async notifyFailedChildStartup(parentId: string, childId: string): Promise<void> {
    const child = this.state.getInstance(childId);
    if (
      !child
      || child.parentId !== parentId
      || (child.status !== 'failed' && child.status !== 'error')
    ) {
      return;
    }

    await this.handleChildExit(childId, child, 1);
  }

  // ============================================
  // Child Exit Handling
  // ============================================

  /**
   * Handle a child instance exiting - notify parent, capture results, clean up tasks.
   */
  private async handleChildExit(childId: string, child: Instance, exitCode: number | null): Promise<void> {
    await this.childCompletion.handleChildExit(childId, child, exitCode);
  }

  // ============================================
  // Cleanup
  // ============================================

  /** Stop child wake-ups before process shutdown; ordinary Close all remains reusable. */
  prepareForShutdown(): void {
    this.childCompletion.dispose();
  }

  destroy(): void {
    this.prepareForShutdown();
    getPauseCoordinator().removeListener('pause', this.handlePause);
    this.orchestrationMgr.getOrchestrationHandler().dispose();
    getTaskManager().stopTimeoutChecker();
    this.settledTracker.destroy();
    this.state.destroy();
    this.lifecycle.destroy();
    this.terminateAll();
  }
}

// InstanceManager is owned by the main process entry point (src/main/index.ts)
// and passed to downstream modules via dependency injection:
//   - SessionContinuityManager.setInstanceManager()
//   - CrossModelReviewService.setInstanceManager()
//   - ChannelMessageRouter.setInstanceManager()
//   - ResourceGovernor.start({ getInstanceManager })
//   - handleNodeFailover(nodeId, instanceManager)
//   - handleLateNodeReconnect(nodeId, instanceManager)
// There is intentionally no module-level accessor — a global singleton
// accessor was a footgun that could construct a second InstanceManager if
// startup ordering drifted.
