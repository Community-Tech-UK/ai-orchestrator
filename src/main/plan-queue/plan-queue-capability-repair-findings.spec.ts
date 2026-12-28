import { describe, expect, it } from 'vitest';
import { vi } from 'vitest';
import { DEFAULT_PLAN_QUEUE_CONFIG, type PlanQueueCapabilityGap } from '@contracts/schemas/plan-queue';
import { coordinator, fake, itemIdOf, planDoc, repo, store, waitForRun, writeDoc } from './plan-queue-coordinator.test-helpers';
import { newPlanQueueItem } from './plan-queue-state';
import { noteResumedCapabilityItem } from './plan-queue-capability-control';
import type { CapabilityRepair } from './plan-queue-capability-store';

// The stand-ins every coordinator spec installs: see the module imported below.
vi.mock('./plan-queue-gate-receipts', async (original) =>
  (await import('./plan-queue-coordinator.test-mocks')).withScriptedGates(await original()));
vi.mock('./plan-queue-landing', async (original) =>
  (await import('./plan-queue-coordinator.test-mocks')).withLandingHooks(await original()));
vi.mock('../workspace/git/worktree-integration', async (original) =>
  (await import('./plan-queue-coordinator.test-mocks')).withPromotionHook(await original()));

const base = { gates_run: [], document_complete: true, need_james: [], not_checked: [] };
const FINDING = { severity: 'high' as const, confidence: 85, summary: 'The session never answered.', file: 'a.txt:1' };
const OWN_ACTION = 'Create a disposable restricted session';
const FURTHER_ACTION = 'Install the signed test build on the test Mac';

const gap = (requiredAction: string, capabilityKey: string): PlanQueueCapabilityGap => ({
  capabilityKey, check: 'Disposable session', requiredAction, platform: 'macos', provider: 'codex', classification: 'capability',
  attempts: [{ operation: 'Discover session tools', observedAt: Date.now(), result: 'No creation operation.' }],
  alternative: 'The production app is outside the test boundary.', expectedResult: 'The session answers and is removed.',
  implementation: 'Extend the owned test session controls and enforce scope with tests.',
});

/** An owner's job that waits for a repair, as a repair's origin. */
function seedOrigin(parentId: string): CapabilityRepair {
  store.upsertRun({ id: 'source', parentInstanceId: parentId, parentHistoryThreadId: null, kind: 'livetests', workspaceCwd: repo,
    status: 'running', config: { ...DEFAULT_PLAN_QUEUE_CONFIG.livetests, capabilityRepairRepository: repo }, relaxation: null,
    workerProvider: 'claude', workerModel: null, startedAt: Date.now() - 1000, endedAt: null });
  const document = writeDoc('docs/plans/origin_livetest.md', '# Runtime checks\n- [ ] Disposable session\n');
  store.upsertItem(newPlanQueueItem('origin', 'source', document, Date.now() - 1000, { state: 'parked', parkReason: 'needs-setup' }));
  return store.capabilities.attach({ repository: repo, sourceRunId: 'source', itemId: 'origin', gap: gap(OWN_ACTION, 'owned-session'),
    config: coordinator.getRun('source').config, accountRules: { never: [], last: [] }, planDirectory: 'docs/plans',
    reportedBy: { instanceId: 'earlier-worker', role: 'worker', round: 1, at: Date.now() } });
}

