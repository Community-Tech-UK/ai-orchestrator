import { ɵresolveComponentResources as resolveComponentResources, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router } from '@angular/router';
import { BehaviorSubject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Automation } from '../../../../shared/types/automation.types';
import type { MailReviewView, MailRuleDraft, MailWatchOverview } from '../../../../shared/types/mail-watch.types';
import { ElectronIpcService } from '../../core/services/ipc/electron-ipc.service';
import { AutomationStore } from '../../core/state/automation.store';
import { InstanceStore } from '../../core/state/instance.store';
import { ConfirmService } from '../../shared/confirm/confirm.service';
import { MailWatchSectionComponent } from './mail-watch-section.component';
import { FakeMailIpc, mailAnswer, mailFolder, mailJob, mailOverview, mailRefusal, mailRule } from './mail-watch.testing';

await resolveComponentResources(() => Promise.resolve(''));

const STARTED = { kind: 'mail', watchId: 'rule-1' } as const;
const DRAFT: MailRuleDraft = { watchId: 'rule-1', jobId: 'job-1', route: 'project', scopeRef: 'folder-1', purpose: 'other', filters: { senders: ['builds@example.test'], subjectPhrase: 'Secret plans' } };
const REVIEW: MailReviewView = {
  matchId: 'match-1', scopeRef: 'folder-1', mailbox: 'Work mail: Inbox', purpose: 'other', receivedAt: Date.now(), reason: 'two-rules-match', watchIds: ['rule-1', 'rule-2'],
  choices: [{ watchId: 'rule-1', label: '"Fix the build"' }, { watchId: 'rule-2', label: 'A waiting session' }],
};

let fixture: ComponentFixture<MailWatchSectionComponent>;
let ipc: FakeMailIpc;
let jobs: ReturnType<typeof signal<Automation[]>>;
let fragment: BehaviorSubject<string | null>;
const confirm = vi.fn(async (_options: { message: string; title?: string }) => true);
const router = { navigate: vi.fn(async () => true), navigateByUrl: vi.fn(async () => true) };

const page = () => fixture.nativeElement as HTMLElement;
const text = () => page().textContent!.replace(/\s+/g, ' ');
const nameOf = (element: Element) => (element.getAttribute('aria-label') ?? element.textContent ?? '').trim();
const button = (name: string | RegExp) => {
  const found = [...page().querySelectorAll('button')].find((entry) => (typeof name === 'string' ? nameOf(entry) === name : name.test(nameOf(entry))));
  if (!found) throw new Error(`No button called ${name}. There are: ${[...page().querySelectorAll('button')].map(nameOf).join(' | ')}`);
  return found;
};
const field = <T extends HTMLElement = HTMLInputElement>(name: string) => page().querySelector<T>(`[name="${name}"]`)!;
const message = () => confirm.mock.lastCall?.[0].message ?? '';

async function settle(): Promise<void> {
  for (let turn = 0; turn < 4; turn++) {
    await new Promise((resolve) => setTimeout(resolve));
    fixture.detectChanges();
    await fixture.whenStable();
  }
}
async function press(name: string | RegExp): Promise<void> { button(name).click(); await settle(); }
async function type(name: string, value: string): Promise<void> {
  const target = field(name);
  target.value = value;
  target.dispatchEvent(new Event(target.tagName === 'SELECT' ? 'change' : 'input'));
  await settle();
}
async function submit(label: string): Promise<void> {
  page().querySelector(`form[aria-label="${label}"]`)!.dispatchEvent(new Event('submit'));
  await settle();
}
async function show(overview: Partial<MailWatchOverview> = {}, listed: Automation[] = [mailJob('job-1', 'Fix the build'), mailJob('job-2', 'Morning review')]): Promise<void> {
  ipc.answers['mail-watch:overview'] ??= mailAnswer(mailOverview(overview));
  jobs.set(listed);
  fixture = TestBed.createComponent(MailWatchSectionComponent);
  document.body.append(fixture.nativeElement);
  await settle();
}
const next = (overview: Partial<MailWatchOverview>) => { ipc.answers['mail-watch:overview'] = mailAnswer(mailOverview(overview)); };

