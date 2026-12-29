#!/usr/bin/env node
'use strict';
/**
 * A test-owned install of one AI CLI for one live-test copy, on the copy's own computer (a Mac, or Linux). It exists for
 * checks about Harness's CLI updater (for example `cliUpdatePolicy=auto` with idle and hibernated sessions open): a copy's
 * profile is private, but its updater still runs the computer's package manager against the computer's own install, so a
 * genuine update cannot be watched without changing that shared install.
 *
 *   node scripts/remote-checks/dev-app.js shell --port <p> 'node scripts/remote-checks/cli-updater-fixture.js <action> ...'
 *
 *   install --cli <claude|codex|copilot> [--version <x.y.z>]
 *       Runs `npm install --prefix <data>/live-test-overrides/cli-updater/<cli>/install <package>@<version>` and records it
 *       in `fixture.json` beside it. The running copy then sees only this install of that CLI and updates only it
 *       (src/main/cli/live-test-cli-updater.ts), and every CLI of the copy without an install here is not updated at all.
 *       There is nothing to restart: refresh the update pill and it shows. Without --version the install is the version the
 *       computer already runs (so it is a copy of it, never older), or the registry's latest when it has none (refused while
 *       that latest is a prerelease). The computer's version is the highest `--version` of any copy of the CLI on the
 *       shell's PATH or in the usual install folders
 *       (~/.local/bin, ~/.npm-global/bin, ~/.bun/bin, ~/.claude/local, nvm, Homebrew, /usr/local/bin). Refused for a
 *       version older than that (a deliberate downgrade made only to create a test), for any other explicit --version when
 *       the computer's version cannot be read (a downgrade could not be ruled out), newer than the registry's latest, or
 *       when the CLI already has a test-owned install here (`remove` it first). npm runs with a private
 *       HOME and cache inside the install's own folder and only the PATH and network variables of the shell, so an install
 *       script cannot reach the computer's installs, settings or caches. Its registry for the CLI's package is always the
 *       one the copy's update pill reads the latest from (https://registry.npmjs.org/), whatever registry the shell or
 *       npm's settings name, including one for the package's scope, so `status`, the pill and the copy's update read the
 *       same latest. The registry lookup and the computer's
 *       `<cli> --version` run the same way, with a private HOME in a temporary folder inside the profile that is deleted
 *       when they finish. Grok is not supported: its install script unpacks its binary into the shared Grok folder.
 *       Exit 75, leaving nothing behind, while a copy is being started on this profile (starting clears
 *       `live-test-overrides`): run it again once `dev-app.js start` has finished.
 *       Prints a receipt: package, installed version, the computer's version, registry latest, folder.
 *   status --cli <cli>
 *       Prints plain facts, for a person reading along: the registry's latest, then, read after it answers, the installed
 *       version read back from the install itself (its package record, as the copy's receipts read it), what its executable
 *       says when run as the copy runs it (read with the app's pattern, so a Codex prerelease keeps its tag), `unusable` when
 *       the copy plans no update for it (its executable missing, leading outside the install or not answering `--version`,
 *       which a failed update can leave, or its folders writable by others), `updateRunning` while an update or `remove`
 *       holds the install's lock (with when to ask again), and the update receipts the copy has written. It does not say
 *       whether an update is on offer: the copy's own update pill shows that. The proof of a genuine update is the copy's
 *       `finished` receipt, which it writes only once the package record reads back as the newer version it installed, with
 *       the before, target and after versions (and what the executable said after); a `skipped` receipt says why it ran
 *       nothing (npm had nothing newer, say). Exit 1 when the CLI has no test-owned install here.
 *   remove --cli <cli>
 *       Deletes that install, and any half-made install whose `install` has stopped running (one still running is left
 *       alone, and so is any folder not named and filled the way this script makes them, or not holding the record
 *       `install` writes for that CLI unless it is empty). When none is left the `cli-updater` folder goes too, which
 *       returns the copy to updating the computer's installs as before. Run it in the
 *       check's clean-up (`dev-app.js stop` leaves the profile). Exit 75, touching nothing, while the copy is updating that
 *       install (it holds an `update.lock.<pid>.<id>` file there from its `started` receipt to its `finished` or `failed`
 *       one): run it again once `status` lists that receipt, or after `dev-app.js stop`. A copy stopped during an update
 *       leaves the lock held until everything that update started has ended, however long that takes.
 *       Starting a copy again on the same profile, which clears `live-test-overrides`, is refused while any install here is
 *       locked or still being installed or deleted, including by the npm of an `install` that was killed outright
 *       (installsInUse, asked by live-test-copy.js).
 *       Exit 2, touching nothing, when the folder is not one `install` made: its `fixture.json` is missing, is not a plain
 *       file of this user's with no other name (a link, or a hard link to a file elsewhere), or is not the record `install`
 *       writes for that CLI, or the folder holds anything an install does not, or its `install` or `home` is not a real
 *       folder (`status` refuses it the same way, and also when `receipts.jsonl` is not such a plain file, so a file outside
 *       the profile is never read; the installed version is read only through real folders, never a link).
 *
 * Everything is refused unless AIO_DEV_USER_DATA_PATH (set by `dev-app.js shell`) is a live-test copy's profile: an owned
 * /tmp/aio-lt-<name> folder, a real folder of this user's, holding the profile marker dev-app writes. Nothing is written
 * outside it. The install is built in a private temporary folder and moved into place only when it is complete. Every
 * program this script runs gets a process group of its own: a cancelled run (SIGINT, SIGTERM, or SIGHUP when its terminal
 * closes) or one past its time limit stops that whole group, npm's install scripts included, and deletes its temporary
 * folders only once none of it is left.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { PROFILE_MARKER, isOwnProfileMarker, overridesBeingCleared } = require('./live-test-copy');

const OWNED_DATA = /^\/tmp\/aio-lt-[A-Za-z0-9._-]{1,80}$/;
const OVERRIDES = 'live-test-overrides';
const UPDATER = 'cli-updater';
const FIXTURE_FILE = 'fixture.json';
const RECEIPTS_FILE = 'receipts.jsonl';
/**
 * Each holder's lock file is `<prefix><pid>.<random>`, published whole and then checked against the others: see
 * LIVE_TEST_UPDATE_LOCK in src/main/cli/live-test-cli-updater.ts, which cli-updater-fixture.spec.ts keeps equal to this.
 */
