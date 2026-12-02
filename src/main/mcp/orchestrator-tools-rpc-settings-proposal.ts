import { randomUUID } from 'node:crypto';
import { SettingsPrivilegedSetPayloadSchema } from '@contracts/schemas/settings';
import { SETTINGS_METADATA, type AppSettings } from '../../shared/types/settings.types';
import type { PermissionDecision, PermissionRequest } from '../../shared/types/permission-registry.types';
import {
  coerceRendererSettingValue,
  getSettingsToolPolicy,
  requireKnownSettingsToolKey,
  settingsValueForTool,
} from '../core/config/settings-control-policy';
import { AGENT_POWER_SWITCH_KEYS, PRIVILEGED_CLI_OPERATOR_ONLY_KEYS } from '../core/config/settings-privileged-keys';
import { getLogger } from '../logging/logger';
import type { SettingsManagerForTools, SettingsToolContext, SettingsToolSetResult } from './orchestrator-settings-tools';

const logger = getLogger('SettingsProposal');

export const SETTINGS_PROPOSE_METHOD = 'orchestrator_tools.settings.propose';
const APPROVAL_TIMEOUT_MS = 10 * 60_000;
/** The card shows the whole before and after; a value too long to show in full cannot be approved faithfully. */
const MAX_SHOWN_CHARS = 4_000;

export interface SettingsProposalDeps {
  isEnabled(): boolean;
  /** Resolves with the decision only; the caller applies the change solely for a person's yes. */
  requestApproval(request: PermissionRequest, signal?: AbortSignal): Promise<PermissionDecision>;
}

/**
 * An agent proposes a change to an operator-only setting. Nothing is written until James approves a card that shows
 * the exact before and after, so a declined or expired card leaves the setting as it was.
 */
export async function proposeOperatorSetting(
  context: SettingsToolContext,
  instanceId: string,
  payload: Record<string, unknown>,
  deps: SettingsProposalDeps,
  signal?: AbortSignal,
): Promise<SettingsToolSetResult> {
  if (!deps.isEnabled()) {
    throw new Error('Setting proposals are off. James can turn on "Let agents propose changes to protected settings" in Settings, Advanced, Security.');
  }
  const args = SettingsPrivilegedSetPayloadSchema.parse(payload);
  const key = requireKnownSettingsToolKey(args.key);
  if (AGENT_POWER_SWITCH_KEYS.has(key)) {
    throw new Error(`${key} switches on an agent power, so only James can change it in Settings.`);
  }
  if (!PRIVILEGED_CLI_OPERATOR_ONLY_KEYS.has(key)) {
    throw new Error(`${key} is not operator-only: change it directly with \`aio-mcp settings set\`.`);
  }
  const policy = getSettingsToolPolicy(key);
  if (policy.tier === 'secret') throw new Error(`${key} holds a secret, so it cannot be proposed or shown on a card.`);
  const manager = context.settingsManager;
  if (!manager) throw new Error('settings tools are unavailable: SettingsManager is not wired in this process');

  const { value } = coerceRendererSettingValue(key, args.value);
  const before = manager.get(key);
  const beforeShown = show(settingsValueForTool(key, before, policy));
  const afterShown = show(settingsValueForTool(key, value, policy));
  if (beforeShown === afterShown) throw new Error(`${key} already has that value.`);
  if (beforeShown.length > MAX_SHOWN_CHARS || afterShown.length > MAX_SHOWN_CHARS) {
    throw new Error(`The before or after of ${key} is too long to show on an approval card in full, so it cannot be proposed.`);
  }

  signal?.throwIfAborted();
  const label = SETTINGS_METADATA.find((metadata) => metadata.key === key)?.label ?? key;
  const request: PermissionRequest = {
    id: `settings_proposal_${randomUUID()}`,
    instanceId,
    action: 'settings_change_proposal',
    description: `An agent asks to change the protected setting "${label}". Nothing changes unless you approve this.`,
    details: { setting: key, before: beforeShown, after: afterShown },
    createdAt: Date.now(),
    timeoutMs: APPROVAL_TIMEOUT_MS,
  };
  logger.info('Setting change proposed by an agent', { key, instanceId });
  const decision = await deps.requestApproval(request, signal);
  signal?.throwIfAborted();
  if (!decision.granted || decision.decidedBy !== 'user') {
    logger.info('Setting change proposal not approved', { key, instanceId, decidedBy: decision.decidedBy });
    throw new Error(decision.decidedBy === 'timeout'
      ? `${key} was not changed: the request expired before James answered.`
      : `${key} was not changed: James did not approve it.`);
  }
  // James approved this exact before and after; if the setting moved while the card was open, do not apply it.
  if (show(settingsValueForTool(key, manager.get(key), policy)) !== beforeShown) {
    throw new Error(`${key} changed while the card was open, so the approved change was not applied. Propose it again.`);
  }
  applyValue(manager, key, value);
  const persisted = manager.get(key);
  context.broadcastSettingsChange?.({ key, value: persisted });
  logger.info('Setting changed by an agent proposal that James approved', {
    key, instanceId, approvedBy: 'James', decidedAt: decision.decidedAt, oldValue: beforeShown, newValue: afterShown,
  });
  return { ok: true, key, oldValue: settingsValueForTool(key, before, policy), newValue: settingsValueForTool(key, persisted, policy), restartRequired: policy.restartRequired };
}

function applyValue<K extends keyof AppSettings>(manager: SettingsManagerForTools, key: K, value: AppSettings[K]): void {
  manager.set(key, value);
}

function show(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value) ?? 'undefined';
}

/** The real approval queue and settings switch. Loaded lazily to keep them out of the RPC server's module graph. */
async function defaultDeps(): Promise<SettingsProposalDeps> {
  const [{ getPermissionRegistry }, { getSettingsManager }] = await Promise.all([
    import('../orchestration/permission-registry'),
    import('../core/config/settings-manager'),
  ]);
  return {
    isEnabled: () => getSettingsManager().get('agentSettingProposalsEnabled') === true,
    requestApproval: (request, signal) => {
      const registry = getPermissionRegistry();
      const cancel = (): void => { registry.resolve(request.id, false, 'cancelled'); };
      signal?.addEventListener('abort', cancel, { once: true });
      return registry.requestPermission(request).finally(() => signal?.removeEventListener('abort', cancel));
    },
  };
}

export async function dispatchSettingsProposalRpc(
  instanceId: string,
  payload: Record<string, unknown>,
  context: SettingsToolContext,
  signal?: AbortSignal,
  injected?: SettingsProposalDeps,
): Promise<SettingsToolSetResult> {
  return proposeOperatorSetting(context, instanceId, payload, injected ?? await defaultDeps(), signal);
}
