import { randomUUID } from 'node:crypto';
import type { SqliteDriver } from '../db/sqlite-driver';
import type { MailDeliveryOutcome } from '../../shared/types/mail-watch.types';
import { DELIVERY_DUE, DELIVERY_ITEM, MAX_BATCH_ITEMS, type MailDeliveryItem } from './mail-delivery-store';
import { MailRefusal } from './mail-refusal';
import { ADD_MAIL_COUNT, withdrawFromEndedRules, type MailCount, type MailSourceRow } from './mail-watch-rows';

/** Cases one job may have on the go. Later ones wait here, not as a long line of scheduled runs. */
const MAX_ACTIVE_CASES = 3;
/** More new cases than this in an hour is a flood, not a busy day. The rest wait and James is told. */
export const MAX_STARTS_PER_HOUR = 12;
const HOUR_MS = 60 * 60_000;
const MAX_ATTEMPTS = 2;
/** Reviews that finish without dealing with an email before a person is asked. Otherwise the oldest would fill every later review. */
const MAX_REVIEWS = 3;

/** How one try at a job went, read from the job's own run records. */
export type MailRunState =
  | { kind: 'none' } | { kind: 'active' } | { kind: 'succeeded'; runId: string }
  /** It ran and will not be tried again. */
  | { kind: 'ended' }
  /** The run was recorded as skipped, so nothing began. */
  | { kind: 'not-started' };

export interface MailJobBatch {
  batchId: string;
  jobId: string;
  watchId: string;
  watchVersion: number;
  /** The folder the rule is on. */
  scopeRef: string;
}

export interface MailFolderReading { sourceId: string; coveredThrough: number | null; complete: boolean }

/** Matches that start or feed a job. A job's report only counts once the run that made it has succeeded. */
export class MailJobStore {
  constructor(private readonly db: SqliteDriver, private readonly newId: () => string = randomUUID) {}

  // ---- Jobs that an email starts ----

  /** Jobs with a new case to start. `flooded` jobs have reached the hourly limit and wait. */
  dueJobs(now: number): { jobId: string; oldest: number; flooded: boolean }[] {
    return this.db.prepare(`SELECT w.job_id, MIN(d.created_at) AS oldest FROM mail_deliveries d JOIN mail_watches w ON w.id = d.watch_id JOIN mail_sources s ON s.id = w.source_id
      WHERE ${DELIVERY_DUE} AND w.route = 'project' AND NOT EXISTS (SELECT 1 FROM mail_cases c WHERE c.job_id = w.job_id AND c.case_fp = d.case_fp AND c.active_batch_id IS NOT NULL)
      GROUP BY w.job_id`).all<{ job_id: string; oldest: number }>(now)
      .map((row) => ({ jobId: row.job_id, oldest: row.oldest, flooded: this.startsSince(row.job_id, now - HOUR_MS) >= MAX_STARTS_PER_HOUR }));
  }

  /** Rules with an email due now. */
  dueRules(now: number): string[] {
    return this.db.prepare(`SELECT DISTINCT d.watch_id AS id FROM mail_deliveries d JOIN mail_watches w ON w.id = d.watch_id JOIN mail_sources s ON s.id = w.source_id
      WHERE ${DELIVERY_DUE} AND w.route = 'project'`).all<{ id: string }>(now).map((row) => row.id);
  }

  /** The rule's hours are over, so what is due waits until they start again. */
  holdUntil(watchId: string, opensAt: number, now: number): void {
    this.db.prepare(`UPDATE mail_deliveries SET due_at = ?, updated_at = ? WHERE watch_id = ? AND state = 'pending' AND due_at <= ?`).run(opensAt, now, watchId, now);
  }

