/**
 * Live-test app only: arm, read or cancel the one-shot plan that cuts a test-owned
 * worker relay while the next `browser.press_key` on one fixture tab is in flight.
 *
 * Registered only when Harness runs as a live-test copy (its own profile and
 * ownership receipt, see live-test-context.ts); a normal app never has the handler
 * or the gateway hook. The bounds themselves live in BrowserLiveTestPressInterruption.
 */

import { ipcMain, type IpcMainInvokeEvent } from 'electron';
import { IPC_CHANNELS } from '@contracts/channels';
import { LiveTestBrowserPressInterruptionPayloadSchema } from '@contracts/schemas/browser';
import type { IpcResponse } from '../validated-handler';
import { validatedHandler } from '../validated-handler';
import { isHarnessLiveTest } from '../../app/live-test-context';
import { getBrowserGatewayService } from '../../browser-gateway/browser-gateway-service';
import {
  BrowserLiveTestPressInterruption,
  PressInterruptionRefused,
} from '../../browser-gateway/browser-live-test-press-interruption';
import { getWorkerNodeConnectionServer } from '../../remote-node/worker-node-connection';
import { getWorkerNodeRegistry } from '../../remote-node/worker-node-registry';

let control: BrowserLiveTestPressInterruption | null = null;

export function registerLiveTestBrowserPressInterruptionHandlers(deps: {
  ensureTrustedSender?: (event: IpcMainInvokeEvent, channel: string) => IpcResponse | null;
}): void {
  if (!isHarnessLiveTest()) return;
  const service = getBrowserGatewayService();
  control = new BrowserLiveTestPressInterruption({
    getTab: (profileId, targetId) => service.getSharedTabForLiveTest(profileId, targetId),
    getNode: (nodeId) => getWorkerNodeRegistry().getNode(nodeId),
    dropRelay: (nodeId, reason) => getWorkerNodeConnectionServer().resetNodeConnection(nodeId, reason),
  });
  service.setLiveTestPressInterruption(control);
  const owned = control;

  ipcMain.handle(
    IPC_CHANNELS.BROWSER_LIVE_TEST_PRESS_INTERRUPTION,
    validatedHandler(
      IPC_CHANNELS.BROWSER_LIVE_TEST_PRESS_INTERRUPTION,
      LiveTestBrowserPressInterruptionPayloadSchema,
      async (payload) => {
        switch (payload.action) {
          case 'arm':
            try {
              return { success: true, data: owned.arm(payload) };
            } catch (error) {
              if (!(error instanceof PressInterruptionRefused)) throw error;
              return {
                success: false,
                error: { code: 'PRESS_INTERRUPTION_REFUSED', message: error.reason, timestamp: Date.now() },
              };
            }
          case 'status':
            return { success: true, data: owned.status() };
          case 'disarm':
            return { success: true, data: owned.disarm() };
        }
      },
      { ensureTrustedSender: deps.ensureTrustedSender, errorCode: 'LIVE_TEST_BROWSER_PRESS_INTERRUPTION_FAILED' },
    ),
  );
}

export function _resetLiveTestBrowserPressInterruptionForTesting(): void {
  control?.disarm();
  control = null;
}
