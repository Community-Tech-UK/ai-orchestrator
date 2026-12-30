#!/usr/bin/env node
'use strict';
/**
 * One exact Codex CLI for one live-test copy, never the computer's own. `dev-app.js start --codex-pin <x.y.z>` makes the copy's
 * job run these steps on the copy's computer (scripts/remote-checks/remote-run.sh, `devapp-job`):
 *
 *   node scripts/remote-checks/codex-pin.js install <version> <copy folder>/codex-pin
 *       Installs only `@openai/codex@<version>` (scripts off, a private npm cache that is deleted afterwards) into that
 *       folder, refuses it unless the installed package and `--version` both read back as exactly that version, and writes
 *       a small launcher, `bin/codex`, that runs it with the Node that ran this script. Nothing outside the folder is
 *       written: no global install, no Codex home or sign-in, no shared worker install.
 *   node scripts/remote-checks/codex-pin.js readback <folder> <checkout>
 *       Runs after `npm run build:main`, which had `<folder>/bin` first on PATH: the build's protocol refresh therefore asked
 *       THIS executable. Reads back the executable's version and the protocol version compiled into the copy's `dist`,
 *       asks the same executable to regenerate the protocol and requires that to equal the checked-in snapshot, then prints
 *       one `AIO_CODEX_PIN_READBACK {...}` line. Exits 1 unless the executable and the compiled stamp are both the pin.
 *   node scripts/remote-checks/codex-pin.js place <folder> <data>
 *       Runs once the copy's profile is owned: copies the launcher to `<data>/live-test-overrides/codex-pin/codex`, only in the
 *       profile this job's own `livetest-owner.json` names with this pin, where the running copy looks for it first
 *       (src/main/app/live-test-context.ts `codexCommand`). The runner empties that folder on every start, so a
 *       pin never outlives the run it was made for.
 *   node scripts/remote-checks/codex-pin.js held <folder> <data> <checkout>
 *       Runs before any ready line, a join's included: exits 1 unless the copy would accept its launcher right now, asked
 *       of the copy's own built `live-test-context` (the same file, link, mode and issued-content rules as the running app),
 *       and that launcher still answers as the pin. The build's saved read-back alone says nothing about now.
 *
 * Refused: a version that is not three plain numbers; a folder that is not `codex-pin` inside the job folder whose checkout
 * holds this very script (`devapps/apps/<port>/repo`, as remote-run.sh lays out a copy), when that folder is private to this
 * user and records a development copy, its profile, its files and the pin; installing where a `codex-pin` already exists
 * (remote-run.sh empties it before every start, so the only folder this ever deletes is one it created in the same run); a
 * data folder without the live-test ownership marker, or one that another job owns; a link anywhere on the way to the
 * placed launcher.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { PROFILE_MARKER, isOwnProfileMarker, isOwnedProfilePath } = require('./live-test-copy');

const VERSION = /^\d+\.\d+\.\d+$/;
const READBACK_PREFIX = 'AIO_CODEX_PIN_READBACK ';
const PACKAGE = '@openai/codex';
/** The job folder this script belongs to: remote-run.sh runs it from the copy's own checkout, `<job>/repo`. */
const SCRIPT_JOB = path.resolve(__dirname, '..', '..', '..');
const TREE = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const INSTALL_LIMIT_MS = 5 * 60_000;
const COMMAND_LIMIT_MS = 120_000;
/** Plain path characters only: the launcher is a shell script, so nothing in a path may need quoting. */
const PLAIN_PATH = /^\/[A-Za-z0-9._/+@-]+$/;
const STAMP = /CODEX_APP_SERVER_PROTOCOL_VERSION = "(codex-cli \d+\.\d+\.\d+)"/;
const COMPILED_STAMP_FILE = path.join('dist', 'main', 'cli', 'adapters', 'codex', 'generated', 'app-server-protocol.gen.js');
const COMPILED_CONTEXT_FILE = path.join('dist', 'main', 'app', 'live-test-context.js');

class PinError extends Error {}

function assertVersion(version) {
  if (typeof version !== 'string' || !VERSION.test(version)) throw new PinError('the Codex version must be three plain numbers, such as 0.177.4');
  return version;
}

