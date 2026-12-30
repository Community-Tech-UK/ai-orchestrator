/**
 * Browser Email Code Reader — reads a one-time verification/2FA code from the
 * agent mailboxes (james@ and tenders@communitytech.co.uk) during an
 * unattended signup/login flow.
 *
 * CRITICAL CONSTRAINT: there is no plus-addressing on the shared inbox — every
 * message arrives at the same address — so a message cannot be disambiguated
 * by a per-site recipient tag. Instead we disambiguate by:
 *  - sender domain (an allowlist derived from the campaign's origin set),
 *  - the mailbox, when the sign-in says which one receives its code, and
 *  - a recency window anchored to when the signup/login flow was started.
 *
 * Only a single message holding a code will do. Two could belong to two
 * sign-ins or a resend, and picking the newest would be a guess.
 *
 * Fully injectable (`MailboxReader`) so this unit-tests against an in-memory
 * fake with no real IMAP connection and no real mailbox. The production
 * adapter is `ImapMcpMailboxReader` (browser-imap-mailbox-reader).
 *
 * Never logs message bodies or extracted codes — both are one-time secrets.
 */

export interface MailboxMessage {
  id: string;
  /** Sender email address (or a `Name <email>` header value). */
  from: string;
  subject: string;
  textBody: string;
  /** When the mailbox received it. Never the sender's own date. */
  receivedAt: number;
}

export interface MailboxSearchCriteria {
  sinceMs: number;
  /**
   * Only messages from these sender domains (or their subdomains) are wanted.
   * A reader filters by sender BEFORE reading any message body, so unrelated
   * mail is never read and a busy inbox cannot push the code out of the window.
   */
  senderDomains: string[];
  /** The mailboxes to look in. Default: every configured one. */
  mailboxes?: string[];
}

/** Reads mailbox messages. Injected so tests supply an in-memory fake. */
export interface MailboxReader {
  /** Returns every matching message, newest-first, or throws when it cannot be sure it has them all. */
  search(criteria: MailboxSearchCriteria): Promise<MailboxMessage[]>;
}

/**
 * Why the mailbox itself could not be read, as a fixed category. `detail` is
 * also drawn from a fixed vocabulary (plus a validated errno such as ENOENT),
 * never from free-form server text, so it is safe to log.
 */
export type MailboxReaderFailure = 'mailbox_unavailable' | 'mailbox_timeout' | 'receipt_time_unavailable';

export class MailboxReaderError extends Error {
  constructor(
    readonly code: MailboxReaderFailure,
    readonly detail: string,
  ) {
    super(`${code}:${detail}`);
    this.name = 'MailboxReaderError';
  }
}

export interface EmailCodeRequest {
  /** Allowlist of sender domains for this campaign's origin set (suffix-matched). */
  expectedSenderDomains: string[];
  /** The mailboxes this sign-in's code can arrive in. Default: every configured one. */
  mailboxes?: string[];
  /** Only consider messages received at or after this time. */
  sinceMs: number;
  /** Recency window: the message must have arrived within this many ms of `now`. */
  withinMs: number;
  /** Override "now" for deterministic tests. Default: `Date.now()`. */
  now?: number;
}

export interface EmailCodeResult {
  code: string;
  messageId: string;
  matchedSender: string;
}

export class EmailCodeReaderError extends Error {
  constructor(
    message: string,
    readonly code: 'no_matching_message' | 'code_not_found' | 'several_messages',
  ) {
    super(message);
    this.name = 'EmailCodeReaderError';
  }
}

export interface BrowserEmailCodeReaderOptions {
  reader: MailboxReader;
  now?: () => number;
}

export class BrowserEmailCodeReader {
  private readonly reader: MailboxReader;
  private readonly now: () => number;

  constructor(options: BrowserEmailCodeReaderOptions) {
    this.reader = options.reader;
    this.now = options.now ?? (() => Date.now());
  }

  /** Find the one recent message from an expected sender domain that holds a verification code. */
  async fetchCode(request: EmailCodeRequest): Promise<EmailCodeResult> {
    const now = request.now ?? this.now();
    const windowStart = Math.max(request.sinceMs, now - request.withinMs);
    const allowedDomains = request.expectedSenderDomains.map((domain) => domain.toLowerCase());

    // Search the real window, so a reader that can only part-read its
    // mailboxes judges "found something" by the same messages used below.
    const messages = await this.reader.search({
      sinceMs: windowStart,
      senderDomains: allowedDomains,
      ...(request.mailboxes ? { mailboxes: request.mailboxes } : {}),
    });
    // Re-checked here as well: the sender allowlist is a security boundary and
    // must not depend on how a reader implements its own pre-filter.
    const candidates = messages.filter(
      (message) =>
        message.receivedAt >= windowStart &&
        message.receivedAt <= now &&
        senderMatchesDomains(message.from, allowedDomains),
    );

    if (candidates.length === 0) {
      throw new EmailCodeReaderError(
        'No message from an expected sender domain arrived within the recency window',
        'no_matching_message',
      );
    }

    const withCode = candidates.flatMap((message) => {
      const code = extractVerificationCode(message.subject, message.textBody);
      return code ? [{ code, messageId: message.id, matchedSender: message.from }] : [];
    });
    if (withCode.length === 0) {
      throw new EmailCodeReaderError('No verification code could be found in the matching mail', 'code_not_found');
    }
    if (withCode.length > 1) {
      throw new EmailCodeReaderError('More than one message holds a verification code', 'several_messages');
    }
    return withCode[0];
  }
}

