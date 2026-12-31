import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import { DEFAULT_PLAN_QUEUE_CONFIG } from '@contracts/schemas/plan-queue';
import type { SqliteDriver } from '../db/sqlite-driver';
import { runLoopMigrations } from '../orchestration/loop-schema';
import { GitWriteQueue } from '../workspace/git/git-write-queue';
import * as gitCommands from '../workspace/git/git-exec';
import { assertQueueCheckout, assertQueueCheckoutOwnership, InvalidQueueCheckoutError } from './plan-queue-orphan-checkout';
import { PlanQueueCoordinator } from './plan-queue-coordinator';
import { PlanQueueStore } from './plan-queue-store';
import { PlanQueueItemFlow } from './plan-queue-item-flow';
import type { PlanQueueFlowHost } from './plan-queue-host';
import { PlanQueueWorktreeService } from './plan-queue-worktree';
import type { PlanQueueItem, PlanQueueRun } from './plan-queue.types';
import { useGitRepoTemplate } from '../workspace/git/git-repo-template.test-helpers';

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, rename: vi.fn(actual.rename) };
});

vi.setConfig({ testTimeout: 30_000 });
let repo: string;
let item: PlanQueueItem;
let source: string;
let metadata: string;
let service: PlanQueueWorktreeService;
let flow: PlanQueueItemFlow;
let saves: PlanQueueItem[];
let onSave: (next: PlanQueueItem) => void;

function newFlow(): PlanQueueItemFlow {
  return new PlanQueueItemFlow({
    worktrees: service, getItem: () => item, getRun: () => ({ workspaceCwd: repo, config: { baseBranch: 'main' } }),
    save: (next: PlanQueueItem) => { onSave(next); saves.push(next); item = next; return item; },
  } as unknown as PlanQueueFlowHost);
}

function git(args: string[], cwd = repo): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function retainedPath(): string {
  const target = item.detail?.match(/Orphan checkout (?:retained at|recovery location:) (.+)\n/)?.[1];
  expect(target).toBeTruthy();
  return target!;
}

function breakMetadata(): void { rmSync(metadata, { recursive: true }); }
async function settleQueue(): Promise<void> { await GitWriteQueue.getInstance().enqueue('fixture-drain', async () => undefined); }

/** Every test starts from its own copy of this repository, built once for the file. */
const baseRepository = useGitRepoTemplate((dir) => {
  repo = dir;
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.name', 'Queue Fixture']);
  git(['config', 'user.email', 'queue@example.invalid']);
  writeFileSync(join(repo, 'base.txt'), 'base\n');
  git(['add', '.']);
  git(['-c', 'commit.gpgsign=false', 'commit', '-qm', 'base']);
});

beforeEach(() => {
  GitWriteQueue._resetForTesting();
  repo = realpathSync(mkdtempSync(join(tmpdir(), 'queue-orphan-spec-')));
  baseRepository.copyTo(repo);
  source = join(repo, '.worktrees/queue/sample-abc123');
  git(['worktree', 'add', '-qb', 'queue/sample-abc123', source]);
  metadata = git(['rev-parse', '--absolute-git-dir'], source);
  writeFileSync(join(source, 'base.txt'), 'tracked edit\n');
  writeFileSync(join(source, 'untracked.txt'), 'retained work\n');
  item = {
    id: 'item-abc123', runId: 'run', sourceRef: join(repo, 'docs/sample_plan.md'),
    state: 'parked', round: 0, erroredRounds: 0, landingRefusals: 0, baseConflicts: 0,
    branchName: 'queue/sample-abc123', worktreePath: source, baseCommit: git(['rev-parse', 'HEAD']),
    checkpointCommit: null, verifiedMainCommit: null, landedCommit: null,
    workerInstanceId: null, verifierInstanceId: null, question: null, answer: null,
    parkReason: 'worktree-error', detail: 'Checkout interrupted', verdict: null, createdAt: 1, updatedAt: 1,
  };
  saves = [];
  onSave = () => undefined;
  const save = (next: PlanQueueItem) => { onSave(next); saves.push(next); item = next; return item; };
  service = new PlanQueueWorktreeService({ repoRootForItem: () => repo, creator: { getAllSessions: () => [] } as never, saveItem: save, skipInstall: true, stopLeftoversIn: async () => 0 });
  flow = newFlow();
});