describe('a repair job whose checker reports a further prerequisite and then FAIL', { timeout: 30_000 }, () => {
  async function runRepairJobThatNeedsMore() {
    planDoc('2026-01-01-repair');
    const parent = fake.addParent();
    const repair = seedOrigin(parent.id);
    fake.scripts.verifier = async (instance) => {
      const itemId = itemIdOf(instance), item = coordinator.getItem(itemId), run = coordinator.getRun(item.runId);
      // This job is the repair's own job, as a repair run's job is.
      store.upsertRun({ ...run, config: { ...run.config, capabilityRepairId: repair.id } });
      store.capabilities.save({ ...store.capabilities.get(repair.id)!, repairRunId: run.id, repairItemId: itemId, state: 'running' });
      await coordinator.capabilities.reportGap(instance.id, { item_id: itemId, gap: gap(FURTHER_ACTION, 'signed-build') });
      coordinator.reportVerdict(instance.id, { item_id: itemId, ...base, verdict: 'FAIL', findings: [FINDING] });
    };
    const { run } = await coordinator.startRun({ parentInstanceId: parent.id, kind: 'plans' });
    await waitForRun(run.id);
    return { run, repair, itemId: coordinator.getRunDto(run.id)!.items[0].id };
  }

  it('parks the job, stores the checker\'s verdict and says what is needed', async () => {
    const { run, repair, itemId } = await runRepairJobThatNeedsMore();
    expect(coordinator.getItem(itemId)).toMatchObject({ state: 'parked', parkReason: 'needs-setup' });
    expect(coordinator.getItem(itemId).detail).toContain(FURTHER_ACTION);
    expect(store.capabilities.get(repair.id)!.detail).toContain(FURTHER_ACTION);
    expect(coordinator.capabilities.summaries('source')[0]!.detail).toContain(FURTHER_ACTION);
    const rounds = coordinator.listVerdictEvidence(run.id).get(itemId)!;
    expect(rounds.map(entry => [entry.round, entry.comparison, entry.receipt?.verdict, entry.stored?.verdict])).toEqual([[1, 'matches', 'FAIL', 'FAIL']]);
    expect(rounds[0]!.stored?.findings).toEqual([{ severity: 'high', summary: FINDING.summary, file: FINDING.file }]);
    // A FAIL does not send the job back for a fix round while it waits.
    expect(fake.created.filter(i => i.role === 'worker')).toHaveLength(1);
    expect(fake.created.filter(i => i.role === 'verifier')).toHaveLength(1);
  });

  it('keeps the same words through a later queue pass', async () => {
    const { repair, itemId } = await runRepairJobThatNeedsMore();
    const parked = coordinator.getItem(itemId).detail, summary = store.capabilities.get(repair.id)!.detail;
    await coordinator.capabilities.reconcile(); await coordinator.capabilities.reconcile();
    expect(coordinator.getItem(itemId).detail).toBe(parked);
    expect(store.capabilities.get(repair.id)).toMatchObject({ state: 'waiting', detail: summary });
    expect(summary).toContain(FURTHER_ACTION);
  });

  it.each(['investigating', 'planned', 'waiting'] as const)('keeps the original job parked before a %s repair has a job', async state => {
    const repair = seedOrigin(fake.addParent().id);
    store.capabilities.save({ ...repair, state });
    const other = fake.addParent();
    await expect(coordinator.control({ action: 'resume-item', itemId: 'origin' }, other.id)).rejects.toThrow('waiting for a repair');
    expect(coordinator.getItem('origin').state).toBe('parked');
    expect(store.capabilities.get(repair.id)).toMatchObject({ state, repairItemId: null });
    expect(store.history.listEvents('origin').some(event => event.toState === 'queued')).toBe(false);
  });

  it('keeps the original job parked while another session resumes its unfinished repair', async () => {
    const { repair, itemId } = await runRepairJobThatNeedsMore();
    const other = fake.addParent();
    other.provider = 'copilot';
    const resumeOriginal = () => coordinator.control({ action: 'resume-item', itemId: 'origin' }, other.id);
    await expect(resumeOriginal()).rejects.toThrow('waiting for a repair');
    fake.scripts.worker = () => new Promise<void>(() => undefined);
    await coordinator.control({ action: 'resume-item', itemId }, other.id);
    await expect(resumeOriginal()).rejects.toThrow('waiting for a repair');
    expect(coordinator.getItem('origin').state).toBe('parked');
    expect(store.capabilities.origins(repair.id)[0].state).toBe('waiting');
    expect(store.history.listEvents('origin').some(event => event.toState === 'queued')).toBe(false);
  });

  it('lets a different session resume the same repair after setup, keeping the original checks open', async () => {
    const { run, repair, itemId } = await runRepairJobThatNeedsMore();
    const other = fake.addParent();
    other.provider = 'codex';
    // A run pause and a job waiting on setup are independent.
    store.upsertRun({ ...coordinator.getRun(run.id), status: 'paused', endedAt: null });
    await coordinator.control({ action: 'resume', runId: run.id }, other.id);
    expect(store.capabilities.get(repair.id)?.furtherPrerequisite).toBe(FURTHER_ACTION);
    await coordinator._whenSettledForTesting();
    const before = store.capabilities.get(repair.id)!;
    store.capabilities.save({ ...before, prerequisite: { ...before.prerequisite!, gap: { ...before.prerequisite!.gap, classification: 'human-authority' } } });
    await expect(coordinator.control({ action: 'resume-item', itemId }, other.id)).rejects.toThrow('from James');
    expect(coordinator.getItem(itemId).state).toBe('parked');
    store.capabilities.save(before);
    fake.scripts.worker = () => new Promise<void>(() => undefined);
    await coordinator.control({ action: 'resume-item', itemId }, other.id);
    expect(store.capabilities.get(repair.id)).toMatchObject({ state: 'running', repairRunId: run.id, repairItemId: itemId });
    expect(store.capabilities.origins(repair.id)[0].state).toBe('waiting');
    expect(coordinator.getRun(run.id).parentInstanceId).toBe(run.parentInstanceId);
    expect(store.history.listEvents(itemId).find(event => event.toState === 'queued' && event.fromState === 'parked')?.detailHead)
      .toBe(`Resumed by session ${other.id}.`);
  });

  it('clears the prerequisite when its owner resumes the repair job, so the next pass reads the job again', async () => {
    const { run, repair, itemId } = await runRepairJobThatNeedsMore();
    noteResumedCapabilityItem(coordinator, run.id, itemId, null);
    const resumed = store.capabilities.get(repair.id)!;
    expect(resumed.state).toBe('running');
    expect(resumed.furtherPrerequisite).toBeUndefined();
    expect(coordinator.capabilities.waitingForRepair(itemId)).toBe(false);
    // The job is parked still (the test did not run the resume itself), and the repair now reads as set aside, as before.
    await coordinator.capabilities.reconcile();
    expect(store.capabilities.get(repair.id)).toMatchObject({ state: 'waiting', detail: expect.stringContaining('set aside') });
  });

  it('clears the prerequisite when its owner discards the repair job, and keeps it cleared through a later pass', async () => {
    const { repair, itemId } = await runRepairJobThatNeedsMore();
    expect(store.capabilities.get(repair.id)!.furtherPrerequisite).toBe(FURTHER_ACTION);
    await coordinator.control({ action: 'discard-item', itemId });
    expect(store.capabilities.get(repair.id)!.furtherPrerequisite).toBeUndefined();
    await coordinator.capabilities.reconcile();
    expect(store.capabilities.get(repair.id)!.state).toBe('cancelled');
    expect(store.capabilities.get(repair.id)!.furtherPrerequisite).toBeUndefined();
  });
});

