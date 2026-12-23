/**
 * The "Since you last looked" records: when James last looked (one row), and the lines other parts of Harness add.
 *
 * The index serves the "jobs that landed since then" read. It holds only real state changes: over every row, SQLite
 * prefers it to `idx_queue_events_item` for the queue's one-job reads (`item_id = ? AND to_state = 'parked'`), which
 * would then read that state's whole history once per job. A read uses it only when it says `from_state IS NOT to_state`.
 */
export const SINCE_LAST_LOOKED_MIGRATION = {
  version: 69,
  name: '069_since_last_looked',
  up: `
    CREATE TABLE since_last_looked_state (id INTEGER PRIMARY KEY CHECK (id = 1), looked_at INTEGER NOT NULL);
    CREATE TABLE since_last_looked_lines (key TEXT PRIMARY KEY, at INTEGER NOT NULL, added_at INTEGER NOT NULL, text TEXT NOT NULL, route TEXT, link_label TEXT);
    CREATE INDEX IF NOT EXISTS idx_queue_events_to_state_at ON plan_queue_item_events(to_state, at) WHERE from_state IS NOT to_state;
  `,
};
