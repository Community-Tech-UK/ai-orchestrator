import { z } from 'zod';

/** Longest a one-off wait may run, so a forgotten one always ends. */
export const MAIL_WAIT_MAX_MS = 30 * 24 * 60 * 60_000;
/** How far back a wait may look for something that already happened; it must also name an exact reference. */
export const MAIL_LOOK_BACK_MAX_SECONDS = 60 * 60;
/** A folder's name, with its mailbox's, as people and agents see it. */
export const MAIL_LABEL_MAX = 200;

export const MailWatchIdSchema = z.string().min(1).max(100);
export const MailRequestKeySchema = z.string().trim().min(8).max(200);
export const MailRouteSchema = z.enum(['wait', 'project', 'digest', 'browser']);
export const MailPurposeSchema = z.enum(['build', 'reply', 'application', 'support', 'digest', 'other']);

const EmailAddressSchema = z.string().trim().toLowerCase().max(320).regex(/^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]+$/);
const DomainSchema = z.string().trim().toLowerCase().max(253)
  .regex(/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9-]{2,}$/);

/** Every field given must match. A list matches when any of its entries does. No patterns or code. */
export const MailWatchFiltersSchema = z.object({
  senders: z.array(EmailAddressSchema).min(1).max(50).optional(),
  senderDomains: z.array(DomainSchema).min(1).max(50).optional(),
  recipients: z.array(EmailAddressSchema).min(1).max(20).optional(),
  subjectPhrase: z.string().trim().min(3).max(200).optional(),
  /** An exact build, ticket or application reference, matched as a whole word in the subject. */
  reference: z.string().trim().min(4).max(120).regex(/^[A-Za-z0-9][A-Za-z0-9._/#:+-]*[A-Za-z0-9]$/).optional(),
  /** Automatic replies, bounces and no-reply senders. On by default for waits, off for project rules. */
  includeAutomated: z.boolean().optional(),
}).strict();

const ClockTimeSchema = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
export const MailWatchHoursSchema = z.object({
  timezone: z.string().min(1).max(100).refine((zone) => {
    try { new Intl.DateTimeFormat('en-GB', { timeZone: zone }); return true; } catch { return false; }
  }, 'Unknown time zone'),
  start: ClockTimeSchema,
  end: ClockTimeSchema,
}).strict().refine((hours) => hours.start < hours.end, 'The hours must start before they end');

export const MailWatchRequestSchema = z.object({
  requestKey: MailRequestKeySchema,
  scopeRef: MailWatchIdSchema,
  route: MailRouteSchema,
  purpose: MailPurposeSchema,
  filters: MailWatchFiltersSchema,
  startsAt: z.number().int().min(0).optional(),
  expiresAt: z.number().int().min(0).optional(),
  jobId: z.string().min(1).max(100).optional(),
  hours: MailWatchHoursSchema.optional(),
  /** Seconds to hold a project match so a burst about one case starts one session. */
  groupingSeconds: z.number().int().min(0).max(600).optional(),
  lookBackSeconds: z.number().int().min(1).max(MAIL_LOOK_BACK_MAX_SECONDS).optional(),
  /** A review that does nothing but email: when its folders were fully read and hold nothing new, no AI is started. */
  skipWhenEmpty: z.boolean().optional(),
  /** Check this folder every few seconds for the first two minutes. */
  urgent: z.boolean().optional(),
}).strict().superRefine((request, ctx) => {
  const refuse = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
  const { filters } = request;
  const narrow = Boolean(filters.senders || filters.senderDomains || filters.recipients || filters.subjectPhrase || filters.reference);
  if (request.route !== 'digest' && !narrow) refuse('filters', 'Say which messages to match: a sender, address, phrase or reference.');
  if (request.purpose === 'build' && !filters.reference) refuse('filters', 'A build needs the exact reference its result will carry.');
  if (request.lookBackSeconds !== undefined && !filters.reference) refuse('lookBackSeconds', 'Looking back needs an exact reference.');
  if (request.route === 'wait') {
    if (request.expiresAt === undefined) refuse('expiresAt', 'A wait needs an end time.');
    if (request.jobId || request.hours || request.groupingSeconds !== undefined) refuse('route', 'A wait cannot name a job, hours or a grouping time.');
  }
  if ((request.route === 'project' || request.route === 'digest') && !request.jobId) refuse('jobId', 'Choose the scheduled job this mail is for.');
  if (request.route !== 'digest' && request.skipWhenEmpty !== undefined) refuse('skipWhenEmpty', 'Only a scheduled review can be skipped when nothing arrived.');
  if (request.route === 'digest' && request.hours) refuse('hours', 'A scheduled review hands emails over when its job runs, so it has no hours of its own.');
  if (request.route !== 'wait' && request.lookBackSeconds !== undefined) refuse('lookBackSeconds', 'Only a one-off wait can look back.');
  if (request.startsAt !== undefined && request.expiresAt !== undefined && request.expiresAt <= request.startsAt) refuse('expiresAt', 'The end must be after the start.');
});

export const MailDeliveryOutcomeSchema = z.enum(['handled', 'still-waiting', 'deferred']);
/** One result per item: a batch is never reported as done in a single claim. */
export const MailDeliveryResultSchema = z.object({
  batchId: MailWatchIdSchema,
  items: z.array(z.object({ matchId: MailWatchIdSchema, outcome: MailDeliveryOutcomeSchema }).strict()).min(1).max(200),
}).strict();

/** What an agent supplies for a one-off wait. Harness fills in who is asking, the route and the times. */
export const MailWaitArgsSchema = z.object({
  mailbox: z.string().min(1).max(MAIL_LABEL_MAX),
  purpose: z.enum(['build', 'reply', 'application', 'other']),
  requestKey: MailRequestKeySchema,
  filters: MailWatchFiltersSchema,
  waitMinutes: z.number().int().min(1).max(MAIL_WAIT_MAX_MS / 60_000),
  lookBackSeconds: z.number().int().min(1).max(MAIL_LOOK_BACK_MAX_SECONDS).optional(),
  urgent: z.boolean().optional(),
}).strict();
export const MailWatchRefArgsSchema = z.object({ watchId: MailWatchIdSchema }).strict();
/** Leave the reference out to list every wait and the mailboxes that can be watched. */
export const MailWaitStatusArgsSchema = z.object({ watchId: MailWatchIdSchema.optional() }).strict();
export const MailMatchRefArgsSchema = z.object({ matchId: MailWatchIdSchema }).strict();
export const MailMatchesArgsSchema = z.object({}).strict();

// ---- Between a laptop's Harness and the home base that reads the mail ----

/** Both computers must use the same version. Raise it when an older Harness would misread the change. */
export const MAIL_LINK_VERSION = 1;
export const MAIL_LINK_PAGE_ITEMS = 50;
/** Waits one computer may have open on a home base at a time. */
export const MAIL_LINK_MAX_WAITS = 200;
/** The answer to a wait asked for longer ago than a home base will look back. Asking again can't help. */
export const MAIL_LINK_TOO_OLD = 410;

const v = z.literal(MAIL_LINK_VERSION);
const MomentSchema = z.number().int().min(0);
const MailLinkStateSchema = z.enum(['pending', 'watching', 'matched', 'done', 'expired', 'cancelled', 'blocked']);
const MailLinkFolderSchema = z.object({
  scopeRef: MailWatchIdSchema,
  label: z.string().max(MAIL_LABEL_MAX),
  provider: z.enum(['graph', 'imap']),
  mode: z.enum(['off', 'trial', 'live']),
  paused: z.boolean(),
  health: z.enum(['starting', 'ok', 'retrying', 'permission-lost', 'folder-missing', 'resyncing', 'storage-blocked']),
  coveredThrough: MomentSchema.nullable(),
}).strict();
const MailLinkFoldersSchema = z.array(MailLinkFolderSchema).max(100);
/** `requestKey` is the laptop's own reference for the wait, so a repeat finds the first one. */
const MailLinkWaitRefSchema = z.object({ v, requestKey: MailRequestKeySchema }).strict();
const MailLinkReceiptSchema = z.object({
  v, watchId: MailWatchIdSchema, state: MailLinkStateSchema, coveredThrough: MomentSchema.nullable(),
}).strict();
const MailLinkItemSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('match'), matchId: MailWatchIdSchema, requestKey: MailRequestKeySchema, receivedAt: MomentSchema.nullable() }).strict(),
  z.object({
    kind: z.literal('ended'), matchId: MailWatchIdSchema, requestKey: MailRequestKeySchema, end: z.enum(['no-match', 'incomplete-check', 'permission-lost']),
  }).strict(),
]);
const DoneSchema = z.object({ v }).strict();

