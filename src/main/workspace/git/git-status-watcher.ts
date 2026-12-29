/**
 * GitStatusWatcher — source-control auto-refresh watcher core.
 *
 * Watches a configurable set of git repositories and emits a debounced
 * `status-changed` event whenever the state visible to `git status` could
 * have changed. The Source Control panel subscribes via IPC and triggers
 * a targeted refresh of the affected repo.
 *
 * Production uses WorkerBackedGitStatusWatcher below so macOS filesystem
 * watcher teardown cannot block the Electron main thread.
 *
 * Three trigger surfaces (per the Phase 2 plan, item 4 rev2):
 *
 *   1. Per-worktree gitdir — `<gitdir>/index`, `<gitdir>/HEAD`,
 *      `<gitdir>/logs/HEAD`. Catches `git add`, commits, branch checkouts.
 *   2. Common gitdir — `<commonDir>/refs/heads/*`, `<commonDir>/refs/remotes/*`,
 *      `<commonDir>/packed-refs`. Catches branch creation/deletion,
 *      remote-tracking updates after fetches (drives ahead/behind chips).
 *   3. Working tree — debounced native recursive `fs.watch`. Catches
 *      unstaged edits without recursively scanning the entire repository
 *      through chokidar, which can exhaust file descriptors in large
 *      repos with generated workdirs or vendored dependencies.
 *
 * **Worktree correctness**: this app creates linked worktrees via
 * `git worktree add` (see `worktree-manager.ts:123`). In a linked
 * worktree `<repo>/.git` is a FILE pointing at
 * `<main-gitdir>/worktrees/<name>/`. The per-worktree index/HEAD live
 * inside that linked gitdir, not at `<repo>/.git/index`. We resolve
 * the actual paths via `git rev-parse --git-dir --git-common-dir` per
 * repo; for non-worktree repos both commands return `<repo>/.git`.
 */

import { EventEmitter } from 'events';
import { execFile } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { promisify } from 'util';
import * as chokidar from 'chokidar';
import { getLogger } from '../../logging/logger';
import { computeBackoff } from '../../util/backoff';
import { registerCleanup as registerGlobalCleanup } from '../../util/cleanup-registry';
import {
  createIsolatedWorkerProcess,
  type IsolatedWorkerProcess,
} from '../../runtime/isolated-worker-process';
import { isPathPrunedByDefault } from '../watcher/watch-ignore';
import { createNativeWorkTreeWatcher, type WorkTreeWatchFactory, type WorkTreeWatcher } from './work-tree-watch';
import type {
  GitStatusChangedEvent,
  GitStatusWatcherWorkerInboundMsg,
  GitStatusWatcherWorkerOutboundMsg,
  StatusChangeReason,
  WatchedReposState,
} from './git-status-watcher-protocol';

export type { GitStatusChangedEvent, StatusChangeReason } from './git-status-watcher-protocol';

const execFileAsync = promisify(execFile);
const logger = getLogger('GitStatusWatcher');

/**
 * Why the status changed. Useful for the renderer to decide what to
 * re-fetch (e.g. ahead/behind chips only need a refetch on `remotes` /
 * `refs` / `packed-refs`; the file list needs a refetch on any reason).
 */
interface RepoWatch {
  repoPath: string;
  gitDir: string;
  commonDir: string;
  gitDirWatcher: chokidar.FSWatcher | null;
  commonDirWatcher: chokidar.FSWatcher | null;
  workTreeWatcher: WorkTreeWatcher | null;
}

/**
 * Default debounce — coalesces rapid-fire events from the same repo +
 * reason into a single emission. 250ms is enough to suppress
 * keystroke-rate worktree events while still feeling instant for the
 * user.
 */
const DEFAULT_DEBOUNCE_MS = 250;
/**
 * Covers starting the worker and opening its watches. A busy Mac alone can take more than 5 seconds over that, and
 * replacing a worker that is only slow throws its progress away.
 */
const DEFAULT_WORKER_RPC_TIMEOUT_MS = 30_000;

/** Waits between tries after a worker fails: 5 s, 15 s, 45 s, 2 min 15 s, 5 min. */
const RESTART_BACKOFF = { baseMs: 5_000, factor: 3, maxMs: 300_000, jitterRatio: 0 };
const MAX_AUTOMATIC_RESTARTS = 5;
/** Shorter healthy spells do not reset the count, so a worker that starts and then dies still reaches the limit. */
const HEALTHY_RESET_MS = 300_000;