describe('an original job whose checker reports a missing control and then FAIL', { timeout: 30_000 }, () => {
  it('stores the verdict and parks the job with the missing control named, through a later queue pass', async () => {
    planDoc('2026-01-01-origin');
    const parent = fake.addParent();
    fake.scripts.verifier = async (instance) => {
      const itemId = itemIdOf(instance);
      await coordinator.capabilities.reportGap(instance.id, { item_id: itemId, gap: gap(OWN_ACTION, 'owned-session') });
      coordinator.reportVerdict(instance.id, { item_id: itemId, ...base, verdict: 'FAIL', findings: [FINDING] });
    };
    const { run } = await coordinator.startRun({ parentInstanceId: parent.id, kind: 'plans' });
    await waitForRun(run.id);
    const itemId = coordinator.getRunDto(run.id)!.items[0].id;
    expect(coordinator.getItem(itemId)).toMatchObject({ state: 'parked', parkReason: 'needs-setup' });
    expect(coordinator.getItem(itemId).detail).toContain(OWN_ACTION);
    const rounds = coordinator.listVerdictEvidence(run.id).get(itemId)!;
    expect(rounds.map(entry => [entry.round, entry.comparison, entry.stored?.verdict])).toEqual([[1, 'matches', 'FAIL']]);
    expect(fake.created.filter(i => i.role === 'worker')).toHaveLength(1);
    await coordinator.capabilities.reconcile(); await coordinator.capabilities.reconcile();
    expect(coordinator.getItem(itemId).detail).toContain(OWN_ACTION);
    expect(coordinator.getItem(itemId)).toMatchObject({ state: 'parked', parkReason: 'needs-setup' });
  });
});

describe('what a job waiting for a repair is parked with', () => {
  it('names nothing when no reported gap says what is needed, so the short fallback is used and logged', () => {
    const repair = seedOrigin(fake.addParent().id);
    // A repair set aside for some other reason: its job is waiting, but nobody reported a further prerequisite.
    store.upsertItem(newPlanQueueItem('repair-item', 'source', repair.planPath, Date.now() - 1000, { state: 'working' }));
    store.capabilities.save({ ...repair, repairRunId: 'source', repairItemId: 'repair-item', state: 'waiting', detail: 'The repair is set aside.' });
    expect(coordinator.capabilities.waitingForRepair('repair-item')).toBe(true);
    expect(coordinator.capabilities.waitingDetail('repair-item')).toBeNull();
  });
});