const UPDATE_LOCK = { prefix: 'update.lock.', staleMs: 15 * 60_000 };
/** The exit code of a `remove` refused because the copy is updating the install: try again later. */
const BUSY_EXIT = 75;
const STABLE_VERSION = /^\d+\.\d+\.\d+$/;
/**
 * Kept equal to CLI_UPDATE_SPECS (npm package) and CLI_REGISTRY (command, and the pattern the app reads the executable's
 * `--version` with: Codex's keeps a prerelease tag) by cli-updater-fixture.spec.ts.
 */
const CLIS = {
  claude: { npmPackage: '@anthropic-ai/claude-code', command: 'claude', versionPattern: /(\d+\.\d+\.\d+)/ },
  codex: {
    npmPackage: '@openai/codex',
    command: 'codex',
    versionPattern: /(\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?)/,
  },
  copilot: { npmPackage: '@github/copilot', command: 'copilot', versionPattern: /(\d+\.\d+\.\d+)/ },
};
const INSTALL_TIMEOUT_MS = 10 * 60_000;
/** A half-made install older than this is stale whatever its recorded process (a reused process number); see buildRunning. */
const STALE_BUILD_MS = INSTALL_TIMEOUT_MS + 5 * 60_000;
/** The variables npm inherits from the shell. Kept equal to LIVE_TEST_ENV_PASSTHROUGH in src/main/cli/live-test-cli-updater.ts by cli-updater-fixture.spec.ts. */
const CLI_ENV_PASSTHROUGH = [
  'PATH', 'LANG', 'LC_ALL', 'TMPDIR',
  'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'no_proxy', 'all_proxy',
  'SSL_CERT_FILE', 'SSL_CERT_DIR', 'NODE_EXTRA_CA_CERTS',
];
/**
 * npm settings, as environment variables, that send every package of CLIS to the registry the copy's update pill reads the
 * latest from: the plain registry and each package's scope registry (a settings file's `@scope:registry=` outranks a plain
 * registry from the environment). Kept equal to LIVE_TEST_NPM_REGISTRY_ENV in src/main/cli/live-test-cli-updater.ts by
 * cli-updater-fixture.spec.ts.
 */
