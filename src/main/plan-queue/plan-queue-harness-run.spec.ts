import { chmodSync, existsSync, promises as fs, renameSync, symlinkSync, utimesSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_PLAN_QUEUE_CONFIG } from '@contracts/schemas/plan-queue';
import { HARNESS_RUN_PARENT_ID } from '../../shared/utils/harness-started-run';
import { recordStepLanding } from './plan-queue-sections';
import { rememberTriageRecord } from './plan-queue-triage-memory';
import { newPlanQueueItem } from './plan-queue-state';
import type { PlanQueueItem } from './plan-queue.types';
import {
  repo,
  fake,
  coordinator,
  planDoc,
  store,
  writeDoc,
  setSavedRouting,
  waitForRun,
  never,
} from './plan-queue-coordinator.test-helpers';

// The stand-ins every coordinator spec installs, and the shared fixture: see the two modules imported below.
vi.mock('./plan-queue-gate-receipts', async (original) =>
  (await import('./plan-queue-coordinator.test-mocks')).withScriptedGates(await original()));
vi.mock('./plan-queue-landing', async (original) =>
  (await import('./plan-queue-coordinator.test-mocks')).withLandingHooks(await original()));
vi.mock('../workspace/git/worktree-integration', async (original) =>
  (await import('./plan-queue-coordinator.test-mocks')).withPromotionHook(await original()));

const ALPHA = 'docs/plans/2026-01-01-alpha_plan.md';
const BETA = 'docs/plans/2026-01-02-beta_plan.md';
const MISSING = 'docs/plans/2026-01-03-gone_plan.md';
/** True on a disk that opens one file under any letter case (Mac, Windows); the test repositories are made in this folder. */
const IGNORES_CASE = existsSync(tmpdir().toUpperCase());
/** True where a folder's permissions can shut this test out: not on Windows, and not for an account that may open anything. */
const CAN_BE_SHUT_OUT = process.platform !== 'win32' && process.getuid?.() !== 0;

