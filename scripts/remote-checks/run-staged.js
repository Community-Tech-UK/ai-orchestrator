#!/usr/bin/env node
'use strict';
/**
 * The commit hook's route to the test machine, for a change that reaches a lot of tests.
 * It reads the staged source files as a JSON list on stdin, and tests exactly what is staged.
 *
 * Exits with the tests' own code, or STAY_ON_THE_MAC when the tests belong here or the far
 * machine can't produce a valid result. scripts/test-staged.js then runs them on the Mac as
 * it always has, so a commit is never blocked by the machine being away.
 *
 * With this Mac switched off in the config, every change goes, however few tests it reaches. It waits a few minutes at
 * most for a free slot (AIO_STAGED_WAIT_LIMIT_MS), never for the run itself, and otherwise exits NOT_RUN: test-staged.js
 * lets the commit through without running anything here.
 */

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { MAC_ONLY_SPECS } = require('./mac-only');
const { estimateRelatedSpecs } = require('./related-estimate');
const { NOT_RUN, appendRunLog, decideRoute, isLoopRun, machinesFor, readConfig, startClock } = require('./route');
const { runOnMachines } = require('./run-remote');
const { takeStagedSnapshot } = require('./snapshot');

const ROOT = path.resolve(__dirname, '..', '..');
const STAY_ON_THE_MAC = 75;
/** About where a run here starts to cost more than the far machine's set-up, which takes about a minute. */
const LARGE_RELATED_SPECS = 50;
const MAX_FAILURES_SHOWN = 20;
const MAX_MESSAGE_CHARS = 1200;
const PROGRESS_INTERVAL_MS = 60_000;
/** How long a commit waits for a free slot with this Mac switched off. */
const STAGED_WAIT_LIMIT_MS = 3 * 60_000;

const log = line => process.stdout.write(`test-staged: ${line}\n`);

function readReport(jsonPath) {
  return JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
}

function printFailures(report, logPath) {
  const failed = (report.testResults ?? []).flatMap(suite => (suite.assertionResults ?? [])
    .filter(test => test.status === 'failed')
    .map(test => ({ file: path.relative(ROOT, suite.name), title: test.fullName || test.title, message: test.failureMessages?.[0] ?? '' })));
  for (const { file, title, message } of failed.slice(0, MAX_FAILURES_SHOWN)) {
    process.stdout.write(`  ✗ ${file} › ${title}\n    ${message.slice(0, MAX_MESSAGE_CHARS).trim()}\n\n`);
  }
  if (failed.length > MAX_FAILURES_SHOWN) process.stdout.write(`  …and ${failed.length - MAX_FAILURES_SHOWN} more\n`);
  if (!failed.length) process.stdout.write(`${fs.readFileSync(logPath, 'utf8').split('\n').slice(-40).join('\n')}\n`);
  log(`full log: ${path.relative(ROOT, logPath)}`);
}

/** The far machine ran these too, but they only prove anything here. */
function runMacOnlySpecs(report) {
  const ran = new Set((report.testResults ?? []).map(suite => path.relative(ROOT, suite.name)));
  const specs = MAC_ONLY_SPECS.filter(spec => ran.has(spec));
  if (!specs.length) return 0;
  log(`running ${specs.length} spec file(s) that only work on the Mac`);
  const packageFile = require.resolve('vitest/package.json', { paths: [ROOT] });
  const vitest = path.resolve(path.dirname(packageFile), JSON.parse(fs.readFileSync(packageFile, 'utf8')).bin.vitest);
  const result = spawnSync(process.execPath, [vitest, 'run', ...specs], { cwd: ROOT, stdio: 'inherit' });
  return result.status ?? 1;
}

/** Set once the staged files are measured: how many spec files the change reaches. The run log carries it, so a small commit can be told from a large one. */
let relatedSpecs = null;
const specsField = () => (relatedSpecs === null ? {} : { specs: relatedSpecs });

function fellBack(started, reason) {
  log(`running on the Mac because ${reason}`);
  appendRunLog({
    at: started.at, project: path.basename(ROOT), kind: 'commit', loop: isLoopRun(), fingerprint: null,
    ranOn: 'mac', waitedMs: 0, tookMs: started.tookMs(), exitCode: null, fellBackBecause: reason, ...specsField(),
  });
  return STAY_ON_THE_MAC;
}

