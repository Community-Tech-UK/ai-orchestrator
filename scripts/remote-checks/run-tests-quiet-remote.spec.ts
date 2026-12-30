import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testRunNamedIn } from '../../src/main/plan-queue/plan-queue-gate-receipts';
import { buildQueuePushGuardEnv } from '../../src/main/plan-queue/plan-queue-push-guard';
import { FAKE_SSH } from './fake-ssh.testing';

/** The real runner and the real send, against the fake `ssh` in fake-ssh.testing.ts. */

/** Stands in for Vitest on the Mac, and records how it was started. */
const FAKE_VITEST = String.raw`
import { appendFileSync, writeFileSync } from 'node:fs';
const output = process.argv.find(arg => arg.startsWith('--outputFile.json=')).split('=')[1];
const macOnly = process.argv.some(arg => arg.includes('signal-fence'));
const queue = Object.keys(process.env).filter(key => key.startsWith('AIO_QUEUE_CHECK_'));
appendFileSync(process.env.FAKE_DIR + '/local-runs', JSON.stringify({ macOnly, forks: process.env.AIO_TEST_MAX_FORKS, ...(queue.length && { queue }) }) + '\n');
console.log('mac vitest ran');
const failed = macOnly && process.env.FAKE_MAC_ONLY_FAILS === '1';
const crashed = macOnly && process.env.FAKE_MAC_ONLY_CRASHES === '1';
if (macOnly && process.env.FAKE_MAC_ONLY_CRASHES === 'no-report') {
  console.log('Startup Error: why the Mac run died');
  process.exit(1);
}
const name = process.cwd() + (macOnly ? '/src/main/sandbox/signal-fence.spec.ts' : '/src/a.spec.ts');
writeFileSync(output, JSON.stringify({
  numTotalTests: 1, numPassedTests: failed ? 0 : 1, numFailedTests: failed ? 1 : 0,
  testResults: [{ name, status: failed ? 'failed' : 'passed', assertionResults: [{
    status: failed ? 'failed' : 'passed', title: 'm', fullName: 'mac test', failureMessages: failed ? ['mac boom'] : [],
  }] }],
}));
process.exit(failed || crashed ? 1 : 0);
`;

// Only there to catch a hang: these tests start many processes, and a simulator starting on the test Mac can hold them up for a minute or more.
const LIMIT = 240_000;

// Tests run side by side, each in its own folder, so the folders go once the whole file is done.
const temps: string[] = [];
// Hooks get the tests' own limit: on a busy machine the shared git set-up and the removal of every folder at once
// can outlast the 10 s default.
afterAll(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
}, LIMIT);

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd, encoding: 'utf8' }).trim();

interface Setup { base: string; fake: string; project: string; dir: string }

/** The project every test starts from, committed once; each test works on its own copy. */
let template = '';
beforeAll(() => {
  template = join(realpathSync(mkdtempSync(join(tmpdir(), 'quiet-remote-template-'))), 'project');
  temps.push(dirname(template));
  const project = template;
  mkdirSync(join(project, 'scripts/remote-checks'), { recursive: true });
  mkdirSync(join(project, 'node_modules/vitest'), { recursive: true });

  // The runner asks Vitest which arguments name files, so that answer is the real one.
  writeFileSync(join(project, 'node_modules/vitest/node.js'),
    `module.exports = require(${JSON.stringify(createRequire(__filename).resolve('vitest/node'))});`);
  copyFileSync(join(__dirname, '../run-tests-quiet.js'), join(project, 'scripts/run-tests-quiet.js'));
  for (const file of ['snapshot.js', 'route.js', 'mac-turn.js', 'mac-only.js', 'run-remote.js', 'remote-run.sh', 'redact-output.js', 'saved-output.js', 'saved-report.mjs', 'related-estimate.js']) {
    copyFileSync(join(__dirname, file), join(project, 'scripts/remote-checks', file));
  }
  writeFileSync(join(project, 'scripts/check-node.js'), '');
  writeFileSync(join(project, 'scripts/verify-package-exports.js'), '');
  writeFileSync(join(project, 'node_modules/vitest/package.json'), JSON.stringify({ name: 'vitest', bin: { vitest: 'vitest.mjs' } }));
  writeFileSync(join(project, 'node_modules/vitest/vitest.mjs'), FAKE_VITEST);
  // A built project: a full run that stays here compiles dist/main first when it is missing.
  mkdirSync(join(project, 'dist/main'), { recursive: true });
  writeFileSync(join(project, '.gitignore'), 'dist\nnode_modules\n_scratch\n');
  writeFileSync(join(project, '.nvmrc'), 'v24.0.0\n');
  writeFileSync(join(project, 'package-lock.json'), '{}\n');
  // The spec files the tests name, so a named list is a list of files that exist.
  mkdirSync(join(project, 'src/main/sandbox'), { recursive: true });
  writeFileSync(join(project, 'src/a.spec.ts'), '');
  writeFileSync(join(project, 'src/main/sandbox/signal-fence.spec.ts'), '');
  git(project, 'init', '-q', '-b', 'main');
  git(project, 'add', '-A');
  git(project, 'commit', '-qm', 'base');
}, LIMIT);

function setUp(projectFolder = 'project', withConfig = true): Setup {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'quiet-remote-')));
  temps.push(base);
  const project = join(base, projectFolder);
  const fake = join(base, 'fake');
  const dir = join(base, 'remote-checks-config');
  mkdirSync(dirname(project), { recursive: true });
  cpSync(template, project, { recursive: true });
  mkdirSync(join(fake, 'home'), { recursive: true });
  mkdirSync(dir);

  const fakeSsh = join(fake, 'ssh');
  writeFileSync(fakeSsh, FAKE_SSH);
  chmodSync(fakeSsh, 0o755);
  writeFileSync(join(fake, 'scenario'), 'pass');
  if (withConfig) {
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ host: 'far', label: 'the PC', ssh: fakeSsh }));
  }
  return { base, fake, project, dir };
}

