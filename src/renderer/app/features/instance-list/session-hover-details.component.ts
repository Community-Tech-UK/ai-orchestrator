import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal } from '@angular/core';
import type { Instance } from '../../core/state/instance/instance.types';
import { PendingRequestStore } from '../../core/state/pending-request.store';
import { describeInstanceStatus, presentInstanceStatus } from '../../../../shared/attention/instance-status-presentation';
import { SessionTodoPeekService } from './session-todo-peek.service';
import { SessionHoverCardComponent } from './session-hover-card.component';

/** Instantiated by the tooltip portal only, keeping per-row polling at zero. */
@Component({
  selector: 'app-session-hover-details', standalone: true, imports: [SessionHoverCardComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<app-session-hover-card [name]="name() || instance().displayName" [status]="status()" [pendingText]="pendingText()" [step]="step()" />`,
})
export class SessionHoverDetailsComponent {
  readonly instance = input.required<Instance>();
  readonly name = input<string | null>(null);
  private readonly requests = inject(PendingRequestStore);
  private readonly todos = inject(SessionTodoPeekService);
  readonly pendingText = computed(() => this.requests.forInstance(this.instance().id)[0]?.text ?? null);
  /**
   * A pending permission asks for a decision even while the session's own status says it is working. A session held
   * for a reason (signed out, out of usage) also says why, as its status icon does.
   */
  readonly status = computed(() => {
    const { status, waitReason, pendingApprovalCount } = this.instance();
    const asksPermission = status !== 'waiting_for_input' && (pendingApprovalCount ?? 0) > 0;
    const presentation = presentInstanceStatus(asksPermission ? 'waiting_for_permission' : status, waitReason);
    return waitReason ? describeInstanceStatus(presentation) : presentation.label;
  });
  readonly step = signal<string | null>(null);
  constructor() {
    effect((cleanup) => {
      const sessionId = this.instance().providerSessionId;
      let active = true;
      this.step.set(null);
      void this.todos.peek(sessionId).then((line) => { if (active) this.step.set(line); });
      cleanup(() => { active = false; });
    });
  }
}
