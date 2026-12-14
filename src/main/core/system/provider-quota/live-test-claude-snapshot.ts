/**
 * Live-test copy only: a Claude quota snapshot built from figures a live check supplies, shaped like a real
 * `oauth/usage` reading. It goes through the probe's own `parseUsagePayload` and `claudeUsageAccess`, so the windows
 * and the account verdict are what a real reading with those numbers would give.
 */

import type { LiveTestClaudeUsage } from '@contracts/schemas/quota';
import type { ProviderQuotaSnapshot } from '../../../../shared/types/provider-quota.types';
import { claudeUsageAccess, parseUsagePayload } from './claude-usage-endpoint-probe';

/** A reset further out than a weekly window could be is a mistake, not a figure. */
export const LIVE_TEST_MAX_RESET_MS = 8 * 24 * 60 * 60 * 1000;

/** Throws a plain sentence when a window's reset is not in the next 8 days. */
export function liveTestClaudeSnapshot(usage: LiveTestClaudeUsage, now = Date.now()): ProviderQuotaSnapshot {
  const resets = [
    ...[usage.five_hour, usage.seven_day, usage.seven_day_sonnet, usage.seven_day_opus].map((bucket) => bucket?.resets_at),
    ...(usage.limits ?? []).map((limit) => limit.resets_at),
  ];
  for (const resetsAt of resets) {
    if (resetsAt === undefined) continue;
    const at = Date.parse(resetsAt);
    if (!(at > now && at <= now + LIVE_TEST_MAX_RESET_MS)) {
      throw new Error(`resets_at ${resetsAt} must be in the next 8 days`);
    }
  }
  const windows = parseUsagePayload(usage);
  // The parser keeps the first figure for a window and drops any later one that names the same allowance
  // (`seven_day_opus` and a scoped limit for "Opus", or one model listed twice). A fixture must not lose a figure silently.
  const given = [usage.five_hour, usage.seven_day, usage.seven_day_sonnet, usage.seven_day_opus]
    .filter((bucket) => bucket !== undefined).length + (usage.limits?.length ?? 0);
  if (windows.length !== given) {
    throw new Error('Two figures name the same weekly allowance; give each model once');
  }
  const usageAccess = claudeUsageAccess(windows);
  return {
    provider: 'claude',
    takenAt: now,
    source: 'admin-api',
    ok: true,
    windows,
    ...(usageAccess ? { usageAccess } : {}),
  };
}
