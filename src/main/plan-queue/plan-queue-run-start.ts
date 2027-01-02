/**
 * Starting a run's item rows: discovery order, document claiming against other
 * active runs, remembered triage decisions (Step 6) and the set-aside offer —
 * a document whose earlier attempt is parked with a branch gets "Resume the
 * set-aside job" instead of a fresh item. A single-path run, or a run for
 * named files, queues its documents directly (deterministic readiness only, no
 * triage session).
 */

import type { PlanQueueItemState, PlanQueueQuestion } from '@contracts/schemas/plan-queue';
import type { PlanQueueHistoryStore } from './plan-queue-history-store';
import type { PlanQueueStore } from './plan-queue-store';
import { isTerminalItemState, newPlanQueueItem } from './plan-queue-state';
import type { RememberedOutcome } from './plan-queue-triage-memory';
import type { PlanQueueItem, PlanQueueRun } from './plan-queue.types';
import { existsSync } from 'fs';
import { fileKey } from './plan-queue-file-identity';
import { automaticDecisionPatch } from './plan-queue-readiness';
import { buildSortKey } from './plan-queue-sort-key';
import type { WorkCandidate } from './plan-queue-work-source';
import { workSourceForRun } from './plan-queue-work-sources';
import { isHarnessRun } from '../../shared/utils/harness-started-run';

export interface PlanQueueRunStartDeps {
  store: PlanQueueStore;
  /** Remembered triage decisions (migration 031). */
  memory?: PlanQueueHistoryStore;
  now: () => number;
  newId: () => string;
}

const NEEDS_PLAN_DETAIL = 'No implementation plan exists. The spec remains open; create and link a plan in a planning task, then queue that plan.';

/**
 * Claim documents and write the run's items in discovery order. Returns the
 * documents already owned by another active run. Must run without awaits
 * between reading the owned set and writing the rows (main-thread atomic).
 */
export function claimDocumentsAndCreateItems(
  deps: PlanQueueRunStartDeps,
  run: PlanQueueRun,
  documents: readonly WorkCandidate[],
  /** `keepLeftOutNotes`: leave out what a bulk start would, although the documents queue directly. */
  options: { queueDirectly?: boolean; keepLeftOutNotes?: boolean } = {},
): string[] {
  const source = workSourceForRun(run);
  const isOwned = heldByActiveRuns(deps.store, run);
  const excluded = documents.filter(isOwned).map((doc) => doc.ref);
  const now = deps.now();
  let order = 0;
  documents.filter((doc) => !isOwned(doc)).forEach((doc) => {
    // createdAt and sortKey carry discovery order: items list in the order they were found.
    // An unplanned spec must stay open: its required planning rename would
    // invalidate this item's path. Implementation belongs to its linked plan.
    const needsPlan = source.awaitsPlan(doc);
    // A plan too big for one job runs one job per step, whether it was picked by name or found; without steps it stays too big.
    // A plan with no step left gets one whole-plan job that confirms it and closes it, whatever its size.
    const open = needsPlan ? null : source.stepJobs(doc, run, deps.store);
    const steps = open?.length ? open : null;
    const closeIt = open?.length === 0;
    // A set-aside offer is for a whole-document job; a step job is resumed from Set aside.
    // Runs Harness starts share one owner id and ask nobody about an earlier attempt: each starts a fresh one.
    const previous = needsPlan || open || isHarnessRun(run) ? null : deps.store.findLatestParkedItem(doc.ref, run.parentInstanceId);
    const previousRun = previous ? deps.store.getRun(previous.runId) : null;
    // Merged work has moved on from this attempt, so offering to resume it would be an option that always fails.
    const setAside = previous && previousRun?.parentInstanceId === run.parentInstanceId && !deps.store.newerAttemptLanded(previous) ? previous : null;
    const pickedByName = options.queueDirectly && !options.keepLeftOutNotes;
    const leftOut = pickedByName || needsPlan || setAside ? null : source.leftOutNote(doc, run, deps.store, steps?.[0] ?? null, closeIt);
    const remembered = !options.queueDirectly && !needsPlan && doc.readiness === 'candidate' && !setAside
      ? source.rememberedOutcome(doc, run, deps.memory)
      : { kind: 'none', detail: '' } as RememberedOutcome;
    const patch = (leftOut ? { state: 'skipped' as PlanQueueItemState, detail: leftOut } : rememberedPatch(remembered))
      ?? (setAside
        ? { state: 'needs-answer' as PlanQueueItemState, detail: null, question: setAsideQuestion(setAside) }
        : needsPlan
          ? { state: 'skipped' as PlanQueueItemState, detail: NEEDS_PLAN_DETAIL }
          : options.queueDirectly && doc.readiness === 'candidate'
            ? { state: 'queued' as PlanQueueItemState, detail: doc.reason ?? null }
            : options.queueDirectly
              ? { state: 'parked' as PlanQueueItemState, parkReason: 'worker-error' as const, detail: doc.reason ?? null }
            : { state: 'discovered' as PlanQueueItemState, detail: doc.reason ?? null });
    // The first step takes the document's readiness decision; later steps wait their turn behind it.
    const laterPatch = patch.state === 'skipped' || patch.state === 'parked' ? patch : { state: 'queued' as PlanQueueItemState, detail: null };
    (steps ?? [null]).forEach((section, position) => {
      const slot = order++;
      deps.store.upsertItem(newPlanQueueItem(deps.newId(), run.id, doc.ref, now + slot, {
        ...(position === 0 ? patch : laterPatch), ...(section === null ? {} : { section }), ...(closeIt ? { closeIt } : {}),
        sourceKind: source.kind, sortKey: buildSortKey({ discoveryIndex: slot }),
      }));
    });
  });
  return excluded;
}

