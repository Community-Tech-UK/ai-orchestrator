import { initializeSessionTranscriptReader } from '../session/session-transcript-reader';
import { writeSessionReadAuditRow } from '../session/session-read-audit';
import { getCompleteInstanceMessages } from '../history/complete-instance-messages';
import { getHistoryManager } from '../history/history-manager';
import { getScratchDirectory } from '../util/scratch-directory';
import { getCompactionCoordinator } from '../context/compaction-coordinator';
import { registerInputRequiredNotifier } from '../notifications/input-required-notifier';
import { registerCleanup } from '../util/cleanup-registry';
import { getFileWatchRevival } from '../util/file-watch-revival';
import { app } from 'electron';
import { getHookManager } from '../hooks/hook-manager';
import {
  registerDefaultMultiVerifyInvoker,
  registerDefaultReviewInvoker,
  registerDefaultDebateInvoker,
  registerDefaultWorkflowInvoker,
} from '../orchestration/default-invokers';
import { getLogger } from '../logging/logger';
import { getRemoteObserverServer } from '../remote/observer-server';
import { getProviderEventCaptureService } from '../conversation-ledger/provider-event-capture-service';
import { initializeProviderEventCaptureMaintenance } from '../conversation-ledger/provider-event-capture-maintenance';
import { getGovernedProposalService } from '../memory/governed-proposal-service';
import { getCodemem } from '../codemem';
import { initializeAutomations } from '../automations';
import { createMailWatchInitializationStep } from './mail-watch-step';
import { installRuntimeDiagnostics } from './runtime-diagnostics';
import { isHarnessLiveTest } from './live-test-context';
import { setupInstanceEventForwarding } from './instance-event-forwarding';
import { initializePauseFeatureRuntime } from './pause-feature-bootstrap';
import { initializeMainProcessWatchdog } from '../runtime/main-process-watchdog';
import { getEventLoopLagMonitor } from '../runtime/event-loop-lag-monitor';
import { getContextWorkerClient } from '../instance/context-worker-client';
import type { InstanceManager } from '../instance/instance-manager';
import type { WindowManager } from '../window-manager';
import type { LoopState } from '../../shared/types/loop.types';
import { getAuxiliaryLlmService } from '../rlm/auxiliary-llm-service';
import { getSettingsManager } from '../core/config/settings-manager';
import { getProviderQuotaService } from '../core/system/provider-quota-service';
import { initializeUnifiedModelCatalogRuntime } from './unified-model-catalog-initialization';
import {
  bindWorkerModeRoleLifecycle,
  ensureSignInWorkerOnLaunch,
  maybeStartWorkerModeOnLaunch,
  reconcileStaleWorkerServiceFlag,
} from '../remote-node/worker-mode-autostart';
import { bindWorkerModeLoginItem } from '../remote-node/worker-mode-login-item';
import { initializeContextEvidenceRuntime, startContextEvidenceMaintenance } from '../context-evidence/evidence-maintenance-service';
import { initializeLocalAiGuardRuntime } from '../local-ai-guard';
import { getActiveSessionWatcher, initializeInstanceContinuationRuntime } from '../instance/instance-continuation-runtime';
import { IPC_CHANNELS } from '@contracts/channels';
import type { SessionWatcher } from '../session-watcher/session-watcher';
import { getWatcherAttention } from '../session-watcher/watcher-attention';
import { createSessionWatcherExternals } from '../session-watcher/watcher-wiring';
import { createSecondOpinionFollowUpExternals } from '../orchestration/second-opinion-follow-up-wiring';
import { initializeInstanceAsyncWorkPublisher } from '../instance/instance-async-work-publisher';
import { initializeInstanceAnnounceThenHaltContinuation } from '../instance/instance-announce-then-halt-continuation';
import { initializeInstanceCrashTurnContinuation } from '../instance/instance-crash-turn-continuation';
import { initializeInstanceReasoningCollapseContinuation } from '../instance/instance-reasoning-collapse-continuation';
import { getCrossSessionMessagingService } from '../instance/cross-session-messaging';
import { getLoopCoordinator } from '../orchestration/loop-coordinator';
import { sessionHostsActiveLoop } from '../orchestration/session-hosts-active-loop';
import { createLateRuntimeInitializationSteps } from './late-runtime-initialization-steps';
import type { StatelessExecProviderPredicate } from './stateless-exec-provider';
import { startLeftoverProcessSweeper } from '../process/leftover-process-sweeper-wiring';
import { initializeGlobalPauseRuntime } from '../global-pause/global-pause-bootstrap';
import { installOwnerPauseControls } from '../global-pause/owner-pause-controls';
import { startOwnerControl } from '../global-pause/owner-control-runtime';
import { getSafeRestartService } from '../global-pause/safe-restart-runtime';
import { getGlobalPauseService } from '../global-pause/global-pause-service';

