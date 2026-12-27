import { randomUUID } from 'node:crypto';
import { isVisibleOutputMessage } from '../../shared/types/tool-outcome';
import { getSettingsManager } from '../core/config/settings-manager';
import {
  assertNodeSatisfiesPlacement,
  assertRunOnNodeUsesWorkerBrowserSurface,
  buildRunOnNodePlacement,
  effectiveSpawnDepth,
  assertNodeExecArgvPolicy,
  resolveRunOnNodeProvider,
} from './run-on-node-support';
import { initializeOrchestratorToolsRpcServer } from '../mcp/orchestrator-tools-rpc-server';
import { abortableSleep } from '../util/abort-signals';
import { buildReadNodeOutputResult } from '../mcp/orchestrator-tools';
import { defaultOperatorDbPath } from '../operator/operator-database';
import {
  getWorkerNodeConnectionServer,
  getRemoteNodeRosterService,
  getWorkerNodeRegistry,
} from '../remote-node';
import { COORDINATOR_TO_NODE } from '../remote-node/worker-node-rpc';
import { placedOnNodeRecorder, setRemoteAutomationResultRecorder } from '../remote-node/rpc-automation-result';
import {
  ConfigUpdateParamsSchema,
  NodeExecParamsSchema,
  NodeExecResultSchema,
} from '../remote-node/rpc-schemas';
import { resolveWorkerNodeTarget } from '../remote-node/worker-node-registry';
import { sendServiceRpc } from '../remote-node/service-rpc-client';
import { resetWorkerNodeConnection, resolveConnectedWorkerNode } from '../remote-node/worker-node-connection-control';
import { installTestBrowserExtension, restoreTestBrowserExtension } from '../remote-node/extension-test-install-service';
import { probeTestBrowserUnsharedTab } from '../remote-node/test-browser-probe-service';
import { issueAgentPairingCommand } from '../remote-node/agent-pairing-command';
import { createRemoteNodeFileTransferImplementations } from '../remote-node/remote-node-file-transfer-mcp-service';
import { evaluateSpawn } from '../orchestration/subagent-spawn-guard';
import { getPermissionRegistry } from '../orchestration/permission-registry';
import {
  getAutomationRunner,
  getAutomationScheduler,
  getAutomationStore,
} from '../automations';
import {
  createAutomationWithScheduling,
  handlePastOneTimeAutomation,
} from '../automations/automation-create-service';
import { getAutomationEvents } from '../automations/automation-events';
import { createAutomationToolImplementations } from '../automations/automation-tool-impl';
import { getDocReviewService } from '../doc-review/doc-review-service';
import { getPlanQueueCoordinator } from '../plan-queue/plan-queue-coordinator';
import { createPlanQueueToolOperations } from '../plan-queue/plan-queue-tool-operations';
import { DocReviewDeliveryCoordinator } from '../doc-review/doc-review-delivery-coordinator';
import { getLoopCoordinator } from '../orchestration/loop-coordinator';
import { getPauseCoordinator } from '../pause/pause-coordinator';
import type { Instance } from '../../shared/types/instance.types';
import type { WorkerNodeInfo } from '../../shared/types/worker-node.types';
import type { InstanceManager } from '../instance/instance-manager';
import type { WindowManager } from '../window-manager';
import { getLogger } from '../logging/logger';
import { LINEAR_RUN_REMOTE_REFUSAL, mayHoldLinearTicketText } from '../../shared/utils/linear-run-session';
import { broadcastSettingsChanged } from '../ipc/handlers/settings-broadcast';
import type { AppInitializationStep } from './initialization-steps';
import { resolveOrchestratorToolsEvidenceContext } from './orchestrator-tools-evidence-context';
import { createDefaultLocalAiPublicOperations } from '../local-ai-guard/default-local-ai-public-operations';
import { createDefaultLoopCliOperations } from '../orchestration/default-loop-cli-operations';
import { createSessionCliOperations } from '../instance/session-cli-operations';
import { createDefaultCopilotAccountCliOperations } from '../mcp/copilot-account-cli-operations';
import { getCrossSessionMessagingService } from '../instance/cross-session-messaging';
import { flushChatTranscriptSource } from '../chats/chat-transcript-bridge';
import { createDefaultHostProcessRuntime, listHostProcesses, stopLeftoverProcesses } from '../process/host-process-inspector';
import { createInstanceManagerHostProcessHooks } from '../process/host-process-instance-hooks';
import { startAccountTrial } from './account-trial-wiring';
import { notifyProviderAccountsChanged } from '../providers/account-pool/provider-account-store';
import { notifyCopilotAccountsChanged } from '../providers/copilot/copilot-account-store';
import { getCliMcpConfigService } from '../mcp/mcp-multi-provider-singletons';
import { GraphConnectorService } from '../graph/graph-connector-service';
import { IPC_CHANNELS } from '../../shared/types/ipc.types';
import { accountProfilesInUse } from '../providers/account-pool/provider-account-list-rules';
import { isResumingAfterDeferredPermission } from '../instance/lifecycle/deferred-permission-resume-registry';
import { runAutomaticStartup } from '../work-admission/automatic-startup';
import { endStartingHelper } from '../work-admission/helper-startup';
import { reserveHelperAdmission } from '../work-admission/helper-admission';
import { waitForRunOnNodeReadiness } from './run-on-node-readiness';
import { createSendNodeInput } from './send-node-input';
import { createProjectSessionStarter } from './start-project-session';
import { configureAutomationInvocationMcp } from '../automations/automation-invocation-mcp';
import { approvedToolsOf } from '../mcp/livetest-child-tool-approval';
const logger = getLogger('AppInitialization');
const isRemoteSpawn = (instance: Instance): boolean => typeof instance.metadata?.['spawnDepth'] === 'number';
const nodeControl = () => ({ server: getWorkerNodeConnectionServer(), registry: getWorkerNodeRegistry() });
// Worker Copilot diagnosis can spend 3s on identity, 5s on version, and 30s
// on its auth probe, plus process-termination grace between stages.
const PROVIDER_DIAGNOSTIC_RPC_TIMEOUT_MS = 45_000;
const RPC_INACTIVE_STATUSES = new Set<Instance['status']>([
  'terminated', 'failed', 'respawning', 'waking', 'hibernating', 'hibernated',
  'interrupting', 'interrupt-escalating', 'cancelling',
]);
function safeMutationApprovalLabel(value: unknown): string {
  return [...String(value ?? '')]
    .map((character) => character.charCodeAt(0) <= 31 || character.charCodeAt(0) === 127 ? ' ' : character)
    .join('')
    .trim()
    .slice(0, 200);
}