/** A remembered decision replaces triage for an unchanged document (Step 6). */
function rememberedPatch(outcome: RememberedOutcome): Partial<PlanQueueItem> | null {
  switch (outcome.kind) {
    case 'none':
      return null;
    case 'ready':
      return { state: 'queued', detail: outcome.detail };
    case 'skip':
      return { state: 'skipped', detail: outcome.detail };
    case 'answered':
      return outcome.optionId === 'skip'
        ? { state: 'skipped', detail: outcome.detail }
        : {
          state: 'queued',
          detail: outcome.detail,
          // The remembered choice reaches the worker in the same shape a live
          // answer takes; the detail line alone only explains the card.
          answer: `${outcome.question} → ${outcome.optionLabel}`,
        };
    case 'ask':
      return automaticDecisionPatch(outcome.question)
        ? { state: 'queued', ...automaticDecisionPatch(outcome.question), detail: outcome.detail }
        : { state: 'needs-answer', detail: outcome.detail, question: outcome.question };
  }
}

export function setAsideQuestion(setAside: PlanQueueItem): PlanQueueQuestion {
  return {
    question: `An earlier attempt at this document is set aside on branch \`${setAside.branchName}\`. What should happen to it?`,
    options: [
      { id: 'resume-set-aside', label: 'Resume the set-aside job' },
      { id: 'fresh', label: 'Start a fresh attempt' },
      { id: 'skip', label: 'Leave this document for now' },
    ],
  };
}

/**
 * Whether an active run already holds a document. Runs started from chats compare the paths they recorded. When Harness owns
 * either run, two spellings of one file are the same file.
 */
function heldByActiveRuns(store: PlanQueueStore, run: PlanQueueRun): (doc: WorkCandidate) => boolean {
  const held = documentsOwnedByActiveRuns(store);
  const refs = new Set(held.map(({ ref }) => ref));
  const files = new Set(held.filter(({ holder }) => isHarnessRun(run) || isHarnessRun(holder)).map(({ ref }) => fileKey(ref)));
  return (doc) => refs.has(doc.ref) || (files.size > 0 && files.has(fileKey(doc.ref)));
}

/**
 * The documents active runs hold, as each recorded them. A document belongs to one run while any of its jobs is unfinished or
 * holds a folder. A stepped plan's jobs are one group owned by their run, so it stays owned while a later step is still queued
 * behind a step that was set aside.
 */
function documentsOwnedByActiveRuns(store: PlanQueueStore): { ref: string; holder: PlanQueueRun }[] {
  return store.listActiveRuns().flatMap((holder) => store.listItems(holder.id)
    .filter((item) => !isTerminalItemState(item.state) || (item.worktreePath !== null && existsSync(item.worktreePath)))
    .map((item) => ({ ref: item.sourceRef, holder })));
}
