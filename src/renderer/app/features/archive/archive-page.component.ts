import { AioTooltipDirective } from '../../shared/tooltip/aio-tooltip.directive';
/**
 * Archive Page
 * Container for viewing, searching and deleting session archives. It has no
 * Restore: the main process's restore only reads the archive file back and
 * starts nothing, so a Restore button reported a restore that never happened.
 */

import { ConfirmService } from '../../shared/confirm/confirm.service';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  OnInit,
  afterNextRender,
  afterRenderEffect,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { CommonModule, DOCUMENT } from '@angular/common';
import { ArchiveIpcService } from '../../core/services/ipc/archive-ipc.service';
import type { IpcResponse } from '../../core/services/ipc/electron-ipc.service';
import { AppIconButtonDirective } from '../../shared/tooltip/icon-button.directive';
import { createFocusTrap, type FocusTrapHandle } from '../../shared/utils/focus-trap';
import { toArchiveEntry, type ArchiveEntry, type ArchivedSessionRow } from './archive-entry';

@Component({
  selector: 'app-archive-page',
  standalone: true,
  imports: [CommonModule, AppIconButtonDirective, AioTooltipDirective],
  template: `
    <div class="page">

      <!-- Page header -->
      <div class="page-header">
        <div class="header-title">
          <span class="title">Archive</span>
          <span class="subtitle">Session archive management and search</span>
        </div>
        <div class="header-actions">
          <button class="btn" type="button" [disabled]="working()" (click)="refresh()">
            Refresh
          </button>
        </div>
      </div>

      <!-- Error / info banners -->
      @if (errorMessage()) {
        <div class="error-banner">{{ errorMessage() }}</div>
      }

      @if (infoMessage()) {
        <div class="info-banner">{{ infoMessage() }}</div>
      }

      <!-- Metric cards -->
      <div class="metrics">
        <div class="metric-card">
          <span class="metric-value">{{ archives().length }}</span>
          <span class="metric-label">Total Archives</span>
        </div>
        <div class="metric-card">
          <span class="metric-value">{{ uniqueTagCount() }}</span>
          <span class="metric-label">Total Tags</span>
        </div>
        <div class="metric-card">
          <span class="metric-value">{{ dateRangeLabel() }}</span>
          <span class="metric-label">Date Range</span>
        </div>
      </div>

      <!-- Search and filter bar -->
      <div class="filter-bar">
        <div class="search-field">
          <input
            class="input"
            type="search"
            #search
            aria-label="Search archives"
            placeholder="Search archives..."
            [value]="searchQuery()"
            (input)="onSearchInput($event)"
          />
        </div>

        <div class="tag-filters">
          @if (allTags().length > 0) {
            <span class="filter-label">Tags:</span>
            @for (tag of allTags(); track tag) {
              <button
                class="tag-chip"
                type="button"
                [class.active]="activeTagFilters().includes(tag)"
                (click)="toggleTagFilter(tag)"
              >{{ tag }}</button>
            }
          }
        </div>

        <div class="date-range">
          <label class="date-field">
            <span class="date-label">From</span>
            <input
              class="input input-date"
              type="date"
              [value]="startDateValue()"
              (change)="onStartDateChange($event)"
            />
          </label>
          <label class="date-field">
            <span class="date-label">To</span>
            <input
              class="input input-date"
              type="date"
              [value]="endDateValue()"
              (change)="onEndDateChange($event)"
            />
          </label>
        </div>
      </div>

      <!-- Archive list -->
      <div class="archive-list">
        @if (working() && archives().length === 0) {
          <div class="empty-state">Loading archives...</div>
        } @else if (filteredArchives().length === 0) {
          <div class="empty-state">No archives found.</div>
        } @else {
          @for (entry of filteredArchives(); track entry.id) {
            <div
              class="archive-card"
              [class.selected]="selectedEntry()?.id === entry.id"
              role="button"
              tabindex="0"
              (click)="selectEntry(entry)"
              (keydown.enter)="onCardEnter($event, entry)"
            >
              <div class="card-header">
                <span class="session-id">{{ entry.name }}</span>
                <span class="card-date">{{ formatDate(entry.archivedAt) }}</span>
              </div>

              @if (entry.tags.length > 0) {
                <div class="card-tags">
                  @for (tag of entry.tags; track tag) {
                    <span class="tag-chip small">{{ tag }}</span>
                  }
                </div>
              }

              @if (entry.messageCount !== undefined) {
                <div class="card-meta">{{ entry.messageCount }} messages</div>
              }

              <div class="card-actions">
                <button
                  class="btn btn-sm btn-danger"
                  type="button"
                  [disabled]="working()"
                  (click)="deleteEntry($event, entry)"
                >
                  Delete
                </button>
              </div>
            </div>
          }
        }
      </div>

      <!-- Archive detail drawer -->
      @if (selectedEntry()) {
        <!-- A press on the dimmed area must not move focus: with no focusable target a browser focuses the nearest
             focusable host (Settings), which then takes Escape. A left click still closes the drawer; a right click
             leaves focus in it. -->
        <div class="drawer-overlay" role="presentation" (mousedown)="$event.preventDefault()" (click)="closeDrawer()"
          (keydown.escape)="closeDrawer()"></div>
        <!-- tabindex -1: a click on the drawer's text focuses the drawer, not a focusable host such as Settings. -->
        <div #drawer class="drawer" role="dialog" aria-modal="true" aria-labelledby="archive-drawer-title" tabindex="-1"
          (keydown.escape)="onDrawerEscape($event)">
          <div class="drawer-header">
            <span id="archive-drawer-title" class="drawer-title">Archive Detail</span>
            <button class="drawer-close" type="button" appIconButton="Close archive details" (click)="closeDrawer()">✕</button>
          </div>

          <div class="drawer-body">
            <!-- The page's banner sits under the drawer's overlay, so the drawer repeats it. -->
            @if (errorMessage(); as message) {
              <div class="error-banner" role="alert">{{ message }}</div>
            }
            <div class="detail-row">
              <span class="detail-label">Name</span>
              <span class="detail-value">{{ selectedEntry()!.name }}</span>
            </div>
            <div class="detail-row">
              <span class="detail-label">Session ID</span>
              <span class="detail-value mono">{{ selectedEntry()!.id }}</span>
            </div>
            @if (selectedEntry()!.workingDirectory; as folder) {
              <div class="detail-row">
                <span class="detail-label">Folder</span>
                <span class="detail-value mono">{{ folder }}</span>
              </div>
            }
            <div class="detail-row">
              <span class="detail-label">Archived</span>
              <span class="detail-value">{{ formatDate(selectedEntry()!.archivedAt) }}</span>
            </div>
            @if (selectedEntry()!.messageCount !== undefined) {
              <div class="detail-row">
                <span class="detail-label">Messages</span>
                <span class="detail-value">{{ selectedEntry()!.messageCount }}</span>
              </div>
            }

            <!-- Tags editor -->
            <div class="detail-section">
              <span class="detail-label">Tags</span>
              <div class="tag-editor">
                @if (selectedEntry()!.tags.length > 0) {
                  <div class="tag-list">
                    @for (tag of selectedEntry()!.tags; track tag) {
                      <span class="tag-chip">
                        {{ tag }}
                        <button
                          class="tag-remove"
                          type="button"
                          [appIconButton]="'Remove tag ' + tag"
                          (click)="removeTag(tag)"
                        >×</button>
                      </span>
                    }
                  </div>
                } @else {
                  <span class="hint">No tags.</span>
                }
                <div class="tag-add-row">
                  <input
                    class="input input-sm"
                    type="text"
                    aria-label="Add tag"
                    placeholder="Add tag..."
                    maxlength="100"
                    [value]="newTagInput()"
                    (input)="onNewTagInput($event)"
                    (keydown.enter)="addTag()"
                  />
                  <button
                    class="btn btn-sm"
                    type="button"
                    [appTooltipDisabledReason]="!newTagInput().trim() ? 'Enter a tag first' : null"
                    (click)="addTag()"
                  >
                    Add
                  </button>
                </div>
              </div>
            </div>
          </div>

          <div class="drawer-footer">
            <button
              class="btn btn-danger"
              type="button"
              [disabled]="working()"
              (click)="deleteEntry($event, selectedEntry()!)"
            >
              Delete
            </button>
          </div>
        </div>
      }
    </div>
  `,
  styles: [
    `
      :host {
        display: flex;
        width: 100%;
        height: 100%;
        position: relative;
      }

      .page {
        width: 100%;
        height: 100%;
        display: flex;
        flex-direction: column;
        gap: var(--spacing-md);
        padding: var(--spacing-lg);
        background: var(--bg-primary);
        color: var(--text-primary);
        overflow: auto;
      }

      /* ---- Header ---- */

      .page-header {
        display: flex;
        align-items: center;
        gap: var(--spacing-md);
        flex-shrink: 0;
      }

      .header-title {
        display: flex;
        flex-direction: column;
        flex: 1;
        min-width: 0;
      }

      .title {
        font-size: 18px;
        font-weight: 700;
      }

      .subtitle {
        font-size: 12px;
        color: var(--text-muted);
      }

      .header-actions {
        display: flex;
        gap: var(--spacing-xs);
      }

      /* ---- Banners ---- */

      .error-banner,
      .info-banner {
        padding: var(--spacing-sm) var(--spacing-md);
        border-radius: var(--radius-sm);
        font-size: 12px;
        flex-shrink: 0;
      }

      .error-banner {
        border: 1px solid color-mix(in srgb, var(--error-color) 60%, transparent);
        background: color-mix(in srgb, var(--error-color) 14%, transparent);
        color: var(--error-color);
      }

      .info-banner {
        border: 1px solid color-mix(in srgb, var(--primary-color) 60%, transparent);
        background: color-mix(in srgb, var(--primary-color) 12%, transparent);
        color: var(--text-primary);
      }

      /* ---- Metrics ---- */

      .metrics {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: var(--spacing-sm);
        flex-shrink: 0;
      }

      .metric-card {
        display: flex;
        flex-direction: column;
        gap: 4px;
        padding: var(--spacing-md);
        border: 1px solid var(--border-color);
        border-radius: var(--radius-md);
        background: var(--bg-secondary);
      }

      .metric-value {
        font-size: 22px;
        font-weight: 700;
        color: var(--text-primary);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }

      .metric-label {
        font-size: 11px;
        font-weight: 600;
        color: var(--text-muted);
      }

      /* ---- Filter bar ---- */

      .filter-bar {
        display: flex;
        flex-wrap: wrap;
        align-items: flex-start;
        gap: var(--spacing-sm);
        padding: var(--spacing-sm) var(--spacing-md);
        border: 1px solid var(--border-color);
        border-radius: var(--radius-md);
        background: var(--bg-secondary);
        flex-shrink: 0;
      }

      .search-field {
        flex: 1 1 200px;
        min-width: 0;
      }

      .tag-filters {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: var(--spacing-xs);
      }

      .filter-label {
        font-size: 11px;
        color: var(--text-muted);
        white-space: nowrap;
      }

      .date-range {
        display: flex;
        gap: var(--spacing-sm);
        flex-wrap: wrap;
      }

      .date-field {
        display: flex;
        flex-direction: column;
        gap: 2px;
      }

      .date-label {
        font-size: 10px;
        color: var(--text-muted);
      }

      /* ---- Inputs / buttons ---- */

      .input {
        width: 100%;
        border-radius: var(--radius-sm);
        border: 1px solid var(--border-color);
        background: var(--bg-primary);
        color: var(--text-primary);
        padding: var(--spacing-xs) var(--spacing-sm);
        font-size: 12px;
      }

      .input-date {
        width: auto;
      }

      .input-sm {
        padding: 2px var(--spacing-sm);
        font-size: 11px;
      }

      .btn {
        border-radius: var(--radius-sm);
        border: 1px solid var(--border-color);
        background: var(--bg-tertiary);
        color: var(--text-primary);
        padding: var(--spacing-xs) var(--spacing-sm);
        font-size: 12px;
        cursor: pointer;
        white-space: nowrap;
      }

      .btn:disabled {
        opacity: 0.6;
        cursor: not-allowed;
      }

      .btn-sm {
        padding: 2px 8px;
        font-size: 11px;
      }

      .btn-primary {
        background: var(--primary-color);
        border-color: var(--primary-color);
        color: #fff;
      }

      .btn-danger {
        background: var(--error-color);
        border-color: var(--error-color);
        color: #fff;
      }

      /* ---- Tag chips ---- */

      .tag-chip {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        padding: 2px 8px;
        border-radius: 999px;
        border: 1px solid var(--border-color);
        background: var(--bg-tertiary);
        color: var(--text-secondary);
        font-size: 11px;
        cursor: pointer;
        white-space: nowrap;
      }

      .tag-chip.active {
        border-color: var(--primary-color);
        background: color-mix(in srgb, var(--primary-color) 18%, transparent);
        color: var(--text-primary);
      }

      .tag-chip.small {
        font-size: 10px;
        padding: 1px 6px;
        cursor: default;
      }

      .tag-remove {
        background: none;
        border: none;
        cursor: pointer;
        color: var(--text-muted);
        padding: 0;
        font-size: 13px;
        line-height: 1;
      }

      /* ---- Archive list ---- */

      .archive-list {
        flex: 1;
        min-height: 0;
        display: flex;
        flex-direction: column;
        gap: var(--spacing-sm);
        overflow: auto;
      }

      .empty-state {
        padding: var(--spacing-lg);
        text-align: center;
        color: var(--text-muted);
        font-size: 13px;
      }

      .archive-card {
        border: 1px solid var(--border-color);
        border-radius: var(--radius-md);
        background: var(--bg-secondary);
        padding: var(--spacing-sm) var(--spacing-md);
        display: flex;
        flex-direction: column;
        gap: var(--spacing-xs);
        cursor: pointer;
        transition: border-color 0.1s;
      }

      .archive-card:hover {
        border-color: color-mix(in srgb, var(--primary-color) 50%, transparent);
      }

      .archive-card.selected {
        border-color: var(--primary-color);
        box-shadow: 0 0 0 1px color-mix(in srgb, var(--primary-color) 30%, transparent);
      }

      .card-header {
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: var(--spacing-sm);
      }

      .session-id {
        font-size: 13px;
        font-weight: 600;
        color: var(--text-primary);
        font-family: var(--font-family-mono, monospace);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      .card-date {
        font-size: 11px;
        color: var(--text-muted);
        white-space: nowrap;
        flex-shrink: 0;
      }

      .card-tags {
        display: flex;
        flex-wrap: wrap;
        gap: var(--spacing-xs);
      }

      .card-meta {
        font-size: 11px;
        color: var(--text-muted);
      }

      .card-actions {
        display: flex;
        gap: var(--spacing-xs);
        margin-top: 2px;
      }

      /* ---- Drawer ---- */

      /* Above the app's startup notice (1001), below the confirm box (1200) that Delete opens from the drawer. */
      .drawer-overlay {
        position: fixed;
        inset: 0;
        background: rgba(0, 0, 0, 0.4);
        z-index: 1100;
      }

      .drawer {
        position: fixed;
        /* Below the window's title bar: under it, the drag strip takes the close button's clicks on Windows. */
        top: var(--title-bar-height, 0px);
        right: 0;
        bottom: 0;
        width: 360px;
        max-width: 90vw;
        background: var(--bg-primary);
        border-left: 1px solid var(--border-color);
        display: flex;
        flex-direction: column;
        z-index: 1101;
        overflow: hidden;
      }

      .drawer-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: var(--spacing-md) var(--spacing-lg);
        border-bottom: 1px solid var(--border-color);
        flex-shrink: 0;
      }

      .drawer-title {
        font-size: 14px;
        font-weight: 700;
        color: var(--text-primary);
      }

      .drawer-close {
        background: none;
        border: none;
        cursor: pointer;
        color: var(--text-muted);
        font-size: 16px;
        padding: 2px;
        line-height: 1;
      }

      .drawer-body {
        flex: 1;
        overflow: auto;
        padding: var(--spacing-lg);
        display: flex;
        flex-direction: column;
        gap: var(--spacing-md);
      }

      .drawer-footer {
        display: flex;
        gap: var(--spacing-sm);
        padding: var(--spacing-md) var(--spacing-lg);
        border-top: 1px solid var(--border-color);
        flex-shrink: 0;
      }

      /* ---- Detail rows ---- */

      .detail-row {
        display: flex;
        flex-direction: column;
        gap: 2px;
      }

      .detail-section {
        display: flex;
        flex-direction: column;
        gap: var(--spacing-xs);
      }

      .detail-label {
        font-size: 10px;
        font-weight: 700;
        color: var(--text-muted);
      }

      .detail-value {
        font-size: 12px;
        color: var(--text-primary);
        word-break: break-all;
      }

      .detail-value.mono {
        font-family: var(--font-family-mono, monospace);
      }

      /* ---- Tag editor ---- */

      .tag-editor {
        display: flex;
        flex-direction: column;
        gap: var(--spacing-xs);
      }

      .tag-list {
        display: flex;
        flex-wrap: wrap;
        gap: var(--spacing-xs);
      }

      .tag-add-row {
        display: flex;
        gap: var(--spacing-xs);
      }

      .tag-add-row .input-sm {
        flex: 1;
        min-width: 0;
      }

      .hint {
        font-size: 12px;
        color: var(--text-muted);
      }

      @media (max-width: 700px) {
        .metrics {
          grid-template-columns: 1fr;
        }

        .drawer {
          width: 100%;
          max-width: 100vw;
        }
      }
    `,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ArchivePageComponent implements OnInit {
  private readonly confirmService = inject(ConfirmService);
  private readonly archiveIpc = inject(ArchiveIpcService);
  private readonly document = inject(DOCUMENT);
  private readonly injector = inject(Injector);
  private readonly drawer = viewChild<ElementRef<HTMLElement>>('drawer');
  private readonly search = viewChild<ElementRef<HTMLInputElement>>('search');
  private drawerTrap: FocusTrapHandle | null = null;

  readonly archives = signal<ArchiveEntry[]>([]);
  readonly selectedEntry = signal<ArchiveEntry | null>(null);

  readonly searchQuery = signal('');
  readonly activeTagFilters = signal<string[]>([]);
  readonly startDateValue = signal('');
  readonly endDateValue = signal('');
  readonly newTagInput = signal('');

  readonly working = signal(false);
  readonly errorMessage = signal<string | null>(null);
  readonly infoMessage = signal<string | null>(null);

  readonly allTags = computed<string[]>(() => {
    const tagSet = new Set<string>();
    for (const entry of this.archives()) {
      for (const tag of entry.tags) {
        tagSet.add(tag);
      }
    }
    return Array.from(tagSet).sort();
  });

  readonly uniqueTagCount = computed(() => this.allTags().length);

  readonly dateRangeLabel = computed<string>(() => {
    const entries = this.archives();
    if (entries.length === 0) {
      return '—';
    }
    const timestamps = entries.map((e) => e.archivedAt);
    const minDate = new Date(Math.min(...timestamps));
    const maxDate = new Date(Math.max(...timestamps));
    const fmt = (d: Date) =>
      d.toLocaleDateString(undefined, { month: 'short', year: 'numeric' });
    return `${fmt(minDate)} – ${fmt(maxDate)}`;
  });

  readonly filteredArchives = computed<ArchiveEntry[]>(() => {
    const query = this.searchQuery().toLowerCase().trim();
    const tags = this.activeTagFilters();
    const start = this.startDateValue() ? new Date(this.startDateValue()).getTime() : null;
    const end = this.endDateValue()
      ? new Date(this.endDateValue()).getTime() + 86_400_000 - 1
      : null;

    return this.archives().filter((entry) => {
      if (query) {
        // Every archive is already loaded, so the search filters here: by name, folder and tags.
        const inName = entry.name.toLowerCase().includes(query);
        const inFolder = entry.workingDirectory?.toLowerCase().includes(query) ?? false;
        const inTags = entry.tags.some((t) => t.toLowerCase().includes(query));
        if (!inName && !inFolder && !inTags) {
          return false;
        }
      }
      if (tags.length > 0 && !tags.every((t) => entry.tags.includes(t))) {
        return false;
      }
      if (start !== null && entry.archivedAt < start) {
        return false;
      }
      if (end !== null && entry.archivedAt > end) {
        return false;
      }
      return true;
    });
  });

  constructor() {
    // The drawer is a modal panel: keys stay inside it while it is open, and focus returns to the card that opened it.
    afterRenderEffect(() => {
      const drawer = this.drawer()?.nativeElement;
      if (drawer && !this.drawerTrap) {
        this.drawerTrap = createFocusTrap(drawer, { initialFocus: drawer.querySelector<HTMLElement>('.drawer-close') });
        this.drawerTrap.activate();
        // On the document, so Escape still closes the drawer once focus has dropped to the page.
        this.document.addEventListener('keydown', this.onDrawerKeydown);
      } else if (!drawer) {
        this.releaseDrawerTrap(true);
      }
    });
    inject(DestroyRef).onDestroy(() => this.releaseDrawerTrap(false));
  }

  async ngOnInit(): Promise<void> {
    await this.loadArchives();
  }

  async refresh(): Promise<void> {
    this.errorMessage.set(null);
    this.infoMessage.set(null);
    await this.loadArchives();
  }

  /** Enter on the card itself; Enter on its Delete button belongs to the button. */
  onCardEnter(event: Event, entry: ArchiveEntry): void {
    if (event.target === event.currentTarget) this.selectEntry(entry);
  }

  /**
   * Escape inside the drawer closes it and goes no further: Settings, which can host this page, closes itself on an
   * Escape that reaches it. An open hint takes Escape before this.
   */
  onDrawerEscape(event: Event): void {
    if (event.defaultPrevented) return;
    event.preventDefault();
    event.stopPropagation();
    this.closeDrawer();
  }

  selectEntry(entry: ArchiveEntry): void {
    this.errorMessage.set(null);
    this.selectedEntry.set(entry);
    this.newTagInput.set('');
  }

  closeDrawer(): void {
    this.selectedEntry.set(null);
    this.newTagInput.set('');
  }

  async deleteEntry(event: Event, entry: ArchiveEntry): Promise<void> {
    event.stopPropagation();
    if (!await this.confirmService.confirm({ message: `Delete archive for session "${entry.name}"? This cannot be undone.`, confirmLabel: 'Delete archive', danger: true })) {
      return;
    }

    this.working.set(true);
    this.errorMessage.set(null);
    this.infoMessage.set(null);

    try {
      const response = await this.archiveIpc.archiveDelete(entry.id);
      this.assertSuccess(response, 'Failed to delete archive.');
      if (!this.extractData<{ deleted: boolean }>(response)?.deleted) {
        throw new Error('The archive could not be deleted. Refresh the list and try again.');
      }
      this.infoMessage.set('Archive deleted.');

      if (this.selectedEntry()?.id === entry.id) {
        this.closeDrawer();
      }
      await this.loadArchives();
      this.focusSearchAfterRender();
    } catch (error) {
      this.errorMessage.set((error as Error).message);
    } finally {
      this.working.set(false);
    }
  }

  toggleTagFilter(tag: string): void {
    const current = this.activeTagFilters();
    if (current.includes(tag)) {
      this.activeTagFilters.set(current.filter((t) => t !== tag));
    } else {
      this.activeTagFilters.set([...current, tag]);
    }
  }

  onSearchInput(event: Event): void {
    this.searchQuery.set((event.target as HTMLInputElement).value);
  }

  onStartDateChange(event: Event): void {
    const target = event.target as HTMLInputElement;
    this.startDateValue.set(target.value);
  }

  onEndDateChange(event: Event): void {
    const target = event.target as HTMLInputElement;
    this.endDateValue.set(target.value);
  }

  onNewTagInput(event: Event): void {
    const target = event.target as HTMLInputElement;
    this.newTagInput.set(target.value);
  }

  async addTag(): Promise<void> {
    const tag = this.newTagInput().trim();
    const entry = this.selectedEntry();
    if (!tag || !entry || this.working()) {
      return;
    }
    if (!entry.tags.includes(tag) && entry.tags.length >= 50) {
      this.errorMessage.set('An archive can have up to 50 tags. Remove one first.');
      return;
    }
    // Keep what was typed when the save fails, so it can be corrected.
    const saved = entry.tags.includes(tag) || await this.saveTags(entry, [...entry.tags, tag]);
    if (saved && this.selectedEntry()?.id === entry.id) {
      this.newTagInput.set('');
    }
  }

  async removeTag(tag: string): Promise<void> {
    const entry = this.selectedEntry();
    if (entry && !this.working()) {
      await this.saveTags(entry, entry.tags.filter((t) => t !== tag));
    }
  }

  /**
   * Tags are stored with the archive, so an edit shows only once the main process has saved it. One save at a time:
   * a second edit made from the same starting tags would overwrite the first.
   */
  private async saveTags(entry: ArchiveEntry, tags: string[]): Promise<boolean> {
    this.working.set(true);
    this.errorMessage.set(null);
    try {
      const response = await this.archiveIpc.archiveUpdateTags(entry.id, tags);
      this.assertSuccess(response, 'Failed to save tags.');
      if (!this.extractData<{ updated: boolean }>(response)?.updated) {
        throw new Error('That archive no longer exists. Refresh the list.');
      }
      const updated: ArchiveEntry = { ...entry, tags };
      if (this.selectedEntry()?.id === entry.id) this.selectedEntry.set(updated);
      this.archives.update((list) => list.map((a) => (a.id === updated.id ? updated : a)));
      this.dropStaleTagFilters();
      return true;
    } catch (error) {
      this.errorMessage.set((error as Error).message);
      return false;
    } finally {
      this.working.set(false);
    }
  }

  /**
   * Escape while the drawer is open and focus has dropped to the page, as it does when the focused tag button is
   * removed. Escape inside the drawer stops at `onDrawerEscape`; a confirm box or an open hint takes it before either.
   */
  private readonly onDrawerKeydown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape' && !event.defaultPrevented) this.closeDrawer();
  };

  /** A chosen tag that no archive carries any more has no chip to turn it off; drop it so it cannot come back on. */
  private dropStaleTagFilters(): void {
    const known = this.allTags();
    this.activeTagFilters.update((tags) => tags.filter((tag) => known.includes(tag)));
  }

  /**
   * After a delete the card (and any drawer) that had focus is gone once the list redraws, which drops focus to the
   * page; the search box is the next sensible place.
   */
  private focusSearchAfterRender(): void {
    afterNextRender(() => this.search()?.nativeElement.focus(), { injector: this.injector });
  }

  private releaseDrawerTrap(restoreFocus: boolean): void {
    if (!this.drawerTrap) return;
    this.document.removeEventListener('keydown', this.onDrawerKeydown);
    this.drawerTrap.deactivate();
    if (restoreFocus) this.drawerTrap.restore();
    this.drawerTrap = null;
  }

  formatDate(timestamp: number): string {
    return new Date(timestamp).toLocaleString(undefined, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  }

  private async loadArchives(): Promise<void> {
    this.working.set(true);

    try {
      const response = await this.archiveIpc.archiveList();
      this.assertSuccess(response, 'Failed to load archives.');
      this.archives.set((this.extractData<ArchivedSessionRow[]>(response) ?? []).map(toArchiveEntry));
      this.dropStaleTagFilters();
    } catch (error) {
      this.errorMessage.set((error as Error).message);
    } finally {
      this.working.set(false);
    }
  }

  private assertSuccess(response: IpcResponse, fallback: string): void {
    if (!response.success) {
      throw new Error(response.error?.message || fallback);
    }
  }

  private extractData<T>(response: IpcResponse): T | null {
    return response.success ? (response.data as T) : null;
  }
}
