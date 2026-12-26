/**
 * The replay set's persistence and its keeping rules (migration 071): which past jobs are kept as cases, what each
 * replay stage takes, and what the runs of them found. Writes throw on failure, as in `PlanQueueStore`.
 */
import { randomUUID } from 'node:crypto';
import type { SqliteDriver } from '../db/sqlite-driver';
import {
  MAX_CONTROLS, MAX_FAILURE_CASES, MAX_PATCH_BYTES, MAX_PER_KIND, MAX_PLAN_BYTES,
  type ReplayAddResult, type ReplayCase, type ReplayCaseInput, type ReplayResultRow, type ReplayRun,
  type ReplayRunState, type ReplayStage,
} from './plan-queue-replay.types';

interface CaseRow {
  id: string; source_item_id: string; role: ReplayCase['role']; kind: string; check_kind: ReplayCase['checkKind'];
  held_back: number; status: ReplayCase['status']; document_path: string; section: number | null; start_commit: string;
  plan_text: string; open_boxes_json: string; patch: string | null; findings_json: string; gate_command: string | null;
  receipts_json: string; outcome: string | null; second_review: ReplayCase['secondReview']; created_at: number; updated_at: number;
}

interface RunRow {
  id: string; stage: ReplayStage; arm: string; fingerprint: string; state: ReplayRunState; note: string | null;
  cases: number; tokens: number; started_at: number; ended_at: number | null;
}

interface ResultRow { case_id: string; good: number | null; verdict: ReplayResultRow['verdict']; tokens: number; note: string | null }

/** A settled run is one whose results count. A `failed` run counts for nothing. */
const SETTLED = "state IN ('finished','stopped')";

/** Which `in-set` cases each stage takes. A control has no check of its own, so only its patch lets it be reviewed. */
const STAGE_CASES: Record<ReplayStage, string> = {
  review: "patch IS NOT NULL AND (check_kind = 'review' OR role = 'control')",
  first: '1 = 1',
  fix: "patch IS NOT NULL AND check_kind = 'review'",
};

export class PlanQueueReplayStore {
  constructor(private readonly db: SqliteDriver, private readonly now: () => number = Date.now) {}

