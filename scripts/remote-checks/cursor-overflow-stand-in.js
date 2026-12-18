#!/usr/bin/env node
'use strict';

/**
 * A stand-in for the Cursor CLI (`cursor-agent`) that reports a context overflow on cue, for live tests of Harness's
 * overflow recovery (one summary, one continued request, a new provider session) without filling a real paid context
 * window. Harness only uses it when it sits at `<live-test profile>/live-test-overrides/cursor-agent` (see
 * `resolveLiveTestCursorStandIn`); install it before creating the session, because the choice is made when the session is
 * created (the folder is emptied again on every start of the copy):
 *
 *   mkdir -p -m 700 "$AIO_DEV_USER_DATA_PATH/live-test-overrides" &&
 *   install -m 700 scripts/remote-checks/cursor-overflow-stand-in.js "$AIO_DEV_USER_DATA_PATH/live-test-overrides/cursor-agent" &&
 *   printf '%s' '{"marker":"LT-OVERFLOW-1","overflowTimes":1}' > "$AIO_DEV_USER_DATA_PATH/live-test-overrides/cursor-stand-in.json"
 *
 * Behaviour: `--version` (alone) prints a version line, so Harness sees the tool as available. With `acp` among its
 * arguments (Harness runs `cursor-agent [--force ...] acp [--model <id>]`) it speaks the Agent Client Protocol as
 * newline-delimited JSON-RPC on stdin and stdout, as `cursor-agent acp` does: `initialize`, `authenticate`, `session/new`
 * (a fresh session id for every call, so every process has its own), `session/set_config_option`, `session/prompt` and
 * `session/cancel`. A prompt that contains `marker` is answered with a JSON-RPC error for an over-long prompt, for the first
 * `overflowTimes` (0 to 3) such prompts; every other prompt, and later marker prompts, get one short reply chunk and
 * `end_turn`. It never contacts a provider, runs no tool and ends when its input closes.
 *
 * The settings are the file `cursor-stand-in.json` beside this script: `marker` (4 to 64 visible characters, no spaces) and
 * `overflowTimes` (integer 0 to 3), and nothing else. A missing or invalid file ends an `acp` call with exit 2 before
 * anything is answered: there is no default that would hide a mistake. How many overflows were given is kept in
 * `cursor-stand-in.state.json` beside the script, so the count survives the restart, which is a new process. Both files
 * and the log must be plain files of their own: a link in the place of any of them, a second name for one, or anything that
 * is not a plain file (a named pipe, a folder) is refused with exit 2, never followed and never waited on.
 *
 * Several stand-in processes may share the folder at once (more than one Cursor chat in the same copy, or a restart that
 * starts before the old process has gone). Each prompt reads the count, decides, saves the count and writes its log line
 * while holding `cursor-stand-in.lock` (created exclusively, so a link or anything else in its place is never used), so
 * every prompt gets its answer and its own call number and the overflows given never exceed `overflowTimes`. The lock is
 * held for a moment; one still there after a few seconds (left by a stand-in that was killed) ends the call with exit 2 and
 * asks for it to be removed, rather than being taken over on a guess.
 *
 * Every prompt appends one line of counts and flags to `cursor-stand-in.log` beside the script (a link in its place is
 * refused, never followed): `call`, `pid`, `sessionId`, `outcome` (`reply` or `overflow`), `promptChars`, `hasSummary`,
 * `hasInterruptedRequest`, `markerCount`. The prompt's text is never kept or logged. The log is checked before the count is
 * saved, so a refused log uses up no overflow: after fixing it, the next marker prompt still gets the error.
 *
 * The overflow wording is a stand-in's own (an `invalid_argument` status with an "input too long" message that Harness's
 * overflow phrase list knows); that real Cursor words its context overflow this way is not proven here.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const readline = require('node:readline');

const SETTINGS_FILE = path.join(__dirname, 'cursor-stand-in.json');
const STATE_FILE = path.join(__dirname, 'cursor-stand-in.state.json');
const LOCK_FILE = path.join(__dirname, 'cursor-stand-in.lock');
const LOCK_WAIT_MS = 3000;
const LOG_FILE = path.join(__dirname, 'cursor-stand-in.log');
const OVERFLOW_ERROR = '[invalid_argument] Prompt is too long: 1100000 tokens exceeds the maximum of 1000000 tokens for this model.';
const MAX_OVERFLOW_TIMES = 3;
const PROTOCOL_VERSION = 1;
// Every open of the stand-in's own files: never through a link, and never waiting for a named pipe's other end.
const NO_FOLLOW_NO_WAIT = (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0);

function fail(message) {
  process.stderr.write(`cursor-stand-in: ${message}\n`);
  process.exit(2);
}

/**
 * Reads one of the stand-in's own files. A missing file gives null and an unreadable or invalid one gives undefined. A
 * link in its place, a file with a second name, or anything other than a plain file is refused (exit 2) and never
 * followed: the stand-in only reads what lives in its own folder. The open does not wait, so a named pipe in the file's
 * place is refused at once instead of hanging the stand-in.
 */