  /** Rules that started a job until their last day passed. One with a run on the go comes later, so that the run can finish. */
  endedStarts(): { jobId: string; watchId: string }[] {
    return this.db.prepare(`SELECT w.job_id AS jobId, w.id AS watchId FROM mail_watches w JOIN mail_started_jobs j ON j.job_id = w.job_id
      WHERE w.route = 'project' AND w.state = 'expired'
      AND NOT EXISTS (SELECT 1 FROM mail_cases c WHERE c.job_id = w.job_id AND c.active_batch_id IS NOT NULL)`).all<{ jobId: string; watchId: string }>();
  }

  /** Everything due about the job's oldest free case, reserved in one step so two starts can't share it. */
  claimCase(jobId: string, allowed: (scopeRef: string) => boolean, now: number): MailJobBatch | null {
    return this.db.transaction((): MailJobBatch | null => {
      const active = this.db.prepare('SELECT COUNT(*) AS n FROM mail_cases WHERE job_id = ? AND active_batch_id IS NOT NULL').get<{ n: number }>(jobId)?.n ?? 0;
      if (active >= MAX_ACTIVE_CASES || this.startsSince(jobId, now - HOUR_MS) >= MAX_STARTS_PER_HOUR) return null;
      const rows = this.db.prepare(`${DELIVERY_ITEM} WHERE ${DELIVERY_DUE} AND w.route = 'project' AND w.job_id = ?
        AND NOT EXISTS (SELECT 1 FROM mail_cases c WHERE c.job_id = w.job_id AND c.case_fp = d.case_fp AND c.active_batch_id IS NOT NULL)
        ORDER BY d.created_at, d.id LIMIT 500`).all<MailDeliveryItem>(now, jobId).filter((row) => allowed(row.source_id));
      const first = rows[0];
      if (!first) return null;
      const batchId = this.newId();
      this.db.prepare(`INSERT INTO mail_cases (job_id, case_fp, watch_id, active_batch_id, updated_at) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(job_id, case_fp) DO UPDATE SET watch_id = excluded.watch_id, active_batch_id = excluded.active_batch_id, updated_at = excluded.updated_at`)
        .run(jobId, first.case_fp, first.watch_id, batchId, now);
      const claim = this.db.prepare(`UPDATE mail_deliveries SET state = 'claimed', batch_id = ?, dispatched_at = ?, attempt = attempt + 1, run_id = NULL, updated_at = ? WHERE id = ?`);
      for (const row of rows.filter((entry) => entry.case_fp === first.case_fp).slice(0, MAX_BATCH_ITEMS)) claim.run(batchId, now, now, row.id);
      return this.batch(batchId)!;
    })();
  }

  activeBatches(): MailJobBatch[] {
    return this.db.prepare(`SELECT c.active_batch_id AS batchId, c.job_id AS jobId, w.id AS watchId, w.version AS watchVersion, w.source_id AS scopeRef FROM mail_cases c
      JOIN mail_watches w ON w.id = c.watch_id WHERE c.active_batch_id IS NOT NULL`).all<MailJobBatch>();
  }

  batch(batchId: string): MailJobBatch | undefined {
    return this.activeBatches().find((entry) => entry.batchId === batchId);
  }

  /** Ties the batch to the run that is about to start, including a retry. False when its email is no longer to be worked on. */
  bindRun(batchId: string, runId: string, now: number): boolean {
    return this.db.prepare(`UPDATE mail_deliveries SET run_id = ?, updated_at = ? WHERE batch_id = ? AND state IN ('claimed', 'received')`).run(runId, now, batchId).changes > 0;
  }

