import {
  afterRenderEffect,
  untracked,
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  OnInit,
  computed,
  effect,
  inject,
  linkedSignal,
  signal,
} from '@angular/core';
import { Router } from '@angular/router';
import {
  connectionHelpText,
  connectionLabel,
  offlineBannerText,
} from '../../core/connection-status';
import { GatewayClient } from '../../core/gateway-client.service';
import { PinnedProjectsService } from '../../core/pinned-projects.service';
import { HostStore } from '../../core/host-store';
import { MobileBrowseStateStore } from '../../core/mobile-browse-state.store';
import { newSessionPresetState } from '../new-session/new-session.navigation';
import type { MobileRecentDirDto } from '../../core/models';
import { NeedsYouStore } from '../inbox/needs-you.store';
import { PullRefreshDirective } from '../../shared/pull-refresh.directive';
import { UsageComponent } from '../usage/usage.component';
import { isOwnerPhone } from '../../core/owner';
import { MobileSheetComponent } from '../../shared/mobile-sheet.component';
import { SessionHelpersComponent } from './session-helpers.component';
import { MobileIconComponent } from '../../shared/mobile-icon.component';
import {
  MobileSessionRowComponent,
  type MobileSessionRowView,
} from '../../shared/mobile-session-row.component';
import {
  anyExpandedProjectKey,
  buildProjectGroups,
  filterProjectGroups,
  flattenChronologicalSessions,
  initialExpandedProjectKeys,
  newSessionNavigation,
  projectComposeAriaLabel,
  projectSummary,
  orderPinnedGroups,
  projectParentLabel,
  projectSessionPreview,
  projectsEmptyStateTitle,
  reconcileProjectGroupUpdate,
  releasePendingProjectGroups,
  sessionTargetRoute,
  toggleAllExpandedProjectKeys,
  toggleExpandedProjectKey,
  type NavigationTarget,
  type OrganizeMode,
  type ProjectListGroup,
  type SessionStateFilter,
} from './project-list.view-model';

