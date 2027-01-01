#!/usr/bin/env node
'use strict';
/**
 * A pinned OpenCode 2 and a scripted model for one live-test copy, on the copy's own computer (a Mac, or Linux). It exists
 * for checks about what OpenCode 2 does when a provider goes silent: the test computers carry OpenCode 1, and nothing else
 * in a copy can supply a 2.x without touching the machine's own install or profile.
 *
 *   node scripts/remote-checks/dev-app.js shell --port <p> 'node scripts/remote-checks/opencode-fixture.js <action> ...'
 *
 *   install [--opencode-version 2.5.1|2.0.18]
 *       Downloads the pinned platform package of OpenCode (2.5.1 unless another pinned version is named; @opencode/cli-<platform>,
 *       from the npm registry), refuses it unless its sha512 is the one pinned in this file, and unpacks only its one executable into
 *       `<data>/live-test-overrides/opencode-fixture/bin/`. Next to it goes a small launcher, `opencode`, that points
 *       OpenCode's four XDG folders (config, data, state, cache) at folders inside the fixture, turns off its own
 *       update and model-list fetches and gives it an empty model catalogue, then runs the executable. The running copy offers
 *       only that launcher as its OpenCode (src/main/app/live-test-context.ts `resolveLiveTestOpenCodeFixture`), so no
 *       OpenCode app, install or profile of the computer is used, and there is nothing to restart: the copy finds it on its
 *       next OpenCode start. Prints a receipt (version read back from the launcher, platform, folder).
 *   start [--listen-port 18795] [--hold-ms 330000] [--hold-requests 1] [--hold-compaction-ms <ms>] [--request-timeout-ms <ms>]
 *       Ends any OpenCode background service an earlier run left, writes OpenCode's global config in the fixture
 *       (`<fixture>/home/config/opencode/opencode.json`: the one enabled provider is `ltlocal`, with the models `ltlocal/scripted` and
 *       `ltlocal/scripted-b`, pointing at 127.0.0.1:<listen-port>; the working folder `<fixture>/work` stays empty) and starts a
 *       loopback model server in the background. It reports about one prompt token for every four characters of a request,
 *       so a client's context reading rises with the history and falls after a compaction. A
 *       message containing `LT:silent`
 *       makes the first --hold-requests requests that carry tools send the stream's headers and then nothing for --hold-ms
 *       (over OpenCode's own five-minute default timeout); every other request, a retry included, gets a short fixed reply.
 *       --request-timeout-ms writes OpenCode's provider `timeout` option, to shorten the wait; leave it out to test the
 *       default. --hold-compaction-ms <1000..900000> holds the FIRST compaction request (OpenCode's `/compact`, which sends
 *       a request whose last message starts "You MUST summarize the conversation above") the same way, so the client can
 *       cancel it while it is pending; every later compaction is answered at once. Without it a compaction request is
 *       answered at once too. Either way the reply is a summary in OpenCode's own template, so a compaction completes and
 *       its summary has text (any other reply makes OpenCode report the compaction as failed).
 *       Run the OpenCode session with `workingDirectory` set to the receipt's `workingDirectory` and `model: 'ltlocal/scripted'`.
 *       Refused while a server runs: `stop` it first to start again with other options.
 *   status
 *       Prints counts only (requests, held, how long each held request lasted before the client closed it, completed; the
 *       same for compactions: compactions, compactionHeld, compactionHeldClosedByClient, compactionHeldForMs; and
 *       summaryCarried, the turns whose request held the scripted compaction summary).
 *       Message content is never kept. Exit 1 when no server runs.
 *   acp-check
 *       Run after `start` (without --hold-compaction-ms). Drives the installed OpenCode over the Agent Client Protocol, the way the
 *       app's adapter reaches it, through the fixture's own launcher: starts `acp` in the working folder, reads the models it
 *       offers, sends one turn on each of `ltlocal/scripted` and `ltlocal/scripted-b` (switching with
 *       `session/set_config_option`), sends `/compact` as the only prompt text, then one more turn. Prints one receipt: the
 *       client's version, the models offered, and for every turn its stop reason, the kinds of update received, the number of answer characters (never the text), the statuses of any
 *       compaction marker and the number of other updates, plus the scripted model's own counts. After each selection the turn must also reach the model server
 *       under the selected model's name (its per-model request count rises), so a switch OpenCode ignored shows.
 *       `ok` is true only when both models were offered, every turn ended `end_turn`, the ordinary turns answered on the model
 *       selected, `/compact` sent no update but compaction markers (so no answer chunk, not even an empty one), none of them
 *       `failed`, while the model server saw a compaction request,
 *       and the turn after it answered with a request that carried the scripted summary. That last one is the proof that
 *       OpenCode applied the compaction: 2.0.18 ends a failed one like a successful one and sends no marker. Exits 1
 *       otherwise. The `acp` client ends with it, also when it could not be started.
 *   stop
 *       Ends the server, if one runs, and the fixture's OpenCode background service, and keeps the installation, so `start`
 *       can run again (for a second case, say).
 *   remove
 *       Ends the server, if one runs, and the fixture's OpenCode background service, then deletes the whole fixture folder:
 *       executable, launcher, OpenCode's own folders and logs. Run it in the check's clean-up.
 *
 * The launcher also gives OpenCode a home folder of its own inside the fixture (HOME as well as the four XDG folders), and an
 * empty model catalogue (`<fixture>/models.json`, `OPENCODE_MODELS_PATH`) in place of the built-in one. 2.0.18's `acp` takes a
 * folder's model list as soon as any model is usable: with the built-in catalogue that was its free online models, before it
 * had read the config, so the fixture's were not offered (every start on Linux, about 1 in 12 on a Mac). With nothing else
 * to take, it waits for the config's. The config is the global one because a project `opencode.json` in the working folder was
 * offered in only 1 of 3 starts of 2.0.18 from a stopped service, the global one in 3 of 3.
 *
 * OpenCode 2.0.18's `models` and `service` commands (a diagnostic) start a background service that outlives them; it keeps
 * its record in `<fixture>/home/state/opencode/service.json`, a folder of the fixture's, so it is never the machine's own
 * service. `start`, `stop` and `remove` end it, and only once the recorded process is shown to be that service: `ps` shows
 * the fixture's `bin/opencode serve --service`, and the system's record of the program it runs (`/proc/<pid>/exe`, or `lsof`
 * on a Mac) is that very file. They then signal that process themselves (SIGTERM, then SIGKILL), checking it again before
 * each signal. OpenCode's own `service stop` is never used, because it reads the record again. The record is read once, only
 * from inside the fixture (real folders from the copy's data folder down, and a plain file opened without following a link
 * or waiting on it), and after every wait the fixture folder is checked again from the data folder down before a signal is
 * sent. (`acp`
 * starts a private server and no service; neither does OpenCode 2.5.1.) Version 2.0.18 is below the app's own supported
 * minimum (2.0.30): the app refuses it by design, so it is for observations made over ACP. A server is only ended when its
 * command line names this script, this folder and the launch's nonce; the folder only goes when it is a real folder holding
 * this script's marker.
 *
 * Every action that changes the fixture (`install`, `start`, `stop`, `acp-check`, `remove`) holds its lock, `action.lock` naming the
 * process, so two of them never overlap on one fixture: a second one is refused while the first runs. A lock only ever
 * appears whole (written under a private name, then linked into place), so one whose process has gone, or whose text is not
 * a lock's, was left by a run that died and is taken over. `install` moves the folder into place with its lock already in it.
 * The folder an action locked is the one it works on: after every wait it must still be that same folder holding that same
 * lock file, so a marked folder put in its place (even a copy carrying the lock's text) is never changed, deleted or unlocked.
 * `install` downloads and unpacks only through files it opened when it took the lock, and the server `start` launches is
 * handed the locked folder's identity (`serve --held`), so neither writes into a folder put in its place either. OpenCode
 * itself (`acp-check`'s client, and `install`'s version read) reaches its folders by name, as any program does: `acp-check`
 * looks every quarter second and ends OpenCode and the check when the folder is no longer the locked one, so what OpenCode
 * can write into a folder put in its place is only what it writes before it is ended (a few seconds at most).
 *
 * Everything is refused unless AIO_DEV_USER_DATA_PATH (set by `dev-app.js shell`) is a live-test copy's profile: an owned
 * /tmp/aio-lt-<name> folder, a real folder of this user's, holding the profile marker dev-app writes. `start` and `acp-check`
 * also refuse a link or a file in place of `<fixture>/home`, of a folder in it that the launcher names, or of OpenCode's own
 * `opencode` folder in one of those (`acp-check`: of the working folder too); folders deeper than that are OpenCode's own and
 * are not checked. Before running the launcher, `acp-check` also requires the `bin` folder to be a real
 * folder, and the launcher and `bin/opencode` to be plain files of this user's with no other name. The server listens on
 * loopback only, ends by itself after 4 hours or within seconds of its owner record going, and sends nothing anywhere.
 */

