/**
 * The "Spare time" ticket table (`spare_time_tickets`, migration 060): the tickets James has confirmed for a spare job,
 * where each one stands, and the result of a finished one. Every method is synchronous, so reading a row and writing it
 * again cannot be interleaved with another start, and every write names the state it moves a row out of, so two writers
 * cannot both take the same ticket (spec rule 18).
 *
 * Ticket text is other people's text. This module never logs it and never puts it in an error message. The brief is
 * only on the full record (`get`, `nextConfirmed`), never on the summary that lists and running rows return.
 */
import type { SqliteDriver } from '../db/sqlite-driver';
import { SPARE_TICKET_MAX_ATTEMPTS, SPARE_TICKET_RESULT_MAX_CHARS } from './spare-usage-constants';

export const SPARE_TIME_TICKET_STATES = ['confirmed', 'running', 'done', 'changed', 'stopped', 'removed'] as const;
export type SpareTimeTicketState = typeof SPARE_TIME_TICKET_STATES[number];

/** A ticket as the list, the page and the running check see it: no brief. */
export interface SpareTimeTicketSummary {
  linearId: string;
  identifier: string;
  address: string;
  teamId: string;
  projectId: string | null;
  /** Linear's own number: 1 urgent to 4 low, 0 for none. */
  priority: number;
  state: SpareTimeTicketState;
  approvedTitle: string;
  approvedHash: string;
  approvedAt: number;
  attempts: number;
  lastStopReason: string | null;
  automationId: string | null;
  runId: string | null;
  instanceId: string | null;
  provider: string | null;
  accountProfileId: string | null;
  startedAt: number | null;
  finishedAt: number | null;
  resultText: string | null;
  updatedAt: number;
}

/** The whole row. The brief is the exact text James was shown, and is null once the ticket is done or removed. */
export interface SpareTimeTicket extends SpareTimeTicketSummary {
  approvedBrief: string | null;
}

/** What James confirmed. */
export interface ConfirmedSpareTimeTicket {
  linearId: string;
  identifier: string;
  address: string;
  teamId: string;
  projectId: string | null;
  priority: number;
  title: string;
  brief: string;
  hash: string;
  at: number;
}

/** The account a job was started on. The same account id under two providers is two accounts. */
export interface SpareTimeTicketRoute {
  automationId: string;
  provider: string;
  accountProfileId: string;
  startedAt: number;
}

export interface SpareTimeStoppedAttempt {
  state: 'confirmed' | 'stopped';
  attempts: number;
}

interface Row {
  linear_id: string;
  identifier: string;
  address: string;
  team_id: string;
  project_id: string | null;
  priority: number;
  state: SpareTimeTicketState;
  approved_title: string;
  approved_brief: string | null;
  approved_hash: string;
  approved_at: number;
  attempts: number;
  last_stop_reason: string | null;
  automation_id: string | null;
  run_id: string | null;
  instance_id: string | null;
  provider: string | null;
  account_profile_id: string | null;
  started_at: number | null;
  finished_at: number | null;
  result_text: string | null;
  updated_at: number;
}

const SUMMARY_COLUMNS = `linear_id, identifier, address, team_id, project_id, priority, state, approved_title, approved_hash,
  approved_at, attempts, last_stop_reason, automation_id, run_id, instance_id, provider, account_profile_id, started_at,
  finished_at, result_text, updated_at`;

function toSummary(row: Omit<Row, 'approved_brief'>): SpareTimeTicketSummary {
  return {
    linearId: row.linear_id, identifier: row.identifier, address: row.address, teamId: row.team_id, projectId: row.project_id,
    priority: row.priority, state: row.state, approvedTitle: row.approved_title, approvedHash: row.approved_hash,
    approvedAt: row.approved_at, attempts: row.attempts, lastStopReason: row.last_stop_reason, automationId: row.automation_id,
    runId: row.run_id, instanceId: row.instance_id, provider: row.provider, accountProfileId: row.account_profile_id,
    startedAt: row.started_at, finishedAt: row.finished_at, resultText: row.result_text, updatedAt: row.updated_at,
  };
}

/** Linear's priority 1 to 4 comes before "no priority" (0), which Linear sorts last. */
function priorityRank(priority: number): number {
  return priority >= 1 && priority <= 4 ? priority : 5;
}

function ticketNumber(identifier: string): number {
  const digits = /(\d+)$/.exec(identifier);
  return digits ? Number(digits[1]) : Number.POSITIVE_INFINITY;
}

