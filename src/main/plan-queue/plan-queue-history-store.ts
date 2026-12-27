/**
 * Plan Queue history persistence (insert and read only).
 *
 * Four tables from migration 031: one row per item state change and one row
 * per verification round (history proper), one pin per job recording the
 * criteria it started from (Step 5), and one remembered triage decision per
 * document content (Step 6). Nothing here updates or deletes history: it is
 * the evidence for repeated findings, park causes and restart loops, so it
 * outlives the item row's own mutable fields. `detail_head` keeps a bounded
 * copy of the detail a change carried, with absolute paths stripped. Pins keep
 * the first snapshot; a newer triage decision or answer may update its memory key.
 */

import { randomUUID } from 'node:crypto';
import { documentReviewSchema, type DocumentReview } from './plan-queue-document-review';
import type { PlanQueueFinding, PlanQueueItemState, PlanQueueQuestion, PlanQueueRunDto } from '@contracts/schemas/plan-queue';
import type { SqliteDriver } from '../db/sqlite-driver';
import { planQueueFindingId } from './plan-queue-progress';
import type { PlanQueueItemPin } from './plan-queue-plan-pins';
import type { PlanQueueItem } from './plan-queue.types';
import { STOP_NOTED } from './plan-queue-state';
import { NOT_TIMING_SQL, TIMING_REASONS, USAGE_WAIT_BEGAN } from './plan-queue-timings';
import { roundsKey } from './plan-queue-sections';
import { VERDICT_RECEIPT_REASON } from './plan-queue-verdict-receipts';

/** The event saved when a worker found nothing to change, so its job lands without a review. */
export const NO_CHANGE_LANDED = 'no-change-landed';
/** The event saved when a parked item is landed without a PASS: who authorised it and which message, never the message text. */
export const LAND_ANYWAY_AUTHORISED = 'land-anyway-authorised';

export interface PlanQueueItemEvent {
  id: string;
  itemId: string;
  runId: string;
  at: number;
  fromState: PlanQueueItemState | null;
  toState: PlanQueueItemState;
  reason: string | null;
  detailHead: string | null;
  round: number;
  tokens: number;
}

/** One verification round, with the progress fingerprint it judged. */
export interface PlanQueueVerdictRecord {
  id: string;
  itemId: string;
  runId: string;
  round: number;
  at: number;
  verdict: 'PASS' | 'FAIL';
  findings: (PlanQueueFinding & { id: string })[];
  gatesRun: { command: string; exitCode: number }[];
  notChecked: string[];
  worktreeHead: string | null;
  documentSha256: string | null;
  /** Missing on persisted legacy reviews: these require a new check before closure. */
  documentReview?: DocumentReview;
}

/** Stored times behind an item's current step (see `PlanQueueHistoryStore.stageMarks`). */
export interface PlanQueueStageMarks {
  /** When the item last moved into its current state. */
  enteredAt: number | null;
  /** The latest time Harness started running this item's checklist. */
  checksAt: number | null;
  /** The latest time this item's landing turn began. */
  landingAt: number | null;
}

export type PlanQueueEventInput = Omit<PlanQueueItemEvent, 'id' | 'at'> & { at?: number };
export type PlanQueueVerdictInput = Omit<PlanQueueVerdictRecord, 'id' | 'at' | 'findings'> & {
  at?: number;
  findings: readonly PlanQueueFinding[];
};

/** One answered question, keyed by its question text within the document key. */
export interface PlanQueueTriageAnswer {
  question: string;
  optionId: string;
  optionLabel: string;
}

/**
 * A remembered triage decision (Step 6), keyed by SHA-256 of the document
 * content plus its linked spec. Cancelled-run leftovers are never remembered:
 * "not reached" is not a skip decision.
 */
export interface PlanQueueTriageDecision {
  documentSha256: string;
  disposition: 'ready' | 'needs-answer' | 'skip';
  reason: string | null;
  question: PlanQueueQuestion | null;
  /** James's answers, keyed by question text so a different question is asked. */
  answers: PlanQueueTriageAnswer[];
  source: 'triage' | 'james';
  decidedAt: number;
}

