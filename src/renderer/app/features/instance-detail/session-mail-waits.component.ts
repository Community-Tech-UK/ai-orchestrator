import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import type { MailWaitView } from '../../../../shared/types/mail-watch.types';
import { ComposerFocusService } from '../../core/services/composer-focus.service';
import { MailWatchIpcService, mailProblem } from '../../core/services/ipc/mail-watch-ipc.service';
import { waitLine } from '../automations/mail-watch-wording';

/** One quiet line above the composer for each email this session is waiting for. Nothing at all when there are none. */
@Component({
  selector: 'app-session-mail-waits',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @for (wait of visible(); track wait.watchId) {
      <div class="wait">
        <span>{{ line(wait) }}</span>
        <button type="button" [attr.aria-label]="'Cancel wait for an email in ' + wait.mailbox" [attr.aria-disabled]="cancelling().has(wait.watchId) || null" (click)="cancel(wait)">{{ cancelling().has(wait.watchId) ? 'Ending…' : 'Cancel wait' }}</button>
        @if (wait.watchId === waits()[0]?.watchId && waits().length > 1) {
          <button type="button" [attr.aria-expanded]="expanded()" (click)="expanded.set(!expanded())">{{ expanded() ? 'Show fewer' : waits().length - 1 + ' more' }}</button>
        }
      </div>
    }
    @if (problem(); as text) { <p role="alert">{{ text }}</p> }
  `,
  styles: `
    .wait { display: flex; flex-wrap: wrap; align-items: center; gap: var(--spacing-sm); padding: 2px var(--spacing-md); font-size: 12px; color: var(--text-muted); }
    span { min-width: 0; overflow-wrap: anywhere; }
    button { padding: 1px 4px; border: none; border-radius: var(--radius-sm); background: transparent; color: var(--text-secondary); font: inherit; text-decoration: underline; cursor: pointer; }
    button:focus-visible { outline: 2px solid var(--border-focus, var(--primary-color)); outline-offset: 1px; }
    p { margin: 0; padding: 2px var(--spacing-md); font-size: 12px; color: var(--error-color); }
  `,
})
export class SessionMailWaitsComponent {
  readonly instanceId = input.required<string>();

  private readonly ipc = inject(MailWatchIpcService);
  private readonly composer = inject(ComposerFocusService);
  private readonly current = signal<readonly MailWaitView[]>([]);
  private readonly cancellingState = signal<ReadonlySet<string>>(new Set());
  private readonly problemState = signal<string | null>(null);
  private reread: () => Promise<void> = async () => undefined;

  protected readonly waits = this.current.asReadonly();
  protected readonly cancelling = this.cancellingState.asReadonly();
  protected readonly problem = this.problemState.asReadonly();
  protected readonly expanded = signal(false);
  protected readonly visible = computed(() => (this.expanded() ? this.current() : this.current().slice(0, 1)));
  protected readonly line = waitLine;

  constructor() {
    effect((onCleanup) => {
      const instanceId = this.instanceId();
      this.current.set([]);
      this.problemState.set(null);
      this.expanded.set(false);
      const refresh = untracked(() => this.ipc.keepFresh(() => this.ipc.sessionWaits(instanceId), (response) => {
        // Without an answer there is nothing true to show, and a session must never be held up by this line.
        this.current.set(response.success ? response.data ?? [] : []);
      }));
      this.reread = refresh.now;
      onCleanup(() => refresh.stop());
    });
  }

  protected async cancel({ watchId }: MailWaitView): Promise<void> {
    if (this.cancelling().has(watchId)) return;
    const instanceId = this.instanceId();
    this.problemState.set(null);
    this.cancellingState.update((ids) => new Set(ids).add(watchId));
    const response = await this.ipc.act({ action: 'cancel', watchId });
    if (response.success) await this.reread();
    this.cancellingState.update((ids) => new Set([...ids].filter((id) => id !== watchId)));
    if (instanceId !== this.instanceId()) return;
    if (response.success) this.composer.request(instanceId);
    else this.problemState.set(mailProblem(response, 'The wait couldn\'t be cancelled. Try again.'));
  }
}
