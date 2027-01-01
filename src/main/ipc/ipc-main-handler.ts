import { registerLoopScorecardHandlers } from './handlers/loop-scorecard-handlers';
/**
 * IPC Main Handler - Slim Coordinator
 * Registers all IPC handlers and manages event forwarding
 */

import { IpcMainInvokeEvent, ipcMain } from 'electron';
import * as crypto from 'crypto';
import { getLogger } from '../logging/logger';
import { installIpcHandlerTiming } from './ipc-handler-timing';
import { InstanceManager } from '../instance/instance-manager';
import { getAutoTitleService } from '../instance/auto-title-service';
import { requestLiveTitle } from '../instance/live-title-source';
import { requestCopilotTitle } from '../instance/copilot-title-source';
import { isProviderExcludedFromAutomation } from '../providers/automation-provider-exclusions';
import { awaitFirstReply } from '../instance/first-reply-source';
import { WindowManager } from '../window-manager';
import type { IpcResponse } from '../../shared/types/ipc.types';
import { registerOrchestrationHandlers } from './orchestration-ipc-handler';
import { registerVerificationHandlers } from './verification-ipc-handler';
import { registerCliVerificationHandlers } from './cli-verification-ipc-handler';
import { registerLearningHandlers } from './learning-ipc-handler';
import { getContextWorkerClient } from '../instance/context-worker-client';
import { registerMemoryHandlers } from './memory-ipc-handler';
import { registerSpecialistHandlers } from './specialist-ipc-handler';
import { registerLLMHandlers } from './llm-ipc-handler';
import { registerObservationHandlers } from './observation-ipc-handler';
import { registerGovernedProposalHandlers } from './governed-proposal-ipc-handler';
import { registerLearningScanHandlers } from './learning-scan-ipc-handler';
import { registerCrossModelReviewIpcHandlers } from './cross-model-review-ipc';
import { initializeTokenStatsPersistence } from '../memory/token-stats-initialization';
import { registerDefaultQuotaProbes } from '../core/system/provider-quota';
import { registerLiveTestSharedSignIns } from '../providers/account-pool/live-test-shared-sign-ins';
import { setWorkspaceSecretWorkingDirectoryLookup } from '../secrets/workspace-secret-fill';
import { getProviderQuotaService } from '../core/system/provider-quota-service';
import { getPromptHistoryService } from '../prompt-history/prompt-history-service';
import {
  registerMemoryStatsHandlers,
  serializeInstanceForIpc,
  setupIpcEventForwarding,
} from './ipc-main-runtime-wiring';
import { registerStateResyncHandler } from '../event-bus/state-resync-ipc-handler';
import { buildStateSyncSnapshot } from '../event-bus/state-sync-snapshot';
import { createThinClientCommandExecutor } from '../event-bus/thin-client-command-executor';
import { initializeThinClientWsServer } from '../event-bus/thin-client-ws-server';