const DETAIL_HEAD_LIMIT = 500;

/**
 * The same two conditions as `lastParkedAt`. `from_state IS NOT to_state` is written exactly so: it is what lets the read
 * use the index over state changes only (`since-last-looked-migration.ts`).
 */
const MOVED_SINCE_SQL = `to_state = ? AND at > ? AND from_state IS NOT to_state AND ${NOT_TIMING_SQL}`;

export type DirectChangeFingerprintKind = 'found' | 'approved';

/** One stretch of waiting for usage at starts (`usageStretches`). */
export interface PlanQueueUsageStretch { startedAt: number; endedAt: number | null; source: string | null }
export const DIRECT_CHANGE_EVENTS: Record<DirectChangeFingerprintKind, string> = {
  found: 'direct-change-found',
  approved: 'direct-change-approved',
};
/** 20 fingerprints of 16 hex characters fit an event's 500-character detail. */
const FINGERPRINTS_PER_EVENT = 20;

/**
 * One execution may cover jobs in several runs; each participating run counts it once. The read starts from the
 * indexed check executions (migration 058), and CROSS JOIN holds that order: starting from a run's jobs instead
 * rescans every queue event once per job, which took seconds on a long history and ran on every queue change.
 */
const checkSummariesSql = (where: string) => `
  SELECT items.run_id, COUNT(DISTINCT events.id) AS runs, COUNT(DISTINCT items.id) AS jobs
  FROM plan_queue_item_events events
  CROSS JOIN json_each(CASE WHEN events.reason = 'checklist-run' THEN events.detail_head ELSE '{}' END,
    '$.memberItemIds') members
  CROSS JOIN plan_queue_items items ON items.id = members.value
  WHERE events.reason = 'checklist-run'${where}
  GROUP BY items.run_id`;
export const PLAN_QUEUE_CHECK_SUMMARIES_SQL = checkSummariesSql('');
export const PLAN_QUEUE_RUN_CHECK_SUMMARY_SQL = `SELECT runs, jobs FROM (${checkSummariesSql(' AND items.run_id = ?')})`;

export class PlanQueueHistoryStore {
  constructor(
    private readonly db: SqliteDriver,
    private readonly now: () => number = Date.now,
  ) {}

