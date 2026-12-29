import type { SqliteDriver } from '../db/sqlite-driver';
import type { AutomationAction, AutomationConfigSnapshot, AutomationReasoningEffort, AutomationRun, AutomationRunStatus, AutomationTrigger }
  from '../../shared/types/automation.types';
import { addNote, resolveOpenNotesOfKind } from './automation-notes';

/**
 * A repeating job on a dearer (Opus) model whose last ten runs all had nothing to report, and whose quiet runs are
 * small, is moved to a cheaper model by itself. One run in ten keeps the original model, and the first scheduled run
 * that reports something puts it back for good. A job is moved at most once. The row is in its own table
 * (`automation_model_moves`) so it survives an edit of the job's prompt or schedule.
 */
export const CHEAPER_MODEL = { model: 'sonnet', effort: 'low' } as const;
/** Quiet runs averaging under this many processed tokens count as small. */
export const SMALL_QUIET_RUN_TOKENS = 2_000_000;
export const MOVE_AFTER_QUIET_RUNS = 10;
/** Every this-many-th run of a moved job uses the original model. */
export const FULL_MODEL_EVERY = 10;

/** A succeeded run that was filed quiet or reported `no_change` without `notify` (the same line as the quiet-count backfill). */
export const QUIET_RUN_SQL = `r.status = 'succeeded' AND (COALESCE(r.outcome, '') = 'quiet'
  OR (COALESCE(json_extract(f.result_json, '$.outcome'), '') = 'no_change' AND COALESCE(json_extract(f.result_json, '$.notify'), 0) <> 1))`;

export interface ModelMoveRow { original_model: string; original_effort: string | null; state: 'moved' | 'returned'; runs_since: number }

export function readModelMove(db: SqliteDriver, automationId: string): ModelMoveRow | undefined {
  return db.prepare('SELECT original_model, original_effort, state, runs_since FROM automation_model_moves WHERE automation_id = ?')
    .get<ModelMoveRow>(automationId);
}

/** A pinned Opus job on Claude (or no provider) that is not a loop or a system-made job. */
export function isDearerModel(action: AutomationAction): boolean {
  return typeof action.model === 'string' && /opus/i.test(action.model)
    && (action.provider === undefined || action.provider === 'claude') && !action.loop && !action.systemAction;
}

/** The average processed tokens of this run and the nine quiet runs before it; null when none of them has a usage record. */
function averageQuietTokens(db: SqliteDriver, automationId: string, runId: string): number | null {
  const current = db.prepare('SELECT created_at, rowid AS seq FROM automation_runs WHERE id = ?').get<{ created_at: number; seq: number }>(runId);
  if (!current) return null;
  const earlier = db.prepare(`
    SELECT f.processed_tokens AS tokens FROM automation_runs r
    JOIN automation_run_facts f ON f.run_id = r.id
    WHERE r.automation_id = ? AND r.id <> ? AND (r.created_at < ? OR (r.created_at = ? AND r.rowid < ?)) AND ${QUIET_RUN_SQL}
    ORDER BY r.created_at DESC, r.rowid DESC LIMIT ${MOVE_AFTER_QUIET_RUNS - 1}
  `).all<{ tokens: number }>(automationId, runId, current.created_at, current.created_at, current.seq).map(row => row.tokens);
  const own = db.prepare('SELECT processed_tokens AS tokens FROM automation_run_facts WHERE run_id = ?').get<{ tokens: number }>(runId);
  const tokens = own ? [own.tokens, ...earlier] : earlier;
  return tokens.length === 0 ? null : tokens.reduce((sum, value) => sum + value, 0) / tokens.length;
}

/**
 * Called when `runId` (a quiet run) brought the job's quiet streak to ten. Moves an enabled repeating job that has
 * never been moved, runs on a dearer model and has small quiet runs, and adds one note saying so.
 */