  settleBatch(batchId: string, result: Exclude<MailRunState, { kind: 'none' | 'active' }>, retryAt: number, now: number): void {
    this.db.transaction(() => {
      const open = `WHERE batch_id = ? AND state IN ('claimed', 'received')`;
      const sendBack = `state = 'pending', batch_id = NULL, run_id = NULL, dispatched_at = NULL, updated_at = ?`;
      const giveUp = `state = 'review', reason = 'not-finished', updated_at = ?`;
      if (result.kind === 'succeeded') {
        this.db.prepare(`UPDATE mail_deliveries SET state = 'completed', message_enc = NULL, updated_at = ? ${open} AND outcome_run_id = ? AND outcome != 'deferred'`).run(now, batchId, result.runId);
        // Finishing without a word about an email is no proof that it was dealt with. One more run, then a person.
        this.db.prepare(`UPDATE mail_deliveries SET ${giveUp} ${open} AND (attempt >= ? OR (outcome_run_id = ? AND outcome = 'deferred'))`).run(now, batchId, MAX_ATTEMPTS, result.runId);
        this.db.prepare(`UPDATE mail_deliveries SET ${sendBack} ${open}`).run(now, batchId);
      } else if (result.kind === 'ended') {
        this.db.prepare(`UPDATE mail_deliveries SET ${giveUp} ${open}`).run(now, batchId);
      } else {
        this.db.prepare(`UPDATE mail_deliveries SET ${sendBack}, attempt = MAX(0, attempt - 1), due_at = MAX(due_at, ?) ${open}`).run(now, retryAt, batchId);
      }
      withdrawFromEndedRules(this.db, now);
      this.db.prepare('UPDATE mail_cases SET active_batch_id = NULL, updated_at = ? WHERE active_batch_id = ?').run(now, batchId);
    })();
  }

  /** The job no longer starts from an email. A person decides what happens to those that no run has. */
  setAsideWaiting(jobId: string, now: number): void {
    this.setAside(jobId, `'pending', 'held'`, now);
  }

  /** Rules past their last day that still hold emails for a scheduled review. `closed`: James paused the rule or its folder isn't on. */
  endedReviews(): { jobId: string; watchId: string; closed: boolean }[] {
    return this.db.prepare(`SELECT w.job_id AS jobId, w.id AS watchId, (w.paused = 1 OR s.mode != 'live') AS closed FROM mail_watches w JOIN mail_sources s ON s.id = w.source_id
      WHERE w.route = 'digest' AND w.state = 'expired' AND EXISTS (SELECT 1 FROM mail_deliveries d WHERE d.watch_id = w.id AND d.state IN ('pending', 'held'))`)
      .all<{ jobId: string; watchId: string; closed: number }>().map((row) => ({ ...row, closed: row.closed === 1 }));
  }

  /** No scheduled review can collect what this ended rule still holds. A person decides what happens to it. */
  setAsideEndedReview(watchId: string, now: number): void {
    this.db.prepare(`UPDATE mail_deliveries SET state = 'review', reason = 'rule-ended', updated_at = ? WHERE watch_id = ? AND state IN ('pending', 'held')`).run(now, watchId);
  }

  /** The job was deleted, and its runs with it. Nothing is left to finish with an email it was working on. */
  setAsideForDeletedJob(jobId: string, now: number): void {
    this.db.transaction(() => {
      this.setAside(jobId, `'pending', 'held', 'claimed', 'received'`, now);
      this.db.prepare('UPDATE mail_cases SET active_batch_id = NULL, updated_at = ? WHERE job_id = ?').run(now, jobId);
      this.db.prepare(`UPDATE mail_deliveries SET state = 'cancelled', message_enc = NULL, updated_at = ? WHERE state IN ('pending', 'held')
        AND watch_id IN (SELECT id FROM mail_watches WHERE job_id = ? AND route = 'digest')`).run(now, jobId);
    })();
  }

  private setAside(jobId: string, states: string, now: number): void {
    this.db.prepare(`UPDATE mail_deliveries SET state = 'review', reason = 'recipient-gone', updated_at = ? WHERE state IN (${states})
      AND watch_id IN (SELECT id FROM mail_watches WHERE job_id = ? AND route = 'project')`).run(now, jobId);
  }

  // ---- Scheduled reviews ----

