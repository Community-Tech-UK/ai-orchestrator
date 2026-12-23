import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

@Component({
  selector: 'app-mobile-list-feedback',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (error(); as message) {
      <div class="feedback" role="alert">
        {{ message }}
        <button class="mobile-primary-button" type="button" (click)="retry.emit()">Retry</button>
      </div>
    } @else if (status() === 'loading') {
      <p class="feedback" role="status">{{ loading() }}</p>
    } @else if (status() === 'idle') {
      <p class="feedback" role="status">Offline. Reconnect to refresh.</p>
    } @else if (empty()) {
      <p class="feedback" role="status">{{ empty() }}</p>
    }
  `,
  styles: [`
    .feedback { display: grid; gap: var(--space-2); margin: var(--space-3) var(--mobile-gutter); color: var(--text-secondary); overflow-wrap: anywhere; }
  `],
})
export class MobileListFeedbackComponent {
  readonly status = input.required<string>();
  readonly loading = input.required<string>();
  readonly empty = input<string | null>(null);
  readonly error = input<string | null>(null);
  readonly retry = output<void>();
}
