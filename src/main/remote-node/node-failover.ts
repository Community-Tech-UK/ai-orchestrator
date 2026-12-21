/**
 * Node Failover Handler
 *
 * Manages instance cleanup when a worker node disconnects. Uses a grace
 * period to allow brief reconnections before marking instances as failed.
 */

import { getLogger } from '../logging/logger';
import { getWorkerNodeRegistry } from './worker-node-registry';
import type { InstanceManager } from '../instance/instance-manager';
import type { InstanceStatus } from '../../shared/types/instance.types';

const logger = getLogger('NodeFailover');

// Grace period before instances are announced as (recoverable) lost. This fires
// BEFORE the health monitor thresholds (DEGRADED_THRESHOLD 60s,
// DISCONNECT_THRESHOLD 90s in worker-node-health.ts) — see that file for the
// full timeline.
export const FAILOVER_GRACE_MS = 30_000;

/**
 * How long a node's instances are held as RECOVERABLE ('degraded') after a
 * disconnect before they are finally given up as 'failed'.
 *
 * A disconnected node's work is usually still running locally — a saturated link
 * or a suspended socket does not stop the CLIs on the node. Failing instances on
 * the old 30s schedule threw away healthy work (the 2026-07-03 incident). We now
 * keep them recoverable for a long window so a node that comes back within it is
 * reconciled (its instances restored) instead of declared dead. Only after this
 * hard timeout, when the node really is gone, do we mark them failed.
 */
export const FAILOVER_HARD_FAIL_MS = 10 * 60_000;

/**
 * What a person reads in the session when its computer goes away, comes back or is given up on. Without these the
 * session just changed state with no words, and a killed or unplugged worker looked like a session that broke on its own.
 */
const NODE_LOST_NOTICE = 'The computer this session runs on has lost its connection. If it comes back, the session carries on.';
const NODE_LOST_AFTER_STOP_NOTICE = 'The computer this session runs on has lost its connection, and the session had already stopped. Restart the session to carry on.';
const NODE_BACK_NOTICE = 'The computer this session runs on is back, so the session carries on.';
const NODE_GAVE_UP_NOTICE = 'The computer this session runs on did not come back within 10 minutes, so the session has stopped. Restart the session to carry on.';

