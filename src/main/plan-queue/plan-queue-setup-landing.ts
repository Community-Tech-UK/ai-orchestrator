/**
 * Decision 1 (a), 6 December 2026: work whose own checks passed lands when the reviewer's FAIL is only about setup, and the
 * checks it could not run are written down as live checks. Two decisions live here, away from the flow that applies them:
 *
 * - `landOnSetupFindings`: a plan job whose findings are all `environment`;
 * - `landOnNeedsYou`: a live-check job whose findings all need James. It ends with a result and its file stays open.
 *
 * Both return the PASS to use in place of the reviewer's FAIL, or null, and then today's set-aside stands.
 */
import type { PlanQueueVerdict } from '@contracts/schemas/plan-queue';
import { findingKind, normalise } from './plan-queue-deferred-checks';
import type { LiveCheck } from './plan-queue-livetest-notes';
import type { PlanQueueFlowHost } from './plan-queue-host';
import type { PlanQueueItem, PlanQueueRun } from './plan-queue.types';
import { isSpareTimeRun } from '../../shared/utils/spare-time-run';

/** The limit of a deferred check's title (`PlanQueueDeferredCheckRefSchema`). */
const TITLE_LIMIT = 500;

export interface SetupLandingInput {
  host: Pick<PlanQueueFlowHost, 'assertCanPass' | 'store'>;
  run: PlanQueueRun;
  item: PlanQueueItem;
  /** The reviewer's verdict as `PlanQueueVerification.record` stored it. */
  verdict: PlanQueueVerdict;
  /** What `record` found wrong with the checks or the document, or null. */
  machineProblem: string | null;
  /** The job's checks were left out on purpose (Steps 7 and 8). */
  checksLeftOut: boolean;
}

/** Whether a reviewer's PASS would be accepted now. Whatever lands a job without one must meet the same test. */
export function mayPass(host: Pick<PlanQueueFlowHost, 'assertCanPass'>, item: PlanQueueItem): boolean {
  try { host.assertCanPass(item); return true; } catch { return false; }
}

type Finding = PlanQueueVerdict['findings'][number];

function onlyOfKind(verdict: PlanQueueVerdict, kind: 'environment' | 'needs-human'): boolean {
  return verdict.verdict === 'FAIL' && verdict.findings.length > 0 && verdict.findings.every(finding => findingKind(finding) === kind);
}

/** Rules 1, 2, 4, 5 and 6: everything but the state of the job's own checks. */
function setupFindingsOnly({ host, run, item, verdict }: SetupLandingInput): boolean {
  if (run.kind !== 'plans' || isSpareTimeRun(run) || !onlyOfKind(verdict, 'environment')) return false;
  // A repair plan's own job keeps its live test and is set aside.
  if (run.config.capabilityRepairId || host.store.capabilities.forRepairItem(item.id)) return false;
  if (!run.config.verifierGates.length) return false;
  return mayPass(host, item);
}

/** A job that would land on setup findings if its checks had run: the full set is run first (list line 114). */
export function owesFullChecks(input: SetupLandingInput): boolean {
  return input.checksLeftOut && setupFindingsOnly(input);
}

const titleOf = (finding: Finding): string => (finding.missing ?? finding.summary).trim().slice(0, TITLE_LIMIT).trim();

/**
 * The checks a setup-only FAIL leaves open, one per distinct title. A check the worker's report lists under that title is
 * written with the report's steps and expected result; otherwise they come from the finding.
 */
export function setupChecks(findings: readonly Finding[], report: PlanQueueItem['workerReport']): LiveCheck[] {
  const reported = new Map((report?.deferredChecks ?? []).map(check => [normalise(check.title), check]));
  const checks = new Map<string, LiveCheck>();
  for (const finding of findings) {
    const title = titleOf(finding);
    const key = normalise(title);
    if (checks.has(key)) continue;
    const listed = reported.get(key);
    checks.set(key, {
      title,
      whyDeferred: finding.summary,
      steps: listed?.steps ?? `${finding.evidence?.trim() || finding.summary}${finding.file ? `\nFile: ${finding.file}` : ''}`,
      expectedResult: listed?.expectedResult
        ?? (finding.missing ? `Passes once this is in place: ${finding.missing}.` : 'Passes once the setup this finding names is in place.'),
    });
  }
  return [...checks.values()];
}

/** The PASS that stands in for a plan job's setup-only FAIL, or null. `documentComplete` is true only for a whole-plan job. */
export function landOnSetupFindings(input: SetupLandingInput): PlanQueueVerdict | null {
  if (input.machineProblem !== null || input.checksLeftOut || !setupFindingsOnly(input)) return null;
  const checks = setupChecks(input.verdict.findings, input.item.workerReport);
  return {
    ...input.verdict,
    verdict: 'PASS',
    deferredChecks: checks.map(({ title, whyDeferred }) => ({ title, whyDeferred })),
    // A total below the number of deferred checks is refused, so the stored verdict stays consistent.
    criteriaTotal: Math.max(input.verdict.criteriaTotal ?? 0, checks.length),
    documentComplete: input.item.section == null,
  };
}

/**
 * A live-check job whose findings all need James ends with a result: what it gathered is recorded, the file stays open,
 * and `documentComplete` is false whatever the reviewer's FAIL said, so the file is never renamed `_completed` while checks wait.
 */
export function landOnNeedsYou(input: SetupLandingInput): PlanQueueVerdict | null {
  if (input.run.kind !== 'livetests' || input.machineProblem !== null || !onlyOfKind(input.verdict, 'needs-human') || !mayPass(input.host, input.item)) return null;
  const { deferredChecks: _deferred, criteriaTotal: _total, ...rest } = input.verdict;
  return { ...rest, verdict: 'PASS', documentComplete: false };
}

/** The note a landed job starts with when its checks are not all done: live checks left open, or checks that need James. */
export function endNoteFor(run: Pick<PlanQueueRun, 'kind'>, verdict: PlanQueueVerdict | null | undefined): string | null {
  const open = verdict?.deferredChecks?.length ?? 0;
  if (open) return `Landed, ${open} live check${open === 1 ? '' : 's'} open.`;
  if (run.kind === 'livetests' && verdict?.verdict === 'PASS' && !verdict.documentComplete && verdict.findings.length
    && verdict.findings.every(finding => findingKind(finding) === 'needs-human')) {
    return `${verdict.findings.length} check${verdict.findings.length === 1 ? '' : 's'} need${verdict.findings.length === 1 ? 's' : ''} you.`;
  }
  return null;
}
