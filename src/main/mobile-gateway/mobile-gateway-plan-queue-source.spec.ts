import { beforeEach, describe, expect, it, vi } from 'vitest';

const coordinator = {
  getItem: vi.fn(),
  control: vi.fn(async () => undefined),
};

vi.mock('../plan-queue/plan-queue-coordinator', () => ({ getPlanQueueCoordinator: () => coordinator }));

import { createLivePlanQueueSource, projectPlanQueueRun } from './mobile-gateway-plan-queue-source';
import type { PlanQueueRunDto } from '@contracts/schemas/plan-queue';

describe('phone direct-change choice on the live Plan Queue', () => {
  beforeEach(() => {
    coordinator.getItem.mockReset();
    coordinator.control.mockClear();
  });

  it('sends run and job resumes to their own controls as the phone owner', async () => {
    coordinator.getItem.mockReturnValue({ state: 'parked', parkReason: 'round-limit' });
    const source = createLivePlanQueueSource();
    await source.control('run-1', 'resume');
    await source.control('item-1', 'resume-item');
    expect(coordinator.control.mock.calls).toEqual([
      [{ action: 'resume', runId: 'run-1' }],
      [{ action: 'resume-item', itemId: 'item-1' }, undefined, 'mobile'],
    ]);
  });

  it.each([
    { state: 'working' },
    { state: 'parked', discardedAt: 1 },
    { state: 'parked', question: { jamesOnly: true } },
    { state: 'parked', parkReason: 'undoes-direct-change' },
  ])('rechecks the job before a plain resume (%o)', async item => {
    coordinator.getItem.mockReturnValue(item);
    await expect(createLivePlanQueueSource().control('item-1', 'resume-item')).rejects.toMatchObject({ statusCode: 409 });
    expect(coordinator.control).not.toHaveBeenCalled();
  });

  it('offers job resume only for ordinary parked work outside spare time', () => {
    const job = { sourceRef: 'plan.md', state: 'parked', parkReason: 'round-limit' };
    const run = { config: {}, items: [job, { ...job, discardedAt: 1 }, { ...job, parkReason: 'undoes-direct-change' }] } as PlanQueueRunDto;
    expect(projectPlanQueueRun(run).items.map(item => item.canResume)).toEqual([true, false, false]);
    const spare = { ...run, config: { linear: { spareTime: true } } } as PlanQueueRunDto;
    expect(projectPlanQueueRun(spare).items.every(item => !item.canResume)).toBe(true);
  });

  it('takes the job\'s version as a callerless Land anyway, like the Plan Queue page', async () => {
    coordinator.getItem.mockReturnValue({ id: 'item-1', state: 'parked', parkReason: 'undoes-direct-change' });
    await createLivePlanQueueSource().chooseDirectChange('item-1', 'take-job-version');
    expect(coordinator.control).toHaveBeenCalledWith({ action: 'land-anyway', itemId: 'item-1' });
    expect(coordinator.control.mock.calls[0]).toHaveLength(1);
  });

  it('keeps the change by resuming the job', async () => {
    coordinator.getItem.mockReturnValue({ id: 'item-1', state: 'parked', parkReason: 'undoes-direct-change' });
    await createLivePlanQueueSource().chooseDirectChange('item-1', 'keep-change');
    expect(coordinator.control).toHaveBeenCalledWith({ action: 'resume-item', itemId: 'item-1' }, undefined, 'mobile');
  });

  it.each([
    [{ state: 'parked', parkReason: 'round-limit' }],
    [{ state: 'parked', parkReason: 'land-blocked' }],
    [{ state: 'landing', parkReason: null }],
  ])('refuses a job that is not waiting for that choice (%o), so the phone cannot land other jobs', async (item) => {
    coordinator.getItem.mockReturnValue({ id: 'item-1', ...item });
    await expect(createLivePlanQueueSource().chooseDirectChange('item-1', 'take-job-version'))
      .rejects.toMatchObject({ statusCode: 409 });
    expect(coordinator.control).not.toHaveBeenCalled();
  });
});
