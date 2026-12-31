import type { IpcRenderer } from 'electron';
import type { IPC_CHANNELS } from '../generated/channels';
import type { IpcResponse } from './types';

/**
 * Live-test app only. A normal app registers no handler for this channel, so the call fails there; the capability
 * repair runbook explains its use.
 */
export function createLiveTestNativeUiDomain(
  ipc: IpcRenderer,
  ch: typeof IPC_CHANNELS,
  withAuth: (payload?: Record<string, unknown>) => Record<string, unknown> & { ipcAuthToken?: string },
) {
  return {
    /**
     * `{action: 'list'}`: the app and Dock menus, open message boxes, desktop notifications, taskbar overlay changes and
     * the main window's state.
     * `{action: 'notification-click', notificationId}`: runs that notification's own click action.
     * `{action: 'menu-click', menu: 'app' | 'dock', path: [labels]}`: runs that item's own click.
     * `{action: 'dialog-answer', dialogId, button}`: answers an open message box as if that button were clicked.
     * `{action: 'window', operation: 'minimize' | 'restore' | 'hide' | 'show' | 'close'}`: the main window.
     */
    liveTestNativeUi: (
      payload:
        | { action: 'list' }
        | { action: 'menu-click'; menu: 'app' | 'dock'; path: string[] }
        | { action: 'dialog-answer'; dialogId: string; button: number }
        | { action: 'notification-click'; notificationId: string }
        | { action: 'window'; operation: 'minimize' | 'restore' | 'hide' | 'show' | 'close' },
    ): Promise<IpcResponse> => ipc.invoke(ch.LIVE_TEST_NATIVE_UI, withAuth({ ...payload })),
  };
}
