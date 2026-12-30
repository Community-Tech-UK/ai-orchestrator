import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Instance } from '../../shared/types/instance.types';
import type { ArchiveInstanceOutcome } from '../history/should-archive-instance';
import type { RecoverableSessionSelectionInput } from '../session/recoverable-session-selection';
import type { SessionState } from '../session/session-continuity.types';
import type { ContinuityRecoveryMetadata } from '../session/session-recovery-candidate-service';

const NOW = Date.now();

const history = vi.hoisted(() => ({
  startupTasks: Promise.resolve(),
  getEntries: vi.fn(() => [] as { historyThreadId?: string }[]),
  isRecoverySuppressed: vi.fn((_query: { historyThreadId?: string }) => false),
  archiveInstance: vi.fn(async (
    _instance: Instance, _status?: string, _options?: unknown,
  ): Promise<ArchiveInstanceOutcome> => 'archived'),
  getRecoveryCoverage: vi.fn(async () => new Map()),
  loadConversation: vi.fn(async () => null),
}));
const snapshotSessions = vi.hoisted(() => ({ value: [] as RecoverableSessionSelectionInput[] }));
const sideChatThreads = vi.hoisted(() => ({ value: [] as string[] }));

vi.mock('electron', () => ({ app: { getPath: () => '/tmp/user-data' } }));
const logger = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }));
vi.mock('../logging/logger', () => ({ getLogger: () => logger }));
vi.mock('../history/history-manager', () => ({ getHistoryManager: () => history }));
vi.mock('../chats/chat-service', () => ({
  getChatServiceIfInitialized: () => ({ listChats: () => sideChatThreads.value.map(ledgerThreadId => ({ ledgerThreadId, sideChatParentKey: 'session:parent' })) }),
}));
vi.mock('../session/last-stop-snapshot', () => ({
  initLastStopSnapshot: () => ({
    getSnapshot: () => ({ version: 2, writtenAt: NOW, sessions: snapshotSessions.value }),
  }),
}));
vi.mock('../memory/output-storage', () => ({
  getOutputStorageManager: () => ({
    loadMessages: async () => [{ id: 'm', type: 'user', content: 'prompt', timestamp: NOW }],
  }),
}));

function lastStopSession(id: string): RecoverableSessionSelectionInput {
  return {
    instanceId: id,
    sessionId: `session-${id}`,
    historyThreadId: `thread-${id}`,
    provider: 'claude',
    displayName: `Session ${id}`,
    workingDirectory: '/workspace',
    capturedAt: NOW,
    recoveryKey: `history:claude:thread-${id}`,
    lastActivityAt: NOW - 1_000,
    isLive: true,
    messageCount: 1,
    hasAssistantOutput: false,
  };
}

function continuityWith(states: Record<string, Partial<SessionState> | Error>) {
  return {
    waitForRecoveryDiscoveryReady: vi.fn(async () => undefined),
    waitForFinalSaves: vi.fn(async () => undefined),
    listContinuityRecoveryMetadata: vi.fn(async (): Promise<ContinuityRecoveryMetadata[]> => []),
    loadRecoveryState: vi.fn(async (id: string) => {
      const state = states[id];
      if (state instanceof Error) throw state;
      return (state ?? null) as SessionState | null;
    }),
  };
}

function instanceManager() {
  return Object.assign(new EventEmitter(), {
    getLiveRecoveryKeys: () => new Set<string>(),
    getInstance: vi.fn((): Instance | undefined => undefined),
  });
}

