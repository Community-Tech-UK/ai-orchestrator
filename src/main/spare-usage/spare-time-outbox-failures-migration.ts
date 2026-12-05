/**
 * Migration 063: counts how often a spare-time outbox write failed.
 *
 * `attempts` only counts calls that were really made (the row was marked `sending`), so a ticket whose status could not be
 * read never reached it. `failures` counts every failed try, which is what lets the sender give up on a write that keeps
 * failing (`OUTBOX_MAX_FAILURES`) instead of retrying it for ever. Rows already saved start at zero.
 */
export const SPARE_TIME_OUTBOX_FAILURES_MIGRATION = {
  version: 63,
  name: '063_spare_time_outbox_failures',
  up: 'ALTER TABLE spare_time_outbox ADD COLUMN failures INTEGER NOT NULL DEFAULT 0;',
};
