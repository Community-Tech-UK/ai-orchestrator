import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GitWriteQueue } from '../workspace/git/git-write-queue';
import { branchExists, branchHoldsNoChange, commitsAhead, isOwnCheckout, mergeInProgress, revertToSnapshot, sameTree, snapshotTree, unresolvedMergeFiles } from './plan-queue-git';
import { syncItemWithBase } from './plan-queue-landing';
import { restoreCheckpointAfterVerification } from './plan-queue-run-hold';
import { restoreItemCheckout } from './plan-queue-squash';
import { newPlanQueueItem } from './plan-queue-state';

let repo: string;
let fixtureRoot: string;
const git = (args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();

function useLinkedCheckout(): void {
  const checkout = join(repo, '.worktrees', 'queue', 'item');
  git(['checkout', '-q', '-b', 'fixture-root']);
  git(['worktree', 'add', '-q', checkout, 'main']);
  repo = checkout;
}

beforeEach(() => {
  GitWriteQueue._resetForTesting();
  repo = realpathSync(mkdtempSync(join(tmpdir(), 'plan-queue-git-')));
  fixtureRoot = repo;
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.name', 'T']);
  git(['config', 'user.email', 't@example.invalid']);
  git(['config', 'commit.gpgsign', 'false']);
  writeFileSync(join(repo, 'a.txt'), 'a\n');
  writeFileSync(join(repo, 'b.txt'), 'b\n');
  git(['add', '-A']);
  git(['commit', '-q', '-m', 'base']);
});

afterEach(() => {
  rmSync(fixtureRoot, { recursive: true, force: true });
  GitWriteQueue._resetForTesting();
});

describe('verifier tree guard', () => {
  it('sees a first-entry leading-space status (" M") as a change', async () => {
    const before = await snapshotTree(repo);
    writeFileSync(join(repo, 'a.txt'), 'changed\n');
    const after = await snapshotTree(repo);
    expect(after.status).toEqual([' M a.txt']);
    expect(sameTree(before, after)).toBe(false);
  });

  it('reverts only what the verifier changed: a commit, an edit, a staged add and an untracked file', async () => {
    useLinkedCheckout();
    writeFileSync(join(repo, 'provisioned.local'), 'port=1\n');
    const before = await snapshotTree(repo);

    writeFileSync(join(repo, 'a.txt'), 'verifier commit\n');
    git(['commit', '-q', '-am', 'verifier commit']);
    writeFileSync(join(repo, 'b.txt'), 'verifier edit\n');
    writeFileSync(join(repo, 'staged.txt'), 'x\n');
    git(['add', 'staged.txt']);
    writeFileSync(join(repo, 'scratch.txt'), 'x\n');

    await revertToSnapshot(repo, before, fixtureRoot, 'main');

    expect(sameTree(before, await snapshotTree(repo))).toBe(true);
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('a\n');
    expect(readFileSync(join(repo, 'b.txt'), 'utf8')).toBe('b\n');
    expect(existsSync(join(repo, 'staged.txt'))).toBe(false);
    expect(existsSync(join(repo, 'scratch.txt'))).toBe(false);
    expect(readFileSync(join(repo, 'provisioned.local'), 'utf8')).toBe('port=1\n');
  });

  it('counts commits a branch has over its base', async () => {
    git(['checkout', '-q', '-b', 'queue/x']);
    writeFileSync(join(repo, 'c.txt'), 'c\n');
    git(['add', 'c.txt']);
    git(['commit', '-q', '-m', 'c']);
    expect(await commitsAhead(repo, 'main', 'queue/x')).toBe(1);
    expect(await commitsAhead(repo, 'main', 'missing')).toBe(0);
  });

  it('calls a branch missing only when Git answers that it is', async () => {
    git(['branch', 'queue/x']);
    expect(await branchExists(repo, 'queue/x')).toBe(true);
    expect(await branchExists(repo, 'queue/missing')).toBe(false);
    // Git could not answer (here it cannot start; a stalled computer times out the same way).
    // "Missing" would send a parked job down the path that creates its branch afresh.
    await expect(branchExists(join(repo, 'gone'), 'queue/x')).rejects.toThrow();
    const notARepository = realpathSync(mkdtempSync(join(tmpdir(), 'plan-queue-git-plain-')));
    try { await expect(branchExists(notARepository, 'queue/x')).rejects.toThrow(); }
    finally { rmSync(notARepository, { recursive: true, force: true }); }
  });

  it('reports an in-progress merge and its unmerged paths', async () => {
    expect(await unresolvedMergeFiles(repo)).toBeNull();
    startConflictedMerge();
    expect(await mergeInProgress(repo)).toBe(true);
    expect(await unresolvedMergeFiles(repo)).toEqual(['a.txt']);
    writeFileSync(join(repo, 'a.txt'), 'resolved\n');
    git(['add', 'a.txt']);
    // Resolved but not yet committed: still a merge, nothing unmerged.
    expect(await unresolvedMergeFiles(repo)).toEqual([]);
  });

  it('abandons a merge started after the snapshot, so a later sync is not blocked by MERGE_HEAD', async () => {
    useLinkedCheckout();
    const before = await snapshotTree(repo);
    startConflictedMerge();

    await revertToSnapshot(repo, before, fixtureRoot, 'main');

    expect(await mergeInProgress(repo)).toBe(false);
    expect(sameTree(before, await snapshotTree(repo))).toBe(true);
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('a\n');
  });
});

// 26 Oct: a queue worktree half-removed to a plain `_scratch` folder. Git run
// there resolves the root checkout, so a restart's recovery would have reset
// `main` to the item checkpoint and wiped every uncommitted change in the root.
describe('a queue path that is no longer its own checkout', () => {
  let folder: string;
  let checkpoint: string;
  let mainTip: string;

  beforeEach(() => {
    git(['checkout', '-q', '-b', 'queue/item']);
    writeFileSync(join(repo, 'a.txt'), 'item work\n');
    git(['commit', '-q', '-am', 'Plan queue checkpoint']);
    checkpoint = git(['rev-parse', 'HEAD']);
    git(['checkout', '-q', '-b', 'other-base', 'main']);
    writeFileSync(join(repo, 'c.txt'), 'base moved on\n');
    git(['add', 'c.txt']);
    git(['commit', '-q', '-m', 'base moved on']);
    git(['checkout', '-q', 'main']);
    mainTip = git(['rev-parse', 'HEAD']);
    folder = join(repo, '.worktrees', 'queue', 'item');
    mkdirSync(join(folder, '_scratch'), { recursive: true });
    writeFileSync(join(folder, '_scratch', 'left.txt'), 'x\n');
    writeFileSync(join(repo, 'b.txt'), 'unsaved root edit\n');
    writeFileSync(join(repo, 'untracked-plan.md'), 'draft\n');
  });

  function expectRootUntouched(): void {
    expect(git(['rev-parse', 'HEAD'])).toBe(mainTip);
    expect(git(['branch', '--show-current'])).toBe('main');
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('a\n');
    expect(readFileSync(join(repo, 'b.txt'), 'utf8')).toBe('unsaved root edit\n');
    expect(readFileSync(join(repo, 'untracked-plan.md'), 'utf8')).toBe('draft\n');
  }

  it('is not treated as a checkout', async () => {
    expect(await isOwnCheckout(folder)).toBe(false);
    expect(await isOwnCheckout(repo)).toBe(true);
    expect(await isOwnCheckout(join(repo, 'missing'))).toBe(false);
  });

  it('refuses a revert instead of resetting the root checkout', async () => {
    await expect(revertToSnapshot(folder, { head: checkpoint, status: [] }, repo, 'queue/item')).rejects.toThrow('saved queue checkout is invalid');
    expectRootUntouched();
  });

  it('refuses to merge the base branch into it', async () => {
    const item = newPlanQueueItem('item', 'run', 'docs/plans/x_plan.md', 0, { worktreePath: folder, branchName: 'queue/item', checkpointCommit: checkpoint });
    await expect(syncItemWithBase(item, 'other-base', repo)).rejects.toThrow('saved queue checkout is invalid');
    expectRootUntouched();
  });

  it('refuses to put a landing back on the item branch', async () => {
    await expect(restoreItemCheckout(folder, 'queue/item', repo, 'item-1')).rejects.toThrow("not this item's checkout");
    expectRootUntouched();
  });

  it('has nothing to restore after an interrupted verification', async () => {
    const item = newPlanQueueItem('item', 'run', 'docs/plans/x_plan.md', 0, { worktreePath: folder, checkpointCommit: checkpoint });
    await restoreCheckpointAfterVerification(item, repo);
    expectRootUntouched();
    expect(existsSync(join(folder, '_scratch', 'left.txt'))).toBe(true);
  });
});

/** main gets a.txt="main"; `other` gets a.txt="other"; merging other into main conflicts. */
function startConflictedMerge(): void {
  git(['checkout', '-q', '-b', 'other']);
  writeFileSync(join(repo, 'a.txt'), 'other\n');
  git(['commit', '-q', '-am', 'other']);
  git(['checkout', '-q', 'main']);
  writeFileSync(join(repo, 'a.txt'), 'main\n');
  git(['commit', '-q', '-am', 'main']);
  try {
    git(['merge', '--no-edit', 'other']);
  } catch {
    // Expected: the merge stops with a conflict.
  }
}

describe('a branch that holds no change', () => {
  const moveMain = () => {
    git(['checkout', '-q', 'main']);
    writeFileSync(join(repo, 'c.txt'), 'c\n');
    git(['add', '-A']);
    git(['commit', '-q', '-m', 'main moves']);
  };

  it('is true for an unchanged branch, before and after the base moved and was merged in', async () => {
    git(['checkout', '-q', '-b', 'job']);
    expect(await branchHoldsNoChange(repo, 'main')).toBe(true);
    moveMain();
    git(['checkout', '-q', 'job']);
    expect(await branchHoldsNoChange(repo, 'main')).toBe(true);
    git(['merge', '-q', '--no-edit', 'main']);
    expect(await branchHoldsNoChange(repo, 'main')).toBe(true);
  });

  it('is false once one file changed, whether or not the base moved', async () => {
    git(['checkout', '-q', '-b', 'job']);
    writeFileSync(join(repo, 'a.txt'), 'changed\n');
    git(['commit', '-q', '-am', 'change']);
    expect(await branchHoldsNoChange(repo, 'main')).toBe(false);
    moveMain();
    git(['checkout', '-q', 'job']);
    expect(await branchHoldsNoChange(repo, 'main')).toBe(false);
    git(['merge', '-q', '--no-edit', 'main']);
    expect(await branchHoldsNoChange(repo, 'main')).toBe(false);
  });

  it('reports a git failure instead of answering', async () => {
    git(['checkout', '-q', '-b', 'job']);
    await expect(branchHoldsNoChange(repo, 'no-such-branch')).rejects.toThrow();
  });
});
