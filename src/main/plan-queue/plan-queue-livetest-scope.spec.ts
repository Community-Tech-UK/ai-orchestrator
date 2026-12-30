import { describe, expect, it } from 'vitest';
import { livetestScopeOf, type LivetestScopeHost } from './plan-queue-livetest-scope';

type RunLike = ReturnType<LivetestScopeHost['findRun']>;

function host(metadata: Record<string, unknown> | undefined, run: RunLike, repairItems: readonly string[] = []): LivetestScopeHost {
  return {
    getInstance: (id) => (id === 'session' ? { metadata } : undefined),
    findRun: () => run,
    isRepairItem: (itemId) => repairItems.includes(itemId),
  };
}

const LIVETEST_RUN = { kind: 'livetests', status: 'running', config: {} } as RunLike;

describe('livetestScopeOf', () => {
  it('gives a worker or checker of a running live-test run its item', () => {
    for (const role of ['worker', 'verifier']) {
      expect(livetestScopeOf(host({ planQueueRole: role, planQueueRunId: 'run-1', planQueueItemId: 'item-1' }, LIVETEST_RUN), 'session'))
        .toEqual({ runId: 'run-1', itemId: 'item-1' });
    }
  });

  it('accepts a running capability repair even though its run is not a live-test run', () => {
    const repair = { kind: 'plans', status: 'running', config: { capabilityRepairId: 'repair-1' } } as RunLike;
    expect(livetestScopeOf(host({ planQueueRole: 'worker', planQueueRunId: 'run-1', planQueueItemId: 'item-1' }, repair), 'session'))
      .toEqual({ runId: 'run-1', itemId: 'item-1' });
  });

  it('accepts the one item of an ordinary plans run that a repair was linked to, and no other item of that run', () => {
    const plans = { kind: 'plans', status: 'running', config: {} } as RunLike;
    for (const role of ['worker', 'verifier']) {
      expect(livetestScopeOf(host({ planQueueRole: role, planQueueRunId: 'run-1', planQueueItemId: 'item-1' }, plans, ['item-1']), 'session'))
        .toEqual({ runId: 'run-1', itemId: 'item-1' });
    }
    expect(livetestScopeOf(host({ planQueueRole: 'worker', planQueueRunId: 'run-1', planQueueItemId: 'item-2' }, plans, ['item-1']), 'session'))
      .toBeNull();
    // A linked item in a run that is no longer running has no scope either.
    expect(livetestScopeOf(host({ planQueueRole: 'worker', planQueueRunId: 'run-1', planQueueItemId: 'item-1' },
      { kind: 'plans', status: 'paused', config: {} } as RunLike, ['item-1']), 'session')).toBeNull();
  });

  it('refuses everything else', () => {
    const queue = { planQueueRole: 'worker', planQueueRunId: 'run-1', planQueueItemId: 'item-1' };
    // An ordinary session, an unknown session, a triage agent, a session with no item.
    expect(livetestScopeOf(host(undefined, LIVETEST_RUN), 'session')).toBeNull();
    expect(livetestScopeOf(host(queue, LIVETEST_RUN), 'unknown')).toBeNull();
    expect(livetestScopeOf(host({ ...queue, planQueueRole: 'triage' }, LIVETEST_RUN), 'session')).toBeNull();
    expect(livetestScopeOf(host({ planQueueRole: 'worker', planQueueRunId: 'run-1' }, LIVETEST_RUN), 'session')).toBeNull();
    // A plan run that is not a capability repair, a finished run, a missing run.
    expect(livetestScopeOf(host(queue, { kind: 'plans', status: 'running', config: {} } as RunLike), 'session')).toBeNull();
    expect(livetestScopeOf(host(queue, { kind: 'livetests', status: 'completed', config: {} } as RunLike), 'session')).toBeNull();
    expect(livetestScopeOf(host(queue, null), 'session')).toBeNull();
  });
});
