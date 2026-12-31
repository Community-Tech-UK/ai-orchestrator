/**
 * VcsManager write-action tests (stage / unstage).
 *
 * Phase 2d of the source-control phase-2 plan. These exercise the real
 * `git` binary against a temporary repo so we catch flag-handling
 * regressions (the plan explicitly mandates `--` before path args to
 * prevent option-injection through filenames).
 *
 * Each test:
 *   1. Spins up a fresh git repo in $TMPDIR.
 *   2. Writes / stages files via the SUT.
 *   3. Reads back `git status --porcelain=v2` to assert the actual
 *      tree/index state the user would see in the panel.
 */

import { execFileSync } from 'child_process';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { isGitAvailableAsync, VcsManager } from './vcs-manager';

function run(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf-8' }).toString();
}

async function makeRepo(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  run(dir, ['init', '--quiet', '-b', 'main']);
  // Configure deterministically so commits succeed without prompts.
  run(dir, ['config', 'user.email', 'test@example.com']);
  run(dir, ['config', 'user.name', 'Test']);
  run(dir, ['config', 'commit.gpgsign', 'false']);
  return dir;
}

function porcelain(cwd: string): string {
  return run(cwd, ['status', '--porcelain=v2']);
}

describe('VcsManager asynchronous panel reads', () => {
  it('shares an in-flight Git availability check', async () => {
    const probe = isGitAvailableAsync();
    expect(isGitAvailableAsync()).toBe(probe);
    await expect(probe).resolves.toBe(true);
  });

  it('detects the root from a subdirectory and reads status with two commands', async () => {
    const repo = await makeRepo('vcs-status-');
    try {
      const child = path.join(repo, 'child');
      await fs.mkdir(child);
      const commands: string[] = [];
      const vcs = new VcsManager(child, { onCommand: ev => commands.push(ev.args[0]) });
      expect(await vcs.findGitRootAsync()).toBe(vcs.findGitRoot());
      expect(commands).toEqual(['rev-parse']);
      expect(await new VcsManager(path.join(repo, '.git')).findGitRootAsync()).toBeNull();
      expect(await vcs.getStatusAsync()).toEqual(vcs.getStatus());

      run(repo, ['commit', '-qm', 'initial', '--allow-empty']);
      run(repo, ['branch', 'base']);
      run(repo, ['branch', '--set-upstream-to=base']);
      run(repo, ['commit', '-qm', 'ahead', '--allow-empty']);
      await fs.writeFile(path.join(child, 'a.txt'), 'one');
      run(child, ['add', 'a.txt']);
      await fs.writeFile(path.join(child, 'a.txt'), 'two');
      await fs.writeFile(path.join(child, 'new file'), 'new');
      commands.length = 0;
      const status = await vcs.getStatusAsync();
      expect(commands.sort()).toEqual(['ls-files', 'status']);
      expect(status).toEqual(vcs.getStatus());
      expect(status).toMatchObject({ branch: 'main', ahead: 1, behind: 0, untracked: ['new file'] });
      run(repo, ['switch', '--detach', '-q']);
      expect(await vcs.getStatusAsync()).toEqual(vcs.getStatus());
    } finally {
      await fs.rm(repo, { recursive: true, force: true });
    }
  });

  it('reads status without writing the index, so a git add in the same folder is never locked out', async () => {
    const repo = await makeRepo('vcs-no-lock-');
    try {
      const file = path.join(repo, 'a.txt');
      await fs.writeFile(file, 'a');
      run(repo, ['add', '.']);
      run(repo, ['commit', '-qm', 'initial']);
      const index = path.join(repo, '.git', 'index');
      const readings: [string, (vcs: VcsManager) => unknown][] = [
        ['getStatusAsync', vcs => vcs.getStatusAsync()],
        ['getStatus', vcs => vcs.getStatus()],
      ];
      for (const [name, read] of readings) {
        // New file times with the same content are what makes git refresh the index.
        await fs.utimes(file, new Date(2020, 0, 1), new Date(2020, 0, 1));
        const before = await fs.readFile(index);
        await read(new VcsManager(repo));
        expect((await fs.readFile(index)).equals(before), name).toBe(true);
      }
    } finally {
      await fs.rm(repo, { recursive: true, force: true });
    }
  });
});

