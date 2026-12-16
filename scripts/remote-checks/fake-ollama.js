#!/usr/bin/env node
'use strict';
/**
 * A fake Ollama for a live-test copy, on the copy's own computer. A local chat (a local-model target on Ollama) talks to
 * 127.0.0.1:11434, so with this running a disposable copy can have a local model that answers on cue and can be made to
 * say that the conversation no longer fits, which is how Harness's own automatic compaction starts (a provider overflow).
 * The copy's local helper (`/api/generate`) is made unavailable on purpose, so the helper ladder falls to its next rung.
 *
 *   node scripts/remote-checks/dev-app.js shell --port <p> 'node scripts/remote-checks/fake-ollama.js <action> ...'
 *
 *   start [--overflow-on 2,4] [--listen-port 11434] [--model livetest-local]
 *       Starts the server in the background and prints a receipt. The numbers of --overflow-on are the 1-based chat
 *       requests (every POST /api/chat counts, a retry after compaction included) that answer HTTP 400 "maximum context
 *       length exceeded"; every other chat request gets a short fixed reply. Refuses a port something already answers on
 *       (a real Ollama is left alone), and stops itself again if another program starts listening there while it starts.
 *       The copy's data folder must be there (start the copy first). start, status and stop all refuse a data folder that is
 *       not a live-test copy's profile (the profile marker dev-app writes, naming that folder), touching nothing in it.
 *       Each start makes a folder of its own in the copy's data folder, `fake-ollama-XXXXXX`, with `mkdtemp`: the system gives
 *       it a name nothing else holds, so nothing that is already there is ever replaced, and nothing is ever renamed. Its marker
 *       file is written first, then the server's output files and its owner record. A start is refused while an earlier
 *       launch still runs (or cannot be told apart from one that does); the folders of earlier launches that have ended are
 *       cleared first. The server listens only once its owner record is saved; if the record cannot be saved, start ends the
 *       server it launched (and one whose start was cancelled before saving it ends by itself), so stop can always find
 *       whatever answers.
 *   status
 *       Prints the counts: chat requests, overflow answers sent, generate requests refused. Exit 1 when it is not running.
 *   stop
 *       Ends each server whose command line is its own launch for one of this copy's folders (that folder and the launch's
 *       nonce from its owner record), then removes that folder. A folder goes only when it is provably one this script made: a
 *       real folder (never a link) holding the whole marker and nothing but this script's files. Those files go one by one,
 *       the marker last, never recursively, so a stop interrupted part way leaves a folder the next start or stop still knows
 *       as its own. A name alone is never enough: anything else so named (an empty folder, one a start interrupted before its
 *       marker was whole, one holding other files) is left alone and named in the receipt, and never stands in a start's way.
 *       Start and stop take a lock, so one runs at a time per copy: the lock is a loopback port worked out from the data
 *       folder's name, held by listening on it, so the system frees it when its holder ends.
 *
 * It listens on loopback only and sends nothing anywhere. A request's body is read and thrown away, never kept; only counts
 * are. It answers /api/version, /api/tags (one model), /api/ps, POST /api/chat (streamed or not) and POST /api/generate
 * (always 500). Everything else is 404. The copy's data folder is read from AIO_DEV_USER_DATA_PATH, which `dev-app.js shell`
 * sets for an owned copy; the server's owner record and logs live in its own `<data folder>/fake-ollama-XXXXXX`. It ends by
 * itself after 4 hours, or within a few seconds once its owner record no longer names it (the copy's data folder was deleted,
 * say), so it never answers without a record that stop can find. Stopping or replacing the copy ends it too (the copy's
 * clean-up ends leftover programs started from its checkout), leaving a stale record that the next start or stop clears.
 * Run `stop` as part of the check's clean-up all the same.
 */

const fs = require('fs');
const http = require('http');
const net = require('net');
const path = require('path');
const crypto = require('crypto');
const { execFile, execFileSync, spawn } = require('child_process');
const { PROFILE_MARKER, isOwnProfileMarker } = require('./live-test-copy');

const OWNED_DATA = /^\/tmp\/aio-lt-[A-Za-z0-9._-]{1,80}$/;
const LOOPBACK = '127.0.0.1';
const DEFAULT_LISTEN_PORT = 11434;
const DEFAULT_MODEL = 'livetest-local';
const MODEL_NAME = /^[a-z0-9][a-z0-9._-]{0,40}$/;
const MAX_OVERFLOW_TURNS = 10;
const MAX_TURN_NUMBER = 1000;
const LIFETIME_MS = 4 * 60 * 60_000;
const START_LIMIT_MS = 10_000;
const MAX_BODY_BYTES = 64 * 1024 * 1024;
const MAX_FILE_BYTES = 64 * 1024;
const OWNER_FILE = 'owner.json';
const MARKER_FILE = '.fake-ollama-folder';
const MARKER_TEXT = 'fake-ollama live-test folder v1\n';
const OUT_FILE = 'server.out';
const ERR_FILE = 'server.err';
const FOLDER_FILES = [OWNER_FILE, OUT_FILE, ERR_FILE, MARKER_FILE];
const FOLDER_PREFIX = 'fake-ollama-';
// What mkdtemp makes from FOLDER_PREFIX: six letters or digits.
const FOLDER_NAME = /^fake-ollama-[A-Za-z0-9]{6}$/;
const RECORD_CHECK_MS = 1_000;
const NONCE_PATTERN = /^[0-9a-f]{32}$/;
const LOCK_WAIT_MS = 20_000;
// Below the Linux (32768-60999) and macOS (49152-65535) ranges for outgoing connections.
const LOCK_PORT_BASE = 20_000;
const LOCK_PORT_SPAN = 10_000;
const REPLY_TEXT = 'Stand-in reply from the live-test local model.';
const OVERFLOW_TEXT = 'maximum context length exceeded';
const GENERATE_TEXT = 'the live-test stand-in does not generate';
const STATUS_PATH = '/livetest/status';