beforeEach(() => {
  confirm.mockReset().mockResolvedValue(true);
  router.navigate.mockClear();
  router.navigateByUrl.mockClear();
  ipc = new FakeMailIpc({ 'mail-watch:rule': mailAnswer(DRAFT) });
  jobs = signal<Automation[]>([]);
  fragment = new BehaviorSubject<string | null>(null);
  Element.prototype.scrollIntoView = vi.fn();
  TestBed.configureTestingModule({
    providers: [
      { provide: ElectronIpcService, useValue: ipc },
      { provide: AutomationStore, useValue: { automations: jobs } },
      { provide: InstanceStore, useValue: { getInstance: (id: string) => (id === 'open-1' ? { displayName: 'Release notes' } : undefined) } },
      { provide: ConfirmService, useValue: { confirm } },
      { provide: Router, useValue: router },
      { provide: ActivatedRoute, useValue: { fragment } },
    ],
  });
});
afterEach(() => { fixture.destroy(); fixture.nativeElement.remove(); });

describe('folders', () => {
  it('answers which folders are covered, when each was last checked and where the last match went', async () => {
    await show({ folders: [mailFolder({ lastMatch: { at: Date.now(), to: 'Fix the build', state: 'received' } })] });
    expect(text()).toContain('Work mail: Inbox');
    expect(text()).toContain('Last complete check:');
    expect(text()).toMatch(/Last match: .*given to “Fix the build”/);
  });

  it('never calls an unfinished first check a check', async () => {
    await show({ folders: [mailFolder({ coveredThrough: null })] });
    expect(text()).toContain('It hasn\'t been fully checked yet.');
    expect(text()).not.toContain('Last complete check');
  });

  it('adds a folder from the keyboard and gives the focus back', async () => {
    await show({ folders: [] });
    await press('Add folder');
    expect(document.activeElement).toBe(field('mailConnection'));
    await type('mailConnection', 'shop');
    expect(field('mailFolder').value).toBe('Inbox');
    await submit('Add a folder');
    expect(ipc.actions()).toEqual([{ action: 'add-folder', connectorId: 'shop', folder: 'Inbox' }]);
    expect(document.activeElement).toBe(button('Add folder'));
  });

  it('shows why a folder could not be added, keeps what was typed and lets James try again', async () => {
    await show();
    await press('Add folder');
    await type('mailFolder', 'Bilds');
    ipc.answers['mail-watch:act'] = mailRefusal('There is no folder called Bilds.');
    await submit('Add a folder');
    expect(page().querySelector('[role="alert"]')!.textContent).toBe('There is no folder called Bilds.');
    expect(field('mailFolder').value).toBe('Bilds');
    ipc.answers['mail-watch:act'] = mailAnswer();
    await submit('Add a folder');
    expect(page().querySelector('[role="alert"]')).toBeNull();
  });

  it('sends James to the home base to add a folder, and gives no controls for one read there', async () => {
    await show({ homeBases: ['Office Mac'], folders: [mailFolder({ readBy: 'Office Mac' })] });
    expect(text()).toContain('use the Automations page in Harness there');
    expect(text()).toContain('Read by Office Mac.');
    expect([...page().querySelectorAll('button')].map(nameOf)).toEqual([]);
  });

  it('says why a paired home base can\'t read email, and still lets James add a folder here', async () => {
    await show({ homeBaseNote: 'Office Mac can\'t read email for this computer.' });
    expect(text()).toContain('Office Mac can\'t read email for this computer.');
    expect(text()).not.toContain('reads email for this computer');
    expect(button('Add folder')).toBeTruthy();
  });

  it('says before turning a folder on which of its jobs are switched off', async () => {
    await show({ folders: [mailFolder({ mode: 'trial' })], rules: [mailRule({ mode: 'trial' })] }, [{ ...mailJob('job-1', 'Fix the build'), active: false }]);
    confirm.mockResolvedValueOnce(false);
    await press('On');
    expect(message()).toContain('“Fix the build” will then be set to start when a matching email arrives, and no longer on its schedule. “Fix the build” is switched off, so no email starts it until you switch it on.');
  });

  it('says which jobs will start from email before turning a folder on, and does nothing if James says no', async () => {
    await show({ folders: [mailFolder({ mode: 'trial', observedMatches: 3 })], rules: [mailRule({ mode: 'trial' }), mailRule({ watchId: 'rule-2', jobId: 'job-2', jobName: 'Morning review', route: 'digest', mode: 'trial' })] });
    expect(text()).toContain('3 emails would have matched so far.');
    confirm.mockResolvedValueOnce(false);
    await press('On');
    expect(message()).toBe('“Fix the build” will then start when a matching email arrives, and no longer on its schedule. A job an email starts can only read files. It can\'t change them, run commands, browse or use connectors, and it isn\'t shown the email\'s words.');
    expect(ipc.actions()).toEqual([]);
    await press('On');
    expect(ipc.actions()).toEqual([{ action: 'set-folder-mode', scopeRef: 'folder-1', mode: 'live' }]);
  });

  it('says before turning a folder on that something is paused', async () => {
    await show({ folders: [mailFolder({ mode: 'trial' })], rules: [mailRule({ mode: 'trial', paused: true })] });
    confirm.mockResolvedValueOnce(false);
    await press('On');
    expect(message()).toContain('“Fix the build” won\'t start until you resume its email rule.');
  });

  it('says before turning on a paused folder, or adding a rule to it, that nothing happens until it is resumed', async () => {
    await show({ folders: [mailFolder({ mode: 'trial', paused: true })], rules: [mailRule({ mode: 'trial' })] });
    confirm.mockResolvedValueOnce(false);
    await press('On');
    expect(message()).toContain('Nothing starts until you resume the folder.');
    await press(/^Edit: /);
    expect(text()).toContain('Work mail: Inbox is paused, so nothing is read until you resume it.');
  });

  it('asks nothing when turning a folder on changes no job', async () => {
    await show({ folders: [mailFolder({ mode: 'off' })] });
    await press('On');
    expect(confirm).not.toHaveBeenCalled();
    expect(ipc.actions()).toHaveLength(1);
  });

  it.each([['live', true], ['trial', false], ['off', false]] as const)('says whether a paused rule keeps emails while its folder is %s', async (mode, kept) => {
    await show({ rules: [mailRule({ paused: true, mode })] });
    expect(text()).toContain('Paused.');
    expect(text().includes('Matching emails are kept until you resume it.')).toBe(kept);
  });

  it('says what stops before turning a working folder off', async () => {
    await show(
      { rules: [mailRule()], waits: [{ watchId: 'w', mailbox: 'Work mail: Inbox', purpose: 'reply', state: 'watching', expiresAt: Date.now() + 60_000, instanceId: null, deviceName: null }] },
      [mailJob('job-1', 'Fix the build', STARTED)],
    );
    await press('Off');
    expect(message()).toBe('“Fix the build” won\'t start until you turn it on again. 1 wait for an email in it will end, and the session will be told. Harness never goes back for emails that arrive while it is off. To keep them for later, pause the folder instead.');
  });

  it('warns that emails will be skipped when a folder that only feeds a review is turned off or put on trial', async () => {
    await show({ rules: [mailRule({ route: 'digest', purpose: 'digest' })] }, [mailJob('job-1', 'Fix the build')]);
    confirm.mockResolvedValue(false);
    await press('Off');
    expect(message()).toBe('Harness never goes back for emails that arrive while it is off. To keep them for later, pause the folder instead.');
    await press('Trial');
    expect(message()).toBe('On trial, emails are only counted, and they aren\'t handed over later.');
    expect(ipc.actions()).toEqual([]);
  });

  it('removes a folder only once it is off, after saying what ends', async () => {
    await show({ rules: [mailRule()] }, [mailJob('job-1', 'Fix the build', STARTED)]);
    const remove = button('Remove Work mail: Inbox');
    expect(remove.getAttribute('aria-disabled')).toBe('true');
    remove.click();
    await settle();
    expect(confirm).not.toHaveBeenCalled();

    next({ folders: [mailFolder({ mode: 'off', waiting: 2 })], rules: [mailRule({ mode: 'off' })], reviews: [REVIEW] });
    await press('Off');
    confirm.mockClear();
    next({ folders: [] });
    await press('Remove Work mail: Inbox');
    expect(message()).toContain('1 email rule');
    expect(message()).toContain('“Fix the build” will be left switched off');
    expect(message()).toContain('2 emails waiting to be handed over will be dropped');
    expect(message()).toContain('1 email waiting for you to decide');
    expect(document.activeElement?.id).toBe('mail-folders-title');
  });

  it('ignores a second press while the first is still being saved', async () => {
    await show();
    let finish!: (answer: unknown) => void;
    ipc.answers['mail-watch:act'] = () => new Promise((resolve) => { finish = resolve; });
    await press('Pause Work mail: Inbox');
    await press('Pause Work mail: Inbox');
    expect(ipc.actions()).toHaveLength(1);
    expect(text()).toContain('Saving…');
    finish(mailAnswer());
    await settle();
    expect(text()).not.toContain('Saving…');
  });
});

