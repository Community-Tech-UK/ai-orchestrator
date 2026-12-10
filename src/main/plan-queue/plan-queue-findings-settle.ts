/**
 * What `finishVerification` does with a recorded review that is not a plain PASS or a plain code FAIL: setup-only findings
 * on a plan job (it lands, the unmet checks go to the live-check file), checks that were left out (run first), a live-check
 * job that only James can finish (it ends with a result), and a FAIL no worker can fix (set aside).
 */
import type { PlanQueueParkReason, PlanQueueVerdict } from '@contracts/schemas/plan-queue';
import { parkingForFailure } from './plan-queue-deferred-checks';
import type { PlanQueueFlowHost } from './plan-queue-host';
import { addNeedsYouLines, appendLiveChecks } from './plan-queue-livetest-notes';
import type { PlanQueueItem } from './plan-queue.types';
import { landOnNeedsYou, landOnSetupFindings, owesFullChecks, setupChecks, type SetupLandingInput } from './plan-queue-setup-landing';
import { FULL_CHECKS_OWED, type RecordedVerdict } from './plan-queue-verification';

export const LANDED_ON_SETUP_FINDINGS = 'landed-on-setup-findings';
export const FULL_CHECKS_NOTE = "Running the folder's checks before this lands.";

const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export interface SettleInput {
  host: PlanQueueFlowHost;
  item: PlanQueueItem;
  /** The round this review closes. */
  round: number;
  recorded: RecordedVerdict;
  park: (item: PlanQueueItem, reason: PlanQueueParkReason, detail: string) => Promise<void>;
}

/** The verdict `finishVerification` carries on with, or `'stop'` when the job was moved or set aside here. */
export async function settleFindings({ host, item, round, recorded, park }: SettleInput): Promise<PlanQueueVerdict | 'stop'> {
  const { verdict } = recorded;
  const run = host.getRun(item.runId);
  const input: SetupLandingInput = { host, run, item, verdict, machineProblem: recorded.machineProblem, checksLeftOut: recorded.checksLeftOut };
  const parked = parkingForFailure(verdict);
  const setAside = async (problem: string): Promise<'stop'> => {
    await park({ ...item, round, verdict }, parked?.reason ?? 'needs-setup', `${parked?.detail ?? ''}\n${problem}`.trim());
    return 'stop';
  };

  const landable = landOnSetupFindings(input);
  if (landable) {
    // Work never lands with its unmet checks unwritten.
    try { await appendLiveChecks(item.sourceRef, setupChecks(verdict.findings, item.workerReport)); }
    catch (error) { return setAside(`The live checks could not be written to the live-check file (${errorMessage(error)}).`); }
    const review = host.history.listVerdicts(item.id).at(-1);
    host.history.recordEvent({ itemId: item.id, runId: item.runId, fromState: item.state, toState: item.state, reason: LANDED_ON_SETUP_FINDINGS,
      detailHead: JSON.stringify({ verdictId: review?.id, checks: landable.deferredChecks?.length ?? 0 }), round, tokens: 0 });
    return landable;
  }
  if (owesFullChecks(input)) {
    // Round 0: the FAIL just stored has the same commit and document, which would otherwise read as no progress.
    host.history.recordEvent({ itemId: item.id, runId: item.runId, fromState: item.state, toState: item.state, reason: FULL_CHECKS_OWED, detailHead: null, round: item.round, tokens: 0 });
    host.transition(item, 'awaiting-slot', { round: 0, detail: FULL_CHECKS_NOTE });
    host.requestPump();
    return 'stop';
  }
  const ended = landOnNeedsYou(input);
  if (ended) {
    try {
      await addNeedsYouLines(item.sourceRef, verdict.findings.map(finding => ({ summary: finding.summary, missing: finding.missing ?? finding.summary })), new Date().toISOString().slice(0, 10));
    } catch (error) { return setAside(`The checks that need you could not be written to the live-check file (${errorMessage(error)}).`); }
    return ended;
  }
  if (parked) { await park({ ...item, round, verdict }, parked.reason, parked.detail); return 'stop'; }
  return verdict;
}