  recordEvent(event: PlanQueueEventInput): void {
    this.db.prepare(`
      INSERT INTO plan_queue_item_events (id, item_id, run_id, at, from_state, to_state, reason, detail_head, round, tokens)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      randomUUID(), event.itemId, event.runId, event.at ?? this.now(),
      event.fromState, event.toState, event.reason, detailHead(event.detailHead), event.round, event.tokens,
    );
  }

  /**
   * A person stopped this set-aside job without moving it, or with a note its move may not carry whole. Like a move, the
   * next one replaces it, so a resume takes it back.
   */
  noteStop(item: Pick<PlanQueueItem, 'id' | 'runId' | 'round'>, detail: string): void {
    this.recordEvent({ itemId: item.id, runId: item.runId, fromState: 'parked', toState: 'parked', reason: STOP_NOTED, detailHead: detail, round: item.round, tokens: 0 });
  }

  /** Unlike a timeline page, a dispatch restriction cannot age out of the read window. */
  requiresLocalLink(itemId: string): boolean {
    return this.db.prepare(`SELECT 1 FROM plan_queue_item_events
      WHERE item_id = ? AND reason = 'requires-local-link' LIMIT 1`).get(itemId) !== undefined;
  }

  recordChecklistRun(item: PlanQueueItem, memberItemIds: readonly string[], groupId?: string): void {
    const detail = JSON.stringify({ ...(groupId ? { groupId } : {}), memberItemIds });
    if (detail.length > DETAIL_HEAD_LIMIT) throw new Error('Checklist history exceeds its detail limit');
    this.recordEvent({ itemId: item.id, runId: item.runId, fromState: item.state, toState: item.state,
      reason: 'checklist-run', detailHead: detail, round: item.round, tokens: 0 });
  }

  checksSummary(runId: string): PlanQueueRunDto['checks'] {
    return this.db.prepare(PLAN_QUEUE_RUN_CHECK_SUMMARY_SQL).get<NonNullable<PlanQueueRunDto['checks']>>(runId);
  }

  /**
   * For each item: when it entered its current state, and its latest check run and landing turn. One read for every
   * item a list shows; the session list uses these to say how long a step with no session has taken.
   */
  stageMarks(itemIds: readonly string[]): Map<string, PlanQueueStageMarks> {
    const rows = this.db.prepare(`SELECT items.id,
        (SELECT MAX(at) FROM plan_queue_item_events e WHERE e.item_id = items.id AND e.to_state = items.state
          AND (e.from_state IS NULL OR e.from_state <> e.to_state)) AS entered_at,
        (SELECT MAX(at) FROM plan_queue_item_events e WHERE e.item_id = items.id AND e.reason = 'checklist-run') AS checks_at,
        (SELECT MAX(at) FROM plan_queue_item_events e WHERE e.item_id = items.id AND e.reason = ?) AS landing_at
      FROM plan_queue_items items WHERE items.id IN (SELECT value FROM json_each(?))`)
      .all<{ id: string; entered_at: number | null; checks_at: number | null; landing_at: number | null }>(
        TIMING_REASONS.landingStart, JSON.stringify(itemIds));
    return new Map(rows.map(row => [row.id, { enteredAt: row.entered_at, checksAt: row.checks_at, landingAt: row.landing_at }]));
  }

  /**
   * When this job last became ready for checks. A check that was paused, cut off by a restart or could not run puts the
   * job back to waiting without a new turn of work, so it doesn't count as becoming ready again.
   */
  readyForChecksAt(itemId: string): number | null {
    return this.db.prepare(`SELECT at FROM plan_queue_item_events
      WHERE item_id = ? AND to_state = 'awaiting-slot' AND COALESCE(from_state, '') NOT IN ('awaiting-slot', 'verifying')
      ORDER BY at DESC, rowid DESC LIMIT 1`).get<{ at: number }>(itemId)?.at ?? null;
  }

  hasFailedCheckGroup(itemId: string, head: string): boolean {
    return this.db.prepare(`SELECT 1 FROM plan_queue_item_events
      WHERE item_id = ? AND reason = 'check-group-failed' AND detail_head = ? LIMIT 1`)
      .get(itemId, JSON.stringify({ head })) !== undefined;
  }

  /** Use the complete event history, including a member that left and later returned. */
  checkGroupRoundIntact(groupId: string, memberItemIds: readonly string[]): boolean {
    if (memberItemIds.length < 2 || memberItemIds.length > 8) return false;
    const started = this.db.prepare(`SELECT rowid AS sequence FROM plan_queue_item_events
      WHERE reason = 'checklist-run' AND json_valid(detail_head)
        AND json_extract(detail_head, '$.groupId') = ? ORDER BY rowid DESC LIMIT 1`)
      .get<{ sequence: number }>(groupId);
    if (!started) return false;
    return this.db.prepare(`SELECT 1 FROM plan_queue_item_events WHERE rowid > ?
      AND item_id IN (${memberItemIds.map(() => '?').join(',')})
      AND to_state IN ('fixing', 'parked', 'skipped') AND ${NOT_TIMING_SQL} LIMIT 1`).get(started.sequence, ...memberItemIds) === undefined;
  }

  recordVerdict(record: PlanQueueVerdictInput): void {
    const findings = record.findings.map((finding) => ({ ...finding, id: planQueueFindingId(finding) }));
    this.db.prepare(`
      INSERT INTO plan_queue_verdicts (id, item_id, run_id, round, at, verdict, findings_json, gates_json, not_checked_json, worktree_head, document_sha256)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      randomUUID(), record.itemId, record.runId, record.round, record.at ?? this.now(), record.verdict,
      JSON.stringify(findings), JSON.stringify(record.gatesRun), JSON.stringify(record.notChecked),
      record.worktreeHead, record.documentReview ? JSON.stringify(documentReviewSchema.parse(record.documentReview)) : record.documentSha256,
    );
  }

