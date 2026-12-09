import type { SqliteDriver } from '../db/sqlite-driver';
import { BROWSER_AUDIT_READ_RETENTION_DAYS } from '../browser-gateway/browser-audit-retention-maintenance';

/** How many earlier runs must be on record, all without the browser, before the browser text is left out. */
export const QUIET_RUN_WINDOW = 10;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Read-only: true when the scheduled job's last ten runs (each with a session, started inside the window the browser
 * records are kept for, not counting `currentRunId`) used neither the browser nor a helper that did. Fewer than ten such
 * runs answers false: a new job, or one that runs rarely, cannot be judged because read-only browser records are deleted
 * after 90 days (`browser-audit-retention-maintenance.ts`). Desktop control leaves no record, so it follows the browser.
 */
export function automationBrowserQuiet(db: SqliteDriver, automationId: string, currentRunId: string | undefined, now: number): boolean {
  const runs = db.prepare(`SELECT id, instance_id FROM automation_runs
    WHERE automation_id = ? AND instance_id IS NOT NULL AND started_at IS NOT NULL AND started_at >= ? AND id <> ?
    ORDER BY started_at DESC LIMIT ?`).all<{ id: string; instance_id: string }>(
    automationId, now - BROWSER_AUDIT_READ_RETENTION_DAYS * DAY_MS, currentRunId ?? '', QUIET_RUN_WINDOW);
  if (runs.length < QUIET_RUN_WINDOW) return false;
  const instanceIds = new Set(runs.map((run) => run.instance_id));
  const helpers = db.prepare(`SELECT instance_id FROM automation_run_usage WHERE run_id IN (SELECT value FROM json_each(?))`)
    .all<{ instance_id: string }>(JSON.stringify(runs.map((run) => run.id)));
  for (const helper of helpers) instanceIds.add(helper.instance_id);
  return db.prepare(`SELECT 1 AS used FROM browser_audit_entries WHERE instance_id IN (SELECT value FROM json_each(?)) LIMIT 1`)
    .get(JSON.stringify([...instanceIds])) === undefined;
}
