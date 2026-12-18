#!/usr/bin/env node
'use strict';

/**
 * A stand-in for the Antigravity CLI (`agy`) that reports a context overflow on cue, for live tests of Harness's overflow
 * recovery (one summary, one continued request, a new provider session) without sending a million tokens to a real
 * provider. Harness only uses it when it sits at `<live-test profile>/live-test-overrides/agy` (see
 * `resolveLiveTestAntigravityStandIn`); install it before creating the session, because the choice is made when the
 * session is created (the folder is emptied again on every start of the copy):
 *
 *   mkdir -p -m 700 "$AIO_DEV_USER_DATA_PATH/live-test-overrides" &&
 *   install -m 700 scripts/remote-checks/antigravity-overflow-stand-in.js "$AIO_DEV_USER_DATA_PATH/live-test-overrides/agy" &&
 *   printf '%s' '{"marker":"LT-OVERFLOW-1","overflowTimes":1}' > "$AIO_DEV_USER_DATA_PATH/live-test-overrides/antigravity-stand-in.json"
 *
 * Behaviour: answers `--version` (so Harness sees agy as available); otherwise speaks the stream-json protocol that
 * `agy --output-format stream-json --print <prompt>` speaks (see antigravity-stream-json.ts). A prompt that contains
 * `marker` is answered with agy's error `result` for an input that is too long, for the first `overflowTimes` (0 to 3)
 * such prompts; every other prompt, and later marker prompts, get a short reply and a success `result`. Each process
 * reports a fresh `conversation_id`, as each agy process does. It never contacts a provider and never starts anything.
 *
 * The settings are the file `antigravity-stand-in.json` beside this script: `marker` (4 to 64 visible characters, no
 * spaces) and `overflowTimes` (integer 0 to 3), and nothing else. A missing or invalid file ends a `--print` call with
 * exit 2: there is no default that would hide a mistake. How many overflows were given is kept in
 * `antigravity-stand-in.state.json` beside the script, so the count survives the restart, which is a new process.
 *
 * Every call appends one line of counts and flags to `antigravity-stand-in.log` beside the script (a link in its place is
 * refused, never followed): `call`, `pid`, `conversationId`, `outcome` (`reply` or `overflow`), `promptChars`, `hasSummary`,
 * `hasInterruptedRequest`, `markerCount`. The prompt's text is never kept or logged.
 *
 * The overflow wording is Google's own message for an over-long input, and the `result` shape is the one agy 1.5.3
 * reports for a failed turn; that real agy words its own context overflow this way is not proven here.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const SETTINGS_FILE = path.join(__dirname, 'antigravity-stand-in.json');
const STATE_FILE = path.join(__dirname, 'antigravity-stand-in.state.json');
const LOG_FILE = path.join(__dirname, 'antigravity-stand-in.log');
const OVERFLOW_ERROR = 'INVALID_ARGUMENT: The input token count (1100000) exceeds the maximum number of tokens allowed (1048576).';
const MAX_OVERFLOW_TIMES = 3;

function fail(message) {
  process.stderr.write(`antigravity-stand-in: ${message}\n`);
  process.exit(2);
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (error) {
    if (error && error.code === 'ENOENT') return null;
    return undefined;
  }
}

function readSettings() {
  const raw = readJson(SETTINGS_FILE);
  if (raw === null) fail('antigravity-stand-in.json is missing; write {"marker":"LT-OVERFLOW-1","overflowTimes":1} beside the stand-in');
  if (raw === undefined || typeof raw !== 'object' || Array.isArray(raw)) fail('antigravity-stand-in.json is not a JSON object');
  const unknown = Object.keys(raw).filter(key => key !== 'marker' && key !== 'overflowTimes');
  if (unknown.length > 0) fail(`antigravity-stand-in.json has unknown settings: ${unknown.join(', ')}`);
  if (typeof raw.marker !== 'string' || !/^[\x21-\x7e]{4,64}$/.test(raw.marker)) fail('"marker" must be 4 to 64 visible characters with no spaces');
  if (!Number.isInteger(raw.overflowTimes) || raw.overflowTimes < 0 || raw.overflowTimes > MAX_OVERFLOW_TIMES) {
    fail(`"overflowTimes" must be a whole number from 0 to ${MAX_OVERFLOW_TIMES}`);
  }
  return { marker: raw.marker, overflowTimes: raw.overflowTimes };
}

/** Counts how many calls and overflows this stand-in has made so far. */
function readState() {
  const raw = readJson(STATE_FILE);
  if (raw === undefined) fail('antigravity-stand-in.state.json is damaged; delete it to start counting again');
  const state = raw ?? {};
  const count = value => (Number.isInteger(value) && value >= 0 ? value : 0);
  return { calls: count(state.calls), overflows: count(state.overflows) };
}

