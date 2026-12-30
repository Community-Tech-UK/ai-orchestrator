#!/usr/bin/env node
/**
 * Quiet test runner — errors-only output to keep agent/CI context small.
 *
 * Why this exists: `vitest run` with the default reporter prints a per-file
 * tree plus every test's console output. A full suite (~10k tests) dumps tens
 * of thousands of lines into whatever context is driving it (a CLI agent in
 * the app, CI logs, a human). The agent only needs one bit: did it pass, and
 * if not, which tests failed and why. This runner delivers exactly that.
 *
 * Two stages:
 *   B (deterministic, zero model calls): run the suite, redirect the child's full
 *      stdout/stderr to _scratch/test-run.log (the user's console only ever sees
 *      this script's curated summary), then use the exit code + vitest's JSON
 *      reporter to print a one-line green summary or ONLY the verbatim failures.
 *   A (local model): when there are failures, optionally add a TL;DR from an
 *      OpenAI-compatible model (Ollama / LM Studio). ADDITIVE — the trustworthy
 *      verbatim block always prints; the summary is a bonus, skipped silently if
 *      no model answers. The "0 cloud tokens" claim is printed ONLY when the host
 *      is verifiably on-box/LAN and the model isn't a known cloud proxy; otherwise
 *      a warning is shown. Failure payloads are redacted (best-effort) before send.
 *
 * Local model endpoint (stage A), resolved in order:
 *   1. AIO_AUX_LLM_URL   (exclusive override) e.g. http://192.168.1.50:11434
 *   2. The app's Settings → Auxiliary Models: enabled manual endpoints from
 *      settings.json (auxiliaryLlmEndpointsJson), then localhost Ollama unless
 *      auxiliaryLlmUseLocalhostOllama is false. (Worker-node models advertised
 *      only via the running app's heartbeat are NOT visible here — add the box
 *      as a manual endpoint, or use AIO_AUX_LLM_URL.)
 *   3. default http://127.0.0.1:11434 only when no app settings file exists
 * Auto-selected endpoints (from settings) are filtered to on-box/LAN hosts and
 * non-cloud models. AIO_AUX_LLM_URL is an explicit override and is honored as-is,
 * but the cost label stays honest (see stage A note above). Cloud-proxied Ollama
 * models (remote_host / `:cloud`) are skipped in auto-pick and flagged in override.
 * Model: AIO_AUX_LLM_MODEL, else auto-picked (first non-cloud model).
 * Disable stage A entirely with AIO_TEST_SUMMARY=0.
 *
 * Usage:
 *   node scripts/run-tests-quiet.js                      # full suite (+ preflight)
 *   node scripts/run-tests-quiet.js src/main/foo.spec.ts # targeted (skips preflight)
 *   npm run test:quiet -- src/main/foo.spec.ts
 *   AIO_TEST_NO_CACHE=1 npm run test:quiet               # force fresh Vitest cache
 *   npm run test:quiet -- --shard=1/4                    # CI shard (1 of 4)
 *   AIO_REMOTE_CHECKS=off npm run test:quiet             # full run on this Mac
 *
 * Remote checks: with ~/.ai-orchestrator/remote-checks/config.json in place, a plain full
 * run or a long list of spec files goes to the machine it names, and everything else stays
 * here. If that machine can't produce a valid result, the run happens here and says why.
 * See scripts/remote-checks/.
 *
 * Cache: Vitest's result cache is ON by default for faster warm re-runs.
 * Pass --no-cache or set AIO_TEST_NO_CACHE=1 after large delete/rename batches.
 *
 * Exit code mirrors vitest's, so CI / agents still see real pass/fail.
 */

'use strict';

const { spawn, execFileSync } = require('child_process');
const { stripVTControlCharacters } = require('util');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { macOnlySpecsIn, mergeMacOnlyReport } = require('./remote-checks/mac-only');
const { takeMacTurn } = require('./remote-checks/mac-turn');
const {
  NOT_RUN, appendRunLog, countSpecFiles, decideRoute, isLoopRun, machinesFor, readConfig, remoteChecksDir, startClock,
} = require('./remote-checks/route');
const { cannotUseLine, runOnMachines, runOnRemote } = require('./remote-checks/run-remote');
const { redactAsItArrives, redactOutput } = require('./remote-checks/redact-output');
const { SAVED_FAILURES_CHARS, SAVED_REPORT_CHARS, fitTogether, savesWholeOutput } = require('./remote-checks/saved-output');

/** A spec re-run on the computer that failed it: there or not at all, so nothing of it runs on a Mac beside it. */
const ON_NAMED_MACHINE = process.env.AIO_TEST_ON_MACHINE !== undefined;
// The installed queue runner lives outside the project being checked.
const RUN_BY_QUEUE = process.env.AIO_QUEUE_CHECK_NODE !== undefined || ON_NAMED_MACHINE;
const ROOT = RUN_BY_QUEUE ? process.cwd() : path.resolve(__dirname, '..');
const SCRATCH_DIR = path.join(ROOT, '_scratch');
// Concurrent sessions (agents, loops, a human terminal) each run this script
// against the same checkout; a shared report path lets one run clobber
// another's JSON mid-write, which surfaces as "test run failed ... produced no
// JSON report" while the log tail shows a different run entirely. Set
// AIO_TEST_OUT_SUFFIX (e.g. to a session id) to give a run its own files; the
// default paths stay unchanged for CI, docs, and single-session use.
const OUT_SUFFIX = (process.env.AIO_TEST_OUT_SUFFIX || `pid-${process.pid}`)
  .replace(/[^A-Za-z0-9._-]/g, '')
  .slice(0, 64);
const suffixed = (base, ext) => `${base}${OUT_SUFFIX ? `.${OUT_SUFFIX}` : ''}${ext}`;
const LOG_PATH = path.join(SCRATCH_DIR, suffixed('test-run', '.log'));
const JSON_PATH = path.join(SCRATCH_DIR, suffixed('test-results', '.json'));
/** The log of a Mac-only run beside the main one. */
const MAC_ONLY_LOG_PATH = `${LOG_PATH}.mac-only`;
const MAC_ONLY_JSON_PATH = path.join(SCRATCH_DIR, suffixed('test-results-mac-only', '.json'));

