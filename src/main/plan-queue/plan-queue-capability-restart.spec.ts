/**
 * A job set aside for a missing control is restarted while the repair for it is unfinished. The restart checks the job
 * again: it goes to review once its worker finishes, and passes only with its checker's evidence for the original check.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { PlanQueueCapabilityGap } from '@contracts/schemas/plan-queue';
import { coordinator, fake, git, implement, itemIdOf, never, pass, repo, store, waitForRun, writeDoc, type FakeInstance, type Script } from './plan-queue-coordinator.test-helpers';
import { capabilityLinks } from './plan-queue-capability-links';
import { landing } from './plan-queue-coordinator.test-mocks';
import { PlanQueueCapabilityService, type CapabilityHooks } from './plan-queue-capability-service';
import { newPlanQueueItem } from './plan-queue-state';
import { authoriseSetAsideRepairs, enableCapabilityRepairs, noteResumedCapabilityItem } from './plan-queue-capability-control';

// The app's own settings file, which only the app can open: a repair's run reads the saved checks and account rules.
vi.mock('../core/config/settings-manager', () => ({
  getSettingsManager: () => ({ get: () => 'queue-page', getAll: () => ({ planQueueAccountRules: { never: [], last: [] }, providerAccountProfiles: [], copilotAccountProfiles: [] }) }),
}));

// The computer the tests run on may have none of the AI tools a repair's run needs.
vi.mock('./plan-queue-run-preflight', async original => ({ ...await original<object>(), preflightResumedRun: vi.fn(async () => undefined) }));
vi.mock('./plan-queue-routing', async original => ({ ...await original<object>(), assertRoutingInstalled: vi.fn(async () => undefined) }));

vi.mock('./plan-queue-landing', async (original) =>
  (await import('./plan-queue-coordinator.test-mocks')).withLandingHooks(await original()));

// Tests that start a whole run wait up to 30 seconds for it (waitForRun).
vi.setConfig({ testTimeout: 60_000, hookTimeout: 30_000 });

const gapFor = (over: Partial<PlanQueueCapabilityGap> = {}): PlanQueueCapabilityGap => ({
  capabilityKey: 'test-fixture', check: 'Owned fixture', requiredAction: 'Create owned fixture', platform: 'macos', provider: 'codex', classification: 'capability',
  attempts: [{ operation: 'Discover existing fixture controls', observedAt: Date.now(), result: 'No suitable owned fixture API.' }], alternative: 'Production state is outside the task.',
  expectedResult: 'Fixture is created and removed.', implementation: 'Extend the test-owned fixture API and test resource ownership.', ...over,
});
const report = (instance: FakeInstance, over: Partial<PlanQueueCapabilityGap> = {}) => coordinator.capabilities.reportGap(instance.id, { item_id: itemIdOf(instance), gap: gapFor(over) });
const reportsGap: Script = async (instance) => { await report(instance); };

/** A job whose worker reported a missing control, set aside with its repair not started. */
async function setAsideForRepair(worker: Script = reportsGap) {
  const parent = fake.addParent();
  writeDoc('docs/plans/fixture_plan.md', '# Fixture\n- [ ] Owned fixture\n');
  fake.scripts.worker = worker;
  const { run } = await coordinator.startRun({ parentInstanceId: parent.id, kind: 'plans', glob: 'docs/plans/fixture_plan.md' });
  await waitForRun(run.id);
  const itemId = store.listItems(run.id)[0]!.id, repairId = store.capabilities.forOrigin(itemId)[0]!.id;
  expect(coordinator.getItem(itemId)).toMatchObject({ state: 'parked', parkReason: 'needs-setup' });
  expect(checkState(repairId)).toBe('waiting');
  return { runId: run.id, itemId, repairId };
}
const checkState = (repairId: string) => store.capabilities.origins(repairId)[0]!.state;

