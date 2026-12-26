import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import type { PlanQueueSetAsideJob } from '@contracts/schemas/plan-queue';
import { SET_ASIDE_STATUS } from '../../../../../shared/utils/plan-queue-set-aside-status';
import { pluralise } from '../../../../../shared/utils/plan-queue-item-display';

/** How one followed job stands and what happens next, the same on the Set aside list and in the followed list. */
@Component({
  selector: 'app-plan-queue-followed-job',
  standalone: true,
  template: `
    @let current = job();
    <p class="pq-followed-status">@if (current.step !== null) {Step {{ current.step }}: }<strong>{{ status[current.status].label }}</strong> {{ current.reason }} {{ current.next }}</p>
    @for (other of otherTries(); track other.itemId) {
      <p class="pq-followed-other">{{ other.step === null ? 'Another try' : other.step === current.step ? 'Another try at step ' + other.step : 'Step ' + other.step }}: <strong>{{ status[other.status].label }}</strong> {{ other.reason }} {{ other.next }}</p>
    }
    @if (current.canCheckAgain) {
      <button type="button" class="pq-check-again" [attr.aria-label]="'Check again: ' + current.label" (click)="checkAgain.emit(current.itemId)">Check again</button>
    }
    @if (openRepairs().length > 1 || checks().length || unrepaired().length) {
      <details class="pq-followed-more">
        <summary>{{ openRepairs().length > 1 ? 'Waiting for ' + pluralise(openRepairs().length, 'repair') : openRepairs().length ? 'What it is waiting for' : 'More about this job' }}</summary>
        <ul>
          @for (repair of openRepairs().length ? current.repairs : []; track repair.repairId) {
            <li>
              {{ !repair.open && repair.status === 'landed' ? 'Done' : status[repair.status].label }}: {{ repair.text }}
              @if (repair.checks.length) { <ul>@for (check of repair.checks; track $index) { <li>For the check: {{ check }}</li> }</ul> }
            </li>
          }
          @for (other of unrepaired(); track $index) { <li>{{ other }}</li> }
        </ul>
      </details>
    }
  `,
  styles: `
    :host { display: block; margin-top: 6px; font-size: var(--text-sm); overflow-wrap: anywhere; }
    p { margin: 0 0 4px; max-width: 90ch; }
    strong { margin-right: 4px; font-weight: 600; }
    .pq-followed-other, .pq-followed-more { color: var(--text-secondary); }
    summary { cursor: pointer; }
    ul { margin: 4px 0; padding-left: 20px; }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PlanQueueFollowedJobComponent {
  readonly job = input.required<PlanQueueSetAsideJob>();
  /** Other tries at the same document that are not on the Set aside list. */
  readonly otherTries = input<readonly PlanQueueSetAsideJob[]>([]);
  readonly checkAgain = output<string>();

  protected readonly status = SET_ASIDE_STATUS;
  protected readonly pluralise = pluralise;
  protected readonly openRepairs = computed(() => this.job().repairs.filter((repair) => repair.open));
  protected readonly checks = computed(() => this.openRepairs().flatMap((repair) => repair.checks));
  /** The main process also words each open repair as a line here; those are listed with their checks above. */
  protected readonly unrepaired = computed(() => {
    const texts = this.job().repairs.map((repair) => repair.text);
    return this.job().others.filter((other) => !texts.some((text) => other.endsWith(text)));
  });
}
