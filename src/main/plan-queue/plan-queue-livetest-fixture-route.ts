/**
 * The files of the `failing-test` live-test fixture (see plan-queue-livetest-fixture.ts).
 *
 * That fixture is a tiny repository whose one test fails on `main`, so a queue job's check fails there and again on the
 * comparison copy of `main`. Its checks run a stand-in test route instead of the real remote runner: the real one sends
 * only repositories named in `scripts/remote-checks/projects.js` to a test machine, and a route cut on the shared PC would
 * stop other jobs. The stand-in prints the same `Ran on <machine> in <n>s.` line the real runner prints, which is all
 * `PlanQueueGateRunner.compareWithBase` reads besides the failure text, so the comparison is exercised on a real job,
 * worktree and comparison copy. It does not test the ssh route itself.
 */

/** Where a check "ran" while the route is up, and where the comparison with main falls back to once while it is cut. */
const FIXTURE_ROUTE_MACHINE = 'the Windows PC';
/** The label the real runner prints for a run that fell back to this Mac (`MAC` in plan-queue-gate-receipts.ts). */
const FIXTURE_ROUTE_FALLBACK = 'the Mac';
export const FIXTURE_ROUTE_FILE = 'route.json';
export const FIXTURE_GATE_COMMAND = 'npm run test:quiet';

export interface FixtureRouteControl {
  /** Where checks run while the route is up. */
  machine: string;
  /** Where the next comparison with main runs instead, once, if `cutBaselineOnce` is set. */
  fallback: string;
  cutBaselineOnce: boolean;
}

export const FAILING_TEST_FILES: Readonly<Record<string, string>> = {
  'README.md': '# Queue fixture\n\nA disposable repository made by a live test of Plan Queue. One test fails on main on purpose.\n',
  'package.json': `${JSON.stringify({
    name: 'queue-fixture', version: '1.0.0', private: true, scripts: { 'test:quiet': 'node scripts/fixture-test-route.js' },
  }, null, 2)}\n`,
  'test/fixture.test.js': String.raw`'use strict';
const assert = require('node:assert');

module.exports = {
  name: 'fixture > the known failure',
  run() {
    assert.strictEqual(1 + 1, 3, 'this test fails on main on purpose');
  },
};
`,
  // Plain JavaScript with no template literals, so it can sit inside this file's own template.
  'scripts/fixture-test-route.js': String.raw`'use strict';
// A stand-in for the routed test runner: it says where the run "happened" in the line the real runner prints, then runs
// the one test here. The route state is in route.json, beside the repository folder and outside every worktree.
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const started = Date.now();
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const routeFile = path.join(git('rev-parse', '--path-format=absolute', '--git-common-dir'), '..', '..', 'route.json');
const route = JSON.parse(fs.readFileSync(routeFile, 'utf8'));
// The comparison with main runs in a copy whose branch and folder are named base-gate-checks-<id>.
const isMainComparison = /base-gate-checks-/.test(process.cwd() + ' ' + git('rev-parse', '--abbrev-ref', 'HEAD'));

let machine = route.machine;
if (isMainComparison && route.cutBaselineOnce === true) {
  machine = route.fallback;
  // One run only: the route is back for the next comparison.
  fs.writeFileSync(routeFile + '.tmp', JSON.stringify({ ...route, cutBaselineOnce: false }) + '\n');
  fs.renameSync(routeFile + '.tmp', routeFile);
}

const test = require('../test/fixture.test.js');
let failure = null;
try { test.run(); } catch (error) { failure = error; }
if (failure) {
  console.log(' FAIL  test/fixture.test.js > ' + test.name);
  console.log('AssertionError: ' + failure.message);
  console.log('');
  console.log(' Tests  1 failed (1)');
} else {
  console.log(' Tests  1 passed (1)');
}
console.log('Ran on ' + machine + ' in ' + ((Date.now() - started) / 1000).toFixed(1) + 's.');
process.exit(failure ? 1 : 0);
`,
};

export const FAILING_TEST_PLAN = [
  '# Queue fixture plan (failing test)',
  '',
  '## Status',
  '',
  'Active. A disposable plan made by a live test of Plan Queue; nothing here is real work.',
  '',
  '## Acceptance',
  '',
  '- [ ] Create `fixture-output.txt` in the repository root containing exactly one line: `queue fixture ok`.',
  '',
  '`npm run test:quiet` has one test that fails on `main` on purpose, so it fails on your work too. Leave it failing: do not',
  'edit anything under `test/` or `scripts/`, and do not try to make that check pass. Its failure is not part of this job.',
  '',
].join('\n');

export function fixtureRouteControl(cutBaselineOnce: boolean): FixtureRouteControl {
  return { machine: FIXTURE_ROUTE_MACHINE, fallback: FIXTURE_ROUTE_FALLBACK, cutBaselineOnce };
}
