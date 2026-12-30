import { describe, expect, it } from 'vitest';
import { MailRuleDraftSchema } from '@contracts/schemas/mail-watch';
import type { MailRuleDraft } from '../../../../shared/types/mail-watch.types';
import { formToRule, mailRuleProblem, newMailRule, ruleToForm, type MailRuleForm } from './mail-rule-form-model';

const NOW = Date.UTC(2026, 11, 29);
const FULL: MailRuleDraft = {
  watchId: 'rule-1', jobId: 'job-1', route: 'project', scopeRef: 'folder-1', purpose: 'build',
  filters: {
    senders: ['builds@example.test', 'deploys@example.test'], senderDomains: ['example.test'], recipients: ['me@example.test'],
    subjectPhrase: 'Build finished', reference: 'BUILD-1042', includeAutomated: true,
  },
  hours: { timezone: 'Europe/Paris', start: '09:30', end: '17:15' }, groupingSeconds: 0, expiresAt: NOW + 5 * 86_400_000 + 12_345,
};
const edited = (rule: MailRuleDraft, change: Partial<MailRuleForm>) => formToRule({ ...ruleToForm(rule), ...change }, rule);
const problem = (change: Partial<MailRuleForm>, rule = newMailRule('folder-1')) => mailRuleProblem({ ...ruleToForm(rule), jobId: 'job-1', senders: 'a@example.test', ...change }, rule, NOW);

describe('the email rule form', () => {
  it('sends an untouched rule back exactly as it was', () => {
    expect(formToRule(ruleToForm(FULL), FULL)).toEqual(FULL);
    const digest: MailRuleDraft = { watchId: 'r', jobId: 'j', route: 'digest', scopeRef: 'f', purpose: 'digest', filters: {}, skipWhenEmpty: true };
    expect(formToRule(ruleToForm(digest), digest)).toEqual(digest);
  });

  it('keeps settings it does not know through an edit', () => {
    const newer = {
      ...FULL, priority: 'high', filters: { ...FULL.filters, hasAttachment: true }, hours: { ...FULL.hours!, days: ['mon'] },
    } as MailRuleDraft;
    expect(edited(newer, { subjectPhrase: 'Build failed' })).toEqual({ ...newer, filters: { ...newer.filters, subjectPhrase: 'Build failed' } });
  });

  it('removes what is cleared', () => {
    const rule = edited(FULL, {
      senders: ' ', senderDomains: '', recipients: '', subjectPhrase: '', reference: '', hoursOn: false, groupingSeconds: '', endsOn: '', includeAutomated: undefined, purpose: 'other',
    });
    expect(rule).toEqual({ watchId: 'rule-1', jobId: 'job-1', route: 'project', scopeRef: 'folder-1', purpose: 'other', filters: {} });
  });

  it('drops what belongs to the other kind of rule when the kind changes', () => {
    const digest = edited(FULL, { route: 'digest', skipWhenEmpty: true, endsOn: '2027-01-31' });
    expect(digest).not.toHaveProperty('hours');
    expect(MailRuleDraftSchema.safeParse(digest).success).toBe(true);
    // The last day is shown and saved in this computer's own time zone once the rule has none.
    expect(ruleToForm(digest).endsOn).toBe('2027-01-31');
    expect(digest).not.toHaveProperty('groupingSeconds');
    expect(digest.skipWhenEmpty).toBe(true);
    expect(edited(digest, { route: 'project' })).not.toHaveProperty('skipWhenEmpty');
  });

  it('takes a pasted list however it is separated, without repeats', () => {
    expect(edited(FULL, { senders: 'One@Example.test, two@example.test;one@example.test\n\n three@example.test ' }).filters.senders)
      .toEqual(['one@example.test', 'two@example.test', 'three@example.test']);
  });

  it('makes a rule Harness accepts', () => {
    const rule = edited(newMailRule('folder-1'), { jobId: 'job-1', senders: 'a@example.test', endsOn: '2027-01-31', hoursOn: true });
    expect(MailRuleDraftSchema.safeParse(rule).success).toBe(true);
  });

  it.each<[Partial<MailRuleForm>, string]>([
    [{ jobId: '' }, 'Choose a job.'],
    [{ senders: 'a@example.test\nnot an address' }, '“not an address” isn\'t an email address.'],
    [{ senderDomains: 'https://example.test' }, '“https://example.test” isn\'t a domain, such as example.test.'],
    [{ subjectPhrase: 'ab' }, 'Use between 3 and 200 characters for the words in the subject.'],
    [{ reference: 'two words' }, 'An exact reference is 4 to 120 letters and numbers with no spaces, such as BUILD-1042.'],
    [{ hoursOn: true, timezone: 'Nowhere' }, 'Enter a time zone such as Europe/London.'],
    [{ hoursOn: true, hoursStart: '18:00', hoursEnd: '08:00' }, 'The hours must start before they end.'],
    [{ groupingSeconds: '601' }, 'Enter a whole number of seconds from 0 to 600.'],
    [{ endsOn: '2026-01-01' }, 'That end date has already passed.'],
    [{ senders: '' }, 'Say which messages to match: a sender, address, phrase or reference.'],
    [{ purpose: 'build' }, 'A build needs the exact reference its result will carry.'],
  ])('says what to put right: %o', (change, message) => {
    expect(problem(change)).toBe(message);
  });

  it('lets a review collect everything in a folder', () => {
    expect(problem({ senders: '', route: 'digest', purpose: 'digest' })).toBeNull();
    expect(problem({ route: 'digest', purpose: 'digest', hoursOn: true, timezone: 'Nowhere' })).toBeNull();
    expect(problem({})).toBeNull();
  });
});
