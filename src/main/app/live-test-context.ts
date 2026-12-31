import { createHash } from 'node:crypto';
import { constants, accessSync, lstatSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep, win32 } from 'node:path';
import { LIVE_TEST_SHARED_SIGN_IN_FOLDER_PATTERN } from '../providers/account-pool/live-test-shared-sign-in-ids';
import { providerToolName } from '../../shared/display-names';

export interface HarnessLiveTestContext {
  schemaVersion: 1;
  mode: 'dev' | 'packaged';
  tree: string;
  dataPath: string;
  executablePath: string;
  port: number;
  root: string;
  /** The exact Codex version this copy was prepared with (`dev-app.js start --codex-pin`); absent without a pin. */
  codexPin?: string;
  /** SHA-256 of the launcher issued to this copy for that pin; present exactly when `codexPin` is. */
  codexPinLauncher?: string;
}

let context: HarnessLiveTestContext | null = null;

/** Which provider keys a live-test copy acts as if it holds; see `liveTestFakeKeys`. */
export interface LiveTestFakeKeys { anthropic: boolean; openai: boolean }
const NO_FAKE_KEYS: LiveTestFakeKeys = { anthropic: false, openai: false };
let fakeKeys = NO_FAKE_KEYS;

/** A Claude sign-in folder of this computer's own Harness that a live-test copy was started with. */
export interface LiveTestSharedSignIn { folder: string; home: string }
export const MAX_LIVE_TEST_SHARED_SIGN_INS = 2;
let sharedSignIns: readonly LiveTestSharedSignIn[] = [];

function contains(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel));
}

/**
 * Where an owned profile may live: /tmp/aio-lt-* on Unix, and on a native Windows copy (scripts/remote-checks/windows-copy.js)
 * <user profile>\.aio-devapps\data\aio-lt-*. scripts/remote-checks/live-test-copy.js applies the same rule when it makes the profile.
 */
export function isOwnedProfilePath(dataPath: string, platform: NodeJS.Platform = process.platform, home: string = homedir()): boolean {
  if (platform === 'win32') {
    const prefix = win32.join(home, '.aio-devapps', 'data', 'aio-lt-').toLowerCase();
    return win32.isAbsolute(dataPath) && win32.normalize(dataPath).toLowerCase().startsWith(prefix);
  }
  return dataPath.startsWith(`${realpathSync('/tmp')}/aio-lt-`);
}

function canonical(file: string): string {
  const resolved = resolve(file);
  const real = realpathSync(file);
  if (process.platform === 'win32') {
    // Windows paths are case-insensitive, and /tmp does not exist there.
    if (real.toLowerCase() !== resolved.toLowerCase()) throw new Error('Live-test paths must be canonical, without symlinked children');
    return real;
  }
  // /tmp itself is an OS alias on macOS, but no test-owned child may be a link.
  const normalized = resolved.replace(/^\/tmp(?=\/|$)/, realpathSync('/tmp'));
  if (real !== normalized) throw new Error('Live-test paths must be canonical, without symlinked children');
  return real;
}

function normalPath(file: string): string {
  try { return realpathSync(file); } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return join(normalPath(dirname(file)), file.slice(dirname(file).length + 1));
  }
}

