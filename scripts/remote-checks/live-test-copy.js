'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { getElectronBuilderArgs } = require('../localbuild');

const PROFILE_MARKER = '.aio-livetest-profile.json';
const PROFILE_MODES = ['dev', 'packaged'];
/**
 * The file prepareOwner publishes in a reused profile, `<prefix><pid>.<12 hex>`, before it checks whether anything there is
 * still in use and then clears `live-test-overrides`, and deletes once it has. cli-updater-fixture.js's `install` publishes
 * its half-made install first and only then looks for a live one (overridesBeingCleared), so whichever of the two looks
 * second sees the other: an install never starts in a folder a copy's start is about to delete. One whose process has
 * ended, or older than `staleMs`, is ignored.
 */
const CLEARING_OVERRIDES = { prefix: '.clearing-live-test-overrides.', staleMs: 10 * 60_000 };
const CLEARING_NAME = /^\.clearing-live-test-overrides\.(\d+)\.[0-9a-f]{12}$/;

function processAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
}

/** The process of a live CLEARING_OVERRIDES file in the profile `dataPath`, or null when there is none. */
function overridesBeingCleared(dataPath, alive = processAlive) {
  for (const entry of fs.readdirSync(dataPath)) {
    const pid = Number(CLEARING_NAME.exec(entry)?.[1]);
    if (!Number.isInteger(pid) || pid <= 0) continue;
    let stat = null;
    try { stat = fs.lstatSync(path.join(dataPath, entry)); } catch { /* deleted meanwhile */ }
    if (stat?.isFile() && Date.now() - stat.mtimeMs <= CLEARING_OVERRIDES.staleMs && alive(pid)) return pid;
  }
  return null;
}

/**
 * Whether a profile marker read back from a copy's data folder (canonical `dataPath`) is the one prepareOwner wrote for that
 * folder. With a `mode`, only a marker of that kind of copy counts; without one (fake-ollama.js, which serves either), any
 * marker prepareOwner can write.
 */
function isOwnProfileMarker(marker, dataPath, mode) {
  return marker?.schemaVersion === 1 && marker.dataPath === dataPath
    && (mode === undefined ? PROFILE_MODES.includes(marker.mode) : marker.mode === mode);
}

/**
 * Where an owned profile may live. Unix: /tmp/aio-lt-*. A native Windows copy (windows-copy.js) keeps its data in
 * <user profile>\.aio-devapps\data\aio-lt-*, the one folder remote-run.sh makes for them. src/main/app/live-test-context.ts
 * applies the same rule when the app starts.
 */
function isOwnedProfilePath(data, platform = process.platform, home = os.homedir()) {
  if (platform === 'win32') {
    const prefix = path.win32.join(home, '.aio-devapps', 'data', 'aio-lt-').toLowerCase();
    return path.win32.isAbsolute(data) && path.win32.normalize(data).toLowerCase().startsWith(prefix);
  }
  const resolved = path.resolve(data);
  return path.isAbsolute(data) && (resolved.startsWith('/tmp/aio-lt-') || resolved.startsWith(`${fs.realpathSync('/tmp')}/aio-lt-`));
}

function canonical(file) {
  if (process.platform === 'win32') {
    // Windows paths are case-insensitive, and /tmp does not exist there.
    const actual = fs.realpathSync(file);
    if (actual.toLowerCase() !== path.resolve(file).toLowerCase()) throw new Error('Live-test paths must be canonical, without symlinked children');
    return actual;
  }
  const resolved = path.resolve(file).replace(/^\/tmp(?=\/|$)/, fs.realpathSync('/tmp'));
  const actual = fs.realpathSync(file);
  if (actual !== resolved) throw new Error('Live-test paths must be canonical, without symlinked children');
  return actual;
}

