import { describe, expect, it } from 'vitest';
import { dateInZone, endOfDateInZone, hasExpired } from './automation-end-date';

describe('endOfDateInZone', () => {
  it('is the last millisecond of the date in the zone', () => {
    expect(endOfDateInZone('2027-03-31', 'UTC')).toBe(Date.UTC(2027, 2, 31, 23, 59, 59, 999));
    expect(endOfDateInZone('2027-03-31', 'America/New_York')).toBe(Date.UTC(2027, 3, 1, 3, 59, 59, 999));
    expect(endOfDateInZone('2027-03-31', 'Pacific/Auckland')).toBe(Date.UTC(2027, 2, 31, 10, 59, 59, 999));
  });

  it('is right on a day the clocks change', () => {
    // London goes forward on 28 March 2027 (the day is 23 hours long), back on 31 October 2027.
    expect(endOfDateInZone('2027-03-28', 'Europe/London')).toBe(Date.UTC(2027, 2, 28, 22, 59, 59, 999));
    expect(endOfDateInZone('2027-10-31', 'Europe/London')).toBe(Date.UTC(2027, 9, 31, 23, 59, 59, 999));
  });

  it('is null for something that is not a real date or zone', () => {
    expect(endOfDateInZone('2027-02-31', 'UTC')).toBeNull();
    expect(endOfDateInZone('31/03/2027', 'UTC')).toBeNull();
    expect(endOfDateInZone('', 'UTC')).toBeNull();
    expect(endOfDateInZone('2027-03-31', 'Not/AZone')).toBeNull();
  });

  it('round-trips with dateInZone', () => {
    for (const zone of ['UTC', 'America/New_York', 'Pacific/Auckland', 'Europe/London']) {
      expect(dateInZone(endOfDateInZone('2027-03-28', zone)!, zone)).toBe('2027-03-28');
    }
  });
});

describe('hasExpired', () => {
  const cron = { type: 'cron' as const, expression: '0 9 * * *', timezone: 'UTC', endsAt: 1_000 };
  it('is true only when the end has passed and nothing is left to start', () => {
    expect(hasExpired({ schedule: cron, nextFireAt: null }, 2_000)).toBe(true);
    expect(hasExpired({ schedule: cron, nextFireAt: 3_000 }, 2_000)).toBe(false);
    expect(hasExpired({ schedule: cron, nextFireAt: null }, 500)).toBe(false);
    expect(hasExpired({ schedule: { ...cron, endsAt: undefined }, nextFireAt: null }, 2_000)).toBe(false);
    expect(hasExpired({ schedule: { type: 'oneTime', runAt: 1 }, nextFireAt: null }, 2_000)).toBe(false);
  });
});
