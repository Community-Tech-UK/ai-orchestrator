/**
 * B5 — the seeded states the catalogue entry asks for (normal, paused, capped,
 * review-blocked, provider-limit), driven through the real reducer.
 *
 * The assertion that carries the feature is "what happens next WITHOUT me":
 * each blocked state must give a different, true answer. A timeline that says
 * "nothing happens" for a provider-limit park — which resumes on its own — is
 * worse than no timeline.
 */
import { describe, expect, it } from 'vitest';

import { buildLoopCausalTimeline, type LoopTimelineInput } from './loop-causal-timeline';

function state(over: Partial<LoopTimelineInput> = {}): LoopTimelineInput {
  return { status: 'running', iteration: 3, maxIterations: 50, ...over };
}

const stepIds = ['work', 'verify', 'review', 'decision'];

describe('the shape is always the same four steps', () => {
  it('renders four steps in a fixed order for a running loop', () => {
    expect(buildLoopCausalTimeline(state()).steps.map((s) => s.id)).toEqual(stepIds);
  });

  it('keeps the same four steps when blocked', () => {
    expect(buildLoopCausalTimeline(state({ status: 'cap-reached' })).steps.map((s) => s.id))
      .toEqual(stepIds);
  });

  it('marks a step skipped rather than removing it', () => {
    const timeline = buildLoopCausalTimeline(state({ hasVerifyCommand: false }));
    expect(timeline.steps.find((s) => s.id === 'verify')?.state).toBe('skipped');
    expect(timeline.steps).toHaveLength(4);
  });

  it('marks independent review skipped when the run has none', () => {
    expect(buildLoopCausalTimeline(state({ hasIndependentReview: false }))
      .steps.find((s) => s.id === 'review')?.state).toBe('skipped');
  });
});

describe('normal — running', () => {
  const timeline = buildLoopCausalTimeline(state());

  it('is not blocked', () => {
    expect(timeline.blockingStepId).toBeNull();
    expect(timeline.steps.filter((s) => s.state === 'blocked')).toEqual([]);
  });

  it('names the next iteration it will reach on its own', () => {
    expect(timeline.nextAutomaticAction).toBe('It continues to iteration 4 of 50.');
  });

  it('offers no recovery action, because nothing needs recovering', () => {
    expect(timeline.recovery.id).toBe('none');
  });

  it('does not invent an iteration number when there is no cap', () => {
    expect(buildLoopCausalTimeline(state({ maxIterations: null })).nextAutomaticAction)
      .toBe('It continues to the next iteration.');
  });
});

describe('paused', () => {
  it('blocks on work and says it will not move on its own', () => {
    const timeline = buildLoopCausalTimeline(state({ status: 'paused' }));
    expect(timeline.blockingStepId).toBe('work');
    expect(timeline.nextAutomaticAction).toContain('stays paused until you resume');
    expect(timeline.recovery.id).toBe('resume');
  });

  it('distinguishes "paused waiting for your answer" from a plain pause', () => {
    const timeline = buildLoopCausalTimeline(state({ status: 'paused', pausedForInput: true }));
    expect(timeline.blockingStepId).toBe('decision');
    expect(timeline.steps.find((s) => s.id === 'decision')?.detail)
      .toContain('asked you a question');
    expect(timeline.recovery.label).toBe('Answer and resume');
    expect(timeline.recovery.id).toBe('answer');
  });

  it('a failed-step pause says the step stopped, not that the run asked a question (LT-1381)', () => {
    const timeline = buildLoopCausalTimeline(state({ status: 'paused', pausedForInput: true, stepFailed: true }));
    expect(timeline.blockingStepId).toBe('work');
    const detail = timeline.steps.find((s) => s.id === 'work')?.detail;
    expect(detail).toBe('A step stopped without finishing. Nothing was merged.');
    expect(timeline.steps.map((s) => s.detail).join(' ')).not.toContain('asked you a question');
    expect(timeline.nextAutomaticAction).toBe('Nothing. It stays paused until you resume or stop it.');
    expect(timeline.recovery).toMatchObject({ id: 'resume', label: 'Resume' });
  });
});

