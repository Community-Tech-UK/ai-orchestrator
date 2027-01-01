import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppSettings } from '../../../shared/types/settings.types';

const mocks = vi.hoisted(() => {
  const store: Record<string, unknown> = {};
  const setCalls: unknown[][] = [];
  return {
    store,
    setCalls,
    withLockSync: vi.fn(<T>(_lockPath: string, fn: () => T) => fn()),
    storeSet: vi.fn((keyOrObject: string | Record<string, unknown>, value?: unknown) => {
      setCalls.push(
        typeof keyOrObject === 'object'
          ? [structuredClone(keyOrObject)]
          : [keyOrObject, value],
      );
      if (typeof keyOrObject === 'object') {
        Object.assign(store, keyOrObject);
      } else {
        store[keyOrObject] = value;
      }
    }),
  };
});

vi.mock('electron-store', () => ({
  default: vi.fn().mockImplementation(function () {
    return {
      get store() { return { ...mocks.store }; },
      get: vi.fn((key: string) => mocks.store[key]),
      set: mocks.storeSet,
      delete: vi.fn((key: string) => { delete mocks.store[key]; }),
      clear: vi.fn(() => {
        for (const key of Object.keys(mocks.store)) delete mocks.store[key];
      }),
      path: '/tmp/aio-test-settings.json',
    };
  }),
}));

vi.mock('electron', () => ({
  app: {
    getPath: vi.fn((key: string) => `/tmp/aio-test-${key}`),
  },
}));

vi.mock('../../logging/logger', () => ({
  getLogger: vi.fn(() => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  })),
}));

vi.mock('../../util/file-lock', () => ({
  withLockSync: mocks.withLockSync,
}));

import { SettingsManager, type SettingsConflict, type SettingsWriteContext } from './settings-manager';
import { DEFAULT_REVIEWER_MODEL_BY_PROVIDER } from '../../../shared/types/settings.types';
import { OPENAI_MODELS } from '../../../shared/types/provider.types';

function evidenceRegistry(providers: string[], pluginProviders: string[] = []) {
  return {
    list: () => providers.map((provider) => ({ provider })),
    listPluginProviderAdapters: () => pluginProviders.map((provider) => ({
      descriptor: { provider },
    })),
  };
}

describe('context evidence provider mode production normalization', () => {
  beforeEach(() => {
    for (const key of Object.keys(mocks.store)) delete mocks.store[key];
    mocks.setCalls.length = 0;
    mocks.storeSet.mockClear();
    mocks.withLockSync.mockClear();
    mocks.withLockSync.mockImplementation(<T>(_lockPath: string, fn: () => T) => fn());
  });

  it('normalizes persisted modes during settings initialization', () => {
    mocks.store['contextEvidenceModeByProvider'] = {
      auto: 'enforce',
      unknown: 'enforce',
      openai: 'shadow',
      claude: 'enforce',
    };

    const manager = new SettingsManager(evidenceRegistry(
      ['claude', 'codex', 'cursor'],
      ['plugin:local-test'],
    ));

    expect(manager.get('contextEvidenceModeByProvider')).toEqual({
      claude: 'enforce',
      codex: 'shadow',
      cursor: 'off',
      'plugin:local-test': 'off',
    });
    expect(mocks.store['contextEvidenceModeByProvider']).toEqual({
      claude: 'enforce',
      codex: 'shadow',
      cursor: 'off',
      'plugin:local-test': 'off',
    });
  });

  it('reads a profile that stored the ended output-compression trial as off', () => {
    mocks.store['rtkAutoApproveScope'] = 'trial';

    const manager = new SettingsManager(evidenceRegistry([]));

    expect(manager.get('rtkAutoApproveScope')).toBe('off');
    expect(mocks.store['rtkAutoApproveScope']).toBe('off');
  });

  it('normalizes single and bulk settings updates before persistence', () => {
    const manager = new SettingsManager(evidenceRegistry(['claude', 'codex', 'cursor']));

    manager.set('contextEvidenceModeByProvider', {
      auto: 'enforce',
      openai: 'shadow',
      unknown: 'enforce',
    });
    expect(manager.get('contextEvidenceModeByProvider')).toEqual({
      claude: 'off',
      codex: 'shadow',
      cursor: 'off',
    });

    manager.update({
      contextEvidenceModeByProvider: { codex: 'enforce', openai: 'shadow' },
    });
    expect(manager.get('contextEvidenceModeByProvider')).toEqual({
      claude: 'off',
      codex: 'enforce',
      cursor: 'off',
    });
  });

  it('projects providers registered after initialization as default-off at runtime', () => {
    const providers = ['claude', 'codex'];
    const plugins: string[] = [];
    const manager = new SettingsManager(evidenceRegistry(providers, plugins));

    plugins.push('plugin:late-provider');

    expect(manager.getAll().contextEvidenceModeByProvider).toEqual({
      claude: 'off',
      codex: 'off',
      'plugin:late-provider': 'off',
    });
  });
});