function writeState(state) {
  // Replace the file rather than write through it: a link left at the temporary name or at the count file is not followed.
  fs.rmSync(`${STATE_FILE}.tmp`, { force: true });
  fs.writeFileSync(`${STATE_FILE}.tmp`, JSON.stringify(state), { mode: 0o600, flag: 'wx' });
  fs.renameSync(`${STATE_FILE}.tmp`, STATE_FILE);
}

/** Opens the log for appending without following a link; the stand-in refuses to run when it cannot. */
function openLog() {
  const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_APPEND | (fs.constants.O_NOFOLLOW || 0);
  try { return fs.openSync(LOG_FILE, flags, 0o600); } catch (error) {
    return fail(`cannot append to antigravity-stand-in.log (${error && error.code}); remove it and try again`);
  }
}

function emit(event) {
  process.stdout.write(`${JSON.stringify(event)}\n`);
}

function occurrences(text, needle) {
  let count = 0;
  for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + needle.length)) count++;
  return count;
}

/**
 * Harness always puts `--print <prompt>` last (see antigravity-cli-adapter.ts), so the prompt is the final argument and
 * `--print` is the one before it. The prompt's own text is never read as a switch: `--print` and `--version` are valid prompts.
 */
function promptOf(args) {
  return args.length >= 2 && args[args.length - 2] === '--print' ? args[args.length - 1] : null;
}

function main(args) {
  if (args.length === 1 && args[0] === '--version') {
    process.stdout.write('agy 0.0.0-live-test-stand-in\n');
    return;
  }
  const prompt = promptOf(args);
  if (prompt === null) fail('only --version and ... --print <prompt> (the prompt last) are supported');

  const settings = readSettings();
  const state = readState();
  const logFd = openLog();
  const markerCount = occurrences(prompt, settings.marker);
  const overflow = markerCount > 0 && state.overflows < settings.overflowTimes;
  state.calls += 1;
  if (overflow) state.overflows += 1;
  writeState(state);

  const conversationId = `lt-stand-in-${crypto.randomUUID()}`;
  fs.writeSync(logFd, `${JSON.stringify({
    at: new Date().toISOString(),
    call: state.calls,
    pid: process.pid,
    conversationId,
    outcome: overflow ? 'overflow' : 'reply',
    promptChars: prompt.length,
    hasSummary: prompt.includes('<summary>'),
    hasInterruptedRequest: prompt.includes('<interrupted_request>'),
    markerCount,
  })}\n`);
  fs.closeSync(logFd);

  emit({ event: 'init', conversation_id: conversationId, init: { model: 'live-test-stand-in', cwd: process.cwd(), tools: [] } });
  if (overflow) {
    emit({ event: 'result', result: { status: 'ERROR', response: '', error: OVERFLOW_ERROR } });
    return;
  }
  const reply = `Stand-in reply for call ${state.calls}.`;
  const usage = { input_tokens: 40, output_tokens: 8, total_tokens: 48 };
  emit({ event: 'step_update', step_update: { step_index: 0, state: 'DONE', step_type: 'agent_response', text_delta: reply, usage } });
  emit({ event: 'result', result: { status: 'SUCCESS', response: reply, usage } });
}

main(process.argv.slice(2));
