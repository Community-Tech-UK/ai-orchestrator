import { afterEach, describe, expect, it } from 'vitest';
import { defaultDriverFactory } from '../../db/better-sqlite3-driver';
import { AUTOMATION_FAILURE_GRACE_MIGRATION } from './rlm-automation-failure-grace';
import { createMigrationsTable, createTables, getSchemaInfo, MIGRATIONS, runMigrations } from './rlm-schema';

const databases: ReturnType<typeof defaultDriverFactory>[] = [];
afterEach(() => databases.splice(0).forEach(db => db.close()));

describe('scheduled job failure grace migration', () => {
  it('is listed just before the one-off fixes migration, with a name no other migration uses', () => {
    expect(AUTOMATION_FAILURE_GRACE_MIGRATION.name).toBe('087_automation_failure_grace');
    expect(MIGRATIONS[MIGRATIONS.indexOf(AUTOMATION_FAILURE_GRACE_MIGRATION) + 1]?.name).toBe('088_automation_one_off_fixes');
    expect(MIGRATIONS.filter(migration => migration.name === AUTOMATION_FAILURE_GRACE_MIGRATION.name)).toHaveLength(1);
  });

  it('adds a nullable column that existing jobs read as not in grace, and leaves nothing pending', () => {
    const db = defaultDriverFactory(':memory:'); databases.push(db);
    createTables(db); createMigrationsTable(db); runMigrations(db);
    expect(db.prepare("SELECT name, \"notnull\" AS required FROM pragma_table_info('automations') WHERE name = 'failure_grace_started_at'").all())
      .toEqual([{ name: 'failure_grace_started_at', required: 0 }]);
    db.prepare(`INSERT INTO automations(id, name, schedule_type, schedule_json, missed_run_policy, concurrency_policy, action_json, created_at, updated_at)
      VALUES ('job', 'job', 'cron', '{"type":"cron"}', 'skip', 'skip', '{}', 1, 1)`).run();
    expect(db.prepare("SELECT failure_grace_started_at AS g FROM automations WHERE id = 'job'").get()).toEqual({ g: null });
    expect(getSchemaInfo(db, 1).pendingMigrations).toEqual([]);
  });
});