  /**
   * Rounds checked per document across every attempt and Resume, or per step for a plan that runs one job per step
   * (key them with `roundsKey`). A timed-out check judged nothing and leaves no verdict.
   */
  totalRoundsByDocument(): Map<string, number> {
    return new Map(this.db.prepare(`SELECT item.document_path AS path, item.section AS section, COUNT(*) AS rounds FROM plan_queue_verdicts verdict
      JOIN plan_queue_items item ON item.id = verdict.item_id GROUP BY item.document_path, item.section`)
      .all<{ path: string; section: number | null; rounds: number }>().map(row => [roundsKey(row.path, row.section), row.rounds]));
  }

  /**
   * Every round of this item, oldest first, in the order they were saved. Never by the round counter: a Resume resets
   * `round` to 0 while earlier verdicts stay. Never by `at` either: the wall clock can step back (time sync, sleep),
   * which would make an older FAIL look newer than the PASS after it and refuse the landing.
   */
  listVerdicts(itemId: string): PlanQueueVerdictRecord[] {
    return this.db
      .prepare('SELECT * FROM plan_queue_verdicts WHERE item_id = ? ORDER BY rowid ASC')
      .all<VerdictRow>(itemId)
      .map(rowToVerdict);
  }

  /**
   * The last review, when its document record can be accepted for closing: a PASS, or a FAIL that the item's latest
   * `landed-on-setup-findings` event names by id (a plan job whose checks passed and only setup was left). A later review
   * of either kind makes that event stale, and a FAIL with no such event is refused.
   */
  private acceptedReview(itemId: string): PlanQueueVerdictRecord | null {
    const verdict = this.listVerdicts(itemId).at(-1);
    if (!verdict?.documentSha256) return null;
    if (verdict.verdict === 'PASS') return verdict;
    const row = this.db.prepare(`SELECT detail_head FROM plan_queue_item_events
      WHERE item_id = ? AND reason = 'landed-on-setup-findings' ORDER BY rowid DESC LIMIT 1`).get<{ detail_head: string }>(itemId);
    return row && (JSON.parse(row.detail_head) as { verdictId?: string }).verdictId === verdict.id ? verdict : null;
  }

  /** The accepted review's document plus exact coordinator transformations; the original verdict stays immutable. */
  reviewedDocumentSha256(itemId: string): string | null {
    const verdict = this.acceptedReview(itemId);
    if (!verdict?.documentSha256) return null;
    const row = this.db.prepare(`SELECT detail_head FROM plan_queue_item_events
      WHERE item_id = ? AND reason = 'reviewed-document-transformed' ORDER BY rowid DESC LIMIT 1`)
      .get<{ detail_head: string }>(itemId);
    if (!row) return verdict.documentSha256;
    const change = JSON.parse(row.detail_head) as { verdictId: string; sha256: string };
    return change.verdictId === verdict.id ? change.sha256 : verdict.documentSha256;
  }

  reviewedDocuments(itemId: string): DocumentReview | null {
    const verdict = this.acceptedReview(itemId);
    const documentSha256 = this.reviewedDocumentSha256(itemId);
    return verdict?.documentReview && documentSha256 ? { ...verdict.documentReview, documentSha256 } : null;
  }

  /** Only a deterministic change whose exact input was accepted can extend that acceptance. */
  recordDocumentTransformation(item: { id: string; runId: string; state: PlanQueueItemState; round: number },
    change: { beforeSha256: string; afterSha256: string } | undefined): void {
    if (!change || this.reviewedDocumentSha256(item.id) !== change.beforeSha256) return;
    const verdict = this.listVerdicts(item.id).at(-1)!;
    this.recordEvent({ itemId: item.id, runId: item.runId, fromState: item.state, toState: item.state,
      reason: 'reviewed-document-transformed', detailHead: JSON.stringify({ verdictId: verdict.id, sha256: change.afterSha256 }),
      round: item.round, tokens: 0 });
  }

