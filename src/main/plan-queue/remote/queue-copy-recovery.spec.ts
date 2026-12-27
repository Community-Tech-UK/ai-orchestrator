import { describe, expect, it, vi } from 'vitest';
import { newPlanQueueItem } from '../plan-queue-state';
import type { PlanQueueRun } from '../plan-queue.types';
import { PlanQueueRemoteTurns, type PlanQueueRemoteDeps } from './plan-queue-remote-turns';

function fixture() {
  const run = { id: 'run', status: 'running', workspaceCwd: '/repo' } as PlanQueueRun;
  const item = newPlanQueueItem('job', run.id, 'plan', 1, {
    state: 'queued', worktreePath: '/folder', branchName: 'job', checkpointCommit: 'saved',
    remote: { nodeId: 'mac', label: 'test Mac', branch: 'job', instanceId: 'previous',
      turnId: null, lastExchangedCommit: 'sent', turnStartCommit: 'sent' },
  });
  const save = vi.fn((next: typeof item) => Object.assign(item, next));
  const matchesCheckpoint = vi.fn(async () => true);
  const wake = vi.fn();
  const turns = new PlanQueueRemoteTurns({
    getRun: () => run, getItem: () => item, save, history: {} as never, store: {} as never, transition: vi.fn(),
  }, {
    computers: () => ({ list: () => [{ nodeId: 'mac', takesJobs: true }] }),
    nodes: { isConnected: () => true }, jobs: { matchesCheckpoint }, wake,
  } as unknown as PlanQueueRemoteDeps, vi.fn());
  return { turns, item, run, save, matchesCheckpoint, wake };
}

describe('rechecking old queue copies', () => {
  it('holds one place until the worker confirms the exact saved copy, then wakes the queue', async () => {
    const { turns, item, run, matchesCheckpoint, wake } = fixture();
    expect(turns.computerPlacement(item, run).kind).toBe('wait');
    expect(turns.computerPlacement(item, run).kind).toBe('wait');
    expect(turns.places([item]).jobs('mac')).toBe(1);
    expect(matchesCheckpoint).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(wake).toHaveBeenCalledOnce());
    expect(item.remote).toMatchObject({ returned: true, instanceId: null });
    expect(turns.places([item]).jobs('mac')).toBe(0);
  });

  it.each(['mismatch', 'pause', 'new turn', 'checkpoint', 'shutdown'])('keeps both copies on %s', async reason => {
    const { turns, item, run, matchesCheckpoint, save } = fixture();
    matchesCheckpoint.mockResolvedValue(reason !== 'mismatch');
    turns.computerPlacement(item, run);
    if (reason === 'pause') run.status = 'paused';
    if (reason === 'new turn') item.remote = { ...item.remote!, turnId: 'later' };
    if (reason === 'checkpoint') item.checkpointCommit = 'new';
    if (reason === 'shutdown') turns.shutdown();
    await new Promise(resolve => setImmediate(resolve));
    expect(matchesCheckpoint).toHaveBeenCalledOnce();
    expect(save).not.toHaveBeenCalled();
    expect(turns.places([item]).jobs('mac')).toBe(1);
  });
});
