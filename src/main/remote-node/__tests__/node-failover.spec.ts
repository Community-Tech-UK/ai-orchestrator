import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// Mock the logger to avoid electron / filesystem dependencies
vi.mock('../../logging/logger', () => ({
  getLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    debug: vi.fn(),
    error: vi.fn(),
  }),
}));

// ---------------------------------------------------------------------------
// Mock InstanceManager
// ---------------------------------------------------------------------------

interface MockInstance {
  id: string;
  status: string;
  nodeId: string;
}

const mockInstances: MockInstance[] = [];

const mockInstanceManager = {
  getInstancesByNode: vi.fn((nodeId: string) =>
    mockInstances.filter(i => i.nodeId === nodeId),
  ),
  getInstance: vi.fn((id: string) =>
    mockInstances.find(i => i.id === id),
  ),
  updateInstanceStatus: vi.fn(),
  hibernateInstance: vi.fn(async (_id: string) => undefined),
  emit: vi.fn(),
  emitSystemMessage: vi.fn(),
};

vi.mock('../../instance/instance-manager', () => ({
  getInstanceManager: () => mockInstanceManager,
}));

import { WorkerNodeRegistry } from '../worker-node-registry';
import { handleNodeFailover, handleWorkerRestart, FAILOVER_GRACE_MS, FAILOVER_HARD_FAIL_MS } from '../node-failover';
import { InstanceStateMachine } from '../../instance/instance-state-machine';
import type { WorkerNodeInfo, WorkerNodeCapabilities } from '../../../shared/types/worker-node.types';
import type { InstanceStatus } from '../../../shared/types/instance.types';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeCapabilities(overrides: Partial<WorkerNodeCapabilities> = {}): WorkerNodeCapabilities {
  return {
    platform: 'linux',
    arch: 'x64',
    cpuCores: 4,
    totalMemoryMB: 8192,
    availableMemoryMB: 4096,
    supportedClis: ['claude'],
    hasBrowserRuntime: false,
    hasBrowserMcp: false,
    hasAndroidMcp: false,
    hasDocker: false,
    maxConcurrentInstances: 4,
    workingDirectories: ['/workspace'],
    browsableRoots: [],
    discoveredProjects: [],
    ...overrides,
  };
}

