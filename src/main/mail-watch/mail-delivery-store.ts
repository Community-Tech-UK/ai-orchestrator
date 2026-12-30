import { randomUUID } from 'node:crypto';
import type { SqliteDriver } from '../db/sqlite-driver';
import type { MailDeliveryOutcome, MailPurpose, MailWatchEnd } from '../../shared/types/mail-watch.types';
import { MailRefusal } from './mail-refusal';
import type { MailDeliveryRow, MailMessageHandle } from './mail-watch-rows';
import type { MailWatchVault } from './mail-watch-vault';

/** Long enough for a sleeping session to wake and take a message; an abandoned claim is looked into after this. */
export const LEASE_MS = 5 * 60_000;
export const MAX_BATCH_ITEMS = 50;
/** A closed session's match waits this long for it to be opened again before a person is asked. */
export const RECIPIENT_GONE_AFTER_MS = 24 * 60 * 60_000;

/** Set aside because nothing is left that it was for. */
const NOTHING_LEFT: ReadonlySet<string | null> = new Set<string | null>(['recipient-gone', 'rule-ended']);

/** One match or ended wait, joined to the rule it belongs to. */
export interface MailDeliveryItem extends MailDeliveryRow {
  source_id: string;
  owner_key: string;
  watch_purpose: MailPurpose;
  end_reason: MailWatchEnd | null;
  moved_on: number;
}

export interface ClaimedMailBatch {
  batchId: string;
  leaseId: string;
  items: MailDeliveryItem[];
}

export const DELIVERY_ITEM = `SELECT d.*, w.source_id, w.owner_key, w.purpose AS watch_purpose, w.end_reason, w.moved_on
  FROM mail_deliveries d JOIN mail_watches w ON w.id = d.watch_id JOIN mail_sources s ON s.id = w.source_id`;
/** Being switched off or paused holds real mail back. News that a wait has ended still goes out. */
export const DELIVERY_DUE = `d.state = 'pending' AND d.due_at <= ? AND w.paused = 0 AND (d.purpose = 'timeout' OR (s.mode = 'live' AND s.paused = 0))`;

/**
 * The rules and waits a person may give a set-aside message to: those it matched, and any other on the folder once one of
 * those has gone, because its replacement may be the right one. Empty when the message can only be dismissed.
 */
export function reviewChoices(db: SqliteDriver, matchId: string): string[] {
  const item = db.prepare(`${DELIVERY_ITEM} WHERE d.id = ?`).get<MailDeliveryItem>(matchId);
  // A home base keeps the email itself, so an uncertain hand-over here can still be repeated, to the same wait.
  if (!item || !(item.message_enc || (item.remote_id && item.state === 'uncertain'))) return [];
  const matched = item.candidates_json ? JSON.parse(item.candidates_json) as string[] : [item.watch_id];
  const going = db.prepare(`SELECT 1 AS found FROM mail_watches WHERE id = ? AND state NOT IN ('done', 'cancelled', 'expired')`);
  const left = NOTHING_LEFT.has(item.reason) ? [] : matched.filter((id) => going.get(id) !== undefined);
  if (!item.message_enc || left.length === matched.length) return left;
  const others = db.prepare(`SELECT id FROM mail_watches WHERE source_id = ? AND state IN ('pending', 'watching') ORDER BY created_at, id`).all<{ id: string }>(item.source_id);
  return [...new Set([...left, ...others.map((row) => row.id)])];
}

/** The durable side of handing matches over: who has claimed what, what was sent, and what came back. */
export class MailDeliveryStore {
  constructor(private readonly db: SqliteDriver, private readonly vault: MailWatchVault, private readonly newId: () => string = randomUUID) {}

  // ---- Waiting sessions ----

  /** Conversations with something to hand over now. `movedOn`: the person has written since, so it is shown, not sent. */
  dueSessions(now: number): { ownerKey: string; movedOn: boolean; oldest: number }[] {
    return this.db.prepare(`SELECT w.owner_key, w.moved_on, MIN(d.created_at) AS oldest FROM mail_deliveries d JOIN mail_watches w ON w.id = d.watch_id
      JOIN mail_sources s ON s.id = w.source_id WHERE ${DELIVERY_DUE} AND w.route = 'wait' AND w.owner_kind = 'session' GROUP BY w.owner_key, w.moved_on`)
      .all<{ owner_key: string; moved_on: number; oldest: number }>(now)
      .map((row) => ({ ownerKey: row.owner_key, movedOn: row.moved_on === 1, oldest: row.oldest }));
  }

