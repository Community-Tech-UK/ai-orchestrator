/**
 * A ticket's state history as `get_issue` returns it (`fields: ['stateHistory']`): each stay in a status, oldest first,
 * with no person. Two things are read from it: the status the ticket is in now (the stay that has not ended), because
 * the ticket reads send a status name and kind but never its id, and when the ticket last went into one status, which
 * orders the spare-time queue.
 *
 * Ticket text is not here: a status name is Linear's, and is not kept.
 */
import type { LinearStateHistoryRaw } from './linear-ticket-schemas';

/** One stay in a status. `endedAt` is null for the stay that is still going. */
export interface LinearStatusStay {
  statusId: string;
  startedAt: string;
  endedAt: string | null;
}

export function statusStays(raw: LinearStateHistoryRaw | null | undefined): LinearStatusStay[] | null {
  if (!raw) return null;
  return raw.map((entry) => ({ statusId: entry.state.id, startedAt: entry.startedAt, endedAt: entry.endedAt ?? null }));
}

/** The status id of the stay that has not ended, or null when no stay is open (or no history was read). */
export function currentStatusId(stays: readonly LinearStatusStay[] | null): string | null {
  if (!stays) return null;
  for (let index = stays.length - 1; index >= 0; index -= 1) {
    if (stays[index].endedAt === null) return stays[index].statusId;
  }
  return null;
}

/** When the ticket most recently went into this status (milliseconds), or null when it never did or the time is unreadable. */
export function lastEnteredAt(stays: readonly LinearStatusStay[] | null, statusId: string): number | null {
  if (!stays) return null;
  let latest: number | null = null;
  for (const stay of stays) {
    if (stay.statusId !== statusId) continue;
    const at = Date.parse(stay.startedAt);
    if (Number.isNaN(at)) return null;
    if (latest === null || at > latest) latest = at;
  }
  return latest;
}