class UsageError extends Error {}

function parseOverflowOn(text) {
  const parts = String(text ?? '').split(',');
  const numbers = parts.map(part => (/^[1-9][0-9]{0,3}$/.test(part) ? Number(part) : Number.NaN));
  if (!parts.length || numbers.some(number => !Number.isInteger(number) || number > MAX_TURN_NUMBER) || parts.length > MAX_OVERFLOW_TURNS) {
    throw new UsageError(`--overflow-on takes up to ${MAX_OVERFLOW_TURNS} comma-separated chat request numbers from 1 to ${MAX_TURN_NUMBER}`);
  }
  return [...new Set(numbers)].sort((a, b) => a - b);
}

/** The arguments of one action; throws a UsageError naming what is wrong. */
function parse(argv) {
  const [action, ...rest] = argv;
  if (!['start', 'status', 'stop', 'serve'].includes(action)) throw new UsageError('the action is start, status or stop');
  const options = { action, overflowOn: [], listenPort: DEFAULT_LISTEN_PORT, model: DEFAULT_MODEL, dir: null, nonce: null };
  const takes = { start: ['--overflow-on', '--listen-port', '--model'], serve: ['--overflow-on', '--listen-port', '--model', '--dir', '--nonce'], status: [], stop: [] }[action];
  for (let index = 0; index < rest.length; index += 2) {
    const flag = rest[index];
    const value = rest[index + 1];
    if (!takes.includes(flag)) throw new UsageError(`${flag} is not an option of ${action}`);
    if (value === undefined) throw new UsageError(`${flag} needs a value`);
    if (flag === '--overflow-on') options.overflowOn = parseOverflowOn(value);
    else if (flag === '--listen-port') {
      const port = /^[0-9]{4,5}$/.test(value) ? Number(value) : Number.NaN;
      if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new UsageError('--listen-port takes a port from 1024 to 65535');
      options.listenPort = port;
    } else if (flag === '--model') {
      if (!MODEL_NAME.test(value)) throw new UsageError('--model takes a lower-case model name such as livetest-local');
      options.model = value;
    } else if (flag === '--dir') options.dir = value;
    else if (flag === '--nonce') {
      if (!NONCE_PATTERN.test(value)) throw new UsageError('--nonce takes 32 hexadecimal characters');
      options.nonce = value;
    }
  }
  if (action === 'serve' && (!options.dir || !options.nonce)) throw new UsageError('serve is internal and needs --dir and --nonce');
  return options;
}

/** The copy's data folder and its lock port; refuses anything that is not an owned live-test copy's data folder. */
function ownedPaths(data) {
  if (typeof data !== 'string' || !OWNED_DATA.test(data)) {
    throw new UsageError('AIO_DEV_USER_DATA_PATH must be an owned copy\'s data folder (/tmp/aio-lt-<name>); run this through dev-app.js shell');
  }
  return { data, lockPort: lockPortFor(data) };
}

/** One launch's folder (`<data folder>/fake-ollama-XXXXXX`) and the files this script keeps in it. */
function folderPaths(dir) {
  return { dir, owner: path.join(dir, OWNER_FILE), marker: path.join(dir, MARKER_FILE), out: path.join(dir, OUT_FILE), err: path.join(dir, ERR_FILE) };
}

function lstatOrNull(target) {
  try { return fs.lstatSync(target); } catch { return null; }
}

/**
 * True while the copy's data folder is there, false when it is not. Anything there but a real folder (never a link) of this
 * user's that holds a live-test copy's profile marker naming it (the same proof dev-app.js asks for before it reuses a
 * profile) is refused before anything in it is touched: the stand-in's folders live only in an owned copy's own data folder.
 */
function dataFolderPresent(paths) {
  const stat = lstatOrNull(paths.data);
  if (!stat) return false;
  if (!stat.isDirectory() || stat.isSymbolicLink() || (typeof process.getuid === 'function' && stat.uid !== process.getuid())) {
    throw new UsageError(`${paths.data} is not a folder of this user's (a link, a file or someone else's), so nothing in it was touched`);
  }
  if (!isOwnedProfile(paths.data)) {
    throw new UsageError(`${paths.data} is not a live-test copy's profile (it has no ${PROFILE_MARKER} naming it; start the copy with dev-app.js), so nothing in it was touched`);
  }
  return true;
}

/**
 * True when the folder holds, as a regular file, the profile marker `prepareOwner` (live-test-copy.js) wrote for this very
 * folder when dev-app.js made the copy: the same proof of ownership it asks for before it reuses a profile.
 */
