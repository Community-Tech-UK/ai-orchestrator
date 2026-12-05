import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SqliteDriver } from '../db/sqlite-driver';
import { LOOP_MIGRATIONS, LOOP_SCHEMA_VERSION, runLoopMigrations, runLoopMigrationsUpTo } from '../orchestration/loop-schema';
import { SPARE_TIME_OUTBOX_FAILURES_MIGRATION } from './spare-time-outbox-failures-migration';

let db: SqliteDriver;
beforeEach(() => { db = new Database(':memory:') as unknown as SqliteDriver; });
afterEach(() => db.close());

describe('migration 063, counting failed outbox writes', () => {
  it('is the last migration, registered under its own number and name', () => {
    expect(SPARE_TIME_OUTBOX_FAILURES_MIGRATION).toMatchObject({ version: 63, name: '063_spare_time_outbox_failures' });
    expect(LOOP_SCHEMA_VERSION).toBe(63);
    expect(LOOP_MIGRATIONS[LOOP_MIGRATIONS.length - 1]).toBe(SPARE_TIME_OUTBOX_FAILURES_MIGRATION);
  });

  it('adds the column to a database that already has outbox rows, starting them at zero, and is not run twice', () => {
    runLoopMigrationsUpTo(db, 62);
    db.prepare(`INSERT INTO spare_time_claims (id, linear_id, identifier, attempt, team_id, project_id, priority, provider,
      account_profile_id, run_id, item_id, state, last_set_status_id, claimed_at, updated_at)
      VALUES ('c1', 'lin-1', 'ORC-1', 1, 't1', NULL, 2, 'claude', 'a1', 'run-1', 'item-1', 'running', 's1', 1, 1)`).run();
    db.prepare(`INSERT INTO spare_time_outbox (id, claim_id, linear_id, identifier, team_id, seq, op, comment_text, state, attempts,
      next_try_at, created_at, updated_at) VALUES ('o1', 'c1', 'lin-1', 'ORC-1', 't1', 1, 'comment', 'text', 'pending', 3, 5, 1, 1)`).run();

    runLoopMigrations(db);

    expect(db.prepare('SELECT attempts, failures FROM spare_time_outbox WHERE id = ?').get('o1')).toEqual({ attempts: 3, failures: 0 });
    expect(() => runLoopMigrations(db)).not.toThrow();
  });
});
