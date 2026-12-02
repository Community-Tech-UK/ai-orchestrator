/**
 * Wires Route B (a fresh device login completed in a signed-in browser) into the running app as the repair loop's
 * executor for Codex. Composition only; the rules live in `route-b-sign-in-executor.ts` and the device-login controller.
 */

import { getBrowserExtensionTabStore } from '../../browser-gateway/browser-extension-tab-store';
import { getBrowserGatewayService } from '../../browser-gateway/browser-gateway-service';
import { createBrowserDeviceLoginInternalOwner, getCodexDeviceLoginController } from '../../browser-gateway/browser-device-login-runtime';
import { getWorkerNodeRegistry } from '../../remote-node/worker-node-registry';
import { registerCleanup } from '../../util/cleanup-registry';
import { createRouteBSignInExecutor, ROUTE_B_DEVICE_PAGE_URL } from './route-b-sign-in-executor';
import { getProviderSignInRepair } from './provider-sign-in-repair';

const OPENAI_ORIGIN = 'https://auth.openai.com';

/** Registers Route B with the repair loop. Call after the device-login runtime is initialised. */
export function initializeRouteBSignInRoute(): void {
  const registry = getWorkerNodeRegistry();
  const executor = createRouteBSignInExecutor({
    controller: () => getCodexDeviceLoginController(),
    acquireOwner: (attemptId) => createBrowserDeviceLoginInternalOwner(attemptId),
    nodeCanSignIn: (nodeId) => {
      const node = registry.getNode(nodeId);
      return node?.status === 'connected' && node.capabilities.codexDeviceLogin === 1;
    },
    listDeviceTabs: () => getBrowserExtensionTabStore().listTabs()
      .filter((tab) => tab.origin === OPENAI_ORIGIN && tab.suspendedAt === undefined && !!tab.nodeId
        && registry.getNode(tab.nodeId)?.status === 'connected')
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((tab) => ({ profileId: tab.profileId, targetId: tab.targetId })),
    openDevicePage: async (nodeId) => {
      const opened = await getBrowserGatewayService().findOrOpen({ url: ROUTE_B_DEVICE_PAGE_URL, nodeId });
      if (opened.decision === 'requires_user') return 'needs-you';
      return opened.decision === 'allowed' && opened.outcome === 'succeeded' && opened.data ? 'opened' : 'failed';
    },
  });
  const unregister = getProviderSignInRepair().registerExecutor('B', executor);
  registerCleanup(unregister);
}
