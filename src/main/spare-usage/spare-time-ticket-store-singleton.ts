/**
 * The app's one way to the "Spare time" ticket table (`spare_time_tickets`), over the same database as the queue. It is a
 * thin wrapper over the driver, so a new one is made on each ask: nothing is cached that could outlive the database, and
 * there is nothing to reset between tests (they replace this module, as the Linear ticket table's tests do). Null when
 * the database is not available (the queue did not start).
 */
import { getLoopStoreService } from '../orchestration/loop-store';
import { SpareTimeTicketStore } from './spare-time-ticket-store';

export function getSpareTimeTicketStore(): SpareTimeTicketStore | null {
  const db = getLoopStoreService().getDb();
  return db ? new SpareTimeTicketStore(db) : null;
}
