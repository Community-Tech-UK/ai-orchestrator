import { describe, expect, it } from 'vitest';
import type { Automation, AutomationRun } from '../../../../shared/types/automation.types';
import { failureGraceLine, monitorSuggestion, monitorSuggestionText, nextCheckExplanation, runStartLabel } from './automation-run-presentation';

const DAY = 24 * 60 * 60 * 1000;
const job = (overrides: Partial<Automation>): Automation => ({ enabled: true, ...overrides }) as Automation;

describe('failureGraceLine', () => {
  it('says the job is still being tried, at most once a day, until 14 days after grace started', () => {
    const startedAt = Date.parse('2026-12-01T09:00:00Z');
    expect(failureGraceLine(job({ failureGraceStartedAt: startedAt })))
      .toBe(`Failing: trying at most once a day until ${new Date(startedAt + 14 * DAY).toLocaleString()}`);
  });

  it('shows nothing for a job that is not in grace, or that has been switched off', () => {
    expect(failureGraceLine(job({ failureGraceStartedAt: null }))).toBeNull();
    expect(failureGraceLine(job({}))).toBeNull();
    expect(failureGraceLine(job({ failureGraceStartedAt: 5, enabled: false }))).toBeNull();
  });
});

describe('a job an email starts', () => {
  const job = { enabled: true, nextFireAt: null, trigger: { kind: 'mail', watchId: 'w' }, failureGraceStartedAt: Date.UTC(2026, 11, 1) } as unknown as Automation;

  it('never claims a next check or a daily try', () => {
    expect(nextCheckExplanation(job)).toBeNull();
    expect(failureGraceLine(job)).toContain('Failing: it will be switched off if it still fails after ');
  });

  it('says a run was started by email', () => {
    expect(runStartLabel({ trigger: 'orchestrationEvent', triggerSource: { type: 'orchestrationEvent', eventType: 'mail.match' } } as AutomationRun)).toBe('email');
    expect(runStartLabel({ trigger: 'scheduled' } as AutomationRun)).toBe('scheduled');
  });
});

describe('the suggestion to use a cheaper model', () => {
  const quietJob = (state: Partial<NonNullable<Automation['monitorState']>>, model = 'opus', reasoningEffort = 'high'): Automation =>
    job({ action: { model, reasoningEffort } as Automation['action'],
      monitorState: { intervalMultiplier: 1, quietRuns: 10, modelHintDismissed: false, ...state } });

  it('shows after ten quiet runs for a job that keeps its model, and gives the 30-day token figure rounded to millions', () => {
    expect(monitorSuggestion(quietJob({ quietTokens: 19_400_000 }))).toBe(true);
    expect(monitorSuggestionText(quietJob({ quietTokens: 19_400_000 })))
      .toBe('The last ten checks needed no action, and the quiet runs used about 19 million tokens in the last 30 days. Consider Sonnet at low effort for this job. Harness will leave the model as you chose it.');
  });

  it('says "under 1 million" for a figure that rounds to none, and leaves the figure out when it is not known', () => {
    expect(monitorSuggestionText(quietJob({ quietTokens: 300_000 }))).toContain('used under 1 million tokens in the last 30 days');
    expect(monitorSuggestionText(quietJob({}))).toBe('The last ten checks needed no action. Consider Sonnet at low effort for this job. Harness will leave the model as you chose it.');
  });

  it('is hidden for a job Harness moved, or moved and put back, for a dismissed hint, and for a job already on Sonnet at low effort', () => {
    expect(monitorSuggestion(quietJob({ modelMove: 'moved' }))).toBe(false);
    expect(monitorSuggestion(quietJob({ modelMove: 'returned' }))).toBe(false);
    expect(monitorSuggestion(quietJob({ modelHintDismissed: true }))).toBe(false);
    expect(monitorSuggestion(quietJob({}, 'sonnet', 'low'))).toBe(false);
    expect(monitorSuggestion(quietJob({ quietRuns: 9 }))).toBe(false);
  });
});
