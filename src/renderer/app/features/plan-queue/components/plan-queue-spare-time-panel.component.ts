import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, signal } from '@angular/core';
import type { SpareTimeTicketView } from '@contracts/schemas/spare-time';
import { SpareTimeStore } from '../../../core/state/spare-time.store';
import { pluralise } from '../../../../../shared/utils/plan-queue-item-display';

/** How often the age of the list is worked out again. */
const AGE_TICK_MS = 30_000;

/**
 * The ticket James is reading before he confirms it. The brief is other people's text: it lives in this signal and
 * nowhere else, and only a `shown` reading holds the token that confirms exactly the text on screen.
 */
type Reading =
  | { readonly kind: 'loading'; readonly linearId: string; readonly identifier: string }
  | { readonly kind: 'shown'; readonly linearId: string; readonly identifier: string; readonly title: string; readonly brief: string; readonly token: string }
  | { readonly kind: 'too-long'; readonly linearId: string; readonly identifier: string; readonly title: string; readonly brief: string; readonly message: string }
  | { readonly kind: 'refused'; readonly linearId: string; readonly identifier: string; readonly reason: string };

/**
 * The "Spare time" section on the Plan Queue page: the tickets with the "Spare time" label and the ones Harness holds,
 * one row each with its state in words. James reads the exact text an AI would be given and confirms it here; nothing
 * runs before that. Titles, the brief and a result are other people's text: they are shown as plain text through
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

  private readonly now = signal(Date.now());
  protected readonly reading = signal<Reading | null>(null);
  protected readonly confirming = signal(false);
  /** Tickets with a take-back or stop in flight. */
  protected readonly busy = signal<ReadonlySet<string>>(new Set());
  /** The reason the last take-back or stop was refused, for the row it was on. */
  protected readonly rowProblem = signal<{ readonly linearId: string; readonly text: string } | null>(null);
  private readCount = 0;

  protected readonly tickets = computed(() => this.store.list()?.tickets ?? []);
  protected readonly listStatus = computed(() => this.store.list()?.status ?? null);
  protected readonly note = computed(() => this.store.list()?.note ?? null);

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

  /** One state in words. A reason is Harness's own sentence about the ticket. */
  protected stateText(ticket: SpareTimeTicketView): string {
    switch (ticket.state) {
      case 'waiting': return 'Waiting for your OK';
      case 'cannot-confirm': return ticket.reason ?? 'It cannot be confirmed right now';
      case 'confirmed': return 'Confirmed';
      case 'running': return ticket.runningOn?.label ? `Running on ${ticket.runningOn.label}` : 'Running on an account that is no longer listed';
      case 'done': return 'Done';
      case 'changed': return 'Changed since you confirmed it';
      case 'stopped': return `Stopped after three tries: ${ticket.reason ?? 'no reason was recorded'}`;
      case 'removed': return 'No longer on the Spare time list';
    }
  }

  /** What a confirmed ticket last stopped for, when it is waiting for another try. */
  protected extraReason(ticket: SpareTimeTicketView): string | null {
    return ticket.state === 'confirmed' ? ticket.reason : null;
  }

  protected problemFor(ticket: SpareTimeTicketView): string | null {
    const problem = this.rowProblem();
    return problem?.linearId === ticket.linearId ? problem.text : null;
  }

  protected isBusy(ticket: SpareTimeTicketView): boolean {
    return this.busy().has(ticket.linearId);
  }

  protected onRefresh(): void {
    void this.store.load(true);
  }

  /** Reads the ticket and opens exactly the text an AI would be given. Reading a second ticket closes the first. */
  protected async onRead(ticket: SpareTimeTicketView): Promise<void> {
    const mine = ++this.readCount;
    const { linearId, identifier } = ticket;
    this.rowProblem.set(null);
    this.reading.set({ kind: 'loading', linearId, identifier });
    const result = await this.store.show(linearId);
    if (mine !== this.readCount) return;
    switch (result.kind) {
      case 'shown':
        this.reading.set({ kind: 'shown', linearId, identifier, title: result.title, brief: result.brief, token: result.token });
        break;
      case 'too-long':
        this.reading.set({ kind: 'too-long', linearId, identifier, title: result.title, brief: result.brief, message: result.message });
        break;
      case 'refused':
        this.reading.set({ kind: 'refused', linearId, identifier, reason: result.reason });
        break;
    }
  }

  protected onCloseReading(): void {
    this.readCount++;
    this.reading.set(null);
  }

  /** Sends the token of the text on screen. A refusal spends it: James reads the ticket again to get another. */
  protected async onConfirm(): Promise<void> {
    const current = this.reading();
    if (current?.kind !== 'shown' || this.confirming()) return;
    const mine = ++this.readCount;
    this.confirming.set(true);
    try {
      const result = await this.store.confirm(current.token);
      if (mine !== this.readCount) return;
      this.reading.set(result.kind === 'confirmed'
        ? null
        : { kind: 'refused', linearId: current.linearId, identifier: current.identifier, reason: result.reason });
    } finally {
      this.confirming.set(false);
    }
  }

  protected async onTakeBack(ticket: SpareTimeTicketView): Promise<void> {
    await this.rowAction(ticket, () => this.store.unconfirm(ticket.linearId));
  }

  protected async onStop(ticket: SpareTimeTicketView): Promise<void> {
    await this.rowAction(ticket, () => this.store.stop(ticket.linearId));
  }

  private async rowAction(ticket: SpareTimeTicketView, run: () => Promise<string | null>): Promise<void> {
    if (this.isBusy(ticket)) return;
    this.rowProblem.set(null);
    this.busy.update((old) => new Set(old).add(ticket.linearId));
    try {
      const reason = await run();
      if (reason !== null) this.rowProblem.set({ linearId: ticket.linearId, text: reason });
    } finally {
      this.busy.update((old) => {
        const next = new Set(old);
        next.delete(ticket.linearId);
        return next;
      });
    }
  }
}
