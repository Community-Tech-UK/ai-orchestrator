import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, type AppSettings } from '../../shared/types/settings.types';

const loggerMocks = vi.hoisted(() => ({
  info: vi.fn(),
}));

vi.mock('../logging/logger', () => ({
  getLogger: () => ({
    debug: vi.fn(),
    error: vi.fn(),
    info: loggerMocks.info,
    warn: vi.fn(),
  }),
}));

import {
  SETTINGS_TOOL_POLICY,
  createSettingsToolDefinitions,
  getSettingsToolPolicy,
  listSettingsForTools,
  privilegedGetSetting,
  privilegedListSettings,
  privilegedResetSetting,
  privilegedSetCheckedSetting,
  privilegedSetSetting,
  type SettingsManagerForTools,
} from './orchestrator-settings-tools';

function cloneSettings(): AppSettings {
  return JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as AppSettings;
}

function makeSettingsManager(initial: Partial<AppSettings> = {}) {
  const values: AppSettings = { ...cloneSettings(), ...initial };
  return {
    values,
    getAll: vi.fn(() => ({ ...values })),
    get: vi.fn(<K extends keyof AppSettings>(key: K) => values[key]) as SettingsManagerForTools['get'],
    set: vi.fn(<K extends keyof AppSettings>(key: K, value: AppSettings[K]) => {
      values[key] = (
        key === 'defaultCli' && value === 'openai' ? 'codex' : value
      ) as AppSettings[K];
    }),
    resetOne: vi.fn(<K extends keyof AppSettings>(key: K) => {
      values[key] = DEFAULT_SETTINGS[key];
    }),
  };
}

function toolByName(name: string, settings = makeSettingsManager(), overrides: {
  broadcastSettingsChange?: (payload: unknown) => void;
  updateNodeConfig?: (args: unknown) => Promise<unknown>;
} = {}) {
  const tools = createSettingsToolDefinitions({
    settingsManager: settings,
    broadcastSettingsChange: overrides.broadcastSettingsChange,
    updateNodeConfig: overrides.updateNodeConfig,
  });
  const tool = tools.find((candidate) => candidate.name === name);
  if (!tool) {
    throw new Error(`Missing tool: ${name}`);
  }
  return { tool, settings };
}

