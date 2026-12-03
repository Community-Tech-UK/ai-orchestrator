/**
 * The app's one "Spare time" confirm service, wired to the real reader, ticket table, Linear read and team rules. Kept
 * apart from the service so its tests never load the app's singletons. One service, so a token the page was given is
 * the token the confirm call finds.
 */
import { randomUUID } from 'node:crypto';
import { getSettingsManager } from '../core/config/settings-manager';
import { getLinearConnectionService } from '../plan-queue/linear/linear-connection-singleton';
import { readLiveTicket } from '../plan-queue/linear/linear-ticket-live-read';
import { SpareTimeConfirmService } from './spare-time-confirm';
import { getSpareTimeReader } from './spare-time-reader-singleton';
import { getSpareTimeTicketStore } from './spare-time-ticket-store-singleton';

let instance: SpareTimeConfirmService | null = null;

export function getSpareTimeConfirmService(): SpareTimeConfirmService {
  instance ??= new SpareTimeConfirmService({
    reader: getSpareTimeReader(),
    store: getSpareTimeTicketStore,
    readTicket: (identifier) => readLiveTicket(identifier),
    noteReadFailure: () => getLinearConnectionService().noteCallFailure(),
    readTeams: () => getSettingsManager().getAll().planQueueLinearTeams ?? [],
    now: () => Date.now(),
    newToken: () => randomUUID(),
  });
  return instance;
}

export function _resetSpareTimeConfirmServiceForTesting(): void {
  instance = null;
}
