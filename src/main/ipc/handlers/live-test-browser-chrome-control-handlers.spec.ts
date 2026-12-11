import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS } from '@contracts/channels';
import { LiveTestBrowserChromeControlPayloadSchema } from '@contracts/schemas/instance';
import { ChromeControlRefused } from '../../browser-gateway/browser-live-test-chrome-control';

type Handler = (event: unknown, payload: unknown) => Promise<{ success: boolean; data?: unknown; error?: { code: string; message: string } }>;
const handlers = vi.hoisted(() => new Map<string, Handler>());
const liveTest = vi.hoisted(() => ({ on: false }));

vi.mock('electron', () => ({ ipcMain: { handle: (channel: string, handler: Handler) => handlers.set(channel, handler) } }));
vi.mock('../../logging/logger', () => ({
  getLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() }),
}));
vi.mock('../../app/live-test-context', () => ({ isHarnessLiveTest: () => liveTest.on }));

import { registerLiveTestBrowserChromeControlHandler } from './live-test-browser-chrome-control-handlers';

describe('live-test browser chrome control handler', () => {
  const closeTab = vi.fn();
  const stopServiceWorker = vi.fn();
  const standInFill = vi.fn();
  const call = (payload: unknown) => handlers.get(IPC_CHANNELS.LIVE_TEST_BROWSER_CHROME_CONTROL)!(null, payload);

  beforeEach(() => {
    handlers.clear();
    closeTab.mockReset();
    stopServiceWorker.mockReset();
    standInFill.mockReset();
    liveTest.on = true;
  });

  it('registers nothing in an ordinary app', () => {
    liveTest.on = false;
    registerLiveTestBrowserChromeControlHandler({ control: { closeTab, stopServiceWorker, standInFill } });
    expect(handlers.size).toBe(0);
  });

  it('routes close-tab and stop-service-worker to the control', async () => {
    closeTab.mockResolvedValue({ action: 'close-tab', nodeId: 'n1', closed: true });
    stopServiceWorker.mockResolvedValue({ action: 'stop-service-worker', nodeId: 'n1', stopped: true, runningStatus: 'stopped' });
    registerLiveTestBrowserChromeControlHandler({ control: { closeTab, stopServiceWorker, standInFill } });

    expect(await call({ action: 'close-tab', profileId: 'p', targetId: 't' })).toEqual({ success: true, data: { action: 'close-tab', nodeId: 'n1', closed: true } });
    expect(closeTab).toHaveBeenCalledWith({ action: 'close-tab', profileId: 'p', targetId: 't' });
    expect(await call({ action: 'stop-service-worker', nodeId: 'n1' })).toMatchObject({ success: true, data: { stopped: true } });
    expect(stopServiceWorker).toHaveBeenCalledWith({ action: 'stop-service-worker', nodeId: 'n1' });
  });

  it('routes stand-in-fill to the control and returns its result', async () => {
    standInFill.mockResolvedValue({ action: 'stand-in-fill', nodeId: 'n1', filled: true });
    registerLiveTestBrowserChromeControlHandler({ control: { closeTab, stopServiceWorker, standInFill } });
    expect(await call({ action: 'stand-in-fill', profileId: 'p', targetId: 't', selector: '#password' })).toEqual({
      success: true,
      data: { action: 'stand-in-fill', nodeId: 'n1', filled: true },
    });
    expect(standInFill).toHaveBeenCalledWith({ action: 'stand-in-fill', profileId: 'p', targetId: 't', selector: '#password' });
    expect(closeTab).not.toHaveBeenCalled();
    expect(stopServiceWorker).not.toHaveBeenCalled();
    standInFill.mockRejectedValue(new ChromeControlRefused('tab_not_loopback_fixture', 'live_origin'));
    expect(await call({ action: 'stand-in-fill', profileId: 'p', targetId: 't', selector: '#password' })).toMatchObject({
      success: false,
      error: { code: 'CHROME_CONTROL_REFUSED', message: 'chrome_control_refused:tab_not_loopback_fixture:live_origin' },
    });
  });

  it('answers a refusal with its reason and any other failure with the generic live-test error', async () => {
    registerLiveTestBrowserChromeControlHandler({ control: { closeTab, stopServiceWorker, standInFill } });
    closeTab.mockRejectedValue(new ChromeControlRefused('browser_not_test_owned'));
    expect(await call({ action: 'close-tab', profileId: 'p', targetId: 't' })).toMatchObject({
      success: false,
      error: { code: 'CHROME_CONTROL_REFUSED', message: 'chrome_control_refused:browser_not_test_owned' },
    });
    stopServiceWorker.mockRejectedValue(new Error('boom'));
    expect(await call({ action: 'stop-service-worker', nodeId: 'n1' })).toMatchObject({ success: false, error: { code: 'LIVE_TEST_BROWSER_CHROME_CONTROL_FAILED' } });
  });

  it('rejects an unknown action or extra fields before the control is reached', async () => {
    registerLiveTestBrowserChromeControlHandler({ control: { closeTab, stopServiceWorker, standInFill } });
    for (const bad of [{ action: 'navigate' }, { action: 'close-tab', profileId: 'p' }, { action: 'stop-service-worker', nodeId: 'n', url: 'x' }, { action: 'close-tab', profileId: 'p', targetId: 't', nodeId: 'n' }, { action: 'stand-in-fill', profileId: 'p', targetId: 't' }, { action: 'stand-in-fill', profileId: 'p', targetId: 't', selector: '#a', value: 'x' }, { action: 'stand-in-fill', profileId: 'p', targetId: 't', selector: '' }]) {
      expect(await call(bad)).toMatchObject({ success: false });
    }
    expect(closeTab).not.toHaveBeenCalled();
    expect(stopServiceWorker).not.toHaveBeenCalled();
    expect(standInFill).not.toHaveBeenCalled();
  });
});

describe('LiveTestBrowserChromeControlPayloadSchema', () => {
  it('accepts the three actions with the preload\'s auth token', () => {
    expect(LiveTestBrowserChromeControlPayloadSchema.safeParse({ action: 'close-tab', profileId: 'p', targetId: 't', ipcAuthToken: 'x' }).success).toBe(true);
    expect(LiveTestBrowserChromeControlPayloadSchema.safeParse({ action: 'stop-service-worker', nodeId: 'n', ipcAuthToken: 'x' }).success).toBe(true);
    expect(LiveTestBrowserChromeControlPayloadSchema.safeParse({ action: 'stand-in-fill', profileId: 'p', targetId: 't', selector: '#password', ipcAuthToken: 'x' }).success).toBe(true);
  });
});
