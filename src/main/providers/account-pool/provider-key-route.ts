/**
 * Wires Route A for Copilot and Cursor keys into the running app: where keys are kept, how a session started here and a
 * worker's session receive them, and how the placement code knows an account holding a key is signed in. Everything
 * here is composition; the rules live in the files it joins.
 */

import { getBrowserCredentialVault } from '../../browser-gateway/browser-unattended-services';
import { getNotificationService } from '../../notifications/notification-service';
import { wasNotificationShown } from '../../storage/low-disk-space-watcher';
import { getCopilotAccountRoutingService } from '../copilot/copilot-account-routing-service';
import type { WorkerNodeConnectionServer } from '../../remote-node/worker-node-connection';
import type { WorkerNodeRegistry } from '../../remote-node/worker-node-registry';
import { registerCleanup } from '../../util/cleanup-registry';
import { createProviderKeyHandIn, setProviderKeyHandIn, setProviderKeyMissingNotifier } from './provider-key-hand-in';
import { probeGithubLogin } from './provider-key-identity';
import { ProviderKeyService, cursorKeyAccount } from './provider-key-service';
import { setProviderKeySource } from './provider-key-source';
import { ProviderKeyStore } from './provider-key-store';
import { CURSOR_KEY_ACCOUNT_ID } from '../../../shared/types/provider-key.types';

let service: ProviderKeyService | undefined;

/** The one key service. Only exists once the app has started its worker subsystem. */
export function getProviderKeyService(): ProviderKeyService {
  if (!service) throw new Error('The provider key service has not started.');
  return service;
}

export function initializeProviderKeyRoute(input: { registry: WorkerNodeRegistry; connection: WorkerNodeConnectionServer }): void {
  const store = new ProviderKeyStore(() => getBrowserCredentialVault().providerSecrets);
  const created = new ProviderKeyService({
    store,
    getAccount: (tool, accountId) => {
      if (tool === 'cursor') return accountId === CURSOR_KEY_ACCOUNT_ID ? cursorKeyAccount() : null;
      const profile = getCopilotAccountRoutingService().listProfiles().find((entry) => entry.id === accountId);
      return profile ? { label: profile.label, expectedLogin: profile.expectedLogin, host: profile.host } : null;
    },
    probeGithubLogin: (key) => probeGithubLogin(key),
    notify: (notice) => wasNotificationShown(getNotificationService().notify(notice).delivery),
    resolveNotice: (resolveKey) => getNotificationService().resolve(resolveKey),
  });
  service = created;
  // A session started on this computer reads the key from the vault each time.
  setProviderKeySource((tool, accountId) => created.keyFor(tool, accountId));
  setProviderKeyHandIn(createProviderKeyHandIn({
    node: input.connection,
    getNode: (nodeId) => input.registry.getNode(nodeId),
    keyFor: (tool, accountId) => created.keyFor(tool, accountId),
  }));
  setProviderKeyMissingNotifier((tool, accountId) => created.noteMissing(tool, accountId));
  registerCleanup(() => {
    setProviderKeySource(null);
    setProviderKeyHandIn(null);
    setProviderKeyMissingNotifier(null);
    if (service === created) service = undefined;
  });
}
