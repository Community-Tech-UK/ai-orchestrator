import { ChangeDetectionStrategy, Component, effect, inject, input, signal } from '@angular/core';
import { Router } from '@angular/router';
import { loopQuestionKindLabel, loopQuestionStatusLabel, loopStatusLabel } from '../../core/status';
import { MobileHeaderComponent } from '../../shared/mobile-header.component';
import { MobileIconComponent } from '../../shared/mobile-icon.component';
import { LoopStore } from './loop.store';

@Component({
  standalone: true,
  selector: 'app-loop-detail',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MobileHeaderComponent, MobileIconComponent],
  template: `
    <section class="screen">
      <app-mobile-header [title]="title()" [subtitle]="runStatusLabel()">
        <button mobileHeaderLeading class="mobile-icon-button" type="button" (click)="back()" aria-label="Back to loops">
          <app-mobile-icon name="chevron-left" />
        </button>
      </app-mobile-header>
      @if (loops.detail(); as detail) {
        <p class="summary">{{ detail.run.iteration }}@if (detail.run.maxIterations) { of {{ detail.run.maxIterations }} }
          · {{ detail.run.currentStage === 'PLAN' ? 'Planning' : detail.run.currentStage === 'REVIEW' ? 'Reviewing' : 'Implementing' }}</p>
        @if (detail.run.workspaceCwd) { <p>{{ detail.run.workspaceCwd }}</p> }
        @if (!loops.online()) { <p role="status">Reconnect to control this loop.</p> }
        @let running = detail.run.status === 'running';
        @let resumable = detail.run.status === 'paused' || (detail.run.status === 'provider-limit' && detail.run.endedAt === null);
        @if (running || resumable) {
          <div class="actions">
            @if (running) {
              <button type="button" [disabled]="busy()" (click)="control('pause')">Pause</button>
            } @else {
              <button type="button" [disabled]="busy()" (click)="control('resume')">Resume</button>
            }
            <button type="button" class="danger" [disabled]="busy()" (click)="confirming.set(id())">Stop</button>
          </div>
        }
        @if ((running || resumable) && confirming() === id()) {
          <div class="confirmation" role="group" aria-label="Confirm stopping loop">
            <p>Stop this loop? Its work so far is kept.</p>
            <div class="actions">
              <button type="button" [disabled]="busy()" (click)="confirmStop()">Stop it</button>
              <button type="button" (click)="confirming.set(null)">Keep going</button>
            </div>
          </div>
        }
        @if (loops.error(); as message) { <p role="alert">{{ message }}</p> }
        @if (detail.run.lastIteration; as last) { <p>{{ last.summary }}</p> }
        <ul>
          @for (item of detail.outstanding; track item.id) {
            <li>{{ questionKindLabel(item.kind) }} · {{ questionStatusLabel(item.status) }} · {{ item.text }}</li>
          }
        </ul>
      } @else if (loops.error(); as message) {
        <p role="alert">{{ message }}</p>
        <button type="button" (click)="loops.open(id())">Retry</button>
      } @else {
        <p role="status">Loading loop…</p>
      }
    </section>
  `,
  styles: [`
    :host { position: fixed; inset: 0; display: flex; background: var(--bg); color: var(--text);
      padding: env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left); }
    .screen { overflow-wrap: anywhere; display: flex; flex-direction: column; gap: var(--space-3); padding-inline: var(--mobile-gutter); flex: 1; min-height: 0; overflow: auto; }
    .actions { display: flex; flex-wrap: wrap; gap: var(--space-2); }
    button { min-height: var(--control-size); border: 0; border-radius: var(--radius-md); background: var(--surface); color: inherit; padding-inline: var(--space-3); }
    .danger { color: var(--accent-error); }
    ul { padding-left: 1.1rem; }
  `],
})
export class LoopDetailComponent {
  readonly id = input.required<string>();
  protected readonly confirming = signal<string | null>(null);
  protected readonly loops = inject(LoopStore);
  protected readonly questionKindLabel = loopQuestionKindLabel;
  protected readonly questionStatusLabel = loopQuestionStatusLabel;
  private readonly router = inject(Router);

  constructor() {
    effect(() => { void this.loops.open(this.id()); });
  }

  protected title(): string {
    const run = this.loops.detail()?.run;
    return run ? this.loops.title(run) : 'Loop';
  }

  protected runStatusLabel(): string {
    const detail = this.loops.detail();
    return detail ? loopStatusLabel(detail.run.status) : '';
  }

  protected busy(): boolean { return !this.loops.online() || this.loops.pendingId() !== null; }
  protected back(): void { void this.router.navigate(['/loops']); }
  protected confirmStop(): void {
    if (this.confirming() !== this.id() || this.busy()) return;
    this.confirming.set(null);
    void this.loops.control(this.id(), 'stop');
  }
  protected control(action: 'pause' | 'resume' | 'stop'): void { void this.loops.control(this.id(), action); }
}
