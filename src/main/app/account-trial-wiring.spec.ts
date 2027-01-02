import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDefaultAgent } from '../../shared/types/agent.types';
import type { Instance, InstanceCreateConfig } from '../../shared/types/instance.types';
import { getHiddenAutomationSessionIds } from '../../shared/utils/hidden-automation-sessions';
import { buildInstanceRecord } from '../instance/lifecycle/instance-create-builder';
import { claimSessionOwnership } from '../instance/session-ownership';
import { isOperatorSession } from '../mobile-gateway/mobile-gateway-session-visibility';
import { archivedAtOnClose } from '../history/history-archive-state';

import { useSqliteTemplate } from '../db/sqlite-template.test-helpers';
import { GlobalPauseService } from '../global-pause/global-pause-service';
import { GlobalPauseStore } from '../global-pause/global-pause-store';
import { createMigrationsTable, createTables, runMigrations } from '../persistence/rlm/rlm-schema';
import { createInitialUserMessage } from '../instance/lifecycle/initial-user-message';
import { sessionsNamedByPerson } from '../session/session-transcript-reader';

const h = vi.hoisted(() => ({
  userData: '',
  profiles: [] as { provider: string; id: string; label: string; automationPolicy: string }[],
  codexProfiles: [] as (Record<string, unknown> & { id: string })[],
  createInstance: vi.fn(),
  cleanups: [] as (() => void | Promise<void>)[],
  liveMessages: [] as unknown[],
  history: { entries: [] as { id: string; originalInstanceId: string }[], conversations: {} as Record<string, unknown[]> },
  run: { status: 'running', kind: 'livetests', config: {} } as { status: string; kind: string; config: Record<string, unknown> },
  repairItems: [] as string[],
}));

vi.mock('electron', () => ({ app: { getPath: () => h.userData } }));
vi.mock('../providers/account-pool/provider-account-store', () => ({
  getProviderAccountStore: () => ({
    getProfile: (provider: string, id: string) => (provider === 'codex' ? h.codexProfiles : h.profiles)
      .find((p) => (p as { provider?: string }).provider === provider && p.id === id) ?? null,
    updateProfile: (provider: string, id: string, input: { automationPolicy: string }) => {
      const target = h.profiles.find((p) => p.provider === provider && p.id === id)!;
      target.automationPolicy = input.automationPolicy;
    },
    listProfiles: () => h.codexProfiles,
    createProfile: (input: Record<string, unknown>) => {
      const profile = { ...input, id: `fixture-${h.codexProfiles.length}`, enabled: true, isLegacy: false };
      h.codexProfiles.push(profile);
      return profile;
    },
    removeProfile: (_provider: string, id: string) => {
      h.codexProfiles = h.codexProfiles.filter((p) => p.id !== id);
    },
  }),
}));
vi.mock('../plan-queue/plan-queue-coordinator', () => ({
  getPlanQueueCoordinator: () => ({
    getRun: () => h.run,
    store: { capabilities: { forRepairItem: (itemId: string) => (h.repairItems.includes(itemId) ? { id: 'repair-1' } : undefined) } },
  }),
}));
vi.mock('../providers/account-pool/codex-test-profile-home', () => ({
  codexTestProfileHasSignIn: () => false,
  existingCodexTestProfileHome: () => null,
}));
vi.mock('../providers/account-pool/provider-account-binding-service', () => ({
  getProviderAccountBindingService: () => ({ invalidate: () => undefined }),
}));
vi.mock('../history/complete-instance-messages', () => ({ getCompleteInstanceMessages: async () => h.liveMessages }));
vi.mock('../history/history-manager', () => ({
  getHistoryManager: () => ({
    getEntries: () => h.history.entries,
    loadConversation: async (id: string) => (h.history.conversations[id] ? { messages: h.history.conversations[id] } : null),
  }),
}));
vi.mock('../util/cleanup-registry', () => ({ registerCleanup: (fn: () => void | Promise<void>) => { h.cleanups.push(fn); return () => undefined; } }));

import { startAccountTrial, startCodexTestProfile } from './account-trial-wiring';

