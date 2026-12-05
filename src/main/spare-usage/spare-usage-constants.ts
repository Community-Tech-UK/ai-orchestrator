/**
 * The numbers behind "use what's left before the weekly reset".
 *
 * They are constants, not settings, in this version (spec rule list, last
 * paragraph). One file keeps them in one place so a change is one edit and the
 * decision tests read them instead of repeating them.
 */

const HOUR_MS = 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;

export const SPARE_USAGE_HOUR_MS = HOUR_MS;

/** Spare work may start this long before the weekly reset, and not earlier. */
export const SPARE_USAGE_WINDOW_HOURS = 36;

/** Points of the week kept back per hour still to go, when no other account can take the work. */
export const KEEP_BACK_POINTS_PER_HOUR_ALONE = 2;
/** The same, when another account of the same provider still has usage. */
export const KEEP_BACK_POINTS_PER_HOUR_WITH_OTHER = 1;

/** "Another account still has usage": at least this much of its week left... */
export const OTHER_ACCOUNT_MIN_WEEK_LEFT_PERCENT = 20;
/** ...and its 5-hour window under this much used. */
export const OTHER_ACCOUNT_MAX_FIVE_HOUR_PERCENT = 70;

/** No new job when the 5-hour window is this much used or more. */
export const FIVE_HOUR_NO_START_PERCENT = 70;
/** A running job is stopped when the 5-hour window reaches this much used. */
export const FIVE_HOUR_STOP_PERCENT = 90;

/** No new job, and a running one is stopped, when the week reaches this much used. */
export const WEEK_STOP_PERCENT = 98;

/** No new job when the weekly reset is closer than this. */
export const MIN_TIME_BEFORE_RESET_MS = 30 * MINUTE_MS;

/** The account's own weekly figure must have been really read this recently. */
export const FRESH_READING_MS = 15 * MINUTE_MS;
/** The other account's figure only picks the rate, so it may be older. */
export const OTHER_ACCOUNT_FRESH_READING_MS = 30 * MINUTE_MS;

/** No new job on an account within this long of James's own use of it. */
export const OWN_USE_QUIET_MS = 30 * MINUTE_MS;

/** One run at a time on an account: a build is heavy, and a stopped one is handed back, not retried. */
export const MAX_SPARE_JOBS_PER_ACCOUNT = 1;

/** At most one forced usage reading per account in this time. */
export const FORCED_READING_INTERVAL_MS = 5 * MINUTE_MS;

/**
 * A Linear write that has failed this many times in a row is given up on (dropped), so one stuck write cannot hold the
 * ticket's later ones for ever. With the sender's back-off (1, 2, 4, 8 minutes, then 10 minutes each) the 147 waits
 * before the 148th failure add up to 1,445 minutes, a little over a day.
 */
export const OUTBOX_MAX_FAILURES = 148;