@Component({
  standalone: true,
  selector: 'app-projects',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '(window:scroll)': 'captureScroll()',
    '(window:wheel)': 'cancelScrollRestore()',
    '(window:touchmove)': 'cancelScrollRestore()',
    '(window:pointerdown)': 'cancelScrollRestore()',
    '(window:keydown)': 'onScrollKey($event)',
  },
  imports: [
    MobileSheetComponent, SessionHelpersComponent,
    MobileIconComponent,
    MobileSessionRowComponent,
    UsageComponent,
    PullRefreshDirective,
  ],
  template: `
    <section class="projects-screen" appPullRefresh (refresh)="pullRefresh()">
      <header class="projects-header">
        <h1 class="projects-title">{{ mode() === 'project' ? 'Projects' : 'Sessions' }}</h1>
        <button type="button" class="computer" (click)="toHosts()" [attr.aria-label]="'Computers, ' + hostSubtitle()">
          <span>{{ hostSubtitle() }}</span><app-mobile-icon name="chevron-down" />
        </button>
        <button #more class="mobile-icon-button" type="button" (click)="menuOpen.set(true)"
          aria-label="More options" aria-haspopup="dialog" [attr.aria-expanded]="menuOpen()">
          <app-mobile-icon name="more" />
        </button>
      </header>
      @if (menuOpen()) {
        <app-mobile-sheet label="More options" [returnFocusTo]="more" (dismiss)="menuOpen.set(false)">
        <div class="projects-menu">
          <span class="projects-menu__caption">Organize</span>
          <button type="button" [attr.aria-pressed]="mode() === 'project'" (click)="setMode('project')">
            <span class="projects-menu__icon">
              @if (mode() === 'project') { <app-mobile-icon name="check" /> }
            </span>
            <app-mobile-icon name="folder" />
            <span>By project</span>
          </button>
          <button type="button" [attr.aria-pressed]="mode() === 'chronological'" (click)="setMode('chronological')">
            <span class="projects-menu__icon">
              @if (mode() === 'chronological') { <app-mobile-icon name="check" /> }
            </span>
            <app-mobile-icon name="history" />
            <span>Chronological</span>
          </button>

          @if (isOwner()) {
            <span class="projects-menu__separator"></span>
            <span class="projects-menu__caption">Manage</span>
            <app-usage />
            <button type="button" (click)="openPage('/history')">
              <span class="projects-menu__icon"></span>
              <app-mobile-icon name="history" />
              <span>History</span>
            </button>
            <button type="button" (click)="openPage('/automations')">
              <span class="projects-menu__icon"></span>
              <app-mobile-icon name="play" />
              <span>Automations</span>
            </button>
            <button type="button" (click)="openPage('/loops')">
              <span class="projects-menu__icon"></span>
              <app-mobile-icon name="play" />
              <span>Loops</span>
            </button>
            <button type="button" (click)="openPage('/plan-queue')">
              <span class="projects-menu__icon"></span>
              <app-mobile-icon name="history" />
              <span>Plan queue</span>
            </button>
            <button type="button" (click)="openPage('/reviews')">
              <span class="projects-menu__icon"></span>
              <app-mobile-icon name="warning" />
              <span>Reviews</span>
            </button>
            <span class="projects-menu__separator"></span>
            <span class="projects-menu__caption">Pausing on {{ hostName() }} holds new messages until agents resume.</span>
            <button type="button" (click)="togglePause()" [disabled]="!online() || pausePending()">
              <span></span><app-mobile-icon [name]="paused() ? 'play' : 'pause'" />
              <span>{{ pausePending() ? 'Updating…' : paused() ? 'Resume agents' : 'Pause agents' }}</span>
            </button>
            @if (!online()) { <span class="projects-menu__caption">Reconnect to change this.</span> }
          }
        </div>
        </app-mobile-sheet>
      }

      @if (isOwner()) { <app-usage [warningsOnly]="true" /> }
      <div class="inbox-line">
        <button type="button" class="projects-needs-you" (click)="openPage('/inbox')"
          [attr.aria-label]="'Inbox, ' + inbox().total + ' items, ' + inbox().waiting + ' waiting, ' + inbox().finished + ' finished'">
          Inbox
          @if (inbox().waiting) { <strong>{{ inbox().waiting }} waiting</strong> }
          @if (inbox().finished) { <span>{{ inbox().finished }} finished</span> }
          @if (!inbox().total) { <span>0</span> }
        </button>
        @if (mode() === 'project' && !filtering() && visibleGroups().length > 0) {
          <button type="button" class="projects-collapse-all" (click)="toggleAllProjects()">{{ anyProjectExpanded() ? 'Collapse all' : 'Expand all' }}</button>
        }
      </div>
      <div class="projects-heading">
        <div class="projects-state-filter" role="group" aria-label="Filter sessions by state">
          <button
            type="button"
            class="projects-state-filter__button"
            [class.projects-state-filter__button--active]="stateFilter() === 'all'"
            [attr.aria-pressed]="stateFilter() === 'all'"
            (click)="setStateFilter('all')"
          >All</button>
          <button
            type="button"
            class="projects-state-filter__button"
            [class.projects-state-filter__button--active]="stateFilter() === 'active'"
            [attr.aria-pressed]="stateFilter() === 'active'"
            (click)="setStateFilter('active')"
          >Live</button>
          <button type="button" class="projects-state-filter__button"
            [class.projects-state-filter__button--active]="stateFilter() === 'attention'"
            [attr.aria-pressed]="stateFilter() === 'attention'" (click)="setStateFilter('attention')">
            Waiting or failed
          </button>
        </div>
      </div>

      @if (pausePending()) { <p class="projects-feedback" role="status">Waiting for the host to {{ paused() ? 'resume' : 'pause' }} agents…</p> }
      @if (pauseError()) {
        <div class="projects-feedback" role="alert">{{ pauseError() }}
          <button type="button" (click)="togglePause()" [disabled]="!online() || pausePending()">Retry</button>
        </div>
      }
      @if (directoryError()) {
        <div class="projects-feedback" role="status">Recent folders could not be loaded.
          <button type="button" (click)="loadDirectories()" [disabled]="directoryLoading() || !online()">Retry</button>
        </div>
      }
      @if (historyState().status === 'error') {
        <div class="projects-feedback" role="status">Past sessions could not be refreshed.
          <button type="button" (click)="retryHistory()" [disabled]="!online()">Retry</button>
        </div>
      }
      @if (online() && renderedGroups().length === 0 && (directoryLoading() || historyState().status === 'loading')) {
        <p class="projects-feedback" role="status">Loading projects and sessions…</p>
      } @else if (!online() && renderedGroups().length === 0) {
        <div class="mobile-empty-state projects-empty">
          <app-mobile-icon name="host" />
          <h2>Connection unavailable</h2>
          <p>{{ connectionHelp() }}</p>
          <button class="mobile-primary-button" type="button" (click)="toHosts()">Manage computers</button>
        </div>
      } @else {
        @if (!online()) {
          <p id="projects-offline-help" class="projects-offline">{{ offlineBanner() }}</p>
        }

        @if (mode() === 'project') {
          <div class="project-list">
            @for (group of visibleGroups(); track group.project.key) {
              <article
                class="project-group"
                (pointerdown)="beginRowPress()"
                (pointerup)="scheduleRowPressRelease()"
                (pointercancel)="releaseRowPress()"
              >
                <div class="project-row">
                  <button
                    type="button"
                    class="project-disclosure mobile-pressable"
                    (click)="toggleProject(group.project.key); releaseRowPress()"
                    [attr.aria-expanded]="isExpanded(group.project.key)"
                  >
                    <app-mobile-icon name="folder" />
                    <span class="project-identity">
                      <span class="project-name">{{ group.project.name }}</span>
                      @if (projectParentLabel(group, renderedGroups()); as parent) { <span class="project-summary">{{ parent }}</span> }
                      @if (projectSummary(group); as summary) { <span class="project-summary">{{ summary }}</span> }
                    </span>
                    <span class="project-caret" [class.project-caret--open]="isExpanded(group.project.key)">
                      <app-mobile-icon name="chevron-down" />
                    </span>
                  </button>
                  <button type="button" class="project-pin mobile-icon-button" (click)="pins.toggle(hostId(), group.project.key)" [attr.aria-pressed]="pins.has(hostId(), group.project.key)" [attr.aria-label]="pins.has(hostId(), group.project.key) ? 'Unpin ' + group.project.name : 'Pin ' + group.project.name">
                    <app-mobile-icon name="pin" />
                  </button>
                  <button
                    type="button"
                    class="project-compose mobile-icon-button"
                    (click)="newSessionInProject(group.project.path, $event)"
                    [disabled]="!online()"
                    [attr.aria-label]="projectComposeAriaLabel(group.project)"
                    [attr.aria-describedby]="!online() ? 'projects-offline-help' : null"
                  >
                    <app-mobile-icon name="compose" />
                  </button>
                </div>

                @if (isExpanded(group.project.key)) {
                  <div class="project-sessions">
                    @for (session of previewSessions(group); track session.key) {
                      <app-mobile-session-row
                        [row]="session"
                        [nested]="true"
                        [showSubtitle]="mixedModels().has(group.project.key)"
                        (activate)="openSession(session.projectKey, session)"
                      />
                      @if (session.helpers.length) {
                        <app-session-helpers [root]="session" [filterKey]="filterKey()" [showSubtitle]="mixedModels().has(group.project.key)"
                          (open)="openSession($event.projectKey, $event)" />
                      }
                    } @empty {
                      <p class="project-empty">No sessions yet</p>
                    }
                    @if (previewSessions(group).length < group.sessions.length) {
                      <button class="project-show-all" type="button" (click)="showAll(group.project.key); releaseRowPress()">Show all {{ group.sessions.length }} sessions</button>
                    }
                  </div>
                }
              </article>
            } @empty {
              <div class="mobile-empty-state projects-empty">
                <app-mobile-icon name="folder" />
                <h2>{{ projectsEmptyStateTitle(stateFilter(), searchQuery(), mode()) }}</h2>
                @if (filtering()) {
                  <button type="button" class="mobile-primary-button" (click)="setStateFilter('all'); searchQuery.set('')">Show all</button>
                }
                <p>
                  @if (stateFilter() === 'active') {
                    Switch to All to see past and inactive sessions.
                  } @else if (searchQuery().trim()) {
                    Try a project, session, provider, or model name.
                  } @else {
                    Start a session to add work from this host.
                  }
                </p>
              </div>
            }
          </div>
        } @else {
          <div class="chronological-list" (pointerdown)="beginRowPress()" (pointerup)="scheduleRowPressRelease()" (pointercancel)="releaseRowPress()">
            @for (session of chronologicalRows(); track session.key) {
              <app-mobile-session-row [row]="session" (activate)="openSession(session.projectKey, session)" />
            } @empty {
              <div class="mobile-empty-state projects-empty">
                <app-mobile-icon name="history" />
                <h2>{{ projectsEmptyStateTitle(stateFilter(), searchQuery(), mode()) }}</h2>
                @if (filtering()) {
                  <button type="button" class="mobile-primary-button" (click)="setStateFilter('all'); searchQuery.set('')">Show all</button>
                }
                @if (stateFilter() === 'active') {
                  <p>Switch to All to see past and inactive sessions.</p>
                }
              </div>
            }
          </div>
        }
      }

      <div class="mobile-bottom-dock">
        <label class="projects-search">
          <app-mobile-icon name="search" />
          <input
            type="search"
            aria-label="Search sessions"
            placeholder="Search"
            [value]="searchQuery()"
            (input)="updateSearch($event)"
          />
        </label>
        <button
          type="button"
          class="projects-new mobile-primary-button"
          (click)="newSession()"
          [disabled]="!online()"
          [attr.aria-describedby]="!online() ? 'projects-offline-help' : null"
        >
          <app-mobile-icon name="compose" />
          New
        </button>
      </div>
    </section>
  `,
  styleUrls: ['./projects.component.scss'],
})
export class ProjectsComponent implements OnInit {
  private readonly gateway = inject(GatewayClient);
  private readonly hostStore = inject(HostStore);
  private readonly router = inject(Router);
  private readonly browse = inject(MobileBrowseStateStore);
  private readonly needsYou = inject(NeedsYouStore);
  protected readonly pins = inject(PinnedProjectsService);
  private currentHostId = this.hostStore.activeHost()?.id ?? null;
  private readonly saved = this.browse.read('/projects', this.currentHostId);
  private scrollTop = this.saved.scrollTop;
  private readonly restoreScrollPending = signal(true);

