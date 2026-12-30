import { describe, expect, it, vi } from 'vitest';
import type { PlanQueueFlowHost } from './plan-queue-host';
import { newPlanQueueItem } from './plan-queue-state';
import { PlanQueueReportReadyArgsSchema, PlanQueueWorkerReportSchema } from '@contracts/schemas/plan-queue';
import { reportReadyTask } from './plan-queue-report-prompts';
import { PlanQueueWorkerReports, REPORT_REQUIRED_PROVIDERS, recordWorkerReport } from './plan-queue-worker-report';

describe('REPORT_REQUIRED_PROVIDERS', () => {
  // A provider joins this list only with a passing live check recorded in
  // docs/plans/2026-11-04-pq-b3-report-ready_livetest.md. gemini fails (LT-1037).
  it('names only the providers whose live check has passed', () => {
    expect([...REPORT_REQUIRED_PROVIDERS].sort()).toEqual(['claude', 'codex', 'copilot', 'cursor', 'opencode']);
  });
});

describe('the reminder to a worker that ended its turn without reporting', () => {
  /** A host with one live Claude worker; returns the text of the reminder it was sent. */
  function remindedWith(sourceRef: string, sourceKind: 'markdown' | 'linear'): string {
    const sendInput = vi.fn().mockResolvedValue(undefined);
    const host = {
      instances: { getInstance: () => ({ provider: 'claude', status: 'idle' }), sendInput },
      tracker: { beginTurn: () => undefined, isShuttingDown: () => false },
      getRun: () => ({ workerProvider: 'claude' }),
    } as unknown as PlanQueueFlowHost;
    const item = newPlanQueueItem('item-1', 'run-1', sourceRef, 1, { sourceKind, workerProvider: 'claude' });
    expect(new PlanQueueWorkerReports(host, () => undefined).afterTurn(item, 'worker-1')).toBe('reminded');
    return sendInput.mock.calls[0][1] as string;
  }

  it('names the live-test file for a plan', () => {
    expect(remindedWith('/repo/docs/plans/a_plan.md', 'markdown')).toContain('_livetest.md');
  });

  it('does not name a live-test file for a ticket, which has no plan to put one beside', () => {
    const reminder = remindedWith('linear:lin-12', 'linear');
    expect(reminder).toContain('plan_queue_report_ready');
    expect(reminder).not.toContain('_livetest.md');
  });
});

describe('the reminder to a worker on another computer', () => {
  function remoteReminder(reportProblem?: string): string {
    const sendInput = vi.fn().mockResolvedValue(undefined);
    const promptFor = vi.fn(() => ({ computerLabel: 'the Windows PC', repoRoot: '/repo', jobFolder: 'C:\\job', planningFolder: 'C:\\plan', reportFile: 'C:\\reports\\turn.json', ...(reportProblem ? { reportProblem } : {}) }));
    const host = {
      instances: { getInstance: () => ({ provider: 'codex', status: 'idle' }), sendInput },
      tracker: { beginTurn: () => undefined, isShuttingDown: () => false },
      getRun: () => ({ workerProvider: 'codex', workspaceCwd: '/repo' }),
      remote: { promptFor },
    } as unknown as PlanQueueFlowHost;
    const item = newPlanQueueItem('item-1', 'run-1', '/repo/docs/plans/a_plan.md', 1, { workerProvider: 'codex' });
    const remoteItem = { ...item, remote: { nodeId: 'n', label: 'the Windows PC', branch: 'b', lastExchangedCommit: null, turnStartCommit: null, turnId: 't', instanceId: null } };
    expect(new PlanQueueWorkerReports(host, () => undefined).afterTurn(remoteItem, 'worker-1')).toBe('reminded');
    expect(promptFor).toHaveBeenCalledWith(remoteItem, '/repo');
    return sendInput.mock.calls[0][1] as string;
  }

  it('names the report file and why the last one was refused, and never sends the worker to a Harness tool it does not have', () => {
    const reminder = remoteReminder('as_built: Invalid input: expected string, received array');
    expect(reminder).toContain('`C:\\reports\\turn.json`');
    expect(reminder).toContain('could not use it: as_built: Invalid input: expected string, received array');
    expect(reminder).not.toContain('Search Harness for');
    expect(reminder).toContain('write your report as one JSON file');
  });

  it('says the file is missing when the coordinator found none', () => {
    expect(remoteReminder()).toContain('found no report file at `C:\\reports\\turn.json`');
  });
});

describe('nothing_to_change in a worker report', () => {
  const args = { item_id: 'item-1', summary: 'Done.', as_built: 'Already on main.', checks_run: [], deferred_checks: [], follow_ups: [] };
  const record = (extra: object) => {
    const item = { ...newPlanQueueItem('item-1', 'run-1', '/repo/a_plan.md', 1, { state: 'working', workerInstanceId: 'worker-1' }) };
    const save = vi.fn((saved: unknown) => saved);
    recordWorkerReport({ getItem: () => item, save } as never, 'worker-1', PlanQueueReportReadyArgsSchema.parse({ ...args, ...extra }));
    return (save.mock.calls[0][0] as { workerReport: Record<string, unknown> }).workerReport;
  };

  it('is stored on the report when true', () => {
    expect(record({ nothing_to_change: true })).toMatchObject({ nothingToChange: true });
  });

  it('is left off the stored report when absent or false, and a report without it still parses', () => {
    expect(record({})).not.toHaveProperty('nothingToChange');
    expect(record({ nothing_to_change: false })).not.toHaveProperty('nothingToChange');
    expect(PlanQueueWorkerReportSchema.safeParse({ summary: 'x', asBuilt: 'y', checksRun: [], deferredChecks: [], followUps: [] }).success).toBe(true);
  });

  it('keeps the spec files the worker asked to have run again, and leaves an empty list off', () => {
    expect(record({ rerun_specs: ['src/a.spec.ts'] })).toMatchObject({ rerunSpecs: ['src/a.spec.ts'] });
    expect(record({ rerun_specs: [] })).not.toHaveProperty('rerunSpecs');
  });

  it('is told to the worker, with when to leave it out', () => {
    expect(reportReadyTask('item-1')).toContain('`nothing_to_change`');
    expect(reportReadyTask('item-1')).toContain('leave it out when you stopped because something the step needs is missing');
  });
});
