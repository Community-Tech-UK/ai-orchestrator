/**
 * The "Spare time" list as the page gets it: Linear's labelled tickets and the tickets Harness already holds, merged into
 * one row per ticket with one state in words. Pure: no Linear read, no database, no clock.
 *
 * Ticket text is other people's text. A row carries its title and nothing else of the ticket; the brief is never here (the
 * store's summaries do not hold it) and a result is copied only from a `done` row.
 */
import type { SpareTimeList, SpareTimeTicketView, SpareTimeViewState } from '@contracts/schemas/spare-time';
import type { SpareTimeListing, SpareTimeRow } from './spare-time-reader';
import { compareSpareTimeTickets, type SpareTimeTicketSummary } from './spare-time-ticket-store';

export interface SpareTimeListInput {
  listing: SpareTimeListing;
  /** Every ticket Harness holds (no briefs). */
  stored: readonly SpareTimeTicketSummary[];
  /** The account's name on the Accounts page, or null when it is gone. */
  accountLabel(provider: string, accountProfileId: string): string | null;
  /** A team's name from James's saved team rules, or null when the team is not saved. */
  teamName(teamId: string): string | null;
}

/** States a ticket cannot be read for confirming again: it is working, or it is finished and its result stays. */
const NOT_READABLE: ReadonlySet<SpareTimeViewState> = new Set(['running', 'done']);

export function buildSpareTimeList(input: SpareTimeListInput): SpareTimeList {
  const { listing, stored } = input;
  const listed = listing.status === 'listed' ? listing.rows : [];
  const rowsById = new Map<string, SpareTimeRow>(listed.map((row) => [row.ticket.id, row]));
  const views: SpareTimeTicketView[] = [];

  for (const held of stored) views.push(storedView(held, rowsById.get(held.linearId), input));
  const storedIds = new Set(stored.map((entry) => entry.linearId));
  for (const row of listed) if (!storedIds.has(row.ticket.id)) views.push(listedView(row));

  views.sort(compareSpareTimeTickets);
  return {
    status: listing.status,
    note: listing.status === 'held' ? listing.reason : listing.status === 'label-problem' ? listing.note : null,
    readAt: listing.status === 'listed' ? listing.readAt : null,
    ageMs: listing.status === 'listed' ? listing.ageMs : null,
    tickets: views,
  };
}

/** A ticket on the list that James has not confirmed. */
function listedView(row: SpareTimeRow): SpareTimeTicketView {
  const { ticket, verdict } = row;
  return {
    linearId: ticket.id,
    identifier: ticket.identifier,
    title: ticket.title,
    address: ticket.url,
    teamName: ticket.team.name,
    priority: ticket.priority,
    state: verdict.canConfirm ? 'waiting' : 'cannot-confirm',
    reason: verdict.canConfirm ? null : verdict.reason,
    attempts: 0,
    canRead: verdict.canConfirm,
    runningOn: null,
    startedAt: null,
    finishedAt: null,
    result: null,
  };
}

/** A ticket Harness holds, with the live list's row for it when there is one. */
function storedView(held: SpareTimeTicketSummary, row: SpareTimeRow | undefined, input: SpareTimeListInput): SpareTimeTicketView {
  const open = !NOT_READABLE.has(held.state);
  const verdict = row?.verdict;
  // A ticket James cannot confirm now says why; otherwise a ticket that was stopped says why it stopped.
  const cannotConfirm = open && verdict && !verdict.canConfirm ? verdict.reason : null;
  const stopReason = held.state === 'confirmed' || held.state === 'stopped' ? held.lastStopReason : null;
  return {
    linearId: held.linearId,
    identifier: held.identifier,
    title: held.approvedTitle,
    address: held.address,
    teamName: row?.ticket.team.name ?? input.teamName(held.teamId),
    priority: held.priority,
    state: held.state,
    reason: cannotConfirm ?? stopReason,
    attempts: held.attempts,
    canRead: open && verdict?.canConfirm === true,
    runningOn: held.state === 'running' && held.provider && held.accountProfileId
      ? { provider: held.provider, accountProfileId: held.accountProfileId, label: input.accountLabel(held.provider, held.accountProfileId) }
      : null,
    startedAt: held.startedAt,
    finishedAt: held.finishedAt,
    result: held.state === 'done' ? held.resultText : null,
  };
}