function isOwnedProfile(data) {
  try {
    return isOwnProfileMarker(JSON.parse(readOwnFile(path.join(data, PROFILE_MARKER))), fs.realpathSync(data));
  } catch { return false; }
}

/**
 * The text of one of this script's small files, or null when it is anything but a regular file (a link, a named pipe, a
 * device) or cannot be read. Opened without following a link and without waiting, then checked on the open file itself, so a
 * named pipe put in its place can neither block the read nor be swapped in between a check and the read.
 */
function readOwnFile(target) {
  let fd;
  try {
    fd = fs.openSync(target, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    if (!fs.fstatSync(fd).isFile()) return null;
    const buffer = Buffer.alloc(MAX_FILE_BYTES);
    const length = fs.readSync(fd, buffer, 0, MAX_FILE_BYTES, 0);
    return buffer.toString('utf8', 0, length);
  } catch { return null; } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/**
 * True only for a folder this script made: a real folder (never a link) holding the marker file `start` writes first, and
 * nothing but the files this script writes. Anything else, however it is named, is not ours to delete.
 */
function isOwnedFolder(dir) {
  const stat = lstatOrNull(dir);
  if (!stat || !stat.isDirectory() || stat.isSymbolicLink()) return false;
  if (readOwnFile(path.join(dir, MARKER_FILE)) !== MARKER_TEXT) return false;
  try { return fs.readdirSync(dir).every(name => FOLDER_FILES.includes(name)); } catch { return false; }
}

/**
 * The launches' folders in the copy's data folder (the caller has checked it is the copy's own profile): `owned`, the ones
 * `isOwnedFolder` proves this script made, and `leftAlone`, the paths of anything else named like one. A name alone proves
 * nothing, so nothing in a folder of the second kind is read or removed.
 */
function launchFolders(paths) {
  const owned = [];
  const leftAlone = [];
  for (const name of fs.readdirSync(paths.data).filter(entry => FOLDER_NAME.test(entry)).sort()) {
    const folder = folderPaths(path.join(paths.data, name));
    if (isOwnedFolder(folder.dir)) owned.push(folder);
    else leftAlone.push(folder.dir);
  }
  return { owned, leftAlone };
}

/**
 * Removes a launch's folder only when `isOwnedFolder` proves it is this script's. Only the files this script writes are
 * removed, the marker last, so a removal interrupted part way still leaves a folder this script can tell is its own; then the
 * empty folder. Never recursively. True once it is gone.
 */
function removeOwned(dir) {
  if (!isOwnedFolder(dir)) return false;
  try {
    for (const name of [OWNER_FILE, OUT_FILE, ERR_FILE, MARKER_FILE]) fs.rmSync(path.join(dir, name), { force: true });
    fs.rmdirSync(dir);
  } catch { return false; }
  return !lstatOrNull(dir);
}

/** The loopback port that is this copy's lock; two copies whose names share a port only take turns. */
function lockPortFor(data) {
  return LOCK_PORT_BASE + (crypto.createHash('sha256').update(data).digest().readUInt32BE(0) % LOCK_PORT_SPAN);
}

/**
 * One start or stop at a time per copy, so a stop that is waiting for the old process cannot clean up after a start that has
 * already replaced it. Holding the lock is listening on the copy's lock port: taking it is one atomic step by the system, the
 * system frees it when the holder ends however it ends, and there is no file to clear, so nothing is ever deleted to take it.
 * Resolves with the release, or `null` while something else listens there.
 */
function tryLock(paths) {
  return new Promise((resolve, reject) => {
    const holder = net.createServer(socket => socket.destroy());
    // Kept for the holder's whole life: an error after it is listening is then no crash (the promise has settled already).
    holder.on('error', (error) => { if (error.code === 'EADDRINUSE') resolve(null); else reject(error); });
    holder.listen({ port: paths.lockPort, host: LOOPBACK, exclusive: true }, () => {
      resolve(() => new Promise(done => holder.close(() => done())));
    });
  });
}

async function withLock(paths, deps, work) {
  const deadline = Date.now() + (deps.lockWaitMs ?? LOCK_WAIT_MS);
  let release = await tryLock(paths);
  while (!release) {
    if (Date.now() >= deadline) {
      throw new Error(`${LOOPBACK}:${paths.lockPort}, this copy's lock, stayed taken: another start or stop of this stand-in is still running (or another program uses that port); try again when it has finished`);
    }
    await (deps.lockSleep ?? sleep)(100);
    release = await tryLock(paths);
  }
  try { return await work(); } finally { await release(); }
}

// ── The server ───────────────────────────────────────────────────────────────────────────────────────────────────

function sendJson(response, status, body) {
  const text = JSON.stringify(body);
  response.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(text) });
  response.end(text);
}

/** Reads a request body only to count and discard it; resolves with the parsed JSON object or null. */
function readJson(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let bytes = 0;
    request.on('data', (chunk) => {
      bytes += chunk.length;
      if (bytes > MAX_BODY_BYTES) { request.destroy(); reject(new Error('too large')); return; }
      // Held only until the body ends so its `stream` flag can be read; nothing from it is kept after the answer.
      chunks.push(chunk);
    });
    request.on('end', () => {
      try {
        const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        resolve(value && typeof value === 'object' && !Array.isArray(value) ? value : null);
      } catch { resolve(null); }
    });
    request.on('error', reject);
  });
}

