/** Readiness decisions and lifecycle reconciliation before any work starts. */
import { getLogger } from '../logging/logger';
import { existsSync } from 'node:fs';
import { lstat, realpath } from 'fs/promises';
import * as path from 'path';
import { classifyQuestionRisk } from '../../shared/attention/question-need';
import {
  PlanQueueQuestionSchema,
  triageRecordRef,
  type PlanQueueItemState,
  type PlanQueueQuestion,
  type PlanQueueReportTriageArgs,
} from '@contracts/schemas/plan-queue';
import type { PlanQueueFlowHost } from './plan-queue-host';
import { buildQuestionsMessage, withSkipOption } from './plan-queue-messages';
import type { PlanQueueStore } from './plan-queue-store';
import type { PlanQueueItem, PlanQueueRun } from './plan-queue.types';
import { livetestPathsFor } from './plan-queue-deferred-checks';
import { rememberTriageRecord } from './plan-queue-triage-memory';
import { workSourceForRun } from './plan-queue-work-sources';
import { stepPlanProblem } from './plan-queue-sections';

const logger = getLogger('PlanQueueReadiness');
const reportedUnreadable = new Set<string>();

export const PRE_START_STATES = new Set<PlanQueueItemState>(['discovered', 'needs-answer', 'queued']);
type ReadinessHost = Pick<PlanQueueFlowHost, 'getRun' | 'getItem' | 'transition' | 'notifyParent'> & {
  readonly store: PlanQueueStore;
};

/** Metadata is untrusted input: invalid or legacy questions never select an option. */
export function automaticDecisionPatch(question: PlanQueueQuestion): Partial<PlanQueueItem> | null {
  const parsed = PlanQueueQuestionSchema.safeParse(question);
  if (!parsed.success || parsed.data.decision?.kind !== 'technical') return null;
  const decision = parsed.data.decision;
  const option = parsed.data.options.find((candidate) => candidate.id === decision.recommendedOptionId)!;
  if (classifyQuestionRisk(parsed.data.question, option.label, decision.reason)) return null;
  const answer = `Automatic technical decision: ${option.id} — ${option.label}\nQuestion: ${parsed.data.question.slice(0, 400)}\nReason: ${decision.reason.slice(0, 450)}\nEvidence: ${decision.evidence.slice(0, 450)}`;
  return {
    question: null,
    answer,
    detail: `Automatic technical decision (no new authority): ${option.id} — ${option.label}\nQuestion: ${parsed.data.question.slice(0, 1000)}\nReason: ${decision.reason.slice(0, 1500)}\nEvidence: ${decision.evidence.slice(0, 4500)}`,
  };
}

/**
 * The live-check file beside a whole-plan job's plan, or null when this job cannot be skipped for it: a step job, a run
 * of anything but plans, or a plan with no such file. Checked with `existsSync` so `applyTriageRecords` stays synchronous.
 */
function liveCheckFileOf(run: PlanQueueRun, item: PlanQueueItem): string | null {
  if (run.kind !== 'plans' || item.section != null) return null;
  return livetestPathsFor(item.sourceRef).find((candidate) => existsSync(candidate)) ?? null;
}

/** Caller authorization stays in the coordinator; apply each record to its current row. */
export function applyTriageRecords(host: ReadinessHost, run: PlanQueueRun, args: PlanQueueReportTriageArgs): { applied: number; unmatched: string[] } {
  const source = workSourceForRun(run);
  // Only a document's undecided job takes its record: a step job's later steps share the reference but never wait for triage.
  const byRef = new Map(host.store.listItems(run.id).filter((item) => item.state === 'discovered').map((item) => [source.resolveRef(run, item.sourceRef), item.id]));
  const unmatched: string[] = [];
  let applied = 0;
  let asked = false;
  for (const record of args.records) {
    const reported = triageRecordRef(record);
    const id = byRef.get(source.resolveRef(run, reported));
    const item = id ? host.getItem(id) : undefined;
    const currentRun = host.getRun(run.id);
    if (!item || item.state !== 'discovered' || (currentRun.status !== 'running' && currentRun.status !== 'paused')) {
      unmatched.push(reported);
      continue;
    }
    if (record.disposition === 'live-only') {
      // A job that only closes its plan is queued: closing one whose checks are in the live-check file is its work.
      const liveFile = item.closeIt ? null : liveCheckFileOf(currentRun, item);
      if (!item.closeIt && !liveFile) {
        unmatched.push(reported);
        continue;
      }
      const next = liveFile
        ? host.transition(item, 'skipped', { detail: `Only live checks are left; they are in ${path.basename(liveFile)}.` })
        : host.transition(item, 'queued');
      if (liveFile) {
        host.store.history.recordEvent({ itemId: next.id, runId: next.runId, fromState: item.state, toState: 'skipped', reason: 'live-only-skipped', detailHead: record.reason, round: next.round, tokens: 0 });
      }
      // Not remembered: whether the plan is live-only depends on its live-check file, which closes without the plan changing.
      applied += 1;
      continue;
    }
    if (record.disposition === 'ready') host.transition(item, 'queued');
    else if (record.disposition === 'skip') host.transition(item, 'skipped', { detail: record.reason });
    else {
      const question = withSkipOption(PlanQueueQuestionSchema.parse(record.question));
      const automatic = automaticDecisionPatch(question);
      if (automatic) host.transition(item, 'queued', automatic);
      else {
        host.transition(item, 'needs-answer', { question });
        asked = true;
      }
    }
    applied += 1;
    rememberTriageRecord(host.store.history, item.sourceRef, run.workspaceCwd, record, Date.now());
  }
  if (asked) {
    const questions = host.store.listItems(run.id).filter((item) => item.state === 'needs-answer' && item.question);
    host.notifyParent(host.getRun(run.id), buildQuestionsMessage(questions), questions);
  }
  return { applied, unmatched };
}

