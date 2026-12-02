import { randomUUID } from 'node:crypto';
import type { EventEmitter } from 'node:events';
import type { ExecutionLocation, WorkerNodeInfo } from '../../shared/types/worker-node.types';
import type { InstanceManager } from '../instance/instance-manager';
import type { WorkerNodeRegistry } from '../remote-node/worker-node-registry';
import type { WorkerNodeConnectionServer } from '../remote-node/worker-node-connection';
import type { CodexDeviceTransferRegistry } from '../remote-node/codex-device-transfer';
import { CodexDeviceLoginPolicySchema, CopilotDeviceLoginPolicySchema, type CodexDeviceLoginOwner } from '../remote-node/codex-device-login-rpc';
import { nativeLoginOrigin } from '../providers/account-pool/native-login-flows';
import type { CopilotAccountProfile } from '../../shared/types/copilot-account.types';
import { getCopilotAccountRoutingService } from '../providers/copilot/copilot-account-routing-service';
import { getProviderAccountStore, type ProviderAccountStore } from '../providers/account-pool/provider-account-store';
import { getProviderSignInAudit } from '../providers/account-pool/provider-sign-in-audit';
import { getSettingsManager } from '../core/config/settings-manager';
import { registerCleanup } from '../util/cleanup-registry';
import { BrowserDeviceLoginCapability, isBrowserDeviceLoginGenerationCurrent, setBrowserDeviceLoginCapabilityProvider } from './browser-device-login-capability';
import { composeDeviceLoginControllers, type BrowserDeviceLoginRpcController } from './browser-device-login-rpc';
import { getBrowserAuditStore } from './browser-audit-store';
import { createCliDeviceSignInRuntime } from './cli-device-sign-in-runtime';
import { createCliDeviceSignInRunner } from './cli-device-sign-in-runner';
import { BrowserDeviceLoginOperationController, type BrowserDeviceLoginOperationDependencies,
  type BrowserDeviceLoginOwnerSnapshot } from './browser-device-login-operation';
import { getBrowserExtensionTabStore, type BrowserExtensionTabStore } from './browser-extension-tab-store';
import { getBrowserExtensionContactState } from './browser-extension-contact-state';
import { getBrowserExtensionCommandStore } from './browser-extension-command-store';
import { getBrowserApprovalStore } from './browser-approval-store';
import { getBrowserGatewayService } from './browser-gateway-service';
import { supportsBrowserExtensionCodexDeviceHandoff, supportsBrowserExtensionSessionClaims } from './browser-extension-credential-compatibility';
import { getBrowserTargetRegistry, type BrowserTargetRegistry } from './browser-target-registry';
import { credentialScopeForProfile } from './browser-grant-scope';
import { isOriginAllowed } from './browser-origin-policy';

export interface BrowserDeviceLoginRuntimeOwner {
  restartEpoch: number;
  adapterGeneration?: number;
  status: string;
  supersededBy?: string;
  cancelledForEdit?: boolean;
  executionLocation: ExecutionLocation;
}
type Events = Pick<EventEmitter, 'on' | 'off'>;
type RuntimeNode = Pick<WorkerNodeInfo, 'id' | 'name' | 'status'> & {
  capabilities: Pick<WorkerNodeInfo['capabilities'], 'codexDeviceLogin' | 'copilotDeviceLogin'>;
};
export interface BrowserDeviceLoginRuntimeDependencies extends Pick<BrowserDeviceLoginOperationDependencies,
  'commands' | 'contacts' | 'ledger' | 'approvals' | 'transfers' | 'signInUses'> {
  instances: Events & {
    getInstance(id: string): BrowserDeviceLoginRuntimeOwner | undefined;
    hasRuntimeInstance(id: string): boolean;
  };
  nodes: Events & { getNode(id: string): RuntimeNode | undefined };
  connection: Pick<WorkerNodeConnectionServer, 'captureConfidentialConnection'> & {
    sendRpc(nodeId: string, method: string, params?: unknown, timeoutMs?: number, scope?: 'service'): Promise<unknown>;
  };
  profiles: Pick<ProviderAccountStore, 'getProfile'>;
  copilotProfiles: { listProfiles(): Pick<CopilotAccountProfile, 'id' | 'expectedLogin' | 'host' | 'isLegacy' | 'automationPolicy' | 'signInApprovedAt'>[] };
  settings(): { browserAllowSharedTabCredentialFill?: boolean; browserSecretObservationProtectionEnabled?: boolean };
  tabs: Pick<BrowserExtensionTabStore, 'getTab'>;
  targets: Pick<BrowserTargetRegistry, 'listTargets'>;
}
const refused = () => new Error('device_login_request_refused');

