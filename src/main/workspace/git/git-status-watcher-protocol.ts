export type StatusChangeReason =
  | 'index'
  | 'head'
  | 'refs'
  | 'remotes'
  | 'packed-refs'
  | 'worktree';

export interface GitStatusChangedEvent {
  repoPath: string;
  reason: StatusChangeReason;
  timestamp: number;
}

export interface WatchedReposState {
  watchedRepos: string[];
  /** Repos that should be watched but could not be. Missing folders, and folders git cannot open, are in neither list. */
  failedRepos: string[];
}

export type GitStatusWatcherWorkerInboundMsg =
  | {
      type: 'set-repos';
      id: number;
      repoPaths: string[];
    }
  | {
      type: 'shutdown';
      id: number;
    };

export type GitStatusWatcherWorkerOutboundMsg =
  | ({
      type: 'response';
      id: number;
      ok: true;
    } & WatchedReposState)
  | {
      type: 'response';
      id: number;
      ok: false;
      error: string;
    }
  | {
      /** The worker's folder watches stopped reporting changes, or started again. */
      type: 'watches-quiet';
      quiet: boolean;
    }
  | ({
      /** A repo's files stopped being watched after the reply that listed it. */
      type: 'watched-repos';
    } & WatchedReposState)
  | {
      type: 'status-changed';
      event: GitStatusChangedEvent;
    };
