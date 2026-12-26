/**
 * The words and the order for how a set-aside job stands, shared by the Plan Queue page and what the queue tells the
 * project's agent, so the two can't disagree.
 */
import type { PlanQueueSetAsideGroup, PlanQueueSetAsideProgress, PlanQueueSetAsideStatus } from '@contracts/schemas/plan-queue';
import { pluralise } from './plan-queue-item-display';

interface StatusWords { label: string; group: PlanQueueSetAsideGroup }

export const SET_ASIDE_STATUS: Record<PlanQueueSetAsideStatus, StatusWords> = {
  'needs-you': { label: 'Waiting for your answer', group: 'needs-you' },
  repairing: { label: 'Repair in progress', group: 'in-progress' },
  working: { label: 'Working', group: 'in-progress' },
  reviewing: { label: 'Under review', group: 'in-progress' },
  merging: { label: 'Merging', group: 'in-progress' },
  rechecking: { label: 'Checking the original work again', group: 'in-progress' },
  'waiting-worker': { label: 'Waiting for a worker', group: 'waiting' },
  paused: { label: 'Paused', group: 'paused' },
  blocked: { label: 'Blocked by another repair', group: 'blocked' },
  'held-up': { label: 'Held up', group: 'held-up' },
  investigating: { label: 'Investigating', group: 'not-attempted' },
  'not-attempted': { label: 'Not yet attempted', group: 'not-attempted' },
  unknown: { label: 'Could not check progress', group: 'unknown' },
  'merged-open-checks': { label: 'Merged, checks still open', group: 'checks-open' },
  stopped: { label: 'Stopped', group: 'stopped' },
  landed: { label: 'Merged and checked', group: 'finished' },
  'already-included': { label: 'Already on the main branch', group: 'finished' },
};

/** The headline of a document with several jobs is the first of these that any of its jobs has. */
export const SET_ASIDE_STATUS_ORDER = Object.keys(SET_ASIDE_STATUS) as readonly PlanQueueSetAsideStatus[];

/** `phrase` completes "…, 5 blocked by another repair, …". */
export const SET_ASIDE_GROUP: Record<PlanQueueSetAsideGroup, { label: string; phrase: string }> = {
  finished: { label: 'Finished', phrase: 'finished' },
  'in-progress': { label: 'In progress', phrase: 'in progress' },
  waiting: { label: 'Waiting for a worker', phrase: 'waiting for a worker' },
  paused: { label: 'Paused', phrase: 'paused' },
  blocked: { label: 'Blocked by another repair', phrase: 'blocked by another repair' },
  'held-up': { label: 'Held up', phrase: 'held up' },
  'needs-you': { label: 'Need you', phrase: 'need you' },
  'not-attempted': { label: 'Not yet attempted', phrase: 'not yet attempted' },
  unknown: { label: 'Could not check', phrase: 'could not be checked' },
  'checks-open': { label: 'Merged, checks open', phrase: 'merged with checks still open' },
  stopped: { label: 'Stopped', phrase: 'stopped' },
};
/** The order the groups are read out in. */
export const SET_ASIDE_GROUP_ORDER = Object.keys(SET_ASIDE_GROUP) as readonly PlanQueueSetAsideGroup[];

/** Groups in which nothing more will happen without a new press. */
export const SET_ASIDE_SETTLED_GROUPS: ReadonlySet<PlanQueueSetAsideGroup> = new Set<PlanQueueSetAsideGroup>(['finished', 'checks-open', 'stopped']);

export function setAsideHeadline(statuses: readonly PlanQueueSetAsideStatus[]): PlanQueueSetAsideStatus {
  return SET_ASIDE_STATUS_ORDER.find((status) => statuses.includes(status)) ?? 'unknown';
}

export function countSetAsideGroups(statuses: readonly PlanQueueSetAsideStatus[]): PlanQueueSetAsideProgress['counts'] {
  const counts: PlanQueueSetAsideProgress['counts'] = {};
  for (const status of statuses) {
    const { group } = SET_ASIDE_STATUS[status];
    counts[group] = (counts[group] ?? 0) + 1;
  }
  return counts;
}

export function setAsideCountsTotal(counts: PlanQueueSetAsideProgress['counts']): number {
  return Object.values(counts).reduce((sum, count) => sum + (count ?? 0), 0);
}

export function addSetAsideCounts(all: readonly PlanQueueSetAsideProgress['counts'][]): PlanQueueSetAsideProgress['counts'] {
  const total: PlanQueueSetAsideProgress['counts'] = {};
  for (const counts of all) for (const group of SET_ASIDE_GROUP_ORDER) if (counts[group]) total[group] = (total[group] ?? 0) + counts[group]!;
  return total;
}

/** "12 finished", "1 needs you". */
export function setAsideGroupCount(group: PlanQueueSetAsideGroup, count: number): string {
  return `${count} ${group === 'needs-you' && count === 1 ? 'needs you' : SET_ASIDE_GROUP[group].phrase}`;
}

/** "Of 40 documents, 12 finished, 8 in progress and 2 need you." */
export function setAsideSummaryLine(counts: PlanQueueSetAsideProgress['counts']): string {
  const parts = SET_ASIDE_GROUP_ORDER.flatMap((group) => counts[group] ? [setAsideGroupCount(group, counts[group])] : []);
  if (!parts.length) return 'No documents.';
  const list = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
  return `Of ${pluralise(setAsideCountsTotal(counts), 'document')}, ${list}.`;
}
