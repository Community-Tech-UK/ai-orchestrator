/**
 * The optional suggestions a reviewer left when it approved a round.
 *
 * They are for the person reading the loop screen only: the loop never sends
 * them to the builder as direction, so this is the one place their text shows.
 */
import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';

import { LoopStore } from '../../core/state/loop.store';
import { findingLocation } from './loop-fresh-eyes-findings-panel.util';

@Component({
  selector: 'app-loop-advisory-suggestions',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (suggestions().length > 0) {
      <section class="adv" aria-label="Optional suggestions from the reviewer">
        <div class="adv__heading">
          Optional suggestions from the reviewer ({{ suggestions().length }})
          <span class="adv__note">Not sent to the builder.</span>
        </div>
        <ul class="adv__list">
          @for (suggestion of suggestions(); track $index) {
            <li class="adv__item">
              <span class="adv__title">{{ suggestion.title }}</span>
              @if (suggestion.severity) {
                <span class="adv__meta">{{ suggestion.severity }}</span>
              }
              @if (location(suggestion); as where) {
                <span class="adv__meta">{{ where }}</span>
              }
              @if (suggestion.body) {
                <p class="adv__body">{{ suggestion.body }}</p>
              }
            </li>
          }
        </ul>
      </section>
    }
  `,
  styles: [`
    .adv { display: flex; flex-direction: column; font-size: 11px; gap: 4px; margin-top: 6px; }
    .adv__heading { font-weight: 600; }
    .adv__note { font-weight: 400; margin-left: 6px; opacity: 0.7; }
    .adv__list { display: flex; flex-direction: column; gap: 6px; list-style: none; margin: 0; padding: 0; }
    .adv__item {
      border: 1px solid var(--border-color, rgba(255, 255, 255, 0.12));
      border-radius: 4px;
      padding: 6px 8px;
    }
    .adv__title { font-weight: 600; }
    .adv__meta { margin-left: 8px; opacity: 0.7; }
    .adv__body { line-height: 1.5; margin: 2px 0 0; opacity: 0.9; white-space: pre-wrap; }
  `],
})
export class LoopAdvisorySuggestionsComponent {
  readonly loopRunId = input<string | null>(null);

  private readonly store = inject(LoopStore);

  protected readonly suggestions = computed(() => {
    const id = this.loopRunId();
    return id ? this.store.advisorySuggestionsForLoop(id)() : [];
  });
  protected readonly location = findingLocation;
}
