/**
 * Migration 061: the spare-time claim and outbox tables (step 4 of the spare-time Linear approval plan).
 *
 * `spare_time_claims` holds one row per Linear ticket and attempt: which ticket Harness took up, on which account, in which
 * run, and how it ended. It does not schedule or police anything; the Plan Queue owns the work.
 *
 * `spare_time_outbox` holds every Linear write Harness means to make (a status move or a comment), recorded in the same
 * transaction as the event it describes and sent later, in order per ticket, so a restart never posts twice and a write
 * missed while Linear was unreachable is sent afterwards. A row carries no ticket text: the comment text is Harness's own
 * fixed wording (`spare-time-comments.ts`). `allowed_status_ids_json` lists the statuses the ticket may be in for a move
 * to be made; `fallback_comment` is posted instead when it is in any other one.
 */
export const SPARE_TIME_CLAIM_MIGRATION = {
  version: 61,
  name: '061_spare_time_claims_and_outbox',
  up: `
    CREATE TABLE spare_time_claims (
      id TEXT PRIMARY KEY,
      linear_id TEXT NOT NULL,
      identifier TEXT NOT NULL,
      attempt INTEGER NOT NULL,
      team_id TEXT NOT NULL,
      project_id TEXT,
      priority INTEGER NOT NULL,
      provider TEXT NOT NULL,
      account_profile_id TEXT NOT NULL,
      run_id TEXT NOT NULL,
      item_id TEXT NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('running', 'landed', 'handed-back')),
      reason TEXT,
      last_set_status_id TEXT NOT NULL,
      claimed_at INTEGER NOT NULL,
      finished_at INTEGER,
      updated_at INTEGER NOT NULL,
      UNIQUE (linear_id, attempt)
    );
    CREATE UNIQUE INDEX idx_spare_time_claims_running ON spare_time_claims(linear_id) WHERE state = 'running';
    CREATE INDEX idx_spare_time_claims_item ON spare_time_claims(item_id);
    CREATE TABLE spare_time_outbox (
      id TEXT PRIMARY KEY,
      claim_id TEXT NOT NULL REFERENCES spare_time_claims(id),
      linear_id TEXT NOT NULL,
      identifier TEXT NOT NULL,
      team_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      op TEXT NOT NULL CHECK (op IN ('move', 'comment')),
      target_status_id TEXT,
      allowed_status_ids_json TEXT,
      comment_text TEXT,
      fallback_comment TEXT,
      after_move_id TEXT,
      state TEXT NOT NULL CHECK (state IN ('pending', 'sending', 'sent', 'dropped')),
      attempts INTEGER NOT NULL DEFAULT 0,
      next_try_at INTEGER NOT NULL,
      result TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      UNIQUE (linear_id, seq),
      CHECK (op <> 'move' OR (target_status_id IS NOT NULL AND allowed_status_ids_json IS NOT NULL AND fallback_comment IS NOT NULL)),
      CHECK (op <> 'comment' OR comment_text IS NOT NULL)
    );
    CREATE INDEX idx_spare_time_outbox_open ON spare_time_outbox(linear_id, seq) WHERE state IN ('pending', 'sending');
  `,
};
