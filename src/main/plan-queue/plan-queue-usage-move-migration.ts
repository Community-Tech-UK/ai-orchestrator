import type { SqliteDriver } from '../db/sqlite-driver';

/**
 * Where a job goes once it has waited two hours for usage on its provider (`usageMove`): a worker's new route, and the
 * checker providers its review stays off. Existing jobs have no move.
 */
export const PLAN_QUEUE_USAGE_MOVE_MIGRATION = {
  version: 66,
  name: '066_plan_queue_item_usage_move',
  up: (db: SqliteDriver) => {
    if (!db.prepare('PRAGMA table_info(plan_queue_items)').all<{ name: string }>().some(column => column.name === 'usage_move_json')) {
      db.exec('ALTER TABLE plan_queue_items ADD COLUMN usage_move_json TEXT;');
    }
  },
};
