/**
 * Marks the session James starts from the Set aside tab as that folder's Set aside agent. The queue sets it
 * (plan-queue-set-aside.ts), and session continuity carries it across a restart, because a revived session gets
 * new metadata and would otherwise lose the agent's tools.
 */
export const SET_ASIDE_FOLDER_METADATA = 'planQueueSetAsideFolder';

/** The folder this session sorts out, or undefined for every other session. */
export function setAsideFolderOf(metadata: Record<string, unknown> | undefined): string | undefined {
  const folder = metadata?.[SET_ASIDE_FOLDER_METADATA];
  return typeof folder === 'string' && folder ? folder : undefined;
}

/**
 * Set on a new Set aside agent whose folder held no job from a Linear ticket when it started, and removed (never set
 * again) before the agent is handed the details of a job that comes from one (`plan-queue-set-aside.ts`). It lets the
 * agent start sessions on other computers, which a session holding ticket text may not (`linear-run-session.ts`). It is
 * not carried across a restart, so a revived agent is treated as one that may have seen ticket text.
 */
export const SET_ASIDE_TICKET_FREE_METADATA = 'planQueueSetAsideTicketFree';

export function isSetAsideTicketFree(metadata: Record<string, unknown> | undefined): boolean {
  return metadata?.[SET_ASIDE_TICKET_FREE_METADATA] === true;
}
