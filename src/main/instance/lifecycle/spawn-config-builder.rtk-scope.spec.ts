/**
 * Plan 18b item 4: the builder's `getRtkSpawnConfig()` must follow the
 * stored `rtkAutoApproveScope` setting on every call. The real builder and the
 * real rollout policy run; only the rtk binary probe, the hook script
 * resolver and Electron are stubbed. A builder that ignored the stored scope
 * (a constant `'off'` or a constant `'on'`) fails one of these.
 */
import { describe, expect, it, vi } from 'vitest';
import type { SettingsManager } from '../../core/config/settings-manager';
import type { AppSettings } from '../../../shared/types/settings.types';

vi.mock('electron', () => ({ app: { getPath: () => '/tmp/harness', isPackaged: false } }));
vi.mock('../../logging/logger', () => ({
  getLogger: () => ({ debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() }),
}));
vi.mock('../../cli/hooks/hook-path-resolver', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../cli/hooks/hook-path-resolver')>();
  return { ...actual, ensureRtkDeferHookScript: () => '/tmp/placeholder/rtk-defer-hook.mjs' };
});
vi.mock('../../cli/rtk/rtk-runtime', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../cli/rtk/rtk-runtime')>();
  return {
    ...actual,
    getRtkRuntime: () => ({
      isAvailable: () => true,
      version: () => '0.51.0',
      binaryPath: () => '/placeholder/rtk',
      binarySource: () => 'bundled' as const,
      supportsRewrite: () => true,
      rewrite: () => ({ kind: 'passthrough' as const }),
    }),
  };
});

import type { RtkAutoApproveScope } from '../../cli/rtk/rtk-rollout';
import { SpawnConfigBuilder } from './spawn-config-builder';

function builderWith(stored: Partial<AppSettings>): SpawnConfigBuilder {
  const settings = { getAll: () => ({ rtkEnabled: true, rtkBundledOnly: false, ...stored }) } as unknown as SettingsManager;
  return new SpawnConfigBuilder({ settings });
}

describe('SpawnConfigBuilder.getRtkSpawnConfig follows the stored rtkAutoApproveScope', () => {
  it.each(['on', 'sessions-only'] as const)("stored '%s' gives the rewrite-only hook", (scope) => {
    const config = builderWith({ rtkAutoApproveScope: scope }).getRtkSpawnConfig();
    expect(config).toMatchObject({ enabled: true, yoloHookPath: '/tmp/placeholder/rtk-defer-hook.mjs' });
  });

  it.each<[string, Partial<AppSettings>]>([
    ["stored 'off'", { rtkAutoApproveScope: 'off' }],
    ['an unset scope', {}],
  ])('%s gives no hook', (_label, stored) => {
    const config = builderWith(stored).getRtkSpawnConfig();
    expect(config).toEqual({ enabled: true, binaryPath: '/placeholder/rtk' });
  });

  it('reads the setting on every call, so a changed scope applies to the next spawn', () => {
    let scope: RtkAutoApproveScope = 'off';
    const settings = { getAll: () => ({ rtkEnabled: true, rtkBundledOnly: false, rtkAutoApproveScope: scope }) } as unknown as SettingsManager;
    const builder = new SpawnConfigBuilder({ settings });
    expect(builder.getRtkSpawnConfig()?.yoloHookPath).toBeUndefined();
    scope = 'on';
    expect(builder.getRtkSpawnConfig()?.yoloHookPath).toBeDefined();
  });
});
