import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS } from '@contracts/channels';

type Handler = (event: unknown, payload: unknown) => Promise<{ success: boolean; data?: unknown; error?: { code: string; message: string } }>;
const handlers = vi.hoisted(() => new Map<string, Handler>());
const liveTest = vi.hoisted(() => ({ on: false }));

vi.mock('electron', () => ({ ipcMain: { handle: (channel: string, handler: Handler) => handlers.set(channel, handler) } }));
vi.mock('../../logging/logger', () => ({
  getLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() }),
}));
vi.mock('../../app/live-test-context', () => ({ isHarnessLiveTest: () => liveTest.on }));

import { registerLiveTestPageZoomHandler } from './live-test-page-zoom-handlers';

describe('live-test page zoom handler', () => {
  let factor = 1;
  const setZoomFactor = vi.fn((value: number) => { factor = value; });
  const webContents = {
    setZoomFactor,
    getZoomFactor: () => factor,
    getZoomLevel: () => Math.log(factor) / Math.log(1.2),
    isDestroyed: () => false,
  };
  const mainWindow = { isDestroyed: () => false, webContents };
  let currentWindow: unknown = mainWindow;
  const windowManager = { getMainWindow: () => currentWindow } as never;

  const call = (payload: unknown) => handlers.get(IPC_CHANNELS.LIVE_TEST_PAGE_ZOOM)!(null, payload);

  beforeEach(() => {
    handlers.clear();
    factor = 1;
    setZoomFactor.mockClear();
    currentWindow = mainWindow;
    liveTest.on = true;
  });

  it('registers nothing in an ordinary app', () => {
    liveTest.on = false;
    registerLiveTestPageZoomHandler({ windowManager });
    expect(handlers.size).toBe(0);
  });

  it('sets the real zoom factor and reads it back, then resets to 100%', async () => {
    registerLiveTestPageZoomHandler({ windowManager });

    const set = await call({ action: 'set', factor: 2 });
    expect(set).toMatchObject({ success: true, data: { zoomFactor: 2 } });
    expect(setZoomFactor).toHaveBeenCalledWith(2);
    expect(await call({ action: 'get' })).toMatchObject({ success: true, data: { zoomFactor: 2 } });

    const reset = await call({ action: 'reset' });
    expect(reset).toMatchObject({ success: true, data: { zoomFactor: 1, zoomLevel: 0 } });
    expect(setZoomFactor).toHaveBeenLastCalledWith(1);
  });

  it('reads without changing anything', async () => {
    registerLiveTestPageZoomHandler({ windowManager });
    expect(await call({ action: 'get' })).toMatchObject({ success: true, data: { zoomFactor: 1 } });
    expect(setZoomFactor).not.toHaveBeenCalled();
  });

  it.each([
    ['below the range', { action: 'set', factor: 0.1 }],
    ['above the range', { action: 'set', factor: 6 }],
    ['not a number', { action: 'set', factor: '2' }],
    ['not finite', { action: 'set', factor: Number.POSITIVE_INFINITY }],
    ['no factor', { action: 'set' }],
    ['unknown action', { action: 'zoom', factor: 2 }],
    ['a factor on reset', { action: 'reset', factor: 2 }],
    ['a factor on get', { action: 'get', factor: 2 }],
    ['an unexpected field', { action: 'set', factor: 2, target: 'other-window' }],
    ['no payload', undefined],
  ])('refuses a payload %s and changes nothing', async (_name, payload) => {
    registerLiveTestPageZoomHandler({ windowManager });
    const response = await call(payload);
    expect(response.success).toBe(false);
    expect(response.error?.code).toBe('VALIDATION_FAILED');
    expect(setZoomFactor).not.toHaveBeenCalled();
    expect(factor).toBe(1);
  });

  it('accepts the limits of the range', async () => {
    registerLiveTestPageZoomHandler({ windowManager });
    expect(await call({ action: 'set', factor: 0.25 })).toMatchObject({ success: true, data: { zoomFactor: 0.25 } });
    expect(await call({ action: 'set', factor: 5 })).toMatchObject({ success: true, data: { zoomFactor: 5 } });
  });

  it.each([
    ['no window', null],
    ['a destroyed window', { isDestroyed: () => true, webContents }],
    ['destroyed page contents', { isDestroyed: () => false, webContents: { ...webContents, isDestroyed: () => true } }],
  ])('refuses with a plain reason when there is %s', async (_name, window) => {
    registerLiveTestPageZoomHandler({ windowManager });
    currentWindow = window;
    const response = await call({ action: 'set', factor: 2 });
    expect(response).toMatchObject({ success: false, error: { code: 'LIVE_TEST_NO_MAIN_WINDOW' } });
    expect(setZoomFactor).not.toHaveBeenCalled();
  });

  it('does nothing for an untrusted sender', async () => {
    const ensureTrustedSender = vi.fn(() => ({ success: false, error: { code: 'UNTRUSTED', message: 'no', timestamp: 0 } }));
    registerLiveTestPageZoomHandler({ windowManager, ensureTrustedSender });
    const response = await call({ action: 'set', factor: 2 });
    expect(response.error?.code).toBe('UNTRUSTED');
    expect(setZoomFactor).not.toHaveBeenCalled();
  });
});
