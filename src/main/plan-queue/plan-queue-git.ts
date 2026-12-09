/**
 * Small git reads and the verifier tree guard for the Plan Queue.
 *
 * The verifier must not change tracked files. The coordinator snapshots HEAD
 * and `git status` before verification and compares afterwards. A changed tree
 * discards the verdict, and only the verifier's own changes are reverted: the
 * worker's work was checkpointed before verification began, so the tree was
 * clean (apart from provisioned files) at the snapshot.
 */

import { execFile } from 'child_process';
import * as fs from 'fs/promises';
import { promisify } from 'util';
import { pathCompareKey } from '../util/path-helpers';
import { gitExec, gitExecSafe } from '../workspace/git/git-exec';
import { hermeticGitEnv } from '../workspace/git/git-env';
import { getGitWriteQueue } from '../workspace/git/git-write-queue';
import { assertQueueCheckout } from './plan-queue-orphan-checkout';

const execFileAsync = promisify(execFile);

export interface TreeSnapshot {
  head: string;
  /** `git status --porcelain -z` entries (`XY path`), sorted. Ignored files are not listed. */
  status: string[];
}

/**
 * Untrimmed: a status entry may start with a space (` M file`), which the
 * trimming `gitExec` would eat from the first entry.
 */
async function statusLines(worktreePath: string): Promise<string[]> {
  const { stdout } = await execFileAsync('git', ['status', '--porcelain', '-z', '--untracked-files=all', '--no-renames'], {
    cwd: worktreePath,
    env: hermeticGitEnv(process.env, worktreePath),
    encoding: 'utf-8',
    maxBuffer: 10 * 1024 * 1024,
  });
  return String(stdout).split('\0').filter(Boolean).sort();
}

export async function snapshotTree(worktreePath: string): Promise<TreeSnapshot> {
  return {
    head: await gitExec(['rev-parse', 'HEAD'], worktreePath),
    status: await statusLines(worktreePath),
  };
}

export function sameTree(a: TreeSnapshot, b: TreeSnapshot): boolean {
  return a.head === b.head && a.status.length === b.status.length && a.status.every((line, i) => line === b.status[i]);
}

/**
 * Is the folder the top of a checkout of its own? A plain folder left at a
 * queue path (a half-removed worktree) is not: Git run there resolves the
 * enclosing repository, so a revert or merge would act on the root checkout.
 */
export async function isOwnCheckout(worktreePath: string): Promise<boolean> {
  try {
    const top = await gitExec(['rev-parse', '--show-toplevel'], worktreePath);
    return pathCompareKey(await fs.realpath(top)) === pathCompareKey(await fs.realpath(worktreePath));
  } catch {
    return false;
  }
}

/**
 * Put the worktree back to `before`: abandon a merge in progress, drop commits
 * the verifier made, restore
 * tracked files it changed, delete untracked files it created. Paths that were
 * already dirty in `before` are left alone.
 */
export async function revertToSnapshot(worktreePath: string, before: TreeSnapshot, repoRoot: string, branchName: string): Promise<void> {
  await getGitWriteQueue().enqueue('plan-queue-verifier-revert', async () => {
    await assertQueueCheckout(worktreePath, branchName, repoRoot);
    // Every snapshot is taken with no merge in progress (verification starts
    // from a checkpoint, which completes or refuses a merge). A merge found now
    // was started by the verifier, or by the coordinator just before a crash:
    // abandon it, or the next sync fails on the leftover MERGE_HEAD.
    if (await mergeInProgress(worktreePath)) await gitExec(['merge', '--abort'], worktreePath);
    const head = await gitExec(['rev-parse', 'HEAD'], worktreePath);
    if (head !== before.head) {
      // --soft keeps the verifier's committed changes in the index so the
      // path-level restore below removes them like any other change.
      await gitExec(['reset', '--soft', before.head], worktreePath);
    }
    const preexisting = new Set(before.status);
    const introduced = (await statusLines(worktreePath)).filter((line) => !preexisting.has(line));
    const tracked: string[] = [];
    const added: string[] = [];
    const untracked: string[] = [];
    for (const line of introduced) {
      const file = line.slice(3);
      if (line.startsWith('??')) untracked.push(file);
      else if (line[0] === 'A') added.push(file); // not in `before.head`, so nothing to restore
      else tracked.push(file);
    }
    if (added.length) {
      await gitExec(['rm', '-f', '-q', '--', ...added], worktreePath);
    }
    if (tracked.length) {
      await gitExec(['restore', '--source', before.head, '--staged', '--worktree', '--', ...tracked], worktreePath);
    }
    if (untracked.length) {
      await gitExec(['clean', '-f', '--', ...untracked], worktreePath);
    }
  });
}

