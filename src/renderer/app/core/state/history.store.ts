/**
 * History Store - Angular Signals-based state management for conversation history
 */

import { Injectable, inject, signal, computed } from '@angular/core';
import { matchesOverlayQuery } from '../../shared/utils/overlay-search';
import { HistoryIpcService } from '../services/ipc/history-ipc.service';
import type {
  AdvancedHistorySearchInput,
  AdvancedHistorySearchResult,
  ConversationHistoryEntry,
  ConversationData,
  HistorySnippet,
  HistoryRestoreMode,
} from '../../../../shared/types/history.types';
import { normalizeConversationHistoryEntryProvider as normalizeHistoryEntryProvider } from '../../../../shared/types/history.types';

interface HistoryState {
  entries: ConversationHistoryEntry[];
  loading: boolean;
  error: string | null;
  searchQuery: string;
  selectedEntryId: string | null;
  selectedConversation: ConversationData | null;
  previewEntryId: string | null;
  previewConversation: ConversationData | null;
  advancedSearchResult: AdvancedHistorySearchResult | null;
  advancedSearchLoading: boolean;
  advancedSearchError: string | null;
  expandedSnippets: Record<string, HistorySnippet[]>;
}

@Injectable({ providedIn: 'root' })
export class HistoryStore {
  private ipc = inject(HistoryIpcService);
  private historyLoad: Promise<void> | null = null;

  // Private mutable state
  private state = signal<HistoryState>({
    entries: [],
    loading: false,
    error: null,
    searchQuery: '',
    selectedEntryId: null,
    selectedConversation: null,
    previewEntryId: null,
    previewConversation: null,
    advancedSearchResult: null,
    advancedSearchLoading: false,
    advancedSearchError: null,
    expandedSnippets: {},
  });

  // ============================================
  // Public Computed Selectors
  // ============================================

  /** All history entries */
  readonly entries = computed(() => this.state().entries);

  private readonly displayedEntries = computed(() => this.entries().filter(entry => !entry.hideFromProjectRail));

  /** Loading state */
  readonly loading = computed(() => this.state().loading);

  /** Error state */
  readonly error = computed(() => this.state().error);

  /** Current search query */
  readonly searchQuery = computed(() => this.state().searchQuery);

  /** Selected entry ID */
  readonly selectedEntryId = computed(() => this.state().selectedEntryId);

  /** Selected conversation data */
  readonly selectedConversation = computed(() => this.state().selectedConversation);

  /** Entry currently previewed in the main workspace, if any */
  readonly previewEntryId = computed(() => this.state().previewEntryId);

  /** Conversation currently previewed in the main workspace, if any */
  readonly previewConversation = computed(() => {
    const state = this.state();
    if (!state.previewEntryId || state.previewConversation?.entry.id !== state.previewEntryId) {
      return null;
    }

    return state.previewConversation;
  });

  /** Latest advanced history search result */
  readonly advancedSearchResult = computed(() => this.state().advancedSearchResult);

  readonly advancedSearchLoading = computed(() => this.state().advancedSearchLoading);

  readonly advancedSearchError = computed(() => this.state().advancedSearchError);

  readonly expandedSnippets = computed(() => this.state().expandedSnippets);

  /** Entry count */
  readonly entryCount = computed(() => this.displayedEntries().length);

  /** Filtered entries based on search query */
  readonly filteredEntries = computed(() => {
    const query = this.state().searchQuery.toLowerCase().trim();
    const entries = this.displayedEntries();

    if (!query) return entries;

    return entries.filter(entry =>
      matchesOverlayQuery([
        entry.displayName,
        entry.firstUserMessage,
        entry.lastUserMessage,
        entry.workingDirectory,
      ], query)
    );
  });

  /** Check if there are any entries */
  readonly hasEntries = computed(() => this.entryCount() > 0);

  // ============================================
  // Public Actions
  // ============================================

  /**
   * Load history entries from main process
   */
  async loadHistory(): Promise<void> {
    if (this.historyLoad) return this.historyLoad;
    const load = this.loadHistoryEntries();
    this.historyLoad = load;
    try {
      await load;
    } finally {
      if (this.historyLoad === load) this.historyLoad = null;
    }
  }

  private async loadHistoryEntries(): Promise<void> {
    this.state.update(s => ({ ...s, loading: true, error: null }));

    try {
      const response = await this.ipc.listHistory() as {
        success: boolean;
        data?: ConversationHistoryEntry[];
        error?: { message: string };
      };

      if (response.success && response.data) {
        const normalizedEntries = response.data.map(entry => normalizeHistoryEntryProvider(entry));
        this.state.update(s => ({
          ...s,
          entries: normalizedEntries,
          loading: false,
        }));
      } else {
        this.state.update(s => ({
          ...s,
          loading: false,
          error: response.error?.message || 'Failed to load history',
        }));
      }
    } catch {
      this.state.update(s => ({
        ...s,
        loading: false,
        error: 'Failed to load history',
      }));
    }
  }

