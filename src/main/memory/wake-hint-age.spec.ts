import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultDriverFactory } from '../db/better-sqlite3-driver';
import type { SqliteDriver } from '../db/sqlite-driver';
import { createMigrationsTable, createTables, runMigrations } from '../persistence/rlm/rlm-schema';

const state = vi.hoisted(() => ({ db: null as SqliteDriver | null }));
vi.mock('../persistence/rlm-database', () => ({
  getRLMDatabase: () => ({ getRawDb: () => state.db }),
}));
vi.mock('../logging/logger', () => ({
  getLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

import { getWakeContextBuilder, WakeContextBuilder } from './wake-context-builder';
import { WAKE_HINT_MAX_AGE_MS } from '../../shared/types/wake-context.types';

const DAY = 24 * 60 * 60 * 1000;

describe('wake hints older than 30 days', () => {
  let db: SqliteDriver;
  const addHintAged = (content: string, ageDays: number, room = 'general'): string => {
    const id = getWakeContextBuilder().addHint(content, { room });
    db.prepare('UPDATE wake_hints SET created_at = ? WHERE id = ?').run(Date.now() - ageDays * DAY, id);
    return id;
  };

  beforeEach(() => {
    WakeContextBuilder._resetForTesting();
    db = defaultDriverFactory(':memory:');
    state.db = db;
    createTables(db);
    createMigrationsTable(db);
    runMigrations(db);
  });
  afterEach(() => {
    WakeContextBuilder._resetForTesting();
    db.close();
    state.db = null;
  });

  it('is 30 days', () => {
    expect(WAKE_HINT_MAX_AGE_MS).toBe(30 * DAY);
  });

  it.each([undefined, '/repo'])('leaves out a 31-day-old hint and shows a 29-day-old one (wing %s)', (wing) => {
    addHintAged('Hint from 31 days ago.', 31);
    addHintAged('Hint from 29 days ago.', 29);
    const text = getWakeContextBuilder().getWakeUpText(wing, { bypassCache: true });
    expect(text).toContain('Hint from 29 days ago.');
    expect(text).not.toContain('Hint from 31 days ago.');
  });

  it.each([undefined, '/repo'])('gives no essential-story text, and no placeholder, when no hint is young (wing %s)', (wing) => {
    addHintAged('Hint from 40 days ago.', 40, '/repo');
    const builder = getWakeContextBuilder();
    const context = builder.generateWakeContext(wing, { bypassCache: true });
    expect(context.essentialStory.content).toBe('');
    expect(context.essentialStory.tokenEstimate).toBe(0);
    const text = builder.getWakeUpText(wing, { bypassCache: true });
    expect(text).toBe(builder.getIdentity());
    expect(text).not.toContain('No knowledge stored yet');
    expect(text).not.toContain('ESSENTIAL STORY');
  });

  it('keeps old hints in the store: nothing is deleted and the Memory page list still has them', () => {
    const oldId = addHintAged('Hint from 40 days ago.', 40);
    addHintAged('Hint from 1 day ago.', 1);
    getWakeContextBuilder().getWakeUpText(undefined, { bypassCache: true });
    const listed = getWakeContextBuilder().listHints().map((hint) => hint.id);
    expect(listed).toContain(oldId);
    expect(listed).toHaveLength(2);
    expect(db.prepare('SELECT COUNT(*) AS total FROM wake_hints').get<{ total: number }>()?.total).toBe(2);
  });

  it('does not count a showing for a hint it left out', () => {
    const oldId = addHintAged('Hint from 40 days ago.', 40);
    const youngId = addHintAged('Hint from 2 days ago.', 2);
    getWakeContextBuilder().getWakeUpText(undefined, { bypassCache: true });
    expect(getWakeContextBuilder().getHint(oldId)?.usageCount).toBe(0);
    expect(getWakeContextBuilder().getHint(youngId)?.usageCount).toBe(1);
  });
});
