/**
 * Window Manager - Creates and manages Electron windows
 */

import { execFile } from 'child_process';
import * as fs from 'fs';
import { app, BrowserWindow, dialog, screen, Menu, shell, clipboard, nativeImage, session } from 'electron';
import type { WebContents } from 'electron';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { IPC_CHANNELS } from '@contracts/channels';
import { getLogger } from './logging/logger';
import { getSettingsManager } from './core/config/settings-manager';
import { ElectronWindowTransport } from './event-bus/electron-window-transport';
import { getMainEventBus, type MainEventBus } from './event-bus/main-event-bus';
import { userActionNoticeTitle } from './notifications/attention-notices';
import { USER_ACTION_DEFAULT_BODY } from './notifications/user-action-notification';
import type { UserActionRequest } from './orchestration/orchestration-handler.types';
import { NotificationOpenTarget } from './notifications/notification-open-target';
import { getNotificationService } from './notifications/notification-service';
import { isAppDocumentNavigation } from './window-navigation-policy';
import { getRendererHeartbeatMonitor, HIDDEN_HEARTBEAT_STALL_THRESHOLD_MS } from './logging/renderer-heartbeat-monitor';
import { BOOT_HEARTBEAT_TIMEOUT_MS, ERR_ABORTED, isAbortedLoadError, WindowRecoveryController, type WindowRecoveryReport } from './window-recovery';

const logger = getLogger('WindowManager');
const SAMPLE_DURATION_SECONDS = 5;
const SAMPLE_INTERVAL_MS = 10;

/** What the main window hosts. Resolved once: the window's current URL is not the app document (see reloadAppDocument). */
type AppDocument = { kind: 'url'; url: string } | { kind: 'file'; indexPath: string };

function resolveWindowIconPath(): string | undefined {
  if (process.platform === 'darwin') {
    return undefined;
  }

  const iconFileName = process.platform === 'win32' ? 'icon.ico' : 'icon.png';
  const candidates = [
    path.join(process.resourcesPath, iconFileName),
    path.join(__dirname, '../../build', iconFileName),
  ];

  return candidates.find((candidate) => fs.existsSync(candidate));
}

export class WindowManager {
  private mainWindow: BrowserWindow | null = null;
  /** Start-up opens the first window after every other start-up step; until then nothing else may open one. */
  private firstWindowOpened = false;
  readonly openTarget = new NotificationOpenTarget({
    getWindow: () => this.mainWindow,
    openWindow: async () => { if (this.firstWindowOpened) await this.openMainWindow(); },
    send: (target) => this.sendToRenderer(IPC_CHANNELS.NOTIFICATION_OPEN_TARGET, target),
  });
  private isDev: boolean;
  private sampleCaptureInFlight = new Set<number>();
  private readonly mainEventBus: MainEventBus;
  private readonly electronWindowTransport: ElectronWindowTransport;
  private readonly appDocument: AppDocument;
  private readonly appUrl: string;
  private readonly recovery: WindowRecoveryController;
  private ownerMenuItems: Electron.MenuItemConstructorOptions[] = [];

  constructor() {
    this.isDev = process.env['NODE_ENV'] === 'development' || !app.isPackaged;
    if (this.isDev) {
      // Development: the Angular dev server.
      this.appDocument = { kind: 'url', url: `http://localhost:${process.env['PORT'] || '4567'}` };
      this.appUrl = this.appDocument.url;
    } else {
      const indexPath = path.join(__dirname, '../renderer/browser/index.html');
      this.appDocument = { kind: 'file', indexPath };
      this.appUrl = pathToFileURL(indexPath).href;
    }
    this.recovery = new WindowRecoveryController({
      reload: (reason) => this.reloadAppDocument(reason),
      recreate: () => this.recreateMainWindow(),
      giveUp: () => this.showRecoveryFailedDialog(),
      hasBeatSince: (since) => {
        const window = this.mainWindow;
        return !!window && !window.isDestroyed() && getRendererHeartbeatMonitor().hasBeatSince(window.webContents.id, since);
      },
      bootTimeoutMs: () => {
        const window = this.mainWindow;
        // A hidden window's timers are throttled, so its renderer gets the hidden stall allowance.
        return window && !window.isDestroyed() && window.isVisible() && !window.isMinimized()
          ? BOOT_HEARTBEAT_TIMEOUT_MS : HIDDEN_HEARTBEAT_STALL_THRESHOLD_MS;
      },
      writeReport: (report) => this.writeCrashArtifact(report),
    });
    this.mainEventBus = getMainEventBus();
    this.electronWindowTransport = new ElectronWindowTransport(() => this.mainWindow?.webContents);
    this.mainEventBus.addTransport(this.electronWindowTransport);
    getNotificationService().setOpenTargetHandler(target => this.openTarget.open(target));
  }

