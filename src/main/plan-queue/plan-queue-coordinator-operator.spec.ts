import { appendFileSync, chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { PlanQueueStateChangedEvent } from '@contracts/schemas/plan-queue';
import { SET_ASIDE_FOLDER_METADATA } from '../../shared/utils/plan-queue-set-aside-agent';
import {
  repo,
  store,
  driver,
  fake,
  coordinator,
  personTurns,
  git,
  writeDoc,
  planDoc,
  implement,
  itemIdOf,
  pass,
  waitForRun,
  never,
  setQuestionsToParent,
  restart,
} from './plan-queue-coordinator.test-helpers';

// The stand-ins every coordinator spec installs, and the shared fixture: see the two modules imported below.
vi.mock('./plan-queue-gate-receipts', async (original) =>
  (await import('./plan-queue-coordinator.test-mocks')).withScriptedGates(await original()));
vi.mock('./plan-queue-landing', async (original) =>
  (await import('./plan-queue-coordinator.test-mocks')).withLandingHooks(await original()));
vi.mock('../workspace/git/worktree-integration', async (original) =>
  (await import('./plan-queue-coordinator.test-mocks')).withPromotionHook(await original()));

describe('PlanQueueCoordinator — operator actions', { timeout: 30_000 }, () => {
  async function parkedAtRoundLimit(): Promise<{ runId: string; itemId: string; branch: string; parentId: string }> {
    planDoc('2026-01-01-alpha');
    const parent = fake.addParent();
    fake.scripts.verifier = (instance) => {
      coordinator.reportVerdict(instance.id, {
        item_id: itemIdOf(instance), verdict: 'FAIL', findings: [], gates_run: [], document_complete: true, need_james: [], not_checked: [],
      });
    };
    const { run } = await coordinator.startRun({ parentInstanceId: parent.id, kind: 'plans', config: { maxRounds: 1 } });
    await waitForRun(run.id);
    const item = coordinator.getRunDto(run.id)!.items[0];
    expect(item.state).toBe('parked');
    return { runId: run.id, itemId: item.id, branch: item.branchName!, parentId: parent.id };
  }

  it('the Set aside agent clears only an empty job, and adopts only like any other session', async () => {
    const { runId, itemId, branch } = await parkedAtRoundLimit();
    const agent = fake.addParent();
    agent.metadata = { [SET_ASIDE_FOLDER_METADATA]: repo };
    const events: PlanQueueStateChangedEvent[] = [];
    coordinator.on('state-changed', (event: PlanQueueStateChangedEvent) => events.push(event));

    expect(await coordinator.setAside.agents.clear(agent.id)).toMatchObject({ cleared: 0, left: 1 });
    expect(git(['rev-parse', '--verify', branch])).toBeTruthy();
    await expect(coordinator.control({ action: 'adopt', runId }, agent.id)).rejects.toThrow('still has a live parent');

    git(['merge', '-q', '--no-edit', branch]);
    expect(await coordinator.setAside.agents.clear(agent.id)).toMatchObject({ cleared: 0, left: 1 });
    // An open document with no other attempt still has to be built; once it is closed nothing is left to do for the job.
    renameSync(store.getItem(itemId)!.sourceRef, store.getItem(itemId)!.sourceRef.replace(/\.md$/, '_completed.md'));
    const fresh = fake.addParent();
    fresh.metadata = { [SET_ASIDE_FOLDER_METADATA]: repo };
    await coordinator._whenSettledForTesting();
    events.length = 0;
    expect(await coordinator.setAside.agents.clear(fresh.id)).toMatchObject({ cleared: 1, left: 0 });
    await coordinator._whenSettledForTesting();
    expect(events.map(event => event.runId)).toEqual([runId]);
    expect(events[0]!.run?.items[0]).toMatchObject({ branchName: null });
    expect(coordinator.getRunDto(runId)!.items[0]).toMatchObject({ branchName: null });
    expect(coordinator.getRunDto(runId)!.items[0].discardedBy).toContain('the Set aside agent');
  });

  it.each(['land-anyway', 'retry-landing', 'discard-item'] as const)('drops a %s the Set aside agent asked for when James stops or cancels while it is prepared', async (action) => {
    const { runId, itemId } = await parkedAtRoundLimit();
    if (action === 'retry-landing') store.upsertItem({ ...store.getItem(itemId)!, parkReason: 'land-blocked', verdict: { ...store.getItem(itemId)!.verdict!, verdict: 'PASS' } });
    fake.scripts.worker = never;
    const { setAside } = coordinator, main = git(['rev-parse', 'main']);
    const during = async (act: () => void, message: string): Promise<void> => {
      const agent = (await setAside.followUp.press(repo))[0]!.instanceId!;
      const begin = vi.spyOn(setAside.scope, 'begin').mockImplementationOnce((...args) => { begin.mockRestore(); const attempt = setAside.scope.begin(...args); queueMicrotask(act); return attempt; });
      await expect(coordinator.control({ action, itemId }, agent)).rejects.toThrow(message);
      await coordinator._whenSettledForTesting();
      expect([store.getItem(itemId)!.state, store.getItem(itemId)!.discardedAt ?? null]).toEqual(['parked', null]);
      expect(git(['rev-parse', 'main'])).toBe(main);
    };
    await during(() => setAside.followUp.stop(repo), 'James stopped');
    await during(() => { store.upsertRun({ ...store.getRun(runId)!, status: 'cancelled', endedAt: Date.now() + 1 }); }, 'James stopped this job');
    expect(store.getRun(runId)!.status).toBe('cancelled');
  });

  it.each([true, false])('a job parked at its worker\'s question is James\'s stop only when he parked it (project agent: %s)', async (byAgent) => {
    const { runId, itemId } = await parkedAtRoundLimit();
    fake.scripts.worker = never;
    const agent = (await coordinator.setAside.followUp.press(repo))[0]!.instanceId!;
    store.setRunParent(runId, agent, null);
    store.upsertItem({ ...store.getItem(itemId)!, state: 'working', parkReason: null, workerInstanceId: null,
      question: { question: 'Which price applies?', options: [{ id: 'continue', label: 'Carry on' }, { id: 'park', label: 'Set it aside' }] } as never });
    await coordinator.answer(itemId, { optionId: 'park' }, byAgent ? agent : undefined);
    expect(store.getItem(itemId)).toMatchObject({ state: 'parked', parkReason: byAgent ? 'needs-james' : 'cancelled' });
    const [project] = coordinator.setAside.followUp.list();
    expect(project!.ok && project!.progress.jobs[0]).toMatchObject(byAgent
      ? { status: 'held-up', reason: expect.stringContaining('The project agent did not answer its worker\'s question: Which price applies?') } : { status: 'stopped' });
  });

  it.each(['James', 'Harness'] as const)('a job already set aside when %s cancels its run counts as stopped only for James, and still does once another job reopens the run', async (by) => {
    const { runId, itemId } = await parkedAtRoundLimit();
    const item = store.getItem(itemId)!;
    store.upsertItem({ ...item, id: 'other', sourceRef: item.sourceRef.replace(/_plan\.md$/, '-other_plan.md'), branchName: null, worktreePath: null });
    fake.scripts.worker = never;
    const agent = (await coordinator.setAside.followUp.press(repo))[0]!.instanceId!;
    await new Promise((resolve) => setTimeout(resolve, 2));
    // With nothing left to do the run ends by itself, so it is open only up to the cancel.
    store.upsertRun({ ...store.getRun(runId)!, status: 'running', endedAt: null });
    if (by === 'James') await coordinator.control({ action: 'cancel', runId }, undefined);
    else await (coordinator as unknown as { cancelRun(run: unknown, actor: string): Promise<void> }).cancelRun(coordinator.getRun(runId), 'Harness');
    expect(store.getRun(runId)!.status).toBe('cancelled');
    await coordinator.control({ action: 'resume-item', itemId }, undefined);
    expect(store.getRun(runId)!.status).toBe('running');
    expect(coordinator.setAside.scope.stoppedByJames(agent, coordinator.getItem('other'))).toBe(by === 'James');
    expect(coordinator.setAside.scope.stoppedByJames(agent, coordinator.getItem(itemId))).toBe(false);
  });

  it('asks once more whether a run may start just before it is saved', async () => {
    planDoc('2026-01-02-late');
    const agent = fake.addParent();
    await expect(coordinator.startRun({ parentInstanceId: agent.id, kind: 'plans', recheck: () => { throw new Error('James changed what this session may act on'); } })).rejects.toThrow('James changed');
    expect(store.listRuns(50)).toEqual([]);
  });

  it('the Set aside agent may start a run of its own', async () => {
    planDoc('2026-01-02-repair');
    const agent = fake.addParent();
    agent.metadata = { [SET_ASIDE_FOLDER_METADATA]: repo };
    fake.scripts.worker = never;
    const { run } = await coordinator.startRun({ parentInstanceId: agent.id, kind: 'plans' });
    expect(store.getRun(run.id)?.parentInstanceId).toBe(agent.id);
    await coordinator.control({ action: 'cancel', runId: run.id }, agent.id);
  });

  it('the Set aside agent may adopt a run whose owner has gone, and still lands its jobs without checks', async () => {
    const { runId, itemId, parentId } = await parkedAtRoundLimit();
    fake.live.delete(parentId);
    const agent = fake.addParent();
    agent.metadata = { [SET_ASIDE_FOLDER_METADATA]: repo };

    await coordinator.control({ action: 'adopt', runId }, agent.id);
    expect(store.getRun(runId)?.parentInstanceId).toBe(agent.id);
    await coordinator.control({ action: 'land-anyway', itemId }, agent.id);
    await coordinator._whenSettledForTesting();
    const landed = coordinator.getRunDto(runId)!.items[0];
    expect(landed.state).toBe('landed');
    expect(landed.detail).toContain(`Landed without a verifier PASS by the Set aside agent (session ${agent.id})`);
  });

  it('the Set aside agent can discard a job holding work, and bring it back', async () => {
    const { runId, itemId, branch } = await parkedAtRoundLimit();
    const agent = fake.addParent();
    agent.metadata = { [SET_ASIDE_FOLDER_METADATA]: repo };

    await coordinator.control({ action: 'discard-item', itemId }, agent.id);

    expect(git(['branch', '--list', branch])).toBe('');
    expect(coordinator.getRunDto(runId)!.items[0].discardedBy).toContain('the Set aside agent');

    await coordinator.control({ action: 'restore-discarded', itemId }, agent.id);

    expect(git(['branch', '--list', branch])).not.toBe('');
    expect(coordinator.getRunDto(runId)!.items[0]).toMatchObject({ state: 'parked', discardedAt: null });
  });

  it('lets another session discard a job while its owner is alive, and records who did', async () => {
    const { runId, itemId, branch } = await parkedAtRoundLimit();
    const other = fake.addParent();

    await coordinator.control({ action: 'discard-item', itemId }, other.id);

    expect(git(['branch', '--list', branch])).toBe('');
    expect(coordinator.getRunDto(runId)!.items[0].discardedBy).toBe(`session ${other.id}`);
  });

  it('refuses a Set aside agent\'s invalid retry before anything changes', async () => {
    const { runId, itemId } = await parkedAtRoundLimit();
    const agent = fake.addParent();
    agent.metadata = { [SET_ASIDE_FOLDER_METADATA]: repo };
    const before = coordinator.getRunDto(runId)!.items[0];

    await expect(coordinator.control({ action: 'retry-landing', itemId }, agent.id)).rejects.toThrow('Only a land-blocked parked item');
    expect(coordinator.getRunDto(runId)!.items[0]).toMatchObject({ state: 'parked', parkReason: before.parkReason, branchName: before.branchName });
  });

  it('lets the Set aside agent merge a job without checks, and records that it did', async () => {
    const { runId, itemId } = await parkedAtRoundLimit();
    const agent = fake.addParent();
    agent.metadata = { [SET_ASIDE_FOLDER_METADATA]: repo };

    await coordinator.control({ action: 'land-anyway', itemId }, agent.id);
    await coordinator._whenSettledForTesting();

    const landed = coordinator.getRunDto(runId)!.items[0];
    expect(landed.state).toBe('landed');
    expect(landed.detail).toContain(`Landed without a verifier PASS by the Set aside agent (session ${agent.id})`);
    expect(git(['log', '-1', '--format=%s', 'main'])).toBe('Plan: 2026-01-01-alpha_plan');
  });

  describe('a document with another merged attempt', () => {
    async function withMergedAttempt(startedAfterParked: number) {
      const parked = await parkedAtRoundLimit();
      const item = coordinator.getItem(parked.itemId);
      store.upsertRun({ ...coordinator.getRun(parked.runId), id: 'run-that-merged' });
      store.upsertItem({ ...item, id: 'merged-attempt', runId: 'run-that-merged', state: 'landed', createdAt: item.createdAt + startedAfterParked });
      return parked;
    }

    it('lets the Set aside agent merge an older attempt over a newer merged one, since the older can hold work the newer lacks', async () => {
      const { runId, itemId } = await withMergedAttempt(1);
      const agent = fake.addParent();
      agent.metadata = { [SET_ASIDE_FOLDER_METADATA]: repo };
      await coordinator.control({ action: 'land-anyway', itemId }, agent.id);
      await coordinator._whenSettledForTesting();
      const landed = coordinator.getRunDto(runId)!.items[0];
      expect(landed.state).toBe('landed');
      expect(landed.detail).toContain(`Landed without a verifier PASS by the Set aside agent (session ${agent.id})`);
    });

    it.each(['resume-item', 'retry-landing'] as const)('refuses %s once a newer attempt has merged', async (action) => {
      const { itemId } = await withMergedAttempt(1);
      await expect(coordinator.control({ action, itemId })).rejects.toThrow('already merged');
      expect(coordinator.getItem(itemId).state).toBe('parked');
    });

    it('still refuses after a routine save moves the job\'s last-updated time past the merge', async () => {
      const { itemId } = await withMergedAttempt(1);
      const item = coordinator.getItem(itemId);
      store.upsertItem({ ...item, updatedAt: item.updatedAt + 1_000_000 });
      await expect(coordinator.control({ action: 'resume-item', itemId })).rejects.toThrow('already merged');
    });

    it('lets a newer attempt continue after an older one merged', async () => {
      const { itemId } = await withMergedAttempt(-1);
      await coordinator.control({ action: 'resume-item', itemId });
      expect(coordinator.getItem(itemId).state).not.toBe('parked');
    });
  });

  it('the Set aside agent resumes a job through the normal path', async () => {
    const { runId, itemId } = await parkedAtRoundLimit();
    const agent = fake.addParent();
    agent.metadata = { [SET_ASIDE_FOLDER_METADATA]: repo };
    fake.scripts.verifier = pass;
    await coordinator.control({ action: 'resume-item', itemId }, agent.id);
    await waitForRun(runId);
    expect(coordinator.getRunDto(runId)!.items[0].state).toBe('landed');
  });

  /** The line the history keeps for the job's latest move back to the queue. */
  const resumedLine = (itemId: string) => store.history.listEvents(itemId).find(event => event.fromState === 'parked' && event.toState === 'queued')?.detailHead;

  it.each([
    ['the Resume button on the page', 'Resumed by you.', undefined],
    ['the session that started the run', 'Resumed by session {parent}.', 'parent'],
    ['the Set aside agent', 'Resumed by the Set aside agent (session {agent}).', 'agent'],
  ] as const)('records who resumed a job in its history: %s', async (_name, line, caller) => {
    const { runId, itemId, parentId } = await parkedAtRoundLimit();
    const agent = fake.addParent();
    agent.metadata = { [SET_ASIDE_FOLDER_METADATA]: repo };
    fake.scripts.verifier = pass;
    expect(resumedLine(itemId)).toBeUndefined();
    await coordinator.control({ action: 'resume-item', itemId }, caller === 'parent' ? parentId : caller === 'agent' ? agent.id : undefined);
    expect(resumedLine(itemId)).toBe(line.replace('{parent}', parentId).replace('{agent}', agent.id));
    await waitForRun(runId);
  });

  it.each(['active', 'gone', 'restart'] as const)('resumes an existing job across providers and projects with its owner %s', async owner => {
    const { runId, itemId, parentId } = await parkedAtRoundLimit();
    if (owner === 'gone') fake.live.delete(parentId);
    if (owner === 'restart') await restart(null, { parentRestoredLater: true });
    const other = fake.addParent();
    other.provider = 'codex';
    other.workingDirectory = join(repo, 'elsewhere');
    const original = coordinator.getRun(runId);
    fake.scripts.verifier = pass;
    await expect(coordinator.authorizeCapabilityRepairs(other.id, runId, repo)).rejects.toThrow('Only the session');
    await coordinator.control({ action: 'resume-item', itemId }, other.id);
    expect(resumedLine(itemId)).toBe(`Resumed by session ${other.id}.`);
    await waitForRun(runId);
    expect(coordinator.getItem(itemId).state).toBe('landed');
    expect(coordinator.getRun(runId)).toMatchObject({ parentInstanceId: parentId, parentHistoryThreadId: original.parentHistoryThreadId,
      workerProvider: original.workerProvider, config: original.config });
    expect(fake.inputs.some(input => input.instanceId === other.id)).toBe(false);
  });

  it.each(['resume-item', 'keep-change'] as const)('does not let a phone resume undo a concurrent discard (%s)', async action => {
    const { createLivePlanQueueSource } = await import('../mobile-gateway/mobile-gateway-plan-queue-source');
    const { itemId } = await parkedAtRoundLimit();
    if (action === 'keep-change') store.upsertItem({ ...coordinator.getItem(itemId), parkReason: 'undoes-direct-change' });
    const phone = createLivePlanQueueSource();
    const discarding = coordinator.control({ action: 'discard-item', itemId });
    const resuming = action === 'keep-change' ? phone.chooseDirectChange(itemId, action) : phone.control(itemId, action);
    await Promise.all([discarding, expect(resuming).rejects.toThrow('discarded')]);
    expect(coordinator.getItem(itemId).discardedAt).toBeTruthy();
    expect(resumedLine(itemId)).toBeUndefined();
  });

  it('admits one of two simultaneous job resumes and does not interrupt the new worker', async () => {
    const { itemId, runId } = await parkedAtRoundLimit();
    const callers = [fake.addParent(), fake.addParent()];
    fake.scripts.verifier = pass;
    const results = await Promise.allSettled(callers.map(caller => coordinator.control({ action: 'resume-item', itemId }, caller.id)));
    const winner = results.findIndex(result => result.status === 'fulfilled');
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(resumedLine(itemId)).toBe(`Resumed by session ${callers[winner].id}.`);
    await waitForRun(runId);
    expect(fake.created.filter(session => session.role === 'worker')).toHaveLength(2);
    expect(coordinator.getItem(itemId).state).toBe('landed');
    expect(store.history.listEvents(itemId).filter(event => event.fromState === 'parked' && event.toState === 'queued')).toHaveLength(1);
  });

  it('serializes run resumes after a restart and keeps the old notification destination', async () => {
    planDoc('2026-01-01-alpha');
    const parent = fake.addParent();
    fake.scripts.worker = never;
    const { run } = await coordinator.startRun({ parentInstanceId: parent.id, kind: 'plans' });
    await vi.waitFor(() => expect(coordinator.getItem(run.items[0].id).state).toBe('working'), { timeout: 15_000 });
    await coordinator.control({ action: 'pause', runId: run.id }, parent.id);
    const next = await restart(null, { parentRestoredLater: true, parentArchived: false });
    const first = next.addParent(), second = next.addParent();
    first.provider = 'copilot';
    const control = { action: 'resume' as const, runId: run.id };
    await Promise.all([coordinator.control(control, first.id), coordinator.control(control, second.id)]);
    await waitForRun(run.id);
    expect(coordinator.getRun(run.id).parentInstanceId).toBe(parent.id);
    expect(coordinator.getItem(run.items[0].id).state).toBe('landed');
    expect(next.created.filter(session => session.role === 'worker')).toHaveLength(1);
    expect(coordinator.listRunEvents(run.id, 100).filter(event => event.reason === 'run-resumed'))
      .toEqual([expect.objectContaining({ detailHead: `Run resumed by session ${first.id}.` })]);
  });

  it('refuses workers, checkers, triage and live-test children even after the owner disappears', async () => {
    const { itemId, runId, parentId } = await parkedAtRoundLimit();
    fake.live.delete(parentId);
    for (const metadata of [{ planQueueRole: 'worker' }, { planQueueRole: 'verifier' }, { planQueueRole: 'triage' }, { livetestChildOwnerId: 'worker' }]) {
      const caller = fake.addParent();
      caller.metadata = metadata;
      await expect(coordinator.control({ action: 'resume', runId }, caller.id)).rejects.toThrow('cannot resume');
      await expect(coordinator.control({ action: 'resume-item', itemId }, caller.id)).rejects.toThrow('cannot resume');
    }
    expect(resumedLine(itemId)).toBeUndefined();
    expect(coordinator.getItem(itemId).state).toBe('parked');
  });

  it('a Resume whose write fails leaves the job set aside, with no history line, and works when pressed again', async () => {
    const { runId, itemId } = await parkedAtRoundLimit();
    const before = store.getItem(itemId)!;
    fake.scripts.verifier = pass;
    driver.exec(`CREATE TRIGGER refuse_resume BEFORE UPDATE ON plan_queue_items
      WHEN NEW.state = 'queued' BEGIN SELECT RAISE(ABORT, 'disk full'); END`);
    await expect(coordinator.control({ action: 'resume-item', itemId })).rejects.toThrow('disk full');
    expect(store.getItem(itemId)).toMatchObject({ state: 'parked', parkReason: before.parkReason, detail: before.detail });
    expect(resumedLine(itemId)).toBeUndefined();

    driver.exec('DROP TRIGGER refuse_resume');
    await coordinator.control({ action: 'resume-item', itemId });
    expect(resumedLine(itemId)).toBe('Resumed by you.');
    await waitForRun(runId);
    expect(store.getItem(itemId)!.state).toBe('landed');
  });

  it('Resume re-opens the run, reattaches the parked branch and lands it', async () => {
    const { runId, itemId, branch } = await parkedAtRoundLimit();
    fake.scripts.verifier = pass;

    await coordinator.control({ action: 'resume-item', itemId });
    await waitForRun(runId);

    const item = coordinator.getRunDto(runId)!.items[0];
    expect(item).toMatchObject({ state: 'landed', parkReason: null });
    const resumedWorker = fake.created.filter((i) => i.role === 'worker').at(-1)!;
    expect(resumedWorker.config.initialPrompt).toContain('this parked item was resumed');
    expect(resumedWorker.config.initialPrompt).toContain(branch);
    expect(git(['show', 'main:2026-01-01-alpha_plan.feature.txt'])).toBe('built 2026-01-01-alpha_plan');
  });

  it('Resume on a discarded job carries on from its kept work and lands it', async () => {
    const { runId, itemId, branch } = await parkedAtRoundLimit();
    fake.scripts.verifier = pass;
    await coordinator.control({ action: 'discard-item', itemId });
    expect(git(['branch', '--list', branch])).toBe('');

    await coordinator.control({ action: 'resume-item', itemId });
    await waitForRun(runId);

    expect(coordinator.getRunDto(runId)!.items[0]).toMatchObject({ state: 'landed', discardedAt: null });
    expect(fake.created.filter((i) => i.role === 'worker').at(-1)!.config.initialPrompt).toContain(branch);
  });

  it('Resume sends the worker the findings the item was parked with', async () => {
    planDoc('2026-01-01-alpha');
    const parent = fake.addParent();
    fake.scripts.verifier = (instance) => {
      coordinator.reportVerdict(instance.id, {
        item_id: itemIdOf(instance), verdict: 'FAIL', gates_run: [], document_complete: false, need_james: [], not_checked: [],
        findings: [{ severity: 'high', confidence: 90, summary: 'The retry path never resets the attempt counter.' }],
      });
    };
    const { run } = await coordinator.startRun({ parentInstanceId: parent.id, kind: 'plans', config: { maxRounds: 1 } });
    await waitForRun(run.id);
    const parked = coordinator.getRunDto(run.id)!.items[0];
    expect(parked.state).toBe('parked');
    fake.scripts.verifier = pass;

    await coordinator.control({ action: 'resume-item', itemId: parked.id });
    await waitForRun(run.id);

    const resumedWorker = fake.created.filter((i) => i.role === 'worker').at(-1)!;
    expect(resumedWorker.config.initialPrompt).toContain('this parked item was resumed');
    expect(resumedWorker.config.initialPrompt).toContain('The retry path never resets the attempt counter.');
  });

  it('Resume brings the base branch into the job before its worker starts, so the worker never reads out-of-date files', async () => {
    // 3 Dec 2026: a job cut on 30 Oct was resumed on its five-week-old files; the base branch only arrived at the check.
    const { runId, itemId } = await parkedAtRoundLimit();
    writeFileSync(join(repo, 'moved-on.txt'), 'changed on main while the job was set aside\n');
    git(['add', 'moved-on.txt']);
    git(['commit', '-q', '-m', 'main moves on']);
    const mainTip = git(['rev-parse', 'main']);
    let atStart: { hasNewFile: boolean; commitsBehind: string; savedAt: string | null; head: string } | null = null;
    fake.scripts.worker = (instance, message, source) => {
      const folder = instance.workingDirectory!;
      atStart ??= { hasNewFile: existsSync(join(folder, 'moved-on.txt')), commitsBehind: git(['rev-list', '--count', `HEAD..${mainTip}`], folder),
        savedAt: store.getItem(itemId)!.checkpointCommit, head: git(['rev-parse', 'HEAD'], folder) };
      return implement(instance, message, source);
    };
    fake.scripts.verifier = pass;

    await coordinator.control({ action: 'resume-item', itemId });
    await waitForRun(runId);

    expect(atStart).toMatchObject({ hasNewFile: true, commitsBehind: '0' });
    expect(atStart!.savedAt).toBe(atStart!.head);
    expect(fake.created.filter((i) => i.role === 'worker').at(-1)!.config.initialPrompt).not.toContain('the merge has conflicts');
    expect(coordinator.getRunDto(runId)!.items[0]).toMatchObject({ state: 'landed', parkReason: null });
  });

  it('Resume hands the worker a base-branch conflict with the merge still in its folder', async () => {
    const { runId, itemId } = await parkedAtRoundLimit();
    // The job's branch added this file; main now adds it with other content.
    writeFileSync(join(repo, '2026-01-01-alpha_plan.feature.txt'), 'built another way on main\n');
    git(['add', '2026-01-01-alpha_plan.feature.txt']);
    git(['commit', '-q', '-m', 'main builds it too']);
    fake.scripts.worker = never;

    await coordinator.control({ action: 'resume-item', itemId });
    await vi.waitFor(() => expect(fake.created.filter((i) => i.role === 'worker')).toHaveLength(2), { timeout: 15_000, interval: 50 });

    const resumedWorker = fake.created.filter((i) => i.role === 'worker').at(-1)!;
    expect(resumedWorker.config.initialPrompt).toContain('merged `main` into your branch and the merge has conflicts');
    expect(resumedWorker.config.initialPrompt).toContain('2026-01-01-alpha_plan.feature.txt');
    expect(git(['rev-parse', '-q', '--verify', 'MERGE_HEAD'], resumedWorker.workingDirectory!)).toBe(git(['rev-parse', 'main']));
    expect(coordinator.getRunDto(runId)!.items[0]).toMatchObject({ state: 'working', parkReason: null });
  });

  it('Resume checks a held item out again when its folder was half-removed, then checks and lands it', async () => {
    appendFileSync(join(repo, '.gitignore'), '_scratch/\n');
    git(['commit', '-qam', 'ignore scratch']);
    const { runId, itemId, branch } = await parkedAtRoundLimit();
    // As on 26 Oct: paused while waiting for its checker, its folder reduced to an ignored _scratch.
    const leftover = join(repo, '.worktrees', branch);
    mkdirSync(join(leftover, '_scratch'), { recursive: true });
    writeFileSync(join(leftover, '_scratch', 'notes.txt'), 'scratch\n');
    store.upsertItem({ ...store.getItem(itemId)!, state: 'awaiting-slot', worktreePath: leftover, round: 0, verdict: null, parkReason: null, detail: 'Paused', heldAt: Date.now() });
    store.upsertRun({ ...store.getRun(runId)!, status: 'paused', endedAt: null });
    fake.scripts.verifier = pass;

    await coordinator.control({ action: 'resume', runId });
    await waitForRun(runId);

    expect(store.getItem(itemId)).toMatchObject({ state: 'landed' });
    expect(git(['show', 'main:2026-01-01-alpha_plan.feature.txt'])).toBe('built 2026-01-01-alpha_plan');
    const [moved] = readdirSync(join(repo, '.worktrees/queue-quarantine'));
    expect(readFileSync(join(repo, '.worktrees/queue-quarantine', moved!, 'leftover/_scratch/notes.txt'), 'utf8')).toBe('scratch\n');
  });

  it.each([
    { change: 'code repair', resume: 'explicit resume' },
    { change: 'document only', resume: 'explicit resume' },
    { change: 'code repair', resume: 'legacy awaiting verification' },
    { change: 'document only', resume: 'legacy awaiting verification' },
  ] as const)('$resume rebuilds a blocked candidate for $change', async ({ change, resume }) => {
    const doc = planDoc('2026-01-01-alpha');
    const parent = fake.addParent();
    const hooks = join(repo, '.git', 'hooks');
    const counter = join(repo, '.git', 'landing-hook-runs');
    // The operator edits a.txt in the main folder while the first landing's hook runs: after the pre-commit overlap
    // check (which would make the landing wait before the hook), so only promotion sees it and the candidate exists.
    writeFileSync(join(hooks, 'pre-commit'),
      `#!/bin/sh\nn=$(cat "${counter}" 2>/dev/null || echo 0); echo $((n+1)) > "${counter}"\n[ "$n" = 0 ] && echo 'operator work' > "${join(repo, 'a.txt')}"\nexit 0\n`);
    chmodSync(join(hooks, 'pre-commit'), 0o755);
    git(['config', 'core.hooksPath', hooks]);
    fake.scripts.worker = (instance) => {
      writeFileSync(join(instance.workingDirectory!, 'a.txt'), 'first version\n');
    };

    const { run } = await coordinator.startRun({ parentInstanceId: parent.id, kind: 'plans' });
    // Promotion refuses the edit, so the landing waits; it has waited the full 24 hours by the next pump.
    await vi.waitFor(() => expect(store.getItem(run.items[0].id)?.landingWaitPaths).toEqual(['a.txt']), { timeout: 30_000 });
    store.upsertItem({ ...store.getItem(run.items[0].id)!, landingWaitSince: Date.now() - 25 * 60 * 60_000 });
    coordinator.requestPump();
    await waitForRun(run.id);
    const before = store.getItem(run.items[0].id)!;
    expect(before).toMatchObject({ state: 'parked', parkReason: 'land-blocked' });
    expect(before.landedCommit).not.toBeNull();
    expect(git(['show', `${before.landedCommit}:a.txt`])).toBe('first version');
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('operator work\n');
    expect(readFileSync(counter, 'utf8').trim()).toBe('1');
    appendFileSync(doc, '\nNew acceptance evidence from the resumed round.\n');
    writeFileSync(join(repo, 'a.txt'), 'base\n');
    const repair = (worktreePath: string) => {
      if (change === 'code repair') {
        writeFileSync(join(worktreePath, 'a.txt'), 'repaired version\n');
        writeFileSync(join(worktreePath, 'repair.txt'), 'required new repair\n');
      }
    };
    fake.scripts.worker = (instance) => repair(instance.workingDirectory!);
    fake.scripts.verifier = (instance, message, instances) => {
      expect(store.getItem(before.id)!.landedCommit).toBeNull();
      return pass(instance, message, instances);
    };

    if (resume === 'explicit resume') {
      await coordinator.control({ action: 'resume-item', itemId: before.id }, parent.id);
      expect(store.getItem(before.id)).toMatchObject({ landedCommit: null, verdict: null, verifiedMainCommit: null });
    } else {
      // Persisted state from the old app: its worker already checkpointed the
      // repair, but left the original prepared candidate in the item row.
      let waiting = await coordinator.worktrees.reattach(before, repo);
      repair(waiting.worktreePath!);
      waiting = await coordinator.worktrees.checkpoint(waiting, 'legacy worker finished');
      store.upsertItem({ ...waiting, state: 'awaiting-slot', landedCommit: before.landedCommit });
      store.upsertRun({ ...store.getRun(run.id)!, status: 'running', endedAt: null });
      coordinator.requestPump();
    }
    await waitForRun(run.id);

    const after = store.getItem(before.id)!;
    expect(after).toMatchObject({ state: 'landed', branchName: null, worktreePath: null });
    expect(after.landedCommit).not.toBe(before.landedCommit);
    expect(git(['rev-parse', 'main'])).toBe(after.landedCommit);
    expect(git(['show', 'main:a.txt'])).toBe(change === 'code repair' ? 'repaired version' : 'first version');
    if (change === 'code repair') {
      expect(git(['show', 'main:repair.txt'])).toBe('required new repair');
      expect(after.checkpointCommit).not.toBe(before.checkpointCommit);
    } else {
      expect(after.checkpointCommit).toBe(before.checkpointCommit);
    }
    expect(git(['show', 'main:docs/plans/2026-01-01-alpha_plan_completed.md']))
      .toContain('New acceptance evidence from the resumed round.');
    expect(readFileSync(counter, 'utf8').trim()).toBe('2');
    expect(git(['log', '--format=%s', 'main']).split('\n')).toEqual(['Plan: 2026-01-01-alpha_plan', 'base']);
    expect(git(['branch', '--list', before.branchName!])).toBe('');
  });

  it('Land anyway squashes the parked branch without closing the document', async () => {
    const { runId, itemId } = await parkedAtRoundLimit();

    await coordinator.control({ action: 'land-anyway', itemId });
    await coordinator._whenSettledForTesting();

    const item = coordinator.getRunDto(runId)!.items[0];
    expect(item.state).toBe('landed');
    expect(item.detail).toContain('without a verifier PASS');
    expect(git(['log', '-1', '--format=%s', 'main'])).toBe('Plan: 2026-01-01-alpha_plan');
    expect(existsSync(join(repo, 'docs/plans/2026-01-01-alpha_plan.md'))).toBe(true);
    expect(git(['for-each-ref', '--format=%(refname:short)', 'refs/heads/queue/'])).toBe('');
  });

  describe('Land anyway from the session that started the run', () => {
    /** The park time comes from the queue's event record; a person's message is typed relative to it. */
    const parkedAt = (itemId: string): number => store.history.lastParkedAt(itemId)!;
    /** A person's message in the parent session that has started its turn. */
    function personMessage(parentId: string, typedAt: number, messageId = 'msg-1'): void {
      personTurns.setReportsTurnStarts(parentId, () => true);
      personTurns.noteInput(parentId, { messageId, personTypedAt: typedAt });
      personTurns.noteTurnStarted(parentId, 'harness-send');
    }
    async function expectStillParked(runId: string, itemId: string, branch: string): Promise<void> {
      await coordinator._whenSettledForTesting();
      expect(coordinator.getRunDto(runId)!.items[0].state).toBe('parked');
      expect(store.getItem(itemId)!.state).toBe('parked');
      expect(git(['branch', '--list', branch])).not.toBe('');
    }

    it('lands in the turn a person\'s message started after the item parked, names the actor and keeps a reference, not the text', async () => {
      const { runId, itemId, parentId } = await parkedAtRoundLimit();
      personMessage(parentId, parkedAt(itemId) + 60_000);
      const stop = store.getItem(itemId)!.detail;
      expect(stop).toBeTruthy();
      const over = stop ? `, over this stop: ${stop.slice(0, 200)}` : '';

      await coordinator.control({ action: 'land-anyway', itemId }, parentId);
      await coordinator._whenSettledForTesting();

      const item = coordinator.getRunDto(runId)!.items[0];
      expect(item.state).toBe('landed');
      expect(item.detail!.replace(/message at \d\d:\d\d/, 'message at <hh:mm>')).toBe(`Landed without a verifier PASS by the session that started the run, after James's message at <hh:mm>${over}; the document was left open.`);
      expect(item.detail).not.toContain('by James');
      const note = store.history.listEvents(itemId).find((event) => event.reason === 'land-anyway-authorised')!;
      expect(JSON.parse(note.detailHead!)).toEqual({ actor: 'session', instanceId: parentId, messageId: 'msg-1', typedAt: parkedAt(itemId) + 60_000 });
      expect(existsSync(join(repo, 'docs/plans/2026-01-01-alpha_plan.md'))).toBe(true);
    });

    it('the Plan Queue page still lands, with no message needed, and says so', async () => {
      const { runId, itemId } = await parkedAtRoundLimit();
      const stop = store.getItem(itemId)!.detail;
      expect(stop).toBeTruthy();
      const over = stop ? `, over this stop: ${stop.slice(0, 200)}` : '';

      await coordinator.control({ action: 'land-anyway', itemId });
      await coordinator._whenSettledForTesting();

      expect(coordinator.getRunDto(runId)!.items[0].detail).toBe(`Landed without a verifier PASS from the Plan Queue page${over}; the document was left open.`);
      expect(JSON.parse(store.history.listEvents(itemId).find((event) => event.reason === 'land-anyway-authorised')!.detailHead!)).toEqual({ actor: 'page' });
    });

    it('keeps the first 200 characters of a long stop note in the landed note, and nothing after them', async () => {
      const { runId, itemId } = await parkedAtRoundLimit();
      const note = `${'a'.repeat(150)}${'b'.repeat(50)}${'c'.repeat(60)}`;
      store.upsertItem({ ...store.getItem(itemId)!, detail: note });

      await coordinator.control({ action: 'land-anyway', itemId });
      await coordinator._whenSettledForTesting();

      const landed = coordinator.getRunDto(runId)!.items[0];
      expect(landed.state).toBe('landed');
      expect(landed.detail).toContain(`over this stop: ${note.slice(0, 200)}; the document was left open.`);
      expect(landed.detail).not.toContain(note.slice(0, 201));
    });

    it('adds nothing for a stop with no note, and never a reason code', async () => {
      const { runId, itemId } = await parkedAtRoundLimit();
      const parkReason = store.getItem(itemId)!.parkReason!;
      store.upsertItem({ ...store.getItem(itemId)!, detail: null });

      await coordinator.control({ action: 'land-anyway', itemId });
      await coordinator._whenSettledForTesting();

      const landed = coordinator.getRunDto(runId)!.items[0];
      expect(landed.state).toBe('landed');
      expect(landed.detail).toBe('Landed without a verifier PASS from the Plan Queue page; the document was left open.');
      expect(landed.detail).not.toContain('over this stop');
      expect(landed.detail).not.toContain(parkReason);
    });

    it.each([
      ['the latest input after the message was an automation prompt, another agent\'s message, a queue notice or a steer',
        (parentId: string) => personTurns.noteInput(parentId, { messageId: 'notice', personTypedAt: null }), /wasn't a message James typed or spoke/],
      ['a turn started by itself after the message (Claude CLI background job, Codex goal turn)',
        (parentId: string) => personTurns.noteTurnStarted(parentId, 'provider'), /Another turn has started since/],
      ['the provider cannot report turn starts',
        (parentId: string) => personTurns.setReportsTurnStarts(parentId, () => false), /can't report when a turn starts/],
    ])('refuses when %s', async (_label, interfere, reason) => {
      const { runId, itemId, branch, parentId } = await parkedAtRoundLimit();
      personMessage(parentId, parkedAt(itemId) + 60_000);
      interfere(parentId);

      await expect(coordinator.control({ action: 'land-anyway', itemId }, parentId)).rejects.toThrow(reason);

      await expectStillParked(runId, itemId, branch);
      expect(store.history.listEvents(itemId).some((event) => event.reason === 'land-anyway-authorised')).toBe(false);
    });

    it('refuses a message from before the item parked', async () => {
      const { runId, itemId, branch, parentId } = await parkedAtRoundLimit();
      personMessage(parentId, parkedAt(itemId) - 60_000);

      await expect(coordinator.control({ action: 'land-anyway', itemId }, parentId)).rejects.toThrow(/before this item parked/);

      await expectStillParked(runId, itemId, branch);
    });

    it('refuses a parent with no message at all, which is also how it stands after a restart', async () => {
      const { runId, itemId, branch, parentId } = await parkedAtRoundLimit();
      personTurns.setReportsTurnStarts(parentId, () => true);

      await expect(coordinator.control({ action: 'land-anyway', itemId }, parentId)).rejects.toThrow(/no message from James in this session/);

      await expectStillParked(runId, itemId, branch);
    });

    it('refuses a queue session, even when a person\'s message is on record for it', async () => {
      const { runId, itemId, branch, parentId } = await parkedAtRoundLimit();
      personMessage(parentId, parkedAt(itemId) + 60_000);
      const worker = fake.addParent();
      worker.metadata = { planQueueRole: 'worker' };
      personMessage(worker.id, parkedAt(itemId) + 60_000);

      await expect(coordinator.control({ action: 'land-anyway', itemId }, worker.id)).rejects.toThrow(/queue worker or checker can't land work/);

      await expectStillParked(runId, itemId, branch);
    });

    it('refuses the stranded-run rescuer, which has its own person message on record', async () => {
      const { runId, itemId, branch, parentId } = await parkedAtRoundLimit();
      const rescuer = fake.addParent();
      personMessage(rescuer.id, parkedAt(itemId) + 60_000);
      fake.live.delete(parentId);

      await expect(coordinator.control({ action: 'land-anyway', itemId }, rescuer.id)).rejects.toThrow(/isn't a rescue action/);

      await expectStillParked(runId, itemId, branch);
    });

    it('refuses another session while the parent is alive', async () => {
      const { runId, itemId, branch, parentId } = await parkedAtRoundLimit();
      const other = fake.addParent();
      personMessage(other.id, parkedAt(itemId) + 60_000);

      await expect(coordinator.control({ action: 'land-anyway', itemId }, other.id)).rejects.toThrow(/Only the session that started this Plan Queue run/);

      await expectStillParked(runId, itemId, branch);
      expect(parentId).not.toBe(other.id);
    });

    it('a message that was typed before the park but sent after it does not count, because the typed time is what is checked', async () => {
      const { runId, itemId, branch, parentId } = await parkedAtRoundLimit();
      // Sent after the park (the registry records it now) but typed before it, while the session was busy.
      personMessage(parentId, parkedAt(itemId) - 1);

      await expect(coordinator.control({ action: 'land-anyway', itemId }, parentId)).rejects.toThrow(/before this item parked/);

      await expectStillParked(runId, itemId, branch);
    });
  });

  it('Discard deletes only the parked branch, and only on request', async () => {
    const { runId, itemId, branch } = await parkedAtRoundLimit();
    expect(git(['branch', '--list', branch])).not.toBe('');

    await coordinator.control({ action: 'discard-item', itemId });

    expect(git(['branch', '--list', branch])).toBe('');
    expect(coordinator.getRunDto(runId)!.items[0]).toMatchObject({ discardedBy: 'James', branchName: null });
    await expect(coordinator.control({ action: 'skip-item', itemId })).rejects.toThrow(/has not started/);
  });

  it('brings discarded work back, and refuses a job that was never discarded', async () => {
    const { runId, itemId, branch } = await parkedAtRoundLimit();
    const tip = git(['rev-parse', branch]);
    await expect(coordinator.control({ action: 'restore-discarded', itemId })).rejects.toThrow('Only a discarded job');

    await coordinator.control({ action: 'discard-item', itemId });
    expect(git(['branch', '--list', branch])).toBe('');
    await coordinator.control({ action: 'restore-discarded', itemId });

    expect(git(['rev-parse', branch])).toBe(tip);
    expect(coordinator.getRunDto(runId)!.items[0]).toMatchObject({ state: 'parked', branchName: branch, discardedAt: null, discardedBy: null });
    expect(git(['for-each-ref', 'refs/plan-queue/discarded/'])).toBe('');
  });

  it('lets another session cancel a run whose parent session is gone, and records who did it', async () => {
    writeDoc('docs/plans/2026-01-01-orphan_plan.md', '# Plan\n\n**Spec:** [spec](./2026-01-01-orphan_spec_planned.md)\n');
    const parent = fake.addParent();
    const rescuer = fake.addParent();
    fake.scripts.triage = never;
    const { run } = await coordinator.startRun({ parentInstanceId: parent.id, kind: 'plans' });
    await coordinator._whenSettledForTesting();
    store.upsertItem({ ...store.getItem(run.items[0].id)!, state: 'needs-answer', question: {
      question: 'May this campaign expand its scope?',
      options: [{ id: 'proceed', label: 'Approve' }, { id: 'skip', label: 'Leave it' }],
      decision: { kind: 'human-authority', reason: 'New scope requires approval.' },
    } });
    expect(coordinator.getRunDto(run.id)!.items[0].state).toBe('needs-answer');

    // While the parent lives, the run is still the parent's alone.
    await expect(coordinator.control({ action: 'cancel', runId: run.id }, rescuer.id)).rejects.toThrow(/Only the session that started/);

    fake.live.delete(parent.id);
    // A session the queue spawned can never rescue, and the rescue covers only adopt and cancel.
    fake.live.set('worker-other-run', { ...rescuer, id: 'worker-other-run', metadata: { planQueueRole: 'worker' } });
    await expect(coordinator.control({ action: 'cancel', runId: run.id }, 'worker-other-run')).rejects.toThrow(/Only the session that started/);
    await expect(coordinator.control({ action: 'pause', runId: run.id }, rescuer.id)).rejects.toThrow(/Use action "adopt" to take over/);
    await expect(coordinator.answer(run.items[0].id, { optionId: 'proceed' }, rescuer.id)).rejects.toThrow(/Only the session that started/);
    expect(coordinator.getRunDto(run.id)!.status).toBe('running');

    await coordinator.control({ action: 'cancel', runId: run.id }, rescuer.id);

    const cancelled = coordinator.getRunDto(run.id)!;
    expect(cancelled.status).toBe('cancelled');
    expect(cancelled.items[0].state).toBe('skipped');
    expect(cancelled.items[0].detail).toBe(
      `Run cancelled by session ${rescuer.id}, because the session that started the run (${parent.id}) no longer exists.`,
    );
    // Its documents are free again: a new run claims them.
    const next = await coordinator.startRun({ parentInstanceId: rescuer.id, kind: 'plans' });
    expect(next.excluded).toEqual([]);
    expect(next.run.items).toHaveLength(1);
  });

  it('lets another session discard a stranded run\'s parked item but never merge it without checks', async () => {
    const { runId, itemId, branch, parentId } = await parkedAtRoundLimit();
    const rescuer = fake.addParent();
    fake.live.delete(parentId);

    await expect(coordinator.control({ action: 'land-anyway', itemId }, rescuer.id)).rejects.toThrow(/Use action "adopt" to take over/);
    expect(git(['branch', '--list', branch])).not.toBe('');

    await coordinator.control({ action: 'discard-item', itemId }, rescuer.id);

    expect(git(['branch', '--list', branch])).toBe('');
    expect(coordinator.getRunDto(runId)!.items[0].discardedBy).toBe(`session ${rescuer.id}`);
  });

  it('surfaces a worker waiting for input as a question and resumes it on "continue"', async () => {
    setQuestionsToParent(true);
    planDoc('2026-01-01-alpha');
    const parent = fake.addParent();
    let asked = false;
    fake.scripts.worker = async (instance, message, f) => {
      if (!asked) {
        asked = true;
        f.say(instance, 'Should the retention period be 30 or 90 days?');
        f.setStatus(instance, 'waiting_for_input');
        return;
      }
      await implement(instance, message, f);
    };

    const { run } = await coordinator.startRun({ parentInstanceId: parent.id, kind: 'plans' });
    await vi.waitFor(() => {
      if (!coordinator.getRunDto(run.id)!.items[0].question) throw new Error('no question yet');
    }, { timeout: 15_000, interval: 25 });
    const item = coordinator.getRunDto(run.id)!.items[0];
    expect(item.question?.question).toContain('retention period');
    expect(item.question?.options.map((o) => o.id)).toEqual(['continue', 'park']);
    expect(fake.inputs.some((m) => m.instanceId === parent.id && m.message.includes(`item_id "${item.id}"`))).toBe(true);

    await coordinator.answer(item.id, { optionId: 'continue' });
    await waitForRun(run.id);
    expect(coordinator.getRunDto(run.id)!.items[0]).toMatchObject({ state: 'landed', question: null });
  });
});