describe('initializeSessionRecoveryRuntime', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    history.isRecoverySuppressed.mockImplementation(() => false);
    snapshotSessions.value = [];
    sideChatThreads.value = [];
    const service = await import('../session/session-recovery-candidate-service');
    service._resetSessionRecoveryCandidateServiceForTesting();
  });

  afterEach(async () => {
    const service = await import('../session/session-recovery-candidate-service');
    service._resetSessionRecoveryCandidateServiceForTesting();
  });

  async function initialize(continuity: ReturnType<typeof continuityWith>) {
    const { initializeSessionRecoveryRuntime } = await import('./session-recovery-initialization');
    const manager = instanceManager();
    await initializeSessionRecoveryRuntime(
      continuity as unknown as Parameters<typeof initializeSessionRecoveryRuntime>[0],
      manager as unknown as Parameters<typeof initializeSessionRecoveryRuntime>[1],
    );
    return manager;
  }

  it('ingests last-stop top-level sessions but not children or threads the user deleted', async () => {
    snapshotSessions.value = [
      lastStopSession('root'),
      lastStopSession('child'),
      lastStopSession('deleted'),
      lastStopSession('unreadable'),
    ];
    history.isRecoverySuppressed.mockImplementation((query) => query.historyThreadId === 'thread-deleted');

    await initialize(continuityWith({
      root: { parentId: null },
      child: { parentId: 'root' },
      unreadable: new Error('state could not be read'),
    }));

    const ingested = history.archiveInstance.mock.calls.map(([instance]) => instance.id).sort();
    expect(ingested).toEqual(['root', 'unreadable']);
  });

  it('leaves internal and automation last-stop sessions to the autosave archive, which labels them', async () => {
    snapshotSessions.value = [lastStopSession('root'), lastStopSession('node-run'), lastStopSession('automation')];

    await initialize(continuityWith({
      root: { parentId: null },
      'node-run': { parentId: null, hideFromProjectRail: true },
      automation: { parentId: null, automation: { automationId: 'auto-1', hidden: true, runSucceeded: true } },
    }));

    expect(history.archiveInstance.mock.calls.map(([instance]) => instance.id)).toEqual(['root']);
  });

  // The bare last-stop entry carries no label, so a member's session waits for the autosave archive, which does.
  it("leaves a phone-app member's last-stop session to the autosave archive", async () => {
    snapshotSessions.value = [lastStopSession('root'), lastStopSession('hers')];

    await initialize(continuityWith({ root: { parentId: null }, hers: { parentId: null, mobileProfileId: 'member-1' } }));

    expect(history.archiveInstance.mock.calls.map(([instance]) => instance.id)).toEqual(['root']);
  });

  it('leaves a copy of a session an email started to the autosave archive, which keeps it to reading', async () => {
    snapshotSessions.value = [lastStopSession('root'), lastStopSession('copy')];

    await initialize(continuityWith({ root: { parentId: null }, copy: { parentId: null, mailTriage: true } }));

    expect(history.archiveInstance.mock.calls.map(([instance]) => instance.id)).toEqual(['root']);
  });

  it('does not ingest or offer a pre-marker sidechat after startup clears its runtime link', async () => {
    sideChatThreads.value = ['thread-crashed'];
    snapshotSessions.value = [lastStopSession('crashed')];
    const continuity = continuityWith({ crashed: crashedState() });
    continuity.listContinuityRecoveryMetadata.mockResolvedValue([crashedMetadata()]);
    await initialize(continuity);
    const { getSessionRecoveryCandidateServiceIfInitialized, waitForSessionRecoveryStartupArchive } = await import('../session/session-recovery-candidate-service');
    await waitForSessionRecoveryStartupArchive();
    expect(history.archiveInstance).not.toHaveBeenCalled();
    await expect(getSessionRecoveryCandidateServiceIfInitialized()!.listCandidates()).resolves.toEqual([]);
  });

  function crashedState(): SessionState {
    return {
      instanceId: 'crashed',
      sessionId: 'session-crashed',
      historyThreadId: 'thread-crashed',
      parentId: null,
      displayName: 'Crashed session',
      agentId: 'build',
      modelId: 'opus',
      provider: 'claude',
      workingDirectory: '/workspace',
      conversationHistory: [
        { id: 'u1', role: 'user', content: 'prompt', timestamp: NOW - 2_000 },
        { id: 'a1', role: 'assistant', content: 'answer', timestamp: NOW - 1_000 },
      ],
      contextUsage: { used: 0, total: 1 },
      pendingTasks: [],
      environmentVariables: {},
      activeFiles: [],
      skillsLoaded: [],
      hooksActive: [],
    };
  }

  function crashedMetadata(): ContinuityRecoveryMetadata {
    return {
      recoveryKey: 'history:claude:thread-crashed',
      sourceInstanceId: 'crashed',
      historyThreadId: 'thread-crashed',
      sessionId: 'session-crashed',
      parentId: null,
      provider: 'claude',
      modelId: 'opus',
      displayName: 'Crashed session',
      workingDirectory: '/workspace',
      lastActivityAt: NOW - 1_000,
      modifiedAt: NOW - 1_000,
      messageCount: 2,
      hasUserPrompt: true,
      hasAssistantOutput: true,
      nativeResumeAvailable: true,
    };
  }

  it('copies a top-level autosave into History during startup', async () => {
    const { waitForSessionRecoveryStartupArchive } = await import('../session/session-recovery-candidate-service');
    const continuity = continuityWith({ crashed: crashedState() });
    continuity.listContinuityRecoveryMetadata.mockResolvedValue([crashedMetadata()]);

    await initialize(continuity);
    await waitForSessionRecoveryStartupArchive();

    expect(history.archiveInstance).toHaveBeenCalledOnce();
    const [archived, status, options] = history.archiveInstance.mock.calls[0]!;
    expect(archived).toMatchObject({ id: 'crashed', historyThreadId: 'thread-crashed', status: 'idle' });
    expect(archived.outputBuffer.map((item) => item.id)).toEqual(['u1', 'a1']);
    // No History copy to build on, so History may not replace an entry from this runtime.
    expect([status, options]).toEqual(['completed', { fromAutosave: true, allowSameInstanceRearchive: false }]);
    expect(logger.info).toHaveBeenCalledWith('Startup autosave archive finished', {
      archived: 1, declined: 0, skipped: 0, failed: 0,
    });
  });

  it.each(['adopted', 'reopened', 'deleted', 'still managed'] as const)(
    'skips a session that was %s when its autosave is resolved', async (change) => {
      const { getSessionRecoveryCandidateServiceIfInitialized, waitForSessionRecoveryStartupArchive } =
        await import('../session/session-recovery-candidate-service');
      const continuity = continuityWith({});
      const manager = await initialize(continuity);
      await waitForSessionRecoveryStartupArchive();
      const service = getSessionRecoveryCandidateServiceIfInitialized()!;
      await service.listCandidates();
      const record = crashedMetadata();
      continuity.listContinuityRecoveryMetadata.mockResolvedValue([record]);
      continuity.loadRecoveryState.mockImplementationOnce(async () => {
        const state = crashedState();
        if (change === 'adopted') state.parentId = 'parent';
        if (change === 'reopened') manager.getLiveRecoveryKeys = () => new Set([record.recoveryKey]);
        if (change === 'deleted') history.isRecoverySuppressed.mockReturnValue(true);
        if (change === 'still managed') manager.getInstance.mockReturnValue({ id: state.instanceId } as Instance);
        return state;
      });
      manager.emit('instance:removed', record.sourceInstanceId);
      const offered = await service.listCandidates();
      expect(continuity.loadRecoveryState).toHaveBeenCalledOnce();
      expect(history.archiveInstance).not.toHaveBeenCalled();
      if (change !== 'still managed') {
        expect(offered).toEqual([]);
        await expect(service.resolveCandidate(record.recoveryKey)).rejects.toThrow('Recovery candidate is unavailable');
      }
    },
  );

  it('reports a write History declined instead of counting it as saved', async () => {
    const { waitForSessionRecoveryStartupArchive } = await import('../session/session-recovery-candidate-service');
    const continuity = continuityWith({ crashed: crashedState() });
    continuity.listContinuityRecoveryMetadata.mockResolvedValue([crashedMetadata()]);
    history.archiveInstance.mockResolvedValueOnce('already-archived');

    await initialize(continuity);
    await waitForSessionRecoveryStartupArchive();

    expect(logger.info).toHaveBeenCalledWith('Startup autosave archive finished', {
      archived: 0, declined: 1, skipped: 0, failed: 0,
    });
  });

  it('logs why an autosave could not be archived', async () => {
    const { waitForSessionRecoveryStartupArchive } = await import('../session/session-recovery-candidate-service');
    const state = crashedState();
    state.conversationHistory.push({
      id: 'x1', role: 'robot' as SessionState['conversationHistory'][number]['role'],
      content: 'unreadable', timestamp: NOW - 500,
    });
    const continuity = continuityWith({ crashed: state });
    continuity.listContinuityRecoveryMetadata.mockResolvedValue([crashedMetadata()]);

    await initialize(continuity);
    await waitForSessionRecoveryStartupArchive();

    expect(history.archiveInstance).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith('Autosaved session could not be archived to history', {
      instanceId: 'crashed',
      error: 'Recovery candidate validation failed',
    });
  });

  it('holds recovery listing behind the startup archive registered during initialization', async () => {
    const { waitForSessionRecoveryStartupArchive } = await import('../session/session-recovery-candidate-service');
    const { initializeSessionRecoveryRuntime } = await import('./session-recovery-initialization');
    let releaseHistory!: () => void;
    history.startupTasks = new Promise<void>((resolve) => { releaseHistory = resolve; });
    let listingReleased = false;

    // No await between starting initialization and asking for the gate.
    const initializing = initializeSessionRecoveryRuntime(
      continuityWith({}) as unknown as Parameters<typeof initializeSessionRecoveryRuntime>[0],
      instanceManager() as unknown as Parameters<typeof initializeSessionRecoveryRuntime>[1],
    );
    void waitForSessionRecoveryStartupArchive().then(() => { listingReleased = true; });
    await Promise.resolve();
    expect(listingReleased).toBe(false);

    releaseHistory();
    await initializing;
    await waitForSessionRecoveryStartupArchive();
    expect(listingReleased).toBe(true);
    history.startupTasks = Promise.resolve();
  });
});
