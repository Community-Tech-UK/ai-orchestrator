/**
 * Clone-safe message types for the codemem index worker boundary.
 *
 * The index worker owns CasStore, CodeIndexManager, PeriodicScan, and its own
 * codemem.sqlite connection. No Database or SqliteDriver objects cross thread
 * boundaries.
 */

// ── Inbound messages (main → worker) — RPC (have `id`) ───────────────────────

export interface WarmWorkspaceMsg {
  type: 'warm-workspace';
  id: number;
  workspacePath: string;
  /**
   * Refresh an index that already exists, never build one: a re-warm can arrive just after the
   * folder's index was removed, and must not index a deleted worktree again.
   */
  onlyIfIndexed?: boolean;
}

export interface GetIndexStatusMsg {
  type: 'get-index-status';
  id: number;
  workspacePath: string;
}

export interface CancelIndexMsg {
  type: 'cancel-index';
  id: number;
  workspacePath: string;
}

export interface RebuildIndexMsg {
  type: 'rebuild-index';
  id: number;
  workspacePath: string;
}

export interface RemoveWorkspaceIndexMsg {
  type: 'remove-workspace-index';
  id: number;
  workspacePath: string;
}

export interface SearchWorkspaceChunksMsg {
  type: 'search-workspace-chunks';
  id: number;
  workspacePath: string;
  query: string;
  limit: number;
  strongMatchOnly: boolean;
}

export interface GetStatsMsg {
  type: 'get-stats';
  id: number;
}

export interface RunMaintenanceMsg {
  type: 'run-maintenance';
  id: number;
}

export interface ShutdownMsg {
  type: 'shutdown';
  id: number;
}

// ── Inbound messages — fire-and-forget (no `id`) ──────────────────────────────

export interface StopWorkspaceWatcherMsg {
  type: 'stop-workspace-watcher';
  workspacePath: string;
}

export type IndexWorkerRpcMsg =
  | WarmWorkspaceMsg
  | GetIndexStatusMsg
  | CancelIndexMsg
  | RebuildIndexMsg
  | RemoveWorkspaceIndexMsg
  | SearchWorkspaceChunksMsg
  | GetStatsMsg
  | RunMaintenanceMsg
  | ShutdownMsg;
export type IndexWorkerFireForgetMsg = StopWorkspaceWatcherMsg;
export type IndexWorkerInboundMsg = IndexWorkerRpcMsg | IndexWorkerFireForgetMsg;

// ── Outbound messages (worker → main) ────────────────────────────────────────

export interface WorkerReadyMsg {
  type: 'ready';
}

export interface WorkerRpcResponseMsg {
  type: 'rpc-response';
  id: number;
  result?: unknown;
  error?: string;
}

export interface CodeIndexChangedMsg {
  type: 'code-index-changed';
  workspacePath: string;
  workspaceHash: string;
  paths: string[];
  timestamp: number;
}

/** Worker log lines do not reach app.log, so the main process logs this one. */
export interface IgnoreRulesFailedMsg {
  type: 'ignore-rules-failed';
  workspacePath: string;
  error: string;
}

export type IndexWorkerOutboundMsg =
  | WorkerReadyMsg
  | WorkerRpcResponseMsg
  | CodeIndexChangedMsg
  | IgnoreRulesFailedMsg;

// ── Shared result types ───────────────────────────────────────────────────────

/** Returned by the worker after completing a warm-workspace RPC. */
export interface WarmWorkspaceResult {
  /** True when an existing index was found or a cold index completed. */
  indexed: boolean;
  /** Resolved absolute workspace path. */
  absPath: string;
  /** Primary language detected by the indexer (defaults to 'typescript'). */
  primaryLanguage: string;
}

export interface CodeIndexStatusSnapshot {
  workspacePath: string;
  workspaceHash: string;
  state: 'idle' | 'queued' | 'running' | 'complete' | 'failed' | 'cancelled';
  phase: 'none' | 'scanning' | 'chunking' | 'fts' | 'watching';
  totalFiles: number;
  processedFiles: number;
  totalChunks: number;
  processedChunks: number;
  currentPath: string | null;
  startedAt: number | null;
  updatedAt: number;
  completedAt: number | null;
  etaMs: number | null;
  errorMessage: string | null;
}

export interface CodememMaintenanceSnapshot {
  deletedWorkspaceHashes: string[];
  retainedWorkspaceHashes: string[];
  abandoned: {
    deletedWorkspaces: number;
    deletedChunks: number;
    remainingWorkspaces: number;
  };
  deletedOrphanChunks: number;
  deletedLegacyMerkleNodes: number;
  spaceReleaseFinished: boolean;
  vacuum: {
    freedPages: number;
    remainingFreePages: number;
    stoppedReason: string;
  };
  /** False when an open read kept the final WAL checkpoint from completing. */
  walTruncated: boolean;
}
