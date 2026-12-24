import { existsSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { QueueProjectCheckParamsSchema, QueueProjectCheckResultSchema } from '../../main/remote-node/queue-job-rpc-schemas';
import type { QueueProcessRunner } from './queue-process';
import { JOB, PROJECT, commitAll, makeFixture, runGit, sendCommit, writeFile, type Fixture } from './queue-job-fixture.test-helpers';

let fx: Fixture | null = null;
afterEach(() => { fx?.dispose(); fx = null; });

async function setup(runner: QueueProcessRunner, install?: Fixture['install']): Promise<{ commit: string }> {
  fx = makeFixture({ runner, ...(install ? { install } : {}) });
  const commit = runGit(['rev-parse', 'HEAD'], fx.mac);
  await sendCommit(fx, { commit });
  return { commit };
}
const call = (scripts: string[]) => fx!.host.projectCheck({ project: PROJECT, jobId: JOB, scripts });
const scratch = (): string => join(fx!.root, 'queue-worktrees', 'queue', `projectcheck-${JOB}`);

describe('queue.projectCheck', () => {
  it('installs, runs each named step in the installed checkout, times a fresh folder\'s dependency setup and cleans up', async () => {
    const runner = vi.fn<QueueProcessRunner>().mockResolvedValue({ code: 0, timedOut: false, tail: 'all good' });
    await setup(runner);
    const result = await call(['typecheck', 'lint']);
    expect(QueueProjectCheckResultSchema.parse(result)).toMatchObject({ ok: true, problem: null });
    expect(result.steps.map(step => [step.name, step.ok])).toEqual([['install dependencies', true], ['npm run typecheck', true], ['npm run lint', true]]);
    expect(runner.mock.calls.map(call => [call[0], call[1], call[2].cwd])).toEqual([
      ['npm', ['run', 'typecheck'], join(fx!.root, 'queue-repos', `${PROJECT}-installed`)],
      ['npm', ['run', 'lint'], join(fx!.root, 'queue-repos', `${PROJECT}-installed`)],
    ]);
    expect(result.copyMs).toBeGreaterThanOrEqual(0);
    expect(existsSync(scratch())).toBe(false);
    expect(runGit(['worktree', 'list'], join(fx!.root, 'queue-repos', `${PROJECT}.git`))).not.toContain('projectcheck');
    expect(existsSync(join(fx!.root, 'queue-repos', `${PROJECT}-installed`, 'node_modules', 'dep', 'index.js'))).toBe(true);
  });

  it('says in plain words which step failed, keeps its output tail, and stops there', async () => {
    const runner = vi.fn<QueueProcessRunner>()
      .mockResolvedValueOnce({ code: 0, timedOut: false, tail: '' })
      .mockResolvedValueOnce({ code: 2, timedOut: false, tail: 'error TS2304: Cannot find name' });
    await setup(runner);
    const result = await call(['typecheck', 'lint', 'test']);
    expect(result.ok).toBe(false);
    expect(result.problem).toBe('The step "npm run lint" failed on this computer (exit code 2). Its last output is in the step\'s details.');
    expect(result.steps.at(-1)).toMatchObject({ name: 'npm run lint', ok: false, tail: 'error TS2304: Cannot find name' });
    expect(runner).toHaveBeenCalledTimes(2);
    expect(result.copyMs).toBeNull();
  });

  it('reports a step that ran out of time', async () => {
    await setup(vi.fn<QueueProcessRunner>().mockResolvedValue({ code: null, timedOut: true, tail: '' }));
    const result = await call(['test']);
    expect(result).toMatchObject({ ok: false, problem: expect.stringContaining('did not finish within') });
  });

  it('reports a failed install without running any step', async () => {
    const runner = vi.fn<QueueProcessRunner>();
    const install = vi.fn().mockRejectedValue(new Error('Installing the project\'s dependencies failed (npm ci exit 1): ENOSPC'));
    await setup(runner, install);
    const result = await call(['test']);
    expect(result).toMatchObject({ ok: false, problem: expect.stringContaining('Installing the project\'s dependencies on this computer failed') });
    expect(result.steps).toHaveLength(1);
    expect(runner).not.toHaveBeenCalled();
  });

  it('says so when this computer has not been sent the code', async () => {
    fx = makeFixture();
    const result = await call(['test']);
    expect(result).toMatchObject({ ok: false, problem: expect.stringContaining('has not been sent the project') });
  });

  it('replaces a scratch folder a crashed check left behind', async () => {
    await setup(vi.fn<QueueProcessRunner>().mockResolvedValue({ code: 0, timedOut: false, tail: '' }));
    expect((await call(['check'])).ok).toBe(true);
    runGit(['worktree', 'add', '--detach', scratch(), runGit(['rev-parse', 'HEAD'], fx!.mac)], join(fx!.root, 'queue-repos', `${PROJECT}.git`));
    expect((await call(['check'])).ok).toBe(true);
    expect(readdirSync(join(fx!.root, 'queue-worktrees', 'queue'))).toEqual([]);
  });
});

const checkRevision = (revision: string) => fx!.host.projectCheck({ version: 2, project: PROJECT, jobId: JOB, revision });

describe('revision-specific project checks', () => {
  it('refuses empty checks, arbitrary commands, wrong revisions and a missing script without running anything', async () => {
    const runner = vi.fn<QueueProcessRunner>();
    const { commit } = await setup(runner);
    const common = { project: PROJECT, jobId: JOB };
    expect(QueueProjectCheckParamsSchema.safeParse({ ...common, scripts: [] }).success).toBe(false);
    expect(QueueProjectCheckParamsSchema.safeParse({ ...common, version: 2, revision: commit, scripts: ['check'] }).success).toBe(false);
    expect((await call([])).ok).toBe(false);
    expect(await checkRevision('a'.repeat(40))).toMatchObject({ ok: false, failure: 'revision' });
    expect(await checkRevision(commit)).toMatchObject({ ok: false, failure: 'missing-script', revision: commit });
    expect(runner).not.toHaveBeenCalled();
    expect(fx!.install).not.toHaveBeenCalled();
  });

  it('runs both root checks and distinguishes a failed build without sending its output', async () => {
    const runner = vi.fn<QueueProcessRunner>()
      .mockResolvedValueOnce({ code: 0, timedOut: false, tail: '' })
      .mockResolvedValueOnce({ code: 1, timedOut: false, tail: 'private diagnostics' });
    fx = makeFixture({ runner });
    writeFile(fx.mac, 'package.json', JSON.stringify({ name: 'harness', scripts: { typecheck: 'tsc', lint: 'eslint .' } }));
    const commit = commitAll(fx.mac, 'harness');
    await sendCommit(fx, { commit });
    const result = await checkRevision(commit);
    expect(result).toMatchObject({ ok: false, failure: 'failed', revision: commit });
    expect(JSON.stringify(result)).not.toContain('private diagnostics');
    expect(runner.mock.calls.map(call => call[1])).toEqual([['run', 'typecheck'], ['run', 'lint']]);
  });

  it('runs the Gradle wrapper for One More Floor without an npm install', async () => {
    const runner = vi.fn<QueueProcessRunner>().mockResolvedValue({ code: 0, timedOut: false, tail: '' });
    fx = makeFixture({ runner });
    for (const file of ['package.json', 'package-lock.json', '.worktreeinclude']) rmSync(join(fx.mac, file));
    writeFile(fx.mac, 'settings.gradle.kts', 'rootProject.name = "one-more-floor"');
    writeFile(fx.mac, 'gradle/wrapper/gradle-wrapper.jar', 'fixture');
    const commit = commitAll(fx.mac, 'gradle');
    await sendCommit(fx, { commit });
    expect(await checkRevision(commit)).toMatchObject({ ok: true, revision: commit });
    expect(runner).toHaveBeenCalledWith('java', ['-classpath', 'gradle/wrapper/gradle-wrapper.jar',
      'org.gradle.wrapper.GradleWrapperMain', '--no-daemon', 'classes', 'testClasses'], expect.any(Object));
    expect(fx.install).not.toHaveBeenCalled();
  });

  it.each([
    { name: 'lantern-hq', install: 'install:all', folders: ['server', 'web', 'website'] },
    { name: 'communitytech-work-finding', install: 'setup:desk:checks',
      folders: ['packages/contracts', 'apps/runner', 'apps/desk', 'apps/desk/web', 'apps/radar'] },
  ])('installs and checks each package in $name, including a new install after changing a lock', async ({ name, install, folders }) => {
    const runner = vi.fn<QueueProcessRunner>(async (_, args, { cwd }) => {
      if (args[1] === install) {
        for (const app of folders) writeFile(cwd, `${app}/node_modules/dep/index.js`, 'fixture');
      }
      return { code: 0, timedOut: false, tail: '' };
    });
    fx = makeFixture({ runner });
    writeFile(fx.mac, 'package.json', JSON.stringify({ name, scripts: { [install]: 'setup' } }));
    for (const app of folders) {
      writeFile(fx.mac, `${app}/package.json`, JSON.stringify({ scripts: { typecheck: 'tsc', lint: 'eslint .' } }));
      writeFile(fx.mac, `${app}/package-lock.json`, '{}');
    }
    const commit = commitAll(fx.mac, name);
    await sendCommit(fx, { commit });
    expect(await checkRevision(commit)).toMatchObject({ ok: true, revision: commit });
    expect(runner.mock.calls.map(call => call[1])).toEqual([
      ['run', install],
      ...folders.flatMap(app => (app === 'packages/contracts' ? ['typecheck'] : ['typecheck', 'lint'])
        .map(script => ['--prefix', app, 'run', script])),
    ]);
    writeFile(fx.mac, `${folders[0]}/package-lock.json`, '{"updated":true}');
    const next = commitAll(fx.mac, 'lock');
    await sendCommit(fx, { commit: next, have: [commit] });
    expect(await checkRevision(next)).toMatchObject({ ok: true, revision: next });
    expect(runner.mock.calls.filter(call => call[1][1] === install)).toHaveLength(2);
  });
});
