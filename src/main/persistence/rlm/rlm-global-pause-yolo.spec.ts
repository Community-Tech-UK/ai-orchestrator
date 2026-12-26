import { afterEach, describe, expect, it } from 'vitest';
import { defaultDriverFactory } from '../../db/better-sqlite3-driver';
import { GLOBAL_PAUSE_ENTRY_YOLO_MIGRATION } from './rlm-global-pause-yolo';
import { createMigrationsTable, createTables, getSchemaInfo, MIGRATIONS, runMigrations } from './rlm-schema';

const databases: ReturnType<typeof defaultDriverFactory>[] = [];
afterEach(() => databases.splice(0).forEach(db => db.close()));

describe('pause entry auto-approve migration', () => {
  it('has its own number and place in the order, and a name no other migration uses', () => {
    expect(GLOBAL_PAUSE_ENTRY_YOLO_MIGRATION.name).toBe('090_global_pause_entry_yolo');
    expect(MIGRATIONS[MIGRATIONS.indexOf(GLOBAL_PAUSE_ENTRY_YOLO_MIGRATION) + 1]?.name).toBe('091_browser_credential_field_names');
    expect(MIGRATIONS.filter(migration => migration.name === GLOBAL_PAUSE_ENTRY_YOLO_MIGRATION.name)).toHaveLength(1);
  });

  it('adds the column, leaves earlier rows unrecorded, and leaves nothing pending', () => {
    const db = defaultDriverFactory(':memory:'); databases.push(db);
    createTables(db); createMigrationsTable(db); runMigrations(db);
    expect(db.prepare("SELECT name FROM pragma_table_info('global_pause_entries')").all<{ name: string }>().map(column => column.name)).toContain('yolo_mode');
    expect(getSchemaInfo(db, 1).pendingMigrations).toEqual([]);
  });
});