const NPM_REGISTRY = 'https://registry.npmjs.org/';
const NPM_REGISTRY_ENV = Object.fromEntries([
  ['npm_config_registry', NPM_REGISTRY],
  ...Object.values(CLIS).flatMap(spec => {
    const scope = spec.npmPackage.match(/^(@[^/]+)\//)?.[1];
    return scope ? [[`npm_config_${scope}:registry`, NPM_REGISTRY]] : [];
  }),
]);

class UsageError extends Error {}
/** The copy is updating the install, so nothing was touched; the same command works once the update ends. */
class BusyError extends Error {}

/** The arguments of one action; throws a UsageError naming what is wrong. */
function parse(argv) {
  const [action, ...rest] = argv;
  if (!['install', 'status', 'remove'].includes(action)) throw new UsageError('the action is install, status or remove');
  const options = { action, cli: null, version: null };
  const takes = action === 'install' ? ['--cli', '--version'] : ['--cli'];
  for (let index = 0; index < rest.length; index += 2) {
    const flag = rest[index];
    const value = rest[index + 1];
    if (!takes.includes(flag)) throw new UsageError(`${flag} is not an option of ${action}`);
    if (value === undefined) throw new UsageError(`${flag} needs a value`);
    if (flag === '--cli') {
      if (!Object.prototype.hasOwnProperty.call(CLIS, value)) throw new UsageError(`--cli takes ${Object.keys(CLIS).join(', ')}`);
      options.cli = value;
    } else {
      if (!STABLE_VERSION.test(value)) throw new UsageError('--version takes a release number like 1.2.3');
      options.version = value;
    }
  }
  if (!options.cli) throw new UsageError('--cli is needed');
  return options;
}

function lstatOrNull(target) {
  try { return fs.lstatSync(target); } catch { return null; }
}

function isOwnRealFolder(target) {
  const stat = lstatOrNull(target);
  return Boolean(stat && stat.isDirectory() && !stat.isSymbolicLink() && (typeof process.getuid !== 'function' || stat.uid === process.getuid()));
}

/** The copy's data folder and the updater folder's paths. Refuses anything that is not an owned live-test copy's profile. */
function ownedPaths(data) {
  if (process.platform === 'win32') throw new UsageError('the CLI updater fixture is for a Mac or Linux copy');
  if (typeof data !== 'string' || !OWNED_DATA.test(data)) {
    throw new UsageError('AIO_DEV_USER_DATA_PATH must be an owned copy\'s data folder (/tmp/aio-lt-<name>); run this through dev-app.js shell');
  }
  if (!isOwnRealFolder(data)) throw new UsageError(`${data} is not a folder of this user's (missing, a link, a file or someone else's), so nothing in it was touched`);
  let owned = false;
  try {
    owned = isOwnProfileMarker(JSON.parse(fs.readFileSync(path.join(data, PROFILE_MARKER), 'utf8')), fs.realpathSync(data));
  } catch { /* not a profile */ }
  if (!owned) throw new UsageError(`${data} is not a live-test copy's profile (it has no ${PROFILE_MARKER} naming it; start the copy with dev-app.js), so nothing in it was touched`);
  const overrides = path.join(data, OVERRIDES);
  const updater = path.join(overrides, UPDATER);
  for (const folder of [overrides, updater]) {
    if (lstatOrNull(folder) && !isOwnRealFolder(folder)) throw new UsageError(`${folder} is not a real folder of this user's (a link or a file), so nothing under it was touched`);
  }
  return { data, overrides, updater };
}

function cliPaths(paths, cli) {
  const dir = path.join(paths.updater, cli);
  return { dir, install: path.join(dir, 'install'), fixture: path.join(dir, FIXTURE_FILE), receipts: path.join(dir, RECEIPTS_FILE) };
}

function ensurePrivateFolder(folder) {
  if (!lstatOrNull(folder)) fs.mkdirSync(folder, { mode: 0o700 });
  if (!isOwnRealFolder(folder)) throw new UsageError(`${folder} is not a real folder of this user's, so nothing under it was touched`);
  fs.chmodSync(folder, 0o700);
}

/**
 * A version as the app orders it (parseSemver in src/main/cli/semver.ts), or null when it is not one it can order. Build
 * metadata (`+...`) is left out, as npm does: it plays no part in the order. Only the first hyphen after that ends the
 * release: a prerelease may hold more (`1.2.3-beta-x` is the one identifier `beta-x`).
 */
function parseVersion(value) {
  const text = value.trim();
  const plus = text.indexOf('+');
  const core = plus === -1 ? text : text.slice(0, plus);
  const hyphen = core.indexOf('-');
  const main = hyphen === -1 ? core : core.slice(0, hyphen);
  const prerelease = hyphen === -1 ? undefined : core.slice(hyphen + 1);
  const segments = main.split('.').map(segment => segment.trim()).filter(Boolean);
  if (segments.length === 2) segments.push('0');
  if (segments.length > 0) segments[0] = segments[0].replace(/^v/, '');
  if (segments.length !== 3 || !segments.every(segment => /^\d+$/.test(segment))) return null;
  return { numbers: segments.map(Number), prerelease: prerelease?.split('.').map(part => part.trim()).filter(Boolean) ?? [] };
}

/**
 * The app's version order (compareSemverVersions in src/main/cli/semver.ts, which cli-updater-fixture.spec.ts keeps this
 * equal to): negative when `left` is older, 0 when equal, positive when newer. A release is newer than its prereleases
 * (0.100.0 after 0.100.0-beta.1); a leading `v`, a two-part version and build metadata are accepted; anything else is
 * ordered as text.
 */
function compare(left, right) {
  const a = parseVersion(left);
  const b = parseVersion(right);
  if (!a || !b) return left.localeCompare(right);
  for (let index = 0; index < 3; index += 1) if (a.numbers[index] !== b.numbers[index]) return a.numbers[index] - b.numbers[index];
  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0;
  if (a.prerelease.length === 0) return 1;
  if (b.prerelease.length === 0) return -1;
  for (let index = 0; index < Math.max(a.prerelease.length, b.prerelease.length); index += 1) {
    const x = a.prerelease[index];
    const y = b.prerelease[index];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const xNumber = /^\d+$/.test(x);
    const yNumber = /^\d+$/.test(y);
    const order = xNumber && yNumber ? Number(x) - Number(y) : xNumber ? -1 : yNumber ? 1 : x === y ? 0 : x < y ? -1 : 1;
    if (order !== 0) return order;
  }
  return 0;
}

/** How long a stopped program and everything it started get to end after SIGTERM before they are sent SIGKILL. */
const STOP_GRACE_MS = 3_000;
/**
 * The programs this script started and that are still running, each with `stop()`, which ends its whole process group, so a
 * cancelled run can stop them, and what they started (npm's install scripts), before it clears up.
 */
const running = new Set();
/**
 * The signals that cancel a run, with their exit codes. SIGHUP too: programs run in a group of their own, so a closed terminal
 * no longer reaches them itself.
 */
const CANCEL_SIGNALS = { SIGINT: 130, SIGHUP: 129, SIGTERM: 143 };
/** What a cancelled run must delete: the temporary folders still open. */
const cleanUps = new Set();
let cancelling = false;

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Sends `signal` to every process of the group led by `pid` this user may signal, and says whether any was there to take it
 * (0 sends nothing and only asks). A process of the group this user may not signal (another user's) cannot be stopped from
 * here, so it is not waited for either.
 */
function signalGroup(pid, signal) {
  try { process.kill(-pid, signal); return true; } catch { return false; }
}

/**
 * Ends every process of the group led by `pid`: SIGTERM, then SIGKILL to whatever is left after STOP_GRACE_MS. Resolves once
 * none is left, or once one SIGKILL could not end has had STOP_GRACE_MS more (it can no longer run any code). Resolves at
 * once when the group is already empty. Never rejects.
 */
async function stopGroup(pid) {
  const waitWhileAlive = async () => {
    for (let waited = 0; signalGroup(pid, 0) && waited < STOP_GRACE_MS; waited += 50) await delay(50);
  };
  if (!signalGroup(pid, 'SIGTERM')) return;
  await waitWhileAlive();
  if (!signalGroup(pid, 'SIGKILL')) return;
  await waitWhileAlive();
}

/** Stops every running program and its process group first, so nothing is still writing in a folder when it is deleted. */
async function onSignal(signal) {
  if (cancelling) return;
  cancelling = true;
  await Promise.all([...running].map(entry => entry.stop()));
  for (const cleanUp of cleanUps) cleanUp();
  process.exit(CANCEL_SIGNALS[signal]);
}

/** Runs `work` with `cleanUp` called if the script is cancelled meanwhile (the caller still cleans up after an error). */
async function cancellable(cleanUp, work) {
  if (cleanUps.size === 0) for (const signal of Object.keys(CANCEL_SIGNALS)) process.on(signal, onSignal);
  cleanUps.add(cleanUp);
  try {
    return await work();
  } finally {
    cleanUps.delete(cleanUp);
    if (cleanUps.size === 0) for (const signal of Object.keys(CANCEL_SIGNALS)) process.removeListener(signal, onSignal);
  }
}

const MAX_OUTPUT = 10 * 1024 * 1024;

/**
 * Runs `file` in a process group of its own and resolves with its exit code and output once none of that group is left. A
 * program past `timeout`, writing more than MAX_OUTPUT, or running when the script is cancelled is stopped with its whole
 * group (stopGroup): npm runs a package's install scripts as processes of their own, which stopping npm alone would leave
 * running. Whatever the program leaves running in its group when it exits is stopped too, so the caller never publishes,
 * reports or deletes a folder something it started is still using. `onGroup(group)` is called as soon as the group exists, to
 * record it where another process can see it runs (see recordBuildGroup); if it throws, the program is stopped and the run fails.
 * A run that failed to start, or was stopped, resolves with `failed: true`, code 1 and the reason in place of its stderr.
 */
function run(file, args, { timeout = 30_000, cwd, env, onGroup } = {}) {
  return new Promise(resolve => {
    const output = { stdout: [], stderr: [], size: 0 };
    let entry = null;
    let failure = null;
    let timer = null;
    let stopping = null;
    let child = null;
    entry = {
      stop: () => {
        if (!stopping) stopping = child?.pid ? stopGroup(child.pid) : Promise.resolve();
        return stopping;
      },
    };
    // Still listed (so a cancelled run waits for it) until the last of its group has ended. Cancelled meanwhile, it never
    // resolves: onSignal, waiting on the same stop, clears up and exits, and the caller must not carry on (an `install` would
    // publish the install of a run it then reports cancelled).
    const finish = code => {
      clearTimeout(timer);
      entry.stop().then(() => {
        running.delete(entry);
        if (cancelling) return;
        resolve({
          code: failure ? 1 : code,
          stdout: Buffer.concat(output.stdout).toString(),
          stderr: failure ? failure : Buffer.concat(output.stderr).toString(),
          failed: failure !== null,
        });
      });
    };
    running.add(entry);
    try {
      child = spawn(file, args, { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) { failure = error.message; finish(1); return; }
    if (onGroup && child.pid) {
      try { onGroup(child.pid); } catch (error) {
        failure = `the process group of ${file} could not be recorded, so it was stopped: ${error.message}`;
        void entry.stop();
      }
    }
    const collect = name => chunk => {
      output.size += chunk.length;
      if (output.size > MAX_OUTPUT) { failure ??= `${file} wrote more than ${MAX_OUTPUT} bytes, so it was stopped`; void entry.stop(); return; }
      output[name].push(chunk);
    };
    child.stdout.on('data', collect('stdout'));
    child.stderr.on('data', collect('stderr'));
    timer = setTimeout(() => { failure ??= `${file} ran past ${timeout} ms, so it was stopped`; void entry.stop(); }, timeout);
    child.once('error', error => { failure ??= error.message; });
    // The program has ended: stop what it left in its group now, which also closes the output a leftover still held open
    // (`close` waits for that).
    child.once('exit', () => { void entry.stop(); });
    child.once('close', code => finish(typeof code === 'number' ? code : 1));
  });
}

/** The folders a CLI is usually installed in, after the shell's PATH: the same user-managed places the app searches. */
function searchDirs(env) {
  const home = env.HOME || '';
  const dirs = (env.PATH || '').split(':');
  if (home) {
    dirs.push(path.join(home, '.local', 'bin'), path.join(home, '.npm-global', 'bin'), path.join(home, '.bun', 'bin'), path.join(home, '.claude', 'local'));
    try {
      const nvm = path.join(home, '.nvm', 'versions', 'node');
      for (const version of fs.readdirSync(nvm)) dirs.push(path.join(nvm, version, 'bin'));
    } catch { /* no nvm */ }
  }
  dirs.push('/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin');
  return dirs.filter(Boolean);
}

/** Every distinct executable `command` in those folders (distinct by real path). */
function findCommands(command, dirs) {
  const seen = new Set();
  const found = [];
  for (const dir of dirs) {
    const candidate = path.join(dir, command);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      const real = fs.realpathSync(candidate);
      if (!fs.statSync(real).isFile() || seen.has(real)) continue;
      seen.add(real);
      found.push(candidate);
    } catch { /* not there */ }
  }
  return found;
}

/**
 * The version the computer's own installs of this CLI report: the highest of every copy found (the floor a test-owned install
 * must not go below), or null when none is found or none says anything like a release number. Found with the shell's `env`,
 * run with the private `runEnv`, so a CLI that writes on start writes there.
 */
async function sharedVersion(spec, env, runEnv, deps) {
  let highest = null;
  for (const command of findCommands(spec.command, deps.searchDirs ?? searchDirs(env))) {
    const result = await (deps.run ?? run)(command, ['--version'], { env: runEnv, cwd: runEnv.HOME });
    const version = result.code === 0 ? (result.stdout.match(/\d+\.\d+\.\d+/)?.[0] ?? null) : null;
    if (version && (!highest || compare(version, highest) > 0)) highest = version;
  }
  return highest;
}

/**
 * npm's environment: the shell's PATH and network variables, a private home (also its cache and the XDG folders), and the
 * update pill's registry (NPM_REGISTRY_ENV).
 */
function isolatedEnv(env, home) {
  const out = {};
  for (const key of CLI_ENV_PASSTHROUGH) if (env[key] !== undefined) out[key] = env[key];
  return {
    ...out,
    HOME: home,
    XDG_CONFIG_HOME: path.join(home, '.config'),
    XDG_DATA_HOME: path.join(home, '.local', 'share'),
    XDG_CACHE_HOME: path.join(home, '.cache'),
    XDG_STATE_HOME: path.join(home, '.local', 'state'),
    npm_config_cache: path.join(home, '.npm'),
    ...NPM_REGISTRY_ENV,
  };
}

function processAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
}

/**
 * What may be in an install's folder: what `install` made, the receipts the copy writes, and the update locks of the copy and
 * of `remove` (each published from a temporary file beside it).
 */
const INSTALL_ENTRY = /^(?:install|home|fixture\.json|receipts\.jsonl|\.?update\.lock\.\d+\.[0-9a-f]{12}(?:\.tmp)?)$/;

/** The name `install` builds under and the name `remove` moves an install to: `.<kind>-<cli>-<pid>-<12 hex>`. */
const HALF_MADE = new RegExp(`^\\.(building|removing)-(${Object.keys(CLIS).join('|')})-(\\d+)-[0-9a-f]{12}$`);
/**
 * What a half-made install can hold: what `install` makes in it before it is moved into place, including the `group.<n>` file
 * that names npm's process group while npm runs (recordBuildGroup).
 */
const BUILDING_ENTRY = /^(?:install|home|fixture\.json|group\.\d+)$/;
const BUILD_GROUP = /^group\.(\d+)$/;

/**
 * Records, in the half-made install `building`, the process group npm runs in, as an empty file named `group.<n>` (made in one
 * step, so never seen half-written). npm runs in a group of its own, so it outlives an `install` killed outright (SIGKILL, which
 * no handler sees); while any process of that group runs, the half-made install is still in use (buildRunning), and neither
 * `remove`, a later `install` nor live-test-copy.js's prepareOwner deletes it from under npm. Written the moment npm has
 * started, before this script runs anything else: only a kill in that instant leaves npm unrecorded.
 */
function recordBuildGroup(building, group) {
  fs.writeFileSync(path.join(building, `group.${group}`), '', { flag: 'wx', mode: 0o600 });
}

/**
 * Whether the half-made or half-deleted folder holding `names`, made by process `pid`, is still in use: that process runs
 * (counted only within STALE_BUILD_MS of the folder's last change, `old`), or npm's process group named by a `group.<n>` file
 * in it does (recordBuildGroup), at any age: once `install` was killed nothing bounds npm's time. A recorded number handed out
 * again later can only keep a folder a while longer, and nothing is ever signalled on its strength.
 */
function buildRunning(pid, names, old, deps) {
  if (!old && (deps.alive ?? processAlive)(pid)) return { running: true };
  for (const name of names) {
    const group = Number(BUILD_GROUP.exec(name)?.[1]);
    if (Number.isInteger(group) && group > 1 && (deps.groupAlive ?? groupAlive)(group)) return { running: true, group };
  }
  return { running: false };
}

/**
 * Removes half-made installs whose `install` has stopped and whose npm has ended too, and half-deleted ones whose `remove`
 * has (or either far past its time limit); one still running is left alone (buildRunning). Only a folder this script made is
 * touched, as `remove` touches only an install that is: a real folder of this user's with exactly the name `install` or
 * `remove` gives it, holding nothing an install does not, and holding the record `install` writes for the CLI its name
 * gives (recordProblem), or nothing at all. `install` writes that record before anything else and every delete removes it
 * last (deleteInstallFolder), so a run cut short at any point leaves one of those. Anything else is left as it is. Returns
 * how many went.
 */
function clearStaleBuilds(paths, deps = {}) {
  let cleared = 0;
  for (const entry of fs.readdirSync(paths.updater)) {
    const match = HALF_MADE.exec(entry);
    const folder = path.join(paths.updater, entry);
    if (!match || !isOwnRealFolder(folder)) continue;
    const allowed = match[1] === 'building' ? BUILDING_ENTRY : INSTALL_ENTRY;
    let names = null;
    try { names = fs.readdirSync(folder); } catch { /* gone meanwhile (its own `remove` finished) */ }
    if (!names || !names.every(name => allowed.test(name))) continue;
    if (names.length > 0 && recordProblem(path.join(folder, FIXTURE_FILE), match[2]) !== null) continue;
    const stat = lstatOrNull(folder);
    if (!stat) continue;
    const old = Date.now() - stat.mtimeMs > STALE_BUILD_MS;
    if (buildRunning(Number(match[3]), names, old, deps).running) continue;
    deleteInstallFolder(folder);
    cleared += 1;
  }
  return cleared;
}

/**
 * Deletes a folder of this script's (an install, or a half-made or half-deleted one) with its record last, so a delete cut
 * short leaves either the record, by which the folder can still be shown to be this script's (clearStaleBuilds), or an empty
 * folder. Does nothing when the folder is gone already.
 */
function deleteInstallFolder(folder) {
  let names;
  try { names = fs.readdirSync(folder); } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  for (const name of names) if (name !== FIXTURE_FILE) fs.rmSync(path.join(folder, name), { recursive: true, force: true });
  fs.rmSync(path.join(folder, FIXTURE_FILE), { force: true });
  try { fs.rmdirSync(folder); } catch (error) { if (error.code !== 'ENOENT') throw error; }
}

/**
 * Runs `work` with a private home (see isolatedEnv) in a temporary folder inside the profile, deleted afterwards, so a lookup
 * writes nothing outside the profile (npm's cache, logs and update check go to HOME) and leaves nothing behind in it.
 */
async function withScratchHome(paths, env, work) {
  const home = path.join(paths.data, `.cli-updater-home-${process.pid}-${crypto.randomBytes(6).toString('hex')}`);
  fs.mkdirSync(home, { mode: 0o700 });
  const cleanUp = () => fs.rmSync(home, { recursive: true, force: true });
  try {
    return await cancellable(cleanUp, () => work(isolatedEnv(env, home)));
  } finally {
    cleanUp();
  }
}

/**
 * The registry's `latest` for the package, or null when it cannot be read. Run with the private `npmEnv`. Taken as the app
 * takes it (resolveLatestVersion in src/main/cli/cli-latest-version.ts), a prerelease too.
 */
async function registryLatest(spec, npmEnv, deps) {
  const result = await (deps.run ?? run)('npm', ['view', spec.npmPackage, 'dist-tags.latest'], { env: npmEnv, cwd: npmEnv.HOME });
  const version = result.stdout.trim();
  return result.code === 0 && /^\S+$/.test(version) ? version : null;
}

/**
 * The version in the install's own package record (what npm installed), or null when it cannot be read. Read only through
 * real folders of this user's from `install` down, never a link, and from a plain file with no other name (readOwnPlainFile),
 * so it is never a version from outside the profile (the app's installedPackageVersion makes an equivalent check). Others may
 * write the record itself: npm writes it under the user's umask, and the install's folder above it is private.
 */
function installedVersion(spec, install) {
  let folder = install;
  for (const part of ['', 'node_modules', ...spec.npmPackage.split('/')]) {
    folder = path.join(folder, part);
    if (!isOwnRealFolder(folder)) return null;
  }
  try {
    const text = readOwnPlainFile(path.join(folder, 'package.json'), { othersMayWrite: true });
    if (typeof text !== 'string') return null;
    const { version } = JSON.parse(text);
    return typeof version === 'string' ? version : null;
  } catch { return null; }
}

/**
 * Throws a BusyError while a copy is being started on this profile: its start clears `live-test-overrides` (prepareOwner in
 * live-test-copy.js), which would delete an install from under npm.
 */
function assertNotBeingCleared(paths, deps) {
  const pid = overridesBeingCleared(paths.data, deps.alive);
  if (pid !== null) {
    throw new BusyError(`a copy is being started on this profile (process ${pid}), and starting clears ${OVERRIDES}, so nothing was installed. Run install again once dev-app.js start has finished`);
  }
}

async function install({ options, paths, env, write, deps = {} }) {
  const spec = CLIS[options.cli];
  const target = cliPaths(paths, options.cli);
  if (lstatOrNull(target.dir)) throw new UsageError(`${options.cli} already has a test-owned install here; remove it first`);
  const { latest, shared } = await withScratchHome(paths, env, async lookupEnv => {
    const registry = await registryLatest(spec, lookupEnv, deps);
    return { latest: registry, shared: registry ? await sharedVersion(spec, env, lookupEnv, deps) : null };
  });
  if (!latest) throw new UsageError(`could not read the latest ${spec.npmPackage} from the npm registry`);
  if (!shared && !STABLE_VERSION.test(latest)) {
    throw new UsageError(`could not read the ${options.cli} version this computer runs, and the registry's latest (${latest}) is a prerelease, which this does not install, so no version can be ruled out as a downgrade made only to create a test. Wait for a release`);
  }
  const version = options.version ?? shared ?? latest;
  if (!STABLE_VERSION.test(version)) throw new UsageError(`${version} is not a release number this can install; give --version`);
  if (compare(version, latest) > 0) throw new UsageError(`${version} is newer than the registry's latest (${latest})`);
  if (shared && compare(version, shared) < 0) {
    throw new UsageError(`${version} is older than the ${shared} this computer runs: that would be a downgrade made only to create a test. Install ${shared} (the default) and wait for a genuine release`);
  }
  if (!shared && options.version && version !== latest) {
    throw new UsageError(`could not read the ${options.cli} version this computer runs, so ${version} could be a downgrade made only to create a test. Leave out --version to install the latest (${latest})`);
  }
  // Built under a private name nothing reads (it names this process, so `remove` can tell it is running), then moved into place:
  // a half-made install is never one the copy could pick up.
  const building = path.join(paths.updater, `.building-${options.cli}-${process.pid}-${crypto.randomBytes(6).toString('hex')}`);
  try {
    ensurePrivateFolder(paths.overrides);
    ensurePrivateFolder(paths.updater);
    clearStaleBuilds(paths, deps);
    fs.mkdirSync(building, { mode: 0o700 });
  } catch (error) {
    // A copy starting on this profile may have deleted the folders meanwhile.
    assertNotBeingCleared(paths, deps);
    throw error;
  }
  const cleanUp = () => {
    deleteInstallFolder(building);
    try { fs.rmdirSync(paths.updater); } catch { /* not empty (another install), or already gone */ }
  };
  // A cancelled install leaves nothing behind either.
  await cancellable(cleanUp, async () => {
    try {
      // Only now that the half-made install is there to be seen (see CLEARING_OVERRIDES in live-test-copy.js): a copy's
      // start that announces itself from here on finds it in use and refuses, and one that already has makes this refuse.
      assertNotBeingCleared(paths, deps);
      // The record goes in first, so whatever a run cut short leaves here can be shown to be this script's (clearStaleBuilds).
      // `installId` names this install, not its path: the copy refuses an update planned for an install that was removed and
      // replaced at the same path before it ran (resolveLiveTestCliUpdater in src/main/cli/live-test-cli-updater.ts).
      const record = { schemaVersion: 2, cli: options.cli, npmPackage: spec.npmPackage, installedVersion: version, installId: crypto.randomBytes(8).toString('hex') };
      fs.writeFileSync(path.join(building, FIXTURE_FILE), `${JSON.stringify(record)}\n`, { mode: 0o600, flag: 'wx' });
      const prefix = path.join(building, 'install');
      const home = path.join(building, 'home');
      fs.mkdirSync(prefix, { mode: 0o700 });
      fs.mkdirSync(home, { mode: 0o700 });
      const result = await (deps.run ?? run)('npm', ['install', '--prefix', prefix, '--no-audit', '--no-fund', `${spec.npmPackage}@${version}`],
        { cwd: building, timeout: INSTALL_TIMEOUT_MS, env: isolatedEnv(env, home), onGroup: group => recordBuildGroup(building, group) });
      // npm's group is empty now (run resolves only then), so its record goes before the install is checked and moved into place.
      for (const name of fs.readdirSync(building)) if (BUILD_GROUP.test(name)) fs.rmSync(path.join(building, name), { force: true });
      if (result.code !== 0) throw new Error(`npm could not install ${spec.npmPackage}@${version}: ${result.stderr.trim().slice(-500)}`);
      const read = installedVersion(spec, prefix);
      if (read !== version) throw new Error(`the install holds ${read ?? 'no version'} instead of ${version}`);
      if (!fs.existsSync(path.join(prefix, 'node_modules', '.bin', spec.command))) throw new Error(`the install has no ${spec.command} executable`);
      if (lstatOrNull(target.dir)) throw new UsageError(`${options.cli} gained a test-owned install while this ran, so nothing was changed`);
      fs.renameSync(building, target.dir);
    } catch (error) {
      // Gone from under this run: only a copy's start deletes a half-made install whose process runs, so say that, not ENOENT.
      const deleted = !lstatOrNull(building);
      cleanUp();
      if (deleted && !(error instanceof BusyError)) {
        throw new BusyError(`a copy was started on this profile meanwhile, and starting clears ${OVERRIDES}, so nothing was installed. Run install again`);
      }
      throw error;
    }
  });
  write(`${JSON.stringify({ installed: true, cli: options.cli, npmPackage: spec.npmPackage, installedVersion: version, computerVersion: shared, registryLatest: latest, folder: target.dir, prefix: target.install })}\n`);
  return 0;
}

/**
 * The copy's receipts (none before its first update), read the same safe way as the record (readOwnPlainFile). A line that
 * is not JSON (a write cut short) is listed as `{ damaged: <line> }` in its place, so the receipts around it still show.
 */
function readReceipts(file) {
  const text = readOwnPlainFile(file);
  if (text === undefined) return [];
  if (text === null) throw new UsageError(`${file} is not a plain file of this user's with no other name, not writable by others, so it was not read`);
  return text.split('\n').filter(Boolean).map(line => {
    try { return JSON.parse(line); } catch { return { damaged: line }; }
  });
}

/**
 * The text of `file` in an install's folder; undefined when there is none; null unless it is a plain file with no other name,
 * owned by this user and not writable by others (`othersMayWrite` lifts only that last rule). It is opened never through a
 * link (nor waiting on a pipe) and the opened file is checked, since a hard link is the same file as one outside the profile,
 * which no path check can see (the app's openOwnPlainFile in src/main/cli/live-test-cli-updater.ts makes the same check). Any
 * other failure to open it throws.
 */
function readOwnPlainFile(file, { othersMayWrite = false } = {}) {
  let fd;
  try { fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK); } catch (error) {
    if (error.code === 'ENOENT') return undefined;
    if (error.code === 'ELOOP') return null;
    throw error;
  }
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || (typeof process.getuid === 'function' && stat.uid !== process.getuid())) return null;
    if (!othersMayWrite && (stat.mode & 0o022) !== 0) return null;
    return fs.readFileSync(fd, 'utf8');
  } finally { fs.closeSync(fd); }
}

