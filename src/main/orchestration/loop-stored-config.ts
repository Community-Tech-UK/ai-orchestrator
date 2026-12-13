/**
 * How a stored loop config is read back. A paused run, its checkpoint, a follow-up started from an old run and a
 * campaign node all start work again from the saved config, so one that names the removed Gemini CLI reads as
 * Antigravity.
 */

import { migrateRetiredLoopConfig } from '../../shared/utils/retired-gemini-provider';
import { getLogger } from '../logging/logger';

const logger = getLogger('LoopStoredConfig');
/** Saved configs already logged as moved, so one read many times logs once. */
const loggedRetiredProviderConfigs = new Set<string>();

export function readStoredLoopConfig<T>(ownerId: string, config: T): T {
  const next = migrateRetiredLoopConfig(config);
  if (next !== config && !loggedRetiredProviderConfigs.has(ownerId)) {
    loggedRetiredProviderConfigs.add(ownerId);
    logger.info('Loop config saved with the removed Gemini CLI now uses Antigravity', { ownerId });
  }
  return next;
}
