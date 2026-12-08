import { normalizeChecklistFolder } from '@contracts/schemas/plan-queue';
import type { PlanQueueDiscoveryPreview, PlanQueueKind, PlanQueueRunDto } from '@contracts/schemas/plan-queue';
import type { IpcResponse } from '../../core/services/ipc/electron-ipc.service';

/**
 * "Keep going on this plan": a plan file dropped on a chat and sent with a short go-ahead becomes a Plan Queue job
 * for the chat's folder, or a `/goal` loop where the queue cannot take it (December plan 08, Step 2).
 */

const PLAN_SUFFIX = '_plan.md';
const LIVETEST_SUFFIX = '_livetest.md';
const KEEP_GOING =
  /^(please )?(keep going|carry on|continue|go on)( (on|with) (this|the|that) (plan|file|document|doc|live ?test|live-check file))?( please)?$/;

export interface KeepGoingHit {
  name: string;
  kind: Extract<PlanQueueKind, 'plans' | 'livetests'>;
}

/** The plan file to hand on, or null when the message is anything other than one plan file and a go-ahead. */
export function keepGoingPlan(text: string, fileNames: readonly string[]): KeepGoingHit | null {
  if (fileNames.length !== 1) return null;
  const name = fileNames[0] ?? '';
  const lower = name.toLowerCase();
  const kind = lower.endsWith(PLAN_SUFFIX) ? 'plans' : lower.endsWith(LIVETEST_SUFFIX) ? 'livetests' : null;
  if (!kind) return null;
  const words = text.trim().toLowerCase().replace(/[.!]$/, '');
  return KEEP_GOING.test(words) ? { name, kind } : null;
}

export function folderIsListed(folder: string, saved: readonly string[], linked: readonly string[]): boolean {
  const wanted = normalizeChecklistFolder(folder);
  return [...saved, ...linked].some((listed) => normalizeChecklistFolder(listed) === wanted);
}

export interface KeepGoingDeps {
  /** The session this composer is showing. */
  sessionId: () => string;
  /** False for a chat with no live session: the queue and `/goal` both need one. */
  hasLiveSession: () => boolean;
  folder: () => string | null;
  pendingFiles: () => File[];
  pendingFolders: () => string[];
  savedFolders: () => readonly string[];
  linkedFolders: () => readonly string[];
  preview: (payload: { workspaceCwd: string; kind: PlanQueueKind; glob: string }) => Promise<IpcResponse<PlanQueueDiscoveryPreview>>;
  start: (payload: {
    parentInstanceId: string; kind: PlanQueueKind; workspaceCwd: string; glob: string;
  }) => Promise<IpcResponse<{ run: PlanQueueRunDto; excluded: string[] }>>;
  /** The goal command's real id (`builtin-goal`), or undefined when the store has none. */
  goalCommandId: () => string | undefined;
  executeCommand: (commandId: string, instanceId: string, args: string[]) => Promise<{ success: boolean; error?: string }>;
  toast: (text: string, kind: 'success' | 'warning') => void;
  removeFile: (file: File) => void;
  clearMessage: () => void;
}

/**
 * Returns true when the send was handled here (queue job, "already in a run", or a `/goal` loop), after toasting,
 * taking the dropped file off the message box and clearing the text. Returns false when nothing was done, so the
 * caller sends the message and its file to the chat's agent as it always has.
 */
export async function tryKeepGoingOnPlan(deps: KeepGoingDeps, text: string): Promise<boolean> {
  if (deps.pendingFolders().length > 0) return false;
  const files = deps.pendingFiles();
  const hit = keepGoingPlan(text, files.map((file) => file.name));
  const file = files[0];
  const folder = deps.folder();
  if (!hit || !file || !folder || !deps.hasLiveSession()) return false;

  const sessionId = deps.sessionId();
  const glob = '**/' + hit.name;
  const handled = (message: string, kind: 'success' | 'warning'): true => {
    deps.toast(message, kind);
    // A switch of session while the queue answered leaves the other session's message and files alone.
    if (deps.sessionId() === sessionId) {
      deps.removeFile(file);
      deps.clearMessage();
    }
    return true;
  };

  // The preview fails, rather than finding nothing, in a folder that is not a Git repository: the queue cannot look
  // there, so the found-once check cannot run and `/goal` is the way in.
  const preview = await deps.preview({ workspaceCwd: folder, kind: hit.kind, glob });
  if (preview.success && preview.data?.found !== 1) return false;

  if (preview.success && folderIsListed(folder, deps.savedFolders(), deps.linkedFolders())) {
    const res = await deps.start({ parentInstanceId: sessionId, kind: hit.kind, workspaceCwd: folder, glob });
    if (res.success) {
      // A document another active run already owns is left out of the new run and comes back as excluded.
      return (res.data?.excluded.length ?? 0) === 0
        ? handled(`Sent to the Plan Queue: ${hit.name}. Follow it on the Plan Queue page.`, 'success')
        : handled(`${hit.name} is already in a Plan Queue run. Follow it on the Plan Queue page.`, 'warning');
    }
  }

  const goalId = deps.goalCommandId();
  if (!goalId) return false;
  const goal = await deps.executeCommand(goalId, sessionId, ['Keep', 'going', 'on', 'the', 'plan', 'named', hit.name, 'in', 'this', 'folder.']);
  if (!goal.success) return false;
  return handled(`The Plan Queue cannot take ${hit.name} from this folder, so this session is working on it as a goal instead.`, 'warning');
}