const fs = require('fs');
const http = require('http');
const https = require('https');
const path = require('path');
const crypto = require('crypto');
const readline = require('readline');
const { execFile, spawn } = require('child_process');
const { PROFILE_MARKER, isOwnProfileMarker } = require('./live-test-copy');

const OWNED_DATA = /^\/tmp\/aio-lt-[A-Za-z0-9._-]{1,80}$/;
const LOOPBACK = '127.0.0.1';
/** The version `install` unpacks unless another pinned one is named. */
const VERSION = '2.5.1';
/** The pinned versions, each with the registry's own sha512 for that exact platform tarball (@opencode/cli-<platform>). */
const PACKAGES = {
  '2.5.1': {
    'darwin-arm64': 'sha512-MrYv7MmRl4WB5o2Vo/B4JrfRMR1pvb7ModuSb0uWBngZ8nS0ZxNKMsrTgKv/mcZEtIwAOXzNq6amQILneAsxVQ==',
    'darwin-x64': 'sha512-bZXX3uIV/1FHUwdE4nyiqDvD8d5o7CqGIKylB3TU5SxFA4C0dC1BnqBEP+N3t37Fv9T9ttv/oFI+gEQI1rrLGg==',
    'linux-x64': 'sha512-U0NG5ofVscMnoZoDas9NUfZ+6dDc26Tm1yhBBpcR2LioteLzy4dyKjxYVFTFjS0UinqiKLn0iJfbDzG4XUONjg==',
    'linux-arm64': 'sha512-2CZ0V0Fd5be4B1K+eh9B8UISg+LxifXlwsiOMGCCgZswYeqVrPLu7XbXA0+WYk/sAAC6sydUer8YJxoEJJwMpA==',
  },
  '2.0.18': {
    'darwin-arm64': 'sha512-GRJMkkyQKDPIJbYr2WtFTgK1Vb1p/4xrqxgXA/TLyJ1Tn5tK5hNOtbslUZgsktrEQD6TeT5bVZcjRLC41n+d/A==',
    'darwin-x64': 'sha512-w6TKuEob/XM+KzSZmmNL69P1DMvHN4LEfE9NfMwdUj5wPLXDqzz1yLOhAYEnFYW1LBAsV5Xo1giyvtpWz5vyzg==',
    'linux-x64': 'sha512-94dH7lwB+tpmzI1/NIfzFxLBIeshZSNtyx2sskL0C0kgYjMaiVMIHvQLYIECUOWSuVz5/dH/KPUIOGn7ML311g==',
    'linux-arm64': 'sha512-OjKG0staG+KRG9sNORb2vIPcfthMVk9RtCamU1vMWPquV70bQEYUM0JUT+t0A49eAc2H4lZWhqkpH2gpg87D+Q==',
  },
};
const REGISTRY = 'https://registry.npmjs.org';
const MAX_DOWNLOAD_BYTES = 600 * 1024 * 1024;
const DOWNLOAD_IDLE_MS = 60_000;
const OVERRIDES = 'live-test-overrides';
const FIXTURE = 'opencode-fixture';
const MARKER_FILE = '.opencode-fixture-folder';
const MARKER_TEXT = 'opencode-fixture live-test folder v1\n';
const OWNER_FILE = 'owner.json';
const LOCK_FILE = 'action.lock';
const DEFAULT_PORT = 18795;
const DEFAULT_HOLD_MS = 330_000;
const MAX_HOLD_MS = 900_000;
const LIFETIME_MS = 4 * 60 * 60_000;
const START_LIMIT_MS = 10_000;
const RECORD_CHECK_MS = 1_000;
/** OpenCode's service record is a few hundred bytes; anything far larger is not one and is not read. */
const MAX_SERVICE_RECORD_BYTES = 64 * 1024;
/** The longest a read of the server's counts takes, answered or not. */
const STATUS_LIMIT_MS = 3_000;
const STATUS_PATH = '/livetest/status';
const NONCE_PATTERN = /^[0-9a-f]{32}$/;
/** `serve --held`: the device and inode of the locked fixture folder, then of the lock file `start` holds there. */
const HELD_PATTERN = /^[0-9]{1,20}:[0-9]{1,20}:[0-9]{1,20}:[0-9]{1,20}$/;
const MODEL = 'ltlocal/scripted';
/** A second scripted model, so a check can switch models inside one session. */
const MODEL_B = 'ltlocal/scripted-b';
/** How long `acp-check` waits for OpenCode to answer one protocol request, and for one prompt turn. */
const ACP_STEP_MS = 60_000;
const ACP_TURN_MS = 120_000;
/** How often `acp-check` makes sure the fixture folder is still the one it locked while OpenCode runs in it. */
const FOLDER_WATCH_MS = 250;
/** The folders, under the fixture's `home`, that the launcher hands OpenCode. */
const HOME_FOLDERS = ['user', 'config', 'data', 'state', 'cache'];
/** How OpenCode's compaction request begins (its last user message; the same in 2.0.18 and 2.5.1); the scripted model recognises a compaction by it. */
const COMPACTION_PROMPT = /^\s*You MUST summarize the conversation above/;
/** A line only the scripted summary holds. A later request that carries it shows OpenCode put the summary into the session. */
const SUMMARY_MARK = 'Written by the live-test scripted model, not a real model.';
/** A reply in the template OpenCode demands for a compaction summary; any other text makes it report the compaction as failed. */
const COMPACTION_SUMMARY = [
  '## Objective', '- Live check of a scripted compaction.', '',
  '## Requirements', '- (none)', '',
  '## Decisions', '- (none)', '',
  '## Work State', '### Completed', '- Two scripted chat turns.', '', '### Active', '- (none)', '', '### Blocked', '- (none)', '',
  '## Next Move', '1. (none)', '',
  '## Relevant Files', '- (none)', '',
  '## Important Context', `- ${SUMMARY_MARK}`, '',
].join('\n');

class UsageError extends Error {}

function intOption(flag, value, min, max) {
  const number = /^[0-9]{1,9}$/.test(String(value)) ? Number(value) : Number.NaN;
  if (!Number.isInteger(number) || number < min || number > max) throw new UsageError(`${flag} takes a whole number from ${min} to ${max}`);
  return number;
}

/** The arguments of one action; throws a UsageError naming what is wrong. */
function parse(argv) {
  const [action, ...rest] = argv;
  if (!['install', 'start', 'status', 'stop', 'acp-check', 'remove', 'serve'].includes(action)) throw new UsageError('the action is install, start, status, stop, acp-check or remove');
  const options = { action, opencodeVersion: VERSION, listenPort: DEFAULT_PORT, holdMs: DEFAULT_HOLD_MS, holdRequests: 1, holdCompactionMs: null, requestTimeoutMs: null, dir: null, nonce: null, held: null };
  const takes = {
    install: ['--opencode-version'], status: [], stop: [], 'acp-check': [], remove: [],
    start: ['--listen-port', '--hold-ms', '--hold-requests', '--hold-compaction-ms', '--request-timeout-ms'],
    serve: ['--listen-port', '--hold-ms', '--hold-requests', '--hold-compaction-ms', '--dir', '--nonce', '--held'],
  }[action];
  for (let index = 0; index < rest.length; index += 2) {
    const flag = rest[index];
    const value = rest[index + 1];
    if (!takes.includes(flag)) throw new UsageError(`${flag} is not an option of ${action}`);
    if (value === undefined) throw new UsageError(`${flag} needs a value`);
    if (flag === '--opencode-version') {
      if (!Object.hasOwn(PACKAGES, value)) throw new UsageError(`--opencode-version takes one of ${Object.keys(PACKAGES).join(', ')}`);
      options.opencodeVersion = value;
    } else if (flag === '--listen-port') options.listenPort = intOption(flag, value, 1024, 65535);
    else if (flag === '--hold-ms') options.holdMs = intOption(flag, value, 1000, MAX_HOLD_MS);
    else if (flag === '--hold-requests') options.holdRequests = intOption(flag, value, 1, 5);
    else if (flag === '--hold-compaction-ms') options.holdCompactionMs = intOption(flag, value, 1000, MAX_HOLD_MS);
    else if (flag === '--request-timeout-ms') options.requestTimeoutMs = intOption(flag, value, 5000, 600_000);
    else if (flag === '--dir') options.dir = value;
    else if (flag === '--nonce') {
      if (!NONCE_PATTERN.test(value)) throw new UsageError('--nonce takes 32 hexadecimal characters');
      options.nonce = value;
    } else if (flag === '--held') {
      if (!HELD_PATTERN.test(value)) throw new UsageError('--held takes four whole numbers joined by colons');
      const [dirDev, dirIno, lockDev, lockIno] = value.split(':').map(Number);
      options.held = { dir: { dev: dirDev, ino: dirIno }, lock: { dev: lockDev, ino: lockIno } };
    }
  }
  if (action === 'serve' && (!options.dir || !options.nonce || !options.held)) throw new UsageError('serve is internal and needs --dir, --nonce and --held');
  return options;
}

