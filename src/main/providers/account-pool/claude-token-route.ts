/**
 * Wires Route A for Claude into the running app: where tokens are kept, how sessions and workers receive them, how the
 * placement code knows an account on a token is signed in, who mints and renews, and the repair loop's executor.
 * Everything here is composition; the rules live in the files it joins.
 */

import { getBrowserCredentialVault } from '../../browser-gateway/browser-unattended-services';
import { getBrowserGatewayService } from '../../browser-gateway/browser-gateway-service';
import { getBrowserExtensionTabStore } from '../../browser-gateway/browser-extension-tab-store';
import { createClaudeTokenBrowserApprover } from '../../browser-gateway/claude-token-browser-approver';
import { getNotificationService } from '../../notifications/notification-service';
import { wasNotificationShown } from '../../storage/low-disk-space-watcher';
import { setClaudeTokenCoverage } from '../../remote-node/node-eligibility';
import type { ClaudeTokenMintRegistry } from '../../remote-node/claude-token-mint-registry';
import type { WorkerNodeConnectionServer } from '../../remote-node/worker-node-connection';
import type { WorkerNodeRegistry } from '../../remote-node/worker-node-registry';
import { registerCleanup } from '../../util/cleanup-registry';
import { claudeTokenExpired } from './claude-one-year-token';
import { createClaudeTokenHandIn, setClaudeTokenHandIn } from './claude-token-hand-in';
import { mintClaudeToken } from './claude-token-mint';
import { ClaudeTokenService } from './claude-token-service';
import { ClaudeTokenStore } from './claude-token-store';
import { setClaudeTokenSource } from './claude-token-source';
import { getProviderAccountStore } from './provider-account-store';
import { getProviderSignInAudit } from './provider-sign-in-audit';
import { getProviderSignInRepair } from './provider-sign-in-repair';

const TOKEN_KEEP_MS = 5 * 60_000;

let service: ClaudeTokenService | undefined;

export function initializeClaudeTokenRoute(input: {
  registry: WorkerNodeRegistry;
  connection: WorkerNodeConnectionServer;
  mints: ClaudeTokenMintRegistry;
}): void {
  service?.stop();
  const accounts = getProviderAccountStore();
  const store = new ClaudeTokenStore(() => getBrowserCredentialVault().providerSecrets);
  const switchedOver = (profileId: string): boolean => {
    const record = accounts.getProfile('claude', profileId)?.claudeToken;
    return record !== undefined && record.switchedOver && !claudeTokenExpired(record, Date.now());
  };

  // A session started here reads the token only when switched over. A one-shot session starts a process per message,
  // so the vault is not asked every time: the token is kept in memory for a few minutes, and dropped when it is replaced.
  const kept = new Map<string, { mintedAt: number; token: string; until: number }>();
  setClaudeTokenSource(async (profileId) => {
    const record = accounts.getProfile('claude', profileId)?.claudeToken;
    if (!record || !switchedOver(profileId)) { kept.delete(profileId); return null; }
    const held = kept.get(profileId);
    if (held && held.mintedAt === record.mintedAt && held.until > Date.now()) return held.token;
    const stored = await store.read(profileId);
    if (!stored) { kept.delete(profileId); return null; }
    kept.set(profileId, { mintedAt: stored.mintedAt, token: stored.token, until: Date.now() + TOKEN_KEEP_MS });
    return stored.token;
  });
  setClaudeTokenCoverage(switchedOver);
  setClaudeTokenHandIn(createClaudeTokenHandIn({
    node: input.connection,
    getNode: (nodeId) => input.registry.getNode(nodeId),
    getProfile: (profileId) => accounts.getProfile('claude', profileId),
    store,
  }));

  const gateway = getBrowserGatewayService();
  const approver = createClaudeTokenBrowserApprover({
    gateway: {
      findOrOpen: (request) => gateway.findOrOpen(request),
      queryElements: (request) => gateway.queryElements(request),
      click: (request) => gateway.click(request),
      closeTab: (request) => gateway.closeTab(request),
      readTabUrl: ({ profileId, targetId }) => getBrowserExtensionTabStore().getTab(profileId, targetId)?.url ?? null,
    },
  });
  const created = new ClaudeTokenService({
    listProfiles: () => accounts.listProfiles().filter((profile) => profile.provider === 'claude'),
    getProfile: (profileId) => accounts.getProfile('claude', profileId),
    listNodes: () => input.registry.getHealthyNodes(),
    mint: (request) => mintClaudeToken({
      node: input.connection, mints: input.mints, approver, store,
      recordToken: (profileId, dates) => { accounts.recordClaudeToken(profileId, dates); },
    }, request),
    audit: getProviderSignInAudit(),
    notify: (notice) => wasNotificationShown(getNotificationService().notify(notice).delivery),
    resolveNotice: (resolveKey) => getNotificationService().resolve(resolveKey),
  });
  service = created;
  getProviderSignInRepair().registerExecutor('A', ['claude'], created.executor);
  created.start();
  registerCleanup(() => {
    created.stop();
    setClaudeTokenSource(null);
    setClaudeTokenCoverage(null);
    setClaudeTokenHandIn(null);
    if (service === created) service = undefined;
  });
}