describe('VcsManager stageFiles / unstageFiles', () => {
  const tempPaths: string[] = [];

  afterEach(async () => {
    await Promise.all(
      tempPaths.map(tempPath => fs.rm(tempPath, { recursive: true, force: true })),
    );
    tempPaths.length = 0;
  });

  it('stages an untracked file', async () => {
    const repo = await makeRepo('vcs-stage-');
    tempPaths.push(repo);

    await fs.writeFile(path.join(repo, 'a.txt'), 'hello\n');

    const vcs = new VcsManager(repo);
    const result = await vcs.stageFiles(['a.txt']);

    expect(result.exitCode).toBe(0);
    // Porcelain v2: `1 A. N... 100644 ... a.txt` = added in index, unchanged worktree
    expect(porcelain(repo)).toMatch(/^1 A\. .* a\.txt$/m);
  });

  it('stages multiple files in one call', async () => {
    const repo = await makeRepo('vcs-stage-multi-');
    tempPaths.push(repo);

    await fs.writeFile(path.join(repo, 'a.txt'), 'a\n');
    await fs.writeFile(path.join(repo, 'b.txt'), 'b\n');

    const vcs = new VcsManager(repo);
    const result = await vcs.stageFiles(['a.txt', 'b.txt']);

    expect(result.exitCode).toBe(0);
    const out = porcelain(repo);
    expect(out).toMatch(/a\.txt$/m);
    expect(out).toMatch(/b\.txt$/m);
  });

  it('unstages a previously-staged file via git restore --staged', async () => {
    const repo = await makeRepo('vcs-unstage-');
    tempPaths.push(repo);

    // Create + commit an initial baseline so `git restore --staged` has a
    // HEAD to compare against (otherwise unstaging "added" rows requires
    // `git rm --cached`, which is different semantics).
    await fs.writeFile(path.join(repo, 'a.txt'), 'v1\n');
    run(repo, ['add', '--', 'a.txt']);
    run(repo, ['commit', '--quiet', '-m', 'init']);

    // Modify + stage
    await fs.writeFile(path.join(repo, 'a.txt'), 'v2\n');
    run(repo, ['add', '--', 'a.txt']);
    // Now status should show 1 M. (staged modify)
    expect(porcelain(repo)).toMatch(/^1 M\. .* a\.txt$/m);

    const vcs = new VcsManager(repo);
    const result = await vcs.unstageFiles(['a.txt']);

    expect(result.exitCode).toBe(0);
    // After unstage, the modification should be on the worktree side only:
    // `1 .M ...` = index unchanged, worktree modified.
    expect(porcelain(repo)).toMatch(/^1 \.M .* a\.txt$/m);
  });

  it('uses the -- separator so a path that looks like a flag is treated as a file', async () => {
    const repo = await makeRepo('vcs-stage-dashfile-');
    tempPaths.push(repo);

    // Create a file whose name LOOKS like a git option. Without the `--`
    // separator, `git add -force.txt` would error or behave oddly.
    const filename = '--force.txt';
    await fs.writeFile(path.join(repo, filename), 'x\n');

    const vcs = new VcsManager(repo);
    const result = await vcs.stageFiles([filename]);

    expect(result.exitCode).toBe(0);
    // Should now be a staged "added" entry, not an error.
    expect(porcelain(repo)).toMatch(/-{2}force\.txt$/m);
  });

  it('stageFiles is a no-op when paths is empty', async () => {
    const repo = await makeRepo('vcs-stage-empty-');
    tempPaths.push(repo);

    const vcs = new VcsManager(repo);
    const result = await vcs.stageFiles([]);

    // No spawn — synthetic result.
    expect(result.exitCode).toBe(0);
    expect(result.durationMs).toBe(0);
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe('');
    // Args should reflect the no-op shape ('add --').
    expect(result.args).toEqual(['add', '--']);
  });

  it('unstageFiles is a no-op when paths is empty', async () => {
    const repo = await makeRepo('vcs-unstage-empty-');
    tempPaths.push(repo);

    const vcs = new VcsManager(repo);
    const result = await vcs.unstageFiles([]);

    expect(result.exitCode).toBe(0);
    expect(result.args).toEqual(['restore', '--staged', '--']);
  });

  it('emits audit-hook events with cwd, args, and exit code', async () => {
    const repo = await makeRepo('vcs-audit-');
    tempPaths.push(repo);

    await fs.writeFile(path.join(repo, 'a.txt'), 'a\n');

    const events: { args: string[]; cwd: string; exitCode: number | null }[] = [];
    const vcs = new VcsManager(repo, {
      onCommand: ev => events.push({ args: ev.args, cwd: ev.cwd, exitCode: ev.exitCode }),
    });
    await vcs.stageFiles(['a.txt']);

    expect(events.length).toBe(1);
    expect(events[0].args).toEqual(['add', '--', 'a.txt']);
    expect(events[0].cwd).toBe(repo);
    expect(events[0].exitCode).toBe(0);
  });
});

