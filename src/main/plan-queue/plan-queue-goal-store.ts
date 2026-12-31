/**
 * The queue's record of goals and their rounds (migration 074), reached as `PlanQueueStore.goals`.
 *
 * A stored value that does not parse throws rather than reading as a default: a goal whose finish test silently went
 * missing would look like one that never had a test. Writes parse too, so a bad value fails where it is made.
 */
import { z } from 'zod';
import {
  PlanQueueGoalCheckResultSchema,
  PlanQueueGoalFinishTestSchema,
  PlanQueueGoalKindSchema,
  PlanQueueGoalNumberSchema,
  PlanQueueGoalStartedBySchema,
  PlanQueueGoalStateSchema,
  type PlanQueueGoalCheckResult,
  type PlanQueueGoalFinishTest,
  type PlanQueueGoalKind,
  type PlanQueueGoalNumber,
  type PlanQueueGoalStartedBy,
  type PlanQueueGoalState,
} from '@contracts/schemas/plan-queue';
import type { SqliteDriver } from '../db/sqlite-driver';
import type { PlanQueueWorkerSession } from './plan-queue.types';

const RoundStateSchema = z.enum(['running', 'kept', 'dropped']);
const ResultsSchema = z.array(PlanQueueGoalCheckResultSchema);
const ChangedFilesSchema = z.array(z.string());
const WorkerSessionSchema: z.ZodType<PlanQueueWorkerSession> = z.object({
  provider: z.string(),
  model: z.string().nullable(),
  accountProfileId: z.string().nullable(),
  providerSessionId: z.string(),
  workingDirectory: z.string(),
  recordedAt: z.number(),
});

export type PlanQueueGoalRoundState = z.infer<typeof RoundStateSchema>;

export interface PlanQueueGoal {
  id: string;
  runId: string;
  repoRoot: string;
  title: string;
  objective: string;
  kind: PlanQueueGoalKind;
  state: PlanQueueGoalState;
  startedBy: PlanQueueGoalStartedBy;
  finishTest: PlanQueueGoalFinishTest | null;
  finishTestFixedAt: number | null;
  number: PlanQueueGoalNumber | null;
  startNumber: number | null;
  bestNumber: number | null;
  maxRounds: number;
  notes: string;
  outcome: string | null;
  heldWhy: string | null;
  standingKey: string | null;
  workerSession: PlanQueueWorkerSession | null;
  wakeRound: number;
  createdAt: number;
  updatedAt: number;
  endedAt: number | null;
}

export interface PlanQueueGoalRound {
  goalId: string;
  round: number;
  itemId: string;
  state: PlanQueueGoalRoundState;
  results: PlanQueueGoalCheckResult[] | null;
  passing: number | null;
  ofChecks: number | null;
  number: number | null;
  goalMet: boolean | null;
  testMissingAsked: boolean;
  blockLooks: number;
  ownFolder: boolean;
  summary: string | null;
  changedLines: number | null;
  changedFiles: string[] | null;
  createdAt: number;
  endedAt: number | null;
}

interface GoalRow {
  id: string; run_id: string; repo_root: string; title: string; objective: string;
  kind: string; state: string; started_by: string;
  finish_test_json: string | null; finish_test_fixed_at: number | null;
  number_json: string | null; start_number: number | null; best_number: number | null;
  max_rounds: number; notes: string;
  outcome: string | null; held_why: string | null; standing_key: string | null; worker_session_json: string | null;
  wake_round: number; created_at: number; updated_at: number; ended_at: number | null;
}

interface RoundRow {
  goal_id: string; round: number; item_id: string; state: string;
  results_json: string | null; passing: number | null; of_checks: number | null; number: number | null; goal_met: number | null;
  test_missing_asked: number; block_looks: number; own_folder: number;
  summary: string | null; changed_lines: number | null; changed_files_json: string | null;
  created_at: number; ended_at: number | null;
}

export class PlanQueueGoalStore {
  constructor(private readonly db: SqliteDriver, private readonly now: () => number = Date.now) {}