async function documentExists(documentPath: string, repoRoot: string): Promise<boolean> {
  try {
    const stat = await lstat(documentPath);
    if (!stat.isFile()) throw new Error('Document is not a regular file');
    const relative = path.relative(await realpath(repoRoot), await realpath(documentPath));
    if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) throw new Error('Document resolves outside the run workspace');
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

const completedName = (documentPath: string): string => documentPath.replace(/\.md$/i, '_completed.md');

/**
 * Why a started job can no longer be checked against its document, or null when it can. A job that started before its
 * plan was closed holds a branch, so unlike a waiting entry it cannot just be retired. Anything but a plain absence is
 * left for the check itself to report.
 */
export async function missingDocumentNote(documentPath: string, repoRoot: string): Promise<string | null> {
  try {
    if (await documentExists(documentPath, repoRoot)) return null;
    const completed = completedName(documentPath);
    return completed !== documentPath && await documentExists(completed, repoRoot)
      ? `This job's plan has since been closed as ${path.basename(completed)}, so there is nothing left to check the work against. The work stays on its branch.`
      : `Source document is missing and has no exact completed replacement: ${documentPath}. Restore or reconcile the document before resuming.`;
  } catch { return null; }
}

function hasNotStarted(item: PlanQueueItem): boolean {
  return PRE_START_STATES.has(item.state) && !item.branchName && !item.worktreePath;
}

/** Only untouched entries can be retired; branch-owned work is never discarded. */
export async function reconcileWaitingDocuments(host: ReadinessHost, run: PlanQueueRun): Promise<void> {
  for (const snapshot of host.store.listItems(run.id).filter(hasNotStarted)) {
    let outcome: 'present' | 'completed' | 'missing' | 'refused' | 'unreadable';
    let detail: string;
    try {
      const relative = path.relative(run.workspaceCwd, snapshot.sourceRef);
      if (relative.startsWith(`..${path.sep}`) || relative === '..' || path.isAbsolute(relative)) {
        throw new Error('Document is outside the run workspace');
      }
      if (await documentExists(snapshot.sourceRef, run.workspaceCwd)) {
        outcome = 'present';
        detail = '';
      } else {
        const completed = completedName(snapshot.sourceRef);
        if (completed !== snapshot.sourceRef && await documentExists(completed, run.workspaceCwd)) {
          outcome = 'completed';
          detail = `Superseded by exact completed replacement: ${completed}. Queue entry retired; this is not a verification verdict.`;
        } else {
          outcome = 'missing';
          detail = `Source document is missing and has no exact completed replacement: ${snapshot.sourceRef}. Restore or reconcile the document before resuming.`;
        }
      }
    } catch (error) {
      // A system error passes or shows up again at the start; a refusal is about the document itself.
      outcome = (error as NodeJS.ErrnoException).code ? 'unreadable' : 'refused';
      detail = `Could not inspect source document: ${error instanceof Error ? error.message : String(error)}`;
    }
    // Filesystem awaits allow cancellation, answers and worker starts. Never write a stale row.
    const currentRun = host.getRun(run.id);
    const item = host.getItem(snapshot.id);
    if (!['running', 'paused'].includes(currentRun.status) || !hasNotStarted(item)
      || item.sourceRef !== snapshot.sourceRef) continue;
    if (outcome === 'unreadable') {
      // Once per job: this runs on every pass. A read that never recovers parks the job when it starts.
      if (!reportedUnreadable.has(item.id)) logger.warn('Plan queue: could not inspect a waiting document', { itemId: item.id, detail });
      reportedUnreadable.add(item.id);
    }
    else if (outcome === 'completed' && item.section != null) {
      // A step job never closes its plan, so the closed name means an earlier step's worker renamed it: say so, never retire it quietly.
      const problem = await stepPlanProblem(item.sourceRef);
      host.transition(item, 'parked', { question: null, parkReason: 'missing-document', detail: problem ?? detail });
    }
    else if (outcome === 'completed') host.transition(item, 'skipped', { question: null, detail: detail.slice(0, 8000) });
    else if (outcome !== 'present') host.transition(item, 'parked', { question: null, parkReason: outcome === 'missing' ? 'missing-document' : 'worker-error', detail: detail.slice(0, 8000) });
    else if (item.state === 'needs-answer' && item.question) {
      const automatic = automaticDecisionPatch(item.question);
      if (automatic) host.transition(item, 'queued', automatic);
    }
  }
}