// How much detail to surface without re-flooding context.
const MAX_FAILURES_SHOWN = 20;
const MAX_MSG_CHARS = 1200;
const LOG_TAIL_LINES = 40;
/** Around the test log in a saved run. */
const LOG_START = '===== The end of the test log. Every failure is listed after it. =====';
const LOG_END = '===== End of the test log =====';
const OUTSIDE_TESTS = '(failed outside its tests)';
// Harness's post-merge checks and spec re-runs save the whole output to a file, so nothing that fits is left out of it.
const SHOW_ALL_FAILURES = savesWholeOutput(process.env);
/** Such a run's JSON report also has what failed outside the tests. Credentials are hidden in it, and in the log, as they are written. */
const SAVED_REPORTER = SHOW_ALL_FAILURES ? path.join(__dirname, 'remote-checks', 'saved-report.mjs') : undefined;
/** The Mac-only tests of a queue run take a few minutes, and this wait comes out of the check's own time limit. */
const MAC_ONLY_WAIT_LIMIT_MS = 5 * 60_000;

const passthroughArgs = process.argv.slice(2);
// A "targeted" run names specific files/paths; skip the slower full-gate preflight and the build before a full run.
const isTargetedRun = namesFiles(passthroughArgs);
const hasExplicitCacheFlag = passthroughArgs.some((a) => a === '--cache' || a === '--no-cache');
if (process.env.ORCHESTRATOR_LOOP_CONTROL_FILE && process.env.AIO_TEST_NO_CACHE !== '0') {
  process.env.AIO_TEST_NO_CACHE = '1';
}
// Opt into a cold cache after mass deletes/renames, or when debugging flaky cache hits.
const forceNoCache =
  process.env.AIO_TEST_NO_CACHE === '1' || process.env.AIO_TEST_NO_CACHE === 'true';

/**
 * Whether these arguments name files, or leave Vitest to run the whole suite. In `--maxWorkers 2` the 2 is the option's
 * value, not a file, and only Vitest knows which options take one, so its own parser decides when there is a mix. An empty
 * name, from a script whose list came out empty, matches every file.
 */
function namesFiles(args) {
  const namesOnly = (names) => names.length > 0 && names.every(Boolean);
  if (args.every((a) => a.startsWith('-'))) return false;
  if (!args.some((a) => a.startsWith('-'))) return namesOnly(args);
  let vitestNode;
  try {
    vitestNode = require.resolve('vitest/node', { paths: [ROOT] });
  } catch {
    return true; // No Vitest for this folder, so the run can only happen elsewhere and needs nothing prepared here.
  }
  const { parseCLI } = require(vitestNode);
  try {
    return namesOnly(parseCLI(['vitest', 'run', ...args]).filter);
  } catch {
    return true; // Vitest refuses these arguments. It says why when it is started, so there is nothing to prepare.
  }
}

function log(line = '') {
  process.stdout.write(`${line}\n`);
}

/** A pipe takes a long report in pieces, and process.exit() drops whatever it hasn't taken yet. */
function exitWhenPrinted(code) {
  process.stdout.write('', () => process.exit(code));
}

function clearRunOutput() {
  for (const p of [LOG_PATH, JSON_PATH, MAC_ONLY_JSON_PATH]) {
    try {
      fs.rmSync(p, { force: true });
    } catch {
      /* ignore */
    }
  }
}

function ensureScratch() {
  fs.mkdirSync(SCRATCH_DIR, { recursive: true });
  clearRunOutput();
}

/** Run the cheap preflight checks quietly; print their output only on failure, returning its exit code. */
function runPreflight() {
  const checks = [
    ['check-node.js', path.join('scripts', 'check-node.js')],
    ['verify-package-exports.js', path.join('scripts', 'verify-package-exports.js')],
  ];
  for (const [name, rel] of checks) {
    try {
      execFileSync(process.execPath, [path.resolve(__dirname, '..', rel)], {
        cwd: ROOT,
        stdio: 'pipe',
      });
    } catch (err) {
      log(`✗ Preflight failed: ${name}`);
      const out = `${err.stdout || ''}${err.stderr || ''}`.trim();
      if (out) log(out);
      return typeof err.status === 'number' ? err.status : 1;
    }
  }
  return 0;
}

/**
 * Some specs start the built program from dist/main, which a fresh checkout or queue job folder doesn't have. A full run
 * here compiles it, also when dist is only part laid out. `npm run build:main` would also rewrite a tracked file.
 */
function compileMainIfMissing(root = ROOT, run = execFileSync) {
  const dist = path.join(root, 'dist');
  // Looked at again after each compile: another build in this folder can start its own layout straight after ours.
  for (let compiles = 0; ; compiles++) {
    const built = fs.existsSync(path.join(dist, 'main'));
    if (built && !fs.existsSync(path.join(dist, 'sync-unfinished'))) return;
    const state = built ? 'unfinished' : 'missing';
    if (compiles === 3) throw new Error(`dist/main is still ${state} after 3 compiles; is another build running in this folder?`);
    log(`dist/main is ${state}, so it is compiled first: some tests start the built program.`);
    try {
      run(process.execPath, ['scripts/compile-main.js'], { cwd: root, stdio: 'pipe' });
    } catch (err) {
      throw new Error(`could not compile dist/main:\n${`${err.stdout || ''}${err.stderr || ''}`.trim() || err.message}`);
    }
  }
}

/**
 * One progress line from the log so far. The log keeps Vitest's colour codes, so
 * they come off first: a pattern matching the raw text never fires. Worker count
 * comes from the line `vitest.pool.ts` writes when it sizes the run.
 */
function describeProgress(logText) {
  const text = stripVTControlCharacters(logText);
  const done = (text.match(/^ [✓✗❯×↓] .*\.(?:spec|test)\./gm) || []).length;
  const workers = [...text.matchAll(/^\[test pool\] (\d+) test worker/gm)].at(-1)?.[1];
  return `${done} test file(s) done${workers ? `, ${workers} test worker(s)` : ''}`;
}

