/**
 * The box where a Copilot or Cursor key is pasted (Route A of the sign-in plan).
 *
 * A key never renews, so Harness keeps it in the password vault and gives it to a session on any computer. This is the
 * one place it is typed in. The key never lives in this component's state: it is read from the field at the moment of
 * saving, the field is emptied straight away (success or failure), and only the plain-words result is kept.
 */

import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, OnInit, computed, inject, input, signal } from '@angular/core';
import { ProviderKeyIpcService, type ProviderKeyStatusView } from '../../core/services/ipc/provider-key-ipc.service';
import { providerName } from '../../../../shared/display-names';
import { PROVIDER_KEY_GUIDES, type ProviderKeyTool } from '../../../../shared/types/provider-key.types';

interface KeyResult {
  ok: boolean;
  message: string;
}

@Component({
  standalone: true,
  selector: 'app-provider-key-box',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DatePipe],
  template: `
    <div class="provider-key-box">
      <label class="key-label" [attr.for]="inputId()">{{ toolName() }} key ({{ guide().keyName }})</label>

      <p class="key-state">
        @if (status(); as current) {
          @if (current.present && current.savedAt !== undefined) {
            Saved on {{ current.savedAt | date: 'd MMMM y' }}
          } @else if (current.present) {
            A key is saved
          } @else if (current.unreadable) {
            Harness could not read the password vault, so it cannot say whether a key is saved.
          } @else {
            No key saved yet
          }
        } @else if (statusFailed()) {
          Harness could not check whether a key is saved.
        } @else {
          Checking for a saved key…
        }
      </p>

      <form class="key-row" (submit)="$event.preventDefault(); save(keyField)">
        <input
          #keyField
          type="password"
          class="key-input"
          [attr.id]="inputId()"
          autocomplete="off"
          autocapitalize="off"
          spellcheck="false"
          placeholder="Paste the key here"
          [disabled]="busy()"
        />
        <button type="submit" class="btn" [disabled]="busy()">
          {{ busy() ? 'Saving…' : status()?.present ? 'Replace key' : 'Save key' }}
        </button>
      </form>

      <p class="key-result" [class.is-error]="result()?.ok === false" role="status" aria-live="polite">{{ result()?.message }}</p>

      @if (cannotCheck()) {
        <p class="key-hint">
          Harness cannot check a {{ toolName() }} key against an account. It saves what you paste, so make sure it
          comes from the account you want sessions to use.
        </p>
      }

      <details class="key-guide">
        <summary>How to create it</summary>
        <ol>
          @for (step of guide().steps; track step) {
            <li>{{ step }}</li>
          }
        </ol>
        <p class="key-hint">
          Create it at
          <a [attr.href]="guide().createAt" target="_blank" rel="noopener noreferrer">{{ guide().createAt }}</a>
        </p>
      </details>
    </div>
  `,
  styles: [`
    :host { display: block; min-width: 0; }
    .provider-key-box { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
    .key-label { font-weight: 600; font-size: 13px; }
    .key-state, .key-result, .key-hint { margin: 0; font-size: 12px; color: var(--text-secondary); overflow-wrap: anywhere; }
    .key-result.is-error { color: var(--text-primary); padding-left: 8px; border-left: 3px solid var(--error-color, #d33); }
    .key-row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
    .key-input { flex: 1 1 240px; min-width: 0; }
    .key-guide summary { cursor: pointer; font-size: 12px; }
    .key-guide ol { margin: 6px 0; padding-left: 20px; font-size: 12px; color: var(--text-secondary); }
    .key-guide a { overflow-wrap: anywhere; }
  `],
})
export class ProviderKeyBoxComponent implements OnInit {
  private readonly ipc = inject(ProviderKeyIpcService);

  readonly tool = input.required<ProviderKeyTool>();
  readonly accountId = input.required<string>();

  private readonly statusSignal = signal<ProviderKeyStatusView | null>(null);
  private readonly statusFailedSignal = signal(false);
  private readonly busySignal = signal(false);
  private readonly resultSignal = signal<KeyResult | null>(null);

  readonly status = this.statusSignal.asReadonly();
  readonly statusFailed = this.statusFailedSignal.asReadonly();
  readonly busy = this.busySignal.asReadonly();
  readonly result = this.resultSignal.asReadonly();

  protected readonly guide = computed(() => PROVIDER_KEY_GUIDES[this.tool()]);
  protected readonly toolName = computed(() => providerName(this.tool(), { long: true }));
  protected readonly inputId = computed(() => `provider-key-${this.tool()}-${this.accountId()}`);
  protected readonly cannotCheck = computed(() => this.tool() === 'cursor');

  ngOnInit(): void {
    void this.refresh();
  }

  async refresh(): Promise<void> {
    const found = await this.ipc.status(this.tool(), this.accountId());
    this.statusSignal.set(found);
    this.statusFailedSignal.set(found === null);
  }

  /**
   * Reads the key from the field, empties the field at once, then saves. The key exists only as a local value for
   * the length of this call; nothing in the component's state ever holds it.
   */
  async save(field: HTMLInputElement): Promise<void> {
    if (this.busySignal()) return;
    const pasted = field.value.trim();
    field.value = '';
    if (!pasted) {
      this.resultSignal.set({ ok: false, message: 'Paste the key first.' });
      return;
    }
    this.busySignal.set(true);
    this.resultSignal.set(null);
    try {
      const outcome = await this.ipc.save(this.tool(), this.accountId(), pasted);
      if (outcome.ok) {
        this.resultSignal.set({ ok: true, message: 'Key saved in the password vault.' });
        await this.refresh();
      } else {
        this.resultSignal.set({ ok: false, message: outcome.message });
      }
    } finally {
      this.busySignal.set(false);
    }
  }
}
