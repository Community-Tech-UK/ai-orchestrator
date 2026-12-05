import { DOCUMENT } from '@angular/common';
import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, signal } from '@angular/core';
import type { SpareTimeClaimRow, SpareTimeWaitingRow } from '@contracts/schemas/spare-time';
import { SpareTimeStore } from '../../../core/state/spare-time.store';
import { dayAndTime } from '../../settings/spare-usage-status-line';
import { pluralise } from '../../../../../shared/utils/plan-queue-item-display';

type ClaimKind = 'running' | 'landed' | 'handed-back';

/** How often the age of the list is worked out again. */
const AGE_TICK_MS = 30_000;

/**
 * The "Spare time" section on the Plan Queue page. It only shows: the approved tickets waiting (with their place in the
 * queue and why one is not starting), the ones running, the ones that landed and the ones handed back with their
 * reason. A ticket is approved in Linear, so there is nothing to confirm here. The one action is Stop on a running row.
 * Titles and reasons are other people's text or Harness's own sentences: they are shown as plain text through
 * interpolation only, never as markup, a link or an image.
 */
@Component({
  selector: 'app-plan-queue-spare-time-panel',
  standalone: true,
  templateUrl: './plan-queue-spare-time-panel.component.html',
  styleUrl: './plan-queue-spare-time-panel.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PlanQueueSpareTimePanelComponent {
  protected readonly store = inject(SpareTimeStore);
  private readonly document = inject(DOCUMENT);

  private readonly now = signal(Date.now());
  /** Tickets with a stop in flight. */
  protected readonly busy = signal<ReadonlySet<string>>(new Set());
  /** The reason the last Stop or Show run did not work, for the row it was on. */
  protected readonly rowProblem = signal<{ readonly linearId: string; readonly text: string } | null>(null);

  protected readonly note = computed(() => this.store.list()?.note ?? null);
  protected readonly startNote = computed(() => this.store.list()?.startNote ?? null);
  protected readonly waiting = computed(() => this.store.list()?.waiting ?? []);
  /** Teams whose tickets cannot be taken yet, each with Harness's own sentences saying why. */
  protected readonly blockedTeams = computed(() => (this.store.list()?.teams ?? []).filter((team) => !team.ready));
  protected readonly claimSections = computed(() => {
    const list = this.store.list();
    if (!list) return [];
    const sections: readonly { readonly kind: ClaimKind; readonly heading: string; readonly rows: readonly SpareTimeClaimRow[] }[] = [
      { kind: 'running', heading: 'Running', rows: list.running },
      { kind: 'landed', heading: 'Landed', rows: list.landed },
      { kind: 'handed-back', heading: 'Handed back', rows: list.handedBack },
    ];
    return sections.filter((section) => section.rows.length > 0);
  });

  /** "Next start expected about Saturday 14:00": only while that time is still to come. */
  protected readonly nextStartText = computed(() => {
    const at = this.store.list()?.nextStartAt ?? null;
    return at !== null && at > this.now() ? `Next start expected about ${dayAndTime(at)}.` : null;
  });

  /** "Read from Linear 5 minutes ago", or why there is no reading. */
  protected readonly ageText = computed(() => {
    const list = this.store.list();
    if (!list) return '';
    if (list.readAt === null) return 'Not read from Linear.';
    const minutes = Math.floor(Math.max(0, this.now() - list.readAt) / 60_000);
    if (minutes < 1) return 'Read from Linear just now.';
    if (minutes < 60) return `Read from Linear ${pluralise(minutes, 'minute')} ago.`;
    return `Read from Linear ${pluralise(Math.floor(minutes / 60), 'hour')} ago.`;
  });

  constructor() {
    this.store.ensureLoaded();
    const timer = setInterval(() => this.now.set(Date.now()), AGE_TICK_MS);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  /** Where a waiting ticket stands. */
  protected waitingText(row: SpareTimeWaitingRow): string {
    if (row.position === null) return 'Not starting yet';
    return row.position === 1 ? 'Next in the queue' : `Number ${row.position} in the queue`;
  }

  /** Why a waiting ticket is not starting: Harness's reason, or a plain line when it gave none. */
  protected waitingReason(row: SpareTimeWaitingRow): string | null {
    return row.reason ?? (row.position === null ? 'Harness cannot take it right now.' : null);
  }

  /** What a ticket Harness took is doing or how it ended. */
  protected claimText(kind: ClaimKind, row: SpareTimeClaimRow): string {
    if (kind === 'landed') return 'Landed';
    if (kind === 'handed-back') return 'Handed back';
    return row.account.label ? `Running on ${row.account.label}` : 'Running on an account that is no longer listed';
  }

  /** The account a landed or handed-back ticket used, when it is still listed. */
  protected usedAccount(kind: ClaimKind, row: SpareTimeClaimRow): string | null {
    return kind !== 'running' && row.account.label ? `Used ${row.account.label}.` : null;
  }

  /** A handed-back ticket always says why; the main process gives a reason, and this covers a gap. */
  protected claimReason(kind: ClaimKind, row: SpareTimeClaimRow): string | null {
    return kind === 'handed-back' ? (row.reason ?? 'No reason was recorded.') : null;
  }

  protected problemFor(linearId: string): string | null {
    const problem = this.rowProblem();
    return problem?.linearId === linearId ? problem.text : null;
  }

  protected isBusy(linearId: string): boolean {
    return this.busy().has(linearId);
  }

  protected onRefresh(): void {
    void this.store.load(true);
  }

  /** Scrolls to the run under "Runs" on this page and moves focus to it. */
  protected onShowRun(row: SpareTimeClaimRow): void {
    this.rowProblem.set(null);
    const run = this.document.getElementById(`pq-run-${row.runId}`);
    if (!run) {
      this.rowProblem.set({ linearId: row.linearId, text: 'This run is not in the Runs list right now.' });
      return;
    }
    run.scrollIntoView({ block: 'start' });
    run.focus({ preventScroll: true });
  }

  protected async onStop(row: SpareTimeClaimRow): Promise<void> {
    if (this.isBusy(row.linearId)) return;
    this.rowProblem.set(null);
    this.busy.update((old) => new Set(old).add(row.linearId));
    try {
      const reason = await this.store.stop(row.linearId);
      if (reason !== null) this.rowProblem.set({ linearId: row.linearId, text: reason });
    } finally {
      this.busy.update((old) => {
        const next = new Set(old);
        next.delete(row.linearId);
        return next;
      });
    }
  }
}