function lstatOrNull(target) {
  try { return fs.lstatSync(target); } catch { return null; }
}

function isOwnRealFolder(target) {
  const stat = lstatOrNull(target);
  return Boolean(stat && stat.isDirectory() && !stat.isSymbolicLink() && (typeof process.getuid !== 'function' || stat.uid === process.getuid()));
}

/** The folder holding the fixture may be missing, but never a link, a file or someone else's: it is walked before anything is written below it. */
function assertOverridesSafe(paths) {
  if (lstatOrNull(paths.overrides) && !isOwnRealFolder(paths.overrides)) {
    throw new UsageError(`${paths.overrides} is not a real folder of this user's (a link or a file), so nothing under it was touched`);
  }
}

/**
 * Whether every folder the launcher hands OpenCode, and OpenCode's own `opencode` folder in each, is a real folder of this
 * user's all the way down from the fixture. A link anywhere on the way would take what is written there outside the copy.
 */
function unsafeHomeFolder(paths) {
  if (!isOwnRealFolder(paths.home)) return paths.home;
  for (const name of HOME_FOLDERS) {
    const folder = path.join(paths.home, name);
    if (!isOwnRealFolder(folder)) return folder;
    const own = path.join(folder, 'opencode');
    if (lstatOrNull(own) && !isOwnRealFolder(own)) return own;
  }
  return null;
}

function assertHomeSafe(paths) {
  const unsafe = unsafeHomeFolder(paths);
  if (unsafe) throw new UsageError(`${unsafe} is not a real folder of this user's (missing, a link or a file), so OpenCode was not run and nothing in it was changed`);
}

/** A plain file of this user's with no other name: not a link, and not the same file as one somewhere else. */
function isOwnPlainStat(stat) {
  return Boolean(stat && stat.isFile() && stat.nlink === 1 && (typeof process.getuid !== 'function' || stat.uid === process.getuid()));
}

/**
 * The first part of what running the launcher would execute that is not the fixture's own, or null: the launcher, the
 * `bin` folder, and the executable in it. A link or a second name there would run a program from outside the fixture.
 */
function unsafeExecutable(paths) {
  if (!isOwnRealFolder(paths.binDir)) return paths.binDir;
  return [paths.launcher, paths.bin].find(file => !isOwnPlainStat(lstatOrNull(file))) ?? null;
}

/** The copy's data folder and the fixture's paths. Refuses anything that is not an owned live-test copy's profile. */
function ownedPaths(data) {
  if (process.platform === 'win32') throw new UsageError('the OpenCode fixture is for a Mac or Linux copy');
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
  const dir = path.join(overrides, FIXTURE);
  const paths = {
    data, overrides, dir,
    marker: path.join(dir, MARKER_FILE), owner: path.join(dir, OWNER_FILE), lock: path.join(dir, LOCK_FILE), binDir: path.join(dir, 'bin'), bin: path.join(dir, 'bin', 'opencode'),
    launcher: path.join(dir, 'opencode'), work: path.join(dir, 'work'), serverDir: path.join(dir, 'server'), home: path.join(dir, 'home'),
    serviceRecord: path.join(dir, 'home', 'state', 'opencode', 'service.json'),
    configHome: path.join(dir, 'home', 'config'), config: path.join(dir, 'home', 'config', 'opencode', 'opencode.json'),
    out: path.join(dir, 'server', 'server.out'), err: path.join(dir, 'server', 'server.err'),
  };
  assertOverridesSafe(paths);
  return paths;
}

function isMarked(paths) {
  try { return fs.readFileSync(paths.marker, 'utf8') === MARKER_TEXT; } catch { return false; }
}

const sameFile = (stat, identity) => Boolean(stat && identity && stat.dev === identity.dev && stat.ino === identity.ino);

/**
 * This script's marked folder, checked from the copy's data folder down, so it can be asked again after a wait. While an action
 * holds the lock (`paths.held`) it must also be the very folder that was locked, still holding that lock file: a marked folder
 * put in its place, even a copy with the lock's text, is someone else's.
 */
function isFixtureFolder(paths) {
  if (!(isOwnRealFolder(paths.data) && isOwnRealFolder(paths.overrides) && isOwnRealFolder(paths.dir) && isMarked(paths))) return false;
  return !paths.held || (sameFile(lstatOrNull(paths.dir), paths.held.dir) && sameFile(lstatOrNull(paths.lock), paths.held.lock));
}

function isInstalled(paths) {
  try { return isFixtureFolder(paths) && fs.lstatSync(paths.launcher).isFile(); } catch { return false; }
}

/** After any wait: the folders must still be the installed fixture's, and nothing may be awaited between this and the writes it guards. */
function assertStillInstalled(paths) {
  if (!isInstalled(paths)) throw new UsageError(`${paths.dir} changed while this ran (it is no longer the installed fixture folder), so nothing in it was changed`);
}

function run(file, args, options = {}) {
  return new Promise(resolve => {
    const done = (error, stdout, stderr) => resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
    // A program that cannot be started (a sandbox refusing `ps`, say) is a failed run, not a crash. One over its time is
    // killed outright: a program may ignore the polite signal, and the caller holds the fixture's lock while it waits.
    try { execFile(file, args, { timeout: 30_000, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024, ...options }, done); } catch (error) { done(error, '', error.message); }
  });
}

/** True when `command` is this script serving for exactly this folder and launch, so a recycled process id is never ended. */
function namesOwnServer(command, dir, nonce) {
  const words = String(command).split(/\s+/);
  return String(command).includes(`${__filename} serve `) && words.includes(dir) && words.includes(nonce);
}

async function commandOf(pid) {
  const result = await run('ps', ['-o', 'command=', '-p', String(pid)]);
  return result.code === 0 ? result.stdout.trim() : null;
}

function readOwner(paths) {
  try {
    const record = JSON.parse(fs.readFileSync(paths.owner, 'utf8'));
    if (Number.isInteger(record.pid) && record.pid > 0 && Number.isInteger(record.port) && NONCE_PATTERN.test(String(record.nonce))) return record;
  } catch { /* none or unreadable */ }
  return null;
}

/** The recorded server when it is alive and really ours; null when there is none or the record is stale. */
async function liveServer(paths) {
  const record = readOwner(paths);
  if (!record) return null;
  const command = await commandOf(record.pid);
  return command && namesOwnServer(command, paths.dir, record.nonce) ? record : null;
}

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
}

function readLock(paths) {
  try { return fs.readFileSync(paths.lock, 'utf8'); } catch { return null; }
}

function newLockText() {
  return JSON.stringify({ pid: process.pid, token: crypto.randomBytes(16).toString('hex') });
}

/**
 * Publishes a whole lock or none: the text is written in full under a private name, then hard-linked to the lock's name, which
 * fails when a lock is there. So the lock's name never holds a partly written lock. Returns the lock file's identity, or null
 * when another lock is there.
 */
