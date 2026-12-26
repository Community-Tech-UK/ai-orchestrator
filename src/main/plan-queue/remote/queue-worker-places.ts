import type { QueueJobComputer } from '../../../shared/types/plan-queue-computers.types';
import type { PlanQueueItem, PlanQueueRun } from '../plan-queue.types';
import type { QueueJobAccount } from './plan-queue-remote-account';

export const MERGE_COPY_WAIT = 'Waiting for the previous copy before resolving a merge.';

/** Avoid reattaching the same conflicted folder every pass. A collectible turn or a confirmed
 * handover proceeds immediately. Recheck once a minute for edits made outside Harness. */
export function waitingForMergeCopy(item: PlanQueueItem, now: number): boolean {
  if (item.state !== 'queued' || item.detail !== MERGE_COPY_WAIT || !item.remote || item.remote.turnId) return false;
  const age = now - item.updatedAt;
  return age >= 0 && age < 60_000 && !safelyReturned(item);
}

/** An old row has no explicit hand-back mark. Only a completed exchange at the checkpoint
 * followed by the transition out of work proves the previous turn is over. */
export function safelyReturned(item: PlanQueueItem): boolean {
  const remote = item.remote;
  if (!remote || remote.launchPending || remote.turnId || remote.awaySince || item.workerInstanceId) return false;
  if (remote.returned !== undefined) return remote.returned;
  return ['awaiting-slot', 'verifying', 'landing'].includes(item.state) && !!item.checkpointCommit
    && remote.lastExchangedCommit === item.checkpointCommit && remote.turnStartCommit === item.checkpointCommit;
}

// A preparation is proof only in the process that made it, until the create call is authorised.
// A persisted turn with no instance may instead be a lost acknowledgement.
export function copyAfterWait(item: PlanQueueItem, unstarted: string | null | undefined): PlanQueueItem['remote'] {
  const remote = item.remote;
  if (!unstarted || remote?.turnId !== unstarted || remote.launchPending || remote.instanceId
    || item.workerInstanceId || remote.awaySince != null) return remote;
  return { ...remote, turnId: null, returned: true };
}

/** Only for predicting starts. A reservation, transfer or launch always reads its own inputs. */
export class QueuePlacementPreview {
  computers?: QueueJobComputer[];
  private ordinary?: QueueJobAccount[];

  accounts(item: PlanQueueItem, folder: string | undefined, read: () => QueueJobAccount[]): QueueJobAccount[] {
    // These jobs can resume an account or override the run's normal worker choice.
    if (folder !== undefined || item.workerSession || item.steppedUpAt || item.usageMove?.worker) return read();
    return (this.ordinary ??= read());
  }
}

export class QueueWorkerPlaces {
  private preview?: { run: PlanQueueRun; inputs: QueuePlacementPreview };
  private readonly places = new Map<string, Set<string>>();
  private readonly preparing = new Map<string, Set<string>>();
  readonly local = new Set<string>();
  readonly reviews = new Set<string>();

  constructor(items: readonly PlanQueueItem[], reservations: ReadonlyMap<string, string>) {
    for (const item of items) {
      if (item.state === 'landed' || item.state === 'skipped') continue;
      if (item.state === 'verifying' || item.verifierInstanceId) this.reviews.add(item.id);
      const reserved = item.state === 'preparing' || item.workerInstanceId?.startsWith('queue-readonly-') ? reservations.get(item.id) : undefined;
      const node = reserved ?? item.remote?.nodeId;
      if (node) {
        // A retained copy can still name its previous session until preparation finishes.
        if (reserved || !safelyReturned(item)) this.add(item.id, node, !!reserved || !item.remote?.instanceId);
      } else if (item.workerInstanceId || ['preparing', 'working', 'fixing'].includes(item.state)) {
        this.local.add(item.id);
      }
    }
  }

  /** The pump compares a run's queued workers synchronously. Never reuse settings across an await. */
  previewFor(run: PlanQueueRun): QueuePlacementPreview {
    if (this.preview?.run !== run) {
      this.preview = { run, inputs: new QueuePlacementPreview() };
      queueMicrotask(() => this.clearPreview());
    }
    return this.preview.inputs;
  }

  clearPreview(): void { this.preview = undefined; }

  add(id: string, node: string, starting: boolean): void {
    this.local.delete(id);
    if (!starting) this.preparing.get(node)?.delete(id);
    for (const map of starting ? [this.places, this.preparing] : [this.places]) {
      const set = map.get(node) ?? new Set<string>();
      set.add(id);
      map.set(node, set);
    }
  }

  jobs(node: string, excluding?: string): number { return others(this.places.get(node), excluding); }
  pending(node: string, excluding?: string): number { return others(this.preparing.get(node), excluding); }
  localBusy(id: string): boolean { return others(this.local, id) > 0; }
}

function others(set: Set<string> | undefined, excluding?: string): number {
  return set ? set.size - (excluding && set.has(excluding) ? 1 : 0) : 0;
}