describe('a settings file that still holds a removed setting', () => {
  beforeEach(() => {
    for (const key of Object.keys(mocks.store)) delete mocks.store[key];
    mocks.setCalls.length = 0;
    mocks.storeSet.mockClear();
  });

  // `agentSettingProposalsEnabled` was removed on 2026-12-04 with setting proposals. The store has no schema, so an old
  // file keeps the stale value until startup deletes it; loading and writing other settings must not care.
  it('deletes it at startup and still loads, reads and writes other settings', () => {
    mocks.store['agentSettingProposalsEnabled'] = true;
    mocks.store['theme'] = 'light';

    const manager = new SettingsManager(evidenceRegistry(['claude']));

    expect('agentSettingProposalsEnabled' in mocks.store).toBe(false);
    expect('agentSettingProposalsEnabled' in manager.getAll()).toBe(false);
    expect(manager.get('theme')).toBe('light');
    expect(() => manager.getAll()).not.toThrow();
    expect(() => manager.set('theme', 'dark')).not.toThrow();
    expect(manager.get('theme')).toBe('dark');
    expect(() => manager.resetOne('theme')).not.toThrow();
  });

  it('lets the keep-sessions-going upgrade read the old switch before deleting it', () => {
    mocks.store['autoAnswerContinueQuestions'] = false;

    new SettingsManager(evidenceRegistry(['claude']));

    expect(mocks.setCalls.some((call) => call.some((arg) =>
      arg === 'keepSessionsGoing'
      || (typeof arg === 'object' && arg !== null && (arg as Record<string, unknown>)['keepSessionsGoing'] === 'off'))))
      .toBe(true);
    expect('autoAnswerContinueQuestions' in mocks.store).toBe(false);
    expect(mocks.store['__migration_keep_sessions_going_20261115']).toBe(true);
  });
});

describe('reviewer model defaults backfill', () => {
  beforeEach(() => {
    for (const key of Object.keys(mocks.store)) delete mocks.store[key];
    mocks.setCalls.length = 0;
    mocks.storeSet.mockClear();
  });

  it('backfills missing reviewer models into an existing install', () => {
    // The shipped state before this change: only cursor was pinned, so every
    // other reviewer ran on the CLI's own default.
    mocks.store['crossModelReviewModelByProvider'] = { cursor: 'composer-2.5' };

    new SettingsManager();

    expect(mocks.store['crossModelReviewModelByProvider']).toEqual(
      DEFAULT_REVIEWER_MODEL_BY_PROVIDER,
    );
    expect(
      (mocks.store['crossModelReviewModelByProvider'] as Record<string, string>)['codex'],
    ).toBe(OPENAI_MODELS.GPT56_TERRA);
  });

  it('never overwrites an explicitly chosen reviewer model', () => {
    mocks.store['crossModelReviewModelByProvider'] = { codex: 'gpt-5.5', cursor: 'composer-2.5' };

    new SettingsManager();

    const persisted = mocks.store['crossModelReviewModelByProvider'] as Record<string, string>;
    expect(persisted['codex']).toBe('gpt-5.5');
    expect(persisted['claude']).toBe(DEFAULT_REVIEWER_MODEL_BY_PROVIDER.claude);
  });

  it('runs exactly once, so a later "auto" choice survives a restart', () => {
    mocks.store['crossModelReviewModelByProvider'] = { cursor: 'composer-2.5' };
    new SettingsManager();

    // User then clears codex back to auto (auto == key absence).
    const afterUserEdit = {
      ...(mocks.store['crossModelReviewModelByProvider'] as Record<string, string>),
    };
    delete afterUserEdit['codex'];
    mocks.store['crossModelReviewModelByProvider'] = afterUserEdit;

    new SettingsManager();

    expect(
      (mocks.store['crossModelReviewModelByProvider'] as Record<string, string>)['codex'],
    ).toBeUndefined();
  });
});