/**
 * The server itself, not yet listening. `counts()` is the only thing it remembers. The server answers what Harness's Ollama
 * adapter and local-model discovery ask for; a context overflow on chat request N is HTTP 400 with the text Harness's own
 * overflow phrases match.
 */
function createFakeOllama({ model = DEFAULT_MODEL, overflowOn = [], nonce = null } = {}) {
  const overflow = new Set(overflowOn);
  const counts = { chatRequests: 0, overflowsSent: 0, generateRefused: 0, otherRequests: 0 };
  const server = http.createServer((request, response) => {
    let pathname;
    try { pathname = new URL(request.url ?? '/', `http://${LOOPBACK}`).pathname; } catch {
      counts.otherRequests += 1;
      request.resume();
      return sendJson(response, 400, { error: 'the request target is not a valid URL' });
    }
    const route = `${request.method} ${pathname}`;
    const done = (promise) => promise.catch(() => { if (!response.writableEnded) { response.destroy(); } });
    if (route === 'GET /api/version') return sendJson(response, 200, { version: '0.0.0-livetest' });
    if (route === 'GET /api/tags') {
      return sendJson(response, 200, { models: [{ name: `${model}:latest`, model: `${model}:latest`, modified_at: '2026-01-01T00:00:00Z', size: 0 }] });
    }
    if (route === 'GET /api/ps') return sendJson(response, 200, { models: [] });
    if (route === `GET ${STATUS_PATH}`) return sendJson(response, 200, { standIn: 'fake-ollama', nonce, model, ...counts, overflowOn: [...overflow] });
    if (route === 'POST /api/generate') {
      done((async () => { await readJson(request); counts.generateRefused += 1; sendJson(response, 500, { error: GENERATE_TEXT }); })());
      return undefined;
    }
    if (route === 'POST /api/chat') {
      done((async () => {
        const body = await readJson(request);
        if (body === null) return sendJson(response, 400, { error: 'the request was not a JSON object' });
        counts.chatRequests += 1;
        if (overflow.has(counts.chatRequests)) {
          counts.overflowsSent += 1;
          return sendJson(response, 400, { error: OVERFLOW_TEXT });
        }
        const now = new Date().toISOString();
        const chunk = { model, created_at: now, message: { role: 'assistant', content: REPLY_TEXT }, done: false };
        const last = { model, created_at: now, message: { role: 'assistant', content: '' }, done: true, prompt_eval_count: 8, eval_count: 8 };
        if (body.stream === false) {
          return sendJson(response, 200, { ...last, message: { role: 'assistant', content: REPLY_TEXT } });
        }
        response.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
        response.end(`${JSON.stringify(chunk)}\n${JSON.stringify(last)}\n`);
        return undefined;
      })());
      return undefined;
    }
    counts.otherRequests += 1;
    request.resume();
    return sendJson(response, 404, { error: 'not found' });
  });
  return { server, counts: () => ({ ...counts }) };
}

/**
 * At the end of its lifetime the server's own folder goes only while the record in it still names this very launch, and only
 * while no start or stop is changing the folder (that one then finishes the job itself).
 */
async function removeOwnFolder(paths, folder, nonce) {
  const release = await tryLock(paths);
  if (!release) return;
  try {
    const owner = readOwner(folder);
    if (owner?.pid === process.pid && owner.nonce === nonce) removeOwned(folder.dir);
  } finally { await release(); }
}

/** True once the owner record names this very launch (this process and this nonce); false if it does not within `waitMs`. */
async function recordNamesThisLaunch(folder, nonce, waitMs) {
  const deadline = Date.now() + waitMs;
  for (;;) {
    const owner = readOwner(folder);
    if (owner?.pid === process.pid && owner.nonce === nonce) return true;
    if (Date.now() >= deadline) return false;
    await sleep(50);
  }
}

/**
 * What `serve` runs: listens on loopback, ends after its lifetime, and removes its own folder when it does. Like start, status
 * and stop, it refuses a data folder that is not an owned live-test copy's profile before reading anything in it. It listens
 * only once `start` has recorded it in a folder this script provably made, so a launch whose record was never saved (the write
 * failed, or the start was cancelled in between) never answers and ends by itself, and it ends (touching nothing) once the
 * record no longer names it, so that `stop` finds every server that can answer.
 */
