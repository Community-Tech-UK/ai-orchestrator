/**
 * Recent Directories Dropdown Component
 *
 * Dropdown for quick folder selection with:
 * - List of recently accessed directories
 * - Pinned favorites at top
 * - Browse for folder option
 * - Clear recent option
 * - Keyboard navigation
 */

import { ConfirmService } from '../../confirm/confirm.service';
import {
  Component,
  input,
  output,
  signal,
  computed,
  inject,
  ChangeDetectionStrategy,
  OnInit,
  ElementRef,
  HostListener,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { RecentDirectoriesIpcService } from '../../../core/services/ipc/recent-directories-ipc.service';
import { AioTooltipDirective } from '../../tooltip/aio-tooltip.directive';
import type { RecentDirectoryEntry } from '../../../../../shared/types/recent-directories.types';

@Component({
  selector: 'app-recent-directories-dropdown',
  standalone: true,
  imports: [CommonModule, AioTooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '[class.dropdown-open]': 'isOpen()',
  },
  template: `
    <div class="dropdown-container" [class.open]="isOpen()">
      <!-- Trigger button -->
      <button
        class="trigger-btn"
        [class.has-value]="currentPath()"
        [appTooltip]="currentPath() || 'Click to select a working folder'"
        (click)="toggleDropdown()"
        (keydown.arrowdown)="onTriggerArrowDown($any($event))"
      >
        <svg class="folder-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
          <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
        <span class="path-text">{{ displayPath() }}</span>
        <span class="dropdown-caret">▼</span>
      </button>

      <!-- Dropdown menu -->
      @if (isOpen()) {
        <div
          class="dropdown-menu"
          role="listbox"
          [style.left.px]="menuPlace()?.left"
          [style.top.px]="menuPlace()?.top"
          [style.max-height.px]="menuPlace()?.maxHeight"
        >
          <div class="search-shell">
            <input
              type="search"
              class="search-input"
              aria-label="Search folders"
              placeholder="Search folders..."
              [value]="searchText()"
              (input)="onSearchInput($event)"
              (keydown.escape)="closeDropdown()"
            />
          </div>

          <!-- Pinned directories -->
          @if (filteredPinnedDirectories().length > 0) {
            <div class="section pinned-section">
              <div class="section-header">Pinned</div>
              @for (dir of filteredPinnedDirectories(); track dir.path; let i = $index) {
                <button
                  class="menu-item"
                  [class.selected]="dir.path === currentPath()"
                  [class.focused]="focusedIndex() === i"
                  [appTooltip]="dir.path"
                  role="option"
                  [attr.aria-selected]="dir.path === currentPath()"
                  (click)="selectDirectory(dir)"
                  (contextmenu)="onContextMenu($event, dir)"
                  (mouseenter)="focusedIndex.set(i)"
                >
                  <svg class="pin-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
                    <path d="M9 4h6l-1 6 3 3v2h-5.5V21l-.5 1-.5-1v-6H5v-2l3-3-1-6Z" stroke-linecap="round" stroke-linejoin="round"/>
                  </svg>
                  <span class="dir-name">{{ dir.displayName }}</span>
                  @if (dir.path === currentPath()) {
                    <span class="check">✓</span>
                  }
                </button>
              }
            </div>
          }

          <!-- Recent directories -->
          @if (filteredRecentDirectories().length > 0) {
            <div class="section recent-section">
              @if (filteredPinnedDirectories().length > 0) {
                <div class="section-header">Recent</div>
              }
              @for (dir of filteredRecentDirectories(); track dir.path; let i = $index) {
                <button
                  class="menu-item"
                  [class.selected]="dir.path === currentPath()"
                  [class.focused]="focusedIndex() === filteredPinnedDirectories().length + i"
                  [appTooltip]="dir.path"
                  role="option"
                  [attr.aria-selected]="dir.path === currentPath()"
                  (click)="selectDirectory(dir)"
                  (contextmenu)="onContextMenu($event, dir)"
                  (mouseenter)="focusedIndex.set(filteredPinnedDirectories().length + i)"
                >
                  <svg class="folder-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
                    <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" stroke-linecap="round" stroke-linejoin="round"/>
                  </svg>
                  <span class="dir-name">{{ dir.displayName }}</span>
                  @if (dir.path === currentPath()) {
                    <span class="check">✓</span>
                  }
                </button>
              }
            </div>
          }

          <!-- Empty state -->
          @if (filteredPinnedDirectories().length === 0 && filteredRecentDirectories().length === 0 && !isLoading()) {
            <div class="empty-state">
              {{ searchText().trim() ? 'No matching folders' : 'No recent directories' }}
            </div>
          }

          <!-- Loading state -->
          @if (isLoading()) {
            <div class="loading-state">
              Loading...
            </div>
          }

          <!-- Divider -->
          <div class="divider"></div>

          <!-- Actions -->
          <div class="section actions-section">
            <button
              class="menu-item action-item"
              (click)="browseForFolder()"
            >
              <span>Browse for folder...</span>
            </button>
            @if (pinnedDirectories().length > 0 || recentDirectories().length > 0) {
              <button
                class="menu-item action-item danger"
                (click)="clearRecent()"
              >
                <span>Clear recent</span>
              </button>
            }
          </div>
        </div>

        <!-- Context menu -->
        @if (contextMenuDir()) {
          <div
            class="context-menu"
            [style.top.px]="contextMenuPosition().y"
            [style.left.px]="contextMenuPosition().x"
          >
            @if (!contextMenuDir()!.isPinned) {
              <button class="context-item" (click)="pinDirectory(contextMenuDir()!)">
                Pin to top
              </button>
            } @else {
              <button class="context-item" (click)="unpinDirectory(contextMenuDir()!)">
                Unpin
              </button>
            }
            <button class="context-item danger" (click)="removeDirectory(contextMenuDir()!)">
              Remove from list
            </button>
          </div>
        }

        <!-- Backdrop -->
        <button
          type="button"
          class="backdrop"
          tabindex="-1"
          aria-hidden="true"
          aria-label="Close dropdown"
          (click)="closeDropdown()"
        ></button>
      }
    </div>
  `,
  styleUrl: './recent-directories-dropdown.component.scss',
})
export class RecentDirectoriesDropdownComponent implements OnInit {
  private readonly confirmService = inject(ConfirmService);
  // Inputs
  currentPath = input<string>('');
  placeholder = input<string>('No folder selected');
  selectedNodeId = input<string | null>(null);

  // Outputs
  folderSelected = output<string>();
  browseRemote = output<string>();

  // State
  isOpen = signal(false);
  isLoading = signal(false);
  directories = signal<RecentDirectoryEntry[]>([]);
  searchText = signal('');
  focusedIndex = signal(-1);
  contextMenuDir = signal<RecentDirectoryEntry | null>(null);
  contextMenuPosition = signal({ x: 0, y: 0 });
  /** Where the list sits on screen once fitted to the window (LT-1217); null until measured. */
  menuPlace = signal<{ left: number; top: number; maxHeight: number } | null>(null);

  // Dependencies
  private recentDirsService = inject(RecentDirectoriesIpcService);
  private elementRef = inject(ElementRef<HTMLElement>);
  // Computed
  private readonly nodeFilteredDirectories = computed(() => {
    const nodeId = this.selectedNodeId();
    const dirs = this.directories();
    if (!nodeId || nodeId === 'local') {
      return dirs.filter(d => !d.nodeId || d.nodeId === 'local');
    }
    return dirs.filter(d => d.nodeId === nodeId);
  });

  pinnedDirectories = computed(() =>
    this.nodeFilteredDirectories().filter((d) => d.isPinned)
  );

  recentDirectories = computed(() =>
    this.nodeFilteredDirectories().filter((d) => !d.isPinned)
  );

  filteredPinnedDirectories = computed(() =>
    this.filterDirectories(this.pinnedDirectories(), this.searchText())
  );

  filteredRecentDirectories = computed(() =>
    this.filterDirectories(this.recentDirectories(), this.searchText())
  );

  displayPath = computed(() => {
    const path = this.currentPath();
    if (!path) return this.placeholder();

    // Shorten home directory with tilde
    const home = this.getHomePath();
    if (home && path.startsWith(home)) {
      return '~' + path.slice(home.length);
    }

    // Show just the last folder name if path is too long
    if (path.length > 40) {
      const parts = path.split(/[/\\]/);
      return '.../' + parts[parts.length - 1];
    }

    return path;
  });

  ngOnInit(): void {
    this.loadDirectories();
  }

  @HostListener('document:keydown', ['$event'])
  handleKeydown(event: KeyboardEvent): void {
    if (!this.isOpen()) return;

    const allDirs = [...this.filteredPinnedDirectories(), ...this.filteredRecentDirectories()];

    switch (event.key) {
      case 'Escape':
        this.closeDropdown();
        event.preventDefault();
        break;
      case 'ArrowDown':
        this.focusedIndex.set(
          Math.min(this.focusedIndex() + 1, allDirs.length - 1)
        );
        event.preventDefault();
        break;
      case 'ArrowUp':
        this.focusedIndex.set(Math.max(this.focusedIndex() - 1, 0));
        event.preventDefault();
        break;
      case 'Enter':
        if (this.focusedIndex() >= 0 && this.focusedIndex() < allDirs.length) {
          this.selectDirectory(allDirs[this.focusedIndex()]);
          event.preventDefault();
        }
        break;
    }
  }

  @HostListener('document:mousedown', ['$event'])
  handleOutsideClick(event: MouseEvent): void {
    if (this.contextMenuDir()) {
      this.contextMenuDir.set(null);
    }

    if (this.isOpen() && !this.elementRef.nativeElement.contains(event.target as Node)) {
      this.closeDropdown();
    }
  }

  async loadDirectories(): Promise<void> {
    this.isLoading.set(true);
    try {
      const dirs = await this.recentDirsService.getDirectories({
        sortBy: 'lastAccessed',
      });
      this.directories.set(dirs);
    } finally {
      this.isLoading.set(false);
    }
    // The loaded entries can widen the list, so fit it again once they render.
    requestAnimationFrame(() => this.fitMenuToWindow());
  }

  /**
   * Place the list under its button and keep it inside the window (LT-1217).
   * It is drawn at fixed screen coordinates, so the page's clipping panels
   * (the conversation area hides what overflows it) cannot cut it off, and it
   * slides left or shrinks in height instead of running past the window.
   */
  @HostListener('window:resize')
  fitMenuToWindow(): void {
    const menu = this.elementRef.nativeElement.querySelector('.dropdown-menu');
    const trigger = this.elementRef.nativeElement.querySelector('.trigger-btn');
    if (!(menu instanceof HTMLElement) || !(trigger instanceof HTMLElement)) return;
    const margin = 8;
    const anchor = trigger.getBoundingClientRect();
    const width = menu.getBoundingClientRect().width;
    const root = document.documentElement;
    const left = Math.max(margin, Math.min(anchor.left, root.clientWidth - width - margin));
    const top = anchor.bottom + 4;
    const maxHeight = Math.min(400, Math.max(120, root.clientHeight - top - margin));
    this.menuPlace.set({ left, top, maxHeight });
  }

  toggleDropdown(): void {
    if (this.isOpen()) {
      this.closeDropdown();
    } else {
      this.openDropdown();
    }
  }

  openDropdown(): void {
    this.isOpen.set(true);
    this.focusedIndex.set(-1);
    this.searchText.set('');
    this.loadDirectories();
    requestAnimationFrame(() => {
      const searchInput = this.elementRef.nativeElement.querySelector('.search-input');
      if (searchInput instanceof HTMLInputElement) {
        searchInput.focus();
      }
      this.fitMenuToWindow();
    });
  }

  closeDropdown(): void {
    this.isOpen.set(false);
    this.menuPlace.set(null);
    this.contextMenuDir.set(null);
    this.focusedIndex.set(-1);
    this.searchText.set('');
  }

  onTriggerArrowDown(event: KeyboardEvent): void {
    if (!this.isOpen()) {
      this.openDropdown();
      event.preventDefault();
    }
  }

  selectDirectory(dir: RecentDirectoryEntry): void {
    this.folderSelected.emit(dir.path);
    this.closeDropdown();

    // Update access time in background
    this.recentDirsService.addDirectory(dir.path);
  }

  async browseForFolder(): Promise<void> {
    const nodeId = this.selectedNodeId();
    if (nodeId && nodeId !== 'local') {
      this.browseRemote.emit(nodeId);
      this.closeDropdown();
      return;
    }

    this.closeDropdown();

    const path = await this.recentDirsService.selectFolderAndTrack();
    if (path) {
      this.folderSelected.emit(path);
      // Refresh the list
      this.loadDirectories();
    }
  }

  async clearRecent(): Promise<void> {
    const confirmed = await this.confirmService.confirm({ message: 'Clear all recent directories? Pinned items will be kept.', confirmLabel: 'Clear recent', danger: false });
    if (confirmed) {
      await this.recentDirsService.clearAll(true);
      this.loadDirectories();
    }
  }

  onSearchInput(event: Event): void {
    const target = event.target as HTMLInputElement | null;
    this.searchText.set(target?.value ?? '');
    this.focusedIndex.set(-1);
  }

  onContextMenu(event: MouseEvent, dir: RecentDirectoryEntry): void {
    event.preventDefault();
    this.contextMenuDir.set(dir);
    this.contextMenuPosition.set({ x: event.clientX, y: event.clientY });
  }

  async pinDirectory(dir: RecentDirectoryEntry): Promise<void> {
    await this.recentDirsService.pinDirectory(dir.path, true);
    this.contextMenuDir.set(null);
    this.loadDirectories();
  }

  async unpinDirectory(dir: RecentDirectoryEntry): Promise<void> {
    await this.recentDirsService.pinDirectory(dir.path, false);
    this.contextMenuDir.set(null);
    this.loadDirectories();
  }

  async removeDirectory(dir: RecentDirectoryEntry): Promise<void> {
    await this.recentDirsService.removeDirectory(dir.path);
    this.contextMenuDir.set(null);
    this.loadDirectories();
  }

  private getHomePath(): string {
    // Try to get home path from environment or common patterns
    if (typeof process !== 'undefined' && process.env?.['HOME']) {
      return process.env['HOME'];
    }
    // Fallback: detect common home path patterns
    const path = this.currentPath();
    const homeMatch = path.match(/^(\/Users\/[^/]+|\/home\/[^/]+|C:\\Users\\[^\\]+)/);
    return homeMatch ? homeMatch[1] : '';
  }

  private filterDirectories(
    directories: RecentDirectoryEntry[],
    searchText: string
  ): RecentDirectoryEntry[] {
    const normalizedSearch = searchText.trim().toLowerCase();
    if (!normalizedSearch) {
      return directories;
    }

    return directories.filter((directory) =>
      directory.displayName.toLowerCase().includes(normalizedSearch) ||
      directory.path.toLowerCase().includes(normalizedSearch)
    );
  }
}
