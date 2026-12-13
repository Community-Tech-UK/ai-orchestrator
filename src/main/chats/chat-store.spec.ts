import { afterEach, describe, expect, it } from 'vitest';
import { defaultDriverFactory } from '../db/better-sqlite3-driver';
import type { SqliteDriver } from '../db/sqlite-driver';
import { createOperatorTables } from '../operator/operator-schema';
import { ChatStore } from './chat-store';

interface TableInfoRow { name: string; }

const PRE_MIGRATION_CHATS_DDL = [
  'CREATE TABLE chats (',
  '  id TEXT PRIMARY KEY,',
  '  name TEXT NOT NULL,',
  '  provider TEXT,',
  '  model TEXT,',
  '  current_cwd TEXT,',
  '  project_id TEXT,',
  '  yolo INTEGER NOT NULL DEFAULT 0,',
  '  ledger_thread_id TEXT NOT NULL UNIQUE,',
  '  current_instance_id TEXT,',
  '  created_at INTEGER NOT NULL,',
  '  last_active_at INTEGER NOT NULL,',
  '  archived_at INTEGER',
  ')',
].join('\n');

describe('ChatStore reasoning_effort column', () => {
  const dbs: SqliteDriver[] = [];

  afterEach(() => {
    for (const db of dbs) db.close();
    dbs.length = 0;
  });

  function freshDb(): SqliteDriver {
    const db = defaultDriverFactory(':memory:');
    dbs.push(db);
    return db;
  }

  it('creates the reasoning_effort column on a fresh schema', () => {
    const db = freshDb();
    createOperatorTables(db);

    const columns = db
      .prepare('PRAGMA table_info(chats)')
      .all() as TableInfoRow[];
    expect(columns.map(c => c.name)).toContain('reasoning_effort');
  });

  it('migrates a pre-existing chats table without the reasoning_effort column', () => {
    const db = freshDb();

    db.exec(PRE_MIGRATION_CHATS_DDL);

    db.prepare(`
      INSERT INTO chats (
        id, name, provider, model, current_cwd, project_id, yolo,
        ledger_thread_id, current_instance_id, created_at, last_active_at, archived_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      'pre-existing',
      'Old chat',
      'claude',
      'opus',
      '/work',
      null,
      0,
      'thread-pre',
      null,
      1000,
      1000,
      null,
    );

    createOperatorTables(db);

    const columns = db
      .prepare('PRAGMA table_info(chats)')
      .all() as TableInfoRow[];
    expect(columns.map(c => c.name)).toContain('reasoning_effort');

    const store = new ChatStore(db);
    const row = store.get('pre-existing');
    expect(row?.reasoningEffort).toBeNull();
  });

  it('round-trips reasoningEffort on insert and update', () => {
    const db = freshDb();
    createOperatorTables(db);
    const store = new ChatStore(db);

    const inserted = store.insert({
      id: 'chat-1',
      name: 'Picker chat',
      provider: 'claude',
      currentCwd: '/work',
      ledgerThreadId: 'thread-1',
    });
    expect(inserted.reasoningEffort).toBeNull();

    const updated = store.update('chat-1', { reasoningEffort: 'high' });
    expect(updated.reasoningEffort).toBe('high');

    const refetched = store.get('chat-1');
    expect(refetched?.reasoningEffort).toBe('high');

    const workflow = store.update('chat-1', { reasoningEffort: 'workflow' });
    expect(workflow.reasoningEffort).toBe('workflow');

    const cleared = store.update('chat-1', { reasoningEffort: null });
    expect(cleared.reasoningEffort).toBeNull();
  });

  it('inserts with explicit reasoningEffort', () => {
    const db = freshDb();
    createOperatorTables(db);
    const store = new ChatStore(db);

    const inserted = store.insert({
      id: 'chat-2',
      name: 'Codex chat',
      provider: 'codex',
      reasoningEffort: 'medium',
      currentCwd: '/work',
      ledgerThreadId: 'thread-2',
    });
    expect(inserted.reasoningEffort).toBe('medium');
  });

  it('coerces unknown reasoning_effort strings in the row to null', () => {
    const db = freshDb();
    createOperatorTables(db);

    db.prepare(`
      INSERT INTO chats (
        id, name, provider, model, reasoning_effort, current_cwd, project_id, yolo,
        ledger_thread_id, current_instance_id, created_at, last_active_at, archived_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      'chat-3',
      'Garbage reasoning',
      'claude',
      null,
      'garbage-value',
      '/work',
      null,
      0,
      'thread-3',
      null,
      1000,
      1000,
      null,
    );

    const store = new ChatStore(db);
    expect(store.get('chat-3')?.reasoningEffort).toBeNull();
  });

  it('deletes the operator row and its session binding atomically', () => {
    const db = freshDb();
    createOperatorTables(db);
    const store = new ChatStore(db);
    store.insert({
      id: 'chat-delete', name: 'Delete me', provider: 'claude', currentCwd: '/work',
      ledgerThreadId: 'thread-delete',
    });
    db.prepare(`
      INSERT INTO chat_session_bindings (
        chat_id, provider, session_id, lineage_epoch, needs_rebuild, updated_at
      ) VALUES (?, ?, ?, 0, 0, ?)
    `).run('chat-delete', 'claude', 'session-delete', 1);

    expect(store.delete('chat-delete')).toBe(true);
    expect(store.get('chat-delete')).toBeNull();
    expect(db.prepare('SELECT 1 AS present FROM chat_session_bindings WHERE chat_id = ?')
      .get('chat-delete')).toBeUndefined();
    expect(store.delete('chat-delete')).toBe(false);
  });

  it('deletes the sidechat relation with the child chat', () => {
    const db = freshDb();
    createOperatorTables(db);
    const store = new ChatStore(db);
    store.insert({
      id: 'chat-side-delete', name: 'Side chat', provider: 'claude', currentCwd: '/work',
      ledgerThreadId: 'thread-side-delete',
    });
    db.prepare(`
      INSERT INTO side_chat_links (
        chat_id, parent_kind, parent_key, parent_chat_id, parent_history_thread_id,
        parent_origin_node_id, authority, last_read_assistant_sequence, created_at, updated_at
      ) VALUES (?, 'chat', 'chat:parent', 'parent', NULL, NULL, 'inherit-parent', 0, ?, ?)
    `).run('chat-side-delete', 1, 1);

    expect(store.delete('chat-side-delete')).toBe(true);
    expect(db.prepare('SELECT 1 AS present FROM side_chat_links WHERE chat_id = ?')
      .get('chat-side-delete')).toBeUndefined();
  });
});

describe('ChatStore chats saved with the removed Gemini CLI', () => {
  it('reads the chat as Antigravity', () => {
    const db = defaultDriverFactory(':memory:');
    createOperatorTables(db);
    const store = new ChatStore(db);
    store.insert({ id: 'old', name: 'Old chat', provider: 'claude', currentCwd: '/work', ledgerThreadId: 'thread-old' });
    db.prepare("UPDATE chats SET provider = 'gemini' WHERE id = 'old'").run();

    expect(store.get('old')?.provider).toBe('antigravity');
    db.close();
  });
});