  protected readonly state = this.gateway.state;
  protected readonly isOwner = computed(() => isOwnerPhone(this.gateway.snapshot()));
  protected readonly historyState = this.gateway.historyState;
  protected readonly online = this.gateway.online;
  protected readonly mode = signal<OrganizeMode>(this.saved.mode);
  protected readonly stateFilter = signal<SessionStateFilter>(this.saved.filter);
  protected readonly menuOpen = signal(false);
  protected readonly searchQuery = signal(this.saved.query);
  /** Null until the host has answered: they carry the project order, so the list waits for them. */
  protected readonly recentDirs = signal<MobileRecentDirDto[] | null>(this.saved.recentDirs ?? null);
  /** The folders could not be loaded, so the list shows without their order. */
  private readonly foldersUnavailable = signal(false);
  protected readonly expandedProjectKeys = signal<Set<string>>(new Set(this.saved.expandedKeys ?? []));
  protected readonly renderedGroups = signal<ProjectListGroup[]>([]);
  protected readonly rowPressActive = signal(false);
  private readonly pendingGroups = signal<ProjectListGroup[] | null>(null);
  protected readonly showAllKeys = signal(new Set(this.saved.showAllKeys));
  protected readonly pausePending = signal(false);
  protected readonly pauseError = signal<string | null>(null);
  protected readonly directoryLoading = signal(false);
  protected readonly directoryError = signal(false);
  private requestGeneration = 0;
  private pauseGeneration = 0;
  private initialDisclosureApplied = this.saved.expandedKeys !== null;
  private knownProjects = new Set(this.saved.knownProjects ?? this.saved.expandedKeys);
  private rowPressReleaseTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly now = signal(Date.now());
  private readonly freshnessTimer = setInterval(() => this.now.set(Date.now()), 1000);