afterEach(async () => {
  await settleQueue();
  vi.restoreAllMocks();
  rmSync(repo, { recursive: true, force: true });
  GitWriteQueue._resetForTesting();
});

describe('explicit orphan Discard through the real queue flow', () => {
  it.each([false, true])('keeps files discoverable through supported Resume (overlapping Discard: %s) and later saves', async (overlap) => {
    breakMetadata();
    const db = new Database(':memory:') as unknown as SqliteDriver;
    try {
      runLoopMigrations(db);
      const store = new PlanQueueStore(db);
      store.upsertRun({ id: item.runId, parentInstanceId: 'parent', parentHistoryThreadId: null,
        kind: 'plans', workspaceCwd: repo, status: 'completed', config: { ...DEFAULT_PLAN_QUEUE_CONFIG.plans, baseBranch: 'main', verifierGates: [], postMergeGate: [] },
        workerProvider: null, workerModel: null, relaxation: null, startedAt: 1, endedAt: 1 });
      store.upsertItem(item);
      const control = new PlanQueueCoordinator();
      vi.spyOn(control, 'setAside', 'get').mockReturnValue({ agents: { folderOf: () => undefined, checkRestart: () => undefined }, scope: { begin: () => null, assertItem: () => null, sortsOut: () => false } } as unknown as PlanQueueCoordinator['setAside']);
      // Resuming a job in a finished run runs the start checks, which choose a checker.
      // A run change reads the parent session when it is announced; this run's parent is gone.
      Object.assign(control, { deps: { store, now: Date.now, instances: { getInstance: () => undefined },
        selectVerifier: async () => ({ ok: true, choice: { provider: 'codex' } }) }, worktreeService: service,
        parents: { follow: (value: unknown) => value }, authorizeControl: () => 'James',
        reopen: () => undefined, requestPump: () => undefined });
      Object.assign(control, { flow: new PlanQueueItemFlow(control) });
      let resumed: Promise<void> | undefined;
      let scheduled = false;
      onSave = (next) => store.upsertItem(next);
      control.on('state-changed', () => {
        const next = store.getItem(item.id)!;
        if (overlap && !scheduled && next.detail?.includes('Orphan checkout recovery location:')) {
          scheduled = true;
          queueMicrotask(() => { resumed = control.control({ action: 'resume-item', itemId: item.id }); });
        }
      });
      await control.control({ action: 'discard-item', itemId: item.id });
      if (overlap) { expect(scheduled).toBe(true); expect(resumed).toBeDefined(); await resumed; }
      else await control.control({ action: 'resume-item', itemId: item.id });
      const after = store.getItem(item.id)!;
      const preserved = after.detail?.match(/Orphan checkout retained at (.+)\n/)?.[1];
      expect(preserved).toBeTruthy();
      expect(after.state).toBe('queued');
      expect(after.discardedAt ?? null).toBeNull();
      expect(after.worktreePath).toBeNull();
      expect(after.branchName).toBeNull();
      expect(after.detail).toContain(`Orphan checkout retained at ${preserved}\n`);
      store.upsertItem({ ...after, state: 'verifying', detail: 'Replacement checker status' });
      expect(new PlanQueueStore(db).getItem(item.id)?.detail).toContain(`Orphan checkout retained at ${preserved}\n`);
      expect(readFileSync(join(preserved!, 'untracked.txt'), 'utf8')).toBe('retained work\n');
    } finally { db.close(); }
  });

  it('preserves all content, saves its location before moving, and permits a fresh checkout', async () => {
    breakMetadata();
    const foreign = join(repo, '.worktrees/queue/foreign-other');
    git(['worktree', 'add', '-qb', 'queue/foreign-other', foreign]);
    writeFileSync(join(foreign, 'foreign.txt'), 'unrelated work\n');
    onSave = (next) => {
      if (next.detail?.includes('recovery location:')) {
        expect(existsSync(source)).toBe(true);
        expect(existsSync(next.detail.match(/recovery location: (.+)\n/)![1]!)).toBe(false);
      }
    };
    await flow.discard(item.id);

    const preserved = retainedPath();
    expect(readFileSync(join(preserved, 'base.txt'), 'utf8')).toBe('tracked edit\n');
    expect(readFileSync(join(preserved, 'untracked.txt'), 'utf8')).toBe('retained work\n');
    expect(readFileSync(join(preserved, '.git'), 'utf8')).toContain(metadata);
    expect(item.worktreePath).toBeNull();
    expect(item.branchName).toBeNull();
    expect(git(['branch', '--list', 'queue/sample-abc123'])).toBe('');
    expect(readFileSync(join(foreign, 'foreign.txt'), 'utf8')).toBe('unrelated work\n');
    expect(git(['symbolic-ref', '--short', 'HEAD'], foreign)).toBe('queue/foreign-other');
    expect(readFileSync(join(repo, 'base.txt'), 'utf8')).toBe('base\n');
    await flow.discard(item.id); // A second explicit discard preserves the receipt.
    expect(retainedPath()).toBe(preserved);
    git(['worktree', 'add', '-qb', 'queue/retry', source]);
    expect(git(['symbolic-ref', '--short', 'HEAD'], source)).toBe('queue/retry');
  });

  it('diagnoses invalid Resume without changing files or the branch', async () => {
    breakMetadata();
    await expect(service.reattach(item, repo)).rejects.toThrow('explicitly approved Discard');
    expect(readFileSync(join(source, 'untracked.txt'), 'utf8')).toBe('retained work\n');
    expect(git(['rev-parse', 'queue/sample-abc123'])).toBe(item.baseCommit);
  });

  it('diagnoses an existing copy with no gitfile without trying to overwrite it', async () => {
    breakMetadata();
    rmSync(join(source, '.git'));
    await expect(service.reattach(item, repo)).rejects.toThrow('saved queue checkout is invalid');
    expect(readFileSync(join(source, 'untracked.txt'), 'utf8')).toBe('retained work\n');
  });

  it('moves a half-removed copy holding only ignored files aside and checks the branch out again', async () => {
    // 26 Oct: a removal stopped on an .asar inside an agent's _scratch copy, leaving only that folder.
    breakMetadata();
    for (const entry of ['.git', 'base.txt', 'untracked.txt']) rmSync(join(source, entry));
    mkdirSync(join(source, '_scratch/verifier'), { recursive: true });
    writeFileSync(join(source, '_scratch/verifier/notes.txt'), 'scratch\n');
    writeFileSync(join(repo, '.gitignore'), '_scratch/\n');
    const tip = git(['rev-parse', 'queue/sample-abc123']);

    const reattached = await service.reattach(item, repo);

    expect(reattached.worktreePath).toBe(source);
    expect(reattached.checkpointCommit).toBe(tip);
    expect(git(['symbolic-ref', '--short', 'HEAD'], source)).toBe('queue/sample-abc123');
    const quarantine = join(repo, '.worktrees/queue-quarantine');
    const [container] = readdirSync(quarantine);
    expect(readFileSync(join(quarantine, container!, 'leftover/_scratch/verifier/notes.txt'), 'utf8')).toBe('scratch\n');
    expect(readFileSync(join(repo, 'base.txt'), 'utf8')).toBe('base\n');
  });

  it('refuses Resume into another repository even when its branch and checkout path match', async () => {
    const foreign = join(repo, 'foreign');
    git(['init', '-q', '-b', 'main', foreign]);
    git(['config', 'user.name', 'Foreign Fixture'], foreign);
    git(['config', 'user.email', 'foreign@example.invalid'], foreign);
    writeFileSync(join(foreign, 'foreign.txt'), 'foreign base\n');
    git(['add', '.'], foreign);
    git(['-c', 'commit.gpgsign=false', 'commit', '-qm', 'foreign base'], foreign);
    const foreignCheckout = join(foreign, 'checkout');
    git(['worktree', 'add', '-qb', 'queue/sample-abc123', foreignCheckout], foreign);
    const foreignMetadata = git(['rev-parse', '--absolute-git-dir'], foreignCheckout);
    writeFileSync(join(foreignMetadata, 'gitdir'), `${join(source, '.git')}\n`);
    writeFileSync(join(source, '.git'), `gitdir: ${foreignMetadata}\n`);
    expect(git(['symbolic-ref', '--short', 'HEAD'], source)).toBe('queue/sample-abc123');
    await expect(service.reattach(item, repo)).rejects.toThrow('saved queue checkout is invalid');
    expect(readFileSync(join(source, 'untracked.txt'), 'utf8')).toBe('retained work\n');
    expect(readFileSync(join(foreign, 'foreign.txt'), 'utf8')).toBe('foreign base\n');
  });

  it.each(['root', 'mismatched-pointer', 'symlink-copy', 'symlink-parent', 'symlink-gitfile', 'dangling-symlink'])(
    'leaves %s alone, deleting no branch or retained data, and the job still leaves the list', async (scenario) => {
      breakMetadata();
      if (scenario === 'root') item = { ...item, worktreePath: repo };
      if (scenario === 'mismatched-pointer') writeFileSync(join(source, '.git'), `gitdir: ${join(repo, 'foreign/.git/worktrees/sample-abc123')}\n`);
      if (scenario === 'symlink-copy' || scenario === 'dangling-symlink') {
        renameSync(source, `${source}-preserved`);
        symlinkSync(scenario === 'symlink-copy' ? `${source}-preserved` : `${source}-absent`, source);
      }
      if (scenario === 'symlink-parent') {
        renameSync(dirname(source), `${dirname(source)}-preserved`);
        symlinkSync(`${dirname(source)}-preserved`, dirname(source));
      }
      if (scenario === 'symlink-gitfile') {
        renameSync(join(source, '.git'), join(source, 'pointer'));
        symlinkSync(join(source, 'pointer'), join(source, '.git'));
      }
      await flow.discard(item.id);
      expect(git(['rev-parse', 'queue/sample-abc123'])).toBe(item.baseCommit);
      expect(item.branchName).toBe('queue/sample-abc123');
      expect(saves).toHaveLength(1);
      expect(item.discardedAt).toBeTruthy();
      expect(readFileSync(join(repo, 'base.txt'), 'utf8')).toBe('base\n');
    },
  );

  it('saves a live checkout\'s uncommitted edits, removes it, and keeps the work for Restore', async () => {
    await flow.discard(item.id);
    expect(existsSync(source)).toBe(false);
    expect(item).toMatchObject({ worktreePath: null, branchName: null, discardedBy: 'James' });
    const kept = `refs/plan-queue/discarded/${item.id}`;
    expect(git(['show', `${kept}:untracked.txt`])).toBe('retained work');
    expect(git(['show', `${kept}:base.txt`])).toBe('tracked edit');
  });

  it('leaves an unfinished merge and its hand-made fixes in place, and the job still leaves the list', async () => {
    writeFileSync(join(source, 'second.txt'), 'worker\n');
    git(['add', '-A'], source);
    git(['-c', 'commit.gpgsign=false', 'commit', '-qm', 'worker'], source);
    writeFileSync(join(repo, 'base.txt'), 'main moved\n');
    writeFileSync(join(repo, 'second.txt'), 'main\n');
    git(['add', '.']);
    git(['-c', 'commit.gpgsign=false', 'commit', '-qm', 'main moved']);
    expect(() => git(['merge', git(['rev-parse', '--abbrev-ref', 'HEAD'])], source)).toThrow();
    writeFileSync(join(source, 'second.txt'), 'hand-made fix\n');
    git(['add', 'second.txt'], source);

    await flow.discard(item.id);

    expect(item.discardedAt).toBeTruthy();
    expect(item.worktreePath).toBe(source);
    expect(item.detail).toContain('Left in place when discarded');
    expect(readFileSync(join(source, 'second.txt'), 'utf8')).toBe('hand-made fix\n');
    expect(git(['rev-parse', '-q', '--verify', 'MERGE_HEAD'], source)).toBeTruthy();
  });

  it('takes a job off the list when its project folder is gone', async () => {
    const elsewhere = join(tmpdir(), 'queue-orphan-spec-missing-folder');
    const gone = new PlanQueueItemFlow({
      worktrees: service, getItem: () => item, getRun: () => ({ workspaceCwd: elsewhere, config: { baseBranch: 'main' } }),
      save: (next: PlanQueueItem) => { item = next; return item; },
    } as unknown as PlanQueueFlowHost);
    await gone.discard(item.id, 'session other');
    expect(item).toMatchObject({ discardedBy: 'session other', discardRefExpiresAt: null });
    expect(item.discardedAt).toBeTruthy();
    expect(item.detail).toContain('Left in place when discarded');
  });

  it('takes a job off the list when its project folder is no longer a repository', async () => {
    const plain = realpathSync(mkdtempSync(join(tmpdir(), 'queue-orphan-spec-plain-')));
    const notRepo = new PlanQueueItemFlow({
      worktrees: service, getItem: () => item, getRun: () => ({ workspaceCwd: plain, config: { baseBranch: 'main' } }),
      save: (next: PlanQueueItem) => { item = next; return item; },
    } as unknown as PlanQueueFlowHost);
    try {
      item = { ...item, worktreePath: null };
      await notRepo.discard(item.id);
      expect(item.discardedAt).toBeTruthy();
    } finally { rmSync(plain, { recursive: true, force: true }); }
  });

  it.each([
    ['a detached HEAD', () => git(['checkout', '-q', '--detach'], source)],
    ['another branch', () => git(['checkout', '-qb', 'worker-side-branch'], source)],
  ])('leaves a live checkout on %s untouched, and the job still leaves the list', async (_name, move) => {
    move();
    await flow.discard(item.id);
    expect(item.discardedAt).toBeTruthy();
    expect(item.worktreePath).toBe(source);
    expect(item.detail).toContain('Left in place when discarded');
    expect(readFileSync(join(source, 'untracked.txt'), 'utf8')).toBe('retained work\n');
    expect(git(['rev-parse', 'queue/sample-abc123'])).toBe(item.baseCommit);
  });

  it('leaves a folder with no checkout in it alone, and the job still leaves the list', async () => {
    rmSync(join(source, '.git'));
    await flow.discard(item.id);
    expect(item.discardedAt).toBeTruthy();
    expect(readFileSync(join(source, 'untracked.txt'), 'utf8')).toBe('retained work\n');
  });

  it('leaves an orphan alone when its branch is now attached to another checkout', async () => {
    breakMetadata();
    const other = join(repo, '.worktrees/other');
    git(['worktree', 'add', '-q', other, 'queue/sample-abc123']);
    await flow.discard(item.id);
    expect(item.detail).toContain('Git still registers');
    expect(item.discardedAt).toBeTruthy();
    expect(git(['symbolic-ref', '--short', 'HEAD'], other)).toBe('queue/sample-abc123');
    expect(readFileSync(join(source, 'untracked.txt'), 'utf8')).toBe('retained work\n');
  });

  it('does not move content when the recovery receipt cannot be persisted', async () => {
    breakMetadata();
    onSave = () => { throw new Error('storage unavailable'); };
    await expect(flow.discard(item.id)).rejects.toThrow('storage unavailable');
    expect(existsSync(source)).toBe(true);
    expect(saves).toEqual([]);
    expect(git(['rev-parse', 'queue/sample-abc123'])).toBe(item.baseCommit);
  });

  it('retains truthful planned recovery evidence when the move fails, and a second discard finishes it', async () => {
    breakMetadata();
    vi.mocked(fs.rename).mockRejectedValueOnce(new Error('move unavailable'));
    await flow.discard(item.id);
    expect(item.discardedAt).toBeTruthy();
    expect(item.worktreePath).toBe(source);
    expect(item.detail).toContain('recovery location:');
    expect(item.detail).toContain('move unavailable');
    expect(item.detail).not.toContain('retained at');
    expect(existsSync(source)).toBe(true);
    await settleQueue();
    flow = newFlow();
    await flow.discard(item.id);
    expect(readFileSync(join(retainedPath(), 'untracked.txt'), 'utf8')).toBe('retained work\n');
  });

  it('recovers after the move succeeded but the path-clear save failed', async () => {
    breakMetadata();
    onSave = (next) => { if (!next.worktreePath) throw new Error('save interrupted'); };
    await flow.discard(item.id);
    expect(item.detail).toContain('save interrupted');
    const preserved = retainedPath();
    expect(existsSync(source)).toBe(false);
    expect(readFileSync(join(preserved, 'untracked.txt'), 'utf8')).toBe('retained work\n');
    onSave = () => undefined;
    await settleQueue();
    // A fresh flow represents restart recovery from the last durable row.
    flow = newFlow();
    await flow.discard(item.id);
    expect(item.worktreePath).toBeNull();
    expect(item.branchName).toBeNull();
    expect(retainedPath()).toBe(preserved);
  });

  it('never deletes a branch checked out elsewhere, but the job still leaves the list', async () => {
    item = { ...item, worktreePath: null };
    await flow.discard(item.id);
    expect(item.detail).toContain('still checked out');
    expect(item.discardedAt).toBeTruthy();
    expect(git(['rev-parse', 'HEAD'], source)).toBe(item.baseCommit);
    expect(item.branchName).toBe('queue/sample-abc123');
    expect(readFileSync(join(source, 'untracked.txt'), 'utf8')).toBe('retained work\n');

    await flow.restoreDiscarded(item.id);
    expect(item).toMatchObject({ branchName: 'queue/sample-abc123', discardedAt: null, discardedBy: null });
  });

  it('restores a job whose branch moved on after the discard, keeping the older copy', async () => {
    item = { ...item, worktreePath: null };
    git(['add', '-A'], source);
    git(['-c', 'commit.gpgsign=false', 'commit', '-qm', 'worker'], source);
    await flow.discard(item.id);
    const kept = git(['rev-parse', `refs/plan-queue/discarded/${item.id}`]);
    writeFileSync(join(source, 'later.txt'), 'later\n');
    git(['add', '-A'], source);
    git(['-c', 'commit.gpgsign=false', 'commit', '-qm', 'later'], source);

    await flow.restoreDiscarded(item.id);

    expect(item.discardedAt).toBeNull();
    expect(git(['rev-parse', `refs/plan-queue/discarded/${item.id}`])).toBe(kept);
  });

  it('rechecks ownership after saving the receipt and leaves a changed gitfile alone', async () => {
    breakMetadata();
    onSave = (next) => { if (!next.discardedAt) writeFileSync(join(source, '.git'), 'gitdir: /unrelated/checkout\n'); };
    await flow.discard(item.id);
    expect(item.detail).toContain('changed during recovery');
    expect(existsSync(source)).toBe(true);
    expect(readFileSync(join(source, 'untracked.txt'), 'utf8')).toBe('retained work\n');
    expect(git(['rev-parse', 'queue/sample-abc123'])).toBe(item.baseCommit);
  });
});

