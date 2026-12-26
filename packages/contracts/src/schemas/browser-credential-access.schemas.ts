import { z } from 'zod';

const id = z.string().trim().min(1).max(200);
const purpose = z.enum(['login', 'totp', 'email_code', 'register', 'secret_fill']);
/** Same bounds as browser.fill_secret, so an approved field and selector can always be filled as shown. */
const secretFieldName = z.string().trim().min(1).max(200);
const secretSelector = z.string().trim().min(1).max(2_000);
/**
 * A domain that sends this website's emailed sign-in codes when it is not the
 * website's own (British Council MyProcurement on tap.tcsapps.com mails from
 * britishcouncil.org). The person approving sees and grants each one.
 */
const senderDomain = z.string().trim().toLowerCase().min(3).max(253)
  .regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/);
const senderDomains = z.array(senderDomain).min(1).max(5);
/**
 * Explicit "remember" consent is long-lived but never indefinite. One year
 * matches MAX_AUTHORIZATION_LIFETIME_MS in
 * src/main/browser-gateway/browser-credential-authorization-store.ts, the
 * standing-consent cap shared by every authorization door; keeping the two
 * equal means the card can never mint a lifetime the standing policy refuses.
 */
export const MAX_REMEMBER_CREDENTIAL_ACCESS_MS = 365 * 86_400_000;
export const TASK_CREDENTIAL_ACCESS_MS = 8 * 60 * 60 * 1000;

/**
 * One of:
 * - a saved login (`item`, purposes login/totp/email_code);
 * - permission to create a new agent-owned login (`purposes: ['register']`, no
 *   item, `origin` optional and defaulting to the tab's own website);
 * - one named field of a vault item (`purposes: ['secret_fill']`, `item`,
 *   `fieldName` and `selector`) for browser.fill_secret. Names only, never a value.
 */
export const BrowserRequestCredentialAccessSchema = z.object({
  profileId: id,
  targetId: id,
  item: z.string().trim().min(1).max(500).optional(),
  origin: z.string().trim().url().max(2000).optional(),
  reason: z.string().trim().min(1).max(1000),
  purposes: z.array(purpose).min(1).max(3).optional(),
  senderDomains: senderDomains.optional(),
  fieldName: secretFieldName.optional(),
  selector: secretSelector.optional(),
}).strict().refine((input) => !input.senderDomains || input.purposes?.includes('email_code'), {
  message: 'senderDomains apply only to the email_code purpose',
  path: ['senderDomains'],
}).refine((input) => !input.purposes?.includes('register') || input.purposes.length === 1, {
  message: 'register cannot be combined with other purposes',
  path: ['purposes'],
}).refine((input) => input.purposes?.includes('register') ? input.item === undefined : input.item !== undefined, {
  message: 'item is required for a saved login and not allowed with register',
  path: ['item'],
}).refine((input) => input.origin === undefined || input.purposes?.includes('register'), {
  message: 'origin applies only to the register purpose',
  path: ['origin'],
}).refine((input) => !input.purposes?.includes('secret_fill') || input.purposes.length === 1, {
  message: 'secret_fill cannot be combined with other purposes',
  path: ['purposes'],
}).refine((input) => input.purposes?.includes('secret_fill')
  ? input.fieldName !== undefined && input.selector !== undefined
  : input.fieldName === undefined && input.selector === undefined, {
  message: 'fieldName and selector are both required with secret_fill and not allowed otherwise',
  path: ['fieldName'],
});

export const BrowserCredentialAccessLookupSchema = z.object({ requestId: id }).strict();

export const BrowserCredentialAccessChoiceSchema = z.discriminatedUnion('permission', [
  z.object({ permission: z.literal('task') }).strict(),
  z.object({
    permission: z.literal('remember'),
    rememberForMs: z.number().int().min(60_000).max(MAX_REMEMBER_CREDENTIAL_ACCESS_MS),
  }).strict(),
]);

export const BrowserCredentialAccessMetadataSchema = z.object({
  taskScope: id,
  sessionName: z.string().min(1).max(500),
  reason: z.string().min(1).max(1000),
  origin: z.string().url().max(2000),
  computerName: z.string().min(1).max(500),
  computerId: id,
  scope: id,
  /** Absent only for a register request, which has no saved login yet. */
  vaultItemRef: id.optional(),
  itemTitle: z.string().min(1).max(500).optional(),
  vaultFolder: z.string().min(1).max(500),
  moveIntoFolder: z.boolean(),
  purposes: z.array(purpose).min(1).max(3),
  senderDomains: senderDomains.optional(),
  /** secret_fill only: the vault field's name and the one box it may be typed into. Never a value. */
  secretField: z.object({ name: secretFieldName, selector: secretSelector }).strict().optional(),
  permission: z.enum(['task', 'remember']),
  permissionExpiresAt: z.number().int().positive().optional(),
  authorizationId: id.optional(),
  operationError: z.string().min(1).max(200).optional(),
  /** Approved by James's agent-folder setting rather than an Approve press. */
  preApproved: z.literal(true).optional(),
  /** Asked again after James denied the same login and site: only he may answer it. */
  afterDenial: z.literal(true).optional(),
}).strict().refine((access) => access.purposes.includes('secret_fill')
  ? access.purposes.length === 1 && access.secretField !== undefined && access.vaultItemRef !== undefined && access.permission === 'task'
  : access.secretField === undefined, {
  message: 'secret_fill is one named field of one vault item, for one task',
  path: ['secretField'],
});