  async createMainWindow(): Promise<BrowserWindow> {
    const { width, height } = screen.getPrimaryDisplay().workAreaSize;
    const isMac = process.platform === 'darwin';
    this.firstWindowOpened = true;

    this.mainWindow = new BrowserWindow({
      width: Math.min(1400, width * 0.9),
      height: Math.min(900, height * 0.9),
      minWidth: 800,
      minHeight: 600,
      title: 'Harness',
      icon: resolveWindowIconPath(),

      // Native appearance - hiddenInset shows traffic lights, hides title
      titleBarStyle: isMac ? 'hiddenInset' : 'hidden',
      titleBarOverlay: !isMac
        ? {
            color: '#1a1a2e',
            symbolColor: '#e4e4e7',
            height: 40
          }
        : undefined,
      trafficLightPosition: isMac ? { x: 16, y: 16 } : undefined,

      // Visual
      backgroundColor: '#1a1a2e',
      vibrancy: isMac ? 'under-window' : undefined,
      visualEffectState: isMac ? 'active' : undefined,
      transparent: false,

      // Hide default menu bar on Windows/Linux
      autoHideMenuBar: !isMac,

      // On macOS, hiddenInset provides a frameless look with traffic lights.
      // On Windows/Linux, titleBarOverlay provides native window controls,
      // but requires frame:true (the default) to work — frame:false disables drag.
      frame: !isMac ? true : false,

      webPreferences: {
        preload: path.join(__dirname, '../preload/preload.js'),
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        devTools: this.isDev
      }
    });

    this.attachWindowDiagnostics(this.mainWindow);
    this.configurePermissions();

    // Remove menu bar entirely on Windows/Linux for cleaner look
    if (!isMac) {
      this.mainWindow.setMenu(null);
    } else {
      // Create a proper macOS menu
      this.createMacMenu();
    }

    // Handle window closed. Recovery can replace the window, so only forget it if it is still the main one.
    const window = this.mainWindow;
    window.on('closed', () => {
      if (this.mainWindow !== window) return;
      this.mainWindow = null;
      this.recovery.windowClosed();
    });

    // Show context menu on right-click (Electron doesn't show one by default)
    this.mainWindow.webContents.on('context-menu', (_event, params) => {
      const menuItems: Electron.MenuItemConstructorOptions[] = [];
      const webContents = this.mainWindow?.webContents;

      // Spelling suggestions for the misspelled word under the cursor.
      // Chromium underlines the word (spellcheck is on by default), but the
      // suggestions only appear if we add them to the menu ourselves.
      if (params.misspelledWord && webContents) {
        if (params.dictionarySuggestions.length > 0) {
          for (const suggestion of params.dictionarySuggestions) {
            menuItems.push({
              label: suggestion,
              click: () => webContents.replaceMisspelling(suggestion)
            });
          }
        } else {
          menuItems.push({ label: 'No spelling suggestions', enabled: false });
        }
        menuItems.push({
          label: 'Add to Dictionary',
          click: () =>
            webContents.session.addWordToSpellCheckerDictionary(params.misspelledWord)
        });
        menuItems.push({ type: 'separator' });
      }

      if (params.mediaType === 'image' && params.srcURL) {
        menuItems.push({
          label: 'Copy Image',
          click: () => {
            const image = nativeImage.createFromDataURL(params.srcURL);
            clipboard.writeImage(image);
          }
        });
      }

      if (params.selectionText) {
        menuItems.push(
          { role: 'copy' },
        );
      }

      if (params.isEditable) {
        menuItems.push(
          { role: 'cut' },
          { role: 'copy' },
          { role: 'paste' },
          { role: 'selectAll' },
        );
      }

      if (menuItems.length > 0) {
        const contextMenu = Menu.buildFromTemplate(menuItems);
        contextMenu.popup();
      }
    });

    // Keep the window on the app document. Any cross-document navigation,
    // including a relative link resolved against the file:// base URL, would
    // replace the whole UI with a blank error page.
    this.mainWindow.webContents.on('will-navigate', (event, url) => {
      if (!isAppDocumentNavigation(url, this.appUrl)) {
        event.preventDefault();
        logger.warn('Blocked main window navigation away from the app', { url });
      }
    });

    // Open external links in default browser
    this.mainWindow.webContents.setWindowOpenHandler(({ url }) => {
      if (url.startsWith('http://') || url.startsWith('https://')) {
        void shell.openExternal(url);
      }
      return { action: 'deny' };
    });

    // Load last, so a failing first load still has every handler above. A load cut short by a newer one is no failure.
    await this.loadAppDocument(window).catch((error: unknown) => { if (!isAbortedLoadError(error)) throw error; });
    return window;
  }