function readJson(file) {
  const name = path.basename(file);
  let fd;
  try { fd = fs.openSync(file, fs.constants.O_RDONLY | NO_FOLLOW_NO_WAIT); } catch (error) {
    if (error && error.code === 'ENOENT') return null;
    if (error && (error.code === 'ELOOP' || error.code === 'EMLINK')) return fail(`${name} is a link; remove it and try again`);
    return undefined;
  }
  try {
    const info = fs.fstatSync(fd);
    if (!info.isFile() || info.nlink !== 1) return fail(`${name} is not a plain file of its own; remove it and try again`);
    return JSON.parse(fs.readFileSync(fd, 'utf8'));
  } catch {
    return undefined;
  } finally {
    fs.closeSync(fd);
  }
}

function readSettings() {
  const raw = readJson(SETTINGS_FILE);
  if (raw === null) fail('cursor-stand-in.json is missing; write {"marker":"LT-OVERFLOW-1","overflowTimes":1} beside the stand-in');
  if (raw === undefined || typeof raw !== 'object' || Array.isArray(raw)) fail('cursor-stand-in.json is not a JSON object');
  const unknown = Object.keys(raw).filter(key => key !== 'marker' && key !== 'overflowTimes');
  if (unknown.length > 0) fail(`cursor-stand-in.json has unknown settings: ${unknown.join(', ')}`);
  if (typeof raw.marker !== 'string' || !/^[\x21-\x7e]{4,64}$/.test(raw.marker)) fail('"marker" must be 4 to 64 visible characters with no spaces');
  if (!Number.isInteger(raw.overflowTimes) || raw.overflowTimes < 0 || raw.overflowTimes > MAX_OVERFLOW_TIMES) {
    fail(`"overflowTimes" must be a whole number from 0 to ${MAX_OVERFLOW_TIMES}`);
  }
  return { marker: raw.marker, overflowTimes: raw.overflowTimes };
}

/** Counts how many prompts and overflows this stand-in has handled so far. */
function readState() {
  const raw = readJson(STATE_FILE);
  if (raw === undefined) fail('cursor-stand-in.state.json is damaged; delete it to start counting again');
  const state = raw ?? {};
  const count = value => (Number.isInteger(value) && value >= 0 ? value : 0);
  return { calls: count(state.calls), overflows: count(state.overflows) };
}

function writeState(state) {
  // Called only under the lock, so no other stand-in uses the temporary name meanwhile. Replace the file rather than write
  // through it: a link left at the temporary name or at the count file is not followed.
  fs.rmSync(`${STATE_FILE}.tmp`, { force: true });
  fs.writeFileSync(`${STATE_FILE}.tmp`, JSON.stringify(state), { mode: 0o600, flag: 'wx' });
  fs.renameSync(`${STATE_FILE}.tmp`, STATE_FILE);
}

let holdingLock = false;
// fail() ends the process at once, skipping `finally`; a refusal made while holding the lock must still release it.
process.on('exit', () => { if (holdingLock) fs.rmSync(LOCK_FILE, { force: true }); });

/**
 * Runs `work` while holding the count lock, so stand-ins sharing the folder update the count and log one at a time. The
 * lock file is created exclusively (an existing file, link or pipe in its place counts as held and is never opened).
 */
function withCountLock(work) {
  const pause = new Int32Array(new SharedArrayBuffer(4));
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      fs.closeSync(fs.openSync(LOCK_FILE, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | NO_FOLLOW_NO_WAIT, 0o600));
      break;
    } catch (error) {
      if (!error || error.code !== 'EEXIST') return fail(`cannot create cursor-stand-in.lock (${error && error.code})`);
      if (Date.now() >= deadline) {
        return fail(`cursor-stand-in.lock is still held after ${LOCK_WAIT_MS / 1000} seconds; if no stand-in is answering a prompt, remove it and try again`);
      }
      Atomics.wait(pause, 0, 0, 10);
    }
  }
  holdingLock = true;
  try {
    return work();
  } finally {
    holdingLock = false;
    fs.rmSync(LOCK_FILE, { force: true });
  }
}