describe('PlanQueueCoordinator — a run Harness owns', { timeout: 30_000 }, () => {
  const harnessStart = (extra: { documents?: string[]; glob?: string; config?: { glob: string } } = {}) =>
    coordinator.startRun({ parentInstanceId: HARNESS_RUN_PARENT_ID, kind: 'plans', workspaceCwd: repo, ...extra });

  it('starts with no session, on the saved workers, and carries the work through', async () => {
    const alpha = planDoc('2026-01-01-alpha');
    setSavedRouting({ workers: [{ provider: 'codex' }], verifiers: [] });

    const { run } = await harnessStart({ documents: [ALPHA] });
    expect(run).toMatchObject({ parentInstanceId: HARNESS_RUN_PARENT_ID, workspaceCwd: repo, workerProvider: 'codex' });
    expect(run.config).not.toHaveProperty('startingSessionRoute');

    await waitForRun(run.id, 60_000);
    expect(coordinator.getRunDto(run.id)!.items.map((item) => [item.sourceRef, item.state])).toEqual([[alpha, 'landed']]);
    expect(fake.created.filter((instance) => instance.role === 'triage')).toEqual([]);
    expect(fake.created.map((instance) => instance.parentId)).not.toContain(HARNESS_RUN_PARENT_ID);
    expect(fake.inputs.map((input) => input.instanceId)).not.toContain(HARNESS_RUN_PARENT_ID);
  }, 90_000);

  it('refuses to start without the folder to work in', async () => {
    await expect(coordinator.startRun({ parentInstanceId: HARNESS_RUN_PARENT_ID, kind: 'plans', documents: [ALPHA] }))
      .rejects.toThrow('needs the folder');
  });

  it('queues the named files in list order, once each, with no readiness check', async () => {
    const alpha = planDoc('2026-01-01-alpha');
    const beta = planDoc('2026-01-02-beta');

    const { run, notFound } = await harnessStart({ documents: [BETA, ALPHA, `./${BETA}`, BETA] });

    expect(run.items.map((item) => [item.sourceRef, item.state])).toEqual([[beta, 'queued'], [alpha, 'queued']]);
    expect(notFound).toEqual([]);
  });

  it('still leaves out, with its note, a named plan too big for one job', async () => {
    writeDoc(ALPHA, ['# Big', ...Array.from({ length: 21 }, (_, n) => `- [ ] part ${n}`)].join('\n'));

    const { run } = await harnessStart({ documents: [ALPHA] });

    expect(run.items).toMatchObject([{ state: 'skipped', detail: expect.stringContaining('21 unticked items') }]);
  });

  it('reports a named file that is not there, and runs the rest', async () => {
    const alpha = planDoc('2026-01-01-alpha');

    const { run, notFound } = await harnessStart({ documents: [MISSING, ALPHA] });

    expect(run.items.map((item) => item.sourceRef)).toEqual([alpha]);
    expect(notFound).toEqual([MISSING]);
  });

  it.each([
    ['a name too long for any disk', `docs/plans/${'x'.repeat(300)}_plan.md`],
    ['more folders than discovery goes down', `${'d/'.repeat(80)}x_plan.md`],
    ['a character no file name can hold', 'docs/plans/nul\0name_plan.md'],
    ['a file where a folder should be', `${ALPHA}/x_plan.md`],
  ])('reports %s as not found, and runs the files named beside it', async (_what, impossible) => {
    const alpha = planDoc('2026-01-01-alpha');
    const beta = planDoc('2026-01-02-beta');
    fake.scripts.worker = never;

    const { run, notFound } = await harnessStart({ documents: [ALPHA, impossible, BETA] });

    expect(run.items.map((item) => item.sourceRef)).toEqual([alpha, beta]);
    expect(notFound).toEqual([impossible]);
  });

  describe.skipIf(!CAN_BE_SHUT_OUT)('beside a folder Harness may not look in', () => {
    const SHUT = 'private/one_plan.md';
    /** Names `named` beside a valid plan while `private` is shut; the folder is opened again so the fixture can be removed. */
    const startShut = async (named: string) => {
      writeDoc(SHUT, '# Work\n');
      const alpha = planDoc('2026-01-01-alpha');
      fake.scripts.worker = never;
      chmodSync(join(repo, 'private'), 0o000);
      try {
        return { alpha, ...await harnessStart({ documents: [named, ALPHA] }) };
      } finally {
        chmodSync(join(repo, 'private'), 0o755);
      }
    };

    it.each([
      'private//one_plan.md',
      'missing/../private/one_plan.md',
      'private/./one_plan.md',
      'private/../private/one_plan.md',
      'private/one_plan.md/',
      'private/notes.md',
      'private/_scratch/one_plan.md',
      'private/deeper/_scratch/one_plan.md',
    ])('runs the plan named beside %s, which no start could take', async (named) => {
      const { alpha, run, notFound } = await startShut(named);

      expect(run.items.map((item) => [item.sourceRef, item.state])).toEqual([[alpha, 'queued']]);
      expect(notFound).toEqual([named]);
    });

    it.skipIf(!IGNORES_CASE)('runs the plan named beside one whose folder is in another letter case', async () => {
      const { alpha, run, notFound } = await startShut('PRIVATE/one_plan.md');

      expect(run.items.map((item) => [item.sourceRef, item.state])).toEqual([[alpha, 'queued']]);
      expect(notFound).toEqual(['PRIVATE/one_plan.md']);
    });

    it('runs the plan named beside one in a shut folder of another repository', async () => {
      writeDoc('other/.git/HEAD', 'ref: refs/heads/main\n');
      writeDoc('other/private/one_plan.md', '# Work\n');
      const alpha = planDoc('2026-01-01-alpha');
      fake.scripts.worker = never;
      chmodSync(join(repo, 'other/private'), 0o000);
      try {
        const { run, notFound } = await harnessStart({ documents: ['other/private/one_plan.md', ALPHA] });
        expect(run.items.map((item) => item.sourceRef)).toEqual([alpha]);
        expect(notFound).toEqual(['other/private/one_plan.md']);
      } finally {
        chmodSync(join(repo, 'other/private'), 0o755);
      }
    });

    it('still fails on a correctly spelled file, which may be there', async () => {
      await expect(startShut(SHUT)).rejects.toMatchObject({ code: 'EACCES' });
      expect(coordinator.listRunDtos()).toEqual([]);
    });
  });

  it('reports a named file renamed just before it is read as not found, and runs the files named beside it', async () => {
    const alpha = planDoc('2026-01-01-alpha');
    const beta = planDoc('2026-01-02-beta');
    fake.scripts.worker = never;
    const open = fs.open;
    const opening = vi.spyOn(fs, 'open').mockImplementation(async (...args) => {
      if (String(args[0]).endsWith(ALPHA) && existsSync(alpha)) renameSync(alpha, `${alpha}.moved`);
      return open(...args);
    });
    syncBuiltinESMExports();
    try {
      const { run, notFound } = await harnessStart({ documents: [ALPHA, BETA] });

      expect(run.items.map((item) => [item.sourceRef, item.state])).toEqual([[beta, 'queued']]);
      expect(notFound).toEqual([ALPHA]);
      expect(existsSync(`${alpha}.moved`)).toBe(true);
    } finally {
      opening.mockRestore();
      syncBuiltinESMExports();
    }
  });

  it('sets aside a named plan whose spec link goes through a file, and runs the plan beside it', async () => {
    const alpha = planDoc('2026-01-01-alpha');
    const beta = writeDoc(BETA, '# Plan\n\n**Spec:** [spec](./2026-01-01-alpha_plan.md/x_spec.md)\n\n- [ ] build it\n');
    fake.scripts.worker = never;

    const { run, notFound } = await harnessStart({ documents: [BETA, ALPHA] });

    expect(run.items).toMatchObject([
      { sourceRef: beta, state: 'parked', parkReason: 'worker-error', detail: expect.stringContaining('does not exist') },
      { sourceRef: alpha, state: 'queued' },
    ]);
    expect(notFound).toEqual([]);
  });

  it('takes named files or a pattern, never both', async () => {
    planDoc('2026-01-01-alpha');
    await expect(harnessStart({ documents: [ALPHA], glob: 'docs/**' })).rejects.toThrow('not both');
    await expect(harnessStart({ documents: [ALPHA], config: { glob: 'docs/**' } })).rejects.toThrow('not both');
    expect(coordinator.listRunDtos()).toEqual([]);
  });

  it('never reads a named path as a pattern', async () => {
    planDoc('2026-01-01-alpha');
    const patterns = ['', ' ', 'docs/plans/*_plan.md', 'docs/plans/2026-01-01-alph?_plan.md'];

    const { run, notFound } = await harnessStart({ documents: patterns });

    expect(run.items).toEqual([]);
    expect(notFound).toEqual(patterns);
  });

  it.skipIf(process.platform === 'win32').each([
    ['a backslash', 'docs/plans/literal\\name_plan.md'],
    ['a space at the start', ' spaced/actual_plan.md'],
    ['a star', 'docs/plans/five*_plan.md'],
    ['a question mark', 'docs/plans/why?_plan.md'],
  ])('finds a file whose path really holds %s, as a pattern would', async (_what, named) => {
    const file = writeDoc(named, '# Work\n');
    fake.scripts.worker = never;

    const { run, notFound } = await harnessStart({ documents: [named] });

    expect(run.items.map((item) => [item.sourceRef, item.state])).toEqual([[file, 'queued']]);
    expect(notFound).toEqual([]);
  });

  it('never takes a path with a stray space to mean another file', async () => {
    planDoc('2026-01-01-alpha');

    const { run, notFound } = await harnessStart({ documents: [` ${ALPHA}`, `${ALPHA} `, `./ ${ALPHA}`] });

    expect(run.items).toEqual([]);
    expect(notFound).toEqual([` ${ALPHA}`, `${ALPHA} `, `./ ${ALPHA}`]);
  });

  it('takes a named file only as the disk spells it, whatever letter case the disk would open', async () => {
    const alpha = planDoc('2026-01-01-alpha');
    const shouted = ['docs/Plans/2026-01-01-alpha_plan.md', 'docs/plans/2026-01-01-ALPHA_plan.md', 'docs/plans/2026-01-01-alpha_PLAN.md'];

    const { run, notFound } = await harnessStart({ documents: [...shouted, ALPHA] });

    expect(run.items.map((item) => item.sourceRef)).toEqual([alpha]);
    expect(notFound).toEqual(shouted);
  });

  it('never queues a file from a reserved folder named in another letter case', async () => {
    writeDoc('_scratch/2026-01-01-alpha_plan.md', '# Scratch\n');
    const named = ['_scratch/2026-01-01-alpha_plan.md', '_SCRATCH/2026-01-01-alpha_plan.md'];

    const { run, notFound } = await harnessStart({ documents: named });

    expect(run.items).toEqual([]);
    expect(notFound).toEqual(named);
  });

  it.skipIf(process.platform === 'win32')('never takes a backslash in a file name for a folder', async () => {
    planDoc('2026-01-01-alpha');
    const named = 'docs/plans\\2026-01-01-alpha_plan.md';

    const absent = await harnessStart({ documents: [named] });
    expect(absent.run.items).toEqual([]);
    expect(absent.notFound).toEqual([named]);

    const file = writeDoc(named, '# Another plan, whose name holds a backslash\n');
    fake.scripts.worker = never;
    const present = await harnessStart({ documents: [named] });
    expect(present.run.items.map((item) => item.sourceRef)).toEqual([file]);
  });

  it('never tidies a named path into a different, existing one', async () => {
    const alpha = planDoc('2026-01-01-alpha');
    const untidy = [`${ALPHA}/`, `${ALPHA}/.`, 'docs/plans/missing/../2026-01-01-alpha_plan.md', 'docs//plans/2026-01-01-alpha_plan.md', alpha];

    const { run, notFound } = await harnessStart({ documents: untidy });

    expect(run.items).toEqual([]);
    expect(notFound).toEqual(untidy);
  });

  it.skipIf(!IGNORES_CASE).each([
    ['by name', 'docs/Plans/2026-01-01-ALPHA_plan.md'],
    ['by pattern', 'docs/Plans/*_plan.md'],
  ])('leaves a file to the chat run that holds it under another letter case, picked %s', async (_how, glob) => {
    const alpha = planDoc('2026-01-01-alpha');
    fake.scripts.worker = never;

    const chat = await coordinator.startRun({ parentInstanceId: fake.addParent().id, kind: 'plans', glob });
    // A chat's own start still records the path as it was typed.
    expect(chat.run.items.map((item) => item.sourceRef)).toEqual([join(repo, glob.replace('*', '2026-01-01-alpha'))]);
    const beta = planDoc('2026-01-02-beta');

    const harness = await harnessStart({ documents: [ALPHA, BETA] });
    expect(harness.excluded).toEqual([alpha]);
    expect(harness.run.items.map((item) => item.sourceRef)).toEqual([beta]);
  });

  it.skipIf(!IGNORES_CASE)('holds a file against a chat start that spells it in another letter case', async () => {
    planDoc('2026-01-01-alpha');
    const shouted = 'docs/Plans/2026-01-01-ALPHA_plan.md';
    fake.scripts.worker = never;

    await harnessStart({ documents: [ALPHA] });
    const chat = await coordinator.startRun({ parentInstanceId: fake.addParent().id, kind: 'plans', glob: shouted });

    expect(chat.excluded).toEqual([join(repo, shouted)]);
    expect(chat.run.items).toEqual([]);
  });

  it.skipIf(!IGNORES_CASE)('leaves two chat starts as they were: each letter case is its own document to them', async () => {
    const alpha = planDoc('2026-01-01-alpha');
    const shouted = 'docs/Plans/2026-01-01-ALPHA_plan.md';
    fake.scripts.worker = never;

    await coordinator.startRun({ parentInstanceId: fake.addParent().id, kind: 'plans', glob: shouted });
    const second = await coordinator.startRun({ parentInstanceId: fake.addParent().id, kind: 'plans', glob: ALPHA });

    expect(second.excluded).toEqual([]);
    expect(second.run.items.map((item) => item.sourceRef)).toEqual([alpha]);
  });

  describe.skipIf(!IGNORES_CASE)('what chat runs recorded about the same file under another letter case', () => {
    const SHOUTED = 'docs/Plans/2026-01-01-ALPHA_plan.md';
    const HOUR = 60 * 60_000;
    /** A finished chat run with one job on `SHOUTED`, `hoursAgo` hours back; the file is older than all of them. */
    const earlierJob = (id: string, hoursAgo: number, file: string, end: Partial<PlanQueueItem>) => {
      const at = Date.now() - hoursAgo * HOUR;
      store.upsertRun({ id: `run-${id}`, parentInstanceId: 'chat', parentHistoryThreadId: null, kind: 'plans', workspaceCwd: repo, status: 'completed',
        config: DEFAULT_PLAN_QUEUE_CONFIG.plans, relaxation: null, workerProvider: 'claude', workerModel: null, startedAt: at, endedAt: at });
      const job = newPlanQueueItem(id, `run-${id}`, join(repo, file), at, { state: 'queued', section: end.section });
      store.upsertItem(job);
      store.upsertItem({ ...job, ...end });
      return job;
    };
    const parked = { state: 'parked', parkReason: 'worktree-error', detail: 'The checks could not start.' } as const;
    const settle = (file: string) => utimesSync(file, new Date(Date.now() - 72 * HOUR), new Date(Date.now() - 72 * HOUR));

    it('leaves out an unchanged plan whose last two attempts there stopped the same way', async () => {
      settle(planDoc('2026-01-01-alpha'));
      earlierJob('one', 4, SHOUTED, parked);
      earlierJob('two', 2, SHOUTED, parked);

      const { run } = await harnessStart({ documents: [ALPHA] });

      expect(run.items).toMatchObject([{ state: 'skipped', detail: expect.stringContaining('stopped the same way') }]);
    });

    it('counts attempts under both spellings together, newest first', async () => {
      settle(planDoc('2026-01-01-alpha'));
      earlierJob('one', 6, SHOUTED, parked);
      earlierJob('two', 4, ALPHA, parked);
      expect((await harnessStart({ documents: [ALPHA] })).run.items).toMatchObject([{ state: 'skipped' }]);

      fake.scripts.worker = never;
      earlierJob('three', 2, SHOUTED, { state: 'landed', landedCommit: 'abc' });
      expect((await harnessStart({ documents: [ALPHA] })).run.items).toMatchObject([{ state: 'queued' }]);
    });

    it('keeps a readiness decision made there, the newest one when both spellings have one', async () => {
      const alpha = planDoc('2026-01-01-alpha');
      earlierJob('one', 2, SHOUTED, { state: 'skipped' });
      rememberTriageRecord(store.history, alpha, repo, { disposition: 'ready' }, 1);
      rememberTriageRecord(store.history, join(repo, SHOUTED), repo, { disposition: 'skip', reason: 'Not wanted.' }, 2);

      const { run } = await harnessStart({ glob: 'docs/plans/*_plan.md' });

      expect(run.items).toMatchObject([{ sourceRef: alpha, state: 'skipped', detail: expect.stringContaining('Not wanted.') }]);
    });

    it('does not run a step again that landed there', async () => {
      const boxes = Array.from({ length: 11 }, (_, n) => `- [ ] part ${n}`);
      const alpha = writeDoc(ALPHA, ['# Big', '', '## Step 1. One', '', ...boxes, '', '## Step 2. Two', '', ...boxes].join('\n'));
      const job = earlierJob('one', 2, SHOUTED, { section: 1, state: 'landed', landedCommit: 'abc' });
      await recordStepLanding(store, { ...job, landedCommit: 'abc' }, Date.now() - HOUR);
      fake.scripts.worker = never;

      const { run } = await harnessStart({ documents: [ALPHA] });

      expect(store.listItems(run.id).map((item) => [item.sourceRef, item.section])).toEqual([[alpha, 2]]);
    });
  });

  it('leaves a chat start as it was: a plan ending typed in capitals still selects nothing', async () => {
    planDoc('2026-01-01-alpha');

    const chat = await coordinator.startRun({ parentInstanceId: fake.addParent().id, kind: 'plans', glob: 'docs/plans/2026-01-01-alpha_PLAN.md' });

    expect(chat.run.items).toEqual([]);
  });

  it('does not follow a link to reach a named file', async () => {
    const link = 'docs/plans/2026-01-04-link_plan.md';
    symlinkSync(planDoc('2026-01-01-alpha'), join(repo, link));

    const { run, notFound } = await harnessStart({ documents: [link] });

    expect(run.items).toEqual([]);
    expect(notFound).toEqual([link]);
  });

  it('still refuses an ordinary start from a session that does not exist', async () => {
    await expect(coordinator.startRun({ parentInstanceId: 'nobody', kind: 'plans', workspaceCwd: repo }))
      .rejects.toThrow('Parent session not found: nobody');
  });
});
