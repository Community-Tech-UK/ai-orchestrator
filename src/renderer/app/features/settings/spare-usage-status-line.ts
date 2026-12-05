/**
 * The one line under an account's "Use what's left before the weekly reset" switch, written from the status the main
 * process returned for that account (`spare-time:accounts`). Plain words, no ticket text: every number and time here
 * comes from the status, and nothing in it is markup.
 */

import type { SpareAccountStatusView } from '@contracts/schemas/spare-time';

const tickets = (count: number): string => `${count} ${count === 1 ? 'ticket' : 'tickets'}`;

/** "Saturday 14:00": the weekday and the 24-hour time in the user's own time zone. */
export function dayAndTime(at: number): string {
  const when = new Date(at);
  const day = when.toLocaleDateString('en-GB', { weekday: 'long' });
  const time = when.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false });
  return `${day} ${time}`;
}

/**
 * What the account is doing, in the order that matters most to the person reading it: what stops it entirely, then
 * what it is doing, then what it is waiting for. Null only when the switch is off, which the page never asks about.
 */
export function spareUsageStatusLine(status: SpareAccountStatusView, now: number): string | null {
  const { decision } = status;
  if (decision.reason === 'off') return null;
  if (decision.reason === 'account-not-allowed') {
    return "Not running: this account's Automatic use is not set to Allowed";
  }
  if (decision.reason === 'paid-credits-on' || decision.stop === 'paid-credits') {
    return 'Not running while paid extra credits are allowed';
  }
  if (status.runningJobs > 0) return `Working on ${tickets(status.runningJobs)}`;
  if (decision.reason === 'no-reading' || decision.reason === 'stale-reading') return 'Waiting for a usage reading';
  if (status.noTicketStore) return 'Not running: Harness could not open its list of tickets';
  if (decision.reason === 'in-use') return 'Waiting while you use this account';

  if (decision.mayStart) {
    if (status.linearProblem) return status.linearProblem;
    if (status.held) return 'Paused with everything else';
    if (status.noApprovedTickets) return 'No approved tickets waiting';
    const at = decision.estimatedStartAt;
    return at !== null && at > now ? `Can start from about ${dayAndTime(at)}` : 'Can start now';
  }

  switch (decision.reason) {
    case 'outside-window':
      return decision.estimatedStartAt !== null
        ? `Can start from about ${dayAndTime(decision.estimatedStartAt)}`
        : 'Too close to the reset to start anything';
    case 'kept-back':
      return 'Holding the rest back until nearer the reset';
    case 'too-close-to-reset':
      return status.finishedThisWeek > 0
        ? `Finished ${tickets(status.finishedThisWeek)} this week`
        : 'Too close to the reset to start anything';
    case 'week-full':
      return status.finishedThisWeek > 0
        ? `Finished ${tickets(status.finishedThisWeek)} this week`
        : "This week's usage is all used";
    case 'five-hour-full':
      return 'Waiting for the 5-hour limit to ease';
    default:
      // 'at-capacity' with nothing running cannot happen; say what it means rather than show nothing.
      return 'Already working on as many tickets as it may';
  }
}
