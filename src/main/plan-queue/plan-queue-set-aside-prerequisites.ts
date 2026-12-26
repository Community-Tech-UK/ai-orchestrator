/**
 * Work a stuck repair needs first. A repair never starts another repair: the project's Set aside agent starts one
 * ordinary run for the missing prerequisite (`corrects_item_id`), the run carries the link from the moment it exists, and
 * when all of it has landed with an independent PASS the blocked repair is started again, once. The repair service then
 * reruns every original check as it always does.
 */
import type { PlanQueueCapabilityGap } from '@contracts/schemas/plan-queue';
import { correctiveRunOf, correctiveWorkOf, isHumanGap, type CapabilityLink } from './plan-queue-capability-links';
import { heldForOwner, type CapabilityRepair } from './plan-queue-capability-store';
import type { PlanQueueStore } from './plan-queue-store';
import type { PlanQueueRun } from './plan-queue.types';

/** How many corrective runs one repair may have, whether or not they landed, and how many repairs may each wait for the next. */
const MAX_CORRECTIVE_RUNS = 3;

type Store = Pick<PlanQueueStore, 'capabilities' | 'getItem' | 'getRun' | 'listItemsOfRuns' | 'listCorrectiveRuns' | 'history'>;

const identity = (repository: string, gap: PlanQueueCapabilityGap): string =>
  JSON.stringify([gap.repairRepository ?? repository, gap.capabilityKey, gap.platform, gap.provider ?? null]);
const needOf = (repair: CapabilityRepair): string | null => repair.prerequisite ? identity(repair.repository, repair.prerequisite.gap) : null;

/** The repairs this one was started on the way to, nearest first: a repair for a job of a run that was itself corrective work. */
function ancestors(store: Store, repair: CapabilityRepair): CapabilityRepair[] {
  const found = new Map<string, CapabilityRepair>();
  const visit = (current: CapabilityRepair): void => {
    for (const origin of store.capabilities.origins(current.id)) {
      const item = store.getItem(origin.itemId), above = item && store.getRun(item.runId)?.config.correctsRepairId;
      const parent = above ? store.capabilities.get(above) : undefined;
      if (!parent || found.has(parent.id)) continue;
      found.set(parent.id, parent);
      visit(parent);
    }
  };
  visit(repair);
  return [...found.values()];
}

/**
 * True when a job of this corrective run would, by waiting for this, wait for a repair that waits for the run itself: the
 * one it was started for, one that shares it, or one either of those was started on the way to.
 */
export function correctiveCircle(store: Store, run: PlanQueueRun, repository: string, gap: PlanQueueCapabilityGap): boolean {
  const need = identity(repository, gap), all = store.capabilities.list(), seen = new Set<string>();
  const waitsOn = ({ id, config }: PlanQueueRun): boolean => all.some((repair) => {
    if ((repair.id !== config.correctsRepairId && repair.sharedCorrectiveRunId !== id) || seen.has(repair.id) || repair.state === 'cancelled' || repair.state === 'resolved') return false;
    seen.add(repair.id);
    return identity(repair.repository, repair.gap) === need || store.capabilities.origins(repair.id).some((origin) => {
      const item = origin.state === 'waiting' || origin.state === 'retrying' ? store.getItem(origin.itemId) : null, above = item && store.getRun(item.runId);
      return !!above && waitsOn(above);
    });
  });
  return waitsOn(run);
}

export type CorrectiveStart = { repairId: string; share: null } | { repairId: string; share: { runId: string } };

/**
 * Whether a run may be started for what this job's repair still needs. `share`: the same thing is already being built for
 * another repair, so this one waits for that run instead. Throws, with the reason, for anything that must not start.
 */
