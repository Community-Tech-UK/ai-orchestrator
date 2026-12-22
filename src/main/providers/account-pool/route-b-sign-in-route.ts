/**
 * Wires Route B (a fresh device login completed in a signed-in browser) into the running app as the repair loop's
 * executor for Codex and GitHub Copilot. Composition only; the rules live in `route-b-sign-in-executor.ts` and the device-login controller.
 */

import { getBrowserExtensionTabStore } from '../../browser-gateway/browser-extension-tab-store';
import { getBrowserGatewayService } from '../../browser-gateway/browser-gateway-service';
import { createBrowserDeviceLoginInternalOwner, getCodexDeviceLoginController } from '../../browser-gateway/browser-device-login-runtime';
import { getSettingsManager } from '../../core/config/settings-manager';
import { getWorkerNodeRegistry } from '../../remote-node/worker-node-registry';
import { registerCleanup } from '../../util/cleanup-registry';
import { createRouteBSignInExecutor, routeBDevicePageUrl, routeBOrigin, SHARED_TAB_CAUSE, type RouteBTool } from './route-b-sign-in-executor';
import { getProviderSignInRepair } from './provider-sign-in-repair';

/** The worker capability that says a computer may take this tool's device login. */
const NODE_CAPABILITY: Record<RouteBTool, 'codexDeviceLogin' | 'copilotDeviceLogin'> = {
  codex: 'codexDeviceLogin',
  copilot: 'copilotDeviceLogin',
};

/** Saving one of these settings is the only way either permission changes: the shared-tab switch and the accounts' approvals. */
const PERMISSION_SETTINGS = ['browserAllowSharedTabCredentialFill', 'providerAccountProfiles', 'copilotAccountProfiles'] as const;

/** Registers Route B with the repair loop. Call after the device-login runtime is initialised. */
export function initializeRouteBSignInRoute(): void {
  const registry = getWorkerNodeRegistry();
  const settings = getSettingsManager();
  const repair = getProviderSignInRepair();
  const executor = createRouteBSignInExecutor({
    controller: () => getCodexDeviceLoginController(),
    acquireOwner: (attemptId) => createBrowserDeviceLoginInternalOwner(attemptId),
    nodeCanSignIn: (nodeId, tool) => {
      const node = registry.getNode(nodeId);
      return node?.status === 'connected' && node.capabilities[NODE_CAPABILITY[tool]] === 1;
    },
    sharedTabSignInAllowed: () => settings.get('browserAllowSharedTabCredentialFill'),
    hasStandingApproval: (tool, profileId) => repair.hasStandingApproval(tool, profileId),
    onPermissionChange: (listener) => {
      for (const key of PERMISSION_SETTINGS) settings.on(`setting:${key}`, listener);
      return () => { for (const key of PERMISSION_SETTINGS) settings.off(`setting:${key}`, listener); };
    },
    listDeviceTabs: (tool) => getBrowserExtensionTabStore().listTabs()
      .filter((tab) => tab.origin === routeBOrigin(tool) && tab.suspendedAt === undefined && !!tab.nodeId
        && registry.getNode(tab.nodeId)?.status === 'connected')
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((tab) => ({ profileId: tab.profileId, targetId: tab.targetId })),
    openDevicePage: async (nodeId, tool) => {
      const opened = await getBrowserGatewayService().findOrOpen({ url: routeBDevicePageUrl(tool), nodeId });
      if (opened.decision === 'requires_user') return 'needs-you';
      return opened.decision === 'allowed' && opened.outcome === 'succeeded' && opened.data ? 'opened' : 'failed';
    },
  });
  const unregister = repair.registerExecutor('B', ['codex', 'copilot'], executor);
  // A repair held because shared-tab sign-in was off runs on the next pass once it is on, not a day later.
  const releaseHeld = (allowed: boolean) => { if (allowed) repair.releaseHeldRepairs(SHARED_TAB_CAUSE); };
  settings.on('setting:browserAllowSharedTabCredentialFill', releaseHeld);
  registerCleanup(() => {
    unregister();
    settings.off('setting:browserAllowSharedTabCredentialFill', releaseHeld);
  });
}
