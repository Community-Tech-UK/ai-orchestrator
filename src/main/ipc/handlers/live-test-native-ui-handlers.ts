/**
 * Live-test app only: the native parts of Harness an agent cannot reach over CDP or SSH on the test Mac or the PC. It
 * lists and clicks items in the application menu and the Dock menu, lists and answers open message boxes (see
 * live-test-message-boxes.ts), lists and clicks desktop notifications and lists the taskbar overlay (see
 * live-test-desktop-alerts.ts), and minimises, restores, hides, shows or closes the main window.
 *
 * A menu item is run through its own click, the same handler the menu or the Dock runs, so a check exercises the real
 * action. On macOS Electron leaves most built-in roles (Quit, Hide, About, Minimize...) to Cocoa, so their own click does
 * nothing; those are sent the Cocoa action the menu sends instead (`Menu.sendActionToFirstResponder`). What it cannot show is the menu being opened on screen or a key being pressed (the item's accelerator is
 * listed instead). The same requests also come in on a socket in the copy's own profile (live-test-native-ui-socket.ts),
 * for checks that stop the page. Both exist only when Harness was started as a live-test copy (its own profile and
 * ownership receipt, see live-test-context.ts); a normal app never registers either.
 */

import { app, ipcMain, Menu, type IpcMainInvokeEvent, type MenuItem } from 'electron';
import { IPC_CHANNELS } from '@contracts/channels';
import { LiveTestNativeUiPayloadSchema, type LiveTestNativeUiPayload } from '@contracts/schemas/instance';
import type { IpcResponse } from '../../../shared/types/ipc.types';
import { isHarnessLiveTest } from '../../app/live-test-context';
import {
  clickLiveTestNotification, installLiveTestDesktopAlertRecorder, liveTestNotifications, liveTestOverlayChanges,
} from '../../app/live-test-desktop-alerts';
import { answerLiveTestMessageBox, installLiveTestMessageBoxRecorder, openLiveTestMessageBoxes } from '../../app/live-test-message-boxes';
import { startLiveTestNativeUiSocket } from '../../app/live-test-native-ui-socket';
import type { WindowManager } from '../../window-manager';
import { validatedHandler } from '../validated-handler';

interface MenuEntry {
  label: string;
  role: string | null;
  accelerator: string | null;
  enabled: boolean;
  visible: boolean;
  type: string;
  submenu?: MenuEntry[];
}

function describeMenu(menu: Menu | null): MenuEntry[] {
  return (menu?.items ?? []).map((item) => ({
    label: item.label,
    role: item.role ?? null,
    accelerator: typeof item.accelerator === 'string' ? item.accelerator : null,
    enabled: item.enabled,
    visible: item.visible,
    type: item.type,
    ...(item.submenu ? { submenu: describeMenu(item.submenu) } : {}),
  }));
}

/** Menu labels match with or without a trailing ellipsis, so "Pause for restart" finds "Pause for restart…". */
const bare = (label: string): string => label.replace(/(…|\.\.\.)$/, '').trim();

function findItem(menu: Menu | null, path: string[]): MenuItem | string {
  let items = menu?.items ?? [];
  let found: MenuItem | undefined;
  for (const [depth, label] of path.entries()) {
    found = items.find((item) => item.type !== 'separator' && bare(item.label) === bare(label));
    if (!found) return `No menu item "${label}" under ${depth === 0 ? 'the top level' : `"${path[depth - 1]}"`}.`;
    items = found.submenu?.items ?? [];
  }
  if (!found!.visible || !found!.enabled) return `"${path.at(-1)}" is ${found!.visible ? 'disabled' : 'hidden'}.`;
  if (found!.submenu) return `"${path.at(-1)}" opens a submenu; name an item inside it.`;
  return found!;
}

interface NativeUiDeps { windowManager: Pick<WindowManager, 'getMainWindow'> }

/**
 * macOS only: the Cocoa action each built-in role's menu item sends. Electron runs a role itself on macOS only for
 * reload, force reload, the zoom items, developer tools and the spell checker; their own click works and they are not
 * listed. A role in neither group is refused rather than reported as clicked.
 */
