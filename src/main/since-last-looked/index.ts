/**
 * How the rest of Harness adds a line to the "Since you last looked" page.
 *
 * Kept light (the loop database and nothing else), so anything can import it.
 */

import type { SinceLastLookedLine } from '../../shared/types/since-last-looked.types';
import { getLogger } from '../logging/logger';
import { getLoopStoreService } from '../orchestration/loop-store-service';
import { normaliseSinceLastLookedLine, SinceLastLookedStore } from './since-last-looked-store';

export type { SinceLastLookedLine };

const logger = getLogger('SinceLastLooked');

let store: SinceLastLookedStore | null = null;

/** Null while the loop database is not open. */
export function getSinceLastLookedStore(): SinceLastLookedStore | null {
  if (store) return store;
  const db = getLoopStoreService().getDb();
  if (db) store = new SinceLastLookedStore(db);
  return store;
}

/** Never throws, so a caller needs no `try`: a line that cannot be kept is dropped with one warning. */
export function addSinceLastLookedLine(line: SinceLastLookedLine): void {
  let key: unknown;
  let reason: string;
  try {
    // Read in here because even this can throw, and kept for the warning.
    key = line?.key;
    const now = Date.now();
    const result = normaliseSinceLastLookedLine(line, now);
    if ('dropped' in result) {
      reason = result.dropped;
    } else {
      const target = getSinceLastLookedStore();
      if (target) {
        target.addLine(result.line, now);
        return;
      }
      reason = 'the loop database is not open';
    }
  } catch (error) {
    reason = thrownText(error);
  }
  try {
    // Only text goes to the log: the logger can throw while printing anything else.
    logger.warn('A line for "Since you last looked" was dropped', { key: typeof key === 'string' ? key : undefined, reason });
  } catch {
    // The log itself failed (it runs its listeners before returning), so there is nowhere left to say so.
  }
}

/** What was thrown need not be an `Error`, and even asking it for its words can throw. */
function thrownText(thrown: unknown): string {
  try {
    return String(thrown instanceof Error ? thrown.message : thrown);
  } catch {
    return 'an error that cannot be read';
  }
}

export function _resetSinceLastLookedForTesting(): void {
  store = null;
}