/**
 * Opens the log for appending without following a link; the stand-in refuses to run when it cannot. A symbolic link, a
 * folder, and a named pipe (the open does not wait for a reader) are refused at open; a file with a second name (a hard
 * link), or anything else that is not a plain file, is refused before anything is written to it. Called before the count
 * is saved, so a refused log never uses up an overflow that was not delivered.
 */
function openLog() {
  const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_APPEND | NO_FOLLOW_NO_WAIT;
  let fd;
  try { fd = fs.openSync(LOG_FILE, flags, 0o600); } catch (error) {
    return fail(`cannot append to cursor-stand-in.log (${error && error.code}); remove it and try again`);
  }
  const info = fs.fstatSync(fd);
  if (!info.isFile() || info.nlink !== 1) {
    fs.closeSync(fd);
    return fail('cursor-stand-in.log is not a plain file of its own; remove it and try again');
  }
  return fd;
}

function send(message) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
}

function occurrences(text, needle) {
  let count = 0;
  for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + needle.length)) count++;
  return count;
}

/** The text of a `session/prompt`'s content blocks, joined. Non-text blocks carry no marker and are skipped. */
function promptText(params) {
  const blocks = params && Array.isArray(params.prompt) ? params.prompt : [];
  return blocks.filter(block => block && block.type === 'text' && typeof block.text === 'string').map(block => block.text).join('\n');
}

function serve() {
  const settings = readSettings();
  const pid = process.pid;
  let sessionId = null;

  function prompt(id, params) {
    const text = promptText(params);
    const markerCount = occurrences(text, settings.marker);
    const { call, overflow } = withCountLock(() => {
      const state = readState();
      const overflowNow = markerCount > 0 && state.overflows < settings.overflowTimes;
      state.calls += 1;
      if (overflowNow) state.overflows += 1;
      // The log is checked first: the count is saved only once the line can be written and the answer will be sent.
      const logFd = openLog();
      try {
        writeState(state);
        fs.writeSync(logFd, `${JSON.stringify({
          at: new Date().toISOString(),
          call: state.calls,
          pid,
          sessionId: params && typeof params.sessionId === 'string' ? params.sessionId : sessionId,
          outcome: overflowNow ? 'overflow' : 'reply',
          promptChars: text.length,
          hasSummary: text.includes('<summary>'),
          hasInterruptedRequest: text.includes('<interrupted_request>'),
          markerCount,
        })}\n`);
      } finally { fs.closeSync(logFd); }
      return { call: state.calls, overflow: overflowNow };
    });
    if (overflow) {
      send({ id, error: { code: -32603, message: OVERFLOW_ERROR } });
      return;
    }
    const reply = `Stand-in reply for call ${call}.`;
    send({ method: 'session/update', params: { sessionId: params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: reply } } } });
    send({ id, result: { stopReason: 'end_turn', usage: { inputTokens: 40, outputTokens: 8, totalTokens: 48 } } });
  }

  function handle(message) {
    if (!message || typeof message !== 'object' || typeof message.method !== 'string') return;
    const { id, method, params } = message;
    if (id === undefined || id === null) return; // a notification such as session/cancel needs no answer
    switch (method) {
      case 'initialize':
        send({ id, result: { protocolVersion: PROTOCOL_VERSION, agentCapabilities: { loadSession: false }, agentInfo: { name: 'cursor-live-test-stand-in', version: '0.0.0' }, authMethods: [{ id: 'cursor_login', name: 'Cursor Login' }] } });
        return;
      case 'authenticate':
      case 'session/set_config_option':
        send({ id, result: {} });
        return;
      case 'session/new':
        sessionId = `lt-cursor-${crypto.randomUUID()}`;
        send({ id, result: { sessionId } });
        return;
      case 'session/prompt':
        prompt(id, params);
        return;
      default:
        send({ id, error: { code: -32601, message: `Method not found: ${method}` } });
    }
  }

  const lines = readline.createInterface({ input: process.stdin });
  lines.on('line', line => {
    if (!line.trim()) return;
    let message;
    try { message = JSON.parse(line); } catch { return; }
    handle(message);
  });
  lines.on('close', () => process.exit(0));
}

function main(args) {
  if (args.length === 1 && args[0] === '--version') {
    process.stdout.write('cursor-agent 0.0.0-live-test-stand-in\n');
    return;
  }
  if (!args.includes('acp')) fail('only --version and ... acp ... (the Agent Client Protocol on stdin and stdout) are supported');
  serve();
}

main(process.argv.slice(2));
