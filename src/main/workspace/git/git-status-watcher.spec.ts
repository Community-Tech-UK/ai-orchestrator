/**
 * GitStatusWatcher tests.
 *
 * Two halves:
 *
 *   1. `resolveGitDirs` — pure function over `git rev-parse` output.
 *      Tests the linked-worktree case the plan flagged as load-bearing:
 *      `<repo>/.git` is a FILE pointing at `<main-gitdir>/worktrees/<name>`,
 *      and `--git-dir` / `--git-common-dir` return DIFFERENT paths. A
 *      naive implementation that watches `<repo>/.git/index` would
 *      silently never fire.
 *
 *   2. `GitStatusWatcher.setRepos` lifecycle — uses a mock chokidar
 *      module and a mock native worktree watcher so we can drive events
 *      synchronously and assert on the emitted `status-changed` events.
 *
 * No real chokidar and no real file watches. Some tests run git on this checkout or a temporary folder.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { EventEmitter } from 'events';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import * as path from 'path';

// ---------------------------------------------------------------------------
// Mock chokidar BEFORE importing the system under test.
// ---------------------------------------------------------------------------

interface MockWatcher {
  on: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
  emit: (event: string, ...args: unknown[]) => void;
  watchedPaths: string[];
}

const createdWatchers: MockWatcher[] = [];

vi.mock('chokidar', () => ({
  watch: (paths: string[] | string) => {
    const handlers = new Map<string, ((...args: unknown[]) => void)[]>();
    const watcher: MockWatcher = {
      on: vi.fn((event: string, cb: (...args: unknown[]) => void) => {
        const list = handlers.get(event) ?? [];
        list.push(cb);
        handlers.set(event, list);
        return watcher;
      }),
      close: vi.fn().mockResolvedValue(undefined),
      emit: (event: string, ...args: unknown[]) => {
        for (const cb of handlers.get(event) ?? []) cb(...args);
      },
      watchedPaths: Array.isArray(paths) ? [...paths] : [paths],
    };
    createdWatchers.push(watcher);
    return watcher;
  },
}));

// ---------------------------------------------------------------------------
// Mock the native worktree watcher so we don't spin up real fs watches for
// the working-tree surface.
// ---------------------------------------------------------------------------

class MockWorkTreeWatcher {
  close = vi.fn().mockResolvedValue(undefined);

  constructor(
    readonly repoPath: string,
    private readonly onChange: (changedPath: string) => void,
    readonly stopByItself: () => void,
  ) {}

  fireChange(changedPath = path.join(this.repoPath, 'src', 'file.ts')): void {
    this.onChange(changedPath);
  }
}

const createdWorkTreeWatchers: MockWorkTreeWatcher[] = [];

function workPath(...segments: string[]): string {
  return path.resolve(path.join(path.sep, 'work', ...segments));
}

function createMockWorkTreeWatcher(
  repoPath: string,
  onChange: (changedPath: string) => void,
  onStopped: () => void,
): MockWorkTreeWatcher {
  const watcher = new MockWorkTreeWatcher(repoPath, onChange, onStopped);
  createdWorkTreeWatchers.push(watcher);
  return watcher;
}

// ---------------------------------------------------------------------------
// Now import the system under test.
// ---------------------------------------------------------------------------

import {
  GitStatusWatcher,
  WorkerBackedGitStatusWatcher,
  resolveGitDirs,
  type GitStatusChangedEvent,
} from './git-status-watcher';
import type {
  GitStatusWatcherWorkerInboundMsg,
  GitStatusWatcherWorkerOutboundMsg,
} from './git-status-watcher-protocol';

beforeEach(() => {
  createdWatchers.length = 0;
  createdWorkTreeWatchers.length = 0;
});

afterEach(() => {
  vi.useRealTimers();
});

/** Flush a debounceMs: 0 `setTimeout(fn, 0)` emission under fake timers. */
async function flushZeroDebounce(): Promise<void> {
  await vi.advanceTimersByTimeAsync(1);
}

// ---------------------------------------------------------------------------
// resolveGitDirs
// ---------------------------------------------------------------------------