  /**
   * Keeps a job as a case when the rules allow it. A failure joins the set at once. A control waits as a `candidate`
   * until its job has ended.
   */
  addCase(input: ReplayCaseInput): ReplayAddResult {
    return this.db.transaction((): ReplayAddResult => {
      if (this.hasCase(input.sourceItemId)) return { outcome: 'not-saved', reason: 'already' };
      if (Buffer.byteLength(input.planText) > MAX_PLAN_BYTES) return { outcome: 'not-saved', reason: 'too-big' };
      if (input.role === 'control') {
        const controls = this.count("role = 'control' AND status IN ('candidate','in-set')");
        if (controls >= MAX_CONTROLS) return { outcome: 'not-saved', reason: 'set-full' };
      } else {
        const refused = this.makeRoomForFailure(input.kind);
        if (refused) return { outcome: 'not-saved', reason: refused };
      }
      const id = randomUUID();
      const at = this.now();
      const patch = input.patch !== null && Buffer.byteLength(input.patch) > MAX_PATCH_BYTES ? null : input.patch;
      const heldBack = this.count('role = ?', input.role) % 2;
      this.db.prepare(`INSERT INTO plan_queue_replay_cases
        (id, source_item_id, role, kind, check_kind, held_back, status, document_path, section, start_commit, plan_text,
         open_boxes_json, patch, findings_json, gate_command, receipts_json, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        id, input.sourceItemId, input.role, input.kind, input.checkKind, heldBack,
        input.role === 'control' ? 'candidate' : 'in-set', input.documentPath, input.step, input.startCommit, input.planText,
        JSON.stringify(input.openBoxes), patch, JSON.stringify(input.findings), input.gateCommand,
        JSON.stringify(input.receipts), at, at);
      return { outcome: 'saved', id };
    })();
  }

  /**
   * Records what became of a case's job. A field left out keeps its stored value. A dropped case stays dropped: its
   * place may have gone to another case, so taking it back would pass a limit that only `addCase` checks.
   */
  settleCase(sourceItemId: string, change: { outcome?: string; secondReview?: 'passed' | 'failed'; status?: 'in-set' | 'dropped' }): void {
    this.db.prepare(`UPDATE plan_queue_replay_cases SET outcome = COALESCE(?, outcome),
      second_review = COALESCE(?, second_review),
      status = CASE status WHEN 'dropped' THEN status ELSE COALESCE(?, status) END,
      updated_at = ? WHERE source_item_id = ?`)
      .run(change.outcome ?? null, change.secondReview ?? null, change.status ?? null, this.now(), sourceItemId);
  }

  hasCase(sourceItemId: string): boolean {
    return this.db.prepare('SELECT 1 FROM plan_queue_replay_cases WHERE source_item_id = ?').get(sourceItemId) !== undefined;
  }

  /** The jobs whose case still waits to hear how the job ended. */
  unsettledSourceItems(): Set<string> {
    return new Set(this.db.prepare('SELECT source_item_id FROM plan_queue_replay_cases WHERE outcome IS NULL')
      .all<{ source_item_id: string }>().map(row => row.source_item_id));
  }

  /** The `in-set` cases a stage replays, oldest first. */
  casesFor(stage: ReplayStage, filter: { heldBack?: boolean; ids?: string[] } = {}): ReplayCase[] {
    const where = ["status = 'in-set'", STAGE_CASES[stage]];
    const values: unknown[] = [];
    if (filter.heldBack !== undefined) { where.push('held_back = ?'); values.push(filter.heldBack ? 1 : 0); }
    if (filter.ids) { where.push('id IN (SELECT value FROM json_each(?))'); values.push(JSON.stringify(filter.ids)); }
    return this.db.prepare(`SELECT * FROM plan_queue_replay_cases WHERE ${where.join(' AND ')} ORDER BY created_at, rowid`)
      .all<CaseRow>(...values).map(toCase);
  }

  startRun(run: { stage: ReplayStage; arm: string; fingerprint: string; cases: number }): string {
    const id = randomUUID();
    this.db.prepare(`INSERT INTO plan_queue_replay_runs (id, stage, arm, fingerprint, state, cases, started_at)
      VALUES (?, ?, ?, ?, 'running', ?, ?)`).run(id, run.stage, run.arm, run.fingerprint, run.cases, this.now());
    return id;
  }

  finishRun(id: string, state: Exclude<ReplayRunState, 'running'>, note: string | null, tokens: number): void {
    this.db.prepare('UPDATE plan_queue_replay_runs SET state = ?, note = ?, tokens = ?, ended_at = ? WHERE id = ?')
      .run(state, note, tokens, this.now(), id);
  }

  saveResults(runId: string, rows: readonly ReplayResultRow[]): void {
    this.db.transaction(() => {
      const insert = this.db.prepare(`INSERT OR REPLACE INTO plan_queue_replay_results
        (run_id, case_id, good, verdict, tokens, note) VALUES (?, ?, ?, ?, ?, ?)`);
      for (const row of rows) {
        insert.run(runId, row.caseId, row.good === null ? null : Number(row.good), row.verdict, row.tokens, row.note);
      }
    })();
  }

  resultsOf(runId: string): ReplayResultRow[] {
    return this.db.prepare('SELECT * FROM plan_queue_replay_results WHERE run_id = ? ORDER BY rowid')
      .all<ResultRow>(runId).map(toResult);
  }

  /** Tokens spent by every run that started at or after `at`, failed ones included. */
  tokensSince(at: number): number {
    return this.db.prepare('SELECT COALESCE(SUM(tokens), 0) AS n FROM plan_queue_replay_runs WHERE started_at >= ?')
      .get<{ n: number }>(at)!.n;
  }

  newestSettledRun(stage: ReplayStage, arm: string, fingerprint?: string): ReplayRun | null {
    const row = this.db.prepare(`SELECT * FROM plan_queue_replay_runs
      WHERE stage = ? AND arm = ? AND ${SETTLED}${fingerprint === undefined ? '' : ' AND fingerprint = ?'}
      ORDER BY started_at DESC, rowid DESC LIMIT 1`)
      .get<RunRow>(stage, arm, ...(fingerprint === undefined ? [] : [fingerprint]));
    return row ? toRun(row) : null;
  }

  /** Each case's newest result at this fingerprint, so a stopped run and the run that finishes its cases read as one. */
  resultsAt(stage: ReplayStage, arm: string, fingerprint: string): Map<string, ReplayResultRow> {
    const rows = this.db.prepare(`SELECT results.* FROM plan_queue_replay_results results
      JOIN plan_queue_replay_runs runs ON runs.id = results.run_id
      WHERE runs.stage = ? AND runs.arm = ? AND runs.fingerprint = ? AND runs.${SETTLED}
      ORDER BY runs.started_at, runs.rowid`).all<ResultRow>(stage, arm, fingerprint);
    return new Map(rows.map(row => [row.case_id, toResult(row)]));
  }

  /** The fingerprint of the newest settled run that has a different one. */
  fingerprintBefore(stage: ReplayStage, arm: string, fingerprint: string): string | null {
    return this.db.prepare(`SELECT fingerprint FROM plan_queue_replay_runs
      WHERE stage = ? AND arm = ? AND fingerprint <> ? AND ${SETTLED} ORDER BY started_at DESC, rowid DESC LIMIT 1`)
      .get<{ fingerprint: string }>(stage, arm, fingerprint)?.fingerprint ?? null;
  }

  getState(key: string): string | null {
    return this.db.prepare('SELECT value FROM plan_queue_measure_state WHERE key = ?').get<{ value: string }>(key)?.value ?? null;
  }

  setState(key: string, value: string): void {
    this.db.prepare(`INSERT INTO plan_queue_measure_state (key, value, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`).run(key, value, this.now());
  }

  /**
   * A kind holds at most `MAX_PER_KIND` of the set. A full set takes a new kind by dropping the newest case of a kind
   * that has more than one. Answers why there is no room, or null once there is.
   */
  private makeRoomForFailure(kind: string): 'kind-full' | 'set-full' | null {
    const inSet = "role = 'failure' AND status = 'in-set'";
    const ofKind = this.count(`${inSet} AND kind = ?`, kind);
    if (ofKind >= MAX_PER_KIND) return 'kind-full';
    if (this.count(inSet) < MAX_FAILURE_CASES) return null;
    if (ofKind > 0) return 'set-full';
    const spare = this.db.prepare(`SELECT id FROM plan_queue_replay_cases WHERE ${inSet}
      AND kind IN (SELECT kind FROM plan_queue_replay_cases WHERE ${inSet} GROUP BY kind HAVING COUNT(*) > 1)
      ORDER BY created_at DESC, rowid DESC LIMIT 1`).get<{ id: string }>();
    if (!spare) return 'set-full';
    this.db.prepare("UPDATE plan_queue_replay_cases SET status = 'dropped', updated_at = ? WHERE id = ?").run(this.now(), spare.id);
    return null;
  }

  private count(where: string, ...values: unknown[]): number {
    return this.db.prepare(`SELECT COUNT(*) AS n FROM plan_queue_replay_cases WHERE ${where}`).get<{ n: number }>(...values)!.n;
  }
}

function toCase(row: CaseRow): ReplayCase {
  return {
    id: row.id, sourceItemId: row.source_item_id, role: row.role, kind: row.kind, checkKind: row.check_kind,
    heldBack: row.held_back === 1, status: row.status, documentPath: row.document_path, step: row.section,
    startCommit: row.start_commit, planText: row.plan_text, openBoxes: JSON.parse(row.open_boxes_json) as string[],
    patch: row.patch, findings: JSON.parse(row.findings_json) as ReplayCase['findings'], gateCommand: row.gate_command,
    receipts: JSON.parse(row.receipts_json) as ReplayCase['receipts'], outcome: row.outcome,
    secondReview: row.second_review, createdAt: row.created_at, updatedAt: row.updated_at,
  };
}

function toRun(row: RunRow): ReplayRun {
  return {
    id: row.id, stage: row.stage, arm: row.arm, fingerprint: row.fingerprint, state: row.state, note: row.note,
    cases: row.cases, tokens: row.tokens, startedAt: row.started_at, endedAt: row.ended_at,
  };
}

function toResult(row: ResultRow): ReplayResultRow {
  return { caseId: row.case_id, good: row.good === null ? null : row.good === 1, verdict: row.verdict, tokens: row.tokens, note: row.note };
}
