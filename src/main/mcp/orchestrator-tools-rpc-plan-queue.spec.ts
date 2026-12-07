import { describe, expect, it, vi } from 'vitest';
import { dispatchPlanQueueCliRpc, isPlanQueueCliRpcMethod } from './orchestrator-tools-rpc-plan-queue';
import type { PlanQueueToolOperations } from './plan-queue-tools';

const METHOD = 'orchestrator_tools.plan_queue_cli.start_tickets';

function operations(queueSessions: string[] = []): PlanQueueToolOperations {
  return { isQueueInstance: (id: string) => queueSessions.includes(id) } as unknown as PlanQueueToolOperations;
}

describe('the start-tickets RPC method', () => {
  it('is one of the plan-queue command methods', () => {
    expect(isPlanQueueCliRpcMethod(METHOD)).toBe(true);
  });

  it('starts the named tickets for the authenticated caller and returns the checked result', async () => {
    const start = vi.fn(async () => ({ runId: 'run-1', started: ['ORC-2'], alreadyInARun: [], notes: [] }));
    await expect(dispatchPlanQueueCliRpc(METHOD, 'caller-1', { identifiers: ['ORC-2'] }, operations(), start))
      .resolves.toEqual({ runId: 'run-1', started: ['ORC-2'], alreadyInARun: [], notes: [] });
    expect(start).toHaveBeenCalledWith('caller-1', ['ORC-2']);
  });

  it('refuses a Plan Queue session before anything is started', async () => {
    const start = vi.fn();
    await expect(dispatchPlanQueueCliRpc(METHOD, 'worker-1', { identifiers: ['ORC-2'] }, operations(['worker-1']), start))
      .rejects.toThrow('Plan Queue workers, checkers and triage cannot start a run.');
    expect(start).not.toHaveBeenCalled();
  });

  it('refuses a payload with extra fields or no tickets', async () => {
    const start = vi.fn();
    await expect(dispatchPlanQueueCliRpc(METHOD, 'caller-1', { identifiers: ['ORC-2'], parentInstanceId: 'other' }, operations(), start)).rejects.toThrow();
    await expect(dispatchPlanQueueCliRpc(METHOD, 'caller-1', { identifiers: [] }, operations(), start)).rejects.toThrow();
    expect(start).not.toHaveBeenCalled();
  });
});
