#!/usr/bin/env node
'use strict';
/**
 * A pinned OpenCode 2 and a scripted model for one live-test copy, on the copy's own computer (a Mac, or Linux). It exists
 * for checks about what OpenCode 2 does when a provider goes silent: the test computers carry OpenCode 1, and nothing else
 * in a copy can supply a 2.x without touching the machine's own install or profile.
 *
 *   node scripts/remote-checks/dev-app.js shell --port <p> 'node scripts/remote-checks/opencode-fixture.js <action> ...'
 *
 *   install
 *       Downloads the pinned platform package of OpenCode 2.5.1 (@opencode/cli-<platform>, from the npm registry), refuses it
 *       unless its sha512 is the one pinned in this file, and unpacks only its one executable into
 *       `<data>/live-test-overrides/opencode-fixture/bin/`. Next to it goes a small launcher, `opencode`, that points
 *       OpenCode's four XDG folders (config, data, state, cache) at folders inside the fixture and turns off its own
 *       update and model-list fetches, then runs the executable. The running copy offers only that launcher as its
 *       OpenCode (src/main/app/live-test-context.ts `resolveLiveTestOpenCodeFixture`), so no OpenCode app, install or profile
 *       of the computer is used, and there is nothing to restart: the copy finds it on its next OpenCode start. Prints a
 *       receipt (version read back from the launcher, platform, folder).
 *   start [--listen-port 18795] [--hold-ms 330000] [--hold-requests 1] [--hold-compaction-ms <ms>] [--request-timeout-ms <ms>]
 *       Writes `<fixture>/work/opencode.json` (the one enabled provider is `ltlocal`, model `ltlocal/scripted`, pointing at
 *       127.0.0.1:<listen-port>) and starts a loopback model server in the background. A message containing `LT:silent`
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
 *       Prints counts only (requests, held, how long each held request lasted before the client closed it, completed; and
 *       the same for compactions: compactions, compactionHeld, compactionHeldClosedByClient, compactionHeldForMs).
 *       Message content is never kept. Exit 1 when no server runs.
 *   stop
 *       Ends the server, if one runs, and keeps the installation, so `start` can run again (for a second case, say).
 *   remove
 *       Ends the server, if one runs, then deletes the whole fixture folder: executable, launcher, OpenCode's own folders
 *       and logs. Run it in the check's clean-up. A server is only ended when its command line names this script, this
 *       folder and the launch's nonce; the folder only goes when it is a real folder holding this script's marker.
 *
 * Every action that changes the fixture (`install`, `start`, `stop`, `remove`) holds its lock, `action.lock` naming the
 * process, so two of them never overlap on one fixture: a second one is refused while the first runs. A lock only ever
 * appears whole (written under a private name, then linked into place), so one whose process has gone, or whose text is not
 * a lock's, was left by a run that died and is taken over. `install` moves the folder into place with its lock already in it.
 *
 * Everything is refused unless AIO_DEV_USER_DATA_PATH (set by `dev-app.js shell`) is a live-test copy's profile: an owned
 * /tmp/aio-lt-<name> folder, a real folder of this user's, holding the profile marker dev-app writes. The server listens on
 * loopback only, ends by itself after 4 hours or within seconds of its owner record going, and sends nothing anywhere.
 */

const fs = require('fs');
const http = require('http');
const https = require('https');
const path = require('path');
const crypto = require('crypto');
const { execFile, spawn } = require('child_process');
const { PROFILE_MARKER, isOwnProfileMarker } = require('./live-test-copy');

