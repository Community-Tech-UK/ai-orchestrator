import type { Migration } from './rlm-types';

/** When a repeating job's fifth failure in a row started its 14-day grace period; null when it is not in grace. */
export const AUTOMATION_FAILURE_GRACE_MIGRATION: Migration = {
  name: '087_automation_failure_grace',
  up: 'ALTER TABLE automations ADD COLUMN failure_grace_started_at INTEGER;',
  down: 'ALTER TABLE automations DROP COLUMN failure_grace_started_at;',
};
