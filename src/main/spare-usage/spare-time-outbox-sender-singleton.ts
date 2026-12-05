/**
 * Wires the spare-time outbox sender to the real outbox table, the real saved team rules and Harness's Linear write. This is
 * the one file outside the Linear folder that may name `linear-write` (the scan test in
 * `linear-not-agent-reachable.spec.ts` lists it on purpose): the sender itself is given plain functions.
 *
 * The status read is not here. Reading a ticket's current status id comes with the queue reader (step 5), so the caller
 * that starts the sender (step 8) passes it in. Nothing calls this yet.
 */
import { getSettingsManager } from '../core/config/settings-manager';
import { listLinearComments, moveLinearTicket, postLinearComment } from '../plan-queue/linear/linear-write';
import { getSpareTimeOutboxStore } from './spare-time-claim-store-singleton';
import { SpareTimeOutboxSender, type SpareTimeTicketStatusRead } from './spare-time-outbox-sender';
import type { SpareTimeOutboxStore } from './spare-time-outbox-store';

let instance: { store: SpareTimeOutboxStore; sender: SpareTimeOutboxSender } | null = null;

/** The app's one sender, made on first use, or null while the database is not available. */
export function getSpareTimeOutboxSender(readTicketStatus: (identifier: string) => Promise<SpareTimeTicketStatusRead>): SpareTimeOutboxSender | null {
  const store = getSpareTimeOutboxStore();
  if (!store) return null;
  // Made again if the loop store hands out another database handle, so a sender never writes to a closed one.
  if (instance?.store !== store) {
    instance = {
      store,
      sender: new SpareTimeOutboxSender({
        store,
        readTicketStatus,
        moveTicket: (identifier, statusId) => moveLinearTicket(identifier, statusId),
        postComment: (identifier, body) => postLinearComment(identifier, body),
        listComments: (identifier) => listLinearComments(identifier),
        readTeams: () => getSettingsManager().getAll().planQueueLinearTeams ?? [],
        now: () => Date.now(),
      }),
    };
  }
  return instance.sender;
}

export function _resetSpareTimeOutboxSenderForTesting(): void {
  instance = null;
}
