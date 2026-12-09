/**
 * Live-test app only: set, read or reset the main window's real page zoom.
 *
 * Page zoom (the Electron webContents zoom factor) is the only way to check a screen at 200%:
 * emulated device metrics do not change how the page lays out the way a real zoom does, and key
 * events sent over CDP never reach the native View menu. The handler exists only when Harness was
 * started as a live-test copy (its own profile and ownership receipt, see live-test-context.ts); a
 * normal app never registers it. It touches the main window's page and nothing else.
 */

import { ipcMain, type IpcMainInvokeEvent } from 'electron';
import { IPC_CHANNELS } from '@contracts/channels';
import { LiveTestPageZoomPayloadSchema } from '@contracts/schemas/instance';
import type { IpcResponse } from '../../../shared/types/ipc.types';
import { isHarnessLiveTest } from '../../app/live-test-context';
import type { WindowManager } from '../../window-manager';
import { validatedHandler } from '../validated-handler';

export function registerLiveTestPageZoomHandler(deps: {
  windowManager: Pick<WindowManager, 'getMainWindow'>;
  ensureTrustedSender?: (event: IpcMainInvokeEvent, channel: string) => IpcResponse | null;
}): void {
  if (!isHarnessLiveTest()) return;
  const { windowManager, ensureTrustedSender } = deps;

  ipcMain.handle(
    IPC_CHANNELS.LIVE_TEST_PAGE_ZOOM,
    validatedHandler(
      IPC_CHANNELS.LIVE_TEST_PAGE_ZOOM,
      LiveTestPageZoomPayloadSchema,
      async (payload) => {
        const window = windowManager.getMainWindow();
        if (!window || window.isDestroyed() || window.webContents.isDestroyed()) {
          return {
            success: false,
            error: { code: 'LIVE_TEST_NO_MAIN_WINDOW', message: 'The live-test copy has no open main window to zoom.', timestamp: Date.now() },
          };
        }
        const { webContents } = window;
        if (payload.action === 'set') webContents.setZoomFactor(payload.factor);
        else if (payload.action === 'reset') webContents.setZoomFactor(1);
        // The renderer reads devicePixelRatio and innerWidth itself over CDP; this is the main process's own value.
        return { success: true, data: { zoomFactor: webContents.getZoomFactor(), zoomLevel: webContents.getZoomLevel() } };
      },
      { ensureTrustedSender, errorCode: 'LIVE_TEST_PAGE_ZOOM_FAILED' },
    ),
  );
}