// Import extracted handlers
import {
  registerInstanceHandlers,
  registerInstanceQuickAskHandlers,
  registerPlanHandoffHandlers,
  registerSettingsHandlers,
  registerInstructionHandlers,
  registerSessionHandlers,
  registerProviderHandlers,
  registerVcsHandlers,
  registerLspHandlers,
  registerSnapshotHandlers,
  registerMcpHandlers,
  registerWorkspaceMcpConnectorHandlers,
  registerBrowserGatewayHandlers,
  registerBrowserUnattendedHandlers,
  registerDesktopGatewayHandlers,
  registerPermissionRegistryHandlers,
  registerTodoHandlers,
  registerDocReviewHandlers,
  registerSecurityHandlers,
  registerSecretCardHandlers,
  registerCopilotAccountHandlers,
  registerProviderAccountHandlers,
  registerProviderKeyHandlers,
  registerDebugHandlers,
  registerCostHandlers,
  registerCostHistoryRestoreHandlers,
  registerQuotaHandlers,
  registerTaskHandlers,
  registerRepoJobHandlers,
  registerWorkboardHandlers,
  registerSearchHandlers,
  registerStatsHandlers,
  registerCommandHandlers,
  registerMagicPromptHandlers,
  registerCompareHandlers,
  registerUpdateHandlers,
  registerPromptHistoryHandlers,
  registerPauseHandlers,
  registerHistorySearchHandlers,
  registerResumeHandlers,
  registerWorkflowHandlers,
  registerDiagnosticsHandlers,
  bridgeCliUpdatePillDeltaToWindow,
  registerAppHandlers,
  registerRendererTelemetryHandlers,
  registerFileHandlers,
  registerCodebaseHandlers,
  registerWorkspaceHintHandlers,
  registerSupervisionHandlers,
  registerRecentDirectoriesHandlers,
  registerEcosystemHandlers,
  registerConsensusHandlers,
  registerRoutingHandlers,
  registerRemoteObserverHandlers,
  registerRemoteNodeHandlers,
  registerComputersHandlers,
  registerLiveTestTestMacHandlers,
  registerLiveTestLinearStandInHandlers,
  registerLiveTestQuotaSnapshotHandlers,
  registerLiveTestPooledAccountHandlers,
  registerPairBothHandlers,
  registerImageHandlers,
  registerChannelHandlers,
  registerReactionHandlers,
  registerRemoteFsHandlers,
  registerMobileGatewayHandlers,
  registerKnowledgeGraphHandlers,
  registerConversationMiningHandlers,
  registerWakeContextHandlers,
  registerAutomationHandlers,
  registerMailWatchHandlers,
  registerWebhookHandlers,
  registerVoiceHandlers,
  registerConversationLedgerHandlers,
  registerChatHandlers,
  registerOperatorHandlers,
  registerRuntimePluginHandlers,
  registerProjectPluginTrustHandlers,
  registerRtkHandlers,
  registerClaudeCostReconcileHandlers,
  registerRuntimeChangePreviewHandlers,
  registerLoopHandlers,
  registerTerminalHandlers,
  registerAuxiliaryLlmHandlers,
  registerCampaignHandlers,
  registerPlanQueueHandlers,
  registerPlanQueueLinearHandlers,
  registerRlmMaintenanceHandlers,
  registerNotificationHandlers,
  registerSinceLastLookedHandlers,
  registerSkillAttributionHandlers,
  registerContextEvidenceHandlers,
  registerLocalAiGuardHandlers,
} from './handlers';
import { registerLspFeedback } from '../codemem/lsp-feedback-registration';
import { registerCircuitBreaker } from '../security/circuit-breaker-registration';
import { getCostTracker } from '../core/system/cost-tracker';
import { registerStorageHandlers } from './handlers/storage-handlers';
import { registerRuntimeProviderSessionHandlers } from './handlers/runtime-provider-session-handlers';
import { registerUsageInsightHandlers } from './handlers/usage-insight-handlers';
import { registerTurnBaselineHandlers } from './handlers/turn-baseline-handlers';
import { registerGlobalPauseHandlers } from './handlers/global-pause-handlers';
import { registerSessionWatcherHandlers } from './handlers/session-watcher-handlers';
import { registerSpareTimeHandlers } from './handlers/spare-time-handlers';
import { registerWorktreeLeftoverHandlers } from './handlers/worktree-leftover-handlers';
import { initializeRlmStorageMaintenance } from '../rlm/rlm-storage-maintenance-runtime';

const logger = getLogger('IpcMainHandler');

export class IpcMainHandler {
  private instanceManager: InstanceManager;
  private windowManager: WindowManager;
  private ipcAuthToken: string;

  constructor(instanceManager: InstanceManager, windowManager: WindowManager) {
    this.instanceManager = instanceManager;
    this.windowManager = windowManager;
    this.ipcAuthToken = crypto.randomUUID();
  }

