import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AutomationRun } from '../../shared/types/automation.types';
import { handleTerminalRun, type AutomationTerminalRunHost } from './automation-runner-terminal';

const checkStore = vi.hoisted(() => ({ promotePending: vi.fn(), clearPending: vi.fn() }));
vi.mock('./automation-check-store', () => ({ getAutomationCheckStore: () => checkStore }));
vi.mock('../plugins/hook-emitter', () => ({ emitPluginHook: vi.fn() }));
vi.mock('./automation-runner-helpers', () => ({ deliverRunSummaryToChannel: async () => undefined }));

function host(): AutomationTerminalRunHost {
  return {
    events: { emitRunChanged: vi.fn(), emitRunTerminal: vi.fn(), emitScheduleDeactivated: vi.fn(), emitChanged: vi.fn() },
    store: {
      markDeliveryStarted: vi.fn(() => true),
      recordRunOutcome: vi.fn(() => ({ automation: null, autoDisabled: false, enteredGrace: false })),
      delete: vi.fn(async () => ({ runningInstanceIds: [] })),
    },
    retryScheduler: null, now: () => 1, isOneTimeRun: () => false, notifyAutoDisabled: vi.fn(), notifyInGrace: vi.fn(),
    emitAutomationState: vi.fn(), untrackInstances: vi.fn(), promotePendingIfAny: async () => undefined, baseRetryDelayMs: 1,
  } as unknown as AutomationTerminalRunHost;
}

function run(outcome: AutomationRun['outcome']): AutomationRun {
  return { id: 'run-1', automationId: 'job-1', status: 'succeeded', outcome, attempt: 1, maxAttempts: 1,
    configSnapshot: { action: { prompt: 'Check', preCheck: { kind: 'folder', target: '/repo' } }, destination: { kind: 'newInstance' } } } as unknown as AutomationRun;
}

describe('a check capture and a run stopped at its token limit', () => {
  beforeEach(() => { checkStore.promotePending.mockClear(); checkStore.clearPending.mockClear(); });

  it('a partial run does not move the check baseline and its pending capture is cleared', () => {
    handleTerminalRun(host(), run('partial'));
    expect(checkStore.promotePending).not.toHaveBeenCalled();
    expect(checkStore.clearPending).toHaveBeenCalledWith('run-1');
  });

  it('an ordinary succeeded run still promotes its capture', () => {
    handleTerminalRun(host(), run('changed'));
    expect(checkStore.promotePending).toHaveBeenCalledWith('run-1');
    expect(checkStore.clearPending).not.toHaveBeenCalled();
  });
});
