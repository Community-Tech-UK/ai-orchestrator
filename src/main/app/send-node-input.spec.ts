import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import type { Instance } from '../../shared/types/instance.types';
import { createSendNodeInput, type SendNodeInputManager } from './send-node-input';

const CALLER = 'caller-1';

function remoteChild(overrides: Partial<Instance> & { metadata?: Record<string, unknown> } = {}): Instance {
  return {
    id: 'child-1',
    status: 'idle',
    executionLocation: { type: 'remote', nodeId: 'node-1' },
    metadata: { spawnDepth: 1, spawnParentInstanceId: CALLER },
    ...overrides,
  } as Instance;
}

class FakeManager extends EventEmitter implements SendNodeInputManager {
  instances = new Map<string, Instance>();
  sendInput = vi.fn<(id: string, message: string) => Promise<void>>();
  getInstance(id: string): Instance | undefined { return this.instances.get(id); }
  setStatus(id: string, status: Instance['status']): void {
    this.instances.get(id)!.status = status;
    this.emit('instance:state-changed', { instanceId: id, status });
  }
}

function setup(instance: Instance | undefined = remoteChild(), startWaitMs = 50) {
  const manager = new FakeManager();
  if (instance) manager.instances.set(instance.id, instance);
  return { manager, send: createSendNodeInput(manager, startWaitMs) };
}

