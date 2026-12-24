import { QueueJobGitError, gitText } from './queue-job-git';

/** The exact revision a project check must cover, or null for a missing branch. */
export async function queueProjectRevision(repoRoot: string, baseBranch: string): Promise<string | null> {
  try {
    return await gitText(['rev-parse', '--verify', '--quiet', '--end-of-options', `${baseBranch}^{commit}`], repoRoot);
  } catch (error) {
    if (error instanceof QueueJobGitError && error.code === 1) return null;
    throw error;
  }
}
