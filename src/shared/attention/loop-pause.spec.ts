import { describe, expect, it } from 'vitest';
import { loopPauseForYou, loopPauseReason } from './loop-pause';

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
