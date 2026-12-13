/**
 * Why a provider-limit park did not move the session to another account.
 *
 * The account pool decides synchronously whether to switch (`plan()`). When it
 * declines, the park used to happen with nothing in the log and a generic "or
 * switch account" in the note. This logs the decision and, when no account
 * can take over automatically, names the ones the user can still choose by hand
 * (manual-only accounts), for the park's note.
 */

import type {
  AccountFailoverCoordinator,
  AccountFailoverParams,
  AccountFailoverPlan,
} from '../providers/account-pool/account-failover-coordinator';
import { getLogger } from '../logging/logger';

// Logged beside the park it explains, under the same name.
const logger = getLogger('InstanceProviderLimitHandler');

/** What the pool decided for the turn being parked. */
export interface NoSwitchDecision {
  failoverParams: AccountFailoverParams | null;
  plan: AccountFailoverPlan | undefined;
}

/** Call only once the session is really being held, so the log never claims a hold that did not happen. */
export function explainNoAccountSwitch(
  coordinator: Partial<Pick<AccountFailoverCoordinator, 'explainNoCandidate'>> | undefined,
  decision: NoSwitchDecision | undefined,
): { noOtherAccount?: { byHand: string[] } } {
  const failoverParams = decision?.failoverParams;
  const plan = decision?.plan;
  if (!failoverParams || plan?.kind !== 'none' || plan.reason === 'no-pool') return {};
  const facts = {
    instanceId: failoverParams.instanceId,
    provider: failoverParams.provider,
    fromProfileId: failoverParams.exhaustedProfileId,
    reason: plan.reason,
  };
  if (plan.reason !== 'no-candidate' || !coordinator?.explainNoCandidate) {
    logger.info('Not switching account; holding the session on its own account', facts);
    return {};
  }
  try {
    const { considered, byHand } = coordinator.explainNoCandidate(failoverParams);
    logger.info('Not switching account; holding the session on its own account', {
      ...facts,
      considered: considered.map((entry) => `${entry.profileId}:${entry.vetoReason}`),
      byHand: byHand.map((profile) => profile.id),
    });
    return { noOtherAccount: { byHand: byHand.map((profile) => profile.label) } };
  } catch (error) {
    logger.warn('Could not explain why no account can take over; holding the session', {
      ...facts,
      error: error instanceof Error ? error.message : String(error),
    });
    return {};
  }
}