function claimLock(paths, text) {
  const temporary = `${paths.lock}.${crypto.randomBytes(8).toString('hex')}.tmp`;
  fs.writeFileSync(temporary, text, { mode: 0o600, flag: 'wx' }); // never an existing file, and never through a link
  try {
    const { dev, ino } = fs.lstatSync(temporary);
    fs.linkSync(temporary, paths.lock);
    return { dev, ino };
  } catch (error) {
    if (error.code === 'EEXIST') return null;
    throw error;
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

/**
 * Whether a lock still belongs to a running action: this process, or a live process of this script. A lock is only ever
 * published whole, so text that is not one (empty, cut short, not naming a process) was left by something that died.
 */
async function lockHeld(text) {
  let record;
  try { record = JSON.parse(text); } catch { return false; }
  if (!Number.isInteger(record?.pid) || record.pid <= 0) return false;
  if (record.pid === process.pid) return true;
  if (!pidAlive(record.pid)) return false;
  const command = await commandOf(record.pid);
  return command === null || command.includes(path.basename(__filename));
}

/**
 * Runs `action` holding the fixture's lock, so a start, stop or remove never overlaps another action on the same fixture. A lock
 * left by an action that died is taken over only while it is still the one judged: it is moved aside and compared, and a
 * lock that changed in between is put back.
 */
async function withFixtureLock(paths, action) {
  const busy = () => new UsageError('another install, start, stop, acp-check or remove is running on this fixture; wait for it to finish, then try again');
  const text = newLockText();
  let lock = claimLock(paths, text);
  if (!lock) {
    // The folder and the lock file judged, by identity, so the ones taken over after the wait are those very ones.
    const seenDir = lstatOrNull(paths.dir);
    const seenLock = lstatOrNull(paths.lock);
    const seen = readLock(paths);
    if (seen !== null) {
      if (await lockHeld(seen)) throw busy();
      if (!isFixtureFolder(paths) || !sameFile(lstatOrNull(paths.dir), seenDir)) throw new UsageError(`${paths.dir} changed while this ran, so its lock was left alone`);
      const aside = `${paths.lock}.${crypto.randomBytes(8).toString('hex')}`;
      try { fs.renameSync(paths.lock, aside); } catch { throw busy(); }
      const moved = (() => { try { return fs.readFileSync(aside, 'utf8'); } catch { return null; } })();
      if (moved !== seen || !sameFile(lstatOrNull(aside), seenLock)) {
        try { fs.linkSync(aside, paths.lock); } catch { /* another action holds it now */ }
        fs.rmSync(aside, { force: true });
        throw busy();
      }
      fs.rmSync(aside, { force: true });
    }
    lock = claimLock(paths, text);
    if (!lock) throw busy();
  }
  return holdingLock(paths, lock, action);
}

/**
 * Runs `action` while this process holds the lock file `lock` (its identity), then lets go of it. The folder holding that very
 * file is the one locked: from here until the end every fixture check also requires that folder and that lock file
 * (`isFixtureFolder`), so nothing is changed, deleted or unlocked in a folder put in its place.
 */
async function holdingLock(paths, lock, action) {
  const dir = lstatOrNull(paths.dir);
  if (!dir || !sameFile(lstatOrNull(paths.lock), lock)) {
    throw new UsageError(`${paths.dir} changed while this ran (its lock is not the one just taken), so nothing in it was changed`);
  }
  paths.held = { dir: { dev: dir.dev, ino: dir.ino }, lock };
  try {
    return await action();
  } finally {
    // Only this action's own lock, and only in the folder it locked (remove has deleted the folder along with it).
    if (isFixtureFolder(paths)) fs.rmSync(paths.lock, { force: true });
    paths.held = null;
  }
}

// ---------------------------------------------------------------------------------------------------------------- install

function launcherText() {
  return [
    '#!/bin/sh',
    '# Written by scripts/remote-checks/opencode-fixture.js: OpenCode on its own folders, inside this fixture.',
    'd="$(cd "$(dirname "$0")" && pwd -P)"',
    'export HOME="$d/home/user" XDG_CONFIG_HOME="$d/home/config" XDG_DATA_HOME="$d/home/data" XDG_STATE_HOME="$d/home/state" XDG_CACHE_HOME="$d/home/cache"',
    'export OPENCODE_DISABLE_AUTOUPDATE=1 OPENCODE_DISABLE_MODELS_FETCH=1 OPENCODE_DISABLE_LSP_DOWNLOAD=1',
    // An empty model catalogue in place of the built-in one, so the only models are the ones the fixture's config names.
    'export OPENCODE_MODELS_PATH="$d/models.json"',
    'exec "$d/bin/opencode" "$@"',
    '',
  ].join('\n');
}

/** Downloads `url` into the file open at `fd`, returning the sha512 of what arrived in npm's integrity form. Only a plain 200 answer counts. */
function downloadTarball(url, fd) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha512');
    let received = 0;
    const request = https.get(url, { headers: { accept: 'application/octet-stream' } }, response => {
      if (response.statusCode !== 200) {
        response.resume();
        reject(new Error(`the registry answered HTTP ${response.statusCode}`));
        return;
      }
      response.on('data', chunk => {
        received += chunk.length;
        if (received > MAX_DOWNLOAD_BYTES) { request.destroy(new Error('the download is larger than the pinned package can be')); return; }
        hash.update(chunk);
        // Written at once, so no write is still under way once this settles and the caller closes the descriptor.
        try {
          for (let done = 0; done < chunk.length;) done += fs.writeSync(fd, chunk, done);
        } catch (error) { request.destroy(error); }
      });
      response.on('error', reject);
      // Only a whole answer counts; one cut short ends with `close` and no `end`.
      response.on('end', () => { if (response.complete) resolve(`sha512-${hash.digest('base64')}`); });
      response.on('close', () => reject(new Error('the download was cut short')));
    });
    request.setTimeout(DOWNLOAD_IDLE_MS, () => request.destroy(new Error('the download stopped')));
    request.on('error', reject);
  });
}

const unmarked = paths => new UsageError(`${paths.dir} is not this script's folder (its marker is missing), so it was left alone`);

/** Deletes the fixture folder this action locked; only ever called while holding its lock. */
function deleteFixture(paths) {
  if (!isOwnRealFolder(paths.data)) throw new UsageError(`${paths.data} changed while this ran (it is no longer a real folder of this user's), so nothing was deleted`);
  assertOverridesSafe(paths);
  if (!isOwnRealFolder(paths.dir)) return;
  if (!isMarked(paths)) throw unmarked(paths);
  if (!isFixtureFolder(paths)) throw new UsageError(`${paths.dir} changed while this ran (it is no longer the folder this action locked), so nothing was deleted`);
  fs.rmSync(paths.dir, { recursive: true, force: true });
}

async function install({ options, paths, write, deps = {} }) {
  const version = options.opencodeVersion;
  const key = deps.platformKey ?? `${process.platform}-${process.arch}`;
  const pinnedIntegrity = PACKAGES[version]?.[key];
  if (!pinnedIntegrity) throw new UsageError(`there is no pinned OpenCode ${version} package for ${key}`);
  const integrity = deps.integrity ?? pinnedIntegrity;
  const already = () => new UsageError(`${paths.dir} is already there; run remove first`);
  assertOverridesSafe(paths);
  if (lstatOrNull(paths.dir)) throw already();
  // The data folder was checked in ownedPaths, so only this one level is ever made (another install may make it first).
  try { fs.mkdirSync(paths.overrides, { mode: 0o700 }); } catch (error) { if (error.code !== 'EEXIST') throw error; }
  assertOverridesSafe(paths);
  // The folder is built under a private name with its marker and this install's lock in it, then moved into place in one
  // step: it is never there unmarked or unlocked, so a remove, start or stop is refused while this install runs, and a
  // second install finds it there and stops.
  const staging = path.join(paths.overrides, `.${FIXTURE}-${crypto.randomBytes(8).toString('hex')}`);
  let lock;
  try {
    fs.mkdirSync(staging, { mode: 0o700 });
    fs.writeFileSync(path.join(staging, MARKER_FILE), MARKER_TEXT, { mode: 0o600, flag: 'wx' });
    fs.writeFileSync(path.join(staging, LOCK_FILE), newLockText(), { mode: 0o600, flag: 'wx' });
    const { dev, ino } = fs.lstatSync(path.join(staging, LOCK_FILE));
    lock = { dev, ino };
    fs.renameSync(staging, paths.dir); // fails when anything but an empty folder is there, and never follows a link
  } catch (error) {
    fs.rmSync(staging, { recursive: true, force: true });
    if (['EEXIST', 'ENOTEMPTY', 'ENOTDIR', 'EISDIR'].includes(error.code)) throw already();
    throw error;
  }
  return holdingLock(paths, lock, () => installHolding(paths, write, deps, { key, version, integrity }));
}

/**
 * Writes the package's one executable from the tarball open at `tarballFd` into the file open at `binFd`. `tar` reads and
 * writes only through those two (its input and output), never a path, so a folder put at the fixture's name meanwhile is
 * not written to.
 */
function unpackExecutable(tarballFd, binFd) {
  return new Promise(resolve => {
    let stderr = '';
    let child;
    try {
      child = spawn('tar', ['-xzOf', '-', 'package/bin/opencode'], { stdio: [tarballFd, binFd, 'pipe'], timeout: 120_000, killSignal: 'SIGKILL' });
    } catch (error) { resolve({ code: 1, stderr: error.message }); return; }
    child.stderr.on('data', chunk => { if (stderr.length < 4096) stderr += chunk; });
    child.once('error', error => resolve({ code: 1, stderr: error.message }));
    child.once('close', code => resolve({ code: code ?? 1, stderr }));
  });
}

