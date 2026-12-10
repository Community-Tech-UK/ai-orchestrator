/**
 * Live-test app only: close a fixture tab inside, or stop the extension's service worker of, a disposable worker's own
 * test browser. Registered only when Harness runs as a live-test copy (its own profile and ownership receipt, see
 * live-test-context.ts); a normal app never has the handler. The bounds live in BrowserLiveTestChromeControl, and the
 * worker re-checks them.
 */

import { ipcMain, type IpcMainInvokeEvent } from 'electron';
import { IPC_CHANNELS } from '@contracts/channels';
import { LiveTestBrowserChromeControlPayloadSchema } from '@contracts/schemas/instance';
import type { IpcResponse } from '../validated-handler';
import { validatedHandler } from '../validated-handler';
import { isHarnessLiveTest } from '../../app/live-test-context';
import { getBrowserExtensionTabStore } from '../../browser-gateway/browser-extension-tab-store';
import {
  BrowserLiveTestChromeControl,
  ChromeControlRefused,
} from '../../browser-gateway/browser-live-test-chrome-control';
import { getWorkerNodeRegistry } from '../../remote-node/worker-node-registry';
import { sendServiceRpc } from '../../remote-node/service-rpc-client';

export function registerLiveTestBrowserChromeControlHandler(deps: {
  ensureTrustedSender?: (event: IpcMainInvokeEvent, channel: string) => IpcResponse | null;
  /** Replaced in tests. */
  control?: Pick<BrowserLiveTestChromeControl, 'closeTab' | 'stopServiceWorker'>;
}): void {
  if (!isHarnessLiveTest()) return;
  const control = deps.control ?? new BrowserLiveTestChromeControl({
    getTab: (profileId, targetId) => {
      const tab = getBrowserExtensionTabStore().getTab(profileId, targetId);
      return tab ? { ...(tab.nodeId ? { nodeId: tab.nodeId } : {}), url: tab.url } : undefined;
    },
    getNode: (nodeId) => getWorkerNodeRegistry().getNode(nodeId),
    sendRpc: (nodeId, method, params, timeoutMs) => sendServiceRpc(nodeId, method, params, timeoutMs),
  });

  ipcMain.handle(
    IPC_CHANNELS.LIVE_TEST_BROWSER_CHROME_CONTROL,
    validatedHandler(
      IPC_CHANNELS.LIVE_TEST_BROWSER_CHROME_CONTROL,
      LiveTestBrowserChromeControlPayloadSchema,
      async (payload) => {
        try {
          const data = payload.action === 'close-tab'
            ? await control.closeTab(payload)
            : await control.stopServiceWorker(payload);
          return { success: true, data };
        } catch (error) {
          if (!(error instanceof ChromeControlRefused)) throw error;
          return {
            success: false,
            error: { code: 'CHROME_CONTROL_REFUSED', message: error.message, timestamp: Date.now() },
          };
        }
      },
      { ensureTrustedSender: deps.ensureTrustedSender, errorCode: 'LIVE_TEST_BROWSER_CHROME_CONTROL_FAILED' },
    ),
  );
}
