import { beforeEach, describe, expect, it, vi } from 'vitest';

const store = vi.hoisted(() => ({ values: {} as Record<string, unknown>, failWrites: false }));

vi.mock('../../../logging/logger', () => ({
  getLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));
vi.mock('../../../core/config/settings-manager', () => ({
  getSettingsManager: () => ({
    get: (key: string) => store.values[key],
    set: (key: string, value: unknown) => {
      if (store.failWrites) throw new Error('settings lock timed out');
      store.values[key] = value;
    },
  }),
}));
const catalog = vi.hoisted(() => ({ sources: [] as string[] }));
vi.mock('../../../providers/unified-model-catalog-service', () => ({
  getUnifiedModelCatalog: () => ({
    getModelsByProvider: () => catalog.sources.map(source => ({ source })),
  }),
}));

import { repairSavedModelSettings } from '../saved-model-repair';
import type { ModelSelectionDegradation } from '../model-selection-degradation';

const live = { hasLiveModelList: () => true };
const flashGone: ModelSelectionDegradation = {
  provider: 'antigravity',
  requestedModel: 'Gemini 3.8 Flash (Medium)',
  fallbackModel: 'Gemini 4 Neon (Medium)',
  fallbackKind: 'default',
  reason: 'model-unavailable',
};

describe('repairSavedModelSettings', () => {
  beforeEach(() => {
    store.failWrites = false;
    catalog.sources = [];
    store.values = {
      // A retired label that the replacement table maps to the unavailable model.
      crossModelReviewModelByProvider: { antigravity: 'Gemini 3.5 Flash (Medium)', codex: 'gpt-5.6-terra' },
      loopModelByProvider: { antigravity: 'Gemini 4 Argon (Medium)' },
      defaultModelByProvider: { antigravity: 'Gemini 3.8 Flash (Medium)' },
    };
  });

  it('moves every saved setting that resolves to the unavailable model and leaves the rest alone', () => {
    expect(repairSavedModelSettings(flashGone, live)).toEqual([
      { key: 'defaultModelByProvider', value: { antigravity: 'Gemini 4 Neon (Medium)' } },
      { key: 'crossModelReviewModelByProvider', value: { antigravity: 'Gemini 4 Neon (Medium)', codex: 'gpt-5.6-terra' } },
    ]);

    expect(store.values['crossModelReviewModelByProvider']).toEqual({
      antigravity: 'Gemini 4 Neon (Medium)', codex: 'gpt-5.6-terra',
    });
    expect(store.values['defaultModelByProvider']).toEqual({ antigravity: 'Gemini 4 Neon (Medium)' });
    expect(store.values['loopModelByProvider']).toEqual({ antigravity: 'Gemini 4 Argon (Medium)' });
  });

  it('reports nothing for a later session once the settings already use the fallback', () => {
    repairSavedModelSettings(flashGone, live);
    expect(repairSavedModelSettings(flashGone, live)).toEqual([]);
  });

  it('changes nothing when no saved setting names the model', () => {
    const other = { ...flashGone, requestedModel: 'Claude Opus 4.1 (High)' };
    const before = structuredClone(store.values);

    expect(repairSavedModelSettings(other, live)).toEqual([]);
    expect(store.values).toEqual(before);
  });

  it('changes nothing before the provider has listed its own models', () => {
    const before = structuredClone(store.values);

    expect(repairSavedModelSettings(flashGone, { hasLiveModelList: () => false })).toEqual([]);
    expect(store.values).toEqual(before);
  });

  it('waits for the published catalogue to hold the CLI\'s own list, not just the built-in one', () => {
    catalog.sources = ['static'];
    expect(repairSavedModelSettings(flashGone)).toEqual([]);

    catalog.sources = ['static', 'cli-discovered'];
    expect(repairSavedModelSettings(flashGone).map(change => change.key))
      .toEqual(['defaultModelByProvider', 'crossModelReviewModelByProvider']);
  });

  it('leaves Copilot settings alone because availability differs per account', () => {
    store.values['crossModelReviewModelByProvider'] = { copilot: 'claude-sonnet-4.6' };
    const copilot: ModelSelectionDegradation = {
      ...flashGone, provider: 'copilot', requestedModel: 'claude-sonnet-4.6', fallbackModel: 'auto',
    };

    expect(repairSavedModelSettings(copilot, live)).toEqual([]);
    expect(store.values['crossModelReviewModelByProvider']).toEqual({ copilot: 'claude-sonnet-4.6' });
  });

  it('changes nothing when there is no concrete fallback model to save', () => {
    expect(repairSavedModelSettings({ ...flashGone, fallbackModel: undefined }, live)).toEqual([]);
    expect(store.values['defaultModelByProvider']).toEqual({ antigravity: 'Gemini 3.8 Flash (Medium)' });
  });

  it('does not stop the session when the settings cannot be saved', () => {
    store.failWrites = true;

    expect(repairSavedModelSettings(flashGone, live)).toEqual([]);
  });
});