function prepareOwner({ root, data, executablePath, mode, tree, port, codexPin }) {
  root = canonical(root);
  if (!PROFILE_MODES.includes(mode) || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(tree)
    || !Number.isInteger(port) || port < 1024 || port > 65535
    || (codexPin !== undefined && (mode !== 'dev' || !/^\d+\.\d+\.\d+$/.test(codexPin)))) throw new Error('Invalid live-test ownership');
  if (!isOwnedProfilePath(data)) {
    throw new Error(process.platform === 'win32'
      ? 'Live-test profile must be under .aio-devapps\\data\\aio-lt-' : 'Live-test profile must be under /tmp/aio-lt-');
  }
  const existed = fs.existsSync(data);
  if (!existed) {
    // Resolve ancestors before creating anything: a link below /tmp/aio-lt- may point into everyday state.
    let ancestor = path.dirname(data);
    while (!fs.existsSync(ancestor)) ancestor = path.dirname(ancestor);
    canonical(ancestor);
    fs.mkdirSync(data, { recursive: true, mode: 0o700 });
  }
  const dataPath = canonical(data);
  const marker = path.join(dataPath, PROFILE_MARKER);
  if (existed) {
    if (!fs.existsSync(marker)) throw new Error('Existing live-test profile is not owned by this runner');
    const previous = JSON.parse(fs.readFileSync(canonical(marker), 'utf8'));
    if (!isOwnProfileMarker(previous, dataPath, mode)) {
      throw new Error('Existing live-test profile belongs to a different mode or directory');
    }
  } else {
    fs.writeFileSync(marker, JSON.stringify({ schemaVersion: 1, mode, dataPath }), { mode: 0o600, flag: 'wx' });
  }
  for (const dir of [root, dataPath]) {
    if (process.getuid && fs.statSync(dir).uid !== process.getuid()) throw new Error('Live-test directory belongs to another user');
    // Windows has no permission bits: its folders under the user's profile are private to that user by inheritance.
    if (process.platform !== 'win32') fs.chmodSync(dir, 0o700);
  }
  executablePath = fs.realpathSync(executablePath);
  if (mode === 'packaged' && !executablePath.startsWith(`${root}${path.sep}`)) throw new Error('Package must be inside its owned copy');
  // A stand-in provider from an earlier run must not outlive that run in a reused profile. But a test-owned CLI install
  // (cli-updater-fixture.js) the last copy was still updating, or that an `install` or `remove` is still working on, is
  // left for that to finish: deleting it would pull the folder from under npm, and an install's receipts with it.
  // Announced first (CLEARING_OVERRIDES), so an `install` that starts after the check below refuses rather than run in a
  // folder deleted from under it.
  const overrides = path.join(dataPath, 'live-test-overrides');
  const updater = path.join(overrides, 'cli-updater');
  const clearing = path.join(dataPath, `${CLEARING_OVERRIDES.prefix}${process.pid}.${crypto.randomBytes(6).toString('hex')}`);
  fs.writeFileSync(clearing, '', { flag: 'wx', mode: 0o600 });
  try {
    let updaterStat = null;
    try { updaterStat = fs.lstatSync(updater); } catch { /* none (or `live-test-overrides` is not a folder) */ }
    if (updaterStat?.isDirectory()) {
      // Required here, not at the top: cli-updater-fixture.js requires this file.
      const inUse = require('./cli-updater-fixture').installsInUse(updater);
      if (inUse.length) {
        throw new Error(`Live-test profile is still in use: ${inUse[0].reason} (${inUse[0].folder}). Start the copy again once that has ended`);
      }
    }
    fs.rmSync(overrides, { recursive: true, force: true });
  } finally {
    fs.rmSync(clearing, { force: true });
  }
  // A recorded Codex pin binds the running copy to it and to the launcher this job made for it (live-test-context.ts), and
  // that launcher to this profile (codex-pin.js).
  const pin = codexPin
    ? { codexPin, codexPinLauncher: crypto.createHash('sha256').update(fs.readFileSync(path.join(root, 'codex-pin', 'bin', 'codex'))).digest('hex') }
    : {};
  const owner = { schemaVersion: 1, mode, tree, dataPath, executablePath, port, ...pin };
  fs.writeFileSync(path.join(root, 'livetest-owner.json'), JSON.stringify(owner), { mode: 0o600 });
  fs.writeFileSync(path.join(root, 'executable'), executablePath);
  fs.rmSync(path.join(root, 'runtime.json'), { force: true });
  return owner;
}

