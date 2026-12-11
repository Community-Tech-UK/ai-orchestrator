/**
 * The folders that belong to live-test question sessions.
 *
 * Every spawn path (first start, respawn, wake) reaches the adapter factory
 * with only a working directory, so the folder is what marks a session as a
 * question fixture. Same shape as `signal-fence-scoping.ts`, but a session is
 * only ever added here by the live-test handler, which makes the folder first.
 * In memory only: after a restart a restored session is an ordinary one.
 */

import { resolve } from 'node:path';
import { isHarnessLiveTest } from '../../app/live-test-context';

/** More than this at once is a leak, not a test. */
export const MAX_LIVE_TEST_QUESTION_SESSIONS = 8;

const folders = new Set<string>();
/** The claimed folders whose session is recorded as placed on a worker computer. The stand-in still runs here. */
const remoteStandInFolders = new Set<string>();

/**
 * Returns false when the limit is reached; the caller must not create the session. `remoteStandIn` marks a folder whose
 * session the live-test child-caller control places on a worker computer in the session record only: nothing runs there.
 */
export function claimLiveTestQuestionFolder(folder: string, options: { remoteStandIn?: boolean } = {}): boolean {
  const key = resolve(folder);
  if (!folders.has(key)) {
    if (folders.size >= MAX_LIVE_TEST_QUESTION_SESSIONS) return false;
    folders.add(key);
  }
  if (options.remoteStandIn) remoteStandInFolders.add(key);
  return true;
}

/** False outside a live-test app. Only a folder claimed with `remoteStandIn` may be given a worker placement. */
export function isLiveTestRemoteStandInFolder(folder: string | undefined): boolean {
  return isHarnessLiveTest() && folder !== undefined && remoteStandInFolders.has(resolve(folder));
}

/** False outside a live-test app, whatever was claimed. */
export function isLiveTestQuestionFolder(folder: string | undefined): boolean {
  return isHarnessLiveTest() && folder !== undefined && folders.has(resolve(folder));
}

export function releaseLiveTestQuestionFolder(folder: string): void {
  folders.delete(resolve(folder));
  remoteStandInFolders.delete(resolve(folder));
}

export function _resetLiveTestQuestionFoldersForTesting(): void {
  folders.clear();
  remoteStandInFolders.clear();
}
