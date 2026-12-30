import { getDomain } from 'tldts';
import {
  EmailCodeReaderError,
  MailboxReaderError,
  type BrowserEmailCodeReader,
} from './browser-email-code-reader';
import { EmailWaitError, type BrowserEmailWaits, type EmailWait } from './browser-email-wait';
import { getLogger } from '../logging/logger';

/**
 * Email-code sender scoping and mailbox read for `fill_credential`'s
 * `email_code` fields. Split out of browser-form-fill-operations with the fill
 * targeting logic (browser-credential-fill-targeting) to keep the fill loop
 * readable.
 */

const logger = getLogger('BrowserCredentialEmailCode');

const DEFAULT_EMAIL_CODE_WINDOW_MS = 15 * 60 * 1000;
/** How long one fill waits for the code email. Well inside the gateway's own call limit. */
const ARRIVAL_WAIT_MS = 30_000;
/** The watcher can see a message a moment before a search does. */
const LOOK_AGAIN_MS = 3_000;

// allowPrivateDomains: platform suffixes (github.io, netlify.app, …) are
// boundaries too — two tenants of one platform are unrelated parties.
const PSL_OPTIONS = { allowPrivateDomains: true };

/**
 * Validate agent-supplied sender domains against the origin that would RECEIVE
 * the one-time code's field (the fill's receiving frame origin, which for an
 * embedded cross-origin form differs from the tab's page origin): each
 * domain must equal the origin host, be a subdomain of it, or share the same
 * REGISTRABLE domain (public-suffix aware via tldts). This keeps email_code
 * disambiguation scoped to the site being filled — an agent can never point
 * the reader at an unrelated inbox sender (e.g. a bank) to harvest someone
 * else's code, and a public suffix like 'co.uk' or 'github.io' is never
 * accepted as "related" (its registrable domain is null). Hosts without a
 * registrable domain (localhost, IPs) fail closed to exact/subdomain matches.
 * Returns null when any domain fails.
 *
 * When none are supplied the default is the origin's REGISTRABLE domain (by
 * the same rule), so a code mailed from the site's parent domain matches:
 * auth.reportmi.gca.gov.uk sends from gca.gov.uk. Hosts without a registrable
 * domain default to the host itself. Declared senders are added either way.
 */
export function resolveEmailSenderDomains(
  origin: string,
  requested: string[] | undefined,
  /**
   * Sender domains the live, human-granted authorization permits for this origin
   * even though they are unrelated to it (a shared notification platform such as
   * GOV.UK Notify). Explicit consent only — never derived from the page.
   */
  authorized?: string[],
): string[] | null {
  let host: string;
  try {
    host = new URL(origin).hostname.toLowerCase();
  } catch {
    return null;
  }
  const authorizedNormalized = (authorized ?? [])
    .map((domain) => domain.trim().toLowerCase())
    .filter((domain) => domain.length > 0);
  const registrable = getDomain(host, PSL_OPTIONS);
  if (!requested || requested.length === 0) {
    // De-duplicate: an authorization may name the default domain itself.
    return [...new Set([registrable ?? host, ...authorizedNormalized])];
  }
  const related = (domain: string): boolean => {
    if (domain === host || domain.endsWith(`.${host}`)) {
      return true;
    }
    if (authorizedNormalized.includes(domain)) {
      return true;
    }
    return registrable !== null && getDomain(domain, PSL_OPTIONS) === registrable;
  };
  const normalized = requested.map((domain) => domain.trim().toLowerCase());
  return normalized.every((domain) => domain.length > 0 && related(domain))
    ? normalized
    : null;
}

/**
 * The fixed failure codes an email_code read can report. They are listed in
 * the credential fill boundary's SAFE_CREDENTIAL_CODES, so they reach the tool
 * result and the audit row; nothing else from the mailbox ever does.
 */