/**
 * Throws a UsageError, so nothing is touched, unless `target.dir` is an install this script made for `cli`: a real folder of
 * this user's whose `fixture.json` is a plain file holding the record `install` writes (the same check the copy makes,
 * resolveLiveTestCliUpdater in src/main/cli/live-test-cli-updater.ts), and holding nothing else but what an install holds.
 */
function assertOwnInstall(target, cli) {
  const reason = (() => {
    if (!isOwnRealFolder(target.dir)) return 'is not a real folder of this user\'s (a link or a file)';
    const problem = recordProblem(target.fixture, cli);
    if (problem) return problem;
    const names = fs.readdirSync(target.dir);
    const others = names.filter(entry => !INSTALL_ENTRY.test(entry));
    if (others.length) return `also holds ${others.slice(0, 5).join(', ')}, which no install of this script's holds`;
    const linked = names.filter(entry => ['install', 'home'].includes(entry) && !isOwnRealFolder(path.join(target.dir, entry)));
    return linked.length ? `has ${linked.join(' and ')} that is not a real folder of this user's (a link or a file)` : null;
  })();
  if (reason) throw new UsageError(`${target.dir} ${reason}, so it is not this script's install and was left alone`);
}

/**
 * Why `file` is not the record `install` writes for `cli` (a plain file of this user's with no other name, not writable by
 * others, holding that record), or null when it is. Any failure to read it counts as not.
 */
