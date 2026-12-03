import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SqliteDriver } from '../db/sqlite-driver';
import { runLoopMigrations } from '../orchestration/loop-schema';

const loopStore = vi.hoisted(() => ({ db: null as unknown }));
vi.mock('../orchestration/loop-store', () => ({ getLoopStoreService: () => ({ getDb: () => loopStore.db }) }));

import { getSpareTimeTicketStore } from './spare-time-ticket-store-singleton';

describe('getSpareTimeTicketStore', () => {
  let db: SqliteDriver;
  beforeEach(() => { db = new Database(':memory:') as unknown as SqliteDriver; runLoopMigrations(db); });
  afterEach(() => { loopStore.db = null; db.close(); });

  it('returns null when the loop-store database is not available', () => {
    loopStore.db = null;
    expect(getSpareTimeTicketStore()).toBeNull();
  });

  it('returns a store over the loop-store database when it is', () => {
    loopStore.db = db;
    const store = getSpareTimeTicketStore();
    expect(store).not.toBeNull();
    expect(store?.confirm({ linearId: 'lin-1', identifier: 'ORC-1', address: 'a', teamId: 't', projectId: null, priority: 0,
      title: 'T', brief: 'B', hash: 'h', at: 1 })).toBe(true);
    expect(db.prepare('SELECT COUNT(*) AS n FROM spare_time_tickets').get<{ n: number }>()?.n).toBe(1);
  });
});
