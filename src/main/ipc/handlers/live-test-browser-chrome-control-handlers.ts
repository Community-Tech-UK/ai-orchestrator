/**
 * Live-test app only: close a fixture tab inside, stop the extension's service worker of, write a stand-in value
 * into a fixture sign-in page of, or request, poll and probe a read for a browser access recovery of a fixture tab of,
 * a disposable worker's own test browser. Registered only when Harness runs as a
 * live-test copy (its own profile and ownership receipt, see live-test-context.ts); a normal app never has the
 * handler. The bounds live in BrowserLiveTestChromeControl, and the worker re-checks the browser actions.
 */

import { ipcMain, type IpcMainInvokeEvent } from 'electron';
import { IPC_CHANNELS } from '@contracts/channels';
import { LiveTestBrowserChromeControlPayloadSchema, type LiveTestBrowserChromeControlPayload } from '@contracts/schemas/instance';
import type { IpcResponse } from '../validated-handler';
import { validatedHandler } from '../validated-handler';
import { isHarnessLiveTest } from '../../app/live-test-context';
import { getBrowserExtensionTabStore } from '../../browser-gateway/browser-extension-tab-store';
import { getBrowserExtensionContactState } from '../../browser-gateway/browser-extension-contact-state';
import { supportsBrowserExtensionPinnedReview } from '../../browser-gateway/browser-extension-credential-compatibility';
import { credentialScopeForProfile } from '../../browser-gateway/browser-grant-scope';
import { getBrowserApprovalStore } from '../../browser-gateway/browser-approval-store';
import { getBrowserGatewayService } from '../../browser-gateway/browser-gateway-service';
import { withBrowserSessionOfInstance } from '../../browser-gateway/browser-session-context';
import {
  BrowserLiveTestChromeControl,
  ChromeControlRefused,
} from '../../browser-gateway/browser-live-test-chrome-control';
import { getWorkerNodeRegistry } from '../../remote-node/worker-node-registry';
import { sendServiceRpc } from '../../remote-node/service-rpc-client';
import { hasRunningCli } from '../../instance/instance-input-ready';
import type { InstanceManager } from '../../instance/instance-manager';

type Sessions = Pick<InstanceManager, 'getInstance' | 'getAdapter'>;
type Control = NonNullable<Parameters<typeof registerLiveTestBrowserChromeControlHandler>[0]['control']>;

function run(control: Control, payload: LiveTestBrowserChromeControlPayload): Promise<unknown> {
  switch (payload.action) {
    case 'close-tab': return control.closeTab(payload);
    case 'stop-service-worker': return control.stopServiceWorker(payload);
    case 'stand-in-fill': return control.standInFill(payload);
    case 'recovery-request': return control.recoveryRequest(payload);
    case 'recovery-poll': return control.recoveryPoll(payload);
    case 'sample-read': return control.sampleRead(payload);
  }
}

export function registerLiveTestBrowserChromeControlHandler(deps: {
  ensureTrustedSender?: (event: IpcMainInvokeEvent, channel: string) => IpcResponse | null;
  instanceManager: Sessions;
  /** Replaced in tests. */
  control?: Pick<BrowserLiveTestChromeControl,
    'closeTab' | 'stopServiceWorker' | 'standInFill' | 'recoveryRequest' | 'recoveryPoll' | 'sampleRead'>;
}): void {
  if (!isHarnessLiveTest()) return;
  const control = deps.control ?? createLiveTestChromeControl(deps.instanceManager);
  ipcMain.handle(
    IPC_CHANNELS.LIVE_TEST_BROWSER_CHROME_CONTROL,
    validatedHandler(
      IPC_CHANNELS.LIVE_TEST_BROWSER_CHROME_CONTROL,
      LiveTestBrowserChromeControlPayloadSchema,
      async (payload) => {
        try {
          return { success: true, data: await run(control, payload) };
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

/**
 * Whether the session has a CLI to act for it right now. A force-cancelled, ended, hibernated or restarting session
 * keeps its record (and the extension's claim) for a while without one. Restarting after a crash keeps a non-ending
 * status but clears the process (a remote session records -1 while its worker runs one), so the status alone is not
 * enough. A session handling Stop still has its process and adapter, but Stop has already expired its recoveries, so
 * a request made then would outlive the Stop it follows: its status rules it out.
 */
function hasCliNow(instanceManager: Sessions, instanceId: string): boolean {
  const instance = instanceManager.getInstance(instanceId);
  return instance !== undefined && hasRunningCli(instance.status) && instance.processId !== null
    && instanceManager.getAdapter(instanceId) !== undefined;
}

/** The control wired to the running app's gateway, tab store, worker registry and sessions. */
export function createLiveTestChromeControl(instanceManager: Sessions): BrowserLiveTestChromeControl {
  return new BrowserLiveTestChromeControl({
    getTab: (profileId, targetId) => {
      const tab = getBrowserExtensionTabStore().getTab(profileId, targetId);
      return tab ? { ...(tab.nodeId ? { nodeId: tab.nodeId } : {}), url: tab.url } : undefined;
    },
    getNode: (nodeId) => getWorkerNodeRegistry().getNode(nodeId),
    sendRpc: (nodeId, method, params, timeoutMs) => sendServiceRpc(nodeId, method, params, timeoutMs),
    fillStandIn: (profileId, targetId, selector, value, assertOrigin) =>
      getBrowserGatewayService().fillStandInForLiveTest(profileId, targetId, selector, value, assertOrigin),
    // Harness-initiated work, so it runs as the session's browser owner (the extension refuses an owner-less command
    // on a tab a session holds), through the same gateway methods the agent's own tool calls reach.
    recovery: {
      sessionHolder: (targetId) => {
        const holder = getBrowserGatewayService().sessionHolderOfTab(targetId);
        if (!holder) return undefined;
        return { ...holder, live: hasCliNow(instanceManager, holder.instanceId) };
      },
      reviewHonoursPin: (profileId, targetId) => {
        const tab = getBrowserExtensionTabStore().getTab(profileId, targetId);
        return Boolean(tab) && supportsBrowserExtensionPinnedReview(
          getBrowserExtensionContactState(), credentialScopeForProfile(profileId), tab?.extensionInstanceId);
      },
      getRecoveryRequest: (requestId) => getBrowserApprovalStore().getRequest(requestId),
      recover: (instanceId, request, options) => withBrowserSessionOfInstance(instanceId, () =>
        getBrowserGatewayService().recoverSecretObservation({ instanceId, ...request }, options)),
      sampleRead: (instanceId, profileId, targetId, assertOrigin) => withBrowserSessionOfInstance(instanceId, () =>
        getBrowserGatewayService().consoleReadForLiveTest({ instanceId, profileId, targetId }, assertOrigin)),
    },
  });
}
