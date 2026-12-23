import type { MobileRecentDirDto } from '../../core/models';

/** Folders made for one job: Plan Queue and loop checkouts, transfers between computers, scratch copies. */
const TEMPORARY_FOLDER = /[\\/](?:\.orchestrator|\.worktrees|_scratch)(?:[\\/]|$)/;
/** The whole disk, or the system's own temporary folders. */
const SYSTEM_FOLDER = /^(?:\/|(?:\/private)?\/tmp(?:\/.*)?|(?:\/private)?\/var\/folders\/.*)$/;
const WINDOWS_PATH = /^[a-z]:[\\/]/i;

/**
 * The saved folders worth offering for a new session. The computer saves the folder of every session
 * it has run, including ones on other computers, where a session from the phone cannot start.
 * A pinned folder on this computer always stays.
 */
export function sessionFolders(saved: readonly MobileRecentDirDto[]): MobileRecentDirDto[] {
  // Older computers don't say which folders are elsewhere, but the other kind of path gives them away.
  const windows = saved.filter(({ path }) => WINDOWS_PATH.test(path)).length > saved.length / 2;
  return saved.filter(({ path, isPinned, onOtherComputer }) => {
    if (onOtherComputer ?? WINDOWS_PATH.test(path) !== windows) return false;
    return isPinned || !(TEMPORARY_FOLDER.test(path) || SYSTEM_FOLDER.test(path));
  });
}
