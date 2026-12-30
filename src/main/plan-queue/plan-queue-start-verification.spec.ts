import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlanQueueItem } from './plan-queue.types';
import { newPlanQueueItem } from './plan-queue-state';
import { NO_CHANGE_LANDED } from './plan-queue-history-store';
import { startQueueVerification } from './plan-queue-start-verification';

describe('a job whose plan is gone when its checks start', () => {
  let repo: string;
  beforeEach(() => { repo = realpathSync(mkdtempSync(join(tmpdir(), 'queue-start-check-'))); });
  afterEach(() => rmSync(repo, { recursive: true, force: true }));

  it('is set aside with the real reason, before any check runs', async () => {
    const document = join(repo, 'old_livetest.md');
    writeFileSync(join(repo, 'old_livetest_completed.md'), 'Closed elsewhere');
    const item = newPlanQueueItem('job', 'run', document, 1, { state: 'verifying', branchName: 'queue/old', worktreePath: join(repo, 'wt') });
    const park = vi.fn(async () => undefined);
    const prepare = vi.fn();
    const reattach = vi.fn();
    await startQueueVerification({
      host: { getItem: () => item, getRun: () => ({ id: 'run', status: 'running', workspaceCwd: repo, config: { baseBranch: 'main' } }), worktrees: { reattach } } as never,
      verification: { prepare, prepareGrouped: prepare } as never,
      hold: vi.fn(), park, fix: vi.fn(), stepUp: vi.fn(), spawn: vi.fn(), land: vi.fn(), checksFinished: vi.fn(), checksFailed: vi.fn(), holdOff: vi.fn(),
    }, item.id);
    expect(park).toHaveBeenCalledWith(item, 'missing-document', expect.stringContaining('closed as old_livetest_completed.md'));
    expect(prepare).not.toHaveBeenCalled();
    expect(reattach).not.toHaveBeenCalled();
  });

  it('hands a job to the step-up worker, with no checker, when its checks are red out of rounds', async () => {
    const document = join(repo, 'stuck_plan.md');
    writeFileSync(document, '# Plan');
    mkdirSync(join(repo, 'wt', '.git'), { recursive: true });
    const item = newPlanQueueItem('job', 'run', document, 1, { state: 'verifying', branchName: 'queue/stuck', worktreePath: join(repo, 'wt') });
    const verdict = { verdict: 'FAIL' as const, findings: [], needJames: [], notChecked: [] };
    const prepareGrouped = vi.fn(async () => ({ kind: 'step-up' as const, round: 2, verdict }));
    const stepUp = vi.fn(async () => undefined);
    const spawn = vi.fn();
    const park = vi.fn();
    await startQueueVerification({
      host: { getItem: () => item, getRun: () => ({ id: 'run', status: 'running', workspaceCwd: repo, config: { baseBranch: 'main' } }) } as never,
      verification: { prepareGrouped } as never,
      hold: vi.fn(), park, fix: vi.fn(), stepUp, spawn, land: vi.fn(), checksFinished: vi.fn(), checksFailed: vi.fn(), holdOff: vi.fn(),
    }, item.id);
    expect(stepUp).toHaveBeenCalledWith(item, 2, verdict);
    expect(spawn).not.toHaveBeenCalled();
    expect(park).not.toHaveBeenCalled();
  });
});

