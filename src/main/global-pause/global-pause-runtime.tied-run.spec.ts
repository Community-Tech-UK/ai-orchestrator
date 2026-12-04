import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GlobalPauseEntry } from '@contracts/schemas/global-pause';
import type { AutomationRun } from '../../shared/types/automation.types';
import type { InstanceManager } from '../instance/instance-manager';
import { createGlobalPauseRuntime } from './global-pause-runtime';
import { ACCOUNT_TIED_REVIVAL_REFUSAL } from '../session/account-tied-revival-refusal';

const deps = vi.hoisted(() => ({
  revive: vi.fn(),
  stopRun: vi.fn(() => true),
  resumeRun: vi.fn(),
  getRun: vi.fn(),
}));
vi.mock('../session/session-revival-service', () => ({ SessionRevivalService: class { revive = deps.revive; } }));
vi.mock('../automations', () => ({
  getAutomationRunner: () => ({ stopRun: deps.stopRun, resumeRunForGlobalPause: deps.resumeRun }),
  getAutomationStore: () => ({ getRun: deps.getRun }),
}));

function entry(): GlobalPauseEntry {
  return { id: 'entry', kind: 'automation-run', targetId: 'run-1', displayName: 'Job', workspace: '/tmp', provider: 'claude',
    originalInstanceId: null, historyThreadId: null, providerSessionId: null, wasBusy: true,
    noteText: '', noteKind: 'basic', state: 'ready', voidReason: null, createdAt: 1, updatedAt: 1 } as unknown as GlobalPauseEntry;
}
function run(accountProfileId?: string): AutomationRun {
  return { id: 'run-1', status: 'running', instanceId: 'job-session', loopRunId: null,
    configSnapshot: { destination: { kind: 'newSession' }, action: { prompt: 'Work the ticket', ...(accountProfileId ? { accountProfileId } : {}) } } } as unknown as AutomationRun;
}
function runtime() {
  const sendInput = vi.fn(async () => undefined);
  const manager = { getInstance: () => undefined, getAllInstances: () => [], sendInput };
  return { runtime: createGlobalPauseRuntime(manager as unknown as InstanceManager), sendInput };
}

describe('Resume everything and a job Harness runs on one account', () => {
  afterEach(() => { vi.clearAllMocks(); });

  it('ends a tied run as failed with the plain reason, and reopens no session', async () => {
    deps.getRun.mockReturnValue(run('acct-2'));
    const { runtime: rt, sendInput } = runtime();
    await rt.resumeEngine(entry());
    expect(deps.stopRun).toHaveBeenCalledWith('run-1', ACCOUNT_TIED_REVIVAL_REFUSAL);
    expect(deps.revive).not.toHaveBeenCalled();
    expect(deps.resumeRun).not.toHaveBeenCalled();
    expect(sendInput).not.toHaveBeenCalled();
  });

  it('still reopens an ordinary scheduled run and sends the brief again', async () => {
    deps.getRun.mockReturnValue(run());
    deps.revive.mockResolvedValue({ status: 'revived', instanceId: 'revived-1', restoreMode: 'native-resume' });
    const { runtime: rt, sendInput } = runtime();
    await rt.resumeEngine(entry());
    expect(deps.stopRun).not.toHaveBeenCalled();
    expect(deps.revive).toHaveBeenCalledWith(expect.objectContaining({ instanceId: 'job-session', reason: 'global-pause-resume' }));
    expect(deps.resumeRun).toHaveBeenCalledWith('run-1', 'revived-1');
    expect(sendInput).toHaveBeenCalledTimes(1);
  });
});
