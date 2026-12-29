import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, delimiter, dirname, isAbsolute, join } from 'node:path';
import { harnessLiveTestDataPath, resolveLiveTestOverrideFolder } from '../app/live-test-context';
import { getLogger } from '../logging/logger';
import { buildCliPath } from './cli-environment';
import { getCliLatestVersionService } from './cli-latest-version';
import type { CliInstall } from './cli-install-mirrors';
import { CLI_REGISTRY, type CliType } from './cli-registry';
import { CLI_UPDATE_SPECS, NPM_REGISTRY_URL } from './cli-update-specs';
import { isUpdateAvailable, parseSemver } from './semver';

/**
 * Test-owned CLI installs for live-test copies (scripts/remote-checks/cli-updater-fixture.js).
 *
 * A copy's own profile isolates its data, but its CLI updater still runs the computer's package manager against the
 * computer's own install. This lets a live test give the copy an install of one CLI in a folder the copy owns, so the
 * update that is observed (the pill, the auto-update pass, the receipt) is a real one that cannot touch anything else.
 *
 * Layout, inside `<profile>/live-test-overrides/cli-updater/<cli>/`: `fixture.json` (what the script installed, and the
 * install's random `installId`, so a removed install and its replacement at the same path are never taken for each other),
 * `install/` (the npm prefix, so the binary is `install/node_modules/.bin/<command>`), `receipts.jsonl` (written by the
 * updater below) and, while an update runs, its `update.lock.<pid>.<id>` (see LIVE_TEST_UPDATE_LOCK). Only an owned live-test copy reads
 * any of it; in every other app these functions answer "none".
 */

const logger = getLogger('LiveTestCliUpdater');

const UPDATER_FOLDER = 'cli-updater';
const FIXTURE_FILE = 'fixture.json';
const RECEIPTS_FILE = 'receipts.jsonl';

/**
 * npm-published CLIs the fixture can hold. OpenCode is excluded: it has its own version-major rules and fixture. Grok is
 * excluded: its install script unpacks its binary into the shared `$GROK_HOME`/`~/.grok`, so an npm prefix does not own it.
 */
export const LIVE_TEST_UPDATER_CLIS: readonly CliType[] = ['claude', 'codex', 'copilot'];

/**
 * The only variables an install or update inherits from the app (mirrored by CLI_ENV_PASSTHROUGH in
 * scripts/remote-checks/cli-updater-fixture.js, which cli-updater-fixture.spec.ts keeps equal): the PATH to find node and npm,
 * and network settings. Everything else, including HOME and any CLI's own home variable, is replaced or left out, so an
 * install script cannot write to the computer's installs, settings or caches. npm's registry is not taken from the app: see
 * LIVE_TEST_NPM_REGISTRY_ENV.
 */
export const LIVE_TEST_ENV_PASSTHROUGH: readonly string[] = [
  'PATH', 'LANG', 'LC_ALL', 'TMPDIR',
  'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'no_proxy', 'all_proxy',
  'SSL_CERT_FILE', 'SSL_CERT_DIR', 'NODE_EXTRA_CA_CERTS',
];

/**
 * npm settings, as environment variables, that send every package of LIVE_TEST_UPDATER_CLIS to NPM_REGISTRY_URL, the
 * registry the update pill reads the latest version from (mirrored by NPM_REGISTRY_ENV in
 * scripts/remote-checks/cli-updater-fixture.js, which cli-updater-fixture.spec.ts keeps equal). An environment setting
 * outranks npm's settings files, but a file's registry for a package's scope (`@openai:registry=...`) outranks a plain
 * `registry` from anywhere, so each package's scope is pinned too. Whatever registry the app's environment or npm's
 * global settings name, the pill never offers an update that then installs another registry's latest.
 */
