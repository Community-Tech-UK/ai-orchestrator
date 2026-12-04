/**
 * The Copilot account store's rules, applied to a whole-list write.
 *
 * The Copilot accounts page changes `copilotAccountProfiles` and `copilotAccountRoutingRules` one step at a time
 * through `CopilotAccountStore` and its IPC handlers. The privileged settings command writes either list whole, so it
 * compares the list it was given with the stored one and applies the rules the schema cannot see, in the page's own
 * words: an account a running session uses is not removed, and a routing rule never names an account that does not
 * exist. Removing an account removes its routing rules with it, as the page's Remove does
 * (`CopilotAccountStore.removeProfile`), so a write of the account list carries a follow-on write of the rules
 * (`copilotRulesAfterAccountsWrite`). The schema already refuses the rest of the store's checks (one default, a
 * default that can take unmatched workspaces, no duplicate rule target). The page's click-through confirmation for moving a protected rule to another
 * account is not applied: the page lets you delete a rule without one, so the same result is open to the command.
 */

import type { CopilotAccountProfile, CopilotAccountRoutingRule } from '../../../shared/types/copilot-account.types';
import { assertCopilotRoutingConsistency } from '@contracts/schemas/copilot-account';

export interface CopilotListChange {
  current: { profiles: readonly CopilotAccountProfile[]; rules: readonly CopilotAccountRoutingRule[] };
  /** The new account list, when the write replaces it. */
  profiles?: readonly CopilotAccountProfile[];
  /** The new routing rules, when the write replaces them. */
  rules?: readonly CopilotAccountRoutingRule[];
  /** The account ids running sessions use. */
  inUse: readonly string[];
}

/**
 * The routing rules left after a write of the Copilot account list: the rules of every account the write removes go
 * with it, because a rule naming no account routes nowhere. Rules of kept accounts are untouched, so a rule that
 * already named a missing account is still refused by `copilotListRefusals`.
 */
export function copilotRulesAfterAccountsWrite(
  current: CopilotListChange['current'],
  profiles: readonly CopilotAccountProfile[],
): CopilotAccountRoutingRule[] {
  const kept = new Set(profiles.map((profile) => profile.id));
  const removed = new Set(current.profiles.filter((profile) => !kept.has(profile.id)).map((profile) => profile.id));
  return current.rules.filter((rule) => !removed.has(rule.profileId));
}

/** One plain reason per broken rule; empty when the Copilot accounts page would have allowed the change. */
export function copilotListRefusals(change: CopilotListChange): string[] {
  const profiles = change.profiles ?? change.current.profiles;
  const rules = change.rules ?? change.current.rules;
  const reasons = new Set<string>();

  const kept = new Set(profiles.map((profile) => profile.id));
  for (const profile of change.current.profiles) {
    if (!kept.has(profile.id) && change.inUse.includes(profile.id)) {
      reasons.add('That Copilot account is in use by a running session. End or switch that session first.');
    }
  }

  for (const rule of rules) {
    try {
      assertCopilotRoutingConsistency(profiles as CopilotAccountProfile[], [rule]);
    } catch (error) {
      reasons.add(error instanceof Error ? error.message : String(error));
    }
  }
  return [...reasons];
}