describe('resolveGitDirs', () => {
  it('returns identical paths for a normal (non-worktree) repo', async () => {
    const fakeExec = vi.fn().mockImplementation(
      async (_cmd: string, args: string[]) => {
        const which = args[1];
        if (which === '--git-dir') return { stdout: '.git\n' };
        if (which === '--git-common-dir') return { stdout: '.git\n' };
        throw new Error('unexpected args');
      },
    );

    const repoPath = workPath('normal-repo');
    const result = await resolveGitDirs(repoPath, fakeExec as never);
    expect(result).toEqual({
      gitDir: path.join(repoPath, '.git'),
      commonDir: path.join(repoPath, '.git'),
    });
  });

  it('returns DIFFERENT paths for a linked worktree (regression for the plan-flagged bug)', async () => {
    // A linked worktree's `git rev-parse --git-dir` points at the
    // main repo's `.git/worktrees/<name>` directory; `--git-common-dir`
    // points at the shared `.git` itself.
    const fakeExec = vi.fn().mockImplementation(
      async (_cmd: string, args: string[]) => {
        const which = args[1];
        if (which === '--git-dir') {
          return { stdout: path.join(workPath('main'), '.git', 'worktrees', 'feature') + '\n' };
        }
        if (which === '--git-common-dir') {
          return { stdout: path.join(workPath('main'), '.git') + '\n' };
        }
        throw new Error('unexpected args');
      },
    );

    const result = await resolveGitDirs(workPath('worktree-feature'), fakeExec as never);
    expect(result).not.toBeNull();
    expect(result!.gitDir).toBe(path.join(workPath('main'), '.git', 'worktrees', 'feature'));
    expect(result!.commonDir).toBe(path.join(workPath('main'), '.git'));
    expect(result!.gitDir).not.toBe(result!.commonDir);
  });

  it('returns null when git fails (e.g. path is not a repo)', async () => {
    const fakeExec = vi.fn().mockRejectedValue(Object.assign(new Error('not a git repository'), { code: 128 }));
    const result = await resolveGitDirs(path.join(path.sep, 'tmp', 'not-a-repo'), fakeExec as never);
    expect(result).toBeNull();
  });

  it.each(['EBADF', null])('throws when git could not start or was killed (code %s), which says nothing about the repo', async code => {
    const fakeExec = vi.fn().mockRejectedValue(Object.assign(new Error('no answer'), { code }));
    await expect(resolveGitDirs(workPath('repo'), fakeExec as never)).rejects.toThrow('no answer');
  });

  // Phase 2 plan: "git rev-parse --git-dir and --git-common-dir can
  // return relative paths. Resolve each non-absolute output against the
  // repo working directory before handing it to chokidar."
  it('resolves relative gitdir/common-dir outputs against the repo cwd', async () => {
    const fakeExec = vi.fn().mockImplementation(
      async (_cmd: string, args: string[]) => {
        const which = args[1];
        // Plain `.git` (relative) is the most common case for a non-
        // worktree repo. Even with the linked-worktree shape git can
        // emit relative paths depending on how the repo was created.
        if (which === '--git-dir') return { stdout: '.git\n' };
        if (which === '--git-common-dir') return { stdout: '.git\n' };
        throw new Error('unexpected args');
      },
    );
    const repoPath = workPath('sub', 'repo');
    const result = await resolveGitDirs(repoPath, fakeExec as never);
    expect(result).not.toBeNull();
    // Both must be absolute paths anchored at the repo cwd.
    expect(result!.gitDir).toBe(path.join(repoPath, '.git'));
    expect(result!.commonDir).toBe(path.join(repoPath, '.git'));
  });
});

// ---------------------------------------------------------------------------
// GitStatusWatcher.setRepos lifecycle + event surfaces
// ---------------------------------------------------------------------------

