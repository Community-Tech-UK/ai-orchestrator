import type {
  MailFolderView, MailPurpose, MailReviewReason, MailRuleView, MailWaitView,
} from '../../../../shared/types/mail-watch.types';

export const MAIL_PURPOSES: readonly { value: MailPurpose; label: string }[] = [
  { value: 'build', label: 'A build result' },
  { value: 'reply', label: 'A reply' },
  { value: 'application', label: 'A job application' },
  { value: 'support', label: 'A support request' },
  { value: 'digest', label: 'A regular review' },
  { value: 'other', label: 'Something else' },
];

/** Said wherever a rule is about to make an email start a job. */
export const EMAIL_JOB_ONLY_READS = 'A job an email starts can only read files. It can\'t change them, run commands, browse or use connectors, and it isn\'t shown the email\'s words.';

const WAITING_FOR: Record<MailPurpose, string> = {
  build: 'a build result', reply: 'a reply', application: 'news about an application', support: 'a support request', digest: 'emails to review', other: 'an email',
};

const REVIEW_REASONS: Record<MailReviewReason, string> = {
  'two-rules-match': 'More than one rule matches this email equally well.',
  'headers-unclear': 'Its sender or subject couldn\'t be read clearly.',
  'possible-sign-in-code': 'It looks like a sign-in or password email, or came from a site Harness was signing in to, so no job or session was given it.',
  'possible-copy': 'It may be a copy of an email that has already been dealt with.',
  'found-after-reset': 'Harness lost its place in this folder, so this email may already have been dealt with.',
  'arrived-long-ago': 'It arrived more than 30 days ago, and Harness no longer has a record of whether it was dealt with.',
  'recipient-gone': 'The job or session it was for is no longer there.',
  'rule-ended': 'The rule it matched has passed its last day.',
  'delivery-uncertain': 'Harness can\'t tell whether it was handed over. Work on it may already have started.',
  'not-finished': 'The job it was for didn\'t deal with it. Check what that job did before you send it again.',
};

export function reviewReason(reason: MailReviewReason): string { return REVIEW_REASONS[reason]; }

/** The time for today, and the date as well for any other day. */
export function mailTime(at: number, now = Date.now()): string {
  const date = new Date(at);
  const time = date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  return date.toDateString() === new Date(now).toDateString() ? time : `${date.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}, ${time}`;
}

export function mailDate(at: number): string {
  return new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

export function mailDuration(ms: number): string {
  if (ms < 1_000) return 'under a second';
  if (ms < 60_000) return count(Math.round(ms / 1_000), 'second');
  if (ms < 3_600_000) return count(Math.round(ms / 60_000), 'minute');
  return count(Math.round(ms / 3_600_000), 'hour');
}

export function count(n: number, one: string, many = `${one}s`): string { return `${n} ${n === 1 ? one : many}`; }

/** “A”, “A” and “B”, or “A”, “B” and “C”. */
export function names(list: readonly string[]): string {
  const quoted = list.map((name) => `“${name}”`);
  return quoted.length < 2 ? quoted.join('') : `${quoted.slice(0, -1).join(', ')} and ${quoted.at(-1)}`;
}

/** Said beside what an email will start, when a job in it wouldn't start at all. */
export function switchedOffJobs(list: readonly string[]): string {
  const it = list.length === 1 ? 'it' : 'them';
  return `${names(list)} ${list.length === 1 ? 'is' : 'are'} switched off, so no email starts ${it} until you switch ${it} on.`;
}

/** When the folder was last read right up to date. */
export function folderChecked(folder: MailFolderView): string {
  if (folder.mode === 'off') return folder.readBy === null ? 'Harness doesn\'t read this folder while it is off.' : 'Sessions on this computer can\'t use it at the moment.';
  const last = folder.coveredThrough === null ? 'It hasn\'t been fully checked yet.' : `Last complete check: ${mailTime(folder.coveredThrough)}.`;
  if (folder.paused) return `Paused. ${last}`;
  return folder.activeWatches === 0 && folder.readBy === null ? 'Not being checked, because no rule or session needs it.' : last;
}

export function folderLastMatch({ lastMatch }: MailFolderView): string | null {
  if (!lastMatch) return null;
  const to = lastMatch.to === null ? 'a session' : `“${lastMatch.to}”`;
  const where: Record<typeof lastMatch.state, string> = {
    held: `waiting to go to ${to}`, pending: `waiting to go to ${to}`, claimed: `on its way to ${to}`, received: `given to ${to}`, completed: `dealt with by ${to}`,
    uncertain: 'waiting for you to decide', review: 'waiting for you to decide', cancelled: `cancelled before ${to} got it`, observed: 'counted only', dismissed: 'dismissed by you',
  };
  return `Last match: ${mailTime(lastMatch.at)}, ${where[lastMatch.state]}.`;
}

export function waitingLine({ waiting, oldestWaitingAt }: Pick<MailFolderView, 'waiting' | 'oldestWaitingAt'>): string | null {
  return waiting === 0 ? null : `${count(waiting, 'email')} waiting to be handed over${oldestWaitingAt === null ? '' : `, the oldest since ${mailTime(oldestWaitingAt)}`}.`;
}

export function ruleTitle(rule: MailRuleView, folder: string): string {
  const job = rule.jobName === null ? 'A deleted job' : `“${rule.jobName}”`;
  return rule.route === 'project' ? `${job} starts when an email arrives in ${folder}` : `${job} reviews emails from ${folder}`;
}

/** Only what differs from a rule that is simply working. */
export function ruleNotes(rule: MailRuleView): string[] {
  return [
    ...(rule.paused ? [rule.mode === 'live' ? 'Paused. Matching emails are kept until you resume it.' : 'Paused.'] : []),
    ...(rule.mode === 'off' ? ['Its folder is off, so it finds nothing.'] : []),
    ...(rule.mode === 'trial' ? [`Its folder is on trial: ${count(rule.observedMatches, 'email')} would have matched.`] : []),
    ...[waitingLine(rule)].filter((line) => line !== null),
    ...(rule.expiresAt === null ? [] : [`Ends ${mailDate(rule.expiresAt)}.`]),
  ];
}

/** Which session a wait belongs to. `displayName` is what that session is called, if it is open here. */
export function waitOwner(wait: MailWaitView, displayName: (instanceId: string) => string | undefined): string {
  if (wait.deviceName !== null) return `A session on ${wait.deviceName}`;
  return (wait.instanceId !== null && displayName(wait.instanceId)) || 'A session that isn\'t open';
}

/** The same wait among others that may have the same owner. */
export function waitDetail(wait: MailWaitView): string { return `waiting for ${WAITING_FOR[wait.purpose]} until ${mailTime(wait.expiresAt)}`; }

/** `watching` is claimed only once Harness has read the folder. */
export function waitLine(wait: MailWaitView): string {
  const until = mailTime(wait.expiresAt);
  switch (wait.state) {
    case 'pending': return `Not watching ${wait.mailbox} for ${WAITING_FOR[wait.purpose]} yet: the wait is still being set up. It ends ${until}.`;
    case 'watching': return `Waiting for ${WAITING_FOR[wait.purpose]} in ${wait.mailbox} until ${until}.`;
    case 'matched': return `A matching email arrived in ${wait.mailbox} and is on its way to the session.`;
  }
}
