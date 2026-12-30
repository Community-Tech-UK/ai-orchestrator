import { ChangeDetectionStrategy, Component, ElementRef, computed, inject, viewChild } from '@angular/core';
import type { MailReviewView, MailWatchAction } from '../../../../shared/types/mail-watch.types';
import { InstanceStore } from '../../core/state/instance.store';
import { MailWatchStore } from './mail-watch.store';
import { mailTime, names, reviewReason, waitDetail, waitOwner } from './mail-watch-wording';

type Decision = Extract<MailWatchAction, { action: 'settle-message' }>['decision'];

/** Emails only James can place. Harness keeps no text from them, so none is shown. */
@Component({
  selector: 'app-mail-decisions',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './mail-watch-section.component.css',
  template: `
    <section class="part" aria-labelledby="mail-decisions-title">
      <h3 id="mail-decisions-title" tabindex="-1" #heading>Emails for you to place</h3>
      @if (reviews().length === 0) { <p>Nothing left to decide.</p> }
      @else { <p>Harness doesn't keep the text, so open the mailbox to read one. Dismissing one gives it to nobody and leaves it in the mailbox.</p> }
      <ul>
        @for (review of reviews(); track review.matchId) {
          <li class="row">
            <strong>{{ title(review) }}</strong>
            <p>{{ reason(review.reason) }}</p>
            @if (review.reason === 'delivery-uncertain' && review.choices.length > 0) { <p>Sending it again may repeat that work.</p> }
            <div class="actions">
              @for (choice of review.choices; track choice.watchId) {
                <button class="btn" type="button" [attr.aria-disabled]="store.isBusy(review.matchId) || null" [attr.aria-label]="'Send to ' + recipient(choice) + ': ' + title(review)" (click)="settle(review, { action: 'send', watchId: choice.watchId })">Send to {{ recipient(choice) }}</button>
              }
              <button class="btn" type="button" [attr.aria-disabled]="store.isBusy(review.matchId) || null" [attr.aria-label]="'Dismiss: ' + title(review)" (click)="settle(review, { action: 'dismiss' })">Dismiss</button>
              @if (store.isBusy(review.matchId)) { <span role="status">Saving…</span> }
            </div>
            @if (store.failure(review.matchId); as problem) { <p class="error" role="alert">{{ problem }}</p> }
          </li>
        }
      </ul>
    </section>
  `,
})
export class MailDecisionsComponent {
  protected readonly store = inject(MailWatchStore);
  private readonly instances = inject(InstanceStore);
  private readonly heading = viewChild.required<ElementRef<HTMLElement>>('heading');

  protected readonly reviews = computed(() => this.store.overview()?.reviews ?? []);
  protected readonly reason = reviewReason;

  protected title(review: MailReviewView): string {
    return `Email in ${review.mailbox}${review.receivedAt === null ? '' : `, received ${mailTime(review.receivedAt)}`}`;
  }

  /** A job comes quoted; anything else is a phrase that reads on from "Send to". Two sessions can wait for the same email, so each is named. */
  protected recipient(choice: MailReviewView['choices'][number]): string {
    const wait = this.store.overview()?.waits.find((entry) => entry.watchId === choice.watchId);
    if (!wait) return choice.label.replace(/^A /, 'a ');
    const open = wait.instanceId === null ? undefined : this.instances.getInstance(wait.instanceId)?.displayName;
    return `${open ? names([open]) : waitOwner(wait, () => undefined).replace(/^A /, 'a ')}, ${waitDetail(wait)}`;
  }

  protected async settle(review: MailReviewView, decision: Decision): Promise<void> {
    if (await this.store.act(review.matchId, { action: 'settle-message', matchId: review.matchId, decision })) this.heading().nativeElement.focus();
  }
}