async function installHolding(paths, write, deps, { key, version, integrity }) {
  const opened = [];
  try {
    // Made and opened in the step that bound the lock to this folder (nothing has been awaited since), so the download
    // and the unpacking write only into the locked folder, whatever is put at its name while they run.
    const { O_RDONLY, O_WRONLY, O_CREAT, O_EXCL, O_NOFOLLOW } = fs.constants;
    const tarball = path.join(paths.dir, 'download.tgz');
    const tarballOut = fs.openSync(tarball, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0o600);
    opened.push(tarballOut);
    const tarballIn = fs.openSync(tarball, O_RDONLY | O_NOFOLLOW); // its own position, from the start, for `tar`
    opened.push(tarballIn);
    fs.mkdirSync(paths.binDir, { mode: 0o700 });
    const binOut = fs.openSync(paths.bin, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0o700);
    opened.push(binOut);
    const name = `cli-${key}`;
    const url = `${REGISTRY}/@opencode/${name}/-/${name}-${version}.tgz`;
    write(`downloading ${name}@${version}\n`);
    const got = await (deps.download ?? downloadTarball)(url, tarballOut);
    if (got !== integrity) throw new Error(`the download's checksum is not the pinned one (${got}), so it was not unpacked`);
    const unpacked = await unpackExecutable(tarballIn, binOut);
    if (unpacked.code !== 0) throw new Error(`the package could not be unpacked: ${unpacked.stderr.trim().slice(0, 300)}`);
    fs.fchmodSync(binOut, 0o700);
    // Closed before anything runs it: Linux refuses to run a file still open for writing.
    opened.splice(0).forEach(fd => fs.closeSync(fd));
    // The download and unpacking were waits. Nothing below awaits until the files are made, so this check holds for all of them.
    assertStillFixture(paths);
    fs.rmSync(tarball, { force: true });
    for (const name of HOME_FOLDERS) fs.mkdirSync(path.join(paths.home, name), { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(paths.dir, 'models.json'), '{}\n', { mode: 0o600, flag: 'wx' });
    fs.writeFileSync(paths.launcher, launcherText(), { mode: 0o700, flag: 'wx' });
    fs.chmodSync(paths.launcher, 0o700);
    const read = await run(paths.launcher, ['--version'], { cwd: paths.dir });
    const reported = /(\d+\.\d+\.\d+)/.exec(read.stdout)?.[1];
    if (read.code !== 0 || reported !== version) throw new Error(`the installed OpenCode reported ${reported ?? 'no version'}, not ${version}`);
    assertStillInstalled(paths);
    write(`${JSON.stringify({ installed: true, version: reported, platform: key, launcher: paths.launcher })}\n`);
    return 0;
  } catch (error) {
    // Nothing half-installed stays behind, but only while the folder is still this install's (deleteFixture checks it is the
    // very folder this install locked).
    try { deleteFixture(paths); } catch { /* reported below */ }
    throw error;
  } finally {
    opened.forEach(fd => fs.closeSync(fd));
  }
}

// ---------------------------------------------------------------------------------------------------------------- server

const textOf = content => (Array.isArray(content) ? content.map(part => part?.text ?? '').join(' ') : String(content ?? ''));

/** The scripted model: counts and the held streams only, never a request's content. */
function createModelServer(options = {}) {
  const holdMs = options.holdMs ?? DEFAULT_HOLD_MS;
  const holdRequests = options.holdRequests ?? 1;
  const holdCompactionMs = options.holdCompactionMs ?? null;
  const log = options.log ?? (() => {});
  const held = [];
  const heldCompactions = [];
  const counts = {
    requests: 0, withTools: 0, held: 0, heldClosedByClient: 0, heldEndedByServer: 0, completed: 0,
    compactions: 0, compactionHeld: 0, compactionHeldClosedByClient: 0, compactionHeldEndedByServer: 0, summaryCarried: 0,
  };
  /** How many requests named each model (the model's name only, never a message), so a check can tell which model a turn really used. */
  const byModel = {};
  const timers = new Set();
  const snapshot = () => ({ ...counts, byModel: { ...byModel }, heldForMs: held.map(entry => entry.closedAfterMs), compactionHeldForMs: heldCompactions.map(entry => entry.closedAfterMs) });
  /** Sends the stream's headers and then nothing for `ms` (or until the client closes it), recording how long it lasted. */
  const holdStream = (res, ms, entries, names) => {
    const entry = { startedAt: Date.now(), closedAfterMs: null };
    entries.push(entry);
    log({ event: `${names.event}-started`, holdMs: ms });
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    res.flushHeaders();
    const timer = setTimeout(() => {
      timers.delete(timer);
      counts[names.ended] += 1;
      log({ event: `${names.event}-ended-by-server`, afterMs: Date.now() - entry.startedAt });
      res.end();
    }, ms);
    timers.add(timer);
    res.on('close', () => {
      if (!timers.delete(timer)) return;
      clearTimeout(timer);
      entry.closedAfterMs = Date.now() - entry.startedAt;
      counts[names.closed] += 1;
      log({ event: `${names.event}-closed-by-client`, afterMs: entry.closedAfterMs });
    });
  };
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', chunk => { if (raw.length < 64 * 1024 * 1024) raw += chunk; });
    req.on('end', () => {
      if (req.method === 'GET' && req.url === STATUS_PATH) {
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(snapshot()));
        return;
      }
      if (req.method !== 'POST' || !req.url.endsWith('/chat/completions')) { res.writeHead(404).end(); return; }
      let body;
      try { body = JSON.parse(raw); } catch { res.writeHead(400).end(); return; }
      counts.requests += 1;
      if (/^[A-Za-z0-9._-]{1,64}$/.test(String(body.model)) && (Object.hasOwn(byModel, body.model) || Object.keys(byModel).length < 8)) byModel[body.model] = (byModel[body.model] ?? 0) + 1;
      const messages = Array.isArray(body.messages) ? body.messages : [];
      const withTools = Array.isArray(body.tools) && body.tools.length > 0;
      const lastUser = [...messages].reverse().find(message => message.role === 'user');
      const lastText = textOf(lastUser?.content);
      const compaction = COMPACTION_PROMPT.test(lastText);
      if (withTools) counts.withTools += 1;
      if (compaction) counts.compactions += 1;
      else if (withTools && messages.some(message => textOf(message.content).includes(SUMMARY_MARK))) counts.summaryCarried += 1;
      if (compaction && holdCompactionMs !== null && counts.compactionHeld < 1) {
        counts.compactionHeld += 1;
        holdStream(res, holdCompactionMs, heldCompactions, { event: 'compaction-hold', ended: 'compactionHeldEndedByServer', closed: 'compactionHeldClosedByClient' });
        return;
      }
      if (withTools && counts.held < holdRequests && /LT:silent/.test(lastText)) {
        counts.held += 1;
        holdStream(res, holdMs, held, { event: 'hold', ended: 'heldEndedByServer', closed: 'heldClosedByClient' });
        return;
      }
      const text = compaction ? COMPACTION_SUMMARY : withTools ? 'OK.' : 'Live check';
      const base = { id: `lt-${Date.now()}`, object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: body.model };
      const send = (delta, finish, extra = {}) => res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta, finish_reason: finish }], ...extra })}\n\n`);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      send({ role: 'assistant', content: text }, null);
      // About four characters a token, so the client's context reading follows what it really sent: it falls after a compaction.
      const promptTokens = Math.ceil(raw.length / 4);
      send({}, 'stop', { usage: { prompt_tokens: promptTokens, completion_tokens: 10, total_tokens: promptTokens + 10 } });
      res.end('data: [DONE]\n\n');
      counts.completed += 1;
      log({ event: 'replied', withTools, compaction });
    });
  });
  return {
    server,
    counts: snapshot,
    close: () => { timers.forEach(clearTimeout); timers.clear(); server.closeAllConnections?.(); server.close(); },
  };
}

/**
 * Opens the server's log for appending, or null. The server folder must be a real folder of this user's and the log a
 * plain file of its own: a link there is never followed (O_NOFOLLOW), and a hard-linked, special or foreign file is refused.
 */
function openServerLog(paths) {
  if (!isOwnRealFolder(paths.serverDir)) return null;
  const { O_WRONLY, O_APPEND, O_CREAT, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
  let fd = null;
  try {
    fd = fs.openSync(paths.out, O_WRONLY | O_APPEND | O_CREAT | O_NOFOLLOW | O_NONBLOCK, 0o600);
    if (isOwnPlainStat(fs.fstatSync(fd))) return fd;
  } catch { /* a link, or not a file that can be opened */ }
  if (fd !== null) fs.closeSync(fd);
  return null;
}

/** Writes the owner record without following a link: a fresh temporary file (never an existing one) renamed into place. */
function writeOwner(paths, record) {
  const temporary = `${paths.owner}.tmp`;
  fs.rmSync(temporary, { force: true }); // a leftover, or a link: the link itself goes, never what it names
  fs.writeFileSync(temporary, JSON.stringify(record), { mode: 0o600, flag: 'wx' });
  fs.renameSync(temporary, paths.owner); // replaces whatever is at the name, a link included, without following it
}

/** The server process itself (`serve`, started by `start`). Resolves with an exit code when it ends. */
function serve(options, deps = {}) {
  // Only for a fixture this script installed inside an owned copy (the same checks as every other action,
  // from the copy's data folder down), with its own server folder and log: the record and logs it writes go nowhere else.
  // It must also be the very folder `start` locked, still holding that lock (`--held`), so a folder put in its place is not
  // written to.
  let paths = null;
  try {
    const data = path.dirname(path.dirname(options.dir));
    const candidate = ownedPaths(data);
    candidate.held = options.held;
    if (options.dir === candidate.dir && isInstalled(candidate)) paths = candidate;
  } catch { /* not a fixture folder of an owned copy */ }
  let logFd = paths ? openServerLog(paths) : null;
  if (logFd === null) return Promise.resolve(2);
  return new Promise(resolve => {
    const log = entry => {
      if (logFd === null) return;
      try { fs.writeSync(logFd, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`); } catch { /* the disk is full or the folder is going */ }
    };
    const model = createModelServer({ holdMs: options.holdMs, holdRequests: options.holdRequests, holdCompactionMs: options.holdCompactionMs, log });
    let finished = false;
    const finish = code => {
      if (finished) return;
      finished = true;
      log({ event: 'ended', code });
      clearInterval(check);
      clearTimeout(lifetime);
      model.close();
      fs.closeSync(logFd);
      logFd = null;
      resolve(code);
    };
    const ours = () => {
      const record = readOwner(paths);
      return Boolean(record && record.pid === process.pid && record.nonce === options.nonce);
    };
    let check = null;
    const lifetime = setTimeout(() => finish(0), deps.lifetimeMs ?? LIFETIME_MS);
    model.server.once('error', error => { log({ event: 'listen-failed', code: error.code }); finish(1); });
    model.server.listen(options.listenPort, LOOPBACK, () => {
      // Listening was a wait: the folders are checked again before the record is written into them.
      if (!isInstalled(paths) || !isOwnRealFolder(paths.serverDir)) { finish(2); return; }
      try {
        writeOwner(paths, { pid: process.pid, port: options.listenPort, nonce: options.nonce, startedAt: Date.now() });
      } catch { finish(1); return; }
      log({ event: 'listening', port: options.listenPort });
      // Once the record no longer names this process, nothing could find it to stop it, so it stops itself.
      check = setInterval(() => { if (!ours()) finish(0); }, deps.recordCheckMs ?? RECORD_CHECK_MS);
    });
  });
}

