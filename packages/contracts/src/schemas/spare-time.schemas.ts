/**
 * The "Spare time" calls between the pages and the main process.
 *
 * The page is read-only: it lists what Harness may take from Linear, what it is doing, and how each ticket ended, and it
 * can stop a running ticket. Approving is done in Linear, so there is no confirm call.
 *
 * Ticket text is other people's text. The results here carry a ticket's title and nothing else of it: never the
 * description, the comments or the brief. A title is shown as plain text. Every object is strict, so a field added in the
 * main process without being named here fails the parse instead of reaching the page.
 */
import { z } from 'zod';

/** Linear's long id for a ticket: opaque text from Harness's own side. */
const TicketIdSchema = z.string().trim().min(1).max(200);

export const SpareTimeNoPayloadSchema = z.object({}).strict();
export type SpareTimeNoPayload = z.infer<typeof SpareTimeNoPayloadSchema>;

export const SpareTimeStopPayloadSchema = z.object({ linearId: TicketIdSchema }).strict();
export type SpareTimeStopPayload = z.infer<typeof SpareTimeStopPayloadSchema>;

/** An own team with a ready status, and whether its tickets can be taken. `reasons` are Harness's own sentences. */
export const SpareTimeTeamViewSchema = z.object({
  teamName: z.string(),
  ready: z.boolean(),
  reasons: z.array(z.string()),
}).strict();
export type SpareTimeTeamView = z.infer<typeof SpareTimeTeamViewSchema>;

/** A ticket in a ready status that Harness has not taken. */
export const SpareTimeWaitingRowSchema = z.object({
  linearId: z.string(),
  /** The short address, such as `COM-123`. */
  identifier: z.string(),
  /** From Linear. Shown as plain text, never as markup. */
  title: z.string(),
  /** The team's name when it is known, otherwise null. */
  teamName: z.string().nullable(),
  /** Linear's own number: 1 urgent to 4 low, 0 for none. */
  priority: z.number().int(),
  /** Its place in the queue (1 is next); null for a ticket Harness cannot take, with `reason` saying why. */
  position: z.number().int().min(1).nullable(),
  /** Why this ticket cannot be taken, or why Harness passed it over the last time it looked. Words written by Harness. */
  reason: z.string().nullable(),
}).strict();
export type SpareTimeWaitingRow = z.infer<typeof SpareTimeWaitingRowSchema>;

/** A ticket Harness took: running, landed, or handed back. */
export const SpareTimeClaimRowSchema = z.object({
  claimId: z.string(),
  linearId: z.string(),
  identifier: z.string(),
  /** From Linear, as it was when Harness took the ticket. Shown as plain text, never as markup. */
  title: z.string(),
  teamName: z.string().nullable(),
  priority: z.number().int(),
  /** The account the run used. The label is its name on the Accounts page, or null if it is gone. */
  account: z.object({
    provider: z.string(),
    accountProfileId: z.string(),
    label: z.string().nullable(),
  }).strict(),
  /** The Plan Queue run that is doing, or did, the work. */
  runId: z.string(),
  /** Only a handed-back row has one: the reason, in Harness's words. */
  reason: z.string().nullable(),
  /** True when Harness gave up writing to this ticket in Linear (the status move or a comment), so Linear may not show what happened. */
  linearWriteFailed: z.boolean(),
  claimedAt: z.number(),
  finishedAt: z.number().nullable(),
}).strict();
export type SpareTimeClaimRow = z.infer<typeof SpareTimeClaimRowSchema>;

export const SpareTimeListSchema = z.object({
  /**
   * `read`: the queue is from Linear. `held`: Linear work is held and `note` says why. `unreadable`: Linear could not be
   * read and `note` says so. When it is not `read`, `teams` and `waiting` are empty; the claims are still listed.
   */
  status: z.enum(['read', 'held', 'unreadable']),
  note: z.string().nullable(),
  /** When the queue was read from Linear, and how old it is; null when it was not read. */
  readAt: z.number().nullable(),
  ageMs: z.number().nullable(),
  /** Why nothing is starting right now, in Harness's words; null when an account can start or nothing is waiting. */
  startNote: z.string().nullable(),
  /** The earliest time an account that is waiting for its window is expected to be able to start, or null. */
  nextStartAt: z.number().nullable(),
  teams: z.array(SpareTimeTeamViewSchema),
  /** Tickets Harness can take first, in order, then the ones it cannot. */
  waiting: z.array(SpareTimeWaitingRowSchema),
  running: z.array(SpareTimeClaimRowSchema),
  /** The latest ones, newest first. */
  landed: z.array(SpareTimeClaimRowSchema),
  /** The latest ones, newest first. */
  handedBack: z.array(SpareTimeClaimRowSchema),
}).strict();
export type SpareTimeList = z.infer<typeof SpareTimeListSchema>;

export const SpareTimeStopResultSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('stopping') }).strict(),
  z.object({ kind: z.literal('refused'), reason: z.string() }).strict(),
]);
export type SpareTimeStopResult = z.infer<typeof SpareTimeStopResultSchema>;

/** One account as the Accounts page's status line and the list show it. */
export const SpareAccountStatusViewSchema = z.object({
  provider: z.string(),
  accountProfileId: z.string(),
  label: z.string(),
  decision: z.object({
    mayStart: z.boolean(),
    reason: z.enum([
      'off', 'account-not-allowed', 'paid-credits-on', 'no-reading', 'stale-reading', 'outside-window',
      'too-close-to-reset', 'week-full', 'five-hour-full', 'in-use', 'at-capacity', 'kept-back',
    ]).nullable(),
    keptBackPercent: z.number().nullable(),
    usageLeftPercent: z.number().nullable(),
    windowOpensAt: z.number().nullable(),
    estimatedStartAt: z.number().nullable(),
    stop: z.enum(['five-hour', 'week', 'paid-credits']).nullable(),
  }).strict(),
  held: z.object({ reason: z.string() }).strict().nullable(),
  noApprovedTickets: z.boolean(),
  linearProblem: z.string().nullable(),
  noTicketStore: z.boolean(),
  runningJobs: z.number().int().min(0),
  finishedThisWeek: z.number().int().min(0),
}).strict();
export type SpareAccountStatusView = z.infer<typeof SpareAccountStatusViewSchema>;

export const SpareTimeAccountsSchema = z.object({ accounts: z.array(SpareAccountStatusViewSchema) }).strict();
export type SpareTimeAccounts = z.infer<typeof SpareTimeAccountsSchema>;

/** Something in the list or an account's status may have changed; the page asks again. It carries no ticket text. */
export const SpareTimeChangedEventSchema = z.object({ at: z.number() }).strict();
export type SpareTimeChangedEvent = z.infer<typeof SpareTimeChangedEventSchema>;