const OWNED_DATA = /^\/tmp\/aio-lt-[A-Za-z0-9._-]{1,80}$/;
const LOOPBACK = '127.0.0.1';
const VERSION = '2.5.1';
/** The pinned platform packages: name and the registry's own sha512 for that exact tarball. */
const PACKAGES = {
  'darwin-arm64': { name: 'cli-darwin-arm64', integrity: 'sha512-MrYv7MmRl4WB5o2Vo/B4JrfRMR1pvb7ModuSb0uWBngZ8nS0ZxNKMsrTgKv/mcZEtIwAOXzNq6amQILneAsxVQ==' },
  'darwin-x64': { name: 'cli-darwin-x64', integrity: 'sha512-bZXX3uIV/1FHUwdE4nyiqDvD8d5o7CqGIKylB3TU5SxFA4C0dC1BnqBEP+N3t37Fv9T9ttv/oFI+gEQI1rrLGg==' },
  'linux-x64': { name: 'cli-linux-x64', integrity: 'sha512-U0NG5ofVscMnoZoDas9NUfZ+6dDc26Tm1yhBBpcR2LioteLzy4dyKjxYVFTFjS0UinqiKLn0iJfbDzG4XUONjg==' },
  'linux-arm64': { name: 'cli-linux-arm64', integrity: 'sha512-2CZ0V0Fd5be4B1K+eh9B8UISg+LxifXlwsiOMGCCgZswYeqVrPLu7XbXA0+WYk/sAAC6sydUer8YJxoEJJwMpA==' },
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
const STATUS_PATH = '/livetest/status';
const NONCE_PATTERN = /^[0-9a-f]{32}$/;
const MODEL = 'ltlocal/scripted';
/** How OpenCode 2.5.1's compaction request begins (its last user message); the scripted model recognises a compaction by it. */
const COMPACTION_PROMPT = /^\s*You MUST summarize the conversation above/;
/** A reply in the template OpenCode demands for a compaction summary; any other text makes it report the compaction as failed. */
const COMPACTION_SUMMARY = [
  '## Objective', '- Live check of a scripted compaction.', '',
  '## Requirements', '- (none)', '',
  '## Decisions', '- (none)', '',
  '## Work State', '### Completed', '- Two scripted chat turns.', '', '### Active', '- (none)', '', '### Blocked', '- (none)', '',
  '## Next Move', '1. (none)', '',
  '## Relevant Files', '- (none)', '',
  '## Important Context', '- Written by the live-test scripted model, not a real model.', '',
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
  if (!['install', 'start', 'status', 'stop', 'remove', 'serve'].includes(action)) throw new UsageError('the action is install, start, status, stop or remove');
  const options = { action, listenPort: DEFAULT_PORT, holdMs: DEFAULT_HOLD_MS, holdRequests: 1, holdCompactionMs: null, requestTimeoutMs: null, dir: null, nonce: null };
  const takes = {
    install: [], status: [], stop: [], remove: [],
    start: ['--listen-port', '--hold-ms', '--hold-requests', '--hold-compaction-ms', '--request-timeout-ms'],
    serve: ['--listen-port', '--hold-ms', '--hold-requests', '--hold-compaction-ms', '--dir', '--nonce'],
  }[action];
  for (let index = 0; index < rest.length; index += 2) {
    const flag = rest[index];
    const value = rest[index + 1];
    if (!takes.includes(flag)) throw new UsageError(`${flag} is not an option of ${action}`);
    if (value === undefined) throw new UsageError(`${flag} needs a value`);
    if (flag === '--listen-port') options.listenPort = intOption(flag, value, 1024, 65535);
    else if (flag === '--hold-ms') options.holdMs = intOption(flag, value, 1000, MAX_HOLD_MS);
    else if (flag === '--hold-requests') options.holdRequests = intOption(flag, value, 1, 5);
    else if (flag === '--hold-compaction-ms') options.holdCompactionMs = intOption(flag, value, 1000, MAX_HOLD_MS);
    else if (flag === '--request-timeout-ms') options.requestTimeoutMs = intOption(flag, value, 5000, 600_000);
    else if (flag === '--dir') options.dir = value;
    else if (flag === '--nonce') {
      if (!NONCE_PATTERN.test(value)) throw new UsageError('--nonce takes 32 hexadecimal characters');
      options.nonce = value;
    }
  }
  if (action === 'serve' && (!options.dir || !options.nonce)) throw new UsageError('serve is internal and needs --dir and --nonce');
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
    launcher: path.join(dir, 'opencode'), work: path.join(dir, 'work'), serverDir: path.join(dir, 'server'),
    out: path.join(dir, 'server', 'server.out'), err: path.join(dir, 'server', 'server.err'),
  };
  assertOverridesSafe(paths);
  return paths;
}

