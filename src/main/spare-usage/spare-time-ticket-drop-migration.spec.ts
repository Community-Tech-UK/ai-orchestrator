import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SqliteDriver } from '../db/sqlite-driver';
import { LOOP_MIGRATIONS, LOOP_SCHEMA_VERSION, runLoopMigrations, runLoopMigrationsUpTo } from '../orchestration/loop-schema';
import { SPARE_TIME_TICKET_DROP_MIGRATION } from './spare-time-ticket-drop-migration';

let db: SqliteDriver;
beforeEach(() => { db = new Database(':memory:') as unknown as SqliteDriver; });
afterEach(() => db.close());

const tableNames = () => db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
  .all<{ name: string }>().map(({ name }) => name);
const indexNames = () => db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'spare_time_tickets'").all<{ name: string }>();

/** Migration 060 as stage 1 shipped it: the table and the index a profile that ran it has. Version 60 is no longer in the list. */
const STAGE_ONE_TABLE = `
  CREATE TABLE spare_time_tickets (
    linear_id TEXT PRIMARY KEY, identifier TEXT NOT NULL, address TEXT NOT NULL, team_id TEXT NOT NULL, project_id TEXT,
    priority INTEGER NOT NULL, state TEXT NOT NULL, approved_title TEXT NOT NULL, approved_brief TEXT, approved_hash TEXT NOT NULL,
    approved_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, last_stop_reason TEXT, automation_id TEXT, run_id TEXT,
    instance_id TEXT, provider TEXT, account_profile_id TEXT, started_at INTEGER, finished_at INTEGER, result_text TEXT, updated_at INTEGER NOT NULL
  );
  CREATE INDEX idx_spare_time_tickets_state ON spare_time_tickets(state);`;

describe('migration 062, dropping the stage 1 ticket table', () => {
  it('is registered under its own number and name, just before migration 063', () => {
    expect(SPARE_TIME_TICKET_DROP_MIGRATION).toMatchObject({ version: 62, name: '062_drop_spare_time_tickets' });
    expect(LOOP_SCHEMA_VERSION).toBe(74);
    expect(LOOP_MIGRATIONS).toContain(SPARE_TIME_TICKET_DROP_MIGRATION);
    // Version 60 created the table; it is gone from the list and its number is not reused.
    expect(LOOP_MIGRATIONS.map((migration) => migration.version)).not.toContain(60);
  });

  it('never makes the table in a new database', () => {
    runLoopMigrations(db);
    expect(tableNames()).not.toContain('spare_time_tickets');
    expect(tableNames()).toEqual(expect.arrayContaining(['spare_time_claims', 'spare_time_outbox']));
  });

  it('drops the table, its rows and its index from a database that already ran migration 060, and touches nothing else', () => {
    runLoopMigrationsUpTo(db, 61);
    db.exec(STAGE_ONE_TABLE);
    db.prepare("INSERT INTO loop_migrations (version, name, applied_at) VALUES (60, '060_spare_time_tickets', 1)").run();
    db.prepare(`INSERT INTO spare_time_tickets (linear_id, identifier, address, team_id, priority, state, approved_title, approved_hash, approved_at, updated_at)
      VALUES ('lin-1', 'ORC-1', 'https://linear.example.test/ORC-1', 't', 0, 'done', 'A test confirmation', 'h', 1, 1)`).run();
    db.prepare(`INSERT INTO plan_queue_runs (id, parent_instance_id, kind, workspace_cwd, status, config_json, started_at, updated_at)
      VALUES ('run-1', 'parent', 'plan', '/repo', 'running', '{}', 1, 1)`).run();
    const others = [...tableNames().filter((name) => name !== 'spare_time_tickets'), 'plan_queue_checker_health', 'plan_queue_goal_rounds', 'plan_queue_goals', 'plan_queue_james_answers', 'plan_queue_measure_state', 'plan_queue_replay_cases', 'plan_queue_replay_results', 'plan_queue_replay_runs', 'plan_queue_set_aside_members', 'plan_queue_set_aside_requests', 'plan_queue_set_aside_starts', 'plan_queue_step_landings', 'since_last_looked_lines', 'since_last_looked_state'].sort();
    const receipts = db.prepare('SELECT version, name, applied_at FROM loop_migrations ORDER BY version').all();

    runLoopMigrations(db);

    expect(tableNames()).toEqual(others);
    expect(indexNames()).toEqual([]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM plan_queue_runs').get<{ n: number }>()?.n).toBe(1);
    expect(db.prepare('SELECT version, name, applied_at FROM loop_migrations WHERE version <= 61 ORDER BY version').all()).toEqual(receipts);
    expect(db.prepare('SELECT name FROM loop_migrations WHERE version = 62').get<{ name: string }>()?.name).toBe('062_drop_spare_time_tickets');
  });

  it('is not run twice', () => {
    runLoopMigrations(db);
    expect(() => runLoopMigrations(db)).not.toThrow();
    expect(db.prepare('SELECT COUNT(*) AS n FROM loop_migrations WHERE version = 62').get<{ n: number }>()?.n).toBe(1);
  });
});
