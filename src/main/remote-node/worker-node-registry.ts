import { EventEmitter } from 'events';
import { QueueProcessorSamples, type QueueProcessorSample } from './queue-processor-samples';
import { isDeepStrictEqual } from 'node:util';
import { getLogger } from '../logging/logger';
import type {
  WorkerNodeInfo,
  WorkerNodeCapabilities,
  NodePlacementPrefs,
  NodePlatform,
} from '../../shared/types/worker-node.types';
import type { ComputerChoice } from '../../shared/types/settings.types';
import { isUsableSignIn, nodeHasAccountReady, nodeHasFolder, nodeSignInState } from './node-eligibility';
import { dropRetiredProviderFromList, isRetiredGeminiProviderId } from '../../shared/utils/retired-gemini-provider';

const logger = getLogger('WorkerNodeRegistry');

/**
 * What each place in the Computers page's order is worth: more than memory, spare slots, latency and an idle processor
 * together (at most 85), so the order decides between healthy computers. A caller's own preferences can still outweigh it.
 */
const ORDER_STEP = 90;
/** Most an idle computer gains over a fully busy one. */
const IDLE_WEIGHT = 20;

/** An older worker still reports the removed Gemini CLI. It is accepted and left out, so nothing lists or picks it. */
function withoutRetiredClis(capabilities: WorkerNodeCapabilities): WorkerNodeCapabilities {
  if (!capabilities.supportedClis?.some(isRetiredGeminiProviderId)) return capabilities;
  return { ...capabilities, supportedClis: dropRetiredProviderFromList(capabilities.supportedClis) };
}

export class WorkerNodeRegistry extends EventEmitter {
  private nodes = new Map<string, WorkerNodeInfo>();
  private readonly processorSamples = new QueueProcessorSamples();
  private choices: ComputerChoice[] = [];
  private reservedNodeIds = new Set<string>();

  private static instance: WorkerNodeRegistry | null = null;

  static getInstance(): WorkerNodeRegistry {
    if (!this.instance) {
      this.instance = new WorkerNodeRegistry();
    }
    return this.instance;
  }

  static _resetForTesting(): void {
    (this.instance as unknown) = undefined;
  }

  private constructor() {
    super();
  }

  // ---------------------------------------------------------------------------
  // Registration
  // ---------------------------------------------------------------------------

  registerNode(info: WorkerNodeInfo): void {
    this.processorSamples.forget(info.id);
    this.nodes.set(info.id, { ...info, capabilities: withoutRetiredClis(info.capabilities) });
    logger.info('Node registered', {
      node: info.name,
      nodeId: info.id,
      platform: info.capabilities.platform,
      address: info.address,
    });
    this.emit('node:connected', this.nodes.get(info.id)!);
  }

  deregisterNode(nodeId: string): void {
    const node = this.nodes.get(nodeId);
    if (!node) return;
    this.nodes.delete(nodeId);
    this.processorSamples.forget(nodeId);
    logger.info('Node deregistered', { node: node.name, nodeId });
    this.emit('node:disconnected', node);
  }

  /**
   * The node re-registered from a new worker process, which holds none of the
   * sessions the old one ran. Emitted after its `node:connected`.
   */
  noteWorkerRestarted(nodeId: string): void {
    this.processorSamples.forget(nodeId);
    const node = this.nodes.get(nodeId);
    logger.info('Worker process restarted', { node: node?.name, nodeId });
    this.emit('node:worker-restarted', nodeId);
  }

  getNode(nodeId: string): WorkerNodeInfo | undefined {
    return this.nodes.get(nodeId);
  }

  getAllNodes(): WorkerNodeInfo[] {
    return [...this.nodes.values()];
  }

  getHealthyNodes(): WorkerNodeInfo[] {
    return [...this.nodes.values()].filter(n => n.status === 'connected');
  }

  // ---------------------------------------------------------------------------
  // Updates
  // ---------------------------------------------------------------------------

  updateNodeMetrics(nodeId: string, partial: Partial<WorkerNodeInfo>): void {
    const node = this.nodes.get(nodeId);
    if (!node) return;
    const safePartial = { ...partial };
    delete safePartial.id;
    const updated = { ...node, ...safePartial, id: nodeId };
    if (updated.status !== 'connected') this.invalidateQueueProcessorSample(nodeId);
    this.nodes.set(nodeId, updated);
    this.emit('node:updated', updated);
  }

