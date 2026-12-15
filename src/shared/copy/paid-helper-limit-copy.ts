/**
 * Wording for the daily spending limit on paid helper models. It caps paid models only, so it
 * never reads as a limit on the local models, and it promises nothing about who does the work
 * meanwhile: that depends on the local models' own state, which is said separately.
 * The notice stays up until the limit's day ends, even if the limit is raised or a smaller job
 * still fits, so it reports what happened and when rather than what Harness is doing now.
 * The limit's day is a UTC day, so it never says "today"; times are shown on the local clock.
 */
export const PAID_HELPER_LIMIT_CHIP = 'paid helper limit hit';

export const PAID_HELPER_LIMIT_TITLE = 'Paid helper models hit their daily limit';

const clock = (at: number): string =>
  new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });

export function paidHelperLimitDetail(blockedAt: number, resetsAt: number): string {
  return `At ${clock(blockedAt)} Harness turned down a paid helper job because it would have gone over the daily spending limit for paid helper models. The limit resets at ${clock(resetsAt)}.`;
}
