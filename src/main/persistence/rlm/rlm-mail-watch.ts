import type { Migration } from './rlm-types';

/**
 * Central email watching. Message identities are keyed fingerprints; filters, reading positions and message handles are
 * encrypted before they reach these tables. No subject, address, snippet or body is ever stored.
 *
 * `mail_started_jobs` keeps how a job was set to run before an email started it, so that ending the rule puts it back.
 *
 * `remote_*` columns are used on a computer whose folders are read by the home base: its rows mirror the home base's.
 */
export const MAIL_WATCH_MIGRATION: Migration = {
  name: '092_mail_watch',
  up: `
    CREATE TABLE mail_watch_keys (
      name TEXT PRIMARY KEY,
      value_enc TEXT NOT NULL
    );
    CREATE TABLE mail_sources (
      id TEXT PRIMARY KEY,
      provider TEXT NOT NULL CHECK (provider IN ('graph', 'imap')),
      connector_id TEXT NOT NULL,
      account_key TEXT NOT NULL,
      mailbox_fp TEXT NOT NULL,
      folder_id TEXT NOT NULL,
      label TEXT NOT NULL,
      mode TEXT NOT NULL DEFAULT 'off' CHECK (mode IN ('off', 'trial', 'live')),
      paused INTEGER NOT NULL DEFAULT 0,
      grant_version INTEGER NOT NULL DEFAULT 1,
      seen_generation INTEGER NOT NULL DEFAULT 1,
      position_enc TEXT,
      position_rev INTEGER NOT NULL DEFAULT 0,
      completed_position_enc TEXT,
      baseline_at INTEGER,
      covered_through INTEGER,
      round_started_at INTEGER,
      resync_before INTEGER,
      last_attempt_at INTEGER,
      health TEXT NOT NULL DEFAULT 'starting',
      health_reason TEXT,
      failures INTEGER NOT NULL DEFAULT 0,
      retry_at INTEGER,
      failed_since INTEGER,
      needed_since INTEGER,
      last_recovery_ms INTEGER,
      gap_at INTEGER,
      remote_ref TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      UNIQUE (mailbox_fp, folder_id)
    );
    CREATE TABLE mail_watches (
      id TEXT PRIMARY KEY,
      source_id TEXT NOT NULL REFERENCES mail_sources(id) ON DELETE CASCADE,
      owner_kind TEXT NOT NULL,
      owner_key TEXT NOT NULL,
      instance_id TEXT,
      request_key TEXT NOT NULL,
      request_fp TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1,
      route TEXT NOT NULL CHECK (route IN ('wait', 'project', 'digest')),
      purpose TEXT NOT NULL,
      job_id TEXT,
      rule_enc TEXT,
      starts_at INTEGER NOT NULL,
      expires_at INTEGER,
      fast_until INTEGER,
      look_back_pending INTEGER NOT NULL DEFAULT 0,
      paused INTEGER NOT NULL DEFAULT 0,
      moved_on INTEGER NOT NULL DEFAULT 0,
      skip_when_empty INTEGER NOT NULL DEFAULT 0,
      withheld INTEGER NOT NULL DEFAULT 0,
      state TEXT NOT NULL,
      end_reason TEXT,
      remote_watch_id TEXT,
      remote_end_pending INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      UNIQUE (owner_key, request_key)
    );
    CREATE INDEX idx_mail_watches_active ON mail_watches(source_id, state);
    CREATE TABLE mail_device_grants (
      device_id TEXT NOT NULL,
      source_id TEXT NOT NULL REFERENCES mail_sources(id) ON DELETE CASCADE,
      granted_at INTEGER NOT NULL,
      PRIMARY KEY (device_id, source_id)
    );
    CREATE TABLE mail_seen (
      source_id TEXT NOT NULL REFERENCES mail_sources(id) ON DELETE CASCADE,
      generation INTEGER NOT NULL,
      message_fp TEXT NOT NULL,
      first_seen_at INTEGER NOT NULL,
      PRIMARY KEY (source_id, generation, message_fp)
    ) WITHOUT ROWID;
    CREATE INDEX idx_mail_seen_time ON mail_seen(first_seen_at);
    CREATE TABLE mail_deliveries (
      id TEXT PRIMARY KEY,
      watch_id TEXT NOT NULL REFERENCES mail_watches(id) ON DELETE CASCADE,
      message_fp TEXT NOT NULL,
      purpose TEXT NOT NULL,
      message_enc TEXT,
      copy_fp TEXT,
      case_fp TEXT,
      batch_id TEXT,
      state TEXT NOT NULL,
      reason TEXT,
      candidates_json TEXT,
      owned_elsewhere INTEGER NOT NULL DEFAULT 0,
      received_at INTEGER,
      due_at INTEGER NOT NULL,
      attempt INTEGER NOT NULL DEFAULT 0,
      lease_id TEXT,
      lease_until INTEGER,
      dispatched_at INTEGER,
      run_id TEXT,
      outcome TEXT,
      outcome_run_id TEXT,
      remote_id TEXT,
      remote_batch_id TEXT,
      remote_confirmed INTEGER NOT NULL DEFAULT 0,
      remote_outcome TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      UNIQUE (watch_id, message_fp, purpose)
    );
    CREATE INDEX idx_mail_deliveries_due ON mail_deliveries(state, due_at);
    CREATE INDEX idx_mail_deliveries_copy ON mail_deliveries(copy_fp) WHERE copy_fp IS NOT NULL;
    CREATE INDEX idx_mail_deliveries_batch ON mail_deliveries(batch_id);
    CREATE TABLE mail_cases (
      job_id TEXT NOT NULL,
      case_fp TEXT NOT NULL,
      watch_id TEXT NOT NULL REFERENCES mail_watches(id) ON DELETE CASCADE,
      active_batch_id TEXT,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (job_id, case_fp)
    );
    CREATE TABLE mail_counts (
      name TEXT PRIMARY KEY,
      value INTEGER NOT NULL
    );
    CREATE TABLE mail_started_jobs (
      job_id TEXT PRIMARY KEY REFERENCES automations(id) ON DELETE CASCADE,
      schedule_type TEXT NOT NULL,
      schedule_json TEXT NOT NULL,
      concurrency_policy TEXT NOT NULL,
      missed_run_policy TEXT NOT NULL
    );
    CREATE TABLE mail_reviews (
      run_id TEXT PRIMARY KEY,
      job_id TEXT NOT NULL,
      cutoff_at INTEGER NOT NULL,
      coverage_json TEXT NOT NULL,
      settled INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );
  `,
  down: `DROP TABLE mail_started_jobs; DROP TABLE mail_counts; DROP TABLE mail_reviews; DROP TABLE mail_cases; DROP TABLE mail_deliveries; DROP TABLE mail_seen; DROP TABLE mail_device_grants; DROP TABLE mail_watches;
    DROP TABLE mail_sources; DROP TABLE mail_watch_keys;`,
};
