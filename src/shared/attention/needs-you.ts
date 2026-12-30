import type { InstanceStatus } from '@contracts/types/instance-events';
import type { AutomationNoteKind } from '../types/automation.types';
import { attentionLevelForInstanceStatus } from './attention-level';

export type NeedsYouKind = 'answer' | 'check' | 'applied';
export type NeedsYouSource = 'session' | 'loop-run' | 'automation-run' | 'repo-job'
  | 'permission-request' | 'browser-approval' | 'paid-fallback' | 'plan-queue-question'
  | 'doc-review' | 'memory-review' | 'sidechat' | 'loop-question' | 'loop-decision' | 'tool-loop' | 'session-question' | 'automation-note'
  | 'mail-fault' | 'mail-review';

export interface NeedsYouEntry {
  key: string;
  source: NeedsYouSource;
  kind: NeedsYouKind;
  title: string;
  detail?: string;
  instanceId?: string;
  route?: string;
  deadlineAt?: number;
  /** What a scheduled job's note is about; only set for an `automation-note` entry. */
  noteKind?: AutomationNoteKind;
  since: number;
  version: string;
}

/** Any script's question mark. */
const QUESTION_MARK = /[?\uFF1F\u00BF\u061F]/;

/**
 * Why a session the watcher handed back needs the user. The watcher quotes the agent's closing words, which may be a
 * statement (a translation, say) rather than a question, so the line says "Asked you" only when they hold one.
 */
export function sessionQuestionLine(item: { question: string; note?: string; questionCard?: boolean }): string {
  return item.note ?? (item.questionCard || QUESTION_MARK.test(item.question)
    ? `Asked you: ${item.question}` : `Ended with: ${item.question}`);
}

/** Only document reviews use this window; B5 owns loop question eligibility. */
export const NEEDS_YOU_RECENCY_MS = 7 * 24 * 60 * 60_000;

export function instanceNeedsYouKind(
  status: InstanceStatus,
  extras: { pendingApprovals?: number; toolLoopCritical?: boolean } = {},
): NeedsYouKind | null {
  const attention = attentionLevelForInstanceStatus(status);
  if (attention === 'blocked' || (extras.pendingApprovals ?? 0) > 0 || extras.toolLoopCritical) return 'answer';
  return attention === 'failed' ? 'check' : null;
}

export function sortNeedsYou(entries: readonly NeedsYouEntry[]): NeedsYouEntry[] {
  const rank = { answer: 0, applied: 1, check: 2 };
  return [...entries].sort((a, b) => rank[a.kind] - rank[b.kind]
    || (a.kind === 'answer'
      ? (a.deadlineAt ?? Infinity) - (b.deadlineAt ?? Infinity) || a.since - b.since
      : b.since - a.since)
    || a.key.localeCompare(b.key));
}