/** Everything a paired Harness may ask about email. Replies carry references, times and states, never an address, subject or message id. */
export const MAIL_LINK_OPERATIONS = {
  folders: { request: DoneSchema, reply: z.object({ v, folders: MailLinkFoldersSchema }).strict() },
  register: {
    request: z.object({
      v, requestKey: MailRequestKeySchema, scopeRef: MailWatchIdSchema, purpose: MailPurposeSchema, filters: MailWatchFiltersSchema,
      startsAt: MomentSchema, expiresAt: MomentSchema, urgent: z.boolean(),
    }).strict(),
    reply: MailLinkReceiptSchema,
  },
  status: { request: MailLinkWaitRefSchema, reply: MailLinkReceiptSchema },
  /** An email already found for a session that has closed goes to a person. One for a wait that was given up goes to nobody. */
  cancel: { request: MailLinkWaitRefSchema.extend({ end: z.enum(['cancelled', 'session-ended']) }), reply: DoneSchema },
  pull: {
    request: DoneSchema,
    reply: z.object({
      v,
      /** The same batch comes back until it is confirmed. */
      batch: z.object({ batchId: MailWatchIdSchema, items: z.array(MailLinkItemSchema).min(1).max(MAIL_LINK_PAGE_ITEMS) }).strict().nullable(),
      more: z.boolean(),
      /** Every wait still open or with something to collect. One that is missing has been ended by the home base. */
      waits: z.array(z.object({ requestKey: MailRequestKeySchema, state: MailLinkStateSchema }).strict()).max(MAIL_LINK_MAX_WAITS),
      folders: MailLinkFoldersSchema,
    }).strict(),
  },
  confirm: {
    request: z.object({ v, batchId: MailWatchIdSchema }).strict(),
    /** Taken back since the batch was sent, because access was removed or the wait was cancelled. */
    reply: z.object({ v, withdrawn: z.array(MailWatchIdSchema).max(MAIL_LINK_PAGE_ITEMS) }).strict(),
  },
  acknowledge: {
    request: z.object({
      v, items: z.array(z.object({ matchId: MailWatchIdSchema, outcome: MailDeliveryOutcomeSchema }).strict()).min(1).max(MAIL_LINK_PAGE_ITEMS),
    }).strict(),
    reply: DoneSchema,
  },
  'read-match': {
    request: z.object({ v, matchId: MailWatchIdSchema }).strict(),
    reply: z.object({
      v, purpose: MailPurposeSchema, receivedAt: MomentSchema.nullable(), reference: z.string().max(120).nullable(),
      buildOutcome: z.enum(['succeeded', 'failed', 'unknown']).nullable(),
    }).strict(),
  },
} as const;