export function planCorrectiveRun(store: Store, itemId: string): CorrectiveStart {
  const repair = store.capabilities.forRepairItem(itemId);
  if (!repair) throw new Error('corrects_item_id must be the own job of a repair. For any other job, start the run without it');
  if (repair.state === 'cancelled' || repair.state === 'resolved') throw new Error('That repair has ended, so nothing waits for this run');
  const held = heldForOwner(repair);
  if (store.getItem(itemId)?.state !== 'parked' && !held) throw new Error('That repair is still going; let it finish or report what it needs');
  if (isHumanGap(repair.gap) || (repair.prerequisite && isHumanGap(repair.prerequisite.gap))) throw new Error('Only a person can give what that repair needs, so a run cannot build it');
  const current = correctiveRunOf(store, repair);
  if (current) {
    const work = correctiveWorkOf(store, [current]).get(current.id)!;
    if (work.open || work.done) throw new Error(`Run ${current.id} is already building what that repair needs`);
    if (work.jobs.some(({ activity }) => activity === 'set-aside')) throw new Error(`Run ${current.id} was started for the same thing and its job is set aside. Deal with that job instead of starting another run`);
  }
  const made = new Set([...repair.usedCorrectiveRuns ?? [], ...store.listCorrectiveRuns([repair.id]).filter((run) => run.status !== 'cancelled').map((run) => run.id)]);
  if (made.size >= MAX_CORRECTIVE_RUNS) throw new Error(`${MAX_CORRECTIVE_RUNS} corrective runs have been made for that repair and it still fails. Find out why and report it instead of starting another`);
  const above = ancestors(store, repair), need = needOf(repair);
  if (above.length >= MAX_CORRECTIVE_RUNS) throw new Error('That would be a repair for a repair for a repair. Find the first thing that is missing and report it');
  if (need !== null && [identity(repair.repository, repair.gap), ...above.flatMap((other) => [identity(other.repository, other.gap), needOf(other)])].includes(need)) {
    throw new Error('That repair needs something that is itself waiting for the same thing, so another run would go round in a circle. Report it with what you found');
  }
  if (need !== null) {
    for (const other of store.capabilities.list()) {
      if (other.id === repair.id || needOf(other) !== need) continue;
      const run = correctiveRunOf(store, other), work = run && correctiveWorkOf(store, [run]).get(run.id);
      if (run && (work?.open || work?.done)) return { repairId: repair.id, share: { runId: run.id } };
    }
  }
  return { repairId: repair.id, share: null };
}

export function shareCorrectiveRun(store: Store, repairId: string, runId: string): void {
  store.capabilities.save({ ...store.capabilities.get(repairId)!, sharedCorrectiveRunId: runId });
}

/** Repairs whose corrective work has all landed with a PASS and that have not been started again for it. */
export function readyToResume(links: readonly CapabilityLink[]): { repair: CapabilityRepair; runId: string }[] {
  const ready = new Map<string, { repair: CapabilityRepair; runId: string }>();
  for (const { repair, corrective, human, open } of links) if (open && !human && corrective?.done) ready.set(repair.id, { repair, runId: corrective.runId });
  return [...ready.values()];
}

/**
 * Starts one repair again after its corrective run landed. The intent is saved first, with the job's last move: after a
 * restart a job that has moved since was already started, so it is never started twice for one run. False when nothing was
 * done, such as while the repair is paused: the change that ends that wait brings the scheduler back.
 */
export async function resumeCorrectedRepair(store: Store, repairId: string, runId: string,
  act: { resume(itemId: string): Promise<void>; release(repair: CapabilityRepair): void; allowed(): boolean }): Promise<boolean> {
  const repair = store.capabilities.get(repairId);
  if (!repair?.repairItemId || repair.usedCorrectiveRuns?.includes(runId) || !act.allowed()) return false;
  const itemId = repair.repairItemId, item = store.getItem(itemId), run = item && store.getRun(item.runId);
  if (!item || !run) return false;
  const spent = (started = false): void => {
    const latest = store.capabilities.get(repairId)!;
    store.capabilities.save({ ...latest, ...(started && latest.state === 'waiting' ? { state: 'running' as const, furtherPrerequisite: undefined, prerequisite: undefined } : {}), correctiveResume: undefined, sharedCorrectiveRunId: undefined, usedCorrectiveRuns: [...new Set([...latest.usedCorrectiveRuns ?? [], runId])] });
  };
  if (item.state === 'landed') {
    if (heldForOwner(repair)) act.release(repair);
    spent();
    return true;
  }
  // Paused, cancelled or discarded since: a person decided, so it waits for them.
  if (run.status === 'paused' || item.discardedAt || repair.operatorPaused) return false;
  const move = store.history.lastMoves([itemId]).get(itemId)?.id ?? null;
  const intent = repair.correctiveResume;
  // A restart between starting the job and noting it: the job's own move shows it was started.
  if (item.state !== 'parked' || (intent?.runId === runId && intent.move !== move)) { spent(item.state !== 'parked'); return true; }
  if (!intent || intent.runId !== runId) store.capabilities.save({ ...repair, correctiveResume: { runId, move } });
  await act.resume(itemId);
  if (store.getItem(itemId)?.state === 'parked') return false;
  spent();
  return true;
}
