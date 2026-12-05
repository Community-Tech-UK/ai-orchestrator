import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SqliteDriver } from '../db/sqlite-driver';

const loopStore = vi.hoisted(() => ({ db: null as unknown }));
vi.mock('../orchestration/loop-store', () => ({ getLoopStoreService: () => ({ getDb: () => loopStore.db }) }));

import {
  _resetSpareTimeClaimStoresForTesting, getSpareTimeClaimStore, getSpareTimeOutboxStore,
} from './spare-time-claim-store-singleton';
import { claimInput, claimWrites, newLoopDb } from './spare-time-outbox.test-helpers';

describe('the spare-time claim and outbox stores', () => {
  let db: SqliteDriver;
  beforeEach(() => { _resetSpareTimeClaimStoresForTesting(); db = newLoopDb(); });
  afterEach(() => { loopStore.db = null; db.close(); });

  it('are null when the loop-store database is not available', () => {
    loopStore.db = null;
    expect(getSpareTimeClaimStore()).toBeNull();
    expect(getSpareTimeOutboxStore()).toBeNull();
  });

  it('share one database, so a claim\'s writes are in the outbox store the sender reads', () => {
    loopStore.db = db;
    const claim = getSpareTimeClaimStore()!.claimTicket(claimInput('ORC-1'), claimWrites);
    expect(getSpareTimeOutboxStore()!.listForTicket('lin-ORC-1').map((row) => row.claimId)).toEqual([claim.id, claim.id]);
    expect(getSpareTimeClaimStore()).toBe(getSpareTimeClaimStore());
  });

  it('are made again over a different database handle, and again after a reset', () => {
    loopStore.db = db;
    const first = getSpareTimeClaimStore();
    const other = newLoopDb();
    try {
      loopStore.db = other;
      expect(getSpareTimeClaimStore()).not.toBe(first);
      loopStore.db = db;
      _resetSpareTimeClaimStoresForTesting();
      expect(getSpareTimeClaimStore()).not.toBe(first);
    } finally { other.close(); }
  });
});
