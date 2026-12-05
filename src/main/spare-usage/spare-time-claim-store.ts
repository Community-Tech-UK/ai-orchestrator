/**
 * The spare-time claims (`spare_time_claims`, migration 061): which Linear tickets Harness took up for a spare-time run,
 * on which account, in which run, and how each ended. A claim does not schedule or police anything: the Plan Queue owns
 * the work, its checks and its landing. The claim is the record the Linear writes hang from.
 *
 * Each event method changes the claim and records that event's Linear writes in the outbox in one transaction. They can be
 * called inside a caller's transaction (the one that creates the run, for the claim): the driver's `transaction` becomes a
 * savepoint there. Every method is synchronous, and every state change names the state it moves a claim out of.
 *
 * `lastSetStatusId` is the status Harness last set the ticket to (or means to, once the write is sent). A later move is only
 * made while the ticket is still in it, so Harness never moves a ticket a person has moved since.
 *
 * Nothing here logs, and no ticket text is held: the reason is Harness's own wording.
 */
import { randomUUID } from 'node:crypto';
import type { SqliteDriver } from '../db/sqlite-driver';
import type { SpareTimeOutboxStore } from './spare-time-outbox-store';

export type SpareTimeClaimState = 'running' | 'landed' | 'handed-back';

export interface SpareTimeClaim {
  id: string;
  linearId: string;
  identifier: string;
  /** 1 for the first claim of a ticket, then one more for each time it is claimed again after a hand-back. */
  attempt: number;
  teamId: string;
  projectId: string | null;
  /** Linear's own number: 1 urgent to 4 low, 0 for none. */
  priority: number;
  provider: string;
  /** The same account id under two providers is two accounts, so these are always read together. */
  accountProfileId: string;
  runId: string;
  itemId: string;
  state: SpareTimeClaimState;
  reason: string | null;
  lastSetStatusId: string;
  claimedAt: number;
  finishedAt: number | null;
  updatedAt: number;
}

export interface NewSpareTimeClaim {
  linearId: string;
  identifier: string;
  teamId: string;
  projectId: string | null;
  priority: number;
  provider: string;
  accountProfileId: string;
  runId: string;
  itemId: string;
  at: number;
}

/** The comment's builders take the outbox row's id, which becomes the `Harness ref:` line. */
interface Comments {
  comment(ref: string): string;
  /** Posted instead of the move when the ticket is not where Harness last put it. */
  fallbackComment(ref: string): string;
}

/** Taking the ticket up: Ready to started. Only a ticket in the ready status is moved. */
export interface ClaimWrites extends Comments {
  readyStatusId: string;
  startedStatusId: string;
}

/** The run landed: started to landed. */
export interface LandedWrites extends Comments {
  landedStatusId: string;
}

/**
 * The run ended without landing. With a hand-back status the ticket is moved there (only while it is still where Harness
 * last put it). Without one, only a comment is made: a person moved the ticket out of started, which stopped the run, and
 * Harness does not move it.
 */
export type HandBackWrites = (Comments & { handBackStatusId: string }) | { comment(ref: string): string; handBackStatusId?: undefined };

interface Row {
  id: string;
  linear_id: string;
  identifier: string;
  attempt: number;
  team_id: string;
  project_id: string | null;
  priority: number;
  provider: string;
  account_profile_id: string;
  run_id: string;
  item_id: string;
  state: SpareTimeClaimState;
  reason: string | null;
  last_set_status_id: string;
  claimed_at: number;
  finished_at: number | null;
  updated_at: number;
}

function toClaim(row: Row): SpareTimeClaim {
  return {
    id: row.id, linearId: row.linear_id, identifier: row.identifier, attempt: row.attempt, teamId: row.team_id,
    projectId: row.project_id, priority: row.priority, provider: row.provider, accountProfileId: row.account_profile_id,
    runId: row.run_id, itemId: row.item_id, state: row.state, reason: row.reason, lastSetStatusId: row.last_set_status_id,
    claimedAt: row.claimed_at, finishedAt: row.finished_at, updatedAt: row.updated_at,
  };
}

export class SpareTimeClaimStore {
  constructor(
    private readonly db: SqliteDriver,
    private readonly outbox: SpareTimeOutboxStore,
  ) {}

  get(id: string): SpareTimeClaim | undefined {
    const row = this.db.prepare('SELECT * FROM spare_time_claims WHERE id = ?').get<Row>(id);
    return row ? toClaim(row) : undefined;
  }