export interface GitStatusWatcherOptions {
  /** Override the per-(repo, reason) debounce window. */
  debounceMs?: number;
  /** Inject a non-default worktree watcher for tests. */
  createWorkTreeWatcher?: WorkTreeWatchFactory;
  /**
   * Override how per-repo gitdirs are resolved. Tests inject a stub so
   * the linked-worktree wiring can be exercised without spawning real
   * `git worktree add` setups. Production code passes `undefined` and
   * gets the live `resolveGitDirs` implementation.
   */
  resolveGitDirs?: (repoPath: string) => Promise<{ gitDir: string; commonDir: string } | null>;
}

export interface GitStatusWatcherPort extends EventEmitter {
  setRepos(repoPaths: string[]): Promise<void>;
  stop(): Promise<void>;
  watchedRepos(): string[];
  /** False while changes to the requested repos are not being noticed. Changes emit `watching-changed`. */
  isWatching(): boolean;
}

/**
 * Resolve a repo's per-worktree gitdir and common gitdir.
 *
 * Exported for tests. For non-worktree repos both return `<repo>/.git`;
 * for linked worktrees the gitdir is `<main>/.git/worktrees/<name>`
 * and the common dir is `<main>/.git`.
 *
 * Returns `null` if git says the path isn't a repo it can open. Throws if
 * git gave no answer, which says nothing about the repo.
 */
export async function resolveGitDirs(
  repoPath: string,
  execGit: typeof execFileAsync = execFileAsync,
): Promise<{ gitDir: string; commonDir: string } | null> {
  try {
    const [gitDirResult, commonDirResult] = await Promise.all([
      execGit('git', ['rev-parse', '--git-dir'], { cwd: repoPath, encoding: 'utf-8' }),
      execGit('git', ['rev-parse', '--git-common-dir'], { cwd: repoPath, encoding: 'utf-8' }),
    ]);
    const gitDir = path.resolve(repoPath, String(gitDirResult.stdout).trim());
    const commonDir = path.resolve(repoPath, String(commonDirResult.stdout).trim());
    return { gitDir, commonDir };
  } catch (err) {
    logger.warn('resolveGitDirs failed', { repoPath, error: (err as Error).message });
    // Only a numeric exit code means git ran and refused. One that could not start, or was killed, has no number.
    if (typeof (err as { code?: unknown }).code !== 'number') throw err;
    return null;
  }
}

export class GitStatusWatcher extends EventEmitter {
  private repoWatches = new Map<string, RepoWatch>();
  private readonly failedRepos = new Set<string>();
  private debounceTimers = new Map<string, NodeJS.Timeout>();
  private readonly debounceMs: number;
  private readonly createWorkTreeWatcher: WorkTreeWatchFactory;
  private readonly resolveGitDirsFn: (repoPath: string) => Promise<{ gitDir: string; commonDir: string } | null>;

  /**
   * Serialization chain for `setRepos()`. Without this, two rapid
   * calls (e.g. user switches instance twice before the first ack
   * lands) can both observe an empty `repoWatches`, both skip
   * teardown, and both add watchers — leaving orphan watchers on
   * repos that should no longer be tracked. Chaining each call onto
   * the previous makes last-call-wins the actual final state.
   */
  private setReposChain: Promise<void> = Promise.resolve();

  constructor(opts: GitStatusWatcherOptions = {}) {
    super();
    this.debounceMs = opts.debounceMs ?? DEFAULT_DEBOUNCE_MS;
    this.createWorkTreeWatcher = opts.createWorkTreeWatcher ?? createNativeWorkTreeWatcher;
    this.resolveGitDirsFn = opts.resolveGitDirs ?? resolveGitDirs;
  }

  /**
   * Replace the set of watched repos. Repos in `repoPaths` that are
   * not already being watched get a fresh watcher; repos being watched
   * that are no longer in the set get torn down. Existing watches for
   * repos in both sets are left alone (no churn on a refresh that
   * doesn't change the topology), unless their files are not being
   * watched: those are tried again.
   */
  async setRepos(repoPaths: string[]): Promise<void> {
    // Serialize so concurrent calls don't race on `repoWatches`.
    // We swallow errors on the chain so a single failure doesn't pin
    // every subsequent call; each call still throws/returns normally.
    const next = this.setReposChain.then(() => this.doSetRepos(repoPaths));
    this.setReposChain = next.catch(() => undefined);
    return next;
  }