  /**
   * Load full conversation data for an entry
   */
  async loadConversation(
    entryId: string,
    options: { selectForPreview?: boolean } = {}
  ): Promise<ConversationData | null> {
    const selectForPreview = options.selectForPreview === true;

    this.state.update(s => ({
      ...s,
      loading: true,
      selectedEntryId: selectForPreview ? s.selectedEntryId : entryId,
      selectedConversation: selectForPreview
        ? s.selectedConversation
        : s.selectedEntryId === entryId ? s.selectedConversation : null,
      previewEntryId: selectForPreview ? entryId : s.previewEntryId,
      previewConversation: selectForPreview
        ? s.previewEntryId === entryId ? s.previewConversation : null
        : s.previewConversation,
    }));

    try {
      const response = await this.ipc.loadHistoryEntry(entryId) as {
        success: boolean;
        data?: ConversationData;
        error?: { message: string };
      };

      if (response.success && response.data) {
        const normalizedConversation: ConversationData = {
          ...response.data,
          entry: normalizeHistoryEntryProvider(response.data.entry),
        };
        this.state.update(s => ({
          ...s,
          loading: false,
          selectedConversation: selectForPreview ? s.selectedConversation : normalizedConversation,
          // Opening something else while this loaded wins: a late reply must not take the screen back.
          previewConversation: selectForPreview && s.previewEntryId === entryId ? normalizedConversation : s.previewConversation,
        }));
        return normalizedConversation;
      } else {
        this.state.update(s => ({
          ...s,
          loading: false,
          error: response.error?.message || 'Failed to load conversation',
          previewEntryId: selectForPreview && s.previewEntryId === entryId ? null : s.previewEntryId,
          previewConversation: selectForPreview && s.previewEntryId === entryId ? null : s.previewConversation,
        }));
        return null;
      }
    } catch {
      this.state.update(s => ({
        ...s,
        loading: false,
        error: 'Failed to load conversation',
        previewEntryId: selectForPreview && s.previewEntryId === entryId ? null : s.previewEntryId,
        previewConversation: selectForPreview && s.previewEntryId === entryId ? null : s.previewConversation,
      }));
      return null;
    }
  }

  /**
   * Archive a history entry from the primary workspace index
   */
  async archiveEntry(entryId: string): Promise<boolean> {
    try {
      const response = await this.ipc.archiveHistoryEntry(entryId) as {
        success: boolean;
        error?: { message: string };
      };

      if (response.success) {
        this.state.update(s => ({
          ...s,
          entries: s.entries.map((entry) =>
            entry.id === entryId
              ? { ...entry, archivedAt: Date.now() }
              : entry
          ),
        }));
        return true;
      }

      this.state.update(s => ({
        ...s,
        error: response.error?.message || 'Failed to archive entry',
      }));
      return false;
    } catch {
      this.state.update(s => ({
        ...s,
        error: 'Failed to archive entry',
      }));
      return false;
    }
  }

  async unarchiveEntry(entryId: string): Promise<boolean> {
    try {
      const response = await this.ipc.unarchiveHistoryEntry(entryId);
      if (!response.success) {
        this.state.update((state) => ({ ...state, error: response.error?.message || 'Failed to unarchive entry' }));
        return false;
      }
      this.state.update((state) => ({ ...state, entries: state.entries.map((entry) => entry.id === entryId ? { ...entry, archivedAt: undefined } : entry) }));
      return true;
    } catch {
      this.state.update((state) => ({ ...state, error: 'Failed to unarchive entry' }));
      return false;
    }
  }

  /**
   * Delete a history entry
   */
  async deleteEntry(entryId: string): Promise<boolean> {
    try {
      const response = await this.ipc.deleteHistoryEntry(entryId) as {
        success: boolean;
        error?: { message: string };
      };

      if (response.success) {
        this.state.update(s => ({
          ...s,
          entries: s.entries.filter(e => e.id !== entryId),
          selectedEntryId: s.selectedEntryId === entryId ? null : s.selectedEntryId,
          selectedConversation: s.selectedEntryId === entryId ? null : s.selectedConversation,
          previewEntryId: s.previewEntryId === entryId ? null : s.previewEntryId,
          previewConversation: s.previewEntryId === entryId ? null : s.previewConversation,
        }));
        return true;
      } else {
        this.state.update(s => ({
          ...s,
          error: response.error?.message || 'Failed to delete entry',
        }));
        return false;
      }
    } catch {
      this.state.update(s => ({
        ...s,
        error: 'Failed to delete entry',
      }));
      return false;
    }
  }