function isMarked(paths) {
  try { return fs.readFileSync(paths.marker, 'utf8') === MARKER_TEXT; } catch { return false; }
}

/** This script's marked folder, checked from the copy's data folder down, so it can be asked again after a wait. */
function isFixtureFolder(paths) {
  return isOwnRealFolder(paths.data) && isOwnRealFolder(paths.overrides) && isOwnRealFolder(paths.dir) && isMarked(paths);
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
    // A program that cannot be started (a sandbox refusing `ps`, say) is a failed run, not a crash.
    try { execFile(file, args, { timeout: 30_000, maxBuffer: 1024 * 1024, ...options }, done); } catch (error) { done(error, '', error.message); }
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
 * fails when a lock is there. So the lock's name never holds a partly written lock.
 */
function claimLock(paths, text) {
  const temporary = `${paths.lock}.${crypto.randomBytes(8).toString('hex')}.tmp`;
  fs.writeFileSync(temporary, text, { mode: 0o600, flag: 'wx' }); // never an existing file, and never through a link
  try {
    fs.linkSync(temporary, paths.lock);
    return true;
  } catch (error) {
    if (error.code === 'EEXIST') return false;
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
  const busy = () => new UsageError('another install, start, stop or remove is running on this fixture; wait for it to finish, then try again');
  const text = newLockText();
  if (!claimLock(paths, text)) {
    const seen = readLock(paths);
    if (seen !== null) {
      if (await lockHeld(seen)) throw busy();
      if (!isFixtureFolder(paths)) throw new UsageError(`${paths.dir} changed while this ran, so its lock was left alone`);
      const aside = `${paths.lock}.${crypto.randomBytes(8).toString('hex')}`;
      try { fs.renameSync(paths.lock, aside); } catch { throw busy(); }
      const moved = (() => { try { return fs.readFileSync(aside, 'utf8'); } catch { return null; } })();
      if (moved !== seen) {
        try { fs.linkSync(aside, paths.lock); } catch { /* another action holds it now */ }
        fs.rmSync(aside, { force: true });
        throw busy();
      }
      fs.rmSync(aside, { force: true });
    }
    if (!claimLock(paths, text)) throw busy();
  }
  return holdingLock(paths, text, action);
}

/** Runs `action` while this process holds the lock `text`, then lets go of it. */
async function holdingLock(paths, text, action) {
  try {
    return await action();
  } finally {
    // Only this action's own lock, and only in the folder it checked (remove has deleted the folder along with it).
    if (isFixtureFolder(paths) && readLock(paths) === text) fs.rmSync(paths.lock, { force: true });
  }
}

// ---------------------------------------------------------------------------------------------------------------- install

function launcherText() {
  return [
    '#!/bin/sh',
    '# Written by scripts/remote-checks/opencode-fixture.js: OpenCode on its own folders, inside this fixture.',
    'd="$(cd "$(dirname "$0")" && pwd -P)"',
    'export XDG_CONFIG_HOME="$d/home/config" XDG_DATA_HOME="$d/home/data" XDG_STATE_HOME="$d/home/state" XDG_CACHE_HOME="$d/home/cache"',
    'export OPENCODE_DISABLE_AUTOUPDATE=1 OPENCODE_DISABLE_MODELS_FETCH=1 OPENCODE_DISABLE_LSP_DOWNLOAD=1',
    'exec "$d/bin/opencode" "$@"',
    '',
  ].join('\n');
}

/** Downloads `url` to `file`, returning the sha512 of what arrived in npm's integrity form. Only a plain 200 answer counts. */
function downloadTarball(url, file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha512');
    let received = 0;
    const request = https.get(url, { headers: { accept: 'application/octet-stream' } }, response => {
      if (response.statusCode !== 200) {
        response.resume();
        reject(new Error(`the registry answered HTTP ${response.statusCode}`));
        return;
      }
      const out = fs.createWriteStream(file, { flags: 'wx', mode: 0o600 });
      response.on('data', chunk => {
        received += chunk.length;
        if (received > MAX_DOWNLOAD_BYTES) { request.destroy(new Error('the download is larger than the pinned package can be')); return; }
        hash.update(chunk);
      });
      response.on('error', reject);
      out.on('error', reject);
      out.on('finish', () => resolve(`sha512-${hash.digest('base64')}`));
      response.pipe(out);
    });
    request.setTimeout(DOWNLOAD_IDLE_MS, () => request.destroy(new Error('the download stopped')));
    request.on('error', reject);
  });
}

