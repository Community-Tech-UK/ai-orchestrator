/**
 * Reduces a profile's quota snapshot to the facts account selection uses:
 * Five-hour, weekly and effective MiMo allowance utilisation, the weekly reset time, and whether the
 * provider says the account can run a turn at all (included usage or
 * purchased credits).
 */

import type { ProviderQuotaSnapshot, ProviderUsageAccess } from '../../../shared/types/provider-quota.types';
import type { PooledProvider } from '../../../shared/types/provider-account.types';
import { getProviderQuotaService, knownWindowDurationMs } from '../../core/system/provider-quota-service';
import type { AccountQuotaEvidence } from './provider-account-selector';
import { weeklyWindowAppliesTo } from './weekly-window-model';
import { claudeUsageAccess } from '../../core/system/provider-quota/claude-usage-endpoint-probe';

const FIVE_HOUR_MS = 5 * 60 * 60 * 1000;
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

export function quotaEvidenceFromSnapshot(snapshot: ProviderQuotaSnapshot | null, model?: string | null): AccountQuotaEvidence | null {
  if (!snapshot?.ok) return null;
  let fiveHourPct: number | null = null;
  let weeklyPct: number | null = null;
  let weeklyResetsAt: number | null = null;
  // Latest reset among the applicable weekly windows that are spent: the account has no weekly usage until all of them
  // reset. `undefined` while none is spent; null once a spent window's reset is unknown, which makes the whole answer unknown.
  let spentWeeklyResetsAt: number | null | undefined;
  let allowancePct: number | null = null;
  let compensationPct: number | null = null;
  for (const window of snapshot.windows) {
    if (window.limit <= 0) continue;
    const duration = knownWindowDurationMs(window);
    const pct = (window.used / window.limit) * 100;
    if (!Number.isFinite(pct)) continue;
    if (snapshot.provider === 'opencode' && window.kind === 'calendar-period') {
      if (window.id === 'opencode.plan' || window.id === 'opencode.monthly') {
        allowancePct = Math.max(allowancePct ?? 0, pct);
      } else if (window.id === 'opencode.compensation') {
        compensationPct = pct;
      }
    }
    if (duration === FIVE_HOUR_MS) {
      fiveHourPct = Math.max(fiveHourPct ?? 0, pct);
    } else if (duration === WEEK_MS) {
      if (!weeklyWindowAppliesTo(window, model)) continue;
      weeklyPct = Math.max(weeklyPct ?? 0, pct);
      if (window.resetsAt !== null) {
        weeklyResetsAt = weeklyResetsAt === null ? window.resetsAt : Math.min(weeklyResetsAt, window.resetsAt);
      }
      if (pct >= 100 && spentWeeklyResetsAt !== null) {
        spentWeeklyResetsAt = window.resetsAt === null ? null : Math.max(spentWeeklyResetsAt ?? window.resetsAt, window.resetsAt);
      }
    }
  }

  // A spent weekly window's own reset is the time that matters (unknown when it has none); the soonest reset of any
  // applicable window is only a tie-break while none is spent.
  if (spentWeeklyResetsAt !== undefined) weeklyResetsAt = spentWeeklyResetsAt;

  // Granted compensation is free allowance after a plan/monthly cap is spent.
  // It is not purchased credits, and a spent compensation bucket must never
  // veto an account whose ordinary plan still has room.
  if ((allowancePct ?? 100) >= 100 && compensationPct !== null) {
    allowancePct = compensationPct;
  }
  const access = usageAccessForModel(snapshot, model);
  const planExhausted = (fiveHourPct ?? 0) >= 100 || (weeklyPct ?? 0) >= 100 || (allowancePct ?? 0) >= 100;
  let usable: boolean | null = null;
  let creditsOnly = false;
  if (access?.ordinaryUsageAllowed === true) {
    usable = true;
  } else if (access?.ordinaryUsageAllowed === false || planExhausted) {
    if (access?.creditsAvailable === true) {
      usable = true;
      creditsOnly = true;
    } else if (access?.ordinaryUsageAllowed === false || access?.creditsAvailable === false) {
      usable = false;
    }
  }

  // Calendar counters can veto exhaustion, but cannot prove a rate-limit
  // park is lifted. Only an explicit usageAccess verdict can do that.
  if ((allowancePct ?? 0) >= 100 && usable === null) usable = false;
  if (fiveHourPct === null && weeklyPct === null && weeklyResetsAt === null && allowancePct === null && usable === null) return null;
  return { fiveHourPct, weeklyPct, weeklyResetsAt, ...(allowancePct === null ? {} : { allowancePct }), usable, creditsOnly, observedAt: access?.observedAt ?? snapshot.takenAt };
}

/**
 * The snapshot's usage verdict for a session on `model`. A complete Claude usage reply leaves the account verdict
 * unknown while any one model's own allowance is spent, and an unknown verdict can never lift a recorded limit: an
 * account whose Fable allowance ran out stayed "out" for Opus all week. For a named model the verdict is worked out
 * again from the same windows, counting only the ones that apply to that model. It keeps the unknown verdict's own
 * time, which live updates carry forward, because the merged windows are only as new as that reply (a partial reply
 * leaves no verdict, and gets none here).
 */
export function usageAccessForModel(snapshot: ProviderQuotaSnapshot, model?: string | null): ProviderUsageAccess | undefined {
  const access = snapshot.usageAccess;
  if (snapshot.provider !== 'claude' || !model || access?.ordinaryUsageAllowed !== null) return access;
  if (claudeUsageAccess(snapshot.windows, model, snapshot.noFiveHourLimit)?.ordinaryUsageAllowed !== true) return access;
  return { ...access, ordinaryUsageAllowed: true, observedAt: access.observedAt ?? snapshot.takenAt };
}

export function readAccountQuotaEvidence(provider: PooledProvider, profileId: string, model?: string | null): AccountQuotaEvidence | null {
  return quotaEvidenceFromSnapshot(getProviderQuotaService().getSnapshot(provider, profileId), model);
}