// ---------------------------------------------------------------------------------------------------------------- start / status / remove

function providerConfig(options) {
  const model = name => ({ name, tool_call: true, limit: { context: 200000, output: 8000 } });
  const provider = {
    npm: '@ai-sdk/openai-compatible',
    name: 'LT scripted stand-in',
    options: { baseURL: `http://${LOOPBACK}:${options.listenPort}/v1`, apiKey: 'placeholder', ...(options.requestTimeoutMs ? { timeout: options.requestTimeoutMs } : {}) },
    models: { scripted: model('scripted'), 'scripted-b': model('scripted-b') },
  };
  return { $schema: 'https://opencode.ai/config.json', enabled_providers: ['ltlocal'], model: MODEL, small_model: MODEL, provider: { ltlocal: provider } };
}

// ---------------------------------------------------------------------------------------------------------------- background service

/** After a wait: the fixture must still be this script's marked folder, from the copy's data folder down. */
function assertStillFixture(paths) {
  if (!isFixtureFolder(paths)) throw new UsageError(`${paths.dir} changed while this ran (it is no longer this script's folder), so nothing in it was run or signalled`);
}

/**
 * The service record OpenCode keeps in the fixture, or null. It is read only from inside the fixture: from the copy's data
 * folder down to the record's own folder every step must be a real folder of this user's, and the record a plain file of its
 * own, opened without following a link and without waiting (a pipe or other special file is never read). The folders are
 * checked again once it is open, and the name must still be that same file, so a link swapped in meanwhile is not read either.
 * A record anywhere else is not the fixture's, so nothing is known of a service and nothing is signalled.
 */