/** Porcelain codes of an unmerged path (`git status` "Unmerged paths"). */
export const CONFLICT_CODES: ReadonlySet<string> = new Set(['UU', 'AA', 'DD', 'AU', 'UA', 'DU', 'UD']);

/**
 * Thrown by a checkpoint that finds a merge still conflicted. Committing then
 * would complete the merge with the conflict markers inside it.
 */
export class UnresolvedMergeError extends Error {
  constructor(readonly conflictFiles: string[]) {
    super(`A merge is in progress with unresolved conflicts: ${conflictFiles.join(', ')}`);
    this.name = 'UnresolvedMergeError';
  }
}

export async function mergeInProgress(worktreePath: string): Promise<boolean> {
  return gitExec(['rev-parse', '-q', '--verify', 'MERGE_HEAD'], worktreePath).then(() => true, () => false);
}

/**
 * The conflicted paths of an in-progress merge, or null when no merge is in
 * progress. An empty list means the merge is resolved and only needs committing.
 */
export async function unresolvedMergeFiles(worktreePath: string): Promise<string[] | null> {
  if (!(await mergeInProgress(worktreePath))) return null;
  return (await statusLines(worktreePath))
    .filter((line) => CONFLICT_CODES.has(line.slice(0, 2)))
    .map((line) => line.slice(3));
}

export async function currentBranch(repoRoot: string): Promise<string> {
  return gitExec(['branch', '--show-current'], repoRoot);
}

export async function repositoryRoot(cwd: string): Promise<string> {
  return gitExec(['rev-parse', '--show-toplevel'], cwd);
}

/**
 * False only when Git answers that the branch is absent (exit 1). A timeout or
 * a Git that could not run is no answer, so it throws: read as "absent", it
 * sends a parked job down the path that creates its branch afresh, whose
 * failure cleanup can remove the job's folder and delete the parked branch.
 */
export async function branchExists(repoRoot: string, branchName: string): Promise<boolean> {
  try {
    await gitExec(['rev-parse', '--verify', '--quiet', `refs/heads/${branchName}`], repoRoot);
    return true;
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 1) return false;
    throw error;
  }
}

export async function commitsAhead(repoRoot: string, baseBranch: string, branchName: string): Promise<number> {
  const count = await gitExecSafe(['rev-list', '--count', `${baseBranch}..${branchName}`], repoRoot);
  return count ? Number.parseInt(count, 10) || 0 : 0;
}

export async function diffStat(repoRoot: string, baseBranch: string, branchName: string): Promise<string> {
  return gitExecSafe(['diff', '--shortstat', `${baseBranch}...${branchName}`], repoRoot);
}

/**
 * True when the job's branch adds nothing to the base branch. It compares with where the branch left the base, not
 * with the base's tip or `item.baseCommit`, so the answer is the same before and after the base was merged in.
 */
export async function branchHoldsNoChange(worktreePath: string, baseBranch: string): Promise<boolean> {
  const forkPoint = await gitExec(['merge-base', `refs/heads/${baseBranch}`, 'HEAD'], worktreePath);
  try {
    await gitExec(['diff', '--quiet', forkPoint, 'HEAD'], worktreePath);
    return true;
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 1) return false;
    throw error;
  }
}