describe('SettingsManager locked writes', () => {
  beforeEach(() => {
    for (const key of Object.keys(mocks.store)) delete mocks.store[key];
    mocks.setCalls.length = 0;
    mocks.storeSet.mockClear();
    mocks.withLockSync.mockClear();
    mocks.withLockSync.mockImplementation(<T>(_lockPath: string, fn: () => T) => fn());
  });

  it('serializes single setting writes through the settings file lock', () => {
    const manager = new SettingsManager();
    mocks.withLockSync.mockClear();
    mocks.setCalls.length = 0;

    manager.set('theme', 'light');

    expect(mocks.withLockSync).toHaveBeenCalledOnce();
    expect(mocks.withLockSync).toHaveBeenCalledWith(
      '/tmp/aio-test-settings.json.lock',
      expect.any(Function),
      expect.objectContaining({ purpose: 'settings-write' }),
    );
    expect(mocks.store['theme']).toBe('light');
    expect(mocks.setCalls).toEqual([['theme', 'light']]);
  });

  it('persists bulk dirty fields once under one lock before emitting events', () => {
    const manager = new SettingsManager();
    const observed: string[] = [];
    manager.on('setting-changed', (key: keyof AppSettings) => observed.push(`event:${String(key)}`));
    mocks.withLockSync.mockClear();
    mocks.setCalls.length = 0;
    mocks.storeSet.mockImplementationOnce((keyOrObject: string | Record<string, unknown>, value?: unknown) => {
      observed.push('persist');
      if (typeof keyOrObject === 'object') {
        mocks.setCalls.push([structuredClone(keyOrObject)]);
        Object.assign(mocks.store, keyOrObject);
      } else {
        mocks.setCalls.push([keyOrObject, value]);
        mocks.store[keyOrObject] = value;
      }
    });

    manager.update({ theme: 'light', fontSize: 16 });

    expect(mocks.withLockSync).toHaveBeenCalledOnce();
    expect(mocks.setCalls).toEqual([[{ theme: 'light', fontSize: 16 }]]);
    expect(observed).toEqual(['persist', 'event:theme', 'event:fontSize']);
  });

  it('does not emit setting events when the write lock cannot be acquired', () => {
    const manager = new SettingsManager();
    const observed: string[] = [];
    manager.on('setting-changed', (key: keyof AppSettings) => observed.push(String(key)));
    mocks.withLockSync.mockClear();
    mocks.withLockSync.mockImplementationOnce(() => {
      throw new Error('Lock blocked by PID 123 (settings-write)');
    });

    expect(() => manager.set('theme', 'light')).toThrow(/Lock blocked/);

    expect(mocks.store['theme']).not.toBe('light');
    expect(observed).toEqual([]);
  });
});

