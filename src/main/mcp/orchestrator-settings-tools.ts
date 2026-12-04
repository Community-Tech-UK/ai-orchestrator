/**
 * Orchestrator settings MCP tools.
 *
 * Adds a policy-checked programmatic settings surface to the existing
 * orchestrator-tools MCP server. Settings writes still go through
 * SettingsManager, so the normal validation, normalization, cache invalidation,
 * and event emission paths stay central.
 */

import type { z } from 'zod';
import {
  SettingsPrivilegedGetPayloadSchema,
  SettingsPrivilegedListPayloadSchema,
  SettingsPrivilegedResetPayloadSchema,
  SettingsPrivilegedSetPayloadSchema,
  SettingsToolGetPayloadSchema,
  SettingsToolListPayloadSchema,
  SettingsToolResetPayloadSchema,
  SettingsToolSetPayloadSchema,
  SettingsToolUpdateNodeConfigPayloadSchema,
} from '@contracts/schemas/settings';
import {
  DEFAULT_SETTINGS,
  SETTINGS_METADATA,
  type AppSettings,
} from '../../shared/types/settings.types';
import {
  assertPrivilegedSettingsCliWritable,
  assertReadableSetting,
  assertWritableSetting,
  coerceRendererSettingValue,
  coerceWritableSettingValue,
  getSettingsToolPolicy,
  isPrivilegedSettingsCliWritable,
  requireKnownSettingsToolKey,
  settingsValueForTool,
  type SettingsToolPolicy,
  type SettingsToolPolicyTier,
} from '../core/config/settings-control-policy';
import { isCheckedChannelOnlySettingKey } from '../core/config/settings-privileged-keys';
import { getLogger } from '../logging/logger';
import { accountListRefusals } from '../providers/account-pool/provider-account-list-rules';
import type { PooledProvider } from '../../shared/types/provider-account.types';
import type { McpServerToolDefinition } from './mcp-server-tools';

const logger = getLogger('SettingsTools');

export { SETTINGS_TOOL_POLICY, getSettingsToolPolicy } from '../core/config/settings-control-policy';

export type SettingsToolListArgs = z.infer<typeof SettingsToolListPayloadSchema>;
export type SettingsToolGetArgs = z.infer<typeof SettingsToolGetPayloadSchema>;
export type SettingsToolSetArgs = z.infer<typeof SettingsToolSetPayloadSchema>;
export type SettingsToolResetArgs = z.infer<typeof SettingsToolResetPayloadSchema>;
export type SettingsPrivilegedListArgs = z.infer<typeof SettingsPrivilegedListPayloadSchema>;
export type SettingsPrivilegedGetArgs = z.infer<typeof SettingsPrivilegedGetPayloadSchema>;
export type SettingsPrivilegedSetArgs = z.infer<typeof SettingsPrivilegedSetPayloadSchema>;
export type SettingsPrivilegedResetArgs = z.infer<typeof SettingsPrivilegedResetPayloadSchema>;
export type SettingsToolUpdateNodeConfigArgs = z.infer<
  typeof SettingsToolUpdateNodeConfigPayloadSchema
>;

export interface SettingsManagerForTools {
  getAll(): AppSettings;
  get<K extends keyof AppSettings>(key: K): AppSettings[K];
  set<K extends keyof AppSettings>(key: K, value: AppSettings[K]): void;
  resetOne<K extends keyof AppSettings>(key: K): void;
}

export type SettingsChangeBroadcaster = (payload: {
  key: keyof AppSettings;
  value: AppSettings[keyof AppSettings];
}) => void;

export type UpdateNodeConfigFn = (
  args: SettingsToolUpdateNodeConfigArgs,
) => Promise<unknown>;

export interface SettingsToolContext {
  settingsManager?: SettingsManagerForTools | null;
  broadcastSettingsChange?: SettingsChangeBroadcaster | null;
  updateNodeConfig?: UpdateNodeConfigFn | null;
  /** The account ids live sessions are using, so a privileged write of the account list cannot remove one. */
  accountProfilesInUse?: ((provider: PooledProvider) => readonly string[]) | null;
}

export interface SettingsToolListItem {
  key: keyof AppSettings;
  value: unknown;
  defaultValue: unknown;
  type: string;
  category: string;
  /** Writable through the safe `set_setting` MCP tool (open tier only). */
  writable: boolean;
  restartRequired: boolean;
  description: string;
  policyTier: SettingsToolPolicyTier;
  /**
   * Writable through the privileged `aio-mcp settings` CLI, which is broader
   * than `writable`. Only the privileged RPC methods populate this, so the safe
   * MCP tool output is unchanged.
   */
  cliWritable?: boolean;
}

