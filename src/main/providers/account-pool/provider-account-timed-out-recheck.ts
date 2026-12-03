/**
 * Second sign-in checks when the first ones ran out of time, which happens when the computer is too busy (2 December
 * 2026: automations were told no Claude account was signed in while every account was). Used where something is
 * waiting on the answer: a session starting, and a session moving off an account at its limit. Other readers would
 * load a busy computer further.
 */

import type {
  AccountBindingState,
  AccountBindingStatus,
  ProviderAccountProfile,
} from '../../../shared/types/provider-account.types';
import { BINDING_CHECK_TIMEOUT } from '../../../shared/types/provider-account.types';
import type { AccountRoutePreview } from './provider-account-routing-service';

/** Each second check can take the check's full time limit, so keep the wait short. */
const MAX_TIMED_OUT_RECHECKS = 2;

/**
 * What a selection chose, and how good that is, best first: 0 an account that can simply run, 1 a use-last account,
 * 2 a fallback pick of an account the selector passed over (one at its limit whose turn waits for the reset, or one
 * that would bill credits), 3 nothing.
 */
export interface RecheckableChoice {
  chosenId: string | null;
  rank: number;
}

/** A new session's choice. The fallback picks an account the selector passed over, so that account is in `considered`. */
export function describeRouteChoice(preview: AccountRoutePreview, useLast: readonly string[] | undefined): RecheckableChoice {
  if (!preview.outcome.ok) return { chosenId: null, rank: 3 };
  const chosenId = preview.outcome.route.profileId;
  if (preview.considered.some((entry) => entry.profileId === chosenId)) return { chosenId, rank: 2 };
  return { chosenId, rank: useLast?.includes(chosenId) ? 1 : 0 };
}

/**
 * While the choice could be better, check again the account that would be chosen if its timed-out check had said
 * signed in, when that would be a better choice. One at a time asks less of a busy computer than all at once, and
 * asking the selector which account it would pick means an account at its limit is never checked ahead of a usable
 * one. `bindings` and `timedOut` are updated in place; `select` reads both.
 */
export async function recheckTimedOutSignIns<T>(params: {
  choice: T;
  profiles: readonly ProviderAccountProfile[];
  bindings: Map<string, AccountBindingState>;
  timedOut: Set<string>;
  select: (bindings: Map<string, AccountBindingState>) => T;
  describe: (choice: T) => RecheckableChoice;
  recheck: (profile: ProviderAccountProfile) => Promise<AccountBindingStatus>;
}): Promise<T> {
  const { profiles, bindings, timedOut, select, describe, recheck } = params;
  let choice = params.choice;
  const rechecked = new Set<string>();
  while (rechecked.size < MAX_TIMED_OUT_RECHECKS && describe(choice).rank > 0) {
    const hopeful = new Map(bindings);
    for (const id of timedOut) if (!rechecked.has(id)) hopeful.set(id, 'authenticated');
    const hoped = describe(select(hopeful));
    const targetId = hoped.chosenId;
    if (!targetId || !timedOut.has(targetId) || rechecked.has(targetId) || hoped.rank >= describe(choice).rank) break;
    const target = profiles.find((profile) => profile.id === targetId);
    if (!target) break;
    rechecked.add(targetId);
    const status = await recheck(target);
    bindings.set(targetId, status.state);
    if (status.errorCode !== BINDING_CHECK_TIMEOUT) timedOut.delete(targetId);
    choice = select(bindings);
  }
  return choice;
}
