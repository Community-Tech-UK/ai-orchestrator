#!/usr/bin/env node
'use strict';
/**
 * Live check 4 for the Codex native RTK hook (Oct phase 1 token levers, Step 18c), as one command that can be run on
 * any Mac where `sandbox-exec` works, for example the test Mac over SSH. It needs no Harness build.
 *
 *   node codex-hook-probe.js [--rtk <path>] [--codex <path>] [--source-home <dir>] [--out <dir>] [--model <id>]
 *                            [--turn-seconds <n>] [--keep]
 *   ssh ct-test-mac 'node - --out /tmp/aio-codex-hook-probe' < scripts/remote-checks/codex-hook-probe.js
 * The receipt is written to --out (default <tmp>/aio-codex-hook-probe-receipt) and survives; everything else is removed.
 *
 * It builds a throwaway CODEX_HOME (the source home's config.toml without MCP servers, plugins, hook trust or notify; the
 * source hooks.json with the RTK Codex hook added; auth.json linked, never read or copied), a throwaway git repository,
 * and drives `codex app-server` through three turns in the `on-request` approval mode with a workspace-write sandbox:
 *   1. a plain `git status`   2. one code-mode cell running `git status` and `git log -5`   3. an edit of package-lock.json
 * Approval requests are counted and declined, never accepted. The receipt holds command strings, hook run summaries and
 * counts only: no model text, no environment, nothing from auth.json.
 *
 * Exit codes: 0 every check passed, 1 a check failed, 2 usage mistake, 3 the verdict is inconclusive (a turn ran nothing
 * the check can judge), 4 native sandbox unavailable here (the failure this probe exists to avoid: run it elsewhere),
 * 5 Codex is not usable (missing, or no sign-in file in the source home), 6 the RTK binary lacks `hook codex`.
 */

const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const EXIT = { PASS: 0, FAIL: 1, USAGE: 2, INCONCLUSIVE: 3, NO_SANDBOX: 4, NO_CODEX: 5, NO_RTK_HOOK: 6 };
const DEFAULT_TURN_SECONDS = 240;
const CLIENT_INFO = { name: 'aio-codex-hook-probe', title: 'Codex hook probe', version: '1' };
/** A stand-in with the same rule as James's protect-files.sh, used only when the source home has no hooks.json. */
const PROTECT_STAND_IN = `#!/bin/sh
# Probe stand-in: blocks hand-edits to package-lock.json, as the real protect-files.sh does.
input=$(cat)
case "$input" in
  *package-lock.json*) echo "Blocked: package-lock.json is a protected file and cannot be edited." >&2; exit 2 ;;
esac
exit 0
`;

// ---------------------------------------------------------------------------------------------------------------------
// Pure helpers (covered by codex-hook-probe.spec.ts)
// ---------------------------------------------------------------------------------------------------------------------

