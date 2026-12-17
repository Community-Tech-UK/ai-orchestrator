import type { LoopStatePayload } from '@contracts/schemas/loop';
import type { FreshEyesFindingSummary, LoopActivityPayload, LoopIpcService } from '../services/ipc/loop-ipc.service';
import { coverageSuffix } from './loop-store-task18-activity';

type PassedEvent = Parameters<Parameters<LoopIpcService['onFreshEyesReviewPassed']>[0]>[0];
type BlockedEvent = Parameters<Parameters<LoopIpcService['onFreshEyesReviewBlocked']>[0]>[0];

export function freshEyesPassedActivity(event: PassedEvent, state: LoopStatePayload | undefined): LoopActivityPayload {
  const { loopRunId, signal, reviewersUsed, nonBlockingFindings, summary, demotedFindings, advisoryFindings, coverage, instantAllow } = event;
  const demotedCount = demotedFindings?.length ?? 0;
  // WS-A3: a demoted finding means a severity-blocking issue was raised
  // but its evidence could not be verified — still worth a visible note
  // even though nothing blocked.
  const demotedSuffix = demotedCount > 0
    ? ` (${demotedCount} finding${demotedCount === 1 ? '' : 's'} demoted to advisory - evidence not verified)`
    : '';
  return {
    loopRunId,
    seq: state?.totalIterations ?? 0,
    stage: state?.currentStage ?? '',
    kind: 'status',
    // An instant ALLOW means NO reviewer ran — the previous clean verdict
    // was reused because git reports the workspace unchanged. Decision
    // 15(b) made that the default, so rendering it identically to a real
    // review would routinely tell the operator a review happened when it
    // did not.
    message: instantAllow
      ? `Fresh-eyes review skipped for ${signal} - reused the previous clean verdict, no git-reported change`
      : `Fresh-eyes review passed for ${signal}${demotedSuffix}${coverageSuffix(coverage)}`,
    timestamp: Date.now(),
    detail: { signal, reviewersUsed, nonBlockingFindings, summary, demotedFindings, advisoryFindings, coverage, instantAllow },
  };
}

export function freshEyesBlockedActivity(event: BlockedEvent, state: LoopStatePayload | undefined): LoopActivityPayload {
  const { loopRunId, signal, reviewersUsed, blockingFindings, summary, demotedFindings, coverage } = event;
  // WS-A3: surface anchor status on each blocking finding (verified /
  // re-anchored — deterministic-gate findings carry neither) plus the
  // demoted count, so the activity feed shows why a finding blocked
  // rather than just that something did.
  const anchorBadge = (f: FreshEyesFindingSummary): string => f.anchorStatus ? ` [${f.anchorStatus}]` : '';
  const findingLines = blockingFindings
    .map((f) => `${f.severity ? `[${f.severity}] ` : ''}${f.title}${anchorBadge(f)}`)
    .join('; ');
  const demotedCount = demotedFindings?.length ?? 0;
  const demotedSuffix = demotedCount > 0
    ? ` (${demotedCount} other finding${demotedCount === 1 ? '' : 's'} demoted to advisory)`
    : '';
  return {
    loopRunId,
    seq: state?.totalIterations ?? 0,
    stage: state?.currentStage ?? '',
    kind: 'input_required',
    message: `Fresh-eyes review blocked ${signal}: ${findingLines}${demotedSuffix}${coverageSuffix(coverage)}`,
    timestamp: Date.now(),
    detail: { signal, reviewersUsed, blockingFindings, summary, demotedFindings, coverage },
  };
}