describe('SettingsManager field-level dirty writes', () => {
  beforeEach(() => {
    for (const key of Object.keys(mocks.store)) delete mocks.store[key];
    mocks.setCalls.length = 0;
    mocks.storeSet.mockClear();
    mocks.withLockSync.mockClear();
    mocks.withLockSync.mockImplementation(<T>(_lockPath: string, fn: () => T) => fn());
  });

  it('preserves a concurrent external change to an unrelated field', () => {
    mocks.store['fontSize'] = 14;
    const manager = new SettingsManager();
    const conflicts: SettingsConflict[][] = [];
    manager.on('settings-conflict', (found: SettingsConflict[]) => conflicts.push(found));

    // Another process writes fontSize while we change theme.
    mocks.store['fontSize'] = 18;
    manager.update({ theme: 'light' });

    expect(mocks.store['theme']).toBe('light');
    expect(mocks.store['fontSize']).toBe(18);
    expect(conflicts).toEqual([]);
  });

  it('merges concurrent nested-field changes, writing only the dirty subfield', () => {
    mocks.store['defaultModelByProvider'] = { claude: 'opus' };
    const manager = new SettingsManager();
    const conflicts: SettingsConflict[][] = [];
    const emitted: unknown[] = [];
    manager.on('settings-conflict', (found: SettingsConflict[]) => conflicts.push(found));
    manager.on('setting-changed', (_key: keyof AppSettings, value: unknown) => emitted.push(value));

    // Another process adds a sibling key inside the same nested object.
    mocks.store['defaultModelByProvider'] = { claude: 'opus', codex: 'gpt-5.5' };
    manager.set('defaultModelByProvider', { claude: 'sonnet' });

    expect(mocks.store['defaultModelByProvider']).toEqual({ claude: 'sonnet', codex: 'gpt-5.5' });
    expect(conflicts).toEqual([]);
    // The emitted value reflects what was actually persisted (merged).
    expect(emitted).toEqual([{ claude: 'sonnet', codex: 'gpt-5.5' }]);
  });

  it('round-trips customModelsByProvider through normal settings writes', () => {
    const manager = new SettingsManager();
    const customModelsByProvider = {
      claude: ['claude-future-opus'],
      codex: ['gpt-future-codex'],
    };

    manager.set('customModelsByProvider', customModelsByProvider);

    expect(manager.get('customModelsByProvider')).toEqual(customModelsByProvider);
  });

  it('migrates a legacy customModelOverride into the active provider custom model list', () => {
    mocks.store['defaultCli'] = 'antigravity';
    mocks.store['customModelOverride'] = 'Gemini 3.8 Flash (High)';

    new SettingsManager();

    expect(mocks.store['customModelsByProvider']).toEqual({
      antigravity: ['Gemini 3.8 Flash (High)'],
    });
    expect(mocks.store['customModelOverride']).toBe('');
  });

  it('does not duplicate a legacy customModelOverride already present in customModelsByProvider', () => {
    mocks.store['defaultCli'] = 'claude';
    mocks.store['customModelOverride'] = 'claude-future-opus';
    mocks.store['customModelsByProvider'] = { claude: ['claude-future-opus'] };

    new SettingsManager();

    expect(mocks.store['customModelsByProvider']).toEqual({
      claude: ['claude-future-opus'],
    });
    expect(mocks.store['customModelOverride']).toBe('');
  });

  it('does not migrate legacy customModelOverride values beyond the dynamic model id limit', () => {
    const tooLongCatalogModelId = `${'m'.repeat(510)}-v1`;
    expect(tooLongCatalogModelId).toHaveLength(513);
    mocks.store['defaultCli'] = 'claude';
    mocks.store['customModelOverride'] = tooLongCatalogModelId;

    new SettingsManager();

    expect(mocks.store['customModelsByProvider']).toBeUndefined();
    expect(mocks.store['customModelOverride']).toBe(tooLongCatalogModelId);
  });

  it('treats nested keys removed by the caller as deletions', () => {
    mocks.store['defaultModelByProvider'] = { claude: 'opus', codex: 'gpt-5.5' };
    const manager = new SettingsManager();

    manager.set('defaultModelByProvider', { claude: 'opus' });

    expect(mocks.store['defaultModelByProvider']).toEqual({ claude: 'opus' });
  });

  it('detects a concurrent write to the same field and keeps last-write-wins', () => {
    mocks.store['theme'] = 'dark';
    const manager = new SettingsManager();
    const observed: { conflicts: SettingsConflict[]; context: SettingsWriteContext }[] = [];
    manager.on('settings-conflict', (conflicts: SettingsConflict[], context: SettingsWriteContext) =>
      observed.push({ conflicts, context }));
    const expectedVersion = manager.getVersion();

    // Another process changes theme between our last read and our write.
    mocks.store['theme'] = 'light';
    manager.set('theme', 'solarized' as AppSettings['theme']);

    expect(mocks.store['theme']).toBe('solarized');
    expect(observed).toHaveLength(1);
    expect(observed[0].conflicts).toEqual([
      { path: 'theme', diskValue: 'light', attemptedValue: 'solarized' },
    ]);
    expect(observed[0].context.dirtyPaths).toEqual(['theme']);
    expect(observed[0].context.expectedVersion).toBe(expectedVersion);
  });

  it('does not report a conflict when both writers landed on the same value', () => {
    mocks.store['theme'] = 'dark';
    const manager = new SettingsManager();
    const conflicts: SettingsConflict[][] = [];
    manager.on('settings-conflict', (found: SettingsConflict[]) => conflicts.push(found));

    mocks.store['theme'] = 'light';
    manager.set('theme', 'light');

    expect(mocks.store['theme']).toBe('light');
    expect(conflicts).toEqual([]);
  });

  it('bumps the in-memory version counter on each durable write', () => {
    const manager = new SettingsManager();
    const before = manager.getVersion();

    manager.set('theme', 'light');
    manager.update({ fontSize: 16 });

    expect(manager.getVersion()).toBe(before + 2);
  });

  it('does not bump the version when the locked write fails', () => {
    const manager = new SettingsManager();
    const before = manager.getVersion();
    mocks.withLockSync.mockImplementationOnce(() => {
      throw new Error('Lock blocked by PID 123 (settings-write)');
    });

    expect(() => manager.set('theme', 'light')).toThrow(/Lock blocked/);

    expect(manager.getVersion()).toBe(before);
  });
});
