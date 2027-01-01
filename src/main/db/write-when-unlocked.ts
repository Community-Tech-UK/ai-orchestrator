import type { SqliteDriver } from './sqlite-driver';

const RETRY_MS = 25;
/** Far longer than a normal wait, because this one holds nothing up: a slow delete in a worker can keep the lock for tens of seconds. */
const MAX_WAIT_MS = 120_000;

/**
 * Runs `write` in one transaction without freezing this thread while another connection holds the database's write lock.
 *
 * SQLite's own wait (`busy_timeout`) sleeps inside the call, so on the main thread the whole app stops for as long as a
 * worker's write takes (LT-1415). This asks for the lock without waiting and lets the event loop run between tries.
 * Once the lock is held, nothing in `write` has to wait for another connection.
 */
export async function writeWhenUnlocked<T>(db: SqliteDriver, write: () => T, maxWaitMs = MAX_WAIT_MS): Promise<T> {
  const giveUpAt = performance.now() + maxWaitMs;
  let lockedOut = tryToBegin(db);
  while (lockedOut) {
    if (performance.now() >= giveUpAt) throw lockedOut;
    await new Promise<void>((resolve) => setTimeout(resolve, RETRY_MS));
    lockedOut = tryToBegin(db);
  }
  try {
    const result = write();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    // SQLite may have rolled back already (a full disk, say); the first error is the one to report.
    try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
    throw error;
  }
}

/** Starts a transaction that holds the write lock, or returns SQLite's error when another connection has it. */
function tryToBegin(db: SqliteDriver): Error | null {
  const busyTimeout = db.pragma('busy_timeout', { simple: true });
  db.pragma('busy_timeout = 0');
  try {
    // Take the write lock up front: a transaction that starts with a read fails at once if another writer commits first.
    db.exec('BEGIN IMMEDIATE');
    return null;
  } catch (error) {
    if (error instanceof Error && 'code' in error && String(error.code).startsWith('SQLITE_BUSY')) return error;
    throw error;
  } finally {
    db.pragma(`busy_timeout = ${busyTimeout}`);
  }
}
