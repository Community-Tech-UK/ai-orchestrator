/**
 * The mark of an account that borrows a Claude sign-in folder of this computer's own Harness, in a live-test copy
 * (`live-test-shared-sign-ins.ts`). Its folder belongs to someone else, so nothing here may write to it on Harness's
 * behalf, sign in over it, or look for it on another computer.
 *
 * The mark is a reserved start of the account ID. A label cannot produce it: the start of an ID made from a label never
 * holds two hyphens together. No imports, so any path can ask.
 */
export const LIVE_TEST_SHARED_SIGN_IN_ID_STEM = 'ltshared--';
/** A folder name that still fits the account ID pattern once the stem is in front (63 characters in all). */
export const LIVE_TEST_SHARED_SIGN_IN_FOLDER_PATTERN = /^[a-z0-9][a-z0-9-]{0,52}$/;
export const LIVE_TEST_SHARED_SIGN_IN_NOT_GIVEN_REASON = 'This account borrows a Claude sign-in folder that this copy was not started with, so it cannot be used.';
export const LIVE_TEST_SHARED_SIGN_IN_ELSEWHERE_REASON = 'This account borrows a Claude sign-in folder of this computer, so it cannot run on another computer.';
export const LIVE_TEST_SHARED_SIGN_IN_NO_SIGN_IN_REASON = 'This account borrows a sign-in that belongs to this computer\'s own Harness, so it cannot be signed in from a test copy.';

export function isLiveTestSharedSignInId(profileId: string): boolean {
  return profileId.startsWith(LIVE_TEST_SHARED_SIGN_IN_ID_STEM);
}
