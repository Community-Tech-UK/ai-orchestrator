/**
 * Backs the read-only `list_remote_nodes` tool: each paired computer's routing and status fields as its worker
 * advertised them, plus what decides whether the Plan Queue can put a job there.
 */
import type { PlanQueueJobsToolInfo, QueueJobComputer } from '../../shared/types/plan-queue-computers.types';
import type { RemoteNodeRosterEntry, WorkerNodeCapabilities, WorkerNodeSignIn } from '../../shared/types/worker-node.types';
import type { ListRemoteNodesResult, RemoteNodeToolInfo } from '../mcp/orchestrator-tools';
import { nodeSignInState } from '../remote-node/node-eligibility';
import { QUEUE_JOBS_PROTOCOL } from '../remote-node/queue-job-rpc-schemas';
import { WorkerSignInsSchema } from '../remote-node/worker-account-capability-schemas';

const isConnected = (node: RemoteNodeRosterEntry): boolean => node.connected ?? node.status === 'connected';

/**
 * The saved choices and project checks come from `queueComputers`, which throws when its files can't be read. The
 * computers are still listed then, with the reason: nothing is guessed about what is switched on.
 */
export function listRemoteNodesForTool(
  nodes: readonly RemoteNodeRosterEntry[],
  queueComputers: () => readonly QueueJobComputer[],
): ListRemoteNodesResult {
  let queueJobs = new Map<string, QueueJobComputer>();
  let planQueueJobsError: string | undefined;
  try {
    queueJobs = new Map(queueComputers().map(computer => [computer.nodeId, computer]));
  } catch (error) {
    planQueueJobsError = error instanceof Error ? error.message : String(error);
  }
  return {
    connectedCount: nodes.filter(isConnected).length,
    totalCount: nodes.length,
    nodes: nodes.map((node) => {
      const computer = queueJobs.get(node.id);
      return computer
        ? { ...toolInfo(node), planQueueJobs: planQueueJobs(computer, isConnected(node) ? node.capabilities : undefined) }
        : toolInfo(node);
    }),
    ...(planQueueJobsError === undefined ? {} : { planQueueJobsError }),
  };
}

/** `reported` is the connected computer's own report; an away computer has only what was saved here. */
function planQueueJobs(computer: QueueJobComputer, reported: WorkerNodeCapabilities | undefined): PlanQueueJobsToolInfo {
  // Capabilities reach the registry unparsed (node.register checks a copy, then keeps the original): accept only the
  // exact values, read the sign-ins through the same schema, which drops a malformed list, and copy only named fields.
  const signIns = reported ? WorkerSignInsSchema.parse(reported.signIns) : undefined;
  return {
    label: computer.label,
    takesJobs: computer.takesJobs,
    paused: computer.paused,
    jobsAtOnce: computer.jobsAtOnce,
    ...(reported?.queueJobs === QUEUE_JOBS_PROTOCOL ? { queueJobs: QUEUE_JOBS_PROTOCOL } : {}),
    ...(reported && signIns ? { signIns: signIns.map(({ provider, profileId }) => ({
      provider, profileId,
      // As placement reads it, so an account on its one-year token shows as signed in. The computer sent this list, so
      // the answer is never `unreported`.
      state: nodeSignInState({ ...reported, signIns }, provider, profileId) as WorkerNodeSignIn['state'],
    })) } : {}),
    ...(reported?.claudeToken === 1 ? { claudeToken: 1 as const } : {}),
    projectChecks: Object.entries(computer.projects).map(([project, check]) => ({
      project, ok: check.ok, checkedAt: check.checkedAt, summary: check.summary,
      ...(check.revision ? { revision: check.revision } : {}),
      ...(check.failure ? { failure: check.failure } : {}),
    })),
  };
}

function toolInfo(node: RemoteNodeRosterEntry): RemoteNodeToolInfo {
  const capabilities = node.capabilities;
  const workerAgent = node.workerAgent ?? capabilities.workerAgent;
  const hasExtensionRelay = node.hasExtensionRelay ?? capabilities.hasExtensionRelay;
  const extensionRelay = node.extensionRelay ?? capabilities.extensionRelay;
  return {
    id: node.id,
    name: node.name,
    status: node.status,
    connected: isConnected(node),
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
}
