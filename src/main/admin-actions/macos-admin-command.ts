import { TEST_MAC_ADMIN_USER, validateSpotlightPath, type AdminActionRequest } from './admin-action-allow-list';

/**
 * The exact commands each test Mac action runs as its administrator. They are built from constants and, for
 * Spotlight, one folder that `validateSpotlightPath` has already limited to letters, numbers and `._/-`.
 *
 * sudo is told to ask for its password with a fixed prompt on the terminal (`-S`), which Harness answers from the
 * secure runner; the password is never part of any command text.
 */

export const SUDO_PROMPT = 'AIOSUDOPROMPT:';
export const READBACK_MARKER = 'AIO-ADMIN-READBACK';

const SUDO = `/usr/bin/sudo -S -p ${SUDO_PROMPT}`;
const SOFTWARE_UPDATE_PLIST = '/Library/Preferences/com.apple.SoftwareUpdate';
/**
 * The Spotlight Privacy list. `mdutil` can only switch indexing for a whole volume, and a `.metadata_never_index`
 * marker file is ignored on the test Mac's macOS (checked there on 20 Nov 2026). Adding the folder to the
 * `Exclusions` list of the volume's own configuration and restarting `mds` is what System Settings > Spotlight >
 * Search Privacy writes, and is what cleared the indexer's load on that Mac.
 */
const SPOTLIGHT_PLIST = '/System/Volumes/Data/.Spotlight-V100/VolumeConfiguration.plist';
const PLIST_BUDDY = '/usr/libexec/PlistBuddy';

const SAFE_WORD = /^[A-Za-z0-9._/:=@+-]+$/;
const SAFE_QUOTED = /^[A-Za-z0-9._/: -]+$/;

/** One argument: a plain word, or text that has to stay together and is wrapped in double quotes. */
type Part = string | { quoted: string };

function word(part: Part): string {
  if (typeof part === 'string') {
    if (!SAFE_WORD.test(part)) throw new Error('Refused to build an administrator command from an unexpected value.');
    return part;
  }
  if (!SAFE_QUOTED.test(part.quoted)) throw new Error('Refused to build an administrator command from an unexpected value.');
  return `"${part.quoted}"`;
}

function command(...parts: Part[]): string {
  return parts.map(word).join(' ');
}

function sudo(...parts: Part[]): string {
  return `${SUDO} ${command(...parts)}`;
}

export interface MacosAdminCommand {
  /** What `su ctadmin -c` runs. Contains no single quote, so the caller can wrap it in one pair. */
  script: string;
  /** True when what the Mac printed back after the change shows the change is in place. */
  readbackConfirms(lines: readonly string[]): boolean;
}

function autoUpdates(on: boolean): MacosAdminCommand {
  const value = on ? 'true' : 'false';
  const keys = ['AutomaticallyInstallMacOSUpdates', 'AutomaticDownload'];
  const script = [
    ...keys.map(key => sudo('/usr/bin/defaults', 'write', SOFTWARE_UPDATE_PLIST, key, '-bool', value)),
    command('/bin/echo', READBACK_MARKER),
    ...keys.map(key => command('/usr/bin/defaults', 'read', SOFTWARE_UPDATE_PLIST, key)),
  ].join(' && ');
  const expected = on ? '1' : '0';
  return { script, readbackConfirms: lines => lines.length === keys.length && lines.every(line => line.trim() === expected) };
}

function spotlightExclude(folder: string): MacosAdminCommand {
  const path = validateSpotlightPath(folder);
  const printExclusions = sudo(PLIST_BUDDY, '-c', { quoted: 'Print :Exclusions' }, SPOTLIGHT_PLIST);
  const script = [
    // Add the folder only when the list does not already hold it; each entry prints on its own indented line.
    `${printExclusions} | ${command('/usr/bin/grep', '-qxF', { quoted: `    ${path}` })} || `
      + sudo(PLIST_BUDDY, '-c', { quoted: `Add :Exclusions: string ${path}` }, SPOTLIGHT_PLIST),
    sudo('/usr/bin/killall', 'mds'),
    command('/bin/echo', READBACK_MARKER),
    printExclusions,
  ].join(' ; ');
  return { script, readbackConfirms: lines => lines.some(line => line.trim() === path) };
}

/** The command for a test Mac action. Throws for any action that does not run on the test Mac. */
export function buildMacosAdminCommand(request: AdminActionRequest): MacosAdminCommand {
  switch (request.action) {
    case 'macos-auto-updates-off': return autoUpdates(false);
    case 'macos-auto-updates-on': return autoUpdates(true);
    case 'macos-spotlight-exclude-path':
      if (request.path === undefined) throw new Error('Give the folder Spotlight should skip.');
      return spotlightExclude(request.path);
    default:
      throw new Error(`${request.action} does not run on the test Mac.`);
  }
}

/** The command ssh hands to the test Mac's own shell: switch to the administrator for this one script. */
export function suCommand(script: string): string {
  if (script.includes('\'')) throw new Error('Refused to build an administrator command from an unexpected value.');
  return `/usr/bin/su ${TEST_MAC_ADMIN_USER} -c '${script}'`;
}