export interface SettingsToolListResult {
  count: number;
  settings: SettingsToolListItem[];
}

export interface SettingsToolGetResult {
  key: keyof AppSettings;
  value: unknown;
  restartRequired: boolean;
  /** Writable through the safe `set_setting` MCP tool (open tier only). */
  writable: boolean;
  policyTier: SettingsToolPolicyTier;
  /** Writable through the privileged CLI; see {@link SettingsToolListItem}. */
  cliWritable?: boolean;
}

export interface SettingsToolSetResult {
  ok: true;
  key: keyof AppSettings;
  oldValue: unknown;
  newValue: unknown;
  restartRequired: boolean;
}

const metadataByKey = new Map(SETTINGS_METADATA.map((metadata) => [metadata.key, metadata]));

export function createSettingsToolDefinitions(
  context: SettingsToolContext,
): McpServerToolDefinition[] {
  return [
    {
      name: 'list_settings',
      description:
        'List Harness app settings that agents can inspect. Values are redacted for secret-tier keys, and each row reports whether it can be changed with set_setting/reset_setting plus whether a restart is required.',
      inputSchema: {
        type: 'object',
        properties: {
          category: {
            type: 'string',
            description:
              'Optional category filter, such as general, display, orchestration, memory, advanced, review, network, mcp, rtk, remote-nodes, mobile, or auxiliary-llm.',
          },
        },
        required: [],
        additionalProperties: false,
      },
      handler: async (args) => {
        const parsed = SettingsToolListPayloadSchema.parse(args ?? {});
        return listSettingsForTools(context, parsed);
      },
    },
    {
      name: 'get_setting',
      description:
        'Read one Harness app setting by key. Secret-tier settings are never returned; use list_settings to discover whether a key is readable and writable.',
      inputSchema: {
        type: 'object',
        properties: {
          key: { type: 'string', description: 'Setting key from list_settings.' },
        },
        required: ['key'],
        additionalProperties: false,
      },
      handler: async (args) => {
        const parsed = SettingsToolGetPayloadSchema.parse(args);
        return getSettingForTools(context, parsed);
      },
    },
    {
      name: 'set_setting',
      description:
        'Set one writable Harness app setting. Refuses read-only and secret keys. JSON-backed settings such as auxiliaryLlmSlotsJson accept real objects and are stringified internally.',
      inputSchema: {
        type: 'object',
        properties: {
          key: { type: 'string', description: 'Writable setting key from list_settings.' },
          value: { description: 'New setting value. Type must match the setting.' },
        },
        required: ['key', 'value'],
        additionalProperties: false,
      },
      handler: async (args) => {
        const parsed = SettingsToolSetPayloadSchema.parse(args);
        return setSettingForTools(context, parsed);
      },
    },
    {
      name: 'reset_setting',
      description:
        'Reset one writable Harness app setting to its built-in default. Refuses read-only and secret keys for the same policy reasons as set_setting.',
      inputSchema: {
        type: 'object',
        properties: {
          key: { type: 'string', description: 'Writable setting key from list_settings.' },
        },
        required: ['key'],
        additionalProperties: false,
      },
      handler: async (args) => {
        const parsed = SettingsToolResetPayloadSchema.parse(args);
        return resetSettingForTools(context, parsed);
      },
    },
    {
      name: 'update_node_config',
      description:
        'Push a sensitive per-node worker config.update to a connected remote node using the same service-scoped path as the Settings UI. Supports browserAutomation, androidAutomation, extensionRelay, and fileTransfer blocks; call list_remote_nodes first to find the node.',
      inputSchema: {
        type: 'object',
        properties: {
          nodeId: {
            type: 'string',
            description:
              'Connected worker node id or exact node name, for example "windows-pc".',
          },
          browserAutomation: {
            type: 'object',
            properties: {
              enabled: { type: 'boolean' },
              profileDir: { type: 'string' },
              headless: { type: 'boolean' },
              chromePath: { type: 'string' },
              remoteDebuggingPort: { type: 'integer', minimum: 1, maximum: 65535 },
            },
            required: ['enabled'],
            additionalProperties: false,
          },
          androidAutomation: {
            type: 'object',
            properties: {
              enabled: { type: 'boolean' },
              sdkPath: { type: 'string' },
              defaultAvd: { type: 'string' },
              headlessEmulator: { type: 'boolean' },
              maxEmulators: { type: 'integer', minimum: 1, maximum: 4 },
              bootTimeoutMs: { type: 'integer', minimum: 10000, maximum: 600000 },
              allowPhysicalDevices: { type: 'boolean' },
              injectMaestroMcp: { type: 'boolean' },
              appiumMcp: { type: 'boolean' },
              mobileMcpVersion: { type: 'string' },
            },
            required: ['enabled'],
            additionalProperties: false,
          },
          extensionRelay: {
            type: 'object',
            properties: {
              enabled: { type: 'boolean' },
            },
            required: ['enabled'],
            additionalProperties: false,
          },
          fileTransfer: {
            type: 'object',
            properties: {
              enabled: { type: 'boolean' },
              roots: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    id: { type: 'string' },
                    label: { type: 'string' },
                    path: { type: 'string' },
                    read: { type: 'boolean' },
                    write: { type: 'boolean' },
                    approvalRequired: { type: 'boolean' },
                  },
                  required: ['id', 'label', 'path', 'read', 'write'],
                  additionalProperties: false,
                },
                maxItems: 64,
              },
              maxFileBytes: { type: 'integer', minimum: 1, maximum: 50 * 1024 * 1024 },
            },
            required: ['enabled'],
            additionalProperties: false,
          },
        },
        required: ['nodeId'],
        additionalProperties: false,
      },
      handler: async (args) => {
        const parsed = SettingsToolUpdateNodeConfigPayloadSchema.parse(args);
        if (!context.updateNodeConfig) {
          throw new Error(
            'update_node_config is unavailable: remote node config updates are not wired in this process',
          );
        }
        logger.info('Node config update requested via MCP tool', {
          source: 'mcp-tool',
          nodeId: parsed.nodeId,
          blocks: Object.keys(parsed).filter((key) => key !== 'nodeId'),
        });
        return context.updateNodeConfig(parsed);
      },
    },
  ];
}

