import { TEST_MAC_ADMIN, TEST_MAC_USER, validateSpotlightPath, type AdminActionRequest } from './admin-action-allow-list';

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

/** For a step after `sudo -v`: uses the login sudo already holds, and fails rather than asking again. */
function sudoHeld(...parts: Part[]): string {
  return `/usr/bin/sudo -n ${command(...parts)}`;
}

/** Printed by the restart script just before it reads the FileVault login; the session answers it. */
export const FILEVAULT_LOGIN_PROMPT = 'AIOPLISTREADY:';

/** Longest result text a read-only action hands back to the agent. */
export const MAX_OUTPUT_CHARS = 30_000;

export interface MacosAdminCommand {
  /** What `su ctadmin -c` runs. Contains no single quote, so the caller can wrap it in one pair. */
  script: string;
  /** True when what the Mac printed back after the change shows the change is in place. */
  readbackConfirms(lines: readonly string[]): boolean;
  /** A plain reason the script stopped on purpose without changing anything, or null. Checked before the read-back. */
  refusal?(lines: readonly string[]): string | null;
  /** For a read-only action: the text to hand back, already size-limited. */
  output?(lines: readonly string[]): string;
  /** Longer than the default minute, for a script that legitimately takes longer. */
  timeoutMs?: number;
  /** The script ends by restarting the Mac, so ssh dropping after the read-back is success, not failure. */
  restartsMac?: boolean;
  /** The script reads a FileVault login, typed as one line, once it prints `FILEVAULT_LOGIN_PROMPT`. */
  needsFileVaultLogin?: boolean;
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

const FDESETUP = '/usr/bin/fdesetup';
const NOT_SUPPORTED = 'AIO-REFUSED-NOT-SUPPORTED';
const NOT_FILEVAULT_USER = 'AIO-REFUSED-NOT-FILEVAULT-USER';
const RESTART_REQUESTED = 'AIO-RESTART-REQUESTED';
const RESTART_REFUSED = 'AIO-RESTART-REFUSED';
const REFUSAL_TEXT: Record<string, string> = {
  [NOT_SUPPORTED]: 'The test Mac says it cannot do an authenticated restart (fdesetup supportsauthrestart is not true), so it was not restarted.',
  [NOT_FILEVAULT_USER]: `${TEST_MAC_USER.user} is not on the test Mac's list of FileVault users (fdesetup list), so it was not restarted.`,
  [RESTART_REFUSED]: 'The test Mac refused the authenticated restart (sudo or fdesetup turned it down), so it was not restarted. Run macos-restart-log to see why.',
};

/** Prints the read-back marker and one fixed word, then stops the script cleanly without changing anything. */
function stopWith(word: string): string {
  return `{ ${command('/bin/echo', READBACK_MARKER)} ; ${command('/bin/echo', word)} ; exit 0 ; }`;
}

/**
 * Both checks come first and each stops the script before anything restarts. Only then does sudo's login get
 * refreshed and the terminal stop echoing. The session types the plist (user name and password) as one line; the
 * shell reads that whole line and its built-in `printf` pipes it to `fdesetup`, so it is in no command line,
 * environment variable or file. Typing straight to `fdesetup` would race sudo, which runs it on a terminal of its own.
 */
function authrestart(): MacosAdminCommand {
  const script = [
    `${sudo(FDESETUP, 'supportsauthrestart')} | ${command('/usr/bin/grep', '-qx', 'true')} || ${stopWith(NOT_SUPPORTED)}`,
    `${sudo(FDESETUP, 'list')} | /usr/bin/grep -q "^${TEST_MAC_USER.user}," || ${stopWith(NOT_FILEVAULT_USER)}`,
    sudo('-v'),
    command('/bin/stty', '-echo'),
    command('/bin/echo', FILEVAULT_LOGIN_PROMPT),
    'read -r LOGIN',
    `if printf "%s" "$LOGIN" | ${sudoHeld(FDESETUP, 'authrestart', '-inputplist')} ; then ${command('/bin/echo', READBACK_MARKER)} ; ${command('/bin/echo', RESTART_REQUESTED)} ; `
      + `else ${command('/bin/echo', READBACK_MARKER)} ; ${command('/bin/echo', RESTART_REFUSED)} ; fi`,
  ].join(' ; ');
  return {
    script,
    readbackConfirms: lines => lines.some(line => line.trim() === RESTART_REQUESTED),
    refusal: (lines) => {
      for (const line of lines) {
        const text = REFUSAL_TEXT[line.trim()];
        if (text) return text;
      }
      return null;
    },
    timeoutMs: 90_000,
    restartsMac: true,
    needsFileVaultLogin: true,
  };
}

/** Seconds of log read on each side of the last start. Searching whole days takes longer than the time limit. */
const LOG_MARGIN_SECONDS = 900;
const LOG_END = 'AIO-RESTART-LOG-END';
/** Lines kept from the log, and the longest each may be, so the script cannot flood the connection. */
const LOG_MAX_LINES = 250;
const LOG_MAX_LINE_CHARS = 300;
/**
 * What explains whether `fdesetup authrestart` ran and was accepted and why a restart stopped at the FileVault
 * unlock screen. Fixed text; its double quotes are escaped for the shell that runs the script.
 */
const LOG_PREDICATE = [
  'process == \\"fdesetup\\"',
  'process == \\"shutdown\\"',
  'process == \\"reboot\\"',
  'subsystem CONTAINS[c] \\"filevault\\"',
  'eventMessage CONTAINS[c] \\"authrestart\\"',
  'eventMessage CONTAINS[c] \\"filevault\\"',
  'eventMessage CONTAINS[c] \\"shutdown cause\\"',
  'eventMessage CONTAINS[c] \\"previous shutdown\\"',
  '(process == \\"loginwindow\\" AND (eventMessage CONTAINS[c] \\"restart\\" OR eventMessage CONTAINS[c] \\"reboot\\" OR eventMessage CONTAINS[c] \\"unlock\\"))',
].join(' OR ');

/** Read-only: recent boot times, then the restart-related log lines around the last start, size-limited. */
function restartLog(): MacosAdminCommand {
  const time = (offset: string): string => `"$(/bin/date -r $((BOOT${offset})) "+%Y-%m-%d %H:%M:%S")"`;
  const script = [
    sudo('-v'),
    command('/bin/echo', READBACK_MARKER),
    command('/bin/echo', { quoted: 'Boot times' }),
    command('/usr/sbin/sysctl', 'kern.boottime'),
    `${command('/usr/bin/last', 'reboot')} | ${command('/usr/bin/head', '-n', '10')}`,
    `${command('/usr/bin/last', 'shutdown')} | ${command('/usr/bin/head', '-n', '10')}`,
    command('/bin/echo', { quoted: 'Restart and FileVault log lines around the last start' }),
    'BOOT=$(/usr/sbin/sysctl -n kern.boottime | /usr/bin/cut -d " " -f 4 | /usr/bin/tr -d ,)',
    `${sudoHeld('/usr/bin/log', 'show', '--style', 'compact')} --start ${time(`-${LOG_MARGIN_SECONDS}`)} --end ${time(`+${LOG_MARGIN_SECONDS}`)} --predicate "${LOG_PREDICATE}" | `
      + `${command('/usr/bin/cut', '-c', `1-${LOG_MAX_LINE_CHARS}`)} | ${command('/usr/bin/tail', '-n', String(LOG_MAX_LINES))}`,
    command('/bin/echo', LOG_END),
  ].join(' ; ');
  const text = (lines: readonly string[]): string => {
    const body = lines.filter(line => !line.includes(SUDO_PROMPT) && line.trim() !== LOG_END).join('\n');
    return body.length > MAX_OUTPUT_CHARS ? `[earlier lines cut]\n${body.slice(-MAX_OUTPUT_CHARS)}` : body;
  };
  return {
    script,
    readbackConfirms: lines => lines.some(line => line.trim() === LOG_END),
    output: text,
    timeoutMs: 180_000,
  };
}

/** The command for a test Mac action. Throws for any action that does not run on the test Mac. */
export function buildMacosAdminCommand(request: AdminActionRequest): MacosAdminCommand {
  switch (request.action) {
    case 'macos-auto-updates-off': return autoUpdates(false);
    case 'macos-auto-updates-on': return autoUpdates(true);
    case 'macos-spotlight-exclude-path':
      if (request.path === undefined) throw new Error('Give the folder Spotlight should skip.');
      return spotlightExclude(request.path);
    case 'macos-restart-log': return restartLog();
    case 'macos-authrestart': return authrestart();
    default:
      throw new Error(`${request.action} does not run on the test Mac.`);
  }
}

/** The command ssh hands to the test Mac's own shell: switch to the administrator for this one script. */
export function suCommand(script: string): string {
  if (script.includes('\'')) throw new Error('Refused to build an administrator command from an unexpected value.');
  return `/usr/bin/su ${TEST_MAC_ADMIN.user} -c '${script}'`;
}