function recordProblem(file, cli) {
  let text;
  try { text = readOwnPlainFile(file); } catch (error) { return `has a ${FIXTURE_FILE} that could not be read (${error.code ?? error.message})`; }
  if (typeof text !== 'string') return `has no ${FIXTURE_FILE} that is a plain file of this user's with no other name, not writable by others`;
  let record = null;
  try { record = JSON.parse(text); } catch { /* checked below */ }
  if (!record || record.schemaVersion !== 2 || record.cli !== cli || record.npmPackage !== CLIS[cli].npmPackage
    || typeof record.installedVersion !== 'string' || !STABLE_VERSION.test(record.installedVersion)
    || typeof record.installId !== 'string' || !/^[0-9a-f]{16}$/.test(record.installId)) {
    return `has a ${FIXTURE_FILE} that is not the record this script writes for ${cli}`;
  }
  return null;
}

/** How long the install's executable gets to answer `--version`: the app's version probe allows the same. */
const VERSION_PROBE_TIMEOUT_MS = 5_000;

/**
 * What the install's executable says, run the way the copy runs it before it plans an update, or why the copy plans none for
 * it: its `cli-updater` and `<cli>` folders must not be writable by others (resolveLiveTestOverrideFolder in
 * src/main/app/live-test-context.ts), its executable must be there and lead inside the install (resolveLiveTestCliUpdater in
 * src/main/cli/live-test-cli-updater.ts), its private home must be a folder others cannot write (liveTestCliEnv there; made
 * when missing, as the copy makes it), and run with that home it must start, end within the time limit and exit 0 or print a
 * release number (checkCommand in src/main/cli/cli-detection.ts). A failed update can leave an install that does not.
 */
