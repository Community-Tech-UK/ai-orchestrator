import { describe, expect, it, vi } from 'vitest';
import { newPlanQueueItem } from '../plan-queue-state';
import type { PlanQueueItem } from '../plan-queue.types';
import { noteSessionThere } from './queue-job-session';

const REMOTE = { nodeId: 'pc', label: 'the Windows PC', branch: 'queue/x', lastExchangedCommit: null, turnStartCommit: null, turnId: 't1', instanceId: 'worker-1', sessionId: 'first' };

function setup(remote: PlanQueueItem['remote'], role: 'worker' | 'verifier' = 'worker') {
  const item: PlanQueueItem = { ...newPlanQueueItem('job', 'run', '/repo/docs/plans/p_plan.md', 1, { state: 'working', workerInstanceId: 'worker-1' }), remote };
  const save = vi.fn((next: PlanQueueItem) => next);
  return { item, save, host: { store: { getItem: () => item }, save, roleOf: () => ({ role, runId: 'run', itemId: 'job' }) } };
}
const there = (id: string | null) => ({ getRemoteInstanceId: () => id });

describe('the id another computer uses for a job\'s session', () => {
  it('is saved when the session was restarted there under a new one, in the middle of a turn', () => {
    const { host, save, item } = setup(REMOTE);
    noteSessionThere(host, 'worker-1', there('second'));
    expect(save.mock.calls).toEqual([[{ ...item, remote: { ...REMOTE, sessionId: 'second' } }]]);
  });

  it.each([
    { name: 'it has not changed', remote: REMOTE, adapter: there('first'), role: 'worker' as const },
    { name: 'the connection has no session now', remote: REMOTE, adapter: there(null), role: 'worker' as const },
    { name: 'the session runs on this Mac', remote: null, adapter: {}, role: 'worker' as const },
    { name: 'the job has moved on to another session', remote: { ...REMOTE, instanceId: 'worker-2' }, adapter: there('second'), role: 'worker' as const },
    { name: 'the session is a checker', remote: REMOTE, adapter: there('second'), role: 'verifier' as const },
  ])('is left alone when $name', ({ remote, adapter, role }) => {
    const { host, save } = setup(remote, role);
    noteSessionThere(host, 'worker-1', adapter);
    expect(save).not.toHaveBeenCalled();
  });
});
