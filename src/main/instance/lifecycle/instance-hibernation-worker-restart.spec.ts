import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Instance } from '../../../shared/types/instance.types';
import type { LifecycleDependencies } from '../instance-lifecycle.types';
import type { WorkerNodeConnectionServer } from '../../remote-node/worker-node-connection';
import type { UnifiedSpawnOptions } from '../../cli/adapters/adapter-factory';
const mocks = vi.hoisted(() => ({ startTracking: vi.fn(async () => undefined), stopTracking: vi.fn(async () => undefined) }));
vi.mock('./spawn-config-builder', () => ({ SpawnConfigBuilder: class {} }));
vi.mock('electron', () => ({ app: { isPackaged: false, getPath: () => '/tmp/aio-synthetic-hibernation' } }));
vi.mock('../../session/session-continuity', () => ({ getSessionContinuityManager: () => mocks }));
vi.mock('../../process/hibernation-manager', () => ({ getHibernationManager: () => ({ markHibernated: vi.fn() }) }));
vi.mock('../../remote-node/worker-node-registry', () => ({ getWorkerNodeRegistry: () => new EventEmitter() }));
vi.mock('../../logging/logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() }) }));
import { InstanceLifecycleManager } from '../instance-lifecycle';
import { InstanceStateMachine } from '../instance-state-machine';
import { RemoteCliAdapter } from '../../cli/adapters/remote-cli-adapter';

// LT-1392, rejected-stop case: after a worker restart the coordinator puts the node's idle sessions to sleep. If the
// connection dropped again before the old session's stop was acknowledged, the rejected stop failed the session, and a
// failed session cannot be woken by a message.
describe('hibernating a remote session after its worker restarted', () => {
  afterEach(() => { vi.clearAllMocks(); });

  function setup(sendRpc: ReturnType<typeof vi.fn>) {
    const instance = { id: 'remote-session', status: 'idle', outputBuffer: [], childrenIds: [], contextUsage: { used: 0, total: 1000, percentage: 0 } } as unknown as Instance;
    const nodeConnection = { sendRpc, isNodeConnected: vi.fn(() => false) } as unknown as WorkerNodeConnectionServer;
    const adapter = new RemoteCliAdapter(nodeConnection, 'windows-pc', 'codex', { sessionId: instance.id, workingDirectory: '/repo' } as unknown as UnifiedSpawnOptions);
    // The id the old worker gave the session when it was spawned there.
    Object.assign(adapter, { remoteInstanceId: 'old-worker-session' });
    const stateMachine = new InstanceStateMachine('idle');
    const deleteAdapter = vi.fn();
    const manager = Object.setPrototypeOf(new EventEmitter(), InstanceLifecycleManager.prototype) as InstanceLifecycleManager;
    const deps = { getInstance: () => instance, getAdapter: () => adapter, queueUpdate: vi.fn(), deleteAdapter } as unknown as LifecycleDependencies;
    const terminator = { warnLostWakeup: vi.fn(), mineTranscript: vi.fn() };
    Object.assign(manager, {
      deps,
      terminator,
      transitionState: (_instance: Instance, status: Instance['status']) => { stateMachine.transition(status); instance.status = status; },
    });
    return { instance, manager, deleteAdapter };
  }

  it('puts it to sleep without sending a stop the new worker never needed, so a second disconnect cannot fail it', async () => {
    const sendRpc = vi.fn(async () => { throw new Error('Connection closed'); });
    const { instance, manager, deleteAdapter } = setup(sendRpc);

    await manager.hibernateInstance(instance.id, { workerRestarted: true });

    expect(instance.status).toBe('hibernated');
    expect(sendRpc).not.toHaveBeenCalled();
    expect(deleteAdapter).toHaveBeenCalledWith(instance.id);
  });

  it('still stops the remote session on the node for an ordinary hibernation', async () => {
    const sendRpc = vi.fn(async () => ({}));
    const { instance, manager } = setup(sendRpc);

    await manager.hibernateInstance(instance.id);

    expect(instance.status).toBe('hibernated');
    expect(sendRpc).toHaveBeenCalledWith('windows-pc', 'instance.terminate', { instanceId: 'old-worker-session' });
  });
});