async function executableAnswer(spec, paths, target, env, deps) {
  for (const folder of [paths.updater, target.dir]) {
    if ((fs.lstatSync(folder).mode & 0o022) !== 0) return { version: null, problem: `${folder} may be written by others` };
  }
  const bin = path.join(target.install, 'node_modules', '.bin', spec.command);
  let real;
  try { real = fs.realpathSync(bin); } catch { return { version: null, problem: `its ${spec.command} executable is missing` }; }
  if (!real.startsWith(`${fs.realpathSync(target.install)}/`)) return { version: null, problem: `its ${spec.command} executable leads outside the install` };
  const home = path.join(target.dir, 'home');
  if (!lstatOrNull(home)) fs.mkdirSync(home, { mode: 0o700 });
  if (!isOwnRealFolder(home) || (fs.lstatSync(home).mode & 0o022) !== 0) return { version: null, problem: 'its home folder may be written by others' };
  // Cancellable, so a cancelled `status` stops the executable and what it started too (nothing to delete).
  const result = await cancellable(() => {}, () => (deps.run ?? run)(bin, ['--version'], { env: isolatedEnv(env, home), cwd: home, timeout: VERSION_PROBE_TIMEOUT_MS }));
  // Only what the program itself printed: a run that did not start or was stopped carries its reason (with the path) instead.
  if (result.failed) return { version: null, problem: `its ${spec.command} executable could not be run: ${result.stderr}` };
  const version = `${result.stdout}${result.stderr}`.match(spec.versionPattern)?.[1] ?? null;
  if (result.code !== 0 && !version) return { version: null, problem: `its ${spec.command} executable does not answer --version` };
  return { version, problem: null };
}

