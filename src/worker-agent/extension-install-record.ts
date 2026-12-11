import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type {
  WorkerNodeExtensionInstallRecord,
  WorkerNodeExtensionProfileRecord,
} from '../shared/types/worker-node.types';

/**
 * Read-only report of what Chrome's own profile files say about this worker's
 * unpacked Harness extension (enabled state, install location, granted API
 * permissions, re-approval marker), so a check does not need a person at
 * chrome://extensions.
 *
 * Bounds: only `Default` and `Profile N` folders of Chrome's user-data folder
 * are opened, only the one extension entry whose `path` is this worker's own
 * unpacked folder is read, and only the allow-listed fields below leave the
 * parser. Host patterns, profile names, accounts and every other extension
 * stay on the computer.
 */

const MAX_PROFILES = 20;
const MAX_PREFERENCES_BYTES = 32 * 1024 * 1024;
const CACHE_TTL_MS = 60_000;
const PROFILE_FOLDER = /^(Default|Profile \d{1,4})$/;
const PERMISSION_NAME = /^[A-Za-z][A-Za-z0-9.]{0,63}$/;
const MAX_PERMISSIONS = 64;
/** Chrome's `disable_reason::DISABLE_PERMISSIONS_INCREASE`: the re-approval banner. */
const DISABLE_PERMISSIONS_INCREASE = 2;

export interface ExtensionProfileFiles {
  /** Profile folder name, already checked against the allowed pattern. */
  profile: string;
  preferences: unknown;
  securePreferences: unknown;
}

type Platform = NodeJS.Platform;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Chrome writes Windows paths with either slash and the drive letter in either case. */
function comparablePath(value: string, platform: Platform): string {
  const slashed = platform === 'win32' ? value.replace(/\\/g, '/') : value;
  const trimmed = slashed.length > 1 ? slashed.replace(/\/+$/, '') : slashed;
  return platform === 'win32' || platform === 'darwin' ? trimmed.toLowerCase() : trimmed;
}

function locationName(value: unknown): WorkerNodeExtensionProfileRecord['location'] {
  if (value === 4) return 'unpacked';
  if (value === 8) return 'command_line';
  return 'other';
}

/** Newer Chrome stores an array of reasons; older Chrome stored one bitmask. */
function readDisableReasons(value: unknown): number[] | undefined {
  if (value === undefined) return [];
  if (Array.isArray(value)) {
    return value.every((v) => Number.isInteger(v) && v >= 0) ? [...new Set(value as number[])].slice(0, 32) : undefined;
  }
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 0x7fffffff) {
    const reasons: number[] = [];
    for (let bit = 1; bit <= 0x40000000; bit *= 2) if ((value & bit) !== 0) reasons.push(bit);
    return reasons;
  }
  return undefined;
}

function permissionNames(block: unknown): string[] {
  const api = isRecord(block) ? block['api'] : undefined;
  if (!Array.isArray(api)) return [];
  return api
    .filter((name): name is string => typeof name === 'string' && PERMISSION_NAME.test(name))
    .slice(0, MAX_PERMISSIONS);
}

function findEntry(
  file: unknown,
  wantedPath: string,
  platform: Platform,
): { id: string; entry: Record<string, unknown> } | undefined {
  const settings = isRecord(file) && isRecord(file['extensions']) ? file['extensions']['settings'] : undefined;
  if (!isRecord(settings)) return undefined;
  for (const [id, entry] of Object.entries(settings)) {
    if (!/^[a-p]{32}$/.test(id) || !isRecord(entry)) continue;
    const entryPath = entry['path'];
    if (typeof entryPath === 'string' && comparablePath(entryPath, platform) === wantedPath) return { id, entry };
  }
  return undefined;
}

function developerMode(...files: unknown[]): boolean | undefined {
  let seen: boolean | undefined;
  for (const file of files) {
    const ui = isRecord(file) && isRecord(file['extensions']) ? file['extensions']['ui'] : undefined;
    const flag = isRecord(ui) ? ui['developer_mode'] : undefined;
    if (typeof flag === 'boolean') seen = seen === true ? true : flag;
  }
  return seen;
}

