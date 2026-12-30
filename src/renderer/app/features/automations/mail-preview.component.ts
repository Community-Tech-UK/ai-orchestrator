import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MailPreviewMessageSchema } from '@contracts/schemas/mail-watch';
import type { MailPreviewResult } from '../../../../shared/types/mail-watch.types';
import { MailWatchIpcService, mailProblem } from '../../core/services/ipc/mail-watch-ipc.service';
import { MailWatchStore } from './mail-watch.store';

/** Tries an invented email against a folder's rules. */
@Component({
  selector: 'app-mail-preview',
  standalone: true,
  imports: [FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './mail-watch-section.component.css',
  template: `
    <details class="part">
      <summary>Try an invented email</summary>
      <form class="form" aria-label="Try an invented email" (ngSubmit)="run()">
        <p class="wide">See what a folder's rules would do with an email you make up. Nothing is saved, sent or started.</p>
        <label>
          <span>Folder</span>
          <select name="tryFolder" [ngModel]="scopeRef()" (ngModelChange)="change({ scopeRef: $event })">
            @for (folder of store.localFolders(); track folder.scopeRef) { <option [value]="folder.scopeRef">{{ folder.label }}</option> }
          </select>
        </label>
        <label><span>From</span><input name="tryFrom" placeholder="builds@example.test" autocomplete="off" spellcheck="false" [ngModel]="message().from" (ngModelChange)="change({ from: $event })" /></label>
        <label><span>To (optional)</span><input name="tryTo" autocomplete="off" spellcheck="false" [ngModel]="message().to" (ngModelChange)="change({ to: $event })" /></label>
        <label><span>Subject</span><input name="trySubject" maxlength="500" autocomplete="off" [ngModel]="message().subject" (ngModelChange)="change({ subject: $event })" /></label>
        <div class="wide">
          <button class="btn" type="submit" [attr.aria-disabled]="running() || null">{{ running() ? 'Trying…' : 'Try it' }}</button>
          @if (problem(); as text) { <p class="error" role="alert">{{ text }}</p> }
          <div role="status">
            @if (result(); as answer) {
              <p>{{ answer.summary }}</p>
              @for (match of answer.matched; track match.watchId) {
                <p>{{ match.label }} {{ match.because.length > 0 ? 'matched on ' + match.because.join(' and ') : 'takes every email in this folder' }}.</p>
              }
              @if (answer.matched.length > 0 && !isLive()) { <p>This folder isn't on, so a real email like this would start and hand over nothing.</p> }
            }
          </div>
        </div>
      </form>
    </details>
  `,
})
export class MailPreviewComponent {
  protected readonly store = inject(MailWatchStore);
  private readonly ipc = inject(MailWatchIpcService);

  private readonly typed = signal({ scopeRef: '', from: '', to: '', subject: '' });
  protected readonly message = this.typed.asReadonly();
  private readonly folder = computed(() => {
    const folders = this.store.localFolders();
    return folders.find((folder) => folder.scopeRef === this.typed().scopeRef) ?? folders[0];
  });
  protected readonly scopeRef = computed(() => this.folder()?.scopeRef ?? '');
  protected readonly isLive = computed(() => this.folder()?.mode === 'live');
  private readonly runningState = signal(false);
  protected readonly running = this.runningState.asReadonly();
  private readonly problemState = signal<string | null>(null);
  protected readonly problem = this.problemState.asReadonly();
  private readonly resultState = signal<MailPreviewResult | null>(null);
  protected readonly result = this.resultState.asReadonly();
  /** Raised whenever the message changes, so an answer about an earlier one is dropped. */
  private version = 0;

  protected change(change: Partial<{ scopeRef: string; from: string; to: string; subject: string }>): void {
    this.typed.update((message) => ({ ...message, ...change }));
    this.version++;
    this.runningState.set(false);
    this.resultState.set(null);
    this.problemState.set(null);
  }

  protected async run(): Promise<void> {
    if (this.running()) return;
    const { from, to, subject } = this.typed();
    const message = MailPreviewMessageSchema.safeParse({ scopeRef: this.scopeRef(), from, subject, ...(to.trim() ? { to } : {}) });
    this.resultState.set(null);
    if (!message.success) {
      this.problemState.set('Enter full email addresses, such as builds@example.test.');
      return;
    }
    this.problemState.set(null);
    this.runningState.set(true);
    const asked = this.version;
    const response = await this.ipc.preview(message.data);
    if (asked !== this.version) return;
    this.runningState.set(false);
    if (response.success && response.data) this.resultState.set(response.data);
    else this.problemState.set(mailProblem(response, 'Harness couldn\'t try this email. Try again.'));
  }
}
