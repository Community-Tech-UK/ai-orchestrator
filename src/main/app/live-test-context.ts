import { constants, accessSync, lstatSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep, win32 } from 'node:path';
import { providerToolName } from '../../shared/display-names';

export interface HarnessLiveTestContext {
  schemaVersion: 1;
  mode: 'dev' | 'packaged';
  tree: string;
  dataPath: string;
  executablePath: string;
  port: number;
  root: string;
}

let context: HarnessLiveTestContext | null = null;

/** Which provider keys a live-test copy acts as if it holds; see `liveTestFakeKeys`. */
export interface LiveTestFakeKeys { anthropic: boolean; openai: boolean }
const NO_FAKE_KEYS: LiveTestFakeKeys = { anthropic: false, openai: false };
let fakeKeys = NO_FAKE_KEYS;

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
  appDataPath: string; isPackaged: boolean; env: Record<string, string | undefined>; execPath: string;
}): HarnessLiveTestContext | null {
  context = null;
  fakeKeys = NO_FAKE_KEYS;
  const { env } = options;
  const profile = env['AIO_LIVETEST_USER_DATA_PATH'];
  const ownerFile = env['AIO_LIVETEST_OWNER_FILE'];
  if (!env['AIO_LIVETEST'] && !profile && !ownerFile && env['AIO_LIVETEST_FAKE_KEYS'] === undefined) return null;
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
  const keys = parseFakeKeys(env['AIO_LIVETEST_FAKE_KEYS'], mode);
  context = { schemaVersion: 1, mode, tree: raw.tree, dataPath, executablePath, port: raw.port!, root };
  fakeKeys = keys;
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
  const real = realpathSync(file);
  // Inside the overrides folder itself, not merely the profile: a folder link to a sibling would pass a profile-wide check.
  if (!contains(overridesDir, real)) throw new Error(`Live-test ${label} stand-in must live inside its profile's ${LIVE_TEST_OVERRIDES_DIR} folder`);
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
