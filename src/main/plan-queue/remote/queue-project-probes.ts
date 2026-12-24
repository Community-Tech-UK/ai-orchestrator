import { getLogger } from '../../logging/logger';
import type { QueueJobComputer } from '../../../shared/types/plan-queue-computers.types';
import { QUEUE_JOBS_PROTOCOL } from '../../remote-node/queue-job-rpc-schemas';
import type { PlanQueueRemoteDeps } from './plan-queue-remote-turns';

const logger = getLogger('QueueProjectProbes');

/** A failed project check is run again after this long, in case what failed has been fixed there. */
const RECHECK_FAILED_MS = 60 * 60_000;
/** A project check that couldn't be started (the computer didn't answer) is tried again after this long. */
const RETRY_PROJECT_CHECK_MS = 10 * 60_000;

export class QueueProjectProbes {
  constructor(private readonly deps: PlanQueueRemoteDeps) {}
  /** Project checks running now, and when each was last started (key: node id and project key). */
  private readonly projectChecks = new Map<string, Promise<void>>();
  private readonly projectCheckTries = new Map<string, number>();

  /**
   * A computer set to take jobs, here and able to, that has never been checked for this project, or failed its check
   * over an hour ago, is checked now in the background, so nobody has to press Check on the Computers page. The job
   * being placed doesn't wait for it; jobs placed after the result is saved can go there. A check that couldn't be
   * started is tried again after ten minutes.
   */
  checkProjectWhereMissing(computers: readonly QueueJobComputer[], repoRoot: string, projectKey: string, baseBranch: string, revision?: string | null): void {
    const now = (this.deps.now ?? Date.now)();
    for (const computer of computers) {
      const key = `${computer.nodeId}\n${projectKey}`;
      const attempt = `${key}\n${revision ?? ''}`;
      const check = computer.projects[projectKey];
      if (!computer.takesJobs || computer.paused || this.projectChecks.has(key)) continue;
      if (check && (check.ok || now - check.checkedAt < RECHECK_FAILED_MS)) continue;
      if ((this.projectCheckTries.get(attempt) ?? -Infinity) > now - RETRY_PROJECT_CHECK_MS) continue;
      if (!this.deps.nodes.isConnected(computer.nodeId) || this.deps.nodes.capabilities(computer.nodeId)?.queueJobs !== QUEUE_JOBS_PROTOCOL) continue;
      if (this.projectCheckTries.size >= 500) this.projectCheckTries.delete(this.projectCheckTries.keys().next().value!);
      this.projectCheckTries.set(attempt, now);
      const running = this.deps.checkProject(computer.nodeId, repoRoot, baseBranch)
        .then(() => logger.info('Checked a project for Plan Queue jobs', { nodeId: computer.nodeId, projectKey }))
        .catch((error: unknown) => logger.warn('Could not check a project for Plan Queue jobs', { nodeId: computer.nodeId, projectKey, error: error instanceof Error ? error.message : String(error) }))
        .finally(() => { this.projectChecks.delete(key); this.deps.wake?.(); });
      this.projectChecks.set(key, running);
    }
  }

  /** Waits for the project checks started so far (tests). */
  async projectChecksSettled(): Promise<void> { await Promise.all(this.projectChecks.values()); }
}
