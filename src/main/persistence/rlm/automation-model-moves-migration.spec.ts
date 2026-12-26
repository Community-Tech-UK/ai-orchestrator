import { afterEach, describe, expect, it } from 'vitest';
import { defaultDriverFactory } from '../../db/better-sqlite3-driver';
import { AUTOMATION_MODEL_MOVES_MIGRATION } from './rlm-automation-model-moves';
import { createMigrationsTable, createTables, getSchemaInfo, MIGRATIONS, runMigrations } from './rlm-schema';

const databases: ReturnType<typeof defaultDriverFactory>[] = [];
afterEach(() => databases.splice(0).forEach(db => db.close()));

function migrated() {
  const db = defaultDriverFactory(':memory:'); databases.push(db);
  db.pragma('foreign_keys = ON');
  createTables(db); createMigrationsTable(db); runMigrations(db);
  return db;
}
const addJob = (db: ReturnType<typeof migrated>) => db.prepare(`INSERT INTO automations(id, name, schedule_type, schedule_json, missed_run_policy, concurrency_policy, action_json, created_at, updated_at)
  VALUES ('job', 'job', 'cron', '{"type":"cron"}', 'skip', 'skip', '{}', 1, 1)`).run();

describe('scheduled job model moves migration', () => {
  it('has its own number, comes just before the pause mode migration, and has a name no other migration uses', () => {
    expect(AUTOMATION_MODEL_MOVES_MIGRATION.name).toBe('089_automation_model_moves');
    expect(MIGRATIONS[MIGRATIONS.indexOf(AUTOMATION_MODEL_MOVES_MIGRATION) + 1]?.name).toBe('090_global_pause_entry_yolo');
    expect(MIGRATIONS.filter(migration => migration.name === AUTOMATION_MODEL_MOVES_MIGRATION.name)).toHaveLength(1);
  });

  it('creates the table with its columns and leaves nothing pending', () => {
    const db = migrated();
    expect(db.prepare("SELECT name FROM pragma_table_info('automation_model_moves') ORDER BY cid").all<{ name: string }>().map(column => column.name))
      .toEqual(['automation_id', 'original_model', 'original_effort', 'state', 'moved_at', 'runs_since']);
    expect(getSchemaInfo(db, 1).pendingMigrations).toEqual([]);
  });

  it('allows one row per job, only the two states, and a count that starts at 0', () => {
    const db = migrated(); addJob(db);
    db.prepare("INSERT INTO automation_model_moves(automation_id, original_model, state, moved_at) VALUES ('job', 'opus', 'moved', 5)").run();
    expect(db.prepare('SELECT original_effort, runs_since FROM automation_model_moves').get()).toEqual({ original_effort: null, runs_since: 0 });
    expect(() => db.prepare("INSERT INTO automation_model_moves(automation_id, original_model, state, moved_at) VALUES ('job', 'opus', 'moved', 6)").run()).toThrow();
    expect(() => db.prepare("UPDATE automation_model_moves SET state = 'other'").run()).toThrow();
    db.prepare("UPDATE automation_model_moves SET state = 'returned'").run();
  });

  it('removes a job\'s record when the job is deleted, and refuses a record for a job that does not exist', () => {
    const db = migrated(); addJob(db);
    db.prepare("INSERT INTO automation_model_moves(automation_id, original_model, state, moved_at) VALUES ('job', 'opus', 'moved', 5)").run();
    expect(() => db.prepare("INSERT INTO automation_model_moves(automation_id, original_model, state, moved_at) VALUES ('missing', 'opus', 'moved', 5)").run()).toThrow();
    db.prepare("DELETE FROM automations WHERE id = 'job'").run();
    expect(db.prepare('SELECT COUNT(*) AS n FROM automation_model_moves').get()).toEqual({ n: 0 });
  });

  it('survives the monitor state being cleared, which is why it is its own table', () => {
    const db = migrated(); addJob(db);
    db.prepare("INSERT INTO automation_monitor_state(automation_id, quiet_runs) VALUES ('job', 10)").run();
    db.prepare("INSERT INTO automation_model_moves(automation_id, original_model, state, moved_at) VALUES ('job', 'opus', 'returned', 5)").run();
    db.prepare("DELETE FROM automation_monitor_state WHERE automation_id = 'job'").run();
    expect(db.prepare('SELECT state FROM automation_model_moves').get()).toEqual({ state: 'returned' });
  });
});
