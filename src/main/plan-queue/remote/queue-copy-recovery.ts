import { isDeepStrictEqual } from 'node:util';
import { getLogger } from '../../logging/logger';
import { isHeldForJames } from '../plan-queue-state';
import type { PlanQueueFlowHost } from '../plan-queue-host';
import type { PlanQueueItem, PlanQueueRun } from '../plan-queue.types';
import type { PlanQueueRemoteDeps } from './plan-queue-remote-turns';

const logger = getLogger('QueueCopyRecovery');

/** Old jobs can cycle through verification, a fix and Pause before a hand-back was
 * recorded. Only the previous computer can prove that its session stopped and the
 * exact contents are already here. Never send a new turn to find that out. */
export class QueueCopyRecovery {
  private readonly retryAfter = new Map<string, number>();
  private stopped = false;

  constructor(private readonly host: Pick<PlanQueueFlowHost, 'getItem' | 'getRun' | 'save'>,
    private readonly deps: PlanQueueRemoteDeps) {}

  waiting(item: PlanQueueItem, run: PlanQueueRun): boolean {
    const remote = item.remote;
    if (item.state !== 'queued' || !remote?.instanceId || remote.returned !== undefined
      || remote.turnId || remote.launchPending || remote.awaySince != null || item.workerInstanceId
      || !item.worktreePath || !item.checkpointCommit || !remote.lastExchangedCommit
      || remote.lastExchangedCommit !== remote.turnStartCommit || remote.branch !== item.branchName) return false;
    if (this.stopped || run.status !== 'running' || run.holdReason || isHeldForJames(item)
      || (this.retryAfter.get(item.id) ?? 0) > Date.now()) return true;
    let computer;
    try {
      if (!this.deps.nodes.isConnected(remote.nodeId)) return true;
      computer = this.deps.computers().list().find(c => c.nodeId === remote.nodeId);
      if (!computer?.takesJobs || computer.paused) return true;
    } catch {
      logger.warn('Could not read the previous computer’s settings', { itemId: item.id });
      this.retryAfter.set(item.id, Date.now() + 60_000);
      return true;
    }
    this.retryAfter.set(item.id, Infinity);
    const { id, worktreePath, checkpointCommit, round, heldAt } = item;
    const previous = structuredClone(remote);
    void this.deps.jobs.matchesCheckpoint({ computer, repoRoot: run.workspaceCwd, item,
      jobFolder: worktreePath, expectedParent: remote.lastExchangedCommit }, checkpointCommit).then(matches => {
      if (!matches || this.stopped) return;
      const latest = this.host.getRun(run.id);
      if (latest.status !== 'running' || latest.holdReason || latest.workspaceCwd !== run.workspaceCwd) return;
      const current = this.host.getItem(id);
      if (current.state !== 'queued' || current.runId !== run.id || current.workerInstanceId || current.heldAt !== heldAt
        || isHeldForJames(current) || current.round !== round || current.worktreePath !== worktreePath || current.branchName !== previous.branch
        || current.checkpointCommit !== checkpointCommit || !isDeepStrictEqual(current.remote, previous)) return;
      this.host.save({ ...current, remote: { ...previous, instanceId: null, returned: true } });
      this.retryAfter.delete(id);
      this.deps.wake?.();
    }).catch(() => logger.warn('Could not confirm the previous worker copy', { itemId: id })).finally(() => {
      if (this.retryAfter.has(id)) this.retryAfter.set(id, Date.now() + 60_000);
    });
    return true;
  }

  shutdown(): void { this.stopped = true; this.retryAfter.clear(); }
}
