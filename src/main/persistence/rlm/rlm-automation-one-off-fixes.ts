import type { Migration } from './rlm-types';

/** Names of one-time data fixes already applied, so each runs once on the first start after an update. */
export const AUTOMATION_ONE_OFF_FIXES_MIGRATION: Migration = {
  name: '088_automation_one_off_fixes',
  up: 'CREATE TABLE automation_one_off_fixes (name TEXT PRIMARY KEY, applied_at INTEGER NOT NULL);',
  down: 'DROP TABLE automation_one_off_fixes;',
};
