import type { SqliteDriver } from '../db/sqlite-driver';

/**
 * Marks the one whole-plan job a plan gets when none of its steps is left to run (`closeIt`): it confirms the plan
 * against the base branch and closes it, where an ordinary job builds. Existing jobs are not close-out jobs.
 */
export const PLAN_QUEUE_CLOSE_IT_MIGRATION = {
  version: 65,
  name: '065_plan_queue_item_close_it',
  up: (db: SqliteDriver) => {
    if (!db.prepare('PRAGMA table_info(plan_queue_items)').all<{ name: string }>().some(column => column.name === 'close_it')) {
      db.exec('ALTER TABLE plan_queue_items ADD COLUMN close_it INTEGER NOT NULL DEFAULT 0;');
    }
  },
};