export function listSettingsForTools(
  context: SettingsToolContext,
  args: SettingsToolListArgs,
): SettingsToolListResult {
  const manager = requireSettingsManager(context);
  const current = manager.getAll();
  const all = Object.keys(DEFAULT_SETTINGS) as (keyof AppSettings)[];
  const settings = all
    .map((key): SettingsToolListItem => describeSetting(key, current[key]))
    .filter((item) => !args.category || item.category === args.category);
  return { count: settings.length, settings };
}

export function getSettingForTools(
  context: SettingsToolContext,
  args: SettingsToolGetArgs,
): SettingsToolGetResult {
  const key = requireKnownSettingsToolKey(args.key);
  const policy = getSettingsToolPolicy(key);
  assertReadableSetting(key, policy);
  return {
    key,
    value: settingsValueForTool(key, requireSettingsManager(context).get(key), policy),
    restartRequired: policy.restartRequired,
    writable: policy.tier === 'open',
    policyTier: policy.tier,
  };
}

export function setSettingForTools(
  context: SettingsToolContext,
  args: SettingsToolSetArgs,
): SettingsToolSetResult {
  const { key, value: nextRaw, policy } = coerceWritableSettingValue(
    args.key,
    args.value,
  );
  const manager = requireSettingsManager(context);
  const oldRaw = manager.get(key);
  manager.set(key, nextRaw);
  const persistedRaw = manager.get(key);
  context.broadcastSettingsChange?.({ key, value: persistedRaw });
  logSettingMutation('set_setting', 'mcp-tool', key, oldRaw, persistedRaw, policy);
  return mutationResult(key, oldRaw, persistedRaw, policy);
}

export function resetSettingForTools(
  context: SettingsToolContext,
  args: SettingsToolResetArgs,
): SettingsToolSetResult {
  const key = requireKnownSettingsToolKey(args.key);
  const policy = getSettingsToolPolicy(key);
  assertWritableSetting(key, policy);
  const manager = requireSettingsManager(context);
  const oldRaw = manager.get(key);
  manager.resetOne(key);
  const nextRaw = manager.get(key);
  context.broadcastSettingsChange?.({ key, value: nextRaw });
  logSettingMutation('reset_setting', 'mcp-tool', key, oldRaw, nextRaw, policy);
  return mutationResult(key, oldRaw, nextRaw, policy);
}

export function privilegedListSettings(
  context: SettingsToolContext,
  args: SettingsPrivilegedListArgs,
): SettingsToolListResult {
  // `args.all` used to be accepted and then discarded here, so `--all` looked
  // supported and silently did nothing. The privileged listing already returns
  // every setting the caller may see, so the flag has no work to do — it is
  // honoured as a no-op explicitly rather than swallowed.
  const base = listSettingsForTools(context, args);
  return {
    count: base.count,
    settings: base.settings.map((setting) => ({
      ...setting,
      cliWritable: isPrivilegedSettingsCliWritable(setting.key),
    })),
  };
}

