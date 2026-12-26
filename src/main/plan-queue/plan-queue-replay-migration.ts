import type { SqliteDriver } from '../db/sqlite-driver';

/**
 * The replay set: saved past jobs (cases), each weekly run of them and its results, and the small stored facts the
 * measuring jobs keep between runs.
 */
export const PLAN_QUEUE_REPLAY_MIGRATION = {
  version: 71,
  name: '071_plan_queue_replay',
  up: (db: SqliteDriver) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS plan_queue_replay_cases (
        id TEXT PRIMARY KEY,
        source_item_id TEXT NOT NULL UNIQUE,   -- no foreign key: a case outlives a discarded job
        role TEXT NOT NULL CHECK (role IN ('failure','control')),
        kind TEXT NOT NULL,                    -- the kind of mistake; '' for a control
        check_kind TEXT NOT NULL CHECK (check_kind IN ('review','gate','set-aside','none')),
        held_back INTEGER NOT NULL,            -- 1: never given to the improver
        status TEXT NOT NULL CHECK (status IN ('candidate','in-set','dropped')),
        document_path TEXT NOT NULL,           -- from the repository root
        section INTEGER,
        start_commit TEXT NOT NULL,
        plan_text TEXT NOT NULL,
        open_boxes_json TEXT NOT NULL,
        patch TEXT,                            -- start_commit to the reviewed commit; may be NULL
        findings_json TEXT NOT NULL,
        gate_command TEXT,
        receipts_json TEXT NOT NULL,           -- the checks Harness ran before the first review, as its Reviewer was shown them; '[]' for none
        outcome TEXT,                          -- how the job ended
        second_review TEXT CHECK (second_review IN ('passed','failed')),
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_replay_cases_role ON plan_queue_replay_cases(role, status, kind);
      CREATE TABLE IF NOT EXISTS plan_queue_replay_runs (
        id TEXT PRIMARY KEY,
        stage TEXT NOT NULL CHECK (stage IN ('review','first','fix')),
        arm TEXT NOT NULL,                     -- 'main', 'without:review-advice' or 'candidate:<change id>'
        fingerprint TEXT NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('running','finished','stopped','failed')),
        note TEXT,                             -- why it stopped or failed: a fixed code, never case text
        cases INTEGER NOT NULL DEFAULT 0,      -- how many cases the run was given
        tokens INTEGER NOT NULL DEFAULT 0,
        started_at INTEGER NOT NULL, ended_at INTEGER
      );
      CREATE TABLE IF NOT EXISTS plan_queue_replay_results (
        run_id TEXT NOT NULL REFERENCES plan_queue_replay_runs(id) ON DELETE CASCADE,
        case_id TEXT NOT NULL,
        good INTEGER,                          -- 1 good, 0 bad, NULL did not run
        verdict TEXT, tokens INTEGER NOT NULL DEFAULT 0,
        note TEXT,                             -- a fixed code
        PRIMARY KEY (run_id, case_id)
      );
      CREATE TABLE IF NOT EXISTS plan_queue_measure_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL);
    `);
  },
};
