import { describe, expect, it } from 'vitest';
import { LiveTestClaudeUsageSchema } from '@contracts/schemas/quota';
import { liveTestClaudeSnapshot } from './live-test-claude-snapshot';
import { weeklyWindowAppliesTo } from '../../../providers/account-pool/weekly-window-model';

const NOW = Date.UTC(2026, 11, 14, 12, 0, 0);
const iso = (offsetMs: number) => new Date(NOW + offsetMs).toISOString();
const HOUR = 60 * 60 * 1000;

describe('liveTestClaudeSnapshot', () => {
  it('turns the 10 December figures into the windows and verdict a real reading gives', () => {
    const snapshot = liveTestClaudeSnapshot({
      five_hour: { utilization: 12, resets_at: iso(2 * HOUR) },
      seven_day: { utilization: 68, resets_at: iso(30 * HOUR) },
      limits: [{ kind: 'weekly_scoped', percent: 100, resets_at: iso(50 * HOUR), scope: { model: { display_name: 'Fable' } } }],
    }, NOW);

    expect(snapshot).toMatchObject({ provider: 'claude', ok: true, source: 'admin-api', takenAt: NOW });
    expect(snapshot.windows.map(w => [w.id, w.label, w.used, w.limit, w.resetsAt])).toEqual([
      ['claude.5h', '5-hour session', 12, 100, NOW + 2 * HOUR],
      ['claude.weekly', 'Weekly (all models)', 68, 100, NOW + 30 * HOUR],
      ['claude.weekly-fable', 'Weekly (Fable)', 100, 100, NOW + 50 * HOUR],
    ]);
    // Both account-wide windows are open, but one model's own window is spent: the verdict depends on the model.
    expect(snapshot.usageAccess).toEqual({ ordinaryUsageAllowed: null, creditsAvailable: null });
    const fable = snapshot.windows.find(w => w.id === 'claude.weekly-fable')!;
    expect(weeklyWindowAppliesTo(fable, 'claude-fable-5-1')).toBe(true);
    expect(weeklyWindowAppliesTo(fable, 'claude-opus-5-5')).toBe(false);
  });

  it('allows ordinary usage when no window is spent', () => {
    const snapshot = liveTestClaudeSnapshot({ five_hour: { utilization: 1 }, seven_day: { utilization: 2 } }, NOW);
    expect(snapshot.usageAccess).toEqual({ ordinaryUsageAllowed: true, creditsAvailable: null });
  });

  it.each([
    ['a reset in the past', iso(-HOUR)],
    ['a reset right now', iso(0)],
    ['a reset more than 8 days away', iso(8 * 24 * HOUR + 1)],
  ])('refuses %s with a plain sentence', (_name, resetsAt) => {
    expect(() => liveTestClaudeSnapshot({ seven_day: { utilization: 5, resets_at: resetsAt } }, NOW)).toThrow(/next 8 days/);
    expect(() => liveTestClaudeSnapshot({
      limits: [{ kind: 'weekly_scoped', percent: 5, resets_at: resetsAt, scope: { model: { display_name: 'Fable' } } }],
    }, NOW)).toThrow(/next 8 days/);
  });

  const scoped = (displayName: string, percent: number) =>
    ({ kind: 'weekly_scoped' as const, percent, resets_at: iso(50 * HOUR), scope: { model: { display_name: displayName } } });

  it.each([
    ['the legacy Opus bucket and a scoped Opus limit', { seven_day: { utilization: 68 }, seven_day_opus: { utilization: 10 }, limits: [scoped('Opus', 100)] }],
    ['the legacy Sonnet bucket and a scoped Sonnet limit', { seven_day_sonnet: { utilization: 10 }, limits: [scoped('sonnet', 100)] }],
    ['one model listed twice', { limits: [scoped('Fable', 10), scoped('Fable', 100)] }],
    ['two names that come to the same model', { limits: [scoped('Fable 5', 10), scoped('fable-5', 100)] }],
  ])('refuses %s rather than dropping a figure', (_name, usage) => {
    expect(() => liveTestClaudeSnapshot(usage, NOW)).toThrow(/same weekly allowance/);
  });

  it('accepts the legacy buckets beside a different model\'s scoped limit', () => {
    const snapshot = liveTestClaudeSnapshot({ seven_day_opus: { utilization: 10 }, seven_day_sonnet: { utilization: 5 }, limits: [scoped('Fable', 100)] }, NOW);
    expect(snapshot.windows.map(w => [w.id, w.used])).toEqual([
      ['claude.weekly-sonnet', 5], ['claude.weekly-opus', 10], ['claude.weekly-fable', 100],
    ]);
  });

  it('accepts a reset exactly 8 days away', () => {
    expect(() => liveTestClaudeSnapshot({ seven_day: { utilization: 5, resets_at: iso(8 * 24 * HOUR) } }, NOW)).not.toThrow();
  });
});

describe('LiveTestClaudeUsageSchema', () => {
  const ok = { seven_day: { utilization: 68 } };

  it('accepts a window with and without a reset time', () => {
    expect(LiveTestClaudeUsageSchema.safeParse(ok).success).toBe(true);
    expect(LiveTestClaudeUsageSchema.safeParse({ seven_day: { utilization: 1, resets_at: '2026-12-15T10:00:00Z' } }).success).toBe(true);
  });

  it.each([
    ['nothing at all', {}],
    ['a percent above 100', { seven_day: { utilization: 101 } }],
    ['a negative percent', { seven_day: { utilization: -1 } }],
    ['a reset that is not a date', { seven_day: { utilization: 1, resets_at: 'tomorrow' } }],
    ['a credits bucket', { ...ok, extra_usage: { is_enabled: true, monthly_limit: 1, used_credits: 1 } }],
    ['an unknown window', { ...ok, seven_day_haiku: { utilization: 1 } }],
    ['an unexpected bucket field', { seven_day: { utilization: 1, note: 'x' } }],
    ['a limit of another kind', { limits: [{ kind: 'monthly', percent: 1, scope: { model: { display_name: 'Fable' } } }] }],
    ['a model name with odd characters', { limits: [{ kind: 'weekly_scoped', percent: 1, scope: { model: { display_name: 'a/../b' } } }] }],
    ['more than six model limits', { limits: Array.from({ length: 7 }, (_, n) => ({ kind: 'weekly_scoped', percent: 1, scope: { model: { display_name: `M${n}` } } })) }],
  ])('refuses %s', (_name, usage) => {
    expect(LiveTestClaudeUsageSchema.safeParse(usage).success).toBe(false);
  });
});
