import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { getPath: () => '/tmp/aio-retired-gemini-spec' } }));
vi.mock('../../../logging/logger', () => ({
  getLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));
vi.mock('../../../cli/adapters/adapter-spawn-helpers', () => ({
  getCopilotOrchestratorHome: () => '/tmp/aio-retired-gemini-spec/copilot-cli-home',
}));

import { getPrimaryModelForProvider } from '../../../../shared/types/provider.types';
import { runSettingsMigrations } from '../settings-migrations';

function createStore(initial: Record<string, unknown>) {
  const values: Record<string, unknown> = { ...initial };
  const write = (key: string, value: unknown) => {
    values[key] = value;
  };
  return { values, get: (key: string) => values[key], persistSetting: write, persistRawSetting: write };
}

describe('settings saved with the removed Gemini CLI', () => {
  const saved = {
    defaultCli: 'gemini',
    customModelOverride: 'gemini-3-pro-preview',
    automationDefaultCli: 'gemini',
    pingPongReviewerProvider: 'gemini',
    crossModelReviewProviders: ['gemini', 'codex'],
    sessionFailoverProviders: ['antigravity', 'gemini'],
    providersExcludedFromAutomation: ['gemini', 'cursor'],
    defaultModelByProvider: { gemini: 'gemini-3-flash-preview', claude: 'opus' },
    modelPickerFavorites: ['gemini:gemini-3-pro-preview', 'claude:opus'],
    planQueueRouting: { workers: [{ provider: 'gemini' }], verifiers: [{ provider: 'gemini' }, { provider: 'antigravity' }] },
  };

  it('moves choices to Antigravity and drops the removed CLI from exclusions and per-provider records', () => {
    const store = createStore(saved);
    runSettingsMigrations(store);

    expect(store.values).toMatchObject({
      defaultCli: 'antigravity',
      customModelOverride: '',
      automationDefaultCli: 'antigravity',
      pingPongReviewerProvider: 'antigravity',
      crossModelReviewProviders: ['antigravity', 'codex'],
      sessionFailoverProviders: ['antigravity'],
      providersExcludedFromAutomation: ['cursor'],
      modelPickerFavorites: ['claude:opus'],
      planQueueRouting: { workers: [{ provider: 'antigravity' }], verifiers: [{ provider: 'antigravity' }] },
    });
    expect(store.values['defaultModelByProvider']).not.toHaveProperty('gemini');
    expect(store.values['defaultModelByProvider']).toMatchObject({ claude: 'opus' });
  });

  it('gives a Gemini default an Antigravity model, not the legacy default model', () => {
    const store = createStore({
      defaultCli: 'gemini', defaultModel: 'opus[1m]', defaultModelByProvider: { gemini: 'gemini-3-pro-preview' },
    });
    runSettingsMigrations(store);

    expect(store.values['defaultModelByProvider']).toEqual({ antigravity: getPrimaryModelForProvider('antigravity') });
  });
});