describe('email rules', () => {
  it('opens a rule, keeps the rest of it through one change, and returns to its Edit button', async () => {
    await show({ rules: [mailRule()] }, [mailJob('job-1', 'Fix the build', STARTED)]);
    await press(/^Edit: /);
    expect(document.activeElement).toBe(field('mailRuleJob'));
    expect(field('mailRuleSenders').value).toBe('builds@example.test');
    await type('mailRulePhrase', 'Build failed');
    await submit('Edit email rule');
    expect(ipc.actions()).toEqual([{ action: 'save-rule', rule: { ...DRAFT, filters: { senders: ['builds@example.test'], subjectPhrase: 'Build failed' } } }]);
    expect(page().querySelector('form[aria-label="Edit email rule"]')).toBeNull();
    expect(document.activeElement).toBe(button(/^Edit: /));
  });

  it('closes with Escape, saves nothing and gives the focus back', async () => {
    await show();
    await press('Add rule');
    field('mailRuleJob').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await settle();
    expect(ipc.actions()).toEqual([]);
    expect(document.activeElement).toBe(button('Add rule'));
  });

  it('does not throw away what was typed when Escape is pressed', async () => {
    await show({ rules: [mailRule()] }, [mailJob('job-1', 'Fix the build', STARTED)]);
    await press(/^Edit/);
    await type('mailRulePhrase', 'Nearly finished');
    field('mailRulePhrase').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await settle();
    expect(field('mailRulePhrase').value).toBe('Nearly finished');
    await press('Cancel');
    expect(field('mailRulePhrase')).toBeNull();
  });

  it('keeps what James has typed when the page refreshes underneath', async () => {
    await show();
    await press('Add rule');
    await type('mailRuleSenders', 'a@example.test');
    next({ folders: [mailFolder({ observedMatches: 9 })] });
    ipc.changed();
    await new Promise((resolve) => setTimeout(resolve, 200));
    await settle();
    expect(field('mailRuleSenders').value).toBe('a@example.test');
  });

  it('says what to put right, then says what saving will do to the job', async () => {
    await show();
    await press('Add rule');
    await submit('New email rule');
    expect(page().querySelector('[role="alert"]')!.textContent).toBe('Choose a job.');
    await type('mailRuleJob', 'job-1');
    expect(text()).toContain('Work mail: Inbox is on, so “Fix the build” will start when a matching email arrives, and no longer on its schedule.');
    expect(text()).toContain('A job an email starts can only read files.');
    await type('mailRuleSenders', 'builds@example.test');
    ipc.answers['mail-watch:act'] = mailRefusal('"Fix the build" can\'t start from an email. Turn off auto-approve first.');
    await submit('New email rule');
    expect(page().querySelector('[role="alert"]')!.textContent).toContain('Turn off auto-approve first.');
    expect(field('mailRuleSenders').value).toBe('builds@example.test');
  });

  it('offers hours only for a rule that starts a job', async () => {
    await show();
    await press('Add rule');
    expect(field('mailRuleHoursOn')).not.toBeNull();
    await type('mailRuleRoute', 'digest');
    expect(field('mailRuleHoursOn')).toBeNull();
  });

  it('says that a switched-off job is not started by the rule until it is switched on', async () => {
    await show({}, [{ ...mailJob('job-1', 'Fix the build'), enabled: false }]);
    await press('Add rule');
    await type('mailRuleJob', 'job-1');
    expect(text()).toContain('so “Fix the build” will be set to start when a matching email arrives');
    expect(text()).toContain('“Fix the build” is switched off, so no email starts it until you switch it on.');
  });

  it('says that a paused rule stays paused when it is changed', async () => {
    await show({ rules: [mailRule({ paused: true })] }, [mailJob('job-1', 'Fix the build', STARTED)]);
    await press(/^Edit: /);
    expect(text()).toContain('The rule stays paused until you resume it.');
  });

  it('warns that a job moved off its rule is left switched off', async () => {
    await show({ rules: [mailRule({ waiting: 2 })] }, [mailJob('job-1', 'Fix the build', STARTED), mailJob('job-2', 'Morning review')]);
    await press(/^Edit: /);
    await type('mailRuleJob', 'job-2');
    expect(text()).toContain('2 emails waiting under the old rule won\'t be handed over.');
    expect(text()).toContain('“Fix the build” will be left switched off, with the schedule from before.');
  });

  it('opens the rule asked for last when an earlier one answers late', async () => {
    const waiting = new Map<string, (answer: unknown) => void>();
    ipc.answers['mail-watch:rule'] = ({ watchId }: { watchId: string }) => new Promise((resolve) => waiting.set(watchId, resolve));
    await show({ rules: [mailRule(), mailRule({ watchId: 'rule-2', jobId: 'job-2', jobName: 'Morning review', route: 'digest' })] });
    await press(/^Edit: “Fix the build”/);
    await press(/^Edit: “Morning review”/);
    waiting.get('rule-2')!(mailAnswer({ ...DRAFT, watchId: 'rule-2', jobId: 'job-2', route: 'digest', purpose: 'digest', filters: {} }));
    await settle();
    waiting.get('rule-1')!(mailAnswer(DRAFT));
    await settle();
    expect(field('mailRuleJob').value).toBe('job-2');
  });

  it('says the job is left switched off before deleting the rule that starts it', async () => {
    await show({ rules: [mailRule({ waiting: 1 })] }, [mailJob('job-1', 'Fix the build', STARTED)]);
    confirm.mockResolvedValueOnce(false);
    await press(/^Delete: /);
    expect(message()).toContain('“Fix the build” will be left switched off');
    expect(message()).toContain('1 email waiting for it won\'t be handed over.');
    expect(ipc.actions()).toEqual([]);
    next({ rules: [] });
    await press(/^Delete: /);
    expect(ipc.actions()).toEqual([{ action: 'cancel', watchId: 'rule-1' }]);
    expect(document.activeElement?.id).toBe('mail-rules-title');
  });
});