async function serve(options, deps = {}) {
  const paths = ownedPaths(path.dirname(options.dir));
  const name = path.basename(options.dir);
  if (!FOLDER_NAME.test(name) || path.join(paths.data, name) !== options.dir) {
    throw new UsageError(`--dir must be one of a copy's own ${FOLDER_PREFIX}XXXXXX folders`);
  }
  if (!dataFolderPresent(paths)) throw new UsageError(`the copy's data folder ${paths.data} is not there, so it did not listen`);
  const folder = folderPaths(options.dir);
  if (!(await recordNamesThisLaunch(folder, options.nonce, deps.recordWaitMs ?? START_LIMIT_MS))) {
    process.stderr.write('fake-ollama: no owner record names this launch, so it did not listen (its start failed or was cancelled)\n');
    return 1;
  }
  if (!isOwnedFolder(folder.dir)) {
    process.stderr.write(`fake-ollama: ${folder.dir} is not provably a folder this script made, so it did not listen\n`);
    return 1;
  }
  const { server } = createFakeOllama({ model: options.model, overflowOn: options.overflowOn, nonce: options.nonce });
  return new Promise((resolve) => {
    let finished = false;
    const finish = (code) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      clearInterval(watch);
      server.close(() => resolve(code));
      server.closeAllConnections?.();
    };
    // Its record gone or replaced (the copy's data folder deleted, say): no stop could find it any more, so it ends now.
    const watch = setInterval(() => {
      const owner = readOwner(folder);
      if (owner?.pid !== process.pid || owner.nonce !== options.nonce) finish(0);
    }, deps.recordCheckMs ?? RECORD_CHECK_MS);
    const timer = setTimeout(() => {
      // Its own removal of the record is not a reason to end early.
      clearInterval(watch);
      removeOwnFolder(paths, folder, options.nonce)
        .catch((error) => { process.stderr.write(`fake-ollama: its folder was not removed at the end of its lifetime: ${error.message}\n`); })
        .finally(() => finish(0));
    }, deps.lifetimeMs ?? LIFETIME_MS);
    server.once('error', (error) => { process.stderr.write(`fake-ollama: ${error.code ?? 'error'}: ${error.message}\n`); finish(1); });
    server.listen(options.listenPort, LOOPBACK);
    process.once('SIGTERM', () => finish(0));
    process.once('SIGINT', () => finish(0));
  });
}

// ── Starting and stopping it ────────────────────────────────────────────────────────────────────────────────────

function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }

/** -ww: with no terminal, macOS's ps cuts the line at 79 columns, which would hide the folder name. */
function processCommand(pid) {
  try { return execFileSync('ps', ['-ww', '-o', 'command=', '-p', String(pid)], { encoding: 'utf8' }).trim(); } catch { return ''; }
}

function isAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
}

/**
 * True only when the command line is exactly this script's own `serve` launch for this copy's folder and this launch's nonce:
 * `<node> .../fake-ollama.js serve --dir <folder> --nonce <nonce> ...`. A program that merely mentions the script or the
 * folder does not match, and the nonce is a per-launch secret no other program has.
 */
function namesOwnServer(commandLine, dir, nonce) {
  if (typeof commandLine !== 'string' || typeof nonce !== 'string' || !NONCE_PATTERN.test(nonce)) return false;
  const tokens = commandLine.trim().split(/\s+/);
  return tokens.length >= 7 && path.basename(tokens[1]) === 'fake-ollama.js' && tokens[2] === 'serve'
    && tokens[3] === '--dir' && tokens[4] === dir && tokens[5] === '--nonce' && tokens[6] === nonce;
}

function readOwner(folder) {
  try { return JSON.parse(readOwnFile(folder.owner)); } catch { return null; }
}

/** The owner record when it has the shape `start` writes; anything else is not a record of ours. */
function validOwner(owner) {
  return owner && Number.isInteger(owner.pid) && owner.pid > 1 && Number.isInteger(owner.port) && typeof owner.nonce === 'string' && NONCE_PATTERN.test(owner.nonce) ? owner : null;
}

/**
 * `{ running, unproven, pid, owner, note? }` for the server a launch folder's record names. `running` is true only while that
 * process is alive and its command line is this stand-in's own launch (this folder, this record's nonce). A live process whose
 * command line is anything else is a reused id: the record is stale. A live process whose command line cannot be read is
 * `unproven`: nothing is assumed about it.
 */
function ownedProcess(folder, deps = {}) {
  const owner = validOwner(readOwner(folder));
  if (!owner || !(deps.alive ?? isAlive)(owner.pid)) return { running: false, unproven: false, owner };
  const pid = owner.pid;
  const line = (deps.command ?? processCommand)(pid);
  if (!line) return { running: false, unproven: true, pid, owner, note: `the command line of process ${pid} could not be read, so it cannot be shown to be this stand-in; it was left alone` };
  if (!namesOwnServer(line, folder.dir, owner.nonce)) {
    return { running: false, unproven: false, pid, owner, note: `process ${pid} is not this stand-in (its command line is not this copy's launch); it was left alone` };
  }
  return { running: true, unproven: false, pid, owner };
}

/** Ends the process the caller has just proved is ours: a polite signal, then a forced one if it is still ours. `{ gone }`. */
async function endProcess(found, folder, deps = {}) {
  const { pid, owner } = found;
  const alive = deps.alive ?? isAlive;
  const kill = deps.kill ?? ((target, signal) => process.kill(target, signal));
  const wait = deps.wait ?? sleep;
  // A process that ends by itself between the check and the signal is what was wanted, not an error.
  const signal = (name) => { try { kill(pid, name); } catch (error) { if (error.code !== 'ESRCH') throw error; } };
  signal('SIGTERM');
  for (let tries = 0; tries < 50 && alive(pid); tries += 1) await wait(100);
  if (alive(pid) && namesOwnServer((deps.command ?? processCommand)(pid), folder.dir, owner.nonce)) {
    signal('SIGKILL');
    for (let tries = 0; tries < 30 && alive(pid); tries += 1) await wait(100);
  }
  return { gone: !alive(pid) };
}

function writeMarker(fd) {
  fs.writeFileSync(fd, MARKER_TEXT);
}