  private ensureTrustedSender(
    event: IpcMainInvokeEvent,
    channel: string
  ): IpcResponse | null {
    const mainWindow = this.windowManager.getMainWindow();
    if (!mainWindow || mainWindow.isDestroyed()) {
      return {
        success: false,
        error: {
          code: 'IPC_TRUST_FAILED',
          message: `No trusted window available for ${channel}`,
          timestamp: Date.now()
        }
      };
    }

    if (event.sender.id !== mainWindow.webContents.id) {
      return {
        success: false,
        error: {
          code: 'IPC_TRUST_FAILED',
          message: `Untrusted sender for ${channel}`,
          timestamp: Date.now()
        }
      };
    }

    const url = event.senderFrame?.url || event.sender.getURL();
    const isAllowedUrl =
      url.startsWith('file://') || url.startsWith('http://localhost:');
    if (url && !isAllowedUrl) {
      return {
        success: false,
        error: {
          code: 'IPC_TRUST_FAILED',
          message: `Untrusted origin for ${channel}: ${url}`,
          timestamp: Date.now()
        }
      };
    }

    return null;
  }

  private ensureAuthorized(
    event: IpcMainInvokeEvent,
    channel: string,
    payload: unknown
  ): IpcResponse | null {
    const trustError = this.ensureTrustedSender(event, channel);
    if (trustError) return trustError;

    const authPayload = payload as { ipcAuthToken?: string } | undefined;
    if (!authPayload?.ipcAuthToken || authPayload.ipcAuthToken !== this.ipcAuthToken) {
      return {
        success: false,
        error: {
          code: 'IPC_AUTH_FAILED',
          message: `Missing or invalid auth token for ${channel}`,
          timestamp: Date.now()
        }
      };
    }

    return null;
  }

