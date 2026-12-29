import { EventEmitter } from 'node:events';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MenuItemConstructorOptions } from 'electron';

type Listener = (...args: unknown[]) => void;

class FakeWebContents extends EventEmitter {
  static nextId = 1;
  readonly id = FakeWebContents.nextId++;
  url = '';
  loadFailure: Error | null = null;
  reload = vi.fn();
  getURL = (): string => this.url;
  getOSProcessId = (): number => 4242;
  setWindowOpenHandler = vi.fn();
  replaceMisspelling = vi.fn();
  session = { addWordToSpellCheckerDictionary: vi.fn() };
}

class FakeBrowserWindow extends EventEmitter {
  static created: FakeBrowserWindow[] = [];
  /** Makes the next window's first load fail with this error. */
  static firstLoadFailure: Error | null = null;
  static nextId = 1;
  readonly id = FakeBrowserWindow.nextId++;
  readonly webContents = new FakeWebContents();
  destroyed = false;
  loadFile = vi.fn(async (file: string) => this.load(`file://${file}`));
  loadURL = vi.fn(async (url: string) => this.load(url));
  setMenu = vi.fn();
  constructor() {
    super();
    FakeBrowserWindow.created.push(this);
    this.webContents.loadFailure = FakeBrowserWindow.firstLoadFailure;
    FakeBrowserWindow.firstLoadFailure = null;
  }
  private load(url: string): void {
    if (this.webContents.loadFailure) throw this.webContents.loadFailure;
    this.webContents.url = url;
  }
  isDestroyed = (): boolean => this.destroyed;
  destroy = (): void => { this.destroyed = true; this.emit('closed'); };
  visible = true;
  minimized = false;
  isVisible = (): boolean => this.visible;
  isMinimized = (): boolean => this.minimized;
  show = vi.fn(() => { this.visible = true; });
  focus = vi.fn();
  restore = vi.fn(() => { this.minimized = false; });
  isFocused = (): boolean => true;
  getBounds = () => ({ x: 0, y: 0, width: 100, height: 100 });
}

