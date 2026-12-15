import type { ConversationHistoryEntry } from '../../../../shared/types/history.types';
import type { Instance } from '../../core/state/instance.store';
import { isAutomationAttentionStatus } from '../../../../shared/types/instance-status-policy';
import { isProjectRailHiddenSession } from '../../../../shared/utils/project-rail-hidden-session';

export type HistoryVisibilityMode = 'relevant' | 'all';
export type HistoryTimeWindow = 'all' | 'day' | '3-days' | 'week' | '2-weeks' | 'month';

const DAY_MS = 24 * 60 * 60 * 1000;

const HISTORY_TIME_WINDOW_DAYS: Record<Exclude<HistoryTimeWindow, 'all'>, number> = {
  day: 1,
  '3-days': 3,
  week: 7,
  '2-weeks': 14,
  month: 30,
};

export interface HistoryOnlyProjectVisibilityInput {
  mode: HistoryVisibilityMode;
  hasTextFilter: boolean;
  hasDraft: boolean;
  isPinnedProject: boolean;
  selectedHistoryEntryId: string | null;
  pinnedHistoryIds: ReadonlySet<string>;
  historyItems: readonly ConversationHistoryEntry[];
}

export function isNativeImportedHistoryEntry(entry: ConversationHistoryEntry): boolean {
  return entry.importSource === 'native-claude';
}

/** Replaced edit sources and hidden worker calls never appear in the project rail. */
export function isProjectRailHiddenInstance(instance: Pick<Instance, 'cancelledForEdit' | 'supersededBy' | 'metadata'>): boolean {
  return (instance.cancelledForEdit === true && !!instance.supersededBy)
    || isProjectRailHiddenSession(instance.metadata);
}

type AutomationTreeSession = Pick<Instance, 'id' | 'parentId' | 'status' | 'metadata'>;

/**
 * Live sessions kept out of the project rail because their automation is
 * marked hidden: the automation's own session and every session under it.
 * A Plan Queue run started by a hidden automation puts its workers and
 * checkers there. Hiding only the automation's session left them without a
 * visible parent, so they gathered under "Unlinked worker sessions".
 *
 * The tree shows or hides as one, so a session that shows always has its
 * parent beside it. The escape hatch is the point of the feature: the whole
 * tree shows once any session in it has failed or is parked waiting for a
 * human. Hiding a health check that has silently stopped working would be
 * strictly worse than the rail noise hiding is meant to remove. It also shows
 * while one of its sessions is the open one, so that session never leaves the
 * rail.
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

  for (const automation of instances) {
    if (automation.metadata?.['automationHidden'] !== true || automation.metadata['automationRevealed'] === true) {
      continue;
    }
    const tree = collectSessionTree(automation, childrenByParent);
    if (tree.some((session) => session.id === openSessionId || isAutomationAttentionStatus(session.status))) {
      continue;
    }
    for (const session of tree) {
      hidden.add(session.id);
    }
  }
  return hidden;
}

function collectSessionTree(
  root: AutomationTreeSession,
  childrenByParent: ReadonlyMap<string, readonly AutomationTreeSession[]>,
): AutomationTreeSession[] {
  const tree: AutomationTreeSession[] = [];
  const seen = new Set<string>();
  const pending = [root];
  while (pending.length > 0) {
    const session = pending.pop()!;
    if (seen.has(session.id)) {
      continue;
    }
    seen.add(session.id);
    tree.push(session);
    pending.push(...(childrenByParent.get(session.id) ?? []));
  }
  return tree;
}

/**
 * Archived counterpart of {@link getHiddenAutomationSessionIds}: an archived
 * hidden run, and every archived session under it or under a hidden live
 * session. Left behind, such a child would land under "Unlinked worker
 * sessions" just as the live ones did.
 *
 * There is deliberately no status check here. `ConversationEndStatus` cannot
 * carry the answer — termination maps every non-`error` instance status to
 * `completed`, so a `failed` run and a clean run archive identically. The
 * verdict is resolved once, at archive time, by `HistoryManager`, which sets
 * the flag only when the runner recorded a clean finish. By the time an entry
 * exists, `isHiddenAutomation` already means "hidden *and* it ended fine".
 */
export function getHiddenAutomationHistoryIds(
  entries: readonly ConversationHistoryEntry[],
  hiddenSessionIds: ReadonlySet<string>,
  showHiddenAutomations: boolean,
): Set<string> {
  const hidden = new Set<string>();
  if (showHiddenAutomations) {
    return hidden;
  }

  const childrenByParent = new Map<string, ConversationHistoryEntry[]>();
  const hiddenParentIds = [...hiddenSessionIds];
  for (const entry of entries) {
    const parentId = entry.parentId?.trim();
    if (parentId) {
      const siblings = childrenByParent.get(parentId) ?? [];
      siblings.push(entry);
      childrenByParent.set(parentId, siblings);
    }
    if (entry.isHiddenAutomation === true) {
      hidden.add(entry.id);
      hiddenParentIds.push(entry.originalInstanceId.trim());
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
      hidden.add(child.id);
      hiddenParentIds.push(child.originalInstanceId.trim());
    }
  }
  return hidden;
}

export function getHistoryTimeWindowCutoff(
  window: HistoryTimeWindow,
  now = Date.now()
): number | null {
  if (window === 'all') {
    return null;
  }

  return now - HISTORY_TIME_WINDOW_DAYS[window] * DAY_MS;
}

export function shouldShowHistoryOnlyProject(
  input: HistoryOnlyProjectVisibilityInput
): boolean {
  if (input.mode === 'all' || input.hasTextFilter) {
    return true;
  }

  if (input.hasDraft || input.isPinnedProject) {
    return true;
  }

  if (input.historyItems.length === 0) {
    return true;
  }

  if (
    input.selectedHistoryEntryId &&
    input.historyItems.some((entry) => entry.id === input.selectedHistoryEntryId)
  ) {
    return true;
  }

  if (input.historyItems.some((entry) => input.pinnedHistoryIds.has(entry.id))) {
    return true;
  }

  return input.historyItems.some((entry) => !isNativeImportedHistoryEntry(entry));
}
