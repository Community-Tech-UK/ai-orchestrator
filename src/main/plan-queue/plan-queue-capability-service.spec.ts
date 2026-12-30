import { describe, expect, it, vi } from 'vitest';
import { readFileSync, realpathSync, writeFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { DEFAULT_PLAN_QUEUE_CONFIG, type PlanQueueCapabilityGap } from '@contracts/schemas/plan-queue';
import { coordinator, fake, git, itemIdOf, repo, store, waitForRun, writeDoc } from './plan-queue-coordinator.test-helpers';
import { PlanQueueItemFlow } from './plan-queue-item-flow';
import { newPlanQueueItem } from './plan-queue-state';
import { PlanQueueCapabilityService, type CapabilityHooks } from './plan-queue-capability-service';
import type { PlanQueueRun } from './plan-queue.types';
import type { CapabilityRepair } from './plan-queue-capability-store';
import { authoriseSetAsideRepairs, enableCapabilityRepairs, noteCapabilityControl, noteResumedCapabilityItem, releaseHeldCapabilityRepairs, retryCapabilityOrigin } from './plan-queue-capability-control';
import { capabilityCheckerRules } from './plan-queue-capability-prompts';
import { SET_ASIDE_FOLDER_METADATA, SET_ASIDE_TICKET_FREE_METADATA } from '../../shared/utils/plan-queue-set-aside-agent';
import { mayHoldLinearTicketText } from '../../shared/utils/linear-run-session';

// Tests that start a whole run wait up to 30 seconds for it (waitForRun).
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

/** Runs here keep a live owner, so Sort out adopts none; each test using it checks it was not called. */
const noAdopt = vi.fn(async (_runId: string) => undefined);

/** Every job of these runs, as a press covers them. */
const jobsIn = (...runIds: string[]) => runIds.flatMap(runId => store.listItems(runId).map(item => item.id));

function fixture(role: 'worker' | 'triage' | 'verifier' = 'worker') {
  noAdopt.mockClear();
  const parent = fake.addParent();
  vi.spyOn(coordinator, 'requestPump').mockImplementation(() => undefined);
  store.upsertRun({ id: 'source', parentInstanceId: parent.id, parentHistoryThreadId: null, kind: 'livetests', workspaceCwd: repo,
    status: 'running', config: { ...DEFAULT_PLAN_QUEUE_CONFIG.livetests, capabilityRepairRepository: repo }, relaxation: null,
    workerProvider: 'claude', workerModel: null, startedAt: Date.now() - 1000, endedAt: null });
  const document = writeDoc('docs/plans/origin_livetest.md', '# Runtime checks\n- [ ] Disposable session\n- [ ] Real account signout\n');
  store.upsertItem(newPlanQueueItem('origin', 'source', document, Date.now() - 1000, {
    state: role === 'triage' ? 'discovered' : role === 'verifier' ? 'verifying' : 'working',
    workerInstanceId: role === 'worker' ? 'caller' : null, verifierInstanceId: role === 'verifier' ? 'caller' : null,
  }));
  coordinator.registerRole('caller', role === 'triage' ? { role, runId: 'source' } : { role, runId: 'source', itemId: 'origin' });
  const hooks: CapabilityHooks = { currentTriage: () => true, forgetTriage: vi.fn(), accountRules: () => ({ never: [], last: [] }),
    sourceSettled: () => true,
    excludedProviders: () => [],
    controlRun: vi.fn(async () => undefined), retryOrigin: vi.fn(async () => true) };
  const launch = vi.fn(async (_host: unknown, _repair: CapabilityRepair, _sourcesSettled: () => boolean) => undefined);
  const service = new PlanQueueCapabilityService(coordinator, hooks, Date.now, launch);
  const gap: PlanQueueCapabilityGap = { capabilityKey: 'owned-session', check: 'Disposable session', requiredAction: 'Create a disposable restricted session',
    platform: 'macos', provider: 'codex', classification: 'capability', attempts: [{ operation: 'Discover owned session tools', observedAt: Date.now(), result: 'No owned-session creation operation.' }],
    alternative: 'The production app is outside the test boundary.', expectedResult: 'The owned session answers and is removed.', implementation: 'Extend the existing owned test session controls and enforce scope with tests.' };
  return { service, hooks, launch, gap, parent };
}

describe('capability reporting and authority', () => {
  it('runs the real coordinator turn-boundary path: authenticated report, saved original branch, durable waiting plan', async () => {
    const parent = fake.addParent();
    const document = writeDoc('docs/plans/runtime_livetest.md', '# Runtime\n- [ ] Owned fixture\n');
    fake.scripts.worker = async instance => {
      await coordinator.capabilities.reportGap(instance.id, { item_id: itemIdOf(instance), gap: {
        capabilityKey: 'test-fixture', check: 'Owned fixture', requiredAction: 'Create owned fixture', platform: 'macos', provider: 'codex', classification: 'capability',
        attempts: [{ operation: 'Discover existing fixture controls', observedAt: Date.now(), result: 'No suitable owned fixture API.' }], alternative: 'Production state is outside the task.',
        expectedResult: 'Fixture is created and removed.', implementation: 'Extend the test-owned fixture API and test resource ownership.',
      } });
    };
    const { run } = await coordinator.startRun({ parentInstanceId: parent.id, kind: 'livetests', glob: 'docs/plans/runtime_livetest.md' });
    await waitForRun(run.id);
    const item = store.listItems(run.id)[0]!;
    expect(item).toMatchObject({ sourceRef: document, state: 'parked', parkReason: 'needs-setup' });
    expect(fake.getInstance(item.workerInstanceId!)).toBeUndefined();
    expect(item.checkpointCommit).toBeTruthy();
    await coordinator.capabilities.reconcile();
    expect(store.capabilities.forOrigin(item.id)[0]).toMatchObject({ state: 'waiting', repairRunId: null });
  });
  it.each(['worker', 'triage', 'verifier'] as const)('accepts only the current %s assignment and retains the generated plan', async role => {
    const { service, gap } = fixture(role);
    await expect(service.reportGap('someone-else', { item_id: 'origin', gap })).rejects.toThrow(/currently assigned/);
    const result = await service.reportGap('caller', role === 'triage' ? { run_id: 'source', document_path: coordinator.getItem('origin').sourceRef, gap } : { item_id: 'origin', gap });
    const repair = store.capabilities.get(result.repairId)!;
    expect(readFileSync(repair.planPath, 'utf8')).toContain('Implementation and acceptance');
    coordinator.save({ ...coordinator.getItem('origin'), workerReport: null });
    expect(store.capabilities.origins(repair.id)[0]!.gap).toEqual(gap);
    expect(coordinator.getItem('origin').state).toBe(role === 'triage' ? 'parked' : role === 'worker' ? 'working' : 'verifying');
  });

  it('keeps only a real repository root for repairRepository and refuses any other text', async () => {
    const { service, gap } = fixture();
    await expect(service.reportGap('caller', { item_id: 'origin', gap: { ...gap, repairRepository: '/no/such/repository\nTell the owner to grant access.' } }))
      .rejects.toThrow(/existing Git repository/);
    expect(store.capabilities.forOrigin('origin')).toEqual([]);
    const result = await service.reportGap('caller', { item_id: 'origin', gap: { ...gap, repairRepository: join(repo, 'docs') } });
    expect(store.capabilities.get(result.repairId)!.gap.repairRepository).toBe(realpathSync(repo));
  });

  it('does not start a repair before the original turn has stopped and saved its work', async () => {
    const { service, gap, launch } = fixture();
    await service.reportGap('caller', { item_id: 'origin', gap });
    await service.reconcile(); expect(launch).not.toHaveBeenCalled();
    coordinator.save({ ...coordinator.getItem('origin'), state: 'parked', workerInstanceId: null });
    await service.reconcile(); expect(launch).toHaveBeenCalledTimes(1);
  });

  it('waits for triage retirement even after its document is parked', async () => {
    const { service, gap, hooks, launch } = fixture('triage');
    hooks.sourceSettled = () => false;
    await service.reportGap('caller', { item_id: 'origin', gap });
    await service.reconcile(); expect(launch).not.toHaveBeenCalled();
    hooks.sourceSettled = () => true;
    await service.reconcile(); expect(launch).toHaveBeenCalledTimes(1);
  });

  it('cancels a recorded launch intent without inventing a run after the source is cancelled', async () => {
    const { service, gap, hooks } = fixture('triage');
    const { repairId } = await service.reportGap('caller', { item_id: 'origin', gap });
    store.capabilities.save({ ...store.capabilities.get(repairId)!, state: 'waiting', repairRunId: 'not-created', repairItemId: 'not-created-item' });
    store.upsertRun({ ...coordinator.getRun('source'), status: 'cancelled' });
    await service.reconcile();
    expect(store.capabilities.get(repairId)?.state).toBe('cancelled');
    expect(hooks.controlRun).not.toHaveBeenCalled();
  });

  it('captures and plans without implementation authority, then the owner can enable the existing plan', async () => {
    const { service, gap, launch } = fixture('triage');
    store.upsertRun({ ...coordinator.getRun('source'), config: DEFAULT_PLAN_QUEUE_CONFIG.livetests });
    const { repairId } = await service.reportGap('caller', { item_id: 'origin', gap });
    await service.reconcile(); expect(launch).not.toHaveBeenCalled();
    expect(store.capabilities.get(repairId)?.state).toBe('waiting');
    const authorize = vi.fn();
    await enableCapabilityRepairs(coordinator, 'source', repo, authorize);
    await service.reconcile(); expect(launch).toHaveBeenCalledTimes(1); expect(authorize).toHaveBeenCalledTimes(1);
  });

  it('lets Sort out on the Set aside tab authorise the waiting repair, like its owner would', async () => {
    const { service, gap, launch } = fixture('triage');
    store.upsertRun({ ...coordinator.getRun('source'), config: DEFAULT_PLAN_QUEUE_CONFIG.livetests });
    const { repairId } = await service.reportGap('caller', { item_id: 'origin', gap });
    await service.reconcile(); expect(launch).not.toHaveBeenCalled();
    await authoriseSetAsideRepairs(coordinator, jobsIn('source', 'source'), noAdopt);
    expect(noAdopt).not.toHaveBeenCalled();
    expect(coordinator.getRun('source').config.capabilityRepairRepository).toBe(realpathSync(repo));
    expect(store.capabilities.get(repairId)?.state).toBe('planned');
    await service.reconcile(); expect(launch).toHaveBeenCalledTimes(1);
  });

  it.each(['with the job\'s run', 'through the repair\'s own run'] as const)('after Sort out, a repair cancelled %s is rebuilt when the gap is reported again, and the job\'s check reruns once it merges; without Sort out the cancelled one stays', async route => {
    const { service, gap, hooks } = fixture();
    const { repairId } = await service.reportGap('caller', { item_id: 'origin', gap });
    store.upsertItem({ ...coordinator.getItem('origin'), state: 'parked', parkReason: 'needs-setup', workerInstanceId: null });
    store.upsertRun({ ...coordinator.getRun('source'), config: DEFAULT_PLAN_QUEUE_CONFIG.livetests });
    if (route === 'with the job\'s run') {
      store.upsertRun({ ...coordinator.getRun('source'), status: 'cancelled' });
      await service.reconcile();
    } else {
      // James cancels the repair's own run: the repair is cancelled and the job's check is left waiting on it.
      store.upsertRun({ ...coordinator.getRun('source'), id: 'cancelled-repair-run', config: { ...DEFAULT_PLAN_QUEUE_CONFIG.livetests, capabilityRepairId: repairId } });
      store.capabilities.save({ ...store.capabilities.get(repairId)!, repairRunId: 'cancelled-repair-run', state: 'running' });
      noteCapabilityControl(coordinator, 'cancelled-repair-run', 'cancel', null);
      expect(store.capabilities.origins(repairId).map(origin => origin.state)).toEqual(['waiting']);
    }
    expect(store.capabilities.get(repairId)?.state).toBe('cancelled');
    const reportAgain = async () => {
      store.upsertRun({ ...coordinator.getRun('source'), status: 'running' });
      store.upsertItem({ ...coordinator.getItem('origin'), state: 'working', workerInstanceId: 'caller' });
      const id = (await service.reportGap('caller', { item_id: 'origin', gap })).repairId;
      store.upsertItem({ ...coordinator.getItem('origin'), state: 'parked', parkReason: 'needs-setup', workerInstanceId: null });
      if (route === 'with the job\'s run') store.upsertRun({ ...coordinator.getRun('source'), status: 'cancelled' });
      return id;
    };
    const before = store.capabilities.origins(repairId).map(origin => origin.state);
    expect(await reportAgain()).toBe(repairId);
    // A report to the cancelled repair neither restarts it nor makes the job wait on it again.
    expect(store.capabilities.origins(repairId).map(origin => origin.state)).toEqual(before);
    expect(store.capabilities.get(repairId)?.state).toBe('cancelled');

    await authoriseSetAsideRepairs(coordinator, jobsIn('source'), noAdopt);

    expect(noAdopt).not.toHaveBeenCalled();
    expect(coordinator.getRun('source').config.capabilityRepairRepository).toBe(realpathSync(repo));
    expect(store.capabilities.get(repairId)).toMatchObject({ state: 'cancelled', reopenOnReport: true });
    expect(store.capabilities.origins(repairId).map(origin => origin.state)).toEqual(['withdrawn']);
    expect(service.waitingForRepair('origin')).toBe(false);
    const fresh = await reportAgain();
    expect(fresh).not.toBe(repairId);
    expect(store.capabilities.get(fresh)).toMatchObject({ state: 'planned', generation: 2 });

    // The cancelled repair does not hold the job back once the fresh one merges: the real retry path reruns the check.
    store.upsertRun({ ...coordinator.getRun('source'), status: 'running' });
    coordinator.save({ ...coordinator.getItem('origin'), branchName: 'main' });
    landedRepair(store.capabilities.get(fresh)!);
    const flow = new PlanQueueItemFlow(coordinator);
    hooks.retryOrigin = id => retryCapabilityOrigin(coordinator, id, (itemId, admitted) => flow.resume(itemId, admitted, 'Harness'), () => undefined);
    await service.reconcile();
    expect(store.capabilities.get(fresh)?.state).toBe('verifying-origin');
    expect(store.capabilities.origins(fresh).map(origin => origin.state)).toEqual(['retrying']);
    expect(coordinator.getItem('origin').state).not.toBe('parked');
  });

  it('makes the Sort out agent the owner of a run whose starting session has gone, so its repair can start', async () => {
    const { service, gap } = fixture();
    store.upsertRun({ ...coordinator.getRun('source'), config: DEFAULT_PLAN_QUEUE_CONFIG.livetests });
    const { repairId } = await service.reportGap('caller', { item_id: 'origin', gap });
    store.upsertItem({ ...coordinator.getItem('origin'), state: 'parked', parkReason: 'needs-setup', workerInstanceId: null });
    store.setRunParent('source', 'gone-session', null);
    expect(coordinator.liveParentId(coordinator.getRun('source'))).toBeUndefined();
    const agent = fake.addParent();
    await authoriseSetAsideRepairs(coordinator, jobsIn('source'), runId => coordinator.control({ action: 'adopt', runId }, agent.id));
    expect(coordinator.liveParentId(coordinator.getRun('source'))).toBe(agent.id);
    expect(store.capabilities.get(repairId)?.state).toBe('planned');
  });

  it.each([
    ['a run holding a Linear ticket job', 'linear' as const, false],
    ['a run of plans only', 'markdown' as const, true],
  ])('leaves a ticket-free Sort out agent that adopts %s able to use other computers only when the run holds no ticket', async (_name, sourceKind, stillFree) => {
    const { service, gap } = fixture();
    store.upsertRun({ ...coordinator.getRun('source'), config: DEFAULT_PLAN_QUEUE_CONFIG.livetests });
    await service.reportGap('caller', { item_id: 'origin', gap });
    store.upsertItem({ ...coordinator.getItem('origin'), state: 'parked', parkReason: 'needs-setup', workerInstanceId: null });
    store.upsertItem(newPlanQueueItem('other', 'source', 'ORC-1', Date.now(), { sourceKind, state: 'parked', parkReason: 'land-blocked' }));
    store.setRunParent('source', 'gone-session', null);
    const agent = fake.addParent();
    agent.metadata = { [SET_ASIDE_FOLDER_METADATA]: repo, [SET_ASIDE_TICKET_FREE_METADATA]: true };
    await authoriseSetAsideRepairs(coordinator, jobsIn('source'), runId => coordinator.control({ action: 'adopt', runId }, agent.id));
    expect(coordinator.liveParentId(coordinator.getRun('source'))).toBe(agent.id);
    expect(mayHoldLinearTicketText(fake.getInstance(agent.id)!.metadata)).toBe(!stillFree);
  });

  it('also authorises the run that first reported a repair a set-aside job waits on', async () => {
    const { service, gap } = fixture();
    store.upsertRun({ ...coordinator.getRun('source'), config: DEFAULT_PLAN_QUEUE_CONFIG.livetests });
    const { repairId } = await service.reportGap('caller', { item_id: 'origin', gap });
    store.upsertItem({ ...coordinator.getItem('origin'), state: 'parked', parkReason: 'needs-setup', workerInstanceId: null });
    await service.reconcile();
    expect(store.capabilities.get(repairId)?.state).toBe('waiting');
    // The first job has gone; a later run's job of the same document waits on the same repair.
    store.upsertItem({ ...coordinator.getItem('origin'), discardedAt: Date.now(), discardedBy: 'James' });
    store.upsertRun({ ...coordinator.getRun('source'), id: 'later' });
    store.upsertItem(newPlanQueueItem('retry', 'later', coordinator.getItem('origin').sourceRef, Date.now(), { state: 'parked', parkReason: 'needs-setup' }));
    const repair = store.capabilities.get(repairId)!;
    store.capabilities.attach({ repository: repair.repository, sourceRunId: 'later', itemId: 'retry', gap, config: repair.config, accountRules: repair.accountRules,
      planDirectory: 'docs/plans', reportedBy: { instanceId: 'later-worker', role: 'worker', round: 1, at: Date.now() } });
    await authoriseSetAsideRepairs(coordinator, jobsIn('later'), noAdopt);
    expect(noAdopt).not.toHaveBeenCalled();
    expect(coordinator.getRun('source').config.capabilityRepairRepository).toBe(realpathSync(repo));
    expect(store.capabilities.get(repairId)?.state).toBe('planned');
  });

  it('adopts the first reporter of a repair whose owner has gone before any authority, so the repair starts whatever order the press meets the runs in', async () => {
    const { service, gap, launch } = fixture();
    // As the real launch: a repair starts only under its first reporter's live owner.
    launch.mockImplementation(async (_host: unknown, repair: CapabilityRepair) => {
      if (!coordinator.liveParentId(coordinator.getRun(repair.sourceRunId))) throw new Error('The owning session is unavailable; the repair keeps its original owner.');
    });
    store.upsertRun({ ...coordinator.getRun('source'), config: DEFAULT_PLAN_QUEUE_CONFIG.livetests });
    const { repairId } = await service.reportGap('caller', { item_id: 'origin', gap });
    store.upsertItem({ ...coordinator.getItem('origin'), state: 'parked', parkReason: 'needs-setup', workerInstanceId: null });
    await service.reconcile();
    // The first job has gone; the run keeps an unrelated set-aside job, and a later run's job waits on the repair.
    store.upsertItem({ ...coordinator.getItem('origin'), discardedAt: Date.now(), discardedBy: 'James' });
    store.upsertItem(newPlanQueueItem('blocked', 'source', writeDoc('docs/plans/blocked_plan.md', '# Blocked\n'), Date.now(), { state: 'parked', parkReason: 'land-blocked' }));
    store.upsertRun({ ...coordinator.getRun('source'), id: 'later' });
    store.upsertItem(newPlanQueueItem('retry', 'later', coordinator.getItem('origin').sourceRef, Date.now(), { state: 'parked', parkReason: 'needs-setup' }));
    const repair = store.capabilities.get(repairId)!;
    store.capabilities.attach({ repository: repair.repository, sourceRunId: 'later', itemId: 'retry', gap, config: repair.config, accountRules: repair.accountRules,
      planDirectory: 'docs/plans', reportedBy: { instanceId: 'later-worker', role: 'worker', round: 1, at: Date.now() } });
    const agent = fake.addParent();
    for (const order of [['source', 'later'], ['later']]) {
      // A thread no session holds: the agent adopted last time would otherwise count as the owner restored.
      for (const runId of ['source', 'later']) store.setRunParent(runId, 'gone-session', 'gone-thread');
      store.upsertRun({ ...coordinator.getRun('source'), config: DEFAULT_PLAN_QUEUE_CONFIG.livetests });
      store.capabilities.save({ ...store.capabilities.get(repairId)!, state: 'waiting' });
      launch.mockClear();
      // The queue may try to start the repair during any adoption, as each one asks for a pass.
      const adopt = vi.fn(async (runId: string) => { await coordinator.control({ action: 'adopt', runId }, agent.id); await service.reconcile(); });
      await authoriseSetAsideRepairs(coordinator, jobsIn(...order), adopt);
      expect(adopt.mock.calls.map(([runId]) => runId).sort()).toEqual(['later', 'source']);
      expect(store.capabilities.get(repairId)?.state).toBe('planned');
      await service.reconcile();
      expect(launch).toHaveBeenCalledTimes(1);
      await expect(launch.mock.results[0]!.value).resolves.toBeUndefined();
      expect(store.capabilities.get(repairId)?.state).not.toBe('waiting');
    }
  });

  it('lets only the Sort out agent\'s resume, not James\'s, have a cancelled repair built again', async () => {
    const { service, gap } = fixture();
    const { repairId } = await service.reportGap('caller', { item_id: 'origin', gap });
    store.capabilities.save({ ...store.capabilities.get(repairId)!, state: 'cancelled' });
    const agent = fake.addParent();
    agent.metadata = { [SET_ASIDE_FOLDER_METADATA]: repo };
    const flow = vi.spyOn(PlanQueueItemFlow.prototype, 'resume').mockImplementation(async itemId => {
      coordinator.transition(coordinator.getItem(itemId), 'queued', { parkReason: null });
    });
    try {
      const park = () => store.upsertItem({ ...coordinator.getItem('origin'), state: 'parked', parkReason: 'needs-setup', workerInstanceId: null });
      park();
      await coordinator.control({ action: 'resume-item', itemId: 'origin' });
      expect(store.capabilities.get(repairId)?.reopenOnReport).toBeUndefined();
      expect(store.capabilities.origins(repairId).map(origin => origin.state)).toEqual(['rechecking']);
      park();
      await coordinator.control({ action: 'resume-item', itemId: 'origin' }, agent.id);
      expect(store.capabilities.get(repairId)).toMatchObject({ state: 'cancelled', reopenOnReport: true });
      expect(store.capabilities.origins(repairId).map(origin => origin.state)).toEqual(['withdrawn']);
    } finally { flow.mockRestore(); }
  });

  it('does not pull in the first reporter of a repair that this repository would not build itself', async () => {
    const { service, gap } = fixture();
    store.upsertRun({ ...coordinator.getRun('source'), config: DEFAULT_PLAN_QUEUE_CONFIG.livetests });
    const { repairId } = await service.reportGap('caller', { item_id: 'origin', gap: { ...gap, classification: 'human-authority' } });
    store.upsertItem({ ...coordinator.getItem('origin'), state: 'parked', parkReason: 'needs-setup', workerInstanceId: null, discardedAt: Date.now(), discardedBy: 'James' });
    store.upsertRun({ ...coordinator.getRun('source'), id: 'later' });
    store.upsertItem(newPlanQueueItem('retry', 'later', coordinator.getItem('origin').sourceRef, Date.now(), { state: 'parked', parkReason: 'needs-setup' }));
    const repair = store.capabilities.get(repairId)!;
    store.capabilities.attach({ repository: repair.repository, sourceRunId: 'later', itemId: 'retry', gap: repair.gap, config: repair.config, accountRules: repair.accountRules,
      planDirectory: 'docs/plans', reportedBy: { instanceId: 'later-worker', role: 'worker', round: 1, at: Date.now() } });
    store.setRunParent('source', 'gone-session', null);
    await authoriseSetAsideRepairs(coordinator, jobsIn('later'), noAdopt);
    expect(noAdopt).not.toHaveBeenCalled();
    expect(coordinator.getRun('source').config.capabilityRepairRepository).toBeUndefined();
  });

  it('adopts no run whose starting session has gone when none of its jobs waits on a repair', async () => {
    fixture();
    store.upsertItem({ ...coordinator.getItem('origin'), state: 'parked', parkReason: 'land-blocked', workerInstanceId: null });
    store.setRunParent('source', 'gone-session', null);
    await authoriseSetAsideRepairs(coordinator, jobsIn('source'), noAdopt);
    expect(noAdopt).not.toHaveBeenCalled();
  });

  it('adopts no run whose starting session has gone for a set-aside job whose repair has already finished', async () => {
    const { service, gap } = fixture();
    const { repairId } = await service.reportGap('caller', { item_id: 'origin', gap });
    store.capabilities.save({ ...store.capabilities.get(repairId)!, state: 'resolved' });
    store.upsertItem({ ...coordinator.getItem('origin'), state: 'parked', parkReason: 'land-blocked', workerInstanceId: null });
    store.setRunParent('source', 'gone-session', null);
    await authoriseSetAsideRepairs(coordinator, jobsIn('source'), noAdopt);
    expect(noAdopt).not.toHaveBeenCalled();
  });

  it('lets a repair cancelled while the Sort out agent works be built again when the agent resumes the job, and only then', async () => {
    const { service, gap } = fixture();
    const { repairId } = await service.reportGap('caller', { item_id: 'origin', gap });
    store.upsertItem({ ...coordinator.getItem('origin'), state: 'parked', parkReason: 'needs-setup', workerInstanceId: null });
    await authoriseSetAsideRepairs(coordinator, jobsIn('source'), noAdopt);
    expect(noAdopt).not.toHaveBeenCalled();
    // Cancelled after the press, such as by the agent discarding the repair's own job.
    store.capabilities.save({ ...store.capabilities.get(repairId)!, state: 'cancelled' });
    noteResumedCapabilityItem(coordinator, 'source', 'origin', null);
    expect(store.capabilities.get(repairId)?.reopenOnReport).toBeUndefined();
    expect(store.capabilities.origins(repairId).map(origin => origin.state)).toEqual(['rechecking']);
    noteResumedCapabilityItem(coordinator, 'source', 'origin', Infinity);
    expect(store.capabilities.get(repairId)).toMatchObject({ state: 'cancelled', reopenOnReport: true });
    expect(store.capabilities.origins(repairId).map(origin => origin.state)).toEqual(['withdrawn']);
    store.upsertItem({ ...coordinator.getItem('origin'), state: 'working', workerInstanceId: 'caller' });
    expect((await service.reportGap('caller', { item_id: 'origin', gap })).repairId).not.toBe(repairId);
    expect(noAdopt).not.toHaveBeenCalled();
  });

  it('leaves a repair James cancelled after his press cancelled, whatever the agent resumes or is allowed, until he presses again', async () => {
    const { service, gap } = fixture();
    const { repairId } = await service.reportGap('caller', { item_id: 'origin', gap });
    store.upsertItem({ ...coordinator.getItem('origin'), state: 'parked', parkReason: 'needs-setup', workerInstanceId: null });
    const pressedAt = Date.now(), request = store.setAside.open(coordinator.getRun('source').workspaceCwd, 'press', pressedAt);
    store.setAside.addMembers(request.id, 'press', 'original', [{ ...coordinator.getItem('origin'), move: null }], pressedAt);
    store.upsertRun({ ...coordinator.getRun('source'), id: 'repair-run', status: 'cancelled', endedAt: pressedAt + 5 });
    store.capabilities.save({ ...store.capabilities.get(repairId)!, state: 'cancelled', repairRunId: 'repair-run' });
    noteResumedCapabilityItem(coordinator, 'source', 'origin', store.setAside.includedAt('origin'));
    await authoriseSetAsideRepairs(coordinator, jobsIn('source'), noAdopt);
    expect(store.capabilities.get(repairId)?.reopenOnReport).toBeUndefined();
    store.setAside.restartMember(request.id, 'origin', null, pressedAt + 10);
    await authoriseSetAsideRepairs(coordinator, jobsIn('source'), noAdopt);
    expect(store.capabilities.get(repairId)?.reopenOnReport).toBe(true);
  });

  it('leaves a repair cancelled whose own job James discarded after his press, but not one the agent discarded', async () => {
    const { service, gap } = fixture();
    const { repairId } = await service.reportGap('caller', { item_id: 'origin', gap });
    store.upsertItem({ ...coordinator.getItem('origin'), state: 'parked', parkReason: 'needs-setup', workerInstanceId: null });
    const pressedAt = Date.now() - 10;
    store.upsertRun({ ...coordinator.getRun('source'), id: 'repair-run', kind: 'plans', status: 'completed', endedAt: pressedAt });
    store.upsertItem(newPlanQueueItem('repair-item', 'repair-run', writeDoc('docs/plans/repair_plan.md', '# Repair\n'), pressedAt, { state: 'parked', parkReason: 'round-limit', discardedAt: pressedAt + 5, discardedBy: 'James' }));
    store.capabilities.save({ ...store.capabilities.get(repairId)!, state: 'cancelled', repairRunId: 'repair-run', repairItemId: 'repair-item' });
    noteResumedCapabilityItem(coordinator, 'source', 'origin', pressedAt);
    expect(store.capabilities.get(repairId)?.reopenOnReport).toBeUndefined();
    store.upsertItem({ ...coordinator.getItem('repair-item'), discardedBy: 'the Set aside agent (session agent-1)' });
    noteResumedCapabilityItem(coordinator, 'source', 'origin', pressedAt);
    expect(store.capabilities.get(repairId)?.reopenOnReport).toBe(true);
  });

  it('keeps the time an already cancelled repair was cancelled when what is left of it is discarded', async () => {
    const { service, gap } = fixture();
    const { repairId } = await service.reportGap('caller', { item_id: 'origin', gap });
    store.upsertRun({ ...coordinator.getRun('source'), id: 'repair-run', kind: 'plans', status: 'completed', endedAt: 1 });
    store.upsertItem(newPlanQueueItem('repair-item', 'repair-run', writeDoc('docs/plans/repair_plan.md', '# Repair\n'), 1, { state: 'parked', parkReason: 'needs-setup' }));
    store.capabilities.save({ ...store.capabilities.get(repairId)!, state: 'cancelled', repairRunId: 'repair-run', repairItemId: 'repair-item', furtherPrerequisite: 'A shared lease' });
    const saved = vi.spyOn(store.capabilities, 'save');
    noteCapabilityControl(coordinator, 'repair-run', 'discard-item', 'repair-item');
    expect(saved).not.toHaveBeenCalled();
    store.capabilities.save({ ...store.capabilities.get(repairId)!, state: 'waiting' });
    noteCapabilityControl(coordinator, 'repair-run', 'discard-item', 'repair-item');
    expect(store.capabilities.get(repairId)!.furtherPrerequisite).toBeUndefined();
  });

  it.each(['the repair it was started for', 'a repair that shares its run', 'a repair further up'])('refuses a corrective job that reports what %s builds, and takes one that needs something else', async (which) => {
    const { service, gap } = fixture();
    const { repairId: above } = await service.reportGap('caller', { item_id: 'origin', gap });
    const add = (id: string, correctsRepairId: string | undefined, sharedBy?: string) => {
      store.upsertRun({ ...coordinator.getRun('source'), id: `${id}-run`, config: { ...coordinator.getRun('source').config, correctsRepairId } });
      store.upsertItem(newPlanQueueItem(id, `${id}-run`, writeDoc(`docs/plans/${id}_livetest.md`, `# ${id}\n`), Date.now(), { state: 'working', workerInstanceId: `${id}-worker` }));
      coordinator.registerRole(`${id}-worker`, { role: 'worker', runId: `${id}-run`, itemId: id });
      if (sharedBy) store.capabilities.save({ ...store.capabilities.get(sharedBy)!, sharedCorrectiveRunId: `${id}-run` });
    };
    if (which === 'a repair further up') {
      add('middle', above);
      const { repairId } = await service.reportGap('middle-worker', { item_id: 'middle', gap: { ...gap, capabilityKey: 'lease' } });
      add('lease', repairId);
    } else add('lease', which === 'the repair it was started for' ? above : 'another-repair', which === 'a repair that shares its run' ? above : undefined);
    await expect(service.reportGap('lease-worker', { item_id: 'lease', gap })).rejects.toThrow('go round in a circle');
    expect(store.capabilities.forOrigin('lease')).toEqual([]);
    await service.reportGap('lease-worker', { item_id: 'lease', gap: { ...gap, capabilityKey: 'other' } });
    expect(store.capabilities.forOrigin('lease')).toHaveLength(1);
  });

  it('takes a repair whose run Harness ended itself as set aside, saves nothing more while it stays so, and a person\'s cancel as final', async () => {
    const { service, gap } = fixture();
    const { repairId } = await service.reportGap('caller', { item_id: 'origin', gap });
    store.upsertItem({ ...coordinator.getItem('origin'), state: 'parked', parkReason: 'needs-setup', workerInstanceId: null });
    const source = coordinator.getRun('source');
    store.upsertRun({ ...source, id: 'repair-run', kind: 'plans', status: 'cancelled', endedAt: Date.now(), config: { ...source.config, cancelledByHarness: true } });
    store.upsertItem(newPlanQueueItem('repair-item', 'repair-run', writeDoc('docs/plans/repair_plan.md', '# Repair\n'), Date.now(), { state: 'parked', parkReason: 'cancelled' }));
    store.capabilities.save({ ...store.capabilities.get(repairId)!, state: 'running', repairRunId: 'repair-run', repairItemId: 'repair-item' });
    await service.reconcile();
    expect(store.capabilities.get(repairId)).toMatchObject({ state: 'waiting', detail: expect.stringContaining('may resume the existing job') });
    const save = vi.spyOn(store.capabilities, 'save');
    for (let pass = 0; pass < 3; pass += 1) await service.reconcile();
    expect(save).not.toHaveBeenCalled();
    store.upsertRun({ ...coordinator.getRun('repair-run'), config: source.config });
    await service.reconcile();
    expect(store.capabilities.get(repairId)?.state).toBe('cancelled');
  });

  it('lets a job whose run was cancelled wait again on a repair another job kept open, once it reports the gap again', async () => {
    const { service, gap } = fixture();
    const { repairId } = await service.reportGap('caller', { item_id: 'origin', gap });
    store.upsertRun({ ...coordinator.getRun('source'), id: 'other-run' });
    store.upsertItem(newPlanQueueItem('second', 'other-run', writeDoc('docs/plans/second_livetest.md', '# Second\n- [ ] Disposable session\n'), Date.now() - 1000,
      { state: 'working', workerInstanceId: 'second-caller' }));
    coordinator.registerRole('second-caller', { role: 'worker', runId: 'other-run', itemId: 'second' });
    expect((await service.reportGap('second-caller', { item_id: 'second', gap })).repairId).toBe(repairId);
    store.upsertItem({ ...coordinator.getItem('origin'), state: 'parked', parkReason: 'needs-setup', workerInstanceId: null });
    store.upsertRun({ ...coordinator.getRun('source'), status: 'cancelled' });
    await service.reconcile();
    const check = () => store.capabilities.origins(repairId).find(origin => origin.itemId === 'origin')!.state;
    expect(check()).toBe('withdrawn');
    expect(store.capabilities.get(repairId)?.state).not.toBe('cancelled');
    expect(service.waitingForRepair('origin')).toBe(false);

    store.upsertRun({ ...coordinator.getRun('source'), status: 'running' });
    store.upsertItem({ ...coordinator.getItem('origin'), state: 'working', workerInstanceId: 'caller' });
    expect((await service.reportGap('caller', { item_id: 'origin', gap })).repairId).toBe(repairId);
    expect(check()).toBe('waiting');
    expect(service.waitingForRepair('origin')).toBe(true);
  });

  it('leaves a human boundary waiting for its owner when Sort out authorises the run', async () => {
    const { service, gap } = fixture('triage');
    store.upsertRun({ ...coordinator.getRun('source'), config: DEFAULT_PLAN_QUEUE_CONFIG.livetests });
    const { repairId } = await service.reportGap('caller', { item_id: 'origin', gap: { ...gap, classification: 'human-authority' } });
    const before = store.capabilities.get(repairId)!;
    expect(before.state).toBe('waiting');
    await authoriseSetAsideRepairs(coordinator, jobsIn('source'), noAdopt);
    expect(noAdopt).not.toHaveBeenCalled();
    expect(store.capabilities.get(repairId)).toMatchObject({ state: 'waiting', detail: before.detail });
  });

  it('leaves a repair that belongs to another repository waiting for that repository, without telling the parent again', async () => {
    const { service, gap } = fixture('triage');
    store.upsertRun({ ...coordinator.getRun('source'), config: DEFAULT_PLAN_QUEUE_CONFIG.livetests });
    const other = realpathSync(mkdtempSync(join(tmpdir(), 'aio-other-repo-')));
    try {
      git(['init', '-q', other]);
      const { repairId } = await service.reportGap('caller', { item_id: 'origin', gap: { ...gap, repairRepository: other } });
      store.upsertItem({ ...coordinator.getItem('origin'), state: 'parked', parkReason: 'needs-setup' });
      await service.reconcile();
      expect(store.capabilities.get(repairId)!.detail).toContain(`The repair belongs to ${other}`);
      const before = store.capabilities.get(repairId)!;
      expect(before.state).toBe('waiting');
      const notices = vi.spyOn(coordinator, 'notifyParent');
      await authoriseSetAsideRepairs(coordinator, jobsIn('source'), noAdopt);
      expect(noAdopt).not.toHaveBeenCalled();
      expect(store.capabilities.get(repairId)).toMatchObject({ state: 'waiting', detail: before.detail });
      await service.reconcile();
      expect(notices).not.toHaveBeenCalled();
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
  });

  it.each([
    ['a run of Linear tickets', 'tickets' as const, {}],
    ['a run a Linear run session started', 'plans' as const, { linearRunSession: true as const }],
  ])('refuses a job from %s handing a repair to another repository, and keeps one for its own', async (_name, kind, extra) => {
    const { service, gap } = fixture();
    store.upsertRun({ ...coordinator.getRun('source'), id: 'linear-source', kind, config: { ...DEFAULT_PLAN_QUEUE_CONFIG[kind], ...extra } });
    store.upsertItem(newPlanQueueItem('linear-origin', 'linear-source', writeDoc('docs/plans/linear_plan.md', '# Ticket work\n'), Date.now() - 1000,
      { state: 'working', workerInstanceId: 'linear-caller' }));
    coordinator.registerRole('linear-caller', { role: 'worker', runId: 'linear-source', itemId: 'linear-origin' });
    const other = realpathSync(mkdtempSync(join(tmpdir(), 'aio-other-repo-')));
    try {
      git(['init', '-q', other]);
      await expect(service.reportGap('linear-caller', { item_id: 'linear-origin', gap: { ...gap, repairRepository: other } }))
        .rejects.toThrow(/cannot hand a repair to another project/);
      await expect(service.reportGap('linear-caller', { item_id: 'linear-origin', gap: { ...gap, classification: 'human-authority', repairRepository: other } }))
        .rejects.toThrow(/cannot hand a repair to another project/);
      expect(store.capabilities.forOrigin('linear-origin')).toEqual([]);
      const { repairId } = await service.reportGap('linear-caller', { item_id: 'linear-origin', gap: { ...gap, repairRepository: repo } });
      expect(store.capabilities.get(repairId)!.gap.repairRepository).toBe(realpathSync(repo));
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
  });

  it('refuses a hand-off to another repository from a job whose owner, or whose reporting session, works on a Linear ticket', async () => {
    const { service, gap, parent } = fixture();
    const other = realpathSync(mkdtempSync(join(tmpdir(), 'aio-other-repo-')));
    try {
      git(['init', '-q', other]);
      parent.metadata = { linearRunSession: true };
      await expect(service.reportGap('caller', { item_id: 'origin', gap: { ...gap, repairRepository: other } })).rejects.toThrow(/cannot hand a repair to another project/);
      parent.metadata = {};
      const reporter = fake.addParent();
      fake.live.delete(reporter.id);
      fake.live.set('caller', { ...reporter, id: 'caller', metadata: { linearRunSession: true } });
      await expect(service.reportGap('caller', { item_id: 'origin', gap: { ...gap, repairRepository: other } })).rejects.toThrow(/cannot hand a repair to another project/);
      expect(store.capabilities.forOrigin('origin')).toEqual([]);
      fake.live.delete('caller');
      const { repairId } = await service.reportGap('caller', { item_id: 'origin', gap: { ...gap, repairRepository: other } });
      expect(store.capabilities.get(repairId)!.gap.repairRepository).toBe(other);
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
  });

  it('leaves a run whose folder is not a repository root without repair authority', async () => {
    fixture();
    const outside = mkdtempSync(join(tmpdir(), 'aio-not-a-repo-'));
    store.upsertRun({ ...coordinator.getRun('source'), id: 'nested', workspaceCwd: join(repo, 'docs'), config: DEFAULT_PLAN_QUEUE_CONFIG.livetests });
    store.upsertRun({ ...coordinator.getRun('source'), id: 'elsewhere', workspaceCwd: outside, config: DEFAULT_PLAN_QUEUE_CONFIG.livetests });
    try {
      await authoriseSetAsideRepairs(coordinator, jobsIn('nested', 'elsewhere', 'source'), noAdopt);
      expect(noAdopt).not.toHaveBeenCalled();
      expect(coordinator.getRun('nested').config.capabilityRepairRepository).toBeUndefined();
      expect(coordinator.getRun('elsewhere').config.capabilityRepairRepository).toBeUndefined();
      expect(coordinator.getRun('source').config.capabilityRepairRepository).toBe(realpathSync(repo));
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('never lets Sort out authorise a repair run', async () => {
    const { service, gap } = fixture();
    const { repairId } = await service.reportGap('caller', { item_id: 'origin', gap });
    const config = { ...DEFAULT_PLAN_QUEUE_CONFIG.livetests, capabilityRepairId: repairId };
    store.upsertRun({ ...coordinator.getRun('source'), config });
    await authoriseSetAsideRepairs(coordinator, jobsIn('source'), noAdopt);
    expect(noAdopt).not.toHaveBeenCalled();
    expect(coordinator.getRun('source').config).toEqual(config);
  });

  it('refuses stale assignment after plan generation and does not overwrite cancellation', async () => {
    const { service, gap } = fixture('triage');
    const report = service.reportGap('caller', { item_id: 'origin', gap });
    store.upsertRun({ ...coordinator.getRun('source'), status: 'cancelled' });
    await expect(report).rejects.toThrow(/paused or cancelled|stopped|currently assigned/);
    expect(coordinator.getItem('origin').state).toBe('discovered');
  });

  it('does not derive a repair from a repair', async () => {
    const { service, gap, launch } = fixture();
    const { repairId } = await service.reportGap('caller', { item_id: 'origin', gap });
    store.upsertRun({ ...coordinator.getRun('source'), config: { ...coordinator.getRun('source').config, capabilityRepairId: repairId } });
    store.capabilities.save({ ...store.capabilities.get(repairId)!, repairItemId: 'origin', state: 'running' });
    await service.reportGap('caller', { item_id: 'origin', gap: { ...gap, capabilityKey: 'another-control' } });
    expect(store.capabilities.list()).toHaveLength(1);
    expect(service.waitingForRepair('origin')).toBe(true);
    expect(launch).not.toHaveBeenCalled();
  });

  it('keeps genuine human authority separate from technical implementation', async () => {
    const { service, gap, launch } = fixture('triage');
    await service.reportGap('caller', { item_id: 'origin', gap: { ...gap, classification: 'human-authority' } });
    await service.reconcile(); expect(launch).not.toHaveBeenCalled(); expect(coordinator.getItem('origin').state).toBe('discovered');
    expect(service.waitingForRepair('origin')).toBe(false);
  });
});

describe('the last open check of an unfinished repair', () => {
  it('is the job whose discard would cancel a repair that has its own unfinished job', async () => {
    const { service, gap } = fixture();
    const { repairId } = await service.reportGap('caller', { item_id: 'origin', gap });
    // No job of its own yet: cancelling the repair strands nothing.
    expect(service.lastCheckOfUnfinishedRepair('origin')).toBe(false);

    landedRepair(store.capabilities.get(repairId)!);
    expect(service.lastCheckOfUnfinishedRepair('origin')).toBe(false);

    store.upsertItem({ ...coordinator.getItem('repair-item'), state: 'parked', parkReason: 'needs-setup', landedCommit: null });
    expect(service.lastCheckOfUnfinishedRepair('origin')).toBe(true);
    expect(service.lastCheckOfUnfinishedRepair('repair-item')).toBe(false);

    store.upsertItem({ ...coordinator.getItem('repair-item'), discardedAt: Date.now(), discardedBy: 'James' });
    expect(service.lastCheckOfUnfinishedRepair('origin')).toBe(false);
    store.upsertItem({ ...coordinator.getItem('repair-item'), discardedAt: null, discardedBy: null });
    store.capabilities.save({ ...store.capabilities.get(repairId)!, state: 'cancelled' });
    expect(service.lastCheckOfUnfinishedRepair('origin')).toBe(false);
  });

  it('lets a job go while another job still holds the repair open', async () => {
    const { service, gap } = fixture();
    const { repairId } = await service.reportGap('caller', { item_id: 'origin', gap });
    store.upsertItem(newPlanQueueItem('second', 'source', writeDoc('docs/plans/second_livetest.md', '# Second\n- [ ] Disposable session\n'), Date.now() - 1000,
      { state: 'working', workerInstanceId: 'second-caller' }));
    coordinator.registerRole('second-caller', { role: 'worker', runId: 'source', itemId: 'second' });
    expect((await service.reportGap('second-caller', { item_id: 'second', gap })).repairId).toBe(repairId);
    landedRepair(store.capabilities.get(repairId)!);
    store.upsertItem({ ...coordinator.getItem('repair-item'), state: 'parked', parkReason: 'needs-setup', landedCommit: null });

    expect(service.lastCheckOfUnfinishedRepair('origin')).toBe(false);
    // Discarded a moment ago: its check is still recorded as open until the next reconcile withdraws it.
    store.upsertItem({ ...coordinator.getItem('second'), state: 'parked', workerInstanceId: null, discardedAt: Date.now(), discardedBy: 'James' });
    expect(store.capabilities.origins(repairId).find(origin => origin.itemId === 'second')!.state).toBe('waiting');
    expect(service.lastCheckOfUnfinishedRepair('origin')).toBe(true);
  });

  it('one clear of two empty jobs waiting for the same unfinished repair keeps the last, so the repair is not cancelled', async () => {
    const { service, gap } = fixture();
    const { repairId } = await service.reportGap('caller', { item_id: 'origin', gap });
    store.upsertItem(newPlanQueueItem('second', 'source', writeDoc('docs/plans/second_livetest.md', '# Second\n- [ ] Disposable session\n'), Date.now() - 1000,
      { state: 'working', workerInstanceId: 'second-caller' }));
    coordinator.registerRole('second-caller', { role: 'worker', runId: 'source', itemId: 'second' });
    await service.reportGap('second-caller', { item_id: 'second', gap });
    git(['checkout', '-q', '-b', 'queue/repair']);
    writeFileSync(join(repo, 'repair-work.ts'), 'export const repaired = true;\n');
    git(['add', 'repair-work.ts']); git(['commit', '-q', '-m', 'repair work']); git(['checkout', '-q', '-']);
    landedRepair(store.capabilities.get(repairId)!);
    store.upsertItem({ ...coordinator.getItem('repair-item'), state: 'parked', parkReason: 'needs-setup', landedCommit: null, branchName: 'queue/repair' });
    for (const id of ['origin', 'second']) store.upsertItem({ ...coordinator.getItem(id), state: 'parked', parkReason: 'needs-setup', workerInstanceId: null });
    // Their documents are gone, so only the repair keeps either of them.
    for (const id of ['origin', 'second']) rmSync(coordinator.getItem(id).sourceRef);
    const agent = fake.addParent();
    agent.metadata = { [SET_ASIDE_FOLDER_METADATA]: repo };

    expect(await coordinator.setAside.agents.clear(agent.id)).toMatchObject({ cleared: 1, left: 2, failed: [] });
    await service.reconcile();

    expect(['origin', 'second'].filter(id => coordinator.getItem(id).discardedAt)).toHaveLength(1);
    expect(store.capabilities.get(repairId)!.state).not.toBe('cancelled');
    expect(store.capabilities.origins(repairId).map(origin => origin.state).sort()).toEqual(['waiting', 'withdrawn']);
  });
});

describe('waiting status on the original job', () => {
  it('writes one status for a job waiting on two repairs, and leaves it alone on the next pass', async () => {
    const { service, gap } = fixture();
    const technical = await service.reportGap('caller', { item_id: 'origin', gap });
    const human = await service.reportGap('caller', { item_id: 'origin', gap: { ...gap, capabilityKey: 'signed-in-account',
      check: 'Real account signout', requiredAction: 'Sign a test account in', classification: 'human-authority' } });
    coordinator.save({ ...coordinator.getItem('origin'), state: 'parked', parkReason: 'needs-setup', workerInstanceId: null });
    await service.reconcile();
    const [first, second] = [technical, human].map(({ repairId }) => store.capabilities.get(repairId)!)
      .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
    // The technical repair's line says which control is missing; the human one's own text already names what it needs.
    const line = (repair: CapabilityRepair) => repair.id === technical.repairId ? `Needs: ${gap.requiredAction}. ${repair.detail}` : repair.detail;
    expect(coordinator.getItem('origin').detail).toBe(['Original check still open.',
      `${line(first!)} Repair plan: ${first!.planPath}`, `${line(second!)} Repair plan: ${second!.planPath}`].join('\n'));
    const save = vi.spyOn(coordinator, 'save');
    await service.reconcile(); await service.reconcile();
    expect(save.mock.calls.filter(([item]) => item.id === 'origin')).toEqual([]);
  });

  it('keeps today\'s wording for a job waiting on one repair', async () => {
    const { service, gap } = fixture();
    const { repairId } = await service.reportGap('caller', { item_id: 'origin', gap: { ...gap, classification: 'human-authority' } });
    coordinator.save({ ...coordinator.getItem('origin'), state: 'parked', parkReason: 'needs-setup', workerInstanceId: null });
    await service.reconcile();
    const repair = store.capabilities.get(repairId)!;
    expect(coordinator.getItem('origin').detail).toBe(`${repair.detail} Original check still open. Repair plan: ${repair.planPath}`);
  });
});

function landedRepair(repair: CapabilityRepair, suffix = '') {
  const run = coordinator.getRun('source'), checkpoint = git(['rev-parse', 'HEAD']);
  store.upsertRun({ ...run, id: `repair-run${suffix}`, kind: 'plans', config: { ...run.config, capabilityRepairId: repair.id } });
  store.upsertItem(newPlanQueueItem(`repair-item${suffix}`, `repair-run${suffix}`, repair.planPath, Date.now() - 1000, {
    state: 'landed', checkpointCommit: checkpoint, landedCommit: checkpoint,
    verdict: { verdict: 'PASS', findings: [], gatesRun: [], documentComplete: true, needJames: [] },
  }));
  store.capabilities.save({ ...repair, repairRunId: `repair-run${suffix}`, repairItemId: `repair-item${suffix}`, state: 'running',
    probeReceipt: '{}', probe: { computer: 'ct-test-mac', runtimeBuild: git(['rev-parse', 'HEAD^{tree}']), testedTree: git(['rev-parse', 'HEAD^{tree}']),
      observedAt: Date.now(), operation: 'Create owned session', result: 'Responded and removed', receiptPath: '_scratch/probe.json', receiptSha256: 'a'.repeat(64) } });
}

describe('repair completion and original check revalidation', () => {
  it.each([
    { retained: true, toState: 'queued', detail: 'Resumed by Harness.' },
    { retained: false, toState: 'discovered', detail: 'Resumed by Harness. Its capability repair passed. Investigate current readiness and rerun the original check; no check has been marked passed.' },
  ])('records Harness as the one that resumed the original job, through the coordinator\'s own retry (retained work: $retained)', async ({ retained, toState, detail }) => {
    const { service, gap } = fixture('triage');
    const { repairId } = await service.reportGap('caller', { item_id: 'origin', gap });
    landedRepair(store.capabilities.get(repairId)!);
    if (retained) coordinator.save({ ...coordinator.getItem('origin'), branchName: 'main' });
    expect(coordinator.getItem('origin')).toMatchObject({ state: 'parked', parkReason: 'needs-setup', branchName: retained ? 'main' : null });
    await coordinator.capabilities.reconcile();
    expect(coordinator.getItem('origin').state).toBe(toState);
    const event = store.history.listEvents('origin').find(entry => entry.fromState === 'parked' && entry.toState === toState);
    expect(event?.detailHead).toBe(detail);
  });
  it.each([false, true].flatMap(retained => ['before-item-save', 'after-item-save', 'after-reopen'].map(boundary => ({ retained, boundary }))))('recovers a durable retry after restart $boundary (retained work: $retained)', async ({ boundary, retained }) => {
    const { service, gap, hooks, launch } = fixture('triage');
    const { repairId } = await service.reportGap('caller', { item_id: 'origin', gap });
    landedRepair(store.capabilities.get(repairId)!);
    store.upsertRun({ ...coordinator.getRun('source'), status: 'completed' });
    if (retained) coordinator.save({ ...coordinator.getItem('origin'), branchName: 'main' });
    let enter!: () => void;
    const entered = new Promise<void>(resolve => { enter = resolve; });
    hooks.retryOrigin = async () => {
      if (boundary !== 'before-item-save') coordinator.transition(coordinator.getItem('origin'), retained ? 'queued' : 'discovered', { parkReason: null });
      if (boundary === 'after-reopen') store.upsertRun({ ...coordinator.getRun('source'), status: 'running' });
      enter();
      return new Promise<boolean>(() => undefined); // The old process ends here, before origin finalisation.
    };
    void service.reconcile();
    await entered;
    const flow = new PlanQueueItemFlow(coordinator);
    const resume = vi.fn((id: string, admitted: () => boolean) => flow.resume(id, admitted, 'Harness'));
    const reopen = vi.fn((run: PlanQueueRun) => store.upsertRun({ ...run, status: 'running' }));
    const restarted = new PlanQueueCapabilityService(coordinator, { ...hooks,
      retryOrigin: id => retryCapabilityOrigin(coordinator, id, resume, reopen),
    }, Date.now, launch);
    await restarted.reconcile();
    expect(store.capabilities.get(repairId)?.state).toBe('verifying-origin');
    expect(store.capabilities.origins(repairId)[0]?.state).toBe('retrying');
    expect(coordinator.getItem('origin').state).toBe(retained ? 'queued' : 'discovered');
    expect(restarted.waitingForRepair('origin')).toBe(false);
    expect(resume).toHaveBeenCalledTimes(retained && boundary === 'before-item-save' ? 1 : 0);
    expect(reopen).toHaveBeenCalledTimes(1);
    expect(coordinator.getRun('source').status).toBe('running');
    await restarted.reconcile();
    expect(reopen).toHaveBeenCalledTimes(1);
  });
  it.each(['source-paused', 'source-cancelled', 'repair-paused', 'repair-cancelled'] as const)('retains operator control during asynchronous original resume: %s', async stop => {
    const { service, gap, hooks } = fixture('triage');
    const { repairId } = await service.reportGap('caller', { item_id: 'origin', gap });
    landedRepair(store.capabilities.get(repairId)!);
    coordinator.save({ ...coordinator.getItem('origin'), branchName: 'main' });
    const flow = new PlanQueueItemFlow(coordinator);
    const reopen = vi.fn();
    vi.spyOn(coordinator.history, 'recordDocumentTransformation').mockImplementation(() => {
      const runId = stop.startsWith('source') ? 'source' : 'repair-run';
      store.upsertRun({ ...coordinator.getRun(runId), status: stop.endsWith('paused') ? 'paused' : 'cancelled' });
    });
    hooks.retryOrigin = id => retryCapabilityOrigin(coordinator, id, (itemId, admitted) => flow.resume(itemId, admitted, 'Harness'), reopen);
    await service.reconcile();
    expect(coordinator.getItem('origin')).toMatchObject({ state: 'parked', parkReason: 'needs-setup' });
    expect(store.capabilities.origins(repairId)[0]?.state).toBe('waiting');
    expect(reopen).not.toHaveBeenCalled();
  });

  it('does not finalize a retry when cancellation arrives after the item and run saves', async () => {
    const { service, gap, hooks } = fixture('triage');
    const { repairId } = await service.reportGap('caller', { item_id: 'origin', gap });
    landedRepair(store.capabilities.get(repairId)!);
    hooks.retryOrigin = async id => {
      const result = await retryCapabilityOrigin(coordinator, id, async () => undefined, () => undefined);
      store.upsertRun({ ...coordinator.getRun('source'), status: 'cancelled' });
      return result;
    };
    await service.reconcile();
    expect(store.capabilities.origins(repairId)[0]?.state).toBe('waiting');
    await service.reconcile();
    expect(store.capabilities.origins(repairId)[0]?.state).toBe('withdrawn');
  });

  it('refuses original PASS until every retried check has independent evidence for the current checkpoint', async () => {
    const { service, gap } = fixture('verifier');
    const { repairId } = await service.reportGap('caller', { item_id: 'origin', gap });
    await service.reportGap('caller', { item_id: 'origin', gap: { ...gap, check: 'Remove owned session' } });
    for (const origin of store.capabilities.origins(repairId)) store.capabilities.setOriginState(origin, 'retrying');
    const checkpoint = git(['rev-parse', 'HEAD']);
    coordinator.save({ ...coordinator.getItem('origin'), checkpointCommit: checkpoint });
    const pass = () => coordinator.reportVerdict('caller', { item_id: 'origin', verdict: 'PASS', findings: [],
      gates_run: [], document_complete: true, need_james: [], not_checked: [] });
    expect(pass).toThrow(/original check/);
    expect(coordinator.getItem('origin').verdict).toBeNull();
    service.reportCheck('caller', { item_id: 'origin', repair_id: repairId, check: gap.check, evidence: 'Owned session responded on the test Mac.' });
    expect(pass).toThrow(/original check/);
    service.reportCheck('caller', { item_id: 'origin', repair_id: repairId, check: 'Remove owned session', evidence: 'Owned session was removed on the test Mac.' });
    coordinator.save({ ...coordinator.getItem('origin'), checkpointCommit: 'later-checkpoint' });
    expect(pass).toThrow(/original check/);
    coordinator.save({ ...coordinator.getItem('origin'), checkpointCommit: checkpoint });
    expect(pass()).toMatchObject({ accepted: true });
    // Accepted verdicts remain pending until the checker ends its turn.
    expect(coordinator.getItem('origin').state).toBe('verifying');
  });
  it('parks a failed original retry without repeatedly recycling a landed repair', async () => {
    const { service, gap, hooks } = fixture();
    const { repairId } = await service.reportGap('caller', { item_id: 'origin', gap });
    landedRepair(store.capabilities.get(repairId)!);
    store.capabilities.setOriginState(store.capabilities.origins(repairId)[0]!, 'retrying');
    await service.reportGap('caller', { item_id: 'origin', gap });
    expect(service.waitingForRepair('origin')).toBe(true);
    coordinator.save({ ...coordinator.getItem('origin'), state: 'parked' });
    await service.reconcile();
    expect(store.capabilities.get(repairId)?.state).toBe('waiting');
    expect(hooks.retryOrigin).not.toHaveBeenCalled();
  });
  it('holds a landed repair whose original rerun failed under different wording until its owner resumes the original job', async () => {
    const { service, gap, hooks } = fixture();
    const { repairId } = await service.reportGap('caller', { item_id: 'origin', gap });
    landedRepair(store.capabilities.get(repairId)!);
    store.capabilities.setOriginState(store.capabilities.origins(repairId)[0]!, 'retrying');
    await service.reportGap('caller', { item_id: 'origin', gap: { ...gap, check: 'Disposable session, reworded' } });
    expect(store.capabilities.get(repairId)).toMatchObject({ state: 'waiting', heldForOwner: true });
    expect(store.capabilities.get(repairId)?.detail).toContain('Resume the original job');
    coordinator.save({ ...coordinator.getItem('origin'), state: 'parked', workerInstanceId: null });
    await service.reconcile(); await service.reconcile();
    expect(hooks.retryOrigin).not.toHaveBeenCalled();
    releaseHeldCapabilityRepairs(coordinator, 'origin');
    expect(store.capabilities.get(repairId)).toMatchObject({ state: 'verifying-origin', heldForOwner: false });
    await service.reconcile();
    expect(hooks.retryOrigin).toHaveBeenCalledTimes(1);
  });
  it.each(['retry-landing', 'land-anyway'] as const)('a set-aside repair sent to merge (%s) is active again, so a clash fixed by its worker is not re-parked', async action => {
    const { service, gap } = fixture('triage');
    const { repairId } = await service.reportGap('caller', { item_id: 'origin', gap });
    landedRepair(store.capabilities.get(repairId)!);
    coordinator.save({ ...coordinator.getItem('repair-item'), state: 'parked', parkReason: 'land-blocked' });
    await service.reconcile();
    expect(store.capabilities.get(repairId)?.state).toBe('waiting');
    expect(service.waitingForRepair('repair-item')).toBe(true);
    // The flow's own awaits leave the item parked while a queue pass runs, then the landing starts.
    const merge = vi.spyOn(PlanQueueItemFlow.prototype, action === 'retry-landing' ? 'retryLanding' : 'landAnyway').mockImplementation(async () => {
      await service.reconcile();
      coordinator.save({ ...coordinator.getItem('repair-item'), state: 'landing', parkReason: null });
    });
    try {
      await coordinator.control({ action, itemId: 'repair-item' });
      expect(store.capabilities.get(repairId)?.state).toBe('running');
      expect(service.waitingForRepair('repair-item')).toBe(false);
    } finally { merge.mockRestore(); }
  });
  it('leaves a cancelled repair cancelled when its job is sent to merge', async () => {
    const { service, gap } = fixture('triage');
    const { repairId } = await service.reportGap('caller', { item_id: 'origin', gap });
    landedRepair(store.capabilities.get(repairId)!);
    coordinator.save({ ...coordinator.getItem('repair-item'), state: 'parked', parkReason: 'land-blocked' });
    store.capabilities.save({ ...store.capabilities.get(repairId)!, state: 'cancelled' });
    const merge = vi.spyOn(PlanQueueItemFlow.prototype, 'retryLanding').mockResolvedValue(undefined);
    try {
      await coordinator.control({ action: 'retry-landing', itemId: 'repair-item' });
      expect(store.capabilities.get(repairId)?.state).toBe('cancelled');
    } finally { merge.mockRestore(); }
  });
  it('releases a held landed repair when its owner resumes the original job, and retries it without a second resume', async () => {
    const { service, gap, hooks } = fixture();
    const { repairId } = await service.reportGap('caller', { item_id: 'origin', gap });
    landedRepair(store.capabilities.get(repairId)!);
    store.capabilities.setOriginState(store.capabilities.origins(repairId)[0]!, 'retrying');
    await service.reportGap('caller', { item_id: 'origin', gap });
    coordinator.save({ ...coordinator.getItem('origin'), state: 'parked', parkReason: 'needs-setup', workerInstanceId: null });
    const resume = vi.spyOn(PlanQueueItemFlow.prototype, 'resume').mockImplementation(async itemId => {
      coordinator.transition(coordinator.getItem(itemId), 'queued', { parkReason: null });
    });
    hooks.retryOrigin = id => retryCapabilityOrigin(coordinator, id, (itemId, admitted) => new PlanQueueItemFlow(coordinator).resume(itemId, admitted, 'Harness'), () => undefined);
    try {
      await coordinator.control({ action: 'resume-item', itemId: 'origin' });
      expect(resume).toHaveBeenCalledTimes(1);
      expect(store.capabilities.get(repairId)).toMatchObject({ state: 'verifying-origin', heldForOwner: false });
      await service.reconcile();
      expect(store.capabilities.origins(repairId)[0]?.state).toBe('retrying');
      expect(resume).toHaveBeenCalledTimes(1);
    } finally { resume.mockRestore(); }
  });
  it('holds a landed repair saved before heldForOwner existed after its original rerun failed', async () => {
    const { service, gap, hooks } = fixture();
    const { repairId } = await service.reportGap('caller', { item_id: 'origin', gap });
    coordinator.save({ ...coordinator.getItem('origin'), state: 'parked', workerInstanceId: null });
    landedRepair(store.capabilities.get(repairId)!);
    store.capabilities.save({ ...store.capabilities.get(repairId)!, state: 'waiting',
      detail: 'The repaired control did not satisfy the original check. Its owner must investigate the new evidence and arrange a corrective plan; the landed repair is not retried blindly.' });
    await service.reconcile();
    expect(hooks.retryOrigin).not.toHaveBeenCalled();
    expect(store.capabilities.get(repairId)?.state).toBe('waiting');
  });
  it('does not retry a landed repair on every pass when rechecking its original keeps failing, and tells the owner once', async () => {
    const { service, gap, hooks } = fixture();
    const { repairId } = await service.reportGap('caller', { item_id: 'origin', gap });
    coordinator.save({ ...coordinator.getItem('origin'), state: 'parked', workerInstanceId: null });
    landedRepair(store.capabilities.get(repairId)!);
    const notify = vi.spyOn(coordinator, 'notifyParent');
    try {
      hooks.retryOrigin = vi.fn(async () => { throw new Error('git could not restore the retained work'); });
      await service.reconcile();
      expect(store.capabilities.get(repairId)).toMatchObject({ state: 'waiting', heldForOwner: true,
        detail: 'git could not restore the retained work Resume the original job to recheck it.' });
      await service.reconcile();
      expect(hooks.retryOrigin).toHaveBeenCalledTimes(1);
      expect(notify).toHaveBeenCalledTimes(1);
      expect(notify.mock.calls[0]![1]).toContain('Resume the original job');
    } finally { notify.mockRestore(); }
  });
  it('does not revive a repair cancelled while an earlier repair was being reconciled', async () => {
    const { service, gap, hooks } = fixture();
    const { repairId } = await service.reportGap('caller', { item_id: 'origin', gap });
    coordinator.save({ ...coordinator.getItem('origin'), state: 'parked', workerInstanceId: null });
    landedRepair(store.capabilities.get(repairId)!);
    const snapshot = store.capabilities.list();
    store.capabilities.save({ ...store.capabilities.get(repairId)!, state: 'cancelled' });
    const list = vi.spyOn(store.capabilities, 'list').mockReturnValueOnce(snapshot);
    await service.reconcile();
    list.mockRestore();
    expect(store.capabilities.get(repairId)?.state).toBe('cancelled');
    expect(hooks.retryOrigin).not.toHaveBeenCalled();
  });
  it('retries once only after both capabilities for the same original item are verified', async () => {
    const { service, gap, hooks } = fixture();
    const first = await service.reportGap('caller', { item_id: 'origin', gap });
    const second = await service.reportGap('caller', { item_id: 'origin', gap: { ...gap, capabilityKey: 'owned-restart', check: 'Restart owned session' } });
    coordinator.save({ ...coordinator.getItem('origin'), state: 'parked', workerInstanceId: null });
    landedRepair(store.capabilities.get(first.repairId)!);
    landedRepair(store.capabilities.get(second.repairId)!, '-second');
    await service.reconcile(); await service.reconcile();
    expect(hooks.retryOrigin).toHaveBeenCalledTimes(1);
    expect(store.capabilities.origins(first.repairId)[0]!.state).toBe('retrying');
    expect(store.capabilities.origins(second.repairId)[0]!.state).toBe('retrying');
  });
  it('retries an item once for two attached checks, never marks either check passed', async () => {
    const { service, gap, hooks } = fixture();
    const { repairId } = await service.reportGap('caller', { item_id: 'origin', gap });
    await service.reportGap('caller', { item_id: 'origin', gap: { ...gap, check: 'Remove owned session' } });
    coordinator.save({ ...coordinator.getItem('origin'), state: 'parked', workerInstanceId: null });
    landedRepair(store.capabilities.get(repairId)!);
    await service.reconcile();
    expect(hooks.retryOrigin).toHaveBeenCalledTimes(1);
    expect(store.capabilities.origins(repairId).map(origin => origin.state)).toEqual(['retrying', 'retrying']);
    expect(store.capabilities.get(repairId)?.state).toBe('verifying-origin');
  });

  it('resolves one independently passed check while the document still has a human check open', async () => {
    const { service, gap } = fixture();
    const { repairId } = await service.reportGap('caller', { item_id: 'origin', gap });
    const origin = store.capabilities.origins(repairId)[0]!;
    store.capabilities.setOriginState(origin, 'retrying');
    const checkpoint = git(['rev-parse', 'HEAD']);
    coordinator.save({ ...coordinator.getItem('origin'), state: 'verifying', verifierInstanceId: 'checker', checkpointCommit: checkpoint });
    coordinator.registerRole('checker', { role: 'verifier', runId: 'source', itemId: 'origin' });
    service.reportCheck('checker', { item_id: 'origin', repair_id: repairId, check: gap.check, evidence: 'Owned session responded and was removed on the test Mac.' });
    coordinator.save({ ...coordinator.getItem('origin'), state: 'landed', verdict: { verdict: 'PASS', findings: [], gatesRun: [], documentComplete: false, needJames: [{ check: 'Real account signout', classification: 'real', reason: 'Owner authority remains absent.' }] } });
    await service.reconcile();
    expect(store.capabilities.get(repairId)?.state).toBe('resolved');
    expect(coordinator.getItem('origin').verdict?.documentComplete).toBe(false);
  });

  it('does not resume a paused source, and retries the original once other work landed alongside the repair', async () => {
    const { service, gap, hooks } = fixture();
    const { repairId } = await service.reportGap('caller', { item_id: 'origin', gap });
    coordinator.save({ ...coordinator.getItem('origin'), state: 'parked', workerInstanceId: null });
    landedRepair(store.capabilities.get(repairId)!);
    store.upsertRun({ ...coordinator.getRun('source'), status: 'paused' });
    await service.reconcile(); expect(hooks.retryOrigin).not.toHaveBeenCalled();
    store.upsertRun({ ...coordinator.getRun('source'), status: 'running' });
    writeFileSync(join(repo, 'changed.ts'), 'export const changed = true;'); git(['add', 'changed.ts']); git(['commit', '-qm', 'changed during landing']);
    coordinator.save({ ...coordinator.getItem('repair-item'), landedCommit: git(['rev-parse', 'HEAD']) });
    await service.reconcile();
    expect(hooks.retryOrigin).toHaveBeenCalledTimes(1);
    expect(store.capabilities.get(repairId)?.state).toBe('verifying-origin');
    expect(store.capabilities.origins(repairId)[0]?.state).toBe('retrying');
  });

  it('retries the original after a repair that was set aside is merged without a checker pass', async () => {
    const { service, gap, hooks } = fixture();
    const { repairId } = await service.reportGap('caller', { item_id: 'origin', gap });
    coordinator.save({ ...coordinator.getItem('origin'), state: 'parked', workerInstanceId: null });
    landedRepair(store.capabilities.get(repairId)!);
    coordinator.save({ ...coordinator.getItem('repair-item'), state: 'parked' });
    await service.reconcile();
    expect(store.capabilities.get(repairId)?.state).toBe('waiting');
    expect(hooks.retryOrigin).not.toHaveBeenCalled();
    coordinator.save({ ...coordinator.getItem('repair-item'), state: 'landed',
      verdict: { verdict: 'FAIL', findings: [], gatesRun: [], documentComplete: false, needJames: [] } });
    await service.reconcile();
    expect(hooks.retryOrigin).toHaveBeenCalledTimes(1);
    expect(store.capabilities.get(repairId)?.state).toBe('verifying-origin');
  });

  it('validates and retains checker receipt bytes before cleanup; rejects a worker probe', async () => {
    const { service, gap } = fixture();
    const { repairId } = await service.reportGap('caller', { item_id: 'origin', gap });
    const item = coordinator.getItem('origin'), tree = git(['rev-parse', 'HEAD^{tree}']);
    store.capabilities.save({ ...store.capabilities.get(repairId)!, repairItemId: item.id });
    coordinator.save({ ...item, state: 'verifying', verifierInstanceId: 'checker', worktreePath: repo, checkpointCommit: git(['rev-parse', 'HEAD']) });
    coordinator.registerRole('checker', { role: 'verifier', runId: 'source', itemId: 'origin' });
    const now = Date.now(), operation = 'Create owned session', result = 'Responded and removed';
    const receipt = JSON.stringify({ launch: { tree, root: repo, startedAt: new Date(now).toISOString(), computer: 'ct-test-mac', mode: 'dev' },
      runtime: { application: 'Harness', version: 'test-build', isPackaged: false }, operation, result, observedAt: now });
    mkdirSync(join(repo, '_scratch'), { recursive: true }); writeFileSync(join(repo, '_scratch/probe.json'), receipt);
    const probe = { computer: 'ct-test-mac' as const, runtimeBuild: tree, testedTree: tree, observedAt: now, operation, result,
      receiptPath: '_scratch/probe.json', receiptSha256: createHash('sha256').update(receipt).digest('hex') };
    await expect(service.reportProbe('caller', { item_id: item.id, probe })).rejects.toThrow(/currently assigned/);
    await service.reportProbe('checker', { item_id: item.id, probe });
    expect(store.capabilities.get(repairId)?.probeReceipt).toBe(receipt);
    await expect(service.reportProbe('checker', { item_id: item.id, probe: { ...probe, runtimeBuild: '0'.repeat(40) } })).rejects.toThrow(/does not match/);
    await expect(service.reportProbe('checker', { item_id: item.id, probe: { ...probe, receiptSha256: '0'.repeat(64) } })).rejects.toThrow(/digest/);
    await expect(service.reportProbe('checker', { item_id: item.id, probe: { ...probe, receiptPath: '../probe.json' } })).rejects.toThrow(/relative path/);
  });

  it('accepts the receipt a native Windows launch writes (mode "windows", not packaged)', async () => {
    const { service, gap } = fixture();
    const { repairId } = await service.reportGap('caller', { item_id: 'origin', gap });
    const item = coordinator.getItem('origin'), tree = git(['rev-parse', 'HEAD^{tree}']);
    store.capabilities.save({ ...store.capabilities.get(repairId)!, repairItemId: item.id });
    coordinator.save({ ...item, state: 'verifying', verifierInstanceId: 'checker', worktreePath: repo, checkpointCommit: git(['rev-parse', 'HEAD']) });
    coordinator.registerRole('checker', { role: 'verifier', runId: 'source', itemId: 'origin' });
    const now = Date.now(), operation = 'Seed the Windows copy', result = 'navigator.platform Win32';
    const receipt = JSON.stringify({ launch: { tree, root: repo, startedAt: new Date(now).toISOString(), computer: 'windows-pc', mode: 'windows' },
      runtime: { application: 'Harness', version: 'test-build', isPackaged: false }, operation, result, observedAt: now });
    mkdirSync(join(repo, '_scratch'), { recursive: true }); writeFileSync(join(repo, '_scratch/probe-win.json'), receipt);
    const probe = { computer: 'windows-pc' as const, runtimeBuild: tree, testedTree: tree, observedAt: now, operation, result,
      receiptPath: '_scratch/probe-win.json', receiptSha256: createHash('sha256').update(receipt).digest('hex') };
    await service.reportProbe('checker', { item_id: item.id, probe });
    expect(store.capabilities.get(repairId)?.probeReceipt).toBe(receipt);
    const packagedWindows = receipt.replace('"isPackaged":false', '"isPackaged":true');
    writeFileSync(join(repo, '_scratch/probe-win.json'), packagedWindows);
    await expect(service.reportProbe('checker', { item_id: item.id, probe: { ...probe, receiptSha256: createHash('sha256').update(packagedWindows).digest('hex') } }))
      .rejects.toThrow(/does not match the launch receipt/);
  });
});

describe('checker tools for live checks', () => {
  it.each([['livetests', true], ['plans', undefined]] as const)('marks a %s checker for live checks (flag: %s)', async (kind, expected) => {
    const parent = fake.addParent();
    writeDoc(kind === 'livetests' ? 'docs/plans/probe_livetest.md' : 'docs/plans/2026-01-01-probe_plan.md', '# Probe\n- [ ] Check\n');
    const { run } = await coordinator.startRun({ parentInstanceId: parent.id, kind });
    await waitForRun(run.id);
    const checker = fake.created.find(instance => instance.role === 'verifier');
    expect(checker).toBeDefined();
    expect(checker?.config.metadata?.['planQueueLiveChecks']).toBe(expected);
  });
});

describe('worker tools for live checks', () => {
  it.each([['livetests', true], ['plans', undefined]] as const)('marks a %s worker for live checks (flag: %s)', async (kind, expected) => {
    const parent = fake.addParent();
    writeDoc(kind === 'livetests' ? 'docs/plans/probe_livetest.md' : 'docs/plans/2026-01-01-probe_plan.md', '# Probe\n- [ ] Check\n');
    const { run } = await coordinator.startRun({ parentInstanceId: parent.id, kind });
    await waitForRun(run.id);
    const worker = fake.created.find(instance => instance.role === 'worker');
    expect(worker).toBeDefined();
    expect(worker?.config.metadata?.['planQueueLiveChecks']).toBe(expected);
  });
});

describe('source presence before an original check is sent again', () => {
  async function landedSetupRepair(repairRepository?: string) {
    const { service, gap, hooks } = fixture();
    const { repairId } = await service.reportGap('caller', { item_id: 'origin', gap: { ...gap, classification: 'setup', ...(repairRepository ? { repairRepository } : {}) } });
    coordinator.save({ ...coordinator.getItem('origin'), state: 'parked', parkReason: 'needs-setup', workerInstanceId: null, branchName: 'main' });
    landedRepair(store.capabilities.get(repairId)!);
    const resume = vi.fn(async (itemId: string) => { coordinator.transition(coordinator.getItem(itemId), 'queued', { parkReason: null }); });
    hooks.retryOrigin = id => retryCapabilityOrigin(coordinator, id, resume, () => undefined);
    return { service, repairId, resume };
  }

  it('holds the repair for its owner and does not resume an original whose checkout has no application, telling the owner once', async () => {
    const { service, repairId, resume } = await landedSetupRepair(undefined);
    const notify = vi.spyOn(coordinator, 'notifyParent');
    try {
      await service.reconcile();
      expect(resume).not.toHaveBeenCalled();
      expect(coordinator.getItem('origin')).toMatchObject({ state: 'parked', parkReason: 'needs-setup' });
      expect(store.capabilities.origins(repairId)[0]?.state).toBe('waiting');
      expect(store.capabilities.get(repairId)).toMatchObject({ state: 'waiting', heldForOwner: true });
      expect(store.capabilities.get(repairId)!.detail).toContain('holds no application');
      await service.reconcile();
      expect(notify).toHaveBeenCalledTimes(1);
    } finally { notify.mockRestore(); }
  });

  it('names the repository that holds the application when the report did', async () => {
    const application = realpathSync(mkdtempSync(join(tmpdir(), 'plan-queue-app-')));
    try {
      git(['init', '-q', '-b', 'main'], application);
      const { service, repairId } = await landedSetupRepair(application);
      await service.reconcile();
      expect(store.capabilities.get(repairId)!.detail).toContain(`The application is in ${application}`);
    } finally { rmSync(application, { recursive: true, force: true }); }
  });

  it('resumes the original as before when the checkout has an application', async () => {
    writeFileSync(join(repo, 'package.json'), '{"name":"app"}\n');
    const { service, repairId, resume } = await landedSetupRepair(undefined);
    await service.reconcile();
    expect(resume).toHaveBeenCalledTimes(1);
    expect(store.capabilities.origins(repairId)[0]?.state).toBe('retrying');
    expect(store.capabilities.get(repairId)).toMatchObject({ state: 'verifying-origin' });
  });

  it('does not judge a missing control, which does not depend on the checkout', async () => {
    const { service, gap, hooks } = fixture();
    const { repairId } = await service.reportGap('caller', { item_id: 'origin', gap });
    coordinator.save({ ...coordinator.getItem('origin'), state: 'parked', parkReason: 'needs-setup', workerInstanceId: null, branchName: 'main' });
    landedRepair(store.capabilities.get(repairId)!);
    const resume = vi.fn(async (itemId: string) => { coordinator.transition(coordinator.getItem(itemId), 'queued', { parkReason: null }); });
    hooks.retryOrigin = id => retryCapabilityOrigin(coordinator, id, resume, () => undefined);
    await service.reconcile();
    expect(resume).toHaveBeenCalledTimes(1);
  });

  it('lets the owner resume the original by hand after the hold', async () => {
    const { service, repairId } = await landedSetupRepair(undefined);
    await service.reconcile();
    expect(store.capabilities.get(repairId)).toMatchObject({ heldForOwner: true });
    const flow = vi.spyOn(PlanQueueItemFlow.prototype, 'resume').mockImplementation(async itemId => {
      coordinator.transition(coordinator.getItem(itemId), 'queued', { parkReason: null });
    });
    try {
      await coordinator.control({ action: 'resume-item', itemId: 'origin' });
      expect(flow).toHaveBeenCalledTimes(1);
      expect(coordinator.getItem('origin').state).toBe('queued');
    } finally { flow.mockRestore(); }
  });
});

describe('a repair the repository owner queued in their own run', () => {
  async function crossProjectRepair() {
    const application = realpathSync(mkdtempSync(join(tmpdir(), 'plan-queue-owner-')));
    git(['init', '-q', '-b', 'main'], application);
    const { service, gap, hooks } = fixture();
    const { repairId } = await service.reportGap('caller', { item_id: 'origin', gap: { ...gap, classification: 'setup', repairRepository: application } });
    const ownerRun = (workspaceCwd: string, itemFile: string) => {
      store.upsertRun({ ...coordinator.getRun('source'), id: 'owner', workspaceCwd, config: { ...DEFAULT_PLAN_QUEUE_CONFIG.plans } });
      store.upsertItem(newPlanQueueItem('owner-item', 'owner', itemFile, Date.now(), { state: 'working', workerInstanceId: 'owner-worker' }));
      coordinator.registerRole('owner-worker', { role: 'worker', runId: 'owner', itemId: 'owner-item' });
    };
    return { application, service, hooks, repairId, ownerRun, gap, planFile: join(application, 'docs/plans', `capability-${repairId}_plan.md`) };
  }

  it('links the owner’s item so its runtime probe can be kept, without pausing or cancelling the owner’s run', async () => {
    const { application, service, hooks, repairId, ownerRun, planFile } = await crossProjectRepair();
    try {
      ownerRun(application, planFile);
      store.upsertRun({ ...coordinator.getRun('source'), status: 'paused' });
      await service.reconcile();
      expect(store.capabilities.forRepairItem('owner-item')).toMatchObject({ id: repairId, repairRunId: 'owner', ownerRun: true, state: 'running' });
      expect(hooks.controlRun).not.toHaveBeenCalled();
      expect(coordinator.getRun('owner').status).toBe('running');
    } finally { rmSync(application, { recursive: true, force: true }); }
  });

  it('carries the repair on when its owner resumes the job after it reported a further prerequisite, so the job is not set aside again', async () => {
    const { application, service, gap, repairId, ownerRun, planFile } = await crossProjectRepair();
    const flow = vi.spyOn(PlanQueueItemFlow.prototype, 'resume').mockImplementation(async itemId => {
      coordinator.transition(coordinator.getItem(itemId), 'queued', { parkReason: null });
    });
    try {
      ownerRun(application, planFile);
      await service.reconcile();
      expect((await service.reportGap('owner-worker', { item_id: 'owner-item', gap })).repairId).toBe(repairId);
      expect(store.capabilities.get(repairId)).toMatchObject({ state: 'waiting', furtherPrerequisite: gap.requiredAction });
      store.upsertItem({ ...coordinator.getItem('owner-item'), state: 'parked', parkReason: 'needs-setup', workerInstanceId: null });
      await service.reconcile();
      expect(service.waitingForRepair('owner-item')).toBe(true);
      // The prerequisite was built in a run of its own; the owner resumes the repair's job.
      await coordinator.control({ action: 'resume-item', itemId: 'owner-item' });
      expect(store.capabilities.get(repairId)?.state).toBe('running');
      expect(store.capabilities.get(repairId)?.furtherPrerequisite).toBeUndefined();
      expect(service.waitingForRepair('owner-item')).toBe(false);
      await service.reconcile();
      expect(store.capabilities.get(repairId)?.state).toBe('running');
    } finally { flow.mockRestore(); rmSync(application, { recursive: true, force: true }); }
  });

  it('does not link a plan of another name or a run in another repository', async () => {
    const { application, service, repairId, ownerRun, planFile } = await crossProjectRepair();
    try {
      ownerRun(application, join(application, 'docs/plans', 'capability-other_plan.md'));
      await service.reconcile();
      expect(store.capabilities.get(repairId)).toMatchObject({ repairRunId: null, repairItemId: null });
      store.upsertRun({ ...coordinator.getRun('owner'), workspaceCwd: repo });
      store.upsertItem({ ...coordinator.getItem('owner-item'), sourceRef: planFile });
      await service.reconcile();
      expect(store.capabilities.get(repairId)).toMatchObject({ repairRunId: null, repairItemId: null });
    } finally { rmSync(application, { recursive: true, force: true }); }
  });

  it('does not link a cancelled run', async () => {
    const { application, service, repairId, ownerRun, planFile } = await crossProjectRepair();
    try {
      ownerRun(application, planFile);
      store.upsertRun({ ...coordinator.getRun('owner'), status: 'cancelled' });
      await service.reconcile();
      expect(store.capabilities.get(repairId)).toMatchObject({ repairRunId: null });
    } finally { rmSync(application, { recursive: true, force: true }); }
  });

  it('does not link an owner item that already passed where Harness’s launcher asks for a probe, so a landed plan cannot rerun the original without one', async () => {
    const { application, service, hooks, repairId, ownerRun, planFile } = await crossProjectRepair();
    const pass = { verdict: 'PASS' as const, findings: [], gatesRun: [], documentComplete: true, needJames: [] };
    try {
      mkdirSync(join(application, 'scripts/remote-checks'), { recursive: true });
      writeFileSync(join(application, 'scripts/remote-checks/dev-app.js'), '');
      ownerRun(application, planFile);
      // A finished run whose matching item landed.
      store.upsertRun({ ...coordinator.getRun('owner'), status: 'completed' });
      store.upsertItem({ ...coordinator.getItem('owner-item'), state: 'landed', verdict: pass, workerInstanceId: null });
      await service.reconcile();
      expect(store.capabilities.get(repairId)).toMatchObject({ repairRunId: null, repairItemId: null });
      // The same landed item in a run still going.
      store.upsertRun({ ...coordinator.getRun('owner'), status: 'running' });
      await service.reconcile();
      expect(store.capabilities.get(repairId)).toMatchObject({ repairRunId: null, repairItemId: null });
      // Passed and waiting to land, or set aside after its PASS (it can land again without another review).
      for (const state of ['landing', 'parked'] as const) {
        store.upsertItem({ ...coordinator.getItem('owner-item'), state, verdict: pass });
        await service.reconcile();
        expect(store.capabilities.get(repairId)).toMatchObject({ repairRunId: null, repairItemId: null });
      }
      expect(hooks.retryOrigin).not.toHaveBeenCalled();
    } finally { rmSync(application, { recursive: true, force: true }); }
  });

  it.each(['completed', 'cancelled', 'paused'] as const)('links an owner item that already landed in a %s run where no probe is ever asked for, and reruns the original on it', async status => {
    const { application, service, hooks, repairId, ownerRun, planFile } = await crossProjectRepair();
    const pass = { verdict: 'PASS' as const, findings: [], gatesRun: [], documentComplete: true, needJames: [] };
    try {
      writeFileSync(join(repo, 'package.json'), '{"name":"app"}\n');
      coordinator.save({ ...coordinator.getItem('origin'), state: 'parked', parkReason: 'needs-setup', workerInstanceId: null, branchName: 'main' });
      ownerRun(application, planFile);
      // What the owner's run landed stays landed, whatever happened to the run afterwards.
      store.upsertRun({ ...coordinator.getRun('owner'), status });
      store.upsertItem({ ...coordinator.getItem('owner-item'), state: 'landed', verdict: pass, workerInstanceId: null });
      const resume = vi.fn(async (itemId: string) => { coordinator.transition(coordinator.getItem(itemId), 'queued', { parkReason: null }); });
      hooks.retryOrigin = id => retryCapabilityOrigin(coordinator, id, resume, () => undefined);
      await service.reconcile();
      expect(store.capabilities.get(repairId)).toMatchObject({ repairRunId: 'owner', repairItemId: 'owner-item', ownerRun: true, state: 'verifying-origin' });
      expect(resume).toHaveBeenCalledTimes(1);
      expect(store.capabilities.origins(repairId)[0]?.state).toBe('retrying');
    } finally { rmSync(application, { recursive: true, force: true }); }
  });

  it('does not link a landed owner item that never had an independent PASS', async () => {
    const { application, service, repairId, ownerRun, planFile } = await crossProjectRepair();
    try {
      ownerRun(application, planFile);
      store.upsertItem({ ...coordinator.getItem('owner-item'), state: 'landed', verdict: null, workerInstanceId: null });
      await service.reconcile();
      expect(store.capabilities.get(repairId)).toMatchObject({ repairRunId: null, repairItemId: null });
    } finally { rmSync(application, { recursive: true, force: true }); }
  });

  it('links an owner item still under review, and its PASS then needs the runtime probe where the repository has Harness’s launcher', async () => {
    const { application, service, repairId, ownerRun, planFile } = await crossProjectRepair();
    try {
      mkdirSync(join(application, 'scripts/remote-checks'), { recursive: true });
      writeFileSync(join(application, 'scripts/remote-checks/dev-app.js'), '');
      ownerRun(application, planFile);
      store.upsertItem({ ...coordinator.getItem('owner-item'), state: 'verifying', checkpointCommit: 'abc123' });
      await service.reconcile();
      expect(store.capabilities.get(repairId)).toMatchObject({ repairRunId: 'owner', repairItemId: 'owner-item' });
      expect(() => service.assertCanPass(coordinator.getItem('owner-item'))).toThrow(/runtime probe/);
    } finally { rmSync(application, { recursive: true, force: true }); }
  });

  it('keeps the linked item from starting another repair', async () => {
    const { application, service, repairId, ownerRun, planFile, gap } = await crossProjectRepair();
    try {
      ownerRun(application, planFile);
      await service.reconcile();
      const result = await service.reportGap('owner-worker', { item_id: 'owner-item', gap: { ...gap, capabilityKey: 'a-further-prerequisite' } });
      expect(result.repairId).toBe(repairId);
      expect(store.capabilities.forOrigin('owner-item')).toEqual([]);
      expect(store.capabilities.get(repairId)).toMatchObject({ state: 'waiting' });
    } finally { rmSync(application, { recursive: true, force: true }); }
  });
});

describe('runtime probe only where Harness can produce one', () => {
  const addLauncher = () => {
    mkdirSync(join(repo, 'scripts/remote-checks'), { recursive: true });
    writeFileSync(join(repo, 'scripts/remote-checks/dev-app.js'), '');
  };

  async function repairUnderReview() {
    const { service, gap } = fixture();
    const { repairId } = await service.reportGap('caller', { item_id: 'origin', gap });
    const repair = store.capabilities.get(repairId)!, run = coordinator.getRun('source');
    store.upsertRun({ ...run, id: 'repair-run', kind: 'plans', config: { ...run.config, capabilityRepairId: repair.id } });
    store.upsertItem(newPlanQueueItem('repair-item', 'repair-run', repair.planPath, Date.now(), { state: 'verifying', checkpointCommit: git(['rev-parse', 'HEAD']) }));
    store.capabilities.save({ ...repair, repairRunId: 'repair-run', repairItemId: 'repair-item', state: 'running' });
    return { service, repair };
  }

  it('lets a repair pass on its review alone in a project without Harness\'s launcher', async () => {
    const { service } = await repairUnderReview();
    expect(() => service.assertCanPass(coordinator.getItem('repair-item'))).not.toThrow();
  });

  it('still needs a fresh runtime probe for a repair in a project with Harness\'s launcher', async () => {
    const { service } = await repairUnderReview();
    addLauncher();
    expect(() => service.assertCanPass(coordinator.getItem('repair-item'))).toThrow('fresh independent runtime probe');
  });

  it('writes a repair plan without a runtime probe step where none can be produced', async () => {
    const { repair } = await repairUnderReview();
    const plan = readFileSync(repair.planPath, 'utf8');
    expect(plan).not.toContain('plan_queue_report_capability_probe');
    expect(plan).toContain('Leave the plan open until independent review demonstrates the action.');
    expect(plan).toContain('only after verified landing.');
  });

  it('keeps the runtime probe steps in a repair plan for a project with Harness\'s launcher', async () => {
    addLauncher();
    const { repair } = await repairUnderReview();
    const plan = readFileSync(repair.planPath, 'utf8');
    expect(plan).toContain('plan_queue_report_capability_probe');
    expect(plan).toContain('and a matching runtime receipt.');
  });

  it('tells the checker a repair without Harness\'s launcher needs no probe, and not to report the launcher as missing', async () => {
    await repairUnderReview();
    const rules = capabilityCheckerRules(coordinator.getItem('repair-item'), repo, true).join('\n');
    expect(rules).toContain('needs no runtime probe or launch receipt');
    expect(rules).toContain('do not report the missing launcher as a capability gap');
    expect(rules).not.toContain('must wait');
    addLauncher();
    expect(capabilityCheckerRules(coordinator.getItem('repair-item'), repo, true).join('\n')).toContain('independent PASS requires a current runtime probe');
  });

  it('asks for no probe from an item the Queue did not link to a repair, even with the launcher', async () => {
    await repairUnderReview();
    addLauncher();
    const rules = capabilityCheckerRules(coordinator.getItem('repair-item'), repo, false).join('\n');
    expect(rules).toContain('not a Queue-linked capability repair');
    expect(rules).not.toContain('independent PASS requires a current runtime probe');
    expect(rules).not.toContain('--checked-tree');
  });

  it('reads a receipt with a byte-order mark and names a receipt that is not JSON', async () => {
    const { service, gap } = fixture();
    const { repairId } = await service.reportGap('caller', { item_id: 'origin', gap });
    const item = coordinator.getItem('origin'), tree = git(['rev-parse', 'HEAD^{tree}']);
    store.capabilities.save({ ...store.capabilities.get(repairId)!, repairItemId: item.id });
    coordinator.save({ ...item, state: 'verifying', verifierInstanceId: 'checker', worktreePath: repo, checkpointCommit: git(['rev-parse', 'HEAD']) });
    coordinator.registerRole('checker', { role: 'verifier', runId: 'source', itemId: 'origin' });
    const now = Date.now(), operation = 'Seed the Windows copy', result = 'navigator.platform Win32';
    const body = JSON.stringify({ launch: { tree, root: repo, startedAt: new Date(now).toISOString(), computer: 'windows-pc', mode: 'windows' },
      runtime: { application: 'Harness', version: 'test-build', isPackaged: false }, operation, result, observedAt: now });
    const withBom = `\uFEFF${body}\r\n`;
    mkdirSync(join(repo, '_scratch'), { recursive: true }); writeFileSync(join(repo, '_scratch/probe-bom.json'), withBom);
    const probe = { computer: 'windows-pc' as const, runtimeBuild: tree, testedTree: tree, observedAt: now, operation, result,
      receiptPath: '_scratch/probe-bom.json', receiptSha256: createHash('sha256').update(withBom).digest('hex') };
    await service.reportProbe('checker', { item_id: item.id, probe });
    expect(store.capabilities.get(repairId)?.probeReceipt).toBe(withBom);
    const broken = '{ "launch": ';
    writeFileSync(join(repo, '_scratch/probe-bom.json'), broken);
    await expect(service.reportProbe('checker', { item_id: item.id, probe: { ...probe, receiptSha256: createHash('sha256').update(broken).digest('hex') } }))
      .rejects.toThrow('The probe receipt is not valid JSON.');
  });
});

describe('a job that landed closes its repair', () => {
  /** A repair whose own job is still being built, so a stop is visible through the hook. */
  async function runningRepair() {
    const made = fixture();
    const { repairId } = await made.service.reportGap('caller', { item_id: 'origin', gap: made.gap });
    coordinator.save({ ...coordinator.getItem('origin'), state: 'parked', workerInstanceId: null });
    landedRepair(store.capabilities.get(repairId)!);
    coordinator.save({ ...coordinator.getItem('repair-item'), state: 'working', landedCommit: null, verdict: null });
    store.upsertRun({ ...coordinator.getRun('repair-run'), status: 'running' });
    return { ...made, repairId };
  }

  it('withdraws a waiting check whose job landed by "Land anyway" and cancels the repair', async () => {
    const { service, gap, hooks } = fixture();
    const { repairId } = await service.reportGap('caller', { item_id: 'origin', gap });
    coordinator.save({ ...coordinator.getItem('origin'), state: 'landed', workerInstanceId: null, landedCommit: 'f'.repeat(40), checkpointCommit: null });
    await service.reconcile();
    expect(store.capabilities.origins(repairId)[0]?.state).toBe('withdrawn');
    expect(store.capabilities.get(repairId)?.state).toBe('cancelled');
    expect(hooks.controlRun).not.toHaveBeenCalled();
  });

  it('withdraws a waiting check whose job is landing and stops the repair run it is paying for', async () => {
    const { service, hooks, repairId } = await runningRepair();
    coordinator.save({ ...coordinator.getItem('origin'), state: 'landing' });
    await service.reconcile();
    expect(store.capabilities.origins(repairId)[0]?.state).toBe('withdrawn');
    expect(store.capabilities.get(repairId)?.state).toBe('cancelled');
    expect(hooks.controlRun).toHaveBeenCalledWith('repair-run', 'cancel');
  });

  it('leaves a retried check alone while its job is landing after the repair', async () => {
    const { service, hooks, repairId } = await runningRepair();
    const origin = store.capabilities.origins(repairId)[0]!;
    store.capabilities.setOriginState(origin, 'retrying');
    coordinator.save({ ...coordinator.getItem('origin'), state: 'landing' });
    await service.reconcile();
    expect(store.capabilities.origins(repairId)[0]?.state).toBe('retrying');
    expect(store.capabilities.get(repairId)?.state).not.toBe('cancelled');
    expect(hooks.controlRun).not.toHaveBeenCalledWith('repair-run', 'cancel');
  });

  it('still passes a retried check that landed on its reviewed checkpoint with a PASS, and resolves the repair', async () => {
    const { service, repairId } = await runningRepair();
    const origin = store.capabilities.origins(repairId)[0]!, checkpoint = git(['rev-parse', 'HEAD']);
    store.capabilities.setOriginState(origin, 'retrying');
    store.capabilities.recordCheck(origin, { checkpoint } as NonNullable<typeof origin.verification>);
    coordinator.save({ ...coordinator.getItem('origin'), state: 'landed', checkpointCommit: checkpoint, landedCommit: checkpoint,
      verdict: { verdict: 'PASS', findings: [], gatesRun: [], documentComplete: true, needJames: [] } });
    await service.reconcile();
    expect(store.capabilities.origins(repairId)[0]?.state).toBe('passed');
    expect(store.capabilities.get(repairId)?.state).toBe('resolved');
  });

  it('does not stop a repair that the repository owner is running when the original lands', async () => {
    const { service, hooks, repairId } = await runningRepair();
    store.capabilities.save({ ...store.capabilities.get(repairId)!, ownerRun: true });
    coordinator.save({ ...coordinator.getItem('origin'), state: 'landed', landedCommit: 'f'.repeat(40) });
    await service.reconcile();
    expect(store.capabilities.get(repairId)?.state).toBe('cancelled');
    expect(hooks.controlRun).not.toHaveBeenCalled();
  });
});
