import { isLinearRunSession } from '../../shared/utils/linear-run-session';
import { rankedQueueWorker } from './remote/queue-job-worker-choice';
import { accountPreferencesFor, mergePlanQueueAccountRules } from './plan-queue-account-rules';
import { resolveModelCandidate } from '../instance/lifecycle/model-selection-resolver';
import { pairedTestMachines } from './remote/queue-check-placement';
import { queueProjectRevision } from './remote/queue-project-revision';
import { attachPlanQueueSpendRecorder } from './plan-queue-spend';
/**
 * Boot wiring for the Plan Queue: build the coordinator's dependencies from
 * the app singletons, then run recovery (relaxation restore, reconciler,
 * item re-attach). Runs after the loop store opens, beside Campaigns.
 */

import { app } from 'electron';
import type { AppSettings } from '../../shared/types/settings.types';
import { DEFAULT_PLAN_QUEUE_ACCOUNT_RULES } from '@contracts/schemas/plan-queue';
import { getSettingsManager } from '../core/config/settings-manager';
import { getSessionContinuityManager } from '../session/session-continuity';
import { getHistoryManager } from '../history/history-manager';
import type { InstanceManager } from '../instance/instance-manager';
import { getLogger } from '../logging/logger';
import { getLoopStoreService } from '../orchestration/loop-store';
import { getWorktreeManager } from '../workspace/git/worktree-manager';
import { getOrchestratorToolsRpcSocketPath } from '../mcp/orchestrator-tools-rpc-server';
import { getPlanQueueCoordinator } from './plan-queue-coordinator';
import { initializeLivetestChildService } from './plan-queue-livetest-child';
import { isProviderExcludedFromAutomation } from '../providers/automation-provider-exclusions';
import { findThisRepository } from './plan-queue-default-gates';
import { findRestoredSessionId } from './plan-queue-parent';
import { PlanQueueRelaxation } from './plan-queue-relaxation';
import { PlanQueueStore } from './plan-queue-store';
import * as path from 'node:path';
import { getQueueJobComputers } from '../computers/queue-job-computers';
import { getProviderAccountRoutingService } from '../providers/account-pool/provider-account-routing-service';
import { queueJobAccounts } from './remote/plan-queue-remote-account';
import { remoteProjectChecker } from '../computers/queue-job-projects';
import { currentBranch } from './plan-queue-git';
import { readQueueChecksElsewhere, readUseThisMac } from '../computers/test-machine-file';
import { getWorkerNodeConnectionServer } from '../remote-node/worker-node-connection';
import { getWorkerNodeRegistry, resolveWorkerNodeTarget } from '../remote-node/worker-node-registry';
import { REMOTE_LINEAR_RUN_PROTOCOL } from '../cli/adapters/remote-linear-run';
import { getPlanQueueDataDir } from './plan-queue-data-dir';
import { RemoteQueueJobs } from './remote/queue-job-remote';
import { noteSessionThere } from './remote/queue-job-session';

const logger = getLogger('PlanQueueBootstrap');
let planQueueStore: PlanQueueStore | null = null;
let stopSpendRecorder: (() => void) | undefined;

export function getPlanQueueStoreIfInitialized(): PlanQueueStore | null {
  return planQueueStore;
}

/**
 * The tools RPC server starts in a later boot step. Recovery must not spawn
 * a verifier until that socket exists, and this wait must not block the boot
 * step that starts the server.
 */
export function waitForOrchestratorToolsListening(): Promise<void> {
  if (getOrchestratorToolsRpcSocketPath()) return Promise.resolve();
  logger.info('Plan queue recovery is waiting for the orchestrator-tools RPC server');
  return new Promise((resolve) => {
    const started = Date.now();
    const timer = setInterval(() => {
      if (!getOrchestratorToolsRpcSocketPath()) return;
      clearInterval(timer);
      logger.info('Plan queue recovery continuing; orchestrator-tools RPC is listening', {
        waitedMs: Date.now() - started,
      });
      resolve();
    }, 50);
    timer.unref?.();
  });
}