  /**
   * The folders a scheduled job collects from, and whether it may be skipped when none of them has anything. A folder on
   * trial changes nothing about the job. A rule past its last day still counts while it holds emails.
   */
  reviewSources(jobId: string): { sources: MailSourceRow[]; skipWhenEmpty: boolean } {
    const watched = `FROM mail_watches w JOIN mail_sources s ON s.id = w.source_id WHERE w.job_id = ? AND w.route = 'digest' AND w.paused = 0 AND s.mode != 'trial'
      AND (w.state IN ('pending', 'watching') OR (w.state = 'expired' AND EXISTS (SELECT 1 FROM mail_deliveries d WHERE d.watch_id = w.id AND d.state IN ('pending', 'claimed', 'received'))))`;
    const sources = this.db.prepare(`SELECT DISTINCT s.* ${watched} ORDER BY s.created_at, s.id`).all<MailSourceRow>(jobId);
    const always = this.db.prepare(`SELECT 1 AS found ${watched} AND w.skip_when_empty = 0 LIMIT 1`).get(jobId) !== undefined;
    return { sources, skipWhenEmpty: sources.length > 0 && !always };
  }

  /** Reserves what the folders held at the cut-off for this one run, and returns how much it holds. Anything later joins the next review. */
  reserveReview(jobId: string, runId: string, cutoff: number, folders: MailFolderReading[], now: number): number {
    return this.db.transaction(() => {
      this.db.prepare('INSERT INTO mail_reviews (run_id, job_id, cutoff_at, coverage_json, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(run_id) DO NOTHING')
        .run(runId, jobId, cutoff, JSON.stringify(folders), now);
      this.db.prepare(`UPDATE mail_deliveries SET state = 'claimed', batch_id = ?, run_id = ?, dispatched_at = ?, attempt = attempt + 1, updated_at = ?
        WHERE id IN (SELECT d.id FROM mail_deliveries d JOIN mail_watches w ON w.id = d.watch_id JOIN mail_sources s ON s.id = w.source_id
          WHERE ${DELIVERY_DUE} AND w.route = 'digest' AND w.job_id = ? AND COALESCE(d.received_at, 0) <= ? ORDER BY d.received_at, d.id LIMIT 200)`)
        .run(runId, runId, now, now, now, jobId, cutoff);
      // A run that was paused before its session began asks twice and still holds what it reserved first.
      return this.db.prepare(`SELECT COUNT(*) AS n FROM mail_deliveries WHERE batch_id = ? AND state IN ('claimed', 'received')`).get<{ n: number }>(runId)?.n ?? 0;
    })();
  }

  reviewOfRun(runId: string): MailFolderReading[] | undefined {
    const row = this.db.prepare('SELECT coverage_json FROM mail_reviews WHERE run_id = ?').get<{ coverage_json: string }>(runId);
    return row && JSON.parse(row.coverage_json) as MailFolderReading[];
  }

  /** Emails from before this review's cut-off that did not fit in it. */
  leftForNextReview(runId: string, now: number): number {
    return this.db.prepare(`SELECT COUNT(*) AS n FROM mail_deliveries d JOIN mail_watches w ON w.id = d.watch_id JOIN mail_sources s ON s.id = w.source_id
      JOIN mail_reviews r ON r.job_id = w.job_id WHERE r.run_id = ? AND ${DELIVERY_DUE} AND w.route = 'digest' AND COALESCE(d.received_at, 0) <= r.cutoff_at`)
      .get<{ n: number }>(runId, now)?.n ?? 0;
  }

  openReviews(): string[] {
    return this.db.prepare('SELECT run_id FROM mail_reviews WHERE settled = 0').all<{ run_id: string }>().map((row) => row.run_id);
  }

