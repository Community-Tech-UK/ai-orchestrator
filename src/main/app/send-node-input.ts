import type { EventEmitter } from 'node:events';
import type { Instance } from '../../shared/types/instance.types';
import type { InstanceStateChangedEvent } from '../instance/instance-manager';
import type { SendNodeInputFn } from '../mcp/orchestrator-node-input-tools';
import { getLogger } from '../logging/logger';

const logger = getLogger('SendNodeInput');

/**
 * The states in which a run_on_node instance is waiting for its next prompt. A hibernated
 * instance has no running process; `InstanceManager.sendInput` wakes it before delivery (the
 * same wake-on-send an interactive message gets), so the ownership checks below still apply
 * and only the owner's own sleeping instance is woken.
 */
const ACCEPTING_STATUSES = new Set<Instance['status']>(['idle', 'ready', 'hibernated']);
const WORKING_STATUSES = new Set<Instance['status']>(['busy', 'processing', 'thinking_deeply']);

/** How long the call waits for the turn to start before reporting `started: false`. */
export const SEND_NODE_INPUT_START_WAIT_MS = 15_000;

export interface SendNodeInputManager extends Pick<EventEmitter, 'on' | 'off'> {
  getInstance(instanceId: string): Instance | undefined;
  /** Resolves when the whole turn ends, so it is never awaited to completion here. */
  sendInput(instanceId: string, message: string): Promise<void>;
}

/**
 * Backs the `send_node_input` MCP tool. Only an instance the caller itself started with
 * `run_on_node` can receive input: it must be remote, carry the `spawnDepth` lineage marker
 * and record the caller as `spawnParentInstanceId`. That excludes the user's interactive
 * sessions, other sessions' children and instances whose owner is gone or different.
 * A hibernated owned instance is woken by `sendInput` itself; a wake slower than the start
 * wait returns `started: false` while the send carries on, as a slow turn start does.
 */
export function createSendNodeInput(
  manager: SendNodeInputManager,
  startWaitMs: number = SEND_NODE_INPUT_START_WAIT_MS,
): SendNodeInputFn {
  // Instances with a send that has not finished starting; a second send would race the first.
  const dispatching = new Set<string>();

  return async ({ instanceId, message, callerInstanceId }) => {
    const instance = manager.getInstance(instanceId);
    if (!instance) {
      throw new Error(`Instance not found: ${instanceId}`);
    }
    const ownedByCaller = typeof instance.metadata?.['spawnDepth'] === 'number'
      && instance.executionLocation.type === 'remote'
      && instance.metadata['spawnParentInstanceId'] === callerInstanceId;
    if (!ownedByCaller) {
      throw new Error(
        `Refusing to send input to ${instanceId}: only instances this session started with run_on_node can receive input via MCP`,
      );
    }
    if (!ACCEPTING_STATUSES.has(instance.status)) {
      throw new Error(
        WORKING_STATUSES.has(instance.status)
          ? `Instance ${instanceId} is still working (${instance.status}); wait for done with read_node_output waitMs, then send again`
          : `Instance ${instanceId} is not accepting input (${instance.status})`,
      );
    }
    if (dispatching.has(instanceId)) {
      throw new Error(`An earlier send to ${instanceId} is still starting; wait for it to start before sending again`);
    }

    dispatching.add(instanceId);
    let failure: { error: unknown } | undefined;
    let settled = false;
    let wake: () => void = () => undefined;
    const onStateChanged = (event: InstanceStateChangedEvent): void => {
      if (event.instanceId === instanceId && WORKING_STATUSES.has(event.status)) wake();
    };
    manager.on('instance:state-changed', onStateChanged);
    try {
      const turn = manager.sendInput(instanceId, message).then(
        () => { settled = true; },
        (error: unknown) => {
          settled = true;
          failure = { error };
          // After this call has returned nobody is waiting on the turn, so keep the failure visible.
          logger.warn('send_node_input turn failed', {
            instanceId,
            error: error instanceof Error ? error.message : String(error),
          });
        },
      ).finally(() => {
        dispatching.delete(instanceId);
        wake();
      });
      const started = new Promise<void>((resolve) => { wake = resolve; });
      const timer = setTimeout(() => wake(), startWaitMs);
      try {
        await Promise.race([started, turn]);
      } finally {
        clearTimeout(timer);
      }
    } finally {
      manager.off('instance:state-changed', onStateChanged);
    }

    if (failure) {
      throw failure.error instanceof Error ? failure.error : new Error(String(failure.error));
    }
    const status = manager.getInstance(instanceId)?.status ?? 'terminated';
    return { instanceId, status, started: settled || WORKING_STATUSES.has(status) };
  };
}