/** Whether a From header's address is at one of the domains or a subdomain of one. */
export function senderMatchesDomains(from: string, allowedDomains: readonly string[]): boolean {
  const domain = domainOf(from);
  if (!domain) {
    return false;
  }
  return allowedDomains.some((allowed) => domain === allowed || domain.endsWith(`.${allowed}`));
}

function domainOf(from: string): string | null {
  const angleMatch = from.match(/<([^>]+)>/);
  const address = (angleMatch ? angleMatch[1] : from).trim();
  const at = address.lastIndexOf('@');
  if (at === -1 || at === address.length - 1) {
    return null;
  }
  return address.slice(at + 1).toLowerCase();
}

// --- Code extraction -------------------------------------------------------
//
// Priority ladder, applied to the subject first and then the body:
//   1. A 4-8 digit run adjacent to a keyword ('code', 'otp', 'verification',
//      'one-time', 'pin', 'security', 'confirmation', 'passcode').
//   2. A 6-8 char alphanumeric token (mixed letters + digits) adjacent to a
//      keyword.
//   3. A 4-8 digit run standing alone on its own line (no keyword needed).
//   4. A 6-8 char mixed alphanumeric token standing alone on its own line.
//
// "Adjacent" is deliberately narrow (a short run of whitespace/punctuation and
// at most one linking verb) so that an unrelated year or other number
// mentioned in the same sentence as a keyword — but separated by ordinary
// prose — is not swept up as a code. Digit runs are always word-boundary
// bounded, so a code embedded inside a longer contiguous phone number never
// matches part of that number.
//
// Codes are also written in two halves with a space ('123 456', '1234 5678'),
// and are returned without it. Such a number is as likely to be a postcode or a
// reference, so it is looked for (by rules 1 and 3) only when the ladder finds
// nothing in the subject or the body. The one exception is '1234 5678' beside a
// keyword, where the ladder would otherwise return half of the code.

const CODE_KEYWORDS = '(?:one-time|verification|security|confirmation|passcode|otp|pin|code)s?';
/** Narrow "glue" between a keyword and a code: punctuation/whitespace plus at most one linking verb. */
const GAP = '[\\s:]{0,3}(?:is|was|are)?[\\s:=-]{0,3}';

/** Two halves with a space between, not joined to a further digit group as in a phone or card number. */
const spacedHalves = (halves: string): string => `(?<!\\d[ \\u00a0.,-])(?:${halves})(?![ \\u00a0.,-]?\\d)`;
const SPACED_EIGHT = '\\d{4}[ \\u00a0]\\d{4}';
const DIGITS = `${spacedHalves(SPACED_EIGHT)}|\\d{4,8}`;
const SPACED_DIGITS = spacedHalves(`\\d{3}[ \\u00a0]\\d{3}|${SPACED_EIGHT}`);

const keywordThen = (code: string): RegExp => new RegExp(`\\b${CODE_KEYWORDS}\\b${GAP}(${code})\\b`, 'i');
const thenKeyword = (code: string): RegExp => new RegExp(`\\b(${code})\\b${GAP}${CODE_KEYWORDS}\\b`, 'i');

const KEYWORD_THEN_DIGITS = keywordThen(DIGITS);
const DIGITS_THEN_KEYWORD = thenKeyword(DIGITS);
const KEYWORD_THEN_ALNUM = keywordThen('[A-Za-z0-9]{6,8}');
const ALNUM_THEN_KEYWORD = thenKeyword('[A-Za-z0-9]{6,8}');
const KEYWORD_THEN_SPACED = keywordThen(SPACED_DIGITS);
const SPACED_THEN_KEYWORD = thenKeyword(SPACED_DIGITS);
const STANDALONE_SPACED = new RegExp(`^${SPACED_DIGITS}$`);

/** Pure helper: extract a verification code from a subject/body pair, or null. */
export function extractVerificationCode(subject: string, body: string): string | null {
  const found =
    extractFromText(subject) ?? extractFromText(body) ?? extractSpaced(subject) ?? extractSpaced(body);
  return found?.replace(/\s/g, '') ?? null;
}

function extractFromText(text: string): string | null {
  return (
    KEYWORD_THEN_DIGITS.exec(text)?.[1] ??
    DIGITS_THEN_KEYWORD.exec(text)?.[1] ??
    findMixedAlnum(KEYWORD_THEN_ALNUM.exec(text)) ??
    findMixedAlnum(ALNUM_THEN_KEYWORD.exec(text)) ??
    findStandaloneLine(text, /^\d{4,8}$/) ??
    findStandaloneMixedAlnumLine(text)
  );
}

function extractSpaced(text: string): string | null {
  return (
    KEYWORD_THEN_SPACED.exec(text)?.[1] ??
    SPACED_THEN_KEYWORD.exec(text)?.[1] ??
    findStandaloneLine(text, STANDALONE_SPACED)
  );
}

function findMixedAlnum(match: RegExpExecArray | null): string | null {
  const candidate = match?.[1];
  return candidate && isMixedAlnum(candidate) ? candidate : null;
}

function isMixedAlnum(value: string): boolean {
  return /[0-9]/.test(value) && /[A-Za-z]/.test(value);
}

function findStandaloneLine(text: string, pattern: RegExp): string | null {
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (pattern.test(line)) {
      return line;
    }
  }
  return null;
}

function findStandaloneMixedAlnumLine(text: string): string | null {
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (/^[A-Za-z0-9]{6,8}$/.test(line) && isMixedAlnum(line)) {
      return line;
    }
  }
  return null;
}