export function privilegedGetSetting(
  context: SettingsToolContext,
  args: SettingsPrivilegedGetArgs,
): SettingsToolGetResult {
  const result = getSettingForTools(context, args);
  return { ...result, cliWritable: isPrivilegedSettingsCliWritable(result.key) };
}

export function privilegedSetSetting(
  context: SettingsToolContext,
  args: SettingsPrivilegedSetArgs,
): SettingsToolSetResult {
  // Authorize before parsing the caller-supplied value, so an operator-only key
  // always reports the operator-only refusal rather than leaking a value-shape
  // error for a write that was never permitted in the first place.
  const key = requireKnownSettingsToolKey(args.key);
  assertPrivilegedSettingsCliWritable(key);
  const { value } = coerceRendererSettingValue(key, args.value);
  const policy = getSettingsToolPolicy(key);
  const manager = requireSettingsManager(context);
  assertAccountRulesKept(context, manager, key, value);
  const oldRaw = manager.get(key);
  setManagerValue(manager, key, value);
  const persistedRaw = manager.get(key);
  context.broadcastSettingsChange?.({ key, value: persistedRaw });
  logSettingMutation('privileged_set', 'privileged-settings-cli', key, oldRaw, persistedRaw, policy);
  return mutationResult(key, oldRaw, persistedRaw, policy);
}

/**
 * The Accounts page changes the account list one step at a time through the account store, which refuses a step that
 * breaks one of its rules. The privileged command writes the list or the pool settings whole, so the same rules are
 * applied to the whole change here, and a refused change stores nothing.
 */
function assertAccountRulesKept(
  context: SettingsToolContext,
  manager: SettingsManagerForTools,
  key: keyof AppSettings,
  value: unknown,
): void {
  if (key !== 'providerAccountProfiles' && key !== 'providerAccountPools') return;
  const inUse = context.accountProfilesInUse;
  if (!inUse) throw new Error(`${key} was not changed: the running sessions' accounts could not be checked.`);
  const reasons = accountListRefusals({
    current: { profiles: manager.get('providerAccountProfiles'), pools: manager.get('providerAccountPools') },
    ...(key === 'providerAccountProfiles'
      ? { profiles: value as AppSettings['providerAccountProfiles'] }
      : { pools: value as AppSettings['providerAccountPools'] }),
    inUse,
  });
  if (reasons.length > 0) throw new Error(`${key} was not changed. ${reasons.join(' ')}`);
}

/** What a checked save reports: stored, or refused with one plain reason per problem. Nothing is stored on a refusal. */
export type CheckedSettingSaver = (
  key: string,
  value: unknown,
) => Promise<{ saved: true } | { saved: false; reasons: string[] }>;

/** The real checked saves, loaded on use so the app's services stay out of this module's graph. */
const defaultCheckedSettingSaver: CheckedSettingSaver = async (key, value) => {
  const { saveCheckedPlanQueueSetting } = await import('../plan-queue/plan-queue-checked-saves');
  return saveCheckedPlanQueueSetting(key, value);
};

/**
 * The privileged write of a setting that is saved only after a check the schema cannot make (see
 * `isCheckedChannelOnlySettingKey`). The checked service writes the list, so a refused list stores nothing and the
 * refusal says why in the service's own words. The write is logged and announced like any other privileged write.
 */
export async function privilegedSetCheckedSetting(
  context: SettingsToolContext,
  args: SettingsPrivilegedSetArgs,
  save: CheckedSettingSaver = defaultCheckedSettingSaver,
): Promise<SettingsToolSetResult> {
  const key = requireKnownSettingsToolKey(args.key);
  assertPrivilegedSettingsCliWritable(key);
  if (!isCheckedChannelOnlySettingKey(key)) {
    throw new Error(`${key} has no checked save; use the ordinary privileged write.`);
  }
  const policy = getSettingsToolPolicy(key);
  const manager = requireSettingsManager(context);
  const oldRaw = manager.get(key);
  const outcome = await save(key, args.value);
  if (!outcome.saved) {
    throw new Error(`${key} was not changed. ${outcome.reasons.join(' ')}`);
  }
  const persistedRaw = manager.get(key);
  context.broadcastSettingsChange?.({ key, value: persistedRaw });
  logSettingMutation('privileged_set', 'privileged-settings-cli', key, oldRaw, persistedRaw, policy);
  return mutationResult(key, oldRaw, persistedRaw, policy);
}