const logger = getLogger('AppInitialization');

/** Keep the production ordering directly testable without opening an Electron window. */
export async function createWindowAndStartEvidenceMaintenance(
  createWindow: () => Promise<unknown>,
  markReady: () => void,
  selfQuittingSmoke: boolean,
  startMaintenance: () => void = startContextEvidenceMaintenance,
): Promise<void> {
  await createWindow();
  markReady();
  if (!selfQuittingSmoke) startMaintenance();
}

export interface AppInitializationStep {
  name: string;
  critical?: boolean;
  fn: () => Promise<void> | void;
}

export interface AppInitializationContext {
  instanceManager: InstanceManager;
  windowManager: WindowManager;
  isStatelessExecProvider: StatelessExecProviderPredicate;
  getNodeLatencyForInstance: (instanceId: string) => number | undefined;
  syncRemoteNodeMetricsToLoadBalancer: (nodeId: string) => void;
}

export function createContextEvidenceInitializationStep(
  initialize: () => Promise<void> = initializeContextEvidenceRuntime,
): AppInitializationStep {
  return {
    name: 'Context evidence',
    fn: async () => {
      try {
        await initialize();
      } catch (error) {
        logger.warn('Context evidence initialization failed; durable capture remains unavailable', {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    },
  };
}

export function createLocalAiGuardInitializationStep(
  initialize: () => unknown = initializeLocalAiGuardRuntime,
): AppInitializationStep {
  return {
    name: 'Local AI Guard',
    fn: () => {
      try {
        initialize();
      } catch {
        logger.warn('Local AI Guard initialization failed; local routing remains unavailable', {
          reason: 'runtime-startup-error',
        });
      }
    },
  };
}

export function createAnnounceThenHaltContinuationInitializationStep(
  instanceManager: InstanceManager,
  initialize: typeof initializeInstanceAnnounceThenHaltContinuation =
    initializeInstanceAnnounceThenHaltContinuation,
  getActiveLoops: () => Pick<LoopState, 'chatId' | 'status' | 'endedAt'>[] =
    () => getLoopCoordinator().getActiveLoops(),
): AppInitializationStep {
  return {
    name: 'Announce-then-halt continuation',
    fn: () => {
      initialize(
        instanceManager,
        (instanceId) => sessionHostsActiveLoop(instanceId, getActiveLoops),
      );
    },
  };
}

/** Resumes a turn whose reasoning collapsed into a repeated phrase. */
export function createReasoningCollapseContinuationInitializationStep(
  instanceManager: InstanceManager,
  initialize: typeof initializeInstanceReasoningCollapseContinuation =
    initializeInstanceReasoningCollapseContinuation,
  getActiveLoops: () => Pick<LoopState, 'chatId' | 'status' | 'endedAt'>[] =
    () => getLoopCoordinator().getActiveLoops(),
): AppInitializationStep {
  return {
    name: 'Provider turn-ending continuation',
    fn: () => {
      initialize(
        instanceManager,
        (instanceId) => sessionHostsActiveLoop(instanceId, getActiveLoops),
      );
    },
  };
}

/** Resumes a turn cut off by a provider crash once Harness has restarted the session. */
export function createCrashTurnContinuationInitializationStep(
  instanceManager: InstanceManager,
  initialize: typeof initializeInstanceCrashTurnContinuation =
    initializeInstanceCrashTurnContinuation,
  getActiveLoops: () => Pick<LoopState, 'chatId' | 'status' | 'endedAt'>[] =
    () => getLoopCoordinator().getActiveLoops(),
): AppInitializationStep {
  return {
    name: 'Crash-turn continuation',
    fn: () => {
      initialize(
        instanceManager,
        (instanceId) => sessionHostsActiveLoop(instanceId, getActiveLoops),
      );
    },
  };
}

export function createContinuationRuntimeInitializationStep(
  instanceManager: InstanceManager,
  initialize: typeof initializeInstanceContinuationRuntime = initializeInstanceContinuationRuntime,
  getActiveLoops: () => Pick<LoopState, 'chatId' | 'status' | 'endedAt'>[] =
    () => getLoopCoordinator().getActiveLoops(),
  secondOpinionExternals: typeof createSecondOpinionFollowUpExternals = createSecondOpinionFollowUpExternals,
): AppInitializationStep {
  return {
    name: 'Provider turn-ending continuation',
    fn: () => {
      initialize(instanceManager, (instanceId) => sessionHostsActiveLoop(instanceId, getActiveLoops), undefined, createSessionWatcherExternals(
        (instanceId) => instanceManager.getOrchestrationHandler().getPendingUserActionsForInstance(instanceId),
      ), secondOpinionExternals());
    },
  };
}

/** Follows the session watcher's flags and tells the window about every change. Runs after the continuation runtime creates the watcher. */
export function createSessionWatcherAttentionInitializationStep(
  windowManager: Pick<WindowManager, 'sendToRenderer'>,
  getWatcher: () => SessionWatcher | undefined = getActiveSessionWatcher,
): AppInitializationStep {
  return {
    name: 'Session watcher attention',
    fn: () => {
      const watcher = getWatcher();
      if (!watcher) return;
      const attention = getWatcherAttention();
      attention.attach(watcher, (flags) => windowManager.sendToRenderer(IPC_CHANNELS.SESSION_WATCHER_FLAGS_CHANGED, flags));
      registerCleanup(() => attention.detach());
    },
  };
}

/** WS-A4: rehydrate approved memory proposals into LessonStore + one-time backfill. Fail-soft. */
export function createGovernedProposalInitializationStep(
  service: () => { initialize: () => void } = getGovernedProposalService,
): AppInitializationStep {
  return { name: 'Governed proposal review inbox', fn: () => {
    try { service().initialize(); } catch (error) {
      logger.warn('Governed proposal initialization failed', { error: error instanceof Error ? error.message : String(error) });
    }
  } };
}

/**
 * A live-test copy that was quit and opened again serves its kept stand-in Linear before any page or queue code can ask
 * for it. Nothing is loaded or run in any other app.
 */
export function createLiveTestLinearStandInStep(
  isLiveTest: () => boolean = isHarnessLiveTest,
  restore: () => Promise<unknown> = async () =>
    (await import('../plan-queue/linear/linear-live-test-stand-in-singleton')).getLiveTestLinearStandIn().restore(),
): AppInitializationStep {
  return { name: 'Live-test Linear stand-in', fn: async () => { if (isLiveTest()) await restore(); } };
}

export function createInitializationSteps(
  context: AppInitializationContext,
): AppInitializationStep[] {
  const { instanceManager, windowManager } = context;

  return [
    { name: 'Work controls', critical: true, fn: () => { initializeGlobalPauseRuntime(instanceManager); } },
    {
      // Before the window exists, so the app menu is built with them and they work when the window is dead.
      name: 'Pause controls in the Harness and Dock menus',
      fn: () => {
        installOwnerPauseControls({
          pause: getGlobalPauseService(),
          restart: getSafeRestartService(),
          reloadWindow: (reason) => windowManager.reloadMainWindow(reason),
          setAppMenuItems: (items) => windowManager.setOwnerMenuItems(items),
          parentWindow: () => windowManager.windowForDialog(),
        });
      },
    },
    {
      // James's own command line (`aio-mcp pause ...` outside a session), for when the window is dead or he is away.
      name: 'Pause controls on the command line',
      fn: async () => {
        await startOwnerControl({
          reloadWindow: (reason) => windowManager.reloadMainWindow(reason),
          parentWindow: () => windowManager.windowForDialog(),
        });
      },
    },
    {
      name: 'Conversation ledger',
      fn: () => {
        try {
          // eslint-disable-next-line @typescript-eslint/no-require-imports
          const { getConversationLedgerService } = require('../conversation-ledger') as typeof import('../conversation-ledger');
          getConversationLedgerService();
        } catch (error) {
          logger.warn('Conversation ledger initialization failed; IPC handlers will report degraded errors', {
            error: error instanceof Error ? error.message : String(error),
          });
        }
      },
    },
    createContextEvidenceInitializationStep(),
    {
      name: 'Provider event capture',
      fn: () => {
        try {
          getProviderEventCaptureService().start(instanceManager);
          initializeProviderEventCaptureMaintenance();
        } catch (error) {
          logger.warn('Provider event capture initialization failed; fixture capture is unavailable this session', {
            error: error instanceof Error ? error.message : String(error),
          });
        }
      },
    },
    {
      name: 'Context analytics',
      fn: () => {
        try {
          // eslint-disable-next-line @typescript-eslint/no-require-imports
          const { wireContextAnalytics } = require('../context/context-analytics-wiring') as typeof import('../context/context-analytics-wiring');
          // eslint-disable-next-line @typescript-eslint/no-require-imports
          const { getSettingsManager } = require('../core/config/settings-manager') as typeof import('../core/config/settings-manager');
          wireContextAnalytics({
            instanceEvents: instanceManager,
            compactionEvents: getCompactionCoordinator(),
            settingsEvents: getSettingsManager(),
          });
        } catch (error) {
          logger.warn('Context analytics wiring failed; cache-break correlation is unavailable this session', {
            error: error instanceof Error ? error.message : String(error),
          });
        }
      },
    },
    {
      name: 'Operator database',
      fn: () => {
        try {
          // eslint-disable-next-line @typescript-eslint/no-require-imports
          const { getOperatorDatabase, getProjectRegistry } = require('../operator') as typeof import('../operator');
          getOperatorDatabase();
          getProjectRegistry({ instanceManager });
        } catch (error) {
          logger.warn('Operator database initialization failed; operator IPC handlers will report degraded errors', {
            error: error instanceof Error ? error.message : String(error),
          });
        }
      },
    },
    {
      name: 'Chat service',
      fn: () => {
        try {
          // eslint-disable-next-line @typescript-eslint/no-require-imports
          const { getChatService } = require('../chats') as typeof import('../chats');
          getChatService({ instanceManager }).initialize();
        } catch (error) {
          logger.warn('Chat service initialization failed; chat IPC handlers will report degraded errors', {
            error: error instanceof Error ? error.message : String(error),
          });
        }
      },
    },
    {
      name: 'Cross-session messaging',
      fn: () => {
        try {
          getCrossSessionMessagingService({
            getAllInstances: () => instanceManager.getAllInstances(),
            getInstance: (id) => instanceManager.getInstance(id),
            sendInput: (instanceId, message, attachments, options) =>
              instanceManager.sendInput(instanceId, message, attachments, options),
            getSettings: () => getSettingsManager().getAll(),
          });
        } catch (error) {
          logger.warn('Cross-session messaging service initialization failed; the feature will report degraded errors', {
            error: error instanceof Error ? error.message : String(error),
          });
        }
      },
    },
    {
      name: 'Session reader',
      fn: () => { initializeSessionTranscriptReader({
        getAllInstances: () => instanceManager.getAllInstances(),
        getInstance: (id) => instanceManager.getInstance(id),
        getSettings: () => getSettingsManager().getAll(),
        history: getHistoryManager(), getCompleteInstanceMessages,
        scratchDirectory: getScratchDirectory(), writeAudit: writeSessionReadAuditRow,
      }); },
    },
    {
      // Initialise the unified model catalog and kick off a background models.dev
      // sync.  The runtime helper awaits local/remote override source startup
      // before attaching those entries to the catalog, so cold-start launches
      // validate against configured override-only models instead of racing the
      // async source loaders. The catalog is still fail-soft: a source failure
      // leaves the static snapshot in place.
      name: 'Unified model catalog',
      fn: async () => {
        try {
          await initializeUnifiedModelCatalogRuntime({
            userDataPath: app.getPath('userData'),
          });
        } catch (error) {
          logger.warn('Unified model catalog initialization failed; catalog will use static fallback', {
            error: error instanceof Error ? error.message : String(error),
          });
        }
      },
    },
    {
      name: 'Auxiliary LLM service',
      fn: () => {
        try {
          const settings = getSettingsManager();
          const applyAuxiliaryConfig = () => {
            try {
              getAuxiliaryLlmService().configure({
                auxiliaryLlmEnabled: settings.get('auxiliaryLlmEnabled'),
                auxiliaryLlmRoutingMode: settings.get('auxiliaryLlmRoutingMode'),
                auxiliaryLlmAllowRemoteWorkerModels: settings.get('auxiliaryLlmAllowRemoteWorkerModels'),
                auxiliaryLlmUseLocalhostOllama: settings.get('auxiliaryLlmUseLocalhostOllama'),
                auxiliaryLlmDailySpendCapUsd: settings.get('auxiliaryLlmDailySpendCapUsd'),
                auxiliaryLlmEndpointsJson: settings.get('auxiliaryLlmEndpointsJson'),
                auxiliaryLlmSlotsJson: settings.get('auxiliaryLlmSlotsJson'),
                auxiliaryLlmQuickModel: settings.get('auxiliaryLlmQuickModel'),
                auxiliaryLlmQualityModel: settings.get('auxiliaryLlmQualityModel'),
              });
            } catch (err) {
              logger.warn('Failed to apply auxiliary LLM config', {
                error: err instanceof Error ? err.message : String(err),
              });
            }
          };
          applyAuxiliaryConfig();
          settings.on('setting-changed', applyAuxiliaryConfig);
        } catch (error) {
          logger.warn('Auxiliary LLM service initialization failed; helper calls will use primary LLM', {
            error: error instanceof Error ? error.message : String(error),
          });
        }
      },
    },
    createLocalAiGuardInitializationStep(),
    {
      name: 'Quota pacing',
      fn: () => {
        try {
          const settings = getSettingsManager();
          const applyQuotaPacingConfig = () => {
            getProviderQuotaService().configurePacing({
              enabled: settings.get('quotaPacingWarningEnabled'),
              utilizationThresholdPercent: settings.get('quotaPacingUtilizationThresholdPercent'),
              latestElapsedPercent: settings.get('quotaPacingLatestElapsedPercent'),
            });
          };
          applyQuotaPacingConfig();
          settings.on('setting-changed', applyQuotaPacingConfig);
        } catch (error) {
          logger.warn('Quota pacing initialization failed; default pacing thresholds remain active', {
            error: error instanceof Error ? error.message : String(error),
          });
        }
      },
    },
    {
      name: 'Operator event relay',
      fn: () => {
        try {
          // eslint-disable-next-line @typescript-eslint/no-require-imports
          const { getOperatorEventRelay } = require('../operator') as typeof import('../operator');
          getOperatorEventRelay().start();
        } catch (error) {
          logger.warn('Operator event relay initialization failed; run events will refresh on manual reload only', {
            error: error instanceof Error ? error.message : String(error),
          });
        }
      },
    },
    createLiveTestLinearStandInStep(),
    {
      name: 'IPC handlers',
      critical: true,
      fn: () => {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { IpcMainHandler } = require('../ipc/ipc-main-handler') as typeof import('../ipc/ipc-main-handler');
        const ipcHandler = new IpcMainHandler(instanceManager, windowManager);
        ipcHandler.registerHandlers();
      },
    },
    { name: 'Runtime diagnostics', fn: () => installRuntimeDiagnostics(instanceManager) },
    {
      name: 'Main process watchdog',
      fn: () => {
        const lagMonitor = getEventLoopLagMonitor();
        lagMonitor.start();
        const watchdog = initializeMainProcessWatchdog({
          userDataPath: app.getPath('userData'),
          appVersion: app.getVersion(),
          metricsProvider: {
            getEventLoopLagP95Ms: () => lagMonitor.snapshot().p95Ms,
            getEventLoopLagMaxMs: () => lagMonitor.snapshot().maxMs,
            getProviderBusEmitted: () => instanceManager.getProviderEventBusMetrics().emitted,
            getProviderBusDroppedStatus: () => instanceManager.getProviderEventBusMetrics().droppedStatus,
            getContextWorkerInFlight: () => { try { return getContextWorkerClient().getMetrics().inFlight; } catch { return 0; } },
            getContextWorkerDegraded: () => { try { return getContextWorkerClient().getMetrics().degraded; } catch { return false; } },
            getIndexWorkerInFlight: () => { try { return getCodemem().indexWorkerGateway.getMetrics().inFlight; } catch { return 0; } },
            getIndexWorkerDegraded: () => { try { return getCodemem().indexWorkerGateway.getMetrics().degraded; } catch { return false; } },
            getActiveInstanceCount: () => instanceManager.getAllInstances().filter((i) => i.status !== 'terminated').length,
          },
        });
        watchdog.start();
      },
    },
    {
      name: 'File watch revival',
      fn: () => {
        getFileWatchRevival().start();
        registerCleanup(() => getFileWatchRevival().stop());
      },
    },
    { name: 'Leftover process sweeper', fn: () => startLeftoverProcessSweeper(instanceManager) },
    { name: 'Pause feature', fn: () => initializePauseFeatureRuntime() },
    {
      name: 'Worker mode autostart',
      fn: async () => {
        await reconcileStaleWorkerServiceFlag();
        maybeStartWorkerModeOnLaunch();
        bindWorkerModeRoleLifecycle();
        bindWorkerModeLoginItem();
        // Not awaited: it can take a few PowerShell round trips on Windows and
        // the sign-in worker runs independently of this window anyway.
        void ensureSignInWorkerOnLaunch();
      },
    },
    { name: 'Hook approvals', fn: () => getHookManager().loadApprovals() },
    {
      name: 'Remote observer',
      fn: () => getRemoteObserverServer().initialize({ instanceManager }),
    },
    {
      name: 'Event forwarding',
      critical: true,
      fn: () => setupInstanceEventForwarding({
        instanceManager,
        windowManager,
        isStatelessExecProvider: context.isStatelessExecProvider,
        getNodeLatencyForInstance: context.getNodeLatencyForInstance,
      }),
    },
    { name: 'Input-required alerts', fn: () => { registerCleanup(registerInputRequiredNotifier({ instanceManager, windowManager })); } },
    {
      name: 'Background task publisher',
      fn: () => initializeInstanceAsyncWorkPublisher(instanceManager),
    },
    createContinuationRuntimeInitializationStep(instanceManager),
    createSessionWatcherAttentionInitializationStep(windowManager),
    { name: 'Verification invokers', fn: () => registerDefaultMultiVerifyInvoker(instanceManager) },
    // Before Automations: a missed review it catches up needs the emails collected for it.
    createMailWatchInitializationStep(instanceManager, windowManager),
    { name: 'Automations', fn: () => initializeAutomations(instanceManager) },
    { name: 'Review invokers', fn: () => registerDefaultReviewInvoker(instanceManager) },
    { name: 'Debate invokers', fn: () => registerDefaultDebateInvoker(instanceManager) },
    { name: 'Workflow invokers', fn: () => registerDefaultWorkflowInvoker(instanceManager) },
    ...createLateRuntimeInitializationSteps(context),
    createGovernedProposalInitializationStep(),
  ];
}