const mocks = vi.hoisted(() => ({
  app: { isPackaged: true, name: 'Harness', dock: undefined as unknown, getPath: () => '/tmp/harness-test' },
  menuTemplates: [] as MenuItemConstructorOptions[][],
  showMessageBox: vi.fn(async (..._args: unknown[]) => ({ response: 0 })),
  heartbeat: { forget: vi.fn(), hasBeatSince: vi.fn(() => false) },
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock('electron', () => ({
  app: mocks.app,
  // A getter: the factory is hoisted above the class definition, and is only read when a window is created.
  get BrowserWindow() { return FakeBrowserWindow; },
  dialog: { showMessageBox: mocks.showMessageBox },
  screen: { getPrimaryDisplay: () => ({ workAreaSize: { width: 1600, height: 1000 } }) },
  Menu: {
    buildFromTemplate: (template: MenuItemConstructorOptions[]) => { mocks.menuTemplates.push(template); return { popup: vi.fn() }; },
    setApplicationMenu: vi.fn(),
  },
  shell: { openExternal: vi.fn() },
  clipboard: { writeImage: vi.fn() },
  nativeImage: { createFromDataURL: vi.fn() },
  session: { defaultSession: { setPermissionCheckHandler: vi.fn(), setPermissionRequestHandler: vi.fn() } },
}));
vi.mock('./logging/logger', () => ({ getLogger: () => mocks.logger }));
vi.mock('./logging/renderer-heartbeat-monitor', () => ({
  getRendererHeartbeatMonitor: () => mocks.heartbeat,
  HIDDEN_HEARTBEAT_STALL_THRESHOLD_MS: 150_000,
}));
vi.mock('./core/config/settings-manager', () => ({ getSettingsManager: () => ({ get: vi.fn() }) }));
vi.mock('./event-bus/electron-window-transport', () => ({ ElectronWindowTransport: class {} }));
vi.mock('./event-bus/main-event-bus', () => ({
  getMainEventBus: () => ({ addTransport: vi.fn(), emitRendererEvent: vi.fn(), getSnapshotSeqForTransport: vi.fn() }),
}));
vi.mock('./notifications/notification-service', () => ({
  getNotificationService: () => ({ setOpenTargetHandler: vi.fn(), notify: vi.fn() }),
}));
vi.mock('./diagnostics/operator-artifact-exporter', () => ({
  OperatorArtifactExporter: { getInstance: () => ({ export: vi.fn(async () => ({ bundlePath: '/tmp/bundle.zip' })) }) },
}));

import { WindowManager } from './window-manager';
import { RECOVERY_DELAYS_MS } from './window-recovery';

const INDEX_PATH = path.join(__dirname, '../renderer/browser/index.html');
const originalPlatform = process.platform;

function setPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { value: platform, configurable: true });
}

function findItem(template: MenuItemConstructorOptions[], label: string): MenuItemConstructorOptions | undefined {
  for (const item of template) {
    if (item.label === label) return item;
    if (Array.isArray(item.submenu)) {
      const found = findItem(item.submenu, label);
      if (found) return found;
    }
  }
  return undefined;
}

describe('WindowManager window recovery', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    setPlatform('darwin');
    mocks.app.isPackaged = true;
    vi.stubEnv('NODE_ENV', 'production');
    FakeBrowserWindow.created = [];
    mocks.menuTemplates = [];
    mocks.showMessageBox.mockClear();
    mocks.heartbeat.forget.mockClear();
  });

  afterEach(() => {
    setPlatform(originalPlatform);
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  async function createWindow(): Promise<{ manager: WindowManager; window: FakeBrowserWindow }> {
    const manager = new WindowManager();
    await manager.createMainWindow();
    return { manager, window: FakeBrowserWindow.created.at(-1)! };
  }

  it('reloads the stored index.html even when the window URL has become the renderer directory', async () => {
    const { manager, window } = await createWindow();
    expect(window.loadFile).toHaveBeenCalledWith(INDEX_PATH);
    // What Angular's router does to the document URL with <base href="./">.
    window.webContents.url = `file://${path.dirname(INDEX_PATH)}/`;

    await manager.reloadAppDocument('test');

    expect(window.loadFile).toHaveBeenCalledTimes(2);
    expect(window.loadFile).toHaveBeenLastCalledWith(INDEX_PATH);
    expect(window.webContents.reload).not.toHaveBeenCalled();
    expect(mocks.heartbeat.forget).toHaveBeenCalledWith(window.webContents.id);
  });

  it('uses the dev server URL in development', async () => {
    mocks.app.isPackaged = false;
    vi.stubEnv('PORT', '4999');
    const { manager, window } = await createWindow();
    await manager.reloadAppDocument('test');
    expect(window.loadURL).toHaveBeenCalledTimes(2);
    expect(window.loadURL).toHaveBeenLastCalledWith('http://localhost:4999');
    expect(window.loadFile).not.toHaveBeenCalled();
  });

  it.each(['killed', 'crashed', 'oom'])('reloads the app document after a %s renderer', async (reason) => {
    const { window } = await createWindow();
    window.webContents.emit('render-process-gone', {}, { reason, exitCode: 15 });
    await vi.advanceTimersByTimeAsync(RECOVERY_DELAYS_MS[0]);
    expect(window.loadFile).toHaveBeenCalledTimes(2);
    expect(window.loadFile).toHaveBeenLastCalledWith(INDEX_PATH);
    expect(window.webContents.reload).not.toHaveBeenCalled();
  });

  it('holds a notification clicked after the page crashed until the recovered page is listening', async () => {
    const { manager, window } = await createWindow();
    const send = vi.spyOn(manager, 'sendToRenderer').mockImplementation(() => undefined);
    manager.openTarget.pageListening();
    window.webContents.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 5 });
    manager.openTarget.open({ instanceId: 'session-1' });
    expect(send).not.toHaveBeenCalled();
    manager.openTarget.pageListening();
    expect(send).toHaveBeenCalledExactlyOnceWith('notification:open-target', { instanceId: 'session-1' });
  });

  it('does not reload after a clean renderer exit', async () => {
    const { window } = await createWindow();
    window.webContents.emit('render-process-gone', {}, { reason: 'clean-exit', exitCode: 0 });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(window.loadFile).toHaveBeenCalledTimes(1);
  });

  it('retries main-frame load failures but ignores ERR_ABORTED and subframes', async () => {
    const { window } = await createWindow();
    const failLoad = (code: number, isMainFrame = true): void => {
      window.webContents.emit('did-fail-load', {}, code, 'error', 'file:///x', isMainFrame);
    };
    failLoad(-3);
    failLoad(-6, false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(window.loadFile).toHaveBeenCalledTimes(1);

    failLoad(-6);
    await vi.advanceTimersByTimeAsync(RECOVERY_DELAYS_MS[0]);
    expect(window.loadFile).toHaveBeenCalledTimes(2);
  });

  it('replaces the window once reloads are exhausted, then tells James when that fails too', async () => {
    const { manager, window } = await createWindow();
    window.webContents.loadFailure = Object.assign(new Error('ERR_FILE_NOT_FOUND'), { errno: -6 });
    window.webContents.emit('render-process-gone', {}, { reason: 'killed', exitCode: 15 });
    for (const delay of RECOVERY_DELAYS_MS) {
      await vi.advanceTimersByTimeAsync(delay);
      window.webContents.emit('did-fail-load', {}, -6, 'ERR_FILE_NOT_FOUND', 'file:///x', true);
    }
    await vi.advanceTimersByTimeAsync(0);

    expect(FakeBrowserWindow.created).toHaveLength(2);
    const replacement = FakeBrowserWindow.created[1];
    expect(replacement.loadFile).toHaveBeenCalledWith(INDEX_PATH);
    expect(window.destroyed).toBe(true);
    // The old window's close must not forget the replacement.
    expect(manager.getMainWindow()).toBe(replacement);
    expect(mocks.showMessageBox).not.toHaveBeenCalled();

    replacement.webContents.emit('did-fail-load', {}, -6, 'ERR_FILE_NOT_FOUND', 'file:///x', true);
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.showMessageBox).toHaveBeenCalledTimes(1);
    // Attached to the window: a parentless message box on macOS would block the main process until clicked.
    expect(mocks.showMessageBox.mock.calls[0][0]).toBe(replacement);
    expect(FakeBrowserWindow.created).toHaveLength(2);
  });

  it('does not fail start-up when a reload cuts the first load short', async () => {
    const manager = new WindowManager();
    // Stands in for Electron rejecting the first load with ERR_ABORTED when a reload starts a newer one.
    FakeBrowserWindow.firstLoadFailure = Object.assign(new Error('ERR_ABORTED'), { errno: -3 });
    await expect(manager.createMainWindow()).resolves.toBe(FakeBrowserWindow.created[0]);

    // A real failure still fails, so start-up reports it.
    FakeBrowserWindow.firstLoadFailure = Object.assign(new Error('ERR_FILE_NOT_FOUND'), { errno: -6 });
    await expect(manager.createMainWindow()).rejects.toThrow('ERR_FILE_NOT_FOUND');
  });

  it('hands a window whose page does not load at start-up to window recovery instead of failing', async () => {
    const manager = new WindowManager();
    const failure = Object.assign(new Error('ERR_FILE_NOT_FOUND'), { errno: -6 });
    FakeBrowserWindow.firstLoadFailure = failure;
    // Electron reports did-fail-load on the main frame and then rejects the load: one recovery attempt, not two.
    const loading = manager.openMainWindow();
    const window = FakeBrowserWindow.created[0];
    window.webContents.emit('did-fail-load', {}, -6, 'ERR_FILE_NOT_FOUND', 'file:///x', true);
    await expect(loading).resolves.toBeUndefined();
    expect(window.loadFile).toHaveBeenCalledTimes(1);

    window.webContents.loadFailure = null;
    await vi.advanceTimersByTimeAsync(RECOVERY_DELAYS_MS[0]);
    expect(window.loadFile).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(RECOVERY_DELAYS_MS[1]);
    expect(window.loadFile).toHaveBeenCalledTimes(2);
    expect(manager.getMainWindow()).toBe(window);
  });

  it('still fails when the window itself cannot be set up, which recovery could not fix', async () => {
    const manager = new WindowManager();
    // An error without Electron's numeric errno stands in for a fault while setting the window up.
    FakeBrowserWindow.firstLoadFailure = new Error('bad menu template');
    await expect(manager.openMainWindow()).rejects.toThrow('bad menu template');
  });

  it('opens no window for a reload or a dialog before start-up has opened the first one', async () => {
    const manager = new WindowManager();
    await expect(manager.reloadMainWindow('owner-cli:reload-window')).rejects.toThrow('Harness is still starting');
    await expect(manager.windowForDialog()).resolves.toBeNull();
    expect(FakeBrowserWindow.created).toHaveLength(0);
  });

  it('gives dialogs a visible window to attach to, opening one when there is none', async () => {
    const { manager, window } = await createWindow();
    window.visible = false;
    window.minimized = true;
    await expect(manager.windowForDialog()).resolves.toBe(window);
    expect(window.restore).toHaveBeenCalled();
    expect(window.show).toHaveBeenCalled();

    window.destroy();
    const opened = await manager.windowForDialog();
    expect(FakeBrowserWindow.created).toHaveLength(2);
    expect(opened).toBe(FakeBrowserWindow.created[1]);
    expect(opened).toBe(manager.getMainWindow());
  });

  it('View menu Reload and Force Reload load the app document instead of reloading the URL', async () => {
    const { window } = await createWindow();
    const template = mocks.menuTemplates.at(-1)!;
    const reloadItem = findItem(template, 'Reload');
    const forceItem = findItem(template, 'Force Reload');
    expect(reloadItem?.accelerator).toBe('CmdOrCtrl+R');
    expect(forceItem?.accelerator).toBe('Shift+CmdOrCtrl+R');
    expect(JSON.stringify(template)).not.toMatch(/"role":"(reload|forceReload)"/);

    (reloadItem!.click as Listener)();
    (forceItem!.click as Listener)();
    await vi.advanceTimersByTimeAsync(0);
    expect(window.loadFile).toHaveBeenCalledTimes(3);
    expect(window.webContents.reload).not.toHaveBeenCalled();
  });

  it('closing the window cancels a scheduled reload, so the Dock window is not reloaded under it', async () => {
    const { manager, window } = await createWindow();
    window.webContents.emit('did-fail-load', {}, -6, 'ERR_FILE_NOT_FOUND', 'file:///x', true);
    window.destroy();
    await manager.createMainWindow();
    const dockWindow = FakeBrowserWindow.created.at(-1)!;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(dockWindow.loadFile).toHaveBeenCalledTimes(1);
    expect(window.loadFile).toHaveBeenCalledTimes(1);
  });

  it('reloadMainWindow opens a new window when there is none', async () => {
    const { manager, window } = await createWindow();
    window.destroy();
    expect(manager.getMainWindow()).toBeNull();
    await manager.reloadMainWindow('dock:reload-window');
    expect(FakeBrowserWindow.created).toHaveLength(2);
  });

  it('puts owner menu items after Settings in the macOS app menu', async () => {
    const manager = new WindowManager();
    manager.setOwnerMenuItems([{ label: 'Pause for restart…', click: vi.fn() }]);
    await manager.createMainWindow();
    const appMenu = mocks.menuTemplates.at(-1)![0].submenu as MenuItemConstructorOptions[];
    const labels = appMenu.map((item) => item.label ?? item.role ?? item.type);
    expect(labels.indexOf('Pause for restart…')).toBe(labels.indexOf('Settings…') + 2);
  });
});