function readRuntime(root) {
  const owner = JSON.parse(fs.readFileSync(path.join(root, 'livetest-owner.json'), 'utf8'));
  const runtime = JSON.parse(fs.readFileSync(path.join(root, 'runtime.json'), 'utf8'));
  for (const key of ['schemaVersion', 'mode', 'tree', 'dataPath', 'executablePath', 'port', 'codexPin', 'codexPinLauncher']) {
    if (owner[key] !== runtime[key]) throw new Error(`Live-test runtime ${key} does not match its owner`);
  }
  if (runtime.ready !== true || runtime.isPackaged !== (owner.mode === 'packaged')
    || !Number.isInteger(runtime.pid) || runtime.pid <= 0) throw new Error('Owned live-test runtime is not ready');
  return runtime;
}

function packagedBuildArgs(output, identity) {
  return [...getElectronBuilderArgs('darwin').filter(arg => arg !== 'dmg'), '--dir', '--publish=never',
    '--config.forceCodeSigning=true', `--config.mac.identity=${identity}`, `--config.directories.output=${output}`];
}

/** npm list drops nested versions/paths through a linked node_modules root. Clone only into this owned copy. */
function materializePackageDependencies(root) {
  const target = path.join(root, 'repo', 'node_modules');
  if (!fs.lstatSync(target).isSymbolicLink()) return;
  const staged = path.join(root, 'repo', 'node_modules-packaging');
  try {
    fs.cpSync(fs.realpathSync(target), staged, {
      recursive: true, force: false, errorOnExist: true, verbatimSymlinks: true, mode: fs.constants.COPYFILE_FICLONE,
    });
    fs.unlinkSync(target);
    fs.renameSync(staged, target);
  } catch (error) {
    fs.rmSync(staged, { recursive: true, force: true });
    throw error;
  }
}

function buildPackage(root) {
  if (process.platform !== 'darwin') throw new Error('Packaged live tests require the test Mac');
  const { readInstalledCodeSigningIdentities, selectCodeSigningIdentity } = require('../sign-local-macos');
  const { verifyMacHelperIdentity } = require('../verify-macos-helper-identity');
  const { findAppBundle } = require('../localbuild-after-pack');
  // Inspect metadata only. Never export signing keys, bypass signing, install, publish or restart the everyday app.
  const identity = selectCodeSigningIdentity(readInstalledCodeSigningIdentities());
  materializePackageDependencies(root);
  const output = path.join(root, 'repo', 'release-livetest');
  const run = (args) => {
    const result = spawnSync('npm', args, { cwd: path.join(root, 'repo'), stdio: 'inherit' });
    if (result.error || result.status !== 0) throw new Error(`Live-test package command failed (${result.status ?? 'spawn'})`);
  };
  run(['run', 'build']);
  run(['run', 'electron:build', '--', ...packagedBuildArgs(output, identity.name)]);
  const bundle = findAppBundle(path.join(output, 'mac-arm64'));
  verifyMacHelperIdentity(bundle);
  const verified = spawnSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle], { encoding: 'utf8' });
  if (verified.error || verified.status !== 0) throw new Error('Packaged live-test signature verification failed');
  fs.writeFileSync(path.join(root, 'bundle'), bundle);
}

// Before the command below runs: prepareOwner requires cli-updater-fixture.js, which requires this file.
module.exports = { PROFILE_MARKER, CLEARING_OVERRIDES, overridesBeingCleared, isOwnProfileMarker, isOwnedProfilePath, canonical, prepareOwner, readRuntime, packagedBuildArgs, materializePackageDependencies };

if (require.main === module) {
  const [command, root, data, executablePath, mode, tree, port, codexPin = 'none'] = process.argv.slice(2);
  try {
    if (command === 'prepare') prepareOwner({ root, data, executablePath, mode, tree, port: Number(port), codexPin: codexPin === 'none' ? undefined : codexPin });
    else if (command === 'ready') process.stdout.write(`${JSON.stringify(readRuntime(root))}\n`);
    else if (command === 'package') buildPackage(root);
    else throw new Error('Unknown live-test copy command');
  } catch (error) {
    if (command !== 'ready') process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}