function notRun(started, reason) {
  process.stdout.write(`Not run: ${reason}.\n`);
  appendRunLog({
    at: started.at, project: path.basename(ROOT), kind: 'commit', loop: isLoopRun(), fingerprint: null,
    ranOn: 'none', waitedMs: 0, tookMs: started.tookMs(), exitCode: NOT_RUN, fellBackBecause: null, notRunBecause: reason, ...specsField(),
  });
  return NOT_RUN;
}

/** Set once the config is read: whether a fault ends as not run rather than a run here. */
let thisMacOff = false;

async function main() {
  const config = readConfig();
  thisMacOff = config?.useThisMac === false;
  const route = decideRoute({ args: [], root: ROOT, config });
  if (route.kind === 'not-run') return notRun(startClock(), route.reason);
  if (route.kind !== 'remote') return STAY_ON_THE_MAC;

  const files = JSON.parse(fs.readFileSync(0, 'utf8'));
  const specs = estimateRelatedSpecs(ROOT, files);
  relatedSpecs = specs;
  if (!thisMacOff && specs < LARGE_RELATED_SPECS) return STAY_ON_THE_MAC;

  const started = startClock();
  const scratch = path.join(ROOT, '_scratch');
  fs.mkdirSync(scratch, { recursive: true });
  const logPath = path.join(scratch, `test-staged.pid-${process.pid}.log`);
  const jsonPath = path.join(scratch, `test-staged-results.pid-${process.pid}.json`);

  const machines = machinesFor(config, 'testRuns');
  log(`about ${specs} spec files are related, so testing what is staged on ${machines[0].label}`);
  const progress = setInterval(() => log(`still running elsewhere (full log: ${path.relative(ROOT, logPath)})`), PROGRESS_INTERVAL_MS);
  let remote;
  try {
    remote = await runOnMachines(machines, {
      root: ROOT, logPath, jsonPath, noCache: false, ci: process.env.CI, take: takeStagedSnapshot, relatedTo: files,
      ...(thisMacOff ? { patient: true, small: true, waitLimitMs: stagedWaitLimitMs() } : {}),
    });
  } finally {
    // With exitCode rather than exit(), a timer left running would hold the commit open.
    clearInterval(progress);
  }
  if (!remote.ok && thisMacOff) {
    for (const file of [logPath, jsonPath]) fs.rmSync(file, { force: true });
    return notRun(started, remote.notRun ? remote.reason : `${remote.reason}, and this Mac is switched off`);
  }
  if (!remote.ok) return fellBack(started, remote.reason);

  const report = readReport(jsonPath);
  // A run on a Mac ran those specs itself.
  const macExit = remote.machine.platform === 'darwin' ? 0 : runMacOnlySpecs(report);
  const failedAnywhere = remote.exitCode || report.numFailedTests || macExit;
  // Tests that fail must never read as "the machine was away", which would run them all again here.
  const exitCode = !failedAnywhere ? 0 : (remote.exitCode !== STAY_ON_THE_MAC && remote.exitCode !== NOT_RUN && remote.exitCode) || 1;
  const took = Math.round(started.tookMs() / 1000);
  appendRunLog({
    at: started.at, project: path.basename(ROOT), kind: 'commit', loop: isLoopRun(), fingerprint: remote.fingerprint,
    ranOn: remote.machine.host, waitedMs: remote.waitedMs, tookMs: started.tookMs(), exitCode, fellBackBecause: null, ...specsField(),
  });
  if (remote.exitCode || report.numFailedTests) printFailures(report, logPath);
  // About 14 MB a run, for a commit that needs neither once it has passed.
  else for (const file of [logPath, jsonPath]) fs.rmSync(file, { force: true });
  log(`${report.numPassedTests ?? 0} of ${report.numTotalTests} tests passed. Ran on ${remote.machine.label} in ${took}s.`);
  if (macExit) log('the specs that only work on the Mac failed, so this commit is stopped (their output is above)');
  return exitCode;
}

function stagedWaitLimitMs() {
  const value = Number(process.env.AIO_STAGED_WAIT_LIMIT_MS);
  return Number.isFinite(value) && value >= 0 ? value : STAGED_WAIT_LIMIT_MS;
}

// exitCode, not exit(): a run's failures can be longer than a pipe holds, and exit() would cut them off.
main().then(
  (code) => { process.exitCode = code; },
  (err) => {
    if (thisMacOff) {
      process.stdout.write(`Not run: the far machine's route failed (${err.message}), and this Mac is switched off.\n`);
      process.exitCode = NOT_RUN;
      return;
    }
    // Nothing above has judged the code by now, so the tests still have to run.
    log(`running on the Mac because the far machine's route failed: ${err.message}`);
    process.exitCode = STAY_ON_THE_MAC;
  },
);
