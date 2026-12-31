import type { MailWatchHoursSchema } from '@contracts/schemas/mail-watch';
import type { z } from 'zod';
import type {
  MailApprovedFields, MailEnvelope, MailKeptBackReason, MailPurpose, MailReviewReason, MailRoute, MailWatchFilters,
} from '../../shared/types/mail-watch.types';

export type MailWatchHours = z.infer<typeof MailWatchHoursSchema>;

/** One live rule, as matching needs it. */
export interface MailRule {
  watchId: string;
  route: Exclude<MailRoute, 'browser'>;
  purpose: MailPurpose;
  ownerKey: string;
  jobId: string | null;
  filters: MailWatchFilters;
  startsAt: number;
  expiresAt: number | null;
  createdAt: number;
}

export interface MailRouting {
  /** The one wait or project that owns the work. */
  winner?: MailRule;
  /** Reviews that collect the message whether or not something else owns it. */
  digests: MailRule[];
  review?: { reason: MailReviewReason; rules: MailRule[] };
  /** Scheduled reviews that are told an email came, but may not open it. */
  keptBack?: { reason: MailKeptBackReason; rules: MailRule[] };
  /** Every wait this may have been for. Those not given it can't be told later that nothing came. */
  waits: MailRule[];
}

/** The mail server's clock may run slightly behind this computer's. Only an exact reference may use the allowance. */
const CLOCK_ALLOWANCE_MS = 30_000;
const SPECIFICITY = { reference: 16, senders: 8, senderDomains: 4, recipients: 2, subjectPhrase: 1 } as const;

type Fit = 'yes' | 'no' | 'unclear';

/**
 * Decides who a new message is for. Rules only: no model call, no stored state and nothing taken as an instruction.
 * `forSignIn`: it came from a site that a browser sign-in is waiting on for a code.
 */
export function routeEnvelope(envelope: MailEnvelope, rules: readonly MailRule[], caseOwnerWatchId?: string | null, forSignIn = false): MailRouting {
  const fits: MailRule[] = [];
  const unclear: MailRule[] = [];
  for (const rule of rules) {
    const fit = fitOf(envelope, rule);
    if (fit === 'yes') fits.push(rule);
    else if (fit === 'unclear') unclear.push(rule);
  }
  const acting = (list: MailRule[]) => list.filter((rule) => rule.route !== 'digest');
  const collecting = (list: MailRule[]) => list.filter((rule) => rule.route === 'digest');
  const possible = [...fits, ...unclear];
  const waits = possible.filter((rule) => rule.route === 'wait');
  const keptBack = (reason: MailKeptBackReason, affected: MailRule[]) => (affected.length > 0 ? { keptBack: { reason, rules: affected } } : {});

  const looksLikeCode = looksLikeSignInMessage(envelope.subject);
  // The browser has this one, so there is nothing for anyone else to look at.
  if (forSignIn && looksLikeCode) return { digests: [], waits };
  if (forSignIn || looksLikeCode) {
    const affected = acting(possible);
    return {
      digests: [], waits, ...keptBack('possible-sign-in-code', collecting(possible)),
      ...(affected.length > 0 ? { review: { reason: 'possible-sign-in-code', rules: affected } } : {}),
    };
  }

  const base = { digests: collecting(fits), waits, ...keptBack('headers-unclear', collecting(unclear)) };
  const candidates = bestCandidates(acting(fits), caseOwnerWatchId);
  if (candidates.length === 0) {
    const uncertain = acting(unclear);
    return uncertain.length > 0 ? { ...base, review: { reason: 'headers-unclear', rules: uncertain } } : base;
  }
  const owners = new Set(candidates.map((rule) => rule.jobId ?? rule.ownerKey));
  if (owners.size > 1) return { ...base, review: { reason: 'two-rules-match', rules: candidates } };
  return { ...base, winner: candidates.reduce((first, rule) => (rule.createdAt < first.createdAt ? rule : first)) };
}

function bestCandidates(fits: MailRule[], caseOwnerWatchId?: string | null): MailRule[] {
  const waits = fits.filter((rule) => rule.route === 'wait');
  const caseOwner = fits.filter((rule) => rule.watchId === caseOwnerWatchId);
  const tier = waits.length > 0 ? waits : caseOwner.length > 0 ? caseOwner : fits;
  const best = Math.max(...tier.map(specificity));
  return tier.filter((rule) => specificity(rule) === best);
}

function specificity({ filters }: MailRule): number {
  return Object.entries(SPECIFICITY).reduce((total, [field, weight]) => (
    filters[field as keyof typeof SPECIFICITY] === undefined ? total : total + weight), 0);
}

/** A rule that starts a job leaves automatic emails out unless it asks for them, as one could start the job again and again. */
export function includesAutomated({ filters, route }: Pick<MailRule, 'filters' | 'route'>): boolean {
  return filters.includeAutomated ?? route !== 'project';
}

