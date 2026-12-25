#!/usr/bin/env node
'use strict';

/**
 * A stand-in for the Claude CLI that reports a provider usage limit, for live tests of the limit
 * handler. Harness only uses it when it sits at `<live-test profile>/live-test-overrides/claude`
 * (see `resolveLiveTestClaudeStandIn`); install it with:
 *
 *   mkdir -p "$AIO_DEV_USER_DATA_PATH/live-test-overrides" &&
 *   install -m 700 scripts/remote-checks/claude-limit-stand-in.js "$AIO_DEV_USER_DATA_PATH/live-test-overrides/claude"
 *
 * Do this before creating the session: the choice is made when the session is created.
 *
 * Behaviour: answers `--version`, `--help` and `auth status [--json]` (signed in, as a placeholder account at
 * example.invalid); otherwise speaks the stream-json protocol. On each user message it replies with a rejected
 * `rate_limit_event` whose reset is AIO_STAND_IN_RESET_MINUTES (default 3) ahead, then a 429 error result. It never
 * contacts a provider. Each reply is appended to AIO_STAND_IN_LOG when that is set, so a test can see whether it ran.
 *
 * With a `claude-stand-in.json` of `{"mode":"work","workSeconds":N}` beside this script it is the `claude` of a
 * disposable queue worker instead (dev-app.js worker-start --claude-stand-in puts both in that worker's own command
 * folder): each user message is answered, after N seconds (default 30) of pretending to work, with a line of text and a
 * success result, so a job occupies its computer for a known time. Add `"emptyReply":true` to end each turn with no
 * text at all, as a provider's empty reply does. While a file `claude-stand-in.offline` is beside this script, a turn ends
 * instead with Claude Code's own report that it could not connect (its API-error label and wording), as a real Claude does
 * with no network. Nothing is changed in any folder. The settings are a file,
 * not variables set by the launcher, because Harness on Windows runs a `.cmd` launcher's script directly and never
 * runs the launcher's other lines.
 *
 * Quick ask (the side question a resident session answers without writing to its conversation): with `"sideQuestion":
 * "synthetic" | "refusal-fallback" | "answer"` in that same file the stand-in answers a `control_request` of subtype
 * `side_question` with the reply shape Claude Code 2.1.303 sends for it, so Harness's own adapter, control channel, Quick ask
 * service and panel handle it: `synthetic` is the CLI's "(No answer available ...)" placeholder flagged `synthetic`,
 * `refusal-fallback` is a real answer from a second model after the first declined (it names both), `answer` is a plain
 * answer. The file is read again for every side question, so one session can show each shape in turn. The reply text is
 * fixed here and nothing the asker typed is kept or logged. Without the setting a side question is not answered, as before;
 * any other value ends the process with an error instead of quietly choosing a reply. Needs `"mode":"work"` for the session
 * to have an answer on record, which Quick ask requires before it will ask.
 *
 * With `{"mode":"effort-mismatch"}` it is a resident Claude whose effort switch is acknowledged but never applied (the
 * known mismatch the app's in-place switch must fall back from): each user message is answered with a line of text and a
 * success result, `interrupt`, `set_model` and `apply_flag_settings` control requests succeed, and `get_settings` reports
 * the effort this process was started with (its `--effort` flag, or none) however many `apply_flag_settings` asked for
 * another. Any other control request is refused. Unlike the other modes it logs by default, to `claude-stand-in.log`
 * beside this script (AIO_STAND_IN_LOG still wins): `start` (pid, session id, `--effort`), `effort-requested`,
 * `settings-read` (pid, session id, applied effort) and `exit`, which is the process identity and applied effort before
 * and after a switch. It changes no Claude setting or hook anywhere. A mode other than `limit`, `work` or
 * `effort-mismatch` is refused rather than treated as `limit`.
 */

const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const { randomUUID } = require('node:crypto');