  /**
   * Register all IPC handlers
   */
  registerHandlers(): void {
    // Instrument every handler registered below with synchronous-prelude timing
    // so any handler that blocks the main event loop is logged loudly. Must run
    // before the first registerXxxHandlers() call.
    installIpcHandlerTiming(ipcMain);

    // Instance management handlers
    registerInstanceHandlers({
      instanceManager: this.instanceManager,
      windowManager: this.windowManager,
      ensureTrustedSender: this.ensureTrustedSender.bind(this),
    });

    // App handlers
    registerAppHandlers({
      windowManager: this.windowManager,
      getIpcAuthToken: () => this.ipcAuthToken
    });

    // Renderer telemetry: log forwarding + freeze-detection heartbeat
    registerRendererTelemetryHandlers();
    registerStateResyncHandler({
      instanceManager: this.instanceManager,
      ensureAuthorized: this.ensureAuthorized.bind(this),
      getSeq: () => this.windowManager.getRendererSnapshotSeq(),
    });
    initializeThinClientWsServer({
      getIpcAuthToken: () => this.ipcAuthToken,
      buildStateSnapshot: (seq) => buildStateSyncSnapshot({
        instanceManager: this.instanceManager,
        getSeq: () => seq,
      }),
      executeCommand: createThinClientCommandExecutor({
        instanceManager: this.instanceManager,
      }),
    });

    // Workspace Secret Card. Registered with the adapter reach injected rather
    // than imported, so the handler module itself has no path to the CLI — see the
    // security contract at the top of secret-card-handlers.ts.
    registerSecretCardHandlers({
      ensureTrustedSender: this.ensureTrustedSender.bind(this),
      getWorkingDirectory: (id) => this.instanceManager.getInstance(id)?.workingDirectory,
      notifyAgent: async (id, message) => { await this.instanceManager.sendInput(id, message); },
      getPendingOrchestrationSecretRequest: (id, requestId) =>
        this.instanceManager.getOrchestrationHandler().getPendingSecretRequest(id, requestId),
      resolveOrchestrationSecretRequest: (id, requestId, approved, reference) =>
        this.instanceManager.getOrchestrationHandler().resolveSecretRequest(id, requestId, approved, reference),
      onNativeCardHandled: (event) => this.instanceManager.getRequestReceipts().secretHandled(event),
    });
    setWorkspaceSecretWorkingDirectoryLookup(
      (id) => this.instanceManager.getInstance(id)?.workingDirectory,
    );

    // GitHub Copilot account profiles and routing rules. The live-session
    // list is injected rather than imported so the handler module has no
    // dependency on the instance manager.
    registerCopilotAccountHandlers({
      ensureTrustedSender: this.ensureTrustedSender.bind(this),
      profilesInUse: () =>
        this.instanceManager
          .getAllInstances()
          .map((instance) => instance.copilotAccountProfileId)
          .filter((profileId): profileId is string => Boolean(profileId)),
    });

    // Claude/Codex account pools. Instance access is injected for the in-use
    // guard and the explicit session switch.
    registerProviderAccountHandlers({
      ensureTrustedSender: this.ensureTrustedSender.bind(this),
      getInstances: () => this.instanceManager.getAllInstances(),
      requestRuntimeChange: (instanceId, request) => this.instanceManager.requestModelChange(instanceId, request),
    });

    // Pasting a Copilot or Cursor key. The service starts later with the worker subsystem; until then the handlers
    // answer "still starting".
    registerProviderKeyHandlers({ ensureTrustedSender: this.ensureTrustedSender.bind(this) });

    // Settings, config, and remote config handlers
    registerSettingsHandlers({ windowManager: this.windowManager });
    registerPauseHandlers({ windowManager: this.windowManager });
    registerGlobalPauseHandlers({ windowManager: this.windowManager, ensureTrustedSender: this.ensureTrustedSender.bind(this) });
    registerSessionWatcherHandlers({
      getInstance: (instanceId) => this.instanceManager.getInstance(instanceId),
      sendInput: (instanceId, message, attachments, options) => this.instanceManager.sendInput(instanceId, message, attachments, options),
      ensureTrustedSender: this.ensureTrustedSender.bind(this),
    });
    registerInstructionHandlers();

    // Memory stats handlers (basic memory tracking)
    registerMemoryStatsHandlers(this.instanceManager);
    registerRlmMaintenanceHandlers({
      service: initializeRlmStorageMaintenance(this.instanceManager),
      windowManager: this.windowManager,
    });

    // Session, archive, and history handlers
    registerSessionHandlers({
      instanceManager: this.instanceManager,
      serializeInstance: serializeInstanceForIpc,
      ensureTrustedSender: this.ensureTrustedSender.bind(this),
    });

    // Provider and plugin handlers
    registerProviderHandlers({
      windowManager: this.windowManager,
      ensureAuthorized: this.ensureAuthorized.bind(this)
    });

    // Command and plan mode handlers
    registerCommandHandlers(this.instanceManager);
    registerInstanceQuickAskHandlers(this.instanceManager);
    registerPlanHandoffHandlers(this.instanceManager);
    getAutoTitleService().setLiveTitleSource((instanceId, description) =>
      requestLiveTitle({
        getAdapter: (id) => this.instanceManager.getAdapter(id),
        getInstance: (id) => this.instanceManager.getInstance(id),
        getAllInstances: () => this.instanceManager.getAllInstances(),
        // Copilot is a client-only work seat: its text is not sent to Claude for
        // a name, and Copilot names its own sessions on the session's account.
        // Named outright because a relaxed Plan Queue run empties the
        // automation exclusion list while it runs.
        keepsTextWithProvider: (provider) => provider === 'copilot' || isProviderExcludedFromAutomation(provider),
        askOwnProvider: (id, provider, text) => (provider === 'copilot'
          ? requestCopilotTitle((sessionId) => this.instanceManager.getInstance(sessionId), id, text)
          : Promise.resolve(null)),
      }, instanceId, description));
    getAutoTitleService().setRenamedCheck((instanceId) => this.instanceManager.getInstance(instanceId)?.isRenamed === true);
    getAutoTitleService().setFirstReplySource((instanceId) =>
      awaitFirstReply(this.instanceManager, instanceId));
    registerMagicPromptHandlers();
    registerCompareHandlers({ windowManager: this.windowManager });
    registerLspFeedback({ instanceManager: this.instanceManager });
    registerCircuitBreaker({ costTracker: getCostTracker() });
    registerUpdateHandlers({ windowManager: this.windowManager, instanceManager: this.instanceManager });
    void getPromptHistoryService().pruneOnStart().catch((error: unknown) => {
      logger.warn('Prompt history cleanup failed', { error: error instanceof Error ? error.message : String(error) });
    });
    registerPromptHistoryHandlers({ windowManager: this.windowManager });
    registerHistorySearchHandlers();
    registerResumeHandlers({ instanceManager: this.instanceManager });
    registerWorkflowHandlers();
    registerDiagnosticsHandlers({ instanceManager: this.instanceManager });
    registerUsageInsightHandlers({ instanceManager: this.instanceManager, ensureTrustedSender: this.ensureTrustedSender.bind(this) });
    registerStorageHandlers({ getLiveIds: () => new Set(this.instanceManager.getAllInstances().flatMap(instance => [instance.id, instance.providerSessionId, instance.sessionId])), ensureTrustedSender: this.ensureTrustedSender.bind(this) });
    registerWorktreeLeftoverHandlers({ getLiveSessions: () => this.instanceManager.getAllInstances().filter(instance => instance.executionLocation?.type !== 'remote').map(instance => ({ id: instance.id, cwd: instance.workingDirectory, status: instance.status })), ensureTrustedSender: this.ensureTrustedSender.bind(this) });
    registerNotificationHandlers({ windowManager: this.windowManager, getParentId: id => this.instanceManager.getInstance(id)?.parentId });
    registerSinceLastLookedHandlers({ windowManager: this.windowManager, ensureTrustedSender: this.ensureTrustedSender.bind(this) });
    registerSkillAttributionHandlers({
      windowManager: this.windowManager,
      instanceEvents: this.instanceManager,
    });
    registerContextEvidenceHandlers({
      instanceManager: this.instanceManager,
      windowManager: this.windowManager,
    });
    registerLocalAiGuardHandlers({
      windowManager: this.windowManager,
      ensureTrustedSender: this.ensureTrustedSender.bind(this),
    });

    // RTK token-savings panel
    registerRtkHandlers();

    // Auxiliary LLM (local/cheap-model routing for helper calls)
    registerAuxiliaryLlmHandlers();

    // Loop Mode (autonomous fix→verify→fix loop)
    registerLoopHandlers({
      windowManager: this.windowManager,
      instanceManager: this.instanceManager,
    });

    registerLoopScorecardHandlers();

    // VCS handlers (Git integration). windowManager is required for the
    // VCS_STATUS_CHANGED event push from GitStatusWatcher.
    registerVcsHandlers({ windowManager: this.windowManager });
    // "Changed N files while this reply ran": snapshots taken as turns start and settle.
    registerTurnBaselineHandlers({ instanceManager: this.instanceManager, ensureTrustedSender: this.ensureTrustedSender.bind(this) });

    // Snapshot handlers (File revert)
    registerSnapshotHandlers();

    // TODO handlers
    registerTodoHandlers({ windowManager: this.windowManager });

    // Doc-review handlers
    registerDocReviewHandlers({ windowManager: this.windowManager });

    // MCP handlers
    registerMcpHandlers({ windowManager: this.windowManager });
    registerWorkspaceMcpConnectorHandlers();
    registerBrowserGatewayHandlers({
      ensureTrustedSender: this.ensureTrustedSender.bind(this),
      instanceManager: this.instanceManager,
    });
    // Unattended-layer trigger surfaces (vault unlock, credential
    // authorizations, campaigns, escalation triage). Renderer entry point.
    // Credential enrolment and authorization also have a privileged CLI door
    // as of 2026-08-29; both call the same services.
    registerBrowserUnattendedHandlers({
      ensureTrustedSender: this.ensureTrustedSender.bind(this),
    });
    // Harness Computer Use (desktop gateway) diagnostics/management for the
    // renderer Settings tab.
    registerDesktopGatewayHandlers({
      ensureTrustedSender: this.ensureTrustedSender.bind(this),
    });
    // Generic PermissionRegistry approval surface (LT-095): renderer-reachable
    // approve/deny/extend for the Computer Use grant, App Store/Play release
    // gate, and calendar mutation approvals that share PermissionRegistry.
    registerPermissionRegistryHandlers({
      ensureTrustedSender: this.ensureTrustedSender.bind(this),
      instanceManager: this.instanceManager,
    });

    // LSP handlers
    registerLspHandlers();

    // File handlers (editor, watcher, multi-edit)
    registerFileHandlers({
      windowManager: this.windowManager,
      ensureTrustedSender: this.ensureTrustedSender.bind(this),
    });

    // Image handlers (clipboard copy, context menu)
    registerImageHandlers();

    // Task management handlers (subagent spawning)
    registerTaskHandlers();
    registerRepoJobHandlers(this.instanceManager);
    registerWorkboardHandlers({ instanceManager: this.instanceManager });

    // Security handlers (secret detection, env filtering, bash validation)
    registerSecurityHandlers({
      ensureTrustedSender: this.ensureTrustedSender.bind(this),
    });

    // Cost tracking handlers
    registerCostHandlers({ windowManager: this.windowManager });
    // Daily check of booked Claude spend against Claude's own totals (needs the cost database wired above).
    registerClaudeCostReconcileHandlers();
    // The cost sentence shown before a model, effort or auto-approve change restarts a session (T17).
    registerRuntimeChangePreviewHandlers(this.instanceManager);

    // LT-707 cost history restoration — explicit maintenance channels, never
    // invoked from startup; see cost-entries-a0-restore.ts.
    registerCostHistoryRestoreHandlers({
      ensureTrustedSender: this.ensureTrustedSender.bind(this),
    });

    // Provider quota handlers (remaining usage budgets per CLI provider).
    // Probes must be registered BEFORE the handlers so that the first
    // QUOTA_REFRESH IPC call has them available.
    registerLiveTestSharedSignIns();
    registerDefaultQuotaProbes();
    registerQuotaHandlers({ windowManager: this.windowManager });
    // Low-frequency idle poll (60s) keeps usage windows fresh even when no
    // loop/adapter activity is driving refreshes, so the throttle ladder can
    // react to ">=90%" before a loop spills into paid overage. Gated by the
    // pause-coordinator inside the service; the timer is unref'd.
    getProviderQuotaService().startIdleRefresh(60_000);

    // Debug command handlers
    registerDebugHandlers();

    // Usage stats handlers
    registerStatsHandlers();

    // Semantic search handlers
    registerSearchHandlers();

    // Codebase indexing handlers
    registerCodebaseHandlers(this.windowManager);

    // Unified workspace hint handler. Fans `WORKSPACE_HINT_ACTIVE` (called from
    // the renderer whenever the active workspace changes) out to every
    // coordinator that subscribes to "workspace is present" events. The
    // coordinators must already be initialized in initialization-steps.ts
    // before the hint can do anything useful — if a coordinator isn't ready
    // the fan-out is a no-op for it (best-effort).
    registerWorkspaceHintHandlers();

    // Orchestration handlers (Phase 6: Workflows, Hooks, Skills)
    registerOrchestrationHandlers(this.instanceManager);

    // Ecosystem handlers (file-based commands/agents/tools/plugins)
    registerEcosystemHandlers(this.instanceManager);

    // Verification handlers (Worktree, Verification, Supervision)
    registerVerificationHandlers();

    // CLI Verification handlers (Multi-CLI detection and verification)
    registerCliVerificationHandlers({
      windowManager: this.windowManager,
      ensureAuthorized: this.ensureAuthorized.bind(this)
    });

    // Learning handlers (RLM Context, Self-Improvement, Model Discovery)
    registerLearningHandlers({
      ensureTrustedSender: this.ensureTrustedSender.bind(this),
      rlmPort: getContextWorkerClient(),
    });

    // Memory handlers (Memory-R1, Unified Memory, Debate, Training)
    registerMemoryHandlers({
      ensureTrustedSender: this.ensureTrustedSender.bind(this),
      unifiedMemoryPort: getContextWorkerClient(),
    });

    // Specialist handlers (Phase 7.4: Specialist Profiles)
    registerSpecialistHandlers();

    // LLM handlers (streaming and token counting)
    registerLLMHandlers();

    // Supervision handlers (Phase 2: Hierarchical Instances)
    registerSupervisionHandlers();

    // Observation memory handlers
    registerObservationHandlers({
      ensureTrustedSender: this.ensureTrustedSender.bind(this),
    });

    // Governed proposal handlers (WS-A4 memory promotion review inbox)
    registerGovernedProposalHandlers({
      ensureTrustedSender: this.ensureTrustedSender.bind(this),
    });

    // Correction-mining scan handlers (WS-B8 fail->fix into governed 'rule' proposals)
    registerLearningScanHandlers({
      ensureTrustedSender: this.ensureTrustedSender.bind(this),
    });

    registerCrossModelReviewIpcHandlers({
      ensureTrustedSender: this.ensureTrustedSender.bind(this),
    });

    // Connect lightweight token usage tracking to persistence.
    initializeTokenStatsPersistence();

    // Recent directories handlers
    registerRecentDirectoriesHandlers();

    // Consensus handlers (multi-model consensus queries)
    registerConsensusHandlers();

    // Routing handlers (model routing and hot model switching)
    registerRoutingHandlers();

    // Remote observer handlers (read-only local web observer)
    registerRemoteObserverHandlers();

    // Remote node handlers (worker node management)
    registerRemoteNodeHandlers();
    registerComputersHandlers();
    registerLiveTestTestMacHandlers({ ensureTrustedSender: this.ensureTrustedSender.bind(this) });
    registerLiveTestLinearStandInHandlers({ ensureTrustedSender: this.ensureTrustedSender.bind(this) });
    registerLiveTestQuotaSnapshotHandlers({ ensureTrustedSender: this.ensureTrustedSender.bind(this) });
    registerLiveTestPooledAccountHandlers({
      ensureTrustedSender: this.ensureTrustedSender.bind(this),
      getInstances: () => this.instanceManager.getAllInstances(),
    });
    registerPairBothHandlers({ windowManager: this.windowManager });

    // Remote terminal handlers (interactive PTY on a worker node — Piece C)
    registerTerminalHandlers({ windowManager: this.windowManager });

    // Remote filesystem handlers (read-dir, stat, search, watch, unwatch)
    registerRemoteFsHandlers();

    // Mobile gateway handlers (phone control app — start/stop, pairing, devices)
    registerMobileGatewayHandlers();

    // Channel handlers (Discord/WhatsApp messaging)
    registerChannelHandlers();

    // Reaction engine handlers (CI/PR monitoring)
    registerReactionHandlers({ windowManager: this.windowManager });

    // Campaign mode handlers (DAG of loop specs)
    registerCampaignHandlers({ windowManager: this.windowManager });

    // Plan Queue panel (one worker per plan/livetest document)
    registerPlanQueueHandlers({ windowManager: this.windowManager });
    registerPlanQueueLinearHandlers({ windowManager: this.windowManager });
    registerSpareTimeHandlers({ windowManager: this.windowManager, ensureTrustedSender: this.ensureTrustedSender.bind(this) });

    // Knowledge graph handlers (fact/entity CRUD and queries)
    registerKnowledgeGraphHandlers();

    // Conversation mining handlers (import and format detection)
    registerConversationMiningHandlers();

    // Wake context handlers (wake-up context generation and hints)
    registerWakeContextHandlers();

    // Automation handlers (scheduled prompt runs)
    registerAutomationHandlers();
    registerMailWatchHandlers({ ensureTrustedSender: this.ensureTrustedSender.bind(this) });
    registerWebhookHandlers();
    registerVoiceHandlers({
      ensureAuthorized: this.ensureAuthorized.bind(this)
    });
    registerConversationLedgerHandlers();
    registerChatHandlers({ instanceManager: this.instanceManager });
    registerOperatorHandlers();
    registerRuntimePluginHandlers();
    registerRuntimeProviderSessionHandlers({
      instanceManager: this.instanceManager,
      ensureTrustedSender: this.ensureTrustedSender.bind(this),
    });
    registerProjectPluginTrustHandlers();

    // Set up event forwarding to renderer
    setupIpcEventForwarding({
      instanceManager: this.instanceManager,
      windowManager: this.windowManager,
    });
    bridgeCliUpdatePillDeltaToWindow(this.windowManager);

    logger.info('IPC handlers registered');
  }

}
