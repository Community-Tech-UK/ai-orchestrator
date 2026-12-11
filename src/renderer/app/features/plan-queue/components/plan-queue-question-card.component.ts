import { copyFor } from '../../../shared/tooltip/tooltip-copy';
import { AioTooltipDirective } from '../../../shared/tooltip/aio-tooltip.directive';
import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';
import type { PlanQueueAnswerChoice, PlanQueueQuestion } from '@contracts/schemas/plan-queue';

let nextGroupId = 0;

/**
 * A triage/verifier question raised for one Plan Queue item. James picks one of
 * the options as a radio control (he never types an option id), or, when none
 * fits, picks "Write my own answer" and types it.
 */
@Component({
  selector: 'app-plan-queue-question-card',
  standalone: true,
  imports: [AioTooltipDirective],
  templateUrl: './plan-queue-question-card.component.html',
  styleUrl: './plan-queue-question-card.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PlanQueueQuestionCardComponent {
  protected readonly copy = copyFor;
  question = input.required<PlanQueueQuestion>();
  /** The set-aside question (resume, start afresh or leave it) takes a choice only: typed words could not resume the job. */
  protected readonly offersOwnAnswer = computed(() => !this.question().options.some(option => option.id === 'resume-set-aside'));
  submitAnswer = output<PlanQueueAnswerChoice>();

  /** Unique per rendered card so multiple question cards on one page never share a radio group. */
  protected readonly groupName = `pq-question-${nextGroupId++}`;
  protected readonly ownAnswerId = `${this.groupName}-own`;
  /** The picked option, or null for none yet or for "Write my own answer", which is tracked apart so no option id can clash with it. */
  protected readonly selectedOptionId = signal<string | null>(null);
  protected readonly writingOwnAnswer = signal(false);
  protected readonly ownAnswerText = signal('');

  /** Why Submit cannot send yet, or null when it can. */
  protected readonly submitBlockedReason = computed(() => {
    if (this.writingOwnAnswer()) return this.ownAnswerText().trim() ? null : this.copy('planQueue.typeAnswer');
    return this.selectedOptionId() ? null : this.copy('planQueue.chooseAnswer');
  });

  selectOption(optionId: string): void {
    this.selectedOptionId.set(optionId);
    this.writingOwnAnswer.set(false);
  }

  selectOwnAnswer(): void {
    this.selectedOptionId.set(null);
    this.writingOwnAnswer.set(true);
  }

  setOwnAnswer(text: string): void {
    this.ownAnswerText.set(text);
  }

  onSubmit(): void {
    if (this.submitBlockedReason()) return;
    const optionId = this.selectedOptionId();
    if (this.writingOwnAnswer()) this.submitAnswer.emit({ ownAnswer: this.ownAnswerText().trim() });
    else if (optionId) this.submitAnswer.emit({ optionId });
  }
}
