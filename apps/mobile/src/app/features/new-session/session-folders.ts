import type { MobileRecentDirDto } from '../../core/models';

/** Folders made for one job: Plan Queue and loop checkouts, transfers between computers, scratch copies. */
const TEMPORARY_FOLDER = /[\\/](?:\.orchestrator|\.worktrees|_scratch)(?:[\\/]|$)/;
/** The whole disk, or the system's own temporary folders. */
const SYSTEM_FOLDER = /^(?:\/|(?:\/private)?\/tmp(?:\/.*)?|(?:\/private)?\/var\/folders\/.*)$/;
const WINDOWS_PATH = /^(?:[a-z]:[\\/]|\\\\)/i;

/** A saved local copy wins when two computers use the same path. */
export function isOtherComputerFolder(path: string, saved: readonly MobileRecentDirDto[]): boolean {
  if (!path || !saved.length) return false;
  const matches = saved.filter(entry => entry.path === path);
  if (matches.some(entry => entry.onOtherComputer === false)) return false;
  if (matches.some(entry => entry.onOtherComputer)) return true;
  const local = saved.find(entry => entry.onOtherComputer === false);
  if (local) return WINDOWS_PATH.test(local.path) !== WINDOWS_PATH.test(path);
  return saved.every(entry => entry.onOtherComputer === undefined)
    && WINDOWS_PATH.test(path) !== windowsHost(saved);
}

function windowsHost(saved: readonly MobileRecentDirDto[]): boolean {
  return saved.filter(({ path }) => WINDOWS_PATH.test(path)).length > saved.length / 2;
}

/**
 * The saved folders worth offering for a new session. The computer saves the folder of every session
 * it has run, including ones on other computers, where a session from the phone cannot start.
 * A pinned folder on this computer always stays.
 */
export function sessionFolders(saved: readonly MobileRecentDirDto[]): MobileRecentDirDto[] {
  // Older computers don't say which folders are elsewhere, but the other kind of path gives them away.
  const windows = windowsHost(saved);
  return saved.filter(({ path, isPinned, onOtherComputer }) => {
    if (onOtherComputer ?? WINDOWS_PATH.test(path) !== windows) return false;
    return isPinned || !(TEMPORARY_FOLDER.test(path) || SYSTEM_FOLDER.test(path));
  });
}