  /** Start-up and Dock opening: a page that does not load goes to window recovery (quitting would stop every session). */
  async openMainWindow(): Promise<void> {
    try {
      await this.createMainWindow();
    } catch (error) {
      // Electron's load errors carry a numeric errno; anything else is a fault in setting the window up, still fatal.
      if (typeof (error as { errno?: unknown } | null)?.errno !== 'number') throw error;
      if (!this.mainWindow || this.mainWindow.isDestroyed()) return void logger.info('Window closed during its first load');
      logger.warn('The window did not load; window recovery takes over', { error: String(error) });
      this.recovery.requestRecovery('first-load-failed', String(error));
    }
  }

  /**
   * Loads the app document into the main window, creating a window if there is none. This is the only way the
   * window is reloaded: `webContents.reload()` reloads the current URL, and Angular's router rewrites that to the
   * renderer directory (`<base href="./">` plus path routing), which does not load.
   */
  async reloadAppDocument(reason: string): Promise<void> {
    const window = this.mainWindow;
    if (!window || window.isDestroyed()) {
      logger.info('No main window to reload; creating one', { reason });
      await this.createMainWindow();
      return;
    }
    logger.info('Loading the app document into the main window', { reason, previousUrl: window.webContents.getURL() });
    // The old renderer's beats must not count as the new one checking in.
    getRendererHeartbeatMonitor().forget(window.webContents.id);
    await this.loadAppDocument(window);
  }

  /** James asked for the window back (View menu, Dock menu). Starts window recovery with a full retry budget. */
  async reloadMainWindow(reason: string): Promise<void> {
    // A window opened now would be orphaned by start-up's own, and would call IPC handlers not yet registered.
    if (!this.firstWindowOpened) throw new Error('Harness is still starting. It opens the window when it is ready.');
    await this.recovery.reloadNow(reason);
  }

  /** The window dialogs attach to, opened and shown if need be (on macOS a parentless dialog blocks the main process). */
  async windowForDialog(): Promise<BrowserWindow | null> {
    if (!this.firstWindowOpened) return null;
    if (!this.mainWindow || this.mainWindow.isDestroyed()) await this.reloadMainWindow('a dialog needs a window');
    const window = this.mainWindow;
    if (!window || window.isDestroyed()) return null;
    // A security question has to be seen, and a sheet on a hidden or minimised window is not.
    if (window.isMinimized()) window.restore();
    if (!window.isVisible()) window.show();
    return window;
  }

  /** Extra items for the macOS app menu, placed after Settings. Owned by the owner pause controls. */
  setOwnerMenuItems(items: Electron.MenuItemConstructorOptions[]): void {
    this.ownerMenuItems = items;
    if (process.platform === 'darwin' && this.mainWindow) this.createMacMenu();
  }

  private loadAppDocument(window: BrowserWindow): Promise<void> {
    this.openTarget.pageGone();
    return this.appDocument.kind === 'url' ? window.loadURL(this.appDocument.url) : window.loadFile(this.appDocument.indexPath);
  }

  /** Same path as clicking the Dock icon with no window: a new window, then the dead one is closed. */
  private async recreateMainWindow(): Promise<void> {
    const previous = this.mainWindow;
    try {
      // Create first: on Windows and Linux closing the last window quits Harness.
      await this.createMainWindow();
      logger.warn('Replaced the main window during recovery');
    } finally {
      if (previous && !previous.isDestroyed() && previous !== this.mainWindow) previous.destroy();
    }
  }

