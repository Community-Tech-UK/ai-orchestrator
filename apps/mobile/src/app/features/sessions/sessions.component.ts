import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { Router } from '@angular/router';
import { connectionHeadline } from '../../core/connection-status';
import { GatewayClient } from '../../core/gateway-client.service';
import { HostStore } from '../../core/host-store';
import { newSessionPresetState } from '../new-session/new-session.navigation';
import { MobileBrowseStateStore } from '../../core/mobile-browse-state.store';
import { NO_WORKSPACE_KEY, projectKeyFor } from '../../core/project-key';
import { SessionHelpersComponent } from '../projects/session-helpers.component';
import { sessionFamilies, sessionTargetRoute, type ProjectSessionRow } from '../projects/project-list.view-model';
import { PullRefreshDirective } from '../../shared/pull-refresh.directive';
import { MobileHeaderComponent } from '../../shared/mobile-header.component';
import { MobileIconComponent } from '../../shared/mobile-icon.component';
import { MobileSessionRowComponent } from '../../shared/mobile-session-row.component';

export const SESSION_PAGE_SIZE = 10;

export function nextSessionsPageSize(hiddenCount: number, pageSize = SESSION_PAGE_SIZE): number {
  return Math.max(0, Math.min(hiddenCount, pageSize));
}

export function sessionsShowMoreLabel(hiddenCount: number, pageSize = SESSION_PAGE_SIZE): string {
  const nextCount = nextSessionsPageSize(hiddenCount, pageSize);
  if (nextCount <= 0) return 'Show more';
  if (hiddenCount > nextCount) return `Show ${nextCount} more (${hiddenCount} remaining)`;
  return `Show ${nextCount} more`;
}

@Component({
  standalone: true,
  selector: 'app-sessions',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MobileHeaderComponent, MobileIconComponent, MobileSessionRowComponent, SessionHelpersComponent, PullRefreshDirective],
  template: `
    <section class="sessions-screen" appPullRefresh (refresh)="pullRefresh()">
      <app-mobile-header
        [title]="projectName()"
        [subtitle]="connectionHeadline()"
        [statusColor]="online() ? 'var(--accent-online)' : 'var(--text-secondary)'"
      >
        <button
          mobileHeaderLeading
          class="mobile-icon-button"
          type="button"
          (click)="back()"
          aria-label="Back to projects"
        >
          <app-mobile-icon name="chevron-left" />
        </button>
        <span mobileHeaderTrailing aria-hidden="true"></span>
      </app-mobile-header>

      <h1>Sessions</h1>

      <div class="session-list">
        @for (session of visibleSessions(); track session.key) {
          <app-mobile-session-row [row]="session" (activate)="open(session)" />
            @if (session.helpers.length) {
              <app-session-helpers [root]="session" (open)="open($event)" />
            }
        } @empty {
          <div class="mobile-empty-state">
            <app-mobile-icon name="history" />
            <h2>No sessions yet</h2>
            <p>Start a session in this project to see it here.</p>
          </div>
        }
      </div>

      @if (hiddenCount() > 0) {
        <button class="show-more mobile-pressable" type="button" (click)="showMore()">{{ showMoreLabel() }}</button>
      }

      <div class="mobile-bottom-dock sessions-dock">
        <button class="mobile-primary-button" type="button" (click)="newSession()" [disabled]="!online()">
          <app-mobile-icon name="compose" />
          New session
        </button>
      </div>
    </section>
  `,
  styles: [
    `
      .sessions-screen { min-height: 100%; padding: var(--space-3) var(--mobile-gutter) calc(var(--dock-height) + var(--space-12)); }
      h1 { margin: var(--space-8) 0 var(--space-3); font-size: var(--font-size-xl); }
      .session-list { display: grid; }
      .mobile-empty-state > app-mobile-icon { color: var(--text-secondary); font-size: 2.5rem; }
      .mobile-empty-state h2, .mobile-empty-state p { margin: 0; }
      .show-more { width: 100%; min-height: var(--control-size); border: 0; border-radius: var(--radius-pill); background: transparent; color: var(--accent-action); font-size: var(--font-size-sm); }
      .sessions-dock { justify-content: flex-end; }
      .sessions-dock .mobile-primary-button { box-shadow: 0 12px 30px rgba(0, 0, 0, 0.45); }
    `,
  ],
})
export class SessionsComponent {
  private readonly gateway = inject(GatewayClient);
  private readonly hosts = inject(HostStore);
  private readonly router = inject(Router);
  private readonly browse = inject(MobileBrowseStateStore);

  readonly projectKey = input('');

  protected readonly online = this.gateway.online;
  /** Distinguishes an expired pairing from an ordinary network drop. */
  protected readonly connectionHeadline = computed(() => connectionHeadline(this.gateway.state()));
  protected readonly visibleCount = signal(SESSION_PAGE_SIZE);
  protected readonly sessions = computed(() => {
    if (this.gateway.dataHostId() !== this.hosts.activeHost()?.id) return [];
    const key = projectKeyFor(this.projectKey());
    return sessionFamilies(this.gateway.snapshot()?.instances ?? [], this.gateway.historySessions())
      .filter(root => root.projectKey === key);
  });

  protected readonly visibleSessions = computed(() => this.sessions().slice(0, this.visibleCount()));
  protected readonly hiddenCount = computed(() => Math.max(0, this.sessions().length - this.visibleCount()));
  protected readonly nextPageSize = computed(() => nextSessionsPageSize(this.hiddenCount()));
  protected readonly showMoreLabel = computed(() => sessionsShowMoreLabel(this.hiddenCount()));
  protected readonly projectName = computed(() => {
    const key = projectKeyFor(this.projectKey());
    if (key === NO_WORKSPACE_KEY) return 'No workspace';
    return key.split(/[\\/]/).filter(Boolean).pop() || 'Sessions';
  });

  protected pullRefresh(): void { void this.gateway.refreshSnapshot(); }

  protected showMore(): void {
    this.visibleCount.update((count) => count + this.nextPageSize());
  }

  protected open(session: ProjectSessionRow): void {
    void this.router.navigate(sessionTargetRoute(session.projectKey, session), {
      state: { ...this.browse.navigationState('/projects'), mobilePreviousHost: this.hosts.activeHost()?.id },
    });
  }

  protected newSession(): void {
    const hostId = this.hosts.activeHost()?.id;
    const requested = projectKeyFor(this.projectKey());
    // A restored Sessions URL may belong to another host. Establish the
    // directory from current-host data before minting a new preset.
    const known = this.gateway.dataHostId() === hostId && (
      this.gateway.snapshot()?.projects.some((project) => projectKeyFor(project.path) === requested)
      || this.gateway.historySessions().some((session) => projectKeyFor(session.workingDirectory) === requested)
    );
    const directory = known && requested !== NO_WORKSPACE_KEY ? requested : '';
    void this.router.navigate(['/new-session'], {
      queryParams: directory ? { dir: directory } : undefined,
      state: { ...this.browse.navigationState('/projects'), ...newSessionPresetState(hostId, directory) },
    });
  }

  protected back(): void {
    void this.router.navigate(['/projects']);
  }
}
