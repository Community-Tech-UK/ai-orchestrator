#!/usr/bin/env node
'use strict';
/**
 * Runs the project's checks (type checks, lint, builds) on the test machine when one is set up, and on
 * this Mac otherwise, then prints each one's result. With no commands it runs the usual list.
 *
 *   node scripts/remote-checks/checks.js [--json <file>] [--set default|push | command...]
 *
 * One snapshot goes across for the lot. Every check runs, whatever fails, as it would here, and the
 * exit code is the first failing check's. `--json` writes each check's result for the Plan Queue.
 *
 * With this Mac switched off in the config (`useThisMac: false`), the checks wait for a test machine and never run
 * here: when none takes them it prints `Not run: <reason>`, writes `{ notRun: true, reason, exitCode: 69, checks: [] }`
 * to the --json file and exits NOT_RUN (69). A fault every machine would meet (the snapshot fails, or the machine
 * refuses the checks), which waiting cannot fix, fails them instead: each one's result is the
 * `Could not use a test machine: <reason>` line.
 */

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { NOT_RUN, appendRunLog, isLoopRun, isQueueCheck, machinesFor, queueCheckRoute, readConfig, startClock, stayReason } = require('./route');
const { cannotUseLine, runOnMachines } = require('./run-remote');
const { CUT_NOTE, SAVED_FAILURES_CHARS, fitTogether, savesWholeOutput } = require('./saved-output');

/** The only commands this runs, exactly as written. remote-run.sh's `known_check` has the same list. */
const KNOWN_CHECKS = [
  'npx tsc --noEmit',
  'npm run typecheck',
  'npm run typecheck:spec',
  'npm run lint',
  'npm run check:ts-max-loc',
  'npm run check:ui-hints',
  'npm run build:main',
  'npm run build:worker-agent',
  'npm run build:renderer',
];
/** The checklist in AGENTS.md, apart from the full test run, which has its own command. */
const DEFAULT_CHECKS = [
  'npm run typecheck',
  'npm run typecheck:spec',
  'npm run lint',
  'npm run check:ts-max-loc',
  'npm run check:ui-hints',
  'npm run build:main',
  'npm run build:renderer',
];
/** Named lists, so a caller needn't pass commands with spaces through a shell. */
const CHECK_SETS = {
  default: DEFAULT_CHECKS,
  // The slow part of scripts/run-git-hook.js's pre-push list, in its order.
  push: ['npm run lint', 'npm run typecheck', 'npm run typecheck:spec', 'npm run build:main', 'npm run build:worker-agent', 'npm run build:renderer'],
};
const MAC = process.platform === 'darwin' ? 'the Mac' : 'this computer';
const SHOWN_LINES = 40;

/**
 * - `local`: no test machine is set up, or this is GitHub. Runs here and logs nothing.
 * - `mac`: belongs here this time, for `reason`.
 * - `remote`: try the test machine first.
 * - `not-run`: this Mac is switched off and the checks can't go anywhere else, for `reason`.
 */
function decideChecksRoute({ env = process.env, root, config }) {
  const assigned = queueCheckRoute(config, env, 'checks');
  if (assigned) return assigned;
  if (env.GITHUB_ACTIONS || !config) return { kind: 'local' };
  if (config.useThisMac === false) {
    if (env.AIO_REMOTE_CHECKS === 'off') return { kind: 'not-run', reason: 'AIO_REMOTE_CHECKS=off asked for this Mac, and this Mac is switched off' };
    const stopped = stayReason(config, 'checks');
    if (stopped) return { kind: 'not-run', reason: `${stopped}, and this Mac is switched off` };
    return { kind: 'remote' };
  }
  if (env.AIO_REMOTE_CHECKS === 'off') return { kind: 'mac', reason: 'AIO_REMOTE_CHECKS=off asked for it' };
  const chosenHere = stayReason(config, 'checks');
  if (chosenHere) return { kind: 'mac', reason: chosenHere };
  if (isQueueCheck(root, env) && !config.queueChecks) return { kind: 'mac', reason: 'queue checks stay on the Mac for now' };
  return { kind: 'remote' };
}