/** Called before application imports. A flag alone never turns production into a test target. */
export function initializeHarnessLiveTest(options: {
  appDataPath: string; isPackaged: boolean; env: Record<string, string | undefined>; execPath: string; platform?: NodeJS.Platform;
}): HarnessLiveTestContext | null {
  context = null;
  fakeKeys = NO_FAKE_KEYS;
  sharedSignIns = [];
  const { env } = options;
  const profile = env['AIO_LIVETEST_USER_DATA_PATH'];
  const ownerFile = env['AIO_LIVETEST_OWNER_FILE'];
  const signInNames = env['AIO_LIVETEST_CLAUDE_SIGN_INS'];
  if (!env['AIO_LIVETEST'] && !profile && !ownerFile && env['AIO_LIVETEST_FAKE_KEYS'] === undefined && signInNames === undefined) return null;
  if (env['AIO_LIVETEST'] !== '1' || !profile || !ownerFile || env['AIO_STARTUP_SMOKE'] === '1') {
    throw new Error('Live-test mode requires its explicit profile and ownership receipt, without startup smoke');
  }
  if (!isAbsolute(profile) || !isAbsolute(ownerFile)) throw new Error('Live-test paths must be absolute');
  const dataPath = canonical(profile);
  if (!isOwnedProfilePath(dataPath)) {
    throw new Error(process.platform === 'win32'
      ? 'Live-test profile must be under .aio-devapps\\data\\aio-lt-' : 'Live-test profile must be under /tmp/aio-lt-');
  }
  for (const normal of ['harness', 'harness-dev'].map(name => normalPath(join(options.appDataPath, name)))) {
    if (contains(normal, dataPath) || contains(dataPath, normal)) throw new Error('Live-test profile must not overlap normal app data');
  }
  const receipt = canonical(ownerFile);
  const root = dirname(receipt);
  for (const file of [root, receipt, dataPath]) {
    const stat = lstatSync(file);
    // Windows has no permission bits: its folders under the user's profile are private to that user by inheritance.
    if ((process.platform !== 'win32' && (stat.mode & 0o077) !== 0) || (process.getuid && stat.uid !== process.getuid())) {
      throw new Error('Live-test ownership and profile must be private to the current user');
    }
  }
  const raw = JSON.parse(readFileSync(receipt, 'utf8')) as Partial<HarnessLiveTestContext>;
  const mode = options.isPackaged ? 'packaged' : 'dev';
  if (raw.schemaVersion !== 1 || raw.mode !== mode) throw new Error('Live-test package mode does not match its owner');
  if (raw.dataPath !== dataPath || typeof raw.tree !== 'string' || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(raw.tree)
    || !Number.isInteger(raw.port) || raw.port! < 1024 || raw.port! > 65535) {
    throw new Error('Invalid live-test profile or snapshot ownership');
  }
  const executablePath = realpathSync(options.execPath);
  if (raw.executablePath !== executablePath) throw new Error('Live-test executable does not match its owner');
  if (options.isPackaged && !contains(root, executablePath)) throw new Error('Packaged live-test executable must be in its owned copy');
  const marker = JSON.parse(readFileSync(canonical(join(dataPath, '.aio-livetest-profile.json')), 'utf8')) as Partial<HarnessLiveTestContext>;
  if (marker.schemaVersion !== 1 || marker.mode !== mode || marker.dataPath !== dataPath) {
    throw new Error('Live-test profile has no matching ownership marker');
  }
  const { codexPin, codexPinLauncher } = raw;
  const pinned = codexPin !== undefined || codexPinLauncher !== undefined;
  if (pinned && (mode !== 'dev' || typeof codexPin !== 'string' || !/^\d+\.\d+\.\d+$/.test(codexPin)
    || typeof codexPinLauncher !== 'string' || !/^[a-f0-9]{64}$/.test(codexPinLauncher))) {
    throw new Error('Invalid live-test Codex pin');
  }
  const keys = parseFakeKeys(env['AIO_LIVETEST_FAKE_KEYS'], mode);
  const signIns = parseSharedSignIns(signInNames, mode, options.platform ?? process.platform, options.appDataPath);
  context = { schemaVersion: 1, mode, tree: raw.tree, dataPath, executablePath, port: raw.port!, root, ...(pinned ? { codexPin, codexPinLauncher } : {}) };
  fakeKeys = keys;
  sharedSignIns = signIns;
  return context;
}

/**
 * `AIO_LIVETEST_FAKE_KEYS`: unset, or `anthropic`, `openai` or both comma-separated, in a development copy only (dev-app.js
 * refuses `--fake-key` with `--packaged`). Anything else, or the variable at all in a packaged copy, stops the launch.
 */
function parseFakeKeys(value: string | undefined, mode: HarnessLiveTestContext['mode']): LiveTestFakeKeys {
  if (value === undefined) return NO_FAKE_KEYS;
  if (mode !== 'dev') throw new Error('AIO_LIVETEST_FAKE_KEYS is for development live-test copies only');
  const names = value.split(',');
  if (!names.every(name => name === 'anthropic' || name === 'openai')) {
    throw new Error('AIO_LIVETEST_FAKE_KEYS takes anthropic and/or openai, comma-separated');
  }
  return { anthropic: names.includes('anthropic'), openai: names.includes('openai') };
}

