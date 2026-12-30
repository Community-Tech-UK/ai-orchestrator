import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readCheckLog, saveCheckLog } from './plan-queue-check-log';
import { recordMergeCheckOwed } from './plan-queue-check-timeouts';
import { NOT_RUN_RETRY_MS } from './plan-queue-gate-receipts';
import type { PlanQueueItemEvent } from './plan-queue-history-store';
import type { GroupRunResult, runInProcessGroup } from './plan-queue-process';
import { MAX_SPEC_RERUNS, rerunRequestedSpecs, SPEC_RERUN_EVENTS } from './plan-queue-spec-rerun';
import type { PlanQueueItem, PlanQueueRun } from './plan-queue.types';

/** Called after each git read the code makes, so a test can move the checkout on between two of them. */
let afterGit: (args: string[]) => void;
vi.mock('../workspace/git/git-exec', async importOriginal => {
  const real = await importOriginal<typeof import('../workspace/git/git-exec')>();
  return { ...real, gitExec: async (...call: Parameters<typeof real.gitExec>) => {
    const output = await real.gitExec(...call);
    afterGit(call[0]);
    return output;
  } };
});

const PC = 'the Windows PC';
const HOST = 'windows-pc';
/** The end of what the runner prints, for Harness's checks, after a run on a test computer. */
const ran = (passed: boolean, host = HOST, label = PC) =>
  `Ran on ${label} in 4s.\nAIO_TEST_MACHINE=${JSON.stringify({ host, label, passed })}\n`;
let repo: string;
let events: PlanQueueItemEvent[];
let admitted: boolean;
const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' });

const host = {
  history: {
    recordEvent: (event: Omit<PlanQueueItemEvent, 'at'>) => { events.unshift({ ...event, at: events.length } as PlanQueueItemEvent); },
    listEvents: () => events,
  },
  getItem: () => item(),
  save: vi.fn(),
  checksAdmitted: () => admitted,
} as unknown as Parameters<typeof rerunRequestedSpecs>[0];

const item = (specs: string[] | undefined = ['src/a.spec.ts']): PlanQueueItem => ({
  id: 'item-1', runId: 'run-1', state: 'verifying', round: 0, checkpointCommit: null, worktreePath: repo,
  workerReport: specs ? { rerunSpecs: specs } : {},
}) as unknown as PlanQueueItem;
const run = (): PlanQueueRun => ({ id: 'run-1', workspaceCwd: repo }) as PlanQueueRun;

const passed: GroupRunResult = { exitCode: 0, output: `✓ 3 tests passed\n${ran(true)}` };
const failed: GroupRunResult = { exitCode: 1, output: `  ✗ src/a.spec.ts › group > case 1\n✗ 1 of 3 tests failed\n${ran(false)}` };
const executing = (result: GroupRunResult) => vi.fn<typeof runInProcessGroup>(async () => result);
const rerun = (execute: typeof runInProcessGroup, specs?: string[], signal = new AbortController().signal) =>
  rerunRequestedSpecs(host, item(specs), run(), signal, execute);
const failedCheck = async (tail: string) => {
  await saveCheckLog(repo, 'item-1', 'npm run test:quiet', `✗ 1 of 3 tests failed\n${tail}`);
  recordMergeCheckOwed(host, item());
};
const commit = () => {
  git('add', '.');
  git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--no-verify', '-m', 'work');
};
const reasons = () => events.map(event => event.reason).filter(reason => reason?.startsWith('spec-rerun'));

beforeEach(async () => {
  repo = mkdtempSync(join(tmpdir(), 'aio-spec-rerun-'));
  events = [];
  admitted = true;
  afterGit = () => undefined;
  git('init', '-q');
  writeFileSync(join(repo, 'package.json'), JSON.stringify({ scripts: { 'test:quiet': 'node scripts/run-tests-quiet.js' } }));
  mkdirSync(join(repo, 'src'));
  writeFileSync(join(repo, 'src/a.spec.ts'), '');
  commit();
  await failedCheck(ran(false));
});
afterEach(() => { rmSync(repo, { recursive: true, force: true }); });

