/**
 * The Gemini CLI provider was removed on 13 December 2026 (Antigravity replaced it). Saved settings can still name
 * it. This rewrites each saved provider choice when settings load, once per value and with a log line:
 *
 * - a single choice (`defaultCli`, the automation default, the ping-pong reviewer) becomes `antigravity`;
 * - a list of choices (failover, cross-model reviewers, Plan Queue routing) maps to `antigravity`, without a
 *   duplicate when `antigravity` is already listed;
 * - the "never auto-pick" list loses `gemini`, because excluding the removed CLI says nothing about Antigravity;
 * - a record keyed by provider (default model, limits, custom models) loses its `gemini` entry, because those values
 *   were Gemini CLI model ids and limits. Model favourites (`gemini:<model>`) and the legacy custom model override
 *   of a `gemini` default are dropped for the same reason;
 * - a `gemini` default gets Antigravity's own primary model, so the later per-provider seeding cannot hand it the
 *   legacy `defaultModel`.
 *
 * Idempotent by shape: once no saved value says `gemini` it does nothing, so it needs no marker key.
 */

import {
  dropRetiredProviderFavorites,
  dropRetiredProviderFromList,
  dropRetiredProviderKey,
  hasRetiredProviderKey,
  isRetiredGeminiProviderId,
  migrateRetiredProviderChoice,
  migrateRetiredProviderList,
  migrateRetiredProviderRoutes,
  migrateRetiredProviderSelection,
} from '../../../shared/utils/retired-gemini-provider';
import { getPrimaryModelForProvider } from '../../../shared/types/provider.types';
import { getLogger } from '../../logging/logger';
import type { SettingsMigrationStore } from './settings-migrations';

const logger = getLogger('SettingsMigrations');

const CHOICE_KEYS = ['defaultCli', 'automationDefaultCli', 'pingPongReviewerProvider'] as const;
const CHOICE_LIST_KEYS = ['sessionFailoverProviders', 'crossModelReviewProviders'] as const;
const EXCLUSION_LIST_KEYS = ['providersExcludedFromAutomation'] as const;
const PROVIDER_RECORD_KEYS = [
  'defaultModelByProvider',
  'defaultFastModeByProvider',
  'contextEvidenceModeByProvider',
  'concurrencyLimitByProvider',
  'customModelsByProvider',
  'crossModelReviewModelByProvider',
  'loopModelByProvider',
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function migrateRetiredGeminiProvider(store: Pick<SettingsMigrationStore, 'get' | 'persistSetting'>): void {
  // Read before `defaultCli` is rewritten below.
  const geminiWasDefault = isRetiredGeminiProviderId(store.get('defaultCli'));
  if (geminiWasDefault && store.get('customModelOverride')) {
    store.persistSetting('customModelOverride', '');
    logger.info('Cleared the custom model saved for the removed Gemini CLI');
  }
  const favorites = store.get('modelPickerFavorites');
  if (Array.isArray(favorites)) {
    const keys = favorites.filter((entry): entry is string => typeof entry === 'string');
    const kept = dropRetiredProviderFavorites(keys);
    if (kept.length !== keys.length) {
      store.persistSetting('modelPickerFavorites', kept);
      logger.info('Removed the removed Gemini CLI from the saved modelPickerFavorites');
    }
  }
  for (const key of CHOICE_KEYS) {
    const saved = store.get(key);
    if (!isRetiredGeminiProviderId(saved)) continue;
    store.persistSetting(key, migrateRetiredProviderChoice(saved));
    logger.info(`The saved ${key} named the removed Gemini CLI; it now says Antigravity`);
  }
  for (const key of CHOICE_LIST_KEYS) {
    const saved = store.get(key);
    if (!Array.isArray(saved) || !saved.some(isRetiredGeminiProviderId)) continue;
    store.persistSetting(key, migrateRetiredProviderList(saved));
    logger.info(`The saved ${key} named the removed Gemini CLI; it now says Antigravity`);
  }
  for (const key of EXCLUSION_LIST_KEYS) {
    const saved = store.get(key);
    if (!Array.isArray(saved) || !saved.some(isRetiredGeminiProviderId)) continue;
    store.persistSetting(key, dropRetiredProviderFromList(saved));
    logger.info(`Removed the removed Gemini CLI from the saved ${key}`);
  }
  for (const key of PROVIDER_RECORD_KEYS) {
    const saved = store.get(key);
    if (!isRecord(saved) || !hasRetiredProviderKey(saved)) continue;
    store.persistSetting(key, dropRetiredProviderKey(saved));
    logger.info(`Removed the removed Gemini CLI's entry from the saved ${key}`);
  }
  // An imported file without the map must not gain one: it would replace the whole map already on this computer.
  const byProvider = store.get('defaultModelByProvider');
  const primary = getPrimaryModelForProvider('antigravity');
  if (geminiWasDefault && isRecord(byProvider) && !byProvider['antigravity'] && primary) {
    store.persistSetting('defaultModelByProvider', { ...byProvider, antigravity: primary });
  }
  const routing = store.get('planQueueRouting');
  if (isRecord(routing)) {
    const workers = Array.isArray(routing['workers']) ? routing['workers'] : [];
    const verifiers = Array.isArray(routing['verifiers']) ? routing['verifiers'] : [];
    const stepUp = routing['stepUp'];
    const says = (route: unknown) => isRecord(route) && isRetiredGeminiProviderId(route['provider']);
    if (workers.some(says) || verifiers.some(says) || says(stepUp)) {
      store.persistSetting('planQueueRouting', {
        ...routing,
        workers: migrateRetiredProviderRoutes(workers.filter(isRecord)),
        verifiers: migrateRetiredProviderRoutes(verifiers.filter(isRecord)),
        ...(isRecord(stepUp) ? { stepUp: migrateRetiredProviderSelection(stepUp) } : {}),
      });
      logger.info('The saved Plan Queue routing named the removed Gemini CLI; it now says Antigravity');
    }
  }
}