  /**
   * This item's recent state changes and decision notes, newest first. Timing rows (`plan-queue-timings.ts`) are
   * left out: decisions read a bounded window of this list, and a measurement must not push an older event out of it.
   */
  listEvents(itemId: string, limit = 50): PlanQueueItemEvent[] {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) throw new Error('Queue history limit must be between 1 and 1000');
    return this.db
      .prepare(`SELECT * FROM plan_queue_item_events WHERE item_id = ? AND ${NOT_TIMING_SQL} ORDER BY at DESC, rowid DESC LIMIT ?`)
      .all<EventRow>(itemId, limit)
      .map(rowToEvent);
  }

  /**
   * The item's open stretch of waiting for usage, or null. `startedAt` is its newest `usage-wait-began` row that no
   * `usage-wait` row follows; `lastResetAt` is the newest `usage-wait-reset` row after that, or null; `source` is whose
   * wait it is (`usage-wait-source`), or null for a stretch opened before stretches recorded one. Everything goes by
   * `rowid`, never `at`, as `listVerdicts` does: the wall clock can step back. Timing rows are left out of `listEvents`,
   * so a stretch cannot be read from it.
   */
  openUsageStretchAt(itemId: string): { startedAt: number; lastResetAt: number | null; source: string | null } | null {
    const began = this.db.prepare(`SELECT rowid AS seq, at FROM plan_queue_item_events WHERE item_id = ? AND reason = ?
      ORDER BY rowid DESC LIMIT 1`).get<{ seq: number; at: number }>(itemId, USAGE_WAIT_BEGAN);
    if (!began) return null;
    const rowAfter = (reason: string) => this.db.prepare(`SELECT detail_head FROM plan_queue_item_events
      WHERE item_id = ? AND reason = ? AND rowid > ? ORDER BY rowid DESC LIMIT 1`).get<{ detail_head: string | null }>(itemId, reason, began.seq);
    if (rowAfter(TIMING_REASONS.usageWait)) return null;
    const reset = rowAfter(TIMING_REASONS.usageWaitReset);
    const resetAt = reset?.detail_head ? (JSON.parse(reset.detail_head) as { resetAt?: unknown }).resetAt : null;
    const sourceRow = rowAfter(TIMING_REASONS.usageWaitSource);
    const source = sourceRow?.detail_head ? (JSON.parse(sourceRow.detail_head) as { source?: unknown }).source : null;
    return { startedAt: began.at, lastResetAt: typeof resetAt === 'number' ? resetAt : null, source: typeof source === 'string' ? source : null };
  }

  /**
   * The item's stretches of waiting for usage at starts, newest first: `startedAt` is a `usage-wait-began` row, `endedAt`
   * the first `usage-wait` row after it (null while it is open), and `source` the first `usage-wait-source` row between the
   * two (null when it has none). In `rowid` order, as `openUsageStretchAt` reads them.
   */
  usageStretches(itemId: string): PlanQueueUsageStretch[] {
    const rows = this.db.prepare(`SELECT reason, at, detail_head FROM plan_queue_item_events WHERE item_id = ? AND reason IN (?, ?, ?)
      ORDER BY rowid DESC LIMIT 1000`).all<{ reason: string; at: number; detail_head: string | null }>(itemId, USAGE_WAIT_BEGAN, TIMING_REASONS.usageWait, TIMING_REASONS.usageWaitSource).reverse();
    const stretches: PlanQueueUsageStretch[] = [];
    let open: PlanQueueUsageStretch | null = null;
    for (const row of rows) {
      if (row.reason === USAGE_WAIT_BEGAN) stretches.push(open = { startedAt: row.at, endedAt: null, source: null });
      else if (!open) continue;
      else if (row.reason === TIMING_REASONS.usageWait) { open.endedAt = row.at; open = null; }
      else if (open.source === null && row.detail_head) {
        const source = (JSON.parse(row.detail_head) as { source?: unknown }).source;
        if (typeof source === 'string') open.source = source;
      }
    }
    return stretches.reverse();
  }

  /** True when the item has a row with this reason after its latest `usage-wait-began` row. By `rowid`, with no row limit. */
  usageStretchHas(itemId: string, reason: string): boolean {
    return this.db.prepare(`SELECT 1 FROM plan_queue_item_events WHERE item_id = ? AND reason = ?
      AND rowid > (SELECT MAX(rowid) FROM plan_queue_item_events WHERE item_id = ? AND reason = ?) LIMIT 1`)
      .get(itemId, reason, itemId, USAGE_WAIT_BEGAN) !== undefined;
  }

  /** Those of these items whose last landing has this note, such as `NO_CHANGE_LANDED`. One sent back to be fixed or checked again lands afresh. */
  landedWith(itemIds: readonly string[], reason: string): Set<string> {
    return new Set(this.db.prepare(`SELECT DISTINCT event.item_id FROM json_each(?) wanted JOIN plan_queue_item_events event ON event.item_id = wanted.value
        WHERE event.reason = ? AND NOT EXISTS (SELECT 1 FROM plan_queue_item_events later
          WHERE later.item_id = event.item_id AND later.rowid > event.rowid AND later.to_state IN ('parked', 'fixing', 'verifying'))`)
      .all<{ item_id: string }>(JSON.stringify(itemIds), reason).map(row => row.item_id));
  }

  /** The last time each item changed state, or a person's stop was noted on it, by item. The event's id marks its place: unlike a time it never repeats. */
  lastMoves(itemIds: readonly string[]): Map<string, PlanQueueItemEvent> {
    const rows = this.db.prepare(`SELECT event.* FROM json_each(?) wanted JOIN plan_queue_item_events event ON event.rowid = (
        SELECT MAX(rowid) FROM plan_queue_item_events WHERE item_id = wanted.value AND (from_state IS NOT to_state OR reason = '${STOP_NOTED}') AND ${NOT_TIMING_SQL})`)
      .all<EventRow>(JSON.stringify(itemIds));
    return new Map(rows.map(row => [row.item_id, rowToEvent(row)]));
  }

  /** When someone last resumed each item from Set aside. Harness's own reruns don't count: nobody decided anything. */
  lastResumed(itemIds: readonly string[]): Map<string, number> {
    return new Map(this.db.prepare(`SELECT event.item_id, MAX(event.at) AS at FROM json_each(?) wanted JOIN plan_queue_item_events event ON event.item_id = wanted.value
        WHERE event.from_state = 'parked' AND event.to_state = 'queued' AND event.detail_head LIKE 'Resumed by %' AND event.detail_head NOT LIKE 'Resumed by Harness%' GROUP BY event.item_id`)
      .all<{ item_id: string; at: number }>(JSON.stringify(itemIds)).map(row => [row.item_id, row.at]));
  }

  /**
   * When this item last moved into `parked`, or null when it never has. Read from the event record, not the row's
   * `updated_at`, which every later save changes. A decision note (from and to both `parked`) is not a move.
   */
  lastParkedAt(itemId: string): number | null {
    const row = this.db.prepare(`SELECT at FROM plan_queue_item_events
      WHERE item_id = ? AND to_state = 'parked' AND (from_state IS NULL OR from_state != 'parked') AND ${NOT_TIMING_SQL}
      ORDER BY at DESC, rowid DESC LIMIT 1`).get<{ at: number }>(itemId);
    return row?.at ?? null;
  }

  /** Moves into a state after `since`, newest first, for every item. A note on an item already there is not a move. */
  movedSince(toState: 'landed' | 'parked', since: number, limit: number): { itemId: string; at: number }[] {
    return this.db.prepare(`SELECT item_id AS itemId, at FROM plan_queue_item_events
      WHERE ${MOVED_SINCE_SQL} ORDER BY at DESC, rowid DESC LIMIT ?`)
      .all<{ itemId: string; at: number }>(toState, since, limit);
  }

  /** How many moves `movedSince` would list with no limit. */
  countMovedSince(toState: 'landed' | 'parked', since: number): number {
    return this.db.prepare(`SELECT COUNT(*) AS n FROM plan_queue_item_events WHERE ${MOVED_SINCE_SQL}`)
      .get<{ n: number }>(toState, since)!.n;
  }

  /**
   * Fingerprints of direct changes a landing found the job undoing (`found`), or that James chose the job's version of
   * (`approved`); see plan-queue-direct-changes.ts. Stored as same-state events, in chunks that fit an event's detail.
   * One call writes one batch, all at the same time.
   */
  recordDirectChangeFingerprints(item: PlanQueueItem, kind: DirectChangeFingerprintKind, fingerprints: readonly string[]): void {
    const at = this.now();
    for (let start = 0; start < fingerprints.length; start += FINGERPRINTS_PER_EVENT) {
      const detail = JSON.stringify(fingerprints.slice(start, start + FINGERPRINTS_PER_EVENT));
      if (detail.length > DETAIL_HEAD_LIMIT || /[^0-9a-f",[\]]/.test(detail)) throw new Error('Direct-change fingerprints must be short hex strings');
      this.recordEvent({ itemId: item.id, runId: item.runId, at, fromState: item.state, toState: item.state,
        reason: DIRECT_CHANGE_EVENTS[kind], detailHead: detail, round: item.round, tokens: 0 });
    }
  }

  /** `found`: the newest batch only, what James was last shown. `approved`: every approval James has given this job. */
  directChangeFingerprints(itemId: string, kind: DirectChangeFingerprintKind): string[] {
    const reason = DIRECT_CHANGE_EVENTS[kind];
    const rows = kind === 'found'
      ? this.db.prepare(`SELECT detail_head FROM plan_queue_item_events WHERE item_id = ? AND reason = ?
          AND at = (SELECT MAX(at) FROM plan_queue_item_events WHERE item_id = ? AND reason = ?)`).all<{ detail_head: string | null }>(itemId, reason, itemId, reason)
      : this.db.prepare('SELECT detail_head FROM plan_queue_item_events WHERE item_id = ? AND reason = ?').all<{ detail_head: string | null }>(itemId, reason);
    return rows.flatMap(row => JSON.parse(row.detail_head ?? '[]') as string[]);
  }

  /**
   * One run's newest events first, timing rows included, for `plan_queue_status` evidence. A worker's closing message
   * is left out: it is long prose that the document and verdict already cover.
   */
  listRunEvents(runId: string, limit: number): PlanQueueItemEvent[] {
    return this.db
      .prepare(`SELECT * FROM plan_queue_item_events WHERE run_id = ? AND reason IS NOT 'worker-claim' ORDER BY at DESC, rowid DESC LIMIT ?`)
      .all<EventRow>(runId, limit)
      .map(rowToEvent);
  }

  /** Every accepted verifier verdict call of one run, oldest first. Not capped like the timeline (see `plan-queue-verdict-receipts.ts`). */
  listVerdictReceipts(runId: string): PlanQueueItemEvent[] {
    return this.db
      .prepare('SELECT * FROM plan_queue_item_events WHERE run_id = ? AND reason = ? ORDER BY at ASC, rowid ASC')
      .all<EventRow>(runId, VERDICT_RECEIPT_REASON)
      .map(rowToEvent);
  }

  /** The criteria this job started from. First writer wins (Step 5). */
  recordPinIfAbsent(pin: PlanQueueItemPin): void {
    this.db.prepare(`
      INSERT OR IGNORE INTO plan_queue_item_pins (item_id, document_sha256, document_bytes, unchecked_json, recorded_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(pin.itemId, pin.documentSha256, pin.documentBytes, JSON.stringify(pin.unchecked), pin.recordedAt);
  }

  getPin(itemId: string): PlanQueueItemPin | null {
    const row = this.db.prepare('SELECT * FROM plan_queue_item_pins WHERE item_id = ?')
      .get<PinRow>(itemId);
    return row ? {
      itemId: row.item_id,
      documentSha256: row.document_sha256,
      documentBytes: row.document_bytes,
      unchecked: JSON.parse(row.unchecked_json) as string[],
      recordedAt: row.recorded_at,
    } : null;
  }

  /** Remember one triage decision per document content (Step 6). Replaces. */
  rememberTriageDecision(decision: PlanQueueTriageDecision): void {
    this.db.prepare(`
      INSERT INTO plan_queue_triage_decisions (document_sha256, decision_json, decided_at)
      VALUES (?, ?, ?)
      ON CONFLICT(document_sha256) DO UPDATE SET decision_json = excluded.decision_json, decided_at = excluded.decided_at
    `).run(decision.documentSha256, JSON.stringify({
      disposition: decision.disposition,
      reason: decision.reason,
      question: decision.question,
      answers: decision.answers,
      source: decision.source,
    }), decision.decidedAt);
  }

  getTriageDecision(documentSha256: string): PlanQueueTriageDecision | null {
    const row = this.db.prepare('SELECT * FROM plan_queue_triage_decisions WHERE document_sha256 = ?')
      .get<DecisionRow>(documentSha256);
    if (!row) return null;
    const body = JSON.parse(row.decision_json) as Omit<PlanQueueTriageDecision, 'documentSha256' | 'decidedAt'>;
    return { ...body, documentSha256: row.document_sha256, decidedAt: row.decided_at };
  }

  /** Merge one answered question into a remembered decision (per key + question). */
  rememberTriageAnswer(documentSha256: string, answer: PlanQueueTriageAnswer, decidedAt: number): void {
    const existing = this.getTriageDecision(documentSha256);
    this.rememberTriageDecision({
      documentSha256,
      disposition: existing?.disposition ?? 'needs-answer',
      reason: existing?.reason ?? null,
      question: existing?.question ?? null,
      answers: [...(existing?.answers ?? []).filter((entry) => entry.question !== answer.question), answer],
      source: 'james',
      decidedAt,
    });
  }
}

interface EventRow {
  id: string; item_id: string; run_id: string; at: number;
  from_state: string | null; to_state: string; reason: string | null;
  detail_head: string | null; round: number; tokens: number;
}

interface PinRow {
  item_id: string; document_sha256: string; document_bytes: number;
  unchecked_json: string; recorded_at: number;
}

interface DecisionRow {
  document_sha256: string; decision_json: string; decided_at: number;
}

interface VerdictRow {
  id: string; item_id: string; run_id: string; round: number; at: number; verdict: string;
  findings_json: string; gates_json: string; not_checked_json: string;
  worktree_head: string | null; document_sha256: string | null;
}

function rowToEvent(row: EventRow): PlanQueueItemEvent {
  return {
    id: row.id,
    itemId: row.item_id,
    runId: row.run_id,
    at: row.at,
    fromState: row.from_state as PlanQueueItemState | null,
    toState: row.to_state as PlanQueueItemState,
    reason: row.reason,
    detailHead: row.detail_head,
    round: row.round,
    tokens: row.tokens,
  };
}

function rowToVerdict(row: VerdictRow): PlanQueueVerdictRecord {
  // The TEXT column originally held only a root hash. Versioned JSON adds the
  // full review without rewriting immutable history or guessing legacy spec state.
  const review = row.document_sha256?.startsWith('{') ? documentReviewSchema.parse(JSON.parse(row.document_sha256)) : undefined;
  return {
    id: row.id,
    itemId: row.item_id,
    runId: row.run_id,
    round: row.round,
    at: row.at,
    verdict: row.verdict as 'PASS' | 'FAIL',
    findings: JSON.parse(row.findings_json) as (PlanQueueFinding & { id: string })[],
    gatesRun: JSON.parse(row.gates_json) as { command: string; exitCode: number }[],
    notChecked: JSON.parse(row.not_checked_json) as string[],
    worktreeHead: row.worktree_head,
    documentSha256: review ? review.documentSha256 : row.document_sha256,
    ...(review ? { documentReview: review } : {}),
  };
}

/** Bounded and path-free: history must not leak absolute paths onto the panel. */
function detailHead(detail: string | null | undefined): string | null {
  if (!detail) return null;
  const stripped = detail
    .replace(/[A-Za-z]:\\[^\s"']+/g, '<path>')
    .replace(/(?:\/[\w.@+-]+){2,}/g, '<path>')
    .replace(/\s+/g, ' ')
    .trim();
  return stripped.slice(0, DETAIL_HEAD_LIMIT);
}
