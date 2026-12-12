import type { InstanceStatus } from '@contracts/types/instance-events';

export type SessionRowState = 'needs-you' | 'working' | 'failed' | 'finished' | 'ready';

/**
 * The one state a session row shows. `unread` is the store's
 * `hasUnreadCompletion` flag: set when a turn ends while the session is not
 * open, cleared when it is opened, so `finished` and `failed` last only until
 * the session has been looked at. This renames no session status; it names the
 * unread mark (a blue dot for Finished, the word Failed). `working` covers
 * every reason the row draws a ring on its badge (a turn, a loop, background
 * work, a pending wake-up), so a ring never shows beside the Needs-you dot or
 * the Finished dot.
 */
export function sessionRowState(input: {
  needsYou: boolean;
  working: boolean;
  status: InstanceStatus;
  unread: boolean;
}): SessionRowState {
  if (input.needsYou) return 'needs-you';
  if (input.working) return 'working';
  if (input.unread && input.status === 'error') return 'failed';
  if (input.unread) return 'finished';
  return 'ready';
}