/**
 * An owner for the repair loop's own sign-ins. It is not a session: it has no process, no tool token and no model, so
 * nothing but coordinator code can act as it. It lasts until `release`, which cancels everything it started.
 */
export interface BrowserDeviceLoginInternalOwner {
  owner: CodexDeviceLoginOwner;
  release(): void;
}
const INTERNAL_OWNER_PREFIX = 'route-b-';

/** Coordinator-owned bindings only. Worker reports prove availability, never the expected account identity. */
export function createBrowserDeviceLoginRuntime(deps: BrowserDeviceLoginRuntimeDependencies) {
  let closed = false;
  const owners = new Map<string, BrowserDeviceLoginOwnerSnapshot & { generation: string }>();
  const capabilities = new BrowserDeviceLoginCapability(id => !closed && deps.instances.hasRuntimeInstance(id)
    && deps.instances.getInstance(id)?.executionLocation.type !== 'remote');
  setBrowserDeviceLoginCapabilityProvider(capabilities);
  const protectionEnabled = () => !closed && deps.settings().browserSecretObservationProtectionEnabled !== false;
  const internalOwners = new Map<string, { object: object; generation: string; attemptId: string }>();
  const snapshot = (id: string): BrowserDeviceLoginOwnerSnapshot | null => {
    const internal = internalOwners.get(id);
    if (internal) return closed ? null : { object: internal.object, restartEpoch: 0, adapterGeneration: 0 };
    const instance = deps.instances.getInstance(id);
    if (closed || !instance || instance.executionLocation.type !== 'local'
      || ['terminated', 'failed', 'hibernated', 'superseded'].includes(instance.status)
      || !!instance.supersededBy || instance.cancelledForEdit === true
      || !Number.isSafeInteger(instance.restartEpoch) || !Number.isSafeInteger(instance.adapterGeneration)) return null;
    return { object: instance, restartEpoch: instance.restartEpoch, adapterGeneration: instance.adapterGeneration! };
  };
  const controller = new BrowserDeviceLoginOperationController({
    ...deps,
    protectionEnabled,
    hasStandingSignInApproval: (provider, profileId) => provider === 'copilot'
      ? deps.copilotProfiles.listProfiles().find(entry => entry.id === profileId)?.signInApprovedAt !== undefined
      : deps.profiles.getProfile('codex', profileId)?.signInApprovedAt !== undefined,
    captureConfidentialConnection: nodeId => deps.connection.captureConfidentialConnection(nodeId),
    worker: { request: (nodeId, method, params) => deps.connection.sendRpc(nodeId, method, params, 300_000, 'service') },
    startedBy: owner => {
      const internal = internalOwners.get(owner.sessionId);
      return internal ? { kind: 'repair', id: internal.attemptId } : { kind: 'session', id: owner.sessionId };
    },
    resolveOwner: owner => {
      const internal = internalOwners.get(owner.sessionId);
      if (internal) return internal.generation === owner.generation ? snapshot(owner.sessionId) : null;
      if (!capabilities.isCurrent(owner.sessionId, owner.generation)) return null;
      const current = snapshot(owner.sessionId);
      if (current && owners.get(owner.sessionId)?.generation !== owner.generation) owners.set(owner.sessionId, { ...current, generation: owner.generation });
      return current;
    },
    resolveNative: input => {
      const node = deps.nodes.getNode(input.nodeId);
      if (!node || node.status !== 'connected') return null;
      if (input.provider === 'copilot') {
        const profile = deps.copilotProfiles.listProfiles().find(entry => entry.id === input.profileId);
        const policy = CopilotDeviceLoginPolicySchema.safeParse({ enabled: true, expectedIdentity: profile?.expectedLogin });
        return node.capabilities.copilotDeviceLogin === 1 && profile && !profile.isLegacy && profile.host === 'github.com'
          && profile.automationPolicy === 'allow-routed' && policy.success
          ? { ...input, computerName: node.name, expectedIdentity: policy.data.expectedIdentity } : null;
      }
      const profile = deps.profiles.getProfile('codex', input.profileId);
      if (node.capabilities.codexDeviceLogin !== 1
        || !profile || profile.provider !== 'codex' || profile.id !== input.profileId || profile.isLegacy
        || !profile.enabled || profile.automationPolicy !== 'allow-routed') return null;
      const policy = CodexDeviceLoginPolicySchema.safeParse({ enabled: true, expectedIdentity: profile.expectedIdentity });
      return policy.success ? { ...input, computerName: node.name, expectedIdentity: policy.data.expectedIdentity } : null;
    },
    resolveTarget: async input => {
      const tab = deps.tabs.getTab(input.profileId, input.targetId);
      if (!tab?.nodeId || !tab.extensionInstanceId) throw refused();
      const { nodeId, extensionInstanceId, tabId, windowId, attachedAt } = tab;
      const runtime = deps.contacts.getExtensionRuntime?.(nodeId, extensionInstanceId);
      const generation = String(runtime?.extensionStartedAt);
      const node = deps.nodes.getNode(nodeId);
      const isCurrent = () => {
        const current = deps.tabs.getTab(input.profileId, input.targetId);
        const currentNode = deps.nodes.getNode(nodeId);
        const target = deps.targets.listTargets(input.profileId).find(candidate => candidate.id === input.targetId);
        return !closed && protectionEnabled() && deps.settings().browserAllowSharedTabCredentialFill === true
          && currentNode?.status === 'connected' && credentialScopeForProfile(input.profileId) === nodeId
          && !!target && target.profileId === input.profileId && target.nodeId === nodeId && target.driver === 'extension'
          && target.mode === 'existing-tab' && target.status !== 'closed' && !target.stale && target.pageId === String(tabId)
          && !!current && current.nodeId === nodeId
          && current.extensionInstanceId === extensionInstanceId && current.tabId === tabId && current.windowId === windowId
          && current.attachedAt === attachedAt && current.suspendedAt === undefined
          && current.origin === nativeLoginOrigin(input.provider) && new URL(current.url).origin === nativeLoginOrigin(input.provider)
          && isOriginAllowed(current.url, current.allowedOrigins).allowed
          && supportsBrowserExtensionSessionClaims(deps.contacts.getExtensionRuntime?.(nodeId, extensionInstanceId))
          && supportsBrowserExtensionCodexDeviceHandoff(deps.contacts, nodeId, extensionInstanceId, generation, input.provider);
      };
      if (!node || !isCurrent()) throw refused();
      return { browserNodeId: nodeId, browserProfileId: input.profileId, targetId: input.targetId, tabId,
        extensionInstanceId, extensionGeneration: generation, computerName: node.name, isCurrent };
    },
  });
  const removeOwner = (id: string) => { controller.invalidateOwner(id); capabilities.revoke(id); owners.delete(id); };
  const recheckOwners = () => {
    for (const [id, previous] of owners) {
      const current = snapshot(id);
      if (!current || current.object !== previous.object || current.restartEpoch !== previous.restartEpoch
        || current.adapterGeneration !== previous.adapterGeneration || !capabilities.isCurrent(id, previous.generation)) {
        controller.invalidateOwner(id);
        if (capabilities.isCurrent(id, previous.generation)) capabilities.revoke(id);
        owners.delete(id);
      }
    }
  };
  const createInternalOwner = (attemptId: string): BrowserDeviceLoginInternalOwner | null => {
    if (closed || !/^[a-z0-9][a-z0-9-]{0,99}$/.test(attemptId)) return null;
    const sessionId = `${INTERNAL_OWNER_PREFIX}${attemptId}-${randomUUID()}`;
    const generation = randomUUID();
    internalOwners.set(sessionId, { object: {}, generation, attemptId });
    return { owner: { sessionId, generation }, release: () => { controller.invalidateOwner(sessionId); internalOwners.delete(sessionId); } };
  };
  const invalidateNode = (node: string | { id: string }) => controller.invalidateNode(typeof node === 'string' ? node : node.id);
  const ownerEvents = ['instance:state-update', 'instance:batch-update', 'instance:agent-changed'];
  for (const event of ownerEvents) deps.instances.on(event, recheckOwners);
  deps.instances.on('instance:removed', removeOwner);
  deps.nodes.on('node:disconnected', invalidateNode);
  deps.nodes.on('node:worker-restarted', invalidateNode);
  return { controller, createInternalOwner, stop: () => {
    if (closed) return;
    controller.shutdown(); closed = true; internalOwners.clear();
    setBrowserDeviceLoginCapabilityProvider(null); owners.clear();
    for (const event of ownerEvents) deps.instances.off(event, recheckOwners);
    deps.instances.off('instance:removed', removeOwner);
    deps.nodes.off('node:disconnected', invalidateNode);
    deps.nodes.off('node:worker-restarted', invalidateNode);
  } };
}