  invalidateQueueProcessorSample(nodeId: string): void {
    this.processorSamples.invalidate(nodeId);
  }

  getQueueProcessorSample(nodeId: string): QueueProcessorSample | undefined {
    return this.processorSamples.read(nodeId, Date.now());
  }

  updateHeartbeat(nodeId: string, capabilities: WorkerNodeCapabilities): void {
    const node = this.nodes.get(nodeId);
    if (!node) return;
    const localModelsChanged = !isDeepStrictEqual(
      node.capabilities.localModelEndpoints,
      capabilities.localModelEndpoints,
    );
    const lastHeartbeat = Date.now();
    const paused = this.choices.some(choice => choice.id === nodeId && choice.paused);
    this.processorSamples.record(nodeId, capabilities, lastHeartbeat, paused);
    const updated: WorkerNodeInfo = {
      ...node,
      capabilities: { ...withoutRetiredClis(capabilities) },
      lastHeartbeat,
      status: node.status !== 'connected' ? 'connected' : node.status,
    };
    this.nodes.set(nodeId, updated);
    this.emit('node:updated', updated);
    if (localModelsChanged) {
      this.emit('node:local-models-changed', updated);
    }
  }

  // ---------------------------------------------------------------------------
  // Selection
  // ---------------------------------------------------------------------------

  /**
   * The Computers page's order, pauses and agent-session switches. Pause also clears queue readings.
   * A session sent to a computer by name or by capability, or resuming where it ran, still goes.
   */
  setComputerChoices(choices: readonly ComputerChoice[]): void {
    this.choices = choices.map(choice => ({ ...choice }));
    for (const choice of choices) {
      if (choice.paused) this.invalidateQueueProcessorSample(choice.id);
    }
  }

  /** The Computers page's choices, for the Browser Gateway's own choice of computer. */
  getComputerChoices(): readonly ComputerChoice[] {
    return this.choices;
  }

  /**
   * Computers kept for one person's sessions (a phone-app member). Harness never chooses them for anyone else's work:
   * not `selectNode`, not the Browser Gateway's choice of browser computer. A session that names the computer, such as
   * the member's own, still goes.
   */
  setReservedNodeIds(nodeIds: readonly string[]): void {
    this.reservedNodeIds = new Set(nodeIds);
  }

  /** Connected computers Harness may choose for work of its own: every healthy one except those kept for a member. */
  getSharedNodes(): WorkerNodeInfo[] {
    return this.getHealthyNodes().filter(node => !this.reservedNodeIds.has(node.id));
  }

  selectNode(prefs: NodePlacementPrefs): WorkerNodeInfo | null {
    const candidates = this.getSharedNodes();
    if (candidates.length === 0) return null;

    let bestNode: WorkerNodeInfo | null = null;
    let bestScore = -Infinity;

    for (const node of candidates) {
      const score = this.scoreNode(node, prefs);
      if (score > bestScore) {
        bestScore = score;
        bestNode = node;
      }
    }

    // Return null if no candidate reached a positive score
    if (bestScore <= 0) return null;

    logger.info('Node selected', { node: bestNode?.name, nodeId: bestNode?.id, score: bestScore });
    return bestNode;
  }

