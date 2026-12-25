/**
 * Live-test copy only: the pooled Claude accounts that exist only as stand-ins (made by `live-test-pooled-accounts.ts`),
 * and the one rule about them: the real Claude CLI is never run for one, whether to start a session, check a sign-in or
 * make one.
 *
 * The mark is a reserved start of the account ID, saved in the same write as the account, so there is no second record to
 * lose or damage. No normal app has such an account. Kept apart from the control so those paths can ask without loading
 * the account store or the quota service.
 */
import { resolveLiveTestClaudeStandIn } from '../../app/live-test-context';

/** A label cannot produce this: the start of an ID made from a label never holds two hyphens together. */
export const LIVE_TEST_STAND_IN_ID_STEM = 'livetest-stand-in--';
export const STAND_IN_ONLY_REASON = 'This is a stand-in test account and it only runs as the Claude stand-in on this computer, so it was not started.';
export const STAND_IN_NO_SIGN_IN_REASON = 'This is a stand-in test account, so there is nothing to sign in to.';

export function isLiveTestStandInAccountId(profileId: string): boolean {
  return profileId.startsWith(LIVE_TEST_STAND_IN_ID_STEM);
}

/**
 * The only executable a Claude session of this account may start: null for an ordinary account (no restriction), the
 * stand-in for a stand-in account on this computer. Throws when a stand-in account has none (the stand-in is gone, or the
 * session is for another computer). The caller starts exactly the file returned here, without looking it up again.
 */
export function liveTestStandInCommand(profileId: string, where: 'local' | 'remote'): string | null {
  if (!isLiveTestStandInAccountId(profileId)) return null;
  const standIn = where === 'local' ? resolveLiveTestClaudeStandIn() : null;
  if (!standIn) throw new Error(STAND_IN_ONLY_REASON);
  return standIn;
}