/** Spec rule 11: Linear's priority first (1 to 4, then none), then the lower ticket number, then the identifier. */
export function compareSpareTimeTickets(a: Pick<SpareTimeTicketSummary, 'priority' | 'identifier'>, b: Pick<SpareTimeTicketSummary, 'priority' | 'identifier'>): number {
  const byPriority = priorityRank(a.priority) - priorityRank(b.priority);
  if (byPriority !== 0) return byPriority;
  const aNumber = ticketNumber(a.identifier);
  const bNumber = ticketNumber(b.identifier);
  if (aNumber !== bNumber) return aNumber < bNumber ? -1 : 1;
  return a.identifier < b.identifier ? -1 : a.identifier > b.identifier ? 1 : 0;
}

/** The result kept for a finished ticket: cut to the limit without leaving half of a two-part character at the end. */
function capResult(text: string): string {
  if (text.length <= SPARE_TICKET_RESULT_MAX_CHARS) return text;
  const cut = text.slice(0, SPARE_TICKET_RESULT_MAX_CHARS);
  const last = cut.charCodeAt(cut.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
}

export class SpareTimeTicketStore {
  constructor(private readonly db: SqliteDriver) {}

  /** One ticket with its brief, or undefined. */
  get(linearId: string): SpareTimeTicket | undefined {
    const row = this.db.prepare('SELECT * FROM spare_time_tickets WHERE linear_id = ?').get<Row>(linearId);
    return row ? { ...toSummary(row), approvedBrief: row.approved_brief } : undefined;
  }

  /** Every ticket, in the order they run, without any brief. */
  list(): SpareTimeTicketSummary[] {
    return this.db.prepare(`SELECT ${SUMMARY_COLUMNS} FROM spare_time_tickets`).all<Omit<Row, 'approved_brief'>>()
      .map(toSummary).sort(compareSpareTimeTickets);
  }

  /** Jobs that are going, for the pass that settles them. */
  runningRows(): SpareTimeTicketSummary[] {
    return this.db.prepare(`SELECT ${SUMMARY_COLUMNS} FROM spare_time_tickets WHERE state = 'running'`)
      .all<Omit<Row, 'approved_brief'>>().map(toSummary).sort(compareSpareTimeTickets);
  }

  /** Every automation a row still names, so one that no row names can be told apart and removed. */
  automationIdsInUse(): string[] {
    return this.db.prepare('SELECT automation_id FROM spare_time_tickets WHERE automation_id IS NOT NULL')
      .all<{ automation_id: string }>().map(row => row.automation_id);
  }

  /**
   * The first confirmed ticket in running order that `canRun` accepts (all of them when it is left out), with its brief.
   * The caller's check is how a provider is kept from a ticket its team does not let it see.
   */
  nextConfirmed(canRun?: (ticket: SpareTimeTicketSummary) => boolean): SpareTimeTicket | undefined {
    const confirmed = this.db.prepare("SELECT * FROM spare_time_tickets WHERE state = 'confirmed'").all<Row>()
      .map(row => ({ ...toSummary(row), approvedBrief: row.approved_brief }))
      .sort(compareSpareTimeTickets);
    return canRun ? confirmed.find(ticket => canRun(ticket)) : confirmed[0];
  }

  /**
   * James confirmed the ticket: a new row, or the existing one put back to `confirmed` with the attempts back to zero and
   * the last run forgotten. Returns false, and changes nothing, while the ticket is running and once it is done: a
   * finished ticket keeps its result, and a confirmation shown before the run must not run it again.
   */
  confirm(ticket: ConfirmedSpareTimeTicket): boolean {
    return this.db.prepare(`
      INSERT INTO spare_time_tickets
        (linear_id, identifier, address, team_id, project_id, priority, state, approved_title, approved_brief, approved_hash,
         approved_at, attempts, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, 'confirmed', ?, ?, ?, ?, 0, ?)
      ON CONFLICT(linear_id) DO UPDATE SET
        identifier = excluded.identifier, address = excluded.address, team_id = excluded.team_id,
        project_id = excluded.project_id, priority = excluded.priority, state = 'confirmed',
        approved_title = excluded.approved_title, approved_brief = excluded.approved_brief,
        approved_hash = excluded.approved_hash, approved_at = excluded.approved_at, attempts = 0,
        last_stop_reason = NULL, automation_id = NULL, run_id = NULL, instance_id = NULL, provider = NULL,
        account_profile_id = NULL, started_at = NULL, finished_at = NULL, result_text = NULL,
        updated_at = excluded.updated_at
      WHERE spare_time_tickets.state NOT IN ('running', 'done')`).run(
      ticket.linearId, ticket.identifier, ticket.address, ticket.teamId, ticket.projectId, ticket.priority,
      ticket.title, ticket.brief, ticket.hash, ticket.at, ticket.at).changes > 0;
  }

  /**
   * James took his confirmation back: the row is deleted, so the ticket is a plain list item again and its brief is gone.
   * A `running` ticket is left to finish and a `done` one keeps its result; false for both, and when there is no row.
   */
  unconfirm(linearId: string): boolean {
    return this.db.prepare("DELETE FROM spare_time_tickets WHERE linear_id = ? AND state IN ('confirmed', 'changed', 'stopped', 'removed')")
      .run(linearId).changes > 0;
  }

  /** A job was created for the ticket. Only a `confirmed` ticket starts; false when it is in any other state. */
  markRunning(linearId: string, route: SpareTimeTicketRoute): boolean {
    return this.db.prepare(`
      UPDATE spare_time_tickets SET state = 'running', automation_id = ?, provider = ?, account_profile_id = ?,
        started_at = ?, finished_at = NULL, run_id = NULL, instance_id = NULL, updated_at = ?
      WHERE linear_id = ? AND state = 'confirmed'`).run(
      route.automationId, route.provider, route.accountProfileId, route.startedAt, route.startedAt, linearId).changes > 0;
  }

  /** The run and the session the job got, each saved when it is known. A value left out keeps what is stored. */
  recordRun(linearId: string, ids: { runId?: string; instanceId?: string }, at: number): boolean {
    return this.db.prepare(`
      UPDATE spare_time_tickets SET run_id = COALESCE(?, run_id), instance_id = COALESCE(?, instance_id), updated_at = ?
      WHERE linear_id = ? AND state = 'running'`).run(ids.runId ?? null, ids.instanceId ?? null, at, linearId).changes > 0;
  }

  /** The job did not start (it was queued): the ticket goes back to `confirmed`, no attempt counted. */
  putBack(linearId: string, at: number): boolean {
    return this.db.prepare(`
      UPDATE spare_time_tickets SET state = 'confirmed', automation_id = NULL, run_id = NULL, instance_id = NULL,
        provider = NULL, account_profile_id = NULL, started_at = NULL, finished_at = NULL, updated_at = ?
      WHERE linear_id = ? AND state = 'running'`).run(at, linearId).changes > 0;
  }

  /** The job finished with an answer. The ticket is `done`, the brief is cleared in the same write, the result stays. */
  recordResult(linearId: string, result: string, at: number): boolean {
    return this.db.prepare(`
      UPDATE spare_time_tickets SET state = 'done', approved_brief = NULL, result_text = ?, automation_id = NULL,
        finished_at = ?, updated_at = ?
      WHERE linear_id = ? AND state = 'running'`).run(capResult(result), at, at, linearId).changes > 0;
  }

  /**
   * The job ended without an answer. One attempt is counted; the ticket goes back to `confirmed`, or to `stopped` once
   * the third is used. Undefined when the ticket was not running.
   */
  recordStoppedAttempt(linearId: string, reason: string, at: number): SpareTimeStoppedAttempt | undefined {
    return this.db.transaction((): SpareTimeStoppedAttempt | undefined => {
      const row = this.db.prepare("SELECT attempts FROM spare_time_tickets WHERE linear_id = ? AND state = 'running'")
        .get<{ attempts: number }>(linearId);
      if (!row) return undefined;
      const attempts = row.attempts + 1;
      const state = attempts >= SPARE_TICKET_MAX_ATTEMPTS ? 'stopped' : 'confirmed';
      this.db.prepare(`UPDATE spare_time_tickets SET state = ?, attempts = ?, last_stop_reason = ?, automation_id = NULL,
        finished_at = ?, updated_at = ? WHERE linear_id = ?`).run(state, attempts, reason, at, at, linearId);
      return { state, attempts };
    })();
  }

  /** The ticket differs from what James confirmed, so it waits for him. Only a `confirmed` ticket is held. */
  markChanged(linearId: string, at: number): boolean {
    return this.db.prepare("UPDATE spare_time_tickets SET state = 'changed', updated_at = ? WHERE linear_id = ? AND state = 'confirmed'")
      .run(at, linearId).changes > 0;
  }

  /**
   * The label is gone, the ticket was started elsewhere, or it was deleted. The brief is cleared in the same write. A
   * `running` ticket is left to finish, and a `done` one keeps its result; false for both.
   */
  markRemoved(linearId: string, at: number): boolean {
    return this.db.prepare(`UPDATE spare_time_tickets SET state = 'removed', approved_brief = NULL, updated_at = ?
      WHERE linear_id = ? AND state IN ('confirmed', 'changed', 'stopped')`).run(at, linearId).changes > 0;
  }
}
