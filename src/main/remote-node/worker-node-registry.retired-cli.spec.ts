import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkerNodeCapabilities } from '../../shared/types/worker-node.types';
import { NodeHeartbeatParamsSchema } from './rpc-schemas';
import { WorkerNodeRegistry } from './worker-node-registry';

vi.mock('../logging/logger', () => ({
  getLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

/** What an older worker, which still knows the Gemini CLI, sends. */
const OLDER_WORKER = {
  platform: 'darwin',
  arch: 'arm64',
  cpuCores: 8,
  totalMemoryMB: 16_000,
  availableMemoryMB: 8_000,
  supportedClis: ['claude', 'gemini', 'antigravity'],
  cliVersions: { claude: '2.1.0', gemini: '0.9.0' },
  hasBrowserRuntime: false,
  hasBrowserMcp: false,
  hasDocker: false,
  maxConcurrentInstances: 4,
  workingDirectories: [],
} as unknown as WorkerNodeCapabilities;

describe('an older worker that reports the removed Gemini CLI', () => {
  beforeEach(() => WorkerNodeRegistry._resetForTesting());

  it('passes the wire check and keeps its other CLI versions', () => {
    const parsed = NodeHeartbeatParamsSchema.parse({ nodeId: 'old', capabilities: OLDER_WORKER, activeInstances: 0 });
    // `cliVersions` falls back to undefined on any bad key, so a parse that only doesn't throw proves nothing.
    expect(parsed.capabilities.cliVersions?.claude).toBe('2.1.0');
  });

  it('is listed without it, on registering and on each heartbeat', () => {
    const registry = WorkerNodeRegistry.getInstance();
    registry.registerNode({ id: 'old', name: 'old', address: '', capabilities: OLDER_WORKER, status: 'connected', activeInstances: 0 });
    expect(registry.getNode('old')?.capabilities.supportedClis).toEqual(['claude', 'antigravity']);

    registry.updateHeartbeat('old', OLDER_WORKER);
    expect(registry.getNode('old')?.capabilities.supportedClis).toEqual(['claude', 'antigravity']);
  });
});