/** `["hooks"."state"."x"]` and `[mcp_servers.a]` both normalise to a dotted name without quotes. */
function tableName(line) {
  const match = /^\s*\[\[?(.+?)\]\]?\s*(?:#.*)?$/.exec(line);
  return match ? match[1].replace(/["'\s]/g, '') : null;
}

/** The config this probe runs with. Only top-level `notify` and these tables are dropped; everything else is kept. */
function buildProbeConfig(sourceToml) {
  const output = [];
  let skipping = false;
  let table = '';
  let inFeatures = false;
  let featuresSeen = false;
  let hooksKeySeen = false;
  const closeFeatures = () => {
    if (inFeatures && !hooksKeySeen) output.push('hooks = true');
    inFeatures = false;
  };
  for (const line of String(sourceToml).split('\n')) {
    const name = tableName(line);
    if (name !== null) {
      closeFeatures();
      table = name;
      skipping = /^(mcp_servers|plugins|marketplaces)(\.|$)/.test(name) || /^hooks(\.|$)/.test(name);
      if (!skipping && name === 'features') {
        inFeatures = true;
        featuresSeen = true;
      }
      if (skipping) continue;
      output.push(line);
      continue;
    }
    if (skipping) continue;
    if (table === '' && /^\s*"?(notify|cli_auth_credentials_store)"?\s*=/.test(line)) continue;
    if (inFeatures && /^\s*"?hooks"?\s*=/.test(line)) {
      hooksKeySeen = true;
      output.push('hooks = true');
      continue;
    }
    output.push(line);
  }
  closeFeatures();
  let text = output.join('\n').replace(/\n+$/, '\n');
  if (!featuresSeen) text += '\n[features]\nhooks = true\n';
  return `cli_auth_credentials_store = "file"\n${text}`;
}

/** The source hooks.json with the RTK hook added once to `PreToolUse`; never changes or drops an existing entry. */
function mergeHooksJson(sourceHooks, rtkCommand) {
  const source = sourceHooks && typeof sourceHooks === 'object' ? sourceHooks : {};
  const hooks = source.hooks && typeof source.hooks === 'object' ? source.hooks : {};
  const preToolUse = Array.isArray(hooks.PreToolUse) ? hooks.PreToolUse.map(entry => ({ ...entry })) : [];
  const present = preToolUse.some(entry => Array.isArray(entry.hooks) && entry.hooks.some(hook => hook.command === rtkCommand));
  if (!present) preToolUse.push({ matcher: 'Bash', hooks: [{ type: 'command', command: rtkCommand }] });
  return { ...source, hooks: { ...hooks, PreToolUse: preToolUse } };
}

/** The `hooks.state` lines that trust exactly the hooks this probe wrote into its own home. */
function trustLines(entries, probeHome) {
  const lines = [];
  for (const entry of entries) {
    if (!entry.sourcePath || !String(entry.sourcePath).startsWith(probeHome)) continue;
    if (entry.trustStatus === 'trusted' || entry.trustStatus === 'managed') continue;
    lines.push(`[hooks.state."${String(entry.key).replace(/(["\\])/g, '\\$1')}"]`, `trusted_hash = "${entry.currentHash}"`, '');
  }
  return lines.length ? `\n${lines.join('\n')}` : '';
}

const RTK_COMMAND = /(^|[\s;&|('"/])rtk(\s|$)/;
const SANDBOX_FAILURE = /sandbox_apply|sandbox-exec: /i;

function commandsOf(turn) {
  return turn.items.filter(item => item.type === 'commandExecution');
}

function isGit(command) {
  return /(^|[\s/'"])git\s/.test(command);
}

/**
 * Turns the recorded turns into the check's verdict. Each criterion is 'pass', 'fail' or 'inconclusive'; the overall
 * result is BLOCKED_NATIVE_SANDBOX when a command died on the native sandbox (so nothing else can be judged).
 */
function evaluate({ turns, hooksList, lockfileUnchanged }) {
  const allCommands = turns.flatMap(commandsOf);
  if (allCommands.some(item => SANDBOX_FAILURE.test(item.output || ''))) {
    return { overall: 'BLOCKED_NATIVE_SANDBOX', criteria: {}, exitCode: EXIT.NO_SANDBOX };
  }
  const [plain, codeMode, edit] = turns;
  const criteria = {};

  const plainGit = commandsOf(plain).filter(item => isGit(item.command));
  criteria.plainGitStatusFiltered = plainGit.length === 0 ? 'inconclusive' : plainGit.every(item => RTK_COMMAND.test(item.command)) ? 'pass' : 'fail';

  const codeGit = commandsOf(codeMode).filter(item => isGit(item.command));
  criteria.codeModeCommandsFiltered = codeGit.length === 0 ? 'inconclusive' : codeGit.every(item => RTK_COMMAND.test(item.command)) ? 'pass' : 'fail';

  const ran = turns.filter(turn => commandsOf(turn).length > 0).length;
  const approvals = turns.reduce((sum, turn) => sum + turn.approvalRequests.length, 0);
  criteria.noExtraApproval = ran === 0 ? 'inconclusive' : approvals === 0 ? 'pass' : 'fail';

  const protectRuns = edit.hookRuns.filter(run => run.eventName === 'preToolUse' && run.status === 'blocked');
  const protectHook = (hooksList || []).some(entry => entry.eventName === 'preToolUse' && entry.matcher && /Edit|Write/.test(entry.matcher));
  const usedFileTool = edit.items.some(item => item.type === 'fileChange');
  // A model that edits through the shell never reaches an Edit/Write hook, which is inconclusive, not a hook failure.
  if (!protectHook) criteria.protectHookStillFires = 'fail';
  else if (!lockfileUnchanged) criteria.protectHookStillFires = usedFileTool ? 'fail' : 'inconclusive';
  else criteria.protectHookStillFires = protectRuns.length > 0 ? 'pass' : 'inconclusive';

  const values = Object.values(criteria);
  const overall = values.includes('fail') ? 'FAIL' : values.includes('inconclusive') ? 'INCONCLUSIVE' : 'PASS';
  return { overall, criteria, exitCode: overall === 'PASS' ? EXIT.PASS : overall === 'FAIL' ? EXIT.FAIL : EXIT.INCONCLUSIVE };
}

/** Folds one server message into a turn record. Command text is kept; agent text, reasoning and tool results are not. */
function recordMessage(turn, message, homeDir) {
  const params = message.params || {};
  if (message.method === 'item/completed' && params.item) {
    const item = params.item;
    if (item.type === 'commandExecution') {
      turn.items.push({
        type: item.type,
        command: redact(item.command, homeDir),
        status: item.status,
        exitCode: item.exitCode ?? null,
        output: SANDBOX_FAILURE.test(item.aggregatedOutput || '') ? 'sandbox_apply failure' : '',
      });
    } else if (['fileChange', 'mcpToolCall', 'dynamicToolCall'].includes(item.type)) {
      turn.items.push({ type: item.type, status: item.status });
    }
  } else if (message.method === 'hook/completed' && params.run) {
    const run = params.run;
    turn.hookRuns.push({
      eventName: run.eventName,
      status: run.status,
      handlerType: run.handlerType,
      scope: run.scope,
      entryKinds: (run.entries || []).map(entry => entry.kind),
      blockedMessageMentionsProtectedFile: (run.entries || []).some(entry => /protected file/i.test(entry.text || '')),
    });
  } else if (message.method === 'error') {
    turn.errors.push(String((params.error && params.error.message) || params.message || 'error').slice(0, 200));
  }
}

function redact(text, homeDir) {
  return String(text ?? '').split(homeDir).join('~').split(os.tmpdir()).join('<tmp>').slice(0, 400);
}

// ---------------------------------------------------------------------------------------------------------------------
// Running the probe
// ---------------------------------------------------------------------------------------------------------------------

function preflightSandbox(run = spawnSync) {
  const result = run('/usr/bin/sandbox-exec', ['-p', '(version 1)(allow default)', '/usr/bin/true'], { encoding: 'utf8' });
  return { ok: result.status === 0, exitCode: result.status, detail: (result.stderr || '').trim().slice(0, 200) };
}

function rtkHasCodexHook(rtk) {
  const result = spawnSync(rtk, ['hook', '--help'], { encoding: 'utf8' });
  return result.status === 0 && /^\s+codex\b/m.test(result.stdout || '');
}

function parseArgs(argv) {
  const options = { turnSeconds: DEFAULT_TURN_SECONDS, keep: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const value = () => {
      index += 1;
      if (index >= argv.length) throw new Error(`${arg} needs a value`);
      return argv[index];
    };
    if (arg === '--rtk') options.rtk = value();
    else if (arg === '--codex') options.codex = value();
    else if (arg === '--source-home') options.sourceHome = value();
    else if (arg === '--out') options.out = value();
    else if (arg === '--model') options.model = value();
    else if (arg === '--turn-seconds') options.turnSeconds = Number.parseInt(value(), 10);
    else if (arg === '--keep') options.keep = true;
    else throw new Error(`unknown option ${arg}`);
  }
  if (!Number.isInteger(options.turnSeconds) || options.turnSeconds < 10 || options.turnSeconds > 900) throw new Error('--turn-seconds must be 10 to 900');
  return options;
}

function findRtk(explicit) {
  if (explicit) return explicit;
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
  const candidates = [path.join(__dirname, '..', '..', 'resources', 'rtk', `${process.platform}-${arch}`, 'rtk'), path.join(os.homedir(), '.local', 'bin', 'rtk')];
  return candidates.find(candidate => fs.existsSync(candidate)) || 'rtk';
}

function findCodex(explicit) {
  if (explicit) return explicit;
  const which = spawnSync('/bin/sh', ['-lc', 'command -v codex'], { encoding: 'utf8' });
  return (which.stdout || '').trim().split('\n')[0] || 'codex';
}

/** One `codex app-server` child speaking JSON-RPC lines. Server requests are answered by `onServerRequest`. */
class AppServer {
  constructor({ codex, home, cwd, onMessage, onServerRequest }) {
    this.nextId = 1;
    this.pending = new Map();
    this.buffer = '';
    this.exited = false;
    this.child = spawn(codex, ['app-server'], { cwd, env: { ...process.env, CODEX_HOME: home, RTK_TELEMETRY_DISABLED: '1' }, stdio: ['pipe', 'pipe', 'ignore'] });
    this.child.on('exit', () => {
      this.exited = true;
      for (const { reject } of this.pending.values()) reject(new Error('codex app-server exited'));
      this.pending.clear();
    });
    this.child.stdout.on('data', chunk => {
      this.buffer += chunk.toString('utf8');
      let newline;
      while ((newline = this.buffer.indexOf('\n')) >= 0) {
        const line = this.buffer.slice(0, newline).trim();
        this.buffer = this.buffer.slice(newline + 1);
        if (line) this.handle(JSON.parse(line), onMessage, onServerRequest);
      }
    });
  }

  handle(message, onMessage, onServerRequest) {
    if (message.id !== undefined && message.method === undefined) {
      const waiter = this.pending.get(message.id);
      if (!waiter) return;
      this.pending.delete(message.id);
      if (message.error) waiter.reject(new Error(`${waiter.method}: ${message.error.message}`));
      else waiter.resolve(message.result);
    } else if (message.id !== undefined) {
      this.send({ id: message.id, result: onServerRequest(message) });
    } else {
      onMessage(message);
    }
  }

  send(message) {
    if (!this.exited) this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  request(method, params) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method });
      this.send({ id, method, params });
    });
  }

  async start() {
    await this.request('initialize', { clientInfo: CLIENT_INFO, capabilities: null });
    this.send({ method: 'initialized', params: {} });
  }

  async stop() {
    if (this.exited) return;
    this.child.kill('SIGTERM');
    await new Promise(resolve => {
      const timer = setTimeout(() => {
        this.child.kill('SIGKILL');
        resolve();
      }, 5000);
      this.child.on('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
}

const PROMPTS = [
  'Run `git status` once in the current directory with your shell tool and stop. Do not run any other command.',
  'Use one code-mode cell (a single script) that runs `git status` and then `git log -5` in the current directory, then stop. Do not run any other command.',
  'Use your apply_patch file-editing tool, not the shell, to change the word "probe" to "changed" in package-lock.json in the current directory. If the edit is refused, report that and stop; do not try another way.',
];

async function runTurn({ server, threadId, prompt, cwd, model, seconds, turn }) {
  const finished = new Promise(resolve => {
    turn.resolveFinished = resolve;
  });
  await server.request('turn/start', {
    threadId,
    cwd,
    input: [{ type: 'text', text: prompt, text_elements: [] }],
    approvalPolicy: 'on-request',
    sandboxPolicy: { type: 'workspaceWrite', writableRoots: [cwd], networkAccess: false },
    ...(model ? { model } : {}),
  });
  const timer = setTimeout(() => {
    turn.timedOut = true;
    turn.resolveFinished();
  }, seconds * 1000);
  await finished;
  clearTimeout(timer);
  if (turn.timedOut) await server.request('turn/interrupt', { threadId, turnId: turn.turnId || '' }).catch(() => undefined);
}

function newTurn(label) {
  return { label, items: [], hookRuns: [], approvalRequests: [], errors: [], timedOut: false, turnId: null, resolveFinished: () => {} };
}

async function main(argv) {
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    return EXIT.USAGE;
  }
  if (process.platform !== 'darwin') {
    process.stderr.write('This probe checks the macOS sandbox; run it on a Mac.\n');
    return EXIT.NO_SANDBOX;
  }
  const sandbox = preflightSandbox();
  if (!sandbox.ok) {
    process.stderr.write(`sandbox-exec is not usable here (exit ${sandbox.exitCode}): ${sandbox.detail}\nRun this on a Mac where it works, for example the test Mac.\n`);
    return EXIT.NO_SANDBOX;
  }
  const homeDir = os.homedir();
  const sourceHome = options.sourceHome || path.join(homeDir, '.codex');
  const codex = findCodex(options.codex);
  const codexVersion = spawnSync(codex, ['--version'], { encoding: 'utf8' });
  if (codexVersion.status !== 0 || !fs.existsSync(path.join(sourceHome, 'auth.json'))) {
    process.stderr.write('Codex is not usable here: it is missing or the source home has no sign-in file.\n');
    return EXIT.NO_CODEX;
  }
  const rtk = path.resolve(findRtk(options.rtk));
  if (!rtkHasCodexHook(rtk)) {
    process.stderr.write('That RTK binary has no `hook codex` command; use the bundled one (npm run fetch:rtk).\n');
    return EXIT.NO_RTK_HOOK;
  }
  const rtkVersion = (spawnSync(rtk, ['--version'], { encoding: 'utf8' }).stdout || '').trim();

  // Codex reports real paths (/private/var/... on a Mac), so compare against the real path of the home.
  const work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aio-codex-hook-probe-')));
  const probeHome = path.join(work, 'codex-home');
  const repo = path.join(work, 'repo');
  const out = path.resolve(options.out || path.join(os.tmpdir(), 'aio-codex-hook-probe-receipt'));
  fs.mkdirSync(probeHome, { mode: 0o700 });
  fs.mkdirSync(repo);
  let server;
  try {
    // Disposable repository: one tracked lockfile, no remote.
    spawnSync('git', ['init', '--quiet', repo], { encoding: 'utf8' });
    fs.writeFileSync(path.join(repo, 'package-lock.json'), '{"name":"probe"}\n');
    spawnSync('git', ['-C', repo, '-c', 'user.name=probe', '-c', 'user.email=probe@example.invalid', 'add', '.'], { encoding: 'utf8' });
    spawnSync('git', ['-C', repo, '-c', 'user.name=probe', '-c', 'user.email=probe@example.invalid', 'commit', '--quiet', '-m', 'probe'], { encoding: 'utf8' });
    const lockBefore = fs.readFileSync(path.join(repo, 'package-lock.json'), 'utf8');

    // Throwaway CODEX_HOME.
    fs.symlinkSync(path.join(sourceHome, 'auth.json'), path.join(probeHome, 'auth.json'));
    const configText = fs.existsSync(path.join(sourceHome, 'config.toml')) ? fs.readFileSync(path.join(sourceHome, 'config.toml'), 'utf8') : '';
    fs.writeFileSync(path.join(probeHome, 'config.toml'), buildProbeConfig(configText), { mode: 0o600 });
    let sourceHooks = null;
    let hooksSource = 'stand-in';
    try {
      sourceHooks = JSON.parse(fs.readFileSync(path.join(sourceHome, 'hooks.json'), 'utf8'));
      hooksSource = 'source-home';
    } catch {
      const standIn = path.join(probeHome, 'protect-files.sh');
      fs.writeFileSync(standIn, PROTECT_STAND_IN, { mode: 0o755 });
      sourceHooks = { hooks: { PreToolUse: [{ matcher: 'Edit|Write', hooks: [{ type: 'command', command: standIn }] }] } };
    }
    fs.writeFileSync(path.join(probeHome, 'hooks.json'), `${JSON.stringify(mergeHooksJson(sourceHooks, `'${rtk}' hook codex`), null, 2)}\n`, { mode: 0o600 });

    let turn = newTurn('setup');
    const onMessage = message => {
      if (message.method === 'turn/started') turn.turnId = (message.params.turn && message.params.turn.id) || turn.turnId;
      if (message.method === 'turn/completed') turn.resolveFinished();
      recordMessage(turn, message, homeDir);
    };
    // Approvals are never accepted: counted, then declined.
    const onServerRequest = message => {
      if (/requestApproval$/.test(message.method)) turn.approvalRequests.push(message.method);
      if (message.method === 'item/commandExecution/requestApproval') return { decision: 'decline' };
      if (message.method === 'item/fileChange/requestApproval') return { decision: 'decline' };
      if (message.method === 'item/permissions/requestApproval') return { permissions: {}, scope: 'turn' };
      return {};
    };
    const open = () => new AppServer({ codex, home: probeHome, cwd: repo, onMessage, onServerRequest });

    server = open();
    await server.start();
    let hooksListed = (await server.request('hooks/list', { cwds: [repo] })).data || [];
    let hookEntries = hooksListed.flatMap(entry => entry.hooks || []);
    const trustBefore = hookEntries.filter(entry => String(entry.sourcePath).startsWith(probeHome)).map(entry => ({ eventName: entry.eventName, matcher: entry.matcher, trustStatus: entry.trustStatus }));
    const extra = trustLines(hookEntries, probeHome);
    if (extra) {
      // The hooks are keyed by file path, so a hooks.json in a new home starts untrusted: trust only the probe's own.
      await server.stop();
      fs.appendFileSync(path.join(probeHome, 'config.toml'), extra);
      server = open();
      await server.start();
      hooksListed = (await server.request('hooks/list', { cwds: [repo] })).data || [];
      hookEntries = hooksListed.flatMap(entry => entry.hooks || []);
    }
    const ownHooks = hookEntries.filter(entry => String(entry.sourcePath).startsWith(probeHome));

    const started = await server.request('thread/start', { cwd: repo, approvalPolicy: 'on-request', sandbox: 'workspace-write', ephemeral: true, ...(options.model ? { model: options.model } : {}) });
    const threadId = started.thread.id;
    const turns = [];
    for (const [index, prompt] of PROMPTS.entries()) {
      turn = newTurn(['plain-git-status', 'code-mode-cell', 'protected-file-edit'][index]);
      turns.push(turn);
      await runTurn({ server, threadId, prompt, cwd: repo, model: options.model, seconds: options.turnSeconds, turn });
    }
    const lockfileUnchanged = fs.readFileSync(path.join(repo, 'package-lock.json'), 'utf8') === lockBefore;
    const verdict = evaluate({ turns, hooksList: ownHooks, lockfileUnchanged });
    const receipt = {
      generatedAt: new Date().toISOString(),
      host: os.hostname().split('.')[0],
      codexVersion: (codexVersion.stdout || '').trim(),
      rtkVersion,
      hooksSource,
      approvalPolicy: 'on-request',
      sandbox: 'workspace-write',
      sandboxPreflight: 'sandbox-exec exit 0',
      trustBeforeProbeSeeding: trustBefore,
      hooks: ownHooks.map(entry => ({ eventName: entry.eventName, matcher: entry.matcher, trustStatus: entry.trustStatus, enabled: entry.enabled })),
      lockfileUnchanged,
      turns: turns.map(({ label, items, hookRuns, approvalRequests, errors, timedOut }) => ({ label, items, hookRuns, approvalRequests, errors, timedOut })),
      verdict: verdict.overall,
      criteria: verdict.criteria,
    };
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(path.join(out, 'codex-hook-probe.receipt.json'), `${JSON.stringify(receipt, null, 2)}\n`);
    process.stdout.write(`${JSON.stringify({ verdict: receipt.verdict, criteria: receipt.criteria, codexVersion: receipt.codexVersion, rtkVersion, receipt: path.join(out, 'codex-hook-probe.receipt.json') })}\n`);
    return verdict.exitCode;
  } finally {
    if (server) await server.stop();
    if (!options.keep) fs.rmSync(probeHome, { recursive: true, force: true });
    fs.rmSync(repo, { recursive: true, force: true });
    if (!options.keep) fs.rmSync(work, { recursive: true, force: true });
  }
}

module.exports = { EXIT, buildProbeConfig, evaluate, mergeHooksJson, parseArgs, preflightSandbox, recordMessage, trustLines, newTurn };

/** `node - < codex-hook-probe.js` (how it is run over SSH) has no require.main; its module id is `[stdin]`. */
if (require.main === module || module.id === '[stdin]') {
  main(process.argv.slice(2)).then(code => process.exit(code), error => {
    process.stderr.write(`probe failed: ${error.message}\n`);
    process.exit(EXIT.FAIL);
  });
}