/** Runs looked through for Harness's own repository. */
const HARNESS_SOURCE_RUNS = 200;

/**
 * Harness's own source folder, so the Set aside agent can fix Harness bugs there: the app folder when Harness runs
 * from a checkout, otherwise a Plan Queue project folder holding Harness's repository.
 */
function findHarnessSource(store: PlanQueueStore): Promise<string | undefined> {
  return findThisRepository([...(app.isPackaged ? [] : [app.getAppPath()]), ...store.listRuns(HARNESS_SOURCE_RUNS).map(run => run.workspaceCwd)]);
}

export async function initializePlanQueue(instanceManager: InstanceManager): Promise<void> {
  const db = getLoopStoreService().getDb();
  if (!db) {
    logger.warn('Plan queue not started: the loop database is unavailable');
    return;
  }
  const settings = getSettingsManager();
  const coordinator = getPlanQueueCoordinator();
  const store = new PlanQueueStore(db);
  planQueueStore = store;
  const remoteJobs = new RemoteQueueJobs();
  const checkProject = remoteProjectChecker(remoteJobs, getQueueJobComputers(), currentBranch);
  coordinator.initialize({
    store: planQueueStore,
    instances: instanceManager,
    remote: {
      jobs: remoteJobs,
      computers: () => getQueueJobComputers(),
      nodes: {
        isConnected: nodeId => getWorkerNodeConnectionServer().isNodeConnected(nodeId),
        capabilities: nodeId => getWorkerNodeRegistry().getNode(nodeId)?.capabilities,
      },
      useThisMac: () => readUseThisMac(),
      testMachines: pairedTestMachines,
      queueChecksElsewhere: () => readQueueChecksElsewhere(),
      revision: queueProjectRevision,
      rankedWorker: run => rankedQueueWorker(run, settings.getAll().planQueueAccountRules ?? DEFAULT_PLAN_QUEUE_ACCOUNT_RULES),
      protectedOwner: run => {
        const id = coordinator.liveParentId(run);
        return !!id && isLinearRunSession(instanceManager.getInstance(id)?.metadata);
      },
      loadPair: () => getQueueJobComputers().getQueueLoadPair(),
      processor: id => getWorkerNodeConnectionServer().isNodeConnected(id) ? getWorkerNodeRegistry().getQueueProcessorSample(id) : undefined,
      sessions: id => getWorkerNodeRegistry().getNode(id)?.activeInstances ?? Infinity,
      wake: () => coordinator.requestPump(),
      checkProject: async (nodeId, repoRoot, baseBranch) => {
        getQueueJobComputers().recordProjectCheck(nodeId, remoteJobs.projectKey(repoRoot), await checkProject(nodeId, repoRoot, baseBranch));
      },
      readOnlyProfile: (route, run) => {
        const rules = mergePlanQueueAccountRules(settings.getAll().planQueueAccountRules ?? DEFAULT_PLAN_QUEUE_ACCOUNT_RULES, run.config.capabilityRepairAccountRules);
        const preferences = accountPreferencesFor(rules, 'claude');
        if (!run.config.relaxSettings && isProviderExcludedFromAutomation('claude')) return null;
        return getProviderAccountRoutingService().peekNewSessionProfileId({
          provider: 'claude', origin: route.accountRouteOrigin === 'verification' ? 'verification' : 'automation',
          model: resolveModelCandidate({ provider: 'claude', configModelOverride: route.modelOverride }).model ?? null,
          ...(route.allowedAccountProfileIds?.length ? { restrictTo: route.allowedAccountProfileIds } : {}),
          ...(preferences ? { avoid: preferences.avoid, useLast: preferences.last } : {}),
        });
      },
      jobAccounts: (item, run, jobFolder) => queueJobAccounts(item, run, {
        accountRules: () => settings.getAll().planQueueAccountRules ?? DEFAULT_PLAN_QUEUE_ACCOUNT_RULES,
        peekAccount: request => getProviderAccountRoutingService().peekNewSessionProfileId(request),
        isPoolActive: provider => getProviderAccountRoutingService().isPoolActive(provider),
        isProviderExcluded: isProviderExcludedFromAutomation,
      }, jobFolder),
      removalsFile: path.join(getPlanQueueDataDir(), 'queue-job-removals.json'),
    },
    postNote: (parentId, text) => instanceManager.emitSystemMessage(parentId, text, { source: 'plan-queue' }),
    questionsToParent: () => settings.get('planQueueQuestionsDestination') === 'parent-chat',
    worktreeCreator: getWorktreeManager(),
    relaxation: new PlanQueueRelaxation({
      get: (key) => settings.get(key as keyof AppSettings),
      set: (key, value) => settings.set(key as keyof AppSettings, value as AppSettings[keyof AppSettings]),
    }),
    accountRules: {
      onChanged: (listener) => {
        const onSettingChanged = (key: string): void => {
          if (key === 'planQueueAccountRules') listener(settings.getAll().planQueueAccountRules ?? DEFAULT_PLAN_QUEUE_ACCOUNT_RULES);
        };
        settings.on('setting-changed', onSettingChanged);
        return () => { settings.off('setting-changed', onSettingChanged); };
      },
      persistPreferences: (instanceId, preferences) => {
        getSessionContinuityManager().updateState(instanceId, { accountPreferences: preferences }).catch((error: unknown) => logger.warn('Could not save a session\'s account preferences', {
          instanceId, error: error instanceof Error ? error.message : String(error),
        }));
      },
    },
    whenOrchestratorToolsListening: waitForOrchestratorToolsListening,
    findRestoredSession: (instanceId) =>
      findRestoredSessionId(instanceId, getHistoryManager().getEntries(), instanceManager.getAllInstances()),
    harnessSource: () => findHarnessSource(store),
  });
  // Disposable hardened test sessions for live-test workers use the raw instance manager (the queue's own port forces
  // queue routing) and are removed with their owner, whether it is removed or only terminated.
  const livetestChildren = initializeLivetestChildService({
    instances: instanceManager, getRun: (id) => store.getRun(id), isProviderExcluded: isProviderExcludedFromAutomation,
    resolveWorker: (requested) => {
      const registry = getWorkerNodeRegistry();
      const connected = registry.getAllNodes().filter((node) => node.status === 'connected' || node.status === 'degraded');
      const resolved = resolveWorkerNodeTarget(requested, connected);
      if ('error' in resolved) return resolved;
      const node = connected.find((candidate) => candidate.id === resolved.nodeId);
      if (!node) return { error: `Worker node not found: ${requested}` };
      return {
        id: node.id, name: node.name, workingDirectory: node.capabilities?.workingDirectories?.[0],
        removesLinearTools: node.capabilities?.claudeLinearRun === REMOTE_LINEAR_RUN_PROTOCOL,
      };
    },
  });
  const removeChildrenOf = (instanceId: string): void => { void livetestChildren.removeOwnedBy(instanceId); };
  instanceManager.on('instance:removed', removeChildrenOf);
  instanceManager.on('instance:event', ({ instanceId, event }) => { if (event.kind === 'status_changed' && event.status === 'terminated') removeChildrenOf(instanceId); });
  instanceManager.on('instance:event', ({ instanceId, event }) => { if (event.kind === 'status_changed') noteSessionThere(coordinator, instanceId, instanceManager.getAdapter(instanceId)); });
  stopSpendRecorder?.();
  stopSpendRecorder = attachPlanQueueSpendRecorder({ store: planQueueStore, onRecorded: (runId) => { coordinator.announceRun(runId); } });
  // Do not await. The tools socket is started by a later boot step; awaiting
  // here would deadlock recovery behind that step (LT-700).
  void coordinator.recover().catch((error: unknown) => {
    logger.warn('Plan queue recovery failed', {
      error: error instanceof Error ? error.message : String(error),
    });
  });
}
