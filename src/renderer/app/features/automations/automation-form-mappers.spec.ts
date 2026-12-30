import { describe, expect, it } from 'vitest';
import {
  automationByline,
  automationToForm,
  commonWorkingDirectory,
  formToSchedule,
  draftScheduleLabel,
  projectSubtitle,
  projectTitle,
  templateToForm,
} from './automation-form-mappers';
import type { Automation } from '../../../../shared/types/automation.types';
import type { AutomationDraft } from '../../core/state/automation.store';
import { emptyForm, formToTrigger } from './automation-form-model';

describe('automation-form-mappers', () => {
  it('labels one-time and cron drafts', () => {
    const oneTime: AutomationDraft = {
      name: 'once',
      prompt: 'go',
      scheduleType: 'oneTime',
      runAtIso: '2026-09-02T09:00:00.000Z',
      timezone: 'UTC',
    };
    expect(draftScheduleLabel(oneTime)).not.toBe('Once');
    expect(draftScheduleLabel({
      ...oneTime,
      runAtIso: 'not-a-date',
    })).toBe('Once');
    expect(draftScheduleLabel({
      name: 'cron',
      prompt: 'go',
      scheduleType: 'cron',
      cronExpression: '0 9 * * *',
      timezone: 'UTC',
    })).not.toBe('Schedule');
  });

  it('prefers description then last path segment for bylines', () => {
    const automation = {
      description: '  nightly backup  ',
      action: { workingDirectory: '/Users/suas/work/app' },
    } as Automation;
    expect(automationByline(automation)).toBe('nightly backup');
    expect(automationByline({
      ...automation,
      description: '',
    })).toBe('app');
  });

  it('collapses home prefixes in project titles and subtitles', () => {
    expect(projectTitle('/Users/suas/work/app')).toBe('app');
    expect(projectTitle('   ')).toBe('No workspace');
    expect(projectSubtitle('/Users/suas/work/app')).toBe('~/work/app');
    expect(projectSubtitle('')).toBe('Automations without a working directory');
  });

  it('sends back untouched a trigger the form can\'t set', () => {
    const job = (trigger: Automation['trigger']) => ({
      name: 'job', schedule: { type: 'cron', expression: '0 9 * * *', timezone: 'UTC' }, action: { prompt: 'go', workingDirectory: '/a' }, trigger,
    }) as Automation;
    for (const trigger of [{ kind: 'mail', watchId: 'rule-1' }, { kind: 'unsupported' }] as const) {
      const form = automationToForm(job(trigger));
      expect(form.triggerKind).toBe(trigger.kind);
      expect(formToTrigger({ ...form, name: 'renamed' })).toEqual(trigger);
    }
    expect(formToTrigger(automationToForm(job({ kind: 'schedule' })))).toEqual({ kind: 'schedule' });
  });

  it('fills in a template, but not a time for a job that has none', () => {
    const template = {
      id: 't', name: 'Review', description: 'Weekly', prompt: 'Review it', tags: [], suggestedSchedule: { type: 'cron' as const, expression: '0 8 * * 1', timezone: 'UTC' },
    };
    expect(templateToForm({ ...emptyForm(), name: 'Mine' }, template)).toMatchObject({ name: 'Mine', description: 'Weekly', prompt: 'Review it', cronExpression: '0 8 * * 1' });
    const byMail = { ...emptyForm(), triggerKind: 'mail' as const, keptTrigger: { kind: 'mail' as const, watchId: 'w' } };
    expect(templateToForm(byMail, template)).toMatchObject({ prompt: 'Review it', cronExpression: '0 9 * * *' });
  });

  it('suggests the folder most jobs use', () => {
    const at = (workingDirectory: string) => ({ action: { workingDirectory } }) as Automation;
    expect(commonWorkingDirectory([at('/a'), at('/b'), at(' /b '), at('')])).toBe('/b');
    expect(commonWorkingDirectory([])).toBe('');
  });

  describe('end date', () => {
    it('maps the Ends on date to the last moment of that day in the job time zone', () => {
      const form = { ...emptyForm(), cronExpression: '0 9 * * *', timezone: 'America/New_York', endsOnLocal: '2027-03-31' };
      expect(formToSchedule(form)).toEqual({ type: 'cron', expression: '0 9 * * *', timezone: 'America/New_York', endsAt: Date.UTC(2027, 3, 1, 3, 59, 59, 999) });
    });

    it('leaves endsAt out when the field is empty and for a one-time job', () => {
      expect(formToSchedule({ ...emptyForm(), timezone: 'UTC', endsOnLocal: '' })).not.toHaveProperty('endsAt');
      expect(formToSchedule({ ...emptyForm(), scheduleType: 'oneTime', timezone: 'UTC', endsOnLocal: '2027-03-31' })).not.toHaveProperty('endsAt');
    });

    it('gives the saved end date back as a date in the job time zone, so editing and saving keeps it', () => {
      const automation = {
        id: 'a', name: 'n', enabled: true, active: true, missedRunPolicy: 'runOnce', concurrencyPolicy: 'skip',
        schedule: { type: 'cron', expression: '0 9 * * *', timezone: 'Pacific/Auckland', endsAt: Date.UTC(2027, 2, 31, 10, 59, 59, 999) },
        action: { prompt: 'p', workingDirectory: '/w' },
      } as unknown as Automation;
      const form = automationToForm(automation);
      expect(form.endsOnLocal).toBe('2027-03-31');
      expect(formToSchedule(form)).toEqual(automation.schedule);
      expect(automationToForm({ ...automation, schedule: { type: 'cron', expression: '0 9 * * *', timezone: 'UTC' } } as Automation).endsOnLocal).toBe('');
    });
  });
});
