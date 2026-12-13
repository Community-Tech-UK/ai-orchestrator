import type { Migration } from './rlm-types';

/**
 * The permission mode (auto-approve on or off) a session had when Pause for restart recorded it, so Resume reopens it
 * the same way. Rows from earlier pauses have no recorded mode and stay NULL, which reopens them under the default.
 */
export const GLOBAL_PAUSE_ENTRY_YOLO_MIGRATION: Migration = {
  name: '090_global_pause_entry_yolo',
  up: `ALTER TABLE global_pause_entries ADD COLUMN yolo_mode INTEGER;`,
  down: `ALTER TABLE global_pause_entries DROP COLUMN yolo_mode;`,
};