describe('capped', () => {
  it('blocks on the terminal decision and offers a bigger cap', () => {
    const timeline = buildLoopCausalTimeline(state({ status: 'cap-reached' }));
    expect(timeline.blockingStepId).toBe('decision');
    expect(timeline.steps.find((s) => s.id === 'decision')?.detail).toContain('configured limit');
    expect(timeline.recovery.id).toBe('raise-cap');
    expect(timeline.nextAutomaticAction).toContain('has stopped');
  });

  it('says spending limit, not rounds, when the cost ceiling stopped the run', () => {
    expect(buildLoopCausalTimeline(state({ status: 'cost-exceeded' }))
      .steps.find((s) => s.id === 'decision')?.detail).toContain('spending limit');
  });

  it.each([
    ['cap=iterations after 3 iteration(s)', 'Stopped at the 3-round limit before finishing.'],
    ['cap=cost after 1 iteration(s)', 'Stopped at the spending limit before finishing.'],
    ['cap=tokens after 2 iteration(s)', 'Stopped at the token limit before finishing.'],
    ['cap=wall-time after 2 iteration(s)', 'Stopped at the time limit before finishing.'],
  ])('names the limit that ended the run, as the chat message does (%s)', (endReason, sentence) => {
    const timeline = buildLoopCausalTimeline(state({ status: 'cap-reached', endReason }));
    expect(timeline.steps.find((s) => s.id === 'decision')?.detail).toBe(sentence);
  });
});

describe('review-blocked', () => {
  it('explains a failed attempt, offers a file check, and claims no verify or review pass', () => {
    const timeline = buildLoopCausalTimeline(state({ status: 'attempt-failed' }));
    expect(timeline.blockingStepId).toBe('work');
    expect(timeline.steps.find((step) => step.id === 'work')?.detail)
      .toBe("A step failed and Harness can't tell what it changed. Nothing was merged.");
    expect(timeline.steps.find((step) => step.id === 'verify')?.state).toBe('pending');
    expect(timeline.steps.find((step) => step.id === 'review')?.state).toBe('pending');
    expect(timeline.nextAutomaticAction).toBe('Nothing. It has stopped.');
    expect(timeline.recovery.label).toBe('Check the files');
  });
  it('blocks on review when builder and reviewer disagree', () => {
    const timeline = buildLoopCausalTimeline(state({ status: 'needs-human-arbitration' }));
    expect(timeline.blockingStepId).toBe('review');
    expect(timeline.recovery.id).toBe('review-now');
  });

  /** An ended run must leave its actual outcome to the notes. */
  it('labels completed-needs-review as ended without promising completed work', () => {
    const timeline = buildLoopCausalTimeline(state({ status: 'completed-needs-review' }));
    expect(timeline.blockingStepId).toBe('review');
    expect(timeline.nextAutomaticAction).toBe('Nothing. It has ended.');
    expect(timeline.steps.find((s) => s.state === 'blocked')?.detail).not.toContain('done and accepted');
  });

  it('names a degraded replay-unsafe pause instead of calling the work done', () => {
    const timeline = buildLoopCausalTimeline(state({
      status: 'completed-needs-review',
      endReason: 'Iteration 3 paused for review instead of an automatic replay: Automatic replay is unsafe',
    }));
    expect(timeline.steps.find((s) => s.state === 'blocked')?.detail)
      .toContain('replay unsafe');
    expect(timeline.nextAutomaticAction).toContain('Replay is unsafe');
    expect(timeline.nextAutomaticAction).not.toContain('this is a request, not a failure');
  });
});

describe('provider-limit', () => {
  /**
   * The case a naive "blocked means stuck" reading gets wrong: a parked
   * provider-limit run resumes by itself.
   */
  it('says it will resume on its own while parked', () => {
    const timeline = buildLoopCausalTimeline(state({ status: 'provider-limit', endedAt: null }));
    expect(timeline.blockingStepId).toBe('work');
    expect(timeline.nextAutomaticAction).toContain('resumes on its own');
    expect(timeline.recovery.id).toBe('wait-or-switch-provider');
  });

  it('treats a provider-limit run with an end time as finished', () => {
    const timeline = buildLoopCausalTimeline(state({ status: 'provider-limit', endedAt: 123 }));
    expect(timeline.blockingStepId).toBeNull();
    expect(timeline.nextAutomaticAction).toContain('has finished');
  });

  /**
   * A parked loop always schedules its own resume
   * (`LoopProviderLimitHandler.scheduleResume`); `instanceProviderLimitResumeEnabled`
   * governs regular sessions only. So the parked step must never claim the run
   * waits for the operator.
   */
  it('says a provider-limit park resumes on its own', () => {
    const timeline = buildLoopCausalTimeline(state({ status: 'provider-limit', endedAt: null }));
    expect(timeline.nextAutomaticAction).toContain('resumes on its own');
    expect(timeline.recovery.id).toBe('wait-or-switch-provider');
  });
});