/** What a live lock (lockHolder) means for `status`: what holds it, and when to ask again. */
function lockState(lock) {
  const since = lock.at ?? 'an unknown time';
  if (lock.orphaned) {
    return {
      what: `the copy stopped during an update, and what that update started (process group ${lock.orphaned}) still runs (lock taken ${since})`,
      then: 'run status again once that has ended',
    };
  }
  if (lock.holder === 'app') return { what: `the copy is updating it (since ${since})`, then: 'run status again once its finished or failed receipt is listed' };
  return { what: `process ${lock.pid} is removing it (since ${since})`, then: 'run status again once that remove has finished' };
}

/** The first live update lock on the install (the copy's update, or a `remove`; see lockHolder), or null. */
function liveLock(target, deps) {
  for (const name of fs.readdirSync(target.dir)) {
    const holder = name.startsWith(UPDATE_LOCK.prefix) ? lockHolder(path.join(target.dir, name), deps) : null;
    if (holder) return holder;
  }
  return null;
}

async function status({ options, paths, env, write, deps = {} }) {
  const spec = CLIS[options.cli];
  const target = cliPaths(paths, options.cli);
  if (!lstatOrNull(target.dir)) {
    write(`${JSON.stringify({ installed: false, cli: options.cli })}\n`);
    return 1;
  }
  assertOwnInstall(target, options.cli);
  // The registry first: the install's facts and its receipts are read together after it answers, so an update that
  // finishes during the lookup shows in both.
  const latest = await withScratchHome(paths, env, lookupEnv => registryLatest(spec, lookupEnv, deps));
  const installed = installedVersion(spec, target.install);
  const executable = await executableAnswer(spec, paths, target, env, deps);
  const lock = liveLock(target, deps);
  const running = lock ? lockState(lock) : null;
  write(`${JSON.stringify({
    installed: true,
    cli: options.cli,
    registryLatest: latest,
    installedVersion: installed,
    executableVersion: executable.version,
    ...(running ? { updateRunning: running.what } : {}),
    ...(executable.problem
      ? { unusable: `${executable.problem}, so the copy cannot update it; ${running ? running.then : 'remove it and install it again'}` }
      : {}),
    receipts: readReceipts(target.receipts),
  })}\n`);
  return 0;
}

/** True while any process of the group `group` runs (one of another user's counts too, as in processAlive). */
function groupAlive(group) {
  try { process.kill(-group, 0); return true; } catch (error) { return error.code === 'EPERM'; }
}

/**
 * Who holds the lock file `file`, or null when it is stale: neither its process (counted only while the lock is younger than
 * any update can run) nor the update process group it names (the copy records it once its update has started; counted at any
 * age, as nothing bounds its time once the copy has stopped) is running, or it cannot be read (the same rule as the app's;
 * lock files are published whole, so unreadable means damaged). `orphaned`: the copy has stopped but what its update started
 * still runs, so it never writes a last receipt.
 */
function lockHolder(file, deps) {
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile()) return null;
    const text = readOwnPlainFile(file);
    if (typeof text !== 'string') return null;
    const lock = JSON.parse(text);
    const id = value => Number.isInteger(value) && value > 1;
    const found = { pid: lock.pid, holder: lock.holder, at: lock.at };
    const fresh = Date.now() - stat.mtimeMs <= UPDATE_LOCK.staleMs;
    if (fresh && id(lock.pid) && (deps.alive ?? processAlive)(lock.pid)) return found;
    if (id(lock.group) && (deps.groupAlive ?? groupAlive)(lock.group)) return { ...found, orphaned: lock.group };
    return null;
  } catch { return null; }
}

