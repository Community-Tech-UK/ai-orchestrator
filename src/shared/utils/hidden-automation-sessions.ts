import type { ConversationHistoryEntry } from '../types/history.types';
import type { Instance } from '../types/instance.types';
import { isAutomationAttentionStatus } from '../types/instance-status-policy';

type AutomationTreeSession = Pick<Instance, 'id' | 'status'> & {
  parentId?: string | null;
  metadata?: Record<string, unknown>;
};

type AutomationTreeHistoryEntry = Pick<ConversationHistoryEntry, 'id'> &
  Partial<Pick<ConversationHistoryEntry, 'parentId' | 'originalInstanceId' | 'isHiddenAutomation'>>;

/**
 * Live sessions kept out of the project lists (the desktop rail and the phone)
 * because their automation is marked hidden: the automation's own session and
 * every session under it.
 * A Plan Queue run started by a hidden automation puts its workers and
 * checkers there. Hiding only the automation's session left them without a
 * visible parent, so they gathered under "Unlinked worker sessions".
 *
 * The tree shows or hides as one, so a session that shows always has its
 * parent beside it. The escape hatch is the point of the feature: the whole
 * tree shows once any session in it has failed or is parked waiting for a
 * human. Hiding a health check that has silently stopped working would be
 * strictly worse than the rail noise hiding is meant to remove. It also shows
 * while one of its sessions is open on the desktop, so that session never
 * leaves the rail.
 *
 * The tree stays shown for good once the main process stamps the automation's
 * session `automationRevealed`: its run failed, its automation was deleted
 * mid-run, or the operator took it over. Without the stamp, restarting a failed
 * session to carry on with it made the session vanish from the rail
 * mid-conversation.
 */
export function getHiddenAutomationSessionIds(
  instances: readonly AutomationTreeSession[],
  showHiddenAutomations: boolean,
  openSessionId: string | null,
): Set<string> {
  const hidden = new Set<string>();
  if (showHiddenAutomations) {
    return hidden;
  }

  const childrenByParent = new Map<string, AutomationTreeSession[]>();
  for (const instance of instances) {
    if (instance.parentId) {
      const siblings = childrenByParent.get(instance.parentId) ?? [];
      siblings.push(instance);
      childrenByParent.set(instance.parentId, siblings);
    }
  }

  const childrenOf = (session: AutomationTreeSession) => childrenByParent.get(session.id) ?? [];
  for (const automation of instances) {
    const tree = getHiddenTree(automation, childrenOf, openSessionId);
    for (const session of tree ?? []) {
      hidden.add(session.id);
    }
  }
  return hidden;
}

/**
 * The rule of {@link getHiddenAutomationSessionIds} for one session, found by
 * walking up its parents and down its children instead of reading every
 * session. For a caller that checks one session per update, such as the
 * phone's live session events.
 *
 * A session that needs attention, or sits under one that does, is never
 * hidden, even if its automation's child list has lost it: the main process
 * drops failed children from `childrenIds` when it replays a restarted
 * session (`reconcileChildrenAfterRestart`) while they keep their `parentId`.
 * The automation's own session and that child's siblings can then stay
 * hidden here while the whole-list form shows them; the failed session still
 * shows, and finding the rest would mean reading every session.
 */
export function isHiddenAutomationSession<T extends AutomationTreeSession>(
  sessionId: string,
  getSession: (id: string) => T | undefined,
  childIdsOf: (session: T) => readonly string[],
): boolean {
  const childrenOf = (session: T) => childIdsOf(session)
    .map((id) => getSession(id))
    .filter((child): child is T => child !== undefined);
  const seen = new Set<string>();
  let pathNeedsAttention = false;
  for (let session = getSession(sessionId); session && !seen.has(session.id);
    session = session.parentId ? getSession(session.parentId) : undefined) {
    seen.add(session.id);
    pathNeedsAttention ||= isAutomationAttentionStatus(session.status);
    if (!pathNeedsAttention && getHiddenTree(session, childrenOf, null)) {
      return true;
    }
  }
  return false;
}

/** The automation's session and everything under it, when the rule hides them; otherwise null. */
function getHiddenTree<T extends AutomationTreeSession>(
  automation: T,
  childrenOf: (session: T) => readonly T[],
  openSessionId: string | null,
): T[] | null {
  if (automation.metadata?.['automationHidden'] !== true || automation.metadata['automationRevealed'] === true) {
    return null;
  }
  const tree: T[] = [];
  const seen = new Set<string>();
  const pending = [automation];
  while (pending.length > 0) {
    const session = pending.pop()!;
    if (seen.has(session.id)) {
      continue;
    }
    if (session.id === openSessionId || isAutomationAttentionStatus(session.status)) {
      return null;
    }
    seen.add(session.id);
    tree.push(session);
    pending.push(...childrenOf(session));
  }
  return tree;
}

/**
 * Archived counterpart of {@link getHiddenAutomationSessionIds}: an archived
 * hidden run, and every archived session under it or under a hidden live
 * session (`isHiddenSession`). Left behind, such a child would land under
 * "Unlinked worker sessions" just as the live ones did.
 *
 * There is deliberately no status check here. `ConversationEndStatus` cannot
 * carry the answer — termination maps every non-`error` instance status to
 * `completed`, so a `failed` run and a clean run archive identically. The
 * verdict is resolved once, at archive time, by `HistoryManager`, which sets
 * the flag only when the runner recorded a clean finish. By the time an entry
 * exists, `isHiddenAutomation` already means "hidden *and* it ended fine".
 */
export function getHiddenAutomationHistoryIds(
  entries: readonly AutomationTreeHistoryEntry[],
  isHiddenSession: (sessionId: string) => boolean,
  showHiddenAutomations: boolean,
): Set<string> {
  const hidden = new Set<string>();
  if (showHiddenAutomations) {
    return hidden;
  }

  const childrenByParent = new Map<string, AutomationTreeHistoryEntry[]>();
  const hiddenParentIds: string[] = [];
  const hide = (entry: AutomationTreeHistoryEntry) => {
    hidden.add(entry.id);
    hiddenParentIds.push(entry.originalInstanceId?.trim() ?? '');
  };
  for (const entry of entries) {
    const parentId = entry.parentId?.trim();
    if (parentId) {
      const siblings = childrenByParent.get(parentId) ?? [];
      siblings.push(entry);
      childrenByParent.set(parentId, siblings);
    }
    if (entry.isHiddenAutomation === true || (parentId && isHiddenSession(parentId))) {
      hide(entry);
    }
  }

  const visitedParentIds = new Set<string>();
  while (hiddenParentIds.length > 0) {
    const parentId = hiddenParentIds.pop()!;
    if (!parentId || visitedParentIds.has(parentId)) {
      continue;
    }
    visitedParentIds.add(parentId);
    for (const child of childrenByParent.get(parentId) ?? []) {
      hide(child);
    }
  }
  return hidden;
}