/**
 * The provider keys a live-test copy started with `dev-app.js start --fake-key` acts as if it holds, so the paid rung of the
 * helper ladder exists for a check that must see it blocked at a limit. Names only: no key value exists anywhere, so nothing
 * can send one. None in every other app.
 */
export function liveTestFakeKeys(): LiveTestFakeKeys { return context ? fakeKeys : NO_FAKE_KEYS; }

/**
 * `AIO_LIVETEST_CLAUDE_SIGN_INS` (`dev-app.js start --claude-sign-in`): one or two folder names, comma-separated, in a
 * development copy on a Mac only. Each names a sign-in folder of the Harness installed on this computer; the path is
 * derived here, so nothing can point the copy anywhere else. The folder is never made, copied or linked.
 *
 * Whether the folder is there is not decided here. The launcher refused a wrong name before it built anything, and the
 * folder is checked again (`isLiveTestSharedSignInFolder`, through the account home resolver and the credentials reader)
 * when a Claude process starts, before each new turn is written to a running one and before each read of its files or
 * stored login; a turn already running is left to finish. So a folder gone during the build leaves that account listed
 * but refused rather than failing the copy.
 */
function parseSharedSignIns(
  value: string | undefined, mode: HarnessLiveTestContext['mode'], platform: NodeJS.Platform, appDataPath: string,
): LiveTestSharedSignIn[] {
  if (value === undefined) return [];
  if (mode !== 'dev' || platform !== 'darwin') throw new Error('AIO_LIVETEST_CLAUDE_SIGN_INS is for development live-test copies on a Mac only');
  const folders = value.split(',');
  if (folders.length > MAX_LIVE_TEST_SHARED_SIGN_INS || new Set(folders).size !== folders.length
    || !folders.every(folder => LIVE_TEST_SHARED_SIGN_IN_FOLDER_PATTERN.test(folder))) {
    throw new Error(`AIO_LIVETEST_CLAUDE_SIGN_INS takes up to ${MAX_LIVE_TEST_SHARED_SIGN_INS} different sign-in folder names, comma-separated`);
  }
  const profiles = join(realpathSync(appDataPath), 'harness', 'claude-cli-profiles');
  // The exact string Harness itself uses for each folder, which the macOS Keychain item is named after.
  return folders.map(folder => ({ folder, home: join(profiles, folder) }));
}

/**
 * Whether a borrowed sign-in folder may be used: a folder (not a link) of this user's, reached through no link from appData,
 * so its real path is the path itself. Checked each time the folder is used, as it belongs to another Harness and may have
 * changed at any time. Never throws, so no path reaches an error message.
 */
export function isLiveTestSharedSignInFolder(home: string): boolean {
  try {
    const stat = lstatSync(home);
    if (!stat.isDirectory() || (process.getuid && stat.uid !== process.getuid())) return false;
    return realpathSync(home) === home;
  } catch {
    return false;
  }
}

/** The sign-in folders this live-test copy was started with; none in every other app. */
export function liveTestSharedSignIns(): readonly LiveTestSharedSignIn[] { return context ? sharedSignIns : []; }

export function isHarnessLiveTest(): boolean { return context !== null; }

/** The verified, owner-checked profile folder of a live-test copy; null in every other app. */
export function harnessLiveTestDataPath(): string | null { return context?.dataPath ?? null; }

/** Folder inside the owned profile that holds test-only stand-ins. The runner empties it on every start. */
export const LIVE_TEST_OVERRIDES_DIR = 'live-test-overrides';
const CLAUDE_STAND_IN_FILE = 'claude';
const BW_STAND_IN_FILE = 'bw';
const ANTIGRAVITY_STAND_IN_FILE = 'agy';
const CURSOR_STAND_IN_FILE = 'cursor-agent';
const OPENCODE_FIXTURE_FILE = join('opencode-fixture', 'opencode');
const CODEX_PIN_FILE = join('codex-pin', 'codex');

