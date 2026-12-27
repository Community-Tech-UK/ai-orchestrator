import { describe, expect, it } from 'vitest';
import { isAuditOnlyUnchecked, isFinishedAwaitingSignOff, loopPauseForYou, loopPauseReason, type LoopSignOffState } from './loop-pause';

describe('loopPauseReason (LF-8)', () => {
  it('prioritises BLOCKED, then unverifiable, then no-progress', () => {
    expect(loopPauseReason({ bannerKind: 'no-progress', bannerSignalId: 'BLOCKED' })).toBe('blocked');
    expect(loopPauseReason({ lastCompletionOutcome: 'unverifiable' })).toBe('awaiting-review');
    expect(loopPauseReason({ bannerKind: 'no-progress', bannerSignalId: 'A' })).toBe('no-progress');
    expect(loopPauseReason({ manualReviewOnly: true })).toBe('paused');
    expect(loopPauseReason({})).toBe('paused');
  });
});

describe('loopPauseReason for the finish sign-off pause (LT-1312)', () => {
  // The finish sign-off pause arrives with a BLOCKED signal AND an unverifiable outcome.
  const signOff = { bannerKind: 'no-progress' as const, bannerSignalId: 'BLOCKED', lastCompletionOutcome: 'unverifiable', finishSignOff: true };

  it('reads as awaiting sign-off, not blocked', () => {
    expect(loopPauseReason(signOff)).toBe('awaiting-review');
  });

  it('still reads as blocked for a blocked pause that is not a finish sign-off', () => {
    expect(loopPauseReason({ ...signOff, finishSignOff: false })).toBe('blocked');
    expect(loopPauseReason({ bannerKind: 'no-progress', bannerSignalId: 'BLOCKED' })).toBe('blocked');
  });

  it('does not treat a sign-off flag as a sign-off without the unverifiable outcome', () => {
    expect(loopPauseReason({ ...signOff, lastCompletionOutcome: undefined })).toBe('blocked');
  });
});

describe('loopPauseForYou', () => {
  const paused = { status: 'paused' };

  it.each([
    ['STEP_FAILED', 'step-failed'],
    ['BLOCKED', 'blocked'],
    ['A', 'stuck'],
    ['UNKNOWN', 'stuck'],
  ])('reads a pause raised with %s as %s', (signalId, expected) => {
    expect(loopPauseForYou(paused, signalId)).toBe(expected);
  });

  it('tells the finish sign-off from a failed preflight, which shares its outcome and signal', () => {
    const unverifiable = { ...paused, lastCompletionOutcome: 'unverifiable' };
    expect(loopPauseForYou({ ...unverifiable, endEvidence: { finishChecks: [] } }, 'BLOCKED')).toBe('sign-off');
    expect(loopPauseForYou(unverifiable, 'BLOCKED')).toBe('blocked');
    expect(loopPauseForYou(unverifiable, undefined)).toBe('sign-off');
  });

  it('needs nothing from the user for a pause without a signal or a loop that is not paused', () => {
    expect(loopPauseForYou(paused, undefined)).toBeUndefined();
    expect(loopPauseForYou({ status: 'running', lastCompletionOutcome: 'unverifiable' }, 'BLOCKED')).toBeUndefined();
  });
});

describe('isFinishedAwaitingSignOff', () => {
  const unchecked = { severity: 'review', code: 'repo-state-unavailable' };
  const audit = (findings: { severity: string; code: string }[], verifyCommandRan = false) => ({ findings, coverage: { verifyCommandRan } });
  /** What a real question asked with /goal saved when it paused for sign-off. */
  const finished = (over: Partial<LoopSignOffState> = {}): LoopSignOffState => ({
    status: 'paused', manualReviewOnly: true, lastCompletionOutcome: 'unverifiable', completedFileRenameObserved: false,
    config: { completion: { requireCompletedFileRename: false } },
    lastIteration: { verifyStatus: 'not-run', progressVerdict: 'OK', endedAt: 1 },
    latestFinalAudit: audit([unchecked]),
    ...over,
  });

  it('is true when the work is done and nothing could check it', () => {
    expect(isFinishedAwaitingSignOff(finished(), null)).toBe(true);
    expect(isFinishedAwaitingSignOff(finished({ latestFinalAudit: undefined }), undefined)).toBe(true);
    expect(isFinishedAwaitingSignOff(finished({ latestFinalAudit: audit([]) }), undefined)).toBe(true);
    expect(isFinishedAwaitingSignOff(finished({ latestFinalAudit: audit([unchecked, unchecked]) }), undefined)).toBe(true);
  });

  it.each<[string, Partial<LoopSignOffState>, string | null]>([
    ['a running loop', { status: 'running' }, null],
    ['a loop that has ended', { status: 'completed-needs-review' }, null],
    ['a pause by hand', { lastCompletionOutcome: undefined }, null],
    ['a failed step', {}, 'STEP_FAILED'],
    ['a block', {}, 'BLOCKED'],
    ['a stall', { lastCompletionOutcome: undefined }, 'A'],
    ['a round that made no progress', { lastIteration: { verifyStatus: 'not-run', progressVerdict: 'CRITICAL' } }, null],
    ['a failed check', { lastIteration: { verifyStatus: 'failed', progressVerdict: 'OK' } }, null],
    ['a configured check', { manualReviewOnly: false }, null],
    ['a reviewer that gave no verdict', { config: { completion: { crossModelReview: { enabled: true } } } }, null],
    ['a finish check to decide', { endEvidence: { finishChecks: [] } }, 'BLOCKED'],
    ['a required file rename not done', { config: { completion: { requireCompletedFileRename: true } } }, null],
    ['no finished round', { lastIteration: undefined }, null],
    ['an audit that found open items', { latestFinalAudit: audit([unchecked, { severity: 'blocking', code: 'ledger-open' }]) }, null],
    ['an audit with unproven items', { latestFinalAudit: audit([{ severity: 'review', code: 'plan-criteria-unproven' }]) }, null],
  ])('is false for %s', (_name, over, signalId) => {
    expect(isFinishedAwaitingSignOff(finished(over), signalId)).toBe(false);
  });

  it('reads an audit as only unchecked when no check ran and nothing else was found', () => {
    expect(isAuditOnlyUnchecked(audit([unchecked]))).toBe(true);
    expect(isAuditOnlyUnchecked(audit([]))).toBe(false);
    expect(isAuditOnlyUnchecked(audit([unchecked], true))).toBe(false);
    expect(isAuditOnlyUnchecked(audit([{ ...unchecked, severity: 'blocking' }]))).toBe(false);
  });
});
