import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import type { UnifiedSpawnOptions } from '../adapter-factory.types';
import type { WorkerNodeCapabilities } from '../../../../shared/types/worker-node.types';
import { LINEAR_RUN_REMOTE_REFUSAL } from '../../../../shared/utils/linear-run-session';

const mocks = vi.hoisted(() => ({
  sendRpc: vi.fn(),
  getConnection: vi.fn(),
  capabilities: undefined as Partial<WorkerNodeCapabilities> | undefined,
}));
vi.mock('../../../remote-node/worker-node-connection', () => ({
  getWorkerNodeConnectionServer: mocks.getConnection,
}));
vi.mock('../../../remote-node/worker-node-registry', () => {
  const registry = Object.assign(new EventEmitter(), {
    getNode: (nodeId: string) => (nodeId === 'worker-node' && mocks.capabilities
      ? { id: nodeId, capabilities: mocks.capabilities }
      : undefined),
  });
  return { getWorkerNodeRegistry: () => registry };
});

import { createCliAdapter } from '../adapter-factory';
import { RemoteCliAdapter } from '../remote-cli-adapter';
import { REMOTE_LINEAR_RUN_UNSUPPORTED } from '../remote-linear-run';
import { _resetLinearRunScopingForTesting, setInstanceLinearRun } from '../../../instance/lifecycle/linear-run-session-scoping';

const remoteLocation = { type: 'remote' as const, nodeId: 'worker-node' };
const baseOptions: UnifiedSpawnOptions = {
  instanceId: 'ticket-child',
  workingDirectory: 'C:\\work',
  sessionId: 'remote-child',
  accountRoute: { provider: 'claude', profileId: 'legacy', source: 'persisted', executionNodeId: 'worker-node' },
};

describe('adapter factory - a Linear run session on a worker node', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetLinearRunScopingForTesting();
    mocks.capabilities = undefined;
    mocks.sendRpc.mockResolvedValue({ instanceId: 'remote-child' });
    mocks.getConnection.mockReturnValue({ sendRpc: mocks.sendRpc, isNodeConnected: () => true });
  });
  afterEach(() => _resetLinearRunScopingForTesting());

  describe('on a worker that takes Linear\'s tools away itself', () => {
    beforeEach(() => {
      setInstanceLinearRun('ticket-child', true);
      mocks.capabilities = { platform: 'win32', claudeLinearRun: 1 };
    });

    it('sends Claude there with the flag, and the controller\'s own deny rules stay out of it', async () => {
      const adapter = createCliAdapter('claude', { ...baseOptions, disallowedTools: ['Bash'] }, remoteLocation);
      expect(adapter).toBeInstanceOf(RemoteCliAdapter);
      await (adapter as RemoteCliAdapter).spawn();
      const params = mocks.sendRpc.mock.calls[0][2] as Record<string, unknown>;
      expect(params).toMatchObject({ cliType: 'claude', owningInstanceId: 'ticket-child', linearRun: true });
      // This Mac cannot read the worker's Claude files, so it names none of its servers: the worker does.
      expect(params['disallowedTools']).toEqual(['Bash']);
    });

    it('sends the flag again on every later spawn of the same adapter (a restart or Compact)', async () => {
      const adapter = createCliAdapter('claude', baseOptions, remoteLocation) as RemoteCliAdapter;
      await adapter.spawn();
      await adapter.spawn();
      expect(mocks.sendRpc.mock.calls.map((call) => (call[2] as Record<string, unknown>)['linearRun'])).toEqual([true, true]);
    });

    it.each(['codex', 'gemini', 'copilot', 'cursor', 'opencode', 'grok', 'antigravity'] as const)(
      'still refuses %s, which a worker cannot take Linear\'s tools from',
      (cliType) => {
        expect(() => createCliAdapter(cliType, baseOptions, remoteLocation)).toThrow(/can't be used for Linear tickets|only run on this Mac/);
        expect(mocks.getConnection).not.toHaveBeenCalled();
      },
    );

    it('refuses at spawn time if the node re-registered on a build without it', async () => {
      const adapter = createCliAdapter('claude', baseOptions, remoteLocation) as RemoteCliAdapter;
      mocks.capabilities = { platform: 'win32' };
      await expect(adapter.spawn()).rejects.toThrow(REMOTE_LINEAR_RUN_UNSUPPORTED);
      expect(mocks.sendRpc).not.toHaveBeenCalled();
    });
  });

  describe('on a worker that does not advertise it', () => {
    it.each<Partial<WorkerNodeCapabilities> | undefined>([
      undefined,
      { platform: 'win32' },
      { platform: 'win32', claudeLinearRun: '1' as unknown as 1 },
      { platform: 'win32', claudeLinearRun: 2 as unknown as 1 },
    ])('refuses the session before any connection exists (%j)', (capabilities) => {
      setInstanceLinearRun('ticket-child', true);
      mocks.capabilities = capabilities;
      expect(() => createCliAdapter('claude', baseOptions, remoteLocation)).toThrow(REMOTE_LINEAR_RUN_UNSUPPORTED);
      expect(mocks.getConnection).not.toHaveBeenCalled();
    });
  });

  it('leaves an ordinary remote session alone: no flag, no change', async () => {
    mocks.capabilities = { platform: 'win32' };
    const adapter = createCliAdapter('claude', baseOptions, remoteLocation) as RemoteCliAdapter;
    await adapter.spawn();
    expect(mocks.sendRpc.mock.calls[0][2]).not.toHaveProperty('linearRun');
  });

  it('keeps the message for the providers it refuses readable', () => {
    expect(LINEAR_RUN_REMOTE_REFUSAL).toMatch(/only run on this Mac/);
  });
});
