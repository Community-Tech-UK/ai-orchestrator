/**
 * After a repeating job fails the limit's worth of runs in a row it is not switched off at once: it is tried at most
 * once a day for this long first. The main process applies it; the Automations page says when it ends.
 */
export const AUTOMATION_FAILURE_GRACE_DAYS = 14;
export const AUTOMATION_FAILURE_GRACE_MS = AUTOMATION_FAILURE_GRACE_DAYS * 24 * 60 * 60 * 1000;
