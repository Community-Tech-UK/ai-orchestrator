import { describe, expect, it } from 'vitest';
import { REPO_MAP_TRIAL_ENDS_AT, repoMapArmFor, repoMapTrialActive } from './repo-map-trial';

describe('repo map trial', () => {
  it('puts an id in the arm its last character picks, the same way every time', () => {
    expect(repoMapArmFor('inst-0')).toBe('on');
    expect(repoMapArmFor('inst-1')).toBe('off');
    expect(repoMapArmFor('inst-1')).toBe('off');
    expect(repoMapArmFor('abcdefb')).toBe('on');
    expect(repoMapArmFor('abcdefa')).toBe('off');
  });

  it('splits hexadecimal ids evenly', () => {
    const arms = [...'0123456789abcdef'].map((c) => repoMapArmFor(`id-${c}`));
    expect(arms.filter((arm) => arm === 'on')).toHaveLength(8);
  });

  it('is active before the end date and not from it', () => {
    const end = Date.parse(REPO_MAP_TRIAL_ENDS_AT);
    expect(Number.isFinite(end)).toBe(true);
    expect(repoMapTrialActive(end - 1)).toBe(true);
    expect(repoMapTrialActive(end)).toBe(false);
    expect(repoMapTrialActive(end + 86_400_000)).toBe(false);
  });

  it('ends 42 days after the build day, 9 December 2026', () => {
    expect(Date.parse(REPO_MAP_TRIAL_ENDS_AT) - Date.parse('2026-12-09T00:00:00.000Z')).toBe(42 * 86_400_000);
  });
});