describe('orchestrator settings MCP tools', () => {
  it('classifies every AppSettings key explicitly', () => {
    expect(Object.keys(SETTINGS_TOOL_POLICY).sort()).toEqual(
      Object.keys(DEFAULT_SETTINGS).sort(),
    );
  });

  it('ships safe Microsoft Graph calendar defaults and explicit tool policies', () => {
    const defaults = DEFAULT_SETTINGS as unknown as Record<string, unknown>;
    const policies = SETTINGS_TOOL_POLICY as unknown as Record<
      string,
      { tier: string; restartRequired: boolean }
    >;

    expect(defaults).toMatchObject({
      graphClientId: 'fdbb0672-4089-48dc-bcc5-7121a331fcfc',
      graphAuthority: 'https://login.microsoftonline.com/organizations',
      graphScopesJson: JSON.stringify([
        'Calendars.ReadWrite',
        'offline_access',
        'openid',
        'profile',
        'User.Read',
      ]),
      graphAgentWritableAccountsJson: JSON.stringify(['james@communitytech.co.uk']),
    });
    expect(policies['graphClientId']).toMatchObject({ tier: 'read-only' });
    expect(policies['graphAuthority']).toMatchObject({ tier: 'read-only' });
    expect(policies['graphScopesJson']).toMatchObject({ tier: 'read-only' });
    expect(policies['graphAgentWritableAccountsJson']).toMatchObject({ tier: 'read-only' });
  });

  it('redacts secret settings in list_settings and marks read-only keys unwritable', async () => {
    const { tool } = toolByName('list_settings', makeSettingsManager({
      remoteNodesEnrollmentToken: 'redaction-test-value',
      defaultYoloMode: false,
      theme: 'light',
    }));

    const result = await tool.handler({}) as {
      settings: {
        key: keyof AppSettings;
        value: unknown;
        writable: boolean;
        policyTier: string;
      }[];
    };

    expect(result.settings.find((setting) => setting.key === 'theme')).toMatchObject({
      value: 'light',
      writable: true,
      policyTier: 'open',
    });
    expect(result.settings.find((setting) => setting.key === 'defaultYoloMode')).toMatchObject({
      writable: false,
      policyTier: 'read-only',
    });
    expect(result.settings.find((setting) => setting.key === 'remoteNodesEnrollmentToken')).toMatchObject({
      value: '[redacted]',
      writable: false,
      policyTier: 'secret',
    });
  });

  it('treats auxiliary endpoint config as secret because it can reference bearer credentials', async () => {
    const endpointConfig = JSON.stringify([{
      id: 'cloud',
      label: 'Cloud',
      provider: 'openai-compatible',
      baseUrl: 'https://llm.example.test',
      apiKeyEnv: 'AUX_API_KEY',
      source: 'manual',
      enabled: true,
    }]);
    const settings = makeSettingsManager({ auxiliaryLlmEndpointsJson: endpointConfig });
    const { tool: listTool } = toolByName('list_settings', settings);
    const listResult = await listTool.handler({}) as {
      settings: {
        key: keyof AppSettings;
        value: unknown;
        defaultValue: unknown;
        writable: boolean;
        policyTier: string;
      }[];
    };

    expect(listResult.settings.find((setting) => setting.key === 'auxiliaryLlmEndpointsJson'))
      .toMatchObject({
        value: '[redacted]',
        defaultValue: '[redacted]',
        writable: false,
        policyTier: 'secret',
      });

    const { tool: getTool } = toolByName('get_setting', settings);
    await expect(getTool.handler({ key: 'auxiliaryLlmEndpointsJson' })).rejects.toThrow(
      /secret setting/,
    );

    const { tool: setTool } = toolByName('set_setting', settings);
    await expect(
      setTool.handler({ key: 'auxiliaryLlmEndpointsJson', value: [] }),
    ).rejects.toThrow(/secret setting/);
  });

  it('filters list_settings by category', async () => {
    const { tool } = toolByName('list_settings');

    const result = await tool.handler({ category: 'display' }) as {
      settings: { key: keyof AppSettings; category: string }[];
    };

    expect(result.settings.some((setting) => setting.key === 'theme')).toBe(true);
    expect(result.settings.every((setting) => setting.category === 'display')).toBe(true);
  });

  it('refuses to read secret settings', async () => {
    const { tool } = toolByName('get_setting', makeSettingsManager({
      remoteNodesEnrollmentToken: 'redaction-test-value',
    }));

    await expect(tool.handler({ key: 'remoteNodesEnrollmentToken' })).rejects.toThrow(
      /secret setting/,
    );
  });

  it('refuses writes to read-only and secret settings', async () => {
    const settings = makeSettingsManager();
    const { tool } = toolByName('set_setting', settings);

    await expect(tool.handler({ key: 'defaultYoloMode', value: true })).rejects.toThrow(
      /read-only/,
    );
    await expect(
      tool.handler({ key: 'remoteNodesEnrollmentToken', value: 'redaction-test-value' }),
    ).rejects.toThrow(/secret setting/);
    expect(settings.set).not.toHaveBeenCalled();
  });

  it('prevents ordinary MCP tools from weakening Computer Use policy', async () => {
    const settings = makeSettingsManager();
    const { tool } = toolByName('set_setting', settings);

    await expect(tool.handler({
      key: 'computerUseRequireApprovalForInput',
      value: false,
    })).rejects.toThrow(/read-only/);
    await expect(tool.handler({
      key: 'computerUseAllowedAppsJson',
      value: '["com.example.untrusted"]',
    })).rejects.toThrow(/read-only/);
  });

  it('sets open settings, broadcasts the raw AppSettings value, and reports audit-safe values', async () => {
    const broadcast = vi.fn();
    const settings = makeSettingsManager({ theme: 'dark' });
    const { tool } = toolByName('set_setting', settings, { broadcastSettingsChange: broadcast });

    const result = await tool.handler({ key: 'theme', value: 'light' });

    expect(settings.set).toHaveBeenCalledWith('theme', 'light');
    expect(broadcast).toHaveBeenCalledWith({ key: 'theme', value: 'light' });
    expect(result).toMatchObject({
      ok: true,
      key: 'theme',
      oldValue: 'dark',
      newValue: 'light',
      restartRequired: false,
    });
  });

  it('reports and broadcasts the normalized value persisted by SettingsManager', async () => {
    const broadcast = vi.fn();
    const settings = makeSettingsManager({ defaultCli: 'auto' });
    const { tool } = toolByName('set_setting', settings, { broadcastSettingsChange: broadcast });

    const result = await tool.handler({ key: 'defaultCli', value: 'openai' });

    expect(settings.set).toHaveBeenCalledWith('defaultCli', 'openai');
    expect(settings.get).toHaveBeenLastCalledWith('defaultCli');
    expect(broadcast).toHaveBeenCalledWith({ key: 'defaultCli', value: 'codex' });
    expect(result).toMatchObject({
      ok: true,
      key: 'defaultCli',
      oldValue: 'auto',
      newValue: 'codex',
    });
  });

  it('round-trips writable JSON blob settings as real objects for tool callers', async () => {
    const broadcast = vi.fn();
    const settings = makeSettingsManager({
      auxiliaryLlmSlotsJson: JSON.stringify({
        compression: {
          enabled: true,
          provider: 'auto',
          tier: 'quality',
          maxInputTokens: 96000,
          maxOutputTokens: 4096,
          temperature: 0.2,
          timeoutMs: 60000,
          requireJson: false,
          allowFrontierFallback: true,
        },
      }),
    });
    const { tool } = toolByName('set_setting', settings, { broadcastSettingsChange: broadcast });
    const nextSlots = {
      compression: {
        enabled: false,
        provider: 'auto',
        tier: 'quality',
        maxInputTokens: 64000,
        maxOutputTokens: 2048,
        temperature: 0.1,
        timeoutMs: 45000,
        requireJson: false,
        allowFrontierFallback: true,
      },
    };

    const result = await tool.handler({
      key: 'auxiliaryLlmSlotsJson',
      value: nextSlots,
    });

    expect(settings.set).toHaveBeenCalledWith(
      'auxiliaryLlmSlotsJson',
      JSON.stringify(nextSlots),
    );
    expect(broadcast).toHaveBeenCalledWith({
      key: 'auxiliaryLlmSlotsJson',
      value: JSON.stringify(nextSlots),
    });
    expect(result).toMatchObject({
      newValue: nextSlots,
    });
  });

  it('requires every open setting policy to carry a runtime value schema', () => {
    for (const [key, policy] of Object.entries(SETTINGS_TOOL_POLICY)) {
      if (policy.tier !== 'open') {
        continue;
      }
      expect(policy).toHaveProperty('schema');
      const schema = (policy as { schema?: { safeParse: (value: unknown) => { success: boolean } } }).schema;
      expect(schema?.safeParse(DEFAULT_SETTINGS[key as keyof AppSettings]).success).toBe(true);
    }
  });

  it('rejects malformed nested values for open settings instead of only checking top-level shape', async () => {
    const settings = makeSettingsManager();
    const { tool } = toolByName('set_setting', settings);

    await expect(
      tool.handler({ key: 'defaultModelByProvider', value: { claude: 123 } }),
    ).rejects.toThrow(/Invalid value/);
    await expect(
      tool.handler({ key: 'customModelsByProvider', value: { claude: 'not-an-array' } }),
    ).rejects.toThrow(/Invalid value/);
    await expect(
      tool.handler({ key: 'customModelsByProvider', value: { claude: ['future-model', ''] } }),
    ).rejects.toThrow(/Invalid value/);
    await expect(
      tool.handler({ key: 'crossModelReviewProviders', value: ['gemini', 'not-a-provider'] }),
    ).rejects.toThrow(/Invalid value/);
    await expect(
      tool.handler({
        key: 'auxiliaryLlmSlotsJson',
        value: { compression: { enabled: 'yes' } },
      }),
    ).rejects.toThrow(/Invalid value/);
    expect(settings.set).not.toHaveBeenCalled();
  });

  it('accepts provider-specific custom model arrays as an open setting', async () => {
    const broadcast = vi.fn();
    const settings = makeSettingsManager({ customModelsByProvider: {} });
    const { tool } = toolByName('set_setting', settings, { broadcastSettingsChange: broadcast });
    const customModels = { claude: ['claude-future-opus'], codex: ['gpt-9-codex'] };

    const result = await tool.handler({
      key: 'customModelsByProvider',
      value: customModels,
    });

    expect(settings.set).toHaveBeenCalledWith('customModelsByProvider', customModels);
    expect(broadcast).toHaveBeenCalledWith({
      key: 'customModelsByProvider',
      value: customModels,
    });
    expect(result).toMatchObject({
      ok: true,
      key: 'customModelsByProvider',
      newValue: customModels,
    });
  });

  it('accepts an optional HTTP(S) remote model catalog override URL as an open setting', async () => {
    const broadcast = vi.fn();
    const settings = makeSettingsManager({ modelCatalogRemoteOverrideUrl: '' });
    const { tool } = toolByName('set_setting', settings, { broadcastSettingsChange: broadcast });

    const result = await tool.handler({
      key: 'modelCatalogRemoteOverrideUrl',
      value: 'https://catalog.example.com/models-override.json',
    });

    expect(settings.set).toHaveBeenCalledWith(
      'modelCatalogRemoteOverrideUrl',
      'https://catalog.example.com/models-override.json',
    );
    expect(broadcast).toHaveBeenCalledWith({
      key: 'modelCatalogRemoteOverrideUrl',
      value: 'https://catalog.example.com/models-override.json',
    });
    expect(result).toMatchObject({
      ok: true,
      key: 'modelCatalogRemoteOverrideUrl',
      newValue: 'https://catalog.example.com/models-override.json',
    });
  });

  it('logs an audit line for successful tool-initiated mutations', async () => {
    loggerMocks.info.mockClear();
    const settings = makeSettingsManager({ theme: 'dark' });
    const { tool } = toolByName('set_setting', settings);

    await tool.handler({ key: 'theme', value: 'light' });

    expect(loggerMocks.info).toHaveBeenCalledWith('Setting changed via MCP tool', {
      source: 'mcp-tool',
      action: 'set_setting',
      key: 'theme',
      oldValue: 'dark',
      newValue: 'light',
      restartRequired: false,
    });
  });

  it('resets an open setting and returns the default value', async () => {
    const broadcast = vi.fn();
    const settings = makeSettingsManager({ theme: 'light' });
    const { tool } = toolByName('reset_setting', settings, { broadcastSettingsChange: broadcast });

    const result = await tool.handler({ key: 'theme' });

    expect(settings.resetOne).toHaveBeenCalledWith('theme');
    expect(broadcast).toHaveBeenCalledWith({ key: 'theme', value: DEFAULT_SETTINGS.theme });
    expect(result).toMatchObject({
      ok: true,
      key: 'theme',
      oldValue: 'light',
      newValue: DEFAULT_SETTINGS.theme,
    });
  });

  it('forwards update_node_config to the injected node config updater', async () => {
    const updateNodeConfig = vi.fn(async (args: unknown) => ({ ok: true, args }));
    const { tool } = toolByName('update_node_config', makeSettingsManager(), { updateNodeConfig });

    const result = await tool.handler({
      nodeId: 'windows-pc',
      extensionRelay: { enabled: true },
    });

    expect(updateNodeConfig).toHaveBeenCalledWith({
      nodeId: 'windows-pc',
      extensionRelay: { enabled: true },
    });
    expect(result).toMatchObject({ ok: true });
  });

  it('keeps unknown future keys fail-closed', () => {
    expect(getSettingsToolPolicy('futureTokenSetting')).toMatchObject({
      tier: 'secret',
      restartRequired: false,
    });
    expect(getSettingsToolPolicy('futureRegularSetting')).toMatchObject({
      tier: 'read-only',
      restartRequired: false,
    });
  });
});

