import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, output } from '@angular/core';
import { MobileBrowseStateStore } from '../../core/mobile-browse-state.store';
import { MobileSessionRowComponent } from '../../shared/mobile-session-row.component';
import { requiresAction, type ProjectSessionRow } from './project-list.view-model';

@Component({
  selector: 'app-session-helpers',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MobileSessionRowComponent],
  template: `
    <button type="button" class="disclosure" [attr.aria-expanded]="expanded()"
      [attr.aria-label]="root().title + ', ' + summary()" (click)="toggle()">
      <span aria-hidden="true">{{ expanded() ? '▾' : '▸' }}</span> {{ summary() }}
    </button>
    @if (expanded()) {
      <div class="helpers">
        @for (helper of root().helpers; track helper.key) {
          <app-mobile-session-row [row]="helper" [showSubtitle]="showSubtitle()" (activate)="open.emit(helper)" />
        }
      </div>
    } @else {
      @for (helper of urgent(); track helper.key) {
        <button type="button" class="urgent" [attr.data-browse-key]="helper.key" (click)="open.emit(helper)">{{ helper.statusLabel }} · {{ helper.title }}</button>
      }
    }
  `,
  styles: [`
    :host { display: block; padding-inline-start: var(--space-3); }
    button { min-height: var(--control-size); text-align: start; background: transparent; border: none;
      color: var(--accent-action); font-size: var(--font-size-sm); overflow-wrap: anywhere; }
    .urgent { color: var(--accent-attention); display: block; }
    .helpers { border-inline-start: 2px solid var(--separator-strong); padding-inline-start: var(--space-3); margin-inline-start: var(--space-2); }
  `],
})
export class SessionHelpersComponent {
  private readonly browse = inject(MobileBrowseStateStore);
  readonly root = input.required<ProjectSessionRow>();
  readonly filterKey = input('');
  private readonly collapsedMatch = linkedSignal(() => {
    this.filterKey();
    return false;
  });
  readonly showSubtitle = input(true);
  readonly open = output<ProjectSessionRow>();
  protected readonly urgent = computed(() => this.root().helpers.filter(requiresAction));
  protected readonly working = computed(() => this.root().helpers.filter(row => row.working && !requiresAction(row)).length);
  protected readonly summary = computed(() => {
    const count = this.root().helpers.length;
    return [count === 1 ? '1 helper' : count + ' helpers', this.working() ? this.working() + ' working' : '',
      this.urgent().length === 1 ? '1 needs attention' : this.urgent().length ? this.urgent().length + ' need attention' : ''].filter(Boolean).join(' · ');
  });
  protected readonly expanded = computed(() => this.filterKey() ? !this.collapsedMatch() : (this.browse.helperExpansion(this.root().key)
    ?? (this.root().working || this.working() > 0 || this.urgent().length > 0)));

  protected toggle(): void {
    if (this.filterKey()) this.collapsedMatch.set(this.expanded());
    else this.browse.setHelperExpansion(this.root().key, !this.expanded());
  }
}