function makeNode(id: string, overrides: Partial<WorkerNodeInfo> = {}): WorkerNodeInfo {
  return {
    id,
    name: `node-${id}`,
    address: `192.168.1.1`,
    capabilities: makeCapabilities(),
    status: 'connected',
    activeInstances: 0,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('handleNodeFailover', () => {
  let registry: WorkerNodeRegistry;

  beforeEach(() => {
    vi.useFakeTimers();
    WorkerNodeRegistry._resetForTesting();
    registry = WorkerNodeRegistry.getInstance();

    // Reset all mock state
    mockInstances.length = 0;
    mockInstanceManager.getInstancesByNode.mockClear();
    mockInstanceManager.getInstance.mockClear();
    mockInstanceManager.updateInstanceStatus.mockClear();
    mockInstanceManager.emit.mockClear();
    mockInstanceManager.emitSystemMessage.mockReset();
    mockInstanceManager.getInstancesByNode.mockImplementation((nodeId: string) =>
      mockInstances.filter(i => i.nodeId === nodeId),
    );
    mockInstanceManager.getInstance.mockImplementation((id: string) =>
      mockInstances.find(i => i.id === id),
    );
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // -------------------------------------------------------------------------
  // Test 1: No-op when node has no instances
  // -------------------------------------------------------------------------

  it('does nothing when the node has no instances', () => {
    registry.registerNode(makeNode('node-1'));

    handleNodeFailover('node-1', mockInstanceManager as never);

    expect(mockInstanceManager.updateInstanceStatus).not.toHaveBeenCalled();
    expect(mockInstanceManager.emit).not.toHaveBeenCalled();
  });

  // -------------------------------------------------------------------------
  // Test 2: Immediately marks instances as degraded
  // -------------------------------------------------------------------------

  it('immediately marks all affected instances as degraded', () => {
    registry.registerNode(makeNode('node-2'));
    mockInstances.push(
      { id: 'inst-a', status: 'idle', nodeId: 'node-2' },
      { id: 'inst-b', status: 'busy', nodeId: 'node-2' },
    );

    handleNodeFailover('node-2', mockInstanceManager as never);

    expect(mockInstanceManager.updateInstanceStatus).toHaveBeenCalledTimes(2);
    expect(mockInstanceManager.updateInstanceStatus).toHaveBeenCalledWith(
      'inst-a',
      'degraded',
      { reason: 'worker-node-disconnected', nodeId: 'node-2' },
    );
    expect(mockInstanceManager.updateInstanceStatus).toHaveBeenCalledWith(
      'inst-b',
      'degraded',
      { reason: 'worker-node-disconnected', nodeId: 'node-2' },
    );
  });

  it('writes a plain line in each session when its computer goes away, comes back and is given up on', () => {
    mockInstances.push(
      { id: 'inst-n1', status: 'busy', nodeId: 'node-note' },
      { id: 'inst-n2', status: 'error', nodeId: 'node-note' },
    );
    const said = (id: string): string[] => mockInstanceManager.emitSystemMessage.mock.calls
      .filter(([instanceId]) => instanceId === id).map(([, content]) => content as string);

    handleNodeFailover('node-note', mockInstanceManager as never);

    expect(said('inst-n1')).toEqual(['The computer this session runs on has lost its connection. If it comes back, the session carries on.']);
    expect(said('inst-n2')).toEqual(['The computer this session runs on has lost its connection, and the session had already stopped. Restart the session to carry on.']);
    expect(mockInstanceManager.emitSystemMessage).toHaveBeenCalledWith(
      'inst-n1', expect.any(String), { source: 'worker-node-connection', nodeId: 'node-note' });

    registry.registerNode(makeNode('node-note', { status: 'connected' }));

    expect(said('inst-n1')).toHaveLength(2);
    expect(said('inst-n1')[1]).toBe('The computer this session runs on is back, so the session carries on.');
    expect(said('inst-n2')).toHaveLength(1);
  });

  it('says the session has stopped when its computer never comes back', () => {
    mockInstances.push({ id: 'inst-gu', status: 'idle', nodeId: 'node-gu' });

    handleNodeFailover('node-gu', mockInstanceManager as never);
    vi.advanceTimersByTime(FAILOVER_HARD_FAIL_MS + 1_000);

    expect(mockInstanceManager.emitSystemMessage.mock.calls.map(([, content]) => content).at(-1))
      .toBe('The computer this session runs on did not come back within 10 minutes, so the session has stopped. Restart the session to carry on.');
  });

  it('does not let a failing notice stop the failover', () => {
    mockInstances.push({ id: 'inst-bad', status: 'idle', nodeId: 'node-bad' });
    mockInstanceManager.emitSystemMessage.mockImplementation(() => { throw new Error('history observer failed'); });

    expect(() => handleNodeFailover('node-bad', mockInstanceManager as never)).not.toThrow();
    expect(mockInstanceManager.updateInstanceStatus).toHaveBeenCalledWith('inst-bad', 'degraded', expect.any(Object));
  });

  it('does not degrade instances already in a terminal failed state', () => {
    registry.registerNode(makeNode('node-2b'));
    mockInstances.push(
      { id: 'inst-active', status: 'idle', nodeId: 'node-2b' },
      { id: 'inst-failed', status: 'failed', nodeId: 'node-2b' },
    );

    handleNodeFailover('node-2b', mockInstanceManager as never);

    expect(mockInstanceManager.updateInstanceStatus).toHaveBeenCalledTimes(1);
    expect(mockInstanceManager.updateInstanceStatus).toHaveBeenCalledWith(
      'inst-active',
      'degraded',
      { reason: 'worker-node-disconnected', nodeId: 'node-2b' },
    );
    expect(mockInstanceManager.updateInstanceStatus).not.toHaveBeenCalledWith(
      'inst-failed',
      'degraded',
      expect.any(Object),
    );
  });

  // -------------------------------------------------------------------------
  // Test 3: After the grace period, instances are RETAINED as recoverable
  // (degraded) — not failed — and a recoverable loss is announced.
  // -------------------------------------------------------------------------

  it('retains instances as recoverable after the grace period (does not fail them)', () => {
    // Node is not in the registry — simulates a node that has already been
    // deregistered by the health monitor before failover was triggered.
    mockInstances.push(
      { id: 'inst-c', status: 'idle', nodeId: 'node-3' },
      { id: 'inst-d', status: 'busy', nodeId: 'node-3' },
    );

    handleNodeFailover('node-3', mockInstanceManager as never);

    // Clear the immediate degrade calls so we can check the grace-expiry effect.
    mockInstanceManager.updateInstanceStatus.mockClear();
    mockInstanceManager.emit.mockClear();

    // Advance past the grace period (30s + 1s buffer) but NOT the hard timeout.
    vi.advanceTimersByTime(FAILOVER_GRACE_MS + 1_000);

    // Instances must NOT be failed — their work is likely still running locally.
    expect(mockInstanceManager.updateInstanceStatus).not.toHaveBeenCalled();

    // A recoverable loss is announced for each instance.
    expect(mockInstanceManager.emit).toHaveBeenCalledTimes(2);
    expect(mockInstanceManager.emit).toHaveBeenCalledWith('instance:remote-lost', {
      instanceId: 'inst-c',
      nodeId: 'node-3',
      recoverable: true,
    });
    expect(mockInstanceManager.emit).toHaveBeenCalledWith('instance:remote-lost', {
      instanceId: 'inst-d',
      nodeId: 'node-3',
      recoverable: true,
    });
  });

  // -------------------------------------------------------------------------
  // Test 3b: Only after the hard timeout are instances finally failed.
  // -------------------------------------------------------------------------

  it('marks instances failed only after the hard timeout expires', () => {
    mockInstances.push(
      { id: 'inst-h1', status: 'idle', nodeId: 'node-3h' },
      { id: 'inst-h2', status: 'busy', nodeId: 'node-3h' },
    );

    handleNodeFailover('node-3h', mockInstanceManager as never);

    // Move past grace (recoverable announced) but before hard timeout.
    vi.advanceTimersByTime(FAILOVER_GRACE_MS + 1_000);
    mockInstanceManager.updateInstanceStatus.mockClear();
    mockInstanceManager.emit.mockClear();

    // Still not failed midway through the recoverable window.
    vi.advanceTimersByTime(FAILOVER_HARD_FAIL_MS / 2);
    expect(mockInstanceManager.updateInstanceStatus).not.toHaveBeenCalled();

    // Cross the hard timeout — now they are given up.
    vi.advanceTimersByTime(FAILOVER_HARD_FAIL_MS);

    expect(mockInstanceManager.updateInstanceStatus).toHaveBeenCalledTimes(2);
    expect(mockInstanceManager.updateInstanceStatus).toHaveBeenCalledWith(
      'inst-h1',
      'failed',
      { reason: 'worker-node-hard-timeout', nodeId: 'node-3h' },
    );
    expect(mockInstanceManager.emit).toHaveBeenCalledWith('instance:remote-lost', {
      instanceId: 'inst-h1',
      nodeId: 'node-3h',
      recoverable: false,
    });
    expect(mockInstanceManager.emit).toHaveBeenCalledWith('instance:remote-lost', {
      instanceId: 'inst-h2',
      nodeId: 'node-3h',
      recoverable: false,
    });
  });

  // -------------------------------------------------------------------------
  // Test 3c: Reconnect AFTER the grace period (but before hard timeout) still
  // reconciles instances instead of failing them.
  // -------------------------------------------------------------------------

  it('reconciles instances when the node reconnects after grace but before hard timeout', () => {
    mockInstances.push(
      { id: 'inst-r1', status: 'busy', nodeId: 'node-3r' },
    );

    handleNodeFailover('node-3r', mockInstanceManager as never);
    vi.advanceTimersByTime(FAILOVER_GRACE_MS + 1_000);
    mockInstanceManager.updateInstanceStatus.mockClear();
    mockInstanceManager.emit.mockClear();

    // Node comes back within the recoverable window.
    registry.registerNode(makeNode('node-3r', { status: 'connected' }));

    expect(mockInstanceManager.updateInstanceStatus).toHaveBeenCalledWith(
      'inst-r1',
      'busy',
      expect.any(Object),
    );

    // No later failure once reconciled.
    mockInstanceManager.updateInstanceStatus.mockClear();
    mockInstanceManager.emit.mockClear();
    vi.advanceTimersByTime(FAILOVER_HARD_FAIL_MS + 5_000);
    expect(mockInstanceManager.updateInstanceStatus).not.toHaveBeenCalled();
    expect(mockInstanceManager.emit).not.toHaveBeenCalled();
  });

  // -------------------------------------------------------------------------
  // Test 4: Reconnect during grace period cancels failover and restores status
  // -------------------------------------------------------------------------

  it('cancels failover and restores original statuses when node reconnects during grace period', () => {
    mockInstances.push(
      { id: 'inst-e', status: 'idle', nodeId: 'node-4' },
      { id: 'inst-f', status: 'busy', nodeId: 'node-4' },
    );

    handleNodeFailover('node-4', mockInstanceManager as never);

    // Clear immediate degraded calls
    mockInstanceManager.updateInstanceStatus.mockClear();

    // Simulate node reconnecting before grace period expires
    // registerNode emits 'node:connected' which the failover handler listens to
    registry.registerNode(makeNode('node-4', { status: 'connected' }));

    // The failover should have restored original statuses
    expect(mockInstanceManager.updateInstanceStatus).toHaveBeenCalledTimes(2);
    expect(mockInstanceManager.updateInstanceStatus).toHaveBeenCalledWith('inst-e', 'idle', expect.any(Object));
    expect(mockInstanceManager.updateInstanceStatus).toHaveBeenCalledWith('inst-f', 'busy', expect.any(Object));

    // Advance well past the grace period — no further failed calls or emit
    mockInstanceManager.updateInstanceStatus.mockClear();
    mockInstanceManager.emit.mockClear();
    vi.advanceTimersByTime(FAILOVER_GRACE_MS + 5_000);

    expect(mockInstanceManager.updateInstanceStatus).not.toHaveBeenCalled();
    expect(mockInstanceManager.emit).not.toHaveBeenCalled();
  });

  it('restores an active processing status through the real lifecycle transition rules', () => {
    const instance = { id: 'inst-processing', status: 'processing', nodeId: 'node-processing' };
    const stateMachine = new InstanceStateMachine('processing');
    mockInstances.push(instance);
    mockInstanceManager.updateInstanceStatus.mockImplementation((id: string, status: string) => {
      if (id !== instance.id) return;
      stateMachine.transition(status as InstanceStatus);
      instance.status = status;
    });

    handleNodeFailover('node-processing', mockInstanceManager as never);
    expect(instance.status).toBe('degraded');

    expect(() => registry.registerNode(makeNode('node-processing'))).not.toThrow();
    expect(instance.status).toBe('processing');
  });

  it('does not let one failed instance reconciliation reject node registration', () => {
    mockInstances.push(
      { id: 'inst-bad', status: 'busy', nodeId: 'node-resilient' },
      { id: 'inst-good', status: 'idle', nodeId: 'node-resilient' },
    );
    handleNodeFailover('node-resilient', mockInstanceManager as never);
    mockInstanceManager.updateInstanceStatus.mockClear();
    mockInstanceManager.updateInstanceStatus.mockImplementation((id: string) => {
      if (id === 'inst-bad') throw new Error('transition failed');
    });

    expect(() => registry.registerNode(makeNode('node-resilient'))).not.toThrow();
    expect(mockInstanceManager.updateInstanceStatus).toHaveBeenCalledWith(
      'inst-good',
      'idle',
      expect.any(Object),
    );
  });

  // LT-1392: a sleeping session runs nothing on the node, so losing the node must not touch it. It used to be
  // degraded and then failed after 10 minutes, and a failed session cannot be woken by an ordinary message.
  it('leaves a sleeping session alone when its node disconnects, even past the hard timeout', () => {
    mockInstances.push(
      { id: 'asleep', status: 'hibernated', nodeId: 'node-sleep' },
      { id: 'awake', status: 'idle', nodeId: 'node-sleep' },
    );

    handleNodeFailover('node-sleep', mockInstanceManager as never);
    vi.advanceTimersByTime(FAILOVER_HARD_FAIL_MS + 1_000);

    const touched = mockInstanceManager.updateInstanceStatus.mock.calls.map(([id]) => id);
    expect(touched).toContain('awake');
    expect(touched).not.toContain('asleep');
    expect(mockInstanceManager.emit).not.toHaveBeenCalledWith('instance:remote-lost', expect.objectContaining({ instanceId: 'asleep' }));
    expect(mockInstanceManager.emitSystemMessage).not.toHaveBeenCalledWith('asleep', expect.anything(), expect.anything());
  });

  it('does nothing at all when the only sessions on the node are asleep', () => {
    mockInstances.push({ id: 'asleep', status: 'hibernated', nodeId: 'node-all-asleep' });

    handleNodeFailover('node-all-asleep', mockInstanceManager as never);
    vi.advanceTimersByTime(FAILOVER_HARD_FAIL_MS + 1_000);

    expect(mockInstanceManager.updateInstanceStatus).not.toHaveBeenCalled();
    expect(mockInstanceManager.emit).not.toHaveBeenCalled();
  });

  // LT-1392, timing case: the node drops while the session is still going to sleep. It is degraded at that moment
  // (hibernating -> degraded), then finishes sleeping (degraded -> hibernated) while the failover timers run.
  describe('a session that finishes going to sleep after its node dropped', () => {
    function startSleepingDuringDisconnect(nodeId: string): { session: MockInstance } {
      const session = { id: 'going-to-sleep', status: 'hibernating', nodeId };
      mockInstances.push(session);
      const stateMachine = new InstanceStateMachine('hibernating');
      mockInstanceManager.updateInstanceStatus.mockImplementation((_id: string, status: string) => {
        stateMachine.transition(status as InstanceStatus);
        session.status = status;
      });
      handleNodeFailover(nodeId, mockInstanceManager as never);
      expect(session.status).toBe('degraded');
      // The held adapter termination completes: the saved session is now asleep.
      stateMachine.transition('hibernated');
      session.status = 'hibernated';
      mockInstanceManager.updateInstanceStatus.mockClear();
      mockInstanceManager.emit.mockClear();
      mockInstanceManager.emitSystemMessage.mockClear();
      return { session };
    }

    afterEach(() => {
      mockInstanceManager.updateInstanceStatus.mockReset();
    });

    it('is not failed or announced as lost by the timers, so a message can still wake it', () => {
      const { session } = startSleepingDuringDisconnect('node-late-sleep');

      vi.advanceTimersByTime(FAILOVER_HARD_FAIL_MS + 1_000);

      expect(session.status).toBe('hibernated');
      expect(mockInstanceManager.updateInstanceStatus).not.toHaveBeenCalled();
      expect(mockInstanceManager.emit).not.toHaveBeenCalled();
      expect(mockInstanceManager.emitSystemMessage).not.toHaveBeenCalled();
    });

    it('is left asleep when the node comes back, not pushed back to hibernating', () => {
      const { session } = startSleepingDuringDisconnect('node-late-sleep-back');

      registry.registerNode(makeNode('node-late-sleep-back', { status: 'connected' }));
      vi.advanceTimersByTime(FAILOVER_HARD_FAIL_MS + 1_000);

      expect(session.status).toBe('hibernated');
      expect(mockInstanceManager.updateInstanceStatus).not.toHaveBeenCalled();
      expect(mockInstanceManager.emitSystemMessage).not.toHaveBeenCalled();
    });
  });
});

describe('handleWorkerRestart', () => {
  beforeEach(() => {
    mockInstances.length = 0;
    mockInstanceManager.getInstancesByNode.mockImplementation((nodeId: string) =>
      mockInstances.filter(i => i.nodeId === nodeId),
    );
    mockInstanceManager.hibernateInstance.mockReset();
    mockInstanceManager.hibernateInstance.mockResolvedValue(undefined);
    mockInstanceManager.updateInstanceStatus.mockReset();
  });

  it('puts only the idle sessions on the restarted node to sleep', () => {
    mockInstances.push(
      { id: 'idle-1', status: 'idle', nodeId: 'node-w' },
      { id: 'busy-1', status: 'busy', nodeId: 'node-w' },
      { id: 'asleep', status: 'hibernated', nodeId: 'node-w' },
      { id: 'gone', status: 'failed', nodeId: 'node-w' },
      { id: 'idle-other-node', status: 'idle', nodeId: 'node-x' },
    );

    handleWorkerRestart('node-w', mockInstanceManager as never);

    expect(mockInstanceManager.hibernateInstance.mock.calls).toEqual([['idle-1', { workerRestarted: true }]]);
    expect(mockInstanceManager.updateInstanceStatus).not.toHaveBeenCalled();
  });

  it('settles a ready session to idle and puts it to sleep, since the worker let it through too', () => {
    const ready = { id: 'ready-1', status: 'ready', nodeId: 'node-w' };
    mockInstances.push(ready);
    const stateMachine = new InstanceStateMachine('ready');
    mockInstanceManager.updateInstanceStatus.mockImplementation((_id: string, status: string) => {
      stateMachine.transition(status as InstanceStatus);
      ready.status = status;
    });

    handleWorkerRestart('node-w', mockInstanceManager as never);

    expect(mockInstanceManager.updateInstanceStatus).toHaveBeenCalledWith('ready-1', 'idle', expect.any(Object));
    expect(ready.status).toBe('idle');
    expect(mockInstanceManager.hibernateInstance.mock.calls).toEqual([['ready-1', { workerRestarted: true }]]);
  });

  it('skips a session it cannot settle without throwing into node registration', () => {
    mockInstances.push(
      { id: 'ready-bad', status: 'ready', nodeId: 'node-w' },
      { id: 'idle-ok', status: 'idle', nodeId: 'node-w' },
    );
    mockInstanceManager.updateInstanceStatus.mockImplementation(() => { throw new Error('illegal transition'); });

    expect(() => handleWorkerRestart('node-w', mockInstanceManager as never)).not.toThrow();
    expect(mockInstanceManager.hibernateInstance.mock.calls).toEqual([['idle-ok', { workerRestarted: true }]]);
  });

  it('after a slow restart, restores the degraded session on reconnect and then puts it to sleep', () => {
    vi.useFakeTimers();
    WorkerNodeRegistry._resetForTesting();
    const registry = WorkerNodeRegistry.getInstance();
    const session = { id: 'idle-slow', status: 'idle', nodeId: 'node-slow' };
    mockInstances.push(session);
    const stateMachine = new InstanceStateMachine('idle');
    mockInstanceManager.updateInstanceStatus.mockImplementation((_id: string, status: string) => {
      stateMachine.transition(status as InstanceStatus);
      session.status = status;
    });
    registry.on('node:worker-restarted', (nodeId: string) => handleWorkerRestart(nodeId, mockInstanceManager as never));

    handleNodeFailover('node-slow', mockInstanceManager as never); // the worker was away longer than the grace window
    expect(session.status).toBe('degraded');
    vi.advanceTimersByTime(FAILOVER_GRACE_MS + 1_000);

    // What the router does for a new worker process: register, then announce the restart.
    registry.registerNode(makeNode('node-slow'));
    registry.noteWorkerRestarted('node-slow');

    expect(session.status).toBe('idle');
    expect(mockInstanceManager.hibernateInstance.mock.calls).toEqual([['idle-slow', { workerRestarted: true }]]);
    vi.useRealTimers();
  });

  it('keeps going when one session cannot be put to sleep', async () => {
    mockInstances.push(
      { id: 'idle-a', status: 'idle', nodeId: 'node-w' },
      { id: 'idle-b', status: 'idle', nodeId: 'node-w' },
    );
    mockInstanceManager.hibernateInstance.mockRejectedValueOnce(new Error('save failed'));

    expect(() => handleWorkerRestart('node-w', mockInstanceManager as never)).not.toThrow();
    await Promise.resolve();

    expect(mockInstanceManager.hibernateInstance.mock.calls).toEqual([['idle-a', { workerRestarted: true }], ['idle-b', { workerRestarted: true }]]);
  });
});
