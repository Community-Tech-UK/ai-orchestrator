import { describe, expect, it } from 'vitest';
import { isFailedStepPause, loopTimelineForRun, timelineRecoveryTarget } from './loop-control-timeline';

function run(lastIteration?: { costKnown?: boolean } | null) {
  return {
    status: 'running',
    endedAt: null,
    totalIterations: 3,
    totalCostCents: 250,
    lastIteration,
  };
}

describe('loopTimelineForRun spend provenance', () => {
  it('labels spend provider-reported when the last iteration had an authoritative cost', () => {
    expect(loopTimelineForRun(run({ costKnown: true }))?.spend.sourceLabel)
      .toBe('provider-reported');
  });

  it.each([
    ['an estimated cost', { costKnown: false }],
    ['no recorded provenance', {}],
    ['no last iteration', null],
  ])('labels spend estimated with %s', (_label, lastIteration) => {
    expect(loopTimelineForRun(run(lastIteration))?.spend.sourceLabel).toBe('estimated');
  });

  it('returns null without a run', () => {
    expect(loopTimelineForRun(null)).toBeNull();
  });
});

describe('timelineRecoveryTarget', () => {
  it('maps resume and retry recovery to their live actions', () => {
    expect(timelineRecoveryTarget('resume')).toBe('resume');
    expect(timelineRecoveryTarget('answer')).toBe('answer');
    expect(timelineRecoveryTarget('raise-cap')).toBe('reattempt');
  });

  it('routes review and provider-switch while leaving absent actions unrouted', () => {
    expect(timelineRecoveryTarget('review-now')).toBe('inspect');
    expect(timelineRecoveryTarget('wait-or-switch-provider')).toBe('reattempt');
    expect(timelineRecoveryTarget('none')).toBeNull();
  });
});

describe('loopTimelineForRun for a provider-limit park', () => {
  it('says the loop resumes on its own and offers no button, since no setting gates a loop resume', () => {
    const timeline = loopTimelineForRun({
      status: 'provider-limit',
      endedAt: null,
      totalIterations: 1,
      totalCostCents: 0,
    });
    expect(timeline?.nextAutomaticAction).toContain('resumes on its own');
    expect(timeline?.recovery.id).toBe('wait-or-switch-provider');
    expect(timelineRecoveryTarget(timeline!.recovery.id)).toBe('reattempt');
  });
});

describe('loopTimelineForRun for a failed-step pause (LT-1381)', () => {
  const paused = (over: Record<string, unknown> = {}) => ({
    status: 'paused', endedAt: null, totalIterations: 0, totalCostCents: 0, pausedForInput: true,
    config: { completion: {}, caps: {}, onFailedStep: 'pause' as const },
    endEvidence: { attemptOutcome: 'failed', workspaceEffect: 'none-observed' },
    ...over,
  });

  it('shows the step failure, not a question, for a loop James started', () => {
    expect(isFailedStepPause(paused())).toBe(true);
    expect(loopTimelineForRun(paused())?.steps.find((s) => s.id === 'work')?.detail)
      .toBe('A step stopped without finishing. Nothing was merged.');
  });

  it('keeps the question wording for other paused-for-input runs', () => {
    expect(isFailedStepPause(paused({ endEvidence: null }))).toBe(false);
    expect(isFailedStepPause(paused({ config: { completion: {}, caps: {} } }))).toBe(false);
    expect(loopTimelineForRun(paused({ endEvidence: null }))?.steps.find((s) => s.id === 'decision')?.detail)
      .toContain('asked you a question');
  });
});
