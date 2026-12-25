import type { SqliteDriver } from '../db/sqlite-driver';

/** Queue migrations follow the last schema version already present on this checkout. */
export const PLAN_QUEUE_MIGRATIONS = [
  { version: 31, name: '031_plan_queue_history', up: `
    CREATE TABLE plan_queue_item_events (
      id TEXT PRIMARY KEY, item_id TEXT NOT NULL REFERENCES plan_queue_items(id) ON DELETE CASCADE,
      run_id TEXT NOT NULL, at INTEGER NOT NULL, from_state TEXT, to_state TEXT NOT NULL,
      reason TEXT, detail_head TEXT, round INTEGER NOT NULL, tokens INTEGER NOT NULL
    );
    CREATE INDEX idx_queue_events_item ON plan_queue_item_events(item_id, at);
    CREATE TABLE plan_queue_verdicts (
      id TEXT PRIMARY KEY, item_id TEXT NOT NULL REFERENCES plan_queue_items(id) ON DELETE CASCADE,
      run_id TEXT NOT NULL, round INTEGER NOT NULL, at INTEGER NOT NULL, verdict TEXT NOT NULL,
      findings_json TEXT NOT NULL, gates_json TEXT NOT NULL, not_checked_json TEXT NOT NULL,
      worktree_head TEXT, document_sha256 TEXT
    );
    CREATE INDEX idx_queue_verdicts_item ON plan_queue_verdicts(item_id, at);
    CREATE INDEX idx_queue_parked_doc ON plan_queue_items(document_path, state, updated_at DESC);
    CREATE TABLE plan_queue_item_pins (
      item_id TEXT PRIMARY KEY REFERENCES plan_queue_items(id) ON DELETE CASCADE,
      document_sha256 TEXT NOT NULL, document_bytes INTEGER NOT NULL,
      unchecked_json TEXT NOT NULL, recorded_at INTEGER NOT NULL
    );
    CREATE TABLE plan_queue_triage_decisions (
      document_sha256 TEXT PRIMARY KEY, decision_json TEXT NOT NULL, decided_at INTEGER NOT NULL
    );
  ` },
  { version: 32, name: '032_plan_queue_spend', up: `
    CREATE TABLE plan_queue_spend (
      id TEXT PRIMARY KEY, item_id TEXT REFERENCES plan_queue_items(id) ON DELETE CASCADE,
      run_id TEXT NOT NULL REFERENCES plan_queue_runs(id) ON DELETE CASCADE,
      role TEXT NOT NULL, round INTEGER, provider TEXT, model TEXT,
      processed INTEGER NOT NULL, output INTEGER NOT NULL, cost_usd REAL,
      cost_basis TEXT NOT NULL, created_at INTEGER NOT NULL
    );
    CREATE INDEX idx_queue_spend_run ON plan_queue_spend(run_id, created_at);
    ALTER TABLE plan_queue_items ADD COLUMN unpriced_tokens INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE plan_queue_runs ADD COLUMN unpriced_tokens INTEGER NOT NULL DEFAULT 0;
    UPDATE plan_queue_items SET unpriced_tokens = tokens WHERE cost_usd = 0 AND tokens > 0;
    UPDATE plan_queue_runs SET unpriced_tokens = tokens WHERE cost_usd = 0 AND tokens > 0;
  ` },
];

/**
 * Versions held for the Plan Queue autonomy-and-Linear programme (2026-11-03-plan-queue-autonomy-and-linear_plan.md,
 * "Migrations this programme adds"). Versions 40-43 are already taken (livetest port, base conflicts, the
 * legacy-history repair and the worker report), so the programme continues at 44. 44 (the source columns, step 6.2)
 * and 45 (landing wait, step 4.2) have landed and left this list, as 40, 41 and 43 did; a lower number can land after
 * a higher one.
 * When one of these lands, it must use exactly the
 * version and name listed here; a migration that needs a different shape takes the next free number after
 * the last entry and amends this list in the same change. Nothing else may use a number in this block.
 */
export const PLAN_QUEUE_RESERVED_MIGRATIONS = [
  { version: 46, name: '046_plan_queue_item_planning_file_hashes', purpose: 'moved planning-file hashes per path, as JSON (step 1.1)' },
  { version: 47, name: '047_plan_queue_item_worker_retry_backoff', purpose: 'persisted worker-retry backoff expiry (step 1.4), unless the restart counter covers it' },
  { version: 48, name: '048_plan_queue_item_linear_ticket', purpose: 'Linear item columns still to come (criteria snapshot, cursors, last status written); the ticket, approved text, held change and claim are in table 059' },
  { version: 49, name: '049_plan_queue_linear_tables', purpose: 'plan_queue_source_outbox and the per-run Linear cursor' },
] as const;

