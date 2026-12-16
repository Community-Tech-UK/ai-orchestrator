/**
 * A reviewer the queue stops on purpose is not a failed start. A Codex session's `readyPromise` covers its first turn, so a
 * pause that stops a reviewer in that turn rejects it. The real `stopInstance` runs here; only the sessions are scripted.
 * A reviewer that fails by itself in the same turn (the tracker reports it, and `finishVerification` stops it) still counts.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { machineGates } from './plan-queue-coordinator.test-mocks';
import { coordinator, fake, planDoc, defineDefaultScripts, never, store, type FakeInstance } from './plan-queue-coordinator.test-helpers';

vi.mock('./plan-queue-gate-receipts', async (original) =>
  (await import('./plan-queue-coordinator.test-mocks')).withScriptedGates(await original()));
vi.mock('./plan-queue-landing', async (original) =>
  (await import('./plan-queue-coordinator.test-mocks')).withLandingHooks(await original()));
vi.mock('../workspace/git/worktree-integration', async (original) =>
  (await import('./plan-queue-coordinator.test-mocks')).withPromotionHook(await original()));

/** Reviewers stay in their first turn until their session is terminated, which rejects the start as Codex's runtime does. */
function reviewersStuckInFirstTurn(options: { alreadyErrored?: boolean } = {}): void {
  const rejectors = new Map<string, (error: Error) => void>();
  const create = fake.createInstance.bind(fake);
  fake.createInstance = async (config) => {
    const created = await create(config);
    if (config.metadata?.['planQueueRole'] !== 'verifier') return created;
    // Already failed when the tracker first looks at it, so the failure is reported from inside `track`.
    if (options.alreadyErrored) fake.live.get(created.id)!.status = 'error';
    return { ...created, readyPromise: new Promise<void>((_resolve, reject) => { rejectors.set(created.id, reject); }) };
  };
  const terminate = fake.terminateInstance.bind(fake);
  fake.terminateInstance = async (id) => { await terminate(id); rejectors.get(id)?.(new Error('Codex app-server runtime closed')); };
}

async function startTwoReviewers(options: { alreadyErrored?: boolean } = {}): Promise<{ runId: string; reviewers: FakeInstance[] }> {
  planDoc('2026-01-01-alpha');
  planDoc('2026-01-01-beta');
  fake.scripts.verifier = never;
  reviewersStuckInFirstTurn(options);
  const { run } = await coordinator.startRun({ parentInstanceId: fake.addParent().id, kind: 'plans', config: { workerSlots: 2, verificationSlots: 2 } });
  await vi.waitFor(() => expect(fake.created.filter(instance => instance.role === 'verifier')).toHaveLength(2), { timeout: 20_000, interval: 25 });
  return { runId: run.id, reviewers: fake.created.filter(instance => instance.role === 'verifier') };
}

describe('reviewers in their first turn when the queue stops them', { timeout: 40_000 }, () => {
  void machineGates;
  beforeEach(() => defineDefaultScripts());

  it('keeps the provider in use when a pause stops both of them', async () => {
    const { runId, reviewers } = await startTwoReviewers();
    const provider = reviewers[0].provider!;
    await coordinator.control({ action: 'pause', runId });
    await coordinator._whenSettledForTesting();
    expect(fake.live.size).toBe(1); // the parent chat only
    expect(store.checkerHealth.outProviders()).toEqual([]);
    expect(store.checkerHealth.isOut(provider, Date.now())).toBe(false);
    expect(store.listItems(runId).map(item => item.erroredRounds)).toEqual([0, 0]);
  });

  it('still counts reviewers that fail by themselves before their start settles', async () => {
    const { reviewers } = await startTwoReviewers();
    const provider = reviewers[0].provider!;
    for (const reviewer of reviewers) fake.setStatus(reviewer, 'error');
    await vi.waitFor(() => expect(store.checkerHealth.isOut(provider, Date.now())).toBe(true), { timeout: 20_000, interval: 25 });
  });

  it('counts reviewers that the tracker already finds failed on its first status check', async () => {
    const { reviewers } = await startTwoReviewers({ alreadyErrored: true });
    const provider = reviewers[0].provider!;
    await vi.waitFor(() => expect(store.checkerHealth.isOut(provider, Date.now())).toBe(true), { timeout: 20_000, interval: 25 });
  });
});