function tellSession(instanceManager: InstanceManager, instanceId: string, content: string, nodeId: string): void {
  try {
    instanceManager.emitSystemMessage(instanceId, content, { source: 'worker-node-connection', nodeId });
  } catch (error) {
    // The notice is a courtesy: a failed history or renderer observer must not stop the failover itself.
    logger.warn('Node failover: could not write the session notice', {
      nodeId,
      instanceId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

function isTerminalFailoverStatus(status: string): boolean {
  return status === 'failed' || status === 'terminated';
}

/**
 * A sleeping session has no process on the node: its transcript is saved on the coordinator and the next message
 * wakes it. Losing the node loses nothing of it, so failover never touches one (LT-1392). Checked again whenever a
 * timer or a reconnect acts, because a session that was still going to sleep when the node dropped (`hibernating`,
 * then `degraded`) finishes sleeping while the timers are running.
 */
function isAsleep(status: string): boolean {
  return status === 'hibernated';
}

/**
 * How long the same failed-instance recovery offer is suppressed for a node.
 * A flapping node fires `node:connected` on every reconnect; without this the
 * identical "recovery available" set is re-broadcast on every flap cycle.
 */
export const RECOVERY_OFFER_DEBOUNCE_MS = 30_000;

interface RecoveryOfferRecord {
  key: string;
  at: number;
}

// Module-level dedupe state: last recovery offer signature + time per node.
const recentRecoveryOffers = new Map<string, RecoveryOfferRecord>();

/** Test hook: clear the late-reconnect recovery-offer debounce state. */
export function _resetRecoveryOfferDebounceForTesting(): void {
  recentRecoveryOffers.clear();
}

/**
 * Handles failover for all instances running on a disconnected worker node.
 *
 * Phase 1 (immediate): mark all affected instances 'degraded' (recoverable).
 * Phase 2 (grace, 30s): if still gone, announce a RECOVERABLE loss
 *   ('instance:remote-lost' with `recoverable: true`) but keep instances
 *   'degraded' — their work is likely still running on the node.
 * Phase 3 (hard timeout, 10min): if the node never came back, give up — mark
 *   instances 'failed' and emit a non-recoverable 'instance:remote-lost'.
 *
 * If the node reconnects at any point before the hard timeout, the timers are
 * cancelled and the instances are reconciled (original statuses restored); the
 * worker keeps streaming their live state over the re-established connection.
 */
export function handleNodeFailover(nodeId: string, instanceManager: InstanceManager): void {
  const registry = getWorkerNodeRegistry();

  // Sleeping sessions are left out (see isAsleep). Degrading one and failing it after the hard timeout turned a
  // session that was meant to wake on a message into one that cannot.
  const affected: { id: string; originalStatus: InstanceStatus }[] = instanceManager
    .getInstancesByNode(nodeId)
    .filter((inst) => !isTerminalFailoverStatus(inst.status) && !isAsleep(inst.status))
    .map((inst) => ({
      id: inst.id,
      originalStatus: inst.status,
    }));

  if (affected.length === 0) {
    logger.info('Node failover: no instances affected', { nodeId });
    return;
  }

  logger.info('Node failover: marking instances degraded (recoverable)', {
    nodeId,
    count: affected.length,
  });

  // Phase 1: immediately degrade all affected instances
  for (const { id, originalStatus } of affected) {
    instanceManager.updateInstanceStatus(id, 'degraded', {
      reason: 'worker-node-disconnected',
      nodeId,
    });
    tellSession(instanceManager, id, originalStatus === 'error' ? NODE_LOST_AFTER_STOP_NOTICE : NODE_LOST_NOTICE, nodeId);
  }

  let settled = false;
  let graceTimer: ReturnType<typeof setTimeout> | null = null;
  let hardTimer: ReturnType<typeof setTimeout> | null = null;

  const cleanup = (): void => {
    if (graceTimer !== null) {
      clearTimeout(graceTimer);
      graceTimer = null;
    }
    if (hardTimer !== null) {
      clearTimeout(hardTimer);
      hardTimer = null;
    }
    registry.off('node:connected', onReconnect);
  };

  // Register the reconnect handler BEFORE starting the timers to avoid a race
  // where the node reconnects between timer creation and listener registration.
  function onReconnect(node: { id: string }): void {
    if (node.id !== nodeId) return;
    if (settled) return;
    settled = true;
    cleanup();

    logger.info('Node failover: node reconnected — reconciling instances', {
      nodeId,
      count: affected.length,
    });

    // Reconcile: restore original statuses for instances still alive. The worker
    // still owns these instances and resumes streaming their state over the new
    // connection, so this is an effective re-attach rather than a fresh spawn.
    for (const { id, originalStatus } of affected) {
      const inst = instanceManager.getInstance(id);
      // One that finished going to sleep while the node was away stays asleep: restoring `hibernating` is illegal.
      if (inst && !isTerminalFailoverStatus(inst.status) && !isAsleep(inst.status)) {
        try {
          instanceManager.updateInstanceStatus(id, originalStatus, {
            reason: 'worker-node-reconnected',
            nodeId,
          });
          if (originalStatus !== 'error') tellSession(instanceManager, id, NODE_BACK_NOTICE, nodeId);
        } catch (error) {
          // EventEmitter propagates listener exceptions into registerNode(). A
          // single stale or invalid instance transition must not reject the
          // worker's registration and strand every other remote instance.
          logger.warn('Node failover: instance reconciliation failed', {
            nodeId,
            instanceId: id,
            originalStatus,
            currentStatus: inst.status,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    }
  }

  registry.on('node:connected', onReconnect);

  // Phase 2 (grace): announce a recoverable loss but keep instances degraded.
  graceTimer = setTimeout(() => {
    graceTimer = null;
    if (settled) return;

    const node = registry.getNode(nodeId);
    if (node?.status === 'connected') {
      // Reconnected without emitting node:connected during the window (race);
      // onReconnect will not have fired, so reconcile inline and settle.
      logger.info('Node failover: node reconnected before grace timer (race)', { nodeId });
      return;
    }

    logger.info('Node failover: grace expired — instances retained as recoverable', {
      nodeId,
      count: affected.length,
      hardFailInMs: FAILOVER_HARD_FAIL_MS,
    });

    for (const { id } of affected) {
      const inst = instanceManager.getInstance(id);
      if (inst && !isTerminalFailoverStatus(inst.status) && !isAsleep(inst.status)) {
        // Instances stay 'degraded'; this is an informational, recoverable loss.
        instanceManager.emit('instance:remote-lost', { instanceId: id, nodeId, recoverable: true });
      }
    }
  }, FAILOVER_GRACE_MS);

  // Phase 3 (hard timeout): the node never returned — give up.
  hardTimer = setTimeout(() => {
    hardTimer = null;
    if (settled) return;
    settled = true;
    cleanup();

    const node = registry.getNode(nodeId);
    if (node?.status === 'connected') {
      logger.info('Node failover: node reconnected before hard timeout (race)', { nodeId });
      return;
    }

    logger.warn('Node failover: hard timeout expired — marking instances failed', {
      nodeId,
      count: affected.length,
    });

    for (const { id } of affected) {
      const inst = instanceManager.getInstance(id);
      if (inst && !isTerminalFailoverStatus(inst.status) && !isAsleep(inst.status)) {
        instanceManager.updateInstanceStatus(id, 'failed', {
          reason: 'worker-node-hard-timeout',
          nodeId,
        });
        instanceManager.emit('instance:remote-lost', { instanceId: id, nodeId, recoverable: false });
        tellSession(instanceManager, id, NODE_GAVE_UP_NOTICE, nodeId);
      }
    }
  }, FAILOVER_HARD_FAIL_MS);
}

/**
 * The node's worker process restarted (an update, a crash, a reboot), so none
 * of the sessions the coordinator placed there are running any more. Without
 * this they read `idle` and the next message fails on the node.
 *
 * Idle sessions are put to sleep: their state is saved and the next message
 * wakes them, which spawns them on the node again and resumes the provider
 * session. No stop is sent for the old remote session: the new worker never had
 * it, and a reply lost to a second disconnect used to fail the session (LT-1392).
 * The worker self-updater relies on this to restart over idle sessions.
 *
 * A `ready` session (awake, no message yet) is idle too: the worker lets it
 * through, so it is settled to `idle` first, which hibernation requires.
 * A session that was mid-turn lost that turn; it is left as it is and logged.
 */
export function handleWorkerRestart(nodeId: string, instanceManager: InstanceManager): void {
  for (const inst of instanceManager.getInstancesByNode(nodeId)) {
    if (inst.status === 'idle' || inst.status === 'ready') {
      logger.info('Worker restarted: putting idle session to sleep', { nodeId, instanceId: inst.id });
      const warn = (error: unknown): void => logger.warn('Worker restarted: could not put idle session to sleep', {
        nodeId,
        instanceId: inst.id,
        error: error instanceof Error ? error.message : String(error),
      });
      try {
        if (inst.status === 'ready') instanceManager.updateInstanceStatus(inst.id, 'idle', { reason: 'worker-restarted', nodeId });
      } catch (error) {
        warn(error); // A listener of registration: never throw into it.
        continue;
      }
      instanceManager.hibernateInstance(inst.id, { workerRestarted: true }).catch(warn);
    } else if (!isTerminalFailoverStatus(inst.status) && !isAsleep(inst.status) && inst.status !== 'hibernating') {
      logger.warn('Worker restarted: session was not idle and has lost its running work', {
        nodeId,
        instanceId: inst.id,
        status: inst.status,
      });
    }
  }
}

/**
 * Handle late reconnection of a worker node (after the grace period has expired).
 *
 * When a node reboots, the grace period (30s) expires long before the machine
 * comes back. This handler runs on `node:connected` and checks for any instances
 * that were left in 'failed' state due to that node's earlier disconnection.
 * It emits 'instance:remote-recovery-available' so the UI can offer the user
 * a restart/resume action.
 *
 * Call this from the global `node:connected` listener in index.ts.
 */
export function handleLateNodeReconnect(
  nodeId: string,
  instanceManager: InstanceManager,
  now: () => number = Date.now,
): void {

  const failedOnNode = instanceManager
    .getInstancesByNode(nodeId)
    .filter((inst) => inst.status === 'failed');

  if (failedOnNode.length === 0) {
    // Nothing to recover — forget any prior offer so a future failure is not
    // wrongly suppressed by a stale signature.
    recentRecoveryOffers.delete(nodeId);
    return;
  }

  // Debounce: suppress an identical recovery offer re-fired by a flapping node
  // within the debounce window. A changed failed-instance set always re-offers.
  const signature = failedOnNode
    .map((inst) => inst.id)
    .sort()
    .join(',');
  const nowMs = now();
  const previous = recentRecoveryOffers.get(nodeId);
  if (
    previous &&
    previous.key === signature &&
    nowMs - previous.at < RECOVERY_OFFER_DEBOUNCE_MS
  ) {
    logger.debug('Late node reconnect: duplicate recovery offer suppressed (flap debounce)', {
      nodeId,
      count: failedOnNode.length,
    });
    return;
  }
  recentRecoveryOffers.set(nodeId, { key: signature, at: nowMs });

  logger.info('Late node reconnect: found failed instances, signalling recovery available', {
    nodeId,
    count: failedOnNode.length,
    instanceIds: failedOnNode.map((i) => i.id),
  });

  for (const inst of failedOnNode) {
    // Failed is terminal in the lifecycle state machine. Late reconnect should
    // announce recovery availability without rejecting the node registration.
    try {
      instanceManager.emit('instance:remote-recovery-available', {
        instanceId: inst.id,
        nodeId,
      });
    } catch (error) {
      logger.warn('Late node reconnect: recovery event listener failed', {
        nodeId,
        instanceId: inst.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}
