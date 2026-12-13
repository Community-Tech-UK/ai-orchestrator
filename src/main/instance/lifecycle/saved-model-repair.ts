/**
 * Move saved model settings off a model the provider no longer offers.
 *
 * Without this, every session started from a stale saved setting (a Plan Queue
 * checker reading the reviewer model, a loop reading the loop model) fell back
 * at spawn time and raised its own "no longer available" notice, so a busy run
 * produced one pop-up per session for the same retired model.
 */

import { getSettingsManager } from '../../core/config/settings-manager';
import { getLogger } from '../../logging/logger';
import { getUnifiedModelCatalog } from '../../providers/unified-model-catalog-service';
import { resolveModelReplacementForProvider } from '../../../shared/types/provider.types';
import type { ModelSelectionDegradation } from './model-selection-degradation';

const logger = getLogger('SavedModelRepair');

/** Settings that hold one saved model per provider. */
const SAVED_MODEL_SETTINGS = [
  'defaultModelByProvider',
  'crossModelReviewModelByProvider',
  'loopModelByProvider',
] as const;

export type SavedModelSettingKey = typeof SAVED_MODEL_SETTINGS[number];

/** A saved setting this repair rewrote, with the whole value now stored. */
export interface SavedModelSettingChange {
  key: SavedModelSettingKey;
  value: Record<string, string>;
}

export interface SavedModelRepairDeps {
  /** Whether the model list sessions are checked against came from the provider's own CLI. */
  hasLiveModelList(provider: string): boolean;
}

const defaultDeps: SavedModelRepairDeps = {
  // Read the published catalogue, not the discovery timestamp: the catalogue is
  // rebuilt a moment after discovery reports, and until then sessions are still
  // checked against AIO's built-in list.
  hasLiveModelList: provider =>
    getUnifiedModelCatalog().getModelsByProvider(provider).some(entry => entry.source === 'cli-discovered'),
};

/**
 * Replace every saved setting for `degradation.provider` that still resolves to
 * the unavailable model with the model the session fell back to, and return
 * the settings it changed.
 */
export function repairSavedModelSettings(
  degradation: ModelSelectionDegradation,
  deps: SavedModelRepairDeps = defaultDeps,
): SavedModelSettingChange[] {
  const { provider, requestedModel, fallbackModel } = degradation;
  if (!fallbackModel) return [];
  // Copilot availability differs per signed-in account, so a model missing
  // from one account's list may still be the right saved choice for another.
  if (provider === 'copilot') return [];
  // Until the CLI has listed its models, validation used AIO's built-in list,
  // which can be older than a model the user picked from the live list.
  if (!deps.hasLiveModelList(provider)) return [];

  const changes: SavedModelSettingChange[] = [];
  try {
    const settings = getSettingsManager();
    for (const key of SAVED_MODEL_SETTINGS) {
      const saved = settings.get(key) ?? {};
      const current = saved[provider]?.trim();
      if (!current) continue;
      const effective = resolveModelReplacementForProvider(provider, current) ?? current;
      if (effective !== requestedModel) continue;
      settings.set(key, { ...saved, [provider]: fallbackModel });
      changes.push({ key, value: settings.get(key) });
    }
  } catch (error) {
    // The session already runs on the fallback; a failed save (the settings
    // lock can time out under concurrent writes) only means the next session
    // tries again, so it must not stop this one from starting.
    logger.warn('Could not update saved model settings', {
      provider,
      unavailableModel: requestedModel,
      error: error instanceof Error ? error.message : String(error),
    });
  }

  if (changes.length > 0) {
    logger.info('Updated saved model settings that named an unavailable model', {
      provider,
      unavailableModel: requestedModel,
      replacement: fallbackModel,
      settings: changes.map(change => change.key),
    });
  }
  return changes;
}
