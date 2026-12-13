/**
 * Which account a failover may move a session to, from the evidence the
 * coordinator holds (sign-ins, the limit ledger, usage, the session's account
 * rules). Split from the coordinator, which owns locking and the handoff.
 */

import type {
  AccountBindingState,
  AccountInvocationOrigin,
  PooledProvider,
  ProviderAccountProfile,
} from '../../../shared/types/provider-account.types';
import { BINDING_CHECK_TIMEOUT } from '../../../shared/types/provider-account.types';
import type { AccountFailoverDeps, AccountFailoverParams } from './account-failover-coordinator';
import {
  selectAccount,
  type AccountQuotaEvidence,
  type ConsideredAccount,
  type SelectAccountResult,
} from './provider-account-selector';

export type FailoverSelectionDeps = Pick<
  AccountFailoverDeps,
  'store' | 'bindings' | 'getParkedProfileIds' | 'getParkedSince' | 'getQuotaEvidence' | 'getInstance'
>;

export interface FailoverSelectionOptions {
  useCachedBindings?: boolean;
  bindingStates?: Map<string, AccountBindingState>;
  /** Evidence to fall back on for a profile whose stored snapshot no longer yields any (a failed re-check). */
  cachedQuota?: ReadonlyMap<string, AccountQuotaEvidence>;
  /** Who would pick the account; an automatic switch unless the user is choosing. */
  origin?: AccountInvocationOrigin;
}

export function readQuotaEvidence(
  deps: Pick<FailoverSelectionDeps, 'getQuotaEvidence'>,
  provider: PooledProvider,
  profiles: readonly ProviderAccountProfile[],
  model: string | null,
): Map<string, AccountQuotaEvidence> {
  const quotaByProfile = new Map<string, AccountQuotaEvidence>();
  for (const profile of profiles) {
    try {
      const evidence = deps.getQuotaEvidence(provider, profile.id, model);
      if (evidence) quotaByProfile.set(profile.id, evidence);
    } catch {
      // Quota evidence is advisory.
    }
  }
  return quotaByProfile;
}

/**
 * @param lastUsedAt when each account was last chosen, keyed `provider:profileId`.
 */
export function selectFailoverAccount(
  deps: FailoverSelectionDeps,
  params: AccountFailoverParams,
  profiles: readonly ProviderAccountProfile[],
  lastUsedAt: ReadonlyMap<string, number>,
  options: FailoverSelectionOptions,
): SelectAccountResult {
  const bindingStates = options.bindingStates ?? new Map<string, AccountBindingState>();
  const instance = deps.getInstance(params.instanceId);
  const remote = instance?.executionLocation?.type === 'remote';
  if (options.useCachedBindings && !remote) {
    for (const profile of profiles) {
      // Unknown (not yet checked, or a check that ran out of time) counts as signed in here; perform() verifies.
      const cached = deps.bindings().getCached(params.provider, profile.id);
      bindingStates.set(profile.id, !cached || cached.errorCode === BINDING_CHECK_TIMEOUT ? 'authenticated' : cached.state);
    }
  }
  let parked: string[] = [];
  try {
    parked = deps.getParkedProfileIds(params.provider, params.model);
  } catch {
    parked = [];
  }
  let parkedSince: ReadonlyMap<string, number> | undefined;
  try {
    parkedSince = deps.getParkedSince?.(params.provider, params.model);
  } catch {
    parkedSince = undefined;
  }
  const quotaByProfile = readQuotaEvidence(deps, params.provider, profiles, params.model);
  for (const [profileId, evidence] of options.cachedQuota ?? []) {
    if (!quotaByProfile.has(profileId)) quotaByProfile.set(profileId, evidence);
  }
  const providerLastUsedAt = new Map<string, number>();
  for (const [key, at] of lastUsedAt) {
    if (key.startsWith(`${params.provider}:`)) providerLastUsedAt.set(key.slice(params.provider.length + 1), at);
  }
  let thresholdPct: number | null = null;
  if (params.handoffKind === 'preemptive') {
    try {
      thresholdPct = deps.store().getPoolPolicy(params.provider).preemptive.thresholdPct;
    } catch {
      thresholdPct = null;
    }
  }
  // A session fenced to certain accounts (Plan Queue) never moves outside them,
  // and never onto an account on its never-use list. Read live, so a rule
  // added mid-run applies to the next switch.
  const fence = instance?.allowedAccountProfileIds;
  const outsideFence = fence?.length ? profiles.filter((profile) => !fence.includes(profile.id)).map((profile) => profile.id) : [];
  const avoided = instance?.accountPreferences?.avoid ?? [];
  const lastIds = new Set(instance?.accountPreferences?.last ?? []);
  const input = {
    origin: options.origin ?? 'failover',
    exclude: [params.exhaustedProfileId, ...outsideFence, ...avoided],
    parkedProfileIds: parked,
    parkedSince,
    allowCredits: params.allowCredits ?? true,
    bindings: bindingStates,
    ignoreBindings: remote,
    quotaByProfile,
    lastUsedAt: providerLastUsedAt,
    // A pre-emptive move only makes sense onto an account that is itself under the threshold.
    thresholdPct,
  };
  const preferred = profiles.filter((profile) => !lastIds.has(profile.id));
  const selection = selectAccount({ ...input, profiles: preferred });
  if (selection.profileId !== null || params.handoffKind === 'preemptive') return selection;
  // Use-last accounts only when nothing else can take the turn; a pre-emptive
  // move never lands on one (it is a move away from a limit, not a last resort).
  const lastTier = profiles.filter((profile) => lastIds.has(profile.id));
  if (lastTier.length === 0) return selection;
  const last = selectAccount({ ...input, profiles: lastTier, thresholdPct: null });
  return { ...last, considered: [...selection.considered, ...last.considered] };
}

/**
 * Accounts an automatic switch passed over only for their manual-only setting
 * that the user could switch to now. Unlike an automatic pick, an unchecked
 * sign-in does not count: naming a signed-out account would send the user to an
 * error. `verified` holds the sign-in checks perform() just ran.
 */
export function pickableByHand(
  deps: FailoverSelectionDeps,
  params: AccountFailoverParams,
  profiles: readonly ProviderAccountProfile[],
  considered: readonly ConsideredAccount[],
  verified?: { bindingStates: ReadonlyMap<string, AccountBindingState>; cachedQuota: ReadonlyMap<string, AccountQuotaEvidence> },
): ProviderAccountProfile[] {
  const manualOnly = new Set(considered.filter((entry) => entry.vetoReason === 'automation-disallowed').map((entry) => entry.profileId));
  return profiles.filter((profile) => {
    if (!manualOnly.has(profile.id)) return false;
    const cached = verified ? undefined : deps.bindings().getCached(params.provider, profile.id);
    const state = verified ? verified.bindingStates.get(profile.id)
      : cached && cached.errorCode !== BINDING_CHECK_TIMEOUT ? cached.state : undefined;
    const bindingStates = new Map<string, AccountBindingState>(state ? [[profile.id, state]] : []);
    const options = { bindingStates, cachedQuota: verified?.cachedQuota, origin: 'interactive' as const };
    return selectFailoverAccount(deps, params, [profile], new Map(), options).profileId === profile.id;
  });
}