describe('a run that ended before its first round finished (LT-1311)', () => {
  const endedAtLimit = () => buildLoopCausalTimeline(
    state({ status: 'provider-limit', endedAt: 123, iteration: 0 }),
  );

  it('does not show Work as done when no round finished', () => {
    expect(endedAtLimit().steps.find((s) => s.id === 'work')?.state).toBe('unfinished');
  });

  it.each(['cancelled', 'error', 'failed'])('does not say Work was never reached for a %s run, because the first round may have started', (status) => {
    const work = buildLoopCausalTimeline(state({ status, endedAt: 123, iteration: 0 })).steps.find((s) => s.id === 'work');
    expect(work?.state).toBe('unfinished');
    expect(work?.state).not.toBe('pending');
  });

  it('keeps Work done for an ended run that did finish rounds', () => {
    const timeline = buildLoopCausalTimeline(state({ status: 'provider-limit', endedAt: 123, iteration: 2 }));
    expect(timeline.steps.find((s) => s.id === 'work')?.state).toBe('done');
  });

  it('does not repeat the raw status word in the announcement', () => {
    expect(endedAtLimit().announcement).not.toMatch(/provider-limit/);
  });

  it('does not repeat any raw status word for other states either', () => {
    expect(buildLoopCausalTimeline(state()).announcement).not.toMatch(/^running\b/);
  });
});

describe('spend meter', () => {
  it('labels an estimate as an estimate', () => {
    expect(buildLoopCausalTimeline(state({ spentCents: 250 })).spend.sourceLabel)
      .toBe('estimated');
  });

  it('labels a provider-reported figure as measured', () => {
    expect(buildLoopCausalTimeline(state({ spentCents: 250, spendIsProviderReported: true }))
      .spend.sourceLabel).toBe('provider-reported');
  });

  it('reports the fraction of the cap', () => {
    expect(buildLoopCausalTimeline(state({ spentCents: 500, maxCostCents: 2000 }))
      .spend.fractionOfCap).toBe(0.25);
  });

  it('has no fraction when there is no cap to be a fraction of', () => {
    expect(buildLoopCausalTimeline(state({ spentCents: 500, maxCostCents: null }))
      .spend.fractionOfCap).toBeNull();
  });

  it('clamps an overspend to the full bar rather than reporting over 100%', () => {
    expect(buildLoopCausalTimeline(state({ spentCents: 5000, maxCostCents: 2000 }))
      .spend.fractionOfCap).toBe(1);
  });
});

describe('announcement', () => {
  it('is one sentence naming the blocking step and what happens next', () => {
    const announcement = buildLoopCausalTimeline(state({ status: 'cap-reached' })).announcement;
    expect(announcement).toContain('Blocked at Terminal decision');
    expect(announcement).toContain('has stopped');
  });

  it('does not claim a block when the run is progressing', () => {
    expect(buildLoopCausalTimeline(state()).announcement).not.toContain('Blocked');
  });

  it('is stable for the same state, so a host can announce it once per change', () => {
    expect(buildLoopCausalTimeline(state({ status: 'paused' })).announcement)
      .toBe(buildLoopCausalTimeline(state({ status: 'paused' })).announcement);
  });
});

it('does not mark verification done on cancellation', () => {
  expect(buildLoopCausalTimeline(state({ status: 'cancelled' })).steps.find(step => step.id === 'verify')?.state).toBe('pending');
});

describe('finished, waiting for sign-off', () => {
  const timeline = buildLoopCausalTimeline(state({ status: 'paused', signOff: 'waiting', iteration: 1 }));
  const step = (id: string) => timeline.steps.find((s) => s.id === id);

  it('shows the work done and the sign-off waiting, with nothing blocked', () => {
    expect(step('work')?.state).toBe('done');
    expect(step('decision')).toMatchObject({ label: 'Your sign-off', state: 'waiting' });
    expect(timeline.blockingStepId).toBeNull();
    expect(timeline.steps.map((s) => s.id)).toEqual(stepIds);
  });

  it('says what it waits for and does not suggest Resume', () => {
    expect(timeline.nextAutomaticAction).toBe('Nothing. It waits until you accept it, ask for more work or stop it.');
    expect(timeline.announcement).toMatch(/^Finished\./);
    expect(timeline.recovery.id).toBe('none');
  });

  it('stays unblocked once accepted, without claiming a check ran', () => {
    const accepted = buildLoopCausalTimeline(state({ status: 'completed-needs-review', signOff: 'accepted', iteration: 1 }));
    expect(accepted.steps.filter((s) => s.state === 'blocked')).toEqual([]);
    expect(accepted.steps.find((s) => s.id === 'decision')?.state).toBe('done');
    expect(accepted.steps.find((s) => s.id === 'verify')?.state).not.toBe('done');
  });
});
