/**
 * This computer's own folder for a live-test Codex profile, for the `codex_test_profile` fixture service.
 *
 * The home resolver follows links before it returns a path, so it cannot be used to decide what may be deleted: a
 * link put at the profile's place would be reported as the folder it points to. This looks at the unresolved path
 * instead and only ever answers with a plain folder directly under the Codex profiles root.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  LEGACY_ACCOUNT_PROFILE_ID,
  PROVIDER_ACCOUNT_PROFILE_ID_PATTERN,
} from '../../../shared/types/provider-account.types';
import { getAccountProfilesRoot } from '../../cli/adapters/account-pool/provider-account-home-resolver';

/**
 * The folder for `profileId` when it exists as a plain folder (not a link, not a file), else null. Nothing is created.
 * The legacy profile has no folder of its own (it is the user's real sign-in) and always answers null. Throws when the
 * folder cannot be looked at.
 */
export function existingCodexTestProfileHome(
  profileId: string,
  profilesRoot: string = getAccountProfilesRoot('codex'),
): string | null {
  if (!PROVIDER_ACCOUNT_PROFILE_ID_PATTERN.test(profileId) || profileId === LEGACY_ACCOUNT_PROFILE_ID) return null;
  const home = path.join(profilesRoot, profileId);
  try {
    return fs.lstatSync(home).isDirectory() ? home : null;
  } catch (error) {
    // Only "nothing there" means there is no folder. Anything else leaves that unknown, and a caller about to delete
    // the folder and forget it must not take unknown for gone.
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return null;
    throw error;
  }
}

/**
 * Whether the profile's own folder holds a sign-in file (`auth.json`, a plain file, never read). False when there is
 * no folder or no file. Throws when either cannot be looked at, so a read-back reports "unknown" rather than "signed out".
 */
export function codexTestProfileHasSignIn(
  profileId: string,
  profilesRoot: string = getAccountProfilesRoot('codex'),
): boolean {
  const home = existingCodexTestProfileHome(profileId, profilesRoot);
  if (home === null) return false;
  try {
    return fs.lstatSync(path.join(home, 'auth.json')).isFile();
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return false;
    throw error;
  }
}
