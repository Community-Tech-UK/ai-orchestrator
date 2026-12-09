import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS } from '@contracts/channels';
import type { Automation } from '../../../shared/types/automation.types';

type Result = { success: boolean; data?: Record<string, unknown>; error?: { code: string; message: string } };
type Handler = (event: unknown, payload: unknown) => Promise<Result>;
const handlers = vi.hoisted(() => new Map<string, Handler>());
const liveTest = vi.hoisted(() => ({ dataPath: null as string | null }));
const world = vi.hoisted(() => ({ automations: new Map<string, unknown>(), nodes: [] as { id: string; name: string }[], repository: false }));

vi.mock('electron', () => ({ ipcMain: { handle: (channel: string, handler: Handler) => handlers.set(channel, handler) } }));
vi.mock('../../logging/logger', () => ({
  getLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() }),
}));
vi.mock('../../app/live-test-context', () => ({
  isHarnessLiveTest: () => liveTest.dataPath !== null,
  harnessLiveTestDataPath: () => liveTest.dataPath,
}));
vi.mock('../../automations', () => ({ getAutomationStore: () => ({ get: async (id: string) => world.automations.get(id) ?? null }) }));
vi.mock('../../remote-node/worker-node-registry', () => ({
  getWorkerNodeRegistry: () => ({ getHealthyNodes: () => world.nodes }),
}));
vi.mock('../../core/config/settings-manager', () => ({ getSettingsManager: () => ({ get: () => undefined }) }));

import { _resetLiveTestTestMacForTesting } from '../../computers/live-test-test-mac';
import { registerLiveTestTestMacHandlers } from './live-test-test-mac-handlers';

