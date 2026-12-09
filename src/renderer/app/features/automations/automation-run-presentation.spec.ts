import { describe, expect, it } from 'vitest';
import type { Automation } from '../../../../shared/types/automation.types';
import { failureGraceLine } from './automation-run-presentation';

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
