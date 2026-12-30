import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { Router } from '@angular/router';
import type { InstanceProvider } from '../../../../shared/types/instance.types';

/** Shown in the job form when an email starts the job: where that is set, and which settings are fixed because of it. */
@Component({
  selector: 'app-automation-mail-job-notice',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section aria-label="How this job starts">
      <p><strong>Starts when a matching email arrives.</strong> Its email rule decides which emails, and is on this page under Email.</p>
      <button type="button" (click)="openRules()">Close this and go to Email</button>
      <p><strong>It can only read.</strong> An email can come from anyone, so this job can read files but not change them, run commands, browse or use connectors. It isn't shown the email's words, only what kind of email it is, when it came, and any reference or build result found in it.</p>
      <p>These also stay fixed while an email starts it:</p>
      <ul>
        <li>Runs wait their turn, so that no email is dropped.</li>
        <li>Auto-approve is off. Anything beyond reading is refused, and you aren't asked.</li>
        <li>It runs in a new session on this computer, with Claude, because only Claude can be held to reading.</li>
        <li>It has no loop, and no check before it starts.</li>
      </ul>
      @if (wrongProvider()) {
        <p role="alert">Auto wouldn't choose Claude at the moment, so this job can't start. Choose Pinned below and pick a Claude model.</p>
      }
    </section>
  `,
  styles: `
    section { padding: 12px 14px; border: 1px solid var(--border-color); border-radius: 10px; font-size: 13px; }
    p { margin: 0 0 8px; }
    ul { margin: 0; padding-left: 18px; color: var(--text-muted); font-size: 12px; line-height: 1.5; }
    [role='alert'] { margin: 8px 0 0; color: var(--error-color); }
    button { margin-bottom: 10px; padding: 6px 12px; border: 1px solid var(--border-color); border-radius: 8px; background: var(--bg-tertiary); color: var(--text-primary); font: inherit; font-size: 12px; cursor: pointer; }
  `,
})
export class AutomationMailJobNoticeComponent {
  /** The AI the job would use if it started now. */
  readonly resolvedProvider = input.required<InstanceProvider | undefined>();
  /** The form should close, because the email rules are behind it. */
  readonly leave = output();

  private readonly router = inject(Router);
  protected readonly wrongProvider = computed(() => {
    const provider = this.resolvedProvider();
    return provider !== undefined && provider !== 'auto' && provider !== 'claude';
  });

  protected openRules(): void {
    this.leave.emit();
    void this.router.navigateByUrl('/automations#email');
  }
}
