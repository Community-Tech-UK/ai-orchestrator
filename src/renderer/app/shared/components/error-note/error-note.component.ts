import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { presentError, type PresentedError } from '../../../../../shared/present-error';

@Component({
  selector: 'app-error-note',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (note(); as errorNote) {
      <div class="error-note" role="alert">
        <strong>{{ errorNote.headline }}</strong>
        @if (errorNote.whatToDo) { <p>{{ errorNote.whatToDo }}</p> }
        @if (errorNote.rawDetail) {
          <details><summary>Details</summary><pre>{{ errorNote.rawDetail }}</pre></details>
        }
      </div>
    }
  `,
  styles: `
    .error-note {
      padding: var(--spacing-md);
      margin: var(--spacing-sm) 0;
      border: thin solid var(--border-color);
      border-radius: var(--radius-md);
      color: var(--text-secondary);
      overflow-wrap: anywhere;
    }
    p { margin: var(--spacing-sm) 0; }
    pre { white-space: pre-wrap; max-height: calc(10 * var(--spacing-xl)); overflow: auto; }
  `,
})
export class ErrorNoteComponent {
  readonly error = input<unknown>();
  readonly action = input<string>();
  readonly retryAt = input<number>();
  readonly presented = input<PresentedError>();

  protected readonly note = computed(() => {
    const presented = this.presented();
    if (presented) return presented;
    const error = this.error();
    if (error == null) return null;
    return presentError(error, { action: this.action(), retryAt: this.retryAt(), readText: true });
  });
}
