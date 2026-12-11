import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { coordinator, fake, implement, itemIdOf, pass, store, waitForRun, writeDoc } from './plan-queue-coordinator.test-helpers';

// The stand-ins every coordinator spec installs: see the two modules imported below.
vi.mock('./plan-queue-gate-receipts', async (original) =>
  (await import('./plan-queue-coordinator.test-mocks')).withScriptedGates(await original()));
vi.mock('./plan-queue-landing', async (original) =>
  (await import('./plan-queue-coordinator.test-mocks')).withLandingHooks(await original()));
vi.mock('../workspace/git/worktree-integration', async (original) =>
  (await import('./plan-queue-coordinator.test-mocks')).withPromotionHook(await original()));

describe('PlanQueueCoordinator: the result line of a nightly live-check job', { timeout: 30_000 }, () => {
  const rowsOf = (itemId: string, reason: string) => store.history.listEvents(itemId, 1000).filter(event => event.reason === reason);

  /** The worker ticks every box in the root checkout's copy of the file, as a live-check worker does. */
  function tickEverything(file: string) {
    fake.scripts.worker = (instance, message, instances) => {
      writeFileSync(file, '# Checks\n\n- [x] one\n- [x] two\n');
      return implement(instance, message, instances);
    };
  }

  it('records the file\'s counts when the worker starts and what it gained when the check round ends', async () => {
    const file = writeDoc('docs/plans/2026-12-09-nightly_livetest.md', '# Checks\n\n- [ ] one\n- [ ] two\n');
    tickEverything(file);
    fake.scripts.verifier = pass;
    const parent = fake.addParent();
    const { run } = await coordinator.startRun({ parentInstanceId: parent.id, kind: 'livetests', glob: 'docs/plans/2026-12-09-nightly_livetest.md',
      config: { scheduledWindow: { endsAt: Date.now() + 60 * 60 * 1000 } } });
    await waitForRun(run.id);
    const [item] = store.listItems(run.id);
    expect(rowsOf(item.id, 'nightly-file-start')).toMatchObject([{ detailHead: JSON.stringify({ passed: 0, failed: 0, needsYou: 0 }), tokens: 0 }]);
    expect(rowsOf(item.id, 'nightly-file-result')).toMatchObject([{ detailHead: 'passed 2; failed 0; needs you 0', tokens: 0 }]);
  });

  it('records one result line for a file that failed a check round and passed the next', async () => {
    const file = writeDoc('docs/plans/2026-12-09-retried_livetest.md', '# Checks\n\n- [ ] one\n- [ ] two\n');
    tickEverything(file);
    // The fix round changes the work again, so the check does not stop for lack of progress.
    const first = fake.scripts.worker!;
    let turns = 0;
    fake.scripts.worker = (instance, message, instances) => {
      writeFileSync(join(instance.workingDirectory!, 'retry-note.txt'), `turn ${++turns}\n`);
      return first(instance, message, instances);
    };
    let rounds = 0;
    fake.scripts.verifier = (instance) => {
      rounds++;
      coordinator.reportVerdict(instance.id, { item_id: itemIdOf(instance), verdict: rounds === 1 ? 'FAIL' : 'PASS',
        findings: rounds === 1 ? [{ severity: 'high', kind: 'code', confidence: 90, summary: 'A mark is missing its evidence.' }] : [],
        gates_run: [], document_complete: true, need_james: [], not_checked: [] });
    };
    const parent = fake.addParent();
    const { run } = await coordinator.startRun({ parentInstanceId: parent.id, kind: 'livetests', glob: 'docs/plans/2026-12-09-retried_livetest.md',
      config: { scheduledWindow: { endsAt: Date.now() + 60 * 60 * 1000 } } });
    await waitForRun(run.id);
    const [item] = store.listItems(run.id);
    expect(rounds).toBe(2);
    expect(rowsOf(item.id, 'nightly-file-result')).toMatchObject([{ detailHead: 'passed 2; failed 0; needs you 0' }]);
  });

  it('records neither row for an ordinary live-check job', async () => {
    const file = writeDoc('docs/plans/2026-12-09-ordinary_livetest.md', '# Checks\n\n- [ ] one\n- [ ] two\n');
    tickEverything(file);
    fake.scripts.verifier = pass;
    const parent = fake.addParent();
    const { run } = await coordinator.startRun({ parentInstanceId: parent.id, kind: 'livetests', glob: 'docs/plans/2026-12-09-ordinary_livetest.md' });
    await waitForRun(run.id);
    const [item] = store.listItems(run.id);
    expect(rowsOf(item.id, 'nightly-file-start')).toEqual([]);
    expect(rowsOf(item.id, 'nightly-file-result')).toEqual([]);
  });
});
