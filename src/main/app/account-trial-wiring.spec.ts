import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  userData: '',
  profiles: [] as Array<{ provider: string; id: string; label: string; automationPolicy: string }>,
  createInstanceWithMessage: vi.fn(),
  cleanups: [] as Array<() => void | Promise<void>>,
  liveMessages: [] as unknown[],
  history: { entries: [] as Array<{ id: string; originalInstanceId: string }>, conversations: {} as Record<string, unknown[]> },
}));

vi.mock('electron', () => ({ app: { getPath: () => h.userData } }));
vi.mock('../providers/account-pool/provider-account-store', () => ({
  getProviderAccountStore: () => ({
    getProfile: (provider: string, id: string) => h.profiles.find((p) => p.provider === provider && p.id === id) ?? null,
    updateProfile: (provider: string, id: string, input: { automationPolicy: string }) => {
      const target = h.profiles.find((p) => p.provider === provider && p.id === id)!;
      target.automationPolicy = input.automationPolicy;
    },
  }),
}));
vi.mock('../ipc/handlers/instance-create-with-message', () => ({ createInstanceWithMessage: h.createInstanceWithMessage }));
vi.mock('../history/complete-instance-messages', () => ({ getCompleteInstanceMessages: async () => h.liveMessages }));
vi.mock('../history/history-manager', () => ({
  getHistoryManager: () => ({
    getEntries: () => h.history.entries,
    loadConversation: async (id: string) => (h.history.conversations[id] ? { messages: h.history.conversations[id] } : null),
  }),
}));
vi.mock('../util/cleanup-registry', () => ({ registerCleanup: (fn: () => void | Promise<void>) => { h.cleanups.push(fn); return () => undefined; } }));

import { startAccountTrial } from './account-trial-wiring';

type FakeInstance = {
  status: string; workingDirectory?: string; readyPromise?: Promise<void>;
  totalTokensUsed?: number; contextUsage?: { cumulativeTokens?: number; inputTokens?: number; outputTokens?: number };
};
function manager(instances: Record<string, FakeInstance>) {
  return {
    getInstance: (id: string) => instances[id],
    terminateInstance: vi.fn(async (id: string) => { delete instances[id]; }),
    sendInput: vi.fn(async (_id: string, _message: string, _attachments?: unknown, _options?: { beforeProviderDispatch?: () => void }): Promise<void> => undefined),
  };
}

