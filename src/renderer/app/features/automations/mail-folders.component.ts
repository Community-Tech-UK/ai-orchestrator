import { ChangeDetectionStrategy, Component, ElementRef, Injector, afterNextRender, computed, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import type { MailFolderView, MailSourceMode } from '../../../../shared/types/mail-watch.types';
import { ConfirmService } from '../../shared/confirm/confirm.service';
import { AioTooltipDirective } from '../../shared/tooltip/aio-tooltip.directive';
import { MailWatchStore, jobIsOn } from './mail-watch.store';
import { EMAIL_JOB_ONLY_READS, count, folderChecked, folderLastMatch, names, switchedOffJobs, waitingLine } from './mail-watch-wording';

const ADD = 'add-folder';
const MODES: readonly { mode: MailSourceMode; label: string }[] = [
  { mode: 'off', label: 'Off' }, { mode: 'trial', label: 'Trial' }, { mode: 'live', label: 'On' },
];

/** The folders Harness may read, how far each is trusted, and when each was last fully checked. */
@Component({
  selector: 'app-mail-folders',
  standalone: true,
  imports: [FormsModule, AioTooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './mail-watch-section.component.css',
  template: `
    <section class="part" aria-labelledby="mail-folders-title">
      <div class="part-head">
        <h3 id="mail-folders-title" tabindex="-1" #heading>Folders</h3>
        @if (canAdd() && !adding()) {
          <button #opener class="btn" type="button" (click)="openAdd()">Add folder</button>
        }
      </div>
      @if (overview()?.homeBaseNote; as note) { <p>{{ note }}</p> }
      @if (homeBases().length > 0) {
        <p>{{ homeBases()[0] }} reads email for this computer. To add a folder, use the Automations page in Harness there, so that each folder is read only once.</p>
      } @else if (overview()?.connections?.length === 0) {
        <p>Connect a mailbox first. Then you can add its folders here.</p>
        <button class="btn" type="button" (click)="openConnectors()">Open connector settings</button>
      }
      @if (adding() && canAdd()) {
        <form class="form" aria-label="Add a folder" (ngSubmit)="add()" (keydown.escape)="closeAdd()">
          <label>
            <span>Mailbox</span>
            <select #mailbox name="mailConnection" [ngModel]="connectorId()" (ngModelChange)="chosen.set($event)">
              @for (connection of overview()?.connections; track connection.connectorId) {
                <option [value]="connection.connectorId">{{ connection.name }}</option>
              }
            </select>
          </label>
          <label>
            <span>Folder</span>
            <input name="mailFolder" maxlength="200" autocomplete="off" [ngModel]="folderName()" (ngModelChange)="folderName.set($event)" />
          </label>
          <p class="wide">The folder starts turned off. Nothing is read until you turn it on or try it out.</p>
          <div class="actions wide">
            <button class="btn btn--primary" type="submit" [attr.aria-disabled]="store.isBusy(addKey) || null">{{ store.isBusy(addKey) ? 'Adding…' : 'Add folder' }}</button>
            <button class="btn" type="button" (click)="closeAdd()">Cancel</button>
          </div>
          @if (store.failure(addKey); as problem) { <p class="wide error" role="alert">{{ problem }}</p> }
        </form>
      }
      <ul>
        @for (folder of overview()?.folders; track folder.scopeRef) {
          <li class="row">
            <strong>{{ folder.label }}</strong>
            @if (folder.readBy) { <p>Read by {{ folder.readBy }}. Change it in Harness there.</p> }
            <p>{{ checked(folder) }}</p>
            @if (folder.mode === 'trial') { <p>On trial: {{ trialCount(folder) }} would have matched so far. Nothing was started or handed over.</p> }
            @if (lastMatch(folder); as line) { <p>{{ line }}</p> }
            @if (waiting(folder); as line) { <p>{{ line }}</p> }
            @if (!folder.readBy) {
              <div class="actions">
                <span class="modes" role="group" [attr.aria-label]="'Use ' + folder.label">
                  @for (option of modes; track option.mode) {
                    <button class="btn" type="button" [attr.aria-pressed]="folder.mode === option.mode" [attr.aria-disabled]="store.isBusy(folder.scopeRef) || null" (click)="setMode(folder, option.mode)">{{ option.label }}</button>
                  }
                </span>
                @if (folder.mode !== 'off') {
                  <button class="btn" type="button" [attr.aria-disabled]="store.isBusy(folder.scopeRef) || null" [attr.aria-label]="(folder.paused ? 'Resume ' : 'Pause ') + folder.label" (click)="pause(folder)">{{ folder.paused ? 'Resume' : 'Pause' }}</button>
                }
                <button class="btn" type="button" [attr.aria-label]="'Remove ' + folder.label" [appTooltipDisabledReason]="folder.mode === 'off' ? null : 'Turn this folder off first'" (click)="remove(folder)">Remove</button>
                @if (store.isBusy(folder.scopeRef)) { <span role="status">Saving…</span> }
              </div>
            }
            @if (store.failure(folder.scopeRef); as problem) { <p class="error" role="alert">{{ problem }}</p> }
          </li>
        }
      </ul>
      @if (store.localFolders().length > 0) { <p>Trial counts the emails that would match, and changes nothing. On hands them to your jobs and sessions.</p> }
    </section>
  `,
})
export class MailFoldersComponent {
  protected readonly store = inject(MailWatchStore);
  private readonly confirm = inject(ConfirmService);
  private readonly router = inject(Router);
  private readonly injector = inject(Injector);
  private readonly heading = viewChild.required<ElementRef<HTMLElement>>('heading');
  private readonly opener = viewChild<ElementRef<HTMLElement>>('opener');
  private readonly mailbox = viewChild<ElementRef<HTMLElement>>('mailbox');

  protected readonly addKey = ADD;
  protected readonly modes = MODES;
  protected readonly checked = folderChecked;
  protected readonly lastMatch = folderLastMatch;
  protected readonly waiting = waitingLine;
  protected readonly overview = this.store.overview;
  protected readonly homeBases = computed(() => this.overview()?.homeBases ?? []);
  protected readonly canAdd = computed(() => this.homeBases().length === 0 && (this.overview()?.connections.length ?? 0) > 0);
  protected readonly adding = signal(false);
  protected readonly folderName = signal('Inbox');
  protected readonly chosen = signal<string | null>(null);
  protected readonly connectorId = computed(() => {
    const connections = this.overview()?.connections ?? [];
    return (connections.find((entry) => entry.connectorId === this.chosen()) ?? connections[0])?.connectorId ?? '';
  });

  protected trialCount(folder: MailFolderView): string { return count(folder.observedMatches, 'email'); }

  protected openAdd(): void {
    this.folderName.set('Inbox');
    this.store.clearFailure(ADD);
    this.adding.set(true);
    afterNextRender(() => this.mailbox()?.nativeElement.focus(), { injector: this.injector });
  }

  protected closeAdd(): void {
    this.adding.set(false);
    afterNextRender(() => (this.opener() ?? this.heading()).nativeElement.focus(), { injector: this.injector });
  }

  protected async add(): Promise<void> {
    if (await this.store.act(ADD, { action: 'add-folder', connectorId: this.connectorId(), folder: this.folderName().trim() || 'Inbox' })) this.closeAdd();
  }

  protected async setMode(folder: MailFolderView, mode: MailSourceMode): Promise<void> {
    if (folder.mode === mode || this.store.isBusy(folder.scopeRef) || !(await this.agreed(folder, mode))) return;
    await this.store.act(folder.scopeRef, { action: 'set-folder-mode', scopeRef: folder.scopeRef, mode });
  }

  protected pause(folder: MailFolderView): void {
    void this.store.act(folder.scopeRef, { action: 'pause-folder', scopeRef: folder.scopeRef, paused: !folder.paused });
  }

  protected async remove(folder: MailFolderView): Promise<void> {
    const rules = this.store.rulesOn(folder);
    const started = this.startedJobs(folder);
    const undecided = this.overview()?.reviews.filter((review) => review.scopeRef === folder.scopeRef).length ?? 0;
    const ends = [
      ...(rules.length > 0 ? [`This also deletes ${count(rules.length, 'email rule')} for it.`] : []),
      ...(started.length > 0 ? [`${names(started)} will be left switched off, with the schedule from before.`] : []),
      ...(folder.waiting > 0 ? [`${count(folder.waiting, 'email')} waiting to be handed over will be dropped too.`] : []),
      ...(undecided > 0 ? [`${count(undecided, 'email')} waiting for you to decide will be dropped from the list.`] : []),
    ];
    const agreed = await this.confirm.confirm({
      title: `Remove ${folder.label}?`, message: [...ends, 'Harness will no longer list this folder. The emails in it aren\'t touched.'].join(' '), confirmLabel: 'Remove folder', danger: true,
    });
    if (agreed && await this.store.act(folder.scopeRef, { action: 'remove-folder', scopeRef: folder.scopeRef })) this.heading().nativeElement.focus();
  }

  protected openConnectors(): void { void this.router.navigateByUrl('/settings#mcp'); }

  /** Asks first when the change alters how a job starts or ends something that is waiting. */
  private async agreed(folder: MailFolderView, mode: MailSourceMode): Promise<boolean> {
    if (mode === 'live') {
      const starting = this.store.rulesOn(folder).filter((rule) => rule.route === 'project' && this.store.jobStartedBy(rule.watchId) === null);
      if (starting.length === 0) return true;
      const paused = starting.filter((rule) => rule.paused).map((rule) => rule.jobName ?? 'A deleted job');
      const held = folder.paused ? 'Nothing starts until you resume the folder. '
        : paused.length > 0 ? `${names(paused)} won't start until you resume ${paused.length === 1 ? 'its email rule' : 'their email rules'}. ` : '';
      const off = starting.filter((rule) => this.store.jobs().some((job) => job.id === rule.jobId && !jobIsOn(job))).map((rule) => rule.jobName ?? 'A deleted job');
      return this.confirm.confirm({
        title: `Turn on ${folder.label}?`,
        message: `${names(starting.map((rule) => rule.jobName ?? 'A deleted job'))} will then ${off.length > 0 ? 'be set to ' : ''}start when a matching email arrives, and no longer on ${starting.length === 1 ? 'its' : 'their'} schedule. ${held}${off.length > 0 ? `${switchedOffJobs(off)} ` : ''}${EMAIL_JOB_ONLY_READS}`,
        confirmLabel: 'Turn on',
      });
    }
    if (folder.mode !== 'live') return true;
    const started = this.startedJobs(folder);
    const waits = this.overview()?.waits.filter((wait) => wait.mailbox === folder.label).length ?? 0;
    const collects = this.store.rulesOn(folder).length > 0;
    if (!collects && waits === 0) return true;
    return this.confirm.confirm({
      title: mode === 'off' ? `Turn off ${folder.label}?` : `Put ${folder.label} on trial?`,
      message: [
        ...(started.length > 0 ? [`${names(started)} won't start until you turn it on again.`] : []),
        ...(waits > 0 ? [`${count(waits, 'wait')} for an email in it will end, and the ${waits === 1 ? 'session' : 'sessions'} will be told.`] : []),
        ...(collects ? [mode === 'off' ? 'Harness never goes back for emails that arrive while it is off. To keep them for later, pause the folder instead.'
          : 'On trial, emails are only counted, and they aren\'t handed over later.'] : []),
      ].join(' '),
      confirmLabel: mode === 'off' ? 'Turn off' : 'Put on trial',
      danger: true,
    });
  }

  private startedJobs(folder: MailFolderView): string[] {
    return this.store.rulesOn(folder).map((rule) => this.store.jobStartedBy(rule.watchId)).filter((name) => name !== null);
  }
}