async function runQuiet(setup: Setup, { scenario = 'pass', args = [], env = {}, runner = 'scripts/run-tests-quiet.js' }: {
  scenario?: string; args?: string[]; env?: NodeJS.ProcessEnv; runner?: string;
} = {}) {
  writeFileSync(join(setup.fake, 'scenario'), scenario);
  const clean: NodeJS.ProcessEnv = { ...process.env };
  for (const key of ['CI', 'GITHUB_ACTIONS', 'AIO_TEST_MAX_FORKS', 'AIO_TEST_NO_CACHE', 'AIO_QUEUE_SESSION',
    'ORCHESTRATOR_LOOP_CONTROL_FILE', 'AIO_REMOTE_CHECKS', 'AIO_QUEUE_CHECK_NODE', 'AIO_QUEUE_CHECK_TREE',
    'AIO_QUEUE_CHECK_WAIT', 'AIO_TEST_ALL_FAILURES', 'AIO_TEST_ON_MACHINE']) delete clean[key];
  // Started without blocking, so other tests' runs go on meanwhile.
  const child = spawn(process.execPath, [runner, ...args], {
    cwd: setup.project,
    env: { ...clean, AIO_TEST_SUMMARY: '0', AIO_TEST_OUT_SUFFIX: 't', AIO_REMOTE_CHECKS_DIR: setup.dir, FAKE_DIR: setup.fake, ...env },
  });
  child.stdin.end();
  let stdout = '';
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk; });
  child.stderr.resume();
  // A hang has to fail the test, not outlive it.
  const hang = setTimeout(() => child.kill(), LIMIT - 10_000);
  const status = await new Promise<number | null>(resolve => child.on('close', code => resolve(code)));
  clearTimeout(hang);
  const read = (file: string): string => (existsSync(file) ? readFileSync(file, 'utf8') : '');
  return {
    code: status,
    stdout,
    log: read(join(setup.project, '_scratch/test-run.t.log')),
    report: read(join(setup.project, '_scratch/test-results.t.json')),
    sshCalls: read(join(setup.fake, 'ssh.log')).split('\n').filter(Boolean),
    localRuns: read(join(setup.fake, 'local-runs')).split('\n').filter(Boolean).map(line => JSON.parse(line) as { macOnly: boolean; forks?: string }),
    runArgs: read(join(setup.fake, 'run-args')),
    runLog: read(join(setup.dir, 'runs.jsonl')).split('\n').filter(Boolean).map(line => JSON.parse(line) as Record<string, unknown>),
  };
}