/** One valid, non-default value for each of the 21 settings James opened to the command on 2026-12-04 (after the 13). */
const copilotProfile = (id: string, isDefault = false) => ({
  id, label: id, expectedLogin: null, host: 'github.com', accountKind: 'personal' as const,
  scopePolicy: 'default-eligible' as const, automationPolicy: 'allow-routed' as const, isDefault, createdAt: 1, updatedAt: 1,
});
const copilotRule = (id: string, profileId: string, owner = 'acme') => ({
  id, profileId, matcher: { type: 'owner' as const, host: 'github.com', owner }, isProtected: false, createdAt: 1, updatedAt: 1,
});
const SECOND_ROUND_VALUES = {
  computerUseEnabled: true,
  computerUseAllowedAppsJson: '["com.example.Editor"]',
  computerUseDeniedAppsJson: '["com.example.Terminal"]',
  computerUseRequireApprovalForInput: false,
  computerUseStoreScreenshotsForEscalations: true,
  computerUseAutonomyLevel: 'guarded',
  graphClientId: 'client-id-placeholder',
  graphAuthority: 'https://login.microsoftonline.com/common',
  graphScopesJson: '["User.Read"]',
  graphAgentWritableAccountsJson: '["someone@example.test"]',
  graphAlwaysAllowedChanges: { 'someone@example.test': ['graph_mail_send'] },
  workspaceSecretsEnabled: false,
  workspaceSecretsAllowAgentRequests: false,
  browserSecretObservationProtectionEnabled: false,
  browserLocalComputerEnabled: true,
  allowPrCreation: { '/work/shop': true },
  providersExcludedFromAutomation: ['copilot'],
  copilotAccountProfiles: [copilotProfile('work-ab12', true)],
  copilotAccountRoutingRules: [copilotRule('rule-1', 'work-ab12')],
  keepSessionsGoing: 'flag-only',
  providerSignalFenceEnabled: false,
} as const satisfies Partial<AppSettings>;

