import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SqliteDriver } from '../db/sqlite-driver';
import { createMigrationsTable, createTables, runMigrations } from '../persistence/rlm/rlm-schema';
import { useSqliteTemplate } from '../db/sqlite-template.test-helpers';
import { automationBrowserQuiet } from './automation-browser-use';

const rlmTemplate = useSqliteTemplate((db) => {
  db.pragma('foreign_keys = ON');
  createTables(db);
  createMigrationsTable(db);
  runMigrations(db);
});

const DAY = 24 * 60 * 60 * 1000;
const NOW = 200 * DAY;

describe('automationBrowserQuiet', () => {
  let db: SqliteDriver;

  beforeEach(() => {
    db = rlmTemplate.open();
    db.pragma('foreign_keys = ON');
    db.prepare(`INSERT INTO automations
      (id, name, enabled, active, workspace_id, schedule_type, schedule_json, trigger_json,
       missed_run_policy, concurrency_policy, action_json, created_at, updated_at)
      VALUES ('a1', 'Job', 1, 1, '/tmp', 'cron', '{}', '{}', 'notify', 'skip', '{}', 1, 1)`).run();
  });
  afterEach(() => db.close());

  /** Run `n` (started `n` days ago, one day apart) with its own session, oldest first by number. */
  function addRun(n: number, options: { daysAgo?: number; instanceId?: string | null } = {}): string {
    const id = `run-${n}`;
    const startedAt = NOW - (options.daysAgo ?? n) * DAY;
    db.prepare(`INSERT INTO automation_runs
      (id, automation_id, status, trigger, scheduled_at, started_at, instance_id, config_snapshot_json, attempt, max_attempts, created_at, updated_at)
      VALUES (?, 'a1', 'succeeded', 'scheduled', ?, ?, ?, '{}', 1, 3, 1, 1)`)
      .run(id, startedAt, startedAt, options.instanceId === undefined ? `inst-${n}` : options.instanceId);
    return id;
  }
  const addRuns = (count: number, from = 1) => { for (let n = from; n < from + count; n++) addRun(n); };
  const browserRow = (instanceId: string) => db.prepare(`INSERT INTO browser_audit_entries
    (id, instance_id, provider, action, tool_name, action_class, decision, outcome, summary, created_at)
    VALUES (?, ?, 'claude', 'navigate', 'browser.navigate', 'navigate', 'allowed', 'succeeded', 'Opened a page', 1)`)
    .run(`audit-${instanceId}`, instanceId);

  it('is false with no runs at all (a first run)', () => {
    expect(automationBrowserQuiet(db, 'a1', undefined, NOW)).toBe(false);
  });

  it('is false with nine runs on record', () => {
    addRuns(9);
    expect(automationBrowserQuiet(db, 'a1', undefined, NOW)).toBe(false);
  });

  it('is true for ten quiet runs', () => {
    addRuns(10);
    expect(automationBrowserQuiet(db, 'a1', undefined, NOW)).toBe(true);
  });

  it('is false when one of the ten runs used the browser', () => {
    addRuns(10);
    browserRow('inst-4');
    expect(automationBrowserQuiet(db, 'a1', undefined, NOW)).toBe(false);
  });

  it('is false when a helper session of one of the ten runs used the browser', () => {
    addRuns(10);
    db.prepare(`INSERT INTO automation_run_usage (run_id, instance_id, provider_tokens, attributed_tokens) VALUES ('run-2', 'helper-1', 5, 5)`).run();
    browserRow('helper-1');
    expect(automationBrowserQuiet(db, 'a1', undefined, NOW)).toBe(false);
  });

  it('judges a run with a session that has no browser record quiet', () => {
    addRuns(10);
    browserRow('unrelated-session');
    expect(automationBrowserQuiet(db, 'a1', undefined, NOW)).toBe(true);
  });

  it('skips runs without a session and does not count them towards ten', () => {
    addRuns(9);
    addRun(10, { instanceId: null });
    expect(automationBrowserQuiet(db, 'a1', undefined, NOW)).toBe(false);
  });

  it('keeps the text when the tenth run is older than 90 days', () => {
    addRuns(9);
    addRun(10, { daysAgo: 91 });
    expect(automationBrowserQuiet(db, 'a1', undefined, NOW)).toBe(false);
  });

  it('only looks at the latest ten: an older run that used the browser does not count', () => {
    addRuns(10);
    addRun(11, { daysAgo: 20 });
    browserRow('inst-11');
    // Run 11 started 20 days ago, so ten runs are more recent and it falls outside the window of ten.
    expect(automationBrowserQuiet(db, 'a1', undefined, NOW)).toBe(true);
  });

  it('does not count the run that is starting now', () => {
    addRuns(10);
    const current = addRun(11, { daysAgo: 0, instanceId: 'inst-now' });
    browserRow('inst-now');
    expect(automationBrowserQuiet(db, 'a1', current, NOW)).toBe(true);
    expect(automationBrowserQuiet(db, 'a1', undefined, NOW)).toBe(false);
  });

  it("does not mix in another automation's runs", () => {
    db.prepare(`INSERT INTO automations
      (id, name, enabled, active, workspace_id, schedule_type, schedule_json, trigger_json,
       missed_run_policy, concurrency_policy, action_json, created_at, updated_at)
      VALUES ('a2', 'Other', 1, 1, '/tmp', 'cron', '{}', '{}', 'notify', 'skip', '{}', 1, 1)`).run();
    addRuns(10);
    db.prepare(`UPDATE automation_runs SET automation_id = 'a2' WHERE id IN ('run-1', 'run-2')`).run();
    expect(automationBrowserQuiet(db, 'a1', undefined, NOW)).toBe(false);
    expect(automationBrowserQuiet(db, 'a2', undefined, NOW)).toBe(false);
  });
});