/**
 * What under the `cli-updater` folder `updater` is still in use, each as `{ folder, reason }`: an install whose update lock is
 * live (the copy's update, or a `remove`, see lockHolder), and a half-made or half-deleted folder whose `install` or `remove`
 * still runs, or the npm a killed `install` started does (buildRunning, as clearStaleBuilds tells). live-test-copy.js's
 * prepareOwner asks before it clears a reused profile's `live-test-overrides`, so starting a copy again cannot delete an
 * install, and its receipts, from under npm.
 */
function installsInUse(updater, deps = {}) {
  const inUse = [];
  if (!isOwnRealFolder(updater)) return inUse;
  for (const entry of fs.readdirSync(updater)) {
    const folder = path.join(updater, entry);
    if (!isOwnRealFolder(folder)) continue;
    const half = HALF_MADE.exec(entry);
    const stat = lstatOrNull(folder);
    let names = [];
    try { names = fs.readdirSync(folder); } catch { /* gone meanwhile */ }
    const build = half && stat ? buildRunning(Number(half[3]), names, Date.now() - stat.mtimeMs > STALE_BUILD_MS, deps) : { running: false };
    if (build.running) {
      inUse.push({
        folder,
        reason: build.group
          ? `the npm install that process ${half[3]} started (process group ${build.group}) still runs after that process stopped`
          : `process ${half[3]} is still ${half[1] === 'building' ? 'installing' : 'deleting'} it`,
      });
    }
    for (const name of names) {
      if (!name.startsWith(UPDATE_LOCK.prefix)) continue;
      const holder = lockHolder(path.join(folder, name), deps);
      if (!holder) continue;
      const who = holder.orphaned
        ? `an update whose processes (group ${holder.orphaned}) still run after process ${holder.pid} stopped`
        : `process ${holder.pid}`;
      inUse.push({ folder, reason: `${who} holds its update lock (taken ${holder.at ?? 'at an unknown time'})` });
    }
  }
  return inUse;
}

/**
 * Takes the install's update lock for this process, so the copy cannot start an update on it while it is deleted: publishes
 * this process's own lock file whole (written under a temporary name, then renamed), then checks every other one. A live one
 * (the copy, or another `remove`) means busy: this one is deleted and a BusyError thrown. A stale one is deleted by its own
 * name, which can never be a lock another process has just published. Returns this lock file's path.
 */
function takeUpdateLock(target, cli, deps) {
  const name = `${UPDATE_LOCK.prefix}${process.pid}.${crypto.randomBytes(6).toString('hex')}`;
  const lock = path.join(target.dir, name);
  const temp = path.join(target.dir, `.${name}.tmp`);
  try {
    fs.writeFileSync(temp, `${JSON.stringify({ pid: process.pid, holder: 'remove', at: new Date().toISOString() })}\n`, { flag: 'wx', mode: 0o600 });
    fs.renameSync(temp, lock);
  } catch (error) {
    fs.rmSync(temp, { force: true });
    throw error;
  }
  try {
    for (const entry of fs.readdirSync(target.dir)) {
      if (!entry.startsWith(UPDATE_LOCK.prefix) || entry === name) continue;
      const holder = lockHolder(path.join(target.dir, entry), deps);
      if (holder?.orphaned) {
        throw new BusyError(`${cli}'s test-owned install was left alone: the copy stopped during an update, and what that update started (process group ${holder.orphaned}) is still running (update lock taken ${holder.at ?? 'at an unknown time'} by process ${holder.pid}). Run remove again once it has ended`);
      }
      if (holder) {
        const who = holder.holder === 'app' ? 'the copy is updating it' : `process ${holder.pid} holds it`;
        throw new BusyError(`${cli}'s test-owned install was left alone: ${who} (update lock taken ${holder.at ?? 'at an unknown time'} by process ${holder.pid}). Run remove again once status lists its finished or failed receipt, or after dev-app.js stop`);
      }
      fs.rmSync(path.join(target.dir, entry), { force: true });
    }
  } catch (error) {
    fs.rmSync(lock, { force: true });
    throw error;
  }
  return lock;
}

async function remove({ options, paths, write, deps = {} }) {
  const target = cliPaths(paths, options.cli);
  const owned = lstatOrNull(target.dir);
  if (owned) {
    assertOwnInstall(target, options.cli);
    // Locked first, so an update the copy is running keeps its install and receipts, and one it starts next is refused. Then moved
    // out of the copy's sight in one step (the lock goes with it) and deleted; a `remove` cut short leaves a `.removing-` folder
    // the next `remove` or `install` clears.
    const lock = takeUpdateLock(target, options.cli, deps);
    const removing = path.join(paths.updater, `.removing-${options.cli}-${process.pid}-${crypto.randomBytes(6).toString('hex')}`);
    try {
      fs.renameSync(target.dir, removing);
    } catch (error) {
      fs.rmSync(lock, { force: true });
      throw error;
    }
    deleteInstallFolder(removing);
  }
  if (!lstatOrNull(paths.updater)) { write(`${JSON.stringify({ removed: false, reason: 'nothing there' })}\n`); return 0; }
  // Half-made installs whose install has stopped (a cancelled first install, say) go too; one still running is left alone.
  // With nothing left the folder goes. The running copy still updates only its own installs (now none) until it restarts;
  // a copy started without the folder is an ordinary one again.
  const cleared = clearStaleBuilds(paths, deps);
  const last = fs.readdirSync(paths.updater).length === 0;
  if (last) fs.rmdirSync(paths.updater);
  if (!owned) { write(`${JSON.stringify({ removed: false, reason: 'nothing there', clearedHalfMade: cleared })}\n`); return 0; }
  write(`${JSON.stringify({ removed: true, cli: options.cli, updaterFolderRemoved: last })}\n`);
  return 0;
}

async function main(argv, env, write, deps = {}) {
  try {
    const options = parse(argv);
    const paths = ownedPaths(env.AIO_DEV_USER_DATA_PATH);
    const context = { options, paths, env, write, deps };
    if (options.action === 'install') return await install(context);
    if (options.action === 'status') return await status(context);
    return await remove(context);
  } catch (error) {
    write(`cli-updater-fixture.js: ${error.message}\n`);
    if (error instanceof BusyError) return BUSY_EXIT;
    return error instanceof UsageError ? 2 : 1;
  }
}

module.exports = { parse, ownedPaths, install, status, remove, main, installsInUse, compare, CLIS, CLI_ENV_PASSTHROUGH, NPM_REGISTRY_ENV, UPDATE_LOCK };

if (require.main === module) {
  main(process.argv.slice(2), process.env, text => process.stdout.write(text)).then(code => { process.exitCode = code; });
}