/**
 * Periodic progress so a slow run is distinguishable from a hung one. A full suite on a
 * busy host can take 30-60+ minutes; without a heartbeat the console is silent for the
 * whole run and callers reasonably conclude the process is stuck. One line a minute also
 * leaves a killed run a useful tail, so the Plan Queue can show how far it got and on how
 * many workers. Returns the function that stops it.
 */
function watchProgress() {
  const progressTimer = setInterval(() => {
    try {
      const line = describeProgress(fs.readFileSync(LOG_PATH, 'utf8'));
      process.stderr.write(`  … ${line} (full log: ${path.relative(ROOT, LOG_PATH)})\n`);
    } catch {
      /* log not written yet — skip this tick */
    }
  }, 60_000);
  progressTimer.unref();
  return () => clearInterval(progressTimer);
}

/** Spawn vitest, tee combined output to the log file, resolve with the exit code. */
function runVitest({ testArgs = passthroughArgs, jsonPath = JSON_PATH } = {}) {
  return new Promise((resolve) => {
    const args = [
      'run',
      ...testArgs,
      // Cache is on by default (warm re-runs). Force cold with AIO_TEST_NO_CACHE=1
      // or an explicit --no-cache; --cache is a no-op when already default-on.
      ...(forceNoCache && !hasExplicitCacheFlag ? ['--no-cache'] : []),
      // NB: no --silent. The child's stdout/stderr is redirected to the log FILE
      // (not the user's console), so in-test console output never floods context
      // but IS preserved in the log for genuine drill-down. --silent would drop it.
      '--reporter=default', // rich human detail -> captured to the log
      `--reporter=${SAVED_REPORTER ?? 'json'}`,
      `--outputFile.json=${jsonPath}`,
    ];
    // Launch vitest's JS entry directly with the current Node binary instead of
    // going through `npx`. On Windows `npx` is `npx.cmd`, and modern Node
    // refuses to spawn a `.cmd` without a shell (ENOENT for bare `npx`, EINVAL
    // for `npx.cmd` since the CVE-2024-27980 hardening). `shell: true` would fix
    // that but re-parse args and mangle test paths containing spaces. Resolving
    // the `vitest.mjs` bin and running it under process.execPath sidesteps all
    // of it and is fully cross-platform (macOS/Linux behaviour is unchanged).
    // It is the project's own Vitest: the installed queue runner has none beside it.
    const vitestPackage = require.resolve('vitest/package.json', { paths: [ROOT] });
    const vitestBin = path.resolve(path.dirname(vitestPackage), require(vitestPackage).bin.vitest);
    // Where the queue sent this run is not for the tests, some of which start this script themselves.
    const { AIO_QUEUE_CHECK_NODE: _node, AIO_QUEUE_CHECK_TREE: _tree, AIO_QUEUE_CHECK_WAIT: _wait, ...env } = process.env;
    const child = spawn(process.execPath, [vitestBin, ...args], {
      cwd: ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
      env,
    });

    const logStream = fs.createWriteStream(LOG_PATH, { flags: 'a' });
    // Whole characters only, or a piece of one stream could land inside a character of the other.
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    const hiding = [];
    for (const stream of [child.stdout, child.stderr]) {
      if (SHOW_ALL_FAILURES) {
        const log = redactAsItArrives((text) => logStream.write(text));
        stream.on('data', log.add);
        hiding.push(log);
      } else {
        // The first of the two to end must not close the log on the other.
        stream.pipe(logStream, { end: false });
      }
    }

    const stopProgress = watchProgress();

    child.on('error', (err) => {
      stopProgress();
      try {
        logStream.end();
      } catch {
        /* ignore */
      }
      log(`✗ Failed to launch vitest: ${err.message}`);
      resolve(1);
    });
    child.on('close', (code) => {
      stopProgress();
      for (const log of hiding) log.end();
      // Only once all of it is written: the log is read next.
      logStream.end(() => resolve(typeof code === 'number' ? code : 1));
    });
  });
}