interface FakeInstance {
  id?: string; sessionOriginId?: string; provider?: string; accountProfileId?: string;
  status: string; workingDirectory?: string; readyPromise?: Promise<void>;
  totalTokensUsed?: number; contextUsage?: { cumulativeTokens?: number; inputTokens?: number; outputTokens?: number };
}
function manager(instances: Record<string, FakeInstance>) {
  return {
    createInstance: h.createInstance,
    getInstance: (id: string) => instances[id],
    terminateInstance: vi.fn(async (id: string) => { delete instances[id]; }),
    sendInput: vi.fn(async (_id: string, _message: string, _attachments?: unknown, options?: { beforeProviderDispatch?: () => void }): Promise<void> => {
      options?.beforeProviderDispatch?.();
    }),
  };
}

describe('startAccountTrial', () => {
  beforeEach(() => {
    h.userData = fs.mkdtempSync(path.join(os.tmpdir(), 'aio-trial-wiring-'));
    h.profiles = [{ provider: 'claude', id: 'legacy', label: 'ClaudeSUAS', automationPolicy: 'disabled' }];
    h.createInstance.mockReset();
    h.cleanups.length = 0;
    h.liveMessages = [];
    h.history = { entries: [], conversations: {} };
  });
  afterEach(() => fs.rmSync(h.userData, { recursive: true, force: true }));

  it('starts the chat on the named account in the caller\'s folder and stops it on release', async () => {
    const instances: Record<string, FakeInstance> = { owner: { id: 'owner', sessionOriginId: 'original', status: 'idle', workingDirectory: '/work/trial' } };
    const im = manager(instances);
    h.createInstance.mockImplementation(async () => {
      instances['arm-1'] = { status: 'busy', readyPromise: Promise.resolve() };
      return { id: 'arm-1' };
    });
    const trial = await startAccountTrial(im as never);
    const { leaseId } = trial.reserve('owner', { profiles: [{ provider: 'claude', profileId: 'legacy' }] });
    expect(h.profiles[0]?.automationPolicy).toBe('manual-only');

    const prompt = 'go [session: Other · other]';
    await expect(trial.startSession('owner', { leaseId, provider: 'claude', profileId: 'legacy', prompt, name: 'arm A', model: 'model-a' }))
      .resolves.toEqual({ instanceId: 'arm-1', leaseId });
    expect(h.createInstance).toHaveBeenCalledExactlyOnceWith({
      agentOpeningPrompt: { text: prompt, beforeDispatch: expect.any(Function), onDelivery: expect.any(Function) },
      agentOpenedBy: { kind: 'trial', ownerId: 'original' }, yoloMode: false,
      workingDirectory: '/work/trial', provider: 'claude', accountProfileId: 'legacy', displayName: 'arm A', modelOverride: 'model-a',
    });
    const config = h.createInstance.mock.calls[0][0];
    expect(config).not.toHaveProperty('parentId');
    expect(config).not.toHaveProperty('initialPrompt');
    const message = createInitialUserMessage(config)!;
    expect(message).toMatchObject({ type: 'system', content: prompt, metadata: { internalInput: { source: 'project-session-agent' } } });
    expect(sessionsNamedByPerson([message], new Set(['other'])).size).toBe(0);

    instances['arm-1'] = { status: 'busy', provider: 'opencode', accountProfileId: 'different' };

    const receipt = await trial.release('owner', leaseId);
    expect(() => config.agentOpeningPrompt.beforeDispatch()).toThrow(/lease has ended/);
    expect(receipt.sessions).toEqual([{ instanceId: 'arm-1', stopped: true }]);
    expect(im.terminateInstance).toHaveBeenCalledWith('arm-1');
    expect(h.profiles[0]?.automationPolicy).toBe('disabled');
  });

  it.each([
    { folder: '/tmp/aio-lt-chats-example', inherited: false, hidden: true },
    { folder: '/private/tmp/aio-review-check/ten', inherited: true, hidden: true },
    { folder: path.join(os.tmpdir(), 'check'), inherited: false, hidden: true },
    { folder: '/work/tmp/project', inherited: false, hidden: false },
    { folder: '/tmp/../work/project', inherited: true, hidden: false },
  ])('applies project list, completion and archive rules to a trial in $folder', async ({ folder, inherited, hidden }) => {
    const instances: Record<string, FakeInstance> = {
      owner: { id: 'owner', status: 'idle', workingDirectory: inherited ? folder : '/work/project' },
    };
    const im = manager(instances);
    let session!: Instance;
    h.createInstance.mockImplementation(async (config: InstanceCreateConfig) => {
      session = buildInstanceRecord(config, getDefaultAgent(), { defaultYoloMode: false, getParent: () => undefined });
      claimSessionOwnership(session, config, () => undefined);
      session.status = 'busy';
      instances[session.id] = session;
      return session;
    });
    const trial = await startAccountTrial(im as never);
    const { leaseId } = trial.reserve('owner', { profiles: [{ provider: 'claude', profileId: 'legacy' }] });
    try {
      await trial.startSession('owner', { leaseId, provider: 'claude', profileId: 'legacy', prompt: 'Check',
        ...(!inherited ? { workingDirectory: folder } : {}) });
      const listed = () => !getHiddenAutomationSessionIds([session], false, null).has(session.id);
      expect(listed()).toBe(!hidden);
      session.status = 'idle';
      expect(listed()).toBe(!hidden);
      expect(isOperatorSession(session)).toBe(!hidden);
      expect(Boolean(archivedAtOnClose(folder, '/profile', session))).toBe(hidden);
      session.status = 'waiting_for_permission';
      expect(listed()).toBe(true);
      expect(archivedAtOnClose(folder, '/profile', session)).toBeUndefined();
      session.status = 'error';
      expect(listed()).toBe(true);
      expect(Boolean(archivedAtOnClose(folder, '/profile', session))).toBe(hidden);
      session.metadata = { ...session.metadata, automationRevealed: true };
      expect(archivedAtOnClose(folder, '/profile', session)).toBeUndefined();
      session.status = 'idle';
      expect(isOperatorSession(session)).toBe(true);
      expect(listed()).toBe(true);
    } finally {
      for (const cleanup of h.cleanups) await cleanup();
    }
  });

  it('asks for a folder when the caller has none, and surfaces a refused route', async () => {
    const trial = await startAccountTrial(manager({ owner: { status: 'idle' } }) as never);
    const { leaseId } = trial.reserve('owner', { profiles: [{ provider: 'claude', profileId: 'legacy' }] });
    await expect(trial.startSession('owner', { leaseId, provider: 'claude', profileId: 'legacy', prompt: 'go' })).rejects.toThrow(/Pass workingDirectory/);
    h.createInstance.mockRejectedValue(new Error('The ClaudeSUAS account is not signed in.'));
    await expect(trial.startSession('owner', { leaseId, provider: 'claude', profileId: 'legacy', prompt: 'go', workingDirectory: '/w' }))
      .rejects.toThrow(/not signed in/);
    expect(trial.status('owner').leases).toHaveLength(1);
  });

  it('turns a refused account route, which only fails in the background start, into an error and stops that session', async () => {
    const instances: Record<string, FakeInstance> = { owner: { status: 'idle', workingDirectory: '/w' } };
    const im = manager(instances);
    h.createInstance.mockImplementation(async () => {
      const readyPromise = Promise.reject(new Error('The ClaudeSUAS account is not signed in.'));
      readyPromise.catch(() => undefined);
      instances['arm-1'] = { status: 'failed', readyPromise };
      return { id: 'arm-1' };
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

  it('stops a trial whose opening failed to dispatch even if the session reached idle', async () => {
    const instances: Record<string, FakeInstance> = { owner: { status: 'idle', workingDirectory: '/w' } };
    const im = manager(instances);
    h.createInstance.mockImplementation(async config => {
      instances['arm-1'] = { status: 'idle' };
      config.agentOpeningPrompt.onDelivery('failed');
      return { id: 'arm-1' };
    });
    const trial = await startAccountTrial(im as never);
    const { leaseId } = trial.reserve('owner', { profiles: [{ provider: 'claude', profileId: 'legacy' }] });
    await expect(trial.startSession('owner', { leaseId, provider: 'claude', profileId: 'legacy', prompt: 'go' }))
      .rejects.toThrow(/opening prompt/);
    expect(im.terminateInstance).toHaveBeenCalledWith('arm-1');
    expect(trial.status('owner').leases[0]?.sessionIds).toEqual([]);
  });

  it('also refuses a session that finished starting already marked failed', async () => {
    const instances: Record<string, FakeInstance> = { owner: { status: 'idle', workingDirectory: '/w' } };
    const im = manager(instances);
    h.createInstance.mockImplementation(async () => {
      instances['arm-1'] = { status: 'failed' };
      return { id: 'arm-1' };
    });
    const trial = await startAccountTrial(im as never);
    const { leaseId } = trial.reserve('owner', { profiles: [{ provider: 'claude', profileId: 'legacy' }] });
    await expect(trial.startSession('owner', { leaseId, provider: 'claude', profileId: 'legacy', prompt: 'go' })).rejects.toThrow(/failed while starting/);
    expect(im.terminateInstance).toHaveBeenCalledWith('arm-1');
  });

  describe('a long first turn', () => {
    afterEach(() => vi.useRealTimers());

    function longTurn(instances: Record<string, FakeInstance>, settleAfterMs: number) {
      h.createInstance.mockImplementation(async () => {
        // Like Codex and OpenCode: the process is up (status leaves 'initializing') at once, but readyPromise only
        // settles when the first turn ends.
        const readyPromise = new Promise<void>((resolve) => setTimeout(resolve, settleAfterMs));
        instances['arm-1'] = { status: 'initializing', readyPromise };
        setTimeout(() => { instances['arm-1']!.status = 'busy'; }, 1_000);
        return { id: 'arm-1' };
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
      h.createInstance.mockImplementation(async () => {
        instances['arm-1'] = { status: 'initializing', readyPromise: new Promise<void>(() => undefined) };
        return { id: 'arm-1' };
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
      h.createInstance.mockImplementation(async () => {
        const readyPromise = new Promise<void>((_, reject) => setTimeout(() => reject(new Error('not signed in')), 500));
        readyPromise.catch(() => undefined);
        instances['arm-1'] = { status: 'initializing', readyPromise };
        return { id: 'arm-1' };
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
      h.createInstance.mockImplementation(async () => {
        instances['arm-1'] = { status: 'busy', totalTokensUsed: 900, contextUsage: { cumulativeTokens: 1200, inputTokens: 800, outputTokens: 100 }, readyPromise: Promise.resolve() };
        return { id: 'arm-1' };
      });
      const trial = await startAccountTrial(im as never);
      const { leaseId } = trial.reserve('owner', { profiles: [{ provider: 'claude', profileId: 'legacy' }] });
      await trial.startSession('owner', { leaseId, provider: 'claude', profileId: 'legacy', prompt: 'go' });
      return { im, trial, leaseId };
    }

    const template = useSqliteTemplate(db => {
      createTables(db);
      createMigrationsTable(db);
      runMigrations(db);
    });
    it.each(['release', 'shutdown', 'crash'])('keeps the paused trial closed after %s while resuming its owner', async ending => {
      const instances: Record<string, FakeInstance> = { owner: { status: 'idle', workingDirectory: '/w' } };
      const { im, trial, leaseId } = await started(instances);
      const db = template.open();
      const resumeSession = vi.fn(async () => 'owner');
      const interruptSession = vi.fn(async () => true);
      const boot = () => {
        const pause = GlobalPauseService.getInstance({
          store: new GlobalPauseStore(db), setAdmissionPhase: vi.fn(),
          runtime: {
            sessions: () => Object.keys(instances).map(id => ({
              id, displayName: id, busy: true, lastRequest: '', lastReply: '', helperReplies: [],
            })),
            engines: async () => [], pauseEngines: vi.fn(), stopHelpers: vi.fn(), interruptSession,
            collectNote: vi.fn(), resumeSession, resumeEngine: vi.fn(), level: () => 1,
          },
        });
        pause.bootstrap();
        return pause;
      };
      try {
        const pause = boot();
        await pause.pauseForRestart({ withNotes: false });
        expect(interruptSession).toHaveBeenCalledTimes(2);
        expect(pause.holdsAutomaticInput('arm-1')).toBe(true);
        if (ending === 'release') await trial.release('owner', leaseId);
        else {
          pause.beginShutdown();
          pause.shutdown();
          delete instances['arm-1'];
          if (ending === 'shutdown') for (const cleanup of h.cleanups) await cleanup();
          GlobalPauseService._resetForTesting();
          boot();
          await startAccountTrial(im as never);
        }
        await GlobalPauseService.getInstance().resume();
        expect(resumeSession).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ targetId: 'owner' }));
        expect(h.profiles[0]?.automationPolicy).toBe('disabled');
      } finally {
        GlobalPauseService._resetForTesting();
        db.close();
      }
    });

    it('recovers the trial by session ID after a provider and account change', async () => {
      const instances: Record<string, FakeInstance> = { owner: { status: 'idle', workingDirectory: '/w' } };
      const { im } = await started(instances);
      instances['arm-1'] = { status: 'idle', provider: 'opencode', accountProfileId: 'different' };
      const restarted = await startAccountTrial(im as never);
      expect(im.terminateInstance).toHaveBeenCalledExactlyOnceWith('arm-1');
      expect(h.profiles[0]?.automationPolicy).toBe('disabled');
      expect(restarted.status('owner').leases).toEqual([]);
    });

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
      h.createInstance.mockImplementation(async () => {
        instances['arm-1'] = { status: 'idle', readyPromise: Promise.resolve() };
        return { id: 'arm-1' };
      });
      const trial = await startAccountTrial(im as never);
      const { leaseId } = trial.reserve('owner', { profiles: [{ provider: 'claude', profileId: 'legacy' }] });
      await trial.startSession('owner', { leaseId, provider: 'claude', profileId: 'legacy', prompt: 'go' });
      return { im, trial, leaseId };
    }

    it('hands the message to the normal send path as agent input and returns on acceptance', async () => {
      const instances: Record<string, FakeInstance> = { owner: { status: 'idle', workingDirectory: '/w' } };
      const { im, trial, leaseId } = await started(instances);
      await expect(trial.sendMessage('owner', { leaseId, instanceId: 'arm-1', message: 'Reply with the single word CONTINUED' }))
        .resolves.toEqual({ leaseId, instanceId: 'arm-1', accepted: true });
      expect(im.sendInput).toHaveBeenCalledTimes(1);
      expect(im.sendInput).toHaveBeenCalledWith('arm-1', 'Reply with the single word CONTINUED', undefined, {
        internalSource: 'project-session-agent', automatedInput: true,
        beforeProviderDispatch: expect.any(Function), assertProviderDispatchCurrent: expect.any(Function),
      });
    });

    it('checks the trial again before a delayed send reaches the provider', async () => {
      const instances: Record<string, FakeInstance> = { owner: { status: 'idle', workingDirectory: '/w' } };
      const { im, trial, leaseId } = await started(instances);
      im.sendInput.mockImplementation(async (_id, _message, _attachments, options) => {
        await trial.release('owner', leaseId);
        options?.beforeProviderDispatch?.();
      });
      await expect(trial.sendMessage('owner', { leaseId, instanceId: 'arm-1', message: 'go on' })).rejects.toThrow(/lease has ended/);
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

    it('warns against duplicate sends when a limit holds the message before hand-over', async () => {
      const instances: Record<string, FakeInstance> = { owner: { status: 'idle', workingDirectory: '/w' } };
      const { im, trial, leaseId } = await started(instances);
      im.sendInput.mockResolvedValueOnce(undefined);
      await expect(trial.sendMessage('owner', { leaseId, instanceId: 'arm-1', message: 'go on' })).rejects.toThrow(/before sending again/);
    });

    it('passes a busy session straight to the normal send path and shows its refusal, with no queue of its own', async () => {
      const instances: Record<string, FakeInstance> = { owner: { status: 'idle', workingDirectory: '/w' } };
      const { im, trial, leaseId } = await started(instances);
      instances['arm-1']!.status = 'busy';
      im.sendInput.mockRejectedValueOnce(new Error('Codex app-server runtime already has an active turn'));
      await expect(trial.sendMessage('owner', { leaseId, instanceId: 'arm-1', message: 'go on' })).rejects.toThrow(/already has an active turn/);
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

  it('ends a lease once its owner is replaced by edit-and-resend', async () => {
    vi.useFakeTimers();
    try {
      const instances: Record<string, FakeInstance> = { owner: { status: 'idle' } };
      const trial = await startAccountTrial(manager(instances) as never);
      trial.reserve('owner', { profiles: [{ provider: 'claude', profileId: 'legacy' }] });
      instances['owner']!.status = 'superseded';
      await vi.advanceTimersByTimeAsync(30_000);
      expect(h.profiles[0]?.automationPolicy).toBe('disabled');
    } finally {
      vi.useRealTimers();
    }
  });

  it('puts policies back at shutdown', async () => {
    const trial = await startAccountTrial(manager({ owner: { status: 'idle' } }) as never);
    trial.reserve('owner', { profiles: [{ provider: 'claude', profileId: 'legacy' }] });
    for (const cleanup of h.cleanups) await cleanup();
    expect(h.profiles[0]?.automationPolicy).toBe('disabled');
  });
});

describe('startCodexTestProfile', () => {
  beforeEach(() => {
    h.userData = fs.mkdtempSync(path.join(os.tmpdir(), 'aio-fixture-wiring-'));
    h.codexProfiles = [{ provider: 'codex', id: 'default', label: 'Codex', enabled: true, isLegacy: true }];
    h.cleanups.length = 0;
    h.run = { status: 'running', kind: 'livetests', config: {} };
    h.repairItems = [];
  });
  afterEach(async () => {
    for (const cleanup of h.cleanups) await cleanup();
    fs.rmSync(h.userData, { recursive: true, force: true });
  });

  const worker = (status: string) => ({
    status,
    metadata: { planQueueRole: 'worker', planQueueRunId: 'run-1', planQueueItemId: 'item-1' },
  });

  it('lets a later session of the item take over a fixture whose owner was replaced by edit-and-resend', async () => {
    const instances: Record<string, ReturnType<typeof worker>> = { first: worker('idle'), second: worker('idle') };
    const im = { getInstance: (id: string) => instances[id], getAllInstances: () => [] };
    const service = (await startCodexTestProfile(im as never))!;
    const { fixtureId } = service.create('first', {});
    expect(service.status('second').fixtures[0]).toMatchObject({ fixtureId, ownedByYou: false, ownerGone: false });
    expect(() => service.claim('second', fixtureId)).toThrow('can be claimed');

    // Edit-and-resend keeps the replaced session's record, marked superseded, with its CLI stopped.
    instances['first']!.status = 'superseded';
    expect(service.status('second').fixtures[0]).toMatchObject({ ownerGone: true });
    expect(service.claim('second', fixtureId)).toMatchObject({ fixtureId, ownedByYou: true, ownerGone: false });
  });

  it('serves the worker of a plans item that a repair was linked to, and only that item', async () => {
    h.run = { status: 'running', kind: 'plans', config: {} };
    const other = { status: 'idle', metadata: { planQueueRole: 'worker', planQueueRunId: 'run-1', planQueueItemId: 'item-2' } };
    const instances: Record<string, { status: string; metadata: Record<string, unknown> }> = { first: worker('idle'), other };
    const im = { getInstance: (id: string) => instances[id], getAllInstances: () => [] };
    const service = (await startCodexTestProfile(im as never))!;
    expect(() => service.status('first')).toThrow('live-test workers and checkers');

    h.repairItems = ['item-1'];
    expect(service.status('first').fixtures).toEqual([]);
    expect(() => service.status('other')).toThrow('live-test workers and checkers');
  });

  // The replaced session keeps its record, its account and its status until it becomes terminated.
  const usingSession = (status: string, profileId: string) => ({ provider: 'codex', accountProfileId: profileId, status });

  it('removes a fixture whose only user is a session replaced by edit-and-resend, but not one a live session uses', async () => {
    const instances: Record<string, ReturnType<typeof worker>> = { first: worker('idle'), second: worker('idle') };
    const all: ReturnType<typeof usingSession>[] = [];
    const im = { getInstance: (id: string) => instances[id], getAllInstances: () => all };
    const service = (await startCodexTestProfile(im as never))!;
    const { fixtureId, profile } = service.create('first', {});

    all.push(usingSession('idle', profile.profileId));
    await expect(service.remove('first', fixtureId)).rejects.toThrow('A running session is using this test profile');

    all[0]!.status = 'superseded';
    instances['first']!.status = 'superseded';
    service.claim('second', fixtureId);
    await expect(service.remove('second', fixtureId)).resolves.toMatchObject({ fixtureId, reason: 'removed', profileRemoved: true });
    expect(h.codexProfiles.some((p) => p.id === profile.profileId)).toBe(false);
  });

  it('lets an expired fixture go when the session using it was replaced by edit-and-resend', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const instances: Record<string, ReturnType<typeof worker>> = { first: worker('idle') };
      const all: ReturnType<typeof usingSession>[] = [];
      const im = { getInstance: (id: string) => instances[id], getAllInstances: () => all };
      const { profile } = (await startCodexTestProfile(im as never))!.create('first', { ttlMinutes: 1 });
      all.push(usingSession('superseded', profile.profileId));
      instances['first']!.status = 'superseded';

      // The next start's sweep finds the fixture due.
      vi.setSystemTime(Date.now() + 2 * 60_000);
      const restarted = (await startCodexTestProfile(im as never))!;
      expect(restarted.status('first').fixtures).toEqual([]);
      expect(h.codexProfiles.some((p) => p.id === profile.profileId)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
