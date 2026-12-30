/**
 * The refusals the account routing service gives, in the words James sees when a session cannot start. Each says what
 * happened and what to do next.
 */

import type {
  AccountBindingStatus,
  AccountRouteFailure,
  AccountVetoReason,
  PooledProvider,
  ProviderAccountProfile,
} from '../../../shared/types/provider-account.types';
import { pooledProviderLabel } from '../../../shared/types/provider-account.types';
import { BINDING_CHECK_TIMEOUT } from '../../../shared/types/provider-account.types';

export function failure(code: AccountRouteFailure['code'], detail: string, profileId?: string): AccountRouteFailure {
  return { ok: false, code, detail, ...(profileId ? { profileId } : {}) };
}

export function avoidedFailure(provider: PooledProvider, label: string, profileId: string): AccountRouteFailure {
  return failure(
    'automation-disallowed',
    `The ${label} ${pooledProviderLabel(provider)} account is on your never-use list (Plan Queue page), so this session cannot use it.`,
    profileId,
  );
}

/** Every account the session is limited to has since been removed. */
export function limitedAccountsGoneFailure(provider: PooledProvider): AccountRouteFailure {
  return failure('no-profiles', `None of the ${pooledProviderLabel(provider)} accounts this session is limited to exist any more. Start it again with accounts that exist.`);
}

/**
 * No account could be chosen, but one whose sign-in check ran out of time could run if it is signed in. Said instead of
 * a limit or a sign-in request, which would send James to fix the wrong thing.
 */
export function checksBusyFailure(label: string): AccountRouteFailure {
  return failure('profile-not-bound-on-node', `Couldn't check whether any ${label} account is signed in because the check didn't finish in time. This usually means the computer is busy, so try again in a moment.`);
}

/** Why no account could be chosen, from the reasons each one was passed over. */
export function noAccountFailure(reasons: ReadonlySet<AccountVetoReason>, label: string): AccountRouteFailure {
  if (reasons.has('parked') || reasons.has('exhausted') || reasons.has('credits-only')) {
    return failure('all-profiles-parked', `Every ${label} account in the pool has hit its usage limit.`);
  }
  if (reasons.has('unbound')) {
    return failure('profile-unauthenticated', `No enabled ${label} account is signed in. Verify or sign in to an account in Settings → Accounts.`);
  }
  if (reasons.has('unverified')) {
    return failure('profile-not-bound-on-node', `Couldn't verify the sign-in of any enabled ${label} account on this computer. Check the accounts in Settings → Accounts.`);
  }
  if (reasons.has('automation-disallowed')) {
    return failure('automation-disallowed', `No enabled ${label} account is allowed for this kind of work. Check account policies in Settings → Accounts.`);
  }
  return failure('no-profiles', `No ${label} account is available. Enable an account in Settings → Accounts.`);
}

/** Why a chosen account cannot be used on this computer, or null when its sign-in checked out. */
export function admissionFailure(profile: ProviderAccountProfile, status: AccountBindingStatus): AccountRouteFailure | null {
  if (status.errorCode === BINDING_CHECK_TIMEOUT) {
    return failure('profile-not-bound-on-node', `Couldn't check the ${profile.label} account's sign-in because the check didn't finish in time. This usually means the computer is busy, so try again in a moment.`, profile.id);
  }
  switch (status.state) {
    case 'authenticated':
      return null;
    case 'unauthenticated':
      return failure('profile-unauthenticated', `The ${profile.label} account needs sign-in. Open Settings → Accounts and sign in again.`, profile.id);
    case 'identity-mismatch':
      return failure('profile-identity-mismatch', `The ${profile.label} account is signed in as a different identity than expected. Verify it in Settings → Accounts.`, profile.id);
    default:
      return failure('profile-not-bound-on-node', `Couldn't verify the ${profile.label} account's sign-in on this computer. Check it in Settings → Accounts.`, profile.id);
  }
}