describe('a job that changed nothing since its last failed check', () => {
  let repo: string;
  beforeEach(() => { repo = realpathSync(mkdtempSync(join(tmpdir(), 'queue-start-no-progress-'))); });
  afterEach(() => rmSync(repo, { recursive: true, force: true }));

  const start = async (prepared: object) => {
    const document = join(repo, 'work_plan.md');
    writeFileSync(document, '# Work');
    mkdirSync(join(repo, 'wt', '.git'), { recursive: true });
    const item = newPlanQueueItem('job', 'run', document, 1, { state: 'verifying', branchName: 'queue/work', worktreePath: join(repo, 'wt') });
    const ctx = { hold: vi.fn(), park: vi.fn(), fix: vi.fn(), stepUp: vi.fn(), spawn: vi.fn(), land: vi.fn(), checksFinished: vi.fn(), checksFailed: vi.fn(), holdOff: vi.fn() };
    await startQueueVerification({
      host: { getItem: () => item, getRun: () => ({ id: 'run', status: 'running', workspaceCwd: repo, config: { baseBranch: 'main' } }) } as never,
      verification: { prepareGrouped: vi.fn(async () => prepared) } as never, ...ctx,
    }, item.id);
    return { item, ctx };
  };

  it('re-prompts the worker with no checker', async () => {
    const prompt = 'Nothing changed since the last check failed. Fix each finding or explain with file:line evidence why it is wrong.';
    const { item, ctx } = await start({ kind: 'fix', prompt, detail: 'Nothing changed since the last failed check.' });
    expect(ctx.fix).toHaveBeenCalledWith(item, prompt, 'Nothing changed since the last failed check.');
    expect(ctx.spawn).not.toHaveBeenCalled();
    expect(ctx.park).not.toHaveBeenCalled();
  });

  it('is set aside as no-progress, with no checker, once the warning has been given', async () => {
    const { item, ctx } = await start({ kind: 'park', reason: 'no-progress', detail: 'Nothing changed since the last check failed.' });
    expect(ctx.park).toHaveBeenCalledWith(item, 'no-progress', 'Nothing changed since the last check failed.');
    expect(ctx.spawn).not.toHaveBeenCalled();
    expect(ctx.fix).not.toHaveBeenCalled();
  });
});

describe('a job whose checks no test machine could take', () => {
  let repo: string;
  beforeEach(() => { repo = realpathSync(mkdtempSync(join(tmpdir(), 'queue-start-not-run-'))); });
  afterEach(() => rmSync(repo, { recursive: true, force: true }));

  it('waits for a slot with the reason and is kept back for a few minutes, not sent back to fix anything', async () => {
    const document = join(repo, 'work_plan.md');
    writeFileSync(document, '# Work');
    mkdirSync(join(repo, 'wt', '.git'), { recursive: true });
    const item = newPlanQueueItem('job', 'run', document, 1, { state: 'verifying', branchName: 'queue/work', worktreePath: join(repo, 'wt') });
    const detail = 'Waiting for a test machine: both test machines are paused.';
    const prepareGrouped = vi.fn(async () => ({ kind: 'wait', detail, retryMs: 300_000 }));
    const transition = vi.fn();
    const ctx = { hold: vi.fn(), park: vi.fn(), fix: vi.fn(), stepUp: vi.fn(), spawn: vi.fn(), land: vi.fn(), checksFinished: vi.fn(), checksFailed: vi.fn(), holdOff: vi.fn() };
    await startQueueVerification({
      host: { getItem: () => item, getRun: () => ({ id: 'run', status: 'running', workspaceCwd: repo, config: { baseBranch: 'main' } }), transition } as never,
      verification: { prepareGrouped, prepare: vi.fn() } as never, ...ctx,
    }, item.id);
    expect(ctx.holdOff).toHaveBeenCalledWith('job', 300_000);
    expect(transition).toHaveBeenCalledWith(item, 'awaiting-slot', { detail });
    expect(ctx.checksFinished).toHaveBeenCalledWith(false);
    expect(ctx.fix).not.toHaveBeenCalled();
    expect(ctx.park).not.toHaveBeenCalled();
  });
});

