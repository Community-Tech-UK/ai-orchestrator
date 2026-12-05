/**
 * The spare-time outbox (`spare_time_outbox`, migration 061): every Linear write Harness means to make, saved before it is
 * sent. Rows are written in the same transaction as the event they describe, so a crash cannot leave the event without its
 * write or the write without its event. `enqueueEvent` uses the driver's `transaction`, which is a savepoint when a caller's
 * transaction (such as the one that creates a run) is already open, so it can be called inside one or on its own.
 *
 * Rows of one ticket are sent in order (`seq`, counted per Linear id across attempts); tickets do not wait for each other.
 * A row is `pending` until the sender marks it `sending` just before the call and `sent` after it. A row left `sending`
 * means a call may have been made and its answer lost, which is why the sender checks Linear before it tries again.
 *
 * The comment text is Harness's own fixed wording (`spare-time-comments.ts`), never ticket text. This module never logs it.
 * Every method is synchronous, and every state change names the states it moves a row out of.
 */
import { randomUUID } from 'node:crypto';
import type { SqliteDriver } from '../db/sqlite-driver';
import { harnessRefLine } from './spare-time-comments';

export type SpareTimeOutboxOp = 'move' | 'comment';
export type SpareTimeOutboxState = 'pending' | 'sending' | 'sent' | 'dropped';

/**
 * How a row ended. `sent` rows: `moved`, `already-there` (the ticket was already in the target status, so nothing was
 * sent), `person-moved` (a person had moved the ticket, so the fallback comment was posted and no move made), `posted`,
 * `found` (the comment was already on the ticket, found by its `Harness ref:` line). `dropped` rows, nothing was sent:
 * `refused-team` (not one of James's own teams), `refused-target` (not a status Harness may move a ticket to), `ticket-gone`,
 * `move-not-made` (the comment belongs to a move that was not made, and its fallback comment said so), `gave-up` (the write
 * failed too many times in a row, so Harness stopped trying: the ticket in Linear may not say what Harness did).
 */
export type SpareTimeOutboxResult =
  | 'moved' | 'already-there' | 'person-moved' | 'posted' | 'found'
  | 'refused-team' | 'refused-target' | 'ticket-gone' | 'move-not-made' | 'gave-up';

export interface SpareTimeOutboxRow {
  /** Random, and the source of the `Harness ref:` line in this row's comment. */
  id: string;
  claimId: string;
  linearId: string;
  /** The ticket's short address, such as ORC-12: what the Linear write is sent to. */
  identifier: string;
  teamId: string;
  seq: number;
  op: SpareTimeOutboxOp;
  /** Moves only. */
  targetStatusId: string | null;
  /** Moves only: the ticket is moved only while it is in one of these statuses. */
  allowedStatusIds: string[];
  /** Comments only. */
  commentText: string | null;
  /** Moves only: posted instead when the ticket is in none of the allowed statuses. */
  fallbackComment: string | null;
  /** A comment that goes with a move: dropped when that move was not made. */
  afterMoveId: string | null;
  state: SpareTimeOutboxState;
  /** How many times the row was marked `sending`. Above zero means a call may already have been made. */
  attempts: number;
  /** How many tries failed, whether or not a call was made (a ticket whose status cannot be read never reaches `attempts`). */
  failures: number;
  nextTryAt: number;
  result: SpareTimeOutboxResult | null;
  createdAt: number;
  updatedAt: number;
}

/** The ticket a write is for, as the claim names it. */
export interface SpareTimeOutboxTicket {
  claimId: string;
  linearId: string;
  identifier: string;
  teamId: string;
}

/** One event's writes: an optional status move, then a comment. Both texts are built from the row id the store makes. */
export interface SpareTimeOutboxEvent {
  move?: {
    toStatusId: string;
    fromStatusIds: readonly string[];
    /** The comment posted instead of the move, when the ticket is not in one of `fromStatusIds`. */
    fallbackComment(ref: string): string;
  };
  /** The event's comment, posted after the move. */
  comment(ref: string): string;
}

interface Row {
  id: string;
  claim_id: string;
  linear_id: string;
  identifier: string;
  team_id: string;
  seq: number;
  op: SpareTimeOutboxOp;
  target_status_id: string | null;
  allowed_status_ids_json: string | null;
  comment_text: string | null;
  fallback_comment: string | null;
  after_move_id: string | null;
  state: SpareTimeOutboxState;
  attempts: number;
  failures: number;
  next_try_at: number;
  result: SpareTimeOutboxResult | null;
  created_at: number;
  updated_at: number;
}

function toRow(row: Row): SpareTimeOutboxRow {
  return {
    id: row.id, claimId: row.claim_id, linearId: row.linear_id, identifier: row.identifier, teamId: row.team_id, seq: row.seq,
    op: row.op, targetStatusId: row.target_status_id,
    allowedStatusIds: row.allowed_status_ids_json ? (JSON.parse(row.allowed_status_ids_json) as string[]) : [],
    commentText: row.comment_text, fallbackComment: row.fallback_comment, afterMoveId: row.after_move_id, state: row.state,
    attempts: row.attempts, failures: row.failures, nextTryAt: row.next_try_at, result: row.result, createdAt: row.created_at, updatedAt: row.updated_at,
  };
}

const OPEN = "state IN ('pending', 'sending')";

export class SpareTimeOutboxStore {
  constructor(private readonly db: SqliteDriver) {}