/**
 * Makes this launch's folder in the copy's data folder. `mkdtemp` creates it (owner-only) under a name nothing else holds, so it
 * never takes the place of anything already there, whoever made it or when. The marker is written first, so from then on the
 * folder is provably this script's; then the server's two output files, each a new file. A start interrupted before the marker
 * is whole leaves a folder that proves nothing: it is named and left alone, and stands in no later start's way. A step that
 * fails removes exactly what this call made. Returns the folder and the open output files for the launch.
 */
function makeFolder(paths, deps = {}) {
  const folder = folderPaths(fs.mkdtempSync(path.join(paths.data, FOLDER_PREFIX)));
  const made = [];
  const open = new Set();
  const create = (file) => {
    const fd = fs.openSync(file, 'wx', 0o600);
    made.push(file);
    open.add(fd);
    return fd;
  };
  try {
    const marker = create(folder.marker);
    (deps.writeMarker ?? writeMarker)(marker);
    open.delete(marker);
    fs.closeSync(marker);
    return { folder, out: create(folder.out), err: create(folder.err) };
  } catch (error) {
    let undone = true;
    // A close that fails still leaves the descriptor released; what matters is that the files go.
    for (const fd of open) { try { fs.closeSync(fd); } catch { /* released */ } }
    for (const file of made) { try { fs.rmSync(file, { force: true }); } catch { undone = false; } }
    try { fs.rmdirSync(folder.dir); } catch { undone = false; }
    throw new Error(`the stand-in's folder could not be set up (${error.code ?? error.message}); ${undone ? 'the folder it had made was removed' : `${folder.dir} could not be removed: delete it by hand`}`);
  }
}

/** Saves the owner record in a new file and flushes it to disk; a record that cannot be saved whole is an error. */
function writeOwnerRecord(folder, record) {
  const fd = fs.openSync(folder.owner, 'wx', 0o600);
  try {
    fs.writeFileSync(fd, `${JSON.stringify(record)}\n`);
    fs.fsyncSync(fd);
  } finally { fs.closeSync(fd); }
}

/**
 * Ends a server this start launched itself, through the launch's own handle (so the id cannot have been reused), and waits for
 * it to exit. True once it has exited (or never ran); false if it had not exited within `waitMs`.
 */
function endChild(child, waitMs = 5_000) {
  return new Promise((resolve) => {
    if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) { resolve(true); return; }
    const timer = setTimeout(() => resolve(false), waitMs);
    child.once('exit', () => { clearTimeout(timer); resolve(true); });
    child.kill('SIGKILL');
  });
}

/**
 * Gives up on a launch this start made: ends it through its own handle (never by a process id looked up again, which a command
 * line that cannot be read would leave unproven) and then removes its folder. `{ ended, folderGone }` say what happened.
 */
async function abandonLaunch(child, folder) {
  const ended = child ? await endChild(child) : true;
  return { ended, folderGone: ended && removeOwned(folder.dir) };
}

/**
 * The stand-in's counts from the port, or null. Every call is a new connection (no shared agent): a kept-open connection to
 * whatever answered first would keep reaching that program, never the server that answers the port now. `timeoutMs` bounds the
 * whole request, not the socket's idle time: a listener that keeps sending short chunks never goes idle.
 */
function getStatus(port, timeoutMs = 2_000) {
  return new Promise((resolve) => {
    const finish = (value) => { clearTimeout(timer); request.destroy(); resolve(value); };
    const timer = setTimeout(() => finish(null), timeoutMs);
    const request = http.get({ host: LOOPBACK, port, path: STATUS_PATH, agent: false }, (response) => {
      let text = '';
      response.on('data', (chunk) => { text += chunk; if (text.length > 4096) finish(null); });
      response.on('end', () => { try { finish(JSON.parse(text)); } catch { finish(null); } });
      response.on('error', () => finish(null));
    });
    request.on('error', () => finish(null));
  });
}

/**
 * True when something accepts a connection on the loopback port. A server on every address (0.0.0.0) takes loopback
 * connections too, and on macOS a new server bound to 127.0.0.1 alone would sit in front of it unnoticed, so the port is
 * asked before anything is started rather than relying on the bind failing.
 */
function portAnswers(port, timeoutMs = 2_000) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: LOOPBACK, port, timeout: timeoutMs }, () => { socket.destroy(); resolve(true); });
    socket.on('error', (error) => { if (error.code === 'ECONNREFUSED') resolve(false); else reject(error); });
    socket.on('timeout', () => { socket.destroy(); reject(new Error(`${LOOPBACK}:${port} neither answered nor refused within ${timeoutMs} ms`)); });
  });
}

/**
 * True when another program listens on every address (`*:<port>`: 0.0.0.0, or :: with or without IPv4) on the port. macOS lets
 * a server on 127.0.0.1 alone sit beside one of this user's and take its loopback connections, so a start that only asked the
 * port beforehand could still hide a service that began listening in the meantime. The system's list of listening sockets is
 * read rather than every address claimed: a claim, however brief, would listen beyond loopback. lsof run as this user lists
 * this user's programs, which are the only ones that matter: macOS refuses a loopback bind beside another user's every-address
 * listener (and Linux refuses it beside anyone's), so this is macOS only. `run` stands in for lsof in tests.
 */
