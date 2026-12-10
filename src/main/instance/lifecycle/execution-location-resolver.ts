import type { InstanceCreateConfig } from '../../../shared/types/instance.types';
import { decodeLocalModelSelector } from '../../../shared/utils/local-model-selector';
import type { ExecutionLocation, WorkerNodeInfo } from '../../../shared/types/worker-node.types';
import { isPooledProvider } from '../../../shared/types/provider-account.types';
import { normalizeOpenCodeAdditionalDirectories } from '../../../shared/utils/opencode-additional-directories';
import type { WorkerNodeRegistry } from '../../remote-node/worker-node-registry';
import { requestSignInRepair } from '../../providers/account-pool/provider-sign-in-repair-hook';
import { getLogger } from '../../logging/logger';
import { ForcedWorkerUnavailableError } from './forced-worker-unavailable-error';

const logger = getLogger('InstanceLifecycle');

/**
 * The session is going to a computer where the account it named isn't signed in (or its sign-in has ended): ask the
 * repair loop to sign it in there, so the next try finds it ready, instead of leaving the failure as the only outcome.
 * Never waits and never throws; the worker's own spawn-time sign-in check still decides this session.
 */
export function askForSignInRepair(
  config: Pick<InstanceCreateConfig, 'provider' | 'sessionId' | 'historyThreadId'>,
  profileId: string | undefined,
  node: Pick<WorkerNodeInfo, 'id' | 'name' | 'capabilities'> | undefined,
): void {
  const tool = config.provider;
  if (!node || !profileId || (tool !== 'claude' && tool !== 'codex')) return;
  const decision = requestSignInRepair({
    tool,
    profileId,
    node,
    startedBy: { kind: 'session', id: config.sessionId ?? config.historyThreadId ?? 'new-session' },
  });
  if (decision === 'started') logger.info('Asked for a sign-in repair', { tool, nodeId: node.id });
}

/** A degraded node is still reachable; anything else cannot take work. */
function isForcedWorkerUsable(status: string | undefined): boolean {
  return status === 'connected' || status === 'degraded';
}

/** The one message every forced-worker refusal uses; no status means the node is not in the roster. */
function forcedWorkerUnavailableMessage(nodeId: string, status: string | undefined): string {
  return `Forced worker node "${nodeId}" is unavailable (${status ?? 'not found'})`;
}

/** The refusal for a forced worker that cannot take work, or null when it can. */
export function forcedWorkerError(nodeId: string, status: string | undefined): string | null {
  return isForcedWorkerUsable(status) ? null : forcedWorkerUnavailableMessage(nodeId, status);
}

/**
 * Determine where an instance should execute based on its creation config.
 * Returns local by default. Remote is selected only for an explicit forced node
 * or when placement preferences match an available worker.
 */
export function resolveExecutionLocation(config: InstanceCreateConfig, registryOverride?: Pick<WorkerNodeRegistry, 'getNode' | 'selectNode'>): ExecutionLocation {
  const directories = normalizeOpenCodeAdditionalDirectories(config.additionalDirectories,
    config.modelRuntimeTarget?.kind === 'local-model' ? 'local-model' : config.provider);
  if (directories?.length && config.nodePlacement?.requiresOpenCodeMajor === 1) throw new Error('Additional directories require OpenCode 2; version 1 placement conflicts with this request.');
  if (directories?.length && config.nodePlacement?.requiresCli && config.nodePlacement.requiresCli !== 'opencode') throw new Error('Additional directories require OpenCode; the requested worker CLI conflicts with this request.');
  const nodePlacement = config.nodePlacement && directories?.length
    ? { ...config.nodePlacement, requiresCli: 'opencode' as const, requiresOpenCodeMajor: 2 as const }
    : config.nodePlacement;
  const runtimeTarget = config.modelRuntimeTarget;
  if (runtimeTarget?.kind === 'local-model') {
    const decodedSelector = decodeLocalModelSelector(runtimeTarget.selectorId);
    if (
      decodedSelector.source !== runtimeTarget.source ||
      decodedSelector.endpointProvider !== runtimeTarget.endpointProvider ||
      decodedSelector.endpointId !== runtimeTarget.endpointId ||
      decodedSelector.modelId !== runtimeTarget.modelId
    ) {
      throw new Error('Local model runtime target does not match its selector');
    }
    const nodeId = runtimeTarget.nodeId?.trim();
    if (runtimeTarget.source === 'worker-node' && !nodeId) {
      throw new Error('Worker local-model runtime targets require a nodeId');
    }
    if (runtimeTarget.source === 'worker-node' && decodedSelector.nodeId !== nodeId) {
      throw new Error('Local model runtime target does not match its selector');
    }
    if (runtimeTarget.source === 'this-device' && runtimeTarget.nodeId !== undefined) {
      throw new Error('this-device local-model runtime targets cannot include nodeId');
    }
    if (nodeId) {
      logger.info('Resolved execution location', {
        type: 'remote',
        reason: 'localModelRuntimeTarget',
        nodeId,
      });
      return { type: 'remote', nodeId };
    }

    logger.info('Resolved execution location', {
      type: 'local',
      reason: 'localModelRuntimeTarget',
      source: runtimeTarget.source,
    });
    return { type: 'local' };
  }

  if (config.forceNodeId) {
    let registry: Pick<WorkerNodeRegistry, 'getNode' | 'selectNode'>;
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      registry = registryOverride ?? require('../../remote-node').getWorkerNodeRegistry();
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      throw new ForcedWorkerUnavailableError(`Forced worker node "${config.forceNodeId}" is unavailable: ${detail}`);
    }
    const node = registry.getNode(config.forceNodeId);
    if (directories?.length && node?.capabilities.openCodeMajor !== 2) throw new Error('Additional directories require a worker with OpenCode 2.');
    if (node && isForcedWorkerUsable(node.status)) {
      askForSignInRepair(config, config.accountProfileId, node);
      logger.info('Resolved execution location', {
        type: 'remote',
        reason: 'forceNodeId',
        nodeId: config.forceNodeId,
        nodeStatus: node.status,
      });
      return { type: 'remote', nodeId: config.forceNodeId };
    }
    throw new ForcedWorkerUnavailableError(forcedWorkerUnavailableMessage(config.forceNodeId, node?.status));
  }

  if (nodePlacement) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const registry = registryOverride ?? require('../../remote-node').getWorkerNodeRegistry();
      // An explicitly chosen Claude/Codex account prefers a node that has that
      // profile. Never the other way round: placement does not change the account.
      const node = registry.selectNode(
        config.accountProfileId && isPooledProvider(config.provider)
          ? { ...nodePlacement, prefersAccountProfile: { provider: config.provider, profileId: config.accountProfileId } }
          : nodePlacement,
      );
      if (node) {
        askForSignInRepair(config, config.accountProfileId, node);
        logger.info('Resolved execution location', {
          type: 'remote',
          reason: 'nodePlacement',
          nodeId: node.id,
        });
        return { type: 'remote', nodeId: node.id };
      }
    } catch {
      // Remote node module not available — fall through to local.
    }
  }

  logger.info('Resolved execution location', {
    type: 'local',
    forceNodeId: config.forceNodeId ?? null,
    hasNodePlacement: Boolean(config.nodePlacement),
  });
  return { type: 'local' };
}
