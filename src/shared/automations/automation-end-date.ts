/**
 * End date of a repeating job. A job's `endsAt` is the last moment it may start;
 * people and agents give it as a calendar date (`YYYY-MM-DD`) in the job's own time zone.
 */
import type { AutomationSchedule } from '../types/automation.types';

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

/** How far the zone is ahead of UTC at that moment, in milliseconds. Throws a RangeError for an unknown zone. */
export function zoneOffsetMs(utcMs: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
  }).formatToParts(new Date(utcMs));
  const part = (type: string): number => Number(parts.find((candidate) => candidate.type === type)?.value);
  const wallClockAsUtc = Date.UTC(part('year'), part('month') - 1, part('day'), part('hour'), part('minute'), part('second'));
  return wallClockAsUtc - Math.floor(utcMs / 1000) * 1000;
}

/** The last moment (23:59:59.999) of a `YYYY-MM-DD` date in the time zone, or null when the date or zone is not valid. */
export function endOfDateInZone(date: string, timeZone: string): number | null {
  const match = DATE_PATTERN.exec(date.trim());
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const wallClockAsUtc = Date.UTC(year, month - 1, day, 23, 59, 59, 999);
  const check = new Date(wallClockAsUtc);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null;
  try {
    // Two passes, so a date on which the clocks change still lands on its own last moment.
    const firstGuess = wallClockAsUtc - zoneOffsetMs(wallClockAsUtc, timeZone);
    return wallClockAsUtc - zoneOffsetMs(firstGuess, timeZone);
  } catch {
    return null;
  }
}

/** The `YYYY-MM-DD` calendar date of a moment in the time zone. */
export function dateInZone(timestamp: number, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(timestamp));
  const part = (type: string): string => parts.find((candidate) => candidate.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}

export const END_DATE_PASSED_MESSAGE = 'That end date has already passed.';

/** A repeating job with an end date, once that date has gone and nothing is left to start. */
export function hasExpired(automation: { schedule: AutomationSchedule; nextFireAt: number | null }, now: number): boolean {
  return automation.schedule.type === 'cron' && automation.schedule.endsAt !== undefined
    && automation.schedule.endsAt < now && automation.nextFireAt === null;
}