/** The repair's own job, in a run of its own. */
function repairJob(runId: string, repairId: string, state: 'working' | 'landed') {
  const run = coordinator.getRun(runId), repair = store.capabilities.get(repairId)!;
  store.upsertRun({ ...run, id: 'repair-run', status: 'completed', endedAt: Date.now(), config: { ...run.config, capabilityRepairId: repairId } });
  store.upsertItem(newPlanQueueItem('repair-item', 'repair-run', repair.planPath, Date.now(), { state }));
  store.capabilities.save({ ...repair, repairRunId: 'repair-run', repairItemId: 'repair-item', state: 'running' });
}
const mergeRepair = () => store.upsertItem({ ...coordinator.getItem('repair-item'), state: 'landed' });
/** Proves every check being run again, then passes the job. */
const provesAndPasses: Script = async (instance, message, all) => {
  const itemId = itemIdOf(instance);
  for (const repair of store.capabilities.forOrigin(itemId)) for (const origin of store.capabilities.origins(repair.id)) {
    if (origin.state === 'retrying' || origin.state === 'rechecking') coordinator.capabilities.reportCheck(instance.id, { item_id: itemId, repair_id: repair.id, check: origin.check, evidence: 'The fixture was created and removed.' });
  }
  await pass(instance, message, all);
};
/** Fails the job for something missing on the computer, without reporting a gap. */
const lacksSetup: Script = (instance) => {
  coordinator.reportVerdict(instance.id, { item_id: itemIdOf(instance), verdict: 'FAIL', findings: [{ severity: 'high', confidence: 1, kind: 'environment', missing: 'An owned fixture', summary: 'The fixture could not be created here.' }],
    gates_run: [], document_complete: false, need_james: [], not_checked: [] });
};