describe('trying an invented email', () => {
  it('shows what would happen and why, and saves nothing', async () => {
    ipc.answers['mail-watch:preview'] = mailAnswer({
      outcome: 'one', summary: 'It would start "Fix the build".', matched: [{ watchId: 'rule-1', label: '"Fix the build"', because: ['the sender\'s address', 'words in the subject'], acts: true }],
    });
    await show({ rules: [mailRule()] });
    expect(text()).toContain('Nothing is saved, sent or started.');
    await submit('Try an invented email');
    expect(text()).toContain('Enter full email addresses');
    await type('tryFrom', 'builds@example.test');
    await type('trySubject', 'Build finished');
    await submit('Try an invented email');
    expect(text()).toContain('It would start "Fix the build".');
    expect(text()).toContain('"Fix the build" matched on the sender\'s address and words in the subject.');
    expect(ipc.actions()).toEqual([]);
    await type('trySubject', 'Something else');
    expect(text()).not.toContain('It would start');
  });

  it('drops an answer about an email that has since been changed', async () => {
    let answer!: (value: unknown) => void;
    ipc.answers['mail-watch:preview'] = () => new Promise((resolve) => { answer = resolve; });
    await show();
    await type('tryFrom', 'a@example.test');
    await submit('Try an invented email');
    await type('tryFrom', 'b@example.test');
    answer(mailAnswer({ outcome: 'nothing', summary: 'No rule matches, so nothing would happen.', matched: [] }));
    await settle();
    expect(text()).not.toContain('No rule matches');
  });
});