function formatDuration(ms) {
  const seconds = Math.round(ms / 1000);
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

/**
 * The specs that only prove anything on macOS, started on a Mac in the list beside the main run, so they don't wait
 * for it. Null when there is no Mac there to use, or it comes first, where the main run will cover them itself.
 */
function startMacOnlyElsewhere(machines, mac, specs) {
  if (!mac || machines[0] === mac || !specs.length) return null;
  return runOnRemote({
    config: mac, root: ROOT, logPath: MAC_ONLY_LOG_PATH, jsonPath: MAC_ONLY_JSON_PATH, noCache: false, ci: process.env.CI,
    relatedTo: specs, reporter: SAVED_REPORTER,
  });
}

/**
 * After a run elsewhere: the Mac-only specs, merged into its report. Resolves with the exit code of both, and in
 * `needsMac` which Mac ran those files (no `host` when it was this one). Nothing to merge if the main run was on a Mac,
 * which ran them already. Otherwise the result from a Mac in the list, or this Mac when that didn't work. The Plan Queue
 * runs several suites elsewhere at once, so its Mac-only specs take turns here (`takesTurn`). A run started beside the
 * main one is always waited for, since this script ends with process.exit, which would cut it off.
 */
async function runMacOnlySpecs(remoteExitCode, specs, ranOnMac, mac, elsewhere, takesTurn) {
  const there = elsewhere ? await elsewhere : null;
  if (ranOnMac || !specs.length) return { exitCode: remoteExitCode };
  let macExitCode;
  if (there?.ok) {
    macExitCode = there.exitCode;
  } else {
    if (process.platform !== 'darwin') return { exitCode: remoteExitCode };
    if (there) log(`Running the Mac-only tests on this Mac because ${there.reason}.`);
    const turn = takesTurn
      ? await takeMacTurn({ dir: remoteChecksDir(), isLoop: false, waitLimitMs: MAC_ONLY_WAIT_LIMIT_MS, log: line => process.stderr.write(`${line}\n`) })
      : null;
    if (turn?.note) log(`Note: ${turn.note}.`);
    macExitCode = await runVitest({ testArgs: specs, jsonPath: MAC_ONLY_JSON_PATH });
    turn?.release();
  }
  mergeMacOnlyReport({ mainPath: JSON_PATH, macPath: MAC_ONLY_JSON_PATH, root: ROOT, macExitCode });
  return {
    exitCode: remoteExitCode !== 0 ? remoteExitCode : macExitCode,
    needsMac: { host: there?.ok ? mac.host : null, label: there?.ok ? mac.label : 'the Mac Harness runs on', files: specs },
  };
}

/** A full run that belongs on the Mac: taking its turn with the others unless it already has one. */
async function runFullSuiteOnMac(route, reason) {
  log(`Running on the Mac because ${reason}.`);
  const waitStarted = startClock();
  const turn = route.turn
    ? await takeMacTurn({
      dir: remoteChecksDir(),
      isLoop: isLoopRun(),
      log: (line) => process.stderr.write(`${line}\n`),
    })
    : { release: () => {}, note: null };
  const waitedMs = waitStarted.tookMs();
  // The count is chosen once, so a run started at a busy moment could otherwise sit on one worker for an hour.
  process.env.AIO_TEST_MAX_FORKS ||= '8';
  if (!isTargetedRun) compileMainIfMissing();
  const started = startClock();
  const exitCode = await runVitest();
  turn.release();
  const note = turn.note ? ` Note: ${turn.note}.` : '';
  return {
    exitCode,
    where: `Ran on the Mac in ${formatDuration(started.tookMs())}, because ${reason}.${note}`,
    ranOn: 'mac',
    waitedMs,
  };
}

/**
 * Runs the suite wherever it belongs, resolving with the exit code. `where` is the line
 * saying where it ran. It is null only for runs remote checks has nothing to do with.
 */
async function runSuite() {
  let config;
  try {
    config = readConfig();
  } catch (err) {
    log(`Remote checks are switched off for this run: ${err.message}`);
    config = null;
  }
  const route = decideRoute({ args: passthroughArgs, root: ROOT, config });
  if (route.kind === 'stop') {
    const message = `A full run was not started: ${route.reason}. A full run on Windows never finishes here, so it needs the PC's Linux space: turn test runs on for a machine in ${path.join(remoteChecksDir(), 'config.json')}.`;
    appendRunLog({ at: new Date().toISOString(), project: path.basename(ROOT), loop: isLoopRun(), fingerprint: null, ranOn: 'none', waitedMs: 0, tookMs: 0, exitCode: 1, fellBackBecause: route.reason });
    return { exitCode: 1, where: message };
  }
  if (route.kind === 'local') {
    if (!isTargetedRun) compileMainIfMissing();
    const started = startClock();
    const exitCode = await runVitest();
    // Runs that never try the far machine are logged too, so the record shows what still happens here.
    if (config && !process.env.GITHUB_ACTIONS) {
      appendRunLog({
        at: started.at,
        project: path.basename(ROOT),
        kind: 'local',
        loop: isLoopRun(),
        ranOn: 'mac',
        specFiles: countSpecFiles(passthroughArgs),
        tookMs: started.tookMs(),
        exitCode,
      });
    }
    return { exitCode, where: null };
  }

  const started = startClock();
  // Switched off, this Mac never runs the suite: the run waits for a test machine or is not run.
  const thisMacOff = config?.useThisMac === false;
  let outcome;
  let reason = route.reason;
  /** A Mac-only run started beside a main run that then stayed here: waited for once this Mac's run is done. */
  let unmerged = null;
  if (route.kind === 'not-run') {
    outcome = notRunOutcome(route.reason);
  } else if (ON_NAMED_MACHINE && route.queueMachine.platform !== 'darwin' && macOnlySpecsFor(route).length) {
    outcome = notRunOutcome('these tests need a Mac and cannot run on the chosen computer');
  } else if (route.kind === 'remote') {
    const stopProgress = watchProgress();
    const available = machinesFor(config, 'testRuns');
    const machines = route.queueMachine ? [route.queueMachine] : available;
    const macOnly = macOnlySpecsFor(route);
    const mac = [...machines, ...available].find(machine => machine.platform === 'darwin');
    const startMacOnly = () => startMacOnlyElsewhere(machines, mac, macOnly);
    // A queue run tries one machine once, and that may have no free place, so its Mac-only specs start afterwards.
    const macOnlyElsewhere = route.queueMachine ? null : startMacOnly();
    const remote = await runOnMachines(machines, {
      root: ROOT,
      logPath: LOG_PATH,
      jsonPath: JSON_PATH,
      noCache: forceNoCache || passthroughArgs.includes('--no-cache'),
      ci: process.env.CI,
      // A spec file relates to itself, so this runs exactly the named list.
      relatedTo: route.specs,
      reporter: SAVED_REPORTER,
      ...(route.argv ? { argv: route.argv } : {}),
      singleAttempt: Boolean(route.queueMachine),
      ...(thisMacOff || route.queueMachine ? { patient: true, small: Boolean(route.specs || route.argv) } : {}),
    });
    stopProgress();
    if (remote.ok) {
      const { exitCode, needsMac } = await runMacOnlySpecs(remote.exitCode, macOnly, remote.machine.platform === 'darwin', mac,
        route.queueMachine ? startMacOnly() : macOnlyElsewhere, Boolean(route.queueMachine));
      outcome = {
        exitCode,
        needsMac,
        where: (route.queueMachine && remote.machine.nodeName ? `AIO_QUEUE_RAN_ON_NODE=${JSON.stringify(remote.machine.nodeName)}\n` : '')
          + `Ran on ${remote.machine.label} in ${formatDuration(started.tookMs())}.`,
        ranOn: remote.machine.host,
        machine: remote.machine,
        waitedMs: remote.waitedMs,
        fingerprint: remote.fingerprint,
      };
    } else if (route.queueMachine) {
      clearRunOutput();
      outcome = notRunOutcome(remote.reason);
    } else {
      reason = remote.reason;
      if (process.platform === 'win32') {
        // Nowhere else to run it, and a native full run never ends here: stop with the reason.
        clearRunOutput();
        const message = `A full run was not started: ${reason}. A full run on Windows never finishes here, so it is not tried.`;
        appendRunLog({ at: started.at, project: path.basename(ROOT), ...(route.specs ? { kind: 'targeted' } : {}), loop: isLoopRun(), fingerprint: null, ranOn: 'none', waitedMs: 0, tookMs: started.tookMs(), exitCode: 1, fellBackBecause: reason });
        return { exitCode: 1, where: message };
      }
      // This Mac's full run covers the Mac-only specs, so one started beside it has nothing to add.
      unmerged = macOnlyElsewhere;
      clearRunOutput();
      if (thisMacOff && remote.final) outcome = cannotUseOutcome(reason);
      else if (thisMacOff) outcome = notRunOutcome(remote.notRun ? remote.reason : `${remote.reason}, and this Mac is switched off`);
    }
  }
  outcome ||= await runFullSuiteOnMac(route, reason);
  if (unmerged) {
    await unmerged;
    fs.rmSync(MAC_ONLY_JSON_PATH, { force: true });
  }

  appendRunLog({
    at: started.at,
    project: path.basename(ROOT),
    ...(route.specs || route.argv ? { kind: 'targeted' } : {}),
    loop: isLoopRun(),
    fingerprint: outcome.fingerprint ?? null,
    ranOn: outcome.ranOn,
    waitedMs: outcome.waitedMs,
    tookMs: started.tookMs(),
    exitCode: outcome.exitCode,
    fellBackBecause: outcome.ranOn === 'mac' ? reason : null,
    ...(outcome.notRun || outcome.cannotUse ? { notRunBecause: outcome.notRun ?? outcome.cannotUse } : {}),
  });
  return outcome;
}

/** Nothing ran anywhere: no test machine could take it, and this Mac is switched off. */
function notRunOutcome(reason) {
  return { exitCode: NOT_RUN, notRun: reason, where: null, ranOn: 'none', waitedMs: 0 };
}

/** Nothing ran, and waiting would not help: see cannotUseLine. A failure, never "not run". */
function cannotUseOutcome(reason) {
  return { exitCode: 1, cannotUse: reason, where: null, ranOn: 'none', waitedMs: 0 };
}

/**
 * The Mac-only specs a run reaches: all of them for the whole suite, and otherwise those any argument matches the way
 * Vitest's filter does (a case-insensitive part of the path). An option's value may match too; that only costs a
 * Mac-only run here.
 */
function macOnlySpecsFor(route) {
  const named = (route.specs ?? route.argv)?.filter(arg => !arg.startsWith('-')).map(arg => arg.replace(/\/+$/, '').toLowerCase());
  const specs = macOnlySpecsIn(ROOT);
  if (!named) return specs;
  return specs.filter(spec => named.some(arg => arg && spec.toLowerCase().includes(arg)));
}

/** Parse vitest's jest-compatible JSON report into a tidy failure list + totals. */
function readReport() {
  let raw;
  try {
    raw = fs.readFileSync(JSON_PATH, 'utf8');
  } catch {
    return null; // vitest may have crashed before writing
  }
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  const failures = [];
  const ranFiles = new Set();
  // What failed outside its tests: a group or file by a hook that threw, or a file that would not load.
  const outsideTests = [];
  for (const suite of data.testResults || []) {
    const file = suite.name ? path.relative(ROOT, suite.name) : '(unknown file)';
    for (const a of suite.assertionResults || []) {
      if (a.status === 'passed' || a.status === 'failed') ranFiles.add(file.split(path.sep).join('/'));
      if (a.status === 'failed') {
        failures.push({
          file,
          title: oneLine(a.fullName || a.title || '(unnamed test)'),
          messages: Array.isArray(a.failureMessages) ? a.failureMessages : [],
        });
      }
    }
    // Only a saved run's report has the groups (saved-report.mjs).
    const groups = suite.failedGroups || [];
    for (const { titles, messages } of groups) {
      outsideTests.push({ file, title: oneLine(titles.join(' ')) || OUTSIDE_TESTS, messages });
    }
    if (suite.status === 'failed' && !groups.length && !(suite.assertionResults || []).some((a) => a.status === 'failed')) {
      outsideTests.push({ file, title: OUTSIDE_TESTS, messages: suite.message ? [suite.message] : [] });
    }
  }
  return {
    numTotalTests: data.numTotalTests ?? 0,
    numPassedTests: data.numPassedTests ?? 0,
    numFailedTests: data.numFailedTests ?? failures.length,
    numFiles: (data.testResults || []).length,
    ranFiles,
    failures,
    outsideTests,
    unhandledErrors: data.unhandledErrors || [],
  };
}

/** A title can hold line breaks, and the rest of it would read as lines of this runner's own. */
function oneLine(title) {
  return title.replace(/\s*[\r\n]\s*/g, ' ');
}

/**
 * Every line marked, so nothing in it reads as a line of this runner's own or as another failure: an error can hold the
 * whole output of a test run. One character keeps an error made of short lines near its own length.
 */
function quoteSaved(text) {
  return text ? `|${text.replace(/\r\n?|\n/g, '\n|')}` : '';
}

/** Every failure with all of its errors, then the errors nothing caught (`outside`): cut only when they don't fit in what is saved. */
function formatSavedFailures(failures, outside = []) {
  // The names come first: a failure with no error printed can still be run again. Each also takes three line ends.
  let room = SAVED_FAILURES_CHARS;
  const headings = failures.map((f) => `  ✗ ${f.file} › ${f.title}`).filter((heading) => (room -= heading.length + 3) >= 0);
  // A test and its clean-up can both fail.
  const errors = [...failures.slice(0, headings.length).map((f) => f.messages.join('\n\n').trim()), ...outside].map(quoteSaved);
  const fitted = fitTogether(errors, room, 'start');
  const lines = headings.map((heading, at) => `${heading}\n${fitted[at] ? `${fitted[at]}\n` : ''}`);
  for (const section of fitted.slice(headings.length)) if (section) lines.push(`${section}\n`);
  const unnamed = failures.length - headings.length;
  const unexplained = errors.filter((text, at) => text && !fitted[at]).length;
  if (unnamed) lines.push(`  …and ${unnamed} more failed test(s): too many to name them all here.\n`);
  if (unexplained) lines.push(`  ${unexplained} error(s) are left out: there were too many failures to keep them all.\n`);
  return lines.join('\n');
}

/**
 * The end of each log, in the room the listed failures leave. A crash, or anything else that failed the run without a
 * failure to list, is explained only there.
 */
function formatSavedLogs(logs, listedChars) {
  const ends = fitTogether(logs.map(quoteSaved), SAVED_REPORT_CHARS - listedChars, 'end').filter(Boolean);
  return [LOG_START, ...ends, LOG_END].join('\n');
}

function formatFailures(failures) {
  const lines = [];
  for (const f of failures.slice(0, MAX_FAILURES_SHOWN)) {
    lines.push(`  ✗ ${f.file} › ${f.title}`);
    // A test and its clean-up can both fail; the short list shows the first.
    const msg = (f.messages[0] || '').trim();
    // Marked, because an error can quote another run's failures. A first line that names an error cannot be taken for one.
    if (msg) lines.push(`${/^[\w.]*Error:/.test(msg) ? '    ' : '  | '}${(msg.length > MAX_MSG_CHARS ? `${msg.slice(0, MAX_MSG_CHARS)}\n…(truncated — see log)` : msg).replaceAll('\n', '\n  | ')}`);
    lines.push('');
  }
  if (failures.length > MAX_FAILURES_SHOWN) {
    lines.push(`  …and ${failures.length - MAX_FAILURES_SHOWN} more failed test(s) — see ${path.relative(ROOT, LOG_PATH)}`);
    lines.push('');
  }
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Stage A — local-model failure TL;DR. Best-effort, never blocks. Cost label is
// only asserted "0 cloud tokens" for verifiably on-box/LAN endpoints.
// ---------------------------------------------------------------------------

/** Read the app's persisted settings.json (Electron userData) if present, so the
 *  runner can honor the endpoints configured in Settings → Auxiliary Models
 *  (e.g. a LAN box) without needing an env var. Returns the parsed object or null. */
function readAppSettings() {
  const appData =
    process.env.APPDATA ||
    (process.platform === 'darwin'
      ? path.join(os.homedir(), 'Library', 'Application Support')
      : path.join(os.homedir(), '.config'));
  // Canonical dir first, then dev + legacy names.
  for (const dir of ['harness', 'harness-dev', 'Harness', 'ai-orchestrator']) {
    const file = path.join(appData, dir, 'settings.json');
    try {
      if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      /* try next */
    }
  }
  return null;
}

/** Ordered list of local base URLs to try, most-specific first.
 *  AIO_AUX_LLM_URL is an exclusive override; otherwise we use the app's
 *  configured manual endpoints (the Windows PC, if added in Settings) then
 *  localhost Ollama (unless disabled). Note: worker-node models advertised only
 *  via the running app's heartbeat are NOT visible to this standalone script —
 *  add the box as a manual endpoint in Settings, or set AIO_AUX_LLM_URL. */
function candidateBaseUrls() {
  const seen = new Set();
  const out = [];
  const add = (u) => {
    if (!u || typeof u !== 'string') return;
    const n = u.replace(/\/+$/, '');
    if (!seen.has(n)) {
      seen.add(n);
      out.push(n);
    }
  };

  if (process.env.AIO_AUX_LLM_URL) {
    add(process.env.AIO_AUX_LLM_URL);
    return out; // explicit override is exclusive
  }

  const settings = readAppSettings();
  if (settings) {
    let endpoints = [];
    try {
      endpoints = JSON.parse(settings.auxiliaryLlmEndpointsJson || '[]');
    } catch {
      endpoints = [];
    }
    for (const e of Array.isArray(endpoints) ? endpoints : []) {
      if (!e || e.enabled === false) continue;
      if (e.provider === 'local-fallback') continue;
      if (/:cloud$/i.test(e.id || '') || /:cloud$/i.test(e.model || '')) continue;
      // Auto-selected endpoints must be on-box/LAN — mirror the app's IPC guard so
      // a misconfigured public manual endpoint is never silently used.
      if (!isPrivateOrLocalhost(e.baseUrl)) continue;
      add(e.baseUrl);
    }
    if (settings.auxiliaryLlmUseLocalhostOllama !== false) add('http://127.0.0.1:11434');
  }

  if (!settings) add('http://127.0.0.1:11434');
  return out;
}

async function fetchWithTimeout(url, opts, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...opts, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

/** A cloud-proxied Ollama model (remote_host set, or `:cloud` tag) would route to
 *  the cloud and cost tokens — the opposite of what we want. Exclude those. */
function isCloudProxied(entry) {
  if (!entry) return false;
  if (entry.remote_host || entry.remote_model) return true;
  const name = entry.name || entry.id || '';
  return /:cloud$/i.test(name);
}

/** True only for loopback / RFC-1918 private / Tailscale-CGNAT / .local hosts.
 *  Mirrors the app's IPC guard so an endpoint we can't confirm is on-box/LAN is
 *  never treated as "local" for the zero-cloud-tokens claim. */
function isPrivateOrLocalhost(urlStr) {
  try {
    const h = new URL(urlStr).hostname.replace(/^\[|\]$/g, '');
    if (h === 'localhost' || h === '::1' || /\.local$/i.test(h)) return true;
    const m = h.match(/^(\d+)\.(\d+)\.\d+\.\d+$/);
    if (!m) return false;
    const a = Number(m[1]);
    const b = Number(m[2]);
    return (
      a === 127 ||
      a === 10 ||
      (a === 192 && b === 168) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 100 && b >= 64 && b <= 127) // Tailscale CGNAT
    );
  } catch {
    return false;
  }
}

/** Probe the endpoint; return { model, cloudProxied } or null if none/unreachable.
 *  cloudProxied is best-effort (name-based for the explicit override, authoritative
 *  via /api/tags remote_host otherwise) and feeds the honesty of the cost label. */
async function resolveLocalModel(base) {
  if (process.env.AIO_AUX_LLM_MODEL) {
    const model = process.env.AIO_AUX_LLM_MODEL;
    // The explicit override is honored, but still flagged if it names a cloud proxy
    // so we never falsely claim "0 cloud tokens".
    return { model, cloudProxied: isCloudProxied({ name: model }) };
  }
  // Ollama native tags first — it exposes remote_host so we can skip cloud proxies.
  try {
    const res = await fetchWithTimeout(`${base}/api/tags`, {}, 1500);
    if (res.ok) {
      const j = await res.json();
      const local = (j?.models || []).find((m) => !isCloudProxied(m));
      if (local?.name) return { model: local.name, cloudProxied: false };
    }
  } catch {
    /* fall through */
  }
  // OpenAI-compatible (LM Studio, or non-Ollama endpoints). Skip obvious cloud tags.
  try {
    const res = await fetchWithTimeout(`${base}/v1/models`, {}, 1500);
    if (res.ok) {
      const j = await res.json();
      const local = (j?.data || []).find((m) => !isCloudProxied(m));
      if (local?.id) return { model: local.id, cloudProxied: false };
    }
  } catch {
    /* fall through */
  }
  return null;
}

/** One generation attempt against a specific base+model. Returns text or null. */
async function tryGenerate(base, model, userContent) {
  const payload = {
    model,
    temperature: 0.1,
    // Generous headroom: some local models are "thinking" models that spend
    // tokens on reasoning before the answer; too low a cap yields empty content.
    max_tokens: 700,
    stream: false,
    messages: [
      {
        role: 'system',
        content:
          'You summarize failing test output for an engineer. In 1-4 short bullet points, give the most likely root cause(s) and the files/symbols to look at. Be terse. Do not restate full stack traces. If the failures are unrelated, group them.',
      },
      { role: 'user', content: userContent },
    ],
  };
  try {
    const res = await fetchWithTimeout(
      `${base}/v1/chat/completions`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      },
      // Generous: a cold local model (large weights loading) can take tens of
      // seconds on first call. This is the failure path — a brief wait is fine.
      60_000,
    );
    if (!res.ok) return null;
    const j = await res.json();
    const text = j?.choices?.[0]?.message?.content?.trim();
    return text || null;
  } catch {
    return null;
  }
}

async function summarizeFailuresLocally(failures) {
  if (process.env.AIO_TEST_SUMMARY === '0') return null;

  // Best effort: hide credentials before anything leaves the machine for a model.
  const userContent = redactOutput(
    failures
      .slice(0, MAX_FAILURES_SHOWN)
      .map((f) => `### ${f.file} › ${f.title}\n${(f.messages[0] || '').slice(0, MAX_MSG_CHARS)}`)
      .join('\n\n'),
  );

  // Try each configured/local endpoint until one yields a model and a summary.
  for (const base of candidateBaseUrls()) {
    const resolved = await resolveLocalModel(base);
    if (!resolved) continue;
    const text = await tryGenerate(base, resolved.model, userContent);
    if (text) {
      // "local" (and therefore the 0-cloud-tokens claim) is only asserted when the
      // host is verifiably on-box/LAN AND the model isn't a known cloud proxy.
      const local = isPrivateOrLocalhost(base) && !resolved.cloudProxied;
      return { text, model: resolved.model, host: base.replace(/^https?:\/\//, ''), local };
    }
  }
  return null;
}

// ---------------------------------------------------------------------------


/**
 * The single line that states pass/fail, printed LAST on both paths.
 *
 * On success the summary was already the final line, but on failure it was the
 * FIRST thing printed, above pages of stack traces. Anyone reading a truncated
 * view — `| tail -3`, a CI log excerpt, a chat paste — saw a stack trace
 * followed by `full log: ...` and read it as green. Repeating the verdict at
 * the end makes the two paths symmetrical, so the last line is always the
 * answer.
 *
 * Note for callers: piping this script (`npm run test:quiet | tail`) reports
 * the PIPE's exit status, not this script's. Read this line, or use
 * `${PIPESTATUS[0]}`, when the exit code matters.
 */
function formatVerdictLine(report, exitCode) {
  if (report && report.numFailedTests > 0) {
    return `✗ FAILED — ${report.numFailedTests} of ${report.numTotalTests} tests failed (exit ${exitCode !== 0 ? exitCode : 1}).`;
  }
  if (report && report.numTotalTests > 0) {
    return `✗ FAILED — vitest exited ${exitCode !== 0 ? exitCode : 1} after ${report.numPassedTests} passed / ${report.numFailedTests} failed (unhandled runner error; see log).`;
  }
  return `✗ FAILED — the run produced no usable JSON report (exit ${exitCode !== 0 ? exitCode : 1}).`;
}

function stripAnsi(text) {
  return String(text).replace(/\u001B\[[0-9;]*m/g, '');
}

/** Worker-to-parent reporting RPCs. A timeout here means the parent was too
 *  busy to ACK an already-finished test, not that the assertion failed. */
const WORKER_REPORT_RPC_RE =
  /\[vitest-worker\]: Timeout calling "(onTaskUpdate|onCollected|onUserConsoleLog)"/;

function countUnhandledErrors(logText) {
  const match = stripAnsi(logText).match(/Vitest caught (\d+) unhandled error/);
  return match ? Number(match[1]) : 0;
}

function vitestSummaryAllPassed(logText) {
  const plain = stripAnsi(logText);
  if (/Test Files\s+\d+\s+failed/.test(plain) || /\bTests\s+\d+\s+failed/.test(plain)) {
    return false;
  }
  return /Test Files\s+\d+\s+passed/.test(plain) && /\bTests\s+\d+\s+passed/.test(plain);
}

/**
 * Decide whether a non-zero vitest exit is a real failure or the known
 * fork-pool ACK flake (CI shard 1/4, 2026-09-08 run 34226905153: every test
 * passed, then `[vitest-worker]: Timeout calling "onTaskUpdate"`).
 */
function classifyRun(report, exitCode, logText) {
  if (report && report.numFailedTests > 0) return 'real_failures';
  if (exitCode === 0) return 'pass';
  const plain = stripAnsi(logText || '');
  const singleWorkerRpcTimeout =
    WORKER_REPORT_RPC_RE.test(plain) && countUnhandledErrors(plain) === 1;
  if (
    report &&
    report.numFailedTests === 0 &&
    report.numTotalTests > 0 &&
    vitestSummaryAllPassed(plain) &&
    singleWorkerRpcTimeout
  ) {
    return 'worker_rpc_timeout_after_pass';
  }
  return 'crash';
}

/**
 * Which test computer ran the tests, for Harness to save with a failed check and to go back to. `needsMac` has the files
 * that ran on a Mac instead.
 */
function logTestMachine(machine, passed, needsMac) {
  if (SHOW_ALL_FAILURES && machine) log(`AIO_TEST_MACHINE=${JSON.stringify({ host: machine.host, label: machine.label, passed, needsMac })}`);
}

async function main() {
  ensureScratch();
  const preflight = isTargetedRun ? 0 : runPreflight();
  if (preflight) return exitWhenPrinted(preflight);

  const started = startClock();
  const { exitCode, where, machine, needsMac, notRun, cannotUse } = await runSuite();
  if (notRun) {
    // Without this line, 69 reads as an ordinary failure to whoever is waiting on this run.
    log(`Not run: ${notRun}.`);
    return exitWhenPrinted(NOT_RUN);
  }
  if (cannotUse) {
    log(cannotUseLine(cannotUse));
    return exitWhenPrinted(1);
  }
  const elapsed = (started.tookMs() / 1000).toFixed(1);
  const report = readReport();
  let logText = '';
  try {
    logText = fs.readFileSync(LOG_PATH, 'utf8');
  } catch {
    /* classify without the log */
  }
  const classification = classifyRun(report, exitCode, logText);
  const passed = classification === 'pass' || classification === 'worker_rpc_timeout_after_pass';
  // Vitest leaves some files out (the slow tier) and still passes on the rest. A run Harness asked for by name only
  // passes if a test ran in every file it named.
  const unrun = ON_NAMED_MACHINE ? passthroughArgs.filter((spec) => !report?.ranFiles.has(spec)) : [];

  if (passed && !unrun.length) {
    if (report) {
      log(`✓ ${report.numFiles} files · ${report.numPassedTests} tests passed in ${elapsed}s`);
    } else {
      log(`✓ tests passed in ${elapsed}s`);
    }
    if (classification === 'worker_rpc_timeout_after_pass') {
      log(
        '  note: Vitest worker RPC timed out after every test passed (onTaskUpdate ACK); treating as pass.',
      );
    }
    if (where) log(`  ${where}`);
    logTestMachine(machine, true, needsMac);
    log(`  full log: ${path.relative(ROOT, LOG_PATH)}`);
    return exitWhenPrinted(0);
  }

  // Failure path. A saved run also has what failed outside the tests, and the logs.
  const listed = report?.failures ? [...report.failures] : [];
  const outside = SHOW_ALL_FAILURES && report ? report.unhandledErrors : [];
  let failures;
  if (SHOW_ALL_FAILURES) {
    // Mac-only specs that ran on this Mac wrote to the main log.
    const logs = needsMac?.host ? [logText, fs.readFileSync(MAC_ONLY_LOG_PATH, 'utf8')] : [logText];
    if (report) listed.push(...report.outsideTests);
    failures = formatSavedFailures(listed, outside);
    log(formatSavedLogs(logs, failures.length));
  } else {
    failures = formatFailures(listed);
  }
  const tail = SHOW_ALL_FAILURES ? 'The log is above.' : `Tail of log:\n${logText.split('\n').slice(-LOG_TAIL_LINES).join('\n')}`;
  if (report && (listed.length || outside.length)) {
    log(report.failures.length
      ? `✗ ${report.numFailedTests} of ${report.numTotalTests} tests failed in ${elapsed}s:`
      : `✗ test run failed (exit ${exitCode}): it failed outside its tests.`);
    log('');
    log(failures);
  } else if (passed) {
    log('✗ Not a pass: not every named file ran a test.');
  } else if (report && report.numTotalTests > 0) {
    log(`✗ test run failed (exit ${exitCode}) after ${report.numPassedTests} passed / ${report.numFailedTests} failed (unhandled runner error). ${tail}`);
  } else {
    // No JSON (vitest likely crashed). Show the tail of the log so we're not blind.
    log(`✗ test run failed (exit ${exitCode}) and produced no JSON report. ${tail}`);
  }
  log(`full log: ${path.relative(ROOT, LOG_PATH)}`);

  if (report && report.failures.length > 0) {
    const summary = await summarizeFailuresLocally(report.failures);
    if (summary) {
      const note = summary.local
        ? 'local model, 0 cloud tokens'
        : '⚠ endpoint not verified on-box/LAN — may incur cost';
      log('');
      log(`Model TL;DR (${summary.model} @ ${summary.host} · ${note}):`);
      for (const ml of summary.text.split('\n')) log(`  | ${ml}`);
    }
  }

  if (where) {
    log('');
    log(where);
    logTestMachine(machine, false, needsMac);
  }

  if (unrun.length) {
    log('');
    log(`No test ran in: ${unrun.join(', ')}. Vitest leaves slow-tier files out, and a file whose tests are all skipped there, or that fails to load, runs none.`);
  }

  // Verdict last, so a truncated read cannot mistake this for a pass.
  log('');
  log(unrun.length && !report?.failures.length
    ? `✗ FAILED — no test ran in ${unrun.length} of ${passthroughArgs.length} named test file(s) (exit ${exitCode !== 0 && exitCode !== NOT_RUN ? exitCode : 1}).`
    : formatVerdictLine(report, exitCode));

  // Contract: the exit code must reflect real pass/fail. vitest can exit 0
  // even when its JSON report contains failed tests (observed 2026-07-01 on
  // the full suite); without this floor the wrapper prints failures but
  // reports success to CI/agents.
  // NOT_RUN means nothing ran; a real failure never borrows it.
  exitWhenPrinted(exitCode !== 0 && exitCode !== NOT_RUN ? exitCode : 1);
}

main().catch((err) => {
  log(`✗ run-tests-quiet crashed: ${err && err.message ? err.message : String(err)}`);
  exitWhenPrinted(1);
});