export const LIVE_TEST_NPM_REGISTRY_ENV: Readonly<Record<string, string>> = Object.fromEntries([
  ['npm_config_registry', NPM_REGISTRY_URL],
  ...LIVE_TEST_UPDATER_CLIS.flatMap((cli) => {
    const scope = CLI_UPDATE_SPECS[cli]?.npmPackage?.match(/^(@[^/]+)\//)?.[1];
    return scope ? [[`npm_config_${scope}:registry`, NPM_REGISTRY_URL]] : [];
  }),
]);

const HOME_FOLDER = 'home';

/**
 * The lock an update holds on its install's folder from its `started` receipt to its `finished` or `failed` one, and the
 * fixture script's `remove` takes before it deletes the folder (mirrored by UPDATE_LOCK in
 * scripts/remote-checks/cli-updater-fixture.js, which cli-updater-fixture.spec.ts keeps equal).
 *
 * Each holder publishes its own file, `<prefix><pid>.<random>`, written in full under a temporary name and then renamed, so
 * no one ever reads a half-written one. It then lists the folder: any other holder's file that is live (its process is
 * running and it is younger than `staleMs`, longer than any update can run, or the update group it names runs) means busy,
 * and it deletes its own and gives up; a stale one is deleted. Whichever of two holders lists second sees the other, so they never both go ahead (at worst
 * both give up, and the caller tries again). A stale file is deleted by its own unique name, so that can never delete a
 * file another holder has just published. So `remove` never deletes an install, or its receipts, under an update that is
 * still running, and an update never starts on an install that is being removed.
 *
 * The copy's lock also names, once its update has started, its process group (`group`; runLiveTestUpdateProcess), and stays
 * live while that group runs, even after the copy has stopped and however old the lock is: stopping a copy ends its update's
 * time limit, but npm's install scripts may still be writing in the install. Nothing is ever signalled on the strength of a
 * recorded group: a number handed out again can only make a lock look live a while longer, never stop a stranger.
 */
export const LIVE_TEST_UPDATE_LOCK = { prefix: 'update.lock.', staleMs: 15 * 60_000 } as const;

export interface LiveTestCliUpdater {
  cli: CliType;
  npmPackage: string;
  /** The npm prefix every install and update for this CLI is confined to. */
  prefix: string;
  /** The test-owned executable, inside `prefix`. */
  command: string;
  folder: string;
  installedVersion: string;
  /** Random, written by the fixture script's `install`: names this install, not its path. */
  installId: string;
}

/** An update that beginLiveTestUpdate started: the install, its private environment and the lock file it holds. */
export interface LiveTestUpdate {
  updater: LiveTestCliUpdater;
  env: NodeJS.ProcessEnv;
  lock: string;
  /** The version the install held when the update took its lock, read from the install itself. */
  beforeVersion: string;
  /**
   * The registry's latest when the update took its lock, checked to be newer than `beforeVersion`. A `finished` receipt
   * needs the package record to read back as exactly this, so it always shows an after version newer than its before one.
   */
  targetVersion: string;
  /** What to run: LIVE_TEST_NPM (found on `env`'s PATH only, never a plan's program) installing exactly `targetVersion`. */
  command: string;
  args: string[];
}

/**
 * Thrown by beginLiveTestUpdate, holding no lock, when the update would not install a newer package than the one npm already
 * installed: the caller reports the update skipped, never failed, and nothing was run.
 */
export class LiveTestUpdateSkipped extends Error {
  constructor(message: string, readonly beforeVersion: string | undefined) {
    super(message);
    this.name = 'LiveTestUpdateSkipped';
  }
}

export interface LiveTestUpdateReceipt {
  event: 'started' | 'finished' | 'failed' | 'skipped';
  /** Read from the install's own package record (what npm installed), as `afterVersion` is. */
  beforeVersion?: string;
  /** The registry's latest when the update took its lock: the exact version it installs. */
  targetVersion?: string;
  afterVersion?: string;
  /** What the install's executable says (its `--version`) once npm finished, which may differ from `afterVersion`. */
  executableVersion?: string;
  message?: string;
}

/** The live-test profile whose copy has been seen with a `cli-updater` folder in this run (see liveTestCliUpdaterMode). */
let optedInProfile: string | null = null;

/**
 * True when this is an owned live-test copy whose profile holds, or has held in this run, a `cli-updater` folder. Such a
 * copy updates only the installs it owns: a CLI without one is not updated at all, so an automatic pass cannot reach the
 * computer's installs. It stays so until the copy restarts, even once the folder is removed: an update the pill or the
 * automatic pass is still holding names only the CLI, and is planned again when it runs, so it must not then be planned
 * against the computer's install. Every read of an owned install asks this first (resolveLiveTestCliUpdater), so a copy
 * that has seen one is in this mode from then on: a version probe that found the install, whose plan is made only after the
 * fixture script removed the last one, still plans against no install rather than the computer's.
 */
export function liveTestCliUpdaterMode(): boolean {
  const profile = harnessLiveTestDataPath();
  if (!profile) return false;
  if (optedInProfile === profile) return true;
  if (resolveLiveTestOverrideFolder(UPDATER_FOLDER, 'test-owned CLI updater') === null) return false;
  optedInProfile = profile;
  return true;
}

/**
 * Why the automatic update pass must not run in this app, or null when it may. An owned live-test copy that is not in
 * liveTestCliUpdaterMode would update the computer's own installs, so it never auto-updates: its profile's saved
 * `cliUpdatePolicy` outlives its test-owned installs, which `remove` deletes and every start of the profile clears, so a
 * copy restarted with `auto` would otherwise update the shared CLIs at its first poll. Unreadable updater state blocks too.
 */
export function liveTestAutoUpdateBlock(): string | null {
  if (!harnessLiveTestDataPath()) return null;
  try {
    return liveTestCliUpdaterMode() ? null : 'this live-test copy has no test-owned CLI installs (cli-updater-fixture.js)';
  } catch (error) {
    return `this live-test copy's test-owned CLI installs cannot be read: ${error instanceof Error ? error.message : String(error)}`;
  }
}

/** The test-owned install of `cli`, or null when this copy has none. Present but unsafe or stale throws. */
export function resolveLiveTestCliUpdater(cli: CliType): LiveTestCliUpdater | null {
  if (!LIVE_TEST_UPDATER_CLIS.includes(cli) || !liveTestCliUpdaterMode()) return null;
  // Checked on every read, not only when the mode was first seen: an install in a folder others may write could be swapped.
  if (resolveLiveTestOverrideFolder(UPDATER_FOLDER, 'test-owned CLI updater') === null) return null;
  const folder = resolveLiveTestOverrideFolder(join(UPDATER_FOLDER, cli), `test-owned ${cli} install`);
  if (!folder) return null;
  const record = JSON.parse(readPlainFile(join(folder, FIXTURE_FILE))) as Partial<LiveTestCliUpdater> & { schemaVersion?: number };
  const npmPackage = CLI_UPDATE_SPECS[cli]?.npmPackage;
  if (record.schemaVersion !== 2 || record.cli !== cli || !npmPackage || record.npmPackage !== npmPackage
    || typeof record.installedVersion !== 'string' || typeof record.installId !== 'string' || !/^[0-9a-f]{16,}$/.test(record.installId)) {
    throw new Error(`Live-test ${cli} install record does not match this CLI; remove and install it again`);
  }
  const prefix = realpathSync(join(folder, 'install'));
  if (!isInside(folder, prefix) || prefix === folder) throw new Error(`Live-test ${cli} install must live inside its own folder`);
  const bin = join(prefix, 'node_modules', '.bin', CLI_REGISTRY[cli]?.command ?? cli);
  const command = realpathSync(bin);
  if (!isInside(prefix, command)) throw new Error(`Live-test ${cli} executable must live inside its own install`);
  return { cli, npmPackage, prefix, command: bin, folder, installedVersion: record.installedVersion, installId: record.installId };
}

/**
 * The environment of everything the copy runs from the install, its update and its version probe: the allow-listed
 * variables of `base` plus a private home inside the install's own folder (also the npm cache and every XDG folder), so
 * nothing the package's install scripts or the executable itself do reaches the computer's home, settings or accounts.
 * npm's registry is the update pill's (LIVE_TEST_NPM_REGISTRY_ENV); its PATH is liveTestToolPath's.
 */
export function liveTestCliEnv(updater: LiveTestCliUpdater, base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const home = join(updater.folder, HOME_FOLDER);
  if (!lstatOrNull(home)) mkdirSync(home, { mode: 0o700 });
  const stat = lstatSync(home);
  if (!stat.isDirectory() || (process.getuid && stat.uid !== process.getuid()) || (stat.mode & 0o022) !== 0) {
    throw new Error(`Live-test ${updater.cli} home must be a plain folder owned by this user and not writable by others`);
  }
  if (!isInside(updater.folder, realpathSync(home))) throw new Error(`Live-test ${updater.cli} home must live inside its own folder`);
  const env: NodeJS.ProcessEnv = {};
  for (const key of LIVE_TEST_ENV_PASSTHROUGH) if (base[key] !== undefined) env[key] = base[key];
  return {
    ...env,
    HOME: home,
    XDG_CONFIG_HOME: join(home, '.config'),
    XDG_DATA_HOME: join(home, '.local', 'share'),
    XDG_CACHE_HOME: join(home, '.cache'),
    XDG_STATE_HOME: join(home, '.local', 'state'),
    npm_config_cache: join(home, '.npm'),
    ...LIVE_TEST_NPM_REGISTRY_ENV,
    PATH: liveTestToolPath(updater, base),
  };
}

export const LIVE_TEST_NPM = 'npm';

/**
 * The PATH npm (and the node its launcher runs on) is found on: the app's, extended with the computer's home (buildCliPath),
 * less every relative folder and every one inside the test-owned installs' folder, whose contents the fixture and its
 * packages decide: an `npm` there (beside the CLI, or in the private home) never stands in for the computer's.
 */
function liveTestToolPath(updater: LiveTestCliUpdater, base: NodeJS.ProcessEnv): string {
  const root = dirname(updater.folder);
  const real = (entry: string): string => { try { return realpathSync(entry); } catch { return entry; } };
  return buildCliPath(base, process.platform).split(delimiter)
    .filter(entry => isAbsolute(entry) && !isInside(root, entry) && !isInside(root, real(entry)))
    .join(delimiter);
}

/**
 * What an update plan for `cli` may target in this app. `ownedOnly`: a live-test copy in updater mode, which updates only
 * `owned` (null: this CLI has no test-owned install, so it is not updated). `unusable`: the copy's install of it (or its
 * profile) is there but cannot be used, so nothing is updated, and never the computer's install in its place.
 */
export function liveTestUpdateTarget(cli: CliType): { ownedOnly: boolean; owned: LiveTestCliUpdater | null; unusable?: string } {
  try {
    const ownedOnly = liveTestCliUpdaterMode();
    return { ownedOnly, owned: ownedOnly ? resolveLiveTestCliUpdater(cli) : null };
  } catch (error) {
    return { ownedOnly: true, owned: null, unusable: `its test-owned install in this live-test copy cannot be used: ${error instanceof Error ? error.message : String(error)}` };
  }
}

/**
 * The only update this copy may run for `cli`: npm into the test-owned prefix, nothing global. A plan names `latest`; the
 * update itself names the exact version beginLiveTestUpdate checked is newer than the installed package.
 */
export function liveTestUpdateArgs(updater: LiveTestCliUpdater, version = 'latest'): string[] {
  return ['install', '--prefix', updater.prefix, `${updater.npmPackage}@${version}`];
}

/** A version a registry's `latest` may name and npm may be given as is (a release, or a prerelease with its tag); any other is skipped. */
const INSTALLABLE_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

/**
 * The update from the installed package `beforeVersion` to the registry's `latestVersion`, or why it must not run: only a
 * strictly newer package is installed. The update pill compares what the executable says, which can differ from what npm
 * installed, so this is decided again from the package record.
 */
function updateTarget(beforeVersion: string | undefined, latestVersion: string | null): { beforeVersion: string; version: string } | { refusal: string } {
  if (!latestVersion || !INSTALLABLE_VERSION.test(latestVersion)) {
    return { refusal: `the registry's latest version ${latestVersion ? `(${latestVersion}) is not one npm can be given` : 'could not be read'}, so an update could not be shown to install a newer package` };
  }
  if (!beforeVersion) return { refusal: 'its package record cannot be read, so an update could not be shown to install a newer package' };
  // Never ordered as text (compareSemverVersions' fallback), which could take a newer package for an older one.
  if (!parseSemver(beforeVersion)) return { refusal: `npm installed ${beforeVersion}, which is not a version that can be ordered, so an update could not be shown to install a newer package` };
  return isUpdateAvailable(beforeVersion, latestVersion)
    ? { beforeVersion, version: latestVersion }
    : { refusal: `npm already installed ${beforeVersion}, not older than the registry's latest (${latestVersion}), so an update would not install a newer package` };
}

/**
 * Re-reads the test-owned install and refuses any update that is not exactly the confined one: another program, another
 * prefix (the computer's global root, say), another package, or an install that was removed or replaced since the plan was
 * made (`installId`, the one the plan was made for). Returns the install the update will change.
 */
export function confineLiveTestUpdate(cli: CliType, args: readonly string[], installId: string | undefined): LiveTestCliUpdater {
  const updater = resolveLiveTestCliUpdater(cli);
  if (!updater) throw new Error(`Refusing to update ${cli}: this live-test copy has no test-owned install of it`);
  const expected = liveTestUpdateArgs(updater);
  if (args.length !== expected.length || args.some((arg, index) => arg !== expected[index])) {
    throw new Error(`Refusing to update ${cli}: the update does not target the test-owned install ${updater.prefix}`);
  }
  if (updater.installId !== installId) {
    throw new Error(`Refusing to update ${cli}: its test-owned install was removed or replaced after the update was planned`);
  }
  return updater;
}

/**
 * Starts the confined update of a plan: null when this is an ordinary update (not a live-test copy in updater mode),
 * otherwise the re-checked install, now locked against removal, the update's private environment, the exact npm command,
 * and a `started` receipt. The caller ends it with endLiveTestUpdate whatever happens. The mode outlives the removal of the
 * last install (see liveTestCliUpdaterMode), so a plan queued for an owned install is still confined, and refused.
 *
 * The install is checked again once locked: until then the fixture script could have removed it and installed another at
 * the same path, and the lock would then be on that one. Its version is read from the install only now, under the lock, so
 * the receipt states what this update started from, never what an earlier plan or update saw. An update that would not
 * install a package newer than that one (`latestVersion`, the registry's latest looked up afresh by the caller) writes a
 * `skipped` receipt and throws LiveTestUpdateSkipped, so no update ever downgrades a test-owned install or installs the same
 * package again; one that would installs exactly `latestVersion`, never whatever `latest` names by the time npm asks. A
 * receipt that cannot be written throws (releasing the lock): a live test depends on them, so nothing is installed without
 * its `started` one.
 */
export function beginLiveTestUpdate(
  plan: { cli: CliType; liveTestInstallId?: string },
  args: readonly string[],
  baseEnv: NodeJS.ProcessEnv,
  latestVersion: string | null,
): LiveTestUpdate | null {
  if (!liveTestCliUpdaterMode()) return null;
  const updater = confineLiveTestUpdate(plan.cli, args, plan.liveTestInstallId);
  const lock = acquireUpdateLock(updater);
  try {
    confineLiveTestUpdate(plan.cli, args, plan.liveTestInstallId);
    const env = liveTestCliEnv(updater, baseEnv);
    const beforeVersion = installedPackageVersion(updater);
    const target = updateTarget(beforeVersion, latestVersion);
    const record = (receipt: LiveTestUpdateReceipt): void => {
      try { recordLiveTestUpdateReceipt(updater, receipt); } catch (error) {
        throw new Error(`Refusing to update ${plan.cli}: its ${receipt.event} receipt could not be written, and a live test depends on it: ${error instanceof Error ? error.message : String(error)}`);
      }
    };
    if ('refusal' in target) {
      record({ event: 'skipped', beforeVersion, ...(latestVersion ? { targetVersion: latestVersion } : {}), message: target.refusal });
      throw new LiveTestUpdateSkipped(`${CLI_REGISTRY[plan.cli]?.displayName ?? plan.cli} is not updated: ${target.refusal}.`, beforeVersion);
    }
    record({ event: 'started', beforeVersion: target.beforeVersion, targetVersion: target.version });
    return { updater, env, lock, beforeVersion: target.beforeVersion, targetVersion: target.version, command: LIVE_TEST_NPM, args: liveTestUpdateArgs(updater, target.version) };
  } catch (error) {
    rmSync(lock, { force: true });
    throw error;
  }
}

/**
 * The update an app's CliUpdateService runs for a plan: null when this is an ordinary update, otherwise beginLiveTestUpdate
 * with the registry's latest looked up afresh (not from the update pill's cache), since the update installs exactly that.
 */
export async function startLiveTestUpdate(
  plan: { cli: CliType; liveTestInstallId?: string },
  args: readonly string[],
  baseEnv: NodeJS.ProcessEnv,
): Promise<LiveTestUpdate | null> {
  if (!liveTestCliUpdaterMode()) return null;
  return beginLiveTestUpdate(plan, args, baseEnv, await getCliLatestVersionService().resolveLatestVersion(plan.cli, true));
}

/**
 * Writes the update's last receipt and then releases its lock; never throws. A finished npm run is recorded `finished` only
 * when the install's own package record, read here under the lock the same way as its `beforeVersion` (beginLiveTestUpdate),
 * now holds exactly `targetVersion`; otherwise npm said it succeeded but the version it was asked for is not what is
 * installed, so the receipt is `failed` and `failure` says why, for the caller to report the update failed. What the
 * executable itself says is kept beside it as `executableVersion`. A last receipt that cannot be written is a `failure` too,
 * whatever npm did: the install may have changed with no record of it, so the update is never reported as done. Returns the
 * `afterVersion` recorded (undefined for a failed npm run, or when the record cannot be read).
 */
export function endLiveTestUpdate(
  update: LiveTestUpdate,
  receipt: { event: 'finished'; executableVersion?: string } | { event: 'failed'; message: string },
): { afterVersion?: string; failure?: string } {
  const afterVersion = receipt.event === 'finished' ? installedPackageVersion(update.updater) : undefined;
  const failure = receipt.event === 'finished' && afterVersion !== update.targetVersion
    ? `npm finished, but the test-owned install holds ${afterVersion ?? 'no readable package version'}, not ${update.targetVersion}, so the update did not install the version it was asked for`
    : undefined;
  if (failure) logger.warn('Live-test CLI update failed', { cli: update.updater.cli, error: failure });
  let receiptFailure: string | undefined;
  try {
    recordLiveTestUpdateReceipt(update.updater, {
      ...(failure ? { ...receipt, event: 'failed', message: failure } : receipt),
      beforeVersion: update.beforeVersion, targetVersion: update.targetVersion, ...(afterVersion ? { afterVersion } : {}),
    });
  } catch (error) {
    receiptFailure = `the update's ${failure ? 'failed' : receipt.event} receipt could not be written (${error instanceof Error ? error.message : String(error)}), so the test-owned install may have changed with no record of it`;
    logger.warn('Live-test update receipt not written', { cli: update.updater.cli, error: receiptFailure });
  }
  try {
    rmSync(update.lock, { force: true });
  } catch (error) {
    logger.warn('Live-test update lock not released', { cli: update.updater.cli, error: error instanceof Error ? error.message : String(error) });
  }
  const failures = [failure, receiptFailure].filter(Boolean).join('; ');
  return { ...(afterVersion ? { afterVersion } : {}), ...(failures ? { failure: failures } : {}) };
}

/** How long an update's processes get to end after SIGTERM before they are sent SIGKILL (the fixture script's STOP_GRACE_MS). */
const STOP_GRACE_MS = 3_000;
/** The most output an update may write before it is stopped (as the ordinary update's execFile `maxBuffer`). */
const MAX_UPDATE_OUTPUT = 10 * 1024 * 1024;

/**
 * Runs a test-owned install's update in a process group of its own, and settles only once no process of that group is left.
 * npm runs a package's install scripts as processes of their own, so stopping npm alone at the time limit would leave them
 * writing in the install's folder after endLiveTestUpdate released the lock, where the fixture script's `remove` could then
 * delete the folder under them. So the whole group is stopped (SIGTERM, then SIGKILL to whatever is left after
 * STOP_GRACE_MS) at the time limit, past MAX_UPDATE_OUTPUT, and when npm itself exits (anything it left running in its group).
 * The group is recorded in the update's lock as soon as it exists, so the lock stays live while the group runs even if the
 * copy is stopped meanwhile (see LIVE_TEST_UPDATE_LOCK). Rejects as execFile does, with `stdout` and `stderr`, when the
 * update fails or is stopped. Mac and Linux only, as is the fixture script that makes these installs.
 */
export function runLiveTestUpdateProcess(
  update: LiveTestUpdate,
  file: string,
  args: readonly string[],
  timeoutMs: number,
  platform: NodeJS.Platform,
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    if (platform === 'win32') {
      reject(new Error('Test-owned CLI installs are for a Mac or Linux live-test copy'));
      return;
    }
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let size = 0;
    let failure: string | null = null;
    let stopping: Promise<void> | null = null;
    let settled = false;
    let child: ChildProcess;
    const stop = (): Promise<void> => (stopping ??= stopProcessGroup(child.pid));
    const settle = (code: number | null, signal: NodeJS.Signals | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void stop().then(() => {
        const output = { stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
        if (failure === null && code === 0) { resolve(output); return; }
        const message = failure ?? `Command failed: ${[file, ...args].join(' ')}${output.stderr ? `\n${output.stderr}` : ''}`;
        reject(Object.assign(new Error(message), output, { code, signal }));
      });
    };
    try {
      // Not extended again (buildCliSpawnOptions), which would search the install's private home first.
      child = spawn(file, [...args], { env: update.env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      reject(error);
      return;
    }
    if (child.pid !== undefined) {
      try {
        recordUpdateGroup(update.lock, child.pid);
      } catch (error) {
        failure = `The update's process group could not be recorded in its lock, so it was stopped: ${error instanceof Error ? error.message : String(error)}`;
        void stop();
      }
    }
    const timer = setTimeout(() => {
      failure ??= `${file} ran past ${timeoutMs} ms, so it was stopped with everything it started`;
      void stop();
    }, timeoutMs);
    const collect = (into: Buffer[]) => (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_UPDATE_OUTPUT) {
        failure ??= `${file} wrote more than ${MAX_UPDATE_OUTPUT} bytes, so it was stopped with everything it started`;
        void stop();
        return;
      }
      into.push(chunk);
    };
    child.stdout?.on('data', collect(stdout));
    child.stderr?.on('data', collect(stderr));
    child.once('error', error => {
      failure ??= error.message;
      // Not started at all (no process to wait for): no `close` may follow.
      if (child.pid === undefined) settle(null, null);
    });
    // npm has ended: stop what it left in its group now, which also closes the output a leftover still held open (`close`
    // waits for that, and would otherwise wait for the time limit).
    child.once('exit', () => { void stop(); });
    child.once('close', (code, signal) => settle(code, signal));
  });
}

/**
 * Ends every process of the group led by `pid`: SIGTERM, then SIGKILL to whatever is left after STOP_GRACE_MS. Resolves once
 * none is left, or once what one SIGKILL could not end has had STOP_GRACE_MS more (it can no longer run any code). Resolves
 * at once when the group is already empty. Never rejects.
 */
async function stopProcessGroup(pid: number | undefined): Promise<void> {
  if (pid === undefined || pid <= 1) return;
  const waitWhileAlive = async (): Promise<void> => {
    for (let waited = 0; signalProcessGroup(pid, 0) && waited < STOP_GRACE_MS; waited += 50) await new Promise(done => setTimeout(done, 50));
  };
  if (!signalProcessGroup(pid, 'SIGTERM')) return;
  await waitWhileAlive();
  if (!signalProcessGroup(pid, 'SIGKILL')) return;
  await waitWhileAlive();
}

/**
 * Sends `signal` to the process group `pid` (0 sends nothing and only asks) and says whether any process of it was there to
 * take it. A process this user may not signal cannot be stopped from here, so it is not waited for either.
 */
function signalProcessGroup(pid: number, signal: NodeJS.Signals | 0): boolean {
  try { process.kill(-pid, signal); return true; } catch { return false; }
}

/**
 * Records in the update's lock the process group its update now runs in (see LIVE_TEST_UPDATE_LOCK), replacing the file
 * whole (written under a temporary name, then renamed over it), so a reader sees the old lock or the new one, both live.
 */
function recordUpdateGroup(lock: string, group: number): void {
  const temp = join(dirname(lock), `.${basename(lock)}.tmp`);
  try {
    writeFileSync(temp, `${JSON.stringify({ pid: process.pid, holder: 'app', group, at: new Date().toISOString() })}\n`, { flag: 'wx', mode: 0o600 });
    renameSync(temp, lock);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

/** Publishes this update's lock file and returns its path; throws, holding nothing, when another holder's lock is live. */
function acquireUpdateLock(updater: LiveTestCliUpdater): string {
  const name = `${LIVE_TEST_UPDATE_LOCK.prefix}${process.pid}.${randomBytes(6).toString('hex')}`;
  const lock = join(updater.folder, name);
  const temp = join(updater.folder, `.${name}.tmp`);
  try {
    writeFileSync(temp, `${JSON.stringify({ pid: process.pid, holder: 'app', at: new Date().toISOString() })}\n`, { flag: 'wx', mode: 0o600 });
    renameSync(temp, lock);
  } catch (error) {
    rmSync(temp, { force: true });
    // The folder went (the fixture script moved it away to delete it) between confining the update and locking it.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error(`Refusing to update ${updater.cli}: this live-test copy has no test-owned install of it`);
    throw error;
  }
  try {
    for (const entry of readdirSync(updater.folder)) {
      if (!entry.startsWith(LIVE_TEST_UPDATE_LOCK.prefix) || entry === name) continue;
      const holder = liveUpdateLockHolder(join(updater.folder, entry));
      if (holder !== null) throw new Error(`Refusing to update ${updater.cli}: its test-owned install is locked by ${holder} (being removed or updated)`);
      rmSync(join(updater.folder, entry), { force: true });
    }
  } catch (error) {
    rmSync(lock, { force: true });
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error(`Refusing to update ${updater.cli}: this live-test copy has no test-owned install of it`);
    throw error;
  }
  return lock;
}

/**
 * Who holds the lock file `file` (its process, while the lock is younger than `staleMs`, or the update process group it names
 * that still runs, at any age), or null when it is stale: neither runs, or it is unreadable.
 */
function liveUpdateLockHolder(file: string): string | null {
  try {
    const stat = lstatSync(file);
    if (!stat.isFile()) return null;
    const fd = openOwnPlainFile(file, constants.O_RDONLY, 'Live-test update lock');
    let text: string;
    try { text = readFileSync(fd, 'utf8'); } finally { closeSync(fd); }
    const lock = JSON.parse(text) as { pid?: unknown; group?: unknown };
    const fresh = Date.now() - stat.mtimeMs <= LIVE_TEST_UPDATE_LOCK.staleMs;
    if (fresh && isProcessId(lock.pid) && processAlive(lock.pid)) return `process ${lock.pid}`;
    if (isProcessId(lock.group) && processGroupAlive(lock.group)) return `the still-running update (process group ${lock.group}) of process ${String(lock.pid)}, which has stopped`;
    return null;
  } catch {
    return null;
  }
}

function isProcessId(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 1;
}

function processGroupAlive(group: number): boolean {
  try { process.kill(-group, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; }
}

/**
 * The version in the install's own package record (what npm installed), or undefined when it cannot be read. Read only
 * through real folders of this user's below the prefix, never a link, and from a plain file with no other name
 * (openOwnPlainFile), so it is never a version from outside the profile (the fixture script's installedVersion makes an equivalent
 * check). Others may write the record itself: npm writes it under the user's umask, and the install's folder is private.
 */
function installedPackageVersion(updater: LiveTestCliUpdater): string | undefined {
  try {
    let folder = updater.prefix;
    for (const part of ['node_modules', ...updater.npmPackage.split('/')]) {
      folder = join(folder, part);
      const stat = lstatSync(folder);
      if (!stat.isDirectory() || (process.getuid && stat.uid !== process.getuid())) return undefined;
    }
    const fd = openOwnPlainFile(join(folder, 'package.json'), constants.O_RDONLY, 'Live-test package record', { othersMayWrite: true });
    let text: string;
    try { text = readFileSync(fd, 'utf8'); } finally { closeSync(fd); }
    const record = JSON.parse(text) as { version?: unknown };
    return typeof record.version === 'string' ? record.version : undefined;
  } catch {
    return undefined;
  }
}

function processAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; }
}

/**
 * Appends one line to the install's receipts; throws when it cannot (the callers decide what that means for the update). The
 * executable is resolved only for the record: an update that failed may have left it missing, and that receipt matters most,
 * so a missing one is recorded as `binary: null` with the reason.
 */
function recordLiveTestUpdateReceipt(updater: LiveTestCliUpdater, receipt: LiveTestUpdateReceipt): void {
  let binary: string | null = null;
  let binaryError: string | undefined;
  try { binary = realpathSync(updater.command); } catch (error) {
    binaryError = error instanceof Error ? error.message : String(error);
  }
  const line = JSON.stringify({
    at: new Date().toISOString(),
    cli: updater.cli,
    npmPackage: updater.npmPackage,
    target: updater.prefix,
    binary,
    ...(binaryError ? { binaryError } : {}),
    ...receipt,
  });
  const fd = openOwnPlainFile(join(updater.folder, RECEIPTS_FILE), constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT, 'Live-test update receipts');
  try { writeFileSync(fd, `${line}\n`); } finally { closeSync(fd); }
}

/**
 * Probes the test-owned install of `cli` with the caller's own version probe, run in the install's private environment
 * (liveTestCliEnv), or null when the copy has none. The copy then sees only this install of that CLI, whatever else the
 * computer has on its PATH. An install folder that is there but unusable (half-removed, its executable gone, its record
 * damaged) is reported through `unusable` and never rejects: the CLI is then not installed, and the computer's own install
 * is never probed in its place. Not async itself, so a copy with no test-owned install adds no wait (and so no change in
 * ordering) to the caller.
 */
export function probeLiveTestOwnedInstall<T extends { installed: boolean; path?: string; version?: string }>(
  cli: CliType,
  probe: (command: string, env: NodeJS.ProcessEnv) => Promise<T>,
  unusable: (message: string) => T,
): Promise<T> | null {
  let owned: LiveTestCliUpdater | null;
  let env: NodeJS.ProcessEnv;
  try {
    owned = resolveLiveTestCliUpdater(cli);
    if (!owned) return null;
    env = liveTestCliEnv(owned, process.env);
  } catch (error) {
    const message = `The test-owned ${cli} install cannot be used: ${error instanceof Error ? error.message : String(error)}`;
    logger.warn('Live-test install unusable', { cli, error: message });
    return Promise.resolve(unusable(message));
  }
  const command = owned.command;
  return probe(command, env).then(info => (info.installed ? { ...info, path: command } : info));
}

/** The same probe as the install list a scan reports: only the owned install (none when it does not run or is unusable), or null when the copy has none. */
export function probeLiveTestOwnedInstalls(
  cli: CliType,
  probe: (command: string, env: NodeJS.ProcessEnv) => Promise<{ installed: boolean; path?: string; version?: string }>,
): Promise<CliInstall[]> | null {
  return probeLiveTestOwnedInstall(cli, probe, () => ({ installed: false }))
    ?.then(info => (info.installed ? [{ path: info.path!, version: info.version, installed: true }] : [])) ?? null;
}

function readPlainFile(file: string): string {
  const fd = openOwnPlainFile(file, constants.O_RDONLY, 'Live-test install record');
  try { return readFileSync(fd, 'utf8'); } finally { closeSync(fd); }
}

/**
 * Opens `file` in an install's folder, never through a link (nor waiting on a pipe), and checks the file it opened: a plain file with no other name
 * (a hard link is the same file as one outside the profile, which no path check can see; resolveStandIn in
 * src/main/app/live-test-context.ts makes the same check), owned by this user and not writable by others (`othersMayWrite`
 * lifts only that last rule). Throws otherwise.
 */
function openOwnPlainFile(file: string, flags: number, label: string, { othersMayWrite = false }: { othersMayWrite?: boolean } = {}): number {
  let fd: number;
  try { fd = openSync(file, flags | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ELOOP') throw new Error(`${label} must be a plain file, not a link`);
    throw error;
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || (process.getuid && stat.uid !== process.getuid()) || (!othersMayWrite && (stat.mode & 0o022) !== 0)) {
      throw new Error(`${label} must be a plain file with no other name, owned by this user${othersMayWrite ? '' : ' and not writable by others'}`);
    }
    return fd;
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

function isInside(parent: string, child: string): boolean {
  return child === parent || child.startsWith(`${parent}/`);
}

function lstatOrNull(file: string): ReturnType<typeof lstatSync> | null {
  try { return lstatSync(file); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}
