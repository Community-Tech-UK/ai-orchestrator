import { AioTooltipDirective } from '../../../shared/tooltip/aio-tooltip.directive';
import { copyFor } from '../../../shared/tooltip/tooltip-copy';
import { queueRunSpendLabel } from './plan-queue-spend-label';
import { ChangeDetectionStrategy, Component, input, output, signal } from '@angular/core';
import type {
  PlanQueueItemDto,
  PlanQueueItemState,
  PlanQueueRouteChoice,
  PlanQueueRouting,
  PlanQueueRunDto,
} from '@contracts/schemas/plan-queue';
import { PlanQueueItemListComponent, planQueueStateLabel } from './plan-queue-item-list.component';
import { PlanQueueRoutingPanelComponent } from './plan-queue-routing-panel.component';
import { PlanQueueRunControlsComponent } from './plan-queue-run-controls.component';
import { PlanQueueRunOwnerComponent, type PlanQueueSessionOption } from './plan-queue-run-owner.component';
import { planQueueChecksLabel, planQueueHeldCounts, planQueueKindLabel, pluralise } from '../../../../../shared/utils/plan-queue-item-display';
import { isNotReachedItem, PLAN_QUEUE_NOT_REACHED_LABEL } from '../../../../../shared/utils/plan-queue-item-outcome';
import { REVIEWER_NAME } from '../../../../../shared/display-names';

const REVIEWERS_LABEL = `${REVIEWER_NAME}s`;

/**
 * Summary order: what needs James, then work in flight, then outcomes. A Record,
 * so a new item state cannot be left out of the counts silently.
 */
const SUMMARY_STATE_RANK: Record<PlanQueueItemState, number> = {
  'needs-answer': 0,
  discovered: 1,
  queued: 2,
  preparing: 3,
  working: 4,
  fixing: 5,
  'awaiting-slot': 6,
  verifying: 7,
  landing: 8,
  landed: 9,
  parked: 10,
  skipped: 11,
};
const SUMMARY_STATE_ORDER = (Object.keys(SUMMARY_STATE_RANK) as PlanQueueItemState[])
  .sort((a, b) => SUMMARY_STATE_RANK[a] - SUMMARY_STATE_RANK[b]);

function formatStartedAt(startedAt: number): string {
  return new Date(startedAt).toLocaleString();
}

/** "5 Landed, 38 Needs your answer, 19 Parked": one run's documents counted by state. */
export function planQueueStateCounts(items: readonly PlanQueueItemDto[]): string {
  const notReachedCount = items.filter(item => item.heldAt == null && isNotReachedItem(item)).length;
  const states = SUMMARY_STATE_ORDER
    .map((state) => [state, items.filter((item) => item.state === state && item.heldAt == null && !isNotReachedItem(item)).length] as const)
    .filter(([, count]) => count > 0)
    .map(([state, count]) => `${count} ${planQueueStateLabel(state)}`)
    .join(', ');
  return [...planQueueHeldCounts(items), states, notReachedCount ? `${notReachedCount} ${PLAN_QUEUE_NOT_REACHED_LABEL}` : ''].filter(Boolean).join(', ');
}

/** An account's display name by provider and id; unknown ids are shown as they are. */
export type PlanQueueAccountLabel = (provider: string, accountId: string) => string;

function describeRouteChoice(choice: PlanQueueRouteChoice, accountLabel: PlanQueueAccountLabel): string {
  const accounts = choice.accountProfileIds?.length
    ? ` (accounts: ${choice.accountProfileIds.map((id) => accountLabel(choice.provider, id)).join(', ')})` : '';
  const copilot = choice.copilotProfileId ? ` (account: ${accountLabel('copilot', choice.copilotProfileId)})` : '';
  const thinking = choice.reasoningEffort === null ? ' (thinking: provider default)'
    : choice.reasoningEffort ? ` (thinking: ${choice.reasoningEffort})` : '';
  return `${choice.provider}${choice.model ? `/${choice.model}` : ''}${thinking}${accounts}${copilot}`;
}

/**
 * "Workers: claude/haiku (accounts: Work, Spare), then codex · Reviewers: automatic · If stuck: claude/opus":
 * the current provider choices, in order. The last part shows only when a step-up choice is set.
 */
export function planQueueRoutingSummary(
  routing: PlanQueueRouting,
  options: { noWorkers?: string; accountLabel?: PlanQueueAccountLabel | null } = {},
): string {
  const label = options.accountLabel ?? ((_provider: string, id: string) => id);
  const describe = (choice: PlanQueueRouteChoice) => describeRouteChoice(choice, label);
  const workers = routing.workers.length > 0 ? routing.workers.map(describe).join(', then ') : options.noWorkers ?? 'default provider';
  const checkers = routing.verifiers.length > 0 ? routing.verifiers.map(describe).join(', ') : 'automatic';
  return `Workers: ${workers} · ${REVIEWERS_LABEL}: ${checkers}${routing.stepUp ? ` · If stuck: ${describe(routing.stepUp)}` : ''}`;
}

/**
 * Every loaded run with its controls always in view. Each run's document list
 * is collapsed behind a state-count summary so that many runs, or one large run,
 * never push the other runs' Pause/Resume/Cancel controls out of reach.
 */
@Component({
  selector: 'app-plan-queue-run-list',
  standalone: true,
  imports: [AioTooltipDirective, PlanQueueItemListComponent, PlanQueueRunControlsComponent, PlanQueueRunOwnerComponent, PlanQueueRoutingPanelComponent],
  templateUrl: './plan-queue-run-list.component.html',
  styleUrl: './plan-queue-run-list.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PlanQueueRunListComponent {
  runs = input<PlanQueueRunDto[]>([]);
  /** Account display names for the summaries; ids are shown until they load. */
  accountLabel = input<PlanQueueAccountLabel | null>(null);
  /** Sessions for the parent line and the move choice; null hides the line. */
  sessions = input<readonly PlanQueueSessionOption[] | null>(null);

  pauseRun = output<string>();
  resumeRun = output<string>();
  cancelRun = output<string>();
  skipItem = output<string>();

  protected readonly copy = copyFor;
  protected readonly editingRun = signal<string | null>(null);

  canChange(run: PlanQueueRunDto): boolean {
    return run.status === 'running' || run.status === 'paused'
      || (['completed', 'cancelled'].includes(run.status) && run.items.some(item => item.state === 'parked'));
  }

  protected readonly reviewersLabel = REVIEWERS_LABEL;
  protected readonly spendLabel = queueRunSpendLabel;
  protected readonly checksLabel = planQueueChecksLabel;
  protected readonly kindLabel = planQueueKindLabel;
  protected readonly pluralise = pluralise;
  protected readonly formatStartedAt = formatStartedAt;
  protected readonly stateCounts = planQueueStateCounts;
  protected routingSummary(routing: PlanQueueRouting): string {
    return planQueueRoutingSummary(routing, { accountLabel: this.accountLabel() });
  }
}
