/**
 * The "Spare time" calls between the pages and the main process.
 *
 * Ticket text is other people's text. The results here carry none except where a page has to show it: the show call
 * returns the brief, a done row carries its result, and every row carries its title, which the page shows as plain text.
 * Every object is strict, so a field added in the main process without being named here fails the parse instead of
 * reaching the page.
 */
import { z } from 'zod';

/** Linear's long id for a ticket, or a one-use confirmation token. Both are opaque text from Harness's own side. */
const TicketIdSchema = z.string().trim().min(1).max(200);
const TokenSchema = z.string().trim().min(1).max(200);

export const SpareTimeNoPayloadSchema = z.object({}).strict();
export type SpareTimeNoPayload = z.infer<typeof SpareTimeNoPayloadSchema>;

/** Show one ticket: reads it, and returns the exact text an AI would be given, with a token that confirms exactly it. */
export const SpareTimeShowPayloadSchema = z.object({ linearId: TicketIdSchema }).strict();
export type SpareTimeShowPayload = z.infer<typeof SpareTimeShowPayloadSchema>;

export const SpareTimeConfirmPayloadSchema = z.object({ token: TokenSchema }).strict();
export type SpareTimeConfirmPayload = z.infer<typeof SpareTimeConfirmPayloadSchema>;

export const SpareTimeUnconfirmPayloadSchema = z.object({ linearId: TicketIdSchema }).strict();
export type SpareTimeUnconfirmPayload = z.infer<typeof SpareTimeUnconfirmPayloadSchema>;

export const SpareTimeStopPayloadSchema = z.object({ linearId: TicketIdSchema }).strict();
export type SpareTimeStopPayload = z.infer<typeof SpareTimeStopPayloadSchema>;

/**
 * Where a ticket stands, in the words the list uses:
 * - `waiting`: on the list, not yet confirmed (`canRead` says whether it can be);
 * - `cannot-confirm`: on the list, and `reason` says why it cannot be confirmed;
 * - the rest are the ticket table's own states.
 */
export const SPARE_TIME_VIEW_STATES = ['waiting', 'cannot-confirm', 'confirmed', 'running', 'done', 'changed', 'stopped', 'removed'] as const;
export const SpareTimeViewStateSchema = z.enum(SPARE_TIME_VIEW_STATES);
export type SpareTimeViewState = z.infer<typeof SpareTimeViewStateSchema>;

export const SpareTimeTicketViewSchema = z.object({
  linearId: z.string(),
  /** The short address, such as `COM-123`. */
  identifier: z.string(),
  /** From Linear. Shown as plain text, never as markup. */
  title: z.string(),
  /** The ticket's address in Linear's web app. */
  address: z.string(),
  /** The team's name when it is known, otherwise null. */
  teamName: z.string().nullable(),
  /** Linear's own number: 1 urgent to 4 low, 0 for none. */
  priority: z.number().int(),
  state: SpareTimeViewStateSchema,
  /** The reason it cannot be confirmed, or the reason the last attempt stopped. Words written by Harness. */
  reason: z.string().nullable(),
  /** Stopped attempts so far, 0 to 3. */
  attempts: z.number().int().min(0),
  /** The "Read and confirm" control may be offered: the ticket can be shown now. */
  canRead: z.boolean(),
  /** Set while the ticket is running. The label is the account's name on the Accounts page, or null if it is gone. */
  runningOn: z.object({
    provider: z.string(),
    accountProfileId: z.string(),
    label: z.string().nullable(),
  }).strict().nullable(),
  startedAt: z.number().nullable(),
  finishedAt: z.number().nullable(),
  /** Only a done row has one. */
  result: z.string().nullable(),
}).strict();
export type SpareTimeTicketView = z.infer<typeof SpareTimeTicketViewSchema>;

export const SpareTimeListSchema = z.object({
  /**
   * `listed`: the list is from Linear. `held`: Linear work is held and `note` says why. `label-problem`: `note` says
   * what is wrong with the label. When it is not `listed`, only tickets Harness already holds are returned.
   */
  status: z.enum(['listed', 'held', 'label-problem']),
  note: z.string().nullable(),
  /** When the list was read from Linear, and how old it is; null when it was not read. */
  readAt: z.number().nullable(),
  ageMs: z.number().nullable(),
  tickets: z.array(SpareTimeTicketViewSchema),
}).strict();
export type SpareTimeList = z.infer<typeof SpareTimeListSchema>;

/** The show call's answer. The brief is in no other result. */
export const SpareTimeShowResultSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('shown'),
    token: z.string(),
    title: z.string(),
    brief: z.string(),
    expiresAt: z.number(),
  }).strict(),
  z.object({
    kind: z.literal('too-long'),
    title: z.string(),
    brief: z.string(),
    message: z.string(),
  }).strict(),
  z.object({ kind: z.literal('refused'), reason: z.string() }).strict(),
]);
export type SpareTimeShowResult = z.infer<typeof SpareTimeShowResultSchema>;

export const SpareTimeConfirmResultSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('confirmed'), linearId: z.string() }).strict(),
  z.object({ kind: z.literal('refused'), reason: z.string() }).strict(),
]);
export type SpareTimeConfirmResult = z.infer<typeof SpareTimeConfirmResultSchema>;

export const SpareTimeUnconfirmResultSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('taken-back') }).strict(),
  z.object({ kind: z.literal('refused'), reason: z.string() }).strict(),
]);
export type SpareTimeUnconfirmResult = z.infer<typeof SpareTimeUnconfirmResultSchema>;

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
  noConfirmedTickets: z.boolean(),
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
