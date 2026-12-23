import { reviewLabel } from './review-label';
import { MobileListFeedbackComponent } from '../../shared/mobile-list-feedback.component';
import { ChangeDetectionStrategy, Component, inject, OnInit } from '@angular/core';
import { Router } from '@angular/router';
import { MobileHeaderComponent } from '../../shared/mobile-header.component';
import { MobileIconComponent } from '../../shared/mobile-icon.component';
import { DocReviewStore } from './doc-review.store';

@Component({
  standalone: true,
  selector: 'app-doc-reviews',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MobileListFeedbackComponent, MobileHeaderComponent, MobileIconComponent],
  template: `
    <section class="screen">
      <app-mobile-header [subtitle]="reviews.hostName()" title="Reviews">
        <button mobileHeaderLeading class="mobile-icon-button" type="button" (click)="back()" aria-label="Back to projects">
          <app-mobile-icon name="chevron-left" />
        </button>
      </app-mobile-header>
      <app-mobile-list-feedback [status]="reviews.status()" [error]="reviews.listError()" loading="Loading reviews…"
        [empty]="reviews.reviews().length ? null : 'No reviews waiting.'" (retry)="reviews.refresh()" />
      <ul>
        @for (review of reviews.reviews(); track review.id) {
          <li><button type="button" (click)="open(review.id)"><strong>{{ review.title }}</strong> · {{ reviewLabel(review.status) }}</button></li>
        }
      </ul>
    </section>
  `,
  styles: [`
    :host { position: fixed; inset: 0; display: flex; background: var(--bg); color: var(--text);
      padding: env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left); }
    .screen { overflow-wrap: anywhere; flex: 1; min-height: 0; overflow: auto; }
    ul { list-style: none; margin: 0; padding: 0 var(--mobile-gutter); }
    button { width: 100%; text-align: start; min-height: var(--control-size); background: var(--surface); color: inherit; border: 0; border-radius: var(--radius-md); margin-block: var(--space-2); padding: var(--space-3); }
  `],
})
export class DocReviewsComponent implements OnInit {
  protected readonly reviewLabel = reviewLabel;
  protected readonly reviews = inject(DocReviewStore);
  private readonly router = inject(Router);
  ngOnInit(): void { void this.reviews.refresh(); }
  protected back(): void { void this.router.navigate(['/projects']); }
  protected open(id: string): void { void this.router.navigate(['/reviews', id]); }
}
