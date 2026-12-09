import { afterEach, describe, expect, it } from 'vitest';
import { defaultDriverFactory } from '../../db/better-sqlite3-driver';
import { AUTOMATION_NOTES_MIGRATION } from './rlm-automation-notes';
import { createMigrationsTable, createTables, getSchemaInfo, MIGRATIONS, runMigrations } from './rlm-schema';

const databases: ReturnType<typeof defaultDriverFactory>[] = [];
afterEach(() => databases.splice(0).forEach(db => db.close()));

function migrated() {
  const db = defaultDriverFactory(':memory:'); databases.push(db);
  db.pragma('foreign_keys = ON');
  createTables(db); createMigrationsTable(db); runMigrations(db);
  return db;
}

describe('scheduled job notes migration', () => {
  it('has its own number, is listed after the Copilot credit migration, and has a name no other migration uses', () => {
    expect(AUTOMATION_NOTES_MIGRATION.name).toBe('086_automation_notes');
    expect(MIGRATIONS.indexOf(AUTOMATION_NOTES_MIGRATION)).toBeGreaterThan(MIGRATIONS.findIndex(migration => migration.name === '084_copilot_credits'));
    expect(MIGRATIONS.filter(migration => migration.name === AUTOMATION_NOTES_MIGRATION.name)).toHaveLength(1);
  });

  it('creates the table and its index, and leaves nothing pending', () => {
    const db = migrated();
    expect(db.prepare("SELECT name FROM pragma_table_info('automation_notes') ORDER BY cid").all<{ name: string }>().map(column => column.name))
      .toEqual(['id', 'automation_id', 'kind', 'text', 'previous_text', 'created_at', 'resolved_at']);
    expect(db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'automation_notes' AND name LIKE 'idx_%'").all())
      .toEqual([{ name: 'idx_automation_notes_open' }]);
    expect(getSchemaInfo(db, 1).pendingMigrations).toEqual([]);
  });

  it('removes a job\'s notes when the job is deleted, and refuses a note for a job that does not exist', () => {
    const db = migrated();
    db.prepare(`INSERT INTO automations(id, name, schedule_type, schedule_json, missed_run_policy, concurrency_policy, action_json, created_at, updated_at)
      VALUES ('job', 'job', 'cron', '{"type":"cron"}', 'skip', 'skip', '{}', 1, 1)`).run();
    db.prepare("INSERT INTO automation_notes(id, automation_id, kind, text, created_at) VALUES ('n1', 'job', 'limit-hit', 'text', 1)").run();
    expect(() => db.prepare("INSERT INTO automation_notes(id, automation_id, kind, text, created_at) VALUES ('n2', 'missing', 'limit-hit', 'text', 1)").run()).toThrow();
    db.prepare("DELETE FROM automations WHERE id = 'job'").run();
    expect(db.prepare('SELECT COUNT(*) AS n FROM automation_notes').get()).toEqual({ n: 0 });
  });
});
