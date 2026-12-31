/**
 * Presenter-only text helpers for Plan Queue cards, shared with the words agents read: strip absolute paths
 * from displayed details, fold long ones, and small plain-English word rules.
 * Never touches stored data.
 */
import type { PlanQueueItemDto, PlanQueueKind, PlanQueueRunDto } from '@contracts/schemas/plan-queue';

const UNIX_ABSOLUTE_PATH = /(?<![\w.~:/])((?:\/[\w.+-]+){2,})/g;
const WINDOWS_ABSOLUTE_PATH = /(?<![\w])[A-Za-z]:[\\/](?:[\w.+-]+[\\/])*([\w.+-]+)/g;

function toPlaceholder(pathText: string): string {
  const parts = pathText.split(/[\\/]/).filter(Boolean);
  const basename = parts[parts.length - 1] ?? '';
  return `…/${basename}`;
}

/** Replace `/Users/...` and drive-letter paths with a plain `…/` placeholder, keeping the file name. */
export function stripAbsolutePaths(text: string): string {
  return text
    .replace(UNIX_ABSOLUTE_PATH, (match) => toPlaceholder(match))
    .replace(WINDOWS_ABSOLUTE_PATH, (_match, basename: string) => `…/${basename}`);
}

export interface FoldedDetail {
  /** The whole detail, paths stripped. */
  text: string;
  /** A short line for the card when the detail is long. */
  preview: string;
  /** True when the card should fold this behind its Details disclosure. */
  long: boolean;
}

const PREVIEW_CHARS = 160;
const LONG_DETAIL_CHARS = 400;

/** Fold a raw stored detail for display: strip its absolute paths and preview it when long. */
export function foldDetail(detail: string | null | undefined): FoldedDetail | null {
  if (!detail) return null;
  const text = stripAbsolutePaths(detail);
  const long = text.length > LONG_DETAIL_CHARS;
  const firstLine = text.split('\n', 1)[0];
  return {
    text,
    preview: long ? `${firstLine.slice(0, PREVIEW_CHARS)}…` : text,
    long,
  };
}

/** `…/desk-shared-crm_plan.md` → `desk-shared-crm`. */
export function planQueueDocumentLabel(documentPath: string): string {
  const name = documentPath.split(/[\\/]/).pop() ?? documentPath;
  return name.replace(/\.md$/i, '').replace(/_(plan|livetest|spec(_planned)?)$/i, '');
}

/** One step of a plan that runs one job per step: its number, and its place among the jobs when the two differ. */
export function planQueueStepLabel(step: NonNullable<PlanQueueItemDto['step']>): string {
  return step.number === step.position ? `Step ${step.number} of ${step.of}` : `Step ${step.number} (job ${step.position} of ${step.of})`;
}

/** Real singular/plural, never "item(s)". */
export function pluralise(count: number, singular: string, plural = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

const HELD_FOR_LABEL = { usage: 'Waiting for usage', account: 'Waiting for an account' } as const;

/**
 * What a held job is called. "Paused" is only for a job James paused; one held because its provider has no usage, or
 * because no account can start it, says so, with the time of its next try when it is known.
 */
export function planQueueHeldLabel(item: Pick<PlanQueueItemDto, 'heldFor'>): string {
  const held = item.heldFor;
  if (!held) return 'Paused';
  return held.nextTry ? `${HELD_FOR_LABEL[held.kind]} · next try ${held.nextTry}` : HELD_FOR_LABEL[held.kind];
}

/**
 * The held jobs of a run counted by why they are held, for its summary: "2 Paused", "1 Waiting for usage (next try 03:56)".
 * A next try is named only when every job waiting for that reason shares it.
 */
export function planQueueHeldCounts(items: readonly Pick<PlanQueueItemDto, 'heldAt' | 'heldFor'>[]): string[] {
  const held = items.filter(item => item.heldAt != null);
  const parts: string[] = [];
  const paused = held.filter(item => !item.heldFor).length;
  if (paused) parts.push(`${paused} Paused`);
  for (const kind of ['usage', 'account'] as const) {
    const waiting = held.filter(item => item.heldFor?.kind === kind);
    if (!waiting.length) continue;
    const tries = new Set(waiting.map(item => item.heldFor?.nextTry ?? null));
    const [only] = tries;
    parts.push(`${waiting.length} ${HELD_FOR_LABEL[kind]}${tries.size === 1 && only ? ` (next try ${only})` : ''}`);
  }
  return parts;
}

const KIND_LABELS: Record<PlanQueueKind, string> = {
  plans: 'Plans',
  livetests: 'Live checks',
  tickets: 'Linear tickets',
  goals: 'Goal',
};

/** The run kind in plain words; the raw code never reaches the screen. */
export function planQueueKindLabel(kind: PlanQueueKind): string {
  return KIND_LABELS[kind] ?? kind;
}

/** The checked group is useful context; its internal identifiers stay off the card. */
export function planQueueCheckGroupLabel(item: PlanQueueItemDto): string | null {
  const group = item.verdict?.gatesRun.find(gate => gate.checkGroup)?.checkGroup;
  if (!group?.memberItemIds.includes(item.id)) return null;
  const others = new Set(group.memberItemIds.filter(id => id !== item.id)).size;
  return others ? `Checked together with ${pluralise(others, 'other job')}` : null;
}

export function planQueueChecksLabel(checks: PlanQueueRunDto['checks']): string | null {
  return checks?.runs ? `${pluralise(checks.runs, 'test run')} covered ${pluralise(checks.jobs, 'job')}` : null;
}

/** A job whose Linear ticket changed waits for James's answer: its question is his alone, and nothing may start it first. A finished or discarded job waits for nothing. */
export function planQueueWaitsForTicketAnswer(item: Pick<PlanQueueItemDto, 'question' | 'state' | 'discardedAt'>): boolean {
  return item.question?.jamesOnly === true && item.state !== 'landed' && item.state !== 'skipped' && !item.discardedAt;
}

/** Why a job with an open ticket question cannot be resumed, retried or merged: the page's disabled controls and the main process's refusal. */
export const TICKET_ANSWER_FIRST = 'Answer the question about this ticket first.';

/**
 * The reason Resume, Try merging again and Merge without checks are off for a job waiting on its ticket's question; null when none is.
 * @hoverTextReadable
 */
export function planQueueTicketAnswerBlock(item: Pick<PlanQueueItemDto, 'question' | 'state' | 'discardedAt'>): string | null {
  return planQueueWaitsForTicketAnswer(item) ? TICKET_ANSWER_FIRST : null;
}
