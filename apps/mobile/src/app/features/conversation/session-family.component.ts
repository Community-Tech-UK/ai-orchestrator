import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { Router } from '@angular/router';
import { GatewayClient } from '../../core/gateway-client.service';
import { HostStore } from '../../core/host-store';
import { MobileBrowseStateStore } from '../../core/mobile-browse-state.store';
import { MobileSheetComponent } from '../../shared/mobile-sheet.component';
import { sessionFamilies, sessionTargetRoute, type ProjectSessionRow } from '../projects/project-list.view-model';

@Component({
  selector: 'app-session-family',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MobileSheetComponent],
  template: `
    @if (family(); as family) {
      @if (family.parent; as parent) {
        <button type="button" (click)="open(parent)">From {{ parent.title }}</button>
      }
      @if (family.children.length) {
        <button type="button" (click)="show.set(true)">Helpers ({{ family.children.length }})</button>
        @if (show()) {
          <app-mobile-sheet label="Helpers" (dismiss)="show.set(false)">
            @for (child of family.children; track child.key) {
              <button type="button" (click)="open(child)">{{ child.title }} · {{ child.statusLabel }}</button>
            }
          </app-mobile-sheet>
        }
      }
    }
  `,
  styles: [`
    :host { display: flex; flex: none; justify-content: center; padding-inline: var(--mobile-gutter); }
    button { display: block; min-height: var(--control-size); background: transparent; border: none;
      font-size: var(--font-size-sm); color: var(--accent-action); overflow-wrap: anywhere; }
  `],
})
export class SessionFamilyComponent {
  readonly instanceId = input.required<string>();
  readonly saved = input(false);
  private readonly gateway = inject(GatewayClient);
  private readonly hosts = inject(HostStore);
  private readonly router = inject(Router);
  private readonly browse = inject(MobileBrowseStateStore);
  protected readonly show = signal(false);
  protected readonly family = computed(() => {
    const host = this.hosts.activeHost();
    if (!host || host.id !== this.gateway.dataHostId()) return;
    const key = (this.saved() ? 'history:' : 'live:') + this.instanceId();
    const roots = sessionFamilies(this.gateway.snapshot()?.instances ?? [], this.gateway.historySessions());
    for (const root of roots) {
      const rows = [root, ...root.helpers];
      const current = rows.find(row => row.key === key);
      if (current) return {
        parent: rows.find(row => row.key === current.parentKey),
        children: rows.filter(row => row.parentKey === key),
      };
    }
    return;
  });

  protected open(row: ProjectSessionRow): void {
    const family = this.family();
    if (!family || (family.parent !== row && !family.children.includes(row))) return;
    this.show.set(false);
    const state = this.browse.navigationState(this.browse.returnRoute(window.history.state, this.saved() ? '/history' : '/projects'));
    void this.router.navigate(sessionTargetRoute(row.projectKey, row), {
      state: { ...state, mobilePreviousHost: this.hosts.activeHost()?.id },
    });
  }
}
