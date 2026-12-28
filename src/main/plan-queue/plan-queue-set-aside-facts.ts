/** Reads everything the queue knows about the jobs one press covered, in a fixed number of reads however many there are. */
import { planQueueDocumentLabel } from '../../shared/utils/plan-queue-item-display';
import { capabilityLinks, jobActivity, type CapabilityLinkStore, type JobActivity, type JobHold } from './plan-queue-capability-links';
import { LAND_ANYWAY_AUTHORISED, NO_CHANGE_LANDED } from './plan-queue-history-store';
import { needCancelled, stoppedSincePress, type SetAsideJobFacts } from './plan-queue-set-aside-progress';
import type { SetAsideMember } from './plan-queue-set-aside-store';
import { stepHold } from './plan-queue-sections';
import type { PlanQueueStore } from './plan-queue-store';
import type { PlanQueueItem, PlanQueueRun } from './plan-queue.types';
import { workSourceFor, workSourceForRun } from './plan-queue-work-sources';

const ENDED: ReadonlySet<JobActivity> = new Set<JobActivity>(['set-aside', 'landed', 'ended', 'gone']);
export type SetAsideFactsStore = CapabilityLinkStore & Pick<PlanQueueStore, 'setAside' | 'newerAttempts'> & { history: Pick<PlanQueueStore['history'], 'lastMoves' | 'lastResumed' | 'landedWith'> };

const waitedOn = ({ record: { reason } }: SetAsideMember): string | null => reason?.outcome === 'waiting-for-job' ? reason.waitsFor : null;

/** A job still to start, or to be checked, in a running run: the source of its work can hold it. */
export const awaitsSource = (item: PlanQueueItem | null, run: PlanQueueRun | null): boolean =>
  run?.status === 'running' && (item?.state === 'queued' || item?.state === 'awaiting-slot');

function sourceHoldOf(item: PlanQueueItem | null, run: PlanQueueRun | null, siblings: readonly PlanQueueItem[]): JobHold | null {
  if (!item || !run || !awaitsSource(item, run)) return null;
  const source = workSourceForRun(run), reason = source.reasonToHold(run);
  if (reason) return source.holdNeedsJames() ? { reason, next: 'It starts by itself once that is done.', needsJames: true } : { reason, next: 'It starts by itself once that is settled.', needsJames: false };
  const held = source.itemHold(item, siblings.filter((other) => other.runId === item.runId));
  return held ? { reason: held.note, next: 'It starts by itself once that is settled.', needsJames: false } : null;
}

export function loadSetAsideFacts(store: SetAsideFactsStore, requestId: string): SetAsideJobFacts[] {
  const members = store.setAside.members(requestId);
  const ids = members.map((member) => member.itemId);
  const waits = members.flatMap((member) => waitedOn(member) ?? []);
  const items = new Map(store.getItems([...ids, ...waits]).map((item) => [item.id, item]));
  const runs = new Map(store.getRuns([...new Set([...items.values()].map((item) => item.runId))]).map((run) => [run.id, run]));
  const moves = store.history.lastMoves([...new Set([...ids, ...waits])]);
  const links = capabilityLinks(store, ids);
  const unchanged = store.history.landedWith(ids, NO_CHANGE_LANDED), unchecked = store.history.landedWith(ids, LAND_ANYWAY_AUTHORISED);
  const newer = store.newerAttempts(ids);
  const resumed = store.history.lastResumed(ids), answers = store.jamesAnswers.forItems(ids);
  const steps = [...items.values()].filter((item) => item.state === 'queued' && (item.section != null || item.sourceKind === 'linear'));
  const siblings = steps.length ? store.listItemsOfRuns([...new Set(steps.map((item) => item.runId))]) : [];
  const labelOf = (itemId: string, sourceRef: string): string => {
    const item = items.get(itemId);
    return (item && workSourceFor(item.sourceKind).rowTitle(item)) ?? planQueueDocumentLabel(sourceRef);
  };
  return members.map((member) => {
    const item = items.get(member.itemId) ?? null, waitId = waitedOn(member), waited = waitId ? items.get(waitId) : undefined;
    const run = item ? runs.get(item.runId) ?? null : null;
    return {
      member, item, run, lastMove: moves.get(member.itemId) ?? null, links: links.get(member.itemId) ?? [],
      label: labelOf(member.itemId, member.sourceRef).slice(0, 500), landedLater: newer.get(member.itemId)?.landed ?? false, triedAgain: newer.get(member.itemId)?.active ?? false, landedUnchanged: unchanged.has(member.itemId), landedAnyway: unchecked.has(member.itemId), resumedAt: resumed.get(member.itemId) ?? null, answers: answers.get(member.itemId) ?? [],
      waitsForStep: item?.state === 'queued' ? stepHold(siblings.filter((other) => other.runId === item.runId), item)?.waitingFor ?? null : null,
      sourceHold: sourceHoldOf(item, run, siblings),
      waitsFor: waitId ? {
        label: waited ? labelOf(waitId, waited.sourceRef) : 'the job it waits for',
        endedMove: ENDED.has(jobActivity(waited, waited && runs.get(waited.runId))) ? moves.get(waitId)?.id ?? 'gone' : null,
      } : null,
    };
  });
}

/** James stopped this job, or what it waits for, after the request last took it on. */
export function stoppedIn(store: PlanQueueStore, requestId: string, itemId: string): boolean {
  const item = store.getItem(itemId) ?? null, member = store.setAside.member(requestId, itemId);
  if (!member) return false;
  const facts = { item, member, run: (item && store.getRun(item.runId)) ?? null, lastMove: store.history.lastMoves([itemId]).get(itemId) ?? null };
  return stoppedSincePress(facts) || needCancelled({ ...facts, links: capabilityLinks(store, [itemId]).get(itemId) ?? [] });
}