/**
 * The stand-in Claude CLI a live test placed in its own profile, or null when there is none or this
 * is not an owned live-test run. A stand-in that is present but not safe throws: running the real
 * CLI instead would spend the user's real allowance, so there is no quiet fallback.
 */
export function resolveLiveTestClaudeStandIn(): string | null {
  return resolveStandIn(CLAUDE_STAND_IN_FILE, 'Claude');
}

/**
 * The stand-in Bitwarden CLI (scripts/remote-checks/bw-stand-in.js) a live test placed in its own profile, or null when
 * there is none or this is not an owned live-test run. One that is present but not safe throws: the real `bw` would
 * open a real vault, so there is no quiet fallback.
 */
export function resolveLiveTestBwStandIn(): string | null {
  return resolveStandIn(BW_STAND_IN_FILE, 'Bitwarden');
}

/**
 * The stand-in Antigravity CLI (scripts/remote-checks/antigravity-overflow-stand-in.js) a live test placed in its own
 * profile, or null when there is none or this is not an owned live-test run. One that is present but not safe throws: the
 * real `agy` would spend a real Antigravity allowance and could not be made to overflow, so there is no quiet fallback.
 */
export function resolveLiveTestAntigravityStandIn(): string | null {
  return resolveStandIn(ANTIGRAVITY_STAND_IN_FILE, providerToolName('antigravity'));
}

/**
 * The stand-in Cursor CLI (scripts/remote-checks/cursor-overflow-stand-in.js) a live test placed in its own profile, or null
 * when there is none or this is not an owned live-test run. One that is present but not safe throws: the real `cursor-agent`
 * would spend a real Cursor allowance and could not be made to overflow, so there is no quiet fallback.
 */
export function resolveLiveTestCursorStandIn(): string | null {
  return resolveStandIn(CURSOR_STAND_IN_FILE, providerToolName('cursor'));
}

/**
 * The pinned OpenCode 2 launcher (scripts/remote-checks/opencode-fixture.js) a live test placed in its own profile, or null
 * when there is none or this is not an owned live-test run. Present but unsafe throws: picking another OpenCode instead would
 * run someone's real app or profile, so there is no quiet fallback.
 */
export function resolveLiveTestOpenCodeFixture(): string | null {
  return resolveStandIn(OPENCODE_FIXTURE_FILE, providerToolName('opencode'));
}

/** Whether this is a live-test copy whose ownership record names a Codex pin, whether or not its launcher is still there. */
export function isLiveTestCodexPinned(): boolean { return context?.codexPin !== undefined; }

/** What detection reports in a pinned copy: a Codex that answers as any other version is not installed for it. */
export function holdToLiveTestCodexPin<T extends { installed: boolean; version?: string; error?: string }>(found: T): T {
  const pin = context?.codexPin;
  if (!pin || !found.installed || found.version === pin) return found;
  return { ...found, installed: false, error: `This live-test copy is pinned to ${providerToolName('codex')} ${pin}, but its command answered as ${found.version ?? 'no version'}` };
}

/**
 * The pinned Codex launcher (scripts/remote-checks/codex-pin.js, from `dev-app.js start --codex-pin`) in the profile of a
 * copy whose ownership record names a pin; null for every other app, and for a copy without one. A pinned copy whose
 * launcher is gone, unsafe or not the one issued to it throws: running any other Codex would test a version nobody chose.
 * `codex-pin.js held` calls this too, so a join accepts exactly what the running copy does.
 */
export function resolveLiveTestCodexPin(): string | null {
  if (!context?.codexPin) return null;
  const label = providerToolName('codex');
  const launcher = resolveStandIn(CODEX_PIN_FILE, label);
  if (!launcher) throw new Error(`This live-test copy is pinned to ${label} ${context.codexPin}, but its pinned launcher is gone`);
  if (createHash('sha256').update(readFileSync(launcher)).digest('hex') !== context.codexPinLauncher) {
    throw new Error(`This live-test copy is pinned to ${label} ${context.codexPin}, but its launcher is not the one issued to it`);
  }
  return launcher;
}

/**
 * What every Codex launch runs: the pinned launcher in a pinned live-test copy, else `codex` from the command folders.
 * Only Codex launches ask, so a pin, even a broken one, never changes how any other command is found.
 */
