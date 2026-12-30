/**
 * The account store's rules, applied to a whole-list write.
 *
 * The Accounts page changes `providerAccountProfiles` and `providerAccountPools` one step at a time through
 * `ProviderAccountStore`, which refuses a step that breaks a rule the schema cannot see. The privileged settings
 * command (opened 2026-12-04) writes either list whole, so it compares the list it was given with the stored one and
 * applies the store's five rules, in the store's own words: an enabled account stays on for each provider; no account
 * is turned on beside another before ownership is confirmed; a one-year token's record is Harness's (only its switch
 * changes); ownership is confirmed only on the page; an account a live session uses is not removed. Fields the page
 * never lets you type (an account's id, MiMo region, sign-in approval, expected identity and account key, plan label,
 * creation time) are checked by the schema only.
 */

import type { Instance } from '../../../shared/types/instance.types';
import type {
  ClaudeOneYearTokenRecord,
  PooledProvider,
  ProviderAccountPools,
  ProviderAccountProfile,
} from '../../../shared/types/provider-account.types';
import {
  LEGACY_ACCOUNT_PROFILE_ID,
  POOLED_PROVIDERS,
  isLogicalMiMoModel,
  pooledProviderLabel,
} from '../../../shared/types/provider-account.types';

export type AccountInUseInstance = Pick<Instance, 'provider' | 'accountProfileId' | 'status' | 'currentModel'>;

/**
 * The provider's account ids that a live session is using. A session with no account recorded runs on the existing
 * sign-in, except an OpenCode session on a non-MiMo model, which never gets an account at all. An OpenCode session
 * whose model is unknown counts, to be safe.
 */
export function accountProfilesInUse(instances: readonly AccountInUseInstance[], provider: PooledProvider): string[] {
  return instances
    .filter((instance) => instance.provider === provider && instance.status !== 'terminated')
    .filter((instance) => instance.accountProfileId || provider !== 'opencode'
      || !instance.currentModel || isLogicalMiMoModel(instance.currentModel))
    .map((instance) => instance.accountProfileId ?? LEGACY_ACCOUNT_PROFILE_ID);
}

export interface AccountListChange {
  current: { profiles: readonly ProviderAccountProfile[]; pools: Partial<ProviderAccountPools> };
  /** The new list, when the write replaces the account list. */
  profiles?: readonly ProviderAccountProfile[];
  /** The new pool settings, when the write replaces them. */
  pools?: Partial<ProviderAccountPools>;
  inUse: (provider: PooledProvider) => readonly string[];
}

/** A pool missing from the stored value reads as the default, which has not been confirmed. */
function ownershipConfirmedAt(pools: Partial<ProviderAccountPools>, provider: PooledProvider): number | null {
  return pools[provider]?.acknowledgedOwnershipAt ?? null;
}

function sameTokenDates(a: ClaudeOneYearTokenRecord | undefined, b: ClaudeOneYearTokenRecord | undefined): boolean {
  if (!a || !b) return a === b;
  return a.mintedAt === b.mintedAt && a.expiresAt === b.expiresAt;
}

/** One plain reason per broken rule; empty when the Accounts page would have allowed the change. */
export function accountListRefusals(change: AccountListChange): string[] {
  const { current } = change;
  const reasons = new Set<string>();

  if (change.pools) {
    for (const provider of POOLED_PROVIDERS) {
      if (ownershipConfirmedAt(change.pools, provider) !== ownershipConfirmedAt(current.pools, provider)) {
        reasons.add(`Confirming that every ${pooledProviderLabel(provider)} account is one you personally pay for is done on the Accounts page, not by this command.`);
      }
    }
  }

  const profiles = change.profiles;
  if (!profiles) return [...reasons];

  for (const provider of POOLED_PROVIDERS) {
    const label = pooledProviderLabel(provider);
    const before = current.profiles.filter((profile) => profile.provider === provider);
    const after = profiles.filter((profile) => profile.provider === provider);
    const wasEnabled = new Set(before.filter((profile) => profile.enabled).map((profile) => profile.id));
    const enabledAfter = after.filter((profile) => profile.enabled);

    for (const id of change.inUse(provider)) {
      const removed = before.find((profile) => profile.id === id);
      if (removed && !after.some((profile) => profile.id === id)) {
        reasons.add(`The ${label} account "${removed.label}" is in use by a running session. End or switch that session first.`);
      }
    }
    // A live-test fixture is not an account that stays on: it goes away by itself.
    if (before.some((profile) => profile.enabled && !profile.liveTestFixture)
      && !enabledAfter.some((profile) => !profile.liveTestFixture)) {
      reasons.add(`At least one ${label} account must stay enabled.`);
    }
    // The page turns on one account at a time, so before ownership is confirmed it never turns on an account while
    // another is (or was) on: that also covers swapping which account is on, and replacing it with a new one.
    if (ownershipConfirmedAt(current.pools, provider) === null
      && enabledAfter.some((profile) => !wasEnabled.has(profile.id))
      && (wasEnabled.size > 0 || enabledAfter.length > 1)) {
      reasons.add(`Confirm that every ${label} account in this pool is one you personally pay for before enabling a second account.`);
    }
    for (const profile of after) {
      const previous = before.find((entry) => entry.id === profile.id);
      if (sameTokenDates(profile.claudeToken, previous?.claudeToken)) continue;
      reasons.add(previous?.claudeToken
        ? `Harness records "${profile.label}"'s one-year token when it mints one; only its switch can be changed.`
        : `"${profile.label}" has no one-year token yet. Harness mints one when the account is signed in automatically.`);
    }
  }
  return [...reasons];
}
