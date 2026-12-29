/**
 * Prompt history types for per-instance and per-project prompt recall.
 */

import type { AttentionLevel } from '../attention/attention-level';

export const PROMPT_HISTORY_MAX = 100;
export const PROMPT_HISTORY_STASH_KEY_PREFIX = '__recall_stash__:';

export interface PromptHistoryEntry {
  id: string;
  text: string;
  createdAt: number;
  projectPath?: string;
  provider?: string;
  model?: string;
  wasSlashCommand?: boolean;
}

export interface PromptHistoryRecord {
  instanceId: string;
  entries: PromptHistoryEntry[];
  updatedAt: number;
}

export interface PromptHistoryProjectAlias {
  projectPath: string;
  entries: PromptHistoryEntry[];
  updatedAt: number;
}

export interface PromptHistoryStoreV1 {
  schemaVersion: 1;
  byInstance: Record<string, PromptHistoryRecord>;
  byProject: Record<string, PromptHistoryProjectAlias>;
  lastPrunedAt?: number;
}

export interface PromptHistoryDelta {
  instanceId: string;
  record: PromptHistoryRecord;
  /**
   * Project lists this change touched, keyed by their `projectPath`. A list
   * with no entries was removed. The renderer applies these instead of
   * rebuilding every project list from every session.
   */
  projectAliases?: PromptHistoryProjectAlias[];
}

export interface PromptHistorySnapshot {
  byInstance: Record<string, PromptHistoryRecord>;
  byProject: Record<string, PromptHistoryProjectAlias>;
}

export interface VisibleInstanceOrder {
  computedAt: number;
  instanceIds: string[];
  projectKeys?: string[];
}

export interface SessionPickerItem {
  id: string;
  /** Every ID the session is known by, for finding it by a pasted one. */
  ids?: string[];
  title: string;
  subtitle?: string;
  searchText?: string;
  projectPath?: string;
  provider?: string;
  kind: 'live' | 'history' | 'archived';
  lastActivity?: number;
  frecencyScore: number;
  /**
   * WS-C2 unified attention scale (`src/shared/attention/attention-level.ts`)
   * — only set for `kind: 'live'`, where an instance status exists. Drives
   * the session picker's "Needs You" grouping, the same shared scale
   * Workboard and the mobile gateway use.
   */
  attentionLevel?: AttentionLevel;
}

export interface ModelPickerItem {
  id: string;
  label: string;
  group: string;
  kind: 'model' | 'agent';
  available: boolean;
  disabledReason?: string;
  tags?: string[];
}

export function createPromptHistoryEntryId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }

  return `ph_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}