  private async doSetRepos(repoPaths: string[]): Promise<void> {
    const incoming = new Set(repoPaths);

    // Tear down removed ones, and any whose files are not being watched
    const toRemove: string[] = [];
    for (const [repoPath, watch] of this.repoWatches) {
      if (!incoming.has(repoPath) || !watch.workTreeWatcher) toRemove.push(repoPath);
    }
    await Promise.all(toRemove.map(p => this.stopWatch(p)));
    this.failedRepos.clear();

    // Bring up new ones
    const toAdd = repoPaths.filter(p => !this.repoWatches.has(p));
    await Promise.all(toAdd.map(p => this.startWatch(p)));
  }

  /**
   * Stop all watchers and release resources.
   *
   * Drains the `setReposChain` first so an in-flight `doSetRepos` can't
   * race past us and leave orphan chokidar / native fs watchers after
   * we've cleared bookkeeping.
   */
  async stop(): Promise<void> {
    // Wait for any in-flight setRepos to settle. Errors on the chain
    // are already swallowed by the catch in `setRepos()`, so this
    // never throws.
    await this.setReposChain;

    const repoPaths = Array.from(this.repoWatches.keys());
    await Promise.all(repoPaths.map(p => this.stopWatch(p)));

    for (const timer of this.debounceTimers.values()) {
      clearTimeout(timer);
    }
    this.debounceTimers.clear();
  }

  /** Repos whose files are being watched. Emits `watched-repos-changed` when one stops by itself. */
  watchedRepos(): string[] {
    return Array.from(this.repoWatches.values()).filter(watch => watch.workTreeWatcher).map(watch => watch.repoPath);
  }

  state(): WatchedReposState {
    return { watchedRepos: this.watchedRepos(), failedRepos: [...this.failedRepos] };
  }

  // ---------------------------------------------------------------------
  // Private
  // ---------------------------------------------------------------------

  /** A folder deleted since it was requested has nothing to watch, so it is not a failure. */
  private markFailed(repoPath: string): void {
    if (fs.existsSync(repoPath)) this.failedRepos.add(repoPath);
  }

  private async startWatch(repoPath: string): Promise<void> {
    const dirs = await this.resolveGitDirsFn(repoPath).catch(() => 'failed' as const); // it has logged why
    if (dirs === 'failed') {
      this.markFailed(repoPath);
      return;
    }
    if (!dirs) {
      logger.debug('startWatch: skipping non-repo', { repoPath });
      return;
    }
    const { gitDir, commonDir } = dirs;

    // -----------------------------------------------------------------
    // 1. Per-worktree gitdir watcher
    //    Files may not exist yet (a fresh repo has no index until first
    //    add). chokidar handles non-existent paths gracefully — it just
    //    watches the parent dir and emits an 'add' event when the file
    //    appears.
    // -----------------------------------------------------------------
    const gitDirPaths = [
      path.join(gitDir, 'index'),
      path.join(gitDir, 'HEAD'),
      path.join(gitDir, 'logs', 'HEAD'),
    ];
    const gitDirWatcher = chokidar.watch(gitDirPaths, {
      ignoreInitial: true,
      persistent: true,
      // Use polling fallback only if needed; native FS events are fine
      // for these small known files.
      atomic: 100, // many tools (incl. git) write atomically via rename
    });

    const onGitDirEvent = (filePath: string) => {
      const reason: StatusChangeReason = path.basename(filePath) === 'index' ? 'index' : 'head';
      this.emitDebounced(repoPath, reason);
    };
    gitDirWatcher.on('change', onGitDirEvent);
    gitDirWatcher.on('add', onGitDirEvent);
    gitDirWatcher.on('unlink', onGitDirEvent);
    gitDirWatcher.on('error', err =>
      logger.warn('gitdir watcher error', { repoPath, error: errorMessage(err) }),
    );

    // -----------------------------------------------------------------
    // 2. Common-dir watcher (refs, packed-refs)
    // -----------------------------------------------------------------
    const commonDirPaths = [
      path.join(commonDir, 'refs'),
      path.join(commonDir, 'packed-refs'),
    ];
    const commonDirWatcher = chokidar.watch(commonDirPaths, {
      ignoreInitial: true,
      persistent: true,
      depth: 99,
    });
    const onCommonDirEvent = (filePath: string) => {
      const relPath = path.relative(commonDir, filePath);
      let reason: StatusChangeReason = 'refs';
      if (relPath === 'packed-refs') reason = 'packed-refs';
      else if (relPath.startsWith(`refs${path.sep}remotes${path.sep}`)) reason = 'remotes';
      this.emitDebounced(repoPath, reason);
    };
    commonDirWatcher.on('change', onCommonDirEvent);
    commonDirWatcher.on('add', onCommonDirEvent);
    commonDirWatcher.on('unlink', onCommonDirEvent);
    commonDirWatcher.on('error', err =>
      logger.warn('common-dir watcher error', { repoPath, error: errorMessage(err) }),
    );

    // -----------------------------------------------------------------
    // 3. Working-tree watcher via native fs.watch.
    //    Chokidar recursively scans a tree during watcher setup, even
    //    with ignoreInitial. On large repos that can hold tens of
    //    thousands of descriptors and make later spawn() calls fail
    //    with EBADF/EMFILE. Native recursive fs.watch gives us a cheap
    //    "something in this repo changed" signal without the scan.
    // -----------------------------------------------------------------
    const workTreeWatcher = this.createWorkTreeWatcher(repoPath, (changedPath) => {
      if (!isPathPrunedByDefault(repoPath, changedPath)) {
        this.emitDebounced(repoPath, 'worktree');
      }
    }, () => {
      const watch = this.repoWatches.get(repoPath);
      if (!watch) return;
      watch.workTreeWatcher = null;
      this.markFailed(repoPath);
      this.emit('watched-repos-changed');
    });

    this.repoWatches.set(repoPath, {
      repoPath,
      gitDir,
      commonDir,
      gitDirWatcher,
      commonDirWatcher,
      workTreeWatcher,
    });

    if (!workTreeWatcher) this.markFailed(repoPath);

    logger.debug('startWatch: now watching', { repoPath, gitDir, commonDir });
  }