// ---- What James can do on the Automations page ----

export const MailRuleDraftSchema = z.object({
  /** Present when an existing rule is being edited. */
  watchId: MailWatchIdSchema.optional(),
  jobId: z.string().min(1).max(100),
  route: z.enum(['project', 'digest']),
  scopeRef: MailWatchIdSchema,
  purpose: MailPurposeSchema,
  filters: MailWatchFiltersSchema,
  hours: MailWatchHoursSchema.optional(),
  groupingSeconds: z.number().int().min(0).max(600).optional(),
  expiresAt: z.number().int().min(0).optional(),
  skipWhenEmpty: z.boolean().optional(),
}).strict();

/** An invented message to try the rules with. It is matched in memory and never saved. */
export const MailPreviewMessageSchema = z.object({
  scopeRef: MailWatchIdSchema,
  from: EmailAddressSchema,
  to: EmailAddressSchema.optional(),
  subject: z.string().max(500),
}).strict();

export const MailWatchActionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('add-folder'), connectorId: z.string().min(1).max(200), folder: z.string().trim().min(1).max(200).optional() }).strict(),
  z.object({ action: z.literal('set-folder-mode'), scopeRef: MailWatchIdSchema, mode: z.enum(['off', 'trial', 'live']) }).strict(),
  /** James has looked through a folder where messages may have been missed. */
  z.object({ action: z.literal('folder-looked-through'), scopeRef: MailWatchIdSchema }).strict(),
  z.object({ action: z.literal('pause-folder'), scopeRef: MailWatchIdSchema, paused: z.boolean() }).strict(),
  z.object({ action: z.literal('remove-folder'), scopeRef: MailWatchIdSchema }).strict(),
  z.object({ action: z.literal('save-rule'), rule: MailRuleDraftSchema }).strict(),
  z.object({ action: z.literal('pause-rule'), watchId: MailWatchIdSchema, paused: z.boolean() }).strict(),
  /** Ends a rule or a session's wait. */
  z.object({ action: z.literal('cancel'), watchId: MailWatchIdSchema }).strict(),
  z.object({
    action: z.literal('settle-message'), matchId: MailWatchIdSchema,
    decision: z.discriminatedUnion('action', [
      z.object({ action: z.literal('dismiss') }).strict(), z.object({ action: z.literal('send'), watchId: MailWatchIdSchema.optional() }).strict(),
    ]),
  }).strict(),
  z.object({ action: z.literal('device-access'), deviceId: z.string().min(1).max(200), scopeRef: MailWatchIdSchema, allowed: z.boolean() }).strict(),
]);

