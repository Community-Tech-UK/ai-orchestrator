import Database from 'better-sqlite3';
import { existsSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SqliteDriver } from '../db/sqlite-driver';
import { openSqliteWasmFileCopy, openSqliteWasmFileReadOnly } from '../db/sqlite-wasm-driver';
import { LOOP_MIGRATIONS, LOOP_SCHEMA_VERSION, runLoopMigrations, runLoopMigrationsUpTo } from '../orchestration/loop-schema';
import { SPARE_TIME_TICKET_MIGRATION } from './spare-time-ticket-migration';

let db: SqliteDriver;
beforeEach(() => { db = new Database(':memory:') as unknown as SqliteDriver; });
afterEach(() => db.close());

const columns = (d: SqliteDriver = db) => d.prepare('PRAGMA table_info(spare_time_tickets)')
  .all<{ name: string; notnull: number; pk: number }>();
const tableCounts = (d: SqliteDriver) => d.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
  .all<{ name: string }>().map(({ name }) => [name, d.prepare(`SELECT COUNT(*) AS n FROM "${name}"`).get<{ n: number }>()?.n]);

describe('migration 060, the spare time ticket table', () => {
  it('is the last migration, registered under its own number and name', () => {
    expect(SPARE_TIME_TICKET_MIGRATION).toMatchObject({ version: 60, name: '060_spare_time_tickets' });
    expect(LOOP_SCHEMA_VERSION).toBe(60);
    expect(LOOP_MIGRATIONS[LOOP_MIGRATIONS.length - 1]).toBe(SPARE_TIME_TICKET_MIGRATION);
  });

  it('creates the table with every column of the plan, the Linear id as its only key', () => {
    runLoopMigrations(db);
    const found = columns();
    expect(found.map(column => column.name)).toEqual([
      'linear_id', 'identifier', 'address', 'team_id', 'project_id', 'priority', 'state', 'approved_title', 'approved_brief',
      'approved_hash', 'approved_at', 'attempts', 'last_stop_reason', 'automation_id', 'run_id', 'instance_id', 'provider',
      'account_profile_id', 'started_at', 'finished_at', 'result_text', 'updated_at']);
    expect(found.filter(column => column.pk > 0).map(column => column.name)).toEqual(['linear_id']);
    // Only these may be empty: the project, the brief once cleared, and what a job has not yet produced.
    expect(found.filter(column => column.notnull === 0).map(column => column.name).sort()).toEqual([
      'account_profile_id', 'approved_brief', 'automation_id', 'finished_at', 'instance_id', 'last_stop_reason', 'project_id',
      'provider', 'result_text', 'run_id', 'started_at', 'linear_id'].sort());
  });

  it('refuses a state the store does not know', () => {
    runLoopMigrations(db);
    const insert = (state: string) => db.prepare(`INSERT INTO spare_time_tickets
      (linear_id, identifier, address, team_id, priority, state, approved_title, approved_hash, approved_at, updated_at)
      VALUES (?, 'ORC-1', 'a', 't', 0, ?, 'T', 'h', 1, 1)`).run(state, state);
    for (const state of ['confirmed', 'running', 'done', 'changed', 'stopped', 'removed']) expect(() => insert(state)).not.toThrow();
    expect(() => insert('paused')).toThrow(/CHECK/);
  });

  it('adds only that table and its index to a database at the previous version, leaving every row as it was', () => {
    runLoopMigrationsUpTo(db, 59);
    db.prepare(`INSERT INTO plan_queue_runs (id, parent_instance_id, kind, workspace_cwd, status, config_json, started_at, updated_at)
      VALUES ('run-1', 'parent', 'plan', '/repo', 'running', '{}', 1, 1)`).run();
    const before = tableCounts(db);
    const receipts = db.prepare('SELECT version, name, applied_at FROM loop_migrations ORDER BY version').all();
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'spare_time_tickets'").get()).toBeUndefined();

    runLoopMigrations(db);

    // Every table keeps its rows (the receipts table gains one for this migration); one new, empty table appears.
    const rowsOf = (counts: ReturnType<typeof tableCounts>) => Object.fromEntries(counts.filter(([name]) => name !== 'loop_migrations'));
    expect(rowsOf(tableCounts(db))).toEqual({ ...rowsOf(before), spare_time_tickets: 0 });
    expect(db.prepare('SELECT version, name, applied_at FROM loop_migrations WHERE version <= 59 ORDER BY version').all()).toEqual(receipts);
    expect(db.prepare('SELECT name FROM loop_migrations WHERE version = 60').get<{ name: string }>()?.name).toBe('060_spare_time_tickets');
    expect(db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'spare_time_tickets' AND name NOT LIKE 'sqlite_%'")
      .all<{ name: string }>().map(index => index.name)).toEqual(['idx_spare_time_tickets_state']);
  });

  it('is not run twice', () => {
    runLoopMigrations(db);
    db.prepare(`INSERT INTO spare_time_tickets
      (linear_id, identifier, address, team_id, priority, state, approved_title, approved_hash, approved_at, updated_at)
      VALUES ('lin-1', 'ORC-1', 'a', 't', 0, 'confirmed', 'T', 'h', 1, 1)`).run();
    expect(() => runLoopMigrations(db)).not.toThrow();
    expect(db.prepare('SELECT COUNT(*) AS n FROM loop_migrations WHERE version = 60').get<{ n: number }>()?.n).toBe(1);
    expect(db.prepare('SELECT COUNT(*) AS n FROM spare_time_tickets').get<{ n: number }>()?.n).toBe(1);
  });
});