  /**
   * Records an event's writes, in order, after the ticket's earlier ones. Returns the new row ids. The comment's `ref` is
   * its row's id, so the id found in a comment on Linear names the row that wrote it.
   */
  enqueueEvent(ticket: SpareTimeOutboxTicket, event: SpareTimeOutboxEvent, at: number): { moveId: string | null; commentId: string } {
    return this.db.transaction((): { moveId: string | null; commentId: string } => {
      let seq = (this.db.prepare('SELECT COALESCE(MAX(seq), 0) AS n FROM spare_time_outbox WHERE linear_id = ?')
        .get<{ n: number }>(ticket.linearId)?.n ?? 0) + 1;
      const insert = this.db.prepare(`
        INSERT INTO spare_time_outbox
          (id, claim_id, linear_id, identifier, team_id, seq, op, target_status_id, allowed_status_ids_json, comment_text,
           fallback_comment, after_move_id, state, attempts, next_try_at, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?, ?)`);
      let moveId: string | null = null;
      if (event.move) {
        moveId = this.newId(ticket.linearId);
        insert.run(moveId, ticket.claimId, ticket.linearId, ticket.identifier, ticket.teamId, seq++, 'move', event.move.toStatusId,
          JSON.stringify([...event.move.fromStatusIds]), null, event.move.fallbackComment(moveId), null, at, at, at);
      }
      const commentId = this.newId(ticket.linearId);
      insert.run(commentId, ticket.claimId, ticket.linearId, ticket.identifier, ticket.teamId, seq, 'comment', null, null,
        event.comment(commentId), null, moveId, at, at, at);
      return { moveId, commentId };
    })();
  }

  get(id: string): SpareTimeOutboxRow | undefined {
    const row = this.db.prepare('SELECT * FROM spare_time_outbox WHERE id = ?').get<Row>(id);
    return row ? toRow(row) : undefined;
  }

  /** Every row of one ticket, in sending order. */
  listForTicket(linearId: string): SpareTimeOutboxRow[] {
    return this.db.prepare('SELECT * FROM spare_time_outbox WHERE linear_id = ? ORDER BY seq').all<Row>(linearId).map(toRow);
  }

  /** The row of this ticket that is sent next: its earliest one that is neither sent nor dropped. */
  nextRow(linearId: string): SpareTimeOutboxRow | undefined {
    const row = this.db.prepare(`SELECT * FROM spare_time_outbox WHERE linear_id = ? AND ${OPEN} ORDER BY seq LIMIT 1`).get<Row>(linearId);
    return row ? toRow(row) : undefined;
  }

  /**
   * One row per ticket that has writes waiting and whose next write is due: the ticket's earliest open row, when its retry
   * time has come. A ticket whose next write is waiting out a delay is left out, and so are all its later rows. Tickets
   * wait for nothing but their own rows.
   */
  dueHeads(now: number): SpareTimeOutboxRow[] {
    return this.db.prepare(`
      SELECT o.* FROM spare_time_outbox o
      WHERE o.${OPEN} AND o.next_try_at <= ?
        AND o.seq = (SELECT MIN(seq) FROM spare_time_outbox WHERE linear_id = o.linear_id AND ${OPEN})
      ORDER BY o.created_at, o.seq`).all<Row>(now).map(toRow);
  }

  /** The claims that have a write Harness gave up on, for the page. */
  gaveUpClaimIds(): Set<string> {
    return new Set(this.db.prepare("SELECT DISTINCT claim_id FROM spare_time_outbox WHERE state = 'dropped' AND result = 'gave-up'")
      .all<{ claim_id: string }>().map(({ claim_id }) => claim_id));
  }

  /** Rows still to send, for the page and for tests. */
  openCount(): number {
    return this.db.prepare(`SELECT COUNT(*) AS n FROM spare_time_outbox WHERE ${OPEN}`).get<{ n: number }>()?.n ?? 0;
  }

  /** Saved before a call is made. Counts the attempt. False when the row is already sent or dropped. */
  markSending(id: string, at: number): boolean {
    return this.db.prepare(`UPDATE spare_time_outbox SET state = 'sending', attempts = attempts + 1, updated_at = ? WHERE id = ? AND ${OPEN}`)
      .run(at, id).changes > 0;
  }

  markSent(id: string, result: SpareTimeOutboxResult, at: number): boolean {
    return this.db.prepare(`UPDATE spare_time_outbox SET state = 'sent', result = ?, updated_at = ? WHERE id = ? AND ${OPEN}`)
      .run(result, at, id).changes > 0;
  }

  markDropped(id: string, result: SpareTimeOutboxResult, at: number): boolean {
    return this.db.prepare(`UPDATE spare_time_outbox SET state = 'dropped', result = ?, updated_at = ? WHERE id = ? AND ${OPEN}`)
      .run(result, at, id).changes > 0;
  }

  /** Linear could not be reached, or a write failed: the row goes back to `pending` for `nextTryAt`, and the failure is counted. */
  markBackoff(id: string, nextTryAt: number, at: number): boolean {
    return this.db.prepare(`UPDATE spare_time_outbox SET state = 'pending', failures = failures + 1, next_try_at = ?, updated_at = ? WHERE id = ? AND ${OPEN}`)
      .run(nextTryAt, at, id).changes > 0;
  }

  /** A fresh random id whose `Harness ref:` line no other write for the ticket carries. */
  private newId(linearId: string): string {
    const used = new Set(this.db.prepare('SELECT id FROM spare_time_outbox WHERE linear_id = ?').all<{ id: string }>(linearId)
      .map(({ id }) => harnessRefLine(id)));
    for (;;) {
      const id = randomUUID();
      if (!used.has(harnessRefLine(id))) return id;
    }
  }
}
