import { execFileSync, spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * remote-run.sh for real: real systemd scopes and `flock` on Linux, a real process group and Perl
 * lock on a Mac, and real detached processes on both. They run on any machine that can run the
 * script: Linux with a user systemd, or macOS. The repository under test carries stubs for npm,
 * tsc and Vitest. (The file name predates the Mac.)
 */
/**
 * A far run of this file sets these for itself (a named file takes a small slot); the scripts these tests start must
 * pick their own slots, so they must not inherit them.
 */
const SLOT_ENV = ['AIO_SMALL_RUN', 'AIO_SMALL_SLOT_COUNT', 'AIO_SLOT_COUNT', 'AIO_SLOT_WAIT'];
const inheritedSlotEnv = new Map<string, string | undefined>();
beforeAll(() => {
  for (const key of SLOT_ENV) {
    inheritedSlotEnv.set(key, process.env[key]);
    delete process.env[key];
  }
});
afterAll(() => {
  for (const [key, value] of inheritedSlotEnv) if (value !== undefined) process.env[key] = value;
});

function canRunHere(): boolean {
  if (process.platform === 'darwin') return true;
  if (process.platform !== 'linux') return false;
  const env = { ...process.env, XDG_RUNTIME_DIR: `/run/user/${process.getuid?.()}` };
  return spawnSync('systemctl', ['--user', 'is-system-running'], { env, encoding: 'utf8' }).stdout?.trim() === 'running';
}

const FAKE_INSTALL = `#!/usr/bin/env bash
mkdir -p node_modules/typescript/bin node_modules/vitest
: > node_modules/typescript/bin/tsc
cp stub-vitest.mjs node_modules/vitest/vitest.mjs
`;

const FAKE_VITEST = `
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
const [behaviour, pidFile] = readFileSync('behaviour', 'utf8').trim().split(' ');
const output = process.argv.find(arg => arg.startsWith('--outputFile.json=')).split('=')[1];
const detached = spawn('sleep', ['300'], { detached: true, stdio: 'ignore' });
detached.unref();
writeFileSync(pidFile, process.pid + ' ' + detached.pid);
writeFileSync(pidFile + '.args', JSON.stringify(process.argv.slice(2)));
console.log('stub vitest running');
console.error("  otp: 7654321, status: 401");
console.log('test worker override:', process.env.AIO_TEST_MAX_FORKS ?? 'unset');
console.log('test worker minimum:', process.env.AIO_TEST_MIN_FORKS ?? 'unset');
if (behaviour === 'hang') setInterval(() => {}, 1000);
else {
  writeFileSync(output, JSON.stringify({ numTotalTests: 1, testResults: [{ name: process.cwd() + '/a.spec.ts' }] }));
  process.exit(behaviour === 'fail' ? 1 : 0);
}
`;

/** Stands in for scripts/run-related-tests.mjs: reports what it was asked to relate to. */
const FAKE_RELATED = `
import { readFileSync, writeFileSync } from 'node:fs';
const files = JSON.parse(readFileSync(0, 'utf8'));
console.log('stub related running');
console.error("  otp: 7654321, status: 401");
console.log('related reporter:', process.argv[3]);
console.log('test worker override:', process.env.AIO_TEST_MAX_FORKS ?? 'unset');
console.log('test worker minimum:', process.env.AIO_TEST_MIN_FORKS ?? 'unset');
writeFileSync(process.argv[2], JSON.stringify({ numTotalTests: files.length, testResults: files.map(name => ({ name })) }));
process.exit(files.some(file => file.includes('fails')) ? 3 : 0);
`;

// Tests run side by side, each on its own machine folder, so nothing is tidied until the whole file is done: tidying
// after each test would close the connections of runs still going in other tests.
const temps: string[] = [];
const children: ChildProcessWithoutNullStreams[] = [];
afterAll(() => {
  for (const child of children.splice(0)) child.stdin.end();
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
}, 240_000);

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd, encoding: 'utf8' }).trim();

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    // A Mac has no /proc. Its orphans are reaped by launchd at once, so a live pid is a live process.
    if (process.platform === 'darwin') return true;
    return !readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1]?.startsWith('Z');
  } catch {
    return false;
  }
};

/**
 * Holds a slot's lock the way another run would: `flock` on Linux, Perl on a Mac, where remote-run.sh uses it. It outlasts
 * any test, and is one process on both, so killing it lets go of the lock and leaves nothing running.
 */
const holdLock = (lock: string) => (process.platform === 'darwin'
  ? spawn('perl', ['-MFcntl=:flock', '-e', 'open(my $f, ">>", $ARGV[0]) or die; flock($f, LOCK_EX) or die; sleep 300', lock], { stdio: 'ignore' })
  : spawn('flock', ['-F', lock, 'sleep', '300'], { stdio: 'ignore' }));
const isHeld = (lock: string): boolean => (process.platform === 'darwin'
  ? spawnSync('perl', ['-MFcntl=:flock', '-e', 'open(my $f, ">>", $ARGV[0]) or die; exit(flock($f, LOCK_EX | LOCK_NB) ? 0 : 1)', lock]).status !== 0
  : spawnSync('flock', ['-n', lock, 'true']).status !== 0);

async function waitFor(check: () => boolean, ms = 120_000): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (check()) return true;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  return check();
}

/** A machine folder holding the script, and a repository whose snapshot it has received. */
function setUp(slotWaitSeconds = 180) {
  const root = mkdtempSync(join(homedir(), '.remote-run-spec-'));
  temps.push(root);
  const base = join(root, 'machine');
  const project = join(root, 'project');
  mkdirSync(join(base, `node/${process.version}/bin`), { recursive: true });
  mkdirSync(join(project, 'scripts'), { recursive: true });
  symlinkSync(process.execPath, join(base, `node/${process.version}/bin/node`));
  const script = join(base, 'remote-run.sh');
  writeFileSync(script, readFileSync(join(__dirname, 'remote-run.sh'), 'utf8')
    .replace('SLOT_WAIT_SECONDS=180', `SLOT_WAIT_SECONDS=${slotWaitSeconds}`));
  chmodSync(script, 0o755);

  writeFileSync(join(project, '.nvmrc'), `${process.version}\n`);
  writeFileSync(join(project, '.gitignore'), 'node_modules\n_scratch\n');
  writeFileSync(join(project, 'package.json'), '{"name":"stub","version":"1.0.0"}\n');
  writeFileSync(join(project, 'package-lock.json'), '{}\n');
  writeFileSync(join(project, 'scripts/ci-npm-ci.sh'), FAKE_INSTALL);
  writeFileSync(join(project, 'scripts/sync-dist.js'), '');
  writeFileSync(join(project, 'stub-vitest.mjs'), FAKE_VITEST);
  writeFileSync(join(project, 'scripts/run-related-tests.mjs'), FAKE_RELATED);

  const pidFile = join(root, 'pids');
  const snapshot = (behaviour: string): string => {
    writeFileSync(join(project, 'behaviour'), `${behaviour} ${pidFile}\n`);
    git(project, 'init', '-q', '-b', 'main');
    git(project, 'add', '-A');
    git(project, 'commit', '-qm', behaviour, '--allow-empty');
    const commit = git(project, 'rev-parse', 'HEAD');
    const pack = execFileSync('git', ['pack-objects', '--revs', '--stdout', '--quiet'], {
      cwd: project, input: `${commit}\n`, maxBuffer: 64 * 1024 * 1024,
    });
    execFileSync('bash', [script, 'receive', commit, 'none'], { input: pack });
    return commit;
  };
  const pids = (): number[] => (existsSync(pidFile) ? readFileSync(pidFile, 'utf8').split(' ').map(Number) : []);
  return { base, pidFile, pids, project, script, snapshot };
}