/**
 * The same migration on a copy of the loop-store database this machine really has. It runs only when
 * `SPARE_TIME_REAL_DB_COPY` names that copy, made from the live file with `sqlite3 -readonly <live> ".backup <copy>"`, then
 * `sqlite3 <copy> "PRAGMA journal_mode=DELETE;"` (an in-memory image cannot be a WAL database), and kept under `_scratch/`
 * (the way `plan-queue-identity-migration.spec.ts` does it). The copy is loaded into memory and
 * never written back, and nothing here opens the live database.
 */
const realCopy = process.env['SPARE_TIME_REAL_DB_COPY'];
describe.skipIf(!realCopy || !existsSync(realCopy))('migration 060 on a copy of a real loop-store database', () => {
  it('adds the table, keeps every existing row, and is not run twice', () => {
    const before = openSqliteWasmFileReadOnly(realCopy!);
    const copy = openSqliteWasmFileCopy(realCopy!);
    try {
      expect(before.prepare("SELECT 1 FROM sqlite_master WHERE name = 'spare_time_tickets'").get()).toBeUndefined();
      const versionBefore = before.prepare('SELECT MAX(version) AS v FROM loop_migrations').get<{ v: number }>()?.v ?? 0;
      expect(versionBefore).toBeLessThan(60);
      const rowsBefore = tableCounts(before);
      expect(rowsBefore.length).toBeGreaterThan(0);

      runLoopMigrations(copy);

      const skip = new Set(['spare_time_tickets', 'loop_migrations']);
      expect(tableCounts(copy).filter(([name]) => !skip.has(name as string))).toEqual(rowsBefore.filter(([name]) => !skip.has(name as string)));
      expect(columns(copy)).toHaveLength(22);
      expect(copy.prepare('SELECT COUNT(*) AS n FROM spare_time_tickets').get<{ n: number }>()?.n).toBe(0);
      expect(copy.prepare('SELECT name FROM loop_migrations WHERE version = 60').get<{ name: string }>()?.name).toBe('060_spare_time_tickets');
      expect(() => runLoopMigrations(copy)).not.toThrow();
      expect(copy.prepare('SELECT COUNT(*) AS n FROM loop_migrations WHERE version = 60').get<{ n: number }>()?.n).toBe(1);
    } finally { before.close(); copy.close(); }
  });
});