describe('restarting a job whose repair is unfinished', () => {
  it('sends the finished job to review, and merges it on its checker\'s evidence for the original check', async () => {
    const { runId, itemId, repairId } = await setAsideForRepair();
    let refusal = '';
    fake.scripts.worker = implement;
    fake.scripts.verifier = async (instance, message, all) => {
      try { await pass(instance, message, all); } catch (error) { refusal = (error as Error).message; }
      coordinator.capabilities.reportCheck(instance.id, { item_id: itemId, repair_id: repairId, check: 'Owned fixture', evidence: 'The fixture was created and removed.' });
      await pass(instance, message, all);
    };
    await coordinator.control({ action: 'resume-item', itemId });
    await waitForRun(runId);
    expect(coordinator.getItem(itemId).state).toBe('landed');
    expect(refusal).toContain('Report independent evidence for every retried original check');
    await coordinator.capabilities.reconcile();
    expect(checkState(repairId)).toBe('passed');
    expect(store.capabilities.get(repairId)?.state).toBe('resolved');
  });

  it('sets the job aside again when its worker reports the same gap, and says nothing about a merged repair', async () => {
    const { runId, itemId, repairId } = await setAsideForRepair();
    await coordinator.control({ action: 'resume-item', itemId });
    await waitForRun(runId);
    expect(coordinator.getItem(itemId)).toMatchObject({ state: 'parked', parkReason: 'needs-setup' });
    expect(checkState(repairId)).toBe('waiting');
    const repair = store.capabilities.get(repairId)!;
    expect(repair.heldForOwner).not.toBe(true);
    expect(repair.detail).not.toContain('did not satisfy the original check');
  });

  it.each(['parked', 'landed'] as const)('keeps a cancelled repair cancelled when the gap is reported again (its own job %s)', async (state) => {
    const { runId, itemId, repairId } = await setAsideForRepair();
    // Any finished job stands in for the repair's own.
    const own = { ...coordinator.getItem(itemId), id: 'repair-item', sourceRef: store.capabilities.get(repairId)!.planPath, state };
    store.upsertItem(own);
    store.capabilities.save({ ...store.capabilities.get(repairId)!, repairRunId: runId, repairItemId: own.id, state: 'cancelled' });
    let during = '';
    fake.scripts.worker = async (instance) => { during = checkState(repairId); await report(instance); };
    await coordinator.control({ action: 'resume-item', itemId });
    await waitForRun(runId);
    expect(during).toBe('rechecking');
    expect(checkState(repairId)).toBe('waiting');
    expect(store.capabilities.get(repairId)?.state).toBe('cancelled');
    expect(coordinator.getItem(itemId)).toMatchObject({ state: 'parked', parkReason: 'needs-setup' });
  });

  it('waits for the repair again when its review ends without a gap report, and runs again once the repair merges', async () => {
    const { runId, itemId, repairId } = await setAsideForRepair();
    repairJob(runId, repairId, 'working');
    fake.scripts.worker = implement;
    fake.scripts.verifier = lacksSetup;
    await coordinator.control({ action: 'resume-item', itemId });
    await waitForRun(runId);
    expect(coordinator.getItem(itemId)).toMatchObject({ state: 'parked', parkReason: 'needs-setup' });
    await coordinator.capabilities.reconcile();
    expect(checkState(repairId)).toBe('waiting');
    fake.scripts.verifier = provesAndPasses;
    mergeRepair();
    coordinator.requestPump();
    await vi.waitFor(() => expect(coordinator.getItem(itemId).state).toBe('landed'), { timeout: 30_000 });
    await coordinator.capabilities.reconcile();
    expect(checkState(repairId)).toBe('passed');
  });

  it('lets a repair nobody had allowed start, once the resumed job is set aside again', async () => {
    const { runId, itemId, repairId } = await setAsideForRepair();
    fake.scripts.worker = implement;
    fake.scripts.verifier = lacksSetup;
    await coordinator.control({ action: 'resume-item', itemId });
    await waitForRun(runId);
    fake.scripts.worker = never;
    await enableCapabilityRepairs(coordinator, runId, repo, () => undefined);
    await coordinator.capabilities.reconcile();
    const { state, detail } = store.capabilities.get(repairId)!;
    expect(`${state}: ${detail}`).toMatch(/^running: /);
  });

  it('waits again for every repair when the worker reports only one of its gaps', async () => {
    const other = { capabilityKey: 'second-fixture', check: 'Second fixture', requiredAction: 'Create a second fixture' };
    const { runId, itemId } = await setAsideForRepair(async (instance) => { await report(instance); await report(instance, other); });
    fake.scripts.worker = reportsGap;
    await coordinator.control({ action: 'resume-item', itemId });
    await waitForRun(runId);
    await coordinator.capabilities.reconcile();
    const states = store.capabilities.forOrigin(itemId).map((repair) => checkState(repair.id));
    expect(states).toEqual(['waiting', 'waiting']);
  });

  it('starts again on the merged repair, and does not call it failed, when it merged during the turn that reported the gaps', async () => {
    const second = { check: 'Second check' };
    const { runId, itemId, repairId } = await setAsideForRepair(async (instance) => { await report(instance); await report(instance, second); });
    repairJob(runId, repairId, 'working');
    const held: (boolean | undefined)[] = [];
    let turns = 0;
    fake.scripts.worker = async (instance, message, all) => {
      turns += 1;
      if (turns > 1) return implement(instance, message, all);
      mergeRepair();
      for (const over of [{}, second]) {
        await report(instance, over);
        await coordinator.capabilities.reconcile();
        held.push(store.capabilities.get(repairId)!.heldForOwner);
      }
    };
    fake.scripts.verifier = provesAndPasses;
    await coordinator.control({ action: 'resume-item', itemId });
    await vi.waitFor(() => expect(coordinator.getItem(itemId).state).toBe('landed'), { timeout: 30_000 });
    expect(turns).toBe(2);
    expect(held).not.toContain(true);
    expect(store.capabilities.get(repairId)?.detail).not.toContain('did not satisfy the original check');
  });

  it('calls a merged repair failed when a job resumed after it merged reports the gap again', async () => {
    const { runId, itemId, repairId } = await setAsideForRepair();
    repairJob(runId, repairId, 'landed');
    await coordinator.control({ action: 'resume-item', itemId });
    await waitForRun(runId);
    expect(store.capabilities.get(repairId)).toMatchObject({ state: 'waiting', heldForOwner: true });
  });

  it('keeps the proof of a job whose merge is blocked, builds no repair for it, and needs new proof after more work', async () => {
    const { runId, itemId, repairId } = await setAsideForRepair();
    let base = 0;
    const baseMoves = () => {
      base += 1;
      writeFileSync(join(repo, `other-${base}.txt`), 'other\n');
      git(['add', `other-${base}.txt`]);
      git(['commit', '-q', '--no-verify', '-m', 'other work']);
    };
    fake.scripts.worker = implement;
    // The base branch moves during the review, so landing merges it in and saves a newer checkpoint than the proof names.
    fake.scripts.verifier = async (instance, message, all) => { baseMoves(); await provesAndPasses(instance, message, all); };
    landing.mergeCheckTimeout = true;
    await coordinator.control({ action: 'resume-item', itemId });
    await waitForRun(runId);
    expect(coordinator.getItem(itemId)).toMatchObject({ state: 'parked', parkReason: 'land-blocked', verdict: { verdict: 'PASS' } });
    expect(store.capabilities.origins(repairId)[0]!.verification?.checkpoint).not.toBe(coordinator.getItem(itemId).checkpointCommit);
    await enableCapabilityRepairs(coordinator, runId, repo, () => undefined);
    await coordinator.capabilities.reconcile();
    expect(checkState(repairId)).toBe('rechecking');
    expect(store.capabilities.get(repairId)?.repairRunId).toBeNull();
    // The Set aside page and its agent see a blocked merge, not a job waiting for a repair that is never built.
    expect(capabilityLinks(store, [itemId]).get(itemId)).toEqual([expect.objectContaining({ open: false, nextAction: 'none' })]);

    // The merge finds a conflict, so a worker changes the job and its next review has to prove the check afresh.
    landing.mergeCheckTimeout = false;
    landing.conflict = true;
    let refusal = '';
    fake.scripts.verifier = async (instance, message, all) => {
      landing.conflict = false;
      try { await pass(instance, message, all); } catch (error) { refusal = (error as Error).message; }
      await provesAndPasses(instance, message, all);
    };
    await coordinator.control({ action: 'retry-landing', itemId });
    await vi.waitFor(() => expect(coordinator.getItem(itemId).state).toBe('landed'), { timeout: 30_000 });
    expect(refusal).toContain('Report independent evidence for every retried original check');
  });

  it('leaves a merged repair alone when one of its jobs is resumed by hand during the queue\'s own restart of another', async () => {
    const { runId, itemId, repairId } = await setAsideForRepair();
    repairJob(runId, repairId, 'landed');
    const { sourceRunId, repository, config, accountRules, gap } = store.capabilities.get(repairId)!;
    const jobs = [itemId, 'second', 'third'];
    for (const id of jobs.slice(1)) {
      store.upsertItem({ ...coordinator.getItem(itemId), id, branchName: null, worktreePath: null, sourceRef: writeDoc(`docs/plans/${id}_plan.md`, '# Other\n') });
      store.capabilities.attach({ repository, sourceRunId, itemId: id, gap, config, accountRules, planDirectory: 'docs/plans', reportedBy: { instanceId: 'caller', role: 'worker', round: 1, at: Date.now() } });
    }
    const hooks: CapabilityHooks = { currentTriage: () => true, forgetTriage: () => undefined, accountRules: () => ({ never: [], last: [] }), excludedProviders: () => [], sourceSettled: () => true, controlRun: async () => undefined,
      // The queue's own restart refuses a job with nothing left to run again (`retryCapabilityOrigin`).
      retryOrigin: async (id) => {
        if (id === itemId) noteResumedCapabilityItem(coordinator, runId, 'second', null);
        else if (id === 'second') throw new Error('The original item has no recorded capability retry.');
        return true;
      } };
    await new PlanQueueCapabilityService(coordinator, hooks).reconcile();
    expect(store.capabilities.get(repairId)).toMatchObject({ state: 'verifying-origin' });
    expect(store.capabilities.get(repairId)?.heldForOwner).not.toBe(true);
    expect(store.capabilities.origins(repairId).map(({ state }) => state)).toEqual(['retrying', 'retrying', 'retrying']);
  });

  it('judges the merged repair when a job resumed before the merge is resumed again after it', async () => {
    const { runId, itemId, repairId } = await setAsideForRepair();
    repairJob(runId, repairId, 'working');
    noteResumedCapabilityItem(coordinator, runId, itemId, null);
    expect(checkState(repairId)).toBe('rechecking');
    mergeRepair();
    noteResumedCapabilityItem(coordinator, runId, itemId, null);
    expect(checkState(repairId)).toBe('retrying');
  });

  it('lets Sort out allow a repair another run reported first, before the queue has marked the job as waiting again', async () => {
    const { runId, itemId, repairId } = await setAsideForRepair();
    store.upsertRun({ ...coordinator.getRun(runId), id: 'first-reporter' });
    store.capabilities.save({ ...store.capabilities.get(repairId)!, state: 'waiting', sourceRunId: 'first-reporter' });
    store.capabilities.setOriginState(store.capabilities.origins(repairId)[0]!, 'rechecking');
    vi.spyOn(coordinator, 'requestPump').mockImplementation(() => undefined);
    await authoriseSetAsideRepairs(coordinator, [itemId], async () => undefined);
    expect(coordinator.getRun('first-reporter').config.capabilityRepairItemIds).toEqual([itemId]);
  });

  it('leaves what only a person can give waiting for them', async () => {
    const { runId, itemId } = await setAsideForRepair();
    const repair = store.capabilities.attach({ ...store.capabilities.forOrigin(itemId)[0]!, itemId, planDirectory: 'docs/plans',
      gap: gapFor({ capabilityKey: 'approval', check: 'Approval', classification: 'human-authority' }), reportedBy: { instanceId: 'caller', role: 'worker', round: 1, at: Date.now() } });
    noteResumedCapabilityItem(coordinator, runId, itemId, null);
    expect(checkState(repair.id)).toBe('waiting');
  });
});