function startRun(script: string, name: string, commit: string, env: NodeJS.ProcessEnv = {}) {
  // Unique, like a real run's: suites overlapping on one machine share a systemd user manager.
  const id = `${name}-${process.pid}`;
  // The slot tests lock three slots, so pin the script's own default rather than inherit the test machine's count
  // (the Windows PC sends AIO_SLOT_COUNT=8, which left slots 4 to 8 free and a run that should wait got one).
  // Worker sizing is the script's to set, for the same reason: a suite that is itself being run whole by remote-run.sh
  // has AIO_TEST_MIN_FORKS=3 here, and the small runs it starts (including related runs that must leave it unset) must
  // see only what the script itself sets.
  const { AIO_TEST_MIN_FORKS: _min, AIO_TEST_MAX_FORKS: _max, ...inherited } = process.env;
  const child = spawn('bash', [script, 'run', id, commit, '0', '0'], { stdio: 'pipe', env: { ...inherited, AIO_SLOT_COUNT: '3', ...env } });
  children.push(child);
  let output = '';
  child.stdout.on('data', (chunk) => { output += String(chunk); });
  const finished = new Promise<void>(resolve => child.on('close', () => resolve()));
  const result = (): Record<string, unknown> | null => {
    const line = output.split('\n').find(text => text.startsWith('AIO_REMOTE_RESULT '));
    return line ? JSON.parse(line.slice('AIO_REMOTE_RESULT '.length)) : null;
  };
  return { child, finished, id, result, output: () => output };
}

// Only there to catch a hang: these tests start many processes, and a simulator starting on the test Mac can hold them up for a minute or more.
const LIMIT = 240_000;

/** Stands in for `npm` in a project run. `behaviour` in the project says how it acts. */
const FAKE_NPM = `#!/usr/bin/env bash
case "$*" in
  *' ci'*)
    echo "$*" >> "$FAKE_LOG"
    [ "$(cat "$FAKE_BEHAVIOUR")" != install-fails ] || { echo 'npm says no'; exit 1; }
    ;;
  *test:quiet*)
    { echo "umask $(umask)"; echo "off=$AIO_REMOTE_CHECKS"; echo "$*"; } >> "$FAKE_LOG"
    mkdir -p _scratch
    case "$(cat "$FAKE_BEHAVIOUR")" in
      no-log) ;;
      fails) printf '%s\\n' 'not ok 1 - a real detail' '# tests 7' > _scratch/test-run.log; echo 'short summary'; exit 2 ;;
      *) echo '# tests 7' > _scratch/test-run.log; echo 'short summary' ;;
    esac
    ;;
esac
`;

/** The real work-finding recipe against a stub repository, with `npm` and `npx` faked. */
function setUpProject() {
  const machine = setUp();
  const desk = join(machine.project, 'apps/desk');
  const bin = join(machine.base, 'fake-bin');
  mkdirSync(join(desk, 'test/unit'), { recursive: true });
  mkdirSync(join(machine.project, 'apps/radar'), { recursive: true });
  mkdirSync(join(desk, 'work-finder'));
  mkdirSync(bin);
  writeFileSync(join(desk, '.nvmrc'), process.version.split('.')[0]!.slice(1));
  writeFileSync(join(desk, 'package.json'), '{}\n');
  writeFileSync(join(desk, 'package-lock.json'), '{}\n');
  writeFileSync(join(machine.project, 'apps/radar/package-lock.json'), '{}\n');
  for (const name of ['a.test.ts', 'panelLayoutCss.test.ts', 'b.test.mjs']) writeFileSync(join(desk, 'test/unit', name), '');
  writeFileSync(join(desk, 'work-finder/c.test.mjs'), '');
  for (const tool of ['npm', 'npx']) {
    writeFileSync(join(bin, tool), FAKE_NPM);
    chmodSync(join(bin, tool), 0o755);
  }
  const behaviourFile = join(machine.base, 'npm-behaviour');
  const logFile = join(machine.base, 'npm-log');
  writeFileSync(behaviourFile, 'pass');
  writeFileSync(logFile, '');
  const env = {
    ...process.env, AIO_PROJECT: 'work-finding', AIO_SUITE: 'desk', FAKE_BEHAVIOUR: behaviourFile, FAKE_LOG: logFile,
    PATH: `${bin}:${process.env['PATH']}`,
  };

  git(machine.project, 'init', '-q', '-b', 'main');
  git(machine.project, 'add', '-A');
  git(machine.project, 'commit', '-qm', 'project');
  const commit = git(machine.project, 'rev-parse', 'HEAD');
  const pack = execFileSync('git', ['pack-objects', '--revs', '--stdout', '--quiet'], {
    cwd: machine.project, input: `${commit}\n`, maxBuffer: 64 * 1024 * 1024,
  });
  execFileSync('bash', [machine.script, 'receive', commit, 'none'], { input: pack, env });

  const runProject = async (name: string, behaviour = 'pass', argv?: string[]) => {
    writeFileSync(behaviourFile, behaviour);
    const id = `${name}-${process.pid}`;
    if (argv) execFileSync('bash', [machine.script, 'argv', id], { input: JSON.stringify(argv), env });
    const child = spawn('bash', [machine.script, 'run', id, commit, '0', '0'], { stdio: 'pipe', env });
    children.push(child);
    let output = '';
    child.stdout.on('data', (chunk) => { output += String(chunk); });
    await new Promise<void>(resolve => child.on('close', () => resolve()));
    const line = output.split('\n').find(text => text.startsWith('AIO_REMOTE_RESULT '));
    return { id, output, result: line ? JSON.parse(line.slice('AIO_REMOTE_RESULT '.length)) as Record<string, unknown> : null };
  };
  const calls = (): string => readFileSync(logFile, 'utf8');
  return { ...machine, commit, runProject, calls };
}

