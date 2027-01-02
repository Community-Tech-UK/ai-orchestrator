/**
 * A plan too big for one job, with `## Step N` headings, runs as one job per step. The jobs of one document
 * share it inside their run; each waits for the step before it to land, so it branches from the base branch
 * after that landing.
 */
import { readFileSync } from 'node:fs';
import { access, readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { writeStepLandedTick } from './plan-queue-document-status';
import { planSteps, stepOwnBoxes, stepTextCode, type PlanStep } from './plan-queue-plan-extract';
import type { StepLanding } from './plan-queue-step-landings-store';
import type { PlanQueueStore } from './plan-queue-store';
import { recordedRefs, type WorkCandidate } from './plan-queue-work-source';
import type { PlanQueueItem } from './plan-queue.types';

/**
 * True when a step needs no job. Its boxes are all ticked, or the queue's own record says it landed: the record's text
 * code is the step's current code, no more boxes are open than at the landing, and the tick the queue wrote is still
 * there. A record whose code differs means the step was edited or renumbered, so it runs even with every box ticked. A
 * record with no code yet (seeded from an old landing) counts as no record.
 */
function stepHasLanded(content: string, step: PlanStep, landing: StepLanding | undefined): boolean {
  const known = landing?.textCode != null && landing.openBoxes != null ? landing : undefined;
  if (known && known.textCode !== stepTextCode(content, step)) return false;
  if (step.boxes > 0 && step.open === 0) return true;
  return known !== undefined && step.open <= known.openBoxes! && !(known.tickWritten && step.boxes === 0);
}

/**
 * The steps of a plan that need a job, or null when the plan has no steps to split by (an unreadable file is left to the
 * normal path). A step that counts as landed (see `stepHasLanded`) gets none. An empty list means every step is done.
 */
export function stepsToRun(documentPath: string, landings: readonly StepLanding[]): number[] | null {
  try {
    const content = readFileSync(documentPath, 'utf8');
    const rows = new Map(landings.map(landing => [landing.section, landing]));
    return planSteps(content)?.filter(step => !stepHasLanded(content, step, rows.get(step.number))).map(step => step.number) ?? null;
  } catch { return null; }
}

/** True when the plan has steps and none of them needs a job: whatever its size, it gets one close-out job instead. */
export function noStepLeft(documentPath: string, landings: readonly StepLanding[]): boolean {
  return stepsToRun(documentPath, landings)?.length === 0;
}

/**
 * Records that a step's job landed: its words' code and open boxes from the root plan as it stands, and the queue's
 * tick under the step when it has no boxes of its own. Returns notes for what could not be written, never throws.
 */
export async function recordStepLanding(store: PlanQueueStore, item: Pick<PlanQueueItem, 'sourceRef' | 'section' | 'landedCommit'>, landedAt: number): Promise<string[]> {
  const section = item.section!;
  const commit = item.landedCommit ?? '';
  const notes: string[] = [];
  let tickWritten = false;
  try { tickWritten = await writeStepLandedTick(item.sourceRef, section, commit, landedAt); }
  catch (error) { notes.push(`Code landed, but the plan's landed-step tick could not be written: ${error instanceof Error ? error.message : String(error)}`); }
  // A plan that cannot be read now leaves the code empty; `settleLandedSteps` fills it on the next start.
  let facts: { textCode: string; openBoxes: number } | null = null;
  try {
    const content = await readFile(item.sourceRef, 'utf8');
    const step = planSteps(content)?.find(candidate => candidate.number === section);
    if (step) facts = { textCode: stepTextCode(content, step), openBoxes: step.open };
  } catch { /* see above */ }
  try {
    store.stepLandings.save({ documentPath: item.sourceRef, section, landedCommit: commit, landedAt, textCode: facts?.textCode ?? null, openBoxes: facts?.openBoxes ?? null, tickWritten });
  } catch (error) {
    notes.push(`Code landed, but the step's landing record could not be saved: ${error instanceof Error ? error.message : String(error)}`);
  }
  return notes;
}

/**
 * Brings the landing records of an old plan up to date before a run claims its steps. A seeded record gets its code and
 * open-box count from the plan as it stands that day, and the queue's tick when the step has no boxes (the job's history
 * says so); a record whose tick has been taken out of the file is deleted, so that step runs again. Closed or missing plans
 * are skipped. The plan is read afresh for each record because a tick shifts the lines below it. Each record keeps the path
 * it was saved under, which can be another spelling of the plan's own (`WorkCandidate.recordedAs`).
 */
export async function settleLandedSteps(store: PlanQueueStore, document: Pick<WorkCandidate, 'ref' | 'recordedAs'>): Promise<void> {
  const documentPath = document.ref;
  const rows = store.stepLandings.list(recordedRefs(document));
  if (!rows.length || await access(documentPath.replace(/\.md$/i, '_completed.md')).then(() => true, () => false)) return;
  for (const row of rows) {
    let content: string;
    try { content = await readFile(documentPath, 'utf8'); } catch { return; }
    const step = planSteps(content)?.find(candidate => candidate.number === row.section);
    if (!step) continue;
    if (row.tickWritten && step.boxes === 0) { store.stepLandings.delete(recordedRefs(document), row.section); continue; }
    if (row.textCode !== null) continue;
    const tickWritten = stepOwnBoxes(content, step) === 0 && await writeStepLandedTick(documentPath, row.section, row.landedCommit, row.landedAt);
    store.stepLandings.save({ ...row, textCode: stepTextCode(content, step), openBoxes: step.open, tickWritten });
    const job = tickWritten ? store.stepLandings.latestLandedJob(row.documentPath, row.section) : null;
    if (job) {
      store.history.recordEvent({ itemId: job.id, runId: job.runId, fromState: 'landed', toState: 'landed', reason: 'step-tick-written',
        detailHead: `Step ${row.section}: the queue wrote "Landed by the queue" under the heading.`, round: 0, tokens: 0 });
    }
  }
}

/**
 * What holds a step job back: the step before it in this run. Null when it may start. `leftOut` says the step before can
 * never land, because it was skipped or discarded (a discard leaves the job `parked` with `discardedAt`), so this one is
 * left out too; it is null while the step before may still land (a set-aside step that was not discarded holds it).
 */
export function stepHold(items: readonly PlanQueueItem[], item: PlanQueueItem): { waitingFor: number; leftOut: 'skipped' | 'discarded' | null } | null {
  if (item.section == null) return null;
  const before = items
    .filter(other => other.sourceRef === item.sourceRef && other.section != null && other.section < item.section!)
    .sort((a, b) => b.section! - a.section!)[0];
  if (!before || before.state === 'landed') return null;
  const leftOut = before.state === 'skipped' ? 'skipped' : before.state === 'parked' && before.discardedAt ? 'discarded' : null;
  return { waitingFor: before.section!, leftOut };
}

/** The run's last job for a stepped document: the one that writes the plan's as-built summary. */
export function isLastStepJob(items: readonly PlanQueueItem[], item: PlanQueueItem): boolean {
  return item.section != null && !items.some(other => other.sourceRef === item.sourceRef && other.section != null && other.section > item.section!);
}

/** True when this landing finishes the plan: it is the last step job and every job before it has landed. */
export function finishesPlan(items: readonly PlanQueueItem[], item: PlanQueueItem): boolean {
  return isLastStepJob(items, item)
    && items.every(other => other.id === item.id || other.sourceRef !== item.sourceRef || other.section == null || other.state === 'landed');
}

/**
 * Why a step job cannot go on: its plan is gone from its place, or was renamed to the closed name. A step job never
 * closes its plan, and the later steps and the closing session still need it. Null when the plan is as it should be.
 */
export async function stepPlanProblem(documentPath: string): Promise<string | null> {
  const closed = documentPath.replace(/\.md$/i, '_completed.md');
  const exists = (file: string): Promise<boolean> => access(file).then(() => true, () => false);
  if (closed !== documentPath && await exists(closed)) {
    return `The plan was renamed to ${basename(closed)}, but a step job never closes its plan. Rename it back to ${basename(documentPath)}, then press Resume.`;
  }
  return await exists(documentPath) ? null : `The plan ${basename(documentPath)} is no longer where this step expects it. Put it back, then press Resume.`;
}

/** The key of `totalRoundsByDocument`: rounds are counted per document, or per step for a plan that runs one job per step. */
export function roundsKey(documentPath: string, section: number | null | undefined): string {
  return `${documentPath}\0${section ?? ''}`;
}

/**
 * What the page says about a step job: the step's own number, which job of the run's jobs for this document it is
 * (steps already ticked off get none, so the two can differ), and the step a queued job is waiting for.
 */
export function stepLabelFor(items: readonly PlanQueueItem[], item: PlanQueueItem): { number: number; position: number; of: number; waitingFor: number | null } | undefined {
  if (item.section == null) return undefined;
  const siblings = items.filter(other => other.sourceRef === item.sourceRef && other.section != null);
  const hold = item.state === 'queued' ? stepHold(items, item) : null;
  return {
    number: item.section,
    position: siblings.filter(other => other.section! <= item.section!).length,
    of: siblings.length,
    waitingFor: hold && !hold.leftOut ? hold.waitingFor : null,
  };
}