describe('ownership proof failures retain their real cause', () => {
  it.each([
    ['rev-parse', 'EMFILE'], ['worktree', 'EACCES'], ['symbolic-ref', 'ENOENT'],
    ['symbolic-ref', 'ETIMEDOUT'], ['rev-parse', 128],
  ])('propagates operational %s failure %s instead of claiming foreign ownership', async (command, code) => {
    const failure = Object.assign(new Error('Ownership read temporarily unavailable'), { code });
    const execute = gitCommands.gitExec;
    vi.spyOn(gitCommands, 'gitExec').mockImplementation((args, cwd, timeout) =>
      args[0] === command ? Promise.reject(failure) : execute(args, cwd, timeout));
    await expect(assertQueueCheckout(source, item.branchName!, repo)).rejects.toBe(failure);
    expect(readFileSync(join(source, 'untracked.txt'), 'utf8')).toBe('retained work\n');
  });

  it.each(['lstat', 'readFile', 'realpath'] as const)('propagates a temporary filesystem %s failure', async operation => {
    const failure = Object.assign(new Error('Too many open files'), { code: 'EMFILE' });
    vi.spyOn(fs, operation).mockRejectedValueOnce(failure);
    await expect(assertQueueCheckoutOwnership(source, repo)).rejects.toBe(failure);
  });

  it('treats detached HEAD exit 1 as an actual branch mismatch and retains its cause', async () => {
    git(['checkout', '-q', '--detach', 'HEAD'], source);
    const error = await assertQueueCheckout(source, item.branchName!, repo).catch(error => error);
    expect(error).toBeInstanceOf(InvalidQueueCheckoutError);
    expect(error.cause).toMatchObject({ code: 1 });
    await expect(assertQueueCheckoutOwnership(source, repo)).resolves.toBeUndefined();
  });

  it('keeps a missing gitfile refusal distinct from an unavailable Git executable', async () => {
    rmSync(join(source, '.git'));
    const error = await assertQueueCheckoutOwnership(source, repo).catch(error => error);
    expect(error).toBeInstanceOf(InvalidQueueCheckoutError);
    expect(error.cause).toMatchObject({ code: 'ENOENT' });
  });

  it('retains the real checker snapshot across a transient ownership failure during Pause', async () => {
    git(['restore', 'base.txt'], source);
    item = { ...item, sourceRef: join(repo, 'sample_plan.md'), state: 'awaiting-slot', checkpointCommit: item.baseCommit, parkReason: null };
    writeFileSync(item.sourceRef, '# Plan\n');
    const run: PlanQueueRun = { id: item.runId, parentInstanceId: 'parent', parentHistoryThreadId: null,
      kind: 'plans', workspaceCwd: repo, status: 'running',
      config: { ...DEFAULT_PLAN_QUEUE_CONFIG.plans, baseBranch: 'main', verifierGates: [] },
      workerProvider: 'claude', workerModel: null, relaxation: null, startedAt: 1, endedAt: null };
    const host = {
      getItem: () => item, getRun: () => run, worktrees: service, store: { jamesAnswers: { forItem: () => [] }, capabilities: { forRepairItem: () => undefined }, checkerHealth: { holdExpired: () => [], outProviders: () => [] } },
      save: (next: PlanQueueItem) => (item = next),
      transition: (next: PlanQueueItem, state: PlanQueueItem['state'], patch: Partial<PlanQueueItem>) => (item = { ...next, ...patch, state }),
      history: { listEvents: () => [], listVerdicts: () => [], getPin: () => null, openUsageStretchAt: () => null, usageStretches: () => [] },
      instances: { createInstance: vi.fn(async () => ({ id: 'checker' })), getInstance: () => ({ id: 'checker', status: 'idle', outputBuffer: [] }),
        terminateInstance: vi.fn(async () => undefined) },
      selectVerifier: async () => ({ ok: true, choice: { provider: 'codex' } }),
      registerRole: vi.fn(), unregisterRole: vi.fn(), liveParentId: () => 'parent',
      tracker: { track: vi.fn(), untrack: vi.fn() }, requestPump: vi.fn(),
    } as unknown as PlanQueueFlowHost;
    flow = new PlanQueueItemFlow(host);
    await flow.startVerification(item);
    expect(item).toMatchObject({ state: 'verifying', verifierInstanceId: 'checker' });
    writeFileSync(join(source, 'base.txt'), 'checker edit\n');
    writeFileSync(join(source, 'checker-note.txt'), 'checker scratch\n');
    run.status = 'paused';
    const failure = Object.assign(new Error('Git timed out reading ownership'), { code: 'ETIMEDOUT' });
    const proof = vi.spyOn(gitCommands, 'gitExec').mockRejectedValueOnce(failure);
    await expect(flow.hold(item.id)).rejects.toBe(failure);
    expect(item).toMatchObject({ state: 'verifying', verifierInstanceId: 'checker' });
    expect(readFileSync(join(source, 'base.txt'), 'utf8')).toBe('checker edit\n');
    proof.mockRestore();
    await flow.hold(item.id);
    expect(item).toMatchObject({ state: 'awaiting-slot', verifierInstanceId: null, heldAt: expect.any(Number) });
    expect(readFileSync(join(source, 'untracked.txt'), 'utf8')).toBe('retained work\n');
    expect(readFileSync(join(source, 'base.txt'), 'utf8')).toBe('base\n');
    expect(existsSync(join(source, 'checker-note.txt'))).toBe(false);
  });
});
