import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS } from '@contracts/channels';
import type { InstanceManager } from '../../instance/instance-manager';

type Reply = { success: boolean; data?: unknown; error?: { code: string; message: string } };
type Handler = (event: unknown, payload: unknown) => Promise<Reply>;
const handlers = vi.hoisted(() => new Map<string, Handler>());
const liveTest = vi.hoisted(() => ({ dataPath: null as string | null }));

vi.mock('electron', () => ({ ipcMain: { handle: (channel: string, handler: Handler) => handlers.set(channel, handler) } }));
vi.mock('../../logging/logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() }) }));
vi.mock('../../app/live-test-context', () => ({
  isHarnessLiveTest: () => liveTest.dataPath !== null,
  harnessLiveTestDataPath: () => liveTest.dataPath,
}));
vi.mock('../../plan-queue/plan-queue-coordinator', () => ({ getPlanQueueCoordinator: () => ({}) }));
vi.mock('../../plan-queue/plan-queue-tool-operations', () => ({ createPlanQueueToolOperations: () => ({ isQueueInstance: () => true }) }));
vi.mock('../../plan-queue/plan-queue-livetest-fixture', () => ({ getPlanQueueLiveTestFixtures: () => ({ list: () => [] }) }));
vi.mock('../../plan-queue/plan-queue-livetest-child', () => ({ getLivetestChildService: () => ({ removeOwnedBy: async () => undefined }) }));

import { registerLiveTestChildCallHandlers } from './live-test-child-call-handlers';

const CHANNELS = [IPC_CHANNELS.LIVE_TEST_CHILD_CALLER_CREATE, IPC_CHANNELS.LIVE_TEST_CHILD_CALL, IPC_CHANNELS.LIVE_TEST_CHILD_CALLER_REMOVE, IPC_CHANNELS.LIVE_TEST_CHILD_ORPHAN];
const instanceManager = { getInstance: () => undefined, getAllInstances: () => [], createInstance: vi.fn(), terminateInstance: vi.fn() } as unknown as InstanceManager;
const invoke = (channel: string, payload: unknown) => handlers.get(channel)!(null, payload);
let dataPath: string;

beforeEach(() => {
  handlers.clear();
  dataPath = realpathSync(mkdtempSync(join(tmpdir(), 'aio-lt-child-call-handler-')));
  liveTest.dataPath = dataPath;
});
afterEach(() => {
  liveTest.dataPath = null;
  rmSync(dataPath, { recursive: true, force: true });
});

describe('live-test child call handlers', () => {
  it('register nothing in an ordinary app', () => {
    liveTest.dataPath = null;
    registerLiveTestChildCallHandlers({ instanceManager });
    expect(handlers.size).toBe(0);
  });

  it('register the four channels in a live-test copy', () => {
    registerLiveTestChildCallHandlers({ instanceManager });
    expect([...handlers.keys()].sort()).toEqual([...CHANNELS].sort());
  });

  it('refuse an untrusted sender before doing anything', async () => {
    const refusal = { success: false, error: { code: 'UNTRUSTED_SENDER', message: 'no', timestamp: 1 } };
    registerLiveTestChildCallHandlers({ instanceManager, ensureTrustedSender: () => refusal });
    expect(await invoke(IPC_CHANNELS.LIVE_TEST_CHILD_CALLER_CREATE, { fixtureId: '00000000-0000-4000-8000-000000000001', role: 'worker' })).toBe(refusal);
    expect(instanceManager.createInstance).not.toHaveBeenCalled();
  });

  it('answer a caller this copy did not make with a plain refusal', async () => {
    registerLiveTestChildCallHandlers({ instanceManager });
    expect(await invoke(IPC_CHANNELS.LIVE_TEST_CHILD_CALL, { callerInstanceId: 'prod-session', tool: 'start', args: { provider: 'codex', task: 'x' } }))
      .toMatchObject({ success: false, error: { code: 'LIVE_TEST_CHILD_CALL_REFUSED', message: expect.stringContaining('not made as a live-test child caller') } });
    expect(await invoke(IPC_CHANNELS.LIVE_TEST_CHILD_CALLER_REMOVE, { callerInstanceId: 'prod-session' }))
      .toMatchObject({ success: false, error: { code: 'LIVE_TEST_CHILD_CALLER_REMOVE_FAILED' } });
    expect(instanceManager.terminateInstance).not.toHaveBeenCalled();
  });

  it('accept a worker computer on a caller but still refuse a fixture this copy did not make, creating nothing', async () => {
    registerLiveTestChildCallHandlers({ instanceManager });
    expect(await invoke(IPC_CHANNELS.LIVE_TEST_CHILD_CALLER_CREATE, { fixtureId: '00000000-0000-4000-8000-000000000001', role: 'worker', nodeId: 'pc-worker' }))
      .toMatchObject({ success: false, error: { code: 'LIVE_TEST_CHILD_CALLER_CREATE_FAILED', message: expect.stringContaining('made no test queue run') } });
    expect(await invoke(IPC_CHANNELS.LIVE_TEST_CHILD_CALLER_CREATE, { fixtureId: '00000000-0000-4000-8000-000000000001', role: 'worker', nodeId: '' }))
      .toMatchObject({ success: false, error: { code: 'VALIDATION_FAILED' } });
    expect(instanceManager.createInstance).not.toHaveBeenCalled();
  });

  it('refuse a fixture this copy did not make and a malformed payload', async () => {
    registerLiveTestChildCallHandlers({ instanceManager });
    expect(await invoke(IPC_CHANNELS.LIVE_TEST_CHILD_CALLER_CREATE, { fixtureId: '00000000-0000-4000-8000-000000000001', role: 'worker' }))
      .toMatchObject({ success: false, error: { code: 'LIVE_TEST_CHILD_CALLER_CREATE_FAILED', message: expect.stringContaining('made no test queue run') } });
    expect(await invoke(IPC_CHANNELS.LIVE_TEST_CHILD_CALL, { callerInstanceId: 'c', tool: 'spawn_child' }))
      .toMatchObject({ success: false, error: { code: 'VALIDATION_FAILED' } });
  });

  it('make, read and clear a restart orphan through the orphan channel, and refuse a bad action or an untrusted sender', async () => {
    registerLiveTestChildCallHandlers({ instanceManager });
    expect(await invoke(IPC_CHANNELS.LIVE_TEST_CHILD_ORPHAN, { action: 'status' }))
      .toMatchObject({ success: true, data: { action: 'status', records: 0, children: [] } });
    expect(await invoke(IPC_CHANNELS.LIVE_TEST_CHILD_ORPHAN, { action: 'clear' })).toMatchObject({ success: true, data: { cleared: 0 } });
    expect(await invoke(IPC_CHANNELS.LIVE_TEST_CHILD_ORPHAN, { action: 'wipe' })).toMatchObject({ success: false, error: { code: 'VALIDATION_FAILED' } });
    expect(await invoke(IPC_CHANNELS.LIVE_TEST_CHILD_ORPHAN, { action: 'status', callerInstanceId: 'x' })).toMatchObject({ success: false, error: { code: 'VALIDATION_FAILED' } });
    liveTest.dataPath = null;
    expect(await invoke(IPC_CHANNELS.LIVE_TEST_CHILD_ORPHAN, { action: 'make' }))
      .toMatchObject({ success: false, error: { code: 'LIVE_TEST_CHILD_ORPHAN_FAILED', message: expect.stringContaining('live-test copy') } });
    expect(instanceManager.createInstance).not.toHaveBeenCalled();
  });

  it('refuse the orphan channel for an untrusted sender before doing anything', async () => {
    const refusal = { success: false, error: { code: 'UNTRUSTED_SENDER', message: 'no', timestamp: 1 } };
    registerLiveTestChildCallHandlers({ instanceManager, ensureTrustedSender: () => refusal });
    expect(await invoke(IPC_CHANNELS.LIVE_TEST_CHILD_ORPHAN, { action: 'make' })).toBe(refusal);
    expect(instanceManager.createInstance).not.toHaveBeenCalled();
  });
});