  private showRecoveryFailedDialog(): void {
    const parent = this.mainWindow;
    // Attached to the blank window: a macOS dialog with no parent would block the main process, and the work with it.
    if (!parent || parent.isDestroyed()) return void logger.warn('No window to show the window recovery message on');
    const detail = process.platform === 'darwin'
      ? 'Your sessions and queue runs are still running. To get the window back, choose "Reload window" from the Harness menu or from the Harness icon in the Dock, or close this window and click the Harness icon in the Dock.'
      : 'Your sessions and queue runs are still running. Quit Harness and open it again to get the window back.';
    parent.show();
    void dialog.showMessageBox(parent, {
      type: 'warning', title: 'Harness', message: 'The Harness window could not be brought back.', detail, buttons: ['OK'],
    }).catch((error: unknown) => {
      logger.error('Could not show the window recovery dialog', error instanceof Error ? error : undefined);
    });
  }

  /** Auto-writes a redacted crash artefact so crashes are captured even when James never exports one. */
  private writeCrashArtifact(windowRecovery?: WindowRecoveryReport): void {
    // Import lazily to avoid a circular reference at module load time.
    void import('./diagnostics/operator-artifact-exporter').then(({ OperatorArtifactExporter }) => {
      return OperatorArtifactExporter.getInstance().export({ force: true }, windowRecovery ? { windowRecovery } : {});
    }).then((result) => {
      logger.info('Auto-wrote crash artifact after renderer crash', { bundlePath: result.bundlePath, recoveryOutcome: windowRecovery?.outcome });
    }).catch((err: unknown) => {
      logger.warn('Failed to auto-write crash artifact', {
        error: err instanceof Error ? err.message : String(err),
      });
    });
  }