  private async stopWatch(repoPath: string): Promise<void> {
    const watch = this.repoWatches.get(repoPath);
    if (!watch) return;

    const closes: Promise<unknown>[] = [];
    if (watch.gitDirWatcher) closes.push(watch.gitDirWatcher.close());
    if (watch.commonDirWatcher) closes.push(watch.commonDirWatcher.close());
    if (watch.workTreeWatcher) {
      closes.push(Promise.resolve(watch.workTreeWatcher.close()));
    }
    try {
      await Promise.all(closes);
    } catch (err) {
      logger.warn('stopWatch: close error (ignored)', { repoPath, error: (err as Error).message });
    }

    // Drop pending debounce timers for this repo.
    for (const key of Array.from(this.debounceTimers.keys())) {
      if (key.startsWith(`${repoPath}::`)) {
        clearTimeout(this.debounceTimers.get(key)!);
        this.debounceTimers.delete(key);
      }
    }

    this.repoWatches.delete(repoPath);
    logger.debug('stopWatch: stopped', { repoPath });
  }

  private emitDebounced(repoPath: string, reason: StatusChangeReason): void {
    const key = `${repoPath}::${reason}`;
    const existing = this.debounceTimers.get(key);
    if (existing) clearTimeout(existing);

    const timer = setTimeout(() => {
      this.debounceTimers.delete(key);
      const event: GitStatusChangedEvent = {
        repoPath,
        reason,
        timestamp: Date.now(),
      };
      this.emit('status-changed', event);
    }, this.debounceMs);

    this.debounceTimers.set(key, timer);
  }
}

type GitStatusWatcherWorkerProcess =
  IsolatedWorkerProcess<GitStatusWatcherWorkerInboundMsg, GitStatusWatcherWorkerOutboundMsg>;

const NO_REPOS: WatchedReposState = { watchedRepos: [], failedRepos: [] };

interface PendingWorkerRpc {
  resolve: (state: WatchedReposState) => void;
  reject: (error: Error) => void;
  timeout: NodeJS.Timeout;
}

export interface WorkerBackedGitStatusWatcherOptions {
  rpcTimeoutMs?: number;
  workerFactory?: () => GitStatusWatcherWorkerProcess;
  registerCleanup?: (cleanup: () => void | Promise<void>) => void | (() => void);
}

/**
 * Runs the watcher in its own process and replaces that process when it fails.
 *
 * Opening watches is slow when macOS's file-change service is struggling, and every new worker adds to its load. So
 * replacements wait longer each time, stop after a limit, and never overlap the process they replace.
 */