  private scoreNode(node: WorkerNodeInfo, prefs: NodePlacementPrefs): number {
    const caps = node.capabilities;

    // --- Hard filters ---
    if (node.activeInstances >= caps.maxConcurrentInstances) return -Infinity;
    if (prefs.limitToNodeIds && !prefs.limitToNodeIds.includes(node.id)) return -Infinity;
    // Browser intent requires actual automation wiring. A Chrome-only node can
    // report readiness/setup state, but spawned agents will not receive browser
    // tools unless the node advertises hasBrowserMcp.
    if (prefs.requiresBrowser && !caps.hasBrowserMcp) return -Infinity;
    if (prefs.requiresAndroid && !isAndroidAutomationReady(caps)) return -Infinity;
    if (
      prefs.requiresAndroid &&
      prefs.androidDeviceKind === 'physical' &&
      !hasPhysicalAndroidDevice(caps)
    ) {
      return -Infinity;
    }
    if (prefs.requiresIos && !isIosAutomationReady(caps)) return -Infinity;
    if (prefs.requiresGpu && !caps.gpuName) return -Infinity;
    if (prefs.requiresCli && !caps.supportedClis.includes(prefs.requiresCli)) return -Infinity;
    if (prefs.requiresOpenCodeMajor && caps.openCodeMajor !== prefs.requiresOpenCodeMajor) return -Infinity;
    if (
      prefs.requiresWorkingDirectory &&
      !caps.workingDirectories.includes(prefs.requiresWorkingDirectory)
    ) {
      return -Infinity;
    }

    if (prefs.requiresFolderUnder && !nodeHasFolder(caps, prefs.requiresFolderUnder)) return -Infinity;
    if (prefs.requiresSignIn && !isUsableSignIn(nodeSignInState(caps, prefs.requiresSignIn.provider, prefs.requiresSignIn.profileId))) {
      return -Infinity;
    }

    const choice = this.choices.find(entry => entry.id === node.id);
    if (choice?.paused || choice?.sessions === false) return -Infinity;

    // --- Base capability match ---
    let score = 100;

    // Earlier in the Computers page's order. Unlisted computers come after every listed one.
    const rank = this.choices.findIndex(entry => entry.id === node.id);
    if (rank >= 0) score += ORDER_STEP * (this.choices.length - rank);

    // Idle processor (+0..20), when the worker reports it.
    if (caps.busyCores !== undefined && caps.cpuCores > 0) {
      score += (1 - Math.min(1, caps.busyCores / caps.cpuCores)) * IDLE_WEIGHT;
    }

    // Platform preference (+20)
    if (prefs.preferPlatform && caps.platform === prefs.preferPlatform) {
      score += 20;
    }

    // Copilot account binding (+40). Deliberately a PREFERENCE, not a hard
    // filter: placement may prefer a node already signed in to the resolved
    // account, but it must never change the account to suit a node (spec §13).
    // A forced node that lacks the binding parks the session on the worker's
    // own fail-closed check instead of quietly running under another seat.
    if (
      prefs.prefersCopilotAccountProfileId
      && caps.copilotAccountProfileIds?.includes(prefs.prefersCopilotAccountProfileId)
    ) {
      score += 40;
    }
    const accountPref = prefs.prefersAccountProfile;
    if (accountPref && nodeHasAccountReady(caps, accountPref.provider, accountPref.profileId)) {
      score += 40;
    }

    // Available memory ratio (+30)
    if (caps.totalMemoryMB > 0) {
      score += (caps.availableMemoryMB / caps.totalMemoryMB) * 30;
    }

    // Spare capacity ratio (+25)
    if (caps.maxConcurrentInstances > 0) {
      score += (1 - node.activeInstances / caps.maxConcurrentInstances) * 25;
    }

    // Latency bonus (+0..10, or +5 if unknown)
    if (node.latencyMs !== undefined) {
      score += Math.max(0, 10 - node.latencyMs / 10);
    } else {
      score += 5;
    }

    // Preferred node ID boost (+50)
    if (prefs.preferNodeId && node.id === prefs.preferNodeId) {
      score += 50;
    }

    if (prefs.requiresAndroid && caps.androidAutomation?.emulatorRunning) {
      score += 8;
    }

    return score;
  }
}

export function getWorkerNodeRegistry(): WorkerNodeRegistry {
  return WorkerNodeRegistry.getInstance();
}

// ---------------------------------------------------------------------------
// Node-target resolution (for `spawn_child { node }`)
// ---------------------------------------------------------------------------

const NODE_PLATFORM_ALIASES: Record<string, NodePlatform> = {
  windows: 'win32', win: 'win32', win32: 'win32', pc: 'win32',
  mac: 'darwin', macos: 'darwin', osx: 'darwin', darwin: 'darwin',
  linux: 'linux',
};

/**
 * Resolve a non-exact `node` value (a capability tag) to a connected worker.
 * Supports gpu / browser / browser-mcp / docker, platform aliases
 * (windows/mac/linux), and CLI names (claude/codex/antigravity/copilot/cursor).
 * `browser` prefers an automation-ready node but accepts Chrome-installed;
 * `browser-mcp` requires automation to be wired. Prefers the node with the most
 * spare instance capacity. Pure — operates only on the supplied list.
 */
