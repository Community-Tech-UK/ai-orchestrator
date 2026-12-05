/**
 * The status a ticket is in right now, for the spare-time outbox (`spare-time-outbox-sender.ts`) which must look before it
 * moves a ticket. Linear's ticket reads send a status name and kind but never an id, so this is one `get_issue` that asks
 * for the state history alone and takes the stay that has not ended (`linear-state-history.ts`).
 *
 * It throws when Linear cannot be read, and when the ticket's history has no open stay or cannot be used: a status Harness
 * cannot name is never guessed, so the caller waits and tries again. A ticket that is deleted or archived is `gone`, not
 * a failure. Nothing here keeps or logs ticket text: a status id is Linear's own.
 */
import { callLinearTool, type LinearCallDependencies } from './linear-call';
import { isLinearCallError } from './linear-errors';
import { currentStatusId, statusStays } from './linear-state-history';
import { LinearStateHistoryReadSchema } from './linear-ticket-schemas';

/** How the connector says it has no such ticket. Only matched, never shown: it is Linear's own wording. */
const NO_SUCH_TICKET = /not found|does not exist|no such|archived|deleted/i;

export type LinearTicketStatusRead = { kind: 'status'; statusId: string } | { kind: 'gone' };

export const LINEAR_STATUS_UNREADABLE = 'Linear did not say which status this ticket is in.';

export async function readTicketStatus(identifier: string, dependencies?: LinearCallDependencies): Promise<LinearTicketStatusRead> {
  try {
    const read = await callLinearTool('get_issue', { id: identifier, fields: ['stateHistory'] }, LinearStateHistoryReadSchema, dependencies);
    const statusId = currentStatusId(statusStays(read.stateHistory));
    if (statusId === null) throw new Error(LINEAR_STATUS_UNREADABLE);
    return { kind: 'status', statusId };
  } catch (error) {
    if (isLinearCallError(error) && error.code === 'unexpected-result' && error.detail && NO_SUCH_TICKET.test(error.detail)) return { kind: 'gone' };
    throw error;
  }
}
