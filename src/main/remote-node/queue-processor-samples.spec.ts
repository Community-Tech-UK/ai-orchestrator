import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkerNodeCapabilities } from '../../shared/types/worker-node.types';
import { RpcEventRouter } from './rpc-event-router';
import type { WorkerNodeConnectionServer } from './worker-node-connection';
import { WorkerNodeRegistry } from './worker-node-registry';

vi.mock('../logging/logger', () => ({
  getLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));
vi.mock('../auth/remote-auth', () => ({
  getRemoteAuthService: () => ({ validateSessionToken: () => true, recordTrustedPlatform: vi.fn() }),
}));

const capabilities: WorkerNodeCapabilities = {
  platform: 'win32', arch: 'x64', cpuCores: 10, totalMemoryMB: 1000, availableMemoryMB: 500,
  hasBrowserRuntime: false, hasBrowserMcp: false, hasAndroidMcp: false, hasDocker: false,
  supportedClis: [], maxConcurrentInstances: 5, workingDirectories: [], browsableRoots: [], discoveredProjects: [],
};

describe('processor readings from worker heartbeats', () => {
  let registry: WorkerNodeRegistry;
  let connection: EventEmitter;
  let router: RpcEventRouter;
  const register = (id = 'pc') => registry.registerNode({ id, name: id, status: 'connected', capabilities, activeInstances: 0 });
  const read = (id = 'pc') => registry.getQueueProcessorSample(id);
  const report = (fields: Partial<WorkerNodeCapabilities> = {}, nodeId = 'pc', request = false) => {
    connection.emit(request ? 'rpc:request' : 'rpc:notification', nodeId, {
      method: 'node.heartbeat', jsonrpc: '2.0', ...(request ? { id: 1 } : {}),
      params: {
        nodeId, activeInstances: 1,
        capabilities: {
          ...capabilities, busyCores: 8, processorSampleAt: Date.now() + 50_000, heartbeatIntervalMs: 5_000, ...fields,
        },
      },
    }, vi.fn());
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(100_000);
    WorkerNodeRegistry._resetForTesting();
    registry = WorkerNodeRegistry.getInstance();
    connection = new EventEmitter();
    router = new RpcEventRouter(connection as WorkerNodeConnectionServer, registry);
    router.start();
    register();
  });

  afterEach(() => {
    router.stop();
    vi.useRealTimers();
  });

  it('counts distinct reports, never the metrics update, repeated read or retransmission', () => {
    expect(read()).toBeUndefined();
    report();
    const first = { at: 100_000, percent: 80, intervalMs: 5_000, sustained: false };
    expect(read()).toEqual(first);
    expect(registry.getNode('pc')?.activeInstances).toBe(1);
    vi.advanceTimersByTime(1_000);
    report({ processorSampleAt: 150_000 });
    expect(read()).toEqual(first);
    vi.advanceTimersByTime(4_000);
    report({ busyCores: 8.2 }, 'pc', true);
    expect(read()).toEqual({ ...first, at: 105_000, percent: 82, sustained: true });
    vi.advanceTimersByTime(5_000);
    report({ busyCores: 7.99 });
    expect(read()?.sustained).toBe(false);
    vi.advanceTimersByTime(5_000);
    report();
    expect(read()?.sustained).toBe(false);
  });

  it('expires each computer independently and breaks the pair after a long gap', () => {
    register('mac');
    report();
    report({ heartbeatIntervalMs: 10_000 }, 'mac');
    vi.advanceTimersByTime(10_001);
    expect(read()).toBeUndefined();
    expect(read('mac')?.percent).toBe(80);
    report();
    report({ heartbeatIntervalMs: 10_000 }, 'mac');
    expect(read()?.sustained).toBe(false);
    expect(read('mac')?.sustained).toBe(true);
    vi.advanceTimersByTime(20_001);
    expect(read('mac')).toBeUndefined();
  });

  it.each([
    { busyCores: undefined }, { busyCores: -1 }, { busyCores: 11 }, { cpuCores: 0 },
    { processorSampleAt: undefined }, { heartbeatIntervalMs: undefined }, { heartbeatIntervalMs: 0 },
  ])('breaks the pair on missing or invalid data %o', fields => {
    report();
    vi.advanceTimersByTime(1_000);
    report(fields);
    expect(read()).toBeUndefined();
    vi.advanceTimersByTime(1_000);
    report();
    expect(read()?.sustained).toBe(false);
  });

  it('ignores reports during Pause and resets on a fresh registration, degradation, restart or disconnect', () => {
    const pause = (paused: boolean) => registry.setComputerChoices([{ id: 'pc', paused, sessions: true }]);
    report();
    pause(true);
    vi.advanceTimersByTime(1_000);
    report();
    pause(false);
    expect(read()).toBeUndefined();
    for (const reset of [
      () => register(),
      () => registry.updateNodeMetrics('pc', { status: 'degraded' }),
      () => registry.noteWorkerRestarted('pc'),
      () => registry.deregisterNode('pc'),
    ]) {
      vi.advanceTimersByTime(1_000);
      report();
      expect(read()?.sustained).toBe(false);
      vi.advanceTimersByTime(1_000);
      report();
      expect(read()?.sustained).toBe(true);
      reset();
      expect(read()).toBeUndefined();
    }
  });
});
