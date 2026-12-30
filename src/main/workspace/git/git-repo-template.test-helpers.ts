import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll } from 'vitest';

/**
 * A Git repository built once per spec file and copied, with its `.git`, into each test's own folder.
 *
 * Specs that start every test from the same first commit spent most of their set-up starting Git
 * (`init`, three `config` calls, `add`, `commit`, and the commit hooks). A copy is a separate
 * repository: nothing in it points back at the template, and each test still writes only its own copy.
 *
 * `build` runs once, before the file's first test, in an empty folder. Call `copyTo` in `beforeEach`
 * with the test's own (empty) folder.
 */
export interface GitRepoTemplate {
  copyTo(target: string): void;
}

export function useGitRepoTemplate(build: (dir: string) => void | Promise<void>): GitRepoTemplate {
  let template: string | null = null;
  beforeAll(async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'git-repo-template-')));
    template = dir;
    const restore = withoutBackgroundGitMaintenance();
    try {
      await build(dir);
    } finally {
      restore();
    }
  });
  afterAll(() => {
    if (template) rmSync(template, { recursive: true, force: true });
  });
  return {
    copyTo(target: string): void {
      if (!template) throw new Error('useGitRepoTemplate: copyTo ran before the template was built');
      cpSync(template, target, { recursive: true });
      // The copied index still holds the template files' inode and times, so plumbing such as
      // `git diff-files` would report every file as changed. Refresh it, as a fresh commit leaves it.
      if (existsSync(join(target, '.git', 'index'))) {
        execFileSync('git', ['update-index', '-q', '--refresh'], { cwd: target, stdio: 'ignore' });
      }
    },
  };
}

/**
 * Keep the build's Git commands from starting background maintenance, until the returned function runs.
 *
 * A commit starts a detached `git maintenance run --auto`, which briefly creates and removes
 * `.git/objects/maintenance.lock` in the template. When that outlives the build, a copy that lists
 * the lock and then finds it gone fails with ENOENT at random. The build's Git commands inherit this
 * process's environment, and entries already in GIT_CONFIG_COUNT are kept.
 */
function withoutBackgroundGitMaintenance(): () => void {
  const settings = [['maintenance.auto', 'false'], ['gc.auto', '0']] as const;
  const start = Number.parseInt(process.env['GIT_CONFIG_COUNT'] ?? '0', 10) || 0;
  const added: Record<string, string> = { GIT_CONFIG_COUNT: String(start + settings.length) };
  settings.forEach(([key, value], offset) => {
    added[`GIT_CONFIG_KEY_${start + offset}`] = key;
    added[`GIT_CONFIG_VALUE_${start + offset}`] = value;
  });
  const previous = Object.fromEntries(Object.keys(added).map(name => [name, process.env[name]]));
  Object.assign(process.env, added);
  return () => {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  };
}