  get(goalId: string): PlanQueueGoal | null {
    const row = this.db.prepare('SELECT * FROM plan_queue_goals WHERE id = ?').get<GoalRow>(goalId);
    return row ? rowToGoal(row) : null;
  }

  byRun(runId: string): PlanQueueGoal | null {
    const row = this.db.prepare('SELECT * FROM plan_queue_goals WHERE run_id = ?').get<GoalRow>(runId);
    return row ? rowToGoal(row) : null;
  }

  byStandingKey(standingKey: string): PlanQueueGoal | null {
    const row = this.db.prepare('SELECT * FROM plan_queue_goals WHERE standing_key = ?').get<GoalRow>(standingKey);
    return row ? rowToGoal(row) : null;
  }

  /** Oldest first. */
  list(filter: { repoRoot?: string; states?: readonly PlanQueueGoalState[] } = {}): PlanQueueGoal[] {
    const where: string[] = [];
    const values: string[] = [];
    if (filter.repoRoot !== undefined) { where.push('repo_root = ?'); values.push(filter.repoRoot); }
    if (filter.states) {
      where.push(`state IN (${filter.states.map(() => '?').join(', ')})`);
      values.push(...filter.states);
    }
    return this.db
      .prepare(`SELECT * FROM plan_queue_goals ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at, id`)
      .all<GoalRow>(...values)
      .map(rowToGoal);
  }

  rounds(goalId: string): PlanQueueGoalRound[] {
    return this.db.prepare('SELECT * FROM plan_queue_goal_rounds WHERE goal_id = ? ORDER BY round')
      .all<RoundRow>(goalId).map(rowToRound);
  }

  roundByItem(itemId: string): PlanQueueGoalRound | null {
    const row = this.db.prepare('SELECT * FROM plan_queue_goal_rounds WHERE item_id = ?').get<RoundRow>(itemId);
    return row ? rowToRound(row) : null;
  }

  insert(goal: PlanQueueGoal): void {
    this.insertRow('plan_queue_goals', goalColumns(goal));
  }

  /** Stamps `updatedAt` unless the patch sets it. */
  update(goalId: string, patch: Partial<Omit<PlanQueueGoal, 'id' | 'createdAt'>>): void {
    const goal = this.get(goalId);
    if (!goal) throw new Error(`No goal to update: ${goalId}`);
    const columns = goalColumns({ ...goal, updatedAt: this.now(), ...patch });
    this.db.prepare(`UPDATE plan_queue_goals SET ${assignments(columns)} WHERE id = ?`).run(...Object.values(columns), goalId);
  }

  insertRound(round: PlanQueueGoalRound): void {
    this.insertRow('plan_queue_goal_rounds', roundColumns(round));
  }

  updateRound(goalId: string, round: number, patch: Partial<Omit<PlanQueueGoalRound, 'goalId' | 'round'>>): void {
    const row = this.db.prepare('SELECT * FROM plan_queue_goal_rounds WHERE goal_id = ? AND round = ?')
      .get<RoundRow>(goalId, round);
    if (!row) throw new Error(`No round ${round} to update on goal ${goalId}`);
    const columns = roundColumns({ ...rowToRound(row), ...patch });
    this.db.prepare(`UPDATE plan_queue_goal_rounds SET ${assignments(columns)} WHERE goal_id = ? AND round = ?`)
      .run(...Object.values(columns), goalId, round);
  }

  private insertRow(table: string, columns: Record<string, unknown>): void {
    const names = Object.keys(columns);
    this.db.prepare(`INSERT INTO ${table} (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`)
      .run(...Object.values(columns));
  }
}

function assignments(columns: Record<string, unknown>): string {
  return Object.keys(columns).map(name => `${name} = ?`).join(', ');
}

function readJson<T>(schema: z.ZodType<T>, text: string | null): T | null {
  return text === null ? null : schema.parse(JSON.parse(text));
}

