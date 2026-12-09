import type { Migration } from './rlm-types';

/**
 * The count of quiet runs in a row read 0 for every job, because it was written before the
 * runner filed a run as quiet. This sets each job's count from its past runs: the quiet runs
 * newer than its latest "break". A run is quiet when it succeeded and either was filed as
 * quiet or reported `no_change` without `notify`. A break is a succeeded, failed, cancelled or
 * needs-attention run that is not quiet; pending, running and skipped runs neither count nor break.
 */
export const AUTOMATION_QUIET_RUNS_BACKFILL_MIGRATION: Migration = {
  name: '085_automation_quiet_runs_backfill',
  up: `
    INSERT INTO automation_monitor_state(automation_id, quiet_runs)
    WITH classified AS (
      SELECT r.automation_id, r.created_at, r.rowid AS seq,
        -- COALESCE keeps a missing outcome or result a plain 0, never NULL, so a non-quiet run is a break.
        (r.status = 'succeeded' AND (COALESCE(r.outcome, '') = 'quiet'
          OR (COALESCE(json_extract(f.result_json, '$.outcome'), '') = 'no_change'
              AND COALESCE(json_extract(f.result_json, '$.notify'), 0) <> 1))) AS is_quiet
      FROM automation_runs r
      LEFT JOIN automation_run_facts f ON f.run_id = r.id
      WHERE r.status IN ('succeeded', 'failed', 'cancelled', 'needs-attention')
    ), latest_break AS (
      SELECT automation_id, created_at, seq FROM classified c
      WHERE is_quiet = 0
        AND NOT EXISTS (SELECT 1 FROM classified n WHERE n.automation_id = c.automation_id AND n.is_quiet = 0
          AND (n.created_at > c.created_at OR (n.created_at = c.created_at AND n.seq > c.seq)))
    )
    SELECT a.id, (
      SELECT COUNT(*) FROM classified c
      WHERE c.automation_id = a.id AND c.is_quiet = 1
        AND NOT EXISTS (SELECT 1 FROM latest_break b WHERE b.automation_id = a.id
          AND (c.created_at < b.created_at OR (c.created_at = b.created_at AND c.seq < b.seq)))
    ) FROM automations a WHERE 1
    ON CONFLICT(automation_id) DO UPDATE SET quiet_runs = excluded.quiet_runs;
  `,
  down: 'SELECT 1;',
};
