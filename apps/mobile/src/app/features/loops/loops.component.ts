import { MobileListFeedbackComponent } from '../../shared/mobile-list-feedback.component';
import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { Router } from '@angular/router';
import { loopStatusLabel } from '../../core/status';
import { MobileHeaderComponent } from '../../shared/mobile-header.component';
import { MobileIconComponent } from '../../shared/mobile-icon.component';
import { LoopStore } from './loop.store';

@Component({
  standalone: true,
  selector: 'app-loops',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MobileListFeedbackComponent, DatePipe, MobileHeaderComponent, MobileIconComponent],
  template: `
    <section class="screen">
      <app-mobile-header [subtitle]="loops.hostName()" title="Loops">
        <button mobileHeaderLeading class="mobile-icon-button" type="button" (click)="back()" aria-label="Back to projects">
          <app-mobile-icon name="chevron-left" />
        </button>
      </app-mobile-header>
      <app-mobile-list-feedback [status]="loops.status()" [error]="loops.listError()" loading="Loading loops…"
        [empty]="loops.runs().length ? null : 'No loops on this computer.'" (retry)="loops.refresh()" />
      <ul>
        @for (run of loops.runs(); track run.id) {
          <li>
            <button type="button" (click)="open(run.id)">
              <strong>{{ loops.title(run) }}</strong>
              <span>{{ loopStatusLabel(run.status) }} · {{ run.iteration }}@if (run.maxIterations) { of {{ run.maxIterations }} }</span>
              <span>{{ run.startedAt | date:'short' }}</span>
              @if (run.lastIteration) { <span>{{ run.lastIteration.summary }}</span> }
            </button>
          </li>
        }
      </ul>
    </section>
  `,
  styles: [`
    :host { position: fixed; inset: 0; display: flex; background: var(--bg); color: var(--text);
      padding: env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left); }
    .screen { overflow-wrap: anywhere; display: flex; flex-direction: column; flex: 1; min-height: 0; }
    ul { list-style: none; margin: 0; padding: 0 var(--mobile-gutter); overflow: auto; }
    button { width: 100%; text-align: start; min-height: var(--control-size); background: var(--surface); color: inherit; border: 0; border-radius: var(--radius-md); margin-block: var(--space-2); padding: var(--space-3); display: grid; gap: var(--space-1); }
  `],
})
export class LoopsComponent {
  protected readonly loops = inject(LoopStore);
  protected readonly loopStatusLabel = loopStatusLabel;
  private readonly router = inject(Router);
  protected back(): void { void this.router.navigate(['/projects']); }
  protected open(id: string): void { void this.router.navigate(['/loops', id]); }
}