/** Runs one check here, appending its output to the log, and keeping the end of it. */
function runHere(command, root, logStream) {
  return new Promise((resolve) => {
    const started = startClock();
    const child = spawn('bash', ['-c', command], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
    let kept = '';
    let cut = false;
    const trim = () => {
      if (kept.length <= SAVED_FAILURES_CHARS) return;
      kept = kept.slice(-SAVED_FAILURES_CHARS);
      cut = true;
    };
    const take = (text) => {
      logStream.write(text);
      kept += text;
      if (kept.length > SAVED_FAILURES_CHARS * 2) trim();
    };
    logStream.write(`[checks] ${command}\n`);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', take);
    child.stderr.on('data', take);
    const finish = (exitCode) => {
      trim();
      resolve({ command, exitCode, durationMs: started.tookMs(), output: cut ? `${CUT_NOTE} ${kept}` : kept });
    };
    child.on('error', (error) => {
      take(`${error.message}\n`);
      finish(127);
    });
    child.on('close', (code, signal) => finish(code ?? (signal ? 128 : 1)));
  });
}

async function runAllHere(checks, root, logPath, onResult) {
  const logStream = fs.createWriteStream(logPath, { flags: 'a' });
  const results = [];
  for (const command of checks) {
    const result = await runHere(command, root, logStream);
    results.push(result);
    onResult(result);
  }
  await new Promise(resolve => logStream.end(resolve));
  return results;
}

function formatDuration(ms) {
  const seconds = Math.round(ms / 1000);
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

/**
 * Runs `checks` wherever they belong. Resolves `{ exitCode, ranOn, where, fellBackBecause, checks }`, where
 * `ranOn` is `the Mac` or the machine's label, or null when no test machine is set up, and `checks` has every
 * check's result in order. `onResult` hears each one as soon as it's known: as it finishes here, all at once from afar.
 */
async function runChecks({ checks, root, logPath, env = process.env, onResult = () => {} }) {
  let config;
  try {
    config = readConfig(env);
  } catch (error) {
    process.stderr.write(`Remote checks are switched off for this run: ${error.message}\n`);
    config = null;
  }
  const route = decideChecksRoute({ env, root, config });
  const started = startClock();
  let results = null;
  let ranOn = MAC;
  let ranOnNode;
  let host = 'mac';
  let reason = route.reason ?? null;
  const thisMacOff = config?.useThisMac === false;

  if (route.kind === 'not-run') return notRunOutcome({ root, env, started, reason });
  if (route.kind === 'remote') {
    const machines = route.queueMachine ? [route.queueMachine] : machinesFor(config, 'checks');
    // Which one takes them is known only afterwards, and the last line says.
    const to = machines.length === 1 ? machines[0].label : 'your test machines';
    process.stderr.write(`checks: sending ${checks.length} to ${to}\n`);
    const remote = await runOnMachines(machines, {
      root, logPath, jsonPath: null, ci: env.CI, noCache: false, checks, singleAttempt: Boolean(route.queueMachine),
      ...(thisMacOff ? { patient: true, env } : {}),
    });
    if (remote.ok) {
      results = remote.checks;
      ranOn = remote.machine.label;
      if (route.queueMachine) ranOnNode = remote.machine.nodeName;
      host = remote.machine.host;
      results.forEach(onResult);
    } else if (route.queueMachine) {
      return notRunOutcome({ root, env, started, reason: remote.reason });
    } else if (thisMacOff && remote.final) {
      return cannotUseOutcome({ root, env, started, reason: remote.reason, checks });
    } else if (thisMacOff) {
      reason = remote.notRun ? remote.reason : `${remote.reason}, and this Mac is switched off`;
      return notRunOutcome({ root, env, started, reason });
    } else {
      reason = remote.reason;
      process.stderr.write(`checks: running on ${MAC} because ${reason}\n`);
    }
  }
  results ||= await runAllHere(checks, root, logPath, onResult);

  const tookMs = started.tookMs();
  const firstFailure = results.find(result => result.exitCode !== 0)?.exitCode ?? 0;
  // 69 means "not run" to every caller, so a check that really exits 69 reads as a plain failure.
  const exitCode = firstFailure === NOT_RUN ? 1 : firstFailure;
  if (route.kind !== 'local') {
    appendRunLog({
      at: started.at,
      project: path.basename(root),
      kind: 'checks',
      loop: isLoopRun(env),
      ranOn: host,
      checks: results.map(result => ({ command: result.command, exitCode: result.exitCode, tookMs: result.durationMs })),
      tookMs,
      exitCode,
      fellBackBecause: ranOn === MAC ? reason : null,
    }, env);
  }
  const where = route.kind === 'local'
    ? null
    : ranOn === MAC
      ? `Ran on ${MAC} in ${formatDuration(tookMs)}, because ${reason}.`
      : `Ran on ${ranOn} in ${formatDuration(tookMs)}.`;
  return {
    exitCode, ranOn: route.kind === 'local' ? null : ranOn, ranOnNode,
    where, fellBackBecause: ranOn === MAC ? reason : null, checks: results,
  };
}

/** Nothing ran: no test machine took the checks, and this Mac is switched off. */
function notRunOutcome({ root, env, started, reason }) {
  appendRunLog({
    at: started.at,
    project: path.basename(root),
    kind: 'checks',
    loop: isLoopRun(env),
    ranOn: 'none',
    checks: [],
    tookMs: started.tookMs(),
    exitCode: NOT_RUN,
    fellBackBecause: null,
    notRunBecause: reason,
  }, env);
  return { exitCode: NOT_RUN, notRun: true, reason, ranOn: null, where: `Not run: ${reason}.`, fellBackBecause: null, checks: [] };
}

/** Nothing ran, and waiting would not help: see cannotUseLine. Every check fails, saying why. */
function cannotUseOutcome({ root, env, started, reason, checks }) {
  appendRunLog({
    at: started.at,
    project: path.basename(root),
    kind: 'checks',
    loop: isLoopRun(env),
    ranOn: 'none',
    checks: [],
    tookMs: started.tookMs(),
    exitCode: 1,
    fellBackBecause: null,
    notRunBecause: reason,
  }, env);
  const line = cannotUseLine(reason);
  return {
    exitCode: 1, cannotUse: true, reason, ranOn: null, where: line, fellBackBecause: null,
    checks: checks.map(command => ({ command, exitCode: 1, durationMs: 0, output: line })),
  };
}

/** Throws for a set it doesn't know. */
function parseArgs(argv) {
  const args = [...argv];
  const take = (flag) => {
    const at = args.indexOf(flag);
    if (at < 0) return null;
    const [, value] = args.splice(at, 2);
    return value ?? null;
  };
  const jsonPath = take('--json');
  const set = take('--set');
  if (args[0] === '--') args.shift();
  if (set !== null) {
    if (!Object.hasOwn(CHECK_SETS, set) || args.length) throw new Error(`--set takes one of ${Object.keys(CHECK_SETS).join(', ')}, and no commands`);
    return { jsonPath, checks: CHECK_SETS[set] };
  }
  return { jsonPath, checks: args.length ? args : DEFAULT_CHECKS };
}

async function main() {
  const root = process.cwd();
  let parsed;
  try {
    parsed = parseArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`checks: ${error.message}\n`);
    process.exitCode = 2;
    return;
  }
  const { jsonPath, checks } = parsed;
  const unknown = checks.filter(check => !KNOWN_CHECKS.includes(check));
  if (unknown.length) {
    process.stderr.write(`checks: not a check this can run: ${unknown.join(', ')}\nKnown: ${KNOWN_CHECKS.join(', ')}\n`);
    process.exitCode = 2;
    return;
  }
  const scratch = path.join(root, '_scratch');
  fs.mkdirSync(scratch, { recursive: true });
  const logPath = path.join(scratch, `checks.pid-${process.pid}.log`);

  const heading = (result) => {
    const time = formatDuration(result.durationMs);
    return result.exitCode === 0 ? `✓ ${result.command} (${time})\n` : `✗ ${result.command}: exit ${result.exitCode} (${time})\n`;
  };
  // Harness's post-merge checks save what is printed for the job's worker to read. The failures share what can be saved,
  // so they are printed once all of them are known.
  const saved = [];
  const show = (result) => {
    if (result.exitCode === 0) process.stdout.write(heading(result));
    else if (savesWholeOutput(process.env)) saved.push(result);
    else process.stdout.write(`${heading(result)}${result.output.trimEnd().split('\n').slice(-SHOWN_LINES).join('\n')}\n`);
  };
  const outcome = await runChecks({ checks, root, logPath, onResult: show });
  const outputs = fitTogether(saved.map(result => result.output), SAVED_FAILURES_CHARS, 'end');
  saved.forEach((result, at) => process.stdout.write(`${heading(result)}${outputs[at]}\n`));
  if (outcome.where) process.stdout.write(`${outcome.where}\n`);
  if (jsonPath) fs.writeFileSync(jsonPath, JSON.stringify(outcome));
  if (outcome.exitCode === 0 || outcome.notRun || outcome.cannotUse) {
    fs.rmSync(logPath, { force: true });
  } else {
    process.stdout.write(`Full output: ${path.relative(root, logPath)}\n`);
  }
  // Not process.exit: piped output could be cut short.
  process.exitCode = outcome.exitCode;
}

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(`checks: ${error.stack || error.message}\n`);
    process.exitCode = 1;
  });
}

module.exports = { CHECK_SETS, DEFAULT_CHECKS, KNOWN_CHECKS, NOT_RUN, decideChecksRoute, parseArgs, runChecks };
