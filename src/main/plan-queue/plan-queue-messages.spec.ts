import { describe, expect, it } from 'vitest';
import { DEFAULT_PLAN_QUEUE_CONFIG } from '@contracts/schemas/plan-queue';
import { buildRunSummaryMessage, itemToDto, runToDto } from './plan-queue-messages';
import { usageHoldOf, usageWaitNote } from './plan-queue-run-hold';
import { newPlanQueueItem } from './plan-queue-state';
import type { PlanQueueRun } from './plan-queue.types';

describe('cancelled queue summaries', () => {
  it('counts untouched documents as not reached while preserving deliberate skip decisions', () => {
    const run: PlanQueueRun = { id: 'run', parentInstanceId: 'parent', parentHistoryThreadId: null, kind: 'plans',
      workspaceCwd: '/repo', status: 'cancelled', config: DEFAULT_PLAN_QUEUE_CONFIG.plans, workerProvider: 'claude',
      workerModel: null, relaxation: null, startedAt: 1, endedAt: 2 };
    const items = [
      newPlanQueueItem('unreached', run.id, '/repo/a_plan.md', 1, { state: 'skipped', detail: 'Run cancelled by James.' }),
      newPlanQueueItem('skipped', run.id, '/repo/b_plan.md', 1, { state: 'skipped', detail: 'Skipped by James.' }),
    ];
    expect(buildRunSummaryMessage(run, items, undefined)).toContain('skipped 1, not reached 1.');
    expect(items.map(item => item.detail)).toEqual(['Run cancelled by James.', 'Skipped by James.']);
  });
});

describe('queue checklist summaries', () => {
  const run: PlanQueueRun = { id: 'run', parentInstanceId: 'parent', parentHistoryThreadId: null, kind: 'plans',
    workspaceCwd: '/repo', status: 'completed', config: DEFAULT_PLAN_QUEUE_CONFIG.plans, workerProvider: 'claude',
    workerModel: null, relaxation: null, startedAt: 1, endedAt: 2 };

  it.each([
    [{ runs: 3, jobs: 10 }, '3 test runs covered 10 jobs'],
    [{ runs: 1, jobs: 1 }, '1 test run covered 1 job'],
  ])('reports actual checklist coverage in the message and DTO: %s', (checks, label) => {
    expect(buildRunSummaryMessage(run, [], checks)).toContain(label);
    expect(runToDto(run, [], checks, new Map(), new Map(), new Map()).checks).toEqual(checks);
  });

  it('omits the checklist line and DTO field when no checklist executed', () => {
    expect(buildRunSummaryMessage(run, [], undefined)).not.toContain('test run');
    expect(runToDto(run, [], undefined, new Map(), new Map(), new Map())).not.toHaveProperty('checks');
  });
});

describe('queue item stages in the DTO', () => {
  const run: PlanQueueRun = { id: 'run', parentInstanceId: 'parent', parentHistoryThreadId: null, kind: 'plans',
    workspaceCwd: '/repo', status: 'running', config: DEFAULT_PLAN_QUEUE_CONFIG.plans, workerProvider: 'claude',
    workerModel: null, relaxation: null, startedAt: 1, endedAt: null };

  it('sends a stage only for the items that have one', () => {
    const checking = newPlanQueueItem('checking', run.id, '/repo/a_plan.md', 1, { state: 'verifying' });
    const working = newPlanQueueItem('working', run.id, '/repo/b_plan.md', 1, { state: 'working' });
    const dto = runToDto(run, [checking, working], undefined, new Map([[checking.id, { name: 'checks' as const, startedAt: 500 }]]), new Map(), new Map());
    expect(dto.items[0].stage).toEqual({ name: 'checks', startedAt: 500 });
    expect(dto.items[1]).not.toHaveProperty('stage');
  });
});

describe('what a held job is held for (LT-1278)', () => {
  const held = (detail: string | null) => itemToDto(newPlanQueueItem('job', 'run', '/repo/a_plan.md', 1, { state: 'queued', heldAt: 5, detail }), undefined);
  const at = new Date(2026, 11, 11, 3, 56).getTime();

  it('says a job held for usage or an account is waiting, with the next try read back from its note', () => {
    expect(usageHoldOf(usageWaitNote('claude has no usage left until 11 Dec, 21:59', false, at))).toEqual({ kind: 'usage', nextTry: '03:56' });
    expect(usageHoldOf(usageWaitNote('No Codex account is signed in.', true, at))).toEqual({ kind: 'account', nextTry: '03:56' });
    expect(held(usageWaitNote('claude has no usage left', false, at)).heldFor).toEqual({ kind: 'usage', nextTry: '03:56' });
    expect(held(usageWaitNote('No Codex account is signed in.', true, at)).heldFor).toEqual({ kind: 'account', nextTry: '03:56' });
  });

  it('sends nothing for a pause by hand or any other hold', () => {
    expect(held('Paused')).not.toHaveProperty('heldFor');
    expect(held(null)).not.toHaveProperty('heldFor');
    expect(usageHoldOf('Paused')).toBeNull();
  });

  it('sends nothing for a job that is not held, even if its note still reads as a wait', () => {
    const waiting = itemToDto(newPlanQueueItem('job', 'run', '/repo/a_plan.md', 1, { state: 'working', detail: usageWaitNote('x', false, at) }), undefined);
    expect(waiting).not.toHaveProperty('heldFor');
  });
});
