import { describe, expect, it } from 'vitest';
import type { Automation } from '../../../../shared/types/automation.types';
import { automationStatusWord, describeCron, describeSchedule, describeScheduleEnd, otherStart } from './schedule-format';

describe('describeCron', () => {
  it('describes daily schedules with unpadded hour and padded minute', () => {
    expect(describeCron('0 20 * * *')).toBe('Daily at 20:00');
    expect(describeCron('0 5 * * *')).toBe('Daily at 5:00');
    expect(describeCron('30 9 * * *')).toBe('Daily at 9:30');
  });

  it('describes weekday and weekend schedules', () => {
    expect(describeCron('0 9 * * 1-5')).toBe('Weekdays at 9:00');
    expect(describeCron('0 9 * * 0,6')).toBe('Weekends at 9:00');
    expect(describeCron('0 9 * * 6,0')).toBe('Weekends at 9:00');
  });

  it('describes weekly schedules on a named day', () => {
    expect(describeCron('0 5 * * 1')).toBe('Weekly on Monday at 5:00');
    expect(describeCron('0 5 * * 0')).toBe('Weekly on Sunday at 5:00');
    expect(describeCron('0 5 * * 7')).toBe('Weekly on Sunday at 5:00');
  });

  it('describes monthly schedules with an ordinal day', () => {
    expect(describeCron('0 9 1 * *')).toBe('Monthly on the 1st at 9:00');
    expect(describeCron('0 9 15 * *')).toBe('Monthly on the 15th at 9:00');
    expect(describeCron('0 9 22 * *')).toBe('Monthly on the 22nd at 9:00');
  });

  it('describes interval schedules', () => {
    expect(describeCron('*/30 * * * *')).toBe('Every 30 minutes');
    expect(describeCron('*/1 * * * *')).toBe('Every minute');
    expect(describeCron('0 */2 * * *')).toBe('Every 2 hours');
    expect(describeCron('0 * * * *')).toBe('Every hour');
  });

  it('returns null for shapes it does not recognise', () => {
    expect(describeCron('5,35 * * * *')).toBeNull();
    expect(describeCron('0 9 * 1 *')).toBeNull();
    expect(describeCron('not a cron')).toBeNull();
    expect(describeCron('0 9 * *')).toBeNull();
  });
});

describe('describeSchedule', () => {
  it('falls back to the raw expression for unrecognised cron', () => {
    expect(describeSchedule({ type: 'cron', expression: '5,35 1 * * *', timezone: 'UTC' })).toBe('5,35 1 * * *');
  });

  it('uses the friendly label for recognised cron', () => {
    expect(describeSchedule({ type: 'cron', expression: '0 20 * * *', timezone: 'UTC' })).toBe('Daily at 20:00');
  });

  it('describes a one-time schedule', () => {
    const runAt = new Date('2030-01-15T08:00:00Z').getTime();
    const label = describeSchedule({ type: 'oneTime', runAt });
    expect(label.startsWith('Once on ')).toBe(true);
  });
});

describe('describeScheduleEnd', () => {
  it('says when a repeating job ends, in the job time zone', () => {
    const line = describeScheduleEnd({ type: 'cron', expression: '0 9 * * *', timezone: 'UTC', endsAt: Date.UTC(2027, 2, 31, 23, 59, 59, 999) });
    expect(line).toMatch(/^Ends .*31.*2027|^Ends .*2027.*31/);
  });

  it('says nothing for a job with no end date or a one-time job', () => {
    expect(describeScheduleEnd({ type: 'cron', expression: '0 9 * * *', timezone: 'UTC' })).toBeNull();
    expect(describeScheduleEnd({ type: 'oneTime', runAt: 1_000 })).toBeNull();
  });
});

describe('otherStart', () => {
  it('says how a job starts when its stored schedule is not used, and nothing for any other job', () => {
    expect(otherStart({ trigger: { kind: 'mail', watchId: 'w' } })).toBe('When a matching email arrives');
    expect(otherStart({ trigger: { kind: 'unsupported' } })).toBe('Set by a newer version of Harness');
    expect(otherStart({ trigger: { kind: 'schedule' } })).toBeNull();
    expect(otherStart({ trigger: { kind: 'webhook', routeId: 'r', filters: [] } })).toBeNull();
  });
});

describe('automationStatusWord', () => {
  const job = (patch: Partial<Automation>) => ({
    enabled: true, active: true, nextFireAt: 5_000, consecutiveFailures: 0,
    schedule: { type: 'cron', expression: '0 9 * * *', timezone: 'UTC' }, ...patch,
  }) as unknown as Automation;

  it('says Active or Paused as before', () => {
    expect(automationStatusWord(job({}), 1_000)).toBe('Active');
    expect(automationStatusWord(job({ enabled: false }), 1_000)).toBe('Paused');
    expect(automationStatusWord(job({ active: false }), 1_000)).toBe('Paused');
  });

  it('says Switched off for a job that is off with its failure count at the limit or above, but not one paused by hand', () => {
    expect(automationStatusWord(job({ enabled: false, consecutiveFailures: 5 }), 1_000)).toBe('Switched off');
    expect(automationStatusWord(job({ enabled: false, consecutiveFailures: 7 }), 1_000)).toBe('Switched off');
    expect(automationStatusWord(job({ enabled: false, consecutiveFailures: 4 }), 1_000)).toBe('Paused');
    expect(automationStatusWord(job({ enabled: true, consecutiveFailures: 5 }), 1_000)).toBe('Active');
    expect(automationStatusWord(job({ enabled: false }), 1_000)).toBe('Paused');
  });

  it('keeps Expired for a job whose end date has gone with nothing left to start', () => {
    const ended = job({ nextFireAt: null, schedule: { type: 'cron', expression: '0 9 * * *', timezone: 'UTC', endsAt: 500 } });
    expect(automationStatusWord(ended, 1_000)).toBe('Expired');
    expect(automationStatusWord({ ...ended, trigger: { kind: 'mail', watchId: 'w' } }, 1_000)).toBe('Active');
  });
});