/** The Codex version remote-run.sh recorded for the copy this job folder belongs to; null if it is not such a folder. */
function jobPinVersion(job) {
  const record = name => fs.readFileSync(path.join(job, name), 'utf8').trim();
  try {
    const [port, apps, devapps] = job.split('/').reverse();
    if (!/^\d+$/.test(port) || apps !== 'apps' || devapps !== 'devapps') return null;
    const stat = fs.lstatSync(job);
    if (!stat.isDirectory() || (stat.mode & 0o077) !== 0 || (process.getuid && stat.uid !== process.getuid())) return null;
    if (record('mode') !== 'dev' || !isOwnedProfilePath(record('data')) || !TREE.test(record('tree'))) return null;
    const version = record('codex-pin-version');
    return VERSION.test(version) ? version : null;
  } catch {
    return null; // a record that cannot be read: not a copy's job folder
  }
}

/**
 * The folder must be `codex-pin` directly inside `job` (this script's own job folder; tests name another), and that job must
 * be a copy started with a pin (`version`, when given).
 */
function assertPinFolder(folder, { version, job = SCRIPT_JOB } = {}) {
  if (process.platform === 'win32') throw new PinError('a Codex pin is for a Mac or Linux copy');
  if (typeof folder !== 'string' || !PLAIN_PATH.test(folder) || folder.split('/').includes('..') || path.basename(folder) !== 'codex-pin') {
    throw new PinError('the pin folder must be an absolute plain path ending in /codex-pin');
  }
  if (path.dirname(folder) !== job) throw new PinError('the pin folder must sit in the job folder of the copy this script was checked out for');
  const recorded = jobPinVersion(job);
  if (!recorded) throw new PinError('the pin folder must sit inside the job folder of a live-test copy started with a Codex pin');
  if (version !== undefined && version !== recorded) throw new PinError(`this copy was started with Codex ${recorded}, not ${version}`);
  if (fs.realpathSync(job) !== job) throw new PinError('the copy folder must not be reached through a link');
  try {
    if (fs.lstatSync(folder).isSymbolicLink()) throw new PinError('the pin folder must not be a link');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  return folder;
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', timeout: COMMAND_LIMIT_MS, ...options });
  return { status: result.status, stdout: (result.stdout ?? '').trim(), stderr: (result.stderr ?? '').trim(), error: result.error };
}

function launcherPath(folder) { return path.join(folder, 'bin', 'codex'); }

function launcherVersion(launcher, runCommand = run) {
  const result = runCommand(launcher, ['--version']);
  if (result.error || result.status !== 0) throw new PinError(`the pinned Codex did not answer --version: ${result.error?.message ?? result.stderr.slice(0, 200)}`);
  return result.stdout;
}

function install(version, folder, deps = {}) {
  const runCommand = deps.run ?? run;
  const node = deps.node ?? process.execPath;
  assertVersion(version);
  assertPinFolder(folder, { version, job: deps.job });
  if (!PLAIN_PATH.test(node)) throw new PinError('the Node that runs this has a path with characters a launcher cannot hold');
  // Created here or not at all: an existing folder (or link) under that name is never written into or deleted.
  try {
    fs.mkdirSync(folder, { mode: 0o700 });
  } catch (error) {
    if (error.code === 'EEXIST') throw new PinError('the pin folder already exists; this installs only into a folder it creates, so it is left alone');
    throw error;
  }
  try {
    fs.mkdirSync(path.join(folder, 'bin'), { mode: 0o700 });
    fs.writeFileSync(path.join(folder, 'package.json'), '{"private":true}\n');
    const cache = path.join(folder, 'npm-cache');
    const installed = runCommand('npm', ['install', '--prefix', folder, '--no-save', '--no-audit', '--no-fund', '--ignore-scripts', '--loglevel=error', '--cache', cache, `${PACKAGE}@${version}`], {
      timeout: INSTALL_LIMIT_MS, env: { ...process.env, npm_config_update_notifier: 'false' },
    });
    fs.rmSync(cache, { recursive: true, force: true });
    if (installed.error || installed.status !== 0) throw new PinError(`npm could not install ${PACKAGE}@${version}: ${installed.error?.message ?? installed.stderr.slice(0, 400)}`);

    const packageRoot = path.join(folder, 'node_modules', ...PACKAGE.split('/'));
    const manifest = JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8'));
    if (manifest.version !== version) throw new PinError(`npm installed ${PACKAGE} ${manifest.version}, not ${version}`);
    const bin = typeof manifest.bin === 'string' ? manifest.bin : manifest.bin?.codex;
    const entry = bin ? fs.realpathSync(path.join(packageRoot, bin)) : null;
    if (!entry || !entry.startsWith(`${fs.realpathSync(folder)}${path.sep}`) || !PLAIN_PATH.test(entry)) throw new PinError('the installed package has no usable codex command inside the pin folder');

    const launcher = launcherPath(folder);
    fs.writeFileSync(launcher, `#!/bin/sh\nexec '${node}' '${entry}' "$@"\n`, { mode: 0o700 });
    fs.chmodSync(launcher, 0o700);
    const cli = launcherVersion(launcher, runCommand);
    if (cli !== `codex-cli ${version}`) throw new PinError(`the pinned Codex reads back as "${cli}", not codex-cli ${version}`);
    fs.writeFileSync(path.join(folder, 'pin.json'), `${JSON.stringify({ version, cli, entry })}\n`, { mode: 0o600 });
    // remote-run.sh runs `held` with this Node when it joins a copy, where no job has put one on PATH.
    fs.writeFileSync(path.join(folder, 'node-path'), `${node}\n`, { mode: 0o600 });
    return { version, cli, folder };
  } catch (error) {
    fs.rmSync(folder, { recursive: true, force: true });
    throw error;
  }
}

function readStamp(file, label) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { throw new PinError(`the copy has no ${label} to read the protocol version from`); }
  const stamp = STAMP.exec(text)?.[1];
  if (!stamp) throw new PinError(`the ${label} carries no protocol version`);
  return stamp;
}

