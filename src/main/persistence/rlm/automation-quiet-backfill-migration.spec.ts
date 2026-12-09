import { afterEach, describe, expect, it } from 'vitest';
import { defaultDriverFactory } from '../../db/better-sqlite3-driver';
import { AUTOMATION_QUIET_RUNS_BACKFILL_MIGRATION } from './rlm-automation-quiet-backfill';
import { createMigrationsTable, createTables, MIGRATIONS, runMigrations } from './rlm-schema';

const databases: ReturnType<typeof defaultDriverFactory>[] = [];
afterEach(() => databases.splice(0).forEach(db => db.close()));

type RunSeed = { status: string; outcome?: string; result?: object };

describe('scheduled job quiet-run backfill migration', () => {
  it('is listed once, with a number above the credit migration', () => {
    expect(MIGRATIONS.filter(migration => migration === AUTOMATION_QUIET_RUNS_BACKFILL_MIGRATION)).toHaveLength(1);
    expect(AUTOMATION_QUIET_RUNS_BACKFILL_MIGRATION.name).toBe('085_automation_quiet_runs_backfill');
  });

  it('sets each job to the length of its current streak of quiet runs', () => {
    const db = defaultDriverFactory(':memory:'); databases.push(db);
    // The full list runs first on an empty database (the backfill finds nothing); the seeded rows are then read by running it again.
    createTables(db); createMigrationsTable(db); runMigrations(db);
    const addJob = (id: string, runs: RunSeed[]) => {
      db.prepare(`INSERT INTO automations(id, name, schedule_type, schedule_json, missed_run_policy, concurrency_policy, action_json, created_at, updated_at)
        VALUES (?, ?, 'cron', '{"type":"cron"}', 'skip', 'skip', '{}', 1, 1)`).run(id, id);
      runs.forEach((run, index) => {
        const runId = `${id}-run-${index}`;
        db.prepare(`INSERT INTO automation_runs(id, automation_id, status, trigger, scheduled_at, outcome, created_at, updated_at)
          VALUES (?, ?, ?, 'scheduled', ?, ?, ?, ?)`).run(runId, id, run.status, index, run.outcome ?? null, index + 1, index + 1);
        if (run.result) db.prepare('INSERT INTO automation_run_facts(run_id, result_json) VALUES (?, ?)').run(runId, JSON.stringify(run.result));
      });
    };
    const quiet: RunSeed = { status: 'succeeded', outcome: 'quiet' };
    const noChange: RunSeed = { status: 'succeeded', result: { outcome: 'no_change', notify: false } };
    const reported: RunSeed = { status: 'succeeded', result: { outcome: 'no_change', notify: true } };
    addJob('long-streak', [{ status: 'succeeded' }, ...Array.from({ length: 12 }, (_, i) => (i % 2 === 0 ? quiet : noChange))]);
    addJob('skipped-inside', [{ status: 'failed' }, quiet, { status: 'skipped' }, noChange, { status: 'running' }, quiet]);
    addJob('no-runs', []);
    addJob('latest-failed', [quiet, quiet, { status: 'failed' }]);
    addJob('notify-breaks', [quiet, reported, quiet]);

    db.exec(AUTOMATION_QUIET_RUNS_BACKFILL_MIGRATION.up);

    const counts = Object.fromEntries(db.prepare('SELECT automation_id, quiet_runs FROM automation_monitor_state').all<{ automation_id: string; quiet_runs: number }>()
      .map(row => [row.automation_id, row.quiet_runs]));
    expect(counts['long-streak']).toBe(12);
    expect(counts['skipped-inside']).toBe(3);
    expect(counts['no-runs'] ?? 0).toBe(0);
    expect(counts['latest-failed']).toBe(0);
    expect(counts['notify-breaks']).toBe(1);
  });

  it('keeps the other monitor fields of a job that already has a state row', () => {
    const db = defaultDriverFactory(':memory:'); databases.push(db);
    createTables(db); createMigrationsTable(db); runMigrations(db);
    db.prepare(`INSERT INTO automations(id, name, schedule_type, schedule_json, missed_run_policy, concurrency_policy, action_json, created_at, updated_at)
      VALUES ('job', 'job', 'cron', '{"type":"cron"}', 'skip', 'skip', '{}', 1, 1)`).run();
    db.prepare(`INSERT INTO automation_runs(id, automation_id, status, trigger, scheduled_at, outcome, created_at, updated_at)
      VALUES ('r1', 'job', 'succeeded', 'scheduled', 0, 'quiet', 1, 1)`).run();
    db.prepare('INSERT INTO automation_monitor_state(automation_id, unchanged_checks, model_hint_dismissed) VALUES (?, 4, 1)').run('job');
    db.exec(AUTOMATION_QUIET_RUNS_BACKFILL_MIGRATION.up);
    expect(db.prepare('SELECT unchanged_checks, model_hint_dismissed, quiet_runs FROM automation_monitor_state WHERE automation_id = ?').get('job'))
      .toEqual({ unchanged_checks: 4, model_hint_dismissed: 1, quiet_runs: 1 });
  });
});