  /** Everything due for one conversation becomes one message. */
  claimForSession(ownerKey: string, movedOn: boolean, allowed: (scopeRef: string) => boolean, now: number): ClaimedMailBatch | null {
    return this.db.transaction(() => {
      const rows = this.db.prepare(`${DELIVERY_ITEM} WHERE ${DELIVERY_DUE} AND w.route = 'wait' AND w.owner_kind = 'session' AND w.owner_key = ? AND w.moved_on = ?
        ORDER BY d.created_at, d.id LIMIT ${MAX_BATCH_ITEMS}`).all<MailDeliveryItem>(now, ownerKey, movedOn ? 1 : 0)
        .filter((row) => row.purpose === 'timeout' || allowed(row.source_id));
      return this.claim(rows, now);
    })();
  }

  /** Matches nobody has collected and whose conversation is no longer open go to a person. */
  setAsideForMissingSession(ownerKey: string, now: number): number {
    return this.db.transaction(() => {
      this.db.prepare(`UPDATE mail_deliveries SET state = 'completed', updated_at = ? WHERE state = 'pending' AND purpose = 'timeout'
        AND watch_id IN (SELECT id FROM mail_watches WHERE owner_key = ? AND route = 'wait')`).run(now, ownerKey);
      return this.db.prepare(`UPDATE mail_deliveries SET state = 'review', reason = 'recipient-gone', updated_at = ? WHERE state = 'pending'
        AND watch_id IN (SELECT id FROM mail_watches WHERE owner_key = ? AND route = 'wait')`).run(now, ownerKey).changes;
    })();
  }

  /** The person wrote in the conversation: whatever it hasn't been told yet is shown there without starting a turn. */
  setMovedOn(ownerKey: string, movedOn: boolean, now: number): void {
    this.db.prepare(`UPDATE mail_watches SET moved_on = ?, updated_at = ? WHERE owner_key = ? AND route = 'wait' AND moved_on != ?
      AND (state IN ('pending', 'watching', 'matched') OR EXISTS (SELECT 1 FROM mail_deliveries d WHERE d.watch_id = mail_watches.id AND d.state IN ('pending', 'claimed')))`)
      .run(movedOn ? 1 : 0, now, ownerKey, movedOn ? 1 : 0);
  }

  /**
   * True while a conversation has a wait that will wake it: the folder was read recently, or a match is on its way.
   * Without that, the ordinary check-ins carry on.
   */
  ownsWait(ownerKey: string, now: number, staleAfterMs: number): boolean {
    return this.db.prepare(`SELECT 1 AS found FROM mail_watches w JOIN mail_sources s ON s.id = w.source_id
      WHERE w.owner_key = ? AND w.route = 'wait' AND w.owner_kind = 'session' AND w.moved_on = 0 AND (
        (w.state = 'watching' AND s.mode = 'live' AND s.paused = 0 AND s.covered_through >= ?)
        OR EXISTS (SELECT 1 FROM mail_deliveries d WHERE d.watch_id = w.id AND (d.state = 'claimed'
          OR (d.state = 'pending' AND (d.purpose = 'timeout' OR (s.mode = 'live' AND s.paused = 0)))))) LIMIT 1`)
      .get(ownerKey, now - staleAfterMs) !== undefined;
  }

  // ---- One hand-over ----

  holds(batch: Pick<ClaimedMailBatch, 'batchId' | 'leaseId' | 'items'>): boolean {
    const row = this.db.prepare(`SELECT COUNT(*) AS n FROM mail_deliveries WHERE batch_id = ? AND lease_id = ? AND state = 'claimed'`)
      .get<{ n: number }>(batch.batchId, batch.leaseId);
    return row?.n === batch.items.length;
  }

  /** Written before anything is sent, so a crash in between is known about rather than guessed at. */
  markDispatched(batch: Pick<ClaimedMailBatch, 'batchId' | 'leaseId' | 'items'>, now: number): boolean {
    return this.db.transaction(() => {
      if (!this.holds(batch)) return false;
      this.db.prepare('UPDATE mail_deliveries SET dispatched_at = ?, attempt = attempt + 1, updated_at = ? WHERE batch_id = ? AND lease_id = ?')
        .run(now, now, batch.batchId, batch.leaseId);
      return true;
    })();
  }

  /** The recipient has it. An ended wait needs nothing more; a match stays readable until it is reported on. */
  confirmReceived(batchId: string, now: number): void {
    this.db.transaction(() => {
      this.db.prepare(`UPDATE mail_watches SET state = 'done', updated_at = ? WHERE state = 'matched' AND route = 'wait'
        AND id IN (SELECT watch_id FROM mail_deliveries WHERE batch_id = ?)`).run(now, batchId);
      this.db.prepare(`UPDATE mail_deliveries SET state = CASE WHEN purpose = 'timeout' THEN 'completed' ELSE 'received' END, reason = NULL,
        lease_id = NULL, lease_until = NULL, updated_at = ? WHERE batch_id = ? AND state IN ('claimed', 'uncertain')`).run(now, batchId);
    })();
  }

