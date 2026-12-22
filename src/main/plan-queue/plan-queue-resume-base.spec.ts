import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlanQueueItem, PlanQueueRun } from './plan-queue.types';

const syncItemWithBase = vi.hoisted(() => vi.fn());
const unresolvedMergeFiles = vi.hoisted(() => vi.fn());
vi.mock('./plan-queue-landing', () => ({ syncItemWithBase }));
vi.mock('./plan-queue-git', () => ({ unresolvedMergeFiles }));

import { reattachOnCurrentBase } from './plan-queue-resume-base';

const run = { workspaceCwd: '/repo', config: { baseBranch: 'main' } } as PlanQueueRun;
const parked = { id: 'item-1', branchName: 'queue/alpha', worktreePath: null } as PlanQueueItem;
const reattached = { ...parked, worktreePath: '/repo/.worktrees/queue/alpha', checkpointCommit: 'old' } as PlanQueueItem;
const saved = { ...reattached, checkpointCommit: 'saved' } as PlanQueueItem;
const merged = { ...reattached, checkpointCommit: 'merged' } as PlanQueueItem;

const worktrees = { reattach: vi.fn(), checkpoint: vi.fn() };

beforeEach(() => {
  vi.resetAllMocks();
  worktrees.reattach.mockResolvedValue(reattached);
  worktrees.checkpoint.mockImplementation(async (_item: PlanQueueItem, label: string) => label === 'before resume' ? saved : merged);
  unresolvedMergeFiles.mockResolvedValue(null);
});

describe('reattachOnCurrentBase', () => {
  it('saves what is in the folder, merges the base branch and saves the merge', async () => {
    syncItemWithBase.mockResolvedValue({ status: 'merged', head: 'merged' });
    expect(await reattachOnCurrentBase(worktrees, parked, run)).toBe(merged);
    expect(worktrees.reattach).toHaveBeenCalledExactlyOnceWith(parked, '/repo');
    expect(syncItemWithBase).toHaveBeenCalledExactlyOnceWith(saved, 'main', '/repo');
    expect(worktrees.checkpoint.mock.calls).toEqual([[reattached, 'before resume'], [saved, 'merge main']]);
  });

  it('adds no merge commit when the branch already holds the base branch', async () => {
    syncItemWithBase.mockResolvedValue({ status: 'up-to-date' });
    expect(await reattachOnCurrentBase(worktrees, parked, run)).toBe(saved);
    expect(worktrees.checkpoint).toHaveBeenCalledExactlyOnceWith(reattached, 'before resume');
  });

  it('leaves a conflicted merge in the folder for the worker and commits nothing on top', async () => {
    syncItemWithBase.mockResolvedValue({ status: 'conflict', conflictFiles: ['a.txt'] });
    expect(await reattachOnCurrentBase(worktrees, parked, run)).toBe(saved);
    expect(worktrees.checkpoint).toHaveBeenCalledExactlyOnceWith(reattached, 'before resume');
  });

  it('leaves a merge the worker has not finished resolving exactly as it is', async () => {
    unresolvedMergeFiles.mockResolvedValue(['a.txt']);
    expect(await reattachOnCurrentBase(worktrees, parked, run)).toBe(reattached);
    expect(unresolvedMergeFiles).toHaveBeenCalledExactlyOnceWith('/repo/.worktrees/queue/alpha');
    expect(worktrees.checkpoint).not.toHaveBeenCalled();
    expect(syncItemWithBase).not.toHaveBeenCalled();
  });

  it('never moves the commit a turn on another computer has still to be copied back onto', async () => {
    const away = { ...reattached, remote: { nodeId: 'pc', label: 'the Windows PC', branch: 'queue/alpha', lastExchangedCommit: 'old', turnStartCommit: 'old', turnId: 'turn-1' } } as PlanQueueItem;
    worktrees.reattach.mockResolvedValue(away);
    expect(await reattachOnCurrentBase(worktrees, parked, run)).toBe(away);
    expect(worktrees.checkpoint).not.toHaveBeenCalled();
    expect(syncItemWithBase).not.toHaveBeenCalled();
    // Between turns nothing is waiting there, so the job is brought up to date like any other.
    worktrees.reattach.mockResolvedValue({ ...away, remote: { ...away.remote!, turnId: null } });
    syncItemWithBase.mockResolvedValue({ status: 'up-to-date' });
    expect(await reattachOnCurrentBase(worktrees, parked, run)).toBe(saved);
  });

  it('passes a failed merge on, so the job is set aside with the reason and no worker starts on old files', async () => {
    syncItemWithBase.mockRejectedValue(new Error('Merging main failed: git ran out of time'));
    await expect(reattachOnCurrentBase(worktrees, parked, run)).rejects.toThrow('Merging main failed: git ran out of time');
  });
});
