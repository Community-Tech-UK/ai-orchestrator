import { execFile } from 'child_process';
import { promisify } from 'util';
import { hermeticGitEnv } from './git-env';

const execFileAsync = promisify(execFile);

/** Large checkouts can exceed the ordinary Git deadline while still making progress. */
export const WORKTREE_CHECKOUT_TIMEOUT_MS = 5 * 60_000;

/** Run a git command safely — array args, no shell interpolation. */
export async function gitExec(args: string[], cwd: string, timeoutMs = 30_000): Promise<string> {
  const { stdout } = await execFileAsync('git', args, {
    cwd,
    // Strip inherited GIT_DIR/GIT_INDEX_FILE/etc. (set when running inside a git
    // hook) so the command resolves its repo purely from cwd. Without this,
    // worktree ops run under a commit hook hit `.git/index: Not a directory`.
    env: hermeticGitEnv(process.env, cwd),
    encoding: 'utf-8',
    maxBuffer: 10 * 1024 * 1024,
    timeout: timeoutMs,
  });
  return typeof stdout === 'string' ? stdout.trim() : String(stdout).trim();
}

/** Why a `gitExec` call failed, on one line: git's own words, or that it ran out of time. */
export function gitFailureReason(error: unknown): string {
  const { killed, stderr } = error as { killed?: boolean; stderr?: string };
  if (killed) return 'git ran out of time';
  const reason = stderr?.trim() || (error instanceof Error ? error.message : String(error));
  return reason.replace(/\s+/g, ' ');
}

/** Run git and return stdout, empty string on failure. */
export async function gitExecSafe(args: string[], cwd: string): Promise<string> {
  try {
    return await gitExec(args, cwd);
  } catch {
    return '';
  }
}
