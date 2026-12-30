import { MailWatchFiltersSchema, MailWatchRequestSchema } from '@contracts/schemas/mail-watch';
import type { MailPurpose, MailRuleDraft } from '../../../../shared/types/mail-watch.types';
import { END_DATE_PASSED_MESSAGE, dateInZone, endOfDateInZone } from '../../../../shared/automations/automation-end-date';

/** An email rule as the form holds it. Lists are text with one entry on each line. */
export interface MailRuleForm {
  jobId: string;
  route: MailRuleDraft['route'];
  scopeRef: string;
  purpose: MailPurpose;
  senders: string;
  senderDomains: string;
  recipients: string;
  subjectPhrase: string;
  reference: string;
  /** Undefined until James chooses, so the usual answer for the kind of rule applies. */
  includeAutomated: boolean | undefined;
  hoursOn: boolean;
  hoursStart: string;
  hoursEnd: string;
  timezone: string;
  /** Empty for the usual half a minute. */
  groupingSeconds: string;
  /** `YYYY-MM-DD`, or empty for no end. */
  endsOn: string;
  skipWhenEmpty: boolean;
}

type ListField = 'senders' | 'senderDomains' | 'recipients';

const LISTS: Record<ListField, { bad: string; max: number; name: string }> = {
  senders: { bad: 'isn\'t an email address', max: 50, name: 'senders' },
  senderDomains: { bad: 'isn\'t a domain, such as example.test', max: 50, name: 'sender domains' },
  recipients: { bad: 'isn\'t an email address', max: 20, name: 'sent-to addresses' },
};

const localZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

export function newMailRule(scopeRef: string): MailRuleDraft {
  return { jobId: '', route: 'project', scopeRef, purpose: 'other', filters: {} };
}

export function ruleToForm(rule: MailRuleDraft): MailRuleForm {
  const { filters, hours } = rule;
  const lines = (list: string[] | undefined) => (list ?? []).join('\n');
  return {
    jobId: rule.jobId, route: rule.route, scopeRef: rule.scopeRef, purpose: rule.purpose,
    senders: lines(filters.senders), senderDomains: lines(filters.senderDomains), recipients: lines(filters.recipients),
    subjectPhrase: filters.subjectPhrase ?? '', reference: filters.reference ?? '', includeAutomated: filters.includeAutomated,
    hoursOn: hours !== undefined, hoursStart: hours?.start ?? '08:00', hoursEnd: hours?.end ?? '18:00', timezone: hours?.timezone ?? localZone(),
    groupingSeconds: rule.groupingSeconds === undefined ? '' : String(rule.groupingSeconds),
    endsOn: rule.expiresAt === undefined ? '' : dateInZone(rule.expiresAt, hours?.timezone ?? localZone()),
    skipWhenEmpty: rule.skipWhenEmpty ?? false,
  };
}

/** Starts from the rule being edited, so anything it holds that this form doesn't show is sent back as it was. */
export function formToRule(form: MailRuleForm, original: MailRuleDraft): MailRuleDraft {
  const filters: MailRuleDraft['filters'] = { ...original.filters };
  for (const field of Object.keys(LISTS) as ListField[]) {
    const entries = entriesOf(form[field]);
    if (entries.length > 0) filters[field] = entries;
    else delete filters[field];
  }
  for (const field of ['subjectPhrase', 'reference'] as const) {
    const text = form[field].trim();
    if (text) filters[field] = text;
    else delete filters[field];
  }
  if (form.includeAutomated === undefined) delete filters.includeAutomated;
  else filters.includeAutomated = form.includeAutomated;

  const rule: MailRuleDraft = { ...original, jobId: form.jobId, route: form.route, scopeRef: form.scopeRef, purpose: form.purpose, filters };
  if (hasHours(form)) rule.hours = { ...original.hours, timezone: form.timezone.trim(), start: form.hoursStart, end: form.hoursEnd };
  else delete rule.hours;
  const expiresAt = form.endsOn === ruleToForm(original).endsOn ? original.expiresAt : endOf(form);
  if (expiresAt === undefined) delete rule.expiresAt;
  else rule.expiresAt = expiresAt;
  if (form.route === 'project') {
    delete rule.skipWhenEmpty;
    if (form.groupingSeconds.trim()) rule.groupingSeconds = Number(form.groupingSeconds);
    else delete rule.groupingSeconds;
  } else {
    if (original.route === 'project') delete rule.groupingSeconds;
    rule.skipWhenEmpty = form.skipWhenEmpty;
  }
  return rule;
}

/** The first thing to put right, in plain words, or null when the rule can be saved. */
export function mailRuleProblem(form: MailRuleForm, original: MailRuleDraft, now = Date.now()): string | null {
  if (!form.jobId) return 'Choose a job.';
  if (!form.scopeRef) return 'Choose a folder.';
  for (const [field, { bad, max, name }] of Object.entries(LISTS) as [ListField, (typeof LISTS)[ListField]][]) {
    const entries = entriesOf(form[field]);
    const wrong = entries.find((entry) => !MailWatchFiltersSchema.safeParse({ [field]: [entry] }).success);
    if (wrong !== undefined) return `“${wrong}” ${bad}.`;
    if (entries.length > max) return `A rule can have up to ${max} ${name}.`;
  }
  const [phrase, reference] = [form.subjectPhrase.trim(), form.reference.trim()];
  if (phrase && !MailWatchFiltersSchema.safeParse({ subjectPhrase: phrase }).success) return 'Use between 3 and 200 characters for the words in the subject.';
  if (reference && !MailWatchFiltersSchema.safeParse({ reference }).success) return 'An exact reference is 4 to 120 letters and numbers with no spaces, such as BUILD-1042.';
  if (hasHours(form)) {
    if (!isTimeZone(form.timezone.trim())) return 'Enter a time zone such as Europe/London.';
    if (!form.hoursStart || !form.hoursEnd || form.hoursStart >= form.hoursEnd) return 'The hours must start before they end.';
  }
  const seconds = Number(form.groupingSeconds);
  if (form.route === 'project' && form.groupingSeconds.trim() && !(Number.isInteger(seconds) && seconds >= 0 && seconds <= 600)) {
    return 'Enter a whole number of seconds from 0 to 600.';
  }
  const rule = formToRule(form, original);
  if (rule.expiresAt !== undefined && rule.expiresAt <= now) return END_DATE_PASSED_MESSAGE;
  // What is left is how the fields go together. Those rules are worded where they are enforced.
  const { route, scopeRef, purpose, filters, jobId } = rule;
  const checked = MailWatchRequestSchema.safeParse({ requestKey: 'checked-in-the-form', route, scopeRef, purpose, filters, jobId });
  if (checked.success) return null;
  const worded = checked.error.issues.find((issue) => issue.code === 'custom');
  return worded?.message ?? 'This rule isn\'t complete.';
}

function entriesOf(text: string): string[] {
  return [...new Set(text.split(/[\n,;]/).map((entry) => entry.trim().toLowerCase()).filter(Boolean))];
}

/** Only for a rule that starts a job. A review hands emails over when its job runs, which is already at a set time. */
function hasHours({ route, hoursOn }: MailRuleForm): boolean { return route === 'project' && hoursOn; }

function endOf(form: MailRuleForm): number | undefined {
  return form.endsOn ? endOfDateInZone(form.endsOn, hasHours(form) ? form.timezone.trim() : localZone()) ?? undefined : undefined;
}

function isTimeZone(zone: string): boolean {
  if (!zone) return false;
  try { new Intl.DateTimeFormat('en-GB', { timeZone: zone }); return true; } catch { return false; }
}
