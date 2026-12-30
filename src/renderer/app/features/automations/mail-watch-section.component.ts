import { ChangeDetectionStrategy, Component, ElementRef, computed, effect, inject, linkedSignal, viewChild } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import type { MailFault } from '../../../../shared/types/mail-watch.types';
import { MailDecisionsComponent } from './mail-decisions.component';
import { MailFoldersComponent } from './mail-folders.component';
import { MailPreviewComponent } from './mail-preview.component';
import { MailRulesComponent } from './mail-rules.component';
import { MailWaitsComponent } from './mail-waits.component';
import { MailWatchStore } from './mail-watch.store';
import { count, mailDuration } from './mail-watch-wording';

/** Everything about jobs and sessions that act on email, beside the jobs on the Automations page. */
@Component({
  selector: 'app-mail-watch-section',
  standalone: true,
  imports: [MailDecisionsComponent, MailFoldersComponent, MailPreviewComponent, MailRulesComponent, MailWaitsComponent],
  providers: [MailWatchStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './mail-watch-section.component.css',
  template: `
    <section class="email" aria-labelledby="mail-watch-title">
      <h2 id="mail-watch-title" tabindex="-1" #title>Email</h2>
      @if (store.loadError(); as problem) {
        <p class="error" role="alert">{{ problem }}</p>
        <button class="btn" type="button" (click)="store.reload()">Try again</button>
      }
      @if (store.overview(); as overview) {
        @if (overview.faults.length > 0) {
          <ul class="faults" aria-label="Problems with email">
            @for (fault of overview.faults; track fault.id) {
              <li>
                <p>{{ fault.message }}</p>
                @if (fault.kind === 'may-have-missed') {
                  <button class="btn" type="button" [attr.aria-disabled]="store.isBusy(fault.id) || null" (click)="lookedThrough(fault)">{{ store.isBusy(fault.id) ? 'Saving…' : "I've looked through it" }}</button>
                  @if (store.failure(fault.id); as problem) { <p class="error" role="alert">{{ problem }}</p> }
                }
              </li>
            }
          </ul>
        }
        @if (overview.folders.length === 0) { <p>Harness can start a job, or save emails for a job's next review, when an email you describe arrives. It reads only the folders you add.</p> }
        <!-- Kept once shown, so that settling the last one leaves somewhere for the keyboard to be. -->
        @if (hadDecisions()) { <app-mail-decisions /> }
        <app-mail-folders />
        @if (overview.folders.length > 0) {
          @if (store.localFolders().length > 0 || overview.rules.length > 0) { <app-mail-rules /> }
          @if (store.localFolders().length > 0) { <app-mail-preview /> }
          <app-mail-waits />
          <details>
            <summary>Details</summary>
            @for (line of totals(); track line) { <p>{{ line }}</p> }
          </details>
        }
      } @else if (!store.loadError()) { <p role="status">Loading…</p> }
    </section>
  `,
})
export class MailWatchSectionComponent {
  protected readonly store = inject(MailWatchStore);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly title = viewChild.required<ElementRef<HTMLElement>>('title');
  private readonly fragment = toSignal(this.route.fragment);

  protected readonly hadDecisions = linkedSignal<boolean, boolean>({
    source: () => (this.store.overview()?.reviews.length ?? 0) > 0,
    computation: (some, before) => some || before?.value === true,
  });

  protected readonly totals = computed(() => {
    const overview = this.store.overview();
    if (!overview) return [];
    const { totals, folders } = overview;
    const { typicalHandOverMs: typical, slowestHandOverMs: slowest } = totals;
    return [
      `Handed over in the last 30 days: ${count(totals.handedOver, 'email')}.`,
      ...(typical === null || slowest === null ? [] : [`Usual time to hand one over: ${mailDuration(typical)}. Slowest: ${mailDuration(slowest)}.`]),
      `Repeated emails not acted on twice: ${totals.duplicatesPrevented}.`,
      `Reviews skipped because nothing new had arrived: ${totals.emptyReviewsSkipped}.`,
      ...folders.filter((folder) => folder.lastRecoveryMs !== null).map((folder) => `Last interruption in ${folder.label} cleared after ${mailDuration(folder.lastRecoveryMs!)}.`),
    ];
  });

  constructor() {
    // The "Needs you" list and the job form open this section by address. The address is then tidied, so that opening it again works.
    effect(() => {
      if (this.fragment() !== 'email' || (!this.store.overview() && !this.store.loadError())) return;
      const title = this.title().nativeElement;
      title.scrollIntoView({ block: 'start' });
      title.focus({ preventScroll: true });
      void this.router.navigate([], { relativeTo: this.route, queryParamsHandling: 'preserve', replaceUrl: true });
    });
  }

  /** The message goes with its button, so the keyboard moves to the section's title. */
  protected async lookedThrough(fault: MailFault): Promise<void> {
    if (await this.store.act(fault.id, { action: 'folder-looked-through', scopeRef: fault.scopeRef! })) this.title().nativeElement.focus();
  }
}