export const EMAIL_CODE_FAILURE_CODES = {
  no_matching_message: 'email_code_no_matching_message',
  code_not_found: 'email_code_not_found_in_message',
  mailbox_unavailable: 'email_code_mailbox_unavailable',
  mailbox_timeout: 'email_code_mailbox_timeout',
  receipt_time_unavailable: 'email_code_receipt_time_unavailable',
  several_messages: 'email_code_several_messages',
  sign_in_changed: 'email_code_sign_in_changed',
  two_sign_ins: 'email_code_two_sign_ins',
  sign_in_ended: 'email_code_sign_in_ended',
} as const;

const NEEDS_FRESH_CODE: ReadonlySet<string> = new Set([
  EMAIL_CODE_FAILURE_CODES.several_messages, EMAIL_CODE_FAILURE_CODES.sign_in_changed,
  EMAIL_CODE_FAILURE_CODES.two_sign_ins, EMAIL_CODE_FAILURE_CODES.sign_in_ended,
]);

/** What the agent should do next, added after the fixed code. */
export function emailCodeAdvice(code: string): string {
  if (NEEDS_FRESH_CODE.has(code)) {
    return '. Harness could not be sure which code belongs to this sign-in, so none was used. Ask the site to send a new code, '
      + 'then call browser.fill_credential again. Never read or type the code yourself.';
  }
  return code === EMAIL_CODE_FAILURE_CODES.receipt_time_unavailable
    ? '. The mail server program on this computer cannot say when mail arrived, so no emailed code can be used until it is updated. Tell the user.'
    : '';
}

/** The earliest mail a fill may consider when nobody saw the sign-in begin. */
export function emailCodeWindowStart(options: { sinceMs?: number; withinMs?: number } | undefined): number {
  return Math.max(options?.sinceMs ?? 0, Date.now() - (options?.withinMs ?? DEFAULT_EMAIL_CODE_WINDOW_MS));
}

/**
 * Read the code for one sign-in, translating every known failure into one fixed
 * code (thrown as the Error message the fill boundary allowlists) and logging
 * only its category. Mail text and server messages never leave this function.
 *
 * While the central watcher covers the mailbox this waits a short while for the
 * email, so the agent's one call is told only that the code was filled.
 */
export async function resolveEmailCode(
  reader: Pick<BrowserEmailCodeReader, 'fetchCode'>,
  senderDomains: string[],
  options: { sinceMs?: number; withinMs?: number } | undefined,
  waits: BrowserEmailWaits,
  wait: EmailWait,
): Promise<string> {
  const giveUpAt = Date.now() + ARRIVAL_WAIT_MS;
  const look = async (): Promise<string> => {
    waits.assertLive(wait);
    const result = await reader.fetchCode({
      expectedSenderDomains: senderDomains,
      ...(wait.mailboxes.length > 0 ? { mailboxes: [...wait.mailboxes] } : {}),
      sinceMs: Math.max(wait.requestedAt, options?.sinceMs ?? 0),
      withinMs: options?.withinMs ?? DEFAULT_EMAIL_CODE_WINDOW_MS,
    });
    return result.code;
  };
  try {
    for (;;) {
      try {
        return await look();
      } catch (error) {
        const left = giveUpAt - Date.now();
        const notYet = error instanceof EmailCodeReaderError && error.code === 'no_matching_message';
        if (!notYet || left <= 0 || !waits.isWatched(wait)) throw error;
        await waits.untilArrival(wait, waits.hasArrival(wait) ? LOOK_AGAIN_MS : left);
      }
    }
  } catch (error) {
    if (error instanceof EmailCodeReaderError && error.code === 'several_messages') waits.end(wait);
    if (error instanceof EmailCodeReaderError || error instanceof MailboxReaderError || error instanceof EmailWaitError) {
      const code = EMAIL_CODE_FAILURE_CODES[error.code];
      logger.warn('Email code read failed', {
        failure: code,
        ...(error instanceof MailboxReaderError ? { detail: error.detail } : {}),
        senderDomains: senderDomains.length,
      });
      throw new Error(code);
    }
    // Unexpected: keep the generic fill failure, and log only the error type.
    logger.warn('Email code read failed unexpectedly', {
      errorType: error instanceof Error ? error.name : typeof error,
    });
    throw error;
  }
}
