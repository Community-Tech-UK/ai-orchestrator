import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { promisify } from 'node:util';
import ignore from 'ignore';
import { DEFAULT_CODE_INDEX_IGNORES } from './code-index-ignores';

const execFileAsync = promisify(execFile);

// Generous because a busy Mac can take far longer than the 0.1 s a quiet one needs; a timeout fails the index pass.
const GIT_TIMEOUT_MS = 60_000;
const GIT_MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

/** Decides whether a workspace-relative path, with folders ending in `/`, stays out of the code index. */
export interface CodeIndexIgnoreRules {
  ignores(relativePath: string): boolean;
}

interface GitIgnoredPaths {
  files: Set<string>;
  folders: Set<string>;
}

/**
 * The code index skips `DEFAULT_CODE_INDEX_IGNORES` everywhere. In a git work tree it also skips every
 * untracked file git ignores, by git's own rules: nested `.gitignore` files, `.git/info/exclude` and
 * the global excludes file. Elsewhere it reads the workspace root's `.gitignore`.
 *
 * Rejects when git is installed and the folder is in a work tree but listing its ignored paths fails
 * (timeout, output cap, git error). Indexing on the root `.gitignore` alone would add every folder only a
 * nested `.gitignore` excludes (LT-1253), so the caller's index pass fails instead and runs again later.
 */
export async function loadCodeIndexIgnoreRules(workspacePath: string): Promise<CodeIndexIgnoreRules> {
  const defaults = ignore().add(['.gitignore', ...DEFAULT_CODE_INDEX_IGNORES]);
  const gitIgnored = await listGitIgnoredPaths(workspacePath);
  if (gitIgnored) {
    return {
      ignores: (relativePath) => defaults.ignores(relativePath) || isListed(gitIgnored, relativePath),
    };
  }

  try {
    defaults.add(await fs.readFile(path.join(workspacePath, '.gitignore'), 'utf8'));
  } catch {
    // Missing .gitignore is expected for some workspaces.
  }
  return defaults;
}

function isListed(listed: GitIgnoredPaths, relativePath: string): boolean {
  if (listed.files.has(relativePath) || listed.folders.has(relativePath)) {
    return true;
  }
  // A path inside a listed folder is ignored too; check each enclosing folder.
  let slash = relativePath.indexOf('/');
  while (slash !== -1 && slash < relativePath.length - 1) {
    if (listed.folders.has(relativePath.slice(0, slash + 1))) {
      return true;
    }
    slash = relativePath.indexOf('/', slash + 1);
  }
  return false;
}

/**
 * Null when the workspace is not governed by a git work tree's rules: outside git, git not installed,
 * or the whole workspace is itself ignored by an enclosing repository (older git answers `./`, newer git
 * fails and `check-ignore` says so). Throws when git runs but fails.
 */
async function listGitIgnoredPaths(workspacePath: string): Promise<GitIgnoredPaths | null> {
  let stdout: string;
  try {
    ({ stdout } = await execFileAsync(
      'git',
      ['-c', 'core.fsmonitor=false', 'ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'],
      {
        cwd: workspacePath,
        // English messages, so a folder outside git is recognised from stderr.
        env: { ...process.env, LC_ALL: 'C' },
        encoding: 'utf8',
        timeout: GIT_TIMEOUT_MS,
        maxBuffer: GIT_MAX_OUTPUT_BYTES,
        windowsHide: true,
      },
    ));
  } catch (error) {
    if (isOutsideGit(error) || await isIgnoredByEnclosingRepository(workspacePath)) {
      return null;
    }
    // A timed-out command's own message does not say it was stopped.
    const stopped = (error as { killed?: boolean }).killed ? ` (stopped after ${GIT_TIMEOUT_MS / 1000} s)` : '';
    throw new Error(
      `Could not read git ignore rules for ${workspacePath}${stopped}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }

  const listed: GitIgnoredPaths = { files: new Set<string>(), folders: new Set<string>() };
  for (const entry of stdout.split('\0')) {
    if (!entry) continue;
    if (entry === './') return null;
    (entry.endsWith('/') ? listed.folders : listed.files).add(entry);
  }
  return listed;
}

/**
 * Newer git versions fail `ls-files` in a folder the enclosing repository ignores ("directory entry not
 * superset of prefix") instead of answering `./`. `check-ignore` exits 0 for that folder, 1 when it is not
 * ignored, and 128 when git itself is broken, which the caller must still surface.
 */
async function isIgnoredByEnclosingRepository(workspacePath: string): Promise<boolean> {
  try {
    await execFileAsync('git', ['-c', 'core.fsmonitor=false', 'check-ignore', '-q', '.'], {
      cwd: workspacePath,
      env: { ...process.env, LC_ALL: 'C' },
      timeout: GIT_TIMEOUT_MS,
      windowsHide: true,
    });
    return true;
  } catch {
    return false;
  }
}

function isOutsideGit(error: unknown): boolean {
  const details = error as { code?: unknown; stderr?: unknown } | null;
  if (details?.code === 'ENOENT') return true;
  return typeof details?.stderr === 'string' && details.stderr.includes('not a git repository');
}
