/**
 * What marks a spare-time run: Harness made it from a Linear ticket without a person starting it. It has one ticket, one
 * account and no owning session, so no session may control it and no question goes to James about its ticket.
 */

/** The `parentInstanceId` of every spare-time run. No session ever has this id, so every parent code path sees "no owner". */
export const SPARE_TIME_PARENT_ID = 'spare-time';

/** The name the run's items record for a stop that Harness's spare-time service made. */
export const SPARE_TIME_ACTOR = 'spare-time';

/**
 * Said when anything tries to restart or land a spare-time job. Once a run is handed back its ticket is back with Linear, so
 * the way on is a new approval there, which makes a new run. The page's buttons carry the same sentence as their reason.
 */
export const SPARE_TIME_APPROVE_AGAIN = 'Approve it again in Linear: move the ticket to Ready for Harness.';

/**
 * True for a run made for spare time. Runs saved before spare time existed have no flag and are page runs. A stand-in run
 * with no config at all (the authority specs use them) is not a spare-time run either.
 */
export function isSpareTimeRun(run: { config?: { linear?: { spareTime?: true } } }): boolean {
  return run.config?.linear?.spareTime === true;
}
