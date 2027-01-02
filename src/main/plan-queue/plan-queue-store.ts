/**
 * Plan Queue persistence (DAO).
 *
 * Tables come from migrations 017_plan_queue and 018 in loop-schema.ts and live in the
 * same SQLite DB as loop_runs and campaigns.
 *
 * Unlike CampaignStore, writes here THROW on failure. The queue's no-lost-work
 * invariant is "the row that owns a worktree is written before the worktree
 * exists"; a swallowed write error would let an unowned worktree be created.
 */

import * as path from 'node:path';
import { linkedSpecPaths } from './plan-queue-document-review';
import type { SqliteDriver } from '../db/sqlite-driver';
import { DEFAULT_PLAN_QUEUE_CONFIG } from '@contracts/schemas/plan-queue';
import type {
  PlanQueueItemState,
  PlanQueueKind,
  PlanQueueRunConfig,
  PlanQueueRunDto,
  PlanQueueRunStatus,
} from '@contracts/schemas/plan-queue';
import { upgradePlanQueueRouting, type StoredPlanQueueRouting } from '../../shared/utils/plan-queue-routing-upgrade';
import { isRetiredGeminiProviderId, migrateRetiredProviderChoice } from '../../shared/utils/retired-gemini-provider';
import { getLogger } from '../logging/logger';
import type { PlanQueueAutoCount, PlanQueueAutoStatePatch, PlanQueueItem, PlanQueueRelaxationSnapshot, PlanQueueRun, PlanQueueSpendEntry } from './plan-queue.types';
import { PlanQueueHistoryStore, PLAN_QUEUE_CHECK_SUMMARIES_SQL } from './plan-queue-history-store';
import { readQueueHealth } from './plan-queue-health';
import { readFaultKinds, readFirstReviews } from './plan-queue-fault-kinds';
import { PlanQueueSlotWaits } from './plan-queue-timings';
import { logRunState } from './plan-queue-run-state-log';
import { itemHoldsWorkerSlot } from './plan-queue-state';
import { PlanQueueCapabilityStore } from './plan-queue-capability-store';
import { rowToItem, type ItemRow } from './plan-queue-item-row';
import { PlanQueueStepLandingsStore } from './plan-queue-step-landings-store';
import { PlanQueueCheckerHealth } from './plan-queue-checker-health';
import { PlanQueueReplayStore } from './plan-queue-replay-store';
import { PlanQueueJamesAnswersStore } from './plan-queue-james-answers-store';
import { PlanQueueSetAsideStore } from './plan-queue-set-aside-store';
import { PlanQueueGoalStore } from './plan-queue-goal-store';

const logger = getLogger('PlanQueueStore');

interface RunRow {
  unpriced_tokens: number;
  tokens: number; cost_usd: number; exact_cost_usd: number;
  id: string;
  parent_instance_id: string;
  parent_history_thread_id: string | null;
  kind: string;
  workspace_cwd: string;
  status: string;
  config_json: string;
  relaxation_json: string | null;
  hold_reason: string | null;
  worker_provider: string | null;
  worker_model: string | null;
  started_at: number;
  ended_at: number | null;
}

const ACTIVE_RUN_STATUSES = "('running', 'paused')";

export class PlanQueueStore {
  readonly capabilities: PlanQueueCapabilityStore;
  readonly history: PlanQueueHistoryStore;
  readonly stepLandings: PlanQueueStepLandingsStore;
  readonly checkerHealth: PlanQueueCheckerHealth;
  readonly replay: PlanQueueReplayStore;
  readonly setAside: PlanQueueSetAsideStore;
  readonly jamesAnswers: PlanQueueJamesAnswersStore;
  readonly goals: PlanQueueGoalStore;
  /** Slot waits the scheduler measures (in memory); they are written to the history when the item starts. */
  readonly waits: PlanQueueSlotWaits;
  constructor(
    private readonly db: SqliteDriver,
    private readonly now: () => number = Date.now,
  ) { this.history = new PlanQueueHistoryStore(db, now); this.waits = new PlanQueueSlotWaits(this.history, now); this.capabilities = new PlanQueueCapabilityStore(db, now); this.stepLandings = new PlanQueueStepLandingsStore(db); this.checkerHealth = new PlanQueueCheckerHealth(db, now); this.setAside = new PlanQueueSetAsideStore(db); this.jamesAnswers = new PlanQueueJamesAnswersStore(db); this.replay = new PlanQueueReplayStore(db, now); this.goals = new PlanQueueGoalStore(db, now); }

  /** Runs `fn` as one unit: all its writes are kept or none, and it must not await. Writes by other stores over this database join it. */
  inTransaction<R>(fn: () => R): R { return this.db.transaction(fn)(); }