export class WorkerBackedGitStatusWatcher extends EventEmitter implements GitStatusWatcherPort {
  private worker: GitStatusWatcherWorkerProcess | null = null;
  /** A worker told to stop whose exit has not been seen yet. */
  private retiring: GitStatusWatcherWorkerProcess | null = null;
  private pending = new Map<number, PendingWorkerRpc>();
  private rpcId = 0;
  private readonly rpcTimeoutMs: number;
  private readonly workerFactory: () => GitStatusWatcherWorkerProcess;
  private readonly desiredRepos = new Set<string>();
  private repoState: WatchedReposState = NO_REPOS;
  private stopping = false;
  private watching = true;
  /** The worker is running, but its watches have stopped reporting changes. */
  private watchesQuiet = false;
  private healthySince: number | null = null;
  private failures = 0;
  private nextStartAt = 0;
  private startTimer: NodeJS.Timeout | null = null;

  constructor(options: WorkerBackedGitStatusWatcherOptions = {}) {
    super();
    this.rpcTimeoutMs = options.rpcTimeoutMs ?? DEFAULT_WORKER_RPC_TIMEOUT_MS;
    this.workerFactory = options.workerFactory ?? makeGitStatusWatcherWorker;
    const register = options.registerCleanup ?? registerGlobalCleanup;
    register(() => this.stop());
  }

  async setRepos(repoPaths: string[]): Promise<void> {
    this.stopping = false;
    this.desiredRepos.clear();
    for (const repoPath of repoPaths) {
      this.desiredRepos.add(repoPath);
    }
    if (!this.worker && (this.retiring || Date.now() < this.nextStartAt)) {
      this.setWatching(this.desiredRepos.size === 0);
      this.scheduleStart();
      return;
    }
    await this.syncWorker();
  }

  async stop(): Promise<void> {
    this.stopping = true;
    this.clearStartTimer();
    this.failAllPending(new Error('git status watcher stopped'));
    this.repoState = NO_REPOS;
    this.desiredRepos.clear();
    const worker = this.worker;
    this.worker = null;
    if (worker) {
      await this.retire(worker);
    }
  }

  watchedRepos(): string[] {
    return [...this.repoState.watchedRepos];
  }

  isWatching(): boolean {
    return this.watching;
  }

  private async syncWorker(): Promise<void> {
    let worker: GitStatusWatcherWorkerProcess | null = null;
    const id = this.nextId();
    let state: WatchedReposState;
    try {
      worker = this.worker ?? this.startWorker();
      state = await this.postRpc(worker, { type: 'set-repos', id, repoPaths: [...this.desiredRepos] });
    } catch (error) {
      // Several requests can be waiting on one worker. The first failure retires it; the rest find it already replaced.
      if (this.worker === worker) {
        this.handleWorkerFailure(errorMessage(error));
      }
      return;
    }
    if (!this.watchesQuiet) this.healthySince ??= Date.now();
    // An answer to an older request says nothing about the repos wanted now.
    if (id !== this.rpcId) return;
    this.updateRepoState(state);
  }

  private startWorker(): GitStatusWatcherWorkerProcess {
    this.clearStartTimer();
    const worker = this.workerFactory();
    this.worker = worker;
    this.watchesQuiet = false;
    worker.on('message', message => this.handleWorkerMessage(worker, message));
    worker.on('error', error => {
      if (this.worker === worker) this.handleWorkerFailure(errorMessage(error));
    });
    worker.on('exit', (code, signal) => {
      if (this.worker === worker) {
        this.handleWorkerFailure(`worker exited (${code ?? 'null'} ${signal ?? 'null'})`);
      }
      if (this.retiring === worker) {
        this.retiring = null;
        this.scheduleStart();
      }
    });
    return worker;
  }

  private handleWorkerFailure(reason: string): void {
    const now = Date.now();
    this.endHealthySpell(now);
    this.failures += 1;
    const waitMs = computeBackoff(Math.min(this.failures, MAX_AUTOMATIC_RESTARTS) - 1, RESTART_BACKOFF);
    this.nextStartAt = now + waitMs;
    logger.warn('git status watcher worker failed', {
      error: reason,
      failures: this.failures,
      retryInMs: this.failures > MAX_AUTOMATIC_RESTARTS ? null : waitMs,
    });

    const worker = this.worker;
    this.worker = null;
    this.repoState = NO_REPOS;
    this.failAllPending(new Error('git status watcher worker restarting'));
    if (worker) {
      void this.retire(worker);
    }
    this.setWatching(this.desiredRepos.size === 0);
    this.scheduleStart();
  }

  /** A long enough healthy spell clears earlier failures. Time spent hearing no changes is not part of one. */
  private endHealthySpell(now: number): void {
    if (this.healthySince !== null && now - this.healthySince >= HEALTHY_RESET_MS) {
      this.failures = 0;
    }
    this.healthySince = null;
  }

