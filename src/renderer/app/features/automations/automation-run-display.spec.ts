import { describe, expect, it } from 'vitest';
import type { AutomationRun } from '../../../../shared/types/automation.types';
import { automationRunLabel } from '../../../../shared/copy/automation-failure-copy';
import { describeCheckStatsLine, describeRun } from './automation-run-display';

function run(patch: Partial<AutomationRun>): AutomationRun {
  return {
    id: 'run-1', automationId: 'automation-1', status: 'succeeded', trigger: 'manual',
    scheduledAt: 1, startedAt: 1, finishedAt: 2, instanceId: 'instance-1', loopRunId: null,
    error: null, outputSummary: null, outputFullRef: null, idempotencyKey: null, triggerSource: null,
    deliveryMode: 'notify', seenAt: null, createdAt: 1, updatedAt: 2, configSnapshot: null,
    outcome: null, attempt: 1, maxAttempts: 1, ...patch,
  };
}

describe('describeRun for a run that is still waiting to start', () => {
  it('shows why it has not started', () => {
    const waiting = 'Waiting for the test Mac: the test Mac is away';
    expect(describeRun(run({ status: 'pending', startedAt: null, finishedAt: null, instanceId: null, outputSummary: waiting })))
      .toMatchObject({ text: waiting, detail: waiting });
  });
});

describe('describeRun for a run whose check found nothing changed', () => {
  it('a scheduled run that was skipped keeps "Nothing changed" and stays quiet', () => {
    expect(describeRun(run({ trigger: 'scheduled', status: 'skipped', outcome: 'no-change', instanceId: null })))
      .toMatchObject({ label: 'Nothing changed', quiet: true });
  });

  it('a manual run that ran anyway is labelled by its status and says what the check found', () => {
    const display = describeRun(run({ status: 'succeeded', outcome: 'no-change' }));
    expect(display).toMatchObject({
      label: automationRunLabel({ status: 'succeeded', error: null }),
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

describe('a run Harness skipped or cancelled on purpose', () => {
  it.each([
    ['skipped', 'That conversation was busy, so nothing was sent. The next scheduled run will try again.'],
    ['cancelled', 'Pending automation run cancelled'],
  ] as const)('does not read "Something went wrong" for a %s run', (status, error) => {
    expect(describeRun(run({ status, instanceId: null, error })).text).not.toContain('Something went wrong');
  });
});

describe('a run stopped at a usage limit no other account took over', () => {
  it('is named for the limit, says nothing is needed, and is not shown as a failure', () => {
    const error = "provider_limit: You've hit your 5-hour limit · resets 11pm (Europe/Athens)";
    expect(describeRun(run({ status: 'failed', error }))).toEqual({
      label: 'Stopped at the usage limit',
      text: 'The AI account reached its usage limit and no other account took over, so this run stopped. '
        + 'A repeating job runs again at its next scheduled time.',
      detail: error,
      quiet: true,
    });
  });
});

describe('a run stopped at its token limit', () => {
  it('reads "Stopped at its limit", keeps its reply under Details, and is not quiet', () => {
    expect(describeRun(run({ outcome: 'partial', outputSummary: 'Found three leads so far' }))).toEqual({
      label: 'Stopped at its limit',
      text: 'The run reached its token limit and was stopped. Its last reply is kept.',
      detail: 'Found three leads so far',
      quiet: false,
    });
  });

  it('stays "Stopped at its limit" even if the job had reported that nothing needed action', () => {
    const display = describeRun(run({ outcome: 'partial', result: { outcome: 'no_change', notify: false } }));
    expect(display).toMatchObject({ label: 'Stopped at its limit', quiet: false });
  });

  it('is not counted as a check for a job with no test, but is for one that ran its test first', () => {
    const noTest = run({ outcome: 'partial', trigger: 'scheduled' });
    expect(describeCheckStatsLine([noTest])).toBe('Last 1 run: checked 0 times, started the AI 1 time');
    const withTest = run({ outcome: 'partial', trigger: 'scheduled',
      configSnapshot: { destination: { kind: 'newInstance' }, action: { prompt: 'Check', workingDirectory: '/repo', preCheck: { kind: 'folder', target: '/repo' } } } as unknown as AutomationRun['configSnapshot'] });
    expect(describeCheckStatsLine([withTest])).toBe('Last 1 run: checked 1 time, started the AI 1 time');
    expect(describeCheckStatsLine([run({ outcome: 'changed' })])).toBe('Last 1 run: checked 1 time, started the AI 1 time');
  });
});

describe('the one plain word for how a run ended', () => {
  const HOUR = 60 * 60 * 1000;

  it('says Ran for a run that succeeded on time, Skipped and Failed otherwise', () => {
    expect(describeRun(run({ status: 'succeeded', scheduledAt: 1_000, startedAt: 1_000 })).label).toBe('Ran');
    expect(describeRun(run({ status: 'skipped', outcome: null })).label).toBe('Skipped');
    expect(describeRun(run({ status: 'failed', error: 'boom' })).label).toBe('Failed');
  });

  it('says Ran late only when a run that succeeded started more than an hour after its scheduled time', () => {
    expect(describeRun(run({ status: 'succeeded', scheduledAt: 1_000, startedAt: 1_000 + HOUR + 1 })).label).toBe('Ran late');
    expect(describeRun(run({ status: 'succeeded', scheduledAt: 1_000, startedAt: 1_000 + HOUR })).label).toBe('Ran');
    expect(describeRun(run({ status: 'failed', error: 'boom', scheduledAt: 1_000, startedAt: 1_000 + 2 * HOUR })).label).toBe('Failed');
  });

  it('keeps the existing words for quiet and partial runs, even when late', () => {
    expect(describeRun(run({ outcome: 'quiet', scheduledAt: 1_000, startedAt: 1_000 + 2 * HOUR })).label).toBe('Quiet');
    expect(describeRun(run({ outcome: 'partial', scheduledAt: 1_000, startedAt: 1_000 + 2 * HOUR })).label).toBe('Stopped at its limit');
  });

  it('labels a run that ran anyway after a no-change check by how it ended', () => {
    expect(describeRun(run({ outcome: 'no-change', scheduledAt: 1_000, startedAt: 1_000 + 2 * HOUR })).label).toBe('Ran late');
  });
});