function readback(folder, checkout, deps = {}) {
  const runCommand = deps.run ?? run;
  assertPinFolder(folder, { job: deps.job });
  const requested = JSON.parse(fs.readFileSync(path.join(folder, 'pin.json'), 'utf8')).version;
  assertVersion(requested);
  const cli = launcherVersion(launcherPath(folder), runCommand);
  const protocolStamp = readStamp(path.join(checkout, COMPILED_STAMP_FILE), 'built protocol file');
  // The same executable regenerates the protocol: it must equal the snapshot the copy was built from, so the copy's
  // protocol was produced by (or confirmed against) the very CLI the copy will run.
  const check = runCommand(process.execPath, [deps.tsx ?? require.resolve('tsx/cli', { paths: [checkout] }), 'scripts/generate-codex-app-server-protocol.ts', '--check'], {
    cwd: checkout, env: { ...process.env, PATH: `${path.join(folder, 'bin')}${path.delimiter}${process.env.PATH ?? ''}` },
  });
  const protocolCheck = check.status === 0 ? 'current' : 'stale';
  const expected = `codex-cli ${requested}`;
  const result = { requested, cli, protocolStamp, protocolCheck, matches: cli === expected && protocolStamp === expected && protocolCheck === 'current' };
  return { result, detail: check.status === 0 ? '' : (check.stderr || check.stdout).slice(0, 400) };
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

/** A folder on the way to the placed launcher: made here or already a real folder of this user's, checked before any write in it. */
function ownedDirectory(dir) {
  try { fs.mkdirSync(dir, { mode: 0o700 }); } catch (error) { if (error.code !== 'EEXIST') throw error; }
  const stat = fs.lstatSync(dir);
  if (!stat.isDirectory() || (process.getuid && stat.uid !== process.getuid())) {
    throw new PinError(`${path.basename(dir)} in the profile must be a real folder of this user's, not a link`);
  }
  return dir;
}

function place(folder, data, deps = {}) {
  assertPinFolder(folder, { job: deps.job });
  const launcher = launcherPath(folder);
  if (!fs.lstatSync(launcher).isFile()) throw new PinError('the pin has no launcher to place');
  const version = assertVersion(readJson(path.join(folder, 'pin.json'))?.version);
  if (typeof data !== 'string' || !isOwnedProfilePath(data)) throw new PinError('the data folder must be a live-test copy\'s own /tmp/aio-lt- folder');
  const dataPath = fs.realpathSync(data);
  // The marker says some live-test copy made this profile; this job's own record says which one is ours.
  if (!isOwnProfileMarker(readJson(path.join(dataPath, PROFILE_MARKER)), dataPath, 'dev')) {
    throw new PinError('the data folder does not hold this runner\'s live-test ownership marker');
  }
  const owner = readJson(path.join(path.dirname(folder), 'livetest-owner.json'));
  if (owner?.schemaVersion !== 1 || owner.mode !== 'dev' || owner.dataPath !== dataPath) throw new PinError('the data folder is not the profile this job owns');
  if (owner.codexPin !== version) throw new PinError(`this job's profile was not prepared for Codex ${version}`);
  const dir = ownedDirectory(path.join(ownedDirectory(path.join(dataPath, 'live-test-overrides')), 'codex-pin'));
  const target = path.join(dir, 'codex');
  // Removing and then creating exclusively never writes through a link left under that name.
  fs.rmSync(target, { force: true });
  fs.copyFileSync(launcher, target, fs.constants.COPYFILE_EXCL);
  fs.chmodSync(target, 0o700);
  return { target };
}

function held(folder, data, checkout, deps = {}) {
  const runCommand = deps.run ?? run;
  assertPinFolder(folder, { job: deps.job });
  const version = assertVersion(readJson(path.join(folder, 'pin.json'))?.version);
  const app = deps.app ?? require(path.join(checkout, COMPILED_CONTEXT_FILE));
  const ownerFile = path.join(path.dirname(folder), 'livetest-owner.json');
  // The copy's own start-up and resolver, so this can never accept a launcher the running app refuses.
  const context = app.initializeHarnessLiveTest({
    appDataPath: os.homedir(), isPackaged: false, execPath: readJson(ownerFile)?.executablePath,
    env: { AIO_LIVETEST: '1', AIO_LIVETEST_USER_DATA_PATH: data, AIO_LIVETEST_OWNER_FILE: ownerFile },
  });
  if (context?.codexPin !== version) throw new PinError(`this job's profile was not prepared for Codex ${version}`);
  const cli = launcherVersion(app.resolveLiveTestCodexPin(), runCommand);
  if (cli !== `codex-cli ${version}`) throw new PinError(`the placed Codex reads back as "${cli}", not codex-cli ${version}`);
  return { version, cli };
}

function main(argv, write) {
  const [action, first, second, third] = argv;
  try {
    if (action === 'install') {
      const { version, cli } = install(first, second);
      write(`codex-pin: installed ${PACKAGE}@${version} for this copy only; it reads back as ${cli}\n`);
    } else if (action === 'readback') {
      const { result, detail } = readback(first, second);
      write(`${READBACK_PREFIX}${JSON.stringify(result)}\n`);
      if (!result.matches) {
        write(`codex-pin: the pin ${result.requested} does not match: CLI ${result.cli}, built protocol ${result.protocolStamp}, regenerated protocol ${result.protocolCheck}${detail ? `: ${detail}` : ''}\n`);
        return 1;
      }
    } else if (action === 'place') {
      place(first, second);
      write('codex-pin: placed in the copy\'s profile\n');
    } else if (action === 'held') {
      held(first, second, third);
    } else {
      write('usage: codex-pin.js install <x.y.z> <copy folder>/codex-pin | readback <pin folder> <checkout> | place <pin folder> <data> | held <pin folder> <data> <checkout>\n');
      return 2;
    }
    return 0;
  } catch (error) {
    // Anything unexpected (a missing file, a bad record) is still a failed step with its reason, not a stack trace.
    write(`codex-pin: ${error.message}\n`);
    return 1;
  }
}

if (require.main === module) process.exitCode = main(process.argv.slice(2), text => process.stdout.write(text));

module.exports = { READBACK_PREFIX, PinError, assertVersion, assertPinFolder, install, readback, place, held, main, launcherPath };
