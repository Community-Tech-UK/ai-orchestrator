import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, input, output, signal } from '@angular/core';
import { ClipboardService } from '../core/clipboard.service';
import { HapticsService } from '../core/haptics.service';
import type { HeldLink } from './link-hold.directive';
import { MobileIconComponent } from './mobile-icon.component';
import { MobileSheetComponent } from './mobile-sheet.component';

/** Long enough to read "Copied" before the sheet closes itself. */
const COPIED_MS = 900;

/** Shows where a transcript link points, with one button that copies it. */
@Component({
  standalone: true,
  selector: 'app-link-sheet',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MobileIconComponent, MobileSheetComponent],
  template: `
    <app-mobile-sheet [label]="link().kind === 'file' ? 'File' : 'Link'"
      [returnFocusTo]="link().element" (dismiss)="dismiss.emit()">
      <p class="link-sheet__target">{{ link().text }}</p>
      <button type="button" class="link-sheet__copy mobile-pressable" (click)="copy()">
        <app-mobile-icon [name]="copied() ? 'check' : 'clipboard'" />
        <span aria-live="polite">{{ copied() ? 'Copied' : copyLabel() }}</span>
      </button>
      @if (failed()) {
        <p class="link-sheet__error" role="alert">Couldn't copy that. Try again.</p>
      }
    </app-mobile-sheet>
  `,
  styles: [
    `
      /* The sheet opens under a finger that is still down, and iOS would select the nearest text in it. */
      :host {
        user-select: none;
        -webkit-user-select: none;
      }

      .link-sheet__target {
        max-height: 40dvh;
        margin: 0 0 var(--space-4);
        overflow-y: auto;
        color: var(--text-secondary);
        font-size: 1rem;
        line-height: var(--line-height-normal);
        overflow-wrap: anywhere;
      }

      .link-sheet__copy {
        display: flex;
        width: 100%;
        min-height: 52px;
        align-items: center;
        justify-content: center;
        gap: var(--space-2);
        border: 0;
        border-radius: var(--radius-md);
        background: var(--surface-2);
        color: var(--text);
        font: inherit;
        font-weight: 600;
      }

      .link-sheet__copy app-mobile-icon { font-size: 1.25rem; }
      .link-sheet__error { margin: var(--space-3) 0 0; color: var(--accent-error); }
    `,
  ],
})
export class LinkSheetComponent {
  private readonly clipboard = inject(ClipboardService);
  private readonly haptics = inject(HapticsService);

  readonly link = input.required<HeldLink>();
  readonly dismiss = output<void>();

  protected readonly copyLabel = computed(() => (this.link().kind === 'file' ? 'Copy path' : 'Copy link'));
  protected readonly copied = signal(false);
  protected readonly failed = signal(false);
  private closeTimer: ReturnType<typeof setTimeout> | undefined;
  private destroyed = false;

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.destroyed = true;
      clearTimeout(this.closeTimer);
    });
  }

  protected async copy(): Promise<void> {
    const ok = await this.clipboard.copy(this.link().text);
    if (this.destroyed) return;
    this.failed.set(!ok);
    this.copied.set(ok);
    if (!ok) return;
    this.haptics.tap();
    clearTimeout(this.closeTimer);
    this.closeTimer = setTimeout(() => this.dismiss.emit(), COPIED_MS);
  }
}
