import Database from 'better-sqlite3';
import { existsSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SqliteDriver } from '../db/sqlite-driver';
import { openSqliteWasmFileCopy, openSqliteWasmFileReadOnly } from '../db/sqlite-wasm-driver';
import { LOOP_MIGRATIONS, LOOP_SCHEMA_VERSION, runLoopMigrations, runLoopMigrationsUpTo } from '../orchestration/loop-schema';
import { SPARE_TIME_CLAIM_MIGRATION } from './spare-time-claim-migration';

let db: SqliteDriver;
beforeEach(() => { db = new Database(':memory:') as unknown as SqliteDriver; });
afterEach(() => db.close());

const columns = (table: string, d: SqliteDriver = db) => d.prepare(`PRAGMA table_info(${table})`)
  .all<{ name: string; notnull: number; pk: number }>();
const tableCounts = (d: SqliteDriver) => d.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
  .all<{ name: string }>().map(({ name }) => [name, d.prepare(`SELECT COUNT(*) AS n FROM "${name}"`).get<{ n: number }>()?.n]);
const rowsOf = (counts: ReturnType<typeof tableCounts>) => Object.fromEntries(counts.filter(([name]) => name !== 'loop_migrations'));

const CLAIM_COLUMNS = ['id', 'linear_id', 'identifier', 'attempt', 'team_id', 'project_id', 'priority', 'provider',
  'account_profile_id', 'run_id', 'item_id', 'state', 'reason', 'last_set_status_id', 'claimed_at', 'finished_at', 'updated_at'];
const OUTBOX_COLUMNS = ['id', 'claim_id', 'linear_id', 'identifier', 'team_id', 'seq', 'op', 'target_status_id',
  'allowed_status_ids_json', 'comment_text', 'fallback_comment', 'after_move_id', 'state', 'attempts', 'next_try_at', 'result',
  'created_at', 'updated_at', 'failures'];

describe('migration 061, the spare-time claims and outbox', () => {
  it('is registered under its own number and name, before migrations 062 and 063', () => {
    expect(SPARE_TIME_CLAIM_MIGRATION).toMatchObject({ version: 61, name: '061_spare_time_claims_and_outbox' });
    expect(LOOP_SCHEMA_VERSION).toBe(74);
    expect(LOOP_MIGRATIONS).toContain(SPARE_TIME_CLAIM_MIGRATION);
  });

  it('creates both tables with every column of the plan', () => {
    runLoopMigrations(db);
    expect(columns('spare_time_claims').map((column) => column.name)).toEqual(CLAIM_COLUMNS);
    expect(columns('spare_time_outbox').map((column) => column.name)).toEqual(OUTBOX_COLUMNS);
    expect(columns('spare_time_claims').filter((column) => column.pk > 0).map((column) => column.name)).toEqual(['id']);
    expect(columns('spare_time_outbox').filter((column) => column.pk > 0).map((column) => column.name)).toEqual(['id']);
  });

  it('refuses a claim state, an outbox state and an outbox op the stores do not know', () => {
    runLoopMigrations(db);
    const claim = (state: string, id: string, linearId: string) => db.prepare(`INSERT INTO spare_time_claims
      (id, linear_id, identifier, attempt, team_id, priority, provider, account_profile_id, run_id, item_id, state, last_set_status_id, claimed_at, updated_at)
      VALUES (?, ?, 'ORC-1', 1, 't', 0, 'claude', 'a', 'r', 'i', ?, 's', 1, 1)`).run(id, linearId, state);
    for (const state of ['running', 'landed', 'handed-back']) expect(() => claim(state, `c-${state}`, `l-${state}`)).not.toThrow();
    expect(() => claim('paused', 'c-x', 'l-x')).toThrow(/CHECK/);

    const outbox = (op: string, state: string, seq: number) => db.prepare(`INSERT INTO spare_time_outbox
      (id, claim_id, linear_id, identifier, team_id, seq, op, comment_text, state, next_try_at, created_at, updated_at)
      VALUES (?, 'c-running', 'l-running', 'ORC-1', 't', ?, ?, 'text', ?, 0, 0, 0)`).run(`o-${seq}`, seq, op, state);
    for (const [index, state] of ['pending', 'sending', 'sent', 'dropped'].entries()) expect(() => outbox('comment', state, index)).not.toThrow();
    expect(() => outbox('comment', 'waiting', 10)).toThrow(/CHECK/);
    expect(() => outbox('delete', 'pending', 11)).toThrow(/CHECK/);
  });

  it('allows one running claim per ticket and one outbox sequence number per ticket', () => {
    runLoopMigrations(db);
    const claim = (id: string, attempt: number, state: string) => db.prepare(`INSERT INTO spare_time_claims
      (id, linear_id, identifier, attempt, team_id, priority, provider, account_profile_id, run_id, item_id, state, last_set_status_id, claimed_at, updated_at)
      VALUES (?, 'l-1', 'ORC-1', ?, 't', 0, 'claude', 'a', 'r', 'i', ?, 's', 1, 1)`).run(id, attempt, state);
    claim('c-1', 1, 'handed-back');
    expect(() => claim('c-2', 2, 'running')).not.toThrow();
    expect(() => claim('c-3', 3, 'running')).toThrow(/UNIQUE/);
    expect(() => claim('c-4', 2, 'landed')).toThrow(/UNIQUE/);
    const outbox = (id: string, seq: number) => db.prepare(`INSERT INTO spare_time_outbox
      (id, claim_id, linear_id, identifier, team_id, seq, op, comment_text, state, next_try_at, created_at, updated_at)
      VALUES (?, 'c-2', 'l-1', 'ORC-1', 't', ?, 'comment', 'text', 'pending', 0, 0, 0)`).run(id, seq);
    outbox('o-1', 1);
    expect(() => outbox('o-2', 1)).toThrow(/UNIQUE/);
  });

  it('adds only those two tables to a database at the previous version, leaving every row as it was', () => {
    runLoopMigrationsUpTo(db, 60);
    db.prepare(`INSERT INTO plan_queue_runs (id, parent_instance_id, kind, workspace_cwd, status, config_json, started_at, updated_at)
      VALUES ('run-1', 'parent', 'plan', '/repo', 'running', '{}', 1, 1)`).run();
    const before = tableCounts(db);
    const receipts = db.prepare('SELECT version, name, applied_at FROM loop_migrations ORDER BY version').all();

    runLoopMigrations(db);

    expect(rowsOf(tableCounts(db))).toEqual({ ...rowsOf(before), plan_queue_checker_health: 0, plan_queue_goal_rounds: 0, plan_queue_goals: 0, plan_queue_james_answers: 0, plan_queue_measure_state: 0, plan_queue_replay_cases: 0, plan_queue_replay_results: 0, plan_queue_replay_runs: 0, plan_queue_set_aside_members: 0, plan_queue_set_aside_requests: 0, plan_queue_set_aside_starts: 0, plan_queue_step_landings: 0, since_last_looked_lines: 0, since_last_looked_state: 0, spare_time_claims: 0, spare_time_outbox: 0 });
    expect(db.prepare('SELECT version, name, applied_at FROM loop_migrations WHERE version <= 60 ORDER BY version').all()).toEqual(receipts);
    expect(db.prepare('SELECT name FROM loop_migrations WHERE version = 61').get<{ name: string }>()?.name).toBe('061_spare_time_claims_and_outbox');
  });

  it('is not run twice', () => {
    runLoopMigrations(db);
    db.prepare(`INSERT INTO spare_time_claims
      (id, linear_id, identifier, attempt, team_id, priority, provider, account_profile_id, run_id, item_id, state, last_set_status_id, claimed_at, updated_at)
      VALUES ('c-1', 'l-1', 'ORC-1', 1, 't', 0, 'claude', 'a', 'r', 'i', 'running', 's', 1, 1)`).run();
    expect(() => runLoopMigrations(db)).not.toThrow();
    expect(db.prepare('SELECT COUNT(*) AS n FROM loop_migrations WHERE version = 61').get<{ n: number }>()?.n).toBe(1);
    expect(db.prepare('SELECT COUNT(*) AS n FROM spare_time_claims').get<{ n: number }>()?.n).toBe(1);
  });
});

