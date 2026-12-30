import type { SqliteDriver } from '../db/sqlite-driver';
import type { AutomationRun, AutomationSchedule } from '../../shared/types/automation.types';
import { readRunFacts } from './automation-run-facts';
import { isMailRun } from './automation-mail-rules';
import type { BoundedAutomationAction } from './automation-run-policy';
import { computeNextFireAt } from './automation-schedule';
import { MOVE_AFTER_QUIET_RUNS, QUIET_RUN_SQL, readModelMove, recordModelMoveOutcome, returnToOriginalModel } from './automation-model-move';

const QUIET_TOKENS_WINDOW_MS = 30 * 24 * 60 * 60_000;

export interface AutomationMonitorState {
  intervalMultiplier: number;
  quietRuns: number;
  modelHintDismissed: boolean;
  /** Processed tokens of the job's quiet runs in the last 30 days; set once ten quiet runs have happened in a row. */
  quietTokens?: number;
  modelMove?: 'moved' | 'returned';
}
interface MonitorRow {
  interval_multiplier: number;
  quiet_runs: number;
  model_hint_dismissed: number;
}
export function readMonitorState(db: SqliteDriver, id: string, now = Date.now()): AutomationMonitorState {
  const row = db.prepare('SELECT * FROM automation_monitor_state WHERE automation_id = ?').get<MonitorRow>(id);
  const quietRuns = row?.quiet_runs ?? 0;
  const state: AutomationMonitorState = { intervalMultiplier: row?.interval_multiplier ?? 1, quietRuns, modelHintDismissed: row?.model_hint_dismissed === 1 };
  if (quietRuns >= MOVE_AFTER_QUIET_RUNS) {
    state.quietTokens = db.prepare(`SELECT COALESCE(SUM(f.processed_tokens), 0) AS tokens FROM automation_runs r
      LEFT JOIN automation_run_facts f ON f.run_id = r.id WHERE r.automation_id = ? AND r.created_at >= ? AND ${QUIET_RUN_SQL}`)
      .get<{ tokens: number }>(id, now - QUIET_TOKENS_WINDOW_MS)!.tokens;
  }
  const move = readModelMove(db, id)?.state;
  if (move) state.modelMove = move;
  return state;
}
export function dismissMonitorHint(db: SqliteDriver, id: string): void {
  db.prepare(`INSERT INTO automation_monitor_state(automation_id, model_hint_dismissed) VALUES (?, 1)
    ON CONFLICT(automation_id) DO UPDATE SET model_hint_dismissed = 1`).run(id);
}
/** An email starts the job from now on, so nothing learnt from its repeating runs applies: not how often to check, nor a cheaper model. */
export function endMonitoring(db: SqliteDriver, automationId: string, now: number): void {
  db.prepare('UPDATE automation_monitor_state SET interval_multiplier = 1, quiet_runs = 0 WHERE automation_id = ?').run(automationId);
  returnToOriginalModel(db, automationId, now);
}
/**
 * Called when a run reaches a terminal state. Keeps the job's quiet streak and, for a job that opted in to
 * `slowWhenUnchanged`, how many times less often it is checked: 1 after one quiet run, 2 after two, 4 after three
 * or more, back to 1 as soon as a run is not quiet. It also moves a job to a cheaper model after ten small quiet runs,
 * counts a moved job's runs, and puts the model back when a scheduled run reports something (`automation-model-move.ts`).
 */
export function recordMonitorOutcome(db: SqliteDriver, run: AutomationRun, now: number,
  options: { quietReply?: boolean; partial?: boolean } = {}): void {
  // A skipped run (a built-in test found nothing, or a missed run recorded) asked the model nothing:
  // it neither adds to nor breaks the quiet streak.
  if (run.status === 'skipped') return;
  const row = db.prepare(`SELECT action_json, schedule_json, json_extract(trigger_json, '$.kind') AS started_by FROM automations WHERE id = ?`)
    .get<{ action_json: string; schedule_json: string; started_by: string }>(run.automationId);
  if (!row) return;
  // An email started this run, or starts the job now. Its schedule is unused, and each email is new work whatever the last one needed.
  if (row.started_by === 'mail' || isMailRun(run)) return;
  const previous = db.prepare('SELECT quiet_runs FROM automation_monitor_state WHERE automation_id = ?').get<{ quiet_runs: number }>(run.automationId);
  const result = readRunFacts(db, run.id).result;
  // A run stopped at its token limit is never quiet, even if it had already reported `no_change`.
  const quiet = run.status === 'succeeded' && !options.partial && (options.quietReply === true || (result?.outcome === 'no_change' && !result.notify));
  const quietRuns = quiet ? (previous?.quiet_runs ?? 0) + 1 : 0;
  const action = JSON.parse(row.action_json) as BoundedAutomationAction;
  const multiplier = action.slowWhenUnchanged && quiet ? Math.min(4, 2 ** Math.min(2, quietRuns - 1)) : 1;
  db.prepare(`INSERT INTO automation_monitor_state(automation_id, interval_multiplier, quiet_runs)
    VALUES (?, ?, ?) ON CONFLICT(automation_id) DO UPDATE SET interval_multiplier = excluded.interval_multiplier,
      quiet_runs = excluded.quiet_runs`)
    .run(run.automationId, multiplier, quietRuns);
  recordModelMoveOutcome(db, run, { quiet, quietRuns, partial: options.partial === true }, now);
  const schedule = JSON.parse(row.schedule_json) as AutomationSchedule;
  if (action.slowWhenUnchanged && schedule.type === 'cron' && run.status === 'succeeded') {
    let next = computeNextFireAt(schedule, now);
    for (let occurrence = 1; occurrence < multiplier && next !== null; occurrence++) next = computeNextFireAt(schedule, next);
    db.prepare(`UPDATE automations SET next_fire_at = ? WHERE id = ? AND enabled = 1 AND active = 1`)
      .run(next, run.automationId);
  }
}