describe('startAccountTrial', () => {
  beforeEach(() => {
    h.userData = fs.mkdtempSync(path.join(os.tmpdir(), 'aio-trial-wiring-'));
    h.profiles = [{ provider: 'claude', id: 'legacy', label: 'ClaudeSUAS', automationPolicy: 'disabled' }];
    h.createInstanceWithMessage.mockReset();
    h.cleanups.length = 0;
    h.liveMessages = [];
    h.history = { entries: [], conversations: {} };
  });
  afterEach(() => fs.rmSync(h.userData, { recursive: true, force: true }));

  it('starts the chat on the named account in the caller\'s folder and stops it on release', async () => {
    const instances: Record<string, FakeInstance> = { owner: { status: 'idle', workingDirectory: '/work/trial' } };
    const im = manager(instances);
    h.createInstanceWithMessage.mockImplementation(async () => {
      instances['arm-1'] = { status: 'busy', readyPromise: Promise.resolve() };
      return { success: true, data: { id: 'arm-1' } };
    });
    const trial = await startAccountTrial(im as never);
    const { leaseId } = trial.reserve('owner', { profiles: [{ provider: 'claude', profileId: 'legacy' }] });
    expect(h.profiles[0]?.automationPolicy).toBe('manual-only');

    await expect(trial.startSession('owner', { leaseId, provider: 'claude', profileId: 'legacy', prompt: 'go', name: 'arm A' }))
      .resolves.toEqual({ instanceId: 'arm-1', leaseId });
    expect(h.createInstanceWithMessage).toHaveBeenCalledWith(
      im, { message: 'go', provider: 'claude', accountProfileId: 'legacy', displayName: 'arm A' }, '/work/trial', undefined,
    );

    const receipt = await trial.release('owner', leaseId);
    expect(receipt.sessions).toEqual([{ instanceId: 'arm-1', stopped: true }]);
    expect(im.terminateInstance).toHaveBeenCalledWith('arm-1');
    expect(h.profiles[0]?.automationPolicy).toBe('disabled');
  });

  it('asks for a folder when the caller has none, and surfaces a refused route', async () => {
    const trial = await startAccountTrial(manager({ owner: { status: 'idle' } }) as never);
    const { leaseId } = trial.reserve('owner', { profiles: [{ provider: 'claude', profileId: 'legacy' }] });
    await expect(trial.startSession('owner', { leaseId, provider: 'claude', profileId: 'legacy', prompt: 'go' })).rejects.toThrow(/Pass workingDirectory/);
    h.createInstanceWithMessage.mockRejectedValue(new Error('The ClaudeSUAS account is not signed in.'));
    await expect(trial.startSession('owner', { leaseId, provider: 'claude', profileId: 'legacy', prompt: 'go', workingDirectory: '/w' }))
      .rejects.toThrow(/not signed in/);
    expect(trial.status('owner').leases).toHaveLength(1);
  });

  it('turns a refused account route, which only fails in the background start, into an error and stops that session', async () => {
    const instances: Record<string, FakeInstance> = { owner: { status: 'idle', workingDirectory: '/w' } };
    const im = manager(instances);
    h.createInstanceWithMessage.mockImplementation(async () => {
      const readyPromise = Promise.reject(new Error('The ClaudeSUAS account is not signed in.'));
      readyPromise.catch(() => undefined);
      instances['arm-1'] = { status: 'failed', readyPromise };
      return { success: true, data: { id: 'arm-1' } };
    });
    const trial = await startAccountTrial(im as never);
    const { leaseId } = trial.reserve('owner', { profiles: [{ provider: 'claude', profileId: 'legacy' }] });
    await expect(trial.startSession('owner', { leaseId, provider: 'claude', profileId: 'legacy', prompt: 'go' }))
      .rejects.toThrow(/could not start on that account: The ClaudeSUAS account is not signed in/);
    expect(im.terminateInstance).toHaveBeenCalledWith('arm-1');
    const status = trial.status('owner');
    expect(status.leases[0]?.sessionIds).toEqual([]);
    expect(h.profiles[0]?.automationPolicy).toBe('manual-only');
  });

  it('also refuses a session that finished starting already marked failed', async () => {
    const instances: Record<string, FakeInstance> = { owner: { status: 'idle', workingDirectory: '/w' } };
    const im = manager(instances);
    h.createInstanceWithMessage.mockImplementation(async () => {
      instances['arm-1'] = { status: 'failed' };
      return { success: true, data: { id: 'arm-1' } };
    });
    const trial = await startAccountTrial(im as never);
    const { leaseId } = trial.reserve('owner', { profiles: [{ provider: 'claude', profileId: 'legacy' }] });
    await expect(trial.startSession('owner', { leaseId, provider: 'claude', profileId: 'legacy', prompt: 'go' })).rejects.toThrow(/failed while starting/);
    expect(im.terminateInstance).toHaveBeenCalledWith('arm-1');
  });

  describe('a long first turn', () => {
    afterEach(() => vi.useRealTimers());

    function longTurn(instances: Record<string, FakeInstance>, settleAfterMs: number) {
      h.createInstanceWithMessage.mockImplementation(async () => {
        // Like Codex and OpenCode: the process is up (status leaves 'initializing') at once, but readyPromise only
        // settles when the first turn ends.
        const readyPromise = new Promise<void>((resolve) => setTimeout(resolve, settleAfterMs));
        instances['arm-1'] = { status: 'initializing', readyPromise };
        setTimeout(() => { instances['arm-1']!.status = 'busy'; }, 1_000);
        return { success: true, data: { id: 'arm-1' } };
      });
    }

    it('returns once the CLI is up and does not stop a session that is only busy', async () => {
      vi.useFakeTimers();
      const instances: Record<string, FakeInstance> = { owner: { status: 'idle', workingDirectory: '/w' } };
      const im = manager(instances);
      longTurn(instances, 200_000);
      const trial = await startAccountTrial(im as never);
      const { leaseId } = trial.reserve('owner', { profiles: [{ provider: 'claude', profileId: 'legacy' }] });
      const started = trial.startSession('owner', { leaseId, provider: 'claude', profileId: 'legacy', prompt: 'sleep 170' });
      await vi.advanceTimersByTimeAsync(2_000);
      await expect(started).resolves.toEqual({ instanceId: 'arm-1', leaseId });
      await vi.advanceTimersByTimeAsync(210_000);
      expect(im.terminateInstance).not.toHaveBeenCalled();
      expect(instances['arm-1']?.status).toBe('busy');
      expect(trial.status('owner').leases[0]?.sessionIds).toEqual(['arm-1']);
    });

    it('still gives up on, and stops, a session stuck in initializing past the start limit', async () => {
      vi.useFakeTimers();
      const instances: Record<string, FakeInstance> = { owner: { status: 'idle', workingDirectory: '/w' } };
      const im = manager(instances);
      h.createInstanceWithMessage.mockImplementation(async () => {
        instances['arm-1'] = { status: 'initializing', readyPromise: new Promise<void>(() => undefined) };
        return { success: true, data: { id: 'arm-1' } };
      });
      const trial = await startAccountTrial(im as never);
      const { leaseId } = trial.reserve('owner', { profiles: [{ provider: 'claude', profileId: 'legacy' }] });
      const started = trial.startSession('owner', { leaseId, provider: 'claude', profileId: 'legacy', prompt: 'go' });
      const assertion = expect(started).rejects.toThrow(/did not start within 120 seconds/);
      await vi.advanceTimersByTimeAsync(121_000);
      await assertion;
      expect(im.terminateInstance).toHaveBeenCalledWith('arm-1');
    });

    it('reports a refusal that fails the background start while the status is still initializing', async () => {
      vi.useFakeTimers();
      const instances: Record<string, FakeInstance> = { owner: { status: 'idle', workingDirectory: '/w' } };
      const im = manager(instances);
      h.createInstanceWithMessage.mockImplementation(async () => {
        const readyPromise = new Promise<void>((_, reject) => setTimeout(() => reject(new Error('not signed in')), 500));
        readyPromise.catch(() => undefined);
        instances['arm-1'] = { status: 'initializing', readyPromise };
        return { success: true, data: { id: 'arm-1' } };
      });
      const trial = await startAccountTrial(im as never);
      const { leaseId } = trial.reserve('owner', { profiles: [{ provider: 'claude', profileId: 'legacy' }] });
      const started = trial.startSession('owner', { leaseId, provider: 'claude', profileId: 'legacy', prompt: 'go' });
      const assertion = expect(started).rejects.toThrow(/could not start on that account: not signed in/);
      await vi.advanceTimersByTimeAsync(1_000);
      await assertion;
      expect(im.terminateInstance).toHaveBeenCalledWith('arm-1');
    });
  });

  describe('read and stop', () => {
    const msg = (id: string, type: string, content: string, timestamp: number, metadata?: Record<string, unknown>) => ({ id, type, content, timestamp, ...(metadata ? { metadata } : {}) });

    async function started(instances: Record<string, FakeInstance>) {
      const im = manager(instances);
      h.createInstanceWithMessage.mockImplementation(async () => {
        instances['arm-1'] = { status: 'busy', totalTokensUsed: 900, contextUsage: { cumulativeTokens: 1200, inputTokens: 800, outputTokens: 100 }, readyPromise: Promise.resolve() };
        return { success: true, data: { id: 'arm-1' } };
      });
      const trial = await startAccountTrial(im as never);
      const { leaseId } = trial.reserve('owner', { profiles: [{ provider: 'claude', profileId: 'legacy' }] });
      await trial.startSession('owner', { leaseId, provider: 'claude', profileId: 'legacy', prompt: 'go' });
      return { im, trial, leaseId };
    }

    it('reads a live trial session: messages, tool activity, paging, status and token counts', async () => {
      const instances: Record<string, FakeInstance> = { owner: { status: 'idle', workingDirectory: '/w' } };
      const { trial, leaseId } = await started(instances);
      h.liveMessages = [
        msg('1', 'user', 'do the task', 1),
        msg('2', 'tool_use', 'Read', 2, { name: 'Read', input: { file_path: '/w/notes.md' } }),
        msg('3', 'assistant', 'done', 3),
      ];
      const messages = await trial.readSession('owner', { leaseId, instanceId: 'arm-1' });
      expect(messages).toMatchObject({
        leaseId, instanceId: 'arm-1', status: 'busy', totalItems: 2,
        tokens: { totalTokensUsed: 900, cumulativeTokens: 1200, inputTokens: 800, outputTokens: 100 },
      });
      expect(messages.items.map((item) => item.role)).toEqual(['assistant', 'user']);
      const activity = await trial.readSession('owner', { leaseId, instanceId: 'arm-1', view: 'activity', limit: 2 });
      expect(activity.items.map((item) => item.text)).toEqual(['done', 'Read: {"file_path":"/w/notes.md"}']);
      expect(activity.olderCursor).toBe(1);
      const older = await trial.readSession('owner', { leaseId, instanceId: 'arm-1', view: 'activity', cursor: activity.olderCursor! });
      expect(older.items.map((item) => item.text)).toEqual(['do the task']);
    });

    it('stops one session and then reads its saved transcript from history, which reports it has ended', async () => {
      const instances: Record<string, FakeInstance> = { owner: { status: 'idle', workingDirectory: '/w' } };
      const { im, trial, leaseId } = await started(instances);
      await expect(trial.stopSession('owner', { leaseId, instanceId: 'arm-1' })).resolves.toEqual({ leaseId, instanceId: 'arm-1', stopped: true });
      expect(im.terminateInstance).toHaveBeenCalledWith('arm-1');
      expect(h.profiles[0]?.automationPolicy).toBe('manual-only');

      await expect(trial.readSession('owner', { leaseId, instanceId: 'arm-1' })).rejects.toThrow(/transcript was not saved/);
      h.history.entries = [{ id: 'hist-9', originalInstanceId: 'arm-1' }, { id: 'hist-8', originalInstanceId: 'other' }];
      h.history.conversations['hist-9'] = [msg('1', 'assistant', 'final answer', 5)];
      const page = await trial.readSession('owner', { leaseId, instanceId: 'arm-1' });
      expect(page).toMatchObject({ status: 'ended', tokens: null, totalItems: 1 });
      expect(page.items[0]?.text).toBe('final answer');
    });

    it('never reads or stops a session outside the lease, even one that is live in the app', async () => {
      const instances: Record<string, FakeInstance> = { owner: { status: 'idle', workingDirectory: '/w' }, production: { status: 'busy' } };
      const { im, trial, leaseId } = await started(instances);
      h.liveMessages = [msg('1', 'user', 'private', 1)];
      await expect(trial.readSession('owner', { leaseId, instanceId: 'production' })).rejects.toThrow(/was started by trial lease/);
      await expect(trial.stopSession('owner', { leaseId, instanceId: 'production' })).rejects.toThrow(/was started by trial lease/);
      await expect(trial.readSession('owner', { leaseId, instanceId: 'owner' })).rejects.toThrow(/was started by trial lease/);
      expect(im.terminateInstance).not.toHaveBeenCalled();
    });

    it('release still stops a session that was already stopped without error', async () => {
      const instances: Record<string, FakeInstance> = { owner: { status: 'idle', workingDirectory: '/w' } };
      const { trial, leaseId } = await started(instances);
      await trial.stopSession('owner', { leaseId, instanceId: 'arm-1' });
      const receipt = await trial.release('owner', leaseId);
      expect(receipt.sessions).toEqual([{ instanceId: 'arm-1', stopped: true }]);
      expect(h.profiles[0]?.automationPolicy).toBe('disabled');
    });
  });

  describe('send', () => {
    async function started(instances: Record<string, FakeInstance>) {
      const im = manager(instances);
      h.createInstanceWithMessage.mockImplementation(async () => {
        instances['arm-1'] = { status: 'idle', readyPromise: Promise.resolve() };
        return { success: true, data: { id: 'arm-1' } };
      });
      const trial = await startAccountTrial(im as never);
      const { leaseId } = trial.reserve('owner', { profiles: [{ provider: 'claude', profileId: 'legacy' }] });
      await trial.startSession('owner', { leaseId, provider: 'claude', profileId: 'legacy', prompt: 'go' });
      return { im, trial, leaseId };
    }

    it('hands the message to the normal send path as the session\'s next user message and returns on acceptance', async () => {
      const instances: Record<string, FakeInstance> = { owner: { status: 'idle', workingDirectory: '/w' } };
      const { im, trial, leaseId } = await started(instances);
      await expect(trial.sendMessage('owner', { leaseId, instanceId: 'arm-1', message: 'Reply with the single word CONTINUED' }))
        .resolves.toEqual({ leaseId, instanceId: 'arm-1', accepted: true });
      expect(im.sendInput).toHaveBeenCalledTimes(1);
      expect(im.sendInput).toHaveBeenCalledWith('arm-1', 'Reply with the single word CONTINUED', undefined, expect.objectContaining({ beforeProviderDispatch: expect.any(Function) }));
    });

    it('returns once the message is handed to the provider, without waiting for the turn the provider then runs', async () => {
      const instances: Record<string, FakeInstance> = { owner: { status: 'idle', workingDirectory: '/w' } };
      const { im, trial, leaseId } = await started(instances);
      let finishTurn: () => void = () => undefined;
      im.sendInput.mockImplementation((_id: string, _message: string, _attachments: unknown, options?: { beforeProviderDispatch?: () => void }) => {
        instances['arm-1']!.status = 'busy';
        options?.beforeProviderDispatch?.();
        return new Promise<void>((resolve) => { finishTurn = resolve; });
      });
      await expect(trial.sendMessage('owner', { leaseId, instanceId: 'arm-1', message: 'go on' })).resolves.toMatchObject({ accepted: true });
      finishTurn();
    });

    it('does not report a failure after the hand-over as a refusal', async () => {
      const instances: Record<string, FakeInstance> = { owner: { status: 'idle', workingDirectory: '/w' } };
      const { im, trial, leaseId } = await started(instances);
      im.sendInput.mockImplementation(async (_id: string, _message: string, _attachments: unknown, options?: { beforeProviderDispatch?: () => void }) => {
        options?.beforeProviderDispatch?.();
        throw new Error('turn failed later');
      });
      await expect(trial.sendMessage('owner', { leaseId, instanceId: 'arm-1', message: 'go on' })).resolves.toMatchObject({ accepted: true });
    });

    it('returns when a send finishes without reaching the provider hand-over', async () => {
      const instances: Record<string, FakeInstance> = { owner: { status: 'idle', workingDirectory: '/w' } };
      const { trial, leaseId } = await started(instances);
      await expect(trial.sendMessage('owner', { leaseId, instanceId: 'arm-1', message: 'go on' })).resolves.toMatchObject({ accepted: true });
    });

    it('passes a busy session straight to the normal send path and shows its refusal, with no queue of its own', async () => {
      const instances: Record<string, FakeInstance> = { owner: { status: 'idle', workingDirectory: '/w' } };
      const { im, trial, leaseId } = await started(instances);
      instances['arm-1']!.status = 'busy';
      im.sendInput.mockRejectedValueOnce(new Error('Codex app-server runtime already has an active turn'));
      await expect(trial.sendMessage('owner', { leaseId, instanceId: 'arm-1', message: 'go on' })).rejects.toThrow(/already has an active turn/);
      im.sendInput.mockResolvedValueOnce(undefined);
      await expect(trial.sendMessage('owner', { leaseId, instanceId: 'arm-1', message: 'go on' })).resolves.toMatchObject({ accepted: true });
      expect(im.sendInput).toHaveBeenCalledTimes(2);
    });

    it('refuses a stopped session and one that has gone, without sending', async () => {
      const instances: Record<string, FakeInstance> = { owner: { status: 'idle', workingDirectory: '/w' } };
      const { im, trial, leaseId } = await started(instances);
      await trial.stopSession('owner', { leaseId, instanceId: 'arm-1' });
      await expect(trial.sendMessage('owner', { leaseId, instanceId: 'arm-1', message: 'x' })).rejects.toThrow(/has stopped/);
      instances['arm-1'] = { status: 'terminated' };
      await expect(trial.sendMessage('owner', { leaseId, instanceId: 'arm-1', message: 'x' })).rejects.toThrow(/has stopped/);
      instances['arm-1'] = { status: 'failed' };
      await expect(trial.sendMessage('owner', { leaseId, instanceId: 'arm-1', message: 'x' })).rejects.toThrow(/has stopped/);
      expect(im.sendInput).not.toHaveBeenCalled();
    });

    it('never sends to a session outside the lease, even one that is live in the app, or to the caller itself', async () => {
      const instances: Record<string, FakeInstance> = { owner: { status: 'idle', workingDirectory: '/w' }, production: { status: 'idle' } };
      const { im, trial, leaseId } = await started(instances);
      await expect(trial.sendMessage('owner', { leaseId, instanceId: 'production', message: 'x' })).rejects.toThrow(/was started by trial lease/);
      await expect(trial.sendMessage('owner', { leaseId, instanceId: 'owner', message: 'x' })).rejects.toThrow(/was started by trial lease/);
      expect(im.sendInput).not.toHaveBeenCalled();
    });

    it('refuses once the lease has been released', async () => {
      const instances: Record<string, FakeInstance> = { owner: { status: 'idle', workingDirectory: '/w' } };
      const { im, trial, leaseId } = await started(instances);
      await trial.release('owner', leaseId);
      await expect(trial.sendMessage('owner', { leaseId, instanceId: 'arm-1', message: 'x' })).rejects.toThrow(/No active trial lease/);
      expect(im.sendInput).not.toHaveBeenCalled();
    });
  });

  it('ends leases a crashed run left behind, before serving any call', async () => {
    const first = await startAccountTrial(manager({ owner: { status: 'idle' } }) as never);
    first.reserve('owner', { profiles: [{ provider: 'claude', profileId: 'legacy' }] });
    expect(h.profiles[0]?.automationPolicy).toBe('manual-only');
    const second = await startAccountTrial(manager({}) as never);
    expect(h.profiles[0]?.automationPolicy).toBe('disabled');
    expect(second.status('owner').leases).toEqual([]);
  });

  it('puts policies back at shutdown', async () => {
    const trial = await startAccountTrial(manager({ owner: { status: 'idle' } }) as never);
    trial.reserve('owner', { profiles: [{ provider: 'claude', profileId: 'legacy' }] });
    for (const cleanup of h.cleanups) await cleanup();
    expect(h.profiles[0]?.automationPolicy).toBe('disabled');
  });
});