function writeJson<T>(schema: z.ZodType<T>, value: T | null): string | null {
  return value === null ? null : JSON.stringify(schema.parse(value));
}

function goalColumns(goal: PlanQueueGoal): Record<keyof GoalRow, unknown> {
  return {
    id: goal.id,
    run_id: goal.runId,
    repo_root: goal.repoRoot,
    title: goal.title,
    objective: goal.objective,
    kind: PlanQueueGoalKindSchema.parse(goal.kind),
    state: PlanQueueGoalStateSchema.parse(goal.state),
    started_by: PlanQueueGoalStartedBySchema.parse(goal.startedBy),
    finish_test_json: writeJson(PlanQueueGoalFinishTestSchema, goal.finishTest),
    finish_test_fixed_at: goal.finishTestFixedAt,
    number_json: writeJson(PlanQueueGoalNumberSchema, goal.number),
    start_number: goal.startNumber,
    best_number: goal.bestNumber,
    max_rounds: goal.maxRounds,
    notes: goal.notes,
    outcome: goal.outcome,
    held_why: goal.heldWhy,
    standing_key: goal.standingKey,
    worker_session_json: writeJson(WorkerSessionSchema, goal.workerSession),
    wake_round: goal.wakeRound,
    created_at: goal.createdAt,
    updated_at: goal.updatedAt,
    ended_at: goal.endedAt,
  };
}

function rowToGoal(row: GoalRow): PlanQueueGoal {
  return {
    id: row.id,
    runId: row.run_id,
    repoRoot: row.repo_root,
    title: row.title,
    objective: row.objective,
    kind: PlanQueueGoalKindSchema.parse(row.kind),
    state: PlanQueueGoalStateSchema.parse(row.state),
    startedBy: PlanQueueGoalStartedBySchema.parse(row.started_by),
    finishTest: readJson(PlanQueueGoalFinishTestSchema, row.finish_test_json),
    finishTestFixedAt: row.finish_test_fixed_at,
    number: readJson(PlanQueueGoalNumberSchema, row.number_json),
    startNumber: row.start_number,
    bestNumber: row.best_number,
    maxRounds: row.max_rounds,
    notes: row.notes,
    outcome: row.outcome,
    heldWhy: row.held_why,
    standingKey: row.standing_key,
    workerSession: readJson(WorkerSessionSchema, row.worker_session_json),
    wakeRound: row.wake_round,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    endedAt: row.ended_at,
  };
}

function roundColumns(round: PlanQueueGoalRound): Record<keyof RoundRow, unknown> {
  return {
    goal_id: round.goalId,
    round: round.round,
    item_id: round.itemId,
    state: RoundStateSchema.parse(round.state),
    results_json: writeJson(ResultsSchema, round.results),
    passing: round.passing,
    of_checks: round.ofChecks,
    number: round.number,
    goal_met: round.goalMet === null ? null : Number(round.goalMet),
    test_missing_asked: Number(round.testMissingAsked),
    block_looks: round.blockLooks,
    own_folder: Number(round.ownFolder),
    summary: round.summary,
    changed_lines: round.changedLines,
    changed_files_json: writeJson(ChangedFilesSchema, round.changedFiles),
    created_at: round.createdAt,
    ended_at: round.endedAt,
  };
}

function rowToRound(row: RoundRow): PlanQueueGoalRound {
  return {
    goalId: row.goal_id,
    round: row.round,
    itemId: row.item_id,
    state: RoundStateSchema.parse(row.state),
    results: readJson(ResultsSchema, row.results_json),
    passing: row.passing,
    ofChecks: row.of_checks,
    number: row.number,
    goalMet: row.goal_met === null ? null : row.goal_met === 1,
    testMissingAsked: row.test_missing_asked === 1,
    blockLooks: row.block_looks,
    ownFolder: row.own_folder === 1,
    summary: row.summary,
    changedLines: row.changed_lines,
    changedFiles: readJson(ChangedFilesSchema, row.changed_files_json),
    createdAt: row.created_at,
    endedAt: row.ended_at,
  };
}
