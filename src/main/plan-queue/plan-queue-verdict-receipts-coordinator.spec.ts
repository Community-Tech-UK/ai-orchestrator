import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { fake, coordinator, store, planDoc, itemIdOf, waitForRun } from './plan-queue-coordinator.test-helpers';
import { VERDICT_RECEIPT_REASON } from './plan-queue-verdict-receipts';

// The stand-ins every coordinator spec installs, and the shared fixture: see the two modules imported below.
vi.mock('./plan-queue-gate-receipts', async (original) =>
  (await import('./plan-queue-coordinator.test-mocks')).withScriptedGates(await original()));
vi.mock('./plan-queue-landing', async (original) =>
  (await import('./plan-queue-coordinator.test-mocks')).withLandingHooks(await original()));
vi.mock('../workspace/git/worktree-integration', async (original) =>
  (await import('./plan-queue-coordinator.test-mocks')).withPromotionHook(await original()));

const base = { gates_run: [], document_complete: true, need_james: [], not_checked: [] };

describe('verifier verdict receipts through the coordinator', { timeout: 30_000 }, () => {
  it('keeps each checker\'s accepted call and shows it beside the stored verdict after the checkers are gone', async () => {
    planDoc('2026-01-01-alpha');
    const parent = fake.addParent();
    let verifications = 0;
    fake.scripts.verifier = (instance) => {
      verifications += 1;
      const first = verifications === 1;
      coordinator.reportVerdict(instance.id, { item_id: itemIdOf(instance), ...base, verdict: first ? 'FAIL' : 'PASS',
        findings: first ? [{ severity: 'high', confidence: 85, summary: 'Missing retry test.', file: 'a.txt:1',
          fault: 'missing test', lesson: 'Add a test for every retry path.' }] : [] });
    };
    const { run } = await coordinator.startRun({ parentInstanceId: parent.id, kind: 'plans' });
    await waitForRun(run.id);
    const verifierIds = fake.created.filter(i => i.role === 'verifier').map(i => i.id);
    // Cleanup: the checker sessions no longer exist, as in a finished run.
    for (const id of verifierIds) fake.live.delete(id);

    const itemId = coordinator.getRunDto(run.id)!.items[0].id;
    const rounds = coordinator.listVerdictEvidence(run.id).get(itemId)!;
    expect(rounds).toHaveLength(2);
    expect(rounds.map(entry => [entry.round, entry.comparison, entry.receipt?.verdict, entry.stored?.verdict])).toEqual([
      [1, 'matches', 'FAIL', 'FAIL'], [2, 'matches', 'PASS', 'PASS']]);
    expect(rounds.map(entry => entry.receipt?.checkerSessionId)).toEqual(verifierIds);
    expect(rounds[0].stored?.findings).toEqual([{ severity: 'high', summary: 'Missing retry test.', file: 'a.txt:1' }]);
    // The kind of fault and the lesson are stored with the verdict, though this evidence view does not show them.
    expect(coordinator.history.listVerdicts(itemId)[0].findings).toMatchObject([
      { fault: 'missing test', lesson: 'Add a test for every retry path.' }]);
  });

  it('leaves no receipt for a call that was refused (wrong session, then a late repeat)', async () => {
    planDoc('2026-01-01-alpha');
    const parent = fake.addParent();
    fake.scripts.verifier = (instance) => {
      const worker = fake.created.find(i => i.role === 'worker')!;
      for (const caller of [worker.id, parent.id]) {
        expect(() => coordinator.reportVerdict(caller, { item_id: itemIdOf(instance), ...base, verdict: 'PASS', findings: [] })).toThrow();
      }
      coordinator.reportVerdict(instance.id, { item_id: itemIdOf(instance), ...base, verdict: 'FAIL', findings: [] });
    };
    const { run } = await coordinator.startRun({ parentInstanceId: parent.id, kind: 'plans', config: { maxRounds: 1 } });
    await waitForRun(run.id);
    // The same checker, late: the round is closed, and the refusal leaves no receipt either.
    const verifier = fake.created.find(i => i.role === 'verifier')!;
    expect(() => coordinator.reportVerdict(verifier.id, { item_id: coordinator.getRunDto(run.id)!.items[0].id, ...base, verdict: 'PASS', findings: [] })).toThrow(/round is closed/);
    const receipts = store.history.listVerdictReceipts(run.id);
    expect(receipts).toHaveLength(1);
    expect(JSON.parse(receipts[0].detailHead!)).toMatchObject({ checkerSessionId: fake.created.find(i => i.role === 'verifier')!.id, verdict: 'FAIL' });
    expect(receipts[0]).toMatchObject({ reason: VERDICT_RECEIPT_REASON, fromState: 'verifying', toState: 'verifying' });
  });

  it('shows an accepted call whose verdict Harness discarded as an unpaired receipt, then the round that stood', async () => {
    planDoc('2026-01-01-alpha');
    const parent = fake.addParent();
    let verifications = 0;
    fake.scripts.verifier = (instance) => {
      verifications += 1;
      if (verifications === 1) writeFileSync(join(instance.workingDirectory!, 'a.txt'), 'verifier edit\n');
      coordinator.reportVerdict(instance.id, { item_id: itemIdOf(instance), ...base, verdict: 'PASS', findings: [] });
    };
    const { run } = await coordinator.startRun({ parentInstanceId: parent.id, kind: 'plans' });
    await waitForRun(run.id);
    const itemId = coordinator.getRunDto(run.id)!.items[0].id;
    const rounds = coordinator.listVerdictEvidence(run.id).get(itemId)!;
    expect(rounds.map(entry => entry.comparison)).toEqual(['awaiting-stored-verdict', 'matches']);
    expect(rounds[0].stored).toBeNull();
  });
});
