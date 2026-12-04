import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GlobalPauseEntry } from '@contracts/schemas/global-pause';
import type { AutomationRun } from '../../shared/types/automation.types';
import type { InstanceManager } from '../instance/instance-manager';
import { createGlobalPauseRuntime } from './global-pause-runtime';
import { ACCOUNT_TIED_REVIVAL_REFUSAL } from '../session/account-tied-revival-refusal';
import { TIED_JOB_NOT_STARTED_REASON } from '../automations/automation-account-tied';

const deps = vi.hoisted(() => ({
  revive: vi.fn(),
  stopRun: vi.fn(() => true),
  resumeRun: vi.fn(),
  resumePending: vi.fn(async () => undefined),
  getRun: vi.fn(),
}));
vi.mock('../session/session-revival-service', () => ({ SessionRevivalService: class { revive = deps.revive; } }));
vi.mock('../automations', () => ({
  getAutomationRunner: () => ({ stopRun: deps.stopRun, resumeRunForGlobalPause: deps.resumeRun, resumePendingRunForGlobalPause: deps.resumePending }),
  getAutomationStore: () => ({ getRun: deps.getRun }),
}));

function entry(): GlobalPauseEntry {
  return { id: 'entry', kind: 'automation-run', targetId: 'run-1', displayName: 'Job', workspace: '/tmp', provider: 'claude',
    originalInstanceId: null, historyThreadId: null, providerSessionId: null, wasBusy: true,
    noteText: '', noteKind: 'basic', state: 'ready', voidReason: null, createdAt: 1, updatedAt: 1 } as unknown as GlobalPauseEntry;
}
function run(accountProfileId?: string, instanceId: string | null = 'job-session'): AutomationRun {
  return { id: 'run-1', status: 'running', instanceId, loopRunId: null,
    configSnapshot: { destination: { kind: 'newSession' }, action: { prompt: 'Work the ticket', ...(accountProfileId ? { accountProfileId } : {}) } } } as unknown as AutomationRun;
}
function runtime(open: Record<string, { accountTied?: boolean }> = {}) {
  const sendInput = vi.fn(async () => undefined);
  const manager = { getInstance: (id: string) => open[id], getAllInstances: () => [], sendInput };
  return { runtime: createGlobalPauseRuntime(manager as unknown as InstanceManager), sendInput };
}

describe('Resume everything and a job Harness runs on one account', () => {
  afterEach(() => { vi.clearAllMocks(); });

  it('ends a tied run whose session is gone as failed with the plain reason, and rebuilds nothing from History', async () => {
    deps.getRun.mockReturnValue(run('acct-2'));
    deps.revive.mockResolvedValue({ status: 'failed', failureCode: 'target_not_live' });
    const { runtime: rt, sendInput } = runtime();
    await rt.resumeEngine(entry());
    expect(deps.revive).toHaveBeenCalledWith(expect.objectContaining({ instanceId: 'job-session', reviveIfArchived: false }));
    expect(deps.stopRun).toHaveBeenCalledWith('run-1', ACCOUNT_TIED_REVIVAL_REFUSAL);
    expect(deps.resumeRun).not.toHaveBeenCalled();
    expect(sendInput).not.toHaveBeenCalled();
  });

  it('lets a tied run carry on in its own session when that session is still open', async () => {
    deps.getRun.mockReturnValue(run('acct-2'));
    deps.revive.mockResolvedValue({ status: 'live', instanceId: 'job-session' });
    const { runtime: rt, sendInput } = runtime({ 'job-session': { accountTied: true } });
    await rt.resumeEngine(entry());
    expect(deps.revive).toHaveBeenCalledWith(expect.objectContaining({ instanceId: 'job-session', reviveIfArchived: false }));
    expect(deps.stopRun).not.toHaveBeenCalled();
    expect(deps.resumeRun).toHaveBeenCalledWith('run-1', 'job-session');
    expect(sendInput).toHaveBeenCalledTimes(1);
    expect(sendInput).toHaveBeenCalledWith('job-session', expect.any(String), undefined, expect.objectContaining({ internalSource: 'global-pause-resume' }));
  });

  it.each<{ name: string; live: string; open: Record<string, { accountTied?: boolean }> }>([
    { name: 'another open copy of the conversation', live: 'james-copy', open: { 'job-session': { accountTied: true }, 'james-copy': {} } },
    { name: 'its own session after it lost the mark', live: 'job-session', open: { 'job-session': {} } },
  ])('stops a tied run instead of carrying it on in $name', async ({ live, open }) => {
    deps.getRun.mockReturnValue(run('acct-2'));
    deps.revive.mockResolvedValue({ status: 'live', instanceId: live });
    const { runtime: rt, sendInput } = runtime(open);
    await rt.resumeEngine(entry());
    expect(deps.stopRun).toHaveBeenCalledWith('run-1', ACCOUNT_TIED_REVIVAL_REFUSAL);
    expect(deps.resumeRun).not.toHaveBeenCalled();
    expect(sendInput).not.toHaveBeenCalled();
  });

  it('stops a tied run that never got a session instead of starting it, so its start rules are judged again', async () => {
    deps.getRun.mockReturnValue(run('acct-2', null));
    const { runtime: rt, sendInput } = runtime();
    await rt.resumeEngine(entry());
    expect(deps.stopRun).toHaveBeenCalledWith('run-1', TIED_JOB_NOT_STARTED_REASON);
    expect(deps.resumePending).not.toHaveBeenCalled();
    expect(deps.revive).not.toHaveBeenCalled();
    expect(sendInput).not.toHaveBeenCalled();
  });

  it('still starts an ordinary run that never got a session', async () => {
    deps.getRun.mockReturnValue(run(undefined, null));
    const { runtime: rt } = runtime();
    await rt.resumeEngine(entry());
    expect(deps.resumePending).toHaveBeenCalledWith('run-1');
    expect(deps.stopRun).not.toHaveBeenCalled();
  });

  it('still reopens an ordinary scheduled run and sends the brief again', async () => {
    deps.getRun.mockReturnValue(run());
    deps.revive.mockResolvedValue({ status: 'revived', instanceId: 'revived-1', restoreMode: 'native-resume' });
    const { runtime: rt, sendInput } = runtime();
    await rt.resumeEngine(entry());
    expect(deps.stopRun).not.toHaveBeenCalled();
    expect(deps.revive).toHaveBeenCalledWith(expect.objectContaining({ instanceId: 'job-session', reviveIfArchived: true, reason: 'global-pause-resume' }));
    expect(deps.resumeRun).toHaveBeenCalledWith('run-1', 'revived-1');
    expect(sendInput).toHaveBeenCalledTimes(1);
  });
});
