import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConversationData } from '../../../shared/types/history.types';

const { mockSettings } = vi.hoisted(() => ({
  mockSettings: { sessionHandoffStateEnabled: false },
}));
vi.mock('../../core/config/settings-manager', () => ({
  getSettingsManager: () => ({ getAll: () => mockSettings }),
}));
import type { Instance, OutputMessage } from '../../../shared/types/instance.types';
import type { InstanceManager } from '../../instance/instance-manager';
import {
  HistoryRestoreCoordinator,
  HistoryRestoreError,
} from '../history-restore-coordinator';
import {
  _resetMainProcessStallProfilerForTesting,
  installMainProcessStallProfiler,
} from '../../runtime/main-process-stall-profiler';
import { getLogger } from '../../logging/logger';

function message(id: string, type: OutputMessage['type'], content: string): OutputMessage {
  return {
    id,
    type,
    content,
    timestamp: Date.now(),
  } as OutputMessage;
}

function conversation(overrides: Partial<ConversationData['entry']> = {}): ConversationData {
  return {
    entry: {
      id: 'entry-1',
      displayName: 'Original thread',
      createdAt: Date.now() - 10_000,
      endedAt: Date.now() - 1_000,
      workingDirectory: '/repo',
      messageCount: 3,
      firstUserMessage: 'Review auth.ts',
      lastUserMessage: 'Continue',
      status: 'completed',
      originalInstanceId: 'old-instance',
      parentId: null,
      sessionId: 'native-session',
      historyThreadId: 'history-thread',
      provider: 'claude',
      ...overrides,
    },
    messages: [
      message('u1', 'user', 'Review auth.ts'),
      message('a1', 'assistant', 'Findings'),
      message('u2', 'user', 'Continue'),
    ],
  };
}

function makeInstance(overrides: Partial<Instance> = {}): Instance {
  return {
    id: 'instance-1',
    displayName: 'Restored',
    historyThreadId: 'history-thread',
    status: 'idle',
    contextUsage: { used: 0, total: 200_000, percentage: 0 },
    outputBuffer: [],
    readyPromise: Promise.resolve(),
    ...overrides,
  } as Instance;
}