let active: (ReturnType<typeof createBrowserDeviceLoginRuntime> & { rpc: BrowserDeviceLoginRpcController }) | undefined;
let unregisterCleanup: (() => void) | undefined;
export function initializeBrowserDeviceLoginRuntime(input: {
  instanceManager: InstanceManager; registry: WorkerNodeRegistry; connection: WorkerNodeConnectionServer; transfers: CodexDeviceTransferRegistry;
}): void {
  unregisterCleanup?.(); active?.stop();
  const codex = createBrowserDeviceLoginRuntime({ instances: input.instanceManager, nodes: input.registry, connection: input.connection,
    transfers: input.transfers, profiles: getProviderAccountStore(), settings: () => getSettingsManager().getAll(),
    tabs: getBrowserExtensionTabStore(), copilotProfiles: getCopilotAccountRoutingService(), targets: getBrowserTargetRegistry(), contacts: getBrowserExtensionContactState(), commands: getBrowserExtensionCommandStore(),
    approvals: getBrowserApprovalStore(), ledger: getBrowserGatewayService().getDeviceLoginLedger(),
    signInUses: getProviderSignInAudit() });
  // Sign-ins a session starts for a command-line tool on this computer share the Codex tools and their session proof.
  const cli = createCliDeviceSignInRuntime({ instances: input.instanceManager, runner: createCliDeviceSignInRunner(),
    audit: { record: entry => getBrowserAuditStore().record(entry) }, settings: () => getSettingsManager().getAll(),
    isOwnerCurrent: owner => isBrowserDeviceLoginGenerationCurrent(owner.sessionId, owner.generation),
    fillCode: request => getBrowserGatewayService().fillDeviceSignInCode(request) });
  const runtime = { ...codex, stop: () => { cli.stop(); codex.stop(); }, rpc: composeDeviceLoginControllers(codex.controller, cli.controller) };
  active = runtime;
  unregisterCleanup = registerCleanup(() => { runtime.stop(); if (active === runtime) active = undefined; });
}
export function getBrowserDeviceLoginController(): BrowserDeviceLoginRpcController | undefined { return active?.rpc; }
/** The Codex controller with typed results, for the repair loop's own sign-ins. */
export function getCodexDeviceLoginController(): BrowserDeviceLoginOperationController | undefined { return active?.controller; }
/** An owner for the repair loop's sign-ins, or null when the runtime is not running. */
export function createBrowserDeviceLoginInternalOwner(attemptId: string): BrowserDeviceLoginInternalOwner | null {
  return active?.createInternalOwner(attemptId) ?? null;
}
