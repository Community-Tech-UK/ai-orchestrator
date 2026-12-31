import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS } from '@contracts/channels';
import type { InstanceManager } from '../../instance/instance-manager';

type Handler = (event: unknown, payload: unknown) => Promise<{ success: boolean; data?: Record<string, unknown>; error?: { code: string; message: string } }>;
const handlers = vi.hoisted(() => new Map<string, Handler>());
const liveTest = vi.hoisted(() => ({ dataPath: null as string | null }));

vi.mock('electron', () => ({ ipcMain: { handle: (channel: string, handler: Handler) => handlers.set(channel, handler) } }));
vi.mock('../../logging/logger', () => ({
  getLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() }),
}));
vi.mock('../../app/live-test-context', () => ({
  isHarnessLiveTest: () => liveTest.dataPath !== null,
  harnessLiveTestDataPath: () => liveTest.dataPath,
}));

import {
  _resetLiveTestCodexStandInFoldersForTesting,
  isLiveTestCodexStandInFolder,
  LIVE_TEST_CODEX_STAND_IN_REFUSAL,
  liveTestCodexStandInSpawn,
  MAX_LIVE_TEST_CODEX_STAND_INS,
  noteLiveTestCodexStandInSend,
} from '../../cli/adapters/live-test-codex-stand-in';
import {
  _resetLiveTestCodexStandInForTesting,
  registerLiveTestCodexStandInHandler,
} from './live-test-codex-stand-in-handlers';

async function reachable(port: number): Promise<boolean> {
  try {
    // Headers arriving is enough: the first stream is cut on purpose, so its body is not read.
    const response = await fetch(`http://127.0.0.1:${port}/v1/responses`, { method: 'POST', body: '{}', signal: AbortSignal.timeout(1000) });
    await response.body?.cancel();
    return true;
  } catch {
    return false;
  }
}

