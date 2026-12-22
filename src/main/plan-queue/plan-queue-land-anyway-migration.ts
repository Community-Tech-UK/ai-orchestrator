import type { SqliteDriver } from '../db/sqlite-driver';

/**
 * Who authorised a Land anyway that is still landing, and the stop it overrode (`landAnyway`), so a restart finishes it
 * as a Land anyway. Existing jobs have none.
 */
export const PLAN_QUEUE_LAND_ANYWAY_MIGRATION = {
  version: 68,
  name: '068_plan_queue_item_land_anyway',
  up: (db: SqliteDriver) => {
    db.exec('ALTER TABLE plan_queue_items ADD COLUMN land_anyway_json TEXT;');
  },
};
