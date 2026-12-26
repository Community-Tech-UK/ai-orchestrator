import { afterEach, describe, expect, it } from 'vitest';
import { defaultDriverFactory } from '../../db/better-sqlite3-driver';
import { AUTOMATION_ONE_OFF_FIXES_MIGRATION } from './rlm-automation-one-off-fixes';
import { createMigrationsTable, createTables, getSchemaInfo, MIGRATIONS, runMigrations } from './rlm-schema';

const databases: ReturnType<typeof defaultDriverFactory>[] = [];
afterEach(() => databases.splice(0).forEach(db => db.close()));

describe('automation one-off fixes migration', () => {
  it('has its own number, is listed just before the model moves migration, and has a name no other migration uses', () => {
    expect(AUTOMATION_ONE_OFF_FIXES_MIGRATION.name).toBe('088_automation_one_off_fixes');
    expect(MIGRATIONS[MIGRATIONS.indexOf(AUTOMATION_ONE_OFF_FIXES_MIGRATION) + 1]?.name).toBe('089_automation_model_moves');
    expect(MIGRATIONS.filter(migration => migration.name === AUTOMATION_ONE_OFF_FIXES_MIGRATION.name)).toHaveLength(1);
  });

  it('creates the table, keyed by fix name, and leaves nothing pending', () => {
    const db = defaultDriverFactory(':memory:'); databases.push(db);
    createTables(db); createMigrationsTable(db); runMigrations(db);
    expect(db.prepare("SELECT name, pk FROM pragma_table_info('automation_one_off_fixes') ORDER BY cid").all())
      .toEqual([{ name: 'name', pk: 1 }, { name: 'applied_at', pk: 0 }]);
    expect(getSchemaInfo(db, 1).pendingMigrations).toEqual([]);
  });
});
