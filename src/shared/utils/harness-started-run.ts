/**
 * What marks a run Harness started itself for files James named: no session is behind it, so it is placed by its folder
 * alone and the Plan Queue page controls it. A session may adopt it, and from then on it is that session's run.
 */

/** The `parentInstanceId` of a run Harness owns. No session ever has this id, so every parent code path sees "no owner". */
export const HARNESS_RUN_PARENT_ID = 'harness';

export function isHarnessRun(run: { parentInstanceId: string }): boolean {
  return run.parentInstanceId === HARNESS_RUN_PARENT_ID;
}

/** What every start that takes its owner from outside Harness's own code says when it is given `HARNESS_RUN_PARENT_ID`. */
export const HARNESS_OWNER_REFUSED = 'Only Harness can start a run of its own. Choose a session to start this run.';