describe('HistoryRestoreCoordinator', () => {
  const loadConversation = vi.fn();
  const markNativeResumeFailed = vi.fn();
  const storeMessages = vi.fn();
  const deleteInstance = vi.fn();
  const createInstance = vi.fn();
  const getInstance = vi.fn();
  const terminateInstance = vi.fn();
  const queueContinuityPreamble = vi.fn();

  let coordinator: HistoryRestoreCoordinator;
  let manager: InstanceManager;

  beforeEach(() => {
    vi.clearAllMocks();
    loadConversation.mockResolvedValue(conversation());
    storeMessages.mockResolvedValue(undefined);
    deleteInstance.mockResolvedValue(undefined);
    createInstance.mockImplementation(async (config: { initialOutputBuffer?: OutputMessage[]; sessionId?: string; historyThreadId?: string }) =>
      makeInstance({
        id: config.sessionId === 'fork-session' ? 'fork-instance' : 'fallback-instance',
        historyThreadId: config.historyThreadId ?? 'history-thread',
        outputBuffer: config.initialOutputBuffer ?? [],
      }),
    );
    getInstance.mockImplementation((id: string) =>
      id === 'native-instance'
        ? makeInstance({ id: 'native-instance', status: 'idle' })
        : undefined,
    );

    manager = {
      createInstance,
      getInstance,
      terminateInstance,
      queueContinuityPreamble,
    } as unknown as InstanceManager;

    coordinator = new HistoryRestoreCoordinator({
      history: () => ({
        loadConversation,
        markNativeResumeFailed,
      }),
      outputStorage: () => ({
        storeMessages,
        deleteInstance,
      }),
      isRemoteNodeReachable: () => true,
      postSpawnTimeoutMs: 0,
      pollIntervalMs: 1,
    });
  });

  it('replays onto a different account instead of resuming the other account\'s session', async () => {
    loadConversation.mockResolvedValue(conversation({
      provider: 'codex',
      accountProfileId: 'codexsuas-1',
    }));

    const result = await coordinator.restore(manager, 'entry-1', { accountProfileId: 'codexcomtech-1' });

    expect(result.restoreMode).toBe('replay-fallback');
    expect(createInstance).toHaveBeenCalledTimes(1);
    const config = createInstance.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(config['resume']).toBeUndefined();
    expect(config['sessionId']).toBeUndefined();
    expect(config['accountProfileId']).toBe('codexcomtech-1');
  });

  it('starts a main-process profile when a restore begins, so a freeze straight after it can be traced (LT-1415)', async () => {
    const captureProfile = vi.fn(() => new Promise<never>(() => undefined));
    installMainProcessStallProfiler({ outputDir: '/nonexistent', captureProfile });
    try {
      await coordinator.restore(manager, 'entry-1', { forceFallback: true });
      await coordinator.restore(manager, 'entry-1', { forceFallback: true });
      expect(captureProfile).toHaveBeenCalledTimes(1); // one capture covers the burst
    } finally {
      _resetMainProcessStallProfilerForTesting();
    }
  });

  it('logs when each restore starts and how it ends, the lines the restore live check is timed from (LT-1415)', async () => {
    const info = vi.spyOn(getLogger('HistoryRestoreCoordinator'), 'info');
    try {
      await coordinator.restore(manager, 'entry-1', { forceFallback: true });
      loadConversation.mockResolvedValueOnce(null);
      await expect(coordinator.restore(manager, 'entry-2')).rejects.toBeInstanceOf(HistoryRestoreError);

      const lines = info.mock.calls
        .filter(([message]) => String(message).startsWith('History restore '))
        .map(([message, data]) => [message, (data as { entryId: string }).entryId]);
      expect(lines).toEqual([
        ['History restore started', 'entry-1'],
        ['History restore complete', 'entry-1'],
        ['History restore started', 'entry-2'],
        ['History restore failed', 'entry-2'],
      ]);
      expect(info).toHaveBeenCalledWith('History restore failed', expect.objectContaining({ code: 'HISTORY_NOT_FOUND' }));
    } finally {
      info.mockRestore();
    }
  });

  it('tells the profiler when each restore starts and finishes, even when it fails (LT-1415)', async () => {
    const profiler = installMainProcessStallProfiler({
      outputDir: '/nonexistent',
      captureProfile: () => new Promise<never>(() => undefined),
    });
    const started = vi.spyOn(profiler, 'noteHistoryRestoreStarted');
    const finished = vi.spyOn(profiler, 'noteHistoryRestoreFinished');
    loadConversation.mockResolvedValueOnce(null);
    try {
      await expect(coordinator.restore(manager, 'entry-1')).rejects.toBeInstanceOf(HistoryRestoreError);
      expect(started).toHaveBeenCalledTimes(1);
      expect(finished).toHaveBeenCalledTimes(1);
      expect(started.mock.invocationCallOrder[0]).toBeLessThan(finished.mock.invocationCallOrder[0]);
    } finally {
      _resetMainProcessStallProfilerForTesting();
    }
  });

  it('pins an explicitly chosen account when native resume falls through to replay', async () => {
    loadConversation.mockResolvedValue(conversation({ accountProfileId: 'codexsuas-1' }));

    await coordinator.restore(manager, 'entry-1', { accountProfileId: 'codexsuas-1' });

    const configs = createInstance.mock.calls.map((call) => call[0] as Record<string, unknown>);
    expect(configs[0]).toMatchObject({ resume: true, accountProfileId: 'codexsuas-1', sessionId: 'native-session' });
    expect(configs.at(-1)?.['accountProfileId']).toBe('codexsuas-1');
  });

  it.each([true, false])('reopens in the permission mode it is asked for, on both rungs (yoloMode=%s) (LT-1331)', async (yoloMode) => {
    await coordinator.restore(manager, 'entry-1', { yoloMode });
    await coordinator.restore(manager, 'entry-1', { yoloMode, forceFallback: true });
    // The first restore tries a native resume and falls through to replay, so there are at least two creations.
    const modes = createInstance.mock.calls.map((call) => (call[0] as Record<string, unknown>)['yoloMode']);
    expect(modes.length).toBeGreaterThanOrEqual(2);
    expect(modes.every((mode) => mode === yoloMode)).toBe(true);
  });

  it('leaves the permission mode to the default when none is asked for', async () => {
    await coordinator.restore(manager, 'entry-1', {});
    expect(createInstance.mock.calls[0][0]).not.toHaveProperty('yoloMode');
  });

  it('forces replay fallback without attempting native resume', async () => {
    const result = await coordinator.restore(manager, 'entry-1', { forceFallback: true });

    expect(result.restoreMode).toBe('replay-fallback');
    expect(result.instanceId).toBe('fallback-instance');
    expect(createInstance).toHaveBeenCalledTimes(1);
    const config = createInstance.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(config).toMatchObject({
      historyThreadId: 'history-thread',
    });
    expect(config['resume']).toBeUndefined();
    expect(config['sessionId']).toBeUndefined();
    expect(config['computerUseMode']).toBeUndefined();
    expect(config['initialOutputBuffer']).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'u1' }),
    ]));
    expect(markNativeResumeFailed).not.toHaveBeenCalled();
    expect(queueContinuityPreamble).toHaveBeenCalledWith('fallback-instance', expect.any(String));
  });

  it('starts a session that never got going afresh, with no resume attempt and no restore notice', async () => {
    // An automation refused before its first turn: the archive holds only the refusal.
    const refusal = message('e1', 'error', 'This session could not start.');
    loadConversation.mockResolvedValue({ ...conversation({ messageCount: 1, firstUserMessage: '', lastUserMessage: '' }), messages: [refusal] });

    const result = await coordinator.restore(manager, 'entry-1');

    expect(createInstance).toHaveBeenCalledTimes(1);
    const config = createInstance.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(config['resume']).toBeUndefined();
    expect(config['sessionId']).toBeUndefined();
    // Not a recovery, so the window shows no "condensed context" banner.
    expect(result.restoreMode).toBe('fresh');
    expect(result.restoredMessages).toEqual([refusal]);
    expect(markNativeResumeFailed).not.toHaveBeenCalled();
    expect(queueContinuityPreamble).not.toHaveBeenCalled();
  });

  it('starts afresh when the typed first message was refused before the session started', async () => {
    const typed = message('u1', 'user', 'Fix the build');
    const refusal: OutputMessage = { ...message('e1', 'error', 'This session could not start.'), metadata: { source: 'session-start-failed' } };
    loadConversation.mockResolvedValue({ ...conversation(), messages: [typed, refusal] });

    const result = await coordinator.restore(manager, 'entry-1');

    expect(createInstance).toHaveBeenCalledTimes(1);
    const config = createInstance.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(config['resume']).toBeUndefined();
    expect(result.restoreMode).toBe('fresh');
    expect(result.restoredMessages).toEqual([typed, refusal]);
    expect(markNativeResumeFailed).not.toHaveBeenCalled();
    // The refused request must not ride along unseen on the next message.
    expect(queueContinuityPreamble).not.toHaveBeenCalled();
  });

  it('resumes when a message was sent after a refused start', async () => {
    const refusal: OutputMessage = { ...message('e1', 'error', 'This session could not start.'), metadata: { source: 'session-start-failed' } };
    loadConversation.mockResolvedValue({
      ...conversation(),
      messages: [message('u1', 'user', 'Fix the build'), refusal, message('u2', 'user', 'Try again')],
    });

    await coordinator.restore(manager, 'entry-1');

    const config = createInstance.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(config).toMatchObject({ resume: true, sessionId: 'native-session' });
  });

  it('still resumes a session whose only input came from Harness', async () => {
    const prompt: OutputMessage = {
      ...message('s1', 'system', 'Continue the plan'),
      metadata: { internalInput: { actor: 'harness', source: 'async-work-continuation' } },
    };
    loadConversation.mockResolvedValue({ ...conversation(), messages: [prompt] });

    await coordinator.restore(manager, 'entry-1');

    const config = createInstance.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(config).toMatchObject({ resume: true, sessionId: 'native-session' });
  });

  it('forks with new session and history-thread ids', async () => {
    const result = await coordinator.restore(manager, 'entry-1', {
      forkAs: {
        sessionId: 'fork-session',
        historyThreadId: 'fork-thread',
      },
    });

    expect(result).toMatchObject({
      instanceId: 'fork-instance',
      restoreMode: 'replay-fallback',
      sessionId: 'fork-session',
      historyThreadId: 'fork-thread',
    });
    const config = createInstance.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(config).toMatchObject({
      sessionId: 'fork-session',
      historyThreadId: 'fork-thread',
    });
    expect(config['resume']).toBeUndefined();
  });

  it('fails closed when a history source has not backfilled an app-owned identity', async () => {
    loadConversation.mockResolvedValue(conversation({
      historyThreadId: null as unknown as string | undefined,
      sessionId: 'provider-native-collision',
    }));

    await expect(coordinator.restore(manager, 'entry-1', { forceFallback: true }))
      .rejects.toMatchObject({ code: 'HISTORY_IDENTITY_MISSING' });
    expect(createInstance).not.toHaveBeenCalled();
  });

  it('throws a typed error when the history entry is missing', async () => {
    loadConversation.mockResolvedValue(null);

    await expect(coordinator.restore(manager, 'missing')).rejects.toMatchObject({
      code: 'HISTORY_NOT_FOUND',
    } satisfies Partial<HistoryRestoreError>);
  });

  describe('adapter resume proof (B1/B2)', () => {
    it('accepts native resume immediately when adapter confirms same session ID', async () => {
      // Create an instance whose adapter returns a confirmed native resume proof.
      const nativeInstance = makeInstance({ id: 'native-instance', status: 'idle' });
      getInstance.mockImplementation((id: string) =>
        id === 'native-instance' ? nativeInstance : undefined,
      );

      // Provide an adapter with confirmed getResumeAttemptResult via getAdapter.
      const confirmedAdapter = {
        getResumeAttemptResult: () => ({
          source: 'native' as const,
          confirmed: true,
          requestedSessionId: 'native-session',
          actualSessionId: 'native-session',
        }),
      };
      (manager as unknown as Record<string, unknown>)['getAdapter'] = (id: string) =>
        id === 'native-instance' ? confirmedAdapter : undefined;

      createInstance.mockImplementation(
        async (config: { sessionId?: string; historyThreadId?: string }) =>
          makeInstance({
            id: 'native-instance',
            historyThreadId: config.historyThreadId ?? 'history-thread',
          }),
      );

      const result = await coordinator.restore(manager, 'entry-1');

      expect(result.restoreMode).toBe('native-resume');
      const config = createInstance.mock.calls[0]?.[0] as Record<string, unknown>;
      expect(config['computerUseMode']).toBeUndefined();
    });

    it('returns resume-unconfirmed when adapter confirms a different session ID', async () => {
      const nativeInstance = makeInstance({ id: 'native-instance', status: 'idle' });
      getInstance.mockImplementation((id: string) =>
        id === 'native-instance' ? nativeInstance : undefined,
      );

      const mismatchedAdapter = {
        getResumeAttemptResult: () => ({
          source: 'native' as const,
          confirmed: true,
          requestedSessionId: 'native-session',
          actualSessionId: 'wrong-native-session',
        }),
      };
      (manager as unknown as Record<string, unknown>)['getAdapter'] = (id: string) =>
        id === 'native-instance' ? mismatchedAdapter : undefined;

      createInstance.mockImplementation(
        async (config: { sessionId?: string; historyThreadId?: string; initialOutputBuffer?: OutputMessage[] }) =>
          makeInstance({
            id: 'native-instance',
            historyThreadId: config.historyThreadId ?? 'history-thread',
            outputBuffer: config.initialOutputBuffer ?? [],
          }),
      );

      const result = await coordinator.restore(manager, 'entry-1');

      expect(result.restoreMode).toBe('resume-unconfirmed');
      expect(queueContinuityPreamble).toHaveBeenCalledWith('native-instance', expect.any(String));
      // Landing on a different conversation is a disproven resume: the handle
      // is spent, so it is blacklisted even though the rung is not demoted.
      expect(markNativeResumeFailed).toHaveBeenCalledWith('entry-1');
    });

    it('keeps the rung but notices and blacklists when adapter reports fresh-fallback on a live instance', async () => {
      // fresh-fallback means the adapter did NOT attempt native resume, so proof=false.
      // The instance is still alive → coordinator returns resume-unconfirmed (not replay-fallback),
      // because the instance is up and usable even without native resume confirmation.
      // LT-014 (James's call 2026-07-27): the rung is unchanged, but a DISPROVEN
      // resume is no longer silent — the user gets the "could not be restored
      // natively" notice and the spent handle is recorded.
      const aliveInstance = makeInstance({ id: 'fallback-proof-instance', status: 'idle' });
      getInstance.mockImplementation((id: string) =>
        id === 'fallback-proof-instance' ? aliveInstance : undefined,
      );

      const fallbackAdapter = {
        getResumeAttemptResult: () => ({
          source: 'fresh-fallback' as const,
          confirmed: false,
        }),
      };
      (manager as unknown as Record<string, unknown>)['getAdapter'] = (id: string) =>
        id === 'fallback-proof-instance' ? fallbackAdapter : undefined;

      createInstance.mockImplementation(
        async (config: { sessionId?: string; historyThreadId?: string; initialOutputBuffer?: OutputMessage[] }) =>
          makeInstance({
            id: 'fallback-proof-instance',
            historyThreadId: config.historyThreadId ?? 'history-thread',
            outputBuffer: config.initialOutputBuffer ?? [],
          }),
      );

      const result = await coordinator.restore(manager, 'entry-1');

      // Alive + unconfirmed → resume-unconfirmed (proof=false short-circuits the heuristic poll)
      expect(result.restoreMode).toBe('resume-unconfirmed');
      // The handle is spent, so the next restore must skip the native rung.
      expect(markNativeResumeFailed).toHaveBeenCalledWith('entry-1');
      // Exactly one notice, and it carries the original session id forward for
      // that next (blacklisted) restore.
      const notices = result.restoredMessages.filter(
        (message) => message.metadata?.['systemMessageKind'] === 'restore-fallback',
      );
      expect(notices).toHaveLength(1);
      expect(notices[0]?.content).toContain('could not be restored natively');
      expect(notices[0]?.metadata?.['originalSessionId']).toBe('native-session');
    });

    it('tells the user how many earlier messages a disproven long resume holds in storage', async () => {
      const long = Array.from({ length: 250 }, (_, index) => message(`m${index}`, index % 2 ? 'assistant' : 'user', `turn ${index}`));
      loadConversation.mockResolvedValue({ ...conversation(), messages: long });
      const alive = makeInstance({ id: 'fallback-proof-instance', status: 'idle' });
      getInstance.mockImplementation((id: string) => (id === 'fallback-proof-instance' ? alive : undefined));
      (manager as unknown as Record<string, unknown>)['getAdapter'] = () => ({
        getResumeAttemptResult: () => ({ source: 'fresh-fallback' as const, confirmed: false }) });
      createInstance.mockImplementation(async (config: { initialOutputBuffer?: OutputMessage[] }) => {
        alive.outputBuffer = config.initialOutputBuffer ?? [];
        return alive;
      });

      const result = await coordinator.restore(manager, 'entry-1');

      expect(result.restoreMode).toBe('resume-unconfirmed');
      const notice = result.restoredMessages.find(entry => entry.metadata?.['systemMessageKind'] === 'restore-fallback');
      expect(notice?.content).toContain('(150 earlier messages available via "Load earlier messages")');
      expect(notice?.metadata?.['hiddenMessageCount']).toBe(150);
    });

    it('falls back to replay without blacklisting the thread when storing the earlier messages fails', async () => {
      const long = Array.from({ length: 250 }, (_, index) => message(`m${index}`, index % 2 ? 'assistant' : 'user', `turn ${index}`));
      loadConversation.mockResolvedValue({ ...conversation(), messages: long });
      const attempt = makeInstance({ id: 'native-instance', status: 'idle' });
      getInstance.mockImplementation((id: string) => (id === 'native-instance' ? attempt : undefined));
      createInstance.mockImplementation(async (config: { resume?: boolean; historyThreadId?: string; initialOutputBuffer?: OutputMessage[] }) =>
        config.resume ? attempt : makeInstance({ id: 'fallback-instance', historyThreadId: config.historyThreadId ?? 'history-thread',
          outputBuffer: config.initialOutputBuffer ?? [] }));
      storeMessages.mockImplementation(async (id: string) => { if (id === 'native-instance') throw new Error('disk full'); });
      const order: string[] = [];
      deleteInstance.mockImplementation(async (id: string) => { order.push(`delete ${id}`); });
      terminateInstance.mockImplementation(async (id: string) => { order.push(`terminate ${id}`); });

      const result = await coordinator.restore(manager, 'entry-1');

      expect(result.restoreMode).toBe('replay-fallback');
      expect(markNativeResumeFailed).not.toHaveBeenCalled();
      expect(order).toEqual(['delete native-instance', 'terminate native-instance']);
    });

    it('stays silent when the adapter has no proof either way', async () => {
      // Absence of proof is not proof of absence: a native attempt that simply
      // has not echoed its session id yet must not be noticed or blacklisted.
      const aliveInstance = makeInstance({ id: 'native-instance', status: 'idle' });
      getInstance.mockImplementation((id: string) =>
        id === 'native-instance' ? aliveInstance : undefined,
      );
      (manager as unknown as Record<string, unknown>)['getAdapter'] = (id: string) =>
        id === 'native-instance'
          ? { getResumeAttemptResult: () => ({ source: 'native' as const, confirmed: false }) }
          : undefined;
      createInstance.mockImplementation(
        async (config: { historyThreadId?: string; initialOutputBuffer?: OutputMessage[] }) =>
          makeInstance({
            id: 'native-instance',
            historyThreadId: config.historyThreadId ?? 'history-thread',
            outputBuffer: config.initialOutputBuffer ?? [],
          }),
      );

      const result = await coordinator.restore(manager, 'entry-1');

      expect(result.restoreMode).toBe('resume-unconfirmed');
      expect(markNativeResumeFailed).not.toHaveBeenCalled();
      expect(result.restoredMessages.filter(
        (message) => message.metadata?.['systemMessageKind'] === 'restore-fallback',
      )).toHaveLength(0);
    });
  });

  describe('ladder regression locks (spec item 4)', () => {
    it('a post-provider-swap entry native-resumes against the CURRENT provider/session only, and falls back cleanly when that resume dies', async () => {
      // Shape after a provider swap was archived: new provider, the fresh
      // post-swap session id, no recorded native-resume failure.
      loadConversation.mockResolvedValue(
        conversation({ provider: 'codex', sessionId: 'post-swap-session' }),
      );
      // The native rung's instance dies (fresh session never persisted a turn).
      getInstance.mockReturnValue(undefined);
      createInstance.mockImplementation(
        async (config: { resume?: boolean; historyThreadId?: string; initialOutputBuffer?: OutputMessage[] }) =>
          makeInstance({
            id: config.resume ? 'native-instance' : 'fallback-instance',
            historyThreadId: config.historyThreadId ?? 'history-thread',
            outputBuffer: config.initialOutputBuffer ?? [],
          }),
      );

      const result = await coordinator.restore(manager, 'entry-1');

      // First attempt: native resume with the entry's CURRENT provider + session.
      const nativeConfig = createInstance.mock.calls[0]?.[0] as Record<string, unknown>;
      expect(nativeConfig).toMatchObject({
        resume: true,
        sessionId: 'post-swap-session',
        provider: 'codex',
      });
      // Dead resume → recorded as failed, ladder lands on the fallback rung.
      expect(markNativeResumeFailed).toHaveBeenCalledWith('entry-1');
      expect(result.restoreMode).toBe('replay-fallback');
      const fallbackConfig = createInstance.mock.calls[1]?.[0] as Record<string, unknown>;
      expect(fallbackConfig['resume']).toBeUndefined();
      expect(fallbackConfig['provider']).toBe('codex');
    });

    it('releases sessions adopted under a dead native-resume attempt instead of terminating them', async () => {
      // A Plan Queue run follows its restored parent as soon as the session
      // appears, so the attempt may already hold the run's workers.
      const attempt = makeInstance({ id: 'native-instance', status: 'error', childrenIds: ['queue-worker'] });
      getInstance.mockImplementation((id: string) => (id === 'native-instance' ? attempt : undefined));
      createInstance.mockImplementation(
        async (config: { resume?: boolean; historyThreadId?: string; initialOutputBuffer?: OutputMessage[] }) =>
          config.resume ? attempt : makeInstance({
            id: 'fallback-instance',
            historyThreadId: config.historyThreadId ?? 'history-thread',
            outputBuffer: config.initialOutputBuffer ?? [],
          }),
      );
      let policyAtTermination: string | undefined;
      terminateInstance.mockImplementation(async () => { policyAtTermination = attempt.terminationPolicy; });

      const result = await coordinator.restore(manager, 'entry-1');

      expect(result.restoreMode).toBe('replay-fallback');
      expect(terminateInstance).toHaveBeenCalledWith('native-instance', false);
      expect(policyAtTermination).toBe('orphan-children');
    });

    it('resumes a long transcript with only its newest messages in memory and the rest stored', async () => {
      const long = Array.from({ length: 250 }, (_, index) => message(`m${index}`, index % 2 ? 'assistant' : 'user', `turn ${index}`));
      loadConversation.mockResolvedValue({ ...conversation(), messages: long });
      const resumed = makeInstance({ id: 'native-instance', status: 'idle' });
      getInstance.mockImplementation((id: string) => (id === 'native-instance' ? resumed : undefined));
      (manager as unknown as Record<string, unknown>)['getAdapter'] = () => ({ getResumeAttemptResult: () => ({
        source: 'native' as const, confirmed: true, requestedSessionId: 'native-session', actualSessionId: 'native-session' }) });
      createInstance.mockImplementation(async (config: { initialOutputBuffer?: OutputMessage[] }) => {
        resumed.outputBuffer = config.initialOutputBuffer ?? [];
        return resumed;
      });

      const result = await coordinator.restore(manager, 'entry-1');

      expect(result.restoreMode).toBe('native-resume');
      const config = createInstance.mock.calls[0]?.[0] as { initialOutputBuffer: OutputMessage[] };
      expect(config.initialOutputBuffer.map(entry => entry.id)).toEqual(long.slice(150).map(entry => entry.id));
      expect(storeMessages).toHaveBeenCalledWith('native-instance', long.slice(0, 150));
      expect(deleteInstance).not.toHaveBeenCalled();
    });

    it('keeps the opening request beside the buffer when a long transcript is resumed', async () => {
      // The opening request only exists in the stored part. Without it the session's name fell back to its latest
      // short reply ("1a") after a restart.
      const long = Array.from({ length: 250 }, (_, index) => message(`m${index}`, index % 2 ? 'assistant' : 'user', `turn ${index}`));
      loadConversation.mockResolvedValue({ ...conversation(), messages: long });
      const resumed = makeInstance({ id: 'native-instance', status: 'idle' });
      getInstance.mockImplementation((id: string) => (id === 'native-instance' ? resumed : undefined));
      (manager as unknown as Record<string, unknown>)['getAdapter'] = () => ({ getResumeAttemptResult: () => ({
        source: 'native' as const, confirmed: true, requestedSessionId: 'native-session', actualSessionId: 'native-session' }) });
      createInstance.mockImplementation(async () => resumed);

      await coordinator.restore(manager, 'entry-1');

      const config = createInstance.mock.calls[0]?.[0] as { initialRetainedPrompts?: OutputMessage[] };
      const retained = config.initialRetainedPrompts ?? [];
      expect(retained[0]?.id).toBe('m0');
      expect(retained.every((entry) => entry.type === 'user')).toBe(true);
      expect(retained.every((entry) => long.slice(0, 150).includes(entry))).toBe(true);
      expect(retained.length).toBeLessThanOrEqual(20);
    });

    it('keeps the opening request beside the buffer when a long transcript is replayed', async () => {
      const long = Array.from({ length: 250 }, (_, index) => message(`m${index}`, index % 2 ? 'assistant' : 'user', `turn ${index}`));
      loadConversation.mockResolvedValue({ ...conversation(), messages: long });

      await coordinator.restore(manager, 'entry-1', { forceFallback: true });

      const config = createInstance.mock.calls[0]?.[0] as { initialRetainedPrompts?: OutputMessage[] };
      expect(config.initialRetainedPrompts?.[0]?.id).toBe('m0');
    });

    it('adds no retained prompts when the whole transcript fits in memory', async () => {
      await coordinator.restore(manager, 'entry-1', { forceFallback: true });

      const config = createInstance.mock.calls[0]?.[0] as { initialRetainedPrompts?: OutputMessage[] };
      expect(config.initialRetainedPrompts ?? []).toEqual([]);
    });

    it('deletes a discarded attempt\'s stored messages before closing it, so its archive cannot replace the thread', async () => {
      const long = Array.from({ length: 250 }, (_, index) => message(`m${index}`, index % 2 ? 'assistant' : 'user', `turn ${index}`));
      loadConversation.mockResolvedValue({ ...conversation(), messages: long });
      const attempt = makeInstance({ id: 'native-instance', status: 'error' });
      getInstance.mockImplementation((id: string) => (id === 'native-instance' ? attempt : undefined));
      createInstance.mockImplementation(async (config: { resume?: boolean; historyThreadId?: string; initialOutputBuffer?: OutputMessage[] }) =>
        config.resume ? attempt : makeInstance({ id: 'fallback-instance', historyThreadId: config.historyThreadId ?? 'history-thread',
          outputBuffer: config.initialOutputBuffer ?? [] }));
      const order: string[] = [];
      deleteInstance.mockImplementation(async (id: string) => { order.push(`delete ${id}`); });
      terminateInstance.mockImplementation(async (id: string) => { order.push(`terminate ${id}`); });

      const result = await coordinator.restore(manager, 'entry-1');

      expect(result.restoreMode).toBe('replay-fallback');
      expect(storeMessages).toHaveBeenCalledWith('native-instance', long.slice(0, 150));
      expect(order).toEqual(['delete native-instance', 'terminate native-instance']);
      expect(attempt.outputBuffer).toEqual([]);
    });

    it('clears a discarded attempt\'s retained prompts before closing it, so its archive cannot replace the thread', async () => {
      const long = Array.from({ length: 250 }, (_, index) => message(`m${index}`, index % 2 ? 'assistant' : 'user', `turn ${index}`));
      loadConversation.mockResolvedValue({ ...conversation(), messages: long });
      const attempt = makeInstance({ id: 'native-instance', status: 'error' });
      getInstance.mockImplementation((id: string) => (id === 'native-instance' ? attempt : undefined));
      createInstance.mockImplementation(async (config: { resume?: boolean; historyThreadId?: string; initialOutputBuffer?: OutputMessage[]; initialRetainedPrompts?: OutputMessage[] }) => {
        if (!config.resume) {
          return makeInstance({ id: 'fallback-instance', historyThreadId: config.historyThreadId ?? 'history-thread',
            outputBuffer: config.initialOutputBuffer ?? [] });
        }
        // As the create builder does.
        attempt.retainedPrompts = [...(config.initialRetainedPrompts ?? [])];
        return attempt;
      });
      let retainedAtTermination: OutputMessage[] | undefined = [];
      terminateInstance.mockImplementation(async (id: string) => {
        if (id === 'native-instance') retainedAtTermination = attempt.retainedPrompts;
      });

      const result = await coordinator.restore(manager, 'entry-1');

      expect(result.restoreMode).toBe('replay-fallback');
      expect(createInstance.mock.calls[0]?.[0]).toMatchObject({ resume: true });
      expect((createInstance.mock.calls[0]?.[0] as { initialRetainedPrompts?: OutputMessage[] } | undefined)?.initialRetainedPrompts?.length)
        .toBeGreaterThan(0);
      expect(terminateInstance).toHaveBeenCalledWith('native-instance', false);
      expect(retainedAtTermination).toBeUndefined();
    });

    it('keeps the native session handle when setup fails while the earlier messages are still being stored', async () => {
      // Background setup clears `readyPromise` when it ends; a restore that read it only after the write saw no
      // failure, found the instance dead and wrongly marked the thread unresumable.
      const long = Array.from({ length: 250 }, (_, index) => message(`m${index}`, index % 2 ? 'assistant' : 'user', `turn ${index}`));
      loadConversation.mockResolvedValue({ ...conversation(), messages: long });
      const failed = Promise.reject(new Error('spawn codex ENOENT'));
      failed.catch(() => undefined);
      const attempt = makeInstance({ id: 'native-instance', status: 'initializing', readyPromise: failed });
      getInstance.mockImplementation((id: string) => (id === 'native-instance' ? attempt : undefined));
      createInstance.mockImplementation(async (config: { resume?: boolean; historyThreadId?: string; initialOutputBuffer?: OutputMessage[] }) =>
        config.resume ? attempt : makeInstance({ id: 'fallback-instance', historyThreadId: config.historyThreadId ?? 'history-thread',
          outputBuffer: config.initialOutputBuffer ?? [] }));
      storeMessages.mockImplementation(async (id: string) => {
        if (id !== 'native-instance') return;
        await failed.catch(() => undefined);
        attempt.readyPromise = undefined;
        attempt.status = 'error';
      });

      const result = await coordinator.restore(manager, 'entry-1');

      expect(result.restoreMode).toBe('replay-fallback');
      expect(markNativeResumeFailed).not.toHaveBeenCalled();
    });

    it('keeps the native session handle when the resume spawn fails for a local reason', async () => {
      // Cold-start reality (2026-07-25): a stalled main event loop timed out
      // `codex --version`, so background init rejected before the provider was
      // ever asked about the archived thread. Blacklisting the handle here would
      // permanently downgrade the thread to replay fallback.
      loadConversation.mockResolvedValue(conversation({ provider: 'codex' }));
      createInstance.mockImplementation(
        async (config: { resume?: boolean; historyThreadId?: string; initialOutputBuffer?: OutputMessage[] }) =>
          makeInstance({
            id: config.resume ? 'native-instance' : 'fallback-instance',
            historyThreadId: config.historyThreadId ?? 'history-thread',
            outputBuffer: config.initialOutputBuffer ?? [],
            readyPromise: config.resume
              ? Promise.reject(new Error('Timeout checking Codex CLI'))
              : Promise.resolve(),
          }),
      );

      const result = await coordinator.restore(manager, 'entry-1');

      expect(result.restoreMode).toBe('replay-fallback');
      expect(markNativeResumeFailed).not.toHaveBeenCalled();
      expect(terminateInstance).toHaveBeenCalledWith('native-instance', false);
    });

    it('emits exactly one restore-fallback notice', async () => {
      loadConversation.mockResolvedValue(conversation({ nativeResumeFailedAt: Date.now() }));

      const result = await coordinator.restore(manager, 'entry-1');

      const notices = result.restoredMessages.filter(
        (message) => message.metadata?.['systemMessageKind'] === 'restore-fallback',
      );
      expect(notices).toHaveLength(1);
    });

    it('skips the native rung entirely when the entry recorded a prior native-resume failure', async () => {
      loadConversation.mockResolvedValue(
        conversation({ nativeResumeFailedAt: Date.now() - 5_000 }),
      );

      const result = await coordinator.restore(manager, 'entry-1');

      expect(result.restoreMode).toBe('replay-fallback');
      expect(createInstance).toHaveBeenCalledTimes(1);
      const config = createInstance.mock.calls[0]?.[0] as Record<string, unknown>;
      expect(config['resume']).toBeUndefined();
    });

    it('prefers the maintained-handoff render for the fallback preamble when the feature is ON', async () => {
      mockSettings.sessionHandoffStateEnabled = true;
      try {
        loadConversation.mockResolvedValue(conversation({ nativeResumeFailedAt: Date.now() }));

        await coordinator.restore(manager, 'entry-1');

        expect(queueContinuityPreamble).toHaveBeenCalledWith(
          'fallback-instance',
          expect.stringContaining('maintained handoff document (history-restore-replay)'),
        );
      } finally {
        mockSettings.sessionHandoffStateEnabled = false;
      }
    });

    it('passes the archived browserToolsMode through both restore rungs', async () => {
      // Native rung.
      loadConversation.mockResolvedValue(conversation({ browserToolsMode: 'off' }));
      const nativeInstance = makeInstance({ id: 'native-instance', status: 'idle' });
      getInstance.mockImplementation((id: string) =>
        id === 'native-instance' ? nativeInstance : undefined,
      );
      (manager as unknown as Record<string, unknown>)['getAdapter'] = (id: string) =>
        id === 'native-instance'
          ? { getResumeAttemptResult: () => ({ source: 'native' as const, confirmed: true }) }
          : undefined;
      createInstance.mockImplementation(
        async (config: { historyThreadId?: string }) =>
          makeInstance({ id: 'native-instance', historyThreadId: config.historyThreadId ?? 'history-thread' }),
      );
      await coordinator.restore(manager, 'entry-1');
      expect(createInstance.mock.calls[0]?.[0]).toMatchObject({ browserToolsMode: 'off' });

      // Fallback rung.
      createInstance.mockClear();
      loadConversation.mockResolvedValue(
        conversation({ browserToolsMode: 'eager', nativeResumeFailedAt: Date.now() }),
      );
      await coordinator.restore(manager, 'entry-1');
      expect(createInstance.mock.calls[0]?.[0]).toMatchObject({ browserToolsMode: 'eager' });
    });
  });

  describe('durable OpenCode major-only placement', () => {
    it.each([false, true])('preserves validated independent placement and original worker on native/replay restore (%s)', async (forceFallback) => {
      const nodePlacement = { requiresOpenCodeMajor: 2 as const, preferNodeId: 'other-worker' };
      loadConversation.mockResolvedValue(conversation({ provider: 'opencode', nodePlacement, executionLocation: { type: 'remote', nodeId: 'original-worker' } }));
      const live = makeInstance({ id: 'native-instance', status: 'idle' }); getInstance.mockReturnValue(live);
      (manager as unknown as Record<string, unknown>)['getAdapter'] = () => ({ getResumeAttemptResult: () => ({ source: 'native', confirmed: true }) });
      createInstance.mockImplementation(async () => live);
      await coordinator.restore(manager, 'entry-1', { forceFallback });
      const config = createInstance.mock.calls[0][0];
      expect(config).toMatchObject({ nodePlacement, forceNodeId: 'original-worker' });
      expect(config.nodePlacement).not.toBe(nodePlacement);
    });
    it('refuses an unavailable original worker rather than relocating version-constrained recovery', async () => {
      loadConversation.mockResolvedValue(conversation({ provider: 'opencode', nodePlacement: { requiresOpenCodeMajor: 2 }, executionLocation: { type: 'remote', nodeId: 'original-worker' } }));
      coordinator = new HistoryRestoreCoordinator({ history: () => ({ loadConversation, markNativeResumeFailed }), isRemoteNodeReachable: () => false });
      await expect(coordinator.restore(manager, 'entry-1')).rejects.toMatchObject({ code: 'OPENCODE_NODE_UNAVAILABLE' });
      expect(createInstance).not.toHaveBeenCalled();
    });
  });

  describe('OpenCode additional folder restore', () => {
    it.each([false, true])('restores the exact roots for native and replay sessions (fallback=%s)', async (forceFallback) => {
      const directories = ['/repo/second', 'C:\\repo\\third'];
      loadConversation.mockResolvedValue(conversation({ provider: 'opencode', additionalDirectories: directories }));
      const live = makeInstance({ id: 'native-instance', status: 'idle' });
      getInstance.mockReturnValue(live);
      (manager as unknown as Record<string, unknown>)['getAdapter'] = () => ({ getResumeAttemptResult: () => ({ source: 'native', confirmed: true }) });
      createInstance.mockImplementation(async () => live);
      await coordinator.restore(manager, 'entry-1', { forceFallback });
      const config = createInstance.mock.calls[0][0];
      expect(config).toMatchObject({ provider: 'opencode', additionalDirectories: directories });
      expect(config.additionalDirectories).not.toBe(directories);
    });
    it('refuses to apply remote directory roots on the local computer when that worker is unavailable', async () => {
      loadConversation.mockResolvedValue(conversation({ provider: 'opencode', additionalDirectories: ['C:\\work\\second'], executionLocation: { type: 'remote', nodeId: 'windows-pc' } }));
      coordinator = new HistoryRestoreCoordinator({ history: () => ({ loadConversation, markNativeResumeFailed }), isRemoteNodeReachable: () => false });
      await expect(coordinator.restore(manager, 'entry-1')).rejects.toMatchObject({ code: 'ADDITIONAL_DIRECTORIES_NODE_UNAVAILABLE' });
      expect(createInstance).not.toHaveBeenCalled();
    });
    it('refuses corrupt persisted roots before attempting either restore rung', async () => {
      loadConversation.mockResolvedValue(conversation({ provider: 'opencode', additionalDirectories: ['relative-root'] }));
      await expect(coordinator.restore(manager, 'entry-1')).rejects.toThrow();
      expect(createInstance).not.toHaveBeenCalled();
    });
  });

  describe('resume proof: definitive answers settle the probe (LT-014)', () => {
    /** Same deps as the outer suite, but with a post-spawn window worth waiting out. */
    function makeSlowProbeCoordinator(): HistoryRestoreCoordinator {
      return new HistoryRestoreCoordinator({
        history: () => ({ loadConversation, markNativeResumeFailed }),
        outputStorage: () => ({ storeMessages, deleteInstance }),
        isRemoteNodeReachable: () => true,
        postSpawnTimeoutMs: 4_000,
        pollIntervalMs: 5,
      });
    }

    beforeEach(() => {
      getInstance.mockImplementation((id: string) =>
        id === 'native-instance' ? makeInstance({ id: 'native-instance', status: 'idle' }) : undefined,
      );
      createInstance.mockImplementation(
        async (config: { historyThreadId?: string; initialOutputBuffer?: OutputMessage[] }) =>
          makeInstance({
            id: 'native-instance',
            historyThreadId: config.historyThreadId ?? 'history-thread',
            outputBuffer: config.initialOutputBuffer ?? [],
          }),
      );
    });

    it('stops waiting as soon as the adapter disproves the resume, keeping the rung unchanged', async () => {
      // Claude with no transcript for the id under this cwd reports fresh-fallback
      // at spawn. That answer never changes, so burning the whole post-spawn
      // window on it is pure latency on every restore of a dead session.
      (manager as unknown as Record<string, unknown>)['getAdapter'] = (id: string) =>
        id === 'native-instance'
          ? { getResumeAttemptResult: () => ({ source: 'fresh-fallback' as const, confirmed: false }) }
          : undefined;

      const startedAt = Date.now();
      const result = await makeSlowProbeCoordinator().restore(manager, 'entry-1');
      const elapsed = Date.now() - startedAt;

      // Rung is deliberately unchanged — an alive instance stays usable (B1/B2) —
      // but the disproven handle is blacklisted so the next restore skips it.
      expect(result.restoreMode).toBe('resume-unconfirmed');
      expect(markNativeResumeFailed).toHaveBeenCalledWith('entry-1');
      expect(elapsed).toBeLessThan(1_000);
    });

    it('still waits out the window when the adapter has no answer either way', async () => {
      (manager as unknown as Record<string, unknown>)['getAdapter'] = (id: string) =>
        id === 'native-instance'
          ? { getResumeAttemptResult: () => ({ source: 'native' as const, confirmed: false }) }
          : undefined;

      // Fake clock: the 4 s window is stepped through instead of waited out.
      vi.useFakeTimers();
      try {
        let settled = false;
        const pending = makeSlowProbeCoordinator().restore(manager, 'entry-1')
          .finally(() => { settled = true; });

        await vi.advanceTimersByTimeAsync(3_900);
        expect(settled).toBe(false);

        await vi.advanceTimersByTimeAsync(200);
        const result = await pending;
        expect(result.restoreMode).toBe('resume-unconfirmed');
      } finally {
        vi.useRealTimers();
      }
    });

    it('treats a forked resume’s new session id as success, not as a wrong-session failure', async () => {
      // A `--fork-session` resume returns a different id BY DEFINITION (LT-008).
      // Applying the plain mismatch rule to it proves failure for every fork.
      (manager as unknown as Record<string, unknown>)['getAdapter'] = (id: string) =>
        id === 'native-instance'
          ? {
              getResumeAttemptResult: () => ({
                source: 'native' as const,
                confirmed: true,
                forked: true,
                requestedSessionId: 'native-session',
                actualSessionId: 'freshly-minted-fork-id',
              }),
            }
          : undefined;

      const result = await makeSlowProbeCoordinator().restore(manager, 'entry-1');

      expect(result.restoreMode).toBe('native-resume');
    });
  });
});
