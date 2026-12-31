/**
 * Live-test copy only: pooled Claude accounts that use sign-ins this computer's own Harness already holds, so a live check
 * can see a real account, a real usage limit and a real account switch. `dev-app.js start --claude-sign-in <folder>` names
 * the folders; `live-test-context.ts` derives and checks them.
 *
 * Nothing is copied or linked: one sign-in has one folder, and a second copy of it gets both revoked. The account is an
 * ordinary pool account whose folder is the existing one (`setSharedClaudeAccountHomes`), and everything about routing,
 * enabling and switching is the pool's own. Its ID marks it (`live-test-shared-sign-in-ids.ts`) so nothing here seeds,
 * signs in to or mints a token for that folder. A later launch of the same data folder without the name leaves the account
 * in place but with no folder, so it cannot be used.
 */
import { MAX_PROFILES_PER_PROVIDER } from '../../../shared/types/provider-account.types';
import { isLiveTestSharedSignInFolder, liveTestSharedSignIns, type LiveTestSharedSignIn } from '../../app/live-test-context';
import { setSharedClaudeAccountHomes } from '../../cli/adapters/account-pool/provider-account-home-resolver';
import { getLogger } from '../../logging/logger';
import { LIVE_TEST_SHARED_SIGN_IN_ID_STEM } from './live-test-shared-sign-in-ids';
import { getProviderAccountStore, type ProviderAccountStore } from './provider-account-store';

const logger = getLogger('LiveTestSharedSignIns');

/**
 * Does nothing unless this is a live-test copy that was started with sign-in names. Must run before the usage probes.
 * All or nothing: when the pool has no room for every account still missing, none is added and the copy starts without
 * them, as startup must not stop part-way with one of two accounts saved.
 */
export function registerLiveTestSharedSignIns(
  signIns: readonly LiveTestSharedSignIn[] = liveTestSharedSignIns(),
  accountStore: () => Pick<ProviderAccountStore, 'getProfile' | 'listProfiles' | 'createProfile'> = getProviderAccountStore,
): void {
  if (signIns.length === 0) return;
  for (const { folder, home } of signIns) {
    // Listed all the same, so the copy shows the account; each check refuses it while the folder is not usable.
    if (!isLiveTestSharedSignInFolder(home)) {
      logger.warn('A Claude sign-in folder this live-test copy was started with is not a usable folder of this user\'s', { folder });
    }
  }
  setSharedClaudeAccountHomes(Object.fromEntries(
    signIns.map(({ folder, home }) => [`${LIVE_TEST_SHARED_SIGN_IN_ID_STEM}${folder}`, home]),
  ));
  const store = accountStore();
  const missing = signIns.filter(({ folder }) => !store.getProfile('claude', `${LIVE_TEST_SHARED_SIGN_IN_ID_STEM}${folder}`));
  const free = MAX_PROFILES_PER_PROVIDER - store.listProfiles('claude').length;
  if (missing.length > free) {
    logger.warn('No shared Claude sign-in was added to this live-test copy: the account pool has no room for all of them', {
      missing: missing.length,
      free: Math.max(free, 0),
    });
    return;
  }
  for (const { folder } of missing) {
    const profile = store.createProfile({ provider: 'claude', label: folder }, LIVE_TEST_SHARED_SIGN_IN_ID_STEM, folder);
    logger.info('Registered a shared Claude sign-in for this live-test copy', { profileId: profile.id });
  }
}
