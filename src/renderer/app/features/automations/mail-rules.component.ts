import { ChangeDetectionStrategy, Component, ElementRef, Injector, afterNextRender, computed, inject, signal, viewChild } from '@angular/core';
import type { MailRuleDraft, MailRuleView } from '../../../../shared/types/mail-watch.types';
import { MailWatchIpcService, mailProblem } from '../../core/services/ipc/mail-watch-ipc.service';
import { ConfirmService } from '../../shared/confirm/confirm.service';
import { AioTooltipDirective } from '../../shared/tooltip/aio-tooltip.directive';
import { MailRuleFormComponent } from './mail-rule-form.component';
import { newMailRule } from './mail-rule-form-model';
import { MailWatchStore } from './mail-watch.store';
import { count, ruleNotes, ruleTitle } from './mail-watch-wording';

const FINISH_FIRST = 'Save or cancel the open rule first';

/** Which emails go to which job. */
@Component({
  selector: 'app-mail-rules',
  standalone: true,
  imports: [AioTooltipDirective, MailRuleFormComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './mail-watch-section.component.css',
  template: `
    <section class="part" aria-labelledby="mail-rules-title">
      <div class="part-head">
        <h3 id="mail-rules-title" tabindex="-1" #heading>Email rules</h3>
        @if (store.localFolders().length > 0) {
          <button class="btn" type="button" data-rule="new" [appTooltipDisabledReason]="open() ? finishFirst : null" (click)="add()">Add rule</button>
        }
      </div>
      @if (open(); as rule) { <app-mail-rule-form [rule]="rule" (closed)="close()" /> }
      @if (rules().length === 0 && !open()) { <p>No email rules yet. A rule says which emails start a job, or are kept for its next review.</p> }
      <ul>
        @for (rule of rules(); track rule.watchId) {
          <li class="row">
            <strong>{{ title(rule) }}</strong>
            @for (note of notes(rule); track note) { <p>{{ note }}</p> }
            <div class="actions">
              <button class="btn" type="button" [attr.data-rule]="rule.watchId" [attr.aria-label]="'Edit: ' + title(rule)" [appTooltipDisabledReason]="open() ? finishFirst : null" (click)="edit(rule)">Edit</button>
              <button class="btn" type="button" [attr.aria-label]="(rule.paused ? 'Resume: ' : 'Pause: ') + title(rule)" [attr.aria-disabled]="store.isBusy(rule.watchId) || null" (click)="pause(rule)">{{ rule.paused ? 'Resume' : 'Pause' }}</button>
              <button class="btn" type="button" [attr.aria-label]="'Delete: ' + title(rule)" [attr.aria-disabled]="store.isBusy(rule.watchId) || null" (click)="end(rule)">Delete</button>
              @if (store.isBusy(rule.watchId)) { <span role="status">Saving…</span> }
            </div>
            @if (openFailure(); as failed) { @if (failed.watchId === rule.watchId) { <p class="error" role="alert">{{ failed.message }}</p> } }
            @if (store.failure(rule.watchId); as problem) { <p class="error" role="alert">{{ problem }}</p> }
          </li>
        }
      </ul>
    </section>
  `,
})
export class MailRulesComponent {
  protected readonly store = inject(MailWatchStore);
  private readonly ipc = inject(MailWatchIpcService);
  private readonly confirm = inject(ConfirmService);
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly heading = viewChild.required<ElementRef<HTMLElement>>('heading');

  protected readonly finishFirst = FINISH_FIRST;
  protected readonly rules = computed(() => this.store.overview()?.rules ?? []);
  private readonly editing = signal<MailRuleDraft | null>(null);
  protected readonly open = this.editing.asReadonly();
  private readonly readFailure = signal<{ watchId: string; message: string } | null>(null);
  protected readonly openFailure = this.readFailure.asReadonly();
  /** Raised by each request to open a rule, so an answer that comes back late can't replace a newer choice. */
  private asked = 0;

  protected title(rule: MailRuleView): string {
    return ruleTitle(rule, this.store.overview()?.folders.find((folder) => folder.scopeRef === rule.scopeRef)?.label ?? 'a removed folder');
  }
  protected readonly notes = ruleNotes;

  protected add(): void {
    this.asked++;
    this.readFailure.set(null);
    this.editing.set(newMailRule(this.store.localFolders()[0]!.scopeRef));
  }

  protected async edit({ watchId }: MailRuleView): Promise<void> {
    const ask = ++this.asked;
    this.readFailure.set(null);
    const response = await this.ipc.rule(watchId);
    if (ask !== this.asked) return;
    if (response.success && response.data) this.editing.set(response.data);
    else this.readFailure.set({ watchId, message: mailProblem(response, 'Harness couldn\'t open this rule. Try again.') });
  }

  /** Back to the button that opened the form, or to the heading when that rule has been replaced. */
  protected close(): void {
    const from = this.editing()?.watchId ?? 'new';
    this.editing.set(null);
    afterNextRender(() => {
      const opener = [...this.host.nativeElement.querySelectorAll<HTMLElement>('[data-rule]')].find((button) => button.dataset['rule'] === from);
      (opener ?? this.heading().nativeElement).focus();
    }, { injector: this.injector });
  }

  protected pause(rule: MailRuleView): void {
    void this.store.act(rule.watchId, { action: 'pause-rule', watchId: rule.watchId, paused: !rule.paused });
  }

  protected async end(rule: MailRuleView): Promise<void> {
    if (this.store.isBusy(rule.watchId)) return;
    const started = this.store.jobStartedBy(rule.watchId);
    const agreed = await this.confirm.confirm({
      title: 'Delete this email rule?',
      message: [
        `${this.title(rule)}.`,
        ...(started === null ? [] : [`“${started}” will be left switched off, with the schedule from before. Switch it on again if you still want it.`]),
        ...(rule.waiting === 0 ? [] : [`${count(rule.waiting, 'email')} waiting for it won't be handed over.`]),
      ].join(' '),
      confirmLabel: 'Delete rule',
      danger: true,
    });
    if (agreed && await this.store.act(rule.watchId, { action: 'cancel', watchId: rule.watchId })) this.heading().nativeElement.focus();
  }
}