const args = process.argv.slice(2);
let logFile = process.env.AIO_STAND_IN_LOG;
const log = (event, detail = {}) => {
  const file = logFile;
  if (file) fs.appendFileSync(file, `${JSON.stringify({ at: new Date().toISOString(), event, pid: process.pid, ...detail })}\n`);
};

if (args.includes('--version')) {
  log('version');
  process.stdout.write('2.1.999 (Claude Code)\n');
  process.exit(0);
}
if (args.includes('--help')) {
  log('help');
  process.stdout.write('Usage: claude [options]\n  --exclude-dynamic-system-prompt-sections\n');
  process.exit(0);
}

if (args[0] === 'auth' && args[1] === 'status') {
  log('auth-status');
  process.stdout.write(`${JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', email: 'stand-in@example.invalid', subscriptionType: 'stand-in' })}\n`);
  process.exit(0);
}

const flagValue = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const sessionId = flagValue('--session-id') || flagValue('--resume') || randomUUID();
const minutes = Number(process.env.AIO_STAND_IN_RESET_MINUTES) > 0 ? Number(process.env.AIO_STAND_IN_RESET_MINUTES) : 3;
const readSettings = () => {
  try { return JSON.parse(fs.readFileSync(path.join(__dirname, 'claude-stand-in.json'), 'utf8')) ?? {}; } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw error;
  }
};
/** The `response` data of a `side_question` reply (Claude Code 2.1.303); fixed text, never built from the question. */
const sideQuestionData = mode => {
  switch (mode) {
    case 'synthetic':
      return { response: '(No answer available: the live-test stand-in has no model.)', synthetic: true };
    case 'refusal-fallback':
      return {
        response: 'Stand-in answer from the fallback model.', synthetic: false,
        refusal_fallback: { original_model: 'live-test-original-model', fallback_model: 'live-test-fallback-model', content: 'Stand-in answer from the fallback model.' },
      };
    case 'answer':
      return { response: 'Stand-in answer.', synthetic: false };
    default:
      throw new Error(`claude stand-in: sideQuestion must be "synthetic", "refusal-fallback" or "answer", not ${JSON.stringify(mode)}`);
  }
};
const settings = readSettings();
if (settings.sideQuestion !== undefined) sideQuestionData(settings.sideQuestion);
const MODES = ['limit', 'work', 'effort-mismatch'];
const mode = settings.mode ?? 'limit';
if (!MODES.includes(mode)) {
  process.stderr.write(`claude-stand-in.json: unknown mode ${JSON.stringify(mode)}; expected one of ${MODES.join(', ')}\n`);
  process.exit(2);
}
const works = mode === 'work';
const mismatch = mode === 'effort-mismatch';
if (mismatch) logFile ??= path.join(__dirname, 'claude-stand-in.log');
const seconds = typeof settings.workSeconds === 'number' ? settings.workSeconds : Number.NaN;
const workMs = (Number.isFinite(seconds) && seconds >= 0 ? seconds : 30) * 1000;
const send = message => process.stdout.write(`${JSON.stringify(message)}\n`);
/** As Claude Code 2.1.303's stream ends a turn whose API port refused connections (seen live, 17 December 2026). */
const reportNoConnection = () => {
  const reply = 'API Error: Connection refused — a firewall or proxy may be blocking it (ECONNREFUSED)';
  send({
    type: 'assistant', session_id: sessionId, error: 'server_error', is_api_error_message: true,
    message: { role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text: reply }] },
  });
  send({
    type: 'result', subtype: 'success', is_error: true, terminal_reason: 'api_error', session_id: sessionId, result: reply,
    duration_ms: workMs, num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 0, output_tokens: 0 },
  });
  log('no-connection-reported');
};
let initialised = false;
// A message being "worked on" when the input closes (a one-shot run) is still answered before the process ends.
let working = 0;
let inputClosed = false;
const exitWhenIdle = () => {
  if (inputClosed && working === 0) { log('exit'); process.exit(0); }
};

// The effort this process was started with is the only one it will ever report (effort-mismatch mode).
const startedEffort = flagValue('--effort');
let appliedModel = (mismatch && flagValue('--model')) || 'live-test-stand-in';