  /** The "Queue health" measures for the recent window, computed from the stored events and verdicts. */
  queueHealth() { return readQueueHealth(this.db, this.now()); }

  /** What Reviewers most often failed work for in a repository (`repoKey` as `normalizeProjectMemoryKey` gives it). */
  faultKinds(repoKey: string, days?: number) { return readFaultKinds(this.db, repoKey, this.now(), days); }

  /** Whether each job's first review passed, for the repository's jobs first reviewed since a time. */
  firstReviews(repoKey: string, since: number) { return readFirstReviews(this.db, repoKey, since); }

  recordSpend(entry: PlanQueueSpendEntry): void {
    if (![entry.processed, entry.output].every(value => Number.isSafeInteger(value) && value >= 0)
      || entry.costUsd !== null && (!Number.isFinite(entry.costUsd) || entry.costUsd < 0)) throw new Error('Invalid queue spend');
    this.db.transaction(() => {
      if (!this.getRun(entry.runId) || entry.itemId !== null && this.getItem(entry.itemId)?.runId !== entry.runId) throw new Error('Queue spend has no matching job');
      this.db.prepare(`INSERT INTO plan_queue_spend
        (id, item_id, run_id, role, round, provider, model, processed, output, cost_usd, cost_basis, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(entry.id, entry.itemId, entry.runId, entry.role, entry.round,
        entry.provider, entry.model, entry.processed, entry.output, entry.costUsd, entry.costBasis, entry.createdAt);
      const tokens = entry.processed + entry.output;
      const table = entry.itemId ? 'plan_queue_items' : 'plan_queue_runs';
      this.db.prepare(`UPDATE ${table} SET tokens = tokens + ?, cost_usd = cost_usd + ?, exact_cost_usd = exact_cost_usd + ?,
        unpriced_tokens = unpriced_tokens + ? WHERE id = ?`).run(tokens, entry.costUsd ?? 0,
        entry.costBasis === 'exact' ? entry.costUsd ?? 0 : 0, entry.costUsd === null ? tokens : 0, entry.itemId ?? entry.runId);
    })();
  }

  listSpend(runId: string, limit = 100): PlanQueueSpendEntry[] {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) throw new Error('Queue spend limit must be between 1 and 1000');
    return this.db.prepare(`SELECT id, item_id AS itemId, run_id AS runId, role, round, provider, model, processed, output,
      cost_usd AS costUsd, cost_basis AS costBasis, created_at AS createdAt FROM plan_queue_spend
      WHERE run_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?`).all<PlanQueueSpendEntry>(runId, limit);
  }

  upsertRun(run: PlanQueueRun): void {
    this.db.prepare(`
      INSERT INTO plan_queue_runs (
        id, parent_instance_id, parent_history_thread_id, kind, workspace_cwd, status, config_json, relaxation_json,
        worker_provider, worker_model, started_at, ended_at, updated_at, hold_reason
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        status          = excluded.status,
        config_json     = excluded.config_json,
        relaxation_json = excluded.relaxation_json,
        hold_reason     = excluded.hold_reason,
        worker_provider = excluded.worker_provider,
        worker_model    = excluded.worker_model,
        ended_at        = excluded.ended_at,
        updated_at      = excluded.updated_at
    `).run(
      run.id,
      run.parentInstanceId,
      run.parentHistoryThreadId ?? null,
      run.kind,
      run.workspaceCwd,
      run.status,
      JSON.stringify(run.config),
      run.relaxation ? JSON.stringify(run.relaxation) : null,
      run.workerProvider,
      run.workerModel,
      run.startedAt,
      run.endedAt,
      this.now(),
      run.holdReason ?? null,
    );
    logRunState(this, run);
  }

  /**
   * Repoint a run at its restored parent session and record that session's
   * thread (kept when null). The only writer of the parent columns after
   * insert: upsertRun leaves them alone, so a caller re-saving an older
   * snapshot of the run cannot put the old parent back.
   */
  setRunParent(runId: string, parentInstanceId: string, parentHistoryThreadId: string | null): void {
    this.db.prepare(`
      UPDATE plan_queue_runs
      SET parent_instance_id = ?, parent_history_thread_id = COALESCE(?, parent_history_thread_id), updated_at = ?
      WHERE id = ?
    `).run(parentInstanceId, parentHistoryThreadId, this.now(), runId);
  }

  getRun(runId: string): PlanQueueRun | null {
    const row = this.db.prepare('SELECT * FROM plan_queue_runs WHERE id = ?').get<RunRow>(runId);
    return row ? rowToRun(row) : null;
  }

  listActiveRuns(): PlanQueueRun[] {
    return this.db
      .prepare(`SELECT * FROM plan_queue_runs WHERE status IN ${ACTIVE_RUN_STATUSES} ORDER BY started_at`)
      .all<RunRow>()
      .map(rowToRun);
  }

  /**
   * Verification and landing remain work even when no session is replying. A landing that is waiting for the
   * root checkout's uncommitted code to clear is not: nothing runs, so it must not keep the Mac awake.
   */
  hasActiveWork(): boolean {
    return this.db.prepare(`
      SELECT 1 FROM plan_queue_runs r JOIN plan_queue_items i ON i.run_id = r.id
      WHERE r.status = 'running'
        AND (i.state IN ('preparing', 'working', 'fixing', 'verifying')
          OR (i.state = 'landing' AND i.landing_wait_paths IS NULL))
      LIMIT 1
    `).get() !== undefined;
  }

  listRuns(limit = 50): PlanQueueRun[] {
    return this.db
      .prepare('SELECT * FROM plan_queue_runs ORDER BY started_at DESC LIMIT ?')
      .all<RunRow>(limit)
      .map(rowToRun);
  }

  /**
   * Panel/status snapshot: all active runs and runs with parked work, plus the
   * latest `limit` runs. Only inert terminal history is bounded.
   * Both bulk reads share a SQLite snapshot, with no per-run item queries or
   * per-active-run bound parameters. The ordinary listRuns limit is unchanged.
   */
  listRunSnapshots(limit = 50): { run: PlanQueueRun; items: PlanQueueItem[]; checks?: PlanQueueRunDto['checks'] }[] {
    const selectedIds = `SELECT id FROM plan_queue_runs
      WHERE status IN ${ACTIVE_RUN_STATUSES}
        OR id IN (SELECT run_id FROM plan_queue_items WHERE state = 'parked')
        OR id IN (SELECT id FROM plan_queue_runs ORDER BY started_at DESC, id DESC LIMIT ?)`;
    return this.db.transaction(() => {
      const runs = this.db.prepare(`SELECT runs.*, checks.runs AS check_runs, checks.jobs AS check_jobs
        FROM plan_queue_runs runs LEFT JOIN (${PLAN_QUEUE_CHECK_SUMMARIES_SQL}) checks ON checks.run_id = runs.id
        WHERE runs.id IN (${selectedIds}) ORDER BY runs.started_at DESC, runs.id DESC`)
        .all<RunRow & { check_runs: number | null; check_jobs: number | null }>(limit);
      const items = this.db.prepare(`SELECT * FROM plan_queue_items WHERE run_id IN (${selectedIds})
        ORDER BY sort_key, created_at, id`).all<ItemRow>(limit);
      const itemsByRun = new Map<string, PlanQueueItem[]>();
      for (const row of items) {
        const group = itemsByRun.get(row.run_id) ?? [];
        group.push(rowToItem(row));
        itemsByRun.set(row.run_id, group);
      }
      return runs.map(row => ({ run: rowToRun(row), items: itemsByRun.get(row.id) ?? [],
        ...(row.check_runs ? { checks: { runs: row.check_runs, jobs: row.check_jobs! } } : {}),
      }));
    })();
  }

  /** Every workspace a run has ever used; the reconciler's search scope. */
  listWorkspaceRoots(): string[] {
    return this.db
      .prepare('SELECT DISTINCT workspace_cwd FROM plan_queue_runs ORDER BY workspace_cwd')
      .all<{ workspace_cwd: string }>()
      .map((r) => r.workspace_cwd);
  }

  /** Runs whose relaxed settings were never put back (app died mid-run). */
  listRunsWithRelaxation(): PlanQueueRun[] {
    return this.db
      .prepare('SELECT * FROM plan_queue_runs WHERE relaxation_json IS NOT NULL ORDER BY started_at')
      .all<RunRow>()
      .map(rowToRun);
  }

  /** `historyDetail` is what the history line of a state change says, where that is not the note left on the job. */
  upsertItem(item: PlanQueueItem, historyDetail: string | null = item.detail): void {
    // Reasons change at every transition; recovery locations must outlive them.
    // Read the durable row, not a caller's possibly stale item snapshot, in the
    // same transaction as the write so another save cannot lose a receipt.
    this.db.transaction(() => {
      const previous = this.db.prepare('SELECT detail, state, landing_wait_paths FROM plan_queue_items WHERE id = ?')
        .get<{ detail: string | null; state: PlanQueueItemState; landing_wait_paths: string | null }>(item.id);
      this.writeItem({ ...item, detail: preserveRecoveryReceipts(previous?.detail ?? null, item.detail) });
      // A slot is freed when the item stops holding one, which includes starting to wait to land.
      const freedWorkerSlot = previous && itemHoldsWorkerSlot({ state: previous.state, landingWaitPaths: previous.landing_wait_paths ? JSON.parse(previous.landing_wait_paths) as string[] : [] })
        && !itemHoldsWorkerSlot({ state: item.state, landingWaitPaths: item.state === 'landing' ? item.landingWaitPaths : [] });
      if (!previous || previous.state !== item.state) {
        this.history.recordEvent({
          itemId: item.id, runId: item.runId, fromState: previous?.state ?? null, toState: item.state,
          reason: item.parkReason, detailHead: historyDetail, round: item.round, tokens: item.spend?.tokens ?? 0,
        });
        if (previous?.state === 'verifying') this.waits.freed('check');
      }
      // A worker slot is held from preparing to landing; a check slot while verifying.
      if (freedWorkerSlot) this.waits.freed('worker');
    })();
  }

  private writeItem(item: PlanQueueItem): void {
    this.db.prepare(`
      INSERT INTO plan_queue_items (
        id, run_id, document_path, source_kind, sort_key, state, round, errored_rounds, landing_refusals, branch_name, worktree_path,
        base_commit, checkpoint_commit, verified_main_commit, landed_commit,
        worker_instance_id, verifier_instance_id, question_json, answer, park_reason, detail,
        verdict_json, created_at, updated_at, held_at, pending_instruction, worker_provider, worker_model, stepped_up_at, worker_session_json, livetest_port, base_conflicts, discarded_at, discarded_by, discard_ref_expires_at,
        landing_wait_since, landing_wait_paths, landing_automatic, worker_report_json, round_activity_json, section, planning_note, remote_json, close_it, usage_move_json, land_anyway_json, auto_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        state                = excluded.state,
        round                = excluded.round,
        errored_rounds       = excluded.errored_rounds,
        landing_refusals     = excluded.landing_refusals,
        branch_name          = excluded.branch_name,
        worktree_path        = excluded.worktree_path,
        base_commit          = excluded.base_commit,
        checkpoint_commit    = excluded.checkpoint_commit,
        verified_main_commit = excluded.verified_main_commit,
        landed_commit        = excluded.landed_commit,
        worker_instance_id   = excluded.worker_instance_id,
        verifier_instance_id = excluded.verifier_instance_id,
        question_json        = excluded.question_json,
        answer               = excluded.answer,
        park_reason          = excluded.park_reason,
        detail               = excluded.detail,
        verdict_json         = excluded.verdict_json,
        held_at              = excluded.held_at,
        pending_instruction  = excluded.pending_instruction,
        worker_provider      = excluded.worker_provider,
        worker_model         = excluded.worker_model,
        stepped_up_at        = excluded.stepped_up_at,
        worker_session_json  = excluded.worker_session_json,
        livetest_port        = excluded.livetest_port,
        base_conflicts       = excluded.base_conflicts,
        landing_wait_since   = excluded.landing_wait_since,
        landing_wait_paths   = excluded.landing_wait_paths,
        landing_automatic    = excluded.landing_automatic,
        discarded_at         = excluded.discarded_at,
        discarded_by         = excluded.discarded_by,
        discard_ref_expires_at = excluded.discard_ref_expires_at,
        worker_report_json   = excluded.worker_report_json,
        round_activity_json  = excluded.round_activity_json,
        planning_note        = excluded.planning_note,
        remote_json          = excluded.remote_json,
        close_it             = excluded.close_it,
        usage_move_json      = excluded.usage_move_json,
        land_anyway_json     = excluded.land_anyway_json,
        updated_at           = excluded.updated_at
    `).run(
      item.id,
      item.runId,
      item.sourceRef,
      item.sourceKind ?? 'markdown',
      item.sortKey ?? '',
      item.state,
      item.round,
      item.erroredRounds,
      item.landingRefusals,
      item.branchName,
      item.worktreePath,
      item.baseCommit,
      item.checkpointCommit,
      item.verifiedMainCommit,
      item.landedCommit,
      item.workerInstanceId,
      item.verifierInstanceId,
      item.question ? JSON.stringify(item.question) : null,
      item.answer,
      item.parkReason,
      item.detail,
      item.verdict ? JSON.stringify(item.verdict) : null,
      item.createdAt,
      this.now(),
      item.heldAt ?? null,
      item.pendingInstruction ?? null,
      item.workerProvider ?? null,
      item.workerModel ?? null,
      item.steppedUpAt ?? null,
      item.workerSession ? JSON.stringify(item.workerSession) : null,
      item.livetestPort ?? null,
      item.baseConflicts,
      item.discardedAt ?? null,
      item.discardedBy ?? null,
      item.discardRefExpiresAt ?? null,
      // A wait only means something while the item is landing; leaving that state ends it.
      item.state === 'landing' ? item.landingWaitSince ?? null : null,
      item.state === 'landing' && item.landingWaitPaths?.length ? JSON.stringify(item.landingWaitPaths) : null,
      item.state === 'landing' && item.landingAutomatic ? 1 : 0,
      item.workerReport ? JSON.stringify(item.workerReport) : null,
      item.roundActivity ? JSON.stringify(item.roundActivity) : null,
      item.section ?? null,
      item.planningNote ?? null,
      item.remote ? JSON.stringify(item.remote) : null,
      item.closeIt ? 1 : 0,
      item.usageMove ? JSON.stringify(item.usageMove) : null,
      item.state === 'landing' && item.landAnyway ? JSON.stringify(item.landAnyway) : null,
      // Not in the update list above: a save from an older copy of the item must not undo a counted try.
      item.autoRetries ? JSON.stringify(item.autoRetries) : null,
    );
  }

  /** Counts one more automatic try and returns the new total; call it before the try, so that a try which fails is counted. */
  bumpAutoRetry(itemId: string, key: PlanQueueAutoCount): number {
    const row = this.db.prepare(`UPDATE plan_queue_items
      SET auto_json = json_set(COALESCE(auto_json, '{}'), '$.' || ?, COALESCE(json_extract(auto_json, '$.' || ?), 0) + 1)
      WHERE id = ? RETURNING json_extract(auto_json, '$.' || ?) AS count`).get<{ count: number }>(key, key, itemId, key);
    if (!row) throw new Error('No queue job to count an automatic retry on');
    return row.count;
  }

  /** A null anywhere in the patch, nested ones included, removes that key (SQLite `json_patch`). */
  patchAutoState(itemId: string, patch: PlanQueueAutoStatePatch): void {
    const { changes } = this.db.prepare(`UPDATE plan_queue_items SET auto_json = json_patch(COALESCE(auto_json, '{}'), ?) WHERE id = ?`)
      .run(JSON.stringify(patch), itemId);
    if (!changes) throw new Error('No queue job to keep automatic retry state on');
  }

  /** When Harness last started a Set aside agent in this project folder by itself. */
  lastSetAsideStart(folder: string): number | null {
    return this.db.prepare('SELECT started_at FROM plan_queue_set_aside_starts WHERE folder = ?')
      .get<{ started_at: number }>(folder)?.started_at ?? null;
  }

  recordSetAsideStart(folder: string, at: number): void {
    this.db.prepare(`INSERT INTO plan_queue_set_aside_starts (folder, started_at) VALUES (?, ?)
      ON CONFLICT(folder) DO UPDATE SET started_at = excluded.started_at`).run(folder, at);
  }

  getItem(itemId: string): PlanQueueItem | null {
    const row = this.db.prepare('SELECT * FROM plan_queue_items WHERE id = ?').get<ItemRow>(itemId);
    return row ? rowToItem(row) : null;
  }

  /** Every listed job that still has a row, in no particular order. */
  getItems(itemIds: readonly string[]): PlanQueueItem[] {
    return this.db.prepare('SELECT * FROM plan_queue_items WHERE id IN (SELECT value FROM json_each(?))').all<ItemRow>(JSON.stringify(itemIds)).map(rowToItem);
  }

  getRuns(runIds: readonly string[]): PlanQueueRun[] {
    return this.db.prepare('SELECT * FROM plan_queue_runs WHERE id IN (SELECT value FROM json_each(?))').all<RunRow>(JSON.stringify(runIds)).map(rowToRun);
  }

  /** Project folders with set-aside work that has not been discarded. */
  listSetAsideFolders(): string[] {
    return this.db.prepare(`SELECT DISTINCT run.workspace_cwd AS folder FROM plan_queue_items item JOIN plan_queue_runs run ON run.id = item.run_id
      WHERE item.state = 'parked' AND item.discarded_at IS NULL ORDER BY run.workspace_cwd`).all<{ folder: string }>().map(row => row.folder);
  }

  /** Which of these jobs had their document, or step of it, tried again since: whether a later attempt merged (`newerAttemptLanded`, in one read) or is under way. */
  newerAttempts(itemIds: readonly string[]): Map<string, { landed: boolean; active: boolean }> {
    return new Map(this.db.prepare(`SELECT item.id, MAX(newer.state = 'landed') AS landed, MAX(newer.state NOT IN ('landed', 'parked', 'skipped')) AS active
      FROM plan_queue_items item JOIN plan_queue_items newer ON newer.document_path = item.document_path AND COALESCE(newer.section, -1) = COALESCE(item.section, -1) AND newer.created_at > item.created_at
      WHERE item.id IN (SELECT value FROM json_each(?)) GROUP BY item.id`).all<{ id: string; landed: number; active: number }>(JSON.stringify(itemIds))
      .map(row => [row.id, { landed: row.landed === 1, active: row.active === 1 }]));
  }

  /** The runs that build the missing prerequisite of one of these repairs (`correctsRepairId`). */
  listCorrectiveRuns(repairIds: readonly string[]): PlanQueueRun[] {
    return this.db.prepare(`SELECT * FROM plan_queue_runs WHERE json_extract(config_json, '$.correctsRepairId') IN (SELECT value FROM json_each(?))
      ORDER BY started_at, id`).all<RunRow>(JSON.stringify(repairIds)).map(rowToRun);
  }

  findLatestParkedItem(sourceRef: string, parentInstanceId: string): PlanQueueItem | null {
    const row = this.db.prepare(`SELECT item.* FROM plan_queue_items item
      JOIN plan_queue_runs run ON run.id = item.run_id
      WHERE item.document_path = ? AND item.section IS NULL AND item.state = 'parked' AND item.branch_name IS NOT NULL AND item.discarded_at IS NULL
        AND run.parent_instance_id = ? ORDER BY item.created_at DESC, item.id DESC LIMIT 1`)
      .get<ItemRow>(sourceRef, parentInstanceId);
    return row ? rowToItem(row) : null;
  }

  /** Attempts at a document (or at one step of it) under any of the references given, newest first. A skipped row never ran, and routine saves move `updated_at`, so creation orders them. */
  latestAttempts(sourceRefs: readonly string[], limit: number, section: number | null = null): PlanQueueItem[] {
    return this.db.prepare(`SELECT * FROM plan_queue_items WHERE document_path IN (${sourceRefs.map(() => '?').join(', ')}) AND COALESCE(section, -1) = ? AND state != 'skipped' ORDER BY created_at DESC, id DESC LIMIT ?`)
      .all<ItemRow>(...sourceRefs, section ?? -1, limit).map(rowToItem);
  }

  /** When an attempt last stopped. Discarding and retrying move `updated_at`, so that can't say whether a file changed since. */
  lastParkedAt(itemId: string): number | null {
    return this.db.prepare(`SELECT MAX(at) AS at FROM plan_queue_item_events WHERE item_id = ? AND to_state = 'parked' AND from_state != 'parked'`)
      .get<{ at: number | null }>(itemId)?.at ?? null;
  }

  /** In the order the run works them (`plan-queue-sort-key.ts`); rows from before sort keys existed keep `created_at` order. */
  listItems(runId: string): PlanQueueItem[] {
    return this.db
      .prepare('SELECT * FROM plan_queue_items WHERE run_id = ? ORDER BY sort_key, created_at, id')
      .all<ItemRow>(runId)
      .map(rowToItem);
  }

  /** The jobs of several runs, each run's in its own order. */
  listItemsOfRuns(runIds: readonly string[]): PlanQueueItem[] {
    return this.db.prepare('SELECT * FROM plan_queue_items WHERE run_id IN (SELECT value FROM json_each(?)) ORDER BY run_id, sort_key, created_at, id')
      .all<ItemRow>(JSON.stringify(runIds)).map(rowToItem);
  }

  /** Parked items in one project folder, newest attempt first, each saying whether a newer attempt merged. */
  listParkedInFolder(workspaceCwd: string): { item: PlanQueueItem; landedLater: boolean }[] {
    return this.db
      .prepare(`
        SELECT item.*, EXISTS (
          SELECT 1 FROM plan_queue_items landed
          WHERE landed.document_path = item.document_path AND COALESCE(landed.section, -1) = COALESCE(item.section, -1)
            AND landed.state = 'landed' AND landed.created_at > item.created_at
        ) AS landed_later
        FROM plan_queue_items item JOIN plan_queue_runs run ON run.id = item.run_id
        WHERE run.workspace_cwd = ? AND item.state = 'parked'
        ORDER BY item.created_at DESC, item.id DESC
      `)
      .all<ItemRow & { landed_later: number }>(workspaceCwd)
      .map((row) => ({ item: rowToItem(row), landedLater: row.landed_later === 1 }));
  }

  /**
   * True when an attempt started after this one has merged. Compares creation: routine saves move `updated_at`.
   * The step jobs of one plan are different work, so a step is only compared with attempts at the same step.
   */
  newerAttemptLanded(item: Pick<PlanQueueItem, 'sourceRef' | 'createdAt' | 'section'>): boolean {
    return this.db
      .prepare(`SELECT 1 FROM plan_queue_items WHERE document_path = ? AND COALESCE(section, -1) = ? AND state = 'landed' AND created_at > ? LIMIT 1`)
      .get(item.sourceRef, item.section ?? -1, item.createdAt) !== undefined;
  }

  /** Commits recorded by attempts started after this one. A recorded commit may never have reached the base: ask Git. */
  newerAttemptCommits(item: Pick<PlanQueueItem, 'sourceRef' | 'createdAt' | 'section'>): string[] {
    return this.db
      .prepare('SELECT landed_commit FROM plan_queue_items WHERE document_path = ? AND COALESCE(section, -1) = ? AND created_at > ? AND landed_commit IS NOT NULL')
      .all<{ landed_commit: string }>(item.sourceRef, item.section ?? -1, item.createdAt)
      .map((row) => row.landed_commit);
  }

  /** True when another attempt's review of this document is in force. */
  documentBeingChecked(sourceRef: string, exceptItemId: string): boolean {
    return this.db.prepare(`SELECT 1 FROM plan_queue_items WHERE document_path = ? AND id != ? AND state IN ('verifying', 'landing') LIMIT 1`)
      .get(sourceRef, exceptItemId) !== undefined;
  }

  /** True when another item is working on this document (for a step job, on the same step: its later steps only wait). */
  documentInPlay(item: Pick<PlanQueueItem, 'sourceRef' | 'id' | 'section'>): boolean {
    return this.db
      .prepare(`
        SELECT 1 FROM plan_queue_items
        WHERE document_path = ? AND COALESCE(section, -1) = ? AND id != ? AND state NOT IN ('landed', 'skipped', 'parked') LIMIT 1
      `)
      .get(item.sourceRef, item.section ?? -1, item.id) !== undefined;
  }

  /** Dev-app ports recorded on items that are still in play (not landed, skipped or parked), except one item's own. */
  listLivetestPortsInUse(exceptItemId: string): number[] {
    return this.db
      .prepare(`
        SELECT livetest_port FROM plan_queue_items
        WHERE livetest_port IS NOT NULL AND id != ? AND state NOT IN ('landed', 'skipped', 'parked')
      `)
      .all<{ livetest_port: number }>(exceptItemId)
      .map((row) => row.livetest_port);
  }

  /** Parked or landed items that still record a worktree folder, across all runs. */
  /** Passed jobs set aside at landing, across every run: Harness retries these by itself (step 3.2). */
  listPassedLandingParks(): PlanQueueItem[] {
    // A cancelled run stays cancelled: its work waits for a person.
    return this.db.prepare(`SELECT item.* FROM plan_queue_items item JOIN plan_queue_runs run ON run.id = item.run_id
      WHERE item.state = 'parked' AND item.park_reason IN ('land-blocked', 'merge-conflict') AND run.status != 'cancelled'
      AND item.branch_name IS NOT NULL AND item.discarded_at IS NULL ORDER BY item.created_at, item.id`).all<ItemRow>().map(rowToItem)
      .filter(item => item.verdict?.verdict === 'PASS');
  }

  /** Landings Harness started by itself in runs that have ended, which restart recovery's pass over open runs misses. */
  listAutomaticLandingsInEndedRuns(): PlanQueueItem[] {
    return this.db.prepare(`SELECT item.* FROM plan_queue_items item JOIN plan_queue_runs run ON run.id = item.run_id
      WHERE item.state = 'landing' AND item.landing_automatic = 1 AND run.status NOT IN ${ACTIVE_RUN_STATUSES}`).all<ItemRow>().map(rowToItem);
  }

  /** Landings Harness started by itself that haven't finished. */
  countAutomaticLandings(): number {
    return this.db.prepare(`SELECT COUNT(*) AS count FROM plan_queue_items WHERE state = 'landing' AND landing_automatic = 1`).get<{ count: number }>()?.count ?? 0;
  }

  listItemsWithKeptFolders(): PlanQueueItem[] {
    return this.db
      .prepare(`
        SELECT * FROM plan_queue_items
        WHERE state IN ('parked', 'landed') AND worktree_path IS NOT NULL
        ORDER BY created_at, id
      `)
      .all<ItemRow>()
      .map(rowToItem);
  }

  /** Project folders that have a discarded job, which may hold a kept reference. */
  listFoldersWithDiscardedItems(): string[] {
    return this.db.prepare(`
      SELECT DISTINCT run.workspace_cwd AS folder FROM plan_queue_items item
      JOIN plan_queue_runs run ON run.id = item.run_id WHERE item.discarded_at IS NOT NULL
    `).all<{ folder: string }>().map(row => row.folder);
  }

  /** The path of every document any job has worked on, as each job recorded it. A ticket has no file. */
  listDocumentPaths(): string[] {
    return this.db.prepare("SELECT DISTINCT document_path FROM plan_queue_items WHERE source_kind IS NULL OR source_kind = 'markdown'")
      .all<{ document_path: string }>().map(row => row.document_path);
  }

  /** Folders where updates leave recovery copies: those of every document any job has worked on, and of its linked spec. A ticket has no file. */
  listDocumentFolders(): string[] {
    return [...new Set(this.listDocumentPaths().flatMap((file) => [file, ...linkedSpecPaths(file)].map(entry => path.dirname(entry))))];
  }

  /** Every item that has ever been given a branch or worktree, across all runs. */
  listItemsWithGitOwnership(): PlanQueueItem[] {
    return this.db
      .prepare(`
        SELECT * FROM plan_queue_items
        WHERE branch_name IS NOT NULL OR worktree_path IS NOT NULL
        ORDER BY created_at, id
      `)
      .all<ItemRow>()
      .map(rowToItem);
  }

  findItemByInstance(instanceId: string): PlanQueueItem | null {
    const row = this.db
      .prepare(`
        SELECT * FROM plan_queue_items
        WHERE worker_instance_id = ? OR verifier_instance_id = ?
        ORDER BY updated_at DESC LIMIT 1
      `)
      .get<ItemRow>(instanceId, instanceId);
    return row ? rowToItem(row) : null;
  }
}

/** Keep bounded, monotonic recovery evidence using the existing persisted field. */
export function preserveRecoveryReceipts(previous: string | null, next: string | null): string | null {
  const receiptPattern = /^Orphan checkout (retained at|recovery location:) ([^\r\n]+)$/;
  const locations = new Map<string, boolean>();
  for (const detail of [previous, next]) {
    for (const line of (detail ?? '').split('\n')) {
      const receipt = receiptPattern.exec(line);
      if (receipt) locations.set(receipt[2]!, locations.get(receipt[2]!) === true || receipt[1] === 'retained at');
    }
  }
  if (!locations.size) return next;
  const receipts = [...locations].map(([location, retained]) =>
    `Orphan checkout ${retained ? 'retained at' : 'recovery location:'} ${location}\n`).join('');
  // Refuse before any quarantine move if evidence itself no longer fits the
  // DTO's limit; never silently trim a location to make another save succeed.
  if (receipts.length > 8000) throw new Error('Recovery receipts exceed the queue detail limit; retained locations were not changed');
  const notes = (next ?? '').split('\n').filter((line) => !receiptPattern.test(line)).join('\n');
  return receipts + notes.slice(0, 8000 - receipts.length);
}

function rowToRun(row: RunRow): PlanQueueRun {
  const { routing, ...stored } = JSON.parse(row.config_json) as Partial<Omit<PlanQueueRunConfig, 'routing'>> & { routing?: StoredPlanQueueRouting };
  return {
    ...(row.tokens || row.cost_usd || row.exact_cost_usd ? { spend: { tokens: row.tokens, costUsd: row.cost_usd, exactUsd: row.exact_cost_usd, ...(row.unpriced_tokens ? { unpricedTokens: row.unpriced_tokens } : {}) } } : {}),
    ...(row.hold_reason ? { holdReason: row.hold_reason } : {}),
    id: row.id,
    parentInstanceId: row.parent_instance_id,
    parentHistoryThreadId: row.parent_history_thread_id ?? null,
    kind: row.kind as PlanQueueKind,
    workspaceCwd: row.workspace_cwd,
    status: row.status as PlanQueueRunStatus,
    // Defaults first, so a config stored before a field existed still reads whole.
    config: {
      ...DEFAULT_PLAN_QUEUE_CONFIG[row.kind as PlanQueueKind],
      ...stored,
      checkBatchSize: stored.checkBatchSize ?? 1,
      ...(routing ? { routing: upgradePlanQueueRouting(routing) } : {}),
    },
    relaxation: row.relaxation_json
      ? (JSON.parse(row.relaxation_json) as PlanQueueRelaxationSnapshot)
      : null,
    ...readRunWorker(row),
    startedAt: row.started_at,
    endedAt: row.ended_at,
  };
}

/** Runs already logged as moved off the removed Gemini CLI, so a run read many times logs once. */
const loggedRetiredProviderRuns = new Set<string>();

/**
 * The run's worker. An unfinished run starts its next jobs with it, so one saved with the removed Gemini CLI reads as
 * Antigravity; a finished run is a record and keeps what it said.
 */
function readRunWorker(row: RunRow): Pick<PlanQueueRun, 'workerProvider' | 'workerModel'> {
  const saved = { workerProvider: row.worker_provider, workerModel: row.worker_model };
  if (!isRetiredGeminiProviderId(row.worker_provider) || (row.status !== 'running' && row.status !== 'paused')) return saved;
  if (!loggedRetiredProviderRuns.has(row.id)) {
    loggedRetiredProviderRuns.add(row.id);
    logger.info('Plan Queue run saved with the removed Gemini CLI now uses Antigravity', { runId: row.id });
  }
  return { workerProvider: migrateRetiredProviderChoice(row.worker_provider), workerModel: null };
}