  /** The claim for a run's item, whatever state it is in. */
  forItem(itemId: string): SpareTimeClaim | undefined {
    const row = this.db.prepare('SELECT * FROM spare_time_claims WHERE item_id = ? ORDER BY claimed_at DESC, attempt DESC LIMIT 1').get<Row>(itemId);
    return row ? toClaim(row) : undefined;
  }

  /** The ticket's newest claim. */
  latestForTicket(linearId: string): SpareTimeClaim | undefined {
    const row = this.db.prepare('SELECT * FROM spare_time_claims WHERE linear_id = ? ORDER BY attempt DESC LIMIT 1').get<Row>(linearId);
    return row ? toClaim(row) : undefined;
  }

  /** Claims whose run is going, oldest first. */
  running(): SpareTimeClaim[] {
    return this.db.prepare("SELECT * FROM spare_time_claims WHERE state = 'running' ORDER BY claimed_at, attempt").all<Row>().map(toClaim);
  }

  /** Every claim, newest first, for the page. */
  list(): SpareTimeClaim[] {
    return this.db.prepare('SELECT * FROM spare_time_claims ORDER BY claimed_at DESC, attempt DESC').all<Row>().map(toClaim);
  }

  /**
   * Harness takes the ticket up: a `running` claim, and the writes to move it from the ready status to the started status
   * and say so. Throws when the ticket already has a running claim (a second one is a bug), which rolls a caller's
   * transaction back with it.
   */
  claimTicket(input: NewSpareTimeClaim, writes: ClaimWrites): SpareTimeClaim {
    return this.db.transaction((): SpareTimeClaim => {
      const attempt = (this.db.prepare('SELECT COALESCE(MAX(attempt), 0) AS n FROM spare_time_claims WHERE linear_id = ?')
        .get<{ n: number }>(input.linearId)?.n ?? 0) + 1;
      const id = randomUUID();
      this.db.prepare(`
        INSERT INTO spare_time_claims
          (id, linear_id, identifier, attempt, team_id, project_id, priority, provider, account_profile_id, run_id, item_id,
           state, reason, last_set_status_id, claimed_at, finished_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'running', NULL, ?, ?, NULL, ?)`).run(
        id, input.linearId, input.identifier, attempt, input.teamId, input.projectId, input.priority, input.provider,
        input.accountProfileId, input.runId, input.itemId, writes.startedStatusId, input.at, input.at);
      this.outbox.enqueueEvent(
        { claimId: id, linearId: input.linearId, identifier: input.identifier, teamId: input.teamId },
        { move: { toStatusId: writes.startedStatusId, fromStatusIds: [writes.readyStatusId], fallbackComment: writes.fallbackComment },
          comment: writes.comment },
        input.at);
      return this.get(id)!;
    })();
  }

  /** The run landed: the claim is `landed`, and the ticket is to move from started to the landed status with a comment. */
  recordLanded(claimId: string, writes: LandedWrites, at: number): boolean {
    return this.db.transaction((): boolean => {
      const claim = this.get(claimId);
      if (claim?.state !== 'running') return false;
      this.db.prepare("UPDATE spare_time_claims SET state = 'landed', last_set_status_id = ?, finished_at = ?, updated_at = ? WHERE id = ? AND state = 'running'")
        .run(writes.landedStatusId, at, at, claimId);
      this.outbox.enqueueEvent(this.ticketOf(claim),
        { move: { toStatusId: writes.landedStatusId, fromStatusIds: [claim.lastSetStatusId], fallbackComment: writes.fallbackComment },
          comment: writes.comment },
        at);
      return true;
    })();
  }

  /** The run ended without landing: the claim is `handed-back` with the reason, and the ticket gets its writes. */
  recordHandedBack(claimId: string, reason: string, writes: HandBackWrites, at: number): boolean {
    return this.db.transaction((): boolean => {
      const claim = this.get(claimId);
      if (claim?.state !== 'running') return false;
      this.db.prepare("UPDATE spare_time_claims SET state = 'handed-back', reason = ?, last_set_status_id = ?, finished_at = ?, updated_at = ? WHERE id = ? AND state = 'running'")
        .run(reason, writes.handBackStatusId ?? claim.lastSetStatusId, at, at, claimId);
      this.outbox.enqueueEvent(this.ticketOf(claim),
        writes.handBackStatusId === undefined
          ? { comment: writes.comment }
          : { move: { toStatusId: writes.handBackStatusId, fromStatusIds: [claim.lastSetStatusId], fallbackComment: writes.fallbackComment },
              comment: writes.comment },
        at);
      return true;
    })();
  }

  private ticketOf(claim: SpareTimeClaim) {
    return { claimId: claim.id, linearId: claim.linearId, identifier: claim.identifier, teamId: claim.teamId };
  }
}
