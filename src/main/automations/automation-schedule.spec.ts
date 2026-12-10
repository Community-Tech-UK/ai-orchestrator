import { describe, expect, it } from 'vitest';
import {
  computeMissedFireTimes,
  computeNextFireAt,
} from './automation-schedule';

describe('automation schedule helpers', () => {
  it('computes cron missed fire times using schedule history', () => {
    const missed = computeMissedFireTimes(
      { type: 'cron', expression: '0 * * * *', timezone: 'UTC' },
      Date.UTC(2026, 3, 26, 8, 30),
      Date.UTC(2026, 3, 26, 11, 30),
    );

    expect(missed).toEqual([
      Date.UTC(2026, 3, 26, 9, 0),
      Date.UTC(2026, 3, 26, 10, 0),
      Date.UTC(2026, 3, 26, 11, 0),
    ]);
  });

  it('returns a past one-time fire when baseline is before runAt', () => {
    expect(computeMissedFireTimes(
      { type: 'oneTime', runAt: 1_000, timezone: 'UTC' },
      999,
      2_000,
    )).toEqual([1_000]);
  });

  it('uses paused Croner jobs for next fire calculation', () => {
    const next = computeNextFireAt(
      { type: 'cron', expression: '0 9 * * *', timezone: 'UTC' },
      Date.UTC(2026, 3, 26, 8, 0),
    );

    expect(next).toBe(Date.UTC(2026, 3, 26, 9, 0));
  });

  describe('end date', () => {
    const hourly = { type: 'cron' as const, expression: '0 * * * *', timezone: 'UTC', endsAt: Date.UTC(2026, 3, 26, 10, 30) };

    it('returns the next time up to the end date and null after it', () => {
      expect(computeNextFireAt(hourly, Date.UTC(2026, 3, 26, 8, 30))).toBe(Date.UTC(2026, 3, 26, 9, 0));
      expect(computeNextFireAt(hourly, Date.UTC(2026, 3, 26, 9, 30))).toBe(Date.UTC(2026, 3, 26, 10, 0));
      expect(computeNextFireAt(hourly, Date.UTC(2026, 3, 26, 10, 0))).toBeNull();
    });

    it('allows a run exactly at the end moment', () => {
      expect(computeNextFireAt({ ...hourly, endsAt: Date.UTC(2026, 3, 26, 10, 0) }, Date.UTC(2026, 3, 26, 9, 30)))
        .toBe(Date.UTC(2026, 3, 26, 10, 0));
    });

    it('does not end a job that has no end date', () => {
      expect(computeNextFireAt({ ...hourly, endsAt: undefined }, Date.UTC(2026, 3, 26, 10, 0))).toBe(Date.UTC(2026, 3, 26, 11, 0));
    });

    it('drops missed times after the end date', () => {
      expect(computeMissedFireTimes(hourly, Date.UTC(2026, 3, 26, 8, 30), Date.UTC(2026, 3, 26, 12, 30))).toEqual([
        Date.UTC(2026, 3, 26, 9, 0),
        Date.UTC(2026, 3, 26, 10, 0),
      ]);
    });
  });
});