describe('live-test Codex stand-in handler', () => {
  let dataPath: string;
  let created = 0;
  const live = new Set<string>();
  const createInstance = vi.fn(async (config: { workingDirectory: string }) => {
    void config;
    const id = `instance-${++created}`;
    live.add(id);
    return { id };
  });
  const terminateInstance = vi.fn(async (id: string) => { live.delete(id); });
  const instanceManager = {
    createInstance,
    terminateInstance,
    getInstance: (id: string) => (live.has(id) ? { id } : undefined),
  } as unknown as InstanceManager;

  const call = (payload: unknown) => handlers.get(IPC_CHANNELS.LIVE_TEST_CODEX_STAND_IN)!(null, payload);
  const start = (extra: Record<string, unknown> = {}) => call({ action: 'start', ...extra });

  beforeEach(() => {
    handlers.clear();
    live.clear();
    created = 0;
    createInstance.mockClear();
    terminateInstance.mockClear();
    _resetLiveTestCodexStandInFoldersForTesting();
    _resetLiveTestCodexStandInForTesting();
    dataPath = realpathSync(mkdtempSync(join(tmpdir(), 'aio-lt-codex-stand-in-spec-')));
    liveTest.dataPath = dataPath;
  });
  afterEach(async () => {
    // Leave no server behind whatever a test did.
    for (const id of live) await call({ action: 'remove', instanceId: id }).catch(() => undefined);
    liveTest.dataPath = null;
    rmSync(dataPath, { recursive: true, force: true });
  });

  it('registers nothing in an ordinary app', () => {
    liveTest.dataPath = null;
    registerLiveTestCodexStandInHandler({ instanceManager });
    expect(handlers.size).toBe(0);
  });

  it('starts a non-YOLO Codex session in its own folder, on a loopback server that cuts the requested streams', async () => {
    registerLiveTestCodexStandInHandler({ instanceManager });
    const response = await start({ dropStreams: 2 });

    expect(response).toMatchObject({ success: true, data: { instanceId: 'instance-1' } });
    const config = createInstance.mock.calls[0]![0] as unknown as { workingDirectory: string; provider: string; yoloMode: boolean };
    expect(config.provider).toBe('codex');
    expect(config.yoloMode).toBe(false);
    expect(config.workingDirectory.startsWith(join(dataPath, 'codex-stand-in-'))).toBe(true);
    expect(existsSync(config.workingDirectory)).toBe(true);
    expect(isLiveTestCodexStandInFolder(config.workingDirectory)).toBe(true);

    const port = response.data!['port'] as number;
    expect(await call({ action: 'status', instanceId: 'instance-1' })).toMatchObject({
      success: true, data: { port, requests: 0, dropped: 0, completed: 0, sessionPresent: true },
    });
    await fetch(`http://127.0.0.1:${port}/v1/responses`, { method: 'POST', body: '{}' }).then((r) => r.text()).catch(() => undefined);
    expect(await call({ action: 'status', instanceId: 'instance-1' })).toMatchObject({ data: { requests: 1, dropped: 1 } });
  });

  it('arms a one-shot refusal only when asked, and status reads its counts', async () => {
    registerLiveTestCodexStandInHandler({ instanceManager });
    await start({ refuseFirstSend: true });
    await start();
    const folders = createInstance.mock.calls.map((callArgs) => (callArgs[0] as unknown as { workingDirectory: string }).workingDirectory);

    expect(await call({ action: 'status', instanceId: 'instance-1' })).toMatchObject({ data: { refusalArmed: true, sendAttempts: 0, refused: 0 } });
    expect(await call({ action: 'status', instanceId: 'instance-2' })).toMatchObject({ data: { refusalArmed: false } });
    expect(() => noteLiveTestCodexStandInSend(folders[0], undefined)).toThrow(LIVE_TEST_CODEX_STAND_IN_REFUSAL);
    expect(await call({ action: 'status', instanceId: 'instance-1' })).toMatchObject({ data: { refusalArmed: false, sendAttempts: 1, refused: 1 } });
    expect(await call({ action: 'status', instanceId: 'instance-2' })).toMatchObject({ data: { sendAttempts: 0, refused: 0 } });

    // Removing the session removes the fixture: nothing is left to refuse a later send in that folder.
    await call({ action: 'remove', instanceId: 'instance-1' });
    expect(() => noteLiveTestCodexStandInSend(folders[0], undefined)).not.toThrow();
  });

  it('records a to-do list only when asked: the tool is switched on and the server asks for it', async () => {
    registerLiveTestCodexStandInHandler({ instanceManager });
    const listed = await start({ dropStreams: 0, todoList: true });
    const plain = await start({ dropStreams: 0 });
    const folders = createInstance.mock.calls.map((callArgs) => (callArgs[0] as unknown as { workingDirectory: string }).workingDirectory);
    const reply = async (port: unknown) =>
      (await fetch(`http://127.0.0.1:${port as number}/v1/responses`, { method: 'POST', body: '{}' })).text();

    expect(liveTestCodexStandInSpawn(folders[0])!.configOverrides).toContain('tools.update_plan={enabled=true}');
    expect(liveTestCodexStandInSpawn(folders[1])!.configOverrides.join('\n')).not.toContain('update_plan');
    expect(await reply(listed.data!['port'])).toContain('"name":"update_plan"');
    expect(await reply(plain.data!['port'])).not.toContain('update_plan');

    await call({ action: 'remove', instanceId: 'instance-1' });
    expect(liveTestCodexStandInSpawn(folders[0])).toBeNull();
  });

  it('refuses a non-boolean todoList or caller-supplied list', async () => {
    registerLiveTestCodexStandInHandler({ instanceManager });
    for (const bad of [{ todoList: 'yes' }, { todoList: 1 }, { todoList: null }, { todoList: true, plan: [] }]) {
      expect((await start(bad)).success, JSON.stringify(bad)).toBe(false);
    }
    expect(createInstance).not.toHaveBeenCalled();
  });

  it('refuses a non-boolean refuseFirstSend', async () => {
    registerLiveTestCodexStandInHandler({ instanceManager });
    for (const refuseFirstSend of ['yes', 1, null]) expect((await start({ refuseFirstSend })).success).toBe(false);
    expect(createInstance).not.toHaveBeenCalled();
  });

  it('defaults to one cut stream and refuses a payload outside its schema', async () => {
    registerLiveTestCodexStandInHandler({ instanceManager });
    for (const bad of [
      { action: 'start', dropStreams: 11 },
      { action: 'start', dropStreams: -1 },
      { action: 'start', dropStreams: 1.5 },
      { action: 'start', workingDirectory: '/' },
      { action: 'start', provider: 'claude' },
      { action: 'status' },
      { action: 'elsewhere' },
    ]) {
      const response = await call(bad);
      expect(response.success, JSON.stringify(bad)).toBe(false);
    }
    expect(createInstance).not.toHaveBeenCalled();

    await start();
    const port = (await call({ action: 'status', instanceId: 'instance-1' })).data!['port'] as number;
    await fetch(`http://127.0.0.1:${port}/v1/responses`, { method: 'POST', body: '{}' }).then((r) => r.text()).catch(() => undefined);
    expect(await call({ action: 'status', instanceId: 'instance-1' })).toMatchObject({ data: { dropped: 1 } });
  });

  it('refuses a third session and leaves no server or folder behind for it', async () => {
    registerLiveTestCodexStandInHandler({ instanceManager });
    for (let i = 0; i < MAX_LIVE_TEST_CODEX_STAND_INS; i++) expect((await start()).success).toBe(true);
    const refused = await start();

    expect(refused.success).toBe(false);
    expect(createInstance).toHaveBeenCalledTimes(MAX_LIVE_TEST_CODEX_STAND_INS);
    const { readdirSync } = await import('node:fs');
    expect(readdirSync(dataPath).filter((name) => name.startsWith('codex-stand-in-'))).toHaveLength(MAX_LIVE_TEST_CODEX_STAND_INS);
  });

  it('cleans up its server and folder when the session cannot be created', async () => {
    registerLiveTestCodexStandInHandler({ instanceManager });
    createInstance.mockRejectedValueOnce(new Error('spawn failed'));
    const failed = await start();

    expect(failed.success).toBe(false);
    const { readdirSync } = await import('node:fs');
    expect(readdirSync(dataPath)).toEqual([]);
    // The slot is free again.
    expect((await start()).success).toBe(true);
  });

  it('removes the session, its server and its folder, and frees the slot', async () => {
    registerLiveTestCodexStandInHandler({ instanceManager });
    const started = await start();
    const port = started.data!['port'] as number;
    const folder = (createInstance.mock.calls[0]![0] as unknown as { workingDirectory: string }).workingDirectory;
    expect(await reachable(port)).toBe(true);

    expect(await call({ action: 'remove', instanceId: 'instance-1' })).toEqual({ success: true });
    expect(terminateInstance).toHaveBeenCalledWith('instance-1', false);
    expect(existsSync(folder)).toBe(false);
    expect(isLiveTestCodexStandInFolder(folder)).toBe(false);
    expect(await reachable(port)).toBe(false);
    expect(await call({ action: 'status', instanceId: 'instance-1' })).toMatchObject({ success: false, error: { code: 'NOT_A_LIVE_TEST_CODEX_STAND_IN' } });
  });

  it('still cleans up when the session was already closed some other way (stale ownership)', async () => {
    registerLiveTestCodexStandInHandler({ instanceManager });
    const started = await start();
    live.delete('instance-1');
    expect(await call({ action: 'status', instanceId: 'instance-1' })).toMatchObject({ data: { sessionPresent: false } });

    expect(await call({ action: 'remove', instanceId: 'instance-1' })).toEqual({ success: true });
    expect(terminateInstance).not.toHaveBeenCalled();
    expect(await reachable(started.data!['port'] as number)).toBe(false);
  });

  it('cleans up even when stopping the session fails', async () => {
    registerLiveTestCodexStandInHandler({ instanceManager });
    const started = await start();
    terminateInstance.mockRejectedValueOnce(new Error('terminate failed'));

    const removed = await call({ action: 'remove', instanceId: 'instance-1' });
    expect(removed.success).toBe(false);
    expect(await reachable(started.data!['port'] as number)).toBe(false);
    expect(await call({ action: 'remove', instanceId: 'instance-1' })).toMatchObject({ error: { code: 'NOT_A_LIVE_TEST_CODEX_STAND_IN' } });
  });

  it('refuses to read or remove a session this control did not make', async () => {
    registerLiveTestCodexStandInHandler({ instanceManager });
    live.add('someone-elses');
    for (const action of ['status', 'remove']) {
      expect(await call({ action, instanceId: 'someone-elses' })).toMatchObject({ success: false, error: { code: 'NOT_A_LIVE_TEST_CODEX_STAND_IN' } });
    }
    expect(terminateInstance).not.toHaveBeenCalled();
    expect(live.has('someone-elses')).toBe(true);
  });
});