  private async retire(worker: GitStatusWatcherWorkerProcess): Promise<void> {
    this.retiring = worker;
    await worker.terminate().catch(err =>
      logger.warn('git status watcher worker terminate failed', { error: errorMessage(err) }),
    );
  }

  /** Arrange the next try, unless something else has to happen first: that something calls this again. */
  private scheduleStart(): void {
    if (this.stopping || this.worker || this.retiring || this.startTimer || this.desiredRepos.size === 0) {
      return;
    }
    if (this.failures > MAX_AUTOMATIC_RESTARTS) {
      return;
    }
    this.startTimer = setTimeout(() => {
      this.startTimer = null;
      if (this.desiredRepos.size > 0) void this.syncWorker();
    }, Math.max(0, this.nextStartAt - Date.now()));
    this.startTimer.unref();
  }

  private clearStartTimer(): void {
    if (this.startTimer) clearTimeout(this.startTimer);
    this.startTimer = null;
  }

  private updateRepoState({ watchedRepos, failedRepos }: WatchedReposState): void {
    this.repoState = { watchedRepos, failedRepos };
    if (failedRepos.length > 0) logger.warn('some repos could not be watched', { failedRepos });
    this.updateWatching();
  }

  /** Watching means no requested repo failed to be watched, and the watches are reporting changes. */
  private updateWatching(): void {
    const healthy = this.repoState.failedRepos.length === 0 && !this.watchesQuiet;
    this.setWatching(this.desiredRepos.size === 0 || healthy);
  }

  private setWatching(watching: boolean): void {
    if (this.watching === watching) return;
    this.watching = watching;
    this.emit('watching-changed', watching);
  }

  private handleWorkerMessage(
    worker: GitStatusWatcherWorkerProcess,
    message: GitStatusWatcherWorkerOutboundMsg,
  ): void {
    if (this.worker !== worker) {
      return;
    }

    if (message.type === 'status-changed') {
      this.emit('status-changed', message.event);
      return;
    }

    if (message.type === 'watches-quiet') {
      logger.warn(message.quiet ? 'git status watches went quiet' : 'git status watches are working again');
      this.watchesQuiet = message.quiet;
      if (message.quiet) this.endHealthySpell(Date.now());
      else this.healthySince ??= Date.now();
      this.updateWatching();
      return;
    }

    if (message.type === 'watched-repos') {
      this.updateRepoState(message);
      return;
    }

    const pending = this.pending.get(message.id);
    if (!pending) {
      return;
    }
    clearTimeout(pending.timeout);
    this.pending.delete(message.id);
    if (message.ok) {
      pending.resolve(message);
    } else {
      pending.reject(new Error(message.error));
    }
  }

  private postRpc(
    worker: GitStatusWatcherWorkerProcess,
    message: GitStatusWatcherWorkerInboundMsg,
  ): Promise<WatchedReposState> {
    return new Promise<WatchedReposState>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(message.id);
        reject(new Error(`git status watcher worker RPC timed out after ${this.rpcTimeoutMs}ms`));
      }, this.rpcTimeoutMs);
      timeout.unref();
      this.pending.set(message.id, { resolve, reject, timeout });
      try {
        worker.postMessage(message);
      } catch (error) {
        clearTimeout(timeout);
        this.pending.delete(message.id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  private failAllPending(error: Error): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timeout);
      pending.reject(error);
    }
    this.pending.clear();
  }

  private nextId(): number {
    this.rpcId += 1;
    return this.rpcId;
  }
}

// ---------------------------------------------------------------------------
// Singleton accessor (matches the codebase pattern: lazy getter +
// reset hook for tests)
// ---------------------------------------------------------------------------

let watcherInstance: GitStatusWatcherPort | null = null;

export function getGitStatusWatcher(): GitStatusWatcherPort {
  if (!watcherInstance) {
    watcherInstance = new WorkerBackedGitStatusWatcher();
  }
  return watcherInstance;
}

function makeGitStatusWatcherWorker(): GitStatusWatcherWorkerProcess {
  const jsEntry = path.join(__dirname, 'git-status-watcher-worker-main.js');
  const entry = fs.existsSync(jsEntry)
    ? jsEntry
    : path.join(__dirname, 'git-status-watcher-worker-main.ts');
  return createIsolatedWorkerProcess<GitStatusWatcherWorkerInboundMsg, GitStatusWatcherWorkerOutboundMsg>({
    name: 'git status watcher worker',
    entrypoint: entry,
  });
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  return String(err);
}