// ============================================================
// Phase 2d items 8 / 9 / 11 — discard / commit / checkout
// ============================================================

describe('VcsManager Phase 2d items 8/9/11', () => {
  const tempPaths: string[] = [];

  afterEach(async () => {
    await Promise.all(
      tempPaths.map(tempPath => fs.rm(tempPath, { recursive: true, force: true })),
    );
    tempPaths.length = 0;
  });

  // --------- item 8: discardTracked ---------

  it('discardTracked drops BOTH staged and unstaged changes to HEAD', async () => {
    const repo = await makeRepo('vcs-discard-');
    tempPaths.push(repo);
    await fs.writeFile(path.join(repo, 'a.txt'), 'v1\n');
    run(repo, ['add', 'a.txt']);
    run(repo, ['commit', '-m', 'init', '-q']);

    // Stage v2, then leave v3 unstaged. Plain `git restore <file>` would
    // only drop v3, leaving v2 in the index — the wrong behaviour.
    await fs.writeFile(path.join(repo, 'a.txt'), 'v2\n');
    run(repo, ['add', 'a.txt']);
    await fs.writeFile(path.join(repo, 'a.txt'), 'v3\n');

    const vcs = new VcsManager(repo);
    const result = await vcs.discardTracked(['a.txt']);
    expect(result.exitCode).toBe(0);

    // Both index and worktree should be back to HEAD's v1.
    const content = await fs.readFile(path.join(repo, 'a.txt'), 'utf-8');
    expect(content).toBe('v1\n');
    // Porcelain should show no changes for a.txt
    expect(porcelain(repo)).not.toMatch(/a\.txt/);
  });

  it('discardTracked is a no-op when paths is empty', async () => {
    const repo = await makeRepo('vcs-discard-empty-');
    tempPaths.push(repo);
    const vcs = new VcsManager(repo);
    const result = await vcs.discardTracked([]);
    expect(result.exitCode).toBe(0);
    expect(result.durationMs).toBe(0);
  });

  // --------- item 9: commit ---------

  it('commit creates a commit with the supplied message', async () => {
    const repo = await makeRepo('vcs-commit-');
    tempPaths.push(repo);
    await fs.writeFile(path.join(repo, 'a.txt'), 'hi\n');
    run(repo, ['add', 'a.txt']);

    const vcs = new VcsManager(repo);
    const result = await vcs.commit({ message: 'feat: add a.txt' });
    expect(result.exitCode).toBe(0);

    const log = run(repo, ['log', '--format=%s']);
    expect(log).toContain('feat: add a.txt');
  });

  it('commit --signoff adds Signed-off-by trailer', async () => {
    const repo = await makeRepo('vcs-commit-signoff-');
    tempPaths.push(repo);
    await fs.writeFile(path.join(repo, 'a.txt'), 'hi\n');
    run(repo, ['add', 'a.txt']);

    const vcs = new VcsManager(repo);
    const result = await vcs.commit({ message: 'feat: x', signoff: true });
    expect(result.exitCode).toBe(0);

    const full = run(repo, ['log', '--format=%B']);
    expect(full).toMatch(/Signed-off-by: Test <test@example\.com>/);
  });

  // --------- item 11: checkoutBranch ---------

  it('checkoutBranch switches to an existing branch on a clean tree', async () => {
    const repo = await makeRepo('vcs-checkout-');
    tempPaths.push(repo);
    await fs.writeFile(path.join(repo, 'a.txt'), 'v1\n');
    run(repo, ['add', 'a.txt']);
    run(repo, ['commit', '-m', 'init', '-q']);
    run(repo, ['branch', 'feature/x']);

    const vcs = new VcsManager(repo);
    const outcome = await vcs.checkoutBranch('feature/x');
    expect(outcome.success).toBe(true);

    const branch = run(repo, ['rev-parse', '--abbrev-ref', 'HEAD']).trim();
    expect(branch).toBe('feature/x');
  });

  it('checkoutBranch reports dirty=true when uncommitted changes would be overwritten', async () => {
    const repo = await makeRepo('vcs-checkout-dirty-');
    tempPaths.push(repo);
    await fs.writeFile(path.join(repo, 'a.txt'), 'v1\n');
    run(repo, ['add', 'a.txt']);
    run(repo, ['commit', '-m', 'init', '-q']);
    // Create a divergent branch whose a.txt differs from main.
    run(repo, ['checkout', '-b', 'feature/x', '-q']);
    await fs.writeFile(path.join(repo, 'a.txt'), 'v2\n');
    run(repo, ['add', 'a.txt']);
    run(repo, ['commit', '-m', 'feat: v2', '-q']);
    run(repo, ['checkout', 'main', '-q']);
    // Now create a conflicting uncommitted change on main.
    await fs.writeFile(path.join(repo, 'a.txt'), 'unstaged-edit\n');

    const vcs = new VcsManager(repo);
    const outcome = await vcs.checkoutBranch('feature/x');
    expect(outcome.success).toBe(false);
    expect(outcome.dirty).toBe(true);
    // Still on main (checkout was aborted).
    const branch = run(repo, ['rev-parse', '--abbrev-ref', 'HEAD']).trim();
    expect(branch).toBe('main');
  });

  it('checkoutBranch with force=true overrides a dirty tree', async () => {
    const repo = await makeRepo('vcs-checkout-force-');
    tempPaths.push(repo);
    await fs.writeFile(path.join(repo, 'a.txt'), 'v1\n');
    run(repo, ['add', 'a.txt']);
    run(repo, ['commit', '-m', 'init', '-q']);
    run(repo, ['checkout', '-b', 'feature/x', '-q']);
    await fs.writeFile(path.join(repo, 'a.txt'), 'v2\n');
    run(repo, ['add', 'a.txt']);
    run(repo, ['commit', '-m', 'feat: v2', '-q']);
    run(repo, ['checkout', 'main', '-q']);
    await fs.writeFile(path.join(repo, 'a.txt'), 'unstaged-edit\n');

    const vcs = new VcsManager(repo);
    const outcome = await vcs.checkoutBranch('feature/x', { force: true });
    expect(outcome.success).toBe(true);

    const branch = run(repo, ['rev-parse', '--abbrev-ref', 'HEAD']).trim();
    expect(branch).toBe('feature/x');
  });

  it('checkoutBranch rejects an empty branch name without spawning git', async () => {
    const repo = await makeRepo('vcs-checkout-empty-');
    tempPaths.push(repo);
    const events: { args: string[] }[] = [];
    const vcs = new VcsManager(repo, {
      onCommand: ev => events.push({ args: ev.args }),
    });
    const outcome = await vcs.checkoutBranch('  ');
    expect(outcome.success).toBe(false);
    expect(outcome.dirty).toBe(false);
    expect(events.length).toBe(0);
  });
});

