/**
 * Tells listeners what changed. Each announcement carries a whole run or project, built once, so changes made in the same
 * turn of the event loop, or inside `quietly`, send one each on the next turn instead of one per change.
 */
import type { PlanQueueSetAsideProject, PlanQueueStateChangedEvent } from '@contracts/schemas/plan-queue';
import { getLogger } from '../logging/logger';

const logger = getLogger('PlanQueueAnnouncer');

export interface PlanQueueAnnouncerDeps {
  runEvent(runId: string): PlanQueueStateChangedEvent;
  /** Followed Set aside projects that changed since the last call. */
  changedProjects(): PlanQueueSetAsideProject[];
  emit(event: 'state-changed' | 'set-aside-changed', payload: PlanQueueStateChangedEvent | PlanQueueSetAsideProject): void;
}

export class PlanQueueAnnouncer {
  private readonly pendingRuns = new Set<string>();
  private woken = false;
  private quietDepth = 0;
  private scheduled = false;
  private stopped = false;

  constructor(private readonly deps: PlanQueueAnnouncerDeps) {}

  run(runId: string): void {
    this.pendingRuns.add(runId);
    this.wake();
  }

  /** Something other than a run changed; the projects say what. */
  wake(): void {
    this.woken = true;
    this.schedule();
  }

  flush(): void {
    if (this.quietDepth > 0 || this.stopped || !this.woken) return;
    this.woken = false;
    const runIds = [...this.pendingRuns];
    this.pendingRuns.clear();
    for (const runId of runIds) {
      try { this.deps.emit('state-changed', this.deps.runEvent(runId)); }
      catch (error) { logger.warn('Plan queue: a run change could not be announced', { runId, error: error instanceof Error ? error.message : String(error) }); }
    }
    try { for (const project of this.deps.changedProjects()) this.deps.emit('set-aside-changed', project); }
    catch (error) { logger.warn('Plan queue: a followed project\'s change could not be announced', { error: error instanceof Error ? error.message : String(error) }); }
  }

  /** Holds announcements until the work ends, so a bulk change sends one per run. */
  async quietly<T>(work: () => Promise<T>): Promise<T> {
    this.quietDepth += 1;
    try { return await work(); } finally {
      this.quietDepth -= 1;
      this.schedule();
    }
  }

  stop(): void {
    this.stopped = true;
    this.pendingRuns.clear();
  }

  private schedule(): void {
    if (this.scheduled || this.stopped || this.quietDepth > 0 || !this.woken) return;
    this.scheduled = true;
    setImmediate(() => { this.scheduled = false; this.flush(); });
  }
}