  /** What the run reported on is done. Everything else goes into the next review, for a few reviews. A run that failed doesn't count as one. */
  settleReview(runId: string, succeeded: boolean, now: number): void {
    this.db.transaction(() => {
      if (succeeded) {
        this.db.prepare(`UPDATE mail_deliveries SET state = 'completed', message_enc = NULL, updated_at = ?
          WHERE batch_id = ? AND state IN ('claimed', 'received') AND outcome_run_id = ? AND outcome != 'deferred'`).run(now, runId, runId);
        this.db.prepare(`UPDATE mail_deliveries SET state = 'review', reason = 'not-finished', updated_at = ?
          WHERE batch_id = ? AND state IN ('claimed', 'received') AND attempt >= ?`).run(now, runId, MAX_REVIEWS);
      }
      this.db.prepare(`UPDATE mail_deliveries SET state = 'pending', batch_id = NULL, run_id = NULL, dispatched_at = NULL, attempt = MAX(0, attempt - ?), updated_at = ?
        WHERE batch_id = ? AND state IN ('claimed', 'received')`).run(succeeded ? 0 : 1, now, runId);
      withdrawFromEndedRules(this.db, now);
      this.db.prepare('UPDATE mail_reviews SET settled = 1 WHERE run_id = ?').run(runId);
    })();
  }

  countSkippedReview(): void { this.db.prepare(ADD_MAIL_COUNT).run('empty-reviews-skipped' satisfies MailCount); }

  // ---- What a running job may see and report ----

  /** This run's own emails, plus any that arrived about the same case since it began. Asking for them is proof they were handed over. */
  itemsOfRun(runId: string, now: number): MailDeliveryItem[] {
    return this.db.transaction(() => {
      const batch = this.db.prepare(`SELECT batch_id FROM mail_deliveries WHERE run_id = ? AND state IN ('claimed', 'received') LIMIT 1`).get<{ batch_id: string }>(runId);
      if (batch) {
        this.db.prepare(`UPDATE mail_deliveries SET state = 'claimed', batch_id = ?, run_id = ?, dispatched_at = ?, attempt = attempt + 1, updated_at = ?
          WHERE id IN (SELECT d.id FROM mail_deliveries d JOIN mail_watches w ON w.id = d.watch_id JOIN mail_sources s ON s.id = w.source_id
            JOIN mail_cases c ON c.job_id = w.job_id AND c.case_fp = d.case_fp WHERE ${DELIVERY_DUE} AND w.route = 'project' AND c.active_batch_id = ? LIMIT ${MAX_BATCH_ITEMS})`)
          .run(batch.batch_id, runId, now, now, now, batch.batch_id);
        this.db.prepare(`UPDATE mail_deliveries SET state = 'received', updated_at = ? WHERE run_id = ? AND state = 'claimed'`).run(now, runId);
      }
      return this.db.prepare(`${DELIVERY_ITEM} WHERE d.run_id = ? AND d.state = 'received' ORDER BY d.received_at, d.id`).all<MailDeliveryItem>(runId);
    })();
  }

  /** Noted now, and only counted when this run succeeds. */
  recordOutcomes(runId: string, items: { matchId: string; outcome: MailDeliveryOutcome }[], now: number): void {
    this.db.transaction(() => {
      const note = this.db.prepare(`UPDATE mail_deliveries SET outcome = ?, outcome_run_id = ?, updated_at = ? WHERE id = ? AND run_id = ? AND state = 'received'`);
      for (const { matchId, outcome } of items) {
        if (note.run(outcome, runId, now, matchId, runId).changes === 0) throw new MailRefusal('That match is not part of this run. Call mail_matches for the current list.');
      }
    })();
  }

  private startsSince(jobId: string, since: number): number {
    return this.db.prepare(`SELECT COUNT(DISTINCT d.batch_id) AS n FROM mail_deliveries d JOIN mail_watches w ON w.id = d.watch_id
      WHERE w.job_id = ? AND w.route = 'project' AND d.dispatched_at > ?`).get<{ n: number }>(jobId, since)?.n ?? 0;
  }
}
