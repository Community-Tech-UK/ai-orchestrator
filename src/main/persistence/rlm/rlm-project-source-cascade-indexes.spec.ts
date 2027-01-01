import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { defaultDriverFactory } from '../../db/better-sqlite3-driver';
import type { SqliteDriver } from '../../db/sqlite-driver';
import { PROJECT_SOURCE_CASCADE_INDEXES_MIGRATION as MIGRATION } from './rlm-project-source-cascade-indexes';
import { createMigrationsTable, createTables, MIGRATIONS, runMigrations } from './rlm-schema';

describe('project source cascade indexes migration (LT-1415)', () => {
  let db: SqliteDriver;
  beforeEach(() => {
    db = defaultDriverFactory(':memory:');
    db.pragma('foreign_keys = ON');
    createTables(db); createMigrationsTable(db); runMigrations(db);
  });
  afterEach(() => db.close());

  const scansWhenDeletingAFile = () => db.prepare('EXPLAIN QUERY PLAN DELETE FROM project_knowledge_sources WHERE id = ?')
    .all<{ detail: string }>('any').map((step) => step.detail).filter((detail) => detail.startsWith('SCAN'));

  it('has a name no other migration uses', () => {
    expect(MIGRATIONS.filter((migration) => migration.name === MIGRATION.name)).toEqual([MIGRATION]);
  });

  it('lets a deleted file find its symbols and links without reading whole tables', () => {
    expect(scansWhenDeletingAFile()).toEqual([]);
  });

  it('upgrades a database that still has the old indexes', () => {
    db.exec(MIGRATION.down);
    expect(scansWhenDeletingAFile()).toHaveLength(3);
    db.prepare('DELETE FROM _migrations WHERE name = ?').run(MIGRATION.name);
    runMigrations(db);
    expect(scansWhenDeletingAFile()).toEqual([]);
  });
});