describe('the privileged settings command', () => {
  function privilegedList() {
    const settings = makeSettingsManager();
    const result = privilegedListSettings({ settingsManager: settings }, {});
    return new Map(result.settings.map((setting) => [setting.key, setting]));
  }
  const commandContext = (settings: ReturnType<typeof makeSettingsManager>) => ({
    settingsManager: settings,
    accountProfilesInUse: () => [],
    copilotProfilesInUse: () => [],
    connectedGraphAccountEmails: () => ['someone@example.test'],
  });

  it('reports the safe tool tier for read-only and secret-tier keys, with no per-key CLI flag', () => {
    const byKey = privilegedList();

    expect(byKey.get('defaultYoloMode')).toMatchObject({ policyTier: 'read-only', writable: false });
    expect(byKey.get('remoteNodesEnrollmentToken')).toMatchObject({ policyTier: 'secret', value: '[redacted]', writable: false });
    expect([...byKey.values()].every((setting) => !('cliWritable' in setting))).toBe(true);
    expect(privilegedGetSetting({ settingsManager: makeSettingsManager() }, { key: 'computerUseEnabled' }))
      .not.toHaveProperty('cliWritable');
  });

  it('lists the same rows as the safe list, so nothing is hidden or marked refused', () => {
    const settings = makeSettingsManager();
    const safe = listSettingsForTools({ settingsManager: settings }, {});
    expect(privilegedListSettings({ settingsManager: settings }, {})).toEqual(safe);
  });

  it('has a sample value for each of the 21 keys that differs from its default', () => {
    expect(Object.keys(SECOND_ROUND_VALUES)).toHaveLength(21);
    for (const [key, value] of Object.entries(SECOND_ROUND_VALUES)) {
      expect(value, key).not.toEqual(DEFAULT_SETTINGS[key as keyof AppSettings]);
    }
  });

  it.each(Object.entries(SECOND_ROUND_VALUES) as [keyof AppSettings, unknown][])(
    'writes and resets %s, logs each write, and leaves the safe tools closed to it',
    async (key, value) => {
      // A routing rule needs the account it names to exist.
      const settings = makeSettingsManager(key === 'copilotAccountRoutingRules'
        ? { copilotAccountProfiles: [copilotProfile('work-ab12', true)] }
        : {});
      const context = commandContext(settings);
      const before = DEFAULT_SETTINGS[key];

      // The safe tools stay closed: these keys are read-only tier.
      await expect(toolByName('set_setting', settings).tool.handler({ key, value })).rejects.toThrow(/read-only/);
      await expect(toolByName('reset_setting', settings).tool.handler({ key })).rejects.toThrow(/read-only/);
      expect(settings.set).not.toHaveBeenCalled();
      expect(settings.resetOne).not.toHaveBeenCalled();

      loggerMocks.info.mockClear();
      expect(privilegedSetSetting(context, { key, value: value as NonNullable<unknown> })).toMatchObject({ key, newValue: value });
      expect(settings.values[key]).toEqual(value);
      expect(loggerMocks.info).toHaveBeenLastCalledWith(
        'Setting changed via privileged settings CLI',
        expect.objectContaining({ action: 'privileged_set', source: 'privileged-settings-cli', key }),
      );

      loggerMocks.info.mockClear();
      privilegedResetSetting(context, { key });
      expect(settings.values[key]).toEqual(before);
      expect(loggerMocks.info).toHaveBeenLastCalledWith(
        'Setting changed via privileged settings CLI',
        expect.objectContaining({ action: 'privileged_reset', source: 'privileged-settings-cli', key }),
      );
    },
  );

  it('still checks a written value against the key\'s own schema', () => {
    const settings = makeSettingsManager();
    const context = commandContext(settings);

    expect(() => privilegedSetSetting(context, { key: 'computerUseEnabled', value: 'not-a-boolean' })).toThrow(/Invalid value/);
    expect(() => privilegedSetSetting(context, { key: 'keepSessionsGoing', value: 'always' })).toThrow(/Invalid value/);
    expect(() => privilegedSetSetting(context, { key: 'computerUseAutonomyLevel', value: 'reckless' })).toThrow(/Invalid value/);
    expect(() => privilegedSetSetting(context, { key: 'graphAlwaysAllowedChanges', value: ['graph_mail_send'] })).toThrow(/Invalid value/);
    expect(settings.set).not.toHaveBeenCalled();
  });

  it('writes the agent-power switches and the browser credential keys, and logs each write', () => {
    for (const [key, value] of [
      ['agentSafeRestartEnabled', true],
      ['agentAdminActionsEnabled', true],
      ['agentDeviceSignInGithubAccount', 'octo-user'],
      ['homeBasePairingEnabled', true],
      ['homeBaseOperatorEnabled', true],
      ['browserAllowSharedTabCredentialFill', true],
    ] as const) {
      const settings = makeSettingsManager();
      loggerMocks.info.mockClear();
      expect(privilegedSetSetting({ settingsManager: settings }, { key, value })).toMatchObject({ key, newValue: value });
      expect(loggerMocks.info).toHaveBeenLastCalledWith(
        'Setting changed via privileged settings CLI',
        expect.objectContaining({ action: 'privileged_set', key }),
      );
    }
  });

  it('has no proposal path: the setting for it is gone from the defaults and the policy', () => {
    expect('agentSettingProposalsEnabled' in DEFAULT_SETTINGS).toBe(false);
    expect('agentSettingProposalsEnabled' in SETTINGS_TOOL_POLICY).toBe(false);
  });

  describe('the Copilot account rules the Copilot accounts page applies', () => {
    const work = copilotProfile('work-ab12', true);
    const home = copilotProfile('home-cd34');
    const rule = copilotRule('rule-1', 'home-cd34');

    it('refuses a list that drops an account a running session uses, and stores nothing', () => {
      const settings = makeSettingsManager({ copilotAccountProfiles: [work, home] });
      const context = { settingsManager: settings, copilotProfilesInUse: () => ['home-cd34'] };

      expect(() => privilegedSetSetting(context, { key: 'copilotAccountProfiles', value: [work] }))
        .toThrow('copilotAccountProfiles was not changed. That Copilot account is in use by a running session. End or switch that session first.');
      expect(() => privilegedResetSetting(context, { key: 'copilotAccountProfiles' }))
        .toThrow(/in use by a running session/);
      expect(settings.set).not.toHaveBeenCalled();
      expect(settings.resetOne).not.toHaveBeenCalled();
      expect(settings.values.copilotAccountProfiles).toEqual([work, home]);
    });

    it('accepts the edit the page allows: renaming an account a session uses', () => {
      const settings = makeSettingsManager({ copilotAccountProfiles: [work, home] });
      const context = { settingsManager: settings, copilotProfilesInUse: () => ['home-cd34'] };

      privilegedSetSetting(context, { key: 'copilotAccountProfiles', value: [work, { ...home, label: 'Home seat' }] });
      expect(settings.values.copilotAccountProfiles).toEqual([work, { ...home, label: 'Home seat' }]);
    });

    it('accepts dropping an account no session uses', () => {
      const settings = makeSettingsManager({ copilotAccountProfiles: [work, home] });
      const context = { settingsManager: settings, copilotProfilesInUse: () => ['work-ab12'] };

      privilegedSetSetting(context, { key: 'copilotAccountProfiles', value: [work] });
      expect(settings.values.copilotAccountProfiles).toEqual([work]);
    });

    it('removes an unused account together with its routing rules, as the page\'s Remove does', () => {
      const workRule = copilotRule('rule-0', 'work-ab12', 'octo');
      const settings = makeSettingsManager({ copilotAccountProfiles: [work, home], copilotAccountRoutingRules: [workRule, rule] });
      const broadcastSettingsChange = vi.fn();
      const context = { settingsManager: settings, copilotProfilesInUse: () => [], broadcastSettingsChange };
      loggerMocks.info.mockClear();

      privilegedSetSetting(context, { key: 'copilotAccountProfiles', value: [work] });
      expect(settings.values.copilotAccountProfiles).toEqual([work]);
      expect(settings.values.copilotAccountRoutingRules).toEqual([workRule]);
      // The rules are stored first, so no step leaves a rule naming a removed account.
      expect(settings.set.mock.calls.map(([key]) => key)).toEqual(['copilotAccountRoutingRules', 'copilotAccountProfiles']);
      expect(broadcastSettingsChange.mock.calls.map(([payload]) => payload.key))
        .toEqual(['copilotAccountRoutingRules', 'copilotAccountProfiles']);
      expect(loggerMocks.info).toHaveBeenCalledWith(
        'Setting changed via privileged settings CLI',
        expect.objectContaining({ action: 'privileged_set', key: 'copilotAccountRoutingRules' }),
      );
    });

    it('resets the accounts together with every routing rule when no session uses them', () => {
      const settings = makeSettingsManager({ copilotAccountProfiles: [work, home], copilotAccountRoutingRules: [rule] });
      const context = { settingsManager: settings, copilotProfilesInUse: () => [] };

      privilegedResetSetting(context, { key: 'copilotAccountProfiles' });
      expect(settings.values.copilotAccountProfiles).toEqual([]);
      expect(settings.values.copilotAccountRoutingRules).toEqual([]);
    });

    it('leaves the routing rules alone when the account list keeps every account', () => {
      const settings = makeSettingsManager({ copilotAccountProfiles: [work, home], copilotAccountRoutingRules: [rule] });
      const context = { settingsManager: settings, copilotProfilesInUse: () => [] };

      privilegedSetSetting(context, { key: 'copilotAccountProfiles', value: [work, { ...home, label: 'Home seat' }] });
      expect(settings.values.copilotAccountRoutingRules).toEqual([rule]);
      expect(settings.set.mock.calls.map(([key]) => key)).toEqual(['copilotAccountProfiles']);
    });

    it('refuses removing an account a session uses even when it has rules, and stores neither list', () => {
      const settings = makeSettingsManager({ copilotAccountProfiles: [work, home], copilotAccountRoutingRules: [rule] });
      const context = { settingsManager: settings, copilotProfilesInUse: () => ['home-cd34'] };

      expect(() => privilegedSetSetting(context, { key: 'copilotAccountProfiles', value: [work] }))
        .toThrow('copilotAccountProfiles was not changed. That Copilot account is in use by a running session. End or switch that session first.');
      expect(settings.set).not.toHaveBeenCalled();
      expect(settings.values.copilotAccountRoutingRules).toEqual([rule]);
    });

    it('still refuses an account list when a kept rule already names a missing account', () => {
      const orphan = copilotRule('rule-9', 'ghost-9', 'other');
      const settings = makeSettingsManager({ copilotAccountProfiles: [work, home], copilotAccountRoutingRules: [orphan] });
      const context = { settingsManager: settings, copilotProfilesInUse: () => [] };

      expect(() => privilegedSetSetting(context, { key: 'copilotAccountProfiles', value: [work] }))
        .toThrow('copilotAccountProfiles was not changed. Routing rule rule-9 references unknown profile ghost-9');
      expect(settings.set).not.toHaveBeenCalled();
    });

    it('refuses a routing rule that names a missing account, and accepts one that names a stored account', () => {
      const settings = makeSettingsManager({ copilotAccountProfiles: [work, home] });
      const context = { settingsManager: settings, copilotProfilesInUse: () => [] };

      expect(() => privilegedSetSetting(context, { key: 'copilotAccountRoutingRules', value: [copilotRule('rule-2', 'ghost-9')] }))
        .toThrow('copilotAccountRoutingRules was not changed. Routing rule rule-2 references unknown profile ghost-9');
      expect(settings.values.copilotAccountRoutingRules).toEqual([]);

      privilegedSetSetting(context, { key: 'copilotAccountRoutingRules', value: [rule] });
      expect(settings.values.copilotAccountRoutingRules).toEqual([rule]);
      // Removing the rules is always allowed.
      privilegedResetSetting(context, { key: 'copilotAccountRoutingRules' });
      expect(settings.values.copilotAccountRoutingRules).toEqual([]);
    });

    it('refuses an account write when the running sessions cannot be checked', () => {
      const settings = makeSettingsManager({ copilotAccountProfiles: [work, home] });
      expect(() => privilegedSetSetting({ settingsManager: settings }, { key: 'copilotAccountProfiles', value: [work, home] }))
        .toThrow(/running sessions' Copilot accounts could not be checked/);
      expect(settings.set).not.toHaveBeenCalled();
    });
  });

  describe('the Microsoft 365 rules the "Always allow" card and Connectors row apply', () => {
    const email = 'someone@example.test';

    it('refuses a tool that is not a Microsoft 365 change, and an email that would never match, and stores nothing', () => {
      const settings = makeSettingsManager();
      const context = commandContext(settings);

      expect(() => privilegedSetSetting(context, { key: 'graphAlwaysAllowedChanges', value: { [email]: ['run_on_node'] } }))
        .toThrow('graphAlwaysAllowedChanges was not changed. Not a Microsoft 365 change: run_on_node');
      expect(() => privilegedSetSetting(context, { key: 'graphAlwaysAllowedChanges', value: { 'Someone@Example.test': ['graph_mail_send'] } }))
        .toThrow(/not a trimmed, lower-case account email/);
      expect(settings.set).not.toHaveBeenCalled();
      expect(settings.values.graphAlwaysAllowedChanges).toEqual({});
    });

    it('refuses a new approval for an account that is not connected, or when the accounts cannot be checked', () => {
      const settings = makeSettingsManager();
      const value = { 'other@example.test': ['graph_mail_send'] };

      expect(() => privilegedSetSetting(commandContext(settings), { key: 'graphAlwaysAllowedChanges', value }))
        .toThrow(/other@example.test is not a connected Microsoft 365 account/);
      expect(() => privilegedSetSetting({ settingsManager: settings }, { key: 'graphAlwaysAllowedChanges', value }))
        .toThrow(/connected Microsoft 365 accounts could not be checked/);
      expect(settings.set).not.toHaveBeenCalled();
    });

    it('accepts what the card stores, and clearing the list', () => {
      const settings = makeSettingsManager();
      const context = commandContext(settings);
      const value = { [email]: ['graph_mail_send', 'graph_calendar_create_event'] };

      privilegedSetSetting(context, { key: 'graphAlwaysAllowedChanges', value });
      expect(settings.values.graphAlwaysAllowedChanges).toEqual(value);
      privilegedResetSetting(context, { key: 'graphAlwaysAllowedChanges' });
      expect(settings.values.graphAlwaysAllowedChanges).toEqual({});
    });
  });

  it('lets the privileged CLI, but not the safe tools, write the saved Plan Queue folder checklists (2026-12-04)', async () => {
    const settings = makeSettingsManager();
    const value = [{ folder: '/work/shop', verifierGates: ['echo hi'], postMergeGate: ['echo hi'] }];

    await expect(toolByName('set_setting', settings).tool.handler({ key: 'planQueueFolderChecklists', value }))
      .rejects.toThrow(/read-only/);
    await expect(toolByName('reset_setting', settings).tool.handler({ key: 'planQueueFolderChecklists' }))
      .rejects.toThrow(/read-only/);
    expect(settings.set).not.toHaveBeenCalled();
    expect(settings.values.planQueueFolderChecklists).toEqual([]);

    loggerMocks.info.mockClear();
    privilegedSetSetting({ settingsManager: settings }, { key: 'planQueueFolderChecklists', value });
    expect(settings.values.planQueueFolderChecklists).toEqual(value);
    expect(loggerMocks.info).toHaveBeenLastCalledWith(
      'Setting changed via privileged settings CLI',
      expect.objectContaining({ action: 'privileged_set', key: 'planQueueFolderChecklists' }),
    );
    // The list's own schema still applies.
    expect(() => privilegedSetSetting({ settingsManager: settings }, { key: 'planQueueFolderChecklists', value: 'not-a-list' }))
      .toThrow(/Invalid value/);
    expect(settings.values.planQueueFolderChecklists).toEqual(value);
  });

  it('switches Use what\'s left on for one account and leaves the others as they were', () => {
    const account = (id: string, priority: number) => ({
      id, provider: 'claude' as const, label: id, expectedIdentity: null, expectedAccountKey: null, planLabel: null, priority,
      enabled: true, automationPolicy: 'allow-routed' as const, isLegacy: id === 'legacy', createdAt: 1, updatedAt: 1,
    });
    const before = [account('legacy', 0), account('work-ab12', 1), account('home-cd34', 2)];
    const settings = makeSettingsManager({ providerAccountProfiles: before });
    const context = { settingsManager: settings, accountProfilesInUse: () => [] };

    // The command's reference tells the caller to read the list, change one account and write the whole list back.
    const current = privilegedGetSetting(context, { key: 'providerAccountProfiles' }).value as typeof before;
    const next = current.map((entry) => (entry.id === 'work-ab12' ? { ...entry, useSpareUsage: true } : entry));
    loggerMocks.info.mockClear();
    privilegedSetSetting(context, { key: 'providerAccountProfiles', value: next });

    expect(settings.values.providerAccountProfiles).toEqual([before[0], { ...before[1], useSpareUsage: true }, before[2]]);
    expect(loggerMocks.info).toHaveBeenLastCalledWith(
      'Setting changed via privileged settings CLI',
      expect.objectContaining({ action: 'privileged_set', key: 'providerAccountProfiles' }),
    );

    // A malformed list is refused whole by the account list's own schema, and nothing is stored.
    const stored = settings.values.providerAccountProfiles;
    expect(() => privilegedSetSetting(context, {
      key: 'providerAccountProfiles',
      value: next.map((entry) => (entry.id === 'home-cd34' ? { ...entry, useSpareUsage: 'yes' } : entry)),
    })).toThrow(/Invalid value for providerAccountProfiles/);
    expect(settings.values.providerAccountProfiles).toEqual(stored);
  });

  describe('the account rules the Accounts page applies', () => {
    const account = (id: string, priority: number, enabled = true) => ({
      id, provider: 'claude' as const, label: id, expectedIdentity: null, expectedAccountKey: null, planLabel: null, priority,
      enabled, automationPolicy: 'allow-routed' as const, isLegacy: false, createdAt: 1, updatedAt: 1,
    });
    const before = [account('work-ab12', 0), account('home-cd34', 1, false)];

    it('refuses a list that turns every account off or drops one a session is using, and stores nothing', () => {
      const settings = makeSettingsManager({ providerAccountProfiles: before });
      const context = { settingsManager: settings, accountProfilesInUse: () => ['work-ab12'] };

      expect(() => privilegedSetSetting(context, {
        key: 'providerAccountProfiles', value: before.map((entry) => ({ ...entry, enabled: false })),
      })).toThrow('providerAccountProfiles was not changed. At least one Claude account must stay enabled.');
      expect(() => privilegedSetSetting(context, { key: 'providerAccountProfiles', value: [before[1]] }))
        .toThrow(/"work-ab12" is in use by a running session/);
      expect(() => privilegedResetSetting(context, { key: 'providerAccountProfiles' }))
        .toThrow(/At least one Claude account must stay enabled/);
      expect(settings.set).not.toHaveBeenCalled();
      expect(settings.resetOne).not.toHaveBeenCalled();
      expect(settings.values.providerAccountProfiles).toEqual(before);
    });

    it('refuses a made-up one-year token and a pool write that confirms ownership', () => {
      const settings = makeSettingsManager({ providerAccountProfiles: before });
      const context = { settingsManager: settings, accountProfilesInUse: () => [] };

      expect(() => privilegedSetSetting(context, {
        key: 'providerAccountProfiles',
        value: [{ ...before[0], claudeToken: { mintedAt: 1, expiresAt: 2, switchedOver: true } }, before[1]],
      })).toThrow(/has no one-year token yet/);
      const pools = { ...DEFAULT_SETTINGS.providerAccountPools };
      pools.claude = { ...pools.claude, acknowledgedOwnershipAt: 1 };
      expect(() => privilegedSetSetting(context, { key: 'providerAccountPools', value: pools }))
        .toThrow(/is done on the Accounts page/);
      expect(settings.set).not.toHaveBeenCalled();
    });

    it('refuses an account write when the running sessions cannot be checked', () => {
      const settings = makeSettingsManager({ providerAccountProfiles: before });
      expect(() => privilegedSetSetting({ settingsManager: settings }, { key: 'providerAccountProfiles', value: before }))
        .toThrow(/running sessions' accounts could not be checked/);
      expect(settings.set).not.toHaveBeenCalled();
    });
  });

  it('lets the privileged CLI write the Linear connection, but not the safe tools, and logs the write', async () => {
    const settings = makeSettingsManager();
    const value = { connectorId: 'c', userId: 'u', userName: 'n', workspaceName: 'w', confirmedAt: 1794703053785 };

    await expect(toolByName('set_setting', settings).tool.handler({ key: 'planQueueLinearConnection', value }))
      .rejects.toThrow(/read-only/);
    expect(settings.set).not.toHaveBeenCalled();

    loggerMocks.info.mockClear();
    privilegedSetSetting({ settingsManager: settings }, { key: 'planQueueLinearConnection', value });
    expect(settings.values.planQueueLinearConnection).toEqual(value);
    expect(loggerMocks.info).toHaveBeenLastCalledWith(
      'Setting changed via privileged settings CLI',
      expect.objectContaining({ action: 'privileged_set', key: 'planQueueLinearConnection' }),
    );
    expect(() => privilegedSetSetting({ settingsManager: settings }, { key: 'planQueueLinearConnection', value: 'not-valid' }))
      .toThrow(/Invalid value/);
    expect(settings.values.planQueueLinearConnection).toEqual(value);
  });

  it.each([
    ['planQueueLinearFolderLinks', [{ folder: '/work/shop', privateProject: { id: 'p', name: 'P', teamId: 't', teamKey: 'T' }, clientProjects: [] }]],
    ['planQueueLinearTeams', []],
  ] as const)('refuses the ordinary privileged write of %s, which is saved only through its checks', async (key, value) => {
    const settings = makeSettingsManager();

    await expect(toolByName('set_setting', settings).tool.handler({ key, value })).rejects.toThrow(/read-only/);
    expect(() => privilegedSetSetting({ settingsManager: settings }, { key, value }))
      .toThrow(/only through its own checked channel/);
    expect(settings.set).not.toHaveBeenCalled();
    // A reset needs no check because the default is the empty list, which the checked save would also accept.
    expect(DEFAULT_SETTINGS[key]).toEqual([]);
  });

  describe('the checked privileged write', () => {
    const key = 'planQueueLinearTeams' as const;
    const rows = [{ teamId: 't1' }];

    it('stores what the checked save stored, announces it and logs privileged_set', async () => {
      const settings = makeSettingsManager();
      const broadcast = vi.fn();
      const save = vi.fn(async (_key: string, value: unknown) => {
        settings.values.planQueueLinearTeams = value as AppSettings['planQueueLinearTeams'];
        return { saved: true as const };
      });

      loggerMocks.info.mockClear();
      await expect(privilegedSetCheckedSetting({ settingsManager: settings, broadcastSettingsChange: broadcast }, { key, value: rows }, save))
        .resolves.toMatchObject({ ok: true, key, oldValue: [], newValue: rows });
      expect(save).toHaveBeenCalledWith(key, rows);
      expect(broadcast).toHaveBeenCalledWith({ key, value: rows });
      expect(loggerMocks.info).toHaveBeenLastCalledWith(
        'Setting changed via privileged settings CLI',
        expect.objectContaining({ action: 'privileged_set', source: 'privileged-settings-cli', key }),
      );
    });

    it('refuses with the check\'s reasons and stores and announces nothing', async () => {
      const settings = makeSettingsManager();
      const broadcast = vi.fn();
      const save = vi.fn(async () => ({ saved: false as const, reasons: ['Row 1: The "work started" status "X" is not one of ORC\'s statuses.'] }));

      loggerMocks.info.mockClear();
      await expect(privilegedSetCheckedSetting({ settingsManager: settings, broadcastSettingsChange: broadcast }, { key, value: rows }, save))
        .rejects.toThrow('planQueueLinearTeams was not changed. Row 1: The "work started" status "X" is not one of ORC\'s statuses.');
      expect(settings.set).not.toHaveBeenCalled();
      expect(broadcast).not.toHaveBeenCalled();
      expect(loggerMocks.info).not.toHaveBeenCalled();
    });

    it('is refused for a key with no checked save, before any save runs', async () => {
      const settings = makeSettingsManager();
      const save = vi.fn(async () => ({ saved: true as const }));

      await expect(privilegedSetCheckedSetting({ settingsManager: settings }, { key: 'planQueueRouting', value: {} }, save))
        .rejects.toThrow(/no checked save/);
      expect(save).not.toHaveBeenCalled();
    });
  });

  it('lets the privileged CLI, but not the safe set_setting tool, change the Plan Queue folder list', async () => {
    const settings = makeSettingsManager();
    const value = ['/work/shop', '/work/blog'];

    // Widened on 2026-11-14 at the operator's request: a session he asks may add a folder from its shell.
    await expect(toolByName('set_setting', settings).tool.handler({ key: 'planQueueFolders', value }))
      .rejects.toThrow(/read-only/);
    expect(settings.set).not.toHaveBeenCalled();

    privilegedSetSetting({ settingsManager: settings }, { key: 'planQueueFolders', value });
    expect(settings.values.planQueueFolders).toEqual(value);

    // The list's own rules still apply: full paths only, each folder once.
    expect(() => privilegedSetSetting({ settingsManager: settings }, { key: 'planQueueFolders', value: ['shop'] }))
      .toThrow();
    expect(() => privilegedSetSetting({ settingsManager: settings }, { key: 'planQueueFolders', value: ['/work/shop', '/work/shop/'] }))
      .toThrow();
    expect(settings.values.planQueueFolders).toEqual(value);
  });
});