/**
 * Migration 058: finds a run's check executions without reading every queue event. The checks summary on each queue
 * change read all of them once per job in the run, which took seconds on a long history and froze the app.
 */
export const PLAN_QUEUE_CHECKLIST_EVENT_INDEX_MIGRATION = {
  version: 58,
  name: '058_plan_queue_checklist_event_index',
  up: `CREATE INDEX IF NOT EXISTS idx_queue_events_checklist ON plan_queue_item_events(reason) WHERE reason = 'checklist-run';`,
};

/**
 * The ticket text of a Linear run, one row per queue item (step 2 of the Linear discovery plan).
 *
 * It is its own table, not columns on `plan_queue_items`: the item row is what `plan_queue_status`, the Plan Queue
 * page and the phone are sent, so ticket text kept off it cannot leak through them. The row goes with its item.
 * `approved_text_json` is empty once the text has been cleared (`text_cleared_at` says when); the title, the hash and
 * the times stay.
 */
export const PLAN_QUEUE_LINEAR_TICKET_MIGRATION = {
  version: 59,
  name: '059_plan_queue_linear_tickets',
  up: `
    CREATE TABLE plan_queue_linear_tickets (
      item_id TEXT PRIMARY KEY REFERENCES plan_queue_items(id) ON DELETE CASCADE,
      linear_id TEXT NOT NULL,
      identifier TEXT NOT NULL,
      address TEXT NOT NULL,
      team_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      approved_title TEXT NOT NULL,
      approved_text_json TEXT,
      approved_hash TEXT NOT NULL,
      approved_at INTEGER NOT NULL,
      claimed_at INTEGER,
      open_ask_json TEXT,
      left_out_hash TEXT,
      text_cleared_at INTEGER
    );
    CREATE INDEX idx_queue_linear_tickets_linear_id ON plan_queue_linear_tickets(linear_id);
  `,
};

/** Migration 056: a job that runs on another computer records which one and the last commit both sides hold. */
export const PLAN_QUEUE_REMOTE_MIGRATION = {
  version: 56,
  name: '056_plan_queue_item_remote',
  up: (db: SqliteDriver): void => {
    if (!db.prepare('PRAGMA table_info(plan_queue_items)').all<{ name: string }>().some(column => column.name === 'remote_json')) db.exec('ALTER TABLE plan_queue_items ADD COLUMN remote_json TEXT;');
  },
};

/**
 * Migration 070: what Harness's automatic retries and the Set aside agent keep with a job (`autoRetries`), and when
 * Harness last started a Set aside agent in a folder.
 */
export const PLAN_QUEUE_AUTO_STATE_MIGRATION = {
  version: 70,
  name: '070_plan_queue_auto_state',
  up: (db: SqliteDriver): void => {
    if (!db.prepare('PRAGMA table_info(plan_queue_items)').all<{ name: string }>().some(column => column.name === 'auto_json')) db.exec('ALTER TABLE plan_queue_items ADD COLUMN auto_json TEXT;');
    db.exec('CREATE TABLE IF NOT EXISTS plan_queue_set_aside_starts (folder TEXT PRIMARY KEY, started_at INTEGER NOT NULL);');
  },
};

/**
 * Migration 040: the debugging port a livetest item's dev app uses, checked free when its worker starts and kept so a
 * restart or resume reuses it. A local build recorded this column at version 31 before Phase C took 31 for its history
 * tables, so this entry adopts that column when it is already there. It lives here, not in `loop-schema.ts`, to keep that
 * file under its line limit; the version, name and behaviour are unchanged.
 */
export const PLAN_QUEUE_LIVETEST_PORT_MIGRATION = {
  version: 40,
  name: '040_plan_queue_item_livetest_port',
  up: (db: SqliteDriver): void => {
    const existing = db.prepare('PRAGMA table_info(plan_queue_items)').all<{ name: string; type: string; notnull: number }>()
      .find(column => column.name === 'livetest_port');
    if (!existing) {
      db.exec('ALTER TABLE plan_queue_items ADD COLUMN livetest_port INTEGER;');
      return;
    }
    const legacy = db.prepare('SELECT name FROM loop_migrations WHERE version = 31').get<{ name: string }>();
    if (legacy?.name !== '031_plan_queue_item_livetest_port' || existing.type !== 'INTEGER' || existing.notnull !== 0) {
      throw new Error('The existing livetest_port column does not match the legacy queue migration');
    }
  },
};
