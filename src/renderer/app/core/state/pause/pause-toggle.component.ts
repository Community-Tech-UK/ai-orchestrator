import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { PauseStore } from './pause.store';

/** The network pause, shown inside the Pause menu when the `pauseFeatureEnabled` setting is on. */
@Component({
  selector: 'app-pause-toggle',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <button type="button" (click)="toggleManualPause()">
      {{ store.manualPaused() ? 'Resume network use' : 'Pause network use' }}
    </button>
    <p>Holds outgoing requests until you resume.</p>
  `,
  styles: [`
    :host { display: block; }
    button {
      cursor: pointer; background: var(--bg-secondary); color: var(--text-primary);
      border: 1px solid var(--border-color); border-radius: var(--radius-sm); padding: 6px 9px;
      margin: 3px 5px 3px 0; font: inherit;
    }
    button:hover { background: var(--bg-hover); }
    button:focus-visible { outline: 2px solid var(--primary-color); outline-offset: 2px; }
    p { margin: var(--spacing-sm) 0; line-height: 1.45; }
  `],
})
export class PauseToggleComponent {
  protected readonly store = inject(PauseStore);

  async toggleManualPause(): Promise<void> {
    await this.store.setManual(!this.store.manualPaused());
  }
}
