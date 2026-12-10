import type { SqliteDriver } from '../db/sqlite-driver';

/**
 * How each reviewer provider has been starting: failures in a row, when it was left out, when it was last tried while
 * out, and whether it is held out until James puts it back. A provider with no row has started fine.
 */
export const PLAN_QUEUE_CHECKER_HEALTH_MIGRATION = {
  version: 67,
  name: '067_plan_queue_checker_health',
  up: (db: SqliteDriver) => {
    db.exec(`CREATE TABLE IF NOT EXISTS plan_queue_checker_health (
      provider TEXT PRIMARY KEY,
      failed_starts INTEGER NOT NULL DEFAULT 0,
      out_since INTEGER,
      last_trial_at INTEGER,
      held INTEGER NOT NULL DEFAULT 0
    );`);
  },
};