const unmarked = paths => new UsageError(`${paths.dir} is not this script's folder (its marker is missing), so it was left alone`);

function deleteFixture(paths) {
  if (!isOwnRealFolder(paths.data)) throw new UsageError(`${paths.data} changed while this ran (it is no longer a real folder of this user's), so nothing was deleted`);
  assertOverridesSafe(paths);
  if (!isOwnRealFolder(paths.dir)) return;
  if (!isMarked(paths)) throw unmarked(paths);
  fs.rmSync(paths.dir, { recursive: true, force: true });
}

async function install({ paths, write, deps = {} }) {
  const key = deps.platformKey ?? `${process.platform}-${process.arch}`;
  const pinned = PACKAGES[key];
  if (!pinned) throw new UsageError(`there is no pinned OpenCode ${VERSION} package for ${key}`);
  const integrity = deps.integrity ?? pinned.integrity;
  const already = () => new UsageError(`${paths.dir} is already there; run remove first`);
  assertOverridesSafe(paths);
  if (lstatOrNull(paths.dir)) throw already();
  // The data folder was checked in ownedPaths, so only this one level is ever made (another install may make it first).
  try { fs.mkdirSync(paths.overrides, { mode: 0o700 }); } catch (error) { if (error.code !== 'EEXIST') throw error; }
  assertOverridesSafe(paths);
  // The folder is built under a private name with its marker and this install's lock in it, then moved into place in one
  // step: it is never there unmarked or unlocked, so a remove, start or stop is refused while this install runs, and a
  // second install finds it there and stops.
  const text = newLockText();
  const staging = path.join(paths.overrides, `.${FIXTURE}-${crypto.randomBytes(8).toString('hex')}`);
  try {
    fs.mkdirSync(staging, { mode: 0o700 });
    fs.writeFileSync(path.join(staging, MARKER_FILE), MARKER_TEXT, { mode: 0o600, flag: 'wx' });
    fs.writeFileSync(path.join(staging, LOCK_FILE), text, { mode: 0o600, flag: 'wx' });
    fs.renameSync(staging, paths.dir); // fails when anything but an empty folder is there, and never follows a link
  } catch (error) {
    fs.rmSync(staging, { recursive: true, force: true });
    if (['EEXIST', 'ENOTEMPTY', 'ENOTDIR', 'EISDIR'].includes(error.code)) throw already();
    throw error;
  }
  return holdingLock(paths, text, () => installHolding(paths, write, deps, { key, pinned, integrity, text }));
}

