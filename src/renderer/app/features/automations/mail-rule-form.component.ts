import { ChangeDetectionStrategy, Component, ElementRef, afterNextRender, computed, inject, input, linkedSignal, output, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { MailRuleDraft } from '../../../../shared/types/mail-watch.types';
import { formToRule, mailRuleProblem, ruleToForm, type MailRuleForm } from './mail-rule-form-model';
import { MailWatchStore, jobIsOn } from './mail-watch.store';
import { EMAIL_JOB_ONLY_READS, MAIL_PURPOSES, count, switchedOffJobs } from './mail-watch-wording';

const SAVE = 'save-rule';

/** Adds or changes one email rule. The only place the addresses and words in a rule are shown. */
@Component({
  selector: 'app-mail-rule-form',
  standalone: true,
  imports: [FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './mail-watch-section.component.css',
  template: `
    <form class="form" [attr.aria-label]="rule().watchId ? 'Edit email rule' : 'New email rule'" (ngSubmit)="save()" (keydown.escape)="escape()">
      <h4 class="wide">{{ rule().watchId ? 'Edit email rule' : 'New email rule' }}</h4>
      <label>
        <span>Job</span>
        <select #first name="mailRuleJob" [ngModel]="form().jobId" (ngModelChange)="patch({ jobId: $event })">
          <option value="">Choose a job</option>
          @for (job of jobs(); track job.id) { <option [value]="job.id">{{ job.name }}</option> }
        </select>
      </label>
      <label>
        <span>When an email matches</span>
        <select name="mailRuleRoute" [ngModel]="form().route" (ngModelChange)="patch({ route: $event })">
          <option value="project">Start this job</option>
          <option value="digest">Collect it for this job's scheduled review</option>
        </select>
      </label>
      <label>
        <span>Folder</span>
        <select name="mailRuleFolder" [ngModel]="form().scopeRef" (ngModelChange)="patch({ scopeRef: $event })">
          @for (folder of store.localFolders(); track folder.scopeRef) { <option [value]="folder.scopeRef">{{ folder.label }}</option> }
        </select>
      </label>
      <label>
        <span>What the email is</span>
        <select name="mailRulePurpose" [ngModel]="form().purpose" (ngModelChange)="patch({ purpose: $event })">
          @for (purpose of purposes; track purpose.value) { <option [value]="purpose.value">{{ purpose.label }}</option> }
        </select>
      </label>

      <p class="wide">
        An email must fit every box you fill in. Put one entry on each line; any one of them will do.
        {{ form().route === 'digest' ? 'Leave them all empty to collect every email in the folder.' : 'Fill in at least one.' }}
      </p>
      <label>
        <span>Senders</span>
        <textarea name="mailRuleSenders" placeholder="builds@example.test" spellcheck="false" [ngModel]="form().senders" (ngModelChange)="patch({ senders: $event })"></textarea>
      </label>
      <label>
        <span>Sender domains</span>
        <textarea name="mailRuleDomains" placeholder="example.test" spellcheck="false" [ngModel]="form().senderDomains" (ngModelChange)="patch({ senderDomains: $event })"></textarea>
      </label>
      <label>
        <span>Sent to</span>
        <textarea name="mailRuleRecipients" placeholder="support@example.test" spellcheck="false" [ngModel]="form().recipients" (ngModelChange)="patch({ recipients: $event })"></textarea>
      </label>
      <div>
        <label>
          <span>Words in the subject</span>
          <input name="mailRulePhrase" maxlength="200" autocomplete="off" [ngModel]="form().subjectPhrase" (ngModelChange)="patch({ subjectPhrase: $event })" />
        </label>
        <label>
          <span>Exact reference in the subject</span>
          <input name="mailRuleReference" maxlength="120" placeholder="BUILD-1042" autocomplete="off" spellcheck="false" [ngModel]="form().reference" (ngModelChange)="patch({ reference: $event })" />
        </label>
      </div>
      <label class="check wide">
        <input name="mailRuleAutomated" type="checkbox" [ngModel]="includesAutomated()" (ngModelChange)="patch({ includeAutomated: $event })" />
        <span>Include automatic replies and no-reply senders</span>
      </label>

      @if (form().route === 'project') {
        <div class="wide">
          <label class="check">
            <input name="mailRuleHoursOn" type="checkbox" [ngModel]="form().hoursOn" (ngModelChange)="patch({ hoursOn: $event })" />
            <span>Only hand emails over at certain hours</span>
          </label>
          @if (form().hoursOn) {
            <div class="inline">
              <label><span>From</span><input name="mailRuleFrom" type="time" [ngModel]="form().hoursStart" (ngModelChange)="patch({ hoursStart: $event })" /></label>
              <label><span>Until</span><input name="mailRuleUntil" type="time" [ngModel]="form().hoursEnd" (ngModelChange)="patch({ hoursEnd: $event })" /></label>
              <label><span>Time zone</span><input name="mailRuleZone" maxlength="100" autocomplete="off" [ngModel]="form().timezone" (ngModelChange)="patch({ timezone: $event })" /></label>
            </div>
            <p>Emails that arrive outside these hours are kept until the next start.</p>
          }
        </div>
      }
      <label>
        <span>Last day (optional)</span>
        <input name="mailRuleEnds" type="date" [ngModel]="form().endsOn" (ngModelChange)="patch({ endsOn: $event ?? '' })" />
      </label>
      @if (form().route === 'project') {
        <label>
          <span>Seconds to wait for related emails (30 if empty)</span>
          <input name="mailRuleGrouping" inputmode="numeric" autocomplete="off" [ngModel]="form().groupingSeconds" (ngModelChange)="patch({ groupingSeconds: $event })" />
        </label>
      } @else {
        <div>
          <label class="check">
            <input name="mailRuleSkip" type="checkbox" [ngModel]="form().skipWhenEmpty" (ngModelChange)="patch({ skipWhenEmpty: $event })" />
            <span>Don't start the AI when nothing new arrived</span>
          </label>
          <p>Only for a job that does nothing but email. Any other work it does would be skipped too.</p>
        </div>
      }

      <div class="wide">
        @for (line of consequences(); track line) { <p>{{ line }}</p> }
        <div class="actions">
          <button class="btn btn--primary" type="submit" [attr.aria-disabled]="store.isBusy(saveKey) || null">{{ store.isBusy(saveKey) ? 'Saving…' : 'Save rule' }}</button>
          <button class="btn" type="button" (click)="cancel()">Cancel</button>
        </div>
        @if (problem() ?? store.failure(saveKey); as text) { <p class="error" role="alert">{{ text }}</p> }
      </div>
    </form>
  `,
})
export class MailRuleFormComponent {
  /** The rule as it is saved, or a new one. Changing it replaces what is in the form. */
  readonly rule = input.required<MailRuleDraft>();
  /** True once saved, false when cancelled. */
  readonly closed = output<boolean>();

  protected readonly store = inject(MailWatchStore);
  private readonly first = viewChild.required<ElementRef<HTMLElement>>('first');

  protected readonly saveKey = SAVE;
  protected readonly purposes = MAIL_PURPOSES;
  private readonly draft = linkedSignal(() => ruleToForm(this.rule()));
  protected readonly form = this.draft.asReadonly();
  private readonly found = signal<string | null>(null);
  protected readonly problem = this.found.asReadonly();
  /** Off for a rule that starts a job unless James asks for them, as an automatic reply can start a job again and again. */
  protected readonly includesAutomated = computed(() => this.form().includeAutomated ?? this.form().route !== 'project');

  /** Jobs an email rule can be for. The one already chosen stays listed whatever it is. */
  protected readonly jobs = computed(() => this.store.jobs().filter((job) => {
    const { trigger } = job;
    return job.id === this.rule().jobId || trigger === undefined || trigger.kind === 'schedule';
  }));

  /** What saving will do beyond storing the rule. */
  protected readonly consequences = computed(() => {
    const { form, store } = this;
    const { jobId, route, scopeRef } = form();
    const before = this.rule();
    const job = store.jobs().find((entry) => entry.id === jobId);
    const folder = store.localFolders().find((entry) => entry.scopeRef === scopeRef);
    if (!job || !folder) return [];
    const lines: string[] = [];
    const replaced = before.watchId !== undefined && (before.jobId !== jobId || before.scopeRef !== scopeRef || before.route !== route);
    const started = store.jobStartedBy(before.watchId);
    const saved = store.overview()?.rules.find((rule) => rule.watchId === before.watchId);
    const waiting = replaced ? saved?.waiting ?? 0 : 0;
    if (waiting > 0) lines.push(`${count(waiting, 'email')} waiting under the old rule won't be handed over.`);
    const startsNow = route === 'project' && folder.mode === 'live';
    if (replaced && started !== null && (before.jobId !== jobId || !startsNow)) lines.push(`“${started}” will be left switched off, with the schedule from before.`);
    if (startsNow && (replaced || started === null)) lines.push(`${folder.label} is on, so “${job.name}” will ${jobIsOn(job) ? '' : 'be set to '}start when a matching email arrives, and no longer on its schedule.`);
    else if (folder.mode !== 'live') lines.push(folder.mode === 'trial'
      ? `${folder.label} is on trial, so matching emails are only counted${route === 'project' ? ` and “${job.name}” doesn't start from them` : ''}.`
      : `${folder.label} is off, so this rule finds nothing until you turn it on.`);
    if (saved?.paused) lines.push('The rule stays paused until you resume it.');
    if (folder.paused) lines.push(`${folder.label} is paused, so nothing is read until you resume it.`);
    if (route === 'project' && !jobIsOn(job)) lines.push(switchedOffJobs([job.name]));
    if (route === 'project') lines.push(EMAIL_JOB_ONLY_READS);
    return lines;
  });

  constructor() {
    this.store.clearFailure(SAVE);
    afterNextRender(() => this.first().nativeElement.focus());
  }

  protected patch(change: Partial<MailRuleForm>): void {
    this.draft.update((form) => ({ ...form, ...change }));
    this.found.set(null);
  }

  protected async save(): Promise<void> {
    if (this.store.isBusy(SAVE)) return;
    this.found.set(mailRuleProblem(this.form(), this.rule()));
    if (this.found() !== null) return;
    if (await this.store.act(SAVE, { action: 'save-rule', rule: formToRule(this.form(), this.rule()) })) this.closed.emit(true);
  }

  protected cancel(): void { this.closed.emit(false); }

  /** Escape never throws away what was typed: only Cancel does that. */
  protected escape(): void {
    if (JSON.stringify(this.form()) === JSON.stringify(ruleToForm(this.rule()))) this.cancel();
  }
}