async function everyAddressTaken(port, run = runLsof) {
  const { code, stdout, stderr } = await run(['-nP', '-w', '-a', `-iTCP:${port}`, '-sTCP:LISTEN', '-Fn']);
  // lsof's answer when nothing matches: exit 1, saying nothing.
  if (code === 1 && !stdout.trim() && !stderr.trim()) return false;
  if (code !== 0) throw new Error(`lsof exited ${code}${stderr.trim() ? `: ${stderr.trim().split('\n')[0]}` : ''}`);
  return stdout.split('\n').some(line => line === `n*:${port}`);
}

/** lsof's exit code and output; rejects when it could not be run or did not finish in time. */
function runLsof(args) {
  return new Promise((resolve, reject) => {
    execFile('/usr/sbin/lsof', args, { encoding: 'utf8', timeout: 5_000 }, (error, stdout, stderr) => {
      if (error && typeof error.code !== 'number') reject(error);
      else resolve({ code: error ? error.code : 0, stdout, stderr });
    });
  });
}

/**
 * True for a folder left alone that still holds this script's whole marker: a launch's folder something else has put other files
 * in. Its server may still answer, so a stop that leaves it does not report everything gone.
 */
function holdsMarker(dir) {
  const stat = lstatOrNull(dir);
  return Boolean(stat?.isDirectory()) && readOwnFile(path.join(dir, MARKER_FILE)) === MARKER_TEXT;
}

/** The work of `stop`; the caller holds the lock. */
async function stopLocked({ paths, write, deps = {} }) {
  if (!dataFolderPresent(paths)) {
    write(`fake-ollama: there is no stand-in for this copy (its data folder ${paths.data} is not there).\n`);
    return 0;
  }
  const { owned, leftAlone } = launchFolders(paths);
  const aside = leftAlone.length ? ` Left alone, as not provably this script's: ${leftAlone.join(', ')}.` : '';
  const marked = leftAlone.filter(holdsMarker);
  if (!owned.length && !marked.length) {
    write(`fake-ollama: there is no stand-in for this copy.${aside}\n`);
    return 0;
  }
  let processGone = true;
  let folderGone = true;
  const notes = [];
  for (const folder of owned) {
    const found = ownedProcess(folder, deps);
    // A record whose process is gone, or is now someone else's, is stale: the stand-in is not running, so only its folder goes.
    // A process that cannot be told from ours is not assumed gone, and its folder stays.
    const ended = found.running ? await endProcess(found, folder, deps) : { gone: !found.unproven };
    const removed = ended.gone && removeOwned(folder.dir);
    processGone &&= ended.gone;
    folderGone &&= removed;
    if (found.note) notes.push(found.note);
  }
  if (marked.length) notes.push(`${marked.join(', ')} holds this script's marker and other files, so it was left alone; a stand-in recorded there may still answer`);
  const receipt = { action: 'stop', processGone, folderGone, ...(notes.length ? { notes } : {}), ...(leftAlone.length ? { leftAlone } : {}) };
  write(`AIO_FAKE_OLLAMA_RECEIPT ${JSON.stringify(receipt)}\n`);
  const clean = processGone && folderGone && !marked.length;
  write(clean ? `fake-ollama: stopped and its folder removed.${aside}\n` : `fake-ollama: not everything was confirmed gone: ${JSON.stringify(receipt)}\n`);
  return clean ? 0 : 1;
}

function stop(context) {
  return withLock(context.paths, context.deps ?? {}, () => stopLocked(context));
}