log('start', { sessionId, args: args.filter(arg => arg.startsWith('--')), ...(mismatch ? { startedEffort: startedEffort ?? null } : {}) });
const lines = readline.createInterface({ input: process.stdin });

/** The resident control protocol of effort-mismatch mode: every effort request is acknowledged and none applied. */
const answerControl = message => {
  const id = message.request_id;
  const subtype = message.request?.subtype;
  const reply = response => send({ type: 'control_response', response: { subtype: 'success', request_id: id, ...(response ? { response } : {}) } });
  if (subtype === 'interrupt') return reply();
  if (subtype === 'set_model') {
    if (typeof message.request.model === 'string') appliedModel = message.request.model;
    return reply();
  }
  if (subtype === 'apply_flag_settings') {
    log('effort-requested', { requested: message.request.settings?.effortLevel ?? null, applied: startedEffort ?? null });
    return reply();
  }
  if (subtype === 'get_settings') {
    log('settings-read', { sessionId, appliedEffort: startedEffort ?? null });
    return reply({ applied: { model: appliedModel, ...(startedEffort ? { effort: startedEffort } : {}) } });
  }
  log('control-refused', { subtype: String(subtype) });
  return send({ type: 'control_response', response: { subtype: 'error', request_id: id, error: `The stand-in does not answer ${String(subtype)}` } });
};

lines.on('line', line => {
  let message;
  try { message = JSON.parse(line); } catch { return; }
  if (mismatch && message.type === 'control_request') { answerControl(message); return; }
  if (message.type === 'control_request' && message.request && message.request.subtype === 'side_question') {
    const shape = readSettings().sideQuestion;
    if (shape === undefined) return;
    send({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id, response: sideQuestionData(shape) } });
    log('side-question', { shape });
    return;
  }
  if (message.type !== 'user') return;
  if (!initialised) {
    initialised = true;
    send({ type: 'system', subtype: 'init', session_id: sessionId, claude_code_version: '2.1.999', model: appliedModel, tools: [] });
  }
  if (mismatch) {
    const reply = 'Stand-in answered and changed nothing.';
    send({ type: 'assistant', session_id: sessionId, message: { role: 'assistant', model: appliedModel, content: [{ type: 'text', text: reply }] } });
    send({
      type: 'result', subtype: 'success', is_error: false, session_id: sessionId, result: reply,
      duration_ms: 1, num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 0, output_tokens: 0 },
    });
    log('answered');
    return;
  }
  if (works) {
    working += 1;
    setTimeout(() => {
      if (fs.existsSync(path.join(__dirname, 'claude-stand-in.offline'))) {
        reportNoConnection();
        working -= 1;
        exitWhenIdle();
        return;
      }
      const reply = 'Stand-in worked and changed nothing.';
      if (settings.emptyReply !== true) {
        send({ type: 'assistant', session_id: sessionId, message: { role: 'assistant', model: 'live-test-stand-in', content: [{ type: 'text', text: reply }] } });
      }
      send({
        type: 'result', subtype: 'success', is_error: false, session_id: sessionId, result: settings.emptyReply === true ? '' : reply,
        duration_ms: workMs, num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 0, output_tokens: 0 },
      });
      log('worked', { workMs });
      working -= 1;
      exitWhenIdle();
    }, workMs);
    return;
  }
  const resetsAt = Math.floor(Date.now() / 1000) + minutes * 60;
  send({ type: 'rate_limit_event', session_id: sessionId, rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', resetsAt } });
  send({
    type: 'result', subtype: 'success', is_error: true, api_error_status: 429, session_id: sessionId,
    result: "You've hit your limit", duration_ms: 1, num_turns: 1, total_cost_usd: 0,
    usage: { input_tokens: 0, output_tokens: 0 },
  });
  log('limit-reported', { resetsAt });
});
lines.on('close', () => { inputClosed = true; exitWhenIdle(); });
process.on('SIGTERM', () => { log('exit'); process.exit(0); });
