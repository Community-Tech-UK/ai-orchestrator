import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS } from '@contracts/channels';

type Handler = (event: unknown, payload: unknown) => Promise<{ success: boolean; data?: unknown; error?: { code: string; message: string } }>;
const handlers = vi.hoisted(() => new Map<string, Handler>());
const liveTest = vi.hoisted(() => ({ on: false }));
const ui = vi.hoisted(() => ({
  appMenu: null as unknown,
  dockMenu: null as unknown,
  boxes: [] as unknown[],
  install: vi.fn(),
  answer: vi.fn(),
  sendAction: vi.fn(),
}));

vi.mock('electron', () => ({
  ipcMain: { handle: (channel: string, handler: Handler) => handlers.set(channel, handler) },
  Menu: { getApplicationMenu: () => ui.appMenu, sendActionToFirstResponder: ui.sendAction },
  app: { dock: { getMenu: () => ui.dockMenu } },
}));
vi.mock('../../logging/logger', () => ({
  getLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() }),
}));
vi.mock('../../app/live-test-context', () => ({ isHarnessLiveTest: () => liveTest.on }));
vi.mock('../../app/live-test-message-boxes', () => ({
  installLiveTestMessageBoxRecorder: ui.install,
  openLiveTestMessageBoxes: () => ui.boxes,
  answerLiveTestMessageBox: ui.answer,
}));
const alerts = vi.hoisted(() => ({ install: vi.fn(), click: vi.fn() }));
vi.mock('../../app/live-test-desktop-alerts', () => ({
  installLiveTestDesktopAlertRecorder: alerts.install,
  clickLiveTestNotification: alerts.click,
  liveTestNotifications: () => [{ id: 'alert-1', title: 'Session A needs you' }],
  liveTestOverlayChanges: () => [{ description: '1 thing needs you', icon: true, at: 1 }],
}));
const socket = vi.hoisted(() => ({ start: vi.fn() }));
vi.mock('../../app/live-test-native-ui-socket', () => ({ startLiveTestNativeUiSocket: socket.start }));

import { registerLiveTestNativeUiHandler } from './live-test-native-ui-handlers';

interface FakeItem { label: string; type: string; enabled: boolean; visible: boolean; role?: string; accelerator?: string; click: ReturnType<typeof vi.fn>; submenu?: { items: FakeItem[] } }
const item = (label: string, extra: Partial<FakeItem> = {}): FakeItem => ({ label, type: 'normal', enabled: true, visible: true, click: vi.fn(), ...extra });