describe('emails to place, waits and paired computers', () => {
  it('gives a plain reason and the choices, and moves on after a decision', async () => {
    await show({ reviews: [REVIEW] });
    expect(text()).toContain('More than one rule matches this email equally well.');
    next({ reviews: [] });
    await press(/^Send to a waiting session: /);
    expect(ipc.actions()).toEqual([{ action: 'settle-message', matchId: 'match-1', decision: { action: 'send', watchId: 'rule-2' } }]);
    expect(document.activeElement?.id).toBe('mail-decisions-title');
    expect(text()).toContain('Nothing left to decide.');
  });

  it('names each session that could have an email, so two that tie can be told apart', async () => {
    const wait = { mailbox: 'Work mail: Inbox', purpose: 'build', state: 'watching', deviceName: null } as const;
    const label = 'A waiting session';
    await show({
      reviews: [{ ...REVIEW, choices: ['w1', 'w2', 'w3', 'w4'].map((watchId) => ({ watchId, label })) }],
      waits: [
        { ...wait, watchId: 'w1', instanceId: 'open-1', expiresAt: Date.now() + 3_600_000 }, { ...wait, watchId: 'w2', instanceId: 'open-1', expiresAt: Date.now() + 7_200_000 },
        { ...wait, watchId: 'w3', instanceId: null, expiresAt: Date.now() + 3_600_000 }, { ...wait, watchId: 'w4', instanceId: null, deviceName: 'Travel laptop', expiresAt: Date.now() + 3_600_000 },
      ],
    });
    const buttons = [...page().querySelectorAll('button')].filter((entry) => nameOf(entry).startsWith('Send to '));
    expect(new Set(buttons.map((entry) => entry.textContent!.trim())).size).toBe(4);
    expect(new Set(buttons.map(nameOf)).size).toBe(4);
    expect(buttons[0].textContent).toContain('Send to “Release notes”, waiting for a build result until ');
    expect(buttons[2].textContent).toContain('Send to a session that isn\'t open, waiting for');
    expect(buttons[3].textContent).toContain('Send to a session on Travel laptop, waiting for');
  });

  it('warns that sending an uncertain one again may repeat work, and can dismiss it', async () => {
    await show({ reviews: [{ ...REVIEW, reason: 'delivery-uncertain' }] });
    expect(text()).toContain('Sending it again may repeat that work.');
    await press(/^Dismiss: /);
    expect(ipc.actions()).toEqual([{ action: 'settle-message', matchId: 'match-1', decision: { action: 'dismiss' } }]);
  });

  it('lists each wait with its deadline, never claims a pending one is watching, and cancels it', async () => {
    const wait = { mailbox: 'Work mail: Inbox', purpose: 'build', expiresAt: Date.now() + 3_600_000, deviceName: null } as const;
    await show({ waits: [
      { ...wait, watchId: 'w1', state: 'pending', instanceId: 'open-1' }, { ...wait, watchId: 'w2', state: 'watching', instanceId: null },
      { ...wait, watchId: 'w3', state: 'watching', instanceId: null, deviceName: 'Travel laptop' },
    ] });
    expect(text()).toContain('Release notesNot watching Work mail: Inbox for a build result yet');
    expect(text()).toContain('A session that isn\'t openWaiting for a build result in Work mail: Inbox until');
    expect(text()).toContain('A session on Travel laptop');
    await press('Cancel wait: Release notes, Work mail: Inbox');
    expect(ipc.actions()).toEqual([{ action: 'cancel', watchId: 'w1' }]);
    expect(document.activeElement?.id).toBe('mail-waits-title');
  });

  it('gives a paired computer no folders until James ticks one, and puts the box back if that is refused', async () => {
    await show({ devices: [{ deviceId: 'd1', label: 'Travel laptop', folders: [] }] });
    const box = page().querySelector<HTMLInputElement>('fieldset input')!;
    expect(box.checked).toBe(false);
    ipc.answers['mail-watch:act'] = mailRefusal('That computer is no longer paired.');
    box.click();
    await settle();
    expect(ipc.actions()).toEqual([{ action: 'device-access', deviceId: 'd1', scopeRef: 'folder-1', allowed: true }]);
    expect(box.checked).toBe(false);
    expect(text()).toContain('That computer is no longer paired.');
  });
});