  /**
   * Restore a conversation as a new instance
   */
  async restoreEntry(entryId: string, workingDirectory?: string, accountProfileId?: string): Promise<{
    success: boolean;
    instanceId?: string;
    restoredMessages?: unknown[];
    restoreMode?: HistoryRestoreMode;
    error?: string;
  }> {
    this.state.update(s => ({ ...s, loading: true }));

    try {
      const response = await this.ipc.restoreHistory(entryId, workingDirectory, accountProfileId) as {
        success: boolean;
        data?: {
          instanceId: string;
          restoredMessages: unknown[];
          restoreMode?: HistoryRestoreMode;
        };
        error?: { message: string };
      };

      this.state.update(s => ({ ...s, loading: false }));

      if (response.success && response.data) {
        return {
          success: true,
          instanceId: response.data.instanceId,
          restoredMessages: response.data.restoredMessages,
          restoreMode: response.data.restoreMode,
        };
      } else {
        return {
          success: false,
          error: response.error?.message || 'Failed to restore conversation',
        };
      }
    } catch {
      this.state.update(s => ({ ...s, loading: false }));
      return {
        success: false,
        error: 'Failed to restore conversation',
      };
    }
  }

  async searchAdvanced(input: AdvancedHistorySearchInput): Promise<AdvancedHistorySearchResult | null> {
    this.state.update(s => ({
      ...s,
      advancedSearchLoading: true,
      advancedSearchError: null,
    }));

    try {
      const response = await this.ipc.searchHistoryAdvanced(input) as {
        success: boolean;
        data?: AdvancedHistorySearchResult;
        error?: { message: string };
      };

      if (response.success && response.data) {
        const normalized: AdvancedHistorySearchResult = {
          ...response.data,
          entries: response.data.entries.map(entry => normalizeHistoryEntryProvider(entry)),
        };
        this.state.update(s => ({
          ...s,
          advancedSearchResult: normalized,
          advancedSearchLoading: false,
        }));
        return normalized;
      }

      this.state.update(s => ({
        ...s,
        advancedSearchLoading: false,
        advancedSearchError: response.error?.message || 'Failed to search history',
      }));
      return null;
    } catch {
      this.state.update(s => ({
        ...s,
        advancedSearchLoading: false,
        advancedSearchError: 'Failed to search history',
      }));
      return null;
    }
  }

  async searchCurrentProjectOldChats(
    workingDirectory: string,
    query = '',
    page: AdvancedHistorySearchInput['page'] = { pageNumber: 1, pageSize: 10 },
  ): Promise<AdvancedHistorySearchResult | null> {
    const trimmedQuery = query.trim();
    return this.searchAdvanced({
      snippetQuery: trimmedQuery || undefined,
      workingDirectory,
      projectScope: 'current',
      source: 'history-transcript',
      page,
    });
  }

  async expandSnippets(entryId: string, query: string): Promise<HistorySnippet[]> {
    try {
      const response = await this.ipc.expandHistorySnippets(entryId, query) as {
        success: boolean;
        data?: HistorySnippet[];
        error?: { message: string };
      };

      if (response.success && response.data) {
        this.state.update(s => ({
          ...s,
          expandedSnippets: {
            ...s.expandedSnippets,
            [entryId]: response.data!,
          },
        }));
        return response.data;
      }

      this.state.update(s => ({
        ...s,
        advancedSearchError: response.error?.message || 'Failed to expand snippets',
      }));
      return [];
    } catch {
      this.state.update(s => ({
        ...s,
        advancedSearchError: 'Failed to expand snippets',
      }));
      return [];
    }
  }

  /**
   * Clear all history
   */
  async clearAll(): Promise<boolean> {
    try {
      const response = await this.ipc.clearHistory() as {
        success: boolean;
        error?: { message: string };
      };

      if (response.success) {
        this.state.update(s => ({
          ...s,
          entries: [],
          selectedEntryId: null,
          selectedConversation: null,
          previewEntryId: null,
          previewConversation: null,
        }));
        return true;
      } else {
        this.state.update(s => ({
          ...s,
          error: response.error?.message || 'Failed to clear history',
        }));
        return false;
      }
    } catch {
      this.state.update(s => ({
        ...s,
        error: 'Failed to clear history',
      }));
      return false;
    }
  }

  /**
   * Set search query
   */
  setSearchQuery(query: string): void {
    this.state.update(s => ({ ...s, searchQuery: query }));
  }

  /**
   * Clear search query
   */
  clearSearch(): void {
    this.state.update(s => ({ ...s, searchQuery: '' }));
  }

  /**
   * Clear selection
   */
  clearSelection(): void {
    this.state.update(s => ({
      ...s,
      selectedEntryId: null,
      selectedConversation: null,
      previewEntryId: null,
      previewConversation: null,
    }));
  }

  /**
   * Clear error
   */
  clearError(): void {
    this.state.update(s => ({ ...s, error: null }));
  }
}