describe('re-running spec files where the check after merging failed', () => {
  it('runs exactly the named files on that computer, once for the same work', async () => {
    const execute = executing(passed);

    expect(await rerun(execute)).toEqual({ kind: 'none' });
    expect(await rerun(execute)).toEqual({ kind: 'none' });

    expect(execute).toHaveBeenCalledTimes(1);
    const [command, args, options] = execute.mock.calls[0]!;
    expect(command).toBe('node');
    expect(args).toEqual([expect.stringContaining('run-tests-quiet.js'), 'src/a.spec.ts']);
    expect(options.cwd).toBe(repo);
    // The computer by its host, and the saved commit's tree: the runner sends nothing else.
    expect(options.env).toMatchObject({ AIO_TEST_ON_MACHINE: HOST, AIO_TEST_ALL_FAILURES: '1',
      AIO_QUEUE_CHECK_TREE: git('rev-parse', 'HEAD^{tree}').trim() });
    expect(reasons()).toEqual([SPEC_RERUN_EVENTS.passed]);
  });

  // The runner refuses files that do not make the tree it is given, so a checkout that moved on is never credited.
  it.each([
    ['as soon as the commit is read', 'rev-parse HEAD'],
    ['after the names are checked', 'ls-tree -r'],
  ])('checks, sends and records one commit when the checkout moves on %s', async (_when, read) => {
    const commitBefore = git('rev-parse', 'HEAD').trim();
    const treeBefore = git('rev-parse', 'HEAD^{tree}').trim();
    afterGit = args => {
      if (args.slice(0, 2).join(' ') !== read) return;
      afterGit = () => undefined;
      // src/a.spec.ts alone would be refused, were the names checked against this later commit.
      mkdirSync(join(repo, 'packages/x/src'), { recursive: true });
      writeFileSync(join(repo, 'packages/x/src/a.spec.ts'), '');
      commit();
    };
    const execute = executing(passed);

    expect(await rerun(execute)).toEqual({ kind: 'none' });

    expect(git('rev-parse', 'HEAD').trim()).not.toBe(commitBefore);
    expect(execute.mock.calls[0]![2].env['AIO_QUEUE_CHECK_TREE']).toBe(treeBefore);
    expect(events[0]).toMatchObject({ reason: SPEC_RERUN_EVENTS.passed, detailHead: expect.stringMatching(`^${commitBefore}:`) });
  });

  it('sends a confirmed failure back with every failing test, saving it after the check\'s own output', async () => {
    await failedCheck(`  ✗ src/other.spec.ts › group > from the check\n${ran(false)}`);

    const result = await rerun(executing(failed));

    expect(result).toMatchObject({ kind: 'fix', prompt: expect.stringContaining('src/a.spec.ts › group > case 1') });
    expect(result).toMatchObject({ prompt: expect.stringContaining('src/other.spec.ts › group > from the check') });
    expect(reasons()).toEqual([SPEC_RERUN_EVENTS.failed]);
    await rerun(executing(failed));
    const saved = (await readCheckLog(repo, 'item-1'))!.text;
    expect(saved).toContain('src/other.spec.ts › group > from the check');
    // Only the latest re-run is kept after it.
    expect(saved.match(/Command: npm run test:quiet -- src\/a\.spec\.ts/g)).toHaveLength(1);
  });

  describe('when the files that need a Mac ran on another computer', () => {
    const MAC = { host: 'test-mac', label: 'the test Mac', files: ['src/mac.spec.ts'] };
    const both = (needsMac: object = MAC) => `Ran on ${PC} in 4s.\nAIO_TEST_MACHINE=${JSON.stringify({ host: HOST, label: PC, passed: false, needsMac })}\n`;
    const onItsOwn = (macPasses: boolean) => vi.fn<typeof runInProcessGroup>(async (_command, _args, options) =>
      options.env['AIO_TEST_ON_MACHINE'] === HOST ? passed
        : { exitCode: macPasses ? 0 : 1, output: `  ✗ src/mac.spec.ts › mac case\n${ran(macPasses, MAC.host, MAC.label)}` });
    const sent = (execute: ReturnType<typeof onItsOwn>) =>
      execute.mock.calls.map(([, args, options]) => [options.env['AIO_TEST_ON_MACHINE'], ...args!.slice(1)]);
    beforeEach(async () => {
      writeFileSync(join(repo, 'src/mac.spec.ts'), '');
      commit();
      await failedCheck(both());
    });

    it('runs each file on the computer that ran it, and passes only when both do', async () => {
      const execute = onItsOwn(true);

      expect(await rerun(execute, ['src/mac.spec.ts', 'src/a.spec.ts'])).toEqual({ kind: 'none' });

      expect(sent(execute)).toEqual([[HOST, 'src/a.spec.ts'], ['test-mac', 'src/mac.spec.ts']]);
      expect(reasons()).toEqual([SPEC_RERUN_EVENTS.passed]);
    });

    it('goes back to the right computers after a re-run named only one of them', async () => {
      expect(await rerun(onItsOwn(false), ['src/mac.spec.ts'])).toMatchObject({ kind: 'fix', detail: expect.stringContaining('the test Mac') });
      const execute = onItsOwn(false);

      const result = await rerun(execute, ['src/a.spec.ts', 'src/mac.spec.ts']);

      expect(sent(execute)).toEqual([[HOST, 'src/a.spec.ts'], ['test-mac', 'src/mac.spec.ts']]);
      expect(result).toMatchObject({ kind: 'fix', prompt: expect.stringContaining('src/mac.spec.ts › mac case') });
      expect(reasons()).toEqual([SPEC_RERUN_EVENTS.failed, SPEC_RERUN_EVENTS.failed]);
    });

    it('says which files have not run when the first computer\'s fail', async () => {
      const result = await rerun(executing(failed), ['src/a.spec.ts', 'src/mac.spec.ts']);

      expect(result).toMatchObject({ prompt: expect.stringContaining('Not run yet, because this failed first: src/mac.spec.ts on the test Mac.') });
    });

    it.each([
      ['the Mac', 'src/mac.spec.ts', 'packages/x/src/mac.spec.ts', PC],
      [PC, 'src/a.spec.ts', 'packages/x/src/a.spec.ts', MAC.label],
    ])('sends back a name that would make %s run a file that ran on the other computer, named or not', async (_where, name, longer, other) => {
      mkdirSync(join(repo, 'packages/x/src'), { recursive: true });
      writeFileSync(join(repo, longer), '');
      commit();
      await failedCheck(both({ ...MAC, files: ['src/mac.spec.ts', 'packages/x/src/a.spec.ts'] }));
      const execute = onItsOwn(true);

      for (const specs of [[name, longer], [longer, name], [name]]) {
        expect(await rerun(execute, specs)).toMatchObject({ kind: 'fix', prompt: expect.stringContaining(`that file belongs to ${other}. Leave out ${name};`) });
      }
      expect(execute).not.toHaveBeenCalled();
      // The longer name matches only itself.
      expect(await rerun(execute, [longer])).toEqual({ kind: 'none' });
    });

    it('sends back a file that ran on the Mac Harness runs on, running nothing', async () => {
      await failedCheck(both({ ...MAC, host: null, label: 'the Mac Harness runs on' }));
      const execute = onItsOwn(true);

      expect(await rerun(execute, ['src/a.spec.ts', 'src/mac.spec.ts'])).toMatchObject({ kind: 'fix', prompt: expect.stringContaining('Leave them out') });
      expect(execute).not.toHaveBeenCalled();
    });
  });

  it.each([
    ['nothing asked for', async () => [] as string[]],
    ['no saved failure', async () => { rmSync(join(repo, '.git', 'aio-plan-queue'), { recursive: true }); return ['src/a.spec.ts']; }],
    ['a failure on this Mac', async () => { await failedCheck('Ran on the Mac in 9s.\n'); return ['src/a.spec.ts']; }],
    ['tests that passed before something else failed', async () => { await failedCheck(ran(true)); return ['src/a.spec.ts']; }],
    ['another test runner', async () => { writeFileSync(join(repo, 'package.json'), '{}'); return ['src/a.spec.ts']; }],
  ])('runs nothing with %s', async (_why, arrange) => {
    const specs = await arrange();
    const execute = executing(passed);

    expect(await rerun(execute, specs)).toEqual({ kind: 'none' });
    expect(execute).not.toHaveBeenCalled();
  });

  it('refuses anything that is not a spec file in the saved work, as written', async () => {
    symlinkSync('a.spec.ts', join(repo, 'src/link.spec.ts'));
    mkdirSync(join(repo, 'src/folder.spec.ts'));
    writeFileSync(join(repo, 'src/folder.spec.ts/inside.txt'), '');
    commit();
    writeFileSync(join(repo, 'src/unsaved.spec.ts'), '');
    const execute = executing(passed);

    for (const spec of ['src/gone.spec.ts', 'src/folder.spec.ts', 'src/link.spec.ts', 'src/unsaved.spec.ts', 'SRC/a.spec.ts']) {
      events = [];
      recordMergeCheckOwed(host, item());
      expect(await rerun(execute, ['src/a.spec.ts', spec])).toMatchObject({ kind: 'fix', prompt: expect.stringContaining(spec) });
    }
    expect(execute).not.toHaveBeenCalled();
  });

  it('runs a name only when every file Vitest would take for it was named', async () => {
    mkdirSync(join(repo, 'packages/x/src'), { recursive: true });
    writeFileSync(join(repo, 'packages/x/src/a.spec.ts'), '');
    writeFileSync(join(repo, 'src/A.spec.tsx'), '');
    commit();
    const execute = executing(passed);

    const refused = await rerun(execute);

    expect(refused).toMatchObject({ kind: 'fix', prompt: expect.stringMatching(/packages\/x\/src\/a\.spec\.ts.*src\/A\.spec\.tsx/) });
    expect(execute).not.toHaveBeenCalled();
    const all = ['src/a.spec.ts', 'packages/x/src/a.spec.ts', 'src/A.spec.tsx'];
    expect(await rerun(execute, all)).toEqual({ kind: 'none' });
    expect(execute.mock.calls[0]![1]!.slice(1)).toEqual(all);
  });

  it.each([
    ['another computer answered', { exitCode: 0, output: ran(true, 'test-mac', PC) }],
    ['nothing says where it ran', { exitCode: 1, output: 'boom' }],
    ['no computer could take it', { exitCode: 69, output: 'Not run: the PC is paused\n' }],
    ['it ran out of time', { exitCode: 1, output: ran(false), timedOut: true }],
  ])('waits, never counting a result, when %s; after three tries goes on to the ordinary checks', async (_why, result) => {
    for (let attempt = 0; attempt < MAX_SPEC_RERUNS; attempt++) {
      expect(await rerun(executing(result))).toMatchObject({ kind: 'wait', retryMs: NOT_RUN_RETRY_MS });
    }
    const execute = executing(passed);

    expect(await rerun(execute)).toEqual({ kind: 'none' });
    expect(await rerun(execute)).toEqual({ kind: 'none' });
    expect(execute).not.toHaveBeenCalled();
    expect(reasons().filter(reason => reason === SPEC_RERUN_EVENTS.skipped)).toHaveLength(1);
  });

  it('stops asking after three failures, until a new check after merging fails', async () => {
    for (let attempt = 0; attempt < MAX_SPEC_RERUNS; attempt++) expect((await rerun(executing(failed))).kind).toBe('fix');
    const execute = executing(failed);

    expect(await rerun(execute)).toEqual({ kind: 'none' });
    expect(execute).not.toHaveBeenCalled();

    recordMergeCheckOwed(host, item());
    expect((await rerun(execute)).kind).toBe('fix');
  });

  it('waits without running while checks are held', async () => {
    admitted = false;
    const execute = executing(passed);

    expect(await rerun(execute)).toMatchObject({ kind: 'wait' });
    expect(execute).not.toHaveBeenCalled();
  });

  it('records nothing for a run that Pause or Cancel stopped', async () => {
    const controller = new AbortController();
    const execute = vi.fn<typeof runInProcessGroup>(async () => { controller.abort(); controller.signal.throwIfAborted(); return passed; });

    expect(await rerun(execute, undefined, controller.signal)).toEqual({ kind: 'wait', detail: 'Checks were stopped.' });
    expect(reasons()).toEqual([]);
  });
});