describe.concurrent('run-tests-quiet with remote checks', () => {
  describe('an assigned queue test run', () => {
    const env = { AIO_QUEUE_CHECK_NODE: 'pc' };
    function assigned(change: Record<string, unknown> = {}) {
      const setup = setUp();
      const file = join(setup.dir, 'config.json');
      writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), nodeName: 'pc', queueChecks: true, ...change }));
      return setup;
    }

    it('runs a short list only there, including a genuine failing test', async () => {
      const run = await runQuiet(assigned(), { env, args: ['src/a.spec.ts'], scenario: 'tests-fail' });
      expect(run.code).toBe(1);
      expect(run.stdout).toContain('AIO_QUEUE_RAN_ON_NODE="pc"');
      expect(run.runArgs).toContain('AIO_SLOT_WAIT=0');
      expect(run.localRuns).toEqual([]);
    }, LIMIT);

    it('waits for a place there only when the queue asks, because an earlier part ran there', async () => {
      const run = await runQuiet(assigned(), { env: { ...env, AIO_QUEUE_CHECK_WAIT: '1' }, args: ['src/a.spec.ts'] });
      expect(run.code).toBe(0);
      expect(run.runArgs).not.toContain('AIO_SLOT_WAIT=0');
    }, LIMIT);

    it.runIf(process.platform === 'darwin')('runs the full suite on a PC, then the Mac-only tests on a test Mac, or here when there is none', async () => {
      const alone = await runQuiet(assigned(), { env });
      expect(alone.code).toBe(0);
      expect(alone.stdout).toContain('AIO_QUEUE_RAN_ON_NODE="pc"');
      expect(alone.localRuns).toEqual([{ macOnly: true }]);
      const failing = await runQuiet(assigned(), { env: { ...env, FAKE_MAC_ONLY_FAILS: '1' } });
      expect(failing.code).toBe(1);
      expect(failing.stdout).toContain('mac test');
    }, LIMIT);

    it.runIf(process.platform === 'darwin')('runs the Mac-only tests here from the installed app, which has no Vitest, and tells them nothing about the queue', async () => {
      const setup = assigned();
      const app = join(setup.base, 'app/scripts');
      cpSync(join(setup.project, 'scripts'), app, { recursive: true });
      const run = await runQuiet(setup, { env: { ...env, AIO_QUEUE_CHECK_WAIT: '1' }, runner: join(app, 'run-tests-quiet.js') });
      expect(run.code).toBe(0);
      expect(run.localRuns).toEqual([{ macOnly: true }]);
    }, LIMIT);

    it('starts no Mac-only tests anywhere when the PC had no free place', async () => {
      const run = await runQuiet(assigned(), { env, scenario: 'no-slot' });
      expect(run.code).toBe(69);
      expect(run.stdout).toContain('had no free slot');
      expect(run.localRuns).toEqual([]);
    }, LIMIT);

    it('does not start local tests for missing settings or disabled tests', async () => {
      for (const setup of [setUp('project', false), assigned({ platform: 'darwin', testRuns: false })]) {
        const run = await runQuiet(setup, { env });
        expect(run.code).toBe(69);
        expect(run.localRuns).toEqual([]);
        expect(run.sshCalls).toEqual([]);
      }
    }, LIMIT);

    it('does not run the suite here if the chosen Mac sends no report', async () => {
      const run = await runQuiet(assigned({ platform: 'darwin' }), { env, scenario: 'missing-report' });
      expect(run.code).toBe(69);
      expect(run.stdout).not.toContain('AIO_QUEUE_RAN_ON_NODE=');
      expect(run.localRuns).toEqual([]);
      expect(run.sshCalls.filter(call => call.includes(' run '))).toHaveLength(1);
    }, LIMIT);
  });

  describe('a queue re-run of named spec files', () => {
    const env = { AIO_TEST_ON_MACHINE: 'far', AIO_TEST_ALL_FAILURES: '1' };
    function named(args: string[], scenario = 'pass') {
      const setup = setUp();
      const file = join(setup.dir, 'config.json');
      writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), queueChecks: true }));
      return runQuiet(setup, { env, args, scenario });
    }

    it('passes when a test ran in every named file', async () => {
      const run = await named(['src/a.spec.ts']);
      expect(run.code).toBe(0);
      expect(run.stdout).toContain('AIO_TEST_MACHINE={"host":"far","label":"the PC","passed":true}');
    }, LIMIT);

    it('never runs a Mac-only file on another computer when the named one is not a Mac', async () => {
      const run = await named(['src/main/sandbox/signal-fence.spec.ts']);
      expect(run.code).toBe(69);
      expect(run.stdout).toContain('Not run: these tests need a Mac and cannot run on the chosen computer.');
      expect(run.localRuns).toEqual([]);
      expect(run.sshCalls).toEqual([]);
    }, LIMIT);

    it.each([
      ['Vitest left one out', 'pass', ['src/a.spec.ts', 'src/soak.spec.ts'], 'src/soak.spec.ts'],
      ['every test in it was skipped', 'all-skipped', ['src/a.spec.ts'], 'src/a.spec.ts'],
      ['it took none of them', 'empty-report', ['src/a.spec.ts'], 'src/a.spec.ts'],
      ['a file failed to load', 'no-tests-fail', ['src/a.spec.ts'], 'src/a.spec.ts'],
    ])('does not pass when %s', async (_why, scenario, args, missing) => {
      const run = await named(args, scenario);
      expect(run.code).toBe(1);
      expect(run.stdout).toContain(`No test ran in: ${missing}.`);
      expect(run.stdout).toContain('"passed":false}');
      expect(run.stdout.trimEnd().split('\n').at(-1)).toBe(`✗ FAILED — no test ran in 1 of ${args.length} named test file(s) (exit 1).`);
      expect(run.localRuns).toEqual([]);
    }, LIMIT);
  });

  it('brings a pass back as if it had run here, and says where it ran', async () => {
    const setup = setUp();
    const run = await runQuiet(setup);
    expect(run.code).toBe(0);
    expect(run.stdout).toMatch(/Ran on the PC in (?:\d+m )?\d+s\./);
    expect(run.sshCalls.filter(call => / (?:reporter|redactor) /.test(call))).toEqual([]);
    expect(run.log).toContain('far machine output');
    expect(run.log).not.toContain('AIO_REMOTE_RESULT');
    expect(run.report).toContain(`${setup.project}/src/a.spec.ts`);
    expect(run.report).not.toContain('/far/slots');
    expect(run.runLog[0]).toMatchObject({ ranOn: 'far', exitCode: 0, fellBackBecause: null });
    expect(run.localRuns.every(entry => entry.macOnly)).toBe(true);
  }, LIMIT);

  it('reports failing tests from the far machine as failures, with local paths, and does not rerun them', async () => {
    const setup = setUp();
    const run = await runQuiet(setup, { scenario: 'tests-fail' });
    expect(run.code).toBe(1);
    expect(run.stdout).toContain(`boom at ${setup.project}/src/a.spec.ts:1`);
    expect(run.stdout).toContain('✗ FAILED');
    expect(run.stdout).not.toContain('Running on the Mac');
    expect(run.localRuns.every(entry => entry.macOnly)).toBe(true);
  }, LIMIT);

  it('fails when the far machine exits non-zero with a clean report, as after an unhandled error', async () => {
    const run = await runQuiet(setUp(), { scenario: 'crash-clean-report' });
    expect(run.code).toBe(1);
    expect(run.stdout).toContain('✗ FAILED');
    expect(run.stdout).not.toContain('Running on the Mac');
  }, LIMIT);

  it.each([
    ['unreachable', 'could not be reached'],
    ['lost', 'connection to the PC was lost'],
    ['no-result', 'connection to the PC was lost'],
    ['no-slot', 'no free slot'],
    ['setup-failed', 'could not set up: npm ci failed'],
    ['wrong-tree', 'did not match the code sent'],
    ['wrong-node', 'did not match the code sent'],
    ['wrong-lock', 'did not match the code sent'],
    ['missing-report', 'no usable report'],
    ['empty-report', 'no usable report'],
  ])('falls back to the Mac on %s, says why, and keeps nothing from the far machine', async (scenario, reason) => {
    const run = await runQuiet(setUp(), { scenario });
    expect(run.code).toBe(0);
    expect(run.stdout).toContain(`Running on the Mac because`);
    expect(run.stdout).toContain(reason);
    expect(run.stdout).toMatch(/Ran on the Mac in (?:\d+m )?\d+s, because/);
    expect(run.log).toContain('mac vitest ran');
    expect(run.log).not.toContain('far machine output');
    expect(run.localRuns).toEqual([{ macOnly: false, forks: '8' }]);
    expect(run.runLog[0]).toMatchObject({ ranOn: 'mac', fellBackBecause: expect.stringContaining(reason) });
  }, LIMIT);

  it.each([
    ['receive-refuses', 'could not store the snapshot'],
    ['receive-drops', 'could not be reached'],
  ])('falls back rather than hanging when the far end stops reading a large snapshot (%s)', async (scenario, reason) => {
    const setup = setUp();
    // Random, so it can't compress below the size of the pipe to ssh.
    writeFileSync(join(setup.project, 'large.bin'), randomBytes(8 * 1024 * 1024));
    const run = await runQuiet(setup, { scenario });
    expect(run.code).toBe(0);
    expect(run.stdout).toContain(reason);
    expect(run.stdout).toMatch(/Ran on the Mac in (?:\d+m )?\d+s, because/);
  }, LIMIT);

  it('falls back when the snapshot is refused', async () => {
    const setup = setUp();
    const nested = join(setup.project, 'nested');
    mkdirSync(nested);
    git(nested, 'init', '-q');
    writeFileSync(join(nested, 'work.txt'), 'x');
    git(nested, 'add', '-A');
    git(nested, 'commit', '-qm', 'nested');
    const run = await runQuiet(setup);
    expect(run.stdout).toContain('the snapshot was refused');
    expect(run.sshCalls).toEqual([]);
    expect(run.code).toBe(0);
  }, LIMIT);

  it('falls back rather than crashing when the snapshot has no .nvmrc', async () => {
    const setup = setUp();
    git(setup.project, 'rm', '-q', '.nvmrc');
    git(setup.project, 'commit', '-qm', 'no nvmrc');
    const run = await runQuiet(setup);
    expect(run.stdout).toContain('the run could not be sent');
    expect(run.code).toBe(0);
  }, LIMIT);

  it('keeps a worker count that was already chosen when it falls back', async () => {
    const run = await runQuiet(setUp(), { scenario: 'unreachable', env: { AIO_TEST_MAX_FORKS: '3' } });
    expect(run.localRuns).toEqual([{ macOnly: false, forks: '3' }]);
  }, LIMIT);

  it('passes CI and no-cache through, and nothing else', async () => {
    const quiet = await runQuiet(setUp());
    expect(quiet.runArgs.trim().split(' ').slice(-2)).toEqual(['0', '0']);
    const loop = await runQuiet(setUp(), { env: { CI: '1', AIO_TEST_NO_CACHE: '1', SOME_TOKEN: 'not-for-the-far-machine' } });
    expect(loop.runArgs.trim().split(' ').slice(-2)).toEqual(['1', '1']);
    expect(loop.sshCalls.join('\n')).not.toContain('not-for-the-far-machine');
  }, LIMIT);

  it('runs a short targeted list here, and logs it as a local run', async () => {
    const run = await runQuiet(setUp(), { args: ['src/a.spec.ts', '-t', 'name'] });
    expect(run.sshCalls).toEqual([]);
    expect(run.stdout).not.toContain('Ran on');
    expect(run.runLog).toEqual([expect.objectContaining({ kind: 'local', ranOn: 'mac', specFiles: 1, exitCode: 0 })]);
  }, LIMIT);

  describe('a long list of spec files', () => {
    const specs = Array.from({ length: 50 }, (_, index) => `src/s${index}.spec.ts`);

    it('goes to the far machine as a list of names sent as data, and is logged as targeted', async () => {
      const setup = setUp();
      const run = await runQuiet(setup, { args: specs });
      expect(run.code).toBe(0);
      expect(run.stdout).toMatch(/Ran on the PC in (?:\d+m )?\d+s\./);
      expect(JSON.parse(readFileSync(join(setup.fake, 'related-list'), 'utf8'))).toEqual(specs);
      expect(run.sshCalls.join('\n')).not.toContain('src/s1.spec.ts');
      expect(run.localRuns).toEqual([]);
      expect(run.runLog[0]).toMatchObject({ kind: 'targeted', ranOn: 'far' });
    }, LIMIT);

    it('falls back to the same list on the Mac, says why, and takes no turn', async () => {
      const setup = setUp();
      const run = await runQuiet(setup, { args: specs, scenario: 'unreachable' });
      expect(run.code).toBe(0);
      expect(run.stdout).toContain('Running on the Mac because');
      expect(run.localRuns).toHaveLength(1);
      expect(existsSync(join(setup.dir, 'mac-turn.lock'))).toBe(false);
    }, LIMIT);

    it.runIf(process.platform === 'darwin')('runs a named Mac-only spec here, and no others', async () => {
      const run = await runQuiet(setUp(), { args: [...specs, 'src/main/sandbox/signal-fence.spec.ts'] });
      expect(run.code).toBe(0);
      expect(run.localRuns).toEqual([{ macOnly: true }]);
    }, LIMIT);
  });

  it('changes nothing without a config file', async () => {
    const run = await runQuiet(setUp('project', false));
    expect(run.sshCalls).toEqual([]);
    expect(run.stdout).not.toContain('Ran on');
    expect(run.localRuns).toEqual([{ macOnly: false }]);
    expect(run.runLog).toEqual([]);
  }, LIMIT);

  it('stays on the Mac when AIO_REMOTE_CHECKS=off asks for it', async () => {
    const run = await runQuiet(setUp(), { env: { AIO_REMOTE_CHECKS: 'off' } });
    expect(run.sshCalls).toEqual([]);
    expect(run.stdout).toContain('AIO_REMOTE_CHECKS=off');
    expect(run.code).toBe(0);
  }, LIMIT);

  it('keeps queue checks on the Mac and out of the shared lock', async () => {
    const setup = setUp('.worktrees/queue/one');
    const run = await runQuiet(setup);
    expect(run.sshCalls).toEqual([]);
    expect(run.stdout).toContain('queue checks stay on the Mac');
    expect(existsSync(join(setup.dir, 'mac-turn.lock'))).toBe(false);
  }, LIMIT);

  it('never goes remote on GitHub', async () => {
    const run = await runQuiet(setUp(), { env: { GITHUB_ACTIONS: 'true', CI: 'true' } });
    expect(run.sshCalls).toEqual([]);
    expect(run.stdout).not.toContain('Ran on');
    expect(run.runLog).toEqual([]);
  }, LIMIT);

  it.runIf(process.platform === 'darwin')('fails the run when a Mac-only spec fails after a pass elsewhere', async () => {
    const run = await runQuiet(setUp(), { env: { FAKE_MAC_ONLY_FAILS: '1' } });
    expect(run.code).toBe(1);
    expect(run.stdout).toContain('mac boom');
    expect(run.stdout).toContain('✗ FAILED');
  }, LIMIT);

  it.runIf(process.platform === 'darwin')('fails the run when the Mac-only specs exit non-zero with a clean report', async () => {
    const run = await runQuiet(setUp(), { env: { FAKE_MAC_ONLY_CRASHES: '1' } });
    expect(run.code).toBe(1);
    expect(run.stdout).toContain('✗ FAILED');
  }, LIMIT);

  it.runIf(process.platform === 'darwin')('saves why the Mac-only specs died here without a report', async () => {
    const run = await runQuiet(setUp(), { env: { FAKE_MAC_ONLY_CRASHES: 'no-report', AIO_TEST_ALL_FAILURES: '1' } });
    expect(run.code).toBe(1);
    expect(run.stdout).toContain('The Mac-only specs exited 1 without a report.');
    expect(run.stdout).toContain('Startup Error: why the Mac run died');
  }, LIMIT);

  describe('with two test machines', () => {
    /** A second machine with its own fake far side, listed after the first. `scenario` acts out its runs. */
    function addMachine(setup: Setup, entry: Record<string, unknown>, scenario: string) {
      const fake = join(setup.base, 'fake-2');
      mkdirSync(join(fake, 'home'), { recursive: true });
      writeFileSync(join(fake, 'scenario'), scenario);
      const ssh = join(fake, 'ssh');
      writeFileSync(ssh, `#!/bin/bash\nFAKE_DIR=${JSON.stringify(fake)} exec ${JSON.stringify(join(setup.fake, 'ssh'))} "$@"\n`);
      chmodSync(ssh, 0o755);
      const first = JSON.parse(readFileSync(join(setup.dir, 'config.json'), 'utf8')) as Record<string, unknown>;
      writeFileSync(join(setup.dir, 'config.json'), JSON.stringify({ ...first, moreMachines: [{ ...entry, ssh }] }));
      const read = (file: string): string => (existsSync(join(fake, file)) ? readFileSync(join(fake, file), 'utf8') : '');
      return { fake, runArgs: () => read('run-args'), related: () => read('related-list'), calls: () => read('ssh.log') };
    }

    it('passes a run on to the next machine when the first has no free slot, and only the last waits', async () => {
      const setup = setUp();
      const second = addMachine(setup, { host: 'far-2', label: 'the second PC' }, 'pass');
      const run = await runQuiet(setup, { scenario: 'no-slot' });
      expect(run.code).toBe(0);
      expect(run.stdout).toMatch(/Ran on the second PC in (?:\d+m )?\d+s\./);
      expect(run.sshCalls.find(call => call.includes(' run '))).toContain('AIO_SLOT_WAIT=0 ');
      expect(second.runArgs()).not.toContain('AIO_SLOT_WAIT');
      expect(run.runLog[0]).toMatchObject({ ranOn: 'far-2', fellBackBecause: null });
    }, LIMIT);

    it('runs here, naming both reasons, when neither machine can', async () => {
      const setup = setUp();
      addMachine(setup, { host: 'far-2', label: 'the second PC' }, 'unreachable');
      const run = await runQuiet(setup, { scenario: 'no-slot' });
      expect(run.code).toBe(0);
      expect(run.stdout).toContain('Running on the Mac because the PC had no free slot; the second PC could not be reached');
      expect(run.localRuns).toHaveLength(1);
    }, LIMIT);

    it.runIf(process.platform === 'darwin')('sends the Mac-only specs to a Mac in the list beside the main run, not to this Mac', async () => {
      const setup = setUp();
      const mac = addMachine(setup, { host: 'test-mac', label: 'the test Mac', platform: 'darwin' }, 'mac-only-ran');
      const run = await runQuiet(setup);
      expect(run.code).toBe(0);
      expect(run.stdout).toMatch(/Ran on the PC in (?:\d+m )?\d+s\./);
      expect(JSON.parse(mac.related())).toEqual(expect.arrayContaining(['src/main/sandbox/signal-fence.spec.ts']));
      expect(run.localRuns).toEqual([]);
    }, LIMIT);

    it.runIf(process.platform === 'darwin')('says which Mac failed the Mac-only specs, and prints its errors from outside the tests', async () => {
      const setup = setUp();
      const mac = addMachine(setup, { host: 'test-mac', label: 'the test Mac', platform: 'darwin' }, 'mac-only-fails');
      const run = await runQuiet(setup, { env: { AIO_TEST_ALL_FAILURES: '1' } });
      expect(run.code).toBe(1);
      expect(run.stdout).toContain('mac boom');
      expect(run.stdout).toContain('Error: only the Mac says why');
      // Both computers were sent the reporter that says what failed outside the tests, and what hides credentials there.
      for (const calls of [run.sshCalls, mac.calls().split('\n')]) {
        for (const sent of [' reporter ', ' redactor ']) expect(calls.filter(call => call.includes(sent))).toHaveLength(1);
      }
      expect(testRunNamedIn(run.stdout)).toEqual({ host: 'far', label: 'the PC', passed: false,
        needsMac: { host: 'test-mac', label: 'the test Mac', files: expect.arrayContaining(['src/main/sandbox/signal-fence.spec.ts']) } });
    }, LIMIT);

    it.runIf(process.platform === 'darwin').each([undefined, '1'])('shows the main run\'s error from outside its tests when the Mac-only specs pass (saving: %s)', async (saving) => {
      const setup = setUp();
      addMachine(setup, { host: 'test-mac', label: 'the test Mac', platform: 'darwin' }, 'mac-only-ran');
      const run = await runQuiet(setup, { scenario: 'stray-error', env: saving ? { AIO_TEST_ALL_FAILURES: saving } : {} });
      expect(run.code).toBe(1);
      expect(run.stdout).toContain('Error: nothing caught this on the PC');
    }, LIMIT);

    it.runIf(process.platform === 'darwin')('saves both computers\' reasons when both fail, though only one failure can be listed', async () => {
      const setup = setUp();
      addMachine(setup, { host: 'test-mac', label: 'the test Mac', platform: 'darwin' }, 'mac-only-fails');
      const run = await runQuiet(setup, { scenario: 'stray-error', env: { AIO_TEST_ALL_FAILURES: '1' } });
      expect(run.code).toBe(1);
      for (const reason of ['mac boom', 'Error: only the Mac says why', 'Error: nothing caught this on the PC']) expect(run.stdout).toContain(reason);
    }, LIMIT);

    it.runIf(process.platform === 'darwin')('sends an assigned run\'s Mac-only specs to the test Mac once the PC has finished', async () => {
      const setup = setUp();
      const file = join(setup.dir, 'config.json');
      writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), nodeName: 'pc', queueChecks: true }));
      const mac = addMachine(setup, { host: 'test-mac', label: 'the test Mac', platform: 'darwin' }, 'mac-only-ran');
      const run = await runQuiet(setup, { env: { AIO_QUEUE_CHECK_NODE: 'pc', AIO_TEST_ALL_FAILURES: '1' } });
      expect(run.code).toBe(0);
      expect(run.stdout).toContain('AIO_QUEUE_RAN_ON_NODE="pc"');
      expect(testRunNamedIn(run.stdout)).toMatchObject({ host: 'far', needsMac: { host: 'test-mac', label: 'the test Mac' } });
      expect(JSON.parse(mac.related())).toEqual(expect.arrayContaining(['src/main/sandbox/signal-fence.spec.ts']));
      expect(run.localRuns).toEqual([]);
    }, LIMIT);

    it('waits for the Mac-only run beside the main one even when the main run lands on that Mac too', async () => {
      const setup = setUp();
      const mac = addMachine(setup, { host: 'test-mac', label: 'the test Mac', platform: 'darwin' }, 'pass');
      writeFileSync(join(mac.fake, 'related-waits-for-fetch'), '');
      const run = await runQuiet(setup, { scenario: 'no-slot' });
      expect(run.code).toBe(0);
      expect(run.stdout).toMatch(/Ran on the test Mac in (?:\d+m )?\d+s\./);
      // One fetch for the main run's report and one for the Mac-only run's, which would be lost if it were cut off.
      expect(mac.calls().split('\n').filter(call => call.includes(' fetch '))).toHaveLength(2);
      expect(run.localRuns).toEqual([]);
    }, LIMIT);

    it.runIf(process.platform === 'darwin')('runs the Mac-only specs here when the Mac in the list can\'t', async () => {
      const setup = setUp();
      addMachine(setup, { host: 'test-mac', label: 'the test Mac', platform: 'darwin' }, 'unreachable');
      const run = await runQuiet(setup);
      expect(run.code).toBe(0);
      expect(run.localRuns).toEqual([{ macOnly: true }]);
    }, LIMIT);
  });
});

