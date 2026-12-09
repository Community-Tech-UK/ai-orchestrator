import { describe, expect, it } from 'vitest';
import type { AutomationRun } from '../../../../shared/types/automation.types';
import { automationRunStatusLabel } from '../../../../shared/copy/automation-failure-copy';
import { describeRun } from './automation-run-display';

function run(patch: Partial<AutomationRun>): AutomationRun {
  return {
    id: 'run-1', automationId: 'automation-1', status: 'succeeded', trigger: 'manual',
    scheduledAt: 1, startedAt: 1, finishedAt: 2, instanceId: 'instance-1', loopRunId: null,
    error: null, outputSummary: null, outputFullRef: null, idempotencyKey: null, triggerSource: null,
    deliveryMode: 'notify', seenAt: null, createdAt: 1, updatedAt: 2, configSnapshot: null,
    outcome: null, attempt: 1, maxAttempts: 1, ...patch,
  };
}

describe('describeRun for a run whose check found nothing changed', () => {
  it('a scheduled run that was skipped keeps "Nothing changed" and stays quiet', () => {
    expect(describeRun(run({ trigger: 'scheduled', status: 'skipped', outcome: 'no-change', instanceId: null })))
      .toMatchObject({ label: 'Nothing changed', quiet: true });
  });

  it('a manual run that ran anyway is labelled by its status and says what the check found', () => {
    const display = describeRun(run({ status: 'succeeded', outcome: 'no-change' }));
    expect(display).toMatchObject({
      label: automationRunStatusLabel('succeeded'),
      text: 'Checked first: nothing had changed. Started on request, so it ran anyway.',
      quiet: false,
    });
  });

  it('a webhook run still going says the same, and a failure keeps its own explanation', () => {
    expect(describeRun(run({ trigger: 'webhook', status: 'running', outcome: 'no-change' })).text)
      .toBe('Checked first: nothing had changed. Started on request, so it ran anyway.');
    const failed = describeRun(run({ status: 'failed', outcome: 'no-change', error: 'Provider unavailable' }));
    expect(failed.text).not.toContain('Checked first');
    expect(failed.quiet).toBe(false);
  });

  it('changed and first-check runs keep today\'s display', () => {
    expect(describeRun(run({ outcome: 'changed' })).text).toBeNull();
    expect(describeRun(run({ outcome: 'first-check' })).text).toBeNull();
  });
});