export function privilegedResetSetting(
  context: SettingsToolContext,
  args: SettingsPrivilegedResetArgs,
): SettingsToolSetResult {
  const key = requireKnownSettingsToolKey(args.key);
  assertPrivilegedSettingsCliWritable(key);
  const policy = getSettingsToolPolicy(key);
  const manager = requireSettingsManager(context);
  assertAccountRulesKept(context, manager, key, DEFAULT_SETTINGS[key]);
  const oldRaw = manager.get(key);
  manager.resetOne(key);
  const nextRaw = manager.get(key);
  context.broadcastSettingsChange?.({ key, value: nextRaw });
  logSettingMutation('privileged_reset', 'privileged-settings-cli', key, oldRaw, nextRaw, policy);
  return mutationResult(key, oldRaw, nextRaw, policy);
}

function describeSetting(
  key: keyof AppSettings,
  rawValue: AppSettings[keyof AppSettings],
): SettingsToolListItem {
  const metadata = metadataByKey.get(key);
  const policy = getSettingsToolPolicy(key);
  const category = metadata?.category ?? inferCategory(key);
  return {
    key,
    value: settingsValueForTool(key, rawValue, policy),
    defaultValue: settingsValueForTool(key, DEFAULT_SETTINGS[key], policy),
    type: metadata?.type ?? inferValueType(DEFAULT_SETTINGS[key]),
    category,
    writable: policy.tier === 'open',
    restartRequired: policy.restartRequired,
    description: metadata?.description ?? fallbackDescription(key),
    policyTier: policy.tier,
  };
}

function requireSettingsManager(context: SettingsToolContext): SettingsManagerForTools {
  if (!context.settingsManager) {
    throw new Error(
      'settings tools are unavailable: SettingsManager is not wired in this process',
    );
  }
  return context.settingsManager;
}

function setManagerValue<K extends keyof AppSettings>(
  manager: SettingsManagerForTools,
  key: K,
  value: AppSettings[K],
): void {
  manager.set(key, value);
}

function mutationResult(
  key: keyof AppSettings,
  oldRaw: AppSettings[keyof AppSettings],
  newRaw: AppSettings[keyof AppSettings],
  policy: SettingsToolPolicy,
): SettingsToolSetResult {
  return {
    ok: true,
    key,
    oldValue: settingsValueForTool(key, oldRaw, policy),
    newValue: settingsValueForTool(key, newRaw, policy),
    restartRequired: policy.restartRequired,
  };
}

function logSettingMutation(
  action: 'set_setting' | 'reset_setting' | 'privileged_set' | 'privileged_reset',
  source: 'mcp-tool' | 'privileged-settings-cli',
  key: keyof AppSettings,
  oldRaw: AppSettings[keyof AppSettings],
  newRaw: AppSettings[keyof AppSettings],
  policy: SettingsToolPolicy,
): void {
  logger.info(source === 'mcp-tool'
    ? 'Setting changed via MCP tool'
    : 'Setting changed via privileged settings CLI', {
    source,
    action,
    key,
    oldValue: settingsValueForTool(key, oldRaw, policy),
    newValue: settingsValueForTool(key, newRaw, policy),
    restartRequired: policy.restartRequired,
  });
}

function inferValueType(value: unknown): string {
  if (Array.isArray(value)) return 'array';
  if (value !== null && typeof value === 'object') return 'object';
  return typeof value;
}

function inferCategory(key: keyof AppSettings): string {
  if (key.startsWith('remoteNodes') || key.startsWith('thinClient')) return 'remote-nodes';
  if (key.startsWith('mobileGateway')) return 'mobile';
  if (key.startsWith('auxiliaryLlm')) return 'auxiliary-llm';
  if (key.startsWith('pause')) return 'network';
  if (key.startsWith('crossModelReview')) return 'review';
  if (key.startsWith('mcp')) return 'mcp';
  if (key.startsWith('rtk')) return 'rtk';
  if (
    key.startsWith('codebase') ||
    key.startsWith('codemem') ||
    key.startsWith('projectKnowledge') ||
    key === 'projectPluginTrust' ||
    key.startsWith('chromeDevtools') ||
    key === 'detectDegradedAdapterOutput' ||
    key === 'enableSpawnWorkerOffload' ||
    key === 'toolLoopAutoInterrupt' ||
    key === 'approvalAdjudicationEnabled' ||
    key === 'transcriptVirtualization'
  ) {
    return 'advanced';
  }
  return 'general';
}

function fallbackDescription(key: keyof AppSettings): string {
  return `Persisted Harness setting: ${key}.`;
}