  /** Nothing was sent. The same matches are offered again. */
  releaseUnsent(batchId: string, now: number): void {
    this.db.prepare(`UPDATE mail_deliveries SET state = 'pending', batch_id = NULL, lease_id = NULL, lease_until = NULL, updated_at = ?
      WHERE batch_id = ? AND state = 'claimed' AND dispatched_at IS NULL`).run(now, batchId);
  }

  /** It may or may not have arrived. Never sent again without proof or a person's say-so. */
  markUncertain(batchId: string, now: number): void {
    this.db.prepare(`UPDATE mail_deliveries SET state = 'uncertain', reason = 'delivery-uncertain', lease_id = NULL, lease_until = NULL, updated_at = ?
      WHERE batch_id = ? AND state = 'claimed'`).run(now, batchId);
  }

  /** Hand-overs to a session that never finished: after a crash, or one that never answered. `everyLease` on the first look after a start. */
  abandoned(now: number, everyLease = false): { batchId: string; dispatched: boolean }[] {
    return this.db.prepare(`SELECT d.batch_id, MAX(d.dispatched_at) AS dispatched_at FROM mail_deliveries d JOIN mail_watches w ON w.id = d.watch_id
      WHERE d.state = 'claimed' AND w.route = 'wait' AND w.owner_kind = 'session' AND (? OR d.lease_until < ?) GROUP BY d.batch_id`)
      .all<{ batch_id: string; dispatched_at: number | null }>(everyLease ? 1 : 0, now)
      .map((row) => ({ batchId: row.batch_id, dispatched: row.dispatched_at !== null }));
  }

  uncertainForSession(ownerKey: string): string[] {
    return this.db.prepare(`SELECT DISTINCT d.batch_id FROM mail_deliveries d JOIN mail_watches w ON w.id = d.watch_id
      WHERE d.state = 'uncertain' AND w.route = 'wait' AND w.owner_key = ? AND d.batch_id IS NOT NULL`)
      .all<{ batch_id: string }>(ownerKey).map((row) => row.batch_id);
  }

  uncertainOwners(): string[] {
    return this.db.prepare(`SELECT DISTINCT w.owner_key FROM mail_deliveries d JOIN mail_watches w ON w.id = d.watch_id
      WHERE d.state = 'uncertain' AND w.route = 'wait' AND w.owner_kind = 'session'`).all<{ owner_key: string }>().map((row) => row.owner_key);
  }

  // ---- What a recipient may see and report ----

  item(matchId: string): MailDeliveryItem | undefined {
    return this.db.prepare(`${DELIVERY_ITEM} WHERE d.id = ?`).get<MailDeliveryItem>(matchId);
  }

  batchItems(batchId: string): MailDeliveryItem[] {
    return this.db.prepare(`${DELIVERY_ITEM} WHERE d.batch_id = ? ORDER BY d.received_at, d.id`).all<MailDeliveryItem>(batchId);
  }

  /** What one conversation has been handed and not yet reported on. */
  openForSession(ownerKey: string): MailDeliveryItem[] {
    return this.db.prepare(`${DELIVERY_ITEM} WHERE w.owner_key = ? AND w.route = 'wait' AND w.owner_kind = 'session' AND d.purpose != 'timeout'
      AND (d.state = 'received' OR (d.state IN ('claimed', 'uncertain') AND d.dispatched_at IS NOT NULL)) ORDER BY d.created_at LIMIT 200`).all<MailDeliveryItem>(ownerKey);
  }

  handle(item: Pick<MailDeliveryRow, 'message_enc'>): MailMessageHandle | null {
    return item.message_enc ? this.vault.open<MailMessageHandle>(item.message_enc) : null;
  }

  /** A session's own report settles the item at once. */
  settleForSession(ownerKey: string, items: { matchId: string; outcome: MailDeliveryOutcome }[], now: number): void {
    this.db.transaction(() => {
      for (const { matchId, outcome } of items) {
        const item = this.item(matchId);
        if (!item || item.owner_key !== ownerKey || !['received', 'claimed', 'uncertain', 'completed'].includes(item.state)) throw new MailRefusal('That match is not one of yours.');
        this.db.prepare(`UPDATE mail_deliveries SET outcome = ?, state = CASE WHEN ? = 'deferred' THEN 'received' ELSE 'completed' END, reason = NULL,
          message_enc = CASE WHEN ? = 'deferred' THEN message_enc ELSE NULL END, lease_id = NULL, updated_at = ? WHERE id = ?`).run(outcome, outcome, outcome, now, matchId);
      }
    })();
  }