// ---- What this computer's own command line may ask (`aio-mcp email-watch`) ----

/** Every window action is understood, so one the command line may not take gets its reason and not "not understood". */
export const MailCommandSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('look') }).strict(),
  z.object({ action: z.literal('try-message'), message: MailPreviewMessageSchema }).strict(),
  /** A job that is switched off and never runs, so a rule can count for it. */
  z.object({ action: z.literal('add-counting-job'), name: z.string().trim().min(1).max(100) }).strict(),
  ...MailWatchActionSchema.options,
]);

export const MailRuleRefSchema = z.object({ watchId: MailWatchIdSchema }).strict();
export const MailSessionRefSchema = z.object({ instanceId: z.string().min(1).max(200) }).strict();

export type MailRuleDraft = z.infer<typeof MailRuleDraftSchema>;
export type MailPreviewMessage = z.infer<typeof MailPreviewMessageSchema>;
export type MailWatchAction = z.infer<typeof MailWatchActionSchema>;
export type MailCommand = z.infer<typeof MailCommandSchema>;

export type MailLinkOperation = keyof typeof MAIL_LINK_OPERATIONS;
export type MailLinkRequest<O extends MailLinkOperation> = z.infer<(typeof MAIL_LINK_OPERATIONS)[O]['request']>;
export type MailLinkReply<O extends MailLinkOperation> = z.infer<(typeof MAIL_LINK_OPERATIONS)[O]['reply']>;

export type MailWatchFilters = z.infer<typeof MailWatchFiltersSchema>;
export type MailWatchRequest = z.infer<typeof MailWatchRequestSchema>;
export type MailDeliveryOutcome = z.infer<typeof MailDeliveryOutcomeSchema>;
export type MailDeliveryResult = z.infer<typeof MailDeliveryResultSchema>;
export type MailWaitStatusArgs = z.infer<typeof MailWaitStatusArgsSchema>;
export type MailWaitArgs = z.infer<typeof MailWaitArgsSchema>;