export function matchNodeByCapabilityTag(
  tag: string,
  nodes: WorkerNodeInfo[],
): WorkerNodeInfo | undefined {
  if (nodes.length === 0) return undefined;
  const t = tag.trim().toLowerCase();
  // Prefer the node with the most spare instance slots.
  const ranked = [...nodes].sort(
    (a, b) =>
      (b.capabilities.maxConcurrentInstances - b.activeInstances) -
      (a.capabilities.maxConcurrentInstances - a.activeInstances),
  );
  if (t === 'gpu') return ranked.find((n) => !!n.capabilities.gpuName);
  if (t === 'browser') {
    // Prefer a browser-automation-ready node; fall back to Chrome-installed.
    return ranked.find((n) => n.capabilities.hasBrowserMcp)
      ?? ranked.find((n) => n.capabilities.hasBrowserRuntime);
  }
  if (t === 'browser-mcp') return ranked.find((n) => n.capabilities.hasBrowserMcp);
  if (t === 'android') return ranked.find((n) => isAndroidAutomationReady(n.capabilities));
  if (t === 'android-physical') {
    return ranked.find((n) => n.capabilities.hasAndroidMcp && hasPhysicalAndroidDevice(n.capabilities));
  }
  if (t === 'docker') return ranked.find((n) => n.capabilities.hasDocker);
  const platform = NODE_PLATFORM_ALIASES[t];
  if (platform) return ranked.find((n) => n.capabilities.platform === platform);
  return ranked.find((n) => n.capabilities.supportedClis.some((c) => c.toLowerCase() === t));
}

function normalizeNodeLookup(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/['\u2018\u2019]s\b/g, '')
    .replace(/[^a-z0-9]+/g, '');
}

function hasPhysicalAndroidDevice(caps: WorkerNodeCapabilities): boolean {
  return caps.androidAutomation?.connectedDevices.some((device) =>
    (device.kind === 'usb' || device.kind === 'wifi') && device.state === 'device'
  ) ?? false;
}

export function isAndroidAutomationReady(caps: WorkerNodeCapabilities): boolean {
  if (!caps.hasAndroidMcp) {
    return false;
  }
  const summary = caps.androidAutomation;
  if (!summary) {
    return true;
  }
  return (
    summary.connectedDevices.some((device) => device.state === 'device') ||
    summary.emulatorRunning ||
    summary.avds.length > 0 ||
    Boolean(summary.defaultAvd)
  );
}

/** Routing for `requiresIos`: only the worker's own readiness verdict counts, so an older worker never matches. */
export function isIosAutomationReady(caps: WorkerNodeCapabilities): boolean {
  return caps.iosAutomation?.ready === true;
}

/**
 * Resolve a requested `node` (id, name, or capability tag) against the list of
 * currently-connected workers. Returns the resolved node id, or an actionable
 * error message listing what is available. Pure — does not touch the registry
 * singleton, so it is trivially testable.
 *
 * Resolution order: exact id → exact name (case-insensitive) → normalized
 * id/name (e.g. "Noah's laptop" → "noahlaptop") → capability tag.
 */
export function resolveWorkerNodeTarget(
  requested: string,
  connected: WorkerNodeInfo[],
): { nodeId: string } | { error: string } {
  const want = requested.trim();
  // 1. Exact match on node id or name (case-insensitive).
  const exact = connected.find((n) => {
    if (n.id === want) return true;
    return typeof n.name === 'string' && n.name.toLowerCase() === want.toLowerCase();
  });
  if (exact) return { nodeId: exact.id };

  const normalizedWant = normalizeNodeLookup(want);
  const normalized = connected.find((n) =>
    normalizeNodeLookup(n.id) === normalizedWant ||
    (typeof n.name === 'string' && normalizeNodeLookup(n.name) === normalizedWant)
  );
  if (normalized) return { nodeId: normalized.id };

  // 3. Capability-tag fallback.
  const byCapability = matchNodeByCapabilityTag(want, connected);
  if (byCapability) return { nodeId: byCapability.id };
  // 3. No match — clear, actionable error.
  const available = connected.map((n) => n.name || n.id);
  return {
    error: available.length > 0
      ? `No connected worker node matching "${requested}". Available workers: ${available.join(', ')}. You can also target a capability: gpu, browser, android, android-physical, docker, or a platform (windows/mac/linux).`
      : `Cannot run child on "${requested}": no worker nodes are currently connected.`,
  };
}