describe('live-test test Mac handler', () => {
  let dataPath: string;
  let projectFolder: string;
  const call = (payload: unknown) => handlers.get(IPC_CHANNELS.LIVE_TEST_TEST_MAC)!(null, payload);
  const job = (action: Record<string, unknown>) => ({ id: 'job-1', action: { prompt: 'p', workingDirectory: projectFolder, ...action } }) as unknown as Automation;

  beforeEach(() => {
    handlers.clear();
    world.automations.clear();
    world.nodes = [];
    _resetLiveTestTestMacForTesting();
    dataPath = realpathSync(mkdtempSync(join(tmpdir(), 'aio-lt-test-mac-handler-')));
    projectFolder = realpathSync(mkdtempSync(join(tmpdir(), 'aio-lt-test-mac-project-')));
    liveTest.dataPath = dataPath;
    registerLiveTestTestMacHandlers();
  });
  afterEach(() => {
    liveTest.dataPath = null;
    rmSync(dataPath, { recursive: true, force: true });
    rmSync(projectFolder, { recursive: true, force: true });
  });

  it('registers nothing in an ordinary app', () => {
    handlers.clear();
    liveTest.dataPath = null;
    registerLiveTestTestMacHandlers();
    expect(handlers.size).toBe(0);
  });

  it('refuses a bad action, a bad worker name, extra fields and a mismatched field', async () => {
    for (const payload of [
      {}, { action: 'delete' }, { action: 'set' }, { action: 'set', nodeName: '' }, { action: 'set', nodeName: '../etc' },
      { action: 'set', nodeName: 'x'.repeat(65) }, { action: 'set', nodeName: 'ok', host: 'evil' }, { action: 'clear', nodeName: 'ok' },
      { action: 'status', automationId: '' }, { action: 'status', extra: 1 },
    ]) {
      expect(await call(payload), JSON.stringify(payload)).toMatchObject({ success: false, error: { code: 'VALIDATION_FAILED' } });
    }
    expect(existsSync(join(dataPath, 'live-test-remote-checks'))).toBe(false);
  });

  it('reports nothing, and reads no real file, until a stand-in is set', async () => {
    expect(await call({ action: 'status' })).toEqual({ success: true, data: { armed: false } });
    expect(await call({ action: 'status', automationId: 'job-1' })).toMatchObject({ success: false, error: { code: 'LIVE_TEST_TEST_MAC_NOT_ARMED' } });
  });

  it('sets a stand-in test Mac and says whether its worker is connected', async () => {
    const away = await call({ action: 'set', nodeName: 'ct-test-mac' });
    expect(away).toMatchObject({ success: true, data: { armed: true, useThisMac: false, workerConnected: false,
      testMachines: [{ host: 'live-test-stand-in', platform: 'darwin', nodeName: 'ct-test-mac' }] } });

    world.nodes = [{ id: 'n1', name: 'ct-test-mac' }];
    expect(await call({ action: 'status' })).toMatchObject({ success: true, data: { workerConnected: true } });
    world.nodes = [{ id: 'n2', name: 'some-other-computer' }];
    expect(await call({ action: 'status' })).toMatchObject({ success: true, data: { workerConnected: false } });
  });

  it('shows a form-made job going to the named worker, and one made by an agent never asking', async () => {
    world.nodes = [{ id: 'n1', name: 'ct-test-mac' }];
    await call({ action: 'set', nodeName: 'ct-test-mac' });
    world.automations.set('form', job({}));
    world.automations.set('agent', { ...job({ executionAuthority: { provider: 'claude' } }), id: 'agent' });

    expect(await call({ action: 'status', automationId: 'form' })).toMatchObject({ success: true, data: { placement: {
      prefersOtherComputer: true, rule: { onlyNodeIds: ['n1'] }, executionAuthority: false } } });
    expect(await call({ action: 'status', automationId: 'agent' })).toMatchObject({ success: true, data: { placement: {
      prefersOtherComputer: false, executionAuthority: true } } });
  });

  it('shows a job waiting for a worker that is away: it may use no computer, and has no reason to stay here', async () => {
    await call({ action: 'set', nodeName: 'ct-test-mac' });
    world.automations.set('form', job({}));

    const data = (await call({ action: 'status', automationId: 'form' })).data as { placement: { prefersOtherComputer: boolean; rule: Record<string, unknown> } };
    expect(data.placement.prefersOtherComputer).toBe(true);
    expect(data.placement.rule).toEqual({ onlyNodeIds: [] });
  });

  it('shows a job in a Git repository staying here, with the stated reason', async () => {
    const { mkdirSync } = await import('node:fs');
    mkdirSync(join(projectFolder, '.git'));
    world.nodes = [{ id: 'n1', name: 'ct-test-mac' }];
    await call({ action: 'set', nodeName: 'ct-test-mac' });
    world.automations.set('form', job({}));

    expect(await call({ action: 'status', automationId: 'form' })).toMatchObject({ success: true, data: { placement: {
      prefersOtherComputer: true, rule: { onlyNodeIds: [], stayHere: expect.stringContaining('Git repository') } } } });
  });

  it('says plainly when the automation is not in this copy', async () => {
    await call({ action: 'set', nodeName: 'ct-test-mac' });
    expect(await call({ action: 'status', automationId: 'missing' })).toMatchObject({ success: false, error: { code: 'AUTOMATION_NOT_FOUND' } });
  });

  it('clears the stand-in and is safe to clear twice', async () => {
    await call({ action: 'set', nodeName: 'ct-test-mac' });
    expect(await call({ action: 'clear' })).toEqual({ success: true, data: { armed: false } });
    expect(existsSync(join(dataPath, 'live-test-remote-checks'))).toBe(false);
    expect(await call({ action: 'status' })).toEqual({ success: true, data: { armed: false } });
    expect(await call({ action: 'clear' })).toEqual({ success: true, data: { armed: false } });
  });

  it('starts again from nothing after a restart: a stale stand-in folder is replaced, not trusted', async () => {
    await call({ action: 'set', nodeName: 'old-worker' });
    _resetLiveTestTestMacForTesting(); // the app restarted: the folder is still on disk, nothing is armed
    expect(await call({ action: 'status' })).toEqual({ success: true, data: { armed: false } });
    expect(await call({ action: 'set', nodeName: 'new-worker' })).toMatchObject({ success: true, data: { testMachines: [{ nodeName: 'new-worker' }] } });
  });
});
