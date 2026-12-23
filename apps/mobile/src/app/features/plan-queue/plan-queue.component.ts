import { itemLabel } from './queue-labels';
import { MobileListFeedbackComponent } from '../../shared/mobile-list-feedback.component';
import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { MobileHeaderComponent } from '../../shared/mobile-header.component';
import { MobileIconComponent } from '../../shared/mobile-icon.component';
import { waitsForDirectChangeChoice, type MobilePlanQueueRunDto } from '../../core/models';
import { PlanQueueStore } from './plan-queue.store';

@Component({
  standalone: true,
  selector: 'app-plan-queue',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MobileListFeedbackComponent, MobileHeaderComponent, MobileIconComponent],
  template: `
    <section class="screen">
      <app-mobile-header [subtitle]="queue.hostName()" title="Plan queue">
        <button mobileHeaderLeading class="mobile-icon-button" type="button" (click)="back()" aria-label="Back to projects">
          <app-mobile-icon name="chevron-left" />
        </button>
      </app-mobile-header>
      <app-mobile-list-feedback [status]="queue.status()" [error]="queue.error()" loading="Loading plan queue…"
        [empty]="queue.runs().length ? null : 'No plan queue runs.'" (retry)="queue.refresh()" />
      @for (run of queue.runs(); track run.id) {
        <article>
          <header>
            <h2>{{ runTitle(run) }} · {{ run.status }}</h2>
            <details><summary>Folder</summary>{{ run.workspaceCwd }}</details>
            @if (run.status === 'running' || run.status === 'paused') {
              <div class="actions">
                @if (run.status === 'running') {
                  <button type="button" [disabled]="queue.controlsDisabled()" (click)="queue.control(run.id, 'pause')">Pause</button>
                } @else {
                  <button type="button" [disabled]="queue.controlsDisabled()" (click)="queue.control(run.id, 'resume')">Resume</button>
                }
                <button type="button" [disabled]="queue.controlsDisabled()" (click)="confirming.set(run.id)">Cancel</button>
              </div>
            }
          </header>
          @if (confirming() === run.id && (run.status === 'running' || run.status === 'paused')) {
            <div role="group" aria-label="Confirm cancelling plan queue">
              <p>Cancel the whole run? Items not started are skipped for good.</p>
              <div class="actions">
                <button type="button" [disabled]="queue.controlsDisabled()" (click)="confirmCancel(run.id)">Cancel the run</button>
                <button type="button" (click)="confirming.set(null)">Keep going</button>
              </div>
            </div>
          }
          <ul>
            @for (item of run.items; track item.id) {
              <li>
                <button type="button" (click)="open(item.id)">
                  <span>{{ item.title }}</span>
                  <span>{{ itemLabel(item.state) }}@if (item.state === 'needs-answer' && item.question?.jamesOnly) { on the computer } @else if (waitsForDirectChangeChoice(item)) { · needs your choice }</span>
                </button>
              </li>
            }
          </ul>
        </article>
      }
    </section>
  `,
  styles: [`
    :host { position: fixed; inset: 0; display: flex; background: var(--bg); color: var(--text);
      padding: env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left); }
    .screen { overflow-wrap: anywhere; flex: 1; min-height: 0; overflow: auto; }
    article { margin: var(--space-3) var(--mobile-gutter); }
    ul { list-style: none; margin: 0; padding: 0; }
    summary, button { min-height: var(--control-size); }
    li button { width: 100%; text-align: start; display: grid; background: var(--surface); color: inherit; border: 0; border-radius: var(--radius-md); margin-block: var(--space-2); padding: var(--space-3); }
    .actions { display: flex; flex-wrap: wrap; gap: var(--space-2); }
    h2, p { margin-inline: var(--mobile-gutter); }
  `],
})
export class PlanQueueComponent {
  protected readonly itemLabel = itemLabel;
  protected readonly confirming = signal<string | null>(null);
  protected readonly queue = inject(PlanQueueStore);
  protected readonly waitsForDirectChangeChoice = waitsForDirectChangeChoice;
  private readonly router = inject(Router);
  protected runTitle(run: MobilePlanQueueRunDto): string {
    const kind = run.kind === 'livetests' ? 'Live checks' : run.kind === 'tickets' ? 'Tickets' : 'Plans';
    const folder = run.workspaceCwd?.split(/[\\/]/).filter(Boolean).at(-1);
    return folder ? kind + ' in ' + folder : kind;
  }

  protected confirmCancel(runId: string): void {
    if (this.confirming() !== runId || this.queue.controlsDisabled()) return;
    this.confirming.set(null);
    void this.queue.control(runId, 'cancel');
  }
  protected back(): void { void this.router.navigate(['/projects']); }
  protected open(id: string): void { void this.router.navigate(['/plan-queue', id]); }
}
