/**
 * One ticket's "in the ready status since", for ordering the spare-time queue: one `get_issue` that asks for the state
 * history alone. Kept apart from `linear-state-history.ts` (which `linear-tickets.ts` uses) so the two never import
 * each other.
 */
import { callLinearTool, type LinearCallDependencies } from './linear-call';
import { isLinearCallError } from './linear-errors';
import { lastEnteredAt, statusStays } from './linear-state-history';
import { LinearStateHistoryReadSchema } from './linear-ticket-schemas';
import { isLinearCallLimitError, type LinearCallCounter } from './linear-tickets';

/**
 * When one ticket most recently went into one status, from one `get_issue` that asks for the history alone. Null when
 * the history cannot be read (Linear sent no history, or one Harness cannot use, or the call limit is spent): the caller
 * sorts that ticket last. A sign-in or reach problem is not a gap in one ticket's history and is thrown.
 */
export async function readReadySince(
  identifier: string,
  readyStatusId: string,
  counter: LinearCallCounter,
  dependencies?: LinearCallDependencies,
): Promise<number | null> {
  try {
    counter.beforeCall();
    const read = await callLinearTool('get_issue', { id: identifier, fields: ['stateHistory'] }, LinearStateHistoryReadSchema, dependencies);
    return lastEnteredAt(statusStays(read.stateHistory), readyStatusId);
  } catch (error) {
    if (isLinearCallLimitError(error) || (isLinearCallError(error) && error.code === 'unexpected-result')) return null;
    throw error;
  }
}
