/** Project-grouped session rail. */
import { contextMenuOpenedByKeyboard, groupSessionCopyActions } from './session-menu-groups';
import { sessionRailReveal } from './session-rail-reveal';
import { watcherMenuItems } from './session-watcher-menu';
import { SessionWatcherStore } from '../../core/state/session-watcher.store';
import { SettingsStore } from '../../core/state/settings.store';
import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  HostListener,
  OnDestroy,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { CdkDragDrop, DragDropModule, moveItemInArray } from '@angular/cdk/drag-drop';
import { ScrollingModule } from '@angular/cdk/scrolling';
import { InstanceStore, type Instance } from '../../core/state/instance.store';
import { TerminateConfirmStore } from '../../shared/terminate-confirm/terminate-confirm.store';
import type { OutputMessage } from '../../core/state/instance/instance.types';
import { HistoryStore } from '../../core/state/history.store';
import { LoopStore } from '../../core/state/loop.store';
import { RemoteNodeStore } from '../../core/state/remote-node.store';
import { RecentDirectoriesIpcService } from '../../core/services/ipc/recent-directories-ipc.service';
import { FileIpcService } from '../../core/services/ipc/file-ipc.service';
import { HistoryIpcService } from '../../core/services/ipc/history-ipc.service';
import { InstanceRowComponent } from './instance-row.component';
import { HistorySideChatBadgeComponent } from '../history/history-side-chat-badge.component';
import { InstanceListLoadFailureComponent } from './instance-list-load-failure.component';
import { HiddenSessionMatchesComponent } from './hidden-session-matches.component';
import { PlanQueueStageRowsComponent } from './plan-queue-stage-rows.component';
import { SessionAttentionTabsComponent } from './session-attention-tabs.component';
import { CopilotProjectRoutingMenuComponent } from './copilot-project-routing-menu.component';
import { ContextMenuComponent, type ContextMenuItem } from '../../shared/components/context-menu/context-menu.component';
import { PromptModalComponent } from '../../shared/components/prompt-modal/prompt-modal.component';
import type { ConversationHistoryEntry } from '../../../../shared/types/history.types';
import type { RecentDirectoryEntry } from '../../../../shared/types/recent-directories.types';
import { NewSessionDraftService } from '../../core/services/new-session-draft.service';
import { ComposerFocusService } from '../../core/services/composer-focus.service';
import { ChatStore } from '../../core/state/chat.store';
import { HistoryRailService, type HistoryProviderVisual } from './history-rail.service';
import {
  type HistoryTimeWindow,
  type HistoryVisibilityMode,
  isNativeImportedHistoryEntry,
} from './history-rail-filtering';
import { VisibleInstanceResolver } from '../../core/services/visible-instance-resolver.service';
import { CLIPBOARD_SERVICE } from '../../core/services/clipboard.service';
import { ProjectRailBuilderService, type ProjectRailBuildInput } from './project-rail-builder.service';
import { ProjectRailPathService } from './project-rail-path.service';
import { CrossSessionMessagingStore } from '../../core/state/instance/cross-session-messaging.store';
import { UndoService } from '../../core/services/undo.service';
import { archiveWithUndo, removeProjectWithUndo } from './instance-list-undo';
import { ToastService } from '../../core/services/toast.service';
import { getOrderedRootIds, getProjectKeysWithOpenSessions } from './project-rail-tree.utils';
import {
  getInstanceThreadId,
  type HierarchicalHistoryItem,
  type HierarchicalInstance,
  type HistorySortMode,
  type ProjectGroup,
  type ProjectPathGroupIndex,
  type RailChangeSummary,
} from './instance-list.types';
import {
  loadFilterText,
  loadHistoryTimeWindow,
  loadHistoryVisibilityMode,
  loadLocationFilter,
  loadOrder,
  loadShowEmptyProjects,
  loadShowHiddenAutomations,
  loadSortMode,
  loadStatusFilter,
  parseHistoryTimeWindow,
  saveFilterText,
  saveHistoryTimeWindow,
  saveHistoryVisibilityMode,
  saveLocationFilter,
  saveOrder,
  saveShowEmptyProjects,
  saveShowHiddenAutomations,
  saveSortMode,
  saveStatusFilter,
} from './instance-list-preferences';
import { getSystemFileManagerLabel } from '../instance-detail/output-stream.utils';
import { getHistoryPreviewInstanceId } from '../instance-detail/instance-detail-history-preview.utils';
import { computeProjectMenuPosition, type ProjectMenuPosition } from './project-menu-position';
import { copyFor } from '../../shared/tooltip/tooltip-copy';
import { AioTooltipDirective } from '../../shared/tooltip/aio-tooltip.directive';
@Component({
  selector: 'app-instance-list',
  standalone: true,
  imports: [NgTemplateOutlet, ScrollingModule, InstanceRowComponent, HistorySideChatBadgeComponent, InstanceListLoadFailureComponent, HiddenSessionMatchesComponent, PlanQueueStageRowsComponent, SessionAttentionTabsComponent, DragDropModule, ContextMenuComponent, PromptModalComponent, CopilotProjectRoutingMenuComponent, AioTooltipDirective],
  templateUrl: './instance-list.component.html',
  styleUrl: './instance-list.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class InstanceListComponent implements OnDestroy {
  protected readonly copy = copyFor;
  private host = inject(ElementRef<HTMLElement>);
  private store = inject(InstanceStore);
  private terminateConfirm = inject(TerminateConfirmStore);
  private historyStore = inject(HistoryStore);
  private loopStore = inject(LoopStore);
  private recentDirectoriesService = inject(RecentDirectoriesIpcService);
  private fileIpc = inject(FileIpcService);
  private historyIpc = inject(HistoryIpcService);
  protected readonly remoteNodeStore = inject(RemoteNodeStore);
  protected readonly historyRail = inject(HistoryRailService);
  private newSessionDraft = inject(NewSessionDraftService);
  private composerFocus = inject(ComposerFocusService);
  private chatStore = inject(ChatStore);
  private projectRailBuilder = inject(ProjectRailBuilderService);
  private projectRailPaths = inject(ProjectRailPathService);
  private visibleInstanceResolver = inject(VisibleInstanceResolver);
  private clipboard = inject(CLIPBOARD_SERVICE);
  private crossSessionMessaging = inject(CrossSessionMessagingStore);
  private toast = inject(ToastService);
  private sessionWatcher = inject(SessionWatcherStore);
  private settingsStore = inject(SettingsStore);
  private undo = inject(UndoService);

  filterInput = signal(loadFilterText());
  filterText = signal(loadFilterText());
  statusFilter = signal<string>(loadStatusFilter());
  locationFilter = signal<'all' | 'local' | 'remote'>(loadLocationFilter());
  filtersOpen = signal(false);
  collapsedIds = signal<Set<string>>(new Set());
  collapsedHistoryParentIds = signal<Set<string>>(new Set());
  collapsedProjectKeys = signal<Set<string>>(new Set());
  rootInstanceOrder = signal<string[]>(loadOrder());
  recentDirectories = signal<RecentDirectoryEntry[]>([]);
  private recentDirectoriesLoaded = signal(false); // before this, the sync effect sees every project as missing
  historySortMode = signal<HistorySortMode>(loadSortMode());
  historyVisibilityMode = signal<HistoryVisibilityMode>(loadHistoryVisibilityMode());
  historyTimeWindow = signal<HistoryTimeWindow>(loadHistoryTimeWindow());
  showEmptyProjects = signal<boolean>(loadShowEmptyProjects());
  showHiddenAutomations = signal<boolean>(loadShowHiddenAutomations());
  /** "Show them" beside a search: hidden sessions show until the search is cleared, and the saved choice stays as it was. */
  protected revealHiddenMatches = signal(false);
  protected hiddenSessionsShown = computed(() => this.showHiddenAutomations() || this.revealHiddenMatches());
  /** Projects with an open session can't be removed: the session, then its history, puts them back. */
  private readonly projectKeysWithOpenSessions = computed(() => getProjectKeysWithOpenSessions(
    this.store.instances(), this.hiddenSessionsShown(),
    (instance) => this.projectRailPaths.getProjectKey(this.projectRailPaths.getInstanceProjectPath(instance))));
  openProjectMenuKey = signal<string | null>(null);
  preferredEditorLabel = signal('Editor');
  lastVisitedHistoryThreadId = signal<string | null>(null);
  protected contextMenuVisible = signal(false);
  protected contextMenuX = signal(0);
  protected contextMenuY = signal(0);
  protected contextMenuItems = signal<ContextMenuItem[]>([]);
  /** True when the Menu key or Shift+F10 opened the menu, so focus moves into it and returns to the row on close. */
  protected contextMenuFocusOnOpen = signal(false);
  private contextMenuOpener: HTMLElement | null = null;
  /**
   * LT-631: `.project-menu` used to be `position: absolute` inside
   * `.project-menu-anchor`, so the scrolling `.instance-viewport` ancestor
   * clipped the bottom of any menu taller than the viewport's own visible
   * (unscrolled) clip box — routinely shorter than the menu's 420px cap.
   * `position: fixed`, anchored from this viewport-relative rect, escapes
   * that clip; `openUpward`/`maxHeight` keep it fully on screen instead.
   */
  protected projectMenuPosition = signal<ProjectMenuPosition | null>(null);
  selectedId = this.store.selectedInstanceId;
  /**
   * Set of instance ids that currently have a non-terminal Loop Mode run.
   * Each row reads `loopingInstanceIds().has(item.instance.id)` from the
   * template — one Set lookup per row, no extra computeds allocated.
   *
   * NOTE: chats started from `chat-detail` are keyed by chat id, while
   * chats started from `instance-detail` are keyed by instance id. The
   * project rail surfaces instances, so only the latter naturally line up;
   * that's the right behaviour here — a loop attached to a free-standing
   * chat record (no live instance) has no row to decorate.
   */
  loopingInstanceIds = this.loopStore.runningChatIds;
  hasActiveFilters = computed(() =>
    this.statusFilter() !== 'all'
      || this.locationFilter() !== 'all'
      || this.historySortMode() !== 'last-interacted'
      || this.historyVisibilityMode() !== 'relevant'
      || this.historyTimeWindow() !== 'all'
      || this.showEmptyProjects()
      || this.showHiddenAutomations()
  );
  readonly systemFileManagerLabel = getSystemFileManagerLabel();
  private projectMenuTrigger: HTMLButtonElement | null = null;
  private restoreSelectionRequestId = 0;
  private filterDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  private static readonly FILTER_DEBOUNCE_MS = 250;

  // Attention and state filters hide rows without changing persisted ordering.
  // Both reorder handlers reshuffle visible entries within their existing slots,
  // leaving hidden entries in place, so dragging stays enabled under these filters.
  isDragDisabled = computed(() =>
    this.filterInput().length > 0 ||
      this.locationFilter() !== 'all'
  );
  isProjectDragDisabled = computed(() =>
    this.filterInput().length > 0 ||
      this.locationFilter() !== 'all' ||
      this.openProjectMenuKey() !== null
  );

  private readonly revealSelection = sessionRailReveal(this);
  protected railInput = computed<ProjectRailBuildInput>(() => {
    this.newSessionDraft.revision();
    return {
      instances: this.store.instances(),
      historyEntries: this.historyStore.entries(),
      recentDirectories: this.recentDirectories(),
      filter: this.filterText(),
      status: this.statusFilter(),
      location: this.locationFilter(),
      historyVisibility: this.historyVisibilityMode(),
      historyTimeWindow: this.historyTimeWindow(),
      revealSelection: this.revealSelection(),
      selectedId: this.selectedId(),
      selectedHistoryEntryId: this.historyStore.previewEntryId(),
      collapsed: this.collapsedIds(),
      collapsedProjects: this.collapsedProjectKeys(),
      collapsedHistoryParentIds: this.collapsedHistoryParentIds(),
      historySortMode: this.historySortMode(),
      rootInstanceOrder: this.rootInstanceOrder(),
      showEmptyProjects: this.showEmptyProjects(),
      showHiddenAutomations: this.hiddenSessionsShown(),
    };
  });
  projectGroups = computed(() => this.projectRailBuilder.buildProjectGroups(this.railInput()));

  constructor() {
    this.visibleInstanceResolver.setProjectGroupsSource(this.projectGroups);
    void this.historyStore.loadHistory();
    void this.loadRecentDirectories();
    // Subscribe to loop IPC events so the rail can show the loop spinner
    // for sessions that aren't currently selected. ensureWired is
    // idempotent — safe to call from multiple components.
    this.loopStore.ensureWired();

    effect(() => {
      const selected = this.store.selectedInstance();
      if (!selected) {
        return;
      }

      this.lastVisitedHistoryThreadId.set(getInstanceThreadId(selected));

      const projectKey = this.projectRailPaths.getProjectKey(
        this.projectRailPaths.getInstanceProjectPath(selected),
      );
      this.collapsedProjectKeys.update((current) => {
        if (!current.has(projectKey)) {
          return current;
        }

        const next = new Set(current);
        next.delete(projectKey);
        return next;
      });

      this.expandSelectedParents();
    });

    let previousRootIds = new Set<string>();
    effect(() => {
      const currentRootIds = new Set(this.store.rootInstances().map((instance) => instance.id));
      const removedRoot = previousRootIds.size > 0 &&
        Array.from(previousRootIds).some((id) => !currentRootIds.has(id));
      const historyEntries = this.historyStore.entries();
      const knownRecentDirectories = new Set(
        untracked(() => this.recentDirectories()).map((entry) => this.projectRailPaths.getProjectKey(entry.path))
      );
      const missingDirectories: { path: string; nodeId?: string }[] = [];

      previousRootIds = currentRootIds;

      // Sync live workspaces into the persisted recent-project index.
      for (const instance of this.store.rootInstances()) {
        const workingDirectory = this.projectRailPaths.getInstanceProjectPath(instance)?.trim();
        if (workingDirectory && !knownRecentDirectories.has(this.projectRailPaths.getProjectKey(workingDirectory))) {
          knownRecentDirectories.add(this.projectRailPaths.getProjectKey(workingDirectory));
          const nodeId = this.projectRailPaths.getInstanceProjectNodeId(instance);
          missingDirectories.push({ path: workingDirectory, ...(nodeId ? { nodeId } : {}) });
        }
      }
      for (const entry of historyEntries) {
        if (entry.parentId || isNativeImportedHistoryEntry(entry)) {
          continue;
        }

        const workingDirectory = this.projectRailPaths.getSessionProjectPath(entry.workingDirectory)?.trim();
        if (workingDirectory && !knownRecentDirectories.has(this.projectRailPaths.getProjectKey(workingDirectory))) {
          knownRecentDirectories.add(this.projectRailPaths.getProjectKey(workingDirectory));
          missingDirectories.push({
            path: workingDirectory,
            ...(entry.executionLocation?.type === 'remote'
              ? { nodeId: entry.executionLocation.nodeId }
              : {}),
          });
        }
      }
      if (this.recentDirectoriesLoaded() && missingDirectories.length > 0) {
        void this.syncRecentDirectories(missingDirectories);
      }

      if (removedRoot) {
        void this.historyStore.loadHistory();
      }
    });

    effect(() => {
      const historyEntries = this.historyStore.entries();
      if (historyEntries.length === 0) {
        return;
      }

      const liveThreadIds = new Set(
        this.store.instances()
          .map((instance) => getInstanceThreadId(instance))
          .filter((threadId): threadId is string => threadId.trim().length > 0)
      );
      const latestHistoryEntries = this.getLatestHistoryEntriesByThread(historyEntries);
      const lastVisitedThreadId = this.lastVisitedHistoryThreadId();
      const seenEntries = Array.from(latestHistoryEntries.values()).filter((entry) => {
        const threadId = this.historyRail.getHistoryThreadId(entry);
        return liveThreadIds.has(threadId) || threadId === lastVisitedThreadId;
      });

      this.historyRail.markHistoryEntriesSeen(seenEntries);
    });
  }

  onFilterChange(event: Event): void {
    const input = event.target as HTMLInputElement;
    this.setFilterText(input.value);
    this.closeProjectMenu({ restoreFocus: false });
  }

  setFilterText(value: string): void {
    this.filterInput.set(value);
    saveFilterText(value);
    if (this.filterDebounceTimer) {
      clearTimeout(this.filterDebounceTimer);
    }
    this.filterDebounceTimer = setTimeout(() => {
      this.filterDebounceTimer = null;
      this.filterText.set(value);
      if (!value.trim()) this.revealHiddenMatches.set(false);
    }, InstanceListComponent.FILTER_DEBOUNCE_MS);
  }

  ngOnDestroy(): void {
    if (this.filterDebounceTimer) {
      clearTimeout(this.filterDebounceTimer);
      this.filterDebounceTimer = null;
    }
    this.visibleInstanceResolver.clearProjectGroupsSource(this.projectGroups);
  }

  setStatusFilter(value: string): void {
    this.statusFilter.set(value);
    saveStatusFilter(value);
    this.closeProjectMenu({ restoreFocus: false });
  }

  onLocationFilterChange(event: Event): void {
    const value = (event.target as HTMLSelectElement).value as 'all' | 'local' | 'remote';
    this.locationFilter.set(value);
    saveLocationFilter(value);
  }

  onSortModeChange(event: Event): void {
    const select = event.target as HTMLSelectElement;
    const value = select.value === 'created' ? 'created' : 'last-interacted';
    this.historySortMode.set(value);
    saveSortMode(value);
    this.closeProjectMenu({ restoreFocus: false });
  }

  onHistoryVisibilityModeChange(event: Event): void {
    const select = event.target as HTMLSelectElement;
    const value: HistoryVisibilityMode = select.value === 'all' ? 'all' : 'relevant';
    this.historyVisibilityMode.set(value);
    saveHistoryVisibilityMode(value);
    this.closeProjectMenu({ restoreFocus: false });
  }

  onHistoryTimeWindowChange(event: Event): void {
    const select = event.target as HTMLSelectElement;
    const value = parseHistoryTimeWindow(select.value);
    this.historyTimeWindow.set(value);
    saveHistoryTimeWindow(value);
    this.closeProjectMenu({ restoreFocus: false });
  }

  onShowEmptyProjectsChange(event: Event): void {
    const value = (event.target as HTMLInputElement).checked;
    this.showEmptyProjects.set(value);
    saveShowEmptyProjects(value);
  }

  onShowHiddenAutomationsChange(event: Event): void {
    const value = (event.target as HTMLInputElement).checked;
    this.showHiddenAutomations.set(value);
    this.revealHiddenMatches.set(false);
    saveShowHiddenAutomations(value);
  }

  onSelectInstance(instanceId: string): void {
    this.closeProjectMenu({ restoreFocus: false });
    this.historyStore.clearSelection();
    this.store.setSelectedInstance(instanceId);
    this.composerFocus.request(instanceId);
  }

  /**
   * Decision 16(b) — closing a session stops the agent and loses whatever it has
   * not written to disk, and it was one click with only a hover tooltip as
   * warning. (The thread itself is archived to history and, on a provider with
   * native resume, can be reopened — which is why the prompt no longer claims
   * the session "cannot be resumed".) The confirmation itself
   * lives in `TerminateConfirmStore` so that every entry point shares it: it was
   * local state here, which left the Cmd+W `close-instance` action terminating
   * without any prompt at all.
   */
  onTerminateInstance(instanceId: string): void {
    this.terminateConfirm.request(instanceId);
  }

  onRestartInstance(instanceId: string): void {
    this.store.restartInstance(instanceId);
  }

  expandSelectedParents(): void {
    this.collapsedIds.update(current => {
      let parentId = this.store.selectedInstance()?.parentId;
      if (!parentId) return current;
      const instances = this.store.instancesMap();
      const next = new Set(current);
      while (parentId) {
        next.delete(parentId);
        parentId = instances.get(parentId)?.parentId;
      }
      return next.size === current.size ? current : next;
    });
  }

  onToggleExpand(instanceId: string): void {
    this.collapsedIds.update((current) => {
      const next = new Set(current);
      if (next.has(instanceId)) {
        next.delete(instanceId);
      } else {
        next.add(instanceId);
      }
      return next;
    });
  }

  async onInstanceContextMenu(payload: {
    event: MouseEvent;
    instance: Instance;
    displayTitle: string;
  }): Promise<void> {
    this.closeProjectMenu({ restoreFocus: false });
    this.store.setSelectedInstance(payload.instance.id);
    await this.ensurePreferredEditorLoaded();
    this.showContextMenu(payload.event, this.buildLiveInstanceContextMenuItems(
      payload.instance,
      payload.displayTitle
    ));
  }

  async onHistoryContextMenu(event: MouseEvent, entry: ConversationHistoryEntry): Promise<void> {
    event.preventDefault();
    event.stopPropagation();
    this.closeProjectMenu({ restoreFocus: false });
    await this.ensurePreferredEditorLoaded();
    this.showContextMenu(event, this.buildHistoryContextMenuItems(entry));
  }

  protected closeContextMenu(): void {
    this.contextMenuVisible.set(false);
    this.contextMenuItems.set([]);
    const opener = this.contextMenuOpener;
    this.contextMenuOpener = null;
    opener?.focus();
  }

  private showContextMenu(event: MouseEvent, items: ContextMenuItem[]): void {
    if (items.length === 0) {
      this.closeContextMenu();
      return;
    }

    const byKeyboard = contextMenuOpenedByKeyboard(event);
    this.contextMenuOpener = byKeyboard && document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.contextMenuFocusOnOpen.set(byKeyboard);
    this.contextMenuX.set(event.clientX);
    this.contextMenuY.set(event.clientY);
    this.contextMenuItems.set(items);
    this.contextMenuVisible.set(true);
  }

  private buildLiveInstanceContextMenuItems(
    instance: Instance,
    displayTitle: string
  ): ContextMenuItem[] {
    const workingDirectory = instance.workingDirectory.trim();
    const canOpenWorkingDirectory = workingDirectory.length > 0 && instance.executionLocation?.type !== 'remote';
    const renderedItem = this.projectGroups()
      .flatMap((group) => group.liveItems)
      .find((item) => item.instance.id === instance.id);
    const hasChildren = (renderedItem?.childrenCount ?? instance.childrenIds.length) > 0;
    const isCollapsed = this.collapsedIds().has(instance.id);

    const items: ContextMenuItem[] = [
      {
        id: 'select-session',
        label: 'Select session',
        disabledReason: this.selectedId() === instance.id ? 'This session is already selected.' : undefined,
        action: () => this.store.setSelectedInstance(instance.id),
      },
      {
        id: 'rename-session',
        label: 'Rename session',
        action: () => void this.renameLiveInstance(instance, displayTitle),
      },
      {
        id: 'message-session',
        label: 'Message this session…',
        disabledReason: !this.selectedId() ? 'Select the sending session first.'
          : this.selectedId() === instance.id ? 'Choose a different session to message.' : undefined,
        action: () => this.openCrossSessionMessageModal(instance, displayTitle),
      },
      ...watcherMenuItems(instance, this.settingsStore.get('keepSessionsGoing'), (id, muted) => void this.setSessionMuted(id, muted)),
      {
        id: 'restart-session',
        label: instance.status === 'initializing' ? 'Starting session…' : 'Restart and resume',
        disabled: instance.status === 'initializing',
        action: () => void this.store.restartInstance(instance.id),
      },
      {
        id: 'restart-session-fresh',
        label: instance.status === 'initializing' ? 'Starting session before fresh restart…' : 'Restart (fresh context)',
        disabled: instance.status === 'initializing',
        action: () => void this.store.restartFreshInstance(instance.id),
      },
    ];

    items.push({
      id: 'create-child-session',
      label: 'Create child session',
      action: () => void this.store.createChildInstance(instance.id),
    });

    if (hasChildren) {
      items.push({
        id: 'toggle-children',
        label: isCollapsed ? 'Expand children' : 'Collapse children',
        action: () => this.onToggleExpand(instance.id),
      });
    }

    items.push(
      {
        id: 'copy-transcript',
        label: 'Copy transcript as Markdown',
        divider: true,
        action: () => void this.copyLiveTranscript(instance.id),
      },
      {
        id: 'copy-session-id',
        label: 'Copy session ID',
        // `instance.id` is the app-level identity used everywhere else (logs, IPC,
        // `instanceId` fields) — not the deprecated `sessionId` alias, which is
        // actually the CLI provider's own native session handle and isn't
        // traceable against anything Harness itself tracks.
        action: () => void this.copyTextToClipboard(instance.id),
      }
    );

    if (instance.providerSessionId) {
      items.push({
        id: 'copy-provider-session-id',
        label: 'Copy provider session ID',
        action: () => void this.copyTextToClipboard(instance.providerSessionId),
      });
    }

    const threadId = getInstanceThreadId(instance);
    if (threadId && threadId !== instance.id) {
      items.push({
        id: 'copy-thread-id',
        label: 'Copy session ID',
        action: () => void this.copyTextToClipboard(threadId),
      });
    }

    if (workingDirectory) {
      items.push({
        id: 'copy-working-directory',
        label: 'Copy working directory',
        action: () => void this.copyTextToClipboard(workingDirectory),
      });
    }

    if (canOpenWorkingDirectory) {
      items.push(
        {
          id: 'open-finder',
          label: `Open in ${this.systemFileManagerLabel}`,
          divider: true,
          action: () => void this.fileIpc.openPath(workingDirectory),
        },
        {
          id: 'open-editor',
          label: `Open in ${this.preferredEditorLabel()}`,
          action: () => void this.fileIpc.editorOpenDirectory(workingDirectory),
        }
      );
    }

    items.push({
      id: 'terminate-session',
      label: 'Close session',
      divider: true,
      danger: true,
      // Decision 16(b): route through the SAME confirmation as the row button.
      // This path was missed when the dialog landed, so right-click → Terminate
      // still killed a session instantly with no warning at all.
      action: () => this.onTerminateInstance(instance.id),
    });

    return groupSessionCopyActions(items);
  }

  private async setSessionMuted(instanceId: string, muted: boolean): Promise<void> {
    const error = await this.sessionWatcher.setMuted(instanceId, muted);
    if (error) this.toast.show(error, 'error');
  }

  private buildHistoryContextMenuItems(entry: ConversationHistoryEntry): ContextMenuItem[] {
    const workingDirectory = entry.workingDirectory.trim();
    const canOpenWorkingDirectory = workingDirectory.length > 0 && entry.executionLocation?.type !== 'remote';
    const threadId = this.historyRail.getHistoryThreadId(entry);
    const isPinned = this.isPinnedHistory(entry.id);
    const isRestoring = this.isRestoringHistory(entry.id);

    const items: ContextMenuItem[] = [
      {
        id: 'restore-thread',
        label: isRestoring ? 'Restoring session…' : 'Restore session',
        disabled: isRestoring,
        action: () => void this.onRestoreHistory(entry.id),
      },
      {
        id: 'pin-thread',
        label: isPinned ? 'Unpin session' : 'Pin session',
        action: () => this.historyRail.togglePinnedHistoryId(entry.id),
      },
      {
        id: 'copy-thread-id',
        label: 'Copy session ID',
        divider: true,
        action: () => void this.copyTextToClipboard(threadId),
      },
      {
        id: 'copy-session-id',
        label: 'Copy session ID',
        // `originalInstanceId` is the app-level identity this history entry was
        // archived from — not `entry.sessionId`, which is the CLI provider's own
        // native session handle (see the live-instance menu for the same fix).
        action: () => void this.copyTextToClipboard(entry.originalInstanceId),
      },
      {
        id: 'copy-provider-session-id',
        label: 'Copy provider session ID',
        action: () => void this.copyTextToClipboard(entry.sessionId),
      },
    ];

    if (workingDirectory) {
      items.push({
        id: 'copy-working-directory',
        label: 'Copy working directory',
        action: () => void this.copyTextToClipboard(workingDirectory),
      });
    }

    if (canOpenWorkingDirectory) {
      items.push(
        {
          id: 'open-finder',
          label: `Open in ${this.systemFileManagerLabel}`,
          divider: true,
          action: () => void this.fileIpc.openPath(workingDirectory),
        },
        {
          id: 'open-editor',
          label: `Open in ${this.preferredEditorLabel()}`,
          action: () => void this.fileIpc.editorOpenDirectory(workingDirectory),
        }
      );
    }

    items.push({
      id: 'archive-thread',
      label: 'Archive session',
      divider: true,
      danger: true,
      action: () => void this.archiveWithUndo(entry),
    });

    return items;
  }

  // ── Rename modal (window.prompt is a no-op in the sandboxed renderer) ──
  protected renameModalOpen = signal(false);
  protected renameInitial = signal('');
  private renameTargetId: string | null = null;
  private renameOriginal = '';

  private renameLiveInstance(instance: Instance, displayTitle: string): void {
    this.renameTargetId = instance.id;
    this.renameOriginal = displayTitle;
    this.renameInitial.set(displayTitle);
    this.renameModalOpen.set(true);
  }

  protected async onRenameSubmitted(name: string): Promise<void> {
    this.renameModalOpen.set(false);
    const targetId = this.renameTargetId;
    const nextName = name.trim();
    this.renameTargetId = null;
    if (!targetId || !nextName || nextName === this.renameOriginal) return;
    await this.store.renameInstance(targetId, nextName);
  }

  protected onRenameCancelled(): void {
    this.renameModalOpen.set(false);
    this.renameTargetId = null;
  }

  // Send from the selected session to the one James right-clicked.
  // Delivery goes straight through IPC without an agent call.
  protected crossSessionMessageModalOpen = signal(false);
  protected crossSessionMessageTargetLabel = signal('');
  private crossSessionMessageTargetId: string | null = null;

  private openCrossSessionMessageModal(instance: Instance, displayTitle: string): void {
    const sourceId = this.selectedId();
    if (!sourceId || sourceId === instance.id) return;
    this.crossSessionMessageTargetId = instance.id;
    this.crossSessionMessageTargetLabel.set(displayTitle);
    this.crossSessionMessageModalOpen.set(true);
  }

  protected async onCrossSessionMessageSubmitted(message: string): Promise<void> {
    this.crossSessionMessageModalOpen.set(false);
    const sourceId = this.selectedId();
    const targetId = this.crossSessionMessageTargetId;
    this.crossSessionMessageTargetId = null;
    const trimmed = message.trim();
    if (!sourceId || !targetId || !trimmed) return;

    const result = await this.crossSessionMessaging.send(sourceId, targetId, trimmed);
    if (result.outcome === 'delivered') {
      this.toast.show(`Message sent to ${this.crossSessionMessageTargetLabel()}`, 'success');
    } else {
      this.toast.show(`Message not delivered: ${this.describeCrossSessionOutcome(result)}`, 'error');
    }
  }

  protected onCrossSessionMessageCancelled(): void {
    this.crossSessionMessageModalOpen.set(false);
    this.crossSessionMessageTargetId = null;
  }

  private describeCrossSessionOutcome(
    result: Awaited<ReturnType<CrossSessionMessagingStore['send']>>
  ): string {
    switch (result.outcome) {
      case 'error':
        return result.message;
      case 'rejected':
        return result.reason.replaceAll('-', ' ');
      case 'not-found':
        return `no session matches "${result.targetNameOrId}"`;
      case 'ambiguous':
        return `"${result.targetNameOrId}" matches multiple sessions`;
      default:
        return 'unknown error';
    }
  }

  private async copyLiveTranscript(instanceId: string): Promise<void> {
    const response = await this.historyIpc.copySessionToClipboard(instanceId, 'markdown');
    if (!response.success) {
      console.error('Failed to copy transcript:', response.error?.message ?? 'Unknown error');
    }
  }

  private async copyTextToClipboard(text: string): Promise<void> {
    if (!text.trim()) {
      return;
    }

    const result = await this.clipboard.copyText(text, { label: 'session value' });
    if (!result.ok) {
      console.error('Failed to copy to clipboard:', result.reason, result.cause);
    }
  }

  toggleProjectGroup(projectKey: string): void {
    this.closeProjectMenu({ restoreFocus: false });
    this.collapsedProjectKeys.update((current) => {
      const next = new Set(current);
      if (next.has(projectKey)) {
        next.delete(projectKey);
      } else {
        next.add(projectKey);
      }
      return next;
    });
  }

  async toggleProjectPinned(group: ProjectGroup, event: Event): Promise<void> {
    event.preventDefault();
    event.stopPropagation();
    if (!group.path) {
      return;
    }

    const nextPinnedState = !group.isPinned;
    let updated = await this.recentDirectoriesService.pinDirectory(group.path, nextPinnedState);
    if (!updated) {
      await this.recentDirectoriesService.addDirectory(group.path);
      updated = await this.recentDirectoriesService.pinDirectory(group.path, nextPinnedState);
    }
    if (updated) {
      await this.loadRecentDirectories();
    }
    this.closeProjectMenu();
  }

  async toggleProjectMenu(projectKey: string, event: Event): Promise<void> {
    event.preventDefault();
    event.stopPropagation();
    this.projectMenuTrigger = event.currentTarget instanceof HTMLButtonElement
      ? event.currentTarget
      : null;

    if (this.openProjectMenuKey() === projectKey) {
      this.closeProjectMenu();
      return;
    }

    await this.ensurePreferredEditorLoaded();
    this.openProjectMenuKey.set(projectKey);
    this.repositionOpenProjectMenu();
    requestAnimationFrame(() => {
      const firstMenuItem = this.host.nativeElement.querySelector('.project-menu .project-menu-item');
      if (firstMenuItem instanceof HTMLButtonElement) {
        firstMenuItem.focus({ preventScroll: true });
      }
    });
  }

  /**
   * Recomputes `.project-menu`'s fixed position from its trigger's current
   * `getBoundingClientRect()`. Called on open, on window resize, and (with
   * the menu already closed) it is a no-op — there is no trigger to measure.
   */
  private repositionOpenProjectMenu(): void {
    if (!this.openProjectMenuKey() || !this.projectMenuTrigger) {
      return;
    }
    const rect = this.projectMenuTrigger.getBoundingClientRect();
    this.projectMenuPosition.set(
      computeProjectMenuPosition(rect, { width: window.innerWidth, height: window.innerHeight })
    );
  }

  @HostListener('window:resize')
  onWindowResizeForProjectMenu(): void {
    this.repositionOpenProjectMenu();
  }

  /**
   * The menu is `position: fixed`, so it no longer tracks its trigger while
   * `.instance-viewport` scrolls underneath it. Closing on scroll avoids a
   * menu left floating over the wrong row. `overscroll-behavior: contain` on
   * `.project-menu` keeps the menu's own internal scroll (e.g. a long
   * Copilot account list) from chaining into this handler, and every focus
   * move into the menu uses `preventScroll`: the menu is still DOM-nested in
   * the viewport, so a plain `focus()` scrolled it and closed the menu the
   * moment it opened (LT-631 live re-check).
   */
  onInstanceViewportScroll(): void {
    if (this.openProjectMenuKey()) {
      this.closeProjectMenu({ restoreFocus: false });
    }
  }

  async openProjectInPreferredEditor(group: ProjectGroup, event: Event): Promise<void> {
    event.preventDefault();
    event.stopPropagation();
    if (!group.path) {
      return;
    }

    this.closeProjectMenu();
    await this.fileIpc.editorOpenDirectory(group.path);
  }

  async openProjectInSystemFileManager(group: ProjectGroup, event: Event): Promise<void> {
    event.preventDefault();
    event.stopPropagation();
    if (!group.path) {
      return;
    }

    this.closeProjectMenu();
    await this.fileIpc.openPath(group.path);
  }

  projectRemovalBlockedReason(group: ProjectGroup): string | null {
    return this.projectKeysWithOpenSessions().has(group.key) ? "Close this project's open sessions first." : null;
  }

  async removeProject(group: ProjectGroup, event: Event): Promise<void> {
    event.preventDefault();
    event.stopPropagation();
    if (!group.path || this.projectRemovalBlockedReason(group)) {
      return;
    }

    this.closeProjectMenu();

    await removeProjectWithUndo(group, this.getProjectNodeId(group), { history: this.historyStore, recent: this.recentDirectoriesService,
      undo: this.undo, toast: this.toast, reload: () => this.loadRecentDirectories() });
  }

  startProjectConversation(group: ProjectGroup, event: Event): void {
    event.preventDefault();
    event.stopPropagation();
    this.closeProjectMenu({ restoreFocus: false });
    // An open chat covers the new-session screen, so close it as the
    // sidebar's main new-session button does.
    this.chatStore.deselect();
    this.historyStore.clearSelection();
    const nodeId = this.getProjectNodeId(group);
    this.newSessionDraft.open(group.path, nodeId);
    this.store.setSelectedInstance(null);
    this.composerFocus.request('new');
  }

  private getProjectNodeId(group: ProjectGroup): string | null {
    // Check recent directories first (authoritative source for node mapping)
    if (group.path) {
      const recentEntry = this.recentDirectories().find(
        (entry) => this.projectRailPaths.getProjectKey(entry.path) === group.key,
      );
      if (recentEntry?.nodeId) {
        return recentEntry.nodeId;
      }
    }

    return this.getLiveProjectNodeId(group) ?? null;
  }

  /** The computer a project is on, going by its running sessions. */
  private getLiveProjectNodeId(group: ProjectGroup): string | undefined {
    return group.liveItems.map((item) => this.projectRailPaths.getInstanceProjectNodeId(item.instance)).find(Boolean);
  }

  onDrop(event: CdkDragDrop<HierarchicalInstance[]>, group: ProjectGroup): void {
    const draggedItem = event.item.data as HierarchicalInstance;
    const groupRootIds = group.liveItems.map((item) => item.instance.id);
    const fromRootIndex = groupRootIds.indexOf(draggedItem.instance.id);
    if (fromRootIndex === -1) {
      return;
    }

    const targetRootIndex = Math.max(0, Math.min(event.currentIndex, groupRootIds.length - 1));

    if (fromRootIndex === targetRootIndex) {
      return;
    }

    const reorderedGroupRoots = [...groupRootIds];
    moveItemInArray(reorderedGroupRoots, fromRootIndex, targetRootIndex);

    const currentOrderedRoots = getOrderedRootIds(this.store.instances(), this.rootInstanceOrder());
    const replacementQueue = [...reorderedGroupRoots];
    const groupSet = new Set(groupRootIds);
    const nextOrder = currentOrderedRoots.map((rootId) =>
      groupSet.has(rootId) ? replacementQueue.shift() ?? rootId : rootId
    );

    this.rootInstanceOrder.set(nextOrder);
    saveOrder(nextOrder);
  }

  async onProjectDrop(event: CdkDragDrop<ProjectGroup[]>): Promise<void> {
    if (this.isProjectDragDisabled()) {
      return;
    }

    const draggedGroup = event.item.data as ProjectGroup | undefined;
    if (!draggedGroup || !draggedGroup.path) {
      return;
    }

    const pathGroups = this.getDraggableProjectGroups(this.projectGroups());
    const fromIndex = pathGroups.findIndex(({ group }) => group.key === draggedGroup.key);
    if (fromIndex === -1) {
      return;
    }

    const visiblePathGroups = this.projectGroups()
      .map((group, index) => ({ group, index }))
      .filter(
        (item): item is ProjectPathGroupIndex =>
          !!item.group.path && this.canDragProject(item.group)
      );
    const targetIndex = visiblePathGroups.findIndex(({ index }) => index === event.currentIndex);
    const toIndex = targetIndex === -1 ? pathGroups.length - 1 : targetIndex;

    if (fromIndex === toIndex) {
      return;
    }

    // Ensure all paths are registered in the recent-directories store before
    // reordering. Remote paths may not have been synced yet if the user drags
    // before the background sync effect runs.
    const knownPaths = new Set(
      this.recentDirectories().map((entry) => this.projectRailPaths.getProjectKey(entry.path))
    );
    const unregistered = pathGroups.filter(
      ({ group }) => !knownPaths.has(group.key)
    );
    if (unregistered.length > 0) {
      await Promise.all(
        unregistered.map(({ group }) => {
          const nodeId = this.getLiveProjectNodeId(group);
          return this.recentDirectoriesService.addDirectory(
            group.path!,
            nodeId ? { nodeId } : undefined
          );
        })
      );
      await this.loadRecentDirectories();
    }

    const nextOrder = this.getNextProjectPathOrder(pathGroups, fromIndex, toIndex);
    const updated = await this.recentDirectoriesService.reorderDirectories(nextOrder);
    if (updated) {
      await this.loadRecentDirectories();
    }
  }

  async onRestoreHistory(entryId: string): Promise<void> {
    if (this.historyRail.restoringHistoryIds().has(entryId)) {
      return;
    }

    this.closeProjectMenu({ restoreFocus: false });
    this.historyRail.restoringHistoryIds.update((current) => new Set(current).add(entryId));
    const selectedAtStart = this.selectedId();
    const requestId = ++this.restoreSelectionRequestId;

    try {
      const entry = this.historyStore.entries().find((item) => item.id === entryId);
      const result = await this.historyStore.restoreEntry(entryId, entry?.workingDirectory);
      if (result.success && result.instanceId) {
        if (entry) {
          this.historyRail.clearThreadUnread(entry);
          this.historyRail.markHistoryEntriesSeen([entry]);
        }
        // Populate restored messages into the new instance's output buffer.
        // The instance:created event may carry outputBuffer, but this explicit
        // call acts as a safety net against IPC race conditions (the event
        // fires via webContents.send while the response returns via
        // ipcMain.handle — ordering is not guaranteed).
        if (result.restoredMessages && result.restoredMessages.length > 0) {
          this.store.setInstanceMessages(
            result.instanceId,
            result.restoredMessages as OutputMessage[]
          );
        }
        // Preserve how the session was restored so the UI can adapt
        if (result.restoreMode) {
          this.store.setInstanceRestoreMode(result.instanceId, result.restoreMode);
        }
        if (this.shouldSelectRestoredHistory(requestId, selectedAtStart, result.instanceId)) {
          this.historyStore.clearSelection();
          this.store.setSelectedInstance(result.instanceId);
        }
      } else if (result.error) {
        console.error('Failed to restore history entry:', result.error);
      }
    } finally {
      this.historyRail.restoringHistoryIds.update((current) => {
        const next = new Set(current);
        next.delete(entryId);
        return next;
      });
    }
  }

  async onPreviewHistory(entryId: string): Promise<void> {
    if (this.historyRail.restoringHistoryIds().has(entryId)) {
      return;
    }

    this.closeProjectMenu({ restoreFocus: false });

    const entry = this.historyStore.entries().find((item) => item.id === entryId);
    const conversation = await this.historyStore.loadConversation(entryId, {
      selectForPreview: true,
    });
    if (!conversation) {
      console.error('Failed to load history entry for preview:', entryId);
      return;
    }
    // Something else was opened while this loaded.
    if (this.historyStore.previewEntryId() !== entryId) return;

    if (entry) {
      this.historyRail.clearThreadUnread(entry);
      this.historyRail.markHistoryEntriesSeen([entry]);
      this.lastVisitedHistoryThreadId.set(this.historyRail.getHistoryThreadId(entry));
    }

    this.store.setSelectedInstance(null);
    this.composerFocus.request(getHistoryPreviewInstanceId(entryId));
  }

  private shouldSelectRestoredHistory(
    requestId: number,
    selectedAtStart: string | null,
    restoredInstanceId: string
  ): boolean {
    if (requestId !== this.restoreSelectionRequestId) {
      return false;
    }

    const selectedNow = this.selectedId();
    return selectedNow === selectedAtStart || selectedNow === restoredInstanceId;
  }

  async onArchiveHistory(entryId: string, event: Event): Promise<void> {
    event.preventDefault(); event.stopPropagation();
    this.closeProjectMenu({ restoreFocus: false });
    const entry = this.historyStore.entries().find((item) => item.id === entryId);
    if (entry) await this.archiveWithUndo(entry);
  }

  private archiveWithUndo(entry: ConversationHistoryEntry): Promise<void> {
    return archiveWithUndo(entry, { history: this.historyStore, undo: this.undo, toast: this.toast });
  }

  @HostListener('document:click', ['$event'])
  onDocumentClick(event: MouseEvent): void {
    const target = event.target;
    const targetEl = target instanceof Element ? target : null;
    // A click in a confirm box answers the question a menu item asked. Closing the menu here removed the item the box
    // hands focus back to, so a mouse or Space answer left focus on the page (LT-1358).
    if (targetEl?.closest('app-confirm-dialog')) return;

    if (this.filtersOpen() && (!targetEl || !targetEl.closest('.filters-anchor'))) {
      this.filtersOpen.set(false);
    }

    if (this.openProjectMenuKey() && (!targetEl || !targetEl.closest('.project-menu-anchor'))) {
      this.closeProjectMenu({ restoreFocus: false });
    }
  }

  @HostListener('document:keydown', ['$event'])
  onDocumentKeyDown(event: KeyboardEvent): void {
    if (event.key !== 'Escape') {
      return;
    }

    if (this.filtersOpen()) {
      event.preventDefault();
      this.filtersOpen.set(false);
      return;
    }

    if (this.openProjectMenuKey()) {
      event.preventDefault();
      this.closeProjectMenu();
    }
  }

  toggleFiltersPopover(event: MouseEvent): void {
    event.stopPropagation();
    this.filtersOpen.update((open) => !open);
  }

  onProjectMenuKeyDown(event: KeyboardEvent): void {
    if (!this.openProjectMenuKey()) {
      return;
    }

    if (event.key === 'Escape') {
      event.preventDefault();
      this.closeProjectMenu();
      return;
    }

    const items = this.getProjectMenuItems();
    if (items.length === 0) {
      return;
    }

    if (event.key === 'Home') {
      event.preventDefault();
      items[0]?.focus({ preventScroll: true });
      return;
    }

    if (event.key === 'End') {
      event.preventDefault();
      items[items.length - 1]?.focus({ preventScroll: true });
      return;
    }

    if (event.key === 'Tab') {
      event.preventDefault();
      const currentIndex = items.findIndex((item) => item === document.activeElement);
      if (currentIndex === -1) {
        (event.shiftKey ? items[items.length - 1] : items[0])?.focus({ preventScroll: true });
        return;
      }

      const nextIndex = event.shiftKey
        ? (currentIndex - 1 + items.length) % items.length
        : (currentIndex + 1 + items.length) % items.length;
      items[nextIndex]?.focus({ preventScroll: true });
      return;
    }

    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') {
      return;
    }

    event.preventDefault();
    const currentIndex = items.findIndex((item) => item === document.activeElement);
    const nextIndex =
      event.key === 'ArrowDown'
        ? (currentIndex + 1 + items.length) % items.length
        : (currentIndex - 1 + items.length) % items.length;
    items[nextIndex]?.focus({ preventScroll: true });
  }

  isRestoringHistory(entryId: string): boolean {
    return this.historyRail.isRestoringHistory(entryId);
  }

  isSelectedHistory(entryId: string): boolean {
    return this.selectedId() === null && this.historyStore.previewEntryId() === entryId;
  }

  getVisibleHistoryItems(group: ProjectGroup): HierarchicalHistoryItem[] {
    return this.historyRail.getVisibleHistoryItems(group);
  }

  isHistoryChildrenExpanded(entry: ConversationHistoryEntry): boolean {
    return !this.collapsedHistoryParentIds().has(this.getHistoryCollapseKey(entry));
  }

  private getHistoryCollapseKey(entry: ConversationHistoryEntry): string {
    return `history:${entry.id}`;
  }

  toggleHistoryChildren(entry: ConversationHistoryEntry, event: Event): void {
    event.preventDefault();
    event.stopPropagation();

    const key = this.getHistoryCollapseKey(entry);
    this.collapsedHistoryParentIds.update((current) => {
      const next = new Set(current);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  }

  toggleHistoryExpanded(key: string): void {
    this.historyRail.toggleHistoryExpanded(key);
  }

  isPinnedHistory(entryId: string): boolean {
    return this.historyRail.isPinnedHistory(entryId);
  }

  togglePinnedHistory(entryId: string, event: Event): void {
    this.historyRail.togglePinnedHistory(entryId, event);
  }

  getHistoryTitle(entry: ConversationHistoryEntry): string {
    return this.historyRail.getHistoryTitle(entry);
  }

  getHistoryPreviewTitle(entry: ConversationHistoryEntry): string {
    return this.historyRail.getHistoryPreviewTitle(entry);
  }

  getHistoryChangeSummary(entry: ConversationHistoryEntry): RailChangeSummary | null {
    return this.historyRail.getHistoryChangeSummary(entry);
  }

  getHistoryProviderVisual(entry: ConversationHistoryEntry): HistoryProviderVisual {
    return this.historyRail.getHistoryProviderVisual(entry);
  }

  formatRelativeTime(timestamp: number): string {
    return this.historyRail.formatRelativeTime(timestamp);
  }

  formatHistoryTime(entry: ConversationHistoryEntry): string {
    return this.historyRail.formatHistoryTime(entry, this.historySortMode());
  }

  getProjectDraftTitle(group: ProjectGroup): string {
    if (!group.draftUpdatedAt) {
      return 'Draft saved';
    }

    return `Draft updated ${this.formatRelativeTime(group.draftUpdatedAt)} ago`;
  }

  private getLatestHistoryEntriesByThread(
    entries: readonly ConversationHistoryEntry[]
  ): Map<string, ConversationHistoryEntry> {
    const latestEntries = new Map<string, ConversationHistoryEntry>();

    for (const entry of entries) {
      const threadId = this.historyRail.getHistoryThreadId(entry);
      const current = latestEntries.get(threadId);
      if (!current || entry.endedAt > current.endedAt) {
        latestEntries.set(threadId, entry);
      }
    }

    return latestEntries;
  }

  private async loadRecentDirectories(): Promise<void> {
    const directories = await this.recentDirectoriesService.getDirectories({
      sortBy: 'manual',
    });
    if (!this.areRecentDirectoriesEqual(this.recentDirectories(), directories)) {
      this.recentDirectories.set(directories);
    }
    this.recentDirectoriesLoaded.set(true);
  }

  private async syncRecentDirectories(
    items: readonly { path: string; nodeId?: string }[]
  ): Promise<void> {
    await Promise.all(
      items.map(({ path, nodeId }) =>
        this.recentDirectoriesService.addDirectory(
          path,
          nodeId ? { nodeId } : undefined
        )
      )
    );
    await this.loadRecentDirectories();
  }

  private areRecentDirectoriesEqual(
    left: readonly RecentDirectoryEntry[],
    right: readonly RecentDirectoryEntry[]
  ): boolean {
    if (left.length !== right.length) {
      return false;
    }

    return left.every((entry, index) => {
      const candidate = right[index];
      return candidate !== undefined &&
        entry.path === candidate.path &&
        entry.displayName === candidate.displayName &&
        entry.lastAccessed === candidate.lastAccessed &&
        entry.accessCount === candidate.accessCount &&
        entry.isPinned === candidate.isPinned;
    });
  }

  private async ensurePreferredEditorLoaded(): Promise<void> {
    const response = await this.fileIpc.editorGetDefault();
    const editor = response.success && response.data && typeof response.data === 'object'
      ? (response.data as Record<string, unknown>)
      : null;
    const type = typeof editor?.['type'] === 'string' ? editor['type'] : null;
    if (!type) {
      this.preferredEditorLabel.set('Editor');
      return;
    }

    switch (type) {
      case 'vscode':
        this.preferredEditorLabel.set('VS Code');
        break;
      case 'vscode-insiders':
        this.preferredEditorLabel.set('VS Code Insiders');
        break;
      case 'cursor':
        this.preferredEditorLabel.set('Cursor');
        break;
      case 'xcode':
        this.preferredEditorLabel.set('Xcode');
        break;
      case 'android-studio':
        this.preferredEditorLabel.set('Android Studio');
        break;
      default:
        this.preferredEditorLabel.set(type.charAt(0).toUpperCase() + type.slice(1));
    }
  }

  canDragProject(group: ProjectGroup): boolean {
    return !this.isProjectDragDisabled() && !!group.path;
  }

  private getDraggableProjectGroups(groups: ProjectGroup[]): ProjectPathGroupIndex[] {
    return groups
      .map((group, index) => ({ group, index }))
      .filter(
        (item): item is ProjectPathGroupIndex =>
          !!item.group.path && this.canDragProject(item.group)
      );
  }

  private getNextProjectPathOrder(
    pathGroups: readonly ProjectPathGroupIndex[],
    fromIndex: number,
    toIndex: number
  ): string[] {
    const visiblePaths = pathGroups.map(({ group }) => group.path!);
    const reorderedVisiblePaths = [...visiblePaths];
    moveItemInArray(reorderedVisiblePaths, fromIndex, toIndex);

    const visiblePathKeys = new Set(visiblePaths.map((dirPath) => this.projectRailPaths.getProjectKey(dirPath)));
    const recentDirectoryPaths = this.recentDirectories().map((entry) => entry.path);
    const recentDirectoryKeys = new Set(
      recentDirectoryPaths.map((dirPath) => this.projectRailPaths.getProjectKey(dirPath))
    );
    const completeOrder = [
      ...recentDirectoryPaths,
      ...visiblePaths.filter((dirPath) =>
        !recentDirectoryKeys.has(this.projectRailPaths.getProjectKey(dirPath))
      ),
    ];
    const replacementQueue = [...reorderedVisiblePaths];

    return completeOrder.map((dirPath) =>
      visiblePathKeys.has(this.projectRailPaths.getProjectKey(dirPath))
        ? replacementQueue.shift() ?? dirPath
        : dirPath
    );
  }

  protected closeProjectMenu(options: { restoreFocus?: boolean } = {}): void {
    const restoreFocus = options.restoreFocus ?? true;
    if (!this.openProjectMenuKey()) {
      return;
    }

    this.openProjectMenuKey.set(null);
    this.projectMenuPosition.set(null);
    if (restoreFocus) {
      this.projectMenuTrigger?.focus();
    }
    this.projectMenuTrigger = null;
  }

  private getProjectMenuItems(): HTMLButtonElement[] {
    return Array.from(this.host.nativeElement.querySelectorAll('.project-menu .project-menu-item'))
      .filter((item): item is HTMLButtonElement => item instanceof HTMLButtonElement);
  }
}