describe('the section', () => {
  it('shows problems only while there are any, and keeps the totals behind Details', async () => {
    await show({ faults: [{ id: 'f', kind: 'connection-lost', message: 'Work mail needs signing in again.', since: 1 }] });
    expect(page().querySelector('.faults')!.textContent).toContain('Work mail needs signing in again.');
    expect([...page().querySelectorAll('details')].find((entry) => entry.textContent!.includes('Handed over'))!.open).toBe(false);
    next({});
    ipc.changed();
    await new Promise((resolve) => setTimeout(resolve, 200));
    await settle();
    expect(page().querySelector('.faults')).toBeNull();
  });

  it('lets James say that he has looked through a folder, and shows a failure beside the button', async () => {
    const missed = { id: 'may-have-missed:folder-1', kind: 'may-have-missed' as const, since: 0, scopeRef: 'folder-1', message: 'Harness may have missed some emails.' };
    await show({ faults: [missed, { id: 'x', kind: 'job-off', since: 0, message: 'A job is off.' }] });
    ipc.answers['mail-watch:act'] = { success: false, error: { code: 'BROKEN', message: 'raw words', timestamp: 0 } };
    await press('I\'ve looked through it');
    expect(page().querySelector('[role="alert"]')!.textContent).toBe('That didn\'t work. Try again.');
    ipc.answers['mail-watch:act'] = mailAnswer();
    next({});
    await press('I\'ve looked through it');
    expect(ipc.actions().at(-1)).toEqual({ action: 'folder-looked-through', scopeRef: 'folder-1' });
    expect(text()).not.toContain('may have missed');
    expect(document.activeElement?.id).toBe('mail-watch-title');
  });

  it('says so when the settings can\'t be read, and recovers', async () => {
    ipc.answers['mail-watch:overview'] = mailRefusal('Email watching has not started yet. Try again in a moment.');
    await show();
    expect(text()).toContain('Email watching has not started yet.');
    next({});
    await press('Try again');
    expect(text()).not.toContain('Email watching has not started yet.');
    expect(text()).toContain('Work mail: Inbox');
  });

  it('is brought into view when it is opened by address, and again the next time', async () => {
    await show();
    expect(router.navigate).not.toHaveBeenCalled();
    fragment.next('email');
    await settle();
    expect(document.activeElement?.id).toBe('mail-watch-title');
    expect(router.navigate).toHaveBeenCalledTimes(1);
    fragment.next(null);
    await settle();
    fragment.next('email');
    await settle();
    expect(router.navigate).toHaveBeenCalledTimes(2);
  });

  it('shows no address or subject anywhere but in the rule being edited', async () => {
    await show({ rules: [mailRule()], reviews: [REVIEW] }, [mailJob('job-1', 'Fix the build', STARTED)]);
    await press(/^Edit: /);
    page().querySelector('app-mail-rule-form')!.remove();
    expect(page().innerHTML.replace(/placeholder="[^"]*"/g, '')).not.toMatch(/@example\.test|Secret plans/);
  });

  it('names every control', async () => {
    await show({ rules: [mailRule()], reviews: [REVIEW], devices: [{ deviceId: 'd1', label: 'Travel laptop', folders: [] }] });
    await press('Add rule');
    for (const entry of page().querySelectorAll('button')) expect(nameOf(entry)).not.toBe('');
    for (const entry of page().querySelectorAll('input, select, textarea')) expect(entry.closest('label')?.querySelector('span')?.textContent).toBeTruthy();
    expect(page().querySelector('button[title], input[title]')).toBeNull();
  });

  it('stops listening once closed', async () => {
    await show();
    expect(ipc.listening).toBe(1);
    fixture.destroy();
    expect(ipc.listening).toBe(0);
  });
});