describe.runIf(canRunHere()).concurrent('remote-run.sh running another project', () => {
  it('keeps to its own store and checkout, and leaves the default ones alone', async () => {
    const machine = setUpProject();
    const run = await machine.runProject('own-store');
    expect(run.result).toMatchObject({ status: 'ok', exit: 0, tests: 7 });
    expect(String(run.result?.['root'])).toContain('/projects/work-finding/slots/1/repo');
    expect(existsSync(join(machine.base, 'projects/work-finding/repo.git'))).toBe(true);
    expect(existsSync(join(machine.base, 'repo.git'))).toBe(false);
    expect(existsSync(join(machine.base, 'slots/1/repo'))).toBe(false);
  }, LIMIT);

  it('accepts a Node version given only as a major', async () => {
    const run = await setUpProject().runProject('major-node');
    expect(run.result).toMatchObject({ status: 'ok', node: process.version });
  }, LIMIT);

  it('leaves the file that stays on the Mac out, stops the project sending itself here, and sets the umask', async () => {
    const machine = setUpProject();
    await machine.runProject('recipe');
    const calls = machine.calls();
    expect(calls).toContain('umask 0022');
    expect(calls).toContain('off=off');
    expect(calls).toContain('test/unit/a.test.ts');
    expect(calls).toContain('work-finder/c.test.mjs');
    expect(calls).not.toContain('panelLayoutCss');
  }, LIMIT);

  it('passes the files the Mac named to the runner as data, in place of its own list', async () => {
    const machine = setUpProject();
    const run = await machine.runProject('named', 'pass', ['test/unit/a.test.ts', '-t', 'x $(touch pwned)']);
    expect(run.result).toMatchObject({ status: 'ok', exit: 0 });
    expect(machine.calls()).toContain('test:quiet -- --test-concurrency=8 test/unit/a.test.ts -t x $(touch pwned)');
    expect(machine.calls()).not.toContain('b.test.mjs');
  }, LIMIT);

  it('gives a run of options only its own list, still without the file that stays on the Mac', async () => {
    const machine = setUpProject();
    const run = await machine.runProject('options-only', 'pass', ['--test-name-pattern', 'x']);
    expect(run.result).toMatchObject({ status: 'ok', exit: 0 });
    expect(machine.calls()).toContain('test:quiet -- --test-concurrency=8 --test-name-pattern x test/unit/a.test.ts');
    expect(machine.calls()).toContain('work-finder/c.test.mjs');
    expect(machine.calls()).not.toContain('panelLayoutCss');
  }, LIMIT);

  it('turns a folder or a pattern into the test files in it, without the file that stays on the Mac', async () => {
    const machine = setUpProject();
    await machine.runProject('folder', 'pass', ['test/unit']);
    await machine.runProject('pattern', 'pass', ['test/unit/*.test.ts']);
    expect(machine.calls()).toContain('test:quiet -- --test-concurrency=8 test/unit/a.test.ts test/unit/b.test.mjs');
    expect(machine.calls()).toContain('test:quiet -- --test-concurrency=8 test/unit/a.test.ts');
    expect(machine.calls()).not.toContain('panelLayoutCss');
  }, LIMIT);

  it('installs once, not on every run', async () => {
    const machine = setUpProject();
    await machine.runProject('install-one');
    await machine.runProject('install-two');
    expect(machine.calls().split('\n').filter(line => line.includes('apps/desk ci'))).toHaveLength(1);
  }, LIMIT);

  it('names a failed install, with its output, and tries it again next time', async () => {
    const machine = setUpProject();
    const failed = await machine.runProject('no-install', 'install-fails');
    expect(failed.result).toMatchObject({ status: 'setup-failed', reason: 'the install failed' });
    expect(failed.output).toContain('npm says no');
    const next = await machine.runProject('after-no-install');
    expect(next.result).toMatchObject({ status: 'ok', exit: 0 });
  }, LIMIT);

  it('passes on the runner\'s exit code and follows it with the full log', async () => {
    const run = await setUpProject().runProject('failing', 'fails');
    expect(run.result).toMatchObject({ status: 'ok', exit: 2, tests: 7 });
    const [shown, log] = run.output.split('[remote checks] full log follows');
    expect(shown).toContain('short summary');
    expect(log).toContain('not ok 1 - a real detail');
  }, LIMIT);

  it('reports no tests when the runner wrote no log, whatever an earlier run left', async () => {
    const machine = setUpProject();
    expect((await machine.runProject('leaves-a-log')).result).toMatchObject({ tests: 7 });
    expect((await machine.runProject('writes-none', 'no-log')).result).toMatchObject({ status: 'ok', exit: 0, tests: 0 });
  }, LIMIT);

  it('tidies its run folder and frees its slot', async () => {
    const machine = setUpProject();
    const first = await machine.runProject('tidy');
    expect(existsSync(join(machine.base, 'runs', first.id))).toBe(false);
    expect((await machine.runProject('tidy-next')).output).toContain('slot 1');
  }, LIMIT);
});

/** Stands in for `npm` in Undistilled: its runner names each run's log and report by time. */
const FAKE_UNDISTILLED_NPM = `#!/usr/bin/env bash
case "$1" in
  ci) echo "$*" >> "$FAKE_LOG" ;;
  run)
    echo "off=$AIO_REMOTE_CHECKS" >> "$FAKE_LOG"
    mkdir -p _scratch
    stamp="$(date +%s)$RANDOM"
    echo 'the whole run log' > "_scratch/vitest-$stamp-1.log"
    printf '{"numTotalTests":%s}' "$(cat "$FAKE_TESTS")" > "_scratch/vitest-$stamp-1.json"
    # Its own tests start the runner again, leaving newer files beside this run's.
    sleep 1
    echo 'a nested run' > "_scratch/vitest-$stamp-2.log"
    printf '{"numTotalTests":1}' > "_scratch/vitest-$stamp-2.json"
    [ "$(cat "$FAKE_BEHAVIOUR")" = fails ] && { echo "Runner exit: 1. Full log: $PWD/_scratch/vitest-$stamp-1.log" >&2; exit 1; }
    echo "9 tests passed. Full log: $PWD/_scratch/vitest-$stamp-1.log"
    ;;
esac
`;

