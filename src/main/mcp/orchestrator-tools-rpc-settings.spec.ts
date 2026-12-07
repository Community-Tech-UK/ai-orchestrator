import { afterEach, describe, expect, it, vi } from 'vitest';
import * as os from 'node:os';

const loggerMocks = vi.hoisted(() => ({
  info: vi.fn(),
}));

vi.mock('electron', () => ({
  app: { getPath: () => os.tmpdir() },
}));

vi.mock('../logging/logger', () => ({
  getLogger: () => ({
    debug: vi.fn(),
    error: vi.fn(),
    info: loggerMocks.info,
    warn: vi.fn(),
  }),
}));

const checkedSave = vi.hoisted(() => ({ run: vi.fn() }));
vi.mock('../plan-queue/plan-queue-checked-saves', () => ({ saveCheckedPlanQueueSetting: checkedSave.run }));

vi.mock('../db/better-sqlite3-driver', () => ({
  defaultDriverFactory: vi.fn(() => {
    throw new Error('better-sqlite3 should not be touched when toolFactory is injected');
  }),
}));

vi.mock('../operator/operator-schema', () => ({
  createOperatorTables: vi.fn(),
}));

vi.mock('../operator/operator-database', () => ({
  defaultOperatorDbPath: () => '/tmp/never-opened.db',
}));

import { DEFAULT_SETTINGS, type AppSettings } from '../../shared/types/settings.types';
import {
  OrchestratorToolsRpcServer,
  _resetOrchestratorToolsRpcServerForTesting,
} from './orchestrator-tools-rpc-server';
import { createSettingsToolDefinitions, type SettingsManagerForTools } from './orchestrator-settings-tools';
import { setInstanceLinearRun } from '../instance/lifecycle/linear-run-session-scoping';

const KNOWN_INSTANCE = 'instance-known';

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
      values[key] = value;
    }),
    resetOne: vi.fn(<K extends keyof AppSettings>(key: K) => {
      values[key] = DEFAULT_SETTINGS[key];
    }),
  };
}

