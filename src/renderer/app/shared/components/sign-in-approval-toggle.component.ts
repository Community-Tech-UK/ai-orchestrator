/**
 * The switch that lets Harness sign one account in again, on any computer, without asking each time. It only reports
 * the choice; the screen that hosts it saves it.
 */

import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

@Component({
  standalone: true,
  selector: 'app-sign-in-approval-toggle',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="sign-in-approval">
      <label class="toggle">
        <input
          type="checkbox"
          [checked]="approved()"
          (change)="changed.emit($any($event.target).checked)"
          [disabled]="disabled()"
          [attr.aria-label]="'Sign in ' + accountLabel() + ' automatically'"
        />
        Sign this account in automatically
      </label>
      <p class="hint">
        Harness may sign this account in again, on any computer, without asking you each time.
        It never types a password, a captcha or a second-factor code, and it never signs anything out.
        Turning this off stops new sign-ins and leaves current ones as they are.
      </p>
    </div>
  `,
  styles: [`
    .sign-in-approval { display: flex; flex-direction: column; gap: 4px; border-top: 1px solid var(--border-color); padding-top: 10px; }
    .hint { color: var(--text-secondary); margin: 4px 0 0; }
  `],
})
export class SignInApprovalToggleComponent {
  readonly accountLabel = input.required<string>();
  readonly approved = input.required<boolean>();
  readonly disabled = input(false);
  readonly changed = output<boolean>();
}
