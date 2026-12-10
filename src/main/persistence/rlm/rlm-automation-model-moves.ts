import type { Migration } from './rlm-types';

/**
 * A job Harness moved to a cheaper model after ten quiet runs, with the model and effort it had. It is its own
 * table, not part of `automation_monitor_state`, because editing a job's prompt or schedule deletes that row and
 * a `returned` mark (a job is moved at most once) must survive the edit.
 */
export const AUTOMATION_MODEL_MOVES_MIGRATION: Migration = {
  name: '089_automation_model_moves',
  up: `
    CREATE TABLE automation_model_moves (
      automation_id TEXT PRIMARY KEY REFERENCES automations(id) ON DELETE CASCADE,
      original_model TEXT NOT NULL,
      original_effort TEXT,
      state TEXT NOT NULL CHECK (state IN ('moved', 'returned')),
      moved_at INTEGER NOT NULL,
      runs_since INTEGER NOT NULL DEFAULT 0
    );
  `,
  down: 'DROP TABLE automation_model_moves;',
};
