import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  attachProviderRoutes: vi.fn(),
  createAdapter: vi.fn(),
  recordModelCall: vi.fn(),
}));
vi.mock('./lifecycle/provider-route-preflight', () => ({ attachProviderRoutes: mocks.attachProviderRoutes }));
vi.mock('../providers/provider-runtime-service', () => ({ getProviderRuntimeService: () => ({ createAdapter: mocks.createAdapter }) }));
vi.mock('../core/system/model-call-recorder', () => ({ recordModelCall: mocks.recordModelCall }));

import { requestCopilotTitle, type CopilotTitledInstance } from './copilot-title-source';
import { _resetContainedExecutionScopingForTesting, setInstanceContainedExecution } from './lifecycle/contained-execution-scoping';
import { _resetHardenedModeScopingForTesting, setInstanceHardened } from './lifecycle/hardened-mode-scoping';
import { _resetLinearRunScopingForTesting, setInstanceLinearRun } from './lifecycle/linear-run-session-scoping';

function oneShot(reply: () => Promise<{ content: string }>) {
  return { sendMessage: vi.fn((_message: { content: string }) => reply()), terminate: vi.fn(async () => undefined) };
}

describe('requestCopilotTitle', () => {
  let instance: CopilotTitledInstance;
  const getInstance = () => instance;

  beforeEach(() => {
    vi.clearAllMocks();
    _resetHardenedModeScopingForTesting();
    _resetLinearRunScopingForTesting();
    _resetContainedExecutionScopingForTesting();
    instance = { status: 'busy', copilotAccountProfileId: 'work-seat' };
    mocks.attachProviderRoutes.mockImplementation(async (_cli, options, _origin, extra: { persistedProfileId: string }) => ({
      ...options, copilotAccountRoute: { profileId: extra.persistedProfileId, host: 'github.com' },
    }));
  });

  it('asks Copilot on the session\'s own account with the auto model, from an empty folder, then closes it', async () => {
    const adapter = oneShot(async () => ({ content: 'EBRD export retry fix' }));
    mocks.createAdapter.mockReturnValue(adapter);

    expect(await requestCopilotTitle(getInstance, 'one', 'MON-1 fix the export retry')).toBe('EBRD export retry fix');

    expect(mocks.attachProviderRoutes).toHaveBeenCalledWith('copilot',
      expect.objectContaining({ workingDirectory: tmpdir(), model: 'auto' }),
      'interactive', { persistedProfileId: 'work-seat', instanceId: 'one' });
    expect(mocks.createAdapter).toHaveBeenCalledWith({ cliType: 'copilot', options: expect.objectContaining({
      model: 'auto', copilotAccountRoute: expect.objectContaining({ profileId: 'work-seat' }) }) });
    expect(adapter.sendMessage.mock.calls[0]?.[0].content).toContain('MON-1 fix the export retry');
    expect(adapter.terminate).toHaveBeenCalledOnce();
    expect(mocks.recordModelCall).toHaveBeenCalledWith(expect.objectContaining({
      purpose: 'helper', taskType: 'aux:titleGeneration', provider: 'copilot', model: 'auto',
      instanceId: 'one', outcome: 'success' }));
  });

  it.each([
    ['hardened', () => setInstanceHardened('one', true)],
    ['working on a Linear ticket', () => setInstanceLinearRun('one', true)],
    ['contained', () => setInstanceContainedExecution('one', true)],
  ])('leaves a %s session\'s text out of an unrestricted Copilot request', async (_kind, restrict) => {
    restrict();
    mocks.createAdapter.mockReturnValue(oneShot(async () => ({ content: 'Should not be asked' })));
    expect(await requestCopilotTitle(getInstance, 'one', 'x')).toBeNull();
    expect(mocks.attachProviderRoutes).not.toHaveBeenCalled();
    expect(mocks.createAdapter).not.toHaveBeenCalled();
  });

  it('sends nothing when the account cannot be routed', async () => {
    mocks.attachProviderRoutes.mockRejectedValueOnce(new Error('profile missing'));
    expect(await requestCopilotTitle(getInstance, 'one', 'x')).toBeNull();
    expect(mocks.createAdapter).not.toHaveBeenCalled();
    expect(mocks.recordModelCall).not.toHaveBeenCalled();
  });

  it('never runs on an account other than the session\'s', async () => {
    mocks.attachProviderRoutes.mockImplementationOnce(async (_cli, options) => ({
      ...options, copilotAccountRoute: { profileId: 'personal' } }));
    expect(await requestCopilotTitle(getInstance, 'one', 'x')).toBeNull();
    expect(mocks.createAdapter).not.toHaveBeenCalled();
  });

  it('treats a limit notice or a failed request as no title, and still closes the process', async () => {
    const notice = oneShot(async () => ({ content: 'You have exceeded your monthly quota. Try again later.' }));
    mocks.createAdapter.mockReturnValueOnce(notice);
    expect(await requestCopilotTitle(getInstance, 'one', 'x')).toBeNull();
    expect(notice.terminate).toHaveBeenCalledOnce();

    const failing = oneShot(async () => { throw new Error('boom'); });
    mocks.createAdapter.mockReturnValueOnce(failing);
    expect(await requestCopilotTitle(getInstance, 'one', 'x')).toBeNull();
    expect(failing.terminate).toHaveBeenCalledOnce();
    expect(mocks.recordModelCall).toHaveBeenLastCalledWith(expect.objectContaining({ outcome: 'error' }));
  });

  describe('waiting for the session\'s account', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it('waits until the account is stamped on the session', async () => {
      instance = { status: 'initializing' };
      mocks.createAdapter.mockReturnValue(oneShot(async () => ({ content: 'Late name' })));
      const pending = requestCopilotTitle(getInstance, 'one', 'x');
      await vi.advanceTimersByTimeAsync(3_000);
      expect(mocks.attachProviderRoutes).not.toHaveBeenCalled();
      instance = { ...instance, copilotAccountProfileId: 'work-seat' };
      await vi.advanceTimersByTimeAsync(1_000);
      expect(await pending).toBe('Late name');
    });

    it('cuts a stalled request off after a minute and closes the process', async () => {
      const stalled = oneShot(() => new Promise<never>(() => undefined));
      mocks.createAdapter.mockReturnValue(stalled);
      const pending = requestCopilotTitle(getInstance, 'one', 'x');
      await vi.advanceTimersByTimeAsync(59_000);
      expect(stalled.terminate).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(2_000);
      expect(await pending).toBeNull();
      expect(stalled.terminate).toHaveBeenCalledOnce();
      expect(mocks.recordModelCall).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'error' }));
    });

    it('gives up on a rename, an ended session or the wait limit', async () => {
      instance = { status: 'initializing' };
      const renamed = requestCopilotTitle(getInstance, 'one', 'x');
      instance = { ...instance, isRenamed: true };
      await vi.advanceTimersByTimeAsync(1_000);
      expect(await renamed).toBeNull();

      instance = { status: 'terminated', copilotAccountProfileId: 'work-seat' };
      expect(await requestCopilotTitle(getInstance, 'one', 'x')).toBeNull();

      instance = { status: 'initializing' };
      const stuck = requestCopilotTitle(getInstance, 'one', 'x');
      await vi.advanceTimersByTimeAsync(70_000);
      expect(await stuck).toBeNull();
      expect(mocks.attachProviderRoutes).not.toHaveBeenCalled();
    });
  });
});
