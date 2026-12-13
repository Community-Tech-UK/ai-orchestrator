import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS } from '@contracts/channels';

type Handler = (event: unknown, payload: unknown) => Promise<{ success: boolean; data?: unknown; error?: { code: string; message: string } }>;
const handlers = vi.hoisted(() => new Map<string, Handler>());
const state = vi.hoisted(() => ({
  liveTest: true,
  tab: { nodeId: 'node-1', url: 'http://127.0.0.1:4567/fixture' } as { nodeId?: string; url: string } | undefined,
  testBrowser: 'running' as 'running' | undefined,
  installed: undefined as { claim: (profileId: string, targetId: string) => unknown } | undefined,
}));
const resetNodeConnection = vi.hoisted(() => vi.fn(() => true));

vi.mock('electron', () => ({ ipcMain: { handle: (channel: string, handler: Handler) => handlers.set(channel, handler) } }));
vi.mock('../../logging/logger', () => ({
  getLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() }),
}));
vi.mock('../../app/live-test-context', () => ({ isHarnessLiveTest: () => state.liveTest }));
vi.mock('../../browser-gateway/browser-gateway-service', () => ({
  getBrowserGatewayService: () => ({
    getSharedTabForLiveTest: () => state.tab,
    setLiveTestPressInterruption: (control: typeof state.installed) => { state.installed = control; },
  }),
}));
vi.mock('../../remote-node/worker-node-registry', () => ({
  getWorkerNodeRegistry: () => ({
    getNode: () => ({
      id: 'node-1', name: 'disposable',
      capabilities: { extensionRelay: { enabled: true, ...(state.testBrowser ? { testBrowser: { state: state.testBrowser } } : {}) } },
    }),
  }),
}));
vi.mock('../../remote-node/worker-node-connection', () => ({
  getWorkerNodeConnectionServer: () => ({ resetNodeConnection }),
}));

import {
  _resetLiveTestBrowserPressInterruptionForTesting,
  registerLiveTestBrowserPressInterruptionHandlers,
} from './live-test-browser-press-interruption-handlers';

const CHANNEL = IPC_CHANNELS.BROWSER_LIVE_TEST_PRESS_INTERRUPTION;
const call = (payload: unknown) => handlers.get(CHANNEL)!(null, payload);
const arm = { action: 'arm', profileId: 'p1', targetId: 't1' };

describe('live-test browser press interruption handlers', () => {
  beforeEach(() => {
    handlers.clear();
    resetNodeConnection.mockClear();
    state.liveTest = true;
    state.tab = { nodeId: 'node-1', url: 'http://127.0.0.1:4567/fixture' };
    state.testBrowser = 'running';
    state.installed = undefined;
  });
  afterEach(() => _resetLiveTestBrowserPressInterruptionForTesting());

  it('registers nothing and installs no gateway hook in an ordinary app', () => {
    state.liveTest = false;
    registerLiveTestBrowserPressInterruptionHandlers({});
    expect(handlers.size).toBe(0);
    expect(state.installed).toBeUndefined();
  });

  it('arms, reports and disarms through the one channel', async () => {
    registerLiveTestBrowserPressInterruptionHandlers({});
    expect(state.installed).toBeDefined();

    expect(await call({ action: 'status' })).toEqual({ success: true, data: null });
    expect(await call({ ...arm, delayMs: 25 })).toMatchObject({ success: true, data: { state: 'armed', nodeId: 'node-1', delayMs: 25 } });
    expect(await call({ action: 'status' })).toMatchObject({ success: true, data: { state: 'armed' } });
    expect(await call({ action: 'disarm' })).toMatchObject({ success: true, data: { state: 'disarmed' } });
  });

  it('turns a refusal into a plain error code and arms nothing', async () => {
    state.testBrowser = undefined;
    registerLiveTestBrowserPressInterruptionHandlers({});

    expect(await call(arm)).toMatchObject({
      success: false,
      error: { code: 'PRESS_INTERRUPTION_REFUSED', message: 'relay_not_test_owned' },
    });
    expect(await call({ action: 'status' })).toEqual({ success: true, data: null });
  });

  it('refuses a real site and a missing tab', async () => {
    registerLiveTestBrowserPressInterruptionHandlers({});
    state.tab = { nodeId: 'node-1', url: 'https://www.example.com/' };
    expect(await call(arm)).toMatchObject({ success: false, error: { message: 'tab_not_loopback_fixture' } });
    state.tab = undefined;
    expect(await call(arm)).toMatchObject({ success: false, error: { message: 'target_not_found' } });
  });

  it('refuses payloads that name anything else (a tab close, a node, an unknown action, a long delay)', async () => {
    registerLiveTestBrowserPressInterruptionHandlers({});
    for (const payload of [
      { ...arm, nodeId: 'node-9' },
      { ...arm, closeTab: true },
      { ...arm, delayMs: 2001 },
      { action: 'drop' },
      { action: 'status', profileId: 'p1' },
    ]) {
      expect((await call(payload)).success).toBe(false);
    }
    expect(resetNodeConnection).not.toHaveBeenCalled();
  });

  it('the installed hook cuts the armed node only when that tab is pressed and acknowledged', async () => {
    registerLiveTestBrowserPressInterruptionHandlers({});
    await call(arm);

    expect(state.installed!.claim('p1', 'other-tab')).toBeUndefined();
    const claim = state.installed!.claim('p1', 't1') as { onReceived: () => void };
    expect(resetNodeConnection).not.toHaveBeenCalled();
    claim.onReceived();
    expect(resetNodeConnection).toHaveBeenCalledWith('node-1', expect.any(String));
  });
});
