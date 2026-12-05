/**
 * The app's one way to the spare-time claim and outbox tables, over the same database as the queue. The two stores are
 * made once per database handle and shared (the claim store records its events through the outbox store), and made again
 * if the loop store hands out another handle. Null when the database is not available (the queue did not start).
 */
import type { SqliteDriver } from '../db/sqlite-driver';
import { getLoopStoreService } from '../orchestration/loop-store';
import { SpareTimeClaimStore } from './spare-time-claim-store';
import { SpareTimeOutboxStore } from './spare-time-outbox-store';

let cached: { db: SqliteDriver; claims: SpareTimeClaimStore; outbox: SpareTimeOutboxStore } | null = null;

function stores(): NonNullable<typeof cached> | null {
  const db = getLoopStoreService().getDb();
  if (!db) return null;
  if (cached?.db !== db) {
    const outbox = new SpareTimeOutboxStore(db);
    cached = { db, outbox, claims: new SpareTimeClaimStore(db, outbox) };
  }
  return cached;
}

export function getSpareTimeClaimStore(): SpareTimeClaimStore | null {
  return stores()?.claims ?? null;
}

export function getSpareTimeOutboxStore(): SpareTimeOutboxStore | null {
  return stores()?.outbox ?? null;
}

export function _resetSpareTimeClaimStoresForTesting(): void {
  cached = null;
}