function fitOf(envelope: MailEnvelope, { filters, route, startsAt, expiresAt }: MailRule): Fit {
  const { from, recipients, subject, receivedAt } = envelope;
  const checks: Fit[] = [];
  const check = (value: unknown, matches: () => boolean) => checks.push(value === null ? 'unclear' : matches() ? 'yes' : 'no');

  check(receivedAt, () => receivedAt! >= startsAt - (filters.reference ? CLOCK_ALLOWANCE_MS : 0)
    && (expiresAt === null || receivedAt! <= expiresAt));
  if (filters.senders) check(from, () => filters.senders!.includes(from!));
  if (filters.senderDomains) check(from, () => filters.senderDomains!.includes(from!.slice(from!.lastIndexOf('@') + 1)));
  if (filters.recipients) checks.push(recipients.some((address) => filters.recipients!.includes(address)) ? 'yes' : 'no');
  if (filters.subjectPhrase) check(subject, () => normalize(subject!).includes(normalize(filters.subjectPhrase!)));
  if (filters.reference) check(subject, () => hasReference(subject!, filters.reference!));
  if (!includesAutomated({ filters, route }) && looksAutomated(envelope)) checks.push('no');

  return checks.includes('no') ? 'no' : checks.includes('unclear') ? 'unclear' : 'yes';
}

function normalize(text: string): string {
  return text.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
}

/** A whole reference: `web-48` is not found in `web-481`, `web-48-retry` or `myweb-48`, or `1.2.3` in `3.1.2.3`. */
function hasReference(subject: string, reference: string): boolean {
  const text = normalize(subject);
  const wanted = normalize(reference);
  for (let at = text.indexOf(wanted); at !== -1; at = text.indexOf(wanted, at + 1)) {
    const before = text.slice(0, at);
    const after = text.slice(at + wanted.length);
    if (!/(?:[\p{L}\p{N}_-]|\p{N}\.)$/u.test(before) && !/^[-_./]*[\p{L}\p{N}]/u.test(after)) return true;
  }
  return false;
}

function looksAutomated({ from, subject }: MailEnvelope): boolean {
  const sender = from?.slice(0, from.lastIndexOf('@')) ?? '';
  return /^(?:mailer-daemon|postmaster|bounces?|no-?_?reply|do-?_?not-?_?reply|notifications?|alerts?|monitoring)\b/i.test(sender)
    || /^\s*(?:automatic reply|auto(?:matic)?[- ]?(?:reply|response)|out of (?:the )?office|undeliverable|delivery (?:status notification|has failed)|mail delivery (?:failed|subsystem)|returned mail)\b/i.test(subject ?? '');
}

/**
 * Broad on purpose: a message wrongly treated as a sign-in one goes to a person, while a missed one could put a code
 * in front of an ordinary job.
 */
export function looksLikeSignInMessage(subject: string | null): boolean {
  if (!subject) return false;
  const text = normalize(subject);
  return /\b(?:verification|security|sign[- ]?in|log[- ]?in|authentication|confirmation|access|activation|one[- ]?time|single[- ]use|2fa|mfa|otp)[- ](?:code|pin|password|passcode|link|token)\b/.test(text)
    || /\b(?:one[- ]?time|temporary) (?:code|pin|password|passcode)\b|\bpasscode\b|\b(?:otp|2fa|mfa)\b|\bmagic link\b/.test(text)
    || /\b(?:reset|change|recover) (?:your |my |the )?password\b|\bpassword reset\b/.test(text)
    || /\b(?:verify|confirm|activate) your (?:e-?mail|account|identity|sign[- ]?in|log[- ]?in|device)\b/.test(text)
    || /\b(?:\d{4,8}|\d{3}[ -]\d{3})\b.{0,40}\byour (?:\w+ ){0,3}code\b|\byour (?:\w+ ){0,3}code\b.{0,40}\b(?:\d{4,8}|\d{3}[ -]\d{3})\b/.test(text);
}

const SUCCESS = /\b(?:succeeded|successful(?:ly)?|success|passed|completed|fixed)\b/i;
const FAILURE = /\b(?:failed|failures?|failing|broken|errored|errors?|cancelled|canceled|aborted|rejected|timed out|unsuccessful|false|not)\b/i;
const QUALIFIED = /\b(?:partial(?:ly)?|warnings?|unstable|incomplete|skipped|pending|but|except|some)\b/i;

/** Only plain wording counts. Anything mixed is `unknown`, so the session checks with the build service itself. */
export function buildOutcomeOf(subject: string | null): NonNullable<MailApprovedFields['buildOutcome']> {
  if (QUALIFIED.test(subject ?? '')) return 'unknown';
  const succeeded = SUCCESS.test(subject ?? '');
  const failed = FAILURE.test(subject ?? '');
  return succeeded === failed ? 'unknown' : succeeded ? 'succeeded' : 'failed';
}

const MINUTE_MS = 60_000;

/** When a rule with set hours may next deliver, following that place's clock changes. */
export function nextOpenTime(hours: MailWatchHours | undefined, now: number): number {
  if (!hours) return now;
  const clock = new Intl.DateTimeFormat('en-GB', { timeZone: hours.timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const isOpen = (at: number) => { const local = clock.format(at); return local >= hours.start && local < hours.end; };
  if (isOpen(now)) return now;
  let at = Math.floor(now / MINUTE_MS) * MINUTE_MS + MINUTE_MS;
  // Every window opens within a day; the second day covers a window a clock change skips.
  for (let minutes = 0; minutes < 2 * 24 * 60 && !isOpen(at); minutes += 1) at += MINUTE_MS;
  return at;
}