/** Pure: allow-listed record for the extension at `extensionFolder`, from already-parsed profile files. */
export function parseExtensionInstallRecord(input: {
  extensionFolder: string;
  platform: Platform;
  profiles: ExtensionProfileFiles[];
  checkedAt: number;
}): WorkerNodeExtensionInstallRecord {
  const wantedPath = comparablePath(input.extensionFolder, input.platform);
  const profiles: WorkerNodeExtensionProfileRecord[] = [];
  let unrecognised = false;
  for (const files of input.profiles.slice(0, MAX_PROFILES)) {
    // Secure Preferences holds the extension list in current Chrome; Preferences is the fallback.
    const found = findEntry(files.securePreferences, wantedPath, input.platform)
      ?? findEntry(files.preferences, wantedPath, input.platform);
    if (!found) continue;
    const disableReasons = readDisableReasons(found.entry['disable_reasons']);
    if (disableReasons === undefined) {
      // Say so instead of dropping the profile: a missing profile would read as "not installed".
      unrecognised = true;
      continue;
    }
    const mode = developerMode(files.securePreferences, files.preferences);
    profiles.push({
      profile: files.profile,
      extensionId: found.id,
      location: locationName(found.entry['location']),
      enabled: disableReasons.length === 0 && found.entry['state'] !== 0,
      disableReasons,
      reapprovalRequired: disableReasons.includes(DISABLE_PERMISSIONS_INCREASE),
      ...(mode !== undefined ? { developerMode: mode } : {}),
      activePermissions: permissionNames(found.entry['active_permissions']),
      grantedPermissions: permissionNames(found.entry['granted_permissions']),
    });
  }
  return { checkedAt: input.checkedAt, ...(unrecognised ? { error: 'unrecognised_chrome_format' as const } : {}), profiles };
}

/** Chrome's user-data folder for this platform (stable channel). */
export function chromeUserDataDir(platform: Platform = process.platform, env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (platform === 'win32') {
    const base = env['LOCALAPPDATA'];
    return base ? path.win32.join(base, 'Google', 'Chrome', 'User Data') : undefined;
  }
  if (platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', 'Google', 'Chrome');
  if (platform === 'linux') return path.join(os.homedir(), '.config', 'google-chrome');
  return undefined;
}

async function readJson(file: string): Promise<unknown> {
  try {
    const stat = await fs.stat(file);
    if (!stat.isFile() || stat.size > MAX_PREFERENCES_BYTES) return undefined;
    return JSON.parse(await fs.readFile(file, 'utf8')) as unknown;
  } catch {
    return undefined;
  }
}

export interface ReadExtensionInstallRecordOptions {
  extensionFolder: string;
  platform?: Platform;
  userDataDir?: string;
  now?: () => number;
}

/** Reads Chrome's profile files (read-only) and returns the allow-listed record for the unpacked extension. */
export async function readExtensionInstallRecord(
  options: ReadExtensionInstallRecordOptions,
): Promise<WorkerNodeExtensionInstallRecord> {
  const platform = options.platform ?? process.platform;
  const checkedAt = (options.now ?? Date.now)();
  const userDataDir = options.userDataDir ?? chromeUserDataDir(platform);
  let folders: string[];
  try {
    if (!userDataDir) throw new Error('no user data folder');
    folders = (await fs.readdir(userDataDir, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory() && PROFILE_FOLDER.test(entry.name))
      .map((entry) => entry.name)
      .sort()
      .slice(0, MAX_PROFILES);
  } catch (error) {
    const missing = !userDataDir || (error as NodeJS.ErrnoException).code === 'ENOENT';
    return {
      checkedAt,
      error: missing ? 'chrome_user_data_not_found' : 'chrome_user_data_unreadable',
      profiles: [],
    };
  }
  const profiles: ExtensionProfileFiles[] = [];
  for (const profile of folders) {
    const dir = path.join(userDataDir!, profile);
    profiles.push({
      profile,
      preferences: await readJson(path.join(dir, 'Preferences')),
      securePreferences: await readJson(path.join(dir, 'Secure Preferences')),
    });
  }
  return parseExtensionInstallRecord({ extensionFolder: options.extensionFolder, platform, profiles, checkedAt });
}

let cache: { folder: string; at: number; record: WorkerNodeExtensionInstallRecord } | undefined;

/** Heartbeat-safe wrapper: re-reads Chrome's files at most once a minute. */
export async function getCachedExtensionInstallRecord(
  extensionFolder: string,
  now: () => number = Date.now,
): Promise<WorkerNodeExtensionInstallRecord> {
  if (cache && cache.folder === extensionFolder && now() - cache.at < CACHE_TTL_MS) return cache.record;
  const record = await readExtensionInstallRecord({ extensionFolder, now });
  cache = { folder: extensionFolder, at: now(), record };
  return record;
}

export function _resetExtensionInstallRecordCacheForTesting(): void {
  cache = undefined;
}