describe.runIf(process.platform === 'darwin').concurrent('remote-run.sh running Undistilled on a Mac', () => {
  function setUpUndistilled() {
    const machine = setUp();
    const bin = join(machine.base, 'fake-bin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'npm'), FAKE_UNDISTILLED_NPM);
    chmodSync(join(bin, 'npm'), 0o755);
    const files = { behaviour: join(machine.base, 'behaviour'), tests: join(machine.base, 'tests'), log: join(machine.base, 'npm-log') };
    writeFileSync(files.behaviour, 'pass');
    writeFileSync(files.tests, '9');
    writeFileSync(files.log, '');
    const env = {
      ...process.env, AIO_PROJECT: 'undistilled', AIO_SUITE: 'all', FAKE_BEHAVIOUR: files.behaviour, FAKE_TESTS: files.tests,
      FAKE_LOG: files.log, PATH: `${bin}:${process.env['PATH']}`,
    };
    git(machine.project, 'init', '-q', '-b', 'main');
    git(machine.project, 'add', '-A');
    git(machine.project, 'commit', '-qm', 'project');
    const commit = git(machine.project, 'rev-parse', 'HEAD');
    const pack = execFileSync('git', ['pack-objects', '--revs', '--stdout', '--quiet'], {
      cwd: machine.project, input: `${commit}\n`, maxBuffer: 64 * 1024 * 1024,
    });
    execFileSync('bash', [machine.script, 'receive', commit, 'none'], { input: pack, env });
    const runOnce = async (name: string) => {
      const id = `${name}-${process.pid}`;
      const child = spawn('bash', [machine.script, 'run', id, commit, '0', '0'], { stdio: 'pipe', env });
      children.push(child);
      let output = '';
      child.stdout.on('data', (chunk) => { output += String(chunk); });
      await new Promise<void>(resolve => child.on('close', () => resolve()));
      const line = output.split('\n').find(text => text.startsWith('AIO_REMOTE_RESULT '));
      return { output, result: line ? JSON.parse(line.slice('AIO_REMOTE_RESULT '.length)) as Record<string, unknown> : null };
    };
    return { files, runOnce, calls: () => readFileSync(files.log, 'utf8') };
  }

  it('installs, runs its own runner with remote checks off, and counts the tests from its report', async () => {
    const machine = setUpUndistilled();
    const run = await machine.runOnce('undistilled-pass');
    expect(run.result).toMatchObject({ status: 'ok', exit: 0, tests: 9 });
    expect(machine.calls()).toContain('ci --no-audit --no-fund');
    expect(machine.calls()).toContain('off=off');
  }, LIMIT);

  it('counts this run\'s report rather than a nested run\'s, and passes on a failure with this run\'s whole log', async () => {
    const machine = setUpUndistilled();
    await machine.runOnce('undistilled-first');
    writeFileSync(machine.files.behaviour, 'fails');
    writeFileSync(machine.files.tests, '4');
    const run = await machine.runOnce('undistilled-second');
    expect(run.result).toMatchObject({ status: 'ok', exit: 1, tests: 4 });
    const [, log] = run.output.split('[remote checks] full log follows');
    expect(log).toContain('the whole run log');
    expect(log).not.toContain('a nested run');
  }, LIMIT);
});

/** Lantern HQ's own scripts, as far as the recipe can tell, and what each prints. */
const FAKE_LANTERN_NPM = `#!/usr/bin/env bash
echo "$*" >> "$FAKE_LOG"
case "$*" in
  'run install:all') [ "$(cat "$FAKE_BEHAVIOUR")" = no-install ] && { echo 'the install broke'; exit 1; } ;;
  'run check')
    echo "off=$AIO_REMOTE_CHECKS" >> "$FAKE_LOG"
    [ "$(cat "$FAKE_BEHAVIOUR")" = no-types ] && { echo 'src/a.ts(1,1): error TS2322'; seq 1 500 | sed 's/^/more /'; exit 2; }
    echo 'All 120 tests passed in 8s'
    printf '\\033[2m      Tests \\033[22m \\033[1m\\033[32m30 passed\\033[39m\\033[22m (30)\\n'
    echo ' Test Files  3 passed (3)'
    echo '      Tests  1 failed | 4 passed (5)'
    php hosting/tests/demo-request.test.php || exit
    echo '  24 passed (1.2m)'
    ;;
esac
exit 0
`;

describe.runIf(process.platform === 'darwin').concurrent('remote-run.sh running Lantern HQ on a Mac', () => {
  function setUpLantern(behaviour: string) {
    const machine = setUp();
    const bin = join(machine.base, 'fake-bin');
    mkdirSync(bin);
    for (const [name, text] of [['npm', FAKE_LANTERN_NPM], ['npx', '#!/usr/bin/env bash\necho "npx $* in ${PWD##*/}" >> "$FAKE_LOG"\n'],
      ['php', '#!/usr/bin/env bash\necho "php $*" >> "$FAKE_LOG"\n[ "$(cat "$FAKE_BEHAVIOUR")" != php-fails ] || { echo "FAIL: a PHP check"; exit 1; }\n']]) {
      writeFileSync(join(bin, name!), text!);
      chmodSync(join(bin, name!), 0o755);
    }
    const files = { behaviour: join(machine.base, 'behaviour'), log: join(machine.base, 'npm-log') };
    writeFileSync(files.behaviour, behaviour);
    writeFileSync(files.log, '');
    // The recipe asks for Node 24 itself, since the project has no Node file.
    rmSync(join(machine.project, '.nvmrc'));
    for (const folder of ['server', 'web', 'website']) {
      mkdirSync(join(machine.project, folder));
      for (const file of ['package.json', 'package-lock.json']) writeFileSync(join(machine.project, folder, file), '{}\n');
    }
    const env = { ...process.env, AIO_PROJECT: 'lantern-hq', AIO_SUITE: 'check', FAKE_BEHAVIOUR: files.behaviour, FAKE_LOG: files.log,
      PATH: `${bin}:${process.env['PATH']}` };
    git(machine.project, 'init', '-q', '-b', 'main');
    git(machine.project, 'add', '-A');
    git(machine.project, 'commit', '-qm', 'project');
    const commit = git(machine.project, 'rev-parse', 'HEAD');
    const pack = execFileSync('git', ['pack-objects', '--revs', '--stdout', '--quiet'], {
      cwd: machine.project, input: `${commit}\n`, maxBuffer: 64 * 1024 * 1024,
    });
    execFileSync('bash', [machine.script, 'receive', commit, 'none'], { input: pack, env });
    const runOnce = async () => {
      const child = spawn('bash', [machine.script, 'run', `lantern-${behaviour}-${process.pid}`, commit, '0', '0'], { stdio: 'pipe', env });
      children.push(child);
      let output = '';
      child.stdout.on('data', (chunk) => { output += String(chunk); });
      await new Promise<void>(resolve => child.on('close', () => resolve()));
      const line = output.split('\n').find(text => text.startsWith('AIO_REMOTE_RESULT '));
      return { output, result: line ? JSON.parse(line.slice('AIO_REMOTE_RESULT '.length)) as Record<string, unknown> : null };
    };
    return { runOnce, calls: () => readFileSync(files.log, 'utf8').split('\n').filter(Boolean) };
  }

  it('installs everything and the test browsers, runs the project\'s own check, and adds up every suite\'s tests', async () => {
    const machine = setUpLantern('pass');
    const run = await machine.runOnce();
    // 120 on the server, 30 and 4 in the unit tests, 24 in the browser. "3 passed" counts files, not tests.
    expect(run.result).toMatchObject({ status: 'ok', exit: 0, tests: 178 });
    expect(machine.calls()).toEqual(['run install:all', 'npx playwright install chromium chromium-headless-shell in web',
      'npx playwright install chromium chromium-headless-shell in website', 'run check', 'off=off', 'php hosting/tests/demo-request.test.php']);
    expect(run.output).toContain('178 tests passed');
  }, LIMIT);

  it('fails when the PHP test fails, as it runs there with the rest', async () => {
    const run = await setUpLantern('php-fails').runOnce();
    expect(run.result).toMatchObject({ status: 'ok', exit: 1 });
    expect(run.output).toContain('FAIL: a PHP check');
  }, LIMIT);

  it('passes on a failure that came before any tests, showing all of it', async () => {
    const run = await setUpLantern('no-types').runOnce();
    expect(run.result).toMatchObject({ status: 'ok', exit: 2, tests: 0 });
    expect(run.output.split('[remote checks] full log follows')[0]).toContain('error TS2322');
  }, LIMIT);

  it('says it could not set up when the install fails', async () => {
    const machine = setUpLantern('no-install');
    expect((await machine.runOnce()).result).toMatchObject({ status: 'setup-failed' });
    expect(machine.calls()).not.toContain('run check');
  }, LIMIT);
});

// Each test has its own machine folder, so they run side by side; only the one that times a wait runs alone.
describe.runIf(canRunHere())('remote-run.sh on a real machine', () => {
  it.each(['full', 'argv', 'related'] as const)('leaves worker sizing to the test runner for %s runs', async mode => {
    const machine = setUp();
    const commit = machine.snapshot('pass');
    for (const override of [undefined, '2']) {
      const name = `worker-sizing-${mode}-${override ?? 'adaptive'}`;
      const id = `${name}-${process.pid}`;
      if (mode !== 'full') {
        execFileSync('bash', [machine.script, mode, id], { input: JSON.stringify(['src/a.spec.ts']) });
      }
      const run = startRun(machine.script, name, commit, { AIO_TEST_MAX_FORKS: override });
      await run.finished;
      expect(run.result()).toMatchObject({ status: 'ok', exit: 0 });
      // An unset override enables load-aware sizing; an explicit remote setting must survive too.
      expect(run.output()).toContain(`test worker override: ${override ?? 'unset'}`);
      // Only the whole suite needs a minimum to finish in time; a few named files do not.
      expect(run.output()).toContain(`test worker minimum: ${mode === 'full' ? '3' : 'unset'}`);
    }
  }, LIMIT);

  it.concurrent('runs a snapshot and reports its fingerprint, then hands back the report', async () => {
    const machine = setUp();
    const commit = machine.snapshot('pass');
    const run = startRun(machine.script, 'pass-run', commit);
    run.child.stdin.write('');
    await run.finished;

    expect(run.output()).toContain('stub vitest running');
    expect(run.result()).toMatchObject({
      status: 'ok', exit: 0, tree: git(machine.project, 'rev-parse', 'HEAD^{tree}'), node: process.version,
    });
    const report = execFileSync('bash', [machine.script, 'fetch', run.id], { maxBuffer: 16 * 1024 * 1024 });
    expect(JSON.parse(gunzipSync(report).toString()).numTotalTests).toBe(1);
    expect(existsSync(join(machine.base, 'runs', run.id))).toBe(false);
  }, LIMIT);

  it.concurrent('passes on the suite\'s own exit code', async () => {
    const machine = setUp();
    const run = startRun(machine.script, 'fail-run', machine.snapshot('fail'));
    await run.finished;
    expect(run.result()).toMatchObject({ status: 'ok', exit: 1 });
  }, LIMIT);

  it.concurrent('leaves nothing behind when a run finishes normally, even a detached child', async () => {
    const machine = setUp();
    const run = startRun(machine.script, 'leftover-run', machine.snapshot('pass'));
    await run.finished;
    const [, detached] = machine.pids();
    expect(await waitFor(() => !isAlive(detached))).toBe(true);
  }, LIMIT);

  it.concurrent('kills everything the run started, detached children included, when the connection closes', async () => {
    const machine = setUp();
    const run = startRun(machine.script, 'dropped-run', machine.snapshot('hang'));
    expect(await waitFor(() => machine.pids().length === 2)).toBe(true);
    const [vitest, detached] = machine.pids();
    expect(isAlive(vitest) && isAlive(detached)).toBe(true);

    run.child.stdin.end();

    expect(await waitFor(() => !isAlive(vitest) && !isAlive(detached))).toBe(true);
    await run.finished;
    expect(run.result()).toMatchObject({ status: 'setup-failed' });
  }, LIMIT);

  // Linux's tail ends with the run by itself (--pid), so only a Mac can leave one behind.
  it.runIf(process.platform === 'darwin').concurrent('still tidies up when the connection it writes to has gone', async () => {
    const machine = setUp();
    // The system's own bash, as on the test Mac: Homebrew's newer one doesn't print the line that ended the script.
    const run = startRun(machine.script, 'cut-off-run', machine.snapshot('hang'), { PATH: `/usr/bin:/bin:${process.env['PATH']}` });
    expect(await waitFor(() => machine.pids().length === 2)).toBe(true);
    const dir = join(machine.base, 'runs', run.id);
    const logReaders = () => spawnSync('/usr/sbin/lsof', ['-t', join(dir, 'out.log')], { encoding: 'utf8' }).stdout.trim();
    expect(logReaders()).not.toBe('');

    run.child.stdout.destroy();
    run.child.stderr.destroy();
    run.child.stdin.end();
    await run.finished;

    expect(run.child.exitCode).toBe(0);
    expect(existsSync(join(dir, 'finished'))).toBe(true);
    expect(await waitFor(() => logReaders() === '')).toBe(true);
  }, LIMIT);

  it.concurrent('frees its slot when a run dies, so the next run gets it', async () => {
    const machine = setUp();
    const first = startRun(machine.script, 'dying-run', machine.snapshot('hang'));
    expect(await waitFor(() => machine.pids().length === 2)).toBe(true);
    process.kill(machine.pids()[0], 'SIGKILL');
    await first.finished;
    expect(first.result()).toMatchObject({ status: 'ok' });

    rmSync(machine.pidFile);
    const second = startRun(machine.script, 'next-run', machine.snapshot('pass'));
    await second.finished;

    expect(second.output()).toContain('slot 1');
    expect(second.result()).toMatchObject({ status: 'ok', exit: 0 });
  }, LIMIT);

  it.concurrent('reports no slot when all of them stay busy past the wait', async () => {
    const machine = setUp(2);
    const commit = machine.snapshot('pass');
    mkdirSync(join(machine.base, 'slots'), { recursive: true });
    const locks = [1, 2, 3].map(slot => join(machine.base, `slots/${slot}.lock`));
    const holders = locks.map(holdLock);
    expect(await waitFor(() => locks.every(isHeld))).toBe(true);

    const run = startRun(machine.script, 'busy-run', commit);
    await run.finished;
    for (const holder of holders) holder.kill('SIGKILL');

    expect(run.result()).toMatchObject({ status: 'no-slot' });
  }, LIMIT);

  // Not concurrent: it times the run, which other runs starting beside it would slow.
  it('reports no slot at once when asked not to wait, and waits as usual for any other value', async () => {
    const machine = setUp(4);
    const commit = machine.snapshot('pass');
    mkdirSync(join(machine.base, 'slots'), { recursive: true });
    const locks = [1, 2, 3].map(slot => join(machine.base, `slots/${slot}.lock`));
    const holders = locks.map(holdLock);
    expect(await waitFor(() => locks.every(isHeld))).toBe(true);

    const timed = async (name: string, wait: string) => {
      const started = performance.now();
      const run = startRun(machine.script, name, commit, { AIO_SLOT_WAIT: wait });
      await run.finished;
      return { result: run.result(), tookMs: Math.round(performance.now() - started) };
    };
    const now = await timed('no-wait', '0');
    // A leading zero once broke the script's arithmetic; the run must still answer.
    const usual = await timed('usual-wait', '08');
    for (const holder of holders) holder.kill('SIGKILL');

    expect(now.result).toMatchObject({ status: 'no-slot' });
    expect(now.tookMs).toBeLessThan(3000);
    expect(usual.result).toMatchObject({ status: 'no-slot' });
    expect(usual.tookMs).toBeGreaterThanOrEqual(4000);
  }, LIMIT);

  it.concurrent('uses only as many slots as the Mac asks for', async () => {
    const machine = setUp(2);
    const commit = machine.snapshot('pass');
    mkdirSync(join(machine.base, 'slots'), { recursive: true });
    const lock = join(machine.base, 'slots/1.lock');
    const holder = holdLock(lock);
    expect(await waitFor(() => isHeld(lock))).toBe(true);

    const child = spawn('bash', [machine.script, 'run', `one-slot-${process.pid}`, commit, '0', '0'], {
      stdio: 'pipe', env: { ...process.env, AIO_SLOT_COUNT: '1' },
    });
    children.push(child);
    let output = '';
    child.stdout.on('data', (chunk) => { output += String(chunk); });
    await new Promise<void>(resolve => child.on('close', () => resolve()));
    holder.kill('SIGKILL');
    expect(output).toContain('"status":"no-slot"');
  }, LIMIT);

  it.concurrent('runs only the related tests when given a list, keeping awkward names as data', async () => {
    const machine = setUp();
    const commit = machine.snapshot('pass');
    const files = ['src/a $(touch pwned);b.ts', "src/it's.ts"];
    const id = `related-run-${process.pid}`;
    execFileSync('bash', [machine.script, 'related', id], { input: JSON.stringify(files) });
    const child = spawn('bash', [machine.script, 'run', id, commit, '0', '0'], { stdio: 'pipe' });
    children.push(child);
    let output = '';
    child.stdout.on('data', (chunk) => { output += String(chunk); });
    await new Promise<void>(resolve => child.on('close', () => resolve()));

    expect(output).toContain('stub related running');
    expect(output).not.toContain('stub vitest running');
    expect(output).toContain('"status":"ok"');
    const report = execFileSync('bash', [machine.script, 'fetch', id], { maxBuffer: 16 * 1024 * 1024 });
    expect(JSON.parse(gunzipSync(report).toString()).testResults.map((suite: { name: string }) => suite.name)).toEqual(files);
    expect(existsSync(join(machine.base, 'slots/1/repo/pwned'))).toBe(false);
  }, LIMIT);

  it.concurrent('runs Vitest with the arguments it was given as a list, keeping awkward ones as data', async () => {
    const machine = setUp();
    const commit = machine.snapshot('pass');
    const argv = ['src/a $(touch pwned);b.spec.ts', '-t', "it's here"];
    const id = `argv-run-${process.pid}`;
    execFileSync('bash', [machine.script, 'argv', id], { input: JSON.stringify(argv) });
    const run = startRun(machine.script, `argv-run`, commit);
    await run.finished;
    expect(run.result()).toMatchObject({ status: 'ok', exit: 0 });
    const given = JSON.parse(readFileSync(`${machine.pidFile}.args`, 'utf8')) as string[];
    expect(given.slice(0, 4)).toEqual(['run', ...argv]);
    expect(given).toContain('--reporter=json');
    expect(existsSync(join(machine.base, 'slots/1/repo/pwned'))).toBe(false);
  }, LIMIT);

  it.concurrent.each(['full', 'argv', 'related'] as const)('writes the report of a %s run with the reporter it was sent', async (mode) => {
    const machine = setUp();
    const commit = machine.snapshot('pass');
    const name = `reporter-${mode}`;
    const id = `${name}-${process.pid}`;
    if (mode !== 'full') execFileSync('bash', [machine.script, mode, id], { input: JSON.stringify(['src/a.spec.ts']) });
    execFileSync('bash', [machine.script, 'reporter', id], { input: 'export default class {}\n' });
    const run = startRun(machine.script, name, commit);
    await run.finished;

    const reporter = join(machine.base, 'runs', id, 'reporter.mjs');
    expect(run.result()).toMatchObject({ status: 'ok', exit: 0 });
    expect(readFileSync(reporter, 'utf8')).toBe('export default class {}\n');
    if (mode === 'related') expect(run.output()).toContain(`related reporter: ${realpathSync(reporter)}`);
    else {
      const given = JSON.parse(readFileSync(`${machine.pidFile}.args`, 'utf8')) as string[];
      expect(given.filter(arg => arg.startsWith('--reporter='))).toEqual(['--reporter=default', `--reporter=${realpathSync(reporter)}`]);
    }
  }, LIMIT);

  it.concurrent.each([['full', 0], ['argv', 1], ['related', 3]] as const)('keeps no credential from the output of a %s run whose output is saved, and its exit code %i', async (mode, exit) => {
    const machine = setUp();
    const commit = machine.snapshot(exit === 1 ? 'fail' : 'pass');
    const name = `redactor-${mode}`;
    const id = `${name}-${process.pid}`;
    if (mode !== 'full') execFileSync('bash', [machine.script, mode, id], { input: JSON.stringify(['src/fails.spec.ts']) });
    execFileSync('bash', [machine.script, 'redactor', id], { input: readFileSync(join(__dirname, 'redact-output.js')) });
    const run = startRun(machine.script, name, commit);
    await run.finished;

    expect(run.result()).toMatchObject({ status: 'ok', exit });
    for (const text of [run.output(), readFileSync(join(machine.base, 'runs', id, 'out.log'), 'utf8')]) {
      expect(text).toContain('otp: [hidden], status: 401');
      expect(text).not.toContain('7654321');
    }
  }, LIMIT);

  it.concurrent('puts a small run in its own slots, leaving the full-run slots alone', async () => {
    const machine = setUp(2);
    const commit = machine.snapshot('pass');
    mkdirSync(join(machine.base, 'slots'), { recursive: true });
    const lock = join(machine.base, 'slots/small-1.lock');
    const holder = holdLock(lock);
    expect(await waitFor(() => isHeld(lock))).toBe(true);
    const small = startRun(machine.script, 'small-run', commit, { AIO_SMALL_RUN: '1' });
    await small.finished;
    expect(small.result()).toMatchObject({ status: 'ok' });
    expect(existsSync(join(machine.base, 'slots/small-2/repo'))).toBe(true);
    expect(existsSync(join(machine.base, 'slots/1/repo'))).toBe(false);
    const full = startRun(machine.script, 'small-none', commit, { AIO_SMALL_RUN: '1', AIO_SMALL_SLOT_COUNT: '1' });
    await full.finished;
    holder.kill('SIGKILL');
    expect(full.output()).toContain('"status":"no-slot"');
  }, LIMIT);

  it.concurrent('passes on the related run\'s own exit code', async () => {
    const machine = setUp();
    const commit = machine.snapshot('pass');
    const id = `related-fail-${process.pid}`;
    execFileSync('bash', [machine.script, 'related', id], { input: JSON.stringify(['fails.ts']) });
    const child = spawn('bash', [machine.script, 'run', id, commit, '0', '0'], { stdio: 'pipe' });
    children.push(child);
    let output = '';
    child.stdout.on('data', (chunk) => { output += String(chunk); });
    await new Promise<void>(resolve => child.on('close', () => resolve()));
    expect(output).toContain('"exit":3');
  }, LIMIT);

  it.concurrent('runs every listed check in the snapshot instead of the tests, and reports each one', async () => {
    const machine = setUp();
    writeFileSync(join(machine.project, 'package.json'), JSON.stringify({
      name: 'stub', version: '1.0.0', scripts: { lint: 'echo "lint failed at $PWD"; exit 3', typecheck: 'echo typecheck passed' },
    }));
    const commit = machine.snapshot('pass');
    const run = { id: `checks-${process.pid}` };
    execFileSync('bash', [machine.script, 'checks', run.id], { input: 'npm run lint\nnpm run typecheck\n' });
    const started = startRun(machine.script, 'checks', commit);
    expect(started.id).toBe(run.id);
    await started.finished;

    expect(started.output()).toContain('[remote checks] check 1: npm run lint');
    expect(started.output()).toContain('typecheck passed');
    expect(started.output()).not.toContain('stub vitest running');
    expect(started.output()).not.toContain('building dist');
    expect(started.result()).toMatchObject({ status: 'ok', exit: 3, tests: 2, root: expect.stringContaining('/slots/') });
    const report = JSON.parse(gunzipSync(execFileSync('bash', [machine.script, 'fetch', run.id])).toString()) as {
      command: string; exitCode: number; durationMs: number; output: string;
    }[];
    expect(report.map(check => [check.command, check.exitCode])).toEqual([['npm run lint', 3], ['npm run typecheck', 0]]);
    expect(report[0]!.output).toContain(`lint failed at ${started.result()!['root']}`);
    expect(report.every(check => Number.isInteger(check.durationMs) && check.durationMs >= 0)).toBe(true);
  }, LIMIT);

  it.concurrent('compiles dist again only when something the compile reads has changed', async () => {
    const machine = setUp();
    // A tsc that makes the folder the check looks for, instead of the empty file the default install leaves.
    writeFileSync(join(machine.project, 'scripts/ci-npm-ci.sh'), `${FAKE_INSTALL}cat > node_modules/typescript/bin/tsc <<'JS'
require('fs').mkdirSync('dist/main', { recursive: true });
JS
`);
    mkdirSync(join(machine.project, 'src/main'), { recursive: true });
    writeFileSync(join(machine.project, 'src/main/a.ts'), 'export const a = 1;\n');
    const runOn = async (name: string) => {
      const commit = machine.snapshot('pass');
      const run = startRun(machine.script, name, commit);
      await run.finished;
      expect(run.result()).toMatchObject({ status: 'ok' });
      return run.output();
    };

    expect(await runOn('dist-first')).toContain('[remote checks] building dist');

    // A spec file and a document are not compiled, so the dist already there is still the right one.
    writeFileSync(join(machine.project, 'src/main/a.spec.ts'), 'it("x", () => {});\n');
    mkdirSync(join(machine.project, 'docs'));
    writeFileSync(join(machine.project, 'docs/note.md'), 'note\n');
    const reused = await runOn('dist-spec-only');
    expect(reused).toContain('[remote checks] dist is current');
    expect(reused).not.toContain('building dist');

    // Source the compile reads makes a new build.
    writeFileSync(join(machine.project, 'src/main/a.ts'), 'export const a = 2;\n');
    expect(await runOn('dist-source')).toContain('[remote checks] building dist');
    // ... and a dist someone removed is not trusted.
    rmSync(join(machine.base, 'slots/1/repo/dist'), { recursive: true });
    expect(await runOn('dist-removed')).toContain('[remote checks] building dist');
  }, LIMIT);

  it.concurrent('sends a run to the slot whose dist was built from the same files', async () => {
    const machine = setUp();
    writeFileSync(join(machine.project, 'scripts/ci-npm-ci.sh'), `${FAKE_INSTALL}cat > node_modules/typescript/bin/tsc <<'JS'
require('fs').mkdirSync('dist/main', { recursive: true });
JS
`);
    mkdirSync(join(machine.project, 'src/main'), { recursive: true });
    const runOn = async (name: string) => {
      const run = startRun(machine.script, name, machine.snapshot('pass'));
      await run.finished;
      expect(run.result()).toMatchObject({ status: 'ok' });
      return run.output();
    };
    const lock = join(machine.base, 'slots/1.lock');

    writeFileSync(join(machine.project, 'src/main/a.ts'), 'export const a = 1;\n');
    expect(await runOn('affinity-a')).toContain('slot 1 on');
    // Slot 1 is busy while a run with different source arrives, so that one builds in slot 2.
    const holder = holdLock(lock);
    expect(await waitFor(() => isHeld(lock))).toBe(true);
    writeFileSync(join(machine.project, 'src/main/a.ts'), 'export const a = 2;\n');
    const second = await runOn('affinity-b');
    expect(second).toContain('slot 2 on');
    expect(second).toContain('building dist');
    holder.kill('SIGKILL');
    expect(await waitFor(() => !isHeld(lock))).toBe(true);

    // Both slots are free and slot 1 comes first, but only slot 2 holds a dist for these files, so it takes the run.
    writeFileSync(join(machine.project, 'src/main/a.spec.ts'), 'it("x", () => {});\n');
    const third = await runOn('affinity-b-again');
    expect(third).toContain('slot 2 on');
    expect(third).toContain('dist is current');
    expect(third).not.toContain('building dist');
    // A run of the checks deletes the dist of the slot it takes, so it must not go looking for the one built from its files.
    const checked = machine.snapshot('pass');
    execFileSync('bash', [machine.script, 'checks', `affinity-checks-${process.pid}`], { input: 'npm run lint\n' });
    const checks = startRun(machine.script, 'affinity-checks', checked);
    await checks.finished;
    expect(checks.output()).toContain('slot 1 on');
    // A run with files neither slot built from takes the first free slot, as before.
    writeFileSync(join(machine.project, 'src/main/a.ts'), 'export const a = 3;\n');
    expect(await runOn('affinity-c')).toContain('slot 1 on');
  }, LIMIT);

  it.concurrent('makes a dist kept by the earlier runner findable once it is reused', async () => {
    const machine = setUp();
    writeFileSync(join(machine.project, 'scripts/ci-npm-ci.sh'), `${FAKE_INSTALL}cat > node_modules/typescript/bin/tsc <<'JS'
require('fs').mkdirSync('dist/main', { recursive: true });
JS
`);
    mkdirSync(join(machine.project, 'src/main'), { recursive: true });
    const runOn = async (name: string) => {
      const run = startRun(machine.script, name, machine.snapshot('pass'));
      await run.finished;
      expect(run.result()).toMatchObject({ status: 'ok' });
      return run.output();
    };
    const lock = join(machine.base, 'slots/1.lock');
    const treeStamp = join(machine.base, 'slots/2/dist-tree-stamp');

    writeFileSync(join(machine.project, 'src/main/a.ts'), 'export const a = 1;\n');
    expect(await runOn('legacy-a')).toContain('slot 1 on');
    // Slot 2 builds a dist for other files while slot 1 is busy, then loses its tree stamp, as a dist kept by the
    // runner from before tree stamps has only the full one.
    const holder = holdLock(lock);
    expect(await waitFor(() => isHeld(lock))).toBe(true);
    writeFileSync(join(machine.project, 'src/main/a.ts'), 'export const a = 2;\n');
    expect(await runOn('legacy-b')).toContain('slot 2 on');
    rmSync(treeStamp);
    // Reusing that dist (slot 1 still busy) puts the tree stamp back.
    const reused = await runOn('legacy-b-reuse');
    expect(reused).toContain('slot 2 on');
    expect(reused).toContain('dist is current');
    expect(existsSync(treeStamp)).toBe(true);
    holder.kill('SIGKILL');
    expect(await waitFor(() => !isHeld(lock))).toBe(true);

    // With both slots free, the next run from the same files now finds slot 2 instead of compiling in slot 1.
    const again = await runOn('legacy-b-again');
    expect(again).toContain('slot 2 on');
    expect(again).toContain('dist is current');
  }, LIMIT);

  it.concurrent('does not trust a slot whose dist the earlier runner has since rebuilt', async () => {
    const machine = setUp();
    writeFileSync(join(machine.project, 'scripts/ci-npm-ci.sh'), `${FAKE_INSTALL}cat > node_modules/typescript/bin/tsc <<'JS'
require('fs').mkdirSync('dist/main', { recursive: true });
JS
`);
    mkdirSync(join(machine.project, 'src/main'), { recursive: true });
    const runOn = async (name: string) => {
      const run = startRun(machine.script, name, machine.snapshot('pass'));
      await run.finished;
      expect(run.result()).toMatchObject({ status: 'ok' });
      return run.output();
    };
    const lock = join(machine.base, 'slots/1.lock');

    // Both slots build a dist from the same files (slot 1 is busy for the second run).
    writeFileSync(join(machine.project, 'src/main/a.ts'), 'export const a = 1;\n');
    expect(await runOn('older-a')).toContain('slot 1 on');
    const holder = holdLock(lock);
    expect(await waitFor(() => isHeld(lock))).toBe(true);
    expect(await runOn('older-a-slot-2')).toContain('slot 2 on');
    holder.kill('SIGKILL');
    expect(await waitFor(() => !isHeld(lock))).toBe(true);

    // The runner from before tree stamps, sent by an older checkout, compiles other files in slot 1: it rewrites only the
    // full stamp, so slot 1's tree stamp still names the first files.
    writeFileSync(join(machine.base, 'slots/1/dist-stamp'), 'stamp-of-other-files\n');
    const rebuilt = await runOn('older-a-after-rebuild');
    expect(rebuilt).toContain('slot 2 on');
    expect(rebuilt).toContain('dist is current');
    expect(rebuilt).not.toContain('building dist');
  }, LIMIT);

  it('lists every slot exactly once, even when a dist stamp changes while the order is built', () => {
    // `cat` is replaced so that the first two tree stamp reads do not match and every later one does, as when other runs
    // finish their builds while the order is built. Two separate passes over the slots (the earlier code) leave slots 1
    // and 2 out of both. The function is lifted out of the real script.
    const driver = `
      set -u
      BASE="$(mktemp -d)"
      SLOT_NAMES="1 2 3 4"
      eval "$(sed -n '/^order_slots_by_dist() {/,/^}/p' "$1")"
      cat() {
        case "$1" in *dist-stamp) echo full; return ;; esac
        local count
        count="$(command cat "$BASE/count" 2>/dev/null || echo 0)"
        echo $((count + 1)) > "$BASE/count"
        if [ "$count" -lt 2 ]; then echo other full; else echo want full; fi
      }
      order_slots_by_dist want
      rm -rf "$BASE"
    `;
    const out = execFileSync('bash', ['-c', driver, 'driver', join(__dirname, 'remote-run.sh')], { encoding: 'utf8' });
    const slots = out.trim().split(/\s+/);
    expect(slots).toEqual(['3', '4', '1', '2']);
  });

  it.concurrent('names a setup fault rather than reporting tests', async () => {
    const machine = setUp();
    writeFileSync(join(machine.project, 'scripts/ci-npm-ci.sh'), 'exit 1\n');
    const run = startRun(machine.script, 'broken-run', machine.snapshot('pass'));
    await run.finished;
    expect(run.result()).toMatchObject({ status: 'setup-failed', reason: 'npm ci failed' });
  }, LIMIT);
});