function readServiceRecord(paths) {
  assertStillFixture(paths);
  const stateFolder = path.dirname(paths.serviceRecord);
  const ownFolders = () => [paths.home, path.dirname(stateFolder), stateFolder].every(isOwnRealFolder);
  if (!ownFolders()) return null;
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
  let fd = null;
  try {
    fd = fs.openSync(paths.serviceRecord, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
    const opened = fs.fstatSync(fd);
    if (!isOwnPlainStat(opened) || opened.size > MAX_SERVICE_RECORD_BYTES) return null;
    assertStillFixture(paths);
    const named = lstatOrNull(paths.serviceRecord);
    if (!ownFolders() || !named || named.dev !== opened.dev || named.ino !== opened.ino) return null;
    const record = JSON.parse(fs.readFileSync(fd, 'utf8'));
    if (Number.isInteger(record?.pid) && record.pid > 1) return record;
  } catch (error) {
    if (error instanceof UsageError) throw error;
    /* none, a link, or unreadable */
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
  return null;
}

async function waitDead(pid, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (!pidAlive(pid)) return true;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  return !pidAlive(pid);
}

/**
 * True when `command` reads as this fixture's background service: the fixture's executable path (as given or with links
 * resolved), then `serve --service`, as the real one shows. A process chooses the name it shows, so this only picks which
 * processes are worth asking the system about (`runsFixtureExecutable`).
 */
function namesFixtureService(command, paths) {
  const names = [paths.bin];
  try { names.push(fs.realpathSync(paths.bin)); } catch { /* not there to resolve */ }
  const [program, ...args] = String(command).trim().split(/\s+/);
  return names.includes(program) && args[0] === 'serve' && args.includes('--service');
}

/** The device and inode of the program file `pid` is running, from the system's own record; null when that cannot be read. */
async function runningProgram(pid) {
  if (process.platform === 'linux') {
    try {
      const stat = fs.statSync(`/proc/${pid}/exe`);
      return { dev: stat.dev, ino: stat.ino };
    } catch { return null; }
  }
  // macOS: lsof lists the files mapped as program text; the first is the program itself.
  const listed = await run('/usr/sbin/lsof', ['-a', '-p', String(pid), '-d', 'txt', '-F', 'Di']);
  const dev = /^D(0x[0-9a-f]+)$/m.exec(listed.stdout)?.[1];
  const ino = /^i(\d+)$/m.exec(listed.stdout)?.[1];
  return dev && ino ? { dev: Number(dev), ino: Number(ino) } : null;
}

/** Whether `pid` is running the fixture's own installed executable file; null when the file or the process cannot be read. */
async function runsFixtureExecutable(pid, paths) {
  const running = await runningProgram(pid);
  // Read after the wait, from the copy's data folder down, and nothing is awaited between this and the caller's signal.
  assertStillFixture(paths);
  const installed = isOwnRealFolder(paths.binDir) ? lstatOrNull(paths.bin) : null;
  if (!running || !installed?.isFile()) return null;
  return running.dev === installed.dev && running.ino === installed.ino;
}

/**
 * Ends the OpenCode background service this fixture's launcher may have started (OpenCode 2.0.18's `models` and `service`
 * commands leave one running); true when one was ended. The record is read once, and only the process it named then is ever
 * signalled, and only once it is shown to be this fixture's service: its command line reads as one (`namesFixtureService`)
 * and the program it runs is the fixture's installed executable (`runsFixtureExecutable`). A record whose process is something
 * else is stale and left alone, and a process that cannot be checked is never touched (the folder is left in place instead).
 * OpenCode's own `service stop` is never used: it reads the record again, so what it ends would not be the process checked
 * here. Each signal comes after checking again that the process is still the fixture's service, in a fixture folder that is
 * still the locked one.
 */
async function endService(paths, deps = {}) {
  const record = readServiceRecord(paths);
  if (!record || !pidAlive(record.pid)) return false;
  const stuck = () => new Error(`the OpenCode background service (process ${record.pid}) would not end, or could not be checked, so the folder was left in place`);
  /** 'gone', 'ours', 'foreign' (the process id now belongs to something else) or 'unknown' (the system could not say). */
  const identify = async () => {
    if (!pidAlive(record.pid)) return 'gone';
    const command = await commandOf(record.pid);
    if (command !== null && !namesFixtureService(command, paths)) return 'foreign';
    const ours = command === null ? null : await runsFixtureExecutable(record.pid, paths);
    if (ours === null) return pidAlive(record.pid) ? 'unknown' : 'gone';
    return ours ? 'ours' : 'foreign';
  };
  let signalled = false;
  for (const [name, waitMs] of [['SIGTERM', deps.endWaitMs ?? 5000], ['SIGKILL', 3000]]) {
    const now = await identify();
    // Once it has been signalled, a process that is gone or has become something else means the service ended.
    if (now === 'gone' || now === 'foreign') return signalled;
    if (now === 'unknown') throw stuck();
    try { process.kill(record.pid, name); } catch { /* gone */ }
    signalled = true;
    if (await waitDead(record.pid, waitMs)) return true;
  }
  throw stuck();
}

async function start({ options, paths, write, deps = {} }) {
  if (!isInstalled(paths)) throw new UsageError('the OpenCode fixture is not installed in this copy; run install first');
  return withFixtureLock(paths, async () => {
    const existing = await liveServer(paths);
    if (existing) throw new UsageError(`the scripted model already runs on port ${existing.port}; run stop to start it again with other options, or status to read it`);
    // A background service left by an earlier run (OpenCode 2.0.18's `models`) is ended before its folders are recreated.
    await endService(paths, deps);
    // The lookups were waits. Nothing below awaits until the files are made, so this check holds for all of them.
    assertStillInstalled(paths);
    assertHomeSafe(paths);
    fs.rmSync(paths.owner, { force: true });
    fs.rmSync(paths.work, { recursive: true, force: true });
    fs.rmSync(paths.serverDir, { recursive: true, force: true });
    // Fresh folders, and files created only where nothing is (a link planted in between is refused, never followed).
    fs.mkdirSync(paths.work, { mode: 0o700 });
    fs.mkdirSync(paths.serverDir, { mode: 0o700 });
    // The provider goes in the fixture's global config folder; the working folder stays empty.
    fs.rmSync(path.dirname(paths.config), { recursive: true, force: true });
    fs.mkdirSync(path.dirname(paths.config), { mode: 0o700 });
    fs.writeFileSync(paths.config, `${JSON.stringify(providerConfig(options), null, 2)}\n`, { mode: 0o600, flag: 'wx' });
    const nonce = crypto.randomBytes(16).toString('hex');
    const out = fs.openSync(paths.out, 'ax', 0o600);
    const err = fs.openSync(paths.err, 'ax', 0o600);
    const { dir, lock } = paths.held;
    const child = (deps.spawn ?? spawn)(process.execPath, [
      __filename, 'serve', '--dir', paths.dir, '--nonce', nonce, '--held', [dir.dev, dir.ino, lock.dev, lock.ino].join(':'), '--listen-port', String(options.listenPort),
      '--hold-ms', String(options.holdMs), '--hold-requests', String(options.holdRequests),
      ...(options.holdCompactionMs === null ? [] : ['--hold-compaction-ms', String(options.holdCompactionMs)]),
    ], { detached: true, stdio: ['ignore', out, err] });
    fs.closeSync(out);
    fs.closeSync(err);
    child.unref();
    let exited = false;
    child.once('exit', () => { exited = true; });
    const deadline = Date.now() + (deps.startLimitMs ?? START_LIMIT_MS);
    let changed = false;
    while (Date.now() < deadline) {
      // Each pass follows a wait: the record is only taken from the folder this start locked.
      if (!isInstalled(paths)) { changed = true; break; }
      const record = readOwner(paths);
      if (record && record.nonce === nonce) {
        write(`${JSON.stringify({ running: true, port: record.port, model: MODEL, models: [MODEL, MODEL_B], workingDirectory: paths.work, holdMs: options.holdMs, holdRequests: options.holdRequests, holdCompactionMs: options.holdCompactionMs, requestTimeoutMs: options.requestTimeoutMs, endsWithin: '4 hours' })}\n`);
        return 0;
      }
      if (exited) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    // It never recorded itself here: end it if it is still there, so nothing runs that remove could not find.
    try { process.kill(-child.pid, 'SIGTERM'); } catch { /* gone */ }
    if (changed) throw new UsageError(`${paths.dir} changed while this ran (it is no longer the folder this start locked), so the scripted model it started was ended`);
    throw new Error(`the scripted model did not start on port ${options.listenPort} (is something else using it?)`);
  });
}

/**
 * The server's counts, or null. Settles within STATUS_LIMIT_MS whatever the other end does (no answer, or one cut off,
 * stalled or trickling), because `acp-check` reads them while it holds the lock and a client.
 */
function getStatus(port) {
  return new Promise(resolve => {
    let body = '';
    const request = http.get({ host: LOOPBACK, port, path: STATUS_PATH, signal: AbortSignal.timeout(STATUS_LIMIT_MS) }, response => {
      response.on('data', chunk => { body += chunk; });
    });
    request.on('error', () => {});
    // 'close' comes last however the exchange ended; an answer that was cut short does not parse.
    request.on('close', () => { try { resolve(JSON.parse(body)); } catch { resolve(null); } });
  });
}

async function status({ paths, write }) {
  const record = isInstalled(paths) ? await liveServer(paths) : null;
  const counts = record ? await getStatus(record.port) : null;
  if (!counts) { write(`${JSON.stringify({ running: false, installed: isInstalled(paths) })}\n`); return 1; }
  write(`${JSON.stringify({ running: true, port: record.port, ...counts })}\n`);
  return 0;
}

async function waitGone(pid, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if ((await commandOf(pid)) === null) return true;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  return (await commandOf(pid)) === null;
}

/** Ends the recorded server when it is this launch's own; true when one was ended. */
async function endServer(paths, deps) {
  const record = await liveServer(paths);
  if (!record) return false;
  process.kill(record.pid, 'SIGTERM');
  if (!(await waitGone(record.pid, deps.endWaitMs ?? 5000))) {
    // Checked again just before the signal: the process id must still be this launch's.
    const command = await commandOf(record.pid);
    if (command && namesOwnServer(command, paths.dir, record.nonce)) process.kill(record.pid, 'SIGKILL');
    if (!(await waitGone(record.pid, 3000))) throw new Error('the scripted model would not end, so the folder was left in place');
  }
  return true;
}

async function stop({ paths, write, deps = {} }) {
  if (!isInstalled(paths)) throw new UsageError('the OpenCode fixture is not installed in this copy, so there is nothing to stop');
  return withFixtureLock(paths, async () => {
    const serverEnded = await endServer(paths, deps);
    const serviceEnded = await endService(paths, deps);
    write(`${JSON.stringify({ stopped: true, serverEnded, serviceEnded, installed: isInstalled(paths) })}\n`);
    return 0;
  });
}

// ---------------------------------------------------------------------------------------------------------------- acp-check

/** A minimal Agent Client Protocol client over the launcher's `acp` command: newline-delimited JSON-RPC on its stdin and stdout. */
function openAcp(paths) {
  const child = spawn(paths.launcher, ['acp'], { cwd: paths.work, stdio: ['pipe', 'pipe', 'ignore'] });
  const pending = new Map();
  let nextId = 0;
  let updates = [];
  let ended = false;
  let failure = null;
  const send = message => { if (!ended) child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`); };
  readline.createInterface({ input: child.stdout }).on('line', line => {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    if (!message) return; // a line that is JSON but no message (`null`) must not end the check without its receipt
    if (message.method === 'session/update') { updates.push(message.params?.update ?? {}); return; }
    // A request from OpenCode (a permission, say) is not something this client does.
    if (message.method && message.id !== undefined) { send({ id: message.id, error: { code: -32601, message: 'not supported by the live-test client' } }); return; }
    const entry = pending.get(message.id);
    if (!entry) return;
    pending.delete(message.id);
    if (message.error) entry.reject(new Error(String(message.error.message ?? 'the request failed').slice(0, 200)));
    else entry.resolve(message.result ?? {});
  });
  child.stdin.on('error', () => {});
  const endAll = error => {
    ended = true;
    for (const entry of pending.values()) entry.reject(error);
    pending.clear();
  };
  // A client that cannot be started at all (not executable, or its folder gone) is an error event, not an exit.
  child.once('error', error => {
    failure = new Error(`OpenCode could not be started: ${error.code ?? error.message}`);
    endAll(failure);
  });
  const exited = new Promise(resolve => child.once('exit', () => {
    endAll(new Error('OpenCode ended before it answered'));
    resolve();
  }));
  const request = (method, params, ms = ACP_STEP_MS) => new Promise((resolve, reject) => {
    if (failure) { reject(failure); return; }
    const id = (nextId += 1);
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`${method} did not answer within ${ms} ms`)); }, ms);
    pending.set(id, { resolve: result => { clearTimeout(timer); resolve(result); }, reject: error => { clearTimeout(timer); reject(error); } });
    send({ id, method, params });
  });
  const take = () => { const taken = updates; updates = []; return taken; };
  const close = async () => {
    if (ended || failure) return;
    child.stdin.end();
    child.kill('SIGTERM');
    const gone = await Promise.race([exited.then(() => true), new Promise(resolve => setTimeout(() => resolve(false), 3000))]);
    if (!gone) { child.kill('SIGKILL'); await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 3000))]); }
  };
  return { request, take, close };
}

const compactionStatus = update => {
  const status = update._meta?.['opencode/compaction']?.status;
  return ['started', 'completed', 'failed'].includes(status) ? status : null;
};

/**
 * What one prompt turn showed: how it ended, which kinds of update arrived, how much answer text (never the text), the
 * status of any compaction marker (OpenCode 2.5.1 sends `started`, then `completed` or `failed`; 2.0.18 sends none), and
 * how many updates were something other than such a marker.
 */
function describeTurn(stopReason, updates) {
  return {
    stopReason,
    updateKinds: [...new Set(updates.map(update => update.sessionUpdate))],
    answerChars: updates.filter(update => update.sessionUpdate === 'agent_message_chunk').reduce((sum, update) => sum + String(update.content?.text ?? '').length, 0),
    compactionStatuses: updates.map(compactionStatus).filter(Boolean),
    otherUpdates: updates.filter(update => update.sessionUpdate !== 'session_info_update' || !compactionStatus(update)).length,
  };
}

async function acpCheck({ paths, write, deps = {} }) {
  if (!isInstalled(paths)) throw new UsageError('the OpenCode fixture is not installed in this copy; run install first');
  return withFixtureLock(paths, async () => {
    const record = await liveServer(paths);
    if (!record) throw new UsageError('the scripted model is not running in this copy; run start first');
    const turnMs = deps.turnMs ?? ACP_TURN_MS;
    const receipt = { ok: false, version: null, modelsOffered: [], turns: [], compact: null, afterCompact: null, modelServer: null, error: null };
    const before = await getStatus(record.port);
    // The lookups were waits. Nothing awaits between these checks and running OpenCode in the fixture's folders.
    assertStillInstalled(paths);
    assertHomeSafe(paths);
    const unsafe = unsafeExecutable(paths);
    if (unsafe) throw new UsageError(`${unsafe} is not this fixture's own (missing, a link or a second name of another file), so OpenCode was not run`);
    // A missing working folder is reported in the receipt (the client cannot start there); a link would run the session elsewhere.
    if (lstatOrNull(paths.work) && !isOwnRealFolder(paths.work)) throw new UsageError(`${paths.work} is not a real folder of this user's (a link or a file), so OpenCode was not run`);
    const acp = openAcp(paths);
    // OpenCode reaches the fixture's folders by name, so a folder put in place of the locked one while it runs would be
    // the one it uses: the check ends then, rather than report on a folder it no longer holds. The watch only looks now and
    // then, so the folder is asked once more just before the receipt is written.
    let changed = false;
    const watch = setInterval(() => {
      if (changed || isFixtureFolder(paths)) return;
      changed = true;
      void acp.close();
    }, deps.folderWatchMs ?? FOLDER_WATCH_MS);
    try {
      const init = await acp.request('initialize', { protocolVersion: 1, clientCapabilities: {} });
      receipt.version = typeof init.agentInfo?.version === 'string' ? init.agentInfo.version : null;
      const session = await acp.request('session/new', { cwd: paths.work, mcpServers: [] });
      const modelOption = (session.configOptions ?? []).find(option => option.id === 'model');
      receipt.modelsOffered = (modelOption?.options ?? []).map(option => String(option.value));
      if (![MODEL, MODEL_B].every(model => receipt.modelsOffered.includes(model))) throw new Error(`the installed OpenCode did not list both ${MODEL} and ${MODEL_B} (it listed ${receipt.modelsOffered.length} models)`);
      /** One prompt turn, with how the model server's counts rose during it (null when they could not be read). */
      const turn = async (text, countsOf) => {
        acp.take();
        const countedBefore = await getStatus(record.port);
        const result = await acp.request('session/prompt', { sessionId: session.sessionId, prompt: [{ type: 'text', text }] }, turnMs);
        const countedAfter = await getStatus(record.port);
        const rose = Object.fromEntries(Object.entries(countsOf).map(([name, read]) => [name, countedBefore && countedAfter ? read(countedAfter) - read(countedBefore) : null]));
        return { ...describeTurn(result.stopReason, acp.take()), ...rose };
      };
      for (const model of [MODEL, MODEL_B]) {
        const selection = await acp.request('session/set_config_option', { sessionId: session.sessionId, configId: 'model', value: model });
        const selected = (selection.configOptions ?? []).find(option => option.id === 'model')?.currentValue;
        if (selected !== undefined && selected !== model) throw new Error(`OpenCode did not switch to ${model} (it reports ${String(selected)})`);
        // The turn must reach the model server under this model's name: a selection OpenCode ignored would not.
        // A model the server never saw has no entry yet, which is zero requests.
        const name = model.slice(model.indexOf('/') + 1);
        receipt.turns.push({ model, ...await turn(`Say OK (${model}).`, { modelRequests: status => status.byModel?.[name] ?? 0 }) });
      }
      receipt.compact = await turn('/compact', { compactionRequests: status => status.compactions });
      // OpenCode 2.0.18 ends a failed compaction like a successful one. Only the next request carrying the summary tells them apart.
      receipt.afterCompact = await turn('Say OK once more.', { summaryCarried: status => status.summaryCarried });
    } catch (error) {
      receipt.error = error.message;
    } finally {
      clearInterval(watch);
      await acp.close();
    }
    const changedError = () => new UsageError(`${paths.dir} changed while this ran (it is no longer the folder this check locked), so OpenCode was ended and nothing is reported`);
    if (changed) throw changedError();
    // The model server's own counts, as they changed during this check (it may have served earlier ones).
    const after = await getStatus(record.port);
    // Asked after the last wait, with nothing awaited between this and writing the receipt: a folder swapped between two
    // looks of the watch, during the last turn or the waits since, must not get a receipt.
    if (!isFixtureFolder(paths)) throw changedError();
    const counted = after && before && Object.fromEntries(['requests', 'completed', 'compactions', 'summaryCarried'].map(name => [name, after[name] - before[name]]));
    receipt.modelServer = counted ?? null;
    const answered = turn => turn?.stopReason === 'end_turn' && turn.answerChars > 0;
    const notFailed = turn => !turn.compactionStatuses.includes('failed');
    receipt.ok = !receipt.error && receipt.turns.length === 2 && receipt.turns.every(turn => answered(turn) && turn.modelRequests >= 1)
      && receipt.compact?.stopReason === 'end_turn' && receipt.compact.otherUpdates === 0 && receipt.compact.compactionRequests >= 1 && notFailed(receipt.compact)
      && answered(receipt.afterCompact) && notFailed(receipt.afterCompact) && receipt.afterCompact.summaryCarried >= 1;
    write(`${JSON.stringify(receipt)}\n`);
    return receipt.ok ? 0 : 1;
  });
}

async function remove({ paths, write, deps = {} }) {
  assertOverridesSafe(paths);
  if (!lstatOrNull(paths.dir)) { write(`${JSON.stringify({ removed: false, reason: 'nothing there' })}\n`); return 0; }
  if (!isOwnRealFolder(paths.dir)) throw new UsageError(`${paths.dir} is not a real folder of this user's (a link or a file), so it was left alone`);
  // Checked before the lock is written into it; deleteFixture checks again after the waits.
  if (!isMarked(paths)) throw unmarked(paths);
  return withFixtureLock(paths, async () => {
    const serverEnded = await endServer(paths, deps);
    const serviceEnded = await endService(paths, deps);
    deleteFixture(paths);
    write(`${JSON.stringify({ removed: true, serverEnded, serviceEnded })}\n`);
    return 0;
  });
}

async function main(argv, env, write) {
  let options;
  try {
    options = parse(argv);
    if (options.action === 'serve') return await serve(options);
    const paths = ownedPaths(env.AIO_DEV_USER_DATA_PATH);
    const context = { options, paths, write };
    if (options.action === 'install') return await install(context);
    if (options.action === 'start') return await start(context);
    if (options.action === 'status') return await status(context);
    if (options.action === 'stop') return await stop(context);
    if (options.action === 'acp-check') return await acpCheck(context);
    return await remove(context);
  } catch (error) {
    write(`opencode-fixture.js: ${error.message}\n`);
    return error instanceof UsageError ? 2 : 1;
  }
}

module.exports = { parse, ownedPaths, namesOwnServer, createModelServer, serve, install, start, status, stop, acpCheck, remove, main, PACKAGES, VERSION, MARKER_TEXT };

if (require.main === module) {
  main(process.argv.slice(2), process.env, text => process.stdout.write(text)).then(code => { process.exitCode = code; });
}