// ============================================================
// pullFastForward — fetch, then a fast-forward that will not replace ignored files
// ============================================================

describe('VcsManager pullFastForward', () => {
  const tempPaths: string[] = [];

  afterEach(async () => {
    await Promise.all(
      tempPaths.map(tempPath => fs.rm(tempPath, { recursive: true, force: true })),
    );
    tempPaths.length = 0;
  });

  /** A clone of a repo that has since committed `file`, so the clone is one commit behind. */
  async function cloneOneBehind(file: string): Promise<{ origin: string; clone: string }> {
    const origin = await makeRepo('vcs-pull-origin-');
    tempPaths.push(origin);
    await fs.writeFile(path.join(origin, 'base.txt'), 'base\n');
    run(origin, ['add', '-A']);
    run(origin, ['commit', '-q', '-m', 'base']);
    const clone = await fs.mkdtemp(path.join(os.tmpdir(), 'vcs-pull-clone-'));
    tempPaths.push(clone);
    run(os.tmpdir(), ['clone', '-q', origin, clone]);
    await fs.writeFile(path.join(origin, file), 'from upstream\n');
    run(origin, ['add', '-A']);
    run(origin, ['commit', '-q', '-m', `add ${file}`]);
    return { origin, clone };
  }

  const head = (repo: string): string => run(repo, ['rev-parse', 'HEAD']).trim();

  it('fetches and fast-forwards to the upstream', async () => {
    const { origin, clone } = await cloneOneBehind('new.txt');

    const result = await new VcsManager(clone).pullFastForward();

    expect(result.exitCode).toBe(0);
    expect(head(clone)).toBe(head(origin));
    expect(await fs.readFile(path.join(clone, 'new.txt'), 'utf8')).toBe('from upstream\n');
  });

  it('refreshes the remote\'s other branches and tags, as git pull does', async () => {
    const { origin, clone } = await cloneOneBehind('new.txt');
    run(origin, ['switch', '-q', '-c', 'feature']);
    await fs.writeFile(path.join(origin, 'feature.txt'), 'feature\n');
    run(origin, ['add', '-A']);
    run(origin, ['commit', '-q', '-m', 'feature']);
    run(origin, ['tag', 'v1']);
    run(origin, ['switch', '-q', 'main']);

    await new VcsManager(clone).pullFastForward();

    expect(head(clone)).toBe(head(origin));
    expect(run(clone, ['rev-parse', 'origin/feature']).trim()).toBe(run(origin, ['rev-parse', 'feature']).trim());
    expect(run(clone, ['tag', '--list', 'v1']).trim()).toBe('v1');
  });

  it('fast-forwards to an explicit remote and branch', async () => {
    const { origin, clone } = await cloneOneBehind('new.txt');

    await new VcsManager(clone).pullFastForward({ remote: 'origin', branch: 'main' });

    expect(head(clone)).toBe(head(origin));
  });

  it.each([
    ['the upstream', {}],
    ['an explicit remote and branch', { remote: 'origin', branch: 'main' }],
  ])('refuses rather than replaces an ignored file where %s adds one', async (_label, options) => {
    const { origin, clone } = await cloneOneBehind('new.txt');
    const before = head(clone);
    await fs.writeFile(path.join(clone, '.git', 'info', 'exclude'), 'new.txt\n');
    await fs.writeFile(path.join(clone, 'new.txt'), 'mine\n');
    const vcs = new VcsManager(clone);

    await expect(vcs.pullFastForward(options)).rejects.toThrow(/would be overwritten by merge/);
    expect(head(clone)).toBe(before);
    expect(await fs.readFile(path.join(clone, 'new.txt'), 'utf8')).toBe('mine\n');

    // Once the file is out of the way the same pull goes ahead.
    await fs.rm(path.join(clone, 'new.txt'));
    await vcs.pullFastForward(options);
    expect(head(clone)).toBe(head(origin));
  });

  it('fails, as git pull does, when the upstream is gone from the remote', async () => {
    const { origin, clone } = await cloneOneBehind('new.txt');
    run(origin, ['branch', '-m', 'main', 'trunk']);
    const before = head(clone);

    await expect(new VcsManager(clone).pullFastForward()).rejects.toThrow();
    expect(head(clone)).toBe(before);
  });

  it('pulls, as git pull does, from a remote that has no fetch rule', async () => {
    const { origin, clone } = await cloneOneBehind('new.txt');
    run(clone, ['config', '--unset', 'remote.origin.fetch']);

    await new VcsManager(clone).pullFastForward();

    expect(head(clone)).toBe(head(origin));
  });

  it('fails, as git pull does, when the branch has no upstream', async () => {
    const { clone } = await cloneOneBehind('new.txt');
    run(clone, ['switch', '-q', '-c', 'lonely']);
    const before = head(clone);

    await expect(new VcsManager(clone).pullFastForward()).rejects.toThrow();
    expect(head(clone)).toBe(before);
  });

  it('pulls, as git pull does, when a tag has the same name as the branch', async () => {
    const { origin, clone } = await cloneOneBehind('new.txt');
    run(clone, ['tag', 'main']);

    await new VcsManager(clone).pullFastForward();

    expect(head(clone)).toBe(head(origin));
  });

  it('fails, as git pull does, when the branch follows more than one upstream branch', async () => {
    const { origin, clone } = await cloneOneBehind('new.txt');
    run(origin, ['branch', 'other']);
    run(clone, ['config', '--add', 'branch.main.merge', 'refs/heads/other']);
    const before = head(clone);

    await expect(new VcsManager(clone).pullFastForward()).rejects.toThrow();
    expect(head(clone)).toBe(before);
  });

  it('fails, as git pull does, when no branch is checked out', async () => {
    const { clone } = await cloneOneBehind('new.txt');
    run(clone, ['switch', '-q', '--detach']);
    const before = head(clone);

    await expect(new VcsManager(clone).pullFastForward()).rejects.toThrow();
    expect(head(clone)).toBe(before);
  });
});