describe.concurrent('run-tests-quiet with this Mac switched off', () => {
  /** Short waits, so giving up takes seconds rather than 20 minutes. */
  const WAITS = { AIO_REMOTE_WAIT_LIMIT_MS: '1500', AIO_REMOTE_RETRY_SLEEP_MS: '100' };
  /** Long enough for a second round of tries after both machines have had a snapshot, even on a stalled computer. */
  const PATIENT = { AIO_REMOTE_WAIT_LIMIT_MS: '120000', AIO_REMOTE_RETRY_SLEEP_MS: '100' };
  const NOT_RUN = 69;

  function switchOff(setup: Setup, more: Record<string, unknown>[] = []): void {
    const first = JSON.parse(readFileSync(join(setup.dir, 'config.json'), 'utf8')) as Record<string, unknown>;
    writeFileSync(join(setup.dir, 'config.json'), JSON.stringify({ ...first, useThisMac: false, moreMachines: more }));
  }

  /** A second machine with its own fake far side. */
  function secondMachine(setup: Setup, scenario: string, entry: Record<string, unknown> = {}) {
    const fake = join(setup.base, 'fake-2');
    mkdirSync(join(fake, 'home'), { recursive: true });
    writeFileSync(join(fake, 'scenario'), scenario);
    const ssh = join(fake, 'ssh');
    writeFileSync(ssh, `#!/bin/bash\nFAKE_DIR=${JSON.stringify(fake)} exec ${JSON.stringify(join(setup.fake, 'ssh'))} "$@"\n`);
    chmodSync(ssh, 0o755);
    return { host: 'far-2', label: 'the test Mac', ssh, ...entry };
  }

  const ranHere = (run: { localRuns: { macOnly: boolean }[] }) => run.localRuns.filter(local => !local.macOnly);

  it('sends a short list of specs away in a small slot, as data', async () => {
    const setup = setUp();
    switchOff(setup);
    const run = await runQuiet(setup, { args: ['src/a.spec.ts'], env: WAITS });
    expect(run.code).toBe(0);
    // As `vitest run src/a.spec.ts` would here: a spec the config leaves out fails rather than passing with no tests.
    expect(JSON.parse(readFileSync(join(setup.fake, 'argv-list'), 'utf8'))).toEqual(['src/a.spec.ts']);
    expect(existsSync(join(setup.fake, 'related-list'))).toBe(false);
    expect(run.runArgs).toContain('AIO_SMALL_RUN=1 AIO_SMALL_SLOT_COUNT=4 ');
    expect(run.sshCalls.join('\n')).not.toContain('src/a.spec.ts');
    expect(ranHere(run)).toEqual([]);
  }, LIMIT);

  it('sends other arguments away as data, with paths made relative', async () => {
    const setup = setUp();
    switchOff(setup);
    const run = await runQuiet(setup, { args: [join(setup.project, 'src/main'), '-t', 'a $(name)'], env: WAITS });
    expect(run.code).toBe(0);
    expect(JSON.parse(readFileSync(join(setup.fake, 'argv-list'), 'utf8'))).toEqual(['src/main', '-t', 'a $(name)']);
    expect(run.sshCalls.join('\n')).not.toContain('a $(name)');
    expect(run.runLog[0]).toMatchObject({ kind: 'targeted', ranOn: 'far' });
    expect(ranHere(run)).toEqual([]);
  }, LIMIT);

  it('keeps trying while both machines are busy, and runs on the first to free a slot', async () => {
    const setup = setUp();
    switchOff(setup, [secondMachine(setup, 'no-slot-once')]);
    const run = await runQuiet(setup, { scenario: 'no-slot', env: PATIENT });
    expect(run.code).toBe(0);
    expect(run.stdout).toMatch(/Ran on the test Mac in (?:\d+m )?\d+s\./);
    expect(run.sshCalls.filter(call => call.includes(' run ')).every(call => call.includes('AIO_SLOT_WAIT=0 '))).toBe(true);
    expect(ranHere(run)).toEqual([]);
  }, LIMIT);

  it('waits on the PC when the test Mac cannot be reached', async () => {
    const setup = setUp();
    switchOff(setup, [secondMachine(setup, 'unreachable')]);
    const run = await runQuiet(setup, { scenario: 'no-slot-once', env: PATIENT });
    expect(run.code).toBe(0);
    expect(run.stdout).toMatch(/Ran on the PC in (?:\d+m )?\d+s\./);
  }, LIMIT);

  it.each([
    ['unreachable', 'could not be reached'],
    ['missing-report', 'sent back no usable report'],
  ])('is not run, and never runs here, when both machines stay %s', async (scenario, problem) => {
    const setup = setUp();
    switchOff(setup, [secondMachine(setup, scenario)]);
    const run = await runQuiet(setup, { scenario, env: WAITS });
    expect(run.code).toBe(NOT_RUN);
    expect(run.stdout).toContain('Not run: no test machine could take it in 2 seconds (the PC ');
    expect(run.stdout).toContain(problem);
    expect(run.stdout).toContain('and this Mac is switched off.');
    expect(run.stdout).not.toContain('Running on the Mac');
    expect(ranHere(run)).toEqual([]);
    expect(run.runLog).toEqual([expect.objectContaining({ ranOn: 'none', exitCode: NOT_RUN, notRunBecause: expect.stringContaining(problem) })]);
  }, LIMIT);

  it('is not run when the only machine is paused', async () => {
    const setup = setUp();
    switchOff(setup);
    const config = JSON.parse(readFileSync(join(setup.dir, 'config.json'), 'utf8')) as Record<string, unknown>;
    writeFileSync(join(setup.dir, 'config.json'), JSON.stringify({ ...config, paused: true }));
    const run = await runQuiet(setup, { env: WAITS });
    expect(run.code).toBe(NOT_RUN);
    expect(run.stdout).toContain('Not run: the PC is paused, and this Mac is switched off.');
    expect(run.sshCalls).toEqual([]);
    expect(run.localRuns).toEqual([]);
  }, LIMIT);

  it('fails, saying why, rather than waiting or running here, when the work cannot be sent', async () => {
    const setup = setUp();
    switchOff(setup);
    const nested = join(setup.project, 'nested');
    mkdirSync(nested);
    git(nested, 'init', '-q');
    writeFileSync(join(nested, 'work.txt'), 'x');
    git(nested, 'add', '-A');
    git(nested, 'commit', '-qm', 'nested');
    const run = await runQuiet(setup, { env: { ...WAITS, AIO_REMOTE_WAIT_LIMIT_MS: '600000' } });
    expect(run.code).toBe(1);
    expect(run.stdout).toContain('Could not use a test machine: the snapshot was refused: nested/ is a separate git repository');
    expect(run.stdout).not.toContain('Not run');
    expect(run.sshCalls).toEqual([]);
    expect(ranHere(run)).toEqual([]);
    expect(run.runLog).toEqual([expect.objectContaining({ ranOn: 'none', exitCode: 1, notRunBecause: expect.stringContaining('snapshot was refused') })]);
  }, LIMIT);

  it('still fails on a real failure far away, and never as not run', async () => {
    const setup = setUp();
    switchOff(setup);
    const run = await runQuiet(setup, { scenario: 'tests-fail', env: WAITS });
    expect(run.code).toBe(1);
    expect(run.stdout).toContain('✗ FAILED');
  }, LIMIT);

  it('fails on a spec that does not load, which reports no tests, rather than trying again until not run', async () => {
    const setup = setUp();
    switchOff(setup);
    const run = await runQuiet(setup, { scenario: 'no-tests-fail', args: ['src/a.spec.ts'], env: WAITS });
    expect(run.code).toBe(1);
    expect(run.stdout).not.toContain('Not run');
    expect(run.sshCalls.filter(call => call.includes(' run '))).toHaveLength(1);
    expect(ranHere(run)).toEqual([]);
  }, LIMIT);

  it.runIf(process.platform === 'darwin')('runs a Mac-only spec here however it is named, ./ included', async () => {
    const setup = setUp();
    switchOff(setup);
    const run = await runQuiet(setup, { args: ['./src/main/sandbox/signal-fence.spec.ts'], env: WAITS });
    expect(run.code).toBe(0);
    expect(run.localRuns).toEqual([{ macOnly: true }]);
  }, LIMIT);

  it.each([['no-such-name.spec.ts'], ['src/missing.spec.ts']])(
    'sends a name that is not a file (%s) as Vitest\'s own filter, which fails as here when it matches nothing', async (name) => {
      const setup = setUp();
      switchOff(setup);
      const run = await runQuiet(setup, { scenario: 'no-tests-fail', args: [name], env: WAITS });
      expect(JSON.parse(readFileSync(join(setup.fake, 'argv-list'), 'utf8'))).toEqual([name]);
      expect(existsSync(join(setup.fake, 'related-list'))).toBe(false);
      expect(run.code).toBe(1);
      expect(run.stdout).not.toContain('Not run');
      expect(ranHere(run)).toEqual([]);
    }, LIMIT);

  it.runIf(process.platform === 'darwin')('runs a Mac-only spec here when only part of its name is given, as Vitest matches', async () => {
    const setup = setUp();
    switchOff(setup);
    const run = await runQuiet(setup, { args: ['Signal-Fence'], env: WAITS });
    expect(run.code).toBe(0);
    expect(run.localRuns).toEqual([{ macOnly: true }]);
  }, LIMIT);
});

