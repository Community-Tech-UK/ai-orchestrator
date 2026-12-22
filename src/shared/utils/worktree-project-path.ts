/** A `.worktrees` directory segment, as created for Plan Queue items, loops and Harness-managed worktrees. */
const WORKTREES_SEGMENT = /[\\/]\.worktrees(?:[\\/]|$)/;
/** A Plan Queue item's worktree (`<repo>/.worktrees/queue/<item>`, see plan-queue-worktree.ts). */
const PLAN_QUEUE_WORKTREE = /[\\/]\.worktrees[\\/]queue[\\/]/;
/** An item's folder on another computer (`~/.orchestrator/queue-worktrees/queue/<item>`, see queue-job-paths.ts). */
const REMOTE_PLAN_QUEUE_FOLDER = /[\\/]queue-worktrees[\\/]queue[\\/]/;

/**
 * Session metadata: this Mac's project folder, on a Plan Queue session whose job runs on another computer. Its
 * working directory there doesn't name the project.
 */
export const PLAN_QUEUE_WORKSPACE_KEY = 'planQueueWorkspace';

/**
 * The project folder a session belongs to. A session working inside a
 * repository's `.worktrees/` checkout belongs to that repository's project;
 * without this, every Plan Queue item or loop worktree becomes a project of
 * its own. Shared by the desktop project rail and the phone's project list.
 * Null for a Plan Queue job's folder on another computer: the path alone
 * doesn't say which project it is (see `sessionFolder`).
 */
export function sessionProjectPath(workingDirectory: string | null | undefined): string | null | undefined {
  const normalized = workingDirectory?.trim() ?? '';
  if (REMOTE_PLAN_QUEUE_FOLDER.test(normalized)) return null;
  const match = WORKTREES_SEGMENT.exec(normalized);
  return match && match.index > 0 ? normalized.slice(0, match.index) : workingDirectory;
}

/** The folder that says which project a running session belongs to: its own, except for a queue job on another computer. */
export function sessionFolder(
  session: { workingDirectory: string; metadata?: Record<string, unknown> },
): string {
  const workspace = session.metadata?.[PLAN_QUEUE_WORKSPACE_KEY];
  return typeof workspace === 'string' ? workspace : session.workingDirectory;
}

export function isWorktreePath(workingDirectory: string | null | undefined): boolean {
  return sessionProjectPath(workingDirectory) !== workingDirectory;
}

export function isPlanQueueWorktreePath(workingDirectory: string | null | undefined): boolean {
  return PLAN_QUEUE_WORKTREE.test(workingDirectory ?? '') || REMOTE_PLAN_QUEUE_FOLDER.test(workingDirectory ?? '');
}