  private readonly sourceGroups = computed(() => {
    const recentDirs = this.recentDirs() ?? (this.foldersUnavailable() ? [] : null);
    if (!recentDirs || this.gateway.dataHostId() !== (this.hostStore.activeHost()?.id ?? null)) return [];
    return buildProjectGroups(
      this.gateway.snapshot()?.instances ?? [],
      this.gateway.historySessions(),
      recentDirs,
      new Set(this.pins.keysFor(this.hostId())),
    );
  });
  protected readonly visibleGroups = computed(() => orderPinnedGroups(
    filterProjectGroups(this.renderedGroups(), this.searchQuery(), this.stateFilter()),
    this.pins.keysFor(this.hostId()),
  ));
  protected hostId(): string { return this.hostStore.activeHost()?.id ?? ''; }
  protected pullRefresh(): void {
    void this.gateway.refreshSnapshot();
    void this.gateway.loadHistory();
    void this.loadDirectories();
  }
  /** Whether any listed project is open, which decides between Collapse all and Expand all. */
  protected readonly anyProjectExpanded = computed(() =>
    anyExpandedProjectKey(this.expandedProjectKeys(), this.visibleGroups().map((group) => group.project.key)),
  );
  protected readonly chronologicalRows = computed(() => flattenChronologicalSessions(this.visibleGroups()));
  protected readonly filtering = computed(() => !!this.searchQuery().trim() || this.stateFilter() !== 'all');
  protected readonly filterKey = computed(() => this.filtering() ? JSON.stringify([this.hostId(), this.stateFilter(), this.searchQuery()]) : '');
  private readonly collapsedMatches = linkedSignal(() => {
    this.filterKey();
    return new Set<string>();
  });
  private readonly counts = computed(() => {
    const items = this.needsYou.items();
    const waiting = items.filter(item => item.kind !== 'completion').length;
    return { total: items.length, waiting, finished: items.length - waiting };
  });
  private heldInbox = this.counts();
  protected readonly inbox = computed(() => this.rowPressActive() ? this.heldInbox : this.counts());
  protected readonly paused = computed(() => this.gateway.pause().isPaused);
  protected readonly hostName = computed(
    () => this.gateway.snapshot()?.hostName ?? this.hostStore.activeHost()?.name ?? 'Host',
  );
  protected readonly hostSubtitle = computed(() =>
    this.online() ? this.hostName() : `${this.hostName()} · ${connectionLabel(this.state())}`,
  );
  protected readonly connectionHelp = computed(() => connectionHelpText(this.state()));
  protected readonly offlineBanner = computed(() =>
    offlineBannerText(this.state(), this.gateway.lastServerFrameAt(), this.now()),
  );
  protected readonly projectComposeAriaLabel = projectComposeAriaLabel;
  protected readonly projectSummary = projectSummary;
  protected readonly projectParentLabel = projectParentLabel;
  protected readonly projectsEmptyStateTitle = projectsEmptyStateTitle;

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.saveBrowse();
      this.requestGeneration++;
      this.pauseGeneration++;
      if (this.rowPressReleaseTimer) clearTimeout(this.rowPressReleaseTimer);
      clearInterval(this.freshnessTimer);
    });

    effect(() => {
      const hostId = this.hostStore.activeHost()?.id ?? null;
      if (hostId === this.currentHostId) return;
      untracked(() => {
        this.saveBrowse();
        this.currentHostId = hostId;
        const saved = this.browse.read('/projects', hostId);
        this.searchQuery.set(saved.query);
        this.stateFilter.set(saved.filter);
        this.mode.set(saved.mode);
        this.expandedProjectKeys.set(new Set(saved.expandedKeys ?? []));
        this.showAllKeys.set(new Set(saved.showAllKeys));
        this.initialDisclosureApplied = saved.expandedKeys !== null;
        this.knownProjects = new Set(saved.knownProjects ?? saved.expandedKeys);
        this.scrollTop = saved.scrollTop;
        this.restoreScrollPending.set(true);
        this.recentDirs.set(saved.recentDirs ?? null);
        this.foldersUnavailable.set(false);
        this.renderedGroups.set([]);
        this.pendingGroups.set(null);
        this.rowPressActive.set(false);
        this.menuOpen.set(false);
        this.pauseGeneration++;
        this.pausePending.set(false);
        this.pauseError.set(null);
        void this.loadDirectories();
      });
    });

    afterRenderEffect(() => {
      if (!this.restoreScrollPending()) return;
      // Recheck geometry after asynchronous rows have actually rendered.
      this.renderedGroups();
      const loadsPending = this.directoryLoading()
        || this.historyState().status === 'loading'
        || this.state() === 'connecting'
        || (this.online() && !this.gateway.snapshot());
      const scroller = document.scrollingElement ?? document.documentElement;
      const maxScroll = Math.max(0, scroller.scrollHeight - window.innerHeight);
      if (this.scrollTop > maxScroll + 1 && loadsPending) return;
      this.restoreScrollPending.set(false);
      window.scrollTo({ top: this.scrollTop, behavior: 'instant' });
      this.browse.restoreFocus('/projects');
    });

    effect(() => {
      const incoming = this.sourceGroups();
      const next = reconcileProjectGroupUpdate(
        this.renderedGroups(),
        this.pendingGroups(),
        incoming,
        this.rowPressActive(),
      );
      if (next.rendered !== this.renderedGroups()) this.renderedGroups.set(next.rendered);
      if (next.pending !== this.pendingGroups()) this.pendingGroups.set(next.pending);
      // Live rows and history arrive independently. Open a newly populated
      // project once, without undoing an explicit collapse on later snapshots.
      const populated = initialExpandedProjectKeys(next.rendered);
      const added = [...populated].filter(key => !this.knownProjects.has(key));
      if (added.length) {
        this.initialDisclosureApplied = true;
        for (const key of added) this.knownProjects.add(key);
        this.expandedProjectKeys.update(keys => new Set([...keys, ...added]));
      }
    });
  }

  ngOnInit(): Promise<void> { return this.loadDirectories(); }

  protected async loadDirectories(): Promise<void> {
    const generation = ++this.requestGeneration;
    const hostId = this.currentHostId;
    this.directoryLoading.set(true);
    this.directoryError.set(false);
    try {
      const directories = await this.gateway.recentDirs();
      if (generation === this.requestGeneration && hostId === this.hostStore.activeHost()?.id) this.recentDirs.set(directories);
    } catch {
      if (generation === this.requestGeneration) {
        this.directoryError.set(true);
        this.foldersUnavailable.set(true);
      }
    } finally {
      if (generation === this.requestGeneration) this.directoryLoading.set(false);
    }
  }

  protected captureScroll(): void {
    if (!this.restoreScrollPending()) this.scrollTop = window.scrollY;
  }

  protected cancelScrollRestore(): void {
    if (!this.restoreScrollPending()) return;
    this.restoreScrollPending.set(false);
    this.scrollTop = window.scrollY;
  }

  protected onScrollKey(event: KeyboardEvent): void {
    if (!['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key)) return;
    if (event.target instanceof HTMLElement && event.target.closest('input, textarea, select, [contenteditable="true"]')) return;
    this.cancelScrollRestore();
  }

  private saveBrowse(): void {
    this.browse.save('/projects', {
      query: this.searchQuery(), filter: this.stateFilter(), mode: this.mode(),
      knownProjects: [...this.knownProjects],
      expandedKeys: this.initialDisclosureApplied ? [...this.expandedProjectKeys()] : null,
      showAllKeys: [...this.showAllKeys()], scrollTop: this.scrollTop,
      recentDirs: this.recentDirs() ?? undefined,
    }, this.currentHostId);
  }

  protected readonly mixedModels = computed(() => new Set(this.visibleGroups()
    .filter(group => new Set(group.sessions.flatMap(row => [row, ...row.helpers]).map(row => row.subtitle)).size > 1)
    .map(group => group.project.key)));

  protected previewSessions(group: ProjectListGroup) {
    return projectSessionPreview(group, this.searchQuery(), this.filtering() || this.showAllKeys().has(group.project.key));
  }

  protected showAll(key: string): void {
    this.showAllKeys.update((keys) => new Set(keys).add(key));
  }

  protected retryHistory(): void { void this.gateway.loadHistory(); }

  protected isExpanded(key: string): boolean {
    return this.filtering() ? !this.collapsedMatches().has(key) : this.expandedProjectKeys().has(key);
  }

  protected toggleProject(key: string): void {
    if (this.filtering()) {
      this.collapsedMatches.update(keys => toggleExpandedProjectKey(keys, key));
      return;
    }
    this.initialDisclosureApplied = true;
    this.knownProjects.add(key);
    this.expandedProjectKeys.set(toggleExpandedProjectKey(this.expandedProjectKeys(), key));
  }

  /** Closes every listed project, or opens them all when none is open. Projects hidden by a filter keep their state. */
  protected toggleAllProjects(): void {
    this.initialDisclosureApplied = true;
    const keys = this.visibleGroups().map((group) => group.project.key);
    for (const key of keys) this.knownProjects.add(key);
    this.expandedProjectKeys.set(toggleAllExpandedProjectKeys(this.expandedProjectKeys(), keys));
  }

  protected beginRowPress(): void {
    if (this.rowPressReleaseTimer) {
      clearTimeout(this.rowPressReleaseTimer);
      this.rowPressReleaseTimer = null;
    }
    this.heldInbox = this.counts();
    this.rowPressActive.set(true);
  }

  protected scheduleRowPressRelease(): void {
    if (this.rowPressReleaseTimer) return;
    this.rowPressReleaseTimer = setTimeout(() => {
      this.rowPressReleaseTimer = null;
      this.releaseRowPress();
    }, 0);
  }

  protected releaseRowPress(): void {
    if (this.rowPressReleaseTimer) {
      clearTimeout(this.rowPressReleaseTimer);
      this.rowPressReleaseTimer = null;
    }
    this.rowPressActive.set(false);
    this.renderedGroups.set(
      releasePendingProjectGroups(this.renderedGroups(), this.pendingGroups()),
    );
    this.pendingGroups.set(null);
  }

  protected updateSearch(event: Event): void {
    this.searchQuery.set((event.target as HTMLInputElement).value);
  }

  protected setStateFilter(filter: SessionStateFilter): void {
    this.stateFilter.set(filter);
  }

  protected setMode(mode: OrganizeMode): void {
    this.mode.set(mode);
    this.menuOpen.set(false);
  }

  protected async togglePause(): Promise<void> {
    if (this.pausePending() || !this.online()) return;
    const generation = ++this.pauseGeneration;
    const target = !this.paused();
    this.pausePending.set(true);
    this.pauseError.set(null);
    try {
      await this.gateway.setPause(target);
      if (generation === this.pauseGeneration) this.menuOpen.set(false);
    } catch {
      if (generation !== this.pauseGeneration) return;
      this.menuOpen.set(false);
      this.pauseError.set(`Could not ${target ? 'pause' : 'resume'} agents. Check the host connection and try again.`);
    } finally {
      if (generation === this.pauseGeneration) this.pausePending.set(false);
    }
  }

  protected toHosts(): void {
    this.menuOpen.set(false);
    void this.router.navigate(['/']);
  }

  protected openPage(path: '/inbox' | '/history' | '/automations' | '/loops' | '/plan-queue' | '/reviews'): void {
    this.menuOpen.set(false);
    void this.router.navigate([path]);
  }

  protected openSession(projectKey: string, session: MobileSessionRowView): void {
    this.releaseRowPress();
    this.saveBrowse();
    this.browse.rememberFocus('/projects', (session.live ? 'live:' : 'history:') + session.id);
    void this.router.navigate(sessionTargetRoute(projectKey, session), { state: this.browse.navigationState('/projects') });
  }

  protected newSessionInProject(path: string, event: Event): void {
    this.releaseRowPress();
    event.stopPropagation();
    this.navigateToNewSession(newSessionNavigation(path || undefined));
  }

  protected newSession(): void {
    this.navigateToNewSession(newSessionNavigation());
  }

  private navigateToNewSession(target: NavigationTarget): void {
    const state = {
      ...this.browse.navigationState('/projects'),
      ...newSessionPresetState(this.currentHostId, target.queryParams?.dir),
    };
    if (target.queryParams) {
      void this.router.navigate(target.commands, { queryParams: target.queryParams, state });
      return;
    }
    void this.router.navigate(target.commands, { state });
  }
}
