import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const createAdapter = vi.hoisted(() => vi.fn());
vi.mock('../main/cli/adapters/adapter-factory', () => ({ createCliAdapter: createAdapter }));
import { LocalInstanceManager } from './local-instance-manager';
import { InstanceSpawnParamsSchema } from '../main/remote-node/rpc-schemas';
import { remoteSpawnMetadata } from '../main/remote-node/remote-spawn-metadata';
import { _resetLinearRunScopingForTesting, isInstanceLinearRun } from '../main/instance/lifecycle/linear-run-session-scoping';

function fakeAdapter(): EventEmitter {
  return Object.assign(new EventEmitter(), {
    spawn: vi.fn().mockResolvedValue(1), sendInput: vi.fn().mockResolvedValue(undefined), terminate: vi.fn().mockResolvedValue(undefined),
    interrupt: vi.fn(() => ({ status: 'already-idle' })), getName: () => 'fake', getSessionId: () => 'provider-session',
    getRuntimeCapabilities: () => ({ supportsResume: true, supportsForkSession: false, supportsNativeCompaction: false, supportsPermissionPrompts: false, supportsDeferPermission: false, selfManagedAutoCompaction: false }),
  });
}

const DIR = process.cwd();
let manager: LocalInstanceManager;
/** Whether the node considered the session a Linear run session at the moment its adapter was built. */
let markedWhenBuilt: boolean | undefined;

beforeEach(() => {
  vi.clearAllMocks();
  _resetLinearRunScopingForTesting();
  markedWhenBuilt = undefined;
  manager = new LocalInstanceManager([DIR]);
  createAdapter.mockImplementation((_cliType: string, options: { instanceId?: string }) => {
    markedWhenBuilt = isInstanceLinearRun(options.instanceId);
    return fakeAdapter();
  });
});
afterEach(async () => { await manager.terminateAll(); _resetLinearRunScopingForTesting(); });

const params = (over: Record<string, unknown> = {}) => ({ instanceId: 'wire-1', owningInstanceId: 'owner-1', cliType: 'claude' as const, workingDirectory: DIR, linearRun: true as const, ...over });

describe('LocalInstanceManager - a session with no Linear tools', () => {
  it('marks the session before its adapter is built, so this node\'s own Claude files decide the denials', async () => {
    await manager.spawn(params());
    expect(markedWhenBuilt).toBe(true);
    expect(isInstanceLinearRun('owner-1')).toBe(true);
    expect(createAdapter.mock.calls[0]![1]).toMatchObject({ instanceId: 'owner-1' });
  });

  it('marks nothing for an ordinary session', async () => {
    await manager.spawn(params({ linearRun: undefined }));
    expect(markedWhenBuilt).toBe(false);
    expect(isInstanceLinearRun('owner-1')).toBe(false);
  });

  it('ends the mark when the session ends, and sets it again when a hibernated session wakes', async () => {
    await manager.spawn(params());
    await manager.hibernate('wire-1');
    expect(isInstanceLinearRun('owner-1')).toBe(false);
    markedWhenBuilt = undefined;
    await manager.wake('wire-1');
    expect(markedWhenBuilt).toBe(true);
    await manager.terminate('wire-1');
    expect(isInstanceLinearRun('owner-1')).toBe(false);
  });

  it('ends the mark when the provider ends the session on its own', async () => {
    let adapter: EventEmitter | undefined;
    createAdapter.mockImplementationOnce(() => (adapter = fakeAdapter()));
    await manager.spawn(params());
    expect(isInstanceLinearRun('owner-1')).toBe(true);
    adapter!.emit('exit', 0, null);
    expect(isInstanceLinearRun('owner-1')).toBe(false);
  });

  it('ends the mark of a spawn that fails', async () => {
    createAdapter.mockImplementationOnce((_cliType: string, options: { instanceId?: string }) => {
      markedWhenBuilt = isInstanceLinearRun(options.instanceId);
      return Object.assign(fakeAdapter(), { spawn: vi.fn().mockRejectedValue(new Error('claude is not signed in')) });
    });
    await expect(manager.spawn(params())).rejects.toThrow('claude is not signed in');
    expect(markedWhenBuilt).toBe(true);
    expect(isInstanceLinearRun('owner-1')).toBe(false);
  });

  it.each(['codex', 'gemini', 'copilot', 'opencode', 'grok'] as const)('refuses %s without building anything', async (cliType) => {
    await expect(manager.spawn(params({ cliType }))).rejects.toThrow("Only a Claude session can have Linear's tools taken away");
    expect(createAdapter).not.toHaveBeenCalled();
    expect(isInstanceLinearRun('owner-1')).toBe(false);
  });

  it('refuses a request with no owner id, which the denials would be keyed on', async () => {
    await expect(manager.spawn(params({ owningInstanceId: undefined }))).rejects.toThrow("Only a Claude session can have Linear's tools taken away");
    expect(createAdapter).not.toHaveBeenCalled();
  });

  it('keeps the flag on the wire from this controller to this worker', () => {
    const metadata = remoteSpawnMetadata({ instanceId: 'owner-1', linearRun: true }, false);
    expect(metadata).toMatchObject({ owningInstanceId: 'owner-1', linearRun: true });
    expect(remoteSpawnMetadata({ instanceId: 'owner-1' }, false)).not.toHaveProperty('linearRun');
    const wire = InstanceSpawnParamsSchema.parse({ instanceId: 'wire-1', cliType: 'claude', workingDirectory: DIR, ...metadata });
    expect(wire.linearRun).toBe(true);
    expect(InstanceSpawnParamsSchema.safeParse({ instanceId: 'wire-1', cliType: 'claude', workingDirectory: DIR, linearRun: false }).success).toBe(false);
  });
});
