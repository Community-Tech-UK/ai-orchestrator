import { ChangeDetectionStrategy, Component, DestroyRef, HostListener, afterRenderEffect, computed, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { planQueueDocumentLabel, planQueueStepLabel, stripAbsolutePaths } from '../../../../shared/utils/plan-queue-item-display';
import { sinceLastLookedLoopText } from '../../../../shared/types/away-recap-summary';
import type { SinceLastLookedFinishedJob, SinceLastLookedSummary } from '../../../../shared/types/since-last-looked.types';
import { SessionNavigator } from '../../core/services/session-navigator.service';
import { SinceLastLookedStore } from '../../core/state/since-last-looked.store';
import { dayAndTime } from '../settings/spare-usage-status-line';
import { NeedsYouRequestRowComponent } from '../workboard/needs-you-request-row.component';
import { NeedsYouStore } from '../workboard/needs-you.store';

const SUMMARY_CHARS = 200;

function finishedRow({ at, item }: SinceLastLookedFinishedJob) {
  const summary = stripAbsolutePaths(item.workerReport?.summary ?? '');
  return {
    key: `${item.id}:${at}`,
    name: item.title ?? planQueueDocumentLabel(item.sourceRef),
    step: item.step ? planQueueStepLabel(item.step) : null,
    time: dayAndTime(at),
    summary: summary.length > SUMMARY_CHARS ? `${summary.slice(0, SUMMARY_CHARS)}…` : summary,
    document: item.sourceRef,
  };
}

/** What happened since James last looked. Leaving the page counts as having looked. */
@Component({
  selector: 'app-since-last-looked-page',
  standalone: true,
  imports: [RouterLink, NeedsYouRequestRowComponent],
  templateUrl: './since-last-looked-page.component.html',
  styleUrl: './since-last-looked-page.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SinceLastLookedPageComponent {
  protected readonly store = inject(SinceLastLookedStore);
  /** The desktop's own list, shown as it is. It is live, not part of what this visit read. */
  protected readonly needsYou = inject(NeedsYouStore);
  protected readonly navigator = inject(SessionNavigator);
  private readonly router = inject(Router);

  /** What this visit itself read. It stays out of the store's copy, which is what the notice row shows. */
  private readonly summary = signal<SinceLastLookedSummary | null>(null);
  private readonly readFailed = signal(false);
  protected readonly loadFailed = computed(() => this.readFailed() && !this.summary());

  protected readonly since = computed(() => {
    const summary = this.summary();
    return summary ? dayAndTime(summary.since) : null;
  });

  /** Null without a summary, so the page never says nothing finished when it does not know. */
  protected readonly finished = computed(() => {
    const finished = this.summary()?.finished;
    if (!finished) return null;
    return {
      total: finished.total,
      rows: finished.jobs.map(finishedRow),
      more: finished.total - finished.jobs.length,
    };
  });

  /** Added lines, then ended loop runs. A line may open a page, a loop run its session. */
  protected readonly otherThings = computed(() => {
    const summary = this.summary();
    if (!summary) return [];
    return [
      ...summary.lines.map((line) => ({
        key: `line:${line.key}`,
        text: line.text,
        link: line.route ? { tree: this.router.parseUrl(line.route), label: line.linkLabel } : null,
        sessionId: null,
      })),
      ...summary.loops.map((card) => ({
        key: `loop:${card.runId}`,
        text: sinceLastLookedLoopText(card),
        link: null,
        sessionId: card.chatId,
      })),
    ];
  });

  constructor() {
    void this.read();
    // What is on screen, which a read answering as the page is left never is.
    let shown: SinceLastLookedSummary | null = null;
    afterRenderEffect(() => { shown = this.summary(); });
    inject(DestroyRef).onDestroy(() => {
      // The row may have read while this page hid it. Leaving must not bring it up: it waits for its next read.
      this.store.clear();
      // Only what this visit showed counts as looked at.
      if (shown) void this.store.markLooked(shown);
    });
  }

  /** Also when Harness comes back to the front: the page may have been left open while things finished. */
  @HostListener('window:focus')
  protected async read(): Promise<void> {
    const summary = await this.store.read();
    if (summary) this.summary.set(summary);
    this.readFailed.set(!summary);
  }
}
