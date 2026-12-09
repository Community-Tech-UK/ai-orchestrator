import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClaimedAutomationRun, AutomationRun } from '../../shared/types/automation.types';

const mocks = vi.hoisted(() => ({
  run: vi.fn(),
  notify: vi.fn(),
  setPending: vi.fn(),
  clearCheckFailure: vi.fn(),
  setRunOutcome: vi.fn(),
  setRunPrompt: vi.fn(),
  recordCheckFailure: vi.fn(),
}));

vi.mock('./automation-pre-check', () => ({ runAutomationPreCheck: mocks.run }));
vi.mock('./automation-check-store', () => ({
  getAutomationCheckStore: () => mocks,
}));
vi.mock('../notifications/notification-service', () => ({
  getNotificationService: () => ({ notify: mocks.notify }),
}));

import { runAutomationPreCheckGate } from './automation-pre-check-gate';

function claimed(trigger: AutomationRun['trigger'] = 'scheduled'): ClaimedAutomationRun {
  const snapshot = {
    name: 'Checked job',
    schedule: { type: 'cron', expression: '0 * * * *', timezone: 'UTC' },
    trigger: { kind: 'schedule' },
    missedRunPolicy: 'notify',
    concurrencyPolicy: 'skip',
    destination: { kind: 'newInstance' },
    action: { prompt: 'Do the job', workingDirectory: '/repo', preCheck: { command: 'printf state' } },
  } as ClaimedAutomationRun['snapshot'];
  const run = {
    id: 'run-1', automationId: 'job-1', trigger, status: 'running',
    attempt: 1, maxAttempts: 3, configSnapshot: snapshot,
  } as AutomationRun;
  return { run, snapshot, automation: { id: 'job-1' } } as ClaimedAutomationRun;
}

