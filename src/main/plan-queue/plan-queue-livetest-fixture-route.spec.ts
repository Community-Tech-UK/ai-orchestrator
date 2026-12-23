import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { gitExec } from '../workspace/git/git-exec';
import { PlanQueueGateRunner, onlyTimedOut, blockingGateReceipts, type GateInput } from './plan-queue-gate-receipts';
import { FIXTURE_GATE_COMMAND } from './plan-queue-livetest-fixture-route';
import { PlanQueueLiveTestFixtures, type LiveTestFixtureCoordinator } from './plan-queue-livetest-fixture';

/** The fixture the way a live test makes it, then a job folder and comparison copies of main cut from it as the queue cuts them. */
let dataPath: string;
let repo: string;
let routeFile: string;
let copies: number;

const coordinator: LiveTestFixtureCoordinator = {
  startRun: vi.fn(async () => ({ run: { id: 'run-1', status: 'running' as const, config: { maxRounds: 3 }, items: [] }, routingSetAside: [] as string[] })),
  getRunDto: () => null,
  control: async () => undefined,
};
const ID = '00000000-0000-4000-8000-000000000001';

async function makeFixture(routeCutOnce: boolean): Promise<void> {
  const fixtures = new PlanQueueLiveTestFixtures({ coordinator, dataPath: () => dataPath, newId: () => ID, now: () => 1 });
  await fixtures.start({ parentInstanceId: 'p', routing: { workers: [{ provider: 'codex' }], verifiers: [{ provider: 'claude' }] }, workload: 'failing-test', kind: 'plans', routeCutOnce });
  repo = join(dataPath, 'queue-fixtures', ID, 'repo');
  routeFile = join(dataPath, 'queue-fixtures', ID, 'route.json');
}

/** What `plan-queue-check-copies.ts` makes: a folder on a branch named `base-gate-checks-<id>`, at the base commit. */
async function withMainCopy<T>(baseSha: string, action: (cwd: string) => Promise<T>): Promise<T> {
  const cwd = join(repo, '.worktrees', `base-gate-checks-${(copies += 1)}`);
  await gitExec(['worktree', 'add', '--quiet', '-b', `base-gate-checks-${copies}`, cwd, baseSha], repo);
  try { return await action(cwd); } finally { await gitExec(['worktree', 'remove', '--force', cwd], repo); }
}

/** Runs the command the checklist names as the fixture's package script does, in the folder given. */
const execute = vi.fn(async (_command: string, cwd: string) => {
  const run = spawnSync('node', ['scripts/fixture-test-route.js'], { cwd, encoding: 'utf8' });
  return { exitCode: run.status ?? 1, output: `${run.stdout}${run.stderr}` };
});

async function jobCheck(): Promise<GateInput> {
  const cwd = join(repo, '.worktrees', 'queue', 'job');
  await gitExec(['worktree', 'add', '--quiet', '-b', 'queue/job', cwd, 'main'], repo);
  writeFileSync(join(cwd, 'fixture-output.txt'), 'queue fixture ok\n');
  await gitExec(['add', 'fixture-output.txt'], cwd);
  await gitExec(['-c', 'user.name=t', '-c', 'user.email=t@invalid', '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'job'], cwd);
  const baseSha = await gitExec(['rev-parse', 'main'], repo);
  return { cwd, head: await gitExec(['rev-parse', 'HEAD'], cwd), commands: [FIXTURE_GATE_COMMAND], baseSha, scope: repo,
    withBaseline: action => withMainCopy(baseSha, action) };
}

beforeEach(() => {
  dataPath = realpathSync(mkdtempSync('/tmp/aio-lt-fixture-route-'));
  copies = 0;
  execute.mockClear();
});
afterEach(() => rmSync(dataPath, { recursive: true, force: true }));

describe('the failing-test fixture\'s stand-in test route', () => {
  it('fails on a job folder and on main alike, naming the machine the way the real runner does', async () => {
    await makeFixture(false);
    const result = spawnSync('node', ['scripts/fixture-test-route.js'], { cwd: repo, encoding: 'utf8' });
    expect(result.status).toBe(1);
    expect(result.stdout).toContain(' FAIL  test/fixture.test.js > fixture > the known failure');
    expect(result.stdout).toContain('AssertionError: this test fails on main on purpose');
    expect(result.stdout).toMatch(/^Ran on the Windows PC in \d+\.\ds\.$/m);
  });

  it('is cut for the first comparison copy only, never for a job folder, and then heals', async () => {
    await makeFixture(true);
    const ranOn = (cwd: string): string => /^Ran on (.+?) in /m.exec(spawnSync('node', ['scripts/fixture-test-route.js'], { cwd, encoding: 'utf8' }).stdout)![1];
    const baseSha = await gitExec(['rev-parse', 'main'], repo);
    expect(ranOn(repo)).toBe('the Windows PC');
    expect(JSON.parse(readFileSync(routeFile, 'utf8')).cutBaselineOnce).toBe(true);
    expect(await withMainCopy(baseSha, async cwd => ranOn(cwd))).toBe('the Mac');
    expect(JSON.parse(readFileSync(routeFile, 'utf8')).cutBaselineOnce).toBe(false);
    expect(await withMainCopy(baseSha, async cwd => ranOn(cwd))).toBe('the Windows PC');
  });

  it('stops with an error rather than guessing a machine when the route control is gone', async () => {
    await makeFixture(false);
    rmSync(routeFile);
    const result = spawnSync('node', ['scripts/fixture-test-route.js'], { cwd: repo, encoding: 'utf8' });
    expect(result.status).not.toBe(0);
    expect(result.stdout).not.toMatch(/Ran on/);
  });
});

describe('a failing job check compared with main, through the stand-in route', () => {
  it('is also-failing-on-base on the same machine, and so does not block the job', async () => {
    await makeFixture(false);
    const [receipt] = await new PlanQueueGateRunner(execute, undefined, () => true).run(await jobCheck());
    expect(receipt).toMatchObject({ command: FIXTURE_GATE_COMMAND, classification: 'failed', ranOn: 'the Windows PC', baseline: 'also-failing-on-base', timedOut: false });
    expect(receipt.failingTests).toEqual(['test/fixture.test.js › fixture the known failure']);
    expect(blockingGateReceipts([receipt])).toEqual([]);
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it('is held, with "different machine" in its tail and no failure counted, when the route was cut for main; the retry then compares cleanly', async () => {
    await makeFixture(true);
    const runner = new PlanQueueGateRunner(execute, undefined, () => true);
    const input = await jobCheck();
    const [first] = await runner.run(input);
    expect(first).toMatchObject({ ranOn: 'the Windows PC', timedOut: true, baseline: 'new' });
    expect(first.tail).toContain('different machine');
    // It is the pump's `onlyTimedOut` that turns this into "wait and run again" with no round used, not a failed round.
    expect(onlyTimedOut([first])).toBe(true);
    const [retry] = await runner.run(input);
    expect(retry).toMatchObject({ ranOn: 'the Windows PC', timedOut: false, baseline: 'also-failing-on-base' });
  });
});