describe('a step job whose worker found nothing to change', () => {
  let repo: string;
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  beforeEach(() => {
    repo = realpathSync(mkdtempSync(join(tmpdir(), 'queue-start-no-change-')));
    git('init', '-q', '-b', 'main');
    git('config', 'user.name', 'T'); git('config', 'user.email', 't@example.invalid'); git('config', 'commit.gpgsign', 'false');
    writeFileSync(join(repo, 'a.txt'), 'a\n');
    git('add', '-A'); git('commit', '-q', '-m', 'base');
    git('checkout', '-q', '-b', 'queue/step');
    writeFileSync(join(repo, 'step_plan.md'), '# Plan');
  });
  afterEach(() => rmSync(repo, { recursive: true, force: true }));

  const start = async (patch: Partial<PlanQueueItem> = {}, verdicts: unknown[] = [], kind = 'plans', assertCanPass = () => undefined as void) => {
    const base = newPlanQueueItem('job', 'run', join(repo, 'step_plan.md'), 1, { state: 'verifying', branchName: 'queue/step', worktreePath: repo, section: 2 });
    const item = { ...base, workerReport: { summary: 's', asBuilt: 'a', checksRun: [], deferredChecks: [], followUps: [], nothingToChange: true }, ...patch } as PlanQueueItem;
    const events: { reason: string; tokens: number }[] = [];
    const transition = vi.fn();
    const ctx = { hold: vi.fn(), park: vi.fn(), fix: vi.fn(), stepUp: vi.fn(), spawn: vi.fn(), land: vi.fn(), checksFinished: vi.fn(), checksFailed: vi.fn(), holdOff: vi.fn() };
    const prepared = vi.fn(async () => ({ kind: 'ready' as const }));
    const verification = { prepareGrouped: vi.fn(async () => ({ kind: 'ready' as const })), prepare: prepared };
    await startQueueVerification({
      host: { getItem: () => item, getRun: () => ({ id: 'run', kind, status: 'running', workspaceCwd: repo, config: { baseBranch: 'main' } }), transition, assertCanPass,
        history: { listVerdicts: () => verdicts, recordEvent: (event: { reason: string; tokens: number }) => events.push(event) } } as never,
      verification: verification as never, ...ctx,
    }, item.id);
    return { item, events, transition, ctx, verification };
  };
  const landedWithoutChecks = (r: Awaited<ReturnType<typeof start>>) => {
    expect(r.transition).toHaveBeenCalledWith(r.item, 'landing', { verifiedMainCommit: git('rev-parse', 'main'), detail: 'The worker found nothing to change; landed without checks.' });
    expect(r.ctx.land).toHaveBeenCalledWith('job');
    expect(r.events).toEqual([expect.objectContaining({ reason: NO_CHANGE_LANDED, tokens: 0 })]);
    expect(r.verification.prepareGrouped).not.toHaveBeenCalled();
    expect(r.verification.prepare).not.toHaveBeenCalled();
    expect(r.ctx.spawn).not.toHaveBeenCalled();
  };
  const checkedAsBefore = (r: Awaited<ReturnType<typeof start>>) => {
    expect(r.ctx.land).not.toHaveBeenCalled();
    expect(r.verification.prepareGrouped).toHaveBeenCalled();
    expect(r.ctx.spawn).toHaveBeenCalled();
    expect(r.events).toEqual([]);
  };

  it('lands with no checks and no reviewer, and records it', async () => landedWithoutChecks(await start()));

  it('lands the same way after the base moved on, because the branch still adds nothing', async () => {
    git('checkout', '-q', 'main'); writeFileSync(join(repo, 'b.txt'), 'b\n'); git('add', 'b.txt'); git('commit', '-q', '-m', 'main moves');
    git('checkout', '-q', 'queue/step');
    landedWithoutChecks(await start());
  });

  it('goes to its checks and reviewer when the worker did not say so (it stopped on a "check first" box)', async () => {
    checkedAsBefore(await start({ workerReport: { summary: 's', asBuilt: 'a', checksRun: [], deferredChecks: [], followUps: [] } }));
    checkedAsBefore(await start({ workerReport: null }));
    checkedAsBefore(await start({ workerReport: { summary: 's', asBuilt: 'a', checksRun: [], deferredChecks: [], followUps: [], nothingToChange: false } }));
  });

  it('goes to its checks and reviewer while a check a repair was for is unproved', async () => {
    checkedAsBefore(await start({}, [], 'plans', () => { throw new Error('Report independent evidence'); }));
  });

  it('goes to its checks and reviewer when the branch holds a change', async () => {
    writeFileSync(join(repo, 'a.txt'), 'changed\n'); git('commit', '-q', '-am', 'change');
    checkedAsBefore(await start());
  });

  it('goes to its checks when a review stands behind it', async () => checkedAsBefore(await start({}, [{ verdict: 'FAIL' }])));

  it.each([
    ['a whole-plan job', { section: null }],
    ['a close-out job', { section: null, closeIt: true }],
    ['a job on another computer', { remote: { nodeId: 'n', label: 'the PC', branch: 'b', lastExchangedCommit: null, turnStartCommit: null, turnId: null } }],
  ])('is not landed this way for %s', async (_name, patch) => checkedAsBefore(await start(patch as Partial<PlanQueueItem>)));

  it('is not landed this way outside a plans run', async () => checkedAsBefore(await start({}, [], 'livetests')));
});

