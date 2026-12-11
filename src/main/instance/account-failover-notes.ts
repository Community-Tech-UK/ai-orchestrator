/**
 * Transcript notes for account-pool failover outcomes that did not simply
 * switch the session (spec §8.2). Pure, so the limit handler stays small.
 */

import type { AccountFailoverOutcome } from '../providers/account-pool/account-failover-coordinator';
import { switchByHandSentence } from '../cli/usage-limit-notice';

export interface AccountFailoverNote {
  content: string;
  metadata: Record<string, unknown>;
}

/**
 * @param parked whether the caller parked the session after a `not-switched` or `offered` outcome.
 * @returns null when the outcome needs no note (the switch re-sent the turn, or a duplicate report).
 */
export function accountFailoverNote(outcome: AccountFailoverOutcome, parked: boolean): AccountFailoverNote | null {
  if (outcome.outcome === 'already-moved') {
    // Never re-sent automatically: it could race the turn running on the new
    // account, or repeat a turn the user has since cancelled.
    return outcome.turnNotSent
      ? {
          content: 'This message was not sent because the session was moving to another account at the same time. Send it again.',
          metadata: { accountFailover: true, accountFailoverOutcome: 'turn-not-sent' },
        }
      : null;
  }
  if (outcome.outcome === 'offered') {
    // The pool moved to asking mid-switch: the offer notification went out, and the turn waits.
    return parked
      ? {
          content: 'Usage limit reached. Another account is available: switch to it with the account button next to the model to continue now, or this session resumes when the limit lifts.',
          metadata: { providerLimitParked: true, accountFailover: true, accountFailoverOutcome: 'offered' },
        }
      : {
          content: 'Usage limit reached. Another account is available: switch to it with the account button next to the model, then send your message again.',
          metadata: { accountFailover: true, accountFailoverOutcome: 'offered' },
        };
  }
  if (outcome.outcome !== 'not-switched') return null;
  if (outcome.reason === 'sign-in-unchecked') {
    const unchecked = "Usage limit reached. Couldn't check whether the other accounts in this pool are signed in because the check didn't finish in time, which usually means the computer is busy.";
    return parked
      ? {
          content: `${unchecked} This session is parked and will resume when the limit lifts; to continue sooner, switch accounts with the account button next to the model.`,
          metadata: { providerLimitParked: true, accountFailover: true, accountFailoverOutcome: outcome.reason },
        }
      : {
          content: `${unchecked} Switch accounts with the account button next to the model in a moment, or send your message again once the limit resets.`,
          metadata: { accountFailover: true, accountFailoverOutcome: outcome.reason },
        };
  }
  // Accounts Harness never picks by itself, which the user still can.
  const byHand = outcome.reason === 'no-candidate' ? switchByHandSentence(outcome.byHand ?? []) : null;
  if (parked) {
    return {
      content: outcome.reason === 'no-candidate'
        ? ['No other account can take over automatically, so this session is parked and will resume when the limit lifts.', byHand].filter(Boolean).join(' ')
        : 'The session could not be moved to another account, so it is parked and will resume when the limit lifts.',
      metadata: { providerLimitParked: true, accountFailover: true, accountFailoverOutcome: outcome.reason },
    };
  }
  return {
    content: outcome.reason === 'no-candidate'
      ? ['Usage limit reached, and no other account can take over automatically right now.', byHand, byHand && 'Then send your message again.'].filter(Boolean).join(' ')
      : 'Usage limit reached. The session could not be moved to another account; send your message again once the limit resets.',
    metadata: { accountFailover: true, accountFailoverOutcome: outcome.reason },
  };
}
