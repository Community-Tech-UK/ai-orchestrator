/**
 * Plan Queue goals and their rounds (`plan-queue-goal-store.ts`). A round is one queue job; `wake_round` is the first
 * round of a standing goal's newest wake.
 */
export const PLAN_QUEUE_GOAL_MIGRATION = {
  version: 74,
  name: '074_plan_queue_goals',
  up: `
    CREATE TABLE plan_queue_goals (
      id TEXT PRIMARY KEY, run_id TEXT NOT NULL, repo_root TEXT NOT NULL,
      title TEXT NOT NULL, objective TEXT NOT NULL,
      kind TEXT NOT NULL, state TEXT NOT NULL, started_by TEXT NOT NULL,
      finish_test_json TEXT, finish_test_fixed_at INTEGER,
      number_json TEXT, start_number REAL, best_number REAL,
      max_rounds INTEGER NOT NULL, notes TEXT NOT NULL DEFAULT '',
      outcome TEXT, held_why TEXT, standing_key TEXT, worker_session_json TEXT,
      wake_round INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, ended_at INTEGER
    );
    CREATE INDEX plan_queue_goals_run ON plan_queue_goals(run_id);
    CREATE UNIQUE INDEX plan_queue_goals_standing ON plan_queue_goals(standing_key) WHERE standing_key IS NOT NULL;
    CREATE TABLE plan_queue_goal_rounds (
      goal_id TEXT NOT NULL, round INTEGER NOT NULL, item_id TEXT NOT NULL,
      state TEXT NOT NULL,
      results_json TEXT, passing INTEGER, of_checks INTEGER, number REAL, goal_met INTEGER,
      test_missing_asked INTEGER NOT NULL DEFAULT 0, block_looks INTEGER NOT NULL DEFAULT 0,
      own_folder INTEGER NOT NULL DEFAULT 0,
      summary TEXT, changed_lines INTEGER, changed_files_json TEXT,
      created_at INTEGER NOT NULL, ended_at INTEGER,
      PRIMARY KEY (goal_id, round)
    );
    CREATE INDEX plan_queue_goal_rounds_item ON plan_queue_goal_rounds(item_id);
  `,
};