describe('a job whose worker asked for spec files to be run again where they failed', () => {
  let repo: string;
  beforeEach(() => { repo = realpathSync(mkdtempSync(join(tmpdir(), 'queue-start-rerun-'))); });
  afterEach(() => rmSync(repo, { recursive: true, force: true }));

  const start = async (rerun: unknown) => {
    const document = join(repo, 'work_plan.md');
    writeFileSync(document, '# Work');
    mkdirSync(join(repo, 'wt', '.git'), { recursive: true });
    const item = { ...newPlanQueueItem('job', 'run', document, 1, { state: 'verifying', branchName: 'queue/work', worktreePath: join(repo, 'wt') }),
      workerReport: { summary: 's', asBuilt: 'a', checksRun: [], deferredChecks: [], followUps: [], rerunSpecs: ['src/a.spec.ts'] } } as PlanQueueItem;
    const prepareGrouped = vi.fn(async () => ({ kind: 'wait', detail: 'checks' }));
    const transition = vi.fn();
    const ctx = { hold: vi.fn(), park: vi.fn(), fix: vi.fn(), stepUp: vi.fn(), spawn: vi.fn(), land: vi.fn(), checksFinished: vi.fn(), checksFailed: vi.fn(), holdOff: vi.fn() };
    await startQueueVerification({
      host: { getItem: () => item, getRun: () => ({ id: 'run', status: 'running', workspaceCwd: repo, config: { baseBranch: 'main' } }), transition } as never,
      verification: { cancellable: vi.fn(async () => rerun), prepareGrouped, prepare: vi.fn() } as never, ...ctx,
    }, item.id);
    return { item, ctx, transition, prepareGrouped };
  };

  it('sends a failure back to the worker before any check runs', async () => {
    const { item, ctx, prepareGrouped } = await start({ kind: 'fix', prompt: 'fix it', detail: 'still failing' });
    expect(ctx.fix).toHaveBeenCalledWith(item, 'fix it', 'still failing');
    expect(ctx.checksFinished).toHaveBeenCalledWith(false);
    expect(prepareGrouped).not.toHaveBeenCalled();
  });

  it('holds the checks back while the computer cannot run them', async () => {
    const { item, ctx, transition, prepareGrouped } = await start({ kind: 'wait', detail: 'Waiting to run 1 test file again.', retryMs: 300_000 });
    expect(ctx.holdOff).toHaveBeenCalledWith('job', 300_000);
    expect(transition).toHaveBeenCalledWith(item, 'awaiting-slot', { detail: 'Waiting to run 1 test file again.' });
    expect(prepareGrouped).not.toHaveBeenCalled();
  });

  it('goes on to the ordinary checks once there is nothing left to run again', async () => {
    const { prepareGrouped } = await start({ kind: 'none' });
    expect(prepareGrouped).toHaveBeenCalled();
  });
});