describe('live-test native UI handler', () => {
  const reload = item('Reload', { accelerator: 'CmdOrCtrl+R' });
  const disabled = item('Toggle Developer Tools', { enabled: false });
  const pause = item('Pause for restart…');
  const window = {
    isDestroyed: () => false, isVisible: () => true, isMinimized: () => false, isFocused: () => true,
    minimize: vi.fn(), restore: vi.fn(), hide: vi.fn(), show: vi.fn(), close: vi.fn(),
  };
  let current: unknown = window;
  const windowManager = { getMainWindow: () => current } as never;
  const call = (payload: unknown) => handlers.get(IPC_CHANNELS.LIVE_TEST_NATIVE_UI)!(null, payload);

  beforeEach(() => {
    handlers.clear();
    vi.clearAllMocks();
    liveTest.on = true;
    current = window;
    ui.boxes = [];
    ui.appMenu = { items: [item('View', { type: 'submenu', submenu: { items: [reload, item('', { type: 'separator' }), disabled] } })] };
    ui.dockMenu = { items: [pause] };
  });

  it('registers nothing and wraps no message boxes in an ordinary app', () => {
    liveTest.on = false;
    registerLiveTestNativeUiHandler({ windowManager });
    expect(handlers.size).toBe(0);
    expect(ui.install).not.toHaveBeenCalled();
    expect(alerts.install).not.toHaveBeenCalled();
    expect(socket.start).not.toHaveBeenCalled();
  });

  it('serves the same actions on the copy\'s socket', () => {
    registerLiveTestNativeUiHandler({ windowManager });
    expect(socket.start).toHaveBeenCalledOnce();
    const run = socket.start.mock.calls[0][0] as (payload: unknown) => { success: boolean; data?: { window?: unknown } };
    expect(run({ action: 'list' })).toMatchObject({ success: true, data: { window: { exists: true } } });
  });

  it('lists both menus, open message boxes, desktop alerts and the window state', async () => {
    registerLiveTestNativeUiHandler({ windowManager });
    expect(ui.install).toHaveBeenCalledOnce();
    expect(alerts.install).toHaveBeenCalledOnce();
    ui.boxes = [{ id: 'box-1', message: 'Restart?', attached: true }];
    const response = await call({ action: 'list' });
    expect(response).toMatchObject({
      success: true,
      data: {
        appMenu: [{ label: 'View', submenu: [{ label: 'Reload', accelerator: 'CmdOrCtrl+R', enabled: true }, { type: 'separator' }, { enabled: false }] }],
        dockMenu: [{ label: 'Pause for restart…' }],
        messageBoxes: [{ id: 'box-1', attached: true }],
        notifications: [{ id: 'alert-1', title: 'Session A needs you' }],
        taskbarOverlay: [{ description: '1 thing needs you', icon: true }],
        window: { exists: true, visible: true, minimized: false, focused: true },
      },
    });
  });

  it('runs a menu item through its own click, with or without the trailing ellipsis', async () => {
    registerLiveTestNativeUiHandler({ windowManager });
    expect(await call({ action: 'menu-click', menu: 'app', path: ['View', 'Reload'] })).toMatchObject({ success: true });
    expect(reload.click).toHaveBeenCalledOnce();
    expect(await call({ action: 'menu-click', menu: 'dock', path: ['Pause for restart'] })).toMatchObject({ success: true });
    expect(pause.click).toHaveBeenCalledOnce();
  });

  describe('built-in macOS items', () => {
    const quit = item('Quit Harness', { role: 'quit' });
    const forceReload = item('Force Reload', { role: 'forceReload' });
    const services = item('Speech', { role: 'startSpeaking' });
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;

    beforeEach(() => {
      Object.defineProperty(process, 'platform', { ...platform, value: 'darwin' });
      ui.appMenu = { items: [item('Harness', { type: 'submenu', submenu: { items: [quit, forceReload, services] } })] };
    });
    afterEach(() => Object.defineProperty(process, 'platform', platform));

    it('sends the Cocoa action for a role macOS handles, since its own click does nothing there', async () => {
      registerLiveTestNativeUiHandler({ windowManager });
      expect(await call({ action: 'menu-click', menu: 'app', path: ['Harness', 'Quit Harness'] })).toMatchObject({ success: true });
      expect(ui.sendAction).toHaveBeenCalledWith('terminate:');
      expect(quit.click).not.toHaveBeenCalled();
    });

    it('runs a role Electron handles itself through its own click', async () => {
      registerLiveTestNativeUiHandler({ windowManager });
      expect(await call({ action: 'menu-click', menu: 'app', path: ['Harness', 'Force Reload'] })).toMatchObject({ success: true });
      expect(forceReload.click).toHaveBeenCalledOnce();
      expect(ui.sendAction).not.toHaveBeenCalled();
    });

    it('refuses a built-in item it has no action for instead of reporting it clicked', async () => {
      registerLiveTestNativeUiHandler({ windowManager });
      const response = await call({ action: 'menu-click', menu: 'app', path: ['Harness', 'Speech'] });
      expect(response).toMatchObject({ success: false, error: { code: 'LIVE_TEST_NATIVE_UI_REFUSED' } });
      expect(response.error?.message).toContain('built-in macOS item (startSpeaking)');
      expect(services.click).not.toHaveBeenCalled();
      expect(ui.sendAction).not.toHaveBeenCalled();
    });
  });

  it.each([
    [['View', 'Zoom'], 'No menu item "Zoom" under "View"'],
    [['View', 'Toggle Developer Tools'], 'is disabled'],
    [['View'], 'opens a submenu'],
  ])('refuses %j without clicking anything', async (path, message) => {
    registerLiveTestNativeUiHandler({ windowManager });
    const response = await call({ action: 'menu-click', menu: 'app', path });
    expect(response).toMatchObject({ success: false, error: { code: 'LIVE_TEST_NATIVE_UI_REFUSED' } });
    expect(response.error?.message).toContain(message);
    expect(reload.click).not.toHaveBeenCalled();
  });

  it('refuses when there is no Dock menu', async () => {
    registerLiveTestNativeUiHandler({ windowManager });
    ui.dockMenu = null;
    expect((await call({ action: 'menu-click', menu: 'dock', path: ['Pause for restart'] })).error?.message).toBe('There is no Dock menu.');
  });

  it('answers a message box, and reports one that has gone', async () => {
    registerLiveTestNativeUiHandler({ windowManager });
    expect(await call({ action: 'dialog-answer', dialogId: 'box-1', button: 0 })).toMatchObject({ success: true });
    expect(ui.answer).toHaveBeenCalledWith('box-1', 0);
    ui.answer.mockImplementationOnce(() => { throw new Error('That message box is no longer open.'); });
    expect((await call({ action: 'dialog-answer', dialogId: 'box-1', button: 0 })).error?.message).toBe('That message box is no longer open.');
  });

  it('clicks a recorded notification, and reports why it cannot', async () => {
    registerLiveTestNativeUiHandler({ windowManager });
    expect(await call({ action: 'notification-click', notificationId: 'alert-1' })).toMatchObject({
      success: true, data: { clicked: 'alert-1', window: { exists: true } },
    });
    expect(alerts.click).toHaveBeenCalledExactlyOnceWith('alert-1');
    alerts.click.mockImplementationOnce(() => { throw new Error('That notification has no click action.'); });
    expect(await call({ action: 'notification-click', notificationId: 'alert-2' })).toMatchObject({
      success: false, error: { code: 'LIVE_TEST_NATIVE_UI_REFUSED', message: 'That notification has no click action.' },
    });
  });

  it('changes only the main window, and refuses when there is none', async () => {
    registerLiveTestNativeUiHandler({ windowManager });
    for (const operation of ['minimize', 'restore', 'hide', 'show', 'close'] as const) {
      expect(await call({ action: 'window', operation })).toMatchObject({ success: true, data: { operation } });
      expect(window[operation]).toHaveBeenCalledOnce();
    }
    current = null;
    expect((await call({ action: 'window', operation: 'show' })).error?.message).toContain('no open main window');
  });

  it.each([
    ['an unknown action', { action: 'press-key', key: 'r' }],
    ['an empty path', { action: 'menu-click', menu: 'app', path: [] }],
    ['an unknown menu', { action: 'menu-click', menu: 'tray', path: ['Quit'] }],
    ['a negative button', { action: 'dialog-answer', dialogId: 'box-1', button: -1 }],
    ['an empty notification id', { action: 'notification-click', notificationId: '' }],
    ['a click that names no notification', { action: 'notification-click' }],
    ['an unknown window operation', { action: 'window', operation: 'maximize' }],
    ['an unexpected field', { action: 'list', target: 'other-app' }],
    ['no payload', undefined],
  ])('refuses %s', async (_name, payload) => {
    registerLiveTestNativeUiHandler({ windowManager });
    const response = await call(payload);
    expect(response).toMatchObject({ success: false, error: { code: 'VALIDATION_FAILED' } });
  });
});