describe('createSendNodeInput', () => {
  it('sends the message and returns once the instance turns busy, without waiting out the turn', async () => {
    const { manager, send } = setup();
    let finishTurn!: () => void;
    manager.sendInput.mockImplementation(() => new Promise<void>((resolve) => { finishTurn = resolve; }));
    const pending = send({ instanceId: 'child-1', message: 'second', callerInstanceId: CALLER });
    manager.setStatus('child-1', 'busy');
    await expect(pending).resolves.toEqual({ instanceId: 'child-1', status: 'busy', started: true });
    expect(manager.sendInput).toHaveBeenCalledWith('child-1', 'second');
    finishTurn();
  });

  it('reports started when a short turn finishes before busy is observed', async () => {
    const { manager, send } = setup();
    manager.sendInput.mockResolvedValue(undefined);
    await expect(send({ instanceId: 'child-1', message: 'm', callerInstanceId: CALLER }))
      .resolves.toMatchObject({ started: true });
  });

  it('reports started: false when the turn has not begun within the bounded wait', async () => {
    const { manager, send } = setup(remoteChild(), 5);
    manager.sendInput.mockImplementation(() => new Promise<void>(() => undefined));
    await expect(send({ instanceId: 'child-1', message: 'm', callerInstanceId: CALLER }))
      .resolves.toEqual({ instanceId: 'child-1', status: 'idle', started: false });
  });

  it('throws a failed send and frees the instance for another attempt', async () => {
    const { manager, send } = setup();
    manager.sendInput.mockRejectedValueOnce(new Error('Session input refused while Harness is paused'));
    await expect(send({ instanceId: 'child-1', message: 'm', callerInstanceId: CALLER })).rejects.toThrow(/paused/);
    manager.sendInput.mockResolvedValueOnce(undefined);
    await expect(send({ instanceId: 'child-1', message: 'm', callerInstanceId: CALLER })).resolves.toMatchObject({ started: true });
  });

  it('refuses an unknown instance', async () => {
    const { manager, send } = setup(undefined);
    await expect(send({ instanceId: 'nope', message: 'm', callerInstanceId: CALLER })).rejects.toThrow(/not found/);
    expect(manager.sendInput).not.toHaveBeenCalled();
  });

  it.each([
    ['an interactive session (no spawn lineage)', remoteChild({ metadata: {} })],
    ['an instance another session started', remoteChild({ metadata: { spawnDepth: 1, spawnParentInstanceId: 'someone-else' } })],
    ['an instance with no recorded parent (stale ownership)', remoteChild({ metadata: { spawnDepth: 1 } })],
    ['a local instance that carries a spawn parent', remoteChild({ executionLocation: { type: 'local' } as Instance['executionLocation'] })],
  ])('refuses %s', async (_name, instance) => {
    const { manager, send } = setup(instance);
    await expect(send({ instanceId: 'child-1', message: 'm', callerInstanceId: CALLER })).rejects.toThrow(/only instances this session started/);
    expect(manager.sendInput).not.toHaveBeenCalled();
  });

  it.each(['busy', 'processing', 'thinking_deeply'] as const)('refuses a working instance (%s) and says how to wait', async (status) => {
    const { manager, send } = setup(remoteChild({ status }));
    await expect(send({ instanceId: 'child-1', message: 'm', callerInstanceId: CALLER })).rejects.toThrow(/still working.*read_node_output/);
    expect(manager.sendInput).not.toHaveBeenCalled();
  });

  it.each(['terminated', 'failed', 'waiting_for_input', 'waiting_for_permission', 'respawning', 'hibernating', 'waking'] as const)(
    'refuses an instance that is not accepting input (%s)',
    async (status) => {
      const { manager, send } = setup(remoteChild({ status }));
      await expect(send({ instanceId: 'child-1', message: 'm', callerInstanceId: CALLER })).rejects.toThrow(/not accepting input/);
      expect(manager.sendInput).not.toHaveBeenCalled();
    },
  );

  it('forwards an owned hibernated instance to sendInput so the normal wake-on-send runs, and reports the wake result', async () => {
    const { manager, send } = setup(remoteChild({ status: 'hibernated' }));
    manager.sendInput.mockImplementation(async (id) => {
      manager.setStatus(id, 'waking');
      manager.setStatus(id, 'idle');
      manager.setStatus(id, 'busy');
    });
    await expect(send({ instanceId: 'child-1', message: 'what was the word?', callerInstanceId: CALLER }))
      .resolves.toEqual({ instanceId: 'child-1', status: 'busy', started: true });
    expect(manager.sendInput).toHaveBeenCalledTimes(1);
    expect(manager.sendInput).toHaveBeenCalledWith('child-1', 'what was the word?');
  });

  it('reports started: false when the wake outlasts the bounded wait, and refuses a second send until it settles', async () => {
    const { manager, send } = setup(remoteChild({ status: 'hibernated' }), 5);
    let finishWake!: () => void;
    manager.sendInput.mockImplementation(() => new Promise<void>((resolve) => { finishWake = resolve; }));
    await expect(send({ instanceId: 'child-1', message: 'm', callerInstanceId: CALLER }))
      .resolves.toEqual({ instanceId: 'child-1', status: 'hibernated', started: false });
    await expect(send({ instanceId: 'child-1', message: 'again', callerInstanceId: CALLER })).rejects.toThrow(/still starting/);
    finishWake();
    await vi.waitFor(() => {
      manager.sendInput.mockResolvedValueOnce(undefined);
      return expect(send({ instanceId: 'child-1', message: 'later', callerInstanceId: CALLER })).resolves.toMatchObject({ started: true });
    });
    expect(manager.sendInput).toHaveBeenCalledTimes(2);
  });

  it('surfaces a failed wake and frees the instance for another attempt', async () => {
    const { manager, send } = setup(remoteChild({ status: 'hibernated' }));
    manager.sendInput.mockRejectedValueOnce(new Error('Instance child-1 failed to wake from hibernation'));
    await expect(send({ instanceId: 'child-1', message: 'm', callerInstanceId: CALLER })).rejects.toThrow(/failed to wake/);
    manager.sendInput.mockResolvedValueOnce(undefined);
    await expect(send({ instanceId: 'child-1', message: 'm', callerInstanceId: CALLER })).resolves.toMatchObject({ started: true });
  });

  it.each([
    ['an interactive session (no spawn lineage)', remoteChild({ status: 'hibernated', metadata: {} })],
    ['an instance another session started', remoteChild({ status: 'hibernated', metadata: { spawnDepth: 1, spawnParentInstanceId: 'someone-else' } })],
    ['an instance with no recorded parent (stale ownership)', remoteChild({ status: 'hibernated', metadata: { spawnDepth: 1 } })],
    ['a local instance that carries a spawn parent', remoteChild({ status: 'hibernated', executionLocation: { type: 'local' } as Instance['executionLocation'] })],
  ])('never wakes a hibernated %s', async (_name, instance) => {
    const { manager, send } = setup(instance);
    await expect(send({ instanceId: 'child-1', message: 'm', callerInstanceId: CALLER })).rejects.toThrow(/only instances this session started/);
    expect(manager.sendInput).not.toHaveBeenCalled();
  });

  it('refuses a second send while the first is still starting', async () => {
    const { manager, send } = setup(remoteChild(), 5);
    manager.sendInput.mockImplementation(() => new Promise<void>(() => undefined));
    await send({ instanceId: 'child-1', message: 'first', callerInstanceId: CALLER });
    await expect(send({ instanceId: 'child-1', message: 'second', callerInstanceId: CALLER })).rejects.toThrow(/still starting/);
    expect(manager.sendInput).toHaveBeenCalledTimes(1);
  });

  it('stops listening for state changes once it returns', async () => {
    const { manager, send } = setup();
    manager.sendInput.mockResolvedValue(undefined);
    await send({ instanceId: 'child-1', message: 'm', callerInstanceId: CALLER });
    expect(manager.listenerCount('instance:state-changed')).toBe(0);
  });
});