describe('GitStatusWatcher', () => {
  let watcher: GitStatusWatcher;
  let events: GitStatusChangedEvent[];

  function setupWatcher(opts: { debounceMs?: number } = {}) {
    watcher = new GitStatusWatcher({
      // Default to 0ms so we don't need fake timers in basic tests.
      debounceMs: opts.debounceMs ?? 0,
      createWorkTreeWatcher: createMockWorkTreeWatcher,
    });
    events = [];
    watcher.on('status-changed', e => events.push(e));
  }

  // Lifecycle tests fall into two groups:
  //   - "real repo" tests use `process.cwd()` so the production
  //     `resolveGitDirs` runs against this project's actual `.git`.
  //     They exercise the real chokidar + path-resolution path.
  //   - "stubbed" tests pass `resolveGitDirs: async () => ({...})` to
  //     the watcher constructor for cases that need a specific layout
  //     (e.g. linked worktrees) or deterministic timing.

  afterEach(async () => {
    await watcher?.stop();
  });

  it('starts and stops watchers (real repo)', async () => {
    setupWatcher();
    const repoPath = process.cwd(); // this project IS a git repo

    await watcher.setRepos([repoPath]);
    expect(watcher.watchedRepos()).toEqual([repoPath]);
    // The native worktree watcher was created for the working tree.
    expect(createdWorkTreeWatchers.length).toBe(1);
    expect(createdWorkTreeWatchers[0].repoPath).toBe(repoPath);
    // Two chokidar watchers were created (gitdir + commonDir).
    expect(createdWatchers.length).toBe(2);

    await watcher.setRepos([]);
    expect(watcher.watchedRepos()).toEqual([]);
    expect(createdWorkTreeWatchers[0].close).toHaveBeenCalledOnce();
    expect(createdWatchers.every(w => w.close.mock.calls.length > 0)).toBe(true);
  });

  it('preserves existing watches when setRepos overlaps', async () => {
    setupWatcher();
    const repoA = process.cwd();

    // Initial: just A
    await watcher.setRepos([repoA]);
    const watchersAfterA = createdWatchers.length;
    const worktreeWatchersAfterA = createdWorkTreeWatchers.length;

    // Setting the same set again should NOT churn watchers
    await watcher.setRepos([repoA]);
    expect(createdWatchers.length).toBe(watchersAfterA);
    expect(createdWorkTreeWatchers.length).toBe(worktreeWatchersAfterA);
    expect(watcher.watchedRepos()).toEqual([repoA]);
  });

  const gitDirsIn = async (repoPath: string) => ({
    gitDir: path.join(repoPath, '.git'),
    commonDir: path.join(repoPath, '.git'),
  });
  // Folders that exist, because a deleted one does not count as a failure.
  const existing = [path.resolve('src'), path.resolve('scripts')];

  it('reports a repo whose files cannot be watched, and tries it again when asked', async () => {
    let failing = true;
    watcher = new GitStatusWatcher({
      createWorkTreeWatcher: (...args) => (failing && args[0] === existing[1] ? null : createMockWorkTreeWatcher(...args)),
      resolveGitDirs: gitDirsIn,
    });

    await watcher.setRepos(existing);
    expect(watcher.state()).toEqual({ watchedRepos: [existing[0]], failedRepos: [existing[1]] });

    failing = false;
    await watcher.setRepos(existing);
    expect(watcher.state()).toEqual({ watchedRepos: existing, failedRepos: [] });
    expect(createdWorkTreeWatchers.map(w => w.repoPath)).toEqual(existing);
    // The failed repo's first pair of git-folder watches was closed, not left behind.
    expect(createdWatchers.map(w => w.close.mock.calls.length)).toEqual([0, 0, 1, 1, 0, 0]);
  });

  it('reports a repo when git could not be started, and tries it again when asked', async () => {
    const resolve = vi.fn(gitDirsIn).mockRejectedValueOnce(new Error('spawn git EBADF'));
    watcher = new GitStatusWatcher({ createWorkTreeWatcher: createMockWorkTreeWatcher, resolveGitDirs: resolve });
    await watcher.setRepos([existing[0]]);
    expect(watcher.state()).toEqual({ watchedRepos: [], failedRepos: [existing[0]] });
    await watcher.setRepos([existing[0]]);
    expect(watcher.state()).toEqual({ watchedRepos: [existing[0]], failedRepos: [] });
  });

  it('reports a repo whose file watch stops by itself, and says so', async () => {
    watcher = new GitStatusWatcher({ createWorkTreeWatcher: createMockWorkTreeWatcher, resolveGitDirs: gitDirsIn });
    const changed = vi.fn();
    watcher.on('watched-repos-changed', changed);
    await watcher.setRepos([existing[0]]);

    createdWorkTreeWatchers[0].stopByItself();
    expect(watcher.state()).toEqual({ watchedRepos: [], failedRepos: [existing[0]] });
    expect(changed).toHaveBeenCalledOnce();

    await watcher.setRepos([existing[0]]);
    expect(watcher.state()).toEqual({ watchedRepos: [existing[0]], failedRepos: [] });
  });

  it('does not count a deleted folder, or a leftover checkout git cannot open, as a failure', async () => {
    const leftover = mkdtempSync(path.join(tmpdir(), 'leftover-checkout-'));
    writeFileSync(path.join(leftover, '.git'), 'gitdir: /no/such/place\n');
    try {
      watcher = new GitStatusWatcher({ createWorkTreeWatcher: createMockWorkTreeWatcher });
      await watcher.setRepos([leftover, workPath('deleted')]);
      expect(watcher.state()).toEqual({ watchedRepos: [], failedRepos: [] });
    } finally {
      rmSync(leftover, { recursive: true });
    }
  });

  it('emits status-changed with reason="worktree" when the native worktree watcher fires', async () => {
    setupWatcher();
    const repoPath = process.cwd();
    await watcher.setRepos([repoPath]);

    vi.useFakeTimers();
    try {
      createdWorkTreeWatchers[0].fireChange();
      // 0ms debounce: event fires asynchronously through setTimeout(fn, 0).
      await flushZeroDebounce();

      expect(events.length).toBeGreaterThanOrEqual(1);
      const matching = events.filter(e => e.reason === 'worktree' && e.repoPath === repoPath);
      expect(matching.length).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('emits status-changed with reason="index" when the gitdir index changes', async () => {
    setupWatcher();
    const repoPath = process.cwd();
    await watcher.setRepos([repoPath]);

    // Find the gitdir watcher — first chokidar watcher created.
    const gitDirWatcher = createdWatchers[0];
    const indexPath = gitDirWatcher.watchedPaths.find(p => path.basename(p) === 'index');
    expect(indexPath).toBeDefined();

    vi.useFakeTimers();
    try {
      gitDirWatcher.emit('change', indexPath!);
      await flushZeroDebounce();

      const indexEvents = events.filter(e => e.reason === 'index');
      expect(indexEvents.length).toBe(1);
      expect(indexEvents[0].repoPath).toBe(repoPath);
    } finally {
      vi.useRealTimers();
    }
  });

  it('emits status-changed with reason="head" when HEAD changes', async () => {
    setupWatcher();
    const repoPath = process.cwd();
    await watcher.setRepos([repoPath]);

    const gitDirWatcher = createdWatchers[0];
    const headPath = gitDirWatcher.watchedPaths.find(
      p => path.basename(p) === 'HEAD' && !p.split(path.sep).includes('logs'),
    );
    expect(headPath).toBeDefined();

    vi.useFakeTimers();
    try {
      gitDirWatcher.emit('change', headPath!);
      await flushZeroDebounce();

      expect(events.filter(e => e.reason === 'head').length).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('debounces rapid same-reason events on the same repo', async () => {
    setupWatcher({ debounceMs: 50 });
    const repoPath = process.cwd();
    await watcher.setRepos([repoPath]);

    vi.useFakeTimers();
    try {
      // Fire 5 events in rapid succession
      for (let i = 0; i < 5; i++) createdWorkTreeWatchers[0].fireChange();

      // No emission yet
      expect(events.filter(e => e.reason === 'worktree').length).toBe(0);

      // Advance past the debounce window
      await vi.advanceTimersByTimeAsync(60);
      expect(events.filter(e => e.reason === 'worktree').length).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('stop() drains the setReposChain so no watchers leak past teardown', async () => {
    let resolveCount = 0;
    watcher = new GitStatusWatcher({
      debounceMs: 0,
      createWorkTreeWatcher: createMockWorkTreeWatcher,
      resolveGitDirs: async (repoPath) => {
        resolveCount++;
        // Yield so stop() can be called mid-setRepos.
        await new Promise(r => setTimeout(r, 10));
        return { gitDir: path.join(repoPath, '.git'), commonDir: path.join(repoPath, '.git') };
      },
    });

    // Fire a setRepos and stop() back-to-back; both must settle without
    // leaving the watcher in a half-state.
    const repoA = workPath('A');
    const repoB = workPath('B');
    const inflight = watcher.setRepos([repoA, repoB]);
    await watcher.stop();
    await inflight;

    // After stop+setRepos drain: no repos watched, no native worktree
    // watchers held, no chokidar watchers still alive.
    expect(watcher.watchedRepos()).toEqual([]);
    // All worktree watchers opened during the in-flight setRepos should
    // have been closed as part of the cleanup.
    expect(createdWorkTreeWatchers.every(w => w.close.mock.calls.length > 0)).toBe(true);
    // All chokidar watchers created should be closed.
    for (const w of createdWatchers) {
      expect(w.close.mock.calls.length).toBeGreaterThanOrEqual(1);
    }
    expect(resolveCount).toBeGreaterThanOrEqual(1);
  });

  it('serializes concurrent setRepos calls — last call wins, no orphan watchers', async () => {
    // Use an injected resolver that adds a tiny artificial delay so
    // the first setRepos doesn't synchronously complete before the
    // second starts.
    let resolveCount = 0;
    watcher = new GitStatusWatcher({
      debounceMs: 0,
      createWorkTreeWatcher: createMockWorkTreeWatcher,
      resolveGitDirs: async (repoPath) => {
        resolveCount++;
        // Yield to let the second setRepos enter doSetRepos before
        // this one resolves — exercises the race.
        await new Promise(r => setTimeout(r, 10));
        return { gitDir: path.join(repoPath, '.git'), commonDir: path.join(repoPath, '.git') };
      },
    });
    events = [];
    watcher.on('status-changed', e => events.push(e));

    // Fire two calls without awaiting the first.
    const repoA = workPath('A');
    const repoB = workPath('B');
    const repoC = workPath('C');
    const firstCall = watcher.setRepos([repoA, repoB]);
    const secondCall = watcher.setRepos([repoC]);

    await Promise.all([firstCall, secondCall]);

    // Final state: only C watched. A and B's watchers must be cleaned up
    // (or never created, depending on timing) — but A and B must NOT
    // appear in `watchedRepos()`.
    expect(watcher.watchedRepos()).toEqual([repoC]);
    expect(resolveCount).toBeGreaterThanOrEqual(1);
  });

  it('watches the LINKED worktree gitdir, not <repo>/.git (regression for the plan-flagged bug)', async () => {
    // Simulate a linked worktree: the resolver returns paths under
    // the main repo's .git/worktrees/<name>, NOT under the worktree
    // path itself. A naive `<repoPath>/.git/index` watcher would
    // silently never fire for this layout.
    const mainGitDir = path.join(workPath('main'), '.git');
    const worktreePath = workPath('worktree-feature');
    watcher = new GitStatusWatcher({
      debounceMs: 0,
      createWorkTreeWatcher: createMockWorkTreeWatcher,
      resolveGitDirs: async () => ({
        gitDir: path.join(mainGitDir, 'worktrees', 'feature'),
        commonDir: mainGitDir,
      }),
    });
    events = [];
    watcher.on('status-changed', e => events.push(e));

    await watcher.setRepos([worktreePath]);

    // The chokidar gitdir watcher (first created) should target the
    // worktree's actual gitdir, not /work/worktree-feature/.git/...
    const gitDirWatcher = createdWatchers[0];
    expect(gitDirWatcher.watchedPaths).toContain(path.join(mainGitDir, 'worktrees', 'feature', 'index'));
    expect(gitDirWatcher.watchedPaths).toContain(path.join(mainGitDir, 'worktrees', 'feature', 'HEAD'));
    // None of the watched paths should fall under the worktree's own .git
    expect(gitDirWatcher.watchedPaths.some(p =>
      p.startsWith(path.join(worktreePath, '.git') + path.sep),
    )).toBe(false);

    // The common-dir watcher (second) should target the SHARED .git
    const commonDirWatcher = createdWatchers[1];
    expect(commonDirWatcher.watchedPaths).toContain(path.join(mainGitDir, 'refs'));
    expect(commonDirWatcher.watchedPaths).toContain(path.join(mainGitDir, 'packed-refs'));
  });

  it('routes native worktree events to the correct repo', async () => {
    watcher = new GitStatusWatcher({
      debounceMs: 0,
      createWorkTreeWatcher: createMockWorkTreeWatcher,
      resolveGitDirs: async (repoPath) => ({
        gitDir: path.join(repoPath, '.git'),
        commonDir: path.join(repoPath, '.git'),
      }),
    });
    events = [];
    watcher.on('status-changed', e => events.push(e));

    const repoA = workPath('A');
    const repoB = workPath('B');
    await watcher.setRepos([repoA, repoB]);

    const repoAWatcher = createdWorkTreeWatchers.find(w => w.repoPath === repoA);
    const repoBWatcher = createdWorkTreeWatchers.find(w => w.repoPath === repoB);
    expect(repoAWatcher).toBeDefined();
    expect(repoBWatcher).toBeDefined();

    vi.useFakeTimers();
    try {
      repoBWatcher!.fireChange(path.join(repoB, 'src', 'file.ts'));
      await flushZeroDebounce();

      expect(events.filter(e => e.reason === 'worktree' && e.repoPath === repoB).length).toBe(1);
      expect(events.filter(e => e.repoPath === repoA).length).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('ignores pruned generated/dependency paths from worktree events', async () => {
    setupWatcher();
    const repoPath = process.cwd();
    await watcher.setRepos([repoPath]);

    vi.useFakeTimers();
    try {
      createdWorkTreeWatchers[0].fireChange(path.join(repoPath, 'node_modules', 'pkg', 'index.js'));
      createdWorkTreeWatchers[0].fireChange(path.join(repoPath, 'release', 'mac-arm64', 'app'));
      await flushZeroDebounce();

      expect(events.filter(e => e.reason === 'worktree').length).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('WorkerBackedGitStatusWatcher', () => {
  class FakeWorker extends EventEmitter {
    readonly messages: GitStatusWatcherWorkerInboundMsg[] = [];
    readonly postMessage = vi.fn((message: GitStatusWatcherWorkerInboundMsg) => {
      this.messages.push(message);
    });
    readonly terminate = vi.fn(async () => 0);

    reply(message: GitStatusWatcherWorkerOutboundMsg): void {
      this.emit('message', message);
    }

    /** Answer the latest request as a healthy worker does. */
    acknowledge(): void {
      const message = this.messages[this.messages.length - 1];
      if (message.type !== 'set-repos') throw new Error('Nothing to acknowledge');
      this.reply({ type: 'response', id: message.id, ok: true, watchedRepos: message.repoPaths, failedRepos: [] });
    }
  }

  function setupWorkerBackedWatcher(opts: { rpcTimeoutMs?: number } = {}) {
    const workers: FakeWorker[] = [];
    const watcher = new WorkerBackedGitStatusWatcher({
      rpcTimeoutMs: opts.rpcTimeoutMs ?? 50,
      registerCleanup: vi.fn(),
      workerFactory: () => {
        const worker = new FakeWorker();
        workers.push(worker);
        return worker as never;
      },
    });
    return { watcher, workers };
  }

  afterEach(() => {
    vi.useRealTimers();
  });

  it('updates watched repos from worker responses', async () => {
    const { watcher, workers } = setupWorkerBackedWatcher();

    const pending = watcher.setRepos([workPath('A')]);
    const message = workers[0].messages[0];
    expect(message).toMatchObject({ type: 'set-repos', repoPaths: [workPath('A')] });
    workers[0].reply({
      type: 'response',
      id: message.id,
      ok: true,
      watchedRepos: [workPath('A')],
      failedRepos: [],
    });
    await pending;

    expect(watcher.watchedRepos()).toEqual([workPath('A')]);
    await watcher.stop();
  });

  it('relays status-changed events from the worker', async () => {
    const { watcher, workers } = setupWorkerBackedWatcher();
    const events: GitStatusChangedEvent[] = [];
    watcher.on('status-changed', event => events.push(event));

    const pending = watcher.setRepos([workPath('A')]);
    const message = workers[0].messages[0];
    workers[0].reply({
      type: 'response',
      id: message.id,
      ok: true,
      watchedRepos: [workPath('A')],
      failedRepos: [],
    });
    await pending;

    const event: GitStatusChangedEvent = {
      repoPath: workPath('A'),
      reason: 'worktree',
      timestamp: Date.now(),
    };
    workers[0].reply({ type: 'status-changed', event });

    expect(events).toEqual([event]);
    await watcher.stop();
  });

  describe('when only some of the repos can be watched', () => {
    const [repoA, repoB] = [workPath('A'), workPath('B')];

    async function withAnswer(watchedRepos: string[], failedRepos: string[]) {
      const { watcher, workers } = setupWorkerBackedWatcher();
      const states: boolean[] = [];
      watcher.on('watching-changed', state => states.push(state));
      const ask = async (watched: string[], failed: string[]) => {
        const pending = watcher.setRepos([...watched, ...failed]);
        workers[0].reply({
          type: 'response', id: workers[0].messages.length, ok: true, watchedRepos: watched, failedRepos: failed,
        });
        await pending;
      };
      await ask(watchedRepos, failedRepos);
      return { watcher, workers, states, ask };
    }

    it('says it is not watching until a later request has no failures', async () => {
      const { watcher, workers, states, ask } = await withAnswer([repoA], [repoB]);
      expect(watcher.isWatching()).toBe(false);
      await ask([repoA, repoB], []);
      expect(states).toEqual([false, true]);
      expect(workers).toHaveLength(1);
      expect(workers[0].terminate).not.toHaveBeenCalled();
      await watcher.stop();
    });

    it('stays not watching when quiet watches come back but a repo is still failing', async () => {
      const { watcher, workers } = await withAnswer([repoA], [repoB]);
      workers[0].reply({ type: 'watches-quiet', quiet: true });
      workers[0].reply({ type: 'watches-quiet', quiet: false });
      expect(watcher.isWatching()).toBe(false);
      await watcher.stop();
    });

    it('is watching when a requested repo had nothing to watch', async () => {
      const { watcher, workers } = await withAnswer([repoA], []);
      const pending = watcher.setRepos([repoA, workPath('deleted')]);
      workers[0].reply({ type: 'response', id: 2, ok: true, watchedRepos: [repoA], failedRepos: [] });
      await pending;
      expect(watcher.isWatching()).toBe(true);
      await watcher.stop();
    });

    it('says so when a repo stops being watched later', async () => {
      const { watcher, workers } = await withAnswer([repoA, repoB], []);
      expect(watcher.isWatching()).toBe(true);
      workers[0].reply({ type: 'watched-repos', watchedRepos: [repoB], failedRepos: [repoA] });
      expect(watcher.isWatching()).toBe(false);
      expect(watcher.watchedRepos()).toEqual([repoB]);
      await watcher.stop();
    });

    it('does not judge the newest request by the answer to an older one', async () => {
      const { watcher, workers, states } = await withAnswer([repoA], []);
      const older = watcher.setRepos([repoB]);
      const newer = watcher.setRepos([repoA]);
      workers[0].reply({ type: 'response', id: 2, ok: true, watchedRepos: [], failedRepos: [repoB] });
      await older;
      workers[0].reply({ type: 'response', id: 3, ok: true, watchedRepos: [repoA], failedRepos: [] });
      await newer;
      expect(states).toEqual([]);
      expect(watcher.watchedRepos()).toEqual([repoA]);
      await watcher.stop();
    });
  });

  it('terminates a stuck worker on setRepos timeout', async () => {
    const { watcher, workers } = setupWorkerBackedWatcher({ rpcTimeoutMs: 5 });

    await watcher.setRepos([]);

    expect(workers[0].terminate).toHaveBeenCalledOnce();
    expect(watcher.watchedRepos()).toEqual([]);
    await watcher.stop();
  });

  describe('when a worker fails', () => {
    const repoPath = workPath('A');
    const seconds = (count: number) => vi.advanceTimersByTimeAsync(count * 1_000);

    beforeEach(() => { vi.useFakeTimers(); });

    /** A watcher whose first worker never answered and has been told to stop. */
    async function withTimedOutWorker() {
      const { watcher, workers } = setupWorkerBackedWatcher();
      const states: boolean[] = [];
      watcher.on('watching-changed', state => states.push(state));
      const pending = watcher.setRepos([repoPath]);
      await vi.advanceTimersByTimeAsync(50);
      await pending;
      expect(workers[0].terminate).toHaveBeenCalledOnce();
      return { watcher, workers, states };
    }

    it('waits before replacing a worker, and says it is not watching until the new one answers', async () => {
      const { watcher, workers, states } = await withTimedOutWorker();
      workers[0].emit('exit', 0, null);
      expect(watcher.watchedRepos()).toEqual([]);
      expect(watcher.isWatching()).toBe(false);

      await seconds(4.9);
      expect(workers).toHaveLength(1);
      await seconds(0.1);
      expect(workers).toHaveLength(2);
      expect(workers[1].messages[0]).toMatchObject({ type: 'set-repos', repoPaths: [repoPath] });
      expect(watcher.isWatching()).toBe(false);

      workers[1].acknowledge();
      await seconds(0);
      expect(watcher.watchedRepos()).toEqual([repoPath]);
      expect(states).toEqual([false, true]);
      await watcher.stop();
    });

    it('does not start a new worker until the old one has exited', async () => {
      const { watcher, workers } = await withTimedOutWorker();
      await seconds(3_600);
      await watcher.setRepos([repoPath, workPath('B')]);
      expect(workers).toHaveLength(1);

      workers[0].emit('exit', 0, null);
      await seconds(0);
      expect(workers).toHaveLength(2);
      expect(workers[1].messages[0]).toMatchObject({ repoPaths: [repoPath, workPath('B')] });
      await watcher.stop();
    });

    it('waits longer each time and stops after five retries, until asked again later', async () => {
      const { watcher, workers } = setupWorkerBackedWatcher();
      const failLatest = async () => {
        await vi.advanceTimersByTimeAsync(50);
        workers[workers.length - 1].emit('exit', 0, null);
      };
      void watcher.setRepos([repoPath]);
      await failLatest();
      for (const wait of [5, 15, 45, 135, 300]) {
        const before = workers.length;
        await seconds(wait - 1);
        expect(workers).toHaveLength(before);
        await seconds(1);
        expect(workers).toHaveLength(before + 1);
        await failLatest();
      }
      expect(workers).toHaveLength(6);
      await seconds(200);
      await watcher.setRepos([repoPath]);
      await seconds(24 * 3_600);
      expect(workers).toHaveLength(6);
      expect(watcher.isWatching()).toBe(false);

      void watcher.setRepos([repoPath]);
      expect(workers).toHaveLength(7);
      workers[6].acknowledge();
      await seconds(0);
      expect(watcher.isWatching()).toBe(true);
      await watcher.stop();
    });

    it('keeps counting when workers answer and then die, but starts afresh after a healthy spell', async () => {
      const { watcher, workers } = setupWorkerBackedWatcher();
      void watcher.setRepos([repoPath]);
      workers[0].acknowledge();
      await seconds(1);
      workers[0].emit('exit', 5, null);
      await seconds(5);
      expect(workers).toHaveLength(2);
      workers[1].acknowledge();
      await seconds(1);
      workers[1].emit('exit', 5, null);
      await seconds(5);
      expect(workers).toHaveLength(2);
      await seconds(10);
      expect(workers).toHaveLength(3);

      workers[2].acknowledge();
      await seconds(300);
      workers[2].emit('exit', 5, null);
      await seconds(5);
      expect(workers).toHaveLength(4);
      await watcher.stop();
    });

    it('counts one failure when several requests were waiting on the same worker', async () => {
      const { watcher, workers } = setupWorkerBackedWatcher();
      void watcher.setRepos([repoPath]);
      void watcher.setRepos([workPath('B')]);
      await vi.advanceTimersByTimeAsync(50);
      expect(workers[0].terminate).toHaveBeenCalledOnce();
      workers[0].emit('exit', 0, null);
      await seconds(5);
      expect(workers).toHaveLength(2);
      expect(workers[1].messages[0]).toMatchObject({ repoPaths: [workPath('B')] });
      await watcher.stop();
    });

    it('replaces a worker that reports an error', async () => {
      const { watcher, workers } = setupWorkerBackedWatcher();
      void watcher.setRepos([repoPath]);
      workers[0].acknowledge();
      await seconds(0);
      workers[0].emit('error', new Error('worker broke'));
      expect(workers[0].terminate).toHaveBeenCalledOnce();
      expect(watcher.isWatching()).toBe(false);
      workers[0].emit('exit', 1, null);
      await seconds(5);
      expect(workers).toHaveLength(2);
      await watcher.stop();
    });

    it('says it is not watching while a running worker hears no changes', async () => {
      const { watcher, workers } = setupWorkerBackedWatcher();
      void watcher.setRepos([repoPath]);
      workers[0].acknowledge();
      await seconds(0);
      expect(watcher.isWatching()).toBe(true);

      workers[0].reply({ type: 'watches-quiet', quiet: true });
      expect(watcher.isWatching()).toBe(false);
      void watcher.setRepos([repoPath, workPath('B')]);
      workers[0].acknowledge();
      await seconds(0);
      expect(watcher.isWatching()).toBe(false);

      workers[0].reply({ type: 'watches-quiet', quiet: false });
      expect(watcher.isWatching()).toBe(true);
      expect(workers).toHaveLength(1);
      await watcher.stop();
    });

    it('does not count time spent hearing no changes as a healthy spell', async () => {
      const { watcher, workers } = await withTimedOutWorker();
      workers[0].emit('exit', 0, null);
      await seconds(5);
      workers[1].acknowledge();
      await seconds(60);
      workers[1].reply({ type: 'watches-quiet', quiet: true });
      void watcher.setRepos([repoPath, workPath('B')]);
      workers[1].acknowledge();
      await seconds(600);
      workers[1].emit('exit', 5, null);
      await seconds(5);
      expect(workers).toHaveLength(2);
      await seconds(10);
      expect(workers).toHaveLength(3);
      await watcher.stop();
    });

    it('is not failing when nothing needs watching, and does not retry', async () => {
      const { watcher, workers } = await withTimedOutWorker();
      workers[0].emit('exit', 0, null);
      await watcher.setRepos([]);
      expect(watcher.isWatching()).toBe(true);
      await seconds(600);
      expect(workers).toHaveLength(1);
      await watcher.stop();
    });

    it('starts nothing after stop', async () => {
      const { watcher, workers } = await withTimedOutWorker();
      await watcher.stop();
      workers[0].emit('exit', 0, null);
      await seconds(600);
      expect(workers).toHaveLength(1);
    });

    it('ignores status events from a worker that has been replaced', async () => {
      const { watcher, workers } = await withTimedOutWorker();
      const events: GitStatusChangedEvent[] = [];
      watcher.on('status-changed', event => events.push(event));
      const event = (reason: GitStatusChangedEvent['reason']): GitStatusChangedEvent => ({ repoPath, reason, timestamp: 1 });
      workers[0].reply({ type: 'status-changed', event: event('worktree') });
      workers[0].emit('exit', 0, null);
      await seconds(5);
      workers[1].reply({ type: 'status-changed', event: event('index') });
      expect(events).toEqual([event('index')]);
      await watcher.stop();
    });
  });
});