/**
 * The same migration on a copy of the loop-store database this machine really has. It runs only when
 * `SPARE_TIME_CLAIM_REAL_DB_COPY` names that copy, made from the live file with `sqlite3 -readonly <live> ".backup <copy>"`,
 * then `sqlite3 <copy> "PRAGMA journal_mode=DELETE;"` (an in-memory image cannot be a WAL database), and kept under
 * `_scratch/`. The copy is loaded into memory and never written back, and nothing here opens the live database. The test
 * machines do not have the copy, so it is run on this Mac with a direct `npx vitest run` of this file.
 */
const realCopy = process.env['SPARE_TIME_CLAIM_REAL_DB_COPY'];
describe.skipIf(!realCopy || !existsSync(realCopy))('migration 061 on a copy of a real loop-store database', () => {
  it('adds both tables, keeps every existing row, and is not run twice', () => {
    const before = openSqliteWasmFileReadOnly(realCopy!);
    const copy = openSqliteWasmFileCopy(realCopy!);
    try {
      expect(before.prepare("SELECT 1 FROM sqlite_master WHERE name IN ('spare_time_claims', 'spare_time_outbox')").get()).toBeUndefined();
      const versionBefore = before.prepare('SELECT MAX(version) AS v FROM loop_migrations').get<{ v: number }>()?.v ?? 0;
      expect(versionBefore).toBeLessThan(61);
      const rowsBefore = tableCounts(before);
      expect(rowsBefore.length).toBeGreaterThan(0);

      runLoopMigrations(copy);

      // Migration 062 also drops the stage 1 ticket table if the copy has it.
      const added = new Set(['spare_time_claims', 'spare_time_outbox', 'loop_migrations', 'spare_time_tickets']);
      expect(tableCounts(copy).filter(([name]) => !added.has(name as string))).toEqual(rowsBefore.filter(([name]) => !added.has(name as string)));
      expect(columns('spare_time_claims', copy).map((column) => column.name)).toEqual(CLAIM_COLUMNS);
      expect(columns('spare_time_outbox', copy).map((column) => column.name)).toEqual(OUTBOX_COLUMNS);
      expect(copy.prepare('SELECT COUNT(*) AS n FROM spare_time_claims').get<{ n: number }>()?.n).toBe(0);
      expect(copy.prepare('SELECT COUNT(*) AS n FROM spare_time_outbox').get<{ n: number }>()?.n).toBe(0);
      expect(copy.prepare('SELECT name FROM loop_migrations WHERE version = 61').get<{ name: string }>()?.name).toBe('061_spare_time_claims_and_outbox');
      expect(() => runLoopMigrations(copy)).not.toThrow();
      expect(copy.prepare('SELECT COUNT(*) AS n FROM loop_migrations WHERE version = 61').get<{ n: number }>()?.n).toBe(1);
    } finally { before.close(); copy.close(); }
  });
});
