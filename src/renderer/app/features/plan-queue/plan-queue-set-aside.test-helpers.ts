import type { PlanQueueSetAsideJob, PlanQueueSetAsideProgress, PlanQueueSetAsideProject, PlanQueueSetAsideQuestion } from '@contracts/schemas/plan-queue';
import { countSetAsideGroups, SET_ASIDE_STATUS, setAsideHeadline } from '../../../../shared/utils/plan-queue-set-aside-status';

export function followedJob(itemId: string, status: PlanQueueSetAsideJob['status'], overrides: Partial<PlanQueueSetAsideJob> = {}): PlanQueueSetAsideJob {
  return { itemId, runId: 'run-1', role: 'original', documentKey: `markdown:docs/${itemId}.md`, label: itemId, step: null, attempt: 'latest', status,
    reason: `Why ${itemId}.`, next: `Next for ${itemId}.`, actor: 'harness', changedAt: 1, onList: true, repairs: [], others: [], canCheckAgain: false, ...overrides };
}

/** A project's progress with its documents and counts worked out from the jobs, as the main process does. */
export function progressOf(folder: string, jobs: PlanQueueSetAsideJob[], overrides: Partial<Omit<PlanQueueSetAsideProgress, 'agent'>> & { agent?: Partial<PlanQueueSetAsideProgress['agent']>; questions?: PlanQueueSetAsideQuestion[] } = {}): PlanQueueSetAsideProgress {
  const keys = [...new Set(jobs.filter((job) => job.role === 'original').map((job) => job.documentKey))];
  const documents = keys.map((key) => {
    const own = jobs.filter((job) => job.role === 'original' && job.documentKey === key), status = setAsideHeadline(own.map((job) => job.status));
    return { key, label: own[0].label, status, group: SET_ASIDE_STATUS[status].group, itemIds: own.map((job) => job.itemId) };
  });
  const linked = jobs.filter((job) => job.role === 'linked');
  return { workspaceCwd: folder, requestId: `request-${folder}`, generation: 1, revision: 1, state: 'open', startedAt: 100, endedAt: null,
    counts: countSetAsideGroups(documents.map((document) => document.status)), jobs, documents,
    linked: { jobs: linked.length, counts: countSetAsideGroups(linked.map((job) => job.status)) }, questions: [], ...overrides,
    agent: { instanceId: 'agent-1', threadId: 'thread-1', status: 'working', problem: null, ...overrides.agent } };
}

export const followed = (progress: PlanQueueSetAsideProgress): PlanQueueSetAsideProject => ({ ok: true, progress });

/** What an element says, with a space between separate pieces as they are laid out. */
export function wordsOf(node: Element | null | undefined): string {
  if (!node) return '';
  const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT), parts: string[] = [];
  while (walker.nextNode()) parts.push(walker.currentNode.textContent ?? '');
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}
