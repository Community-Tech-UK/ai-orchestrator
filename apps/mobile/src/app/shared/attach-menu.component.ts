import { ChangeDetectionStrategy, Component, input, output, signal } from '@angular/core';
import type { AttachmentSource } from '../core/attachment.service';
import { MobileIconComponent, type MobileIconName } from './mobile-icon.component';
import { MobileSheetComponent } from './mobile-sheet.component';

const SOURCES: { source: AttachmentSource; icon: MobileIconName; label: string }[] = [
  { source: 'camera', icon: 'camera', label: 'Camera' },
  { source: 'photos', icon: 'photos', label: 'Photos' },
  { source: 'files', icon: 'file', label: 'Files' },
  { source: 'paste', icon: 'clipboard', label: 'Paste image' },
];

/** The composer's plus button and the menu of places an attachment can come from. */
@Component({
  standalone: true,
  selector: 'app-attach-menu',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MobileIconComponent, MobileSheetComponent],
  template: `
    <button #trigger type="button" class="trigger" [disabled]="disabled()" (click)="open.set(true)"
      aria-label="Add attachment" aria-haspopup="dialog" [attr.aria-expanded]="open()">
      <app-mobile-icon name="plus" />
    </button>
    @if (open()) {
      <app-mobile-sheet label="Add attachment" [anchor]="trigger" (dismiss)="open.set(false)">
        @for (item of sources; track item.source) {
          <button type="button" class="source" [class.source--separate]="item.source === 'paste'" (click)="pick(item.source)">
            <app-mobile-icon [name]="item.icon" />
            {{ item.label }}
          </button>
        }
      </app-mobile-sheet>
    }
  `,
  styles: [
    `
      .trigger {
        display: grid;
        width: var(--control-size);
        height: var(--control-size);
        place-items: center;
        border: 0;
        border-radius: var(--radius-pill);
        background: transparent;
        color: var(--text);
        font-size: 1.2rem;
      }

      .trigger:active:not(:disabled) { background: rgba(255, 255, 255, 0.08); }

      .source {
        display: flex;
        width: 100%;
        min-height: 52px;
        align-items: center;
        gap: var(--space-4);
        border: 0;
        border-radius: 20px;
        background: transparent;
        color: var(--text);
        padding: var(--space-2) var(--space-4);
        font: inherit;
        font-size: var(--font-size-lg);
        text-align: left;
      }

      .source app-mobile-icon { flex: none; font-size: 1.5rem; }
      .source:active { background: var(--separator); }
      .source:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -2px; }

      .source--separate { position: relative; margin-top: 17px; }
      .source--separate::before {
        position: absolute;
        top: -9px;
        right: var(--space-4);
        left: var(--space-4);
        border-top: 1px solid var(--separator-strong);
        content: '';
      }
    `,
  ],
})
export class AttachMenuComponent {
  readonly disabled = input(false);
  readonly choose = output<AttachmentSource>();
  protected readonly sources = SOURCES;
  protected readonly open = signal(false);

  protected pick(source: AttachmentSource): void {
    this.open.set(false);
    this.choose.emit(source);
  }
}
