import { describe, expect, it } from 'vitest';
import type { PlanQueueItemDto } from '@contracts/schemas/plan-queue';
import { planQueueBulkResumePreview, planQueueBulkRetryPreview } from './plan-queue-bulk-preview';

const item = (id: string, overrides: Partial<PlanQueueItemDto> = {}) => ({
  id, state: 'parked', sourceRef: '/repo/a_plan.md', branchName: `queue/${id}`,
  worktreePath: null, parkReason: 'round-limit', createdAt: 1, updatedAt: 1, detail: null, ...overrides,
} as PlanQueueItemDto);

describe('bulk resume preview', () => {
  it('resumes only the newest attempt and leaves busy or discarded work alone', () => {
    const preview = planQueueBulkResumePreview([
      item('old', { updatedAt: 9 }), item('new', { createdAt: 2 }),
      item('busy', { sourceRef: '/repo/b_plan.md' }),
      item('discarded', { sourceRef: '/repo/c_plan.md', branchName: null, discardedAt: 1 }),
      item('different', { sourceRef: '/repo/d_plan.md', parkReason: 'worker-error' }),
    ], 'round-limit', ['/repo/b_plan.md'], new Map(), new Set());
    expect(preview.willChange.map(entry => entry.id)).toEqual(['new']);
    expect(preview.leftAlone.map(entry => entry.item.id).sort()).toEqual(['busy', 'discarded', 'old']);
    expect(preview.notApplicable.map(entry => entry.item.id)).toEqual(['different']);
  });

  it('leaves alone an attempt older than the document\'s last merge, but not one made after it', () => {
    const preview = planQueueBulkResumePreview([
      item('merged-since', { createdAt: 5, updatedAt: 99 }),
      item('newer-than-merge', { sourceRef: '/repo/b_plan.md', createdAt: 9, updatedAt: 9 }),
    ], 'round-limit', [], new Map([['/repo/a_plan.md', 6], ['/repo/b_plan.md', 6]]), new Set());
    expect(preview.willChange.map(entry => entry.id)).toEqual(['newer-than-merge']);
    expect(preview.leftAlone[0].reason).toBe('a newer attempt already merged');
  });

  it.each(['land-blocked', 'merge-conflict'] as const)('never resumes %s work that passed its checks', (parkReason) => {
    const verdict = { verdict: 'PASS' } as PlanQueueItemDto['verdict'];
    const preview = planQueueBulkResumePreview([item('passed', { parkReason, verdict })], parkReason, [], new Map(), new Set());
    expect(preview.willChange).toEqual([]);
    expect(preview.leftAlone[0].reason).toContain('passed its checks');
  });

  it('retries the oldest job first and leaves a busy document alone', () => {
    const preview = planQueueBulkRetryPreview([
      item('newer', { sourceRef: '/repo/b_plan.md', createdAt: 5 }),
      item('older', { sourceRef: '/repo/c_plan.md', createdAt: 2 }),
      item('busy', { sourceRef: '/repo/d_plan.md', createdAt: 1 }),
    ], ['/repo/d_plan.md'], new Set(), new Set());
    expect(preview.willChange.map(entry => entry.id)).toEqual(['older', 'newer']);
    expect(preview.leftAlone.map(entry => entry.item.id)).toEqual(['busy']);
  });

  it('leaves alone a job whose run is paused, because it would only queue behind the pause', () => {
    const preview = planQueueBulkRetryPreview([item('held', { runId: 'paused' }), item('free', { sourceRef: '/repo/b_plan.md', runId: 'open' })], [], new Set(['paused']), new Set());
    expect(preview.willChange.map(entry => entry.id)).toEqual(['free']);
    expect(preview.leftAlone[0]).toMatchObject({ reason: 'its run is paused' });
  });

  it('leaves alone a job waiting for the answer about its ticket, when resuming or merging again', () => {
    const question = { question: 'ORC-12 changed in Linear. Answer on the Plan Queue page.', options: [], jamesOnly: true } as unknown as PlanQueueItemDto['question'];
    const resume = planQueueBulkResumePreview([item('held', { question }), item('free', { sourceRef: '/repo/b_plan.md' })], 'round-limit', [], new Map(), new Set());
    expect(resume.willChange.map(entry => entry.id)).toEqual(['free']);
    expect(resume.leftAlone[0]).toMatchObject({ reason: 'it is waiting for your answer about its ticket' });
    const retry = planQueueBulkRetryPreview([item('held', { question }), item('free', { sourceRef: '/repo/b_plan.md' })], [], new Set(), new Set());
    expect(retry.willChange.map(entry => entry.id)).toEqual(['free']);
    expect(retry.leftAlone[0]).toMatchObject({ reason: 'it is waiting for your answer about its ticket' });
  });

  it('leaves alone a spare-time job, when resuming or merging again: its ticket is approved again in Linear', () => {
    const spare = new Set(['spare-run']);
    const jobs = [item('spare', { runId: 'spare-run' }), item('free', { sourceRef: '/repo/b_plan.md' })];
    const resume = planQueueBulkResumePreview(jobs, 'round-limit', [], new Map(), spare);
    expect(resume.willChange.map(entry => entry.id)).toEqual(['free']);
    expect(resume.leftAlone[0]).toMatchObject({ reason: 'it is a spare-time job: approve its ticket again in Linear' });
    const retry = planQueueBulkRetryPreview(jobs, [], new Set(), spare);
    expect(retry.willChange.map(entry => entry.id)).toEqual(['free']);
    expect(retry.leftAlone[0]).toMatchObject({ reason: 'it is a spare-time job: approve its ticket again in Linear' });
  });
});
