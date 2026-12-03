/**
 * Migration 060: the "Spare time" ticket table (step 4 of the spare weekly usage plan).
 *
 * One row per Linear ticket James has confirmed, keyed on the Linear id. It is its own table, not columns on
 * `plan_queue_items`: a spare job is not a queue item, and the brief kept here is other people's text that the queue's
 * status, page and phone views must never be sent. `approved_brief` is empty once the ticket is done or removed; the
 * title, the hash, the times and the result stay. `provider` and `account_profile_id` name the account the job runs on;
 * the same account id under two providers is two accounts, so they are always read together.
 */
export const SPARE_TIME_TICKET_MIGRATION = {
  version: 60,
  name: '060_spare_time_tickets',
  up: `
    CREATE TABLE spare_time_tickets (
      linear_id TEXT PRIMARY KEY,
      identifier TEXT NOT NULL,
      address TEXT NOT NULL,
      team_id TEXT NOT NULL,
      project_id TEXT,
      priority INTEGER NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('confirmed', 'running', 'done', 'changed', 'stopped', 'removed')),
      approved_title TEXT NOT NULL,
      approved_brief TEXT,
      approved_hash TEXT NOT NULL,
      approved_at INTEGER NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      last_stop_reason TEXT,
      automation_id TEXT,
      run_id TEXT,
      instance_id TEXT,
      provider TEXT,
      account_profile_id TEXT,
      started_at INTEGER,
      finished_at INTEGER,
      result_text TEXT,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX idx_spare_time_tickets_state ON spare_time_tickets(state);
  `,
};
