/**
 * Applies `LOOP_MIGRATIONS` to a database. Import these from `loop-schema.ts`, which exports them again.
 * The migration runner follows conversation-ledger-schema.ts.
 */

import type { SqliteDriver } from '../db/sqlite-driver';
import { LOOP_MIGRATIONS } from './loop-schema';

export function createLoopMigrationsTable(db: SqliteDriver): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS loop_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      applied_at INTEGER NOT NULL
    );
  `);
}

export function runLoopMigrations(db: SqliteDriver): void {
  runLoopMigrationsUpTo(db, Number.POSITIVE_INFINITY);
}

/**
 * Run migrations only up to (and including) `maxVersion`. Production always
 * calls {@link runLoopMigrations} (no cap); this variant exists so tests can
 * reconstruct an *older* app's schema — e.g. apply only versions ≤ 8 to
 * simulate a pre-worktree-columns database, then assert the v9 migration
 * upgrades it cleanly without data loss.
 */
export function runLoopMigrationsUpTo(db: SqliteDriver, maxVersion: number): void {
  createLoopMigrationsTable(db);
  const applied = new Set(
    db.prepare('SELECT version FROM loop_migrations')
      .all<{ version: number }>()
      .map((r) => r.version),
  );

  const run = db.transaction(() => {
    for (const m of LOOP_MIGRATIONS) {
      if (m.version > maxVersion) continue;
      if (applied.has(m.version)) continue;
      if (typeof m.up === 'string') db.exec(m.up);
      else m.up(db);
      db.prepare(`
        INSERT INTO loop_migrations (version, name, applied_at)
        VALUES (?, ?, ?)
      `).run(m.version, m.name, Date.now());
    }
  });

  // A table rebuild (migration 54) must not cascade into the tables that point at it, and SQLite ignores this switch
  // inside a transaction, so it is flipped here and put back as it was.
  const foreignKeys = db.pragma('foreign_keys', { simple: true });
  db.pragma('foreign_keys = OFF');
  try { run(); }
  finally { db.pragma(`foreign_keys = ${foreignKeys ? 'ON' : 'OFF'}`); }
}
