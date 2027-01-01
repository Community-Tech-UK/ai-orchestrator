import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GitWriteQueue } from '../workspace/git/git-write-queue';
import { WorktreeManager } from '../workspace/git/worktree-manager';
import { UnresolvedMergeError } from './plan-queue-git';
import { landItemBranch } from './plan-queue-landing';
import { PlanQueueCheckoutOwnershipError, PlanQueueWorktreeService, planQueueBranchName, recoverLeftover } from './plan-queue-worktree';
import { InvalidQueueCheckoutError } from './plan-queue-orphan-checkout';
import type { PlanQueueItem } from './plan-queue.types';
import * as gitCommands from '../workspace/git/git-exec';
import { useGitRepoTemplate } from '../workspace/git/git-repo-template.test-helpers';

// Every test drives real git through dozens of child processes. Alone each takes
// about a second, but under the full suite's load one exceeded the 5s default
// budget, so give the file the same generous budget as the other real-git specs.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

let repo: string;
let saved: PlanQueueItem[];
let service: PlanQueueWorktreeService;

function git(args: string[], cwd = repo): string {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  } catch (error) {
    // `rev-parse -q --verify` exits 1 with no output when the ref is absent.
    if (args.includes('--verify')) return '';
    throw error;
  }
}

function makeItem(overrides: Partial<PlanQueueItem> = {}): PlanQueueItem {
  return {
    id: 'item-abc123',
    runId: 'run-1',
    sourceRef: join(repo, 'docs/plans/2026-01-01-sample_plan.md'),
    state: 'preparing',
    round: 0,
    erroredRounds: 0,
    landingRefusals: 0,
    baseConflicts: 0,
    branchName: null,
    worktreePath: null,
    baseCommit: null,
    checkpointCommit: null,
    verifiedMainCommit: null,
    landedCommit: null,
    workerInstanceId: null,
    verifierInstanceId: null,
    question: null,
    answer: null,
    parkReason: null,
    detail: null,
    verdict: null,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

/** A pre-commit hook that refuses every commit, like the guard that stranded loop work. */
function installRefusingHook(): void {
  const hooks = join(repo, 'test-hooks');
  mkdirSync(hooks, { recursive: true });
  writeFileSync(join(hooks, 'pre-commit'), '#!/bin/sh\necho refused >&2\nexit 1\n');
  chmodSync(join(hooks, 'pre-commit'), 0o755);
  git(['config', 'core.hooksPath', hooks]);
}

/** Every test starts from its own copy of this repository, built once for the file. */
const baseRepository = useGitRepoTemplate((dir) => {
  repo = dir;
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.name', 'Plan Queue Test']);
  git(['config', 'user.email', 'plan-queue@example.invalid']);
  git(['config', 'commit.gpgsign', 'false']);
  writeFileSync(join(repo, '.gitignore'), 'test-hooks/\n');
  writeFileSync(join(repo, 'a.txt'), 'base\n');
  git(['add', '-A']);
  git(['commit', '-q', '-m', 'base']);
});

beforeEach(() => {
  WorktreeManager._resetForTesting();
  GitWriteQueue._resetForTesting();
  repo = realpathSync(mkdtempSync(join(tmpdir(), 'plan-queue-wt-')));
  baseRepository.copyTo(repo);

  saved = [];
  service = new PlanQueueWorktreeService({ repoRootForItem: () => repo,
    creator: WorktreeManager.getInstance(),
    saveItem: (item) => saved.push(item),
    skipInstall: true,
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(repo, { recursive: true, force: true });
  WorktreeManager._resetForTesting();
  GitWriteQueue._resetForTesting();
});

describe('planQueueBranchName', () => {
  it('derives a queue/ branch from the document stem and item id', () => {
    expect(planQueueBranchName(makeItem())).toBe('queue/2026-01-01-sample-abc123');
    expect(
      planQueueBranchName(makeItem({ sourceRef: '/r/docs/x-feature_livetest.md', id: 'ZZ-99' })),
    ).toBe('queue/x-feature-zz99');
  });
});

describe('PlanQueueWorktreeService', () => {
  it.each(['checkpoint-proof', 'checkpoint-branch', 'recover', 'remove-proof', 'remove-cleanup'] as const)(
    'propagates an operational %s error without claiming foreign ownership or writing files', async operation => {
      const item = await service.prepare(makeItem(), repo);
      const wt = item.worktreePath!;
      writeFileSync(join(wt, 'a.txt'), 'unsaved worker evidence\n');
      git(['add', 'a.txt'], wt);
      const before = { head: git(['rev-parse', 'HEAD'], wt),
        index: readFileSync(join(git(['rev-parse', '--absolute-git-dir'], wt), 'index')),
        file: readFileSync(join(wt, 'a.txt')) };
      saved = [];
      const failure = Object.assign(new Error('Temporary Git read failure'), { code: 'ETIMEDOUT' });
      const execute = gitCommands.gitExec;
      vi.spyOn(gitCommands, 'gitExec').mockImplementation((args, cwd, timeout) => {
        const targeted = operation === 'checkpoint-branch' ? args[0] === 'symbolic-ref' && args.includes('--short')
          : operation === 'remove-cleanup' ? args[0] === 'status' : args[0] === 'rev-parse' && args.includes('--show-toplevel');
        return targeted ? Promise.reject(failure) : execute(args, cwd, timeout);
      });
      await expect(operation.startsWith('checkpoint') ? service.checkpoint(item, 'paused')
        : operation === 'recover' ? recoverLeftover(wt, item.branchName!, item.id, repo)
          : service.removeWithProof(item, repo)).rejects.toBe(failure);
      expect(git(['rev-parse', 'HEAD'], wt)).toBe(before.head);
      expect(readFileSync(join(git(['rev-parse', '--absolute-git-dir'], wt), 'index'))).toEqual(before.index);
      expect(readFileSync(join(wt, 'a.txt'))).toEqual(before.file);
      expect(saved).toEqual([]);
    },
  );

  it('retains the actual ownership refusal as the checkpoint error cause', async () => {
    const orphan = join(repo, '.worktrees', 'queue', 'missing-gitfile');
    mkdirSync(orphan, { recursive: true });
    const item = makeItem({ worktreePath: orphan, branchName: 'queue/missing-gitfile' });
    const error = await service.checkpoint(item, 'paused').catch(error => error);
    expect(error).toBeInstanceOf(PlanQueueCheckoutOwnershipError);
    expect(error.cause).toBeInstanceOf(InvalidQueueCheckoutError);
    expect(error.cause.cause).toMatchObject({ code: 'ENOENT' });
  });

  it('reports temporary cleanup failure without labelling a proven checkout as foreign', async () => {
    const item = await service.checkpoint(await service.prepare(makeItem(), repo), 'ready to remove');
    const failure = Object.assign(new Error('Cleanup read temporarily unavailable'), { code: 'EMFILE' });
    const manager = WorktreeManager.getInstance();
    vi.spyOn(manager, 'cleanupWorktree').mockRejectedValueOnce(failure);
    service = new PlanQueueWorktreeService({ repoRootForItem: () => repo, creator: manager,
      saveItem: next => saved.push(next), skipInstall: true, stopLeftoversIn: async () => 0 });
    saved = [];
    await expect(service.removeWithProof(item, repo)).rejects.toBe(failure);
    expect(existsSync(item.worktreePath!)).toBe(true);
    expect(git(['rev-parse', item.branchName!])).toBe(item.checkpointCommit);
    expect(saved).toEqual([]);
  });

  it('saves branch and path before the worktree directory exists', async () => {
    let existedAtSave: boolean | undefined;
    service = new PlanQueueWorktreeService({ repoRootForItem: () => repo,
      creator: WorktreeManager.getInstance(),
      saveItem: (item) => {
        existedAtSave ??= existsSync(item.worktreePath ?? '');
        saved.push(item);
      },
      skipInstall: true,
    });

    const prepared = await service.prepare(makeItem(), repo);

    expect(existedAtSave).toBe(false);
    expect(prepared.branchName).toBe('queue/2026-01-01-sample-abc123');
    expect(prepared.worktreePath).toBe(join(repo, '.worktrees', 'queue/2026-01-01-sample-abc123'));
    expect(prepared.baseCommit).toBe(git(['rev-parse', 'main']));
    expect(existsSync(prepared.worktreePath ?? '')).toBe(true);
  });

  it('creates no worktree when the ownership row cannot be written', async () => {
    service = new PlanQueueWorktreeService({ repoRootForItem: () => repo,
      creator: WorktreeManager.getInstance(),
      saveItem: () => {
        throw new Error('db down');
      },
      skipInstall: true,
    });

    await expect(service.prepare(makeItem(), repo)).rejects.toThrow('db down');

    expect(existsSync(join(repo, '.worktrees', 'queue'))).toBe(false);
    expect(git(['branch', '--list', 'queue/*'])).toBe('');
  });

  it('checkpoints tracked and untracked work even when a hook refuses every commit', async () => {
    let item = await service.prepare(makeItem(), repo);
    const wt = item.worktreePath ?? '';
    installRefusingHook();
    writeFileSync(join(wt, 'a.txt'), 'changed\n');
    writeFileSync(join(wt, 'new.txt'), 'new\n');
    mkdirSync(join(wt, 'docs'), { recursive: true });
    writeFileSync(join(wt, 'docs/x_plan.md'), '# guarded name\n');

    expect(() => git(['commit', '-q', '--allow-empty', '-m', 'probe'], wt)).toThrow();

    item = await service.checkpoint(item, 'worker idle');

    // Only the manager's provisioned port file is left uncommitted.
    expect(git(['status', '--porcelain'], wt)).toBe('?? .mise.local.toml');
    expect(item.checkpointCommit).toBe(git(['rev-parse', 'HEAD'], wt));
    // The guarded planning name never reaches the commit: it moved to the root checkout instead.
    expect(git(['show', '--name-only', '--format=', 'HEAD'], wt).split('\n').sort()).toEqual(['a.txt', 'new.txt']);
    expect(readFileSync(join(repo, 'docs/x_plan.md'), 'utf8')).toBe('# guarded name\n');
    expect(git(['rev-parse', 'main'])).toBe(item.baseCommit);
  });

  it('never checkpoints a folder that is not the item checkout, so the main checkout is untouched', async () => {
    // A queue path left as a plain folder (an orphan with no gitfile) resolves
    // to the enclosing repository. `add -A` there once committed the whole
    // main checkout, everyone's unsaved work included, to main.
    const orphan = join(repo, '.worktrees', 'queue', '2026-01-01-sample-abc123');
    mkdirSync(orphan, { recursive: true });
    writeFileSync(join(orphan, 'copied.txt'), 'orphan copy\n');
    writeFileSync(join(repo, 'someone-elses-work.txt'), 'unsaved\n');
    writeFileSync(join(repo, 'a.txt'), 'edited on main\n');
    const head = git(['rev-parse', 'main']);
    const item = makeItem({
      state: 'working',
      branchName: 'queue/2026-01-01-sample-abc123',
      worktreePath: orphan,
      checkpointCommit: head,
    });

    await expect(service.checkpoint(item, 'parked: worktree-error')).rejects.toThrow(/not this item's checkout/);

    expect(git(['rev-parse', 'main'])).toBe(head);
    expect(git(['diff', '--name-only'])).toBe('a.txt');
    expect(git(['ls-files', '--others', '--exclude-standard']).split('\n').sort()).toEqual([
      '.worktrees/queue/2026-01-01-sample-abc123/copied.txt',
      'someone-elses-work.txt',
    ]);
    expect(saved).toEqual([]);
  });

  it('keeps provisioned env and port files out of checkpoints', async () => {
    writeFileSync(join(repo, '.env.local'), 'PLACEHOLDER=not-a-secret\n');
    let item = await service.prepare(makeItem(), repo);
    const wt = item.worktreePath ?? '';
    expect(existsSync(join(wt, '.env.local'))).toBe(true);
    writeFileSync(join(wt, 'work.txt'), 'work\n');

    item = await service.checkpoint(item, 'worker idle');

    expect(git(['show', '--name-only', '--format=', 'HEAD'], wt)).toBe('work.txt');
    expect(git(['ls-files', '.env.local', '.mise.local.toml'], wt)).toBe('');
    expect(await service.removeWithProof(item, repo)).toEqual({ removed: true });
  });

  it('records HEAD without committing when the tree is clean', async () => {
    const prepared = await service.prepare(makeItem(), repo);

    const item = await service.checkpoint(prepared, 'nothing to do');

    expect(item.checkpointCommit).toBe(prepared.baseCommit);
  });

  async function itemWithBlockedCandidate(): Promise<PlanQueueItem> {
    let item = await service.prepare(makeItem(), repo);
    writeFileSync(join(item.worktreePath ?? '', 'a.txt'), 'first version\n');
    item = await service.checkpoint(item, 'first version');
    writeFileSync(join(repo, 'a.txt'), 'operator work\n');
    const result = await landItemBranch(item, repo, 'main', 'first candidate', [], [], (commit) => {
      item = { ...item, landedCommit: commit };
    });
    expect(result.status).toBe('dirty-overlap');
    expect(item.landedCommit).not.toBeNull();
    return item;
  }

  it.each(['unchanged', 'uncommitted repair', 'committed repair'] as const)(
    'checkpoint protects the next landing after %s', async (change) => {
      const before = await itemWithBlockedCandidate();
      const wt = before.worktreePath ?? '';
      if (change !== 'unchanged') writeFileSync(join(wt, 'repair.txt'), 'required repair\n');
      if (change === 'committed repair') {
        git(['add', 'repair.txt'], wt);
        git(['commit', '--no-verify', '-q', '-m', 'worker repair'], wt);
      }

      const after = await service.checkpoint(before, 'new work');

      expect(saved.at(-1)).toEqual(after);
      expect(after.checkpointCommit).toBe(git(['rev-parse', 'HEAD'], wt));
      expect(after.landedCommit).toBe(change === 'unchanged' ? before.landedCommit : null);
      if (change !== 'unchanged') {
        expect(after.checkpointCommit).not.toBe(before.checkpointCommit);
        expect(git(['show', `${after.checkpointCommit}:repair.txt`])).toBe('required repair');
      }
      expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('operator work\n');
      expect(git(['rev-parse', 'main'])).toBe(before.baseCommit);
    },
  );

  it.each([false, true])('reattach preserves candidate validity when changed head is %s', async (changed) => {
    const before = await itemWithBlockedCandidate();
    const wt = before.worktreePath ?? '';
    if (changed) {
      writeFileSync(join(wt, 'repair.txt'), 'required repair\n');
      git(['add', 'repair.txt'], wt);
      git(['commit', '--no-verify', '-q', '-m', 'worker repair'], wt);
    }

    const after = await service.reattach(before, repo);

    expect(saved.at(-1)).toEqual(after);
    expect(after.checkpointCommit).toBe(git(['rev-parse', 'HEAD'], wt));
    expect(after.landedCommit).toBe(changed ? null : before.landedCommit);
    const checkpointed = await service.checkpoint(after, 'after reattach');
    expect(checkpointed.landedCommit).toBe(after.landedCommit);
    expect(checkpointed.checkpointCommit).toBe(after.checkpointCommit);
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('operator work\n');
  });

  it('refuses to remove a dirty worktree and leaves the work intact', async () => {
    let item = await service.prepare(makeItem(), repo);
    item = await service.checkpoint(item, 'first');
    writeFileSync(join(item.worktreePath ?? '', 'late.txt'), 'late\n');

    const result = await service.removeWithProof(item, repo);

    expect(result).toMatchObject({ removed: false, reason: 'dirty-tree' });
    expect(existsSync(join(item.worktreePath ?? '', 'late.txt'))).toBe(true);
  });

  it('stops leftover programs in the worktree before removing it, and removes it even if that check fails', async () => {
    const calls: { folder: string; existed: boolean }[] = [];
    service = new PlanQueueWorktreeService({ repoRootForItem: () => repo,
      creator: WorktreeManager.getInstance(),
      saveItem: (item) => saved.push(item),
      skipInstall: true,
      stopLeftoversIn: async (folder) => {
        calls.push({ folder, existed: existsSync(folder) });
        throw new Error('lsof unavailable');
      },
    });
    let item = await service.prepare(makeItem(), repo);
    item = await service.checkpoint(item, 'done');
    const wt = item.worktreePath ?? '';

    expect(await service.removeWithProof(item, repo)).toEqual({ removed: true });
    expect(calls).toEqual([{ folder: wt, existed: true }]);
    expect(existsSync(wt)).toBe(false);
  });

  it('does not look for leftovers when the worktree is not removable', async () => {
    const stopLeftoversIn = vi.fn(async () => 0);
    service = new PlanQueueWorktreeService({ repoRootForItem: () => repo,
      creator: WorktreeManager.getInstance(), saveItem: (item) => saved.push(item), skipInstall: true, stopLeftoversIn,
    });
    let item = await service.prepare(makeItem(), repo);
    item = await service.checkpoint(item, 'first');
    writeFileSync(join(item.worktreePath ?? '', 'dirty.txt'), 'unsaved\n');

    expect(await service.removeWithProof(item, repo)).toMatchObject({ removed: false, reason: 'dirty-tree' });
    expect(stopLeftoversIn).not.toHaveBeenCalled();
  });

  it('refuses to remove when HEAD is not the recorded checkpoint', async () => {
    let item = await service.prepare(makeItem(), repo);
    item = await service.checkpoint(item, 'first');
    const wt = item.worktreePath ?? '';
    writeFileSync(join(wt, 'agent.txt'), 'agent committed this itself\n');
    git(['add', '-A'], wt);
    git(['commit', '-q', '-m', 'agent commit'], wt);

    const result = await service.removeWithProof(item, repo);

    expect(result).toMatchObject({ removed: false, reason: 'head-not-checkpoint' });
    expect(existsSync(wt)).toBe(true);
  });

  it('removes a checkpointed worktree, keeps the branch, and frees the manager slot', async () => {
    let item = await service.prepare(makeItem(), repo);
    const wt = item.worktreePath ?? '';
    writeFileSync(join(wt, 'work.txt'), 'work\n');
    item = await service.checkpoint(item, 'done');

    const result = await service.removeWithProof(item, repo);

    expect(result).toEqual({ removed: true });
    expect(existsSync(wt)).toBe(false);
    expect(git(['rev-parse', 'queue/2026-01-01-sample-abc123'])).toBe(item.checkpointCommit);
    expect(saved.at(-1)?.worktreePath).toBeNull();
    expect(WorktreeManager.getInstance().getAllSessions()).toEqual([]);
  });

  it('removes from the row alone after a restart has emptied the manager', async () => {
    let item = await service.prepare(makeItem(), repo);
    item = await service.checkpoint(item, 'before restart');
    WorktreeManager._resetForTesting();
    service = new PlanQueueWorktreeService({ repoRootForItem: () => repo,
      creator: WorktreeManager.getInstance(),
      saveItem: (i) => saved.push(i),
      skipInstall: true,
    });

    const result = await service.removeWithProof(item, repo);

    expect(result).toEqual({ removed: true });
    expect(existsSync(item.worktreePath ?? '')).toBe(false);
  });

  it('deletes the branch only after landing or an explicit discard', async () => {
    let item = await service.prepare(makeItem(), repo);
    writeFileSync(join(item.worktreePath ?? '', 'work.txt'), 'work\n');
    item = await service.checkpoint(item, 'done');

    await expect(service.deleteBranchWithProof(item, repo)).rejects.toThrow('has not landed');
    await expect(
      service.deleteBranchWithProof(item, repo, { discardRequested: true }),
    ).rejects.toThrow('worktree still exists');

    await service.removeWithProof(item, repo);
    const parked: PlanQueueItem = { ...item, worktreePath: null, state: 'parked' };
    await expect(service.deleteBranchWithProof(parked, repo)).rejects.toThrow('has not landed');
    expect(git(['branch', '--list', 'queue/*'])).not.toBe('');

    await service.deleteBranchWithProof({ ...parked, state: 'landed' }, repo);

    expect(git(['branch', '--list', 'queue/*'])).toBe('');
    expect(saved.at(-1)?.branchName).toBeNull();
  });

  it('reattaches a parked branch without recreating or deleting it, and keeps its work', async () => {
    let item = await service.prepare(makeItem(), repo);
    writeFileSync(join(item.worktreePath ?? '', 'work.txt'), 'parked work\n');
    item = await service.checkpoint(item, 'park');
    const tip = item.checkpointCommit;
    expect(await service.removeWithProof(item, repo)).toEqual({ removed: true });
    item = { ...saved.at(-1)!, state: 'preparing' };
    expect(item.worktreePath).toBeNull();

    // A fresh manager, as after a restart: WorktreeManager.createWorktree would
    // run `worktree add -b` and, failing on the existing branch, delete it.
    WorktreeManager._resetForTesting();
    const gitSpy = vi.spyOn(gitCommands, 'gitExec');
    const reattached = await service.reattach(item, repo);

    expect(gitSpy).toHaveBeenCalledWith(
      ['worktree', 'add', reattached.worktreePath, item.branchName], repo, 300_000,
    );
    expect(gitSpy).toHaveBeenCalledWith(['rev-parse', 'HEAD'], reattached.worktreePath);
    expect(reattached.worktreePath).toBe(join(repo, '.worktrees', item.branchName ?? ''));
    expect(saved.some((s) => s.worktreePath === reattached.worktreePath && s.checkpointCommit === tip)).toBe(true);
    expect(reattached.checkpointCommit).toBe(tip);
    expect(readFileSync(join(reattached.worktreePath ?? '', 'work.txt'), 'utf8')).toBe('parked work\n');
    expect(git(['rev-parse', item.branchName ?? ''])).toBe(tip);
    // Idempotent: a second call finds the checkout and changes nothing.
    expect((await service.reattach(reattached, repo)).checkpointCommit).toBe(tip);
  });

  describe('when Harness quit before a folder had its packages', () => {
    const record = (wt: string) => join(git(['rev-parse', '--absolute-git-dir'], wt), 'plan-queue-provisioned');
    let provisioning: PlanQueueWorktreeService;

    /** The folder as a quit leaves it: checked out, some packages in, nothing recorded. */
    async function interrupted(): Promise<PlanQueueItem> {
      const item = await service.prepare(makeItem(), repo);
      rmSync(record(item.worktreePath!));
      mkdirSync(join(item.worktreePath!, 'node_modules'));
      return item;
    }

    beforeEach(() => {
      mkdirSync(join(repo, 'node_modules', 'left-pad'), { recursive: true });
      writeFileSync(join(repo, 'node_modules', 'left-pad', 'index.js'), 'whole\n');
      provisioning = new PlanQueueWorktreeService({ repoRootForItem: () => repo,
        creator: WorktreeManager.getInstance(), saveItem: (item) => saved.push(item) });
    });

    it('links packages on resume when the project opts in, keeping workspace code and setup separate', async () => {
      writeFileSync(join(repo, '.worktreeinclude'), 'node_modules/\noptional.txt\n');
      writeFileSync(join(repo, 'optional.txt'), 'root only');
      const parked = await service.checkpoint(await service.prepare(makeItem(), repo), 'park');
      expect(await service.removeWithProof(parked, repo)).toEqual({ removed: true });

      const resumed = await provisioning.reattach(saved.at(-1)!, repo);
      const wt = resumed.worktreePath!;
      expect(realpathSync(join(wt, 'node_modules', 'left-pad'))).toBe(join(repo, 'node_modules', 'left-pad'));
      mkdirSync(join(wt, 'packages/contracts'), { recursive: true });
      expect(realpathSync(join(wt, 'node_modules/@ai-orchestrator/contracts'))).toBe(join(wt, 'packages/contracts'));
      expect(existsSync(join(wt, 'optional.txt'))).toBe(false);
      expect((await provisioning.checkpoint(resumed, 'after resume')).checkpointCommit).toBe(parked.checkpointCommit);
    });

    it('repairs a partially copied folder even when the project normally links packages', async () => {
      writeFileSync(join(repo, '.worktreeinclude'), 'node_modules\n');
      const item = await interrupted();
      const modules = join(item.worktreePath!, 'node_modules');
      writeFileSync(join(modules, 'partial'), 'unfinished');
      await provisioning.finishPreparation(item, repo);
      expect(readFileSync(join(modules, 'left-pad/index.js'), 'utf8')).toBe('whole\n');
    });

    it.each(['finishPreparation', 'reattach'] as const)('%s completes them and keeps the set-up files out of the job', async (step) => {
      const item = await interrupted();
      const wt = item.worktreePath!;
      writeFileSync(join(wt, '.env.local'), 'PORT=1\n');

      await provisioning[step](item, repo);

      expect(readFileSync(join(wt, 'node_modules', 'left-pad', 'index.js'), 'utf8')).toBe('whole\n');
      expect((await provisioning.checkpoint(item, 'before resume')).checkpointCommit).toBe(item.baseCommit);
    });

    it('keeps the set-up files out of a discarded job started afresh', async () => {
      const old = await service.checkpoint(await service.prepare(makeItem(), repo), 'park');
      await service.removeWithProof(old, repo);
      git(['branch', '-D', old.branchName!]);
      const item = await service.prepare({ ...old, branchName: null, worktreePath: null }, repo);
      const wt = item.worktreePath!;
      rmSync(record(wt));
      writeFileSync(join(wt, '.env.local'), 'PORT=1\n');

      await provisioning.finishPreparation(item, repo);

      expect((await provisioning.checkpoint(item, 'before resume')).checkpointCommit).toBe(item.baseCommit);
    });

    it('still commits files a job with saved work left there', async () => {
      const parked = await service.checkpoint(await service.prepare(makeItem(), repo), 'park');
      await service.removeWithProof(parked, repo);
      const item = await service.reattach(parked, repo);
      const wt = item.worktreePath!;
      rmSync(record(wt));
      writeFileSync(join(wt, 'work.txt'), 'unsaved work\n');

      await provisioning.finishPreparation(item, repo);
      const { checkpointCommit } = await provisioning.checkpoint(item, 'before resume');

      expect(git(['show', '--name-only', '--format=', checkpointCommit!])).toBe('work.txt');
    });

    it('keeps the set-up files out when the job is paused first, and still brings the packages later', async () => {
      const item = await interrupted();
      const wt = item.worktreePath!;
      writeFileSync(join(wt, '.env.local'), 'PORT=1\n');

      const paused = await provisioning.checkpoint(item, 'paused');
      const resumed = await provisioning.reattach({ ...paused, state: 'preparing' }, repo);

      expect(readFileSync(join(wt, 'node_modules', 'left-pad', 'index.js'), 'utf8')).toBe('whole\n');
      expect((await provisioning.checkpoint(resumed, 'before resume')).checkpointCommit).toBe(item.baseCommit);
    });

    it('never counts the branch\'s own files as set-up files while Git is still checking them out', async () => {
      const item = await interrupted();
      const wt = item.worktreePath!;
      rmSync(join(record(wt), '..', 'index'));

      await provisioning.finishPreparation(item, repo);
      git(['reset', '-q'], wt);
      writeFileSync(join(wt, 'a.txt'), 'job edit\n');

      const { checkpointCommit } = await provisioning.checkpoint({ ...item, state: 'working' }, 'round 1');
      expect(git(['show', `${checkpointCommit}:a.txt`])).toBe('job edit');
    });

    it('leaves a finished folder alone', async () => {
      const item = await service.prepare(makeItem(), repo);
      await provisioning.finishPreparation(item, repo);
      expect(existsSync(join(item.worktreePath!, 'node_modules'))).toBe(false);
    });
  });

  it('preserves branch ownership and its work when reattachment times out', async () => {
    let item = await service.prepare(makeItem(), repo);
    writeFileSync(join(item.worktreePath ?? '', 'work.txt'), 'parked work\n');
    item = await service.checkpoint(item, 'park');
    await service.removeWithProof(item, repo);
    item = { ...saved.at(-1)!, state: 'preparing' };
    const timeout = Object.assign(new Error('checkout timed out'), { killed: true, signal: 'SIGTERM' });
    const runGit = gitCommands.gitExec;
    vi.spyOn(gitCommands, 'gitExec').mockImplementation((args, cwd, deadline) =>
      args[0] === 'worktree' && args[1] === 'add'
        ? Promise.reject(timeout)
        : runGit(args, cwd, deadline),
    );

    await expect(service.reattach(item, repo)).rejects.toBe(timeout);
    await GitWriteQueue.getInstance().enqueue('after-reattach-failure', async () => undefined);

    expect(saved.at(-1)?.branchName).toBe(item.branchName);
    expect(saved.at(-1)?.worktreePath).toBe(join(repo, '.worktrees', item.branchName ?? ''));
    expect(git(['rev-parse', item.branchName ?? ''])).toBe(item.checkpointCommit);
    expect(git(['show', `${item.branchName}:work.txt`])).toBe('parked work');
  });

  describe('with a merge of main in progress', () => {
    /** Item and main both change a.txt; merging main into the item conflicts. */
    async function conflictedItem(): Promise<PlanQueueItem> {
      let item = await service.prepare(makeItem(), repo);
      const wt = item.worktreePath ?? '';
      writeFileSync(join(wt, 'a.txt'), 'item\n');
      item = await service.checkpoint(item, 'work');
      writeFileSync(join(repo, 'a.txt'), 'main\n');
      git(['commit', '-q', '-am', 'main moved']);
      try {
        git(['merge', '--no-edit', 'main'], wt);
      } catch {
        // Expected conflict.
      }
      return item;
    }

    it('refuses to checkpoint while it is unresolved, committing nothing', async () => {
      const item = await conflictedItem();
      const wt = item.worktreePath ?? '';
      await expect(service.checkpoint(item, 'park')).rejects.toBeInstanceOf(UnresolvedMergeError);
      expect(git(['rev-parse', 'HEAD'], wt)).toBe(item.checkpointCommit);
      expect(git(['rev-parse', '-q', '--verify', 'MERGE_HEAD'], wt)).not.toBe('');
      expect(git(['show', `${item.branchName}:a.txt`])).toBe('item');
    });

    it('completes the merge once the worker has resolved and staged it', async () => {
      const item = await conflictedItem();
      const wt = item.worktreePath ?? '';
      writeFileSync(join(wt, 'a.txt'), 'item+main\n');
      git(['add', 'a.txt'], wt);

      const done = await service.checkpoint(item, 'resolved');

      expect(git(['rev-list', '--parents', '-n', '1', 'HEAD'], wt).split(' ')).toHaveLength(3);
      expect(git(['show', `${done.checkpointCommit}:a.txt`])).toBe('item+main');
    });

    it('completes a merge resolved to exactly what the item already had, so the next one is not blocked', async () => {
      const item = await conflictedItem();
      const wt = item.worktreePath ?? '';
      writeFileSync(join(wt, 'a.txt'), 'item\n');
      git(['add', 'a.txt'], wt);

      const done = await service.checkpoint(item, 'resolved');

      expect(git(['rev-list', '--parents', '-n', '1', 'HEAD'], wt).split(' ')).toEqual([done.checkpointCommit, item.checkpointCommit, git(['rev-parse', 'main'])]);
      expect(git(['merge', '--no-edit', 'main'], wt)).toContain('Already up to date');
      expect((await service.checkpoint(done, 'again')).checkpointCommit).toBe(done.checkpointCommit);
    });

    it('reattach leaves an existing checkout and its unfinished merge untouched', async () => {
      const item = await conflictedItem();
      const wt = item.worktreePath ?? '';

      const reattached = await service.reattach(item, repo);

      expect(reattached.worktreePath).toBe(wt);
      expect(reattached.checkpointCommit).toBe(item.checkpointCommit);
      expect(git(['rev-parse', '-q', '--verify', 'MERGE_HEAD'], wt)).not.toBe('');
      expect(readFileSync(join(wt, 'a.txt'), 'utf8')).toContain('<<<<<<<');
    });
  });
});