const MAC_ROLE_ACTIONS: Record<string, string> = {
  about: 'orderFrontStandardAboutPanel:',
  hide: 'hide:',
  hideothers: 'hideOtherApplications:',
  unhide: 'unhideAllApplications:',
  quit: 'terminate:',
  front: 'arrangeInFront:',
  minimize: 'performMiniaturize:',
  close: 'performClose:',
  zoom: 'performZoom:',
  togglefullscreen: 'toggleFullScreen:',
  undo: 'undo:',
  redo: 'redo:',
  cut: 'cut:',
  copy: 'copy:',
  paste: 'paste:',
  pasteandmatchstyle: 'pasteAndMatchStyle:',
  delete: 'delete:',
  selectall: 'selectAll:',
};
const ELECTRON_RUN_ROLES = new Set(['reload', 'forcereload', 'toggledevtools', 'resetzoom', 'zoomin', 'zoomout', 'togglespellchecker']);

/** Runs the item as the menu would; returns a refusal message when it cannot. */
function runItem(item: MenuItem, label: string): string | null {
  const role = item.role?.toLowerCase();
  if (process.platform !== 'darwin' || !role || ELECTRON_RUN_ROLES.has(role)) {
    item.click();
    return null;
  }
  const action = MAC_ROLE_ACTIONS[role];
  if (!action) return `"${label}" is a built-in macOS item (${item.role}) the control cannot run.`;
  Menu.sendActionToFirstResponder(action);
  return null;
}

const refuse = (message: string): IpcResponse => ({
  success: false, error: { code: 'LIVE_TEST_NATIVE_UI_REFUSED', message, timestamp: Date.now() },
});

function windowState(deps: NativeUiDeps) {
  const window = deps.windowManager.getMainWindow();
  if (!window || window.isDestroyed()) return { exists: false };
  return { exists: true, visible: window.isVisible(), minimized: window.isMinimized(), focused: window.isFocused() };
}

/** One request, from the page over CDP or from the copy's own socket (which works while the page is dead). */
export function runLiveTestNativeUi(payload: LiveTestNativeUiPayload, deps: NativeUiDeps): IpcResponse {
  switch (payload.action) {
    case 'list':
      return {
        success: true,
        data: {
          appMenu: describeMenu(Menu.getApplicationMenu()),
          dockMenu: describeMenu(app.dock?.getMenu() ?? null),
          messageBoxes: openLiveTestMessageBoxes(),
          notifications: liveTestNotifications(),
          taskbarOverlay: liveTestOverlayChanges(),
          window: windowState(deps),
        },
      };
    case 'menu-click': {
      const menu = payload.menu === 'app' ? Menu.getApplicationMenu() : app.dock?.getMenu() ?? null;
      if (!menu) return refuse(payload.menu === 'app' ? 'There is no application menu.' : 'There is no Dock menu.');
      const item = findItem(menu, payload.path);
      if (typeof item === 'string') return refuse(item);
      // It returns at once; a box the item opens shows in the next `list`.
      const refusal = runItem(item, payload.path.at(-1)!);
      if (refusal) return refuse(refusal);
      return { success: true, data: { clicked: payload.path } };
    }
    case 'dialog-answer':
      try {
        answerLiveTestMessageBox(payload.dialogId, payload.button);
      } catch (error) {
        return refuse((error as Error).message);
      }
      return { success: true, data: { answered: payload.dialogId, button: payload.button } };
    case 'notification-click':
      try {
        clickLiveTestNotification(payload.notificationId);
      } catch (error) {
        return refuse((error as Error).message);
      }
      return { success: true, data: { clicked: payload.notificationId, window: windowState(deps) } };
    case 'window': {
      const window = deps.windowManager.getMainWindow();
      if (!window || window.isDestroyed()) return refuse('The live-test copy has no open main window.');
      window[payload.operation]();
      return { success: true, data: { operation: payload.operation, window: windowState(deps) } };
    }
  }
}

export function registerLiveTestNativeUiHandler(deps: NativeUiDeps & {
  ensureTrustedSender?: (event: IpcMainInvokeEvent, channel: string) => IpcResponse | null;
}): void {
  if (!isHarnessLiveTest()) return;
  installLiveTestMessageBoxRecorder();
  installLiveTestDesktopAlertRecorder();
  startLiveTestNativeUiSocket((payload) => runLiveTestNativeUi(payload, deps));
  ipcMain.handle(
    IPC_CHANNELS.LIVE_TEST_NATIVE_UI,
    validatedHandler(
      IPC_CHANNELS.LIVE_TEST_NATIVE_UI,
      LiveTestNativeUiPayloadSchema,
      async (payload) => runLiveTestNativeUi(payload, deps),
      { ensureTrustedSender: deps.ensureTrustedSender, errorCode: 'LIVE_TEST_NATIVE_UI_FAILED' },
    ),
  );
}