describe('OrchestratorToolsRpcServer settings integration', () => {
  afterEach(() => {
    loggerMocks.info.mockClear();
    _resetOrchestratorToolsRpcServerForTesting();
  });

  it('uses the real settings tool and broadcasts renderer changes via the RPC alias', async () => {
    const settingsManager = makeSettingsManager({ theme: 'dark' });
    const broadcastSettingsChange = vi.fn();
    const server = new OrchestratorToolsRpcServer({
      userDataPath: os.tmpdir(),
      isKnownLocalInstance: (id) => id === KNOWN_INSTANCE,
      settingsManager,
      broadcastSettingsChange,
      registerCleanup: () => undefined,
      toolFactory: (deps) => createSettingsToolDefinitions({
        settingsManager: deps.settingsManager,
        broadcastSettingsChange: deps.broadcastSettingsChange,
        updateNodeConfig: deps.updateNodeConfig,
      }),
    });

    const result = await server.handleRequest({
      jsonrpc: '2.0',
      id: 1,
      method: 'orchestrator_tools.settings.set',
      params: {
        instanceId: KNOWN_INSTANCE,
        payload: { key: 'theme', value: 'light' },
      },
    });

    expect(settingsManager.set).toHaveBeenCalledWith('theme', 'light');
    expect(broadcastSettingsChange).toHaveBeenCalledWith({ key: 'theme', value: 'light' });
    expect(result).toMatchObject({
      ok: true,
      key: 'theme',
      oldValue: 'dark',
      newValue: 'light',
    });
  });

  it('privileged_list exposes all settings with safe redaction and accepts --all payloads', async () => {
    const settingsManager = makeSettingsManager({
      remoteNodesEnrollmentToken: 'redaction-test-value',
      theme: 'dark',
    });
    const server = new OrchestratorToolsRpcServer({
      userDataPath: os.tmpdir(),
      isKnownLocalInstance: (id) => id === KNOWN_INSTANCE,
      settingsManager,
      registerCleanup: () => undefined,
      toolFactory: () => [],
    });

    const result = await server.handleRequest({
      jsonrpc: '2.0',
      id: 2,
      method: 'orchestrator_tools.settings.privileged_list',
      params: {
        instanceId: KNOWN_INSTANCE,
        payload: { category: 'remote-nodes', all: true },
      },
    }) as {
      settings: { key: keyof AppSettings; value: unknown; policyTier: string }[];
    };

    expect(result.settings.find((setting) => setting.key === 'remoteNodesEnrollmentToken'))
      .toMatchObject({
        value: '[redacted]',
        policyTier: 'secret',
      });
    expect(JSON.stringify(result)).not.toContain('redaction-test-value');
  });

  it('privileged_list reports the tool tier over the wire, with no per-key CLI flag', async () => {
    const server = new OrchestratorToolsRpcServer({
      userDataPath: os.tmpdir(),
      isKnownLocalInstance: (id) => id === KNOWN_INSTANCE,
      settingsManager: makeSettingsManager(),
      registerCleanup: () => undefined,
      toolFactory: () => [],
    });

    const result = await server.handleRequest({
      jsonrpc: '2.0',
      id: 20,
      method: 'orchestrator_tools.settings.privileged_list',
      params: { instanceId: KNOWN_INSTANCE, payload: {} },
    }) as {
      settings: { key: keyof AppSettings; writable: boolean; policyTier: string }[];
    };

    const byKey = new Map(result.settings.map((setting) => [setting.key, setting]));
    expect(byKey.get('defaultYoloMode')).toMatchObject({ writable: false, policyTier: 'read-only' });
    expect(byKey.get('computerUseEnabled')).toMatchObject({ writable: false, policyTier: 'read-only' });
    expect(result.settings.every((setting) => !('cliWritable' in setting))).toBe(true);
  });

  it('privileged_get reports the tool tier over the wire, with no per-key CLI flag', async () => {
    const server = new OrchestratorToolsRpcServer({
      userDataPath: os.tmpdir(),
      isKnownLocalInstance: (id) => id === KNOWN_INSTANCE,
      settingsManager: makeSettingsManager(),
      registerCleanup: () => undefined,
      toolFactory: () => [],
    });

    const result = await server.handleRequest({
      jsonrpc: '2.0',
      id: 21,
      method: 'orchestrator_tools.settings.privileged_get',
      params: { instanceId: KNOWN_INSTANCE, payload: { key: 'defaultYoloMode' } },
    });

    expect(result).toMatchObject({
      key: 'defaultYoloMode',
      policyTier: 'read-only',
      writable: false,
    });
    expect(result).not.toHaveProperty('cliWritable');
  });

  it('privileged_get refuses secret keys instead of returning their value', async () => {
    const settingsManager = makeSettingsManager({
      remoteNodesEnrollmentToken: 'redaction-test-value',
    });
    const server = new OrchestratorToolsRpcServer({
      userDataPath: os.tmpdir(),
      isKnownLocalInstance: (id) => id === KNOWN_INSTANCE,
      settingsManager,
      registerCleanup: () => undefined,
      toolFactory: () => [],
    });

    await expect(
      server.handleRequest({
        jsonrpc: '2.0',
        id: 3,
        method: 'orchestrator_tools.settings.privileged_get',
        params: {
          instanceId: KNOWN_INSTANCE,
          payload: { key: 'remoteNodesEnrollmentToken' },
        },
      }),
    ).rejects.toThrow(/secret setting/);
  });

  it('privileged_set can update read-only safe-MCP keys through renderer-compatible coercion', async () => {
    const settingsManager = makeSettingsManager({ remoteNodesEnabled: false });
    const broadcastSettingsChange = vi.fn();
    const server = new OrchestratorToolsRpcServer({
      userDataPath: os.tmpdir(),
      isKnownLocalInstance: (id) => id === KNOWN_INSTANCE,
      settingsManager,
      broadcastSettingsChange,
      registerCleanup: () => undefined,
      toolFactory: () => [],
    });

    const result = await server.handleRequest({
      jsonrpc: '2.0',
      id: 4,
      method: 'orchestrator_tools.settings.privileged_set',
      params: {
        instanceId: KNOWN_INSTANCE,
        payload: { key: 'remoteNodesEnabled', value: true },
      },
    });

    expect(settingsManager.set).toHaveBeenCalledWith('remoteNodesEnabled', true);
    expect(broadcastSettingsChange).toHaveBeenCalledWith({
      key: 'remoteNodesEnabled',
      value: true,
    });
    expect(result).toMatchObject({
      ok: true,
      key: 'remoteNodesEnabled',
      oldValue: false,
      newValue: true,
      restartRequired: true,
    });
  });

  it('privileged_set and privileged_reset check the account list against the accounts live sessions use', async () => {
    const account = (id: string, priority: number) => ({
      id, provider: 'claude' as const, label: id, expectedIdentity: null, expectedAccountKey: null, planLabel: null, priority,
      enabled: true, automationPolicy: 'allow-routed' as const, isLegacy: false, createdAt: 1, updatedAt: 1,
    });
    const profiles = [account('work', 0), account('home', 1)];
    const request = (server: OrchestratorToolsRpcServer, method: 'privileged_set' | 'privileged_reset') => server.handleRequest({
      jsonrpc: '2.0',
      id: 41,
      method: `orchestrator_tools.settings.${method}`,
      params: {
        instanceId: KNOWN_INSTANCE,
        payload: method === 'privileged_set'
          ? { key: 'providerAccountProfiles', value: [profiles[1]] }
          : { key: 'providerAccountProfiles' },
      },
    });
    const serverWith = (options: { accountProfilesInUse?: () => string[] }) => new OrchestratorToolsRpcServer({
      userDataPath: os.tmpdir(),
      isKnownLocalInstance: (id) => id === KNOWN_INSTANCE,
      settingsManager,
      registerCleanup: () => undefined,
      toolFactory: () => [],
      ...options,
    });
    const settingsManager = makeSettingsManager({ providerAccountProfiles: profiles });

    await expect(request(serverWith({ accountProfilesInUse: () => ['work'] }), 'privileged_set'))
      .rejects.toThrow(/"work" is in use by a running session/);
    await expect(request(serverWith({ accountProfilesInUse: () => ['work'] }), 'privileged_reset'))
      .rejects.toThrow(/"work" is in use by a running session/);
    await expect(request(serverWith({}), 'privileged_set')).rejects.toThrow(/could not be checked/);
    expect(settingsManager.set).not.toHaveBeenCalled();
    expect(settingsManager.resetOne).not.toHaveBeenCalled();

    await request(serverWith({ accountProfilesInUse: () => ['home'] }), 'privileged_set');
    expect(settingsManager.set).toHaveBeenCalledWith('providerAccountProfiles', [profiles[1]]);
  });

  it('privileged_set validates payloads before invoking SettingsManager', async () => {
    const settingsManager = makeSettingsManager({ theme: 'dark' });
    const server = new OrchestratorToolsRpcServer({
      userDataPath: os.tmpdir(),
      isKnownLocalInstance: (id) => id === KNOWN_INSTANCE,
      settingsManager,
      registerCleanup: () => undefined,
      toolFactory: () => [],
    });

    await expect(
      server.handleRequest({
        jsonrpc: '2.0',
        id: 5,
        method: 'orchestrator_tools.settings.privileged_set',
        params: {
          instanceId: KNOWN_INSTANCE,
          payload: { key: 'theme', value: 'light', extra: true },
        },
      }),
    ).rejects.toThrow();
    expect(settingsManager.set).not.toHaveBeenCalled();
  });

  it('lets the privileged CLI write the credential-vault unlock keys (2026-08-29 widening)', async () => {
    // The operator authorised the widening so unattended portal logins need
    // no GUI step; this pins the write actually landing.
    const settingsManager = makeSettingsManager({
      browserVaultMasterPasswordFile: '',
      browserVaultAutoUnlock: false,
    });
    const server = new OrchestratorToolsRpcServer({
      userDataPath: os.tmpdir(),
      isKnownLocalInstance: (id) => id === KNOWN_INSTANCE,
      settingsManager,
      registerCleanup: () => undefined,
      toolFactory: () => [],
    });

    await expect(server.handleRequest({
      jsonrpc: '2.0',
      id: 51,
      method: 'orchestrator_tools.settings.privileged_set',
      params: {
        instanceId: KNOWN_INSTANCE,
        payload: { key: 'browserVaultAutoUnlock', value: true },
      },
    })).resolves.toMatchObject({ ok: true });
    await expect(server.handleRequest({
      jsonrpc: '2.0',
      id: 52,
      method: 'orchestrator_tools.settings.privileged_reset',
      params: {
        instanceId: KNOWN_INSTANCE,
        payload: { key: 'browserVaultMasterPasswordFile' },
      },
    })).resolves.toMatchObject({ ok: true });

    expect(settingsManager.set).toHaveBeenCalledWith('browserVaultAutoUnlock', true);
    expect(settingsManager.resetOne).toHaveBeenCalledWith('browserVaultMasterPasswordFile');
    expect(settingsManager.values.browserVaultAutoUnlock).toBe(true);
  });

  it('sends a privileged write of a setting saved only after a check through that check', async () => {
    const settingsManager = makeSettingsManager();
    const server = new OrchestratorToolsRpcServer({
      userDataPath: os.tmpdir(),
      isKnownLocalInstance: (id) => id === KNOWN_INSTANCE,
      settingsManager,
      registerCleanup: () => undefined,
      toolFactory: () => [],
    });
    const write = (value: unknown) => server.handleRequest({
      jsonrpc: '2.0',
      id: 'checked-write',
      method: 'orchestrator_tools.settings.privileged_set',
      params: { instanceId: KNOWN_INSTANCE, payload: { key: 'planQueueLinearTeams', value } },
    });

    checkedSave.run.mockResolvedValueOnce({ saved: false, reasons: ['Row 1: not a team in Linear.'] });
    await expect(write([{ teamId: 't1' }])).rejects.toThrow('planQueueLinearTeams was not changed. Row 1: not a team in Linear.');
    expect(checkedSave.run).toHaveBeenCalledWith('planQueueLinearTeams', [{ teamId: 't1' }]);
    expect(settingsManager.set).not.toHaveBeenCalled();

    // The checked service does the storing itself; the command only reports what it stored.
    checkedSave.run.mockImplementationOnce(async (_key: string, value: unknown) => {
      settingsManager.values.planQueueLinearTeams = value as AppSettings['planQueueLinearTeams'];
      return { saved: true };
    });
    await expect(write([])).resolves.toMatchObject({ ok: true, key: 'planQueueLinearTeams' });
    expect(settingsManager.set).not.toHaveBeenCalled();
  });

  it('refuses a session working on a Linear ticket any change to the Plan Queue\'s Linear settings, and nothing else', async () => {
    const settingsManager = makeSettingsManager();
    const server = new OrchestratorToolsRpcServer({
      userDataPath: os.tmpdir(),
      isKnownLocalInstance: (id) => id === KNOWN_INSTANCE,
      settingsManager,
      registerCleanup: () => undefined,
      toolFactory: () => [],
    });
    const call = (method: 'privileged_set' | 'privileged_reset', payload: Record<string, unknown>) => server.handleRequest({
      jsonrpc: '2.0',
      id: `ticket-${method}`,
      method: `orchestrator_tools.settings.${method}`,
      params: { instanceId: KNOWN_INSTANCE, payload },
    });
    checkedSave.run.mockClear();
    setInstanceLinearRun(KNOWN_INSTANCE, true);
    try {
      for (const key of ['planQueueLinearConnection', 'planQueueLinearTeams', 'planQueueLinearFolderLinks']) {
        await expect(call('privileged_set', { key, value: null })).rejects.toThrow(`This session works on a Linear ticket, so it can't change ${key}`);
        await expect(call('privileged_reset', { key })).rejects.toThrow(`This session works on a Linear ticket, so it can't change ${key}`);
      }
      expect(checkedSave.run).not.toHaveBeenCalled();
      expect(settingsManager.resetOne).not.toHaveBeenCalled();
      // Other settings stay open to it, as to any session James asks.
      await expect(call('privileged_set', { key: 'browserVaultAutoUnlock', value: true })).resolves.toMatchObject({ ok: true });
    } finally {
      setInstanceLinearRun(KNOWN_INSTANCE, false);
    }
    checkedSave.run.mockResolvedValueOnce({ saved: true });
    await expect(call('privileged_set', { key: 'planQueueLinearConnection', value: {} })).resolves.toMatchObject({ ok: true });
    expect(checkedSave.run).toHaveBeenCalledWith('planQueueLinearConnection', {});
  });

  it('lets the privileged command write the Computer Use policy, and logs it through the settings hooks', async () => {
    const settingsManager = makeSettingsManager({
      computerUseEnabled: false,
      computerUseRequireApprovalForInput: true,
    });
    const broadcastSettingsChange = vi.fn();
    const server = new OrchestratorToolsRpcServer({
      userDataPath: os.tmpdir(),
      isKnownLocalInstance: (id) => id === KNOWN_INSTANCE,
      settingsManager,
      broadcastSettingsChange,
      registerCleanup: () => undefined,
      toolFactory: () => [],
    });

    for (const [key, value] of [
      ['computerUseEnabled', true],
      ['computerUseAllowedAppsJson', '["com.example.editor"]'],
      ['computerUseDeniedAppsJson', '[]'],
      ['computerUseRequireApprovalForInput', false],
      ['computerUseStoreScreenshotsForEscalations', true],
    ] as const) {
      await expect(server.handleRequest({
        jsonrpc: '2.0',
        id: `computer-use-${key}`,
        method: 'orchestrator_tools.settings.privileged_set',
        params: {
          instanceId: KNOWN_INSTANCE,
          payload: { key, value },
        },
      })).resolves.toMatchObject({ ok: true, key, newValue: value });
      expect(settingsManager.set).toHaveBeenCalledWith(key, value);
      expect(broadcastSettingsChange).toHaveBeenCalledWith({ key, value });
    }
  });

  it('privileged_set and privileged_reset check the Copilot accounts against the accounts live sessions use', async () => {
    const profile = (id: string, isDefault: boolean) => ({
      id, label: id, expectedLogin: null, host: 'github.com', accountKind: 'personal' as const,
      scopePolicy: 'default-eligible' as const, automationPolicy: 'allow-routed' as const, isDefault, createdAt: 1, updatedAt: 1,
    });
    const profiles = [profile('work', true), profile('home', false)];
    const settingsManager = makeSettingsManager({ copilotAccountProfiles: profiles });
    const serverWith = (options: { copilotProfilesInUse?: () => string[] }) => new OrchestratorToolsRpcServer({
      userDataPath: os.tmpdir(),
      isKnownLocalInstance: (id) => id === KNOWN_INSTANCE,
      settingsManager,
      registerCleanup: () => undefined,
      toolFactory: () => [],
      ...options,
    });
    const request = (server: OrchestratorToolsRpcServer, method: 'privileged_set' | 'privileged_reset') => server.handleRequest({
      jsonrpc: '2.0',
      id: 61,
      method: `orchestrator_tools.settings.${method}`,
      params: {
        instanceId: KNOWN_INSTANCE,
        payload: method === 'privileged_set'
          ? { key: 'copilotAccountProfiles', value: [profiles[0]] }
          : { key: 'copilotAccountProfiles' },
      },
    });

    await expect(request(serverWith({ copilotProfilesInUse: () => ['home'] }), 'privileged_set'))
      .rejects.toThrow(/in use by a running session/);
    await expect(request(serverWith({ copilotProfilesInUse: () => ['home'] }), 'privileged_reset'))
      .rejects.toThrow(/in use by a running session/);
    await expect(request(serverWith({}), 'privileged_set')).rejects.toThrow(/could not be checked/);
    expect(settingsManager.set).not.toHaveBeenCalled();
    expect(settingsManager.resetOne).not.toHaveBeenCalled();

    await request(serverWith({ copilotProfilesInUse: () => ['work'] }), 'privileged_set');
    expect(settingsManager.set).toHaveBeenCalledWith('copilotAccountProfiles', [profiles[0]]);
  });

  it('privileged_set redacts secret old and new values in results and logs', async () => {
    const settingsManager = makeSettingsManager({
      remoteNodesEnrollmentToken: 'previous-redaction-test-value',
    });
    const server = new OrchestratorToolsRpcServer({
      userDataPath: os.tmpdir(),
      isKnownLocalInstance: (id) => id === KNOWN_INSTANCE,
      settingsManager,
      registerCleanup: () => undefined,
      toolFactory: () => [],
    });

    const result = await server.handleRequest({
      jsonrpc: '2.0',
      id: 6,
      method: 'orchestrator_tools.settings.privileged_set',
      params: {
        instanceId: KNOWN_INSTANCE,
        payload: { key: 'remoteNodesEnrollmentToken', value: 'replacement-redaction-test-value' },
      },
    });

    expect(settingsManager.set).toHaveBeenCalledWith(
      'remoteNodesEnrollmentToken',
      'replacement-redaction-test-value',
    );
    expect(result).toEqual({
      ok: true,
      key: 'remoteNodesEnrollmentToken',
      oldValue: '[redacted]',
      newValue: '[redacted]',
      restartRequired: false,
    });
    expect(loggerMocks.info).toHaveBeenCalledWith('Setting changed via privileged settings CLI', {
      source: 'privileged-settings-cli',
      action: 'privileged_set',
      key: 'remoteNodesEnrollmentToken',
      oldValue: '[redacted]',
      newValue: '[redacted]',
      restartRequired: false,
    });
    expect(JSON.stringify(loggerMocks.info.mock.calls)).not.toContain('previous-redaction-test-value');
    expect(JSON.stringify(loggerMocks.info.mock.calls)).not.toContain('replacement-redaction-test-value');
  });

  it('privileged_reset can reset secret keys while reporting only redacted values', async () => {
    const settingsManager = makeSettingsManager({
      remoteNodesEnrollmentToken: 'previous-redaction-test-value',
    });
    const server = new OrchestratorToolsRpcServer({
      userDataPath: os.tmpdir(),
      isKnownLocalInstance: (id) => id === KNOWN_INSTANCE,
      settingsManager,
      registerCleanup: () => undefined,
      toolFactory: () => [],
    });

    const result = await server.handleRequest({
      jsonrpc: '2.0',
      id: 7,
      method: 'orchestrator_tools.settings.privileged_reset',
      params: {
        instanceId: KNOWN_INSTANCE,
        payload: { key: 'remoteNodesEnrollmentToken' },
      },
    });

    expect(settingsManager.resetOne).toHaveBeenCalledWith('remoteNodesEnrollmentToken');
    expect(result).toEqual({
      ok: true,
      key: 'remoteNodesEnrollmentToken',
      oldValue: '[redacted]',
      newValue: '[redacted]',
      restartRequired: false,
    });
  });
});
