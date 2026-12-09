/**
 * The repository map on/off trial (December plan 11, step 6).
 *
 * Half of fresh sessions get the map and half do not, so `npm run audit:repo-map` can compare how much of what each
 * session goes on to read the map listed. The end date is written here, not read from the session-policy log, because
 * that log deletes its day files after 60 days and a start read from it would begin the trial again. After the date
 * every session gets the map and nothing is recorded.
 */

/** Six weeks after the step was built (9 December 2026). */
export const REPO_MAP_TRIAL_ENDS_AT = '2027-01-20T00:00:00.000Z';

export type RepoMapArm = 'on' | 'off';

/** 'on' or 'off' by the parity of the instance id's last character, so one session always lands in the same arm. */
export function repoMapArmFor(instanceId: string): RepoMapArm {
  return instanceId.charCodeAt(instanceId.length - 1) % 2 === 0 ? 'on' : 'off';
}

export function repoMapTrialActive(now: number = Date.now()): boolean {
  return now < Date.parse(REPO_MAP_TRIAL_ENDS_AT);
}