describe('runAutomationPreCheckGate', () => {
  const order: string[] = [];
  const terminalizeRun = vi.fn();
  const markSeen = vi.fn();
  const getRun = vi.fn();
  const handleTerminalRun = vi.fn();
  const host = {
    store: { terminalizeRun, markSeen, getRun },
    now: () => 3_000,
    handleTerminalRun,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    order.length = 0;
    terminalizeRun.mockImplementation((_id, status, error) => {
      order.push('terminalize');
      return { ...claimed().run, status, error, outcome: status === 'skipped' ? 'no-change' : 'check-failed' };
    });
    markSeen.mockImplementation(() => order.push('seen'));
    getRun.mockImplementation(() => ({ ...claimed().run, status: 'skipped', outcome: 'no-change', seenAt: 3_000 }));
    handleTerminalRun.mockImplementation(() => order.push('emit'));
    mocks.recordCheckFailure.mockReturnValue(1);
  });

  it('marks an unchanged run seen before its terminal event and starts no AI', async () => {
    mocks.run.mockResolvedValue({ kind: 'no-change', hash: 'h', output: 'state' });
    expect(await runAutomationPreCheckGate(claimed(), host)).toBe(true);
    expect(order).toEqual(['terminalize', 'seen', 'emit']);
    expect(mocks.setRunOutcome).toHaveBeenCalledWith('run-1', 'no-change');
    expect(mocks.setPending).not.toHaveBeenCalled();
    expect(handleTerminalRun).toHaveBeenCalledWith(expect.objectContaining({ seenAt: 3_000 }), { retryable: false });
  });

  it('persists a changed check once and carries the note into dispatch', async () => {
    mocks.run.mockResolvedValue({ kind: 'changed', hash: 'new-h', output: 'new', note: '<automation_check_result>diff</automation_check_result>' });
    const run = claimed();
    expect(await runAutomationPreCheckGate(run, host)).toBe(false);
    expect(mocks.setPending).toHaveBeenCalledWith('job-1', 'run-1', 'new-h', 'new');
    expect(mocks.setRunPrompt).toHaveBeenCalledWith('run-1', run.snapshot.action.prompt);
    expect(run.snapshot.action.prompt).toContain('<automation_check_result>diff</automation_check_result>');
    expect(terminalizeRun).not.toHaveBeenCalled();
  });

  it('never re-checks a retry, and leaves other triggers alone', async () => {
    const retry = claimed();
    retry.run.attempt = 2;
    expect(await runAutomationPreCheckGate(retry, host)).toBe(false);
    expect(await runAutomationPreCheckGate(claimed('channel'), host)).toBe(false);
    expect(await runAutomationPreCheckGate(claimed('orchestrationEvent'), host)).toBe(false);
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it.each(['manual', 'webhook'] as const)('%s run with nothing changed still runs the job, with the prescribed note in its prompt', async (trigger) => {
    mocks.run.mockResolvedValue({ kind: 'no-change', hash: 'h', output: 'state' });
    const run = claimed(trigger);
    expect(await runAutomationPreCheckGate(run, host)).toBe(false);
    expect(mocks.setRunOutcome).toHaveBeenCalledWith('run-1', 'no-change');
    expect(mocks.setPending).not.toHaveBeenCalled();
    expect(terminalizeRun).not.toHaveBeenCalled();
    expect(handleTerminalRun).not.toHaveBeenCalled();
    expect(run.snapshot.action.prompt).toBe(
      'Do the job\n\nHarness checked first and nothing had changed since the last run. You were started on request, not by the schedule, so do the job anyway.',
    );
    expect(mocks.setRunPrompt).toHaveBeenCalledWith('run-1', run.snapshot.action.prompt);
  });

  it.each(['manual', 'webhook'] as const)('%s run with a changed result carries the change note and a pending capture, like a scheduled run', async (trigger) => {
    mocks.run.mockResolvedValue({ kind: 'changed', hash: 'new-h', output: 'new', note: 'change note' });
    const run = claimed(trigger);
    expect(await runAutomationPreCheckGate(run, host)).toBe(false);
    expect(mocks.setRunOutcome).toHaveBeenCalledWith('run-1', 'changed');
    expect(mocks.setPending).toHaveBeenCalledWith('job-1', 'run-1', 'new-h', 'new');
    expect(run.snapshot.action.prompt).toBe('Do the job\n\nchange note');
  });

  it.each(['manual', 'webhook'] as const)('%s run with a failing check records it and still runs, even when the job stops scheduled runs', async (trigger) => {
    mocks.run.mockResolvedValue({ kind: 'error', hash: '', output: '', note: 'error note', error: 'exit code 2' });
    const run = claimed(trigger);
    run.snapshot.action.preCheck!.onError = 'stop';
    expect(await runAutomationPreCheckGate(run, host)).toBe(false);
    expect(mocks.setRunOutcome).toHaveBeenCalledWith('run-1', 'check-failed');
    expect(terminalizeRun).not.toHaveBeenCalled();
    expect(mocks.notify).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'automation-check-failed',
      body: expect.stringContaining('the AI did the full job'),
    }));
    expect(run.snapshot.action.prompt).toContain('error note');
  });

  it('a manual run dispatched again after a restart pause does not check twice and has the note once', async () => {
    mocks.run.mockResolvedValue({ kind: 'no-change', hash: 'h', output: 'state' });
    const first = claimed('manual');
    expect(await runAutomationPreCheckGate(first, host)).toBe(false);
    const prompt = first.snapshot.action.prompt;
    expect(prompt.split('so do the job anyway.')).toHaveLength(2);

    // The second dispatch reads the run back from the database: it is still running, with the amended prompt saved.
    const second = claimed('manual');
    second.snapshot.action.prompt = prompt;
    getRun.mockReturnValue({ ...second.run, status: 'running', outcome: 'no-change' });
    expect(await runAutomationPreCheckGate(second, host)).toBe(false);
    expect(mocks.run).toHaveBeenCalledTimes(1);
    expect(mocks.setRunPrompt).toHaveBeenCalledTimes(1);
    expect(second.snapshot.action.prompt).toBe(prompt);
  });

  it('a scheduled run is still checked again if it was left running with a no-change result', async () => {
    mocks.run.mockResolvedValue({ kind: 'no-change', hash: 'h', output: 'state' });
    getRun.mockReturnValue({ ...claimed().run, status: 'running', outcome: 'no-change' });
    expect(await runAutomationPreCheckGate(claimed(), host)).toBe(true);
    expect(mocks.run).toHaveBeenCalledTimes(1);
  });

  it('a requested run whose check the job may not have (a stale shape) skips the check and runs; a scheduled one fails', async () => {
    const stale = (trigger: AutomationRun['trigger']): ClaimedAutomationRun => {
      const run = claimed(trigger);
      run.snapshot.schedule = { type: 'oneTime', runAt: 1, timezone: 'UTC' };
      return run;
    };
    expect(await runAutomationPreCheckGate(stale('manual'), host)).toBe(false);
    expect(mocks.run).not.toHaveBeenCalled();
    expect(terminalizeRun).not.toHaveBeenCalled();
    expect(await runAutomationPreCheckGate(stale('scheduled'), host)).toBe(true);
    expect(terminalizeRun).toHaveBeenCalledWith('run-1', 'failed', expect.any(String), undefined, 3_000);
  });

  it('stops a broken check without retry and notifies only on the first failure', async () => {
    mocks.run.mockResolvedValue({ kind: 'error', hash: '', output: '', note: 'error note', error: 'exit code 2' });
    const first = claimed();
    first.snapshot.action.preCheck!.onError = 'stop';
    expect(await runAutomationPreCheckGate(first, host)).toBe(true);
    expect(mocks.notify).toHaveBeenCalledTimes(1);
    expect(mocks.notify).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'automation-check-failed',
      title: 'Automation check failing',
      body: expect.stringContaining('the run stopped'),
    }));
    expect(handleTerminalRun).toHaveBeenCalledWith(expect.objectContaining({ status: 'failed' }), { retryable: false });
    mocks.recordCheckFailure.mockReturnValue(2);
    await runAutomationPreCheckGate(claimed(), host);
    expect(mocks.notify).toHaveBeenCalledTimes(1);
  });
});
