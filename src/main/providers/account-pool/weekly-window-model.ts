/**
 * Which weekly usage windows count for the model a session would start on. Pure, so the account pool and spare time
 * (`spare-usage-decision.ts`) judge an account by the same rule.
 */

import type { ProviderQuotaWindow } from '../../../shared/types/provider-quota.types';

const CLAUDE_MODEL_WEEKLY_PREFIX = 'claude.weekly-';

/**
 * Whether a weekly window counts for the model a session would start on. The all-models window always does. A Claude
 * allowance for one model (id `claude.weekly-<model>`) counts only for that model: a spent Fable allowance must not
 * stop Sonnet or Haiku. Without a model (account-level callers) only the all-models window speaks for the account.
 */
export function weeklyWindowAppliesTo(window: ProviderQuotaWindow, model: string | null | undefined): boolean {
  if (!window.id.startsWith(CLAUDE_MODEL_WEEKLY_PREFIX)) return true;
  if (!model) return false;
  const wanted = model.toLowerCase();
  return window.id.slice(CLAUDE_MODEL_WEEKLY_PREFIX.length).split('-').some((word) => /^[a-z]{3,}$/.test(word) && word !== 'claude' && wanted.includes(word));
}