  // ---- A person's decision ----

  /** `dismiss` ends it. `send` hands it to one of its `reviewChoices`, or repeats a send. */
  resolveReview(matchId: string, decision: { action: 'dismiss' } | { action: 'send'; watchId?: string }, now: number): void {
    this.db.transaction(() => {
      const item = this.item(matchId);
      if (!item || !['review', 'uncertain'].includes(item.state)) throw new MailRefusal('This message has already been dealt with.');
      // The wait it was found for has nothing left to be told.
      const endMatched = () => this.db.prepare(`UPDATE mail_watches SET state = 'cancelled', updated_at = ? WHERE id = ? AND state = 'matched'`).run(now, item.watch_id);
      if (decision.action === 'dismiss') {
        this.db.prepare(`UPDATE mail_deliveries SET state = 'completed', reason = 'dismissed', message_enc = NULL, updated_at = ? WHERE id = ?`).run(now, matchId);
        endMatched();
        this.clearCase(item.batch_id, now);
        return;
      }
      const choices = reviewChoices(this.db, matchId);
      if (choices.length === 0) throw new MailRefusal('Nothing on this folder can take this message. Dismiss it, or add a rule for it first.');
      const watchId = decision.watchId ?? (choices.length === 1 ? choices[0] : undefined);
      if (!watchId || !choices.includes(watchId)) throw new MailRefusal('Choose which rule should have this message.');
      const watch = this.db.prepare(`SELECT route, purpose, job_id FROM mail_watches WHERE id = ?`).get<{ route: string; purpose: string; job_id: string | null }>(watchId)!;
      if (watchId !== item.watch_id) endMatched();
      this.clearCase(item.batch_id, now);
      const purpose = item.purpose === 'timeout' ? item.purpose : watch.purpose;
      const alreadyThere = this.db.prepare('SELECT 1 AS found FROM mail_deliveries WHERE watch_id = ? AND message_fp = ? AND purpose = ? AND id != ?').get(watchId, item.message_fp, purpose, matchId);
      if (alreadyThere) {
        // That rule was given this email by itself, so there is nothing more to send.
        this.db.prepare(`UPDATE mail_deliveries SET state = 'completed', reason = 'given-already', message_enc = NULL, updated_at = ? WHERE id = ?`).run(now, matchId);
        return;
      }
      this.db.prepare(`UPDATE mail_deliveries SET watch_id = ?, purpose = ?, state = 'pending', reason = NULL,
        candidates_json = NULL, batch_id = NULL, run_id = NULL, dispatched_at = NULL, due_at = ?, updated_at = ? WHERE id = ?`).run(watchId, purpose, now, now, matchId);
      if (watch.route === 'wait') {
        this.db.prepare(`UPDATE mail_watches SET state = 'matched', end_reason = 'matched', rule_enc = NULL, updated_at = ? WHERE id = ? AND state IN ('pending', 'watching')`).run(now, watchId);
      } else if (watch.job_id && item.case_fp) {
        this.db.prepare(`INSERT INTO mail_cases (job_id, case_fp, watch_id, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(job_id, case_fp) DO UPDATE SET watch_id = excluded.watch_id, updated_at = excluded.updated_at`)
          .run(watch.job_id, item.case_fp, watchId, now);
      }
    })();
  }

  /**
   * When the next match becomes due. One that is due already and still here is held by something, such as a busy session or
   * the next daily review, and whatever handles it decides when to look again. A paired computer collects its own.
   */
  nextDue(now: number): number | null {
    return this.db.prepare(`SELECT MIN(d.due_at) AS at FROM mail_deliveries d JOIN mail_watches w ON w.id = d.watch_id
      WHERE d.state = 'pending' AND d.due_at > ? AND w.owner_kind != 'device'`).get<{ at: number | null }>(now)?.at ?? null;
  }

  private claim(rows: MailDeliveryItem[], now: number): ClaimedMailBatch | null {
    if (rows.length === 0) return null;
    const [batchId, leaseId] = [this.newId(), this.newId()];
    const update = this.db.prepare(`UPDATE mail_deliveries SET state = 'claimed', batch_id = ?, lease_id = ?, lease_until = ?, dispatched_at = NULL, updated_at = ? WHERE id = ?`);
    for (const row of rows) update.run(batchId, leaseId, now + LEASE_MS, now, row.id);
    return { batchId, leaseId, items: rows };
  }

  private clearCase(batchId: string | null, now: number): void {
    if (batchId) this.db.prepare('UPDATE mail_cases SET active_batch_id = NULL, updated_at = ? WHERE active_batch_id = ?').run(now, batchId);
  }
}