export function moveToCheaperModel(db: SqliteDriver, automationId: string, runId: string, now: number): boolean {
  if (readModelMove(db, automationId)) return false;
  const job = db.prepare('SELECT name, enabled, schedule_json, action_json FROM automations WHERE id = ?')
    .get<{ name: string; enabled: number; schedule_json: string; action_json: string }>(automationId);
  if (!job || job.enabled !== 1 || (JSON.parse(job.schedule_json) as { type: string }).type !== 'cron') return false;
  const action = JSON.parse(job.action_json) as AutomationAction;
  // An agent has pinned the model and effort against its session's limits.
  if (action.executionAuthority || !isDearerModel(action)) return false;
  const average = averageQuietTokens(db, automationId, runId);
  if (average === null || average >= SMALL_QUIET_RUN_TOKENS) return false;
  db.prepare('UPDATE automations SET action_json = ?, updated_at = ? WHERE id = ?')
    .run(JSON.stringify({ ...action, model: CHEAPER_MODEL.model, reasoningEffort: CHEAPER_MODEL.effort }), now, automationId);
  db.prepare(`INSERT INTO automation_model_moves(automation_id, original_model, original_effort, state, moved_at, runs_since)
    VALUES (?, ?, ?, 'moved', ?, 0)`).run(automationId, action.model, action.reasoningEffort ?? null, now);
  addNote(db, automationId, 'model-moved',
    `${job.name} had nothing to report in its last ${MOVE_AFTER_QUIET_RUNS} runs, so Harness moved it from Opus to Sonnet at low effort to save tokens. `
    + 'One run in ten still uses Opus, and the first run that reports something puts it back.', now);
  return true;
}

/** Marks the move closed (the job is never moved again) and dismisses its note, leaving the job's model as it is. */
export function closeModelMove(db: SqliteDriver, automationId: string, now: number): void {
  db.prepare("UPDATE automation_model_moves SET state = 'returned' WHERE automation_id = ?").run(automationId);
  resolveOpenNotesOfKind(db, automationId, 'model-moved', now);
}

/** Puts back the model and effort the job had, unless the user has since chosen another, and closes the move. */
export function returnToOriginalModel(db: SqliteDriver, automationId: string, now: number): void {
  const move = readModelMove(db, automationId);
  if (move?.state !== 'moved') return;
  const row = db.prepare('SELECT action_json FROM automations WHERE id = ?').get<{ action_json: string }>(automationId);
  if (row) {
    const action = JSON.parse(row.action_json) as AutomationAction;
    if (action.model === CHEAPER_MODEL.model && action.reasoningEffort === CHEAPER_MODEL.effort) {
      const restored: AutomationAction = { ...action, model: move.original_model };
      if (move.original_effort === null) delete restored.reasoningEffort;
      else restored.reasoningEffort = move.original_effort as AutomationReasoningEffort;
      db.prepare('UPDATE automations SET action_json = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(restored), now, automationId);
    }
  }
  closeModelMove(db, automationId, now);
}

/**
 * What a finished (not skipped) run does to a job's move: the first scheduled run that succeeds, is not quiet and is
 * not partial puts the job back. A manual or webhook run is never taught the quiet line, so it says nothing about
 * whether the job found something. The one-in-ten count is kept when a run is created, not here (see
 * `withFullModelEveryTenth`), so queued runs that have not finished are counted too.
 */
export function recordModelMoveOutcome(db: SqliteDriver, run: AutomationRun, outcome: { quiet: boolean; quietRuns: number; partial: boolean }, now: number): void {
  const move = readModelMove(db, run.automationId);
  if (!move) {
    if (outcome.quiet && outcome.quietRuns >= MOVE_AFTER_QUIET_RUNS) moveToCheaperModel(db, run.automationId, run.id, now);
    return;
  }
  if (move.state !== 'moved') return;
  if ((run.trigger === 'scheduled' || run.trigger === 'catchUp') && run.status === 'succeeded' && !outcome.quiet && !outcome.partial) {
    returnToOriginalModel(db, run.automationId, now);
  }
}

/**
 * The snapshot for a new run of a moved job. Every scheduled or catch-up run that is really going to be made (not a
 * skipped one, not a retry of an earlier run) is counted here, when it is created, so runs queued behind a running one
 * still take their turn: the tenth uses the original model and effort and the other nine the cheaper one.
 */
export function withFullModelEveryTenth(
  db: SqliteDriver, snapshot: AutomationConfigSnapshot, automationId: string,
  run: { trigger: AutomationTrigger; status: AutomationRunStatus; attempt: number },
): AutomationConfigSnapshot {
  if ((run.trigger !== 'scheduled' && run.trigger !== 'catchUp') || run.status === 'skipped' || run.attempt > 1) return snapshot;
  const move = readModelMove(db, automationId);
  if (move?.state !== 'moved') return snapshot;
  const count = move.runs_since + 1;
  db.prepare('UPDATE automation_model_moves SET runs_since = ? WHERE automation_id = ?').run(count, automationId);
  if (count % FULL_MODEL_EVERY !== 0) return snapshot;
  const action: AutomationAction = { ...snapshot.action, model: move.original_model };
  if (move.original_effort === null) delete action.reasoningEffort;
  else action.reasoningEffort = move.original_effort as AutomationReasoningEffort;
  return { ...snapshot, action };
}
