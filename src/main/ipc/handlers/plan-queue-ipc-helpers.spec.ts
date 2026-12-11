import { describe, expect, it, vi } from 'vitest';
import { PLAN_QUEUE_CHECKER_REFUSED } from '../../../shared/utils/plan-queue-checker-refusal';
import { PlanQueueCheckerRefused } from '../../plan-queue/plan-queue-routing';
import { fail } from './plan-queue-ipc-helpers';

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }));

describe('fail', () => {
  it('uses the handler code for an ordinary error, even one with a Node error code', () => {
    const error = Object.assign(new Error('no such file'), { code: 'ENOENT' });
    expect(fail('PLAN_QUEUE_START_FAILED', error).error).toMatchObject({ code: 'PLAN_QUEUE_START_FAILED', message: 'no such file' });
  });

  it('keeps the code a refused checker carries, so the page can offer the checker setting (LT-1231)', () => {
    const response = fail('PLAN_QUEUE_START_FAILED', new PlanQueueCheckerRefused('None of the chosen checkers can check this run.'));
    expect(response.error?.code).toBe(PLAN_QUEUE_CHECKER_REFUSED);
    expect(response.error?.message).toContain('under Setup → Providers and accounts');
  });
});