/** The work of `start`; the caller holds the lock. */
async function startLocked({ options, paths, write, deps = {} }) {
  if (options.listenPort === paths.lockPort) throw new UsageError(`--listen-port ${options.listenPort} is this copy's lock port: choose another`);
  if (!dataFolderPresent(paths)) throw new UsageError(`the copy's data folder ${paths.data} is not there: start the copy first`);
  // An earlier launch that still runs, or cannot be told apart from one that does, is never started over. Anything named like a
  // launch's folder that is not provably one is left alone, and is in nobody's way: each start makes a folder of its own.
  const { owned } = launchFolders(paths);
  for (const folder of owned) {
    const found = ownedProcess(folder, deps);
    if (found.running) throw new UsageError(`the stand-in is already running (process ${found.pid}): run stop first`);
    if (found.unproven) throw new UsageError(`${found.note}: run stop and check the process first`);
  }
  if (await (deps.portAnswers ?? portAnswers)(options.listenPort)) throw new UsageError(`something already answers on ${LOOPBACK}:${options.listenPort}: it was left alone`);
  // The folders of launches that have ended go before a new one is made, so stop and status only ever see one.
  for (const folder of owned) {
    if (!removeOwned(folder.dir)) throw new Error(`${folder.dir}, an earlier launch's folder, could not be removed: run stop`);
  }
  const { folder, out, err } = makeFolder(paths, deps);
  const nonce = crypto.randomBytes(16).toString('hex');
  const args = [
    deps.script ?? __filename, 'serve', '--dir', folder.dir, '--nonce', nonce, '--listen-port', String(options.listenPort), '--model', options.model,
    ...(options.overflowOn.length ? ['--overflow-on', options.overflowOn.join(',')] : []),
  ];
  let child = null;
  let spawnError = null;
  try {
    try {
      child = spawn(deps.execPath ?? process.execPath, args, { detached: true, stdio: ['ignore', out, err] });
    } finally {
      fs.closeSync(out);
      fs.closeSync(err);
    }
    child.on('error', (error) => { spawnError = error; });
    child.unref();
    // Recorded before the server may listen (it waits for this record), so a stop always finds a server that answers.
    (deps.writeOwner ?? writeOwnerRecord)(folder, { pid: child.pid, port: options.listenPort, nonce, startedAt: new Date().toISOString() });
  } catch (error) {
    // Nothing records this launch, so no stop could find it: it is ended here, through its own handle, before reporting.
    const { ended, folderGone } = await abandonLaunch(child, folder);
    const what = ended
      ? `the stand-in it had launched was ended${folderGone ? ' and its folder removed' : ''}`
      : `process ${child.pid} it had launched did not confirm ending; it never listens without a record and ends by itself within ${START_LIMIT_MS / 1000} seconds`;
    throw new Error(`the stand-in's owner record could not be saved (${error.code ?? error.message}); ${what}`);
  }
  const deadline = Date.now() + (deps.startLimitMs ?? START_LIMIT_MS);
  let answered = null;
  while (Date.now() < deadline) {
    // Each request is held to the time left, so whatever answers the port cannot keep this start (and the lock) waiting.
    answered = await getStatus(options.listenPort, Math.min(2_000, Math.max(1, deadline - Date.now())));
    // Only this start's own server counts: a real Ollama (or anything else) on the port never has this nonce.
    if (answered?.standIn === 'fake-ollama' && answered.nonce === nonce) break;
    answered = null;
    if (spawnError || !(deps.alive ?? isAlive)(child.pid)) break;
    await sleep(100);
  }
  let problem = null;
  if (!answered) {
    const why = spawnError?.message ?? (readOwnFile(folder.err) ?? '').trim().split('\n').pop();
    problem = `the stand-in did not start on ${LOOPBACK}:${options.listenPort}${why ? ` (${why})` : ''}`;
  } else if (process.platform === 'darwin') {
    problem = await everyAddressTaken(options.listenPort).then(
      taken => (taken ? `another program began listening on every address on port ${options.listenPort} while the stand-in started, and the stand-in would hide it from this computer` : null),
      error => `whether another program listens on every address on port ${options.listenPort} could not be checked (${error.code ?? error.message})`,
    );
  }
  if (problem) {
    const { ended, folderGone } = await abandonLaunch(child, folder);
    const what = !ended
      ? `process ${child.pid} it had launched did not confirm ending and may still answer there: run stop`
      : `the stand-in was stopped${folderGone ? '' : `, but ${folder.dir} could not be removed: run stop`}`;
    throw new Error(`${problem}; ${what}, and anything else answering there was left alone`);
  }
  write(`AIO_FAKE_OLLAMA_RECEIPT ${JSON.stringify({
    action: 'start', pid: child.pid, listen: `${LOOPBACK}:${options.listenPort}`, model: options.model, overflowOn: options.overflowOn, folder: folder.dir,
  })}\n`);
  write(`fake-ollama: answering on ${LOOPBACK}:${options.listenPort} as model ${options.model}. Stop it with: fake-ollama.js stop\n`);
  return 0;
}

function start(context) {
  return withLock(context.paths, context.deps ?? {}, () => startLocked(context));
}

async function status({ paths, write, deps = {} }) {
  if (!dataFolderPresent(paths)) {
    write(`fake-ollama: not running (the copy's data folder ${paths.data} is not there).\n`);
    return 1;
  }
  const launches = launchFolders(paths).owned.map(folder => ownedProcess(folder, deps));
  const found = launches.find(launch => launch.running);
  if (!found) {
    const notes = launches.map(launch => launch.note).filter(Boolean);
    write(`fake-ollama: not running${notes.length ? ` (${notes.join('; ')})` : ''}.\n`);
    return 1;
  }
  const counts = await getStatus(found.owner.port);
  if (!counts || counts.nonce !== found.owner.nonce) {
    write('fake-ollama: the process is there but does not answer as this stand-in.\n');
    return 1;
  }
  write(`AIO_FAKE_OLLAMA_RECEIPT ${JSON.stringify({
    action: 'status', pid: found.pid, listen: `${LOOPBACK}:${found.owner.port}`, model: counts.model, overflowOn: counts.overflowOn,
    chatRequests: counts.chatRequests, overflowsSent: counts.overflowsSent, generateRefused: counts.generateRefused, otherRequests: counts.otherRequests,
  })}\n`);
  return 0;
}

async function main(argv, env = process.env, write = text => process.stdout.write(text)) {
  try {
    const options = parse(argv);
    if (options.action === 'serve') return await serve(options);
    const paths = ownedPaths(env.AIO_DEV_USER_DATA_PATH);
    const context = { options, paths, write };
    if (options.action === 'start') return await start(context);
    if (options.action === 'status') return await status(context);
    return await stop(context);
  } catch (error) {
    write(`fake-ollama: ${error.message}\n`);
    return error instanceof UsageError ? 2 : 1;
  }
}

module.exports = {
  parse, ownedPaths, createFakeOllama, namesOwnServer, ownedProcess, endProcess, isOwnedFolder, removeOwned, everyAddressTaken, serve, start, stop, status, main,
};

if (require.main === module) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code; });
}