  private configurePermissions(): void {
    const isAllowedAppOrigin = (url: string): boolean =>
      url.startsWith('file://') || url.startsWith('http://localhost:');
    const isMainWindowContents = (webContents: WebContents | null): boolean =>
      Boolean(webContents && this.mainWindow?.webContents.id === webContents.id);
    const allowsSanitizedClipboardWrite = (permission: string): boolean =>
      permission === 'clipboard-sanitized-write';

    session.defaultSession.setPermissionCheckHandler((webContents, permission, requestingOrigin) => {
      return Boolean(
        isMainWindowContents(webContents)
        && isAllowedAppOrigin(requestingOrigin)
        && allowsSanitizedClipboardWrite(permission)
      );
    });

    session.defaultSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
      const isMainWindow = this.mainWindow?.webContents.id === webContents.id;
      const url = details.requestingUrl || webContents.getURL();
      const isAllowedOrigin =
        isAllowedAppOrigin(url);
      if (isMainWindow && isAllowedOrigin && allowsSanitizedClipboardWrite(permission)) {
        callback(true);
        return;
      }

      const mediaTypes =
        permission === 'media' && 'mediaTypes' in details && Array.isArray(details.mediaTypes)
          ? details.mediaTypes
          : [];
      const wantsAudioOnly =
        permission === 'media' &&
        (mediaTypes.length === 0 || mediaTypes.includes('audio')) &&
        !mediaTypes.includes('video');

      callback(Boolean(isMainWindow && isAllowedOrigin && wantsAudioOnly));
    });
  }

  private attachWindowDiagnostics(window: BrowserWindow): void {
    window.on('unresponsive', () => {
      const diagnostics = this.getWindowDiagnostics(window);
      logger.error('Main window became unresponsive', undefined, diagnostics);
      void this.captureWindowSample(window, diagnostics);
    });

    window.on('responsive', () => {
      logger.info('Main window became responsive again', this.getWindowDiagnostics(window));
    });

    window.webContents.on('render-process-gone', (_event, details) => {
      const diagnostics = this.getWindowDiagnostics(window);
      logger.error('Renderer process exited unexpectedly', undefined, {
        ...diagnostics,
        reason: details.reason,
        exitCode: details.exitCode,
      });
      if (window !== this.mainWindow) return;
      this.openTarget.pageGone();

      // "clean-exit" is the only intentional exit reason: record it, don't reload.
      if (details.reason === 'clean-exit') {
        this.writeCrashArtifact();
        return;
      }
      // Crash/killed/oom: bring the window back. The crash artefact is written when recovery
      // finishes, so it records what recovery did.
      getRendererHeartbeatMonitor().forget(window.webContents.id);
      this.recovery.requestRecovery(`render-process-gone:${details.reason}`, `exit code ${details.exitCode}`);
    });

    window.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      logger.error('Window failed to load content', undefined, {
        ...this.getWindowDiagnostics(window),
        errorCode,
        errorDescription,
        validatedURL,
        isMainFrame,
      });
      // ERR_ABORTED fires for a load superseded by a newer one, which is not a failure.
      if (isMainFrame && errorCode !== ERR_ABORTED && window === this.mainWindow) {
        this.recovery.requestRecovery('did-fail-load', `${errorCode} ${errorDescription}`);
      }
    });

    window.webContents.on('did-finish-load', () => {
      if (window === this.mainWindow) this.recovery.loadFinished();
    });
  }

  private getWindowDiagnostics(window: BrowserWindow): Record<string, unknown> {
    const webContents = window.webContents;
    let rendererPid: number | null = null;

    try {
      rendererPid = webContents.getOSProcessId();
    } catch {
      rendererPid = null;
    }

    return {
      windowId: window.id,
      rendererPid,
      url: webContents.getURL(),
      isVisible: window.isVisible(),
      isFocused: window.isFocused(),
      bounds: window.getBounds(),
    };
  }

  private async captureWindowSample(
    window: BrowserWindow,
    diagnostics: Record<string, unknown>
  ): Promise<void> {
    if (process.platform !== 'darwin') {
      return;
    }

    const { rendererPid, windowId } = diagnostics;
    if (typeof rendererPid !== 'number' || rendererPid <= 0) {
      logger.warn('Skipping sample capture because renderer pid is unavailable', diagnostics);
      return;
    }

    if (this.sampleCaptureInFlight.has(window.id)) {
      logger.debug('Sample capture already in progress for window', {
        windowId,
        rendererPid,
      });
      return;
    }

    const samplePath = this.getWindowSamplePath(window.id, rendererPid);
    this.sampleCaptureInFlight.add(window.id);

    try {
      await fs.promises.mkdir(path.dirname(samplePath), { recursive: true });

      logger.warn('Capturing renderer sample for unresponsive window', {
        windowId,
        rendererPid,
        samplePath,
        durationSeconds: SAMPLE_DURATION_SECONDS,
        samplingIntervalMs: SAMPLE_INTERVAL_MS,
      });

      await new Promise<void>((resolve, reject) => {
        execFile(
          'sample',
          [
            String(rendererPid),
            String(SAMPLE_DURATION_SECONDS),
            String(SAMPLE_INTERVAL_MS),
            '-mayDie',
            '-file',
            samplePath,
          ],
          (error) => {
            if (error) {
              reject(error);
              return;
            }
            resolve();
          }
        );
      });

      logger.warn('Captured renderer sample for unresponsive window', {
        windowId,
        rendererPid,
        samplePath,
      });
    } catch (error) {
      logger.error(
        'Failed to capture renderer sample for unresponsive window',
        error instanceof Error ? error : undefined,
        {
          windowId,
          rendererPid,
          samplePath,
        }
      );
    } finally {
      this.sampleCaptureInFlight.delete(window.id);
    }
  }

  private getWindowSamplePath(windowId: number, rendererPid: number): string {
    return path.join(
      app.getPath('userData'),
      'diagnostics',
      'samples',
      `window-${windowId}-renderer-${rendererPid}-${Date.now()}.sample.txt`
    );
  }

  private createMacMenu(): void {
    const template: Electron.MenuItemConstructorOptions[] = [
      {
        label: app.name,
        submenu: [
          { role: 'about' },
          { type: 'separator' },
          {
            label: 'Settings…',
            accelerator: 'Cmd+,',
            click: () => {
              this.sendToRenderer(IPC_CHANNELS.MENU_OPEN_SETTINGS);
            }
          },
          { type: 'separator' },
          ...(this.ownerMenuItems.length > 0
            ? [...this.ownerMenuItems, { type: 'separator' } satisfies Electron.MenuItemConstructorOptions]
            : []),
          { role: 'services' },
          { type: 'separator' },
          { role: 'hide' },
          { role: 'hideOthers' },
          { role: 'unhide' },
          { type: 'separator' },
          { role: 'quit' }
        ]
      },
      {
        label: 'File',
        submenu: [
          {
            label: 'New Session',
            accelerator: 'CmdOrCtrl+N',
            click: () => {
              this.sendToRenderer(IPC_CHANNELS.MENU_NEW_INSTANCE);
            }
          },
          { type: 'separator' },
          { role: 'close' }
        ]
      },
      {
        label: 'Edit',
        submenu: [
          { role: 'undo' },
          { role: 'redo' },
          { type: 'separator' },
          { role: 'cut' },
          { role: 'copy' },
          { role: 'paste' },
          { role: 'selectAll' }
        ]
      },
      {
        label: 'View',
        submenu: [
          // Not the reload roles: they reload the current URL, which is not the app document.
          { label: 'Reload', accelerator: 'CmdOrCtrl+R', click: () => { void this.reloadMainWindow('menu:reload'); } },
          { label: 'Force Reload', accelerator: 'Shift+CmdOrCtrl+R', click: () => { void this.reloadMainWindow('menu:force-reload'); } },
          { role: 'toggleDevTools' },
          { type: 'separator' },
          { role: 'resetZoom' },
          { role: 'zoomIn' },
          { role: 'zoomOut' },
          { type: 'separator' },
          { role: 'togglefullscreen' }
        ]
      },
      {
        label: 'Window',
        submenu: [
          { role: 'minimize' },
          { role: 'zoom' },
          { type: 'separator' },
          { role: 'front' }
        ]
      }
    ];

    const menu = Menu.buildFromTemplate(template);
    Menu.setApplicationMenu(menu);
  }

  getMainWindow(): BrowserWindow | null {
    return this.mainWindow;
  }

  sendToRenderer(channel: string, ...args: unknown[]): void {
    this.mainEventBus.emitRendererEvent(channel, ...args);
  }

  getRendererSnapshotSeq(): number {
    return this.mainEventBus.getSnapshotSeqForTransport(this.electronWindowTransport);
  }

  isMainWindowFocused(): boolean {
    return this.mainWindow?.isFocused() ?? false;
  }

  notifyAgentCompleted(instanceId: string, displayName: string): void {
    if (getSettingsManager().get('notifyOnAgentCompletion') === false) return;
    if (this.mainWindow?.isFocused()) return;
    getNotificationService().notify({
      kind: 'agent-finished',
      instanceId,
      title: 'Agent finished',
      body: `${displayName} has completed its task`,
    });
  }

  /** A session stopped on something only the user can answer. Same rules as the finished notice it replaces. */
  notifySessionNeedsYou(instanceId: string, displayName: string, question: string, requestCount: number): void {
    if (getSettingsManager().get('notifyOnAgentCompletion') === false) return;
    if (this.mainWindow?.isFocused()) return;
    getNotificationService().notify({
      kind: 'session-needs-you',
      instanceId,
      title: `${displayName} needs you`,
      body: question.slice(0, 140),
      fingerprintFields: { requestCount },
      // One cooldown per session, so two sessions needing the user at once each show their own question.
      cooldownKey: `session-needs-you:${instanceId}`,
    });
    this.drawAttention();
  }

  notifyUserActionRequest(request: UserActionRequest, sessionName?: string): void {
    getNotificationService().notify({
      kind: 'user-action-request',
      instanceId: request.instanceId,
      title: userActionNoticeTitle(request, sessionName),
      body: (request.message || USER_ACTION_DEFAULT_BODY).slice(0, 140),
      fingerprintFields: { requestId: request.id },
      cooldownKey: `user-action-request:${request.instanceId}`,
    });
    this.drawAttention();
  }

  drawAttention(): void {
    if (!this.mainWindow || this.mainWindow.isDestroyed()) return;
    if (this.mainWindow.isFocused()) return;

    this.mainWindow.flashFrame(true);
    const stopFlash = () => {
      if (this.mainWindow && !this.mainWindow.isDestroyed()) {
        this.mainWindow.flashFrame(false);
      }
    };

    this.mainWindow.once('focus', stopFlash);
    setTimeout(stopFlash, 15000);

    if (process.platform === 'darwin' && app.dock) {
      const bounceId = app.dock.bounce('informational');
      this.mainWindow.once('focus', () => app.dock?.cancelBounce(bounceId));
      setTimeout(() => app.dock?.cancelBounce(bounceId), 15000);
    }
  }
}