export function codexCommand(): string { return resolveLiveTestCodexPin() ?? 'codex'; }

function resolveStandIn(fileName: string, label: string): string | null {
  if (!context) return null;
  const overridesDir = join(context.dataPath, LIVE_TEST_OVERRIDES_DIR);
  const file = join(overridesDir, fileName);
  if (!lstatOrNull(file)) return null;
  // The profile must still be the one this process was started for.
  const marker = JSON.parse(readFileSync(join(context.dataPath, '.aio-livetest-profile.json'), 'utf8')) as Partial<HarnessLiveTestContext>;
  if (marker.schemaVersion !== 1 || marker.mode !== context.mode || marker.dataPath !== context.dataPath) {
    throw new Error(`Live-test profile no longer matches its ownership marker; refusing its ${label} stand-in`);
  }
  const stat = lstatSync(file);
  // One name only: a hard link is the same file as one outside the profile, which no path check can see.
  if (!stat.isFile() || stat.nlink !== 1 || (process.getuid && stat.uid !== process.getuid()) || (stat.mode & 0o022) !== 0) {
    throw new Error(`Live-test ${label} stand-in must be a plain file with no other name, owned by this user and not writable by others`);
  }
  accessSync(file, constants.X_OK);
  // At exactly its own place, the profile (already canonical) being followed by real folders only: a linked folder on the
  // way is refused wherever it points, even to a sibling inside the overrides folder, as codex-pin.js refuses one when it
  // places the launcher. A check that the file merely lands inside the overrides folder would let such a link through.
  const real = realpathSync(file);
  if (real !== file) throw new Error(`Live-test ${label} stand-in must live inside its profile's ${LIVE_TEST_OVERRIDES_DIR} folder, with no linked folder on the way`);
  return real;
}

/**
 * A folder a live test made inside its own profile's overrides folder (for example the test-owned CLI installs), or null when
 * there is none or this is not an owned live-test run. Present but unsafe throws: the caller would otherwise fall back to the
 * computer's own install, which is the thing the folder exists to keep out of reach.
 */
export function resolveLiveTestOverrideFolder(relativePath: string, label: string): string | null {
  if (!context) return null;
  const overridesDir = join(context.dataPath, LIVE_TEST_OVERRIDES_DIR);
  const folder = join(overridesDir, relativePath);
  if (!lstatOrNull(folder)) return null;
  const marker = JSON.parse(readFileSync(join(context.dataPath, '.aio-livetest-profile.json'), 'utf8')) as Partial<HarnessLiveTestContext>;
  if (marker.schemaVersion !== 1 || marker.mode !== context.mode || marker.dataPath !== context.dataPath) {
    throw new Error(`Live-test profile no longer matches its ownership marker; refusing its ${label} folder`);
  }
  const stat = lstatSync(folder);
  if (!stat.isDirectory() || (process.getuid && stat.uid !== process.getuid()) || (stat.mode & 0o022) !== 0) {
    throw new Error(`Live-test ${label} folder must be a plain folder owned by this user and not writable by others`);
  }
  const real = realpathSync(folder);
  // Against the expected path under the owned profile, never the overrides folder's own real path: a linked overrides folder
  // (or a linked folder inside it) would otherwise make its external target the allowed root.
  if (!contains(overridesDir, real) || real === overridesDir) {
    throw new Error(`Live-test ${label} folder must live inside its profile's ${LIVE_TEST_OVERRIDES_DIR} folder`);
  }
  return real;
}

function lstatOrNull(file: string): ReturnType<typeof lstatSync> | null {
  try { return lstatSync(file); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/** Safe metadata only, emitted by the real main process, never supplied by a CDP client. */
export function writeHarnessLiveTestReceipt(runtime: { pid: number; isPackaged: boolean; version: string; ready: boolean }): void {
  if (!context) return;
  const file = join(context.root, 'runtime.json');
  writeFileSync(`${file}.tmp`, `${JSON.stringify({ ...context, ...runtime, application: 'Harness', observedAt: new Date().toISOString() })}\n`, { mode: 0o600 });
  renameSync(`${file}.tmp`, file);
}