/**
 * Creates the "Orchestrator-tools RPC server" initialization step.
 *
 * Parent-side RPC servers backing the orchestrator-tools / codemem
 * MCP forwarders that the `aio-mcp` SEA dispatcher spawns. Must be
 * started before any child instance does — the MCP config builders
 * bail out (and log a warning) if the socket path is missing.
 */
export function createOrchestratorToolsStep(
  instanceManager: InstanceManager,
  windowManager: WindowManager,
): AppInitializationStep {
  return {
    name: 'Orchestrator-tools RPC server',
    fn: async () => {
      // Statuses where the instance is still actively working a turn. Used to
      // derive `done` for read_node_output. Mirrors the mobile gateway's
      // WORKING_STATUSES.
      const WORKING_STATUSES = new Set<string>([
        'initializing',
        'busy',
        'processing',
        'thinking_deeply',
        'interrupting',
        'interrupt-escalating',
        'cancelling',
        'respawning',
        'waking',
      ]);
      const MAX_MESSAGE_CONTENT = 4000;
      // Implementations backing create/list/delete/update/postpone automation
      // MCP tools. Extracted to ../automations/automation-tool-impl.ts so the
      // logic is integration-tested against a real in-memory store; here we wire
      // the real singletons + caller-instance working-directory resolution.
      // A scheduled job's session on a worker reports through that worker (LT-1237): only for an instance placed there.
      setRemoteAutomationResultRecorder(placedOnNodeRecorder(
        id => instanceManager.getInstance(id)?.executionLocation,
        (id, result) => getAutomationRunner().recordResult(id, result),
      ));
      const automationTools = createAutomationToolImplementations({
        store: getAutomationStore(),
        scheduler: getAutomationScheduler(),
        runner: getAutomationRunner(),
        events: getAutomationEvents(),
        createWithScheduling: createAutomationWithScheduling,
        handlePastOneTime: handlePastOneTimeAutomation,
        resolveCaller: id => instanceManager.getInstance(id),
        resolveWorkingDirectory: (callerInstanceId) =>
          callerInstanceId
            ? instanceManager.getInstance(callerInstanceId)?.workingDirectory
            : undefined,
      });
      const testExtensionDeps = () => ({
        nodeControl: nodeControl(),
        sendRpc: sendServiceRpc,
        resolveWorkspace: (instanceId: string) => instanceManager.getInstance(instanceId)?.workingDirectory,
        isBrowserComputer: (nodeId: string) => getRemoteNodeRosterService().get(nodeId)?.browserComputer === true,
      });
      const fileTransferTools = createRemoteNodeFileTransferImplementations({
        resolveLocalWorkspace: (callerInstanceId) =>
          callerInstanceId
            ? instanceManager.getInstance(callerInstanceId)?.workingDirectory
            : undefined,
      });
      // Persisted review decisions are delivered through lifecycle policy, not a
      // bare sendInput side effect. A later idle/resume event drains queued work.
      const docReviewService = getDocReviewService();
      docReviewService.setDeliveryCoordinator(new DocReviewDeliveryCoordinator({
        instanceManager,
        pauseCoordinator: getPauseCoordinator(),
        loopCoordinator: getLoopCoordinator(),
        resumeOnSubmit: () => getSettingsManager().get('docReviewResumeOnSubmit') !== false,
        recordRecoveredAttempt: (reviewId, attempt) => {
          docReviewService.appendDeliveryAttempt(reviewId, attempt);
        },
      }));
      void docReviewService.recoverUndelivered().catch((error) => {
        logger.warn('Failed to recover queued doc-review deliveries', {
          error: error instanceof Error ? error.message : String(error),
        });
      });
      const hostProcessRuntime = createDefaultHostProcessRuntime(createInstanceManagerHostProcessHooks(instanceManager));
      // `account_trial`: reserve accounts and start chats on them.
      // An unreadable lease file must not take every other orchestrator tool down with it.
      const accountTrial = await startAccountTrial(instanceManager).catch((error: unknown) => {
        logger.error('account_trial is unavailable', error instanceof Error ? error : new Error(String(error)));
        return null;
      });
      await initializeOrchestratorToolsRpcServer({
        accountTrial,
        operatorDbPath: defaultOperatorDbPath(),
        isKnownLocalInstance: (instanceId) => {
          const instance = instanceManager.getInstance(instanceId);
          // A call a person just approved is replayed by the restarted process while the instance is still `respawning`.
          const resumingApprovedCall = instance?.status === 'respawning' && isResumingAfterDeferredPermission(instanceId);
          return Boolean(instance && instance.executionLocation.type === 'local' &&
            (resumingApprovedCall || !RPC_INACTIVE_STATUSES.has(instance.status)) &&
            instance.waitReason?.kind !== 'terminating' && !instance.abortController?.signal.aborted);
        },
        restrictedTools: (instanceId) => {
          const tools = approvedToolsOf(instanceManager.getInstance(instanceId)?.metadata);
          return tools.length > 0 ? tools : undefined;
        },
        getInstanceGeneration: (instanceId) => {
          const instance = instanceManager.getInstance(instanceId);
          return instance ? `${instance.restartEpoch}:${instance.adapterGeneration ?? 0}` : undefined;
        },
        canMintInstanceCapability: (instanceId) => instanceManager.hasRuntimeInstance(instanceId),
        localAiGuardOperations: createDefaultLocalAiPublicOperations(),
        copilotAccountOperations: createDefaultCopilotAccountCliOperations(),
        loopOperations: createDefaultLoopCliOperations(),
        sessionOperations: createSessionCliOperations(instanceManager),
        startProjectSession: createProjectSessionStarter(instanceManager),
        prepareEvidenceSource: flushChatTranscriptSource,
        resolveContextEvidence: (instanceId) =>
          resolveOrchestratorToolsEvidenceContext(instanceManager.getInstance(instanceId)),
        authorizeReleaseMutation: async ({ instanceId, method, payload }) => {
          const isAndroid = method === 'orchestrator_tools.execute_android_play_release';
          const appIdentity = isAndroid ? payload['packageName'] : payload['bundleId'];
          const releaseIdentity = isAndroid ? payload['versionCode'] : payload['buildNumber'];
          const destination = isAndroid
            ? (payload['track'] ?? payload['destinationTrack'])
            : payload['destination'];
          const decision = await getPermissionRegistry().requestPermission({
            id: `release_${randomUUID()}`,
            instanceId,
            action: 'store_release_mutation',
            description: `Allow ${isAndroid ? 'Google Play' : 'App Store Connect'} release for ${safeMutationApprovalLabel(appIdentity) || 'unknown app'} (${safeMutationApprovalLabel(releaseIdentity) || 'unknown version'}) to ${safeMutationApprovalLabel(destination) || 'unknown destination'}?`,
            toolName: method.slice('orchestrator_tools.'.length),
            details: {
              platform: isAndroid ? 'android' : 'ios',
              appIdentity: safeMutationApprovalLabel(appIdentity),
              releaseIdentity: safeMutationApprovalLabel(releaseIdentity),
              destination: safeMutationApprovalLabel(destination),
            },
            createdAt: Date.now(),
            timeoutMs: 5 * 60_000,
          });
          return decision.granted && decision.decidedBy === 'user';
        },
        // Backs the read-only `list_remote_nodes` MCP tool: expose only
        // operational routing/status fields already advertised by workers.
        listRemoteNodes: async () => {
          const nodes = getRemoteNodeRosterService().list();
          return {
            connectedCount: nodes.filter((node) => node.connected ?? node.status === 'connected').length,
            totalCount: nodes.length,
            nodes: nodes.map((node) => {
              const capabilities = node.capabilities;
              const workerAgent = node.workerAgent ?? capabilities.workerAgent;
              const hasExtensionRelay = node.hasExtensionRelay ?? capabilities.hasExtensionRelay;
              const extensionRelay = node.extensionRelay ?? capabilities.extensionRelay;
              return {
                id: node.id,
                name: node.name,
                status: node.status,
                connected: node.connected ?? node.status === 'connected',
                platform: node.platform ?? 'unknown',
                arch: node.arch ?? capabilities.arch ?? '',
                ...(node.address ? { address: node.address } : {}),
                supportedClis: [...(node.supportedClis ?? capabilities.supportedClis ?? [])],
                ...(capabilities.openCodeMajor ? { openCodeMajor: capabilities.openCodeMajor } : {}),
                ...(workerAgent ? { workerAgent } : {}),
                hasBrowserRuntime: node.hasBrowserRuntime ?? capabilities.hasBrowserRuntime,
                hasBrowserMcp: node.hasBrowserMcp ?? capabilities.hasBrowserMcp,
                browserComputer: node.browserComputer === true,
                ...(node.browserAutomation ?? capabilities.browserAutomation
                  ? { browserAutomation: node.browserAutomation ?? capabilities.browserAutomation }
                  : {}),
                ...(hasExtensionRelay !== undefined ? { hasExtensionRelay } : {}),
                ...(extensionRelay ? { extensionRelay } : {}),
                hasAndroidMcp: node.hasAndroidMcp ?? capabilities.hasAndroidMcp,
                ...(node.androidAutomation ?? capabilities.androidAutomation
                  ? { androidAutomation: node.androidAutomation ?? capabilities.androidAutomation }
                  : {}),
                ...(node.iosAutomation ?? capabilities.iosAutomation
                  ? { iosAutomation: node.iosAutomation ?? capabilities.iosAutomation }
                  : {}),
                ...(node.hostReadiness ?? capabilities.hostReadiness
                  ? { hostReadiness: node.hostReadiness ?? capabilities.hostReadiness }
                  : {}),
                ...(node.connectionNotice ?? capabilities.connectionNotice
                  ? { connectionNotice: node.connectionNotice ?? capabilities.connectionNotice }
                  : {}),
                hasDocker: node.hasDocker ?? capabilities.hasDocker,
                ...(node.gpuName ?? capabilities.gpuName ? { gpuName: node.gpuName ?? capabilities.gpuName } : {}),
                ...(node.gpuMemoryMB ?? capabilities.gpuMemoryMB
                  ? { gpuMemoryMB: node.gpuMemoryMB ?? capabilities.gpuMemoryMB }
                  : {}),
                activeInstances: node.activeInstances,
                maxConcurrentInstances: node.maxConcurrentInstances ?? capabilities.maxConcurrentInstances,
                workingDirectories: [...(node.workingDirectories ?? capabilities.workingDirectories ?? [])],
                ...(node.fileTransfer ?? capabilities.fileTransfer
                  ? { fileTransfer: node.fileTransfer ?? capabilities.fileTransfer }
                  : {}),
                ...(capabilities.hostHealth ? { hostHealth: capabilities.hostHealth } : {}),
                ...(node.connectedAt !== undefined ? { connectedAt: node.connectedAt } : {}),
                ...(node.lastHeartbeat !== undefined ? { lastHeartbeat: node.lastHeartbeat } : {}),
                ...(node.lastAuthenticatedAt !== undefined ? { lastAuthenticatedAt: node.lastAuthenticatedAt } : {}),
                ...(node.pairingLabel ? { pairingLabel: node.pairingLabel } : {}),
                ...(node.authMethod ? { authMethod: node.authMethod } : {}),
                ...(node.latencyMs !== undefined ? { latencyMs: node.latencyMs } : {}),
              };
            }),
          };
        },
        // Backs the `run_on_node` MCP tool: resolve the target worker node and
        // spawn an agent on it via the already-deployed `instance.spawn` RPC.
        // Mirrors the `/run-on` channel command (project-less default cwd).
        spawnRemoteInstance: async (args, meta) => runAutomaticStartup(async startup => {
          assertRunOnNodeUsesWorkerBrowserSurface(args);
          // Recursion-depth guard (claude2_todo #18): a remote-spawned agent
          // also receives the orchestrator MCP, so without a cap it could
          // call run_on_node again and fork-bomb across nodes. Block spawns
          // past the configured depth and beyond the global instance ceiling.
          const callerInstance = meta?.callerInstanceId
            ? instanceManager.getInstance(meta.callerInstanceId)
            : undefined;
          const guardSettings = getSettingsManager().getAll();
          const activeSpawnedChildren = instanceManager
            .getAllInstances()
            .filter(
              (i) =>
                i.status !== 'terminated' &&
                typeof i.metadata?.['spawnDepth'] === 'number',
            ).length;
          const spawnDecision = evaluateSpawn({
            parentDepth: effectiveSpawnDepth(callerInstance),
            activeChildCount: activeSpawnedChildren,
            limits: {
              maxDepth: guardSettings.maxSpawnDepth,
              maxConcurrentChildren: guardSettings.maxTotalInstances,
            },
          });
          if (!spawnDecision.allowed) {
            logger.info('run_on_node blocked by spawn guard', {
              callerInstanceId: meta?.callerInstanceId ?? null,
              childDepth: spawnDecision.childDepth,
              activeSpawnedChildren,
              maxSpawnDepth: guardSettings.maxSpawnDepth,
              maxTotalInstances: guardSettings.maxTotalInstances,
              reason: spawnDecision.reason,
            });
            throw new Error(`run_on_node blocked: ${spawnDecision.reason}`);
          }
          // A session on another computer keeps that computer's Linear tools, so one that works on a Linear ticket or may
          // hold ticket text never starts one (`linear-run-session.ts`). The child has no parent link, so takes no mark.
          if (mayHoldLinearTicketText(callerInstance?.metadata)) {
            throw new Error(`run_on_node blocked: ${LINEAR_RUN_REMOTE_REFUSAL}`);
          }

          const registry = getWorkerNodeRegistry();
          const allNodes = registry.getAllNodes();
          const connected = allNodes.filter(
            (n) => n.status === 'connected' || n.status === 'degraded',
          );
          const nodePlacement = buildRunOnNodePlacement(args);
          let node: WorkerNodeInfo;
          if (args.node) {
            const resolved = resolveWorkerNodeTarget(args.node, connected);
            if ('error' in resolved) {
              throw new Error(resolved.error);
            }
            const exactNode = connected.find((n) => n.id === resolved.nodeId);
            if (!exactNode) {
              throw new Error(`Worker node not found: ${args.node}`);
            }
            node = exactNode;
          } else if (connected.length === 1) {
            node = connected[0];
          } else if (nodePlacement) {
            const selectedNode = registry.selectNode(nodePlacement);
            if (!selectedNode) {
              throw new Error(
                'No connected worker node satisfies the requested remote testing capabilities.',
              );
            }
            node = selectedNode;
          } else if (connected.length === 0) {
            throw new Error('No worker nodes are connected');
          } else {
            throw new Error(
              `Multiple worker nodes connected (${connected
                .map((n) => n.name)
                .join(', ')}); specify one via "node"`,
            );
          }
          assertNodeSatisfiesPlacement(node, nodePlacement);
          const effectiveProvider = await resolveRunOnNodeProvider(
            node,
            args.provider,
            guardSettings.defaultCli,
            (provider) => sendServiceRpc(
              node.id,
              COORDINATOR_TO_NODE.PROVIDER_DIAGNOSE,
              { provider },
              PROVIDER_DIAGNOSTIC_RPC_TIMEOUT_MS,
            ),
          );
          const allowedDirs = node.capabilities?.workingDirectories ?? [];
          const workingDirectory = args.workingDirectory || allowedDirs[0];
          if (!workingDirectory) {
            throw new Error(
              `${node.name} has no working folders set, so it cannot start a session. `
              + 'Add one on that computer with aio-worker install-agent --workdir <folder>, or name a folder in the request.',
            );
          }
          // Count the session against the helper-agent limit from here: it has no parent, so concurrent calls would
          // otherwise each see an empty count until the session exists. Once created, its spawn depth counts it.
          const releaseHelperSlot = reserveHelperAdmission({ otherComputer: true });
          let instance: Awaited<ReturnType<typeof instanceManager.createInstance>>;
          try {
            instance = await instanceManager.createInstance({
              displayName: `run_on_node:${node.name}`,
              workingDirectory,
              initialPrompt: args.prompt,
              yoloMode: true,
              forceNodeId: node.id,
              provider: effectiveProvider,
              modelOverride: args.model,
              ...(nodePlacement ? { nodePlacement } : {}),
              // Record spawn lineage for the recursion guard so a child that
              // itself calls run_on_node is seen at the next depth.
              metadata: {
                spawnDepth: spawnDecision.childDepth,
                spendPurpose: 'remote-node',
                hideFromProjectRail: true,
                ...(meta?.callerInstanceId
                  ? { spawnParentInstanceId: meta.callerInstanceId }
                  : {}),
              },
            });
          } finally { releaseHelperSlot(); }
          startup.register(instance, () => endStartingHelper(meta?.callerInstanceId, () => instanceManager.terminateInstance(instance.id, false)));
          // Remote provider startup includes worker-local checks that the
          // coordinator cannot perform (for example Copilot account binding).
          // Return after the worker starts the initial input, rather than after
          // its entire first turn. Automatic startup retains ownership of the
          // pending initialization, including Pause teardown and later errors.
          // A failed start must still propagate before the caller learns an id.
          await waitForRunOnNodeReadiness(instanceManager, instance, startup).catch(async (error: unknown) => {
            await instanceManager.terminateInstance(instance.id, false).catch(() => undefined);
            throw error;
          });
          return {
            instanceId: instance.id,
            nodeId: node.id,
            nodeName: node.name,
            workingDirectory,
            status: instance.status,
          };
        }),
        // Backs the `terminate_node_instance` MCP tool: terminate one specific
        // run_on_node-spawned instance, or sweep all finished ones (optionally
        // scoped to a node). Only instances carrying the `spawnDepth` lineage
        // marker are eligible — MCP callers can never terminate the user's own
        // interactive sessions. Without this, idle one-shot agents accumulate
        // and permanently exhaust a node's maxConcurrentInstances capacity.
        terminateNodeInstances: async (args) => {
          const terminated: { instanceId: string }[] = [];
          const skipped: { instanceId: string; reason: string }[] = [];

          if (args.instanceId) {
            const instance = instanceManager.getInstance(args.instanceId);
            if (!instance) {
              throw new Error(`Instance not found: ${args.instanceId}`);
            }
            if (!isRemoteSpawn(instance)) {
              throw new Error(
                `Refusing to terminate ${args.instanceId}: only run_on_node-spawned instances can be terminated via MCP`,
              );
            }
            await instanceManager.terminateInstance(instance.id, true);
            terminated.push({ instanceId: instance.id });
            return { terminated, skipped };
          }

          // allIdle sweep — resolve the optional node filter first so a typo'd
          // node name errors instead of silently sweeping nothing.
          let nodeIdFilter: string | null = null;
          if (args.node) {
            const resolved = resolveWorkerNodeTarget(
              args.node,
              getWorkerNodeRegistry().getAllNodes(),
            );
            if ('error' in resolved) {
              throw new Error(resolved.error);
            }
            nodeIdFilter = resolved.nodeId;
          }
          const candidates = instanceManager.getAllInstances().filter(
            (instance) =>
              isRemoteSpawn(instance) &&
              instance.status !== 'terminated' &&
              (!nodeIdFilter ||
                (instance.executionLocation.type === 'remote' &&
                  instance.executionLocation.nodeId === nodeIdFilter)),
          );
          for (const instance of candidates) {
            if (WORKING_STATUSES.has(instance.status)) {
              skipped.push({
                instanceId: instance.id,
                reason: `still working (${instance.status})`,
              });
              continue;
            }
            try {
              await instanceManager.terminateInstance(instance.id, true);
              terminated.push({ instanceId: instance.id });
            } catch (error) {
              skipped.push({
                instanceId: instance.id,
                reason: error instanceof Error ? error.message : String(error),
              });
            }
          }
          logger.info('terminate_node_instance sweep completed', {
            node: args.node ?? null,
            terminated: terminated.length,
            skipped: skipped.length,
          });
          return { terminated, skipped };
        },
        // Backs the `send_node_input` MCP tool: a follow-up prompt to an instance the caller started with run_on_node.
        sendNodeInput: createSendNodeInput(instanceManager),
        // Backs the `read_node_output` MCP tool: serialize a remote-spawned
        // instance's output buffer + status so an external agent can read the
        // results back. Optionally polls until the turn completes.
        readInstanceOutput: async (args, abortSignal) => {
          const deadline = Date.now() + (args.waitMs ?? 0);
          let instance = instanceManager.getInstance(args.instanceId);
          if (!instance || !isRemoteSpawn(instance)) {
            return null;
          }
          // Poll until working ends, waitMs runs out, or the caller disconnects.
          while (WORKING_STATUSES.has(instance.status) && Date.now() < deadline && !abortSignal?.aborted) {
            await abortableSleep(Math.min(500, Math.max(0, deadline - Date.now())), abortSignal);
            instance = instanceManager.getInstance(args.instanceId);
            if (!instance || !isRemoteSpawn(instance)) {
              return null;
            }
          }
          // WS11.5: pure serialization (cursor semantics) lives beside the
          // tool types — see buildReadNodeOutputResult in orchestrator-tools.ts.
          return buildReadNodeOutputResult({
            instanceId: instance.id,
            status: instance.status,
            done: !WORKING_STATUSES.has(instance.status),
            // LT-196: the invisible tool-outcome record is miner-only and has no
            // place in an agent-facing node-output read.
            buffer: (instance.outputBuffer ?? []).filter(isVisibleOutputMessage),
            limit: args.limit,
            afterSeq: args.afterSeq,
            maxContentChars: MAX_MESSAGE_CONTENT,
          });
        },
        settingsManager: getSettingsManager(),
        accountProfilesInUse: (provider) => accountProfilesInUse(instanceManager.getAllInstances(), provider),
        copilotProfilesInUse: () => instanceManager.getAllInstances()
          .map((instance) => instance.copilotAccountProfileId)
          .filter((profileId): profileId is string => Boolean(profileId)),
        connectedGraphAccountEmails: () => GraphConnectorService.getInstance().connectedAccountEmails(),
        broadcastSettingsChange: (payload) => {
          broadcastSettingsChanged(windowManager, payload);
          // The settings command writes these without the store or service the Settings pages use, so tell what
          // listens to them: the account stores' listeners, the Copilot routing caches, and the Connectors page.
          if (payload.key === 'providerAccountProfiles' || payload.key === 'providerAccountPools') notifyProviderAccountsChanged();
          if (payload.key === 'copilotAccountProfiles' || payload.key === 'copilotAccountRoutingRules') notifyCopilotAccountsChanged();
          if (payload.key === 'graphAgentWritableAccountsJson' || payload.key === 'graphAlwaysAllowedChanges') {
            void getCliMcpConfigService().getMultiProviderState()
              .then((state) => windowManager.sendToRenderer(IPC_CHANNELS.MCP_MULTI_PROVIDER_STATE_CHANGED, state))
              .catch((error: unknown) => logger.warn('Could not refresh the Connectors page after a settings change', {
                error: error instanceof Error ? error.message : String(error),
              }));
          }
        },
        updateNodeConfig: async (args) => {
          const registry = getWorkerNodeRegistry();
          const server = getWorkerNodeConnectionServer();
          const connectedIds = new Set(server.getConnectedNodeIds());
          const connectedNodes = registry
            .getAllNodes()
            .filter((node) => connectedIds.has(node.id));
          const resolved = resolveWorkerNodeTarget(args.nodeId, connectedNodes);
          if ('error' in resolved) {
            throw new Error(resolved.error);
          }
          const node = registry.getNode(resolved.nodeId);
          if (!node || !server.isNodeConnected(node.id)) {
            throw new Error(`Node not connected: ${args.nodeId}`);
          }
          const params = ConfigUpdateParamsSchema.parse({
            ...(args.browserAutomation
              ? { browserAutomation: args.browserAutomation }
              : {}),
            ...(args.androidAutomation
              ? { androidAutomation: args.androidAutomation }
              : {}),
            ...(args.extensionRelay ? { extensionRelay: args.extensionRelay } : {}),
            ...(args.fileTransfer ? { fileTransfer: args.fileTransfer } : {}),
          });
          const result = await sendServiceRpc(
            node.id,
            COORDINATOR_TO_NODE.CONFIG_UPDATE,
            params,
            30_000,
          );
          return {
            nodeId: node.id,
            nodeName: node.name,
            updatedBlocks: Object.keys(params),
            result,
          };
        },
        execOnNode: async (args) => {
          const node = resolveConnectedWorkerNode(nodeControl(), args.node);
          assertNodeExecArgvPolicy(args.executable, args.args);
          const params = NodeExecParamsSchema.parse({
            executable: args.executable,
            args: args.args,
            ...(args.cwd === undefined ? {} : { cwd: args.cwd }),
            ...(args.scriptSha256 === undefined ? {} : { scriptSha256: args.scriptSha256 }),
            ...(args.timeoutMs === undefined ? {} : { timeoutMs: args.timeoutMs }),
          });
          const result = NodeExecResultSchema.parse(await sendServiceRpc(
            node.id,
            COORDINATOR_TO_NODE.NODE_EXEC,
            params,
            params.timeoutMs + 5_000,
          ));
          return { nodeId: node.id, nodeName: node.name, ...result };
        },
        resetNodeConnection: async (args) =>
          resetWorkerNodeConnection(nodeControl(), args.node, 'Agent reset_node_connection'),
        installTestBrowserExtension: async (args) => installTestBrowserExtension(testExtensionDeps(), args),
        restoreTestBrowserExtension: async (args) => restoreTestBrowserExtension(testExtensionDeps(), args),
        probeTestBrowserUnsharedTab: async (args) => probeTestBrowserUnsharedTab(testExtensionDeps(), args),
        issueRemoteNodePairing: async ({ instanceId, ...args }) => issueAgentPairingCommand({
          ...args,
          issuedBy: { instanceId, name: instanceManager.getInstance(instanceId)?.displayName ?? instanceId },
        }),
        // Host process tools run here, unsandboxed: a session's sandbox cannot exec `top`, a hardened one not `ps` either.
        listHostProcesses: (args) => listHostProcesses(hostProcessRuntime, args),
        stopLeftoverProcesses: (args) => stopLeftoverProcesses(hostProcessRuntime, args),
        // Automation MCP tools (create/list/delete/update/postpone) — logic
        // lives in ../automations/automation-tool-impl.ts (integration-tested).
        automationResult: (result, meta) => getAutomationRunner().recordResult(meta.callerInstanceId, result),
        beforeExternalMutation: id => getAutomationRunner().markDeliveryStartedForCaller(id),
        createAutomation: automationTools.createAutomation,
        listAutomations: automationTools.listAutomations,
        deleteAutomation: automationTools.deleteAutomation,
        updateAutomation: automationTools.updateAutomation,
        postponeAutomation: automationTools.postponeAutomation,
        // Doc-review MCP tools (request_doc_review / get_doc_review_result).
        requestDocReview: async ({ instanceId, artifactPath, title, sourcePath }) => {
          const workspacePath = instanceManager.getInstance(instanceId)?.workingDirectory;
          if (!workspacePath) {
            throw new Error('Calling instance has no working directory for the review artifact');
          }
          const requestingInstance = instanceManager.getInstance(instanceId);
          const session = await getDocReviewService().createSession({
            instanceId,
            historyThreadId: requestingInstance?.historyThreadId,
            sessionId: requestingInstance?.providerSessionId,
            workspacePath,
            artifactPath,
            title,
            sourcePath,
          });
          return { reviewId: session.id };
        },
        getDocReviewResult: (reviewId) => getDocReviewService().getSession(reviewId) ?? null,
        // Plan Queue MCP tools; the coordinator caller-checks every role tool.
        planQueueTools: createPlanQueueToolOperations(getPlanQueueCoordinator),
        sessionMessagingService: getCrossSessionMessagingService(),
        listNodeFiles: fileTransferTools.listNodeFiles,
        findNodeFiles: fileTransferTools.findNodeFiles,
        getNodeFileInfo: fileTransferTools.getNodeFileInfo,
        downloadFromNode: fileTransferTools.downloadFromNode,
        uploadToNode: fileTransferTools.uploadToNode,
        syncToNode: fileTransferTools.syncToNode,
        syncFromNode: fileTransferTools.syncFromNode,
        collectBrowserDownload: fileTransferTools.collectBrowserDownload,
        // Hide local and remote launch tools at the configured spawn-depth limit.
        resolveSpawnEligibility: (instanceId) => {
          const max = getSettingsManager().get('maxSpawnDepth') ?? 0;
          if (!max || max <= 0) return true; // unbounded → always eligible
          const inst = instanceManager.getInstance(instanceId);
          if (!inst) return true; // unknown instance → don't over-restrict
          return effectiveSpawnDepth(inst) + 1 <= max;
        },
      });
      configureAutomationInvocationMcp();
    },
  };
}