async function installHolding(paths, write, deps, { key, pinned, integrity, text }) {
  try {
    const tarball = path.join(paths.dir, 'download.tgz');
    const url = `${REGISTRY}/@opencode/${pinned.name}/-/${pinned.name}-${VERSION}.tgz`;
    write(`downloading ${pinned.name}@${VERSION}\n`);
    const got = await (deps.download ?? downloadTarball)(url, tarball);
    if (got !== integrity) throw new Error(`the download's checksum is not the pinned one (${got}), so it was not unpacked`);
    const extract = path.join(paths.dir, 'extract');
    fs.mkdirSync(extract, { mode: 0o700 });
    const unpacked = await run('tar', ['-xzf', tarball, '-C', extract, '--strip-components=1', 'package/bin/opencode'], { timeout: 120_000 });
    if (unpacked.code !== 0) throw new Error(`the package could not be unpacked: ${unpacked.stderr.trim().slice(0, 300)}`);
    fs.mkdirSync(paths.binDir, { mode: 0o700 });
    fs.renameSync(path.join(extract, 'bin', 'opencode'), paths.bin);
    fs.chmodSync(paths.bin, 0o700);
    fs.rmSync(extract, { recursive: true, force: true });
    fs.rmSync(tarball, { force: true });
    for (const name of ['config', 'data', 'state', 'cache']) fs.mkdirSync(path.join(paths.dir, 'home', name), { recursive: true, mode: 0o700 });
    fs.writeFileSync(paths.launcher, launcherText(), { mode: 0o700 });
    fs.chmodSync(paths.launcher, 0o700);
    const version = await run(paths.launcher, ['--version'], { cwd: paths.dir });
    const reported = /(\d+\.\d+\.\d+)/.exec(version.stdout)?.[1];
    if (version.code !== 0 || reported !== VERSION) throw new Error(`the installed OpenCode reported ${reported ?? 'no version'}, not ${VERSION}`);
    write(`${JSON.stringify({ installed: true, version: reported, platform: key, launcher: paths.launcher })}\n`);
    return 0;
  } catch (error) {
    // Nothing half-installed stays behind, but only while the folder is still this install's (it holds this install's lock).
    if (readLock(paths) === text) {
      try { deleteFixture(paths); } catch { /* reported below */ }
    }
    throw error;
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
    compactions: 0, compactionHeld: 0, compactionHeldClosedByClient: 0, compactionHeldEndedByServer: 0,
  };
  const timers = new Set();
  const snapshot = () => ({ ...counts, heldForMs: held.map(entry => entry.closedAfterMs), compactionHeldForMs: heldCompactions.map(entry => entry.closedAfterMs) });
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
      const messages = Array.isArray(body.messages) ? body.messages : [];
      const withTools = Array.isArray(body.tools) && body.tools.length > 0;
      const lastUser = [...messages].reverse().find(message => message.role === 'user');
      const lastText = textOf(lastUser?.content);
      const compaction = COMPACTION_PROMPT.test(lastText);
      if (withTools) counts.withTools += 1;
      if (compaction) counts.compactions += 1;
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
      send({}, 'stop', { usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } });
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
    const stat = fs.fstatSync(fd);
    if (stat.isFile() && stat.nlink === 1 && (typeof process.getuid !== 'function' || stat.uid === process.getuid())) return fd;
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
  let paths = null;
  try {
    const data = path.dirname(path.dirname(options.dir));
    const candidate = ownedPaths(data);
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

function projectConfig(options) {
  const provider = {
    npm: '@ai-sdk/openai-compatible',
    name: 'LT scripted stand-in',
    options: { baseURL: `http://${LOOPBACK}:${options.listenPort}/v1`, apiKey: 'placeholder', ...(options.requestTimeoutMs ? { timeout: options.requestTimeoutMs } : {}) },
    models: { scripted: { name: 'scripted', tool_call: true, limit: { context: 200000, output: 8000 } } },
  };
  return { $schema: 'https://opencode.ai/config.json', enabled_providers: ['ltlocal'], model: MODEL, small_model: MODEL, provider: { ltlocal: provider } };
}

async function start({ options, paths, write, deps = {} }) {
  if (!isInstalled(paths)) throw new UsageError('the OpenCode fixture is not installed in this copy; run install first');
  return withFixtureLock(paths, async () => {
    const existing = await liveServer(paths);
    if (existing) throw new UsageError(`the scripted model already runs on port ${existing.port}; run stop to start it again with other options, or status to read it`);
    // The lookup was a wait. Nothing below awaits until the files are made, so this check holds for all of them.
    assertStillInstalled(paths);
    fs.rmSync(paths.owner, { force: true });
    fs.rmSync(paths.work, { recursive: true, force: true });
    fs.rmSync(paths.serverDir, { recursive: true, force: true });
    // Fresh folders, and files created only where nothing is (a link planted in between is refused, never followed).
    fs.mkdirSync(paths.work, { mode: 0o700 });
    fs.mkdirSync(paths.serverDir, { mode: 0o700 });
    fs.writeFileSync(path.join(paths.work, 'opencode.json'), `${JSON.stringify(projectConfig(options), null, 2)}\n`, { mode: 0o600, flag: 'wx' });
    const nonce = crypto.randomBytes(16).toString('hex');
    const out = fs.openSync(paths.out, 'ax', 0o600);
    const err = fs.openSync(paths.err, 'ax', 0o600);
    const child = (deps.spawn ?? spawn)(process.execPath, [
      __filename, 'serve', '--dir', paths.dir, '--nonce', nonce, '--listen-port', String(options.listenPort),
      '--hold-ms', String(options.holdMs), '--hold-requests', String(options.holdRequests),
      ...(options.holdCompactionMs === null ? [] : ['--hold-compaction-ms', String(options.holdCompactionMs)]),
    ], { detached: true, stdio: ['ignore', out, err] });
    fs.closeSync(out);
    fs.closeSync(err);
    child.unref();
    let exited = false;
    child.once('exit', () => { exited = true; });
    const deadline = Date.now() + (deps.startLimitMs ?? START_LIMIT_MS);
    while (Date.now() < deadline) {
      const record = readOwner(paths);
      if (record && record.nonce === nonce) {
        write(`${JSON.stringify({ running: true, port: record.port, model: MODEL, workingDirectory: paths.work, holdMs: options.holdMs, holdRequests: options.holdRequests, holdCompactionMs: options.holdCompactionMs, requestTimeoutMs: options.requestTimeoutMs, endsWithin: '4 hours' })}\n`);
        return 0;
      }
      if (exited) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    // It never recorded itself: end it if it is still there, so nothing runs that remove could not find.
    try { process.kill(-child.pid, 'SIGTERM'); } catch { /* gone */ }
    throw new Error(`the scripted model did not start on port ${options.listenPort} (is something else using it?)`);
  });
}

function getStatus(port) {
  return new Promise(resolve => {
    const request = http.get({ host: LOOPBACK, port, path: STATUS_PATH, timeout: 3000 }, response => {
      let body = '';
      response.on('data', chunk => { body += chunk; });
      response.on('end', () => { try { resolve(JSON.parse(body)); } catch { resolve(null); } });
    });
    request.on('timeout', () => request.destroy());
    request.on('error', () => resolve(null));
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
    write(`${JSON.stringify({ stopped: true, serverEnded, installed: isInstalled(paths) })}\n`);
    return 0;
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
    deleteFixture(paths);
    write(`${JSON.stringify({ removed: true, serverEnded })}\n`);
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
    return await remove(context);
  } catch (error) {
    write(`opencode-fixture.js: ${error.message}\n`);
    return error instanceof UsageError ? 2 : 1;
  }
}

module.exports = { parse, ownedPaths, namesOwnServer, createModelServer, serve, install, start, status, stop, remove, main, PACKAGES, VERSION, MARKER_TEXT };

if (require.main === module) {
  main(process.argv.slice(2), process.env, text => process.stdout.write(text)).then(code => { process.exitCode = code; });
}