describe.concurrent('sending a snapshot', () => {
  const farRepo = (setup: Setup): string => join(setup.fake, 'home/remote-checks/repo.git');

  it('sends the whole history first, then only the difference, leaving the source untouched', async () => {
    const setup = setUp();
    const head = git(setup.project, 'rev-parse', 'HEAD');
    expect((await runQuiet(setup)).code).toBe(0);
    expect(git(farRepo(setup), 'for-each-ref', '--format=%(refname)', 'refs/bases/')).toBe(`refs/bases/${head}`);
    const objectsAfterFirst = git(farRepo(setup), 'count-objects', '-v');

    writeFileSync(join(setup.project, 'new.txt'), 'uncommitted\n');
    const refs = git(setup.project, 'for-each-ref');
    const status = git(setup.project, 'status', '--short');
    const second = await runQuiet(setup);
    expect(second.code).toBe(0);

    expect(git(farRepo(setup), 'count-objects', '-v')).not.toBe(objectsAfterFirst);
    const sent = second.runArgs.trim().split(' ').at(-3)!;
    expect(git(farRepo(setup), 'cat-file', 'blob', `${sent}:new.txt`)).toBe('uncommitted');
    expect(git(setup.project, 'for-each-ref')).toBe(refs);
    expect(git(setup.project, 'status', '--short')).toBe(status);
  }, LIMIT);

  it('copes with a base the Mac does not have', async () => {
    const setup = setUp();
    expect((await runQuiet(setup)).code).toBe(0);
    const other = join(setup.base, 'other');
    mkdirSync(other);
    git(other, 'init', '-q', '-b', 'main');
    git(other, 'commit', '-q', '--allow-empty', '-m', 'unrelated');
    const stranger = git(other, 'rev-parse', 'HEAD');
    git(other, 'push', '-q', farRepo(setup), `HEAD:refs/bases/${stranger}`);

    const run = await runQuiet(setup);

    expect(run.code).toBe(0);
    expect(run.stdout).toContain('Ran on the PC');
  }, LIMIT);

  // Both ways a full run ends up on this computer must build first: some specs start the program from dist/main.
  it.each([
    ['with no test machine', false, 'pass', []],
    ['when the test machine cannot be reached', true, 'unreachable', []],
    // The 2 and the name belong to their options, so these name no file and run the whole suite.
    ['given an option with a separate value', false, 'pass', ['--maxWorkers', '2']],
    ['given a test name', false, 'pass', ['-t', 'some name']],
  ])('compiles dist/main before a full run here %s, and not before a named file', async (_name, withConfig, scenario, args) => {
    const setup = setUp('project', withConfig);
    const dist = join(setup.project, 'dist');
    rmSync(dist, { recursive: true });
    writeFileSync(join(setup.project, 'scripts/compile-main.js'), `const fs = require('node:fs');
      fs.appendFileSync(process.env.FAKE_DIR + '/builds', fs.existsSync(process.env.FAKE_DIR + '/local-runs') ? 'after the tests' : 'before the tests');
      fs.mkdirSync('dist/main', { recursive: true });`);
    const builds = (): string => (existsSync(join(setup.fake, 'builds')) ? readFileSync(join(setup.fake, 'builds'), 'utf8') : '');

    const named = await runQuiet(setup, { args: ['src/a.spec.ts', ...args] });
    expect(named.localRuns).toHaveLength(1);
    expect(builds()).toBe('');
    rmSync(join(setup.fake, 'local-runs'));

    const run = await runQuiet(setup, { scenario, args });
    expect(run.code).toBe(0);
    expect(run.stdout).toContain('dist/main is missing, so it is compiled first');
    expect(builds()).toBe('before the tests');
    expect(run.localRuns).toHaveLength(1);

    // An empty name, from a script whose list came out empty, matches every file.
    rmSync(join(setup.fake, 'builds'));
    rmSync(dist, { recursive: true });
    await runQuiet(setup, { args: [...args, ''] });
    expect(builds()).not.toBe('');
  }, LIMIT);

  it('works inside a queue session, with the whole push guard in its environment', async () => {
    const setup = setUp('.worktrees/queue/one');
    const guard = await buildQueuePushGuardEnv(setup.project);
    expect(guard['AIO_QUEUE_SESSION']).toBe('1');

    const run = await runQuiet(setup, { env: guard });

    expect(run.code).toBe(0);
    expect(run.stdout).toContain('Ran on the PC');
  }, LIMIT);
});
