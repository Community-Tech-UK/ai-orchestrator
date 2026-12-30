import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Instance, OutputMessage } from '../../shared/types/instance.types';
import { buildContinuityRecoveryMetadata } from '../session/continuity-recovery-metadata';
import type { ConversationEntry, SessionState } from '../session/session-continuity.types';
import type { ArchiveInstanceOptions } from './should-archive-instance';
import type {
  ContinuityRecoveryMetadata,
  SessionRecoveryCandidateService,
} from '../session/session-recovery-candidate-service';

vi.mock('../logging/logger', () => ({
  getLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

const NOW = Date.now();

function entry(id: string, role: ConversationEntry['role'], content: string, timestamp: number): ConversationEntry {
  return { id, role, content, timestamp };
}

function continuityState(id: string, overrides: Partial<SessionState> = {}): SessionState {
  return {
    instanceId: id,
    sessionId: `session-${id}`,
    historyThreadId: `thread-${id}`,
    parentId: null,
    displayName: `Autosaved ${id}`,
    agentId: 'build',
    modelId: 'opus',
    provider: 'claude',
    workingDirectory: '/workspace/project',
    conversationHistory: [
      entry(`${id}-u1`, 'user', 'first prompt', NOW - 4_000),
      entry(`${id}-a1`, 'assistant', 'first answer', NOW - 3_000),
    ],
    contextUsage: { used: 0, total: 1 },
    pendingTasks: [],
    environmentVariables: {},
    activeFiles: [],
    skillsLoaded: [],
    hooksActive: [],
    ...overrides,
  };
}

function metadataFor(state: SessionState): ContinuityRecoveryMetadata {
  return buildContinuityRecoveryMetadata(state, NOW);
}

function message(id: string, type: OutputMessage['type'], content: string, timestamp: number): OutputMessage {
  return { id, type, content, timestamp };
}

describe('archiveRecoverableSessionsToHistory', () => {
  let userDataDir = '';
  const startups: Promise<void>[] = [];

  beforeEach(() => {
    vi.resetModules();
    userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'archive-recoverable-'));
    vi.doMock('electron', () => ({
      app: { getPath: vi.fn(() => userDataDir) },
    }));
  });

  afterEach(async () => {
    await Promise.allSettled(startups.splice(0));
    vi.doUnmock('electron');
    vi.resetModules();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  });

  async function setup(states: SessionState[]) {
    const { HistoryManager } = await import('./history-manager');
    const { SessionRecoveryCandidateService, initializeSessionRecoveryCandidateService } =
      await import('../session/session-recovery-candidate-service');
    const { archiveRecoverableSessionsToHistory } = await import('./archive-recoverable-sessions');
    const { clearToolOutcomes, recordToolOutcome } = await import('../learning/tool-outcome-store');
    const history = new HistoryManager();
    startups.push(history.startupTasks);
    await history.startupTasks;
    const byId = new Map(states.map((state) => [state.instanceId, state]));
    const deps = {
      getSnapshot: () => null,
      waitForContinuityReady: async () => undefined,
      listContinuityMetadata: async () => states.map(metadataFor),
      loadContinuityState: vi.fn(async (id: string) => byId.get(id) ?? null),
      waitForHistoryReady: () => history.startupTasks,
      getHistoryCoverage: (identities: Parameters<typeof history.getRecoveryCoverage>[0]) =>
        history.getRecoveryCoverage(identities),
      loadHistoryConversation: (entryId: string) => history.loadConversation(entryId),
      isSuppressedByHistory: (record: Parameters<typeof history.isRecoverySuppressed>[0]) =>
        history.isRecoverySuppressed(record),
      getLiveRecoveryKeys: () => new Set<string>(),
      now: () => Date.now(),
    };
    // Registered as the singleton so History's post-archive invalidation reaches it.
    const service: SessionRecoveryCandidateService = initializeSessionRecoveryCandidateService(deps);
    expect(service).toBeInstanceOf(SessionRecoveryCandidateService);
    const archiveInstance = vi.fn((instance: Instance, options: ArchiveInstanceOptions) =>
      history.archiveInstance(instance, 'completed', options));
    const run = () => archiveRecoverableSessionsToHistory({
      candidates: service, canArchive: () => true, archiveInstance, recordToolOutcome, clearToolOutcomes,
    });
    return { history, service, run, archiveInstance };
  }

  it('copies an unarchived top-level autosave into History and clears the candidate', async () => {
    const { history, service, run } = await setup([continuityState('crashed')]);
    expect(await service.listCandidates()).toHaveLength(1);

    const result = await run();

    expect(result).toEqual({ archived: 1, declined: 0, skipped: 0, failed: [] });
    const [archived] = history.getEntries();
    expect(archived).toMatchObject({
      displayName: 'Autosaved crashed',
      historyThreadId: 'thread-crashed',
      sessionId: 'session-crashed',
      originalInstanceId: 'crashed',
      provider: 'claude',
      workingDirectory: '/workspace/project',
      messageCount: 2,
      firstUserMessage: 'first prompt',
      createdAt: NOW - 4_000,
    });
    const conversation = await history.loadConversation(archived!.id);
    expect(conversation?.messages.map((item) => [item.id, item.type])).toEqual([
      ['crashed-u1', 'user'],
      ['crashed-a1', 'assistant'],
    ]);
    expect(await service.listCandidates()).toEqual([]);
  });

  it("files a phone-app member's autosave as theirs, not the owner's", async () => {
    const { history, run } = await setup([continuityState('hers', { mobileProfileId: 'member-1' })]);

    expect(await run()).toMatchObject({ archived: 1, failed: [] });

    expect(history.getEntries()[0]?.mobileProfileId).toBe('member-1');
  });

  it('retains extra folders in the archived metadata and compressed conversation', async () => {
    const { history } = await setup([]);
    const { createInstance } = await import('../../shared/types/instance.types');
    const directories = ['/workspace/second-project'];
    const instance = Object.assign(createInstance({ workingDirectory: '/workspace/project', provider: 'opencode' }), {
      additionalDirectories: directories,
      status: 'idle' as const,
      outputBuffer: [message('folders-user', 'user', 'inspect both projects', NOW)],
    });

    await history.archiveInstance(instance);
    directories.push('/workspace/later-change');

    const [archived] = history.getEntries();
    expect(archived?.additionalDirectories).toEqual(['/workspace/second-project']);
    expect((await history.loadConversation(archived!.id))?.entry.additionalDirectories)
      .toEqual(['/workspace/second-project']);
  });

  it('carries major-only placement and the original worker through startup archival into compressed History', async () => {
    const nodePlacement = { requiresOpenCodeMajor: 2 as const, preferNodeId: 'other-worker' };
    const state = continuityState('major-only', { provider: 'opencode', nodePlacement, executionLocation: { type: 'remote', nodeId: 'original-worker' } });
    const { history, run, archiveInstance } = await setup([JSON.parse(JSON.stringify(state)) as SessionState]);
    expect(await run()).toMatchObject({ archived: 1, failed: [] });
    expect(archiveInstance.mock.calls[0]?.[0]).toMatchObject({ nodePlacement, executionLocation: { type: 'remote', nodeId: 'original-worker' } });
    const [archived] = history.getEntries();
    expect((await history.loadConversation(archived!.id))?.entry.nodePlacement).toEqual(nodePlacement);
  });

  it('carries autosaved OpenCode folders through recovery into History', async () => {
    const state = continuityState('folders', {
      provider: 'opencode',
      additionalDirectories: ['/workspace/second-project'],
    });
    const { history, run, archiveInstance } = await setup([state]);

    expect(await run()).toEqual({ archived: 1, declined: 0, skipped: 0, failed: [] });

    expect(archiveInstance).toHaveBeenCalledWith(expect.objectContaining({
      provider: 'opencode', additionalDirectories: ['/workspace/second-project'],
    }), expect.any(Object));
    const [archived] = history.getEntries();
    expect((await history.loadConversation(archived!.id))?.entry.additionalDirectories)
      .toEqual(['/workspace/second-project']);
  });

  it('retains the original worker through startup archival and refuses an offline folder restore', async () => {
    const state = Object.assign(continuityState('remote-folders', {
      provider: 'opencode', additionalDirectories: ['/workspace/second-project'],
    }), { executionLocation: { type: 'remote' as const, nodeId: 'worker-placeholder' } });
    const { history, run, archiveInstance } = await setup([JSON.parse(JSON.stringify(state)) as SessionState]);

    expect(await run()).toEqual({ archived: 1, declined: 0, skipped: 0, failed: [] });
    const archivedInstance = archiveInstance.mock.calls[0]![0];
    expect(archivedInstance.executionLocation).toEqual({ type: 'remote', nodeId: 'worker-placeholder' });
    const [archived] = history.getEntries();
    expect(archived?.executionLocation).toEqual({ type: 'remote', nodeId: 'worker-placeholder' });
    expect((await history.loadConversation(archived!.id))?.entry.executionLocation)
      .toEqual({ type: 'remote', nodeId: 'worker-placeholder' });

    const { HistoryRestoreCoordinator } = await import('./history-restore-coordinator');
    const restore = new HistoryRestoreCoordinator({ history: () => history, isRemoteNodeReachable: () => false });
    const createInstance = vi.fn();
    await expect(restore.restore({ createInstance } as never, archived!.id))
      .rejects.toMatchObject({ code: 'ADDITIONAL_DIRECTORIES_NODE_UNAVAILABLE' });
    expect(createInstance).not.toHaveBeenCalled();
  });

  it('clones the worker descriptor rather than sharing the saved state object', async () => {
    const { buildArchiveInstanceFromRecovery } = await import('./archive-recoverable-sessions');
    const state = Object.assign(continuityState('remote-clone', { provider: 'opencode' }), {
      executionLocation: { type: 'remote' as const, nodeId: 'worker-placeholder' },
    });
    const prepared = buildArchiveInstanceFromRecovery({ candidate: { ...metadataFor(state), recoveredMessageCount: 2, reason: 'unarchived' }, continuityState: state, historyConversation: null });
    state.executionLocation.nodeId = 'changed-placeholder';
    expect(prepared?.instance.executionLocation).toEqual({ type: 'remote', nodeId: 'worker-placeholder' });
  });

  it('does not archive malformed worker provenance as a local folder session', async () => {
    const state = Object.assign(continuityState('bad-worker', {
      provider: 'opencode', additionalDirectories: ['/workspace/second-project'],
    }), { executionLocation: { type: 'remote' as const, nodeId: '' } });
    const { history, run } = await setup([state]);
    expect(await run()).toMatchObject({ archived: 0, failed: [{ instanceId: 'bad-worker' }] });
    expect(history.getEntries()).toEqual([]);
  });

  it('merges a newer autosave with the existing History entry instead of replacing it', async () => {
    // The session kept going after its History archive was written, then crashed.
    const later = Date.now() + 60_000;
    const state = continuityState('continued', {
      conversationHistory: [
        // Continuity keeps only a recent window; the opening exchange is History-only.
        entry('continued-u2', 'user', 'second prompt', later),
        entry('continued-a2', 'assistant', 'second answer', later + 1_000),
      ],
    });
    const { history, service, run } = await setup([state]);
    const { createInstance } = await import('../../shared/types/instance.types');
    const earlier = createInstance({
      displayName: 'Autosaved continued',
      workingDirectory: '/workspace/project',
      provider: 'claude',
      historyThreadId: 'thread-continued',
      sessionId: 'session-continued',
    });
    earlier.id = 'earlier-generation';
    earlier.status = 'idle';
    earlier.outputBuffer = [
      message('continued-u1', 'user', 'first prompt', NOW - 60_000),
      message('continued-a1', 'assistant', 'first answer', NOW - 59_000),
    ];
    await history.archiveInstance(earlier, 'completed');
    service.invalidate();
    expect((await service.listCandidates()).map((item) => item.reason)).toEqual(['newer-than-history']);

    await run();

    const entries = history.getEntries();
    expect(entries).toHaveLength(1);
    const conversation = await history.loadConversation(entries[0]!.id);
    expect(conversation?.messages.map((item) => item.id)).toEqual([
      'continued-u1', 'continued-a1', 'continued-u2', 'continued-a2',
    ]);
    expect(await service.listCandidates()).toEqual([]);
  });

  it('treats History as covering a session whose archive holds a message without id or time', async () => {
    // 2026-10-13: Codex's "stopped retrying" notice was archived with no id and
    // no timestamp, and the whole archive stopped counting as coverage.
    const state = continuityState('idless');
    const { history, service, run, archiveInstance } = await setup([state]);
    const { createInstance } = await import('../../shared/types/instance.types');
    const closed = createInstance({
      displayName: 'Autosaved idless',
      workingDirectory: '/workspace/project',
      provider: 'claude',
      historyThreadId: 'thread-idless',
      sessionId: 'session-idless',
    });
    closed.id = 'idless';
    closed.status = 'idle';
    closed.outputBuffer = [
      message('idless-u1', 'user', 'first prompt', NOW - 4_000),
      message('idless-a1', 'assistant', 'first answer', NOW - 3_000),
      { type: 'system', content: 'Codex stopped retrying the provider failure. Work is preserved.' } as OutputMessage,
    ];
    await history.archiveInstance(closed, 'error');
    service.invalidate();

    const coverage = await history.getRecoveryCoverage([{
      recoveryKey: 'history:claude:thread-idless', provider: 'claude', historyThreadId: 'thread-idless',
    }]);
    expect(coverage.get('history:claude:thread-idless')).toMatchObject({ messageCount: 3 });
    expect(await service.listCandidates()).toEqual([]);
    const result = await run();
    expect(result).toEqual({ archived: 0, declined: 0, skipped: 0, failed: [] });
    expect(archiveInstance).not.toHaveBeenCalled();
    const [archived] = history.getEntries();
    const conversation = await history.loadConversation(archived!.id);
    expect(conversation?.messages[2]).toMatchObject({
      id: `${archived!.id}:repaired:2`,
      timestamp: NOW - 3_000,
      type: 'system',
    });
  });

  async function archiveEarlierRun(
    history: Awaited<ReturnType<typeof setup>>['history'],
    id: string,
    outputBuffer: OutputMessage[],
  ): Promise<void> {
    const { createInstance } = await import('../../shared/types/instance.types');
    const closed = createInstance({
      displayName: `Autosaved ${id}`,
      workingDirectory: '/workspace/project',
      provider: 'claude',
      historyThreadId: `thread-${id}`,
      sessionId: `session-${id}`,
    });
    closed.id = id;
    closed.status = 'idle';
    closed.outputBuffer = outputBuffer;
    await history.archiveInstance(closed, 'completed');
  }

  it('merges newer autosaved work into the History entry of that same runtime', async () => {
    const later = Date.now() + 60_000;
    const state = continuityState('samerun', {
      conversationHistory: [
        entry('samerun-u2', 'user', 'second prompt', later),
        entry('samerun-a2', 'assistant', 'second answer', later + 1_000),
      ],
    });
    const { history, service, run, archiveInstance } = await setup([state]);
    await archiveEarlierRun(history, 'samerun', [
      message('samerun-u1', 'user', 'first prompt', NOW - 60_000),
      message('samerun-a1', 'assistant', 'first answer', NOW - 59_000),
    ]);
    service.invalidate();
    expect((await service.listCandidates()).map((item) => item.reason)).toEqual(['newer-than-history']);

    expect(await run()).toEqual({ archived: 1, declined: 0, skipped: 0, failed: [] });

    expect(archiveInstance).toHaveBeenCalledWith(expect.anything(), { fromAutosave: true, allowSameInstanceRearchive: true });
    const entries = history.getEntries();
    expect(entries).toHaveLength(1);
    expect(entries[0]?.originalInstanceId).toBe('samerun');
    const conversation = await history.loadConversation(entries[0]!.id);
    expect(conversation?.messages.map((item) => item.id)).toEqual([
      'samerun-u1', 'samerun-a1', 'samerun-u2', 'samerun-a2',
    ]);
    expect(await service.listCandidates()).toEqual([]);
  });

  it('keeps offering an autosave whose runtime History holds only in a copy it cannot verify', async () => {
    // A damaged History file may leave the autosave as the only good copy, so it
    // stays in the banner and the startup pass must not write over History.
    const { history, service, run, archiveInstance } = await setup([continuityState('damaged')]);
    await archiveEarlierRun(history, 'damaged', [
      message('damaged-u1', 'user', 'first prompt', NOW - 4_000),
      { ...message('damaged-x', 'assistant', 'unreadable', NOW - 3_500), type: 'robot' as OutputMessage['type'] },
    ]);
    service.invalidate();

    expect((await service.listCandidates()).map((item) => [item.sourceInstanceId, item.reason]))
      .toEqual([['damaged', 'unarchived']]);
    expect(await run()).toEqual({ archived: 0, declined: 1, skipped: 0, failed: [] });
    expect(archiveInstance).toHaveBeenCalledWith(expect.anything(), { fromAutosave: true, allowSameInstanceRearchive: false });
    const [kept] = history.getEntries();
    const conversation = await history.loadConversation(kept!.id);
    expect(conversation?.messages.map((item) => item.id)).toEqual(['damaged-u1', 'damaged-x']);
  });

  it('folds in output the crashed runtime spilled to disk before its autosave window', async () => {
    const { history, run } = await setup([continuityState('spilled')]);
    const { getOutputStorageManager } = await import('../memory/output-storage');
    await getOutputStorageManager().storeMessages('spilled', [
      message('spilled-u0', 'user', 'opening prompt only on disk', NOW - 9_000),
      message('spilled-a0', 'assistant', 'opening answer only on disk', NOW - 8_000),
    ]);

    await run();

    const [archived] = history.getEntries();
    const conversation = await history.loadConversation(archived!.id);
    expect(conversation?.messages.map((item) => item.id)).toEqual([
      'spilled-u0', 'spilled-a0', 'spilled-u1', 'spilled-a1',
    ]);
    expect(archived?.firstUserMessage).toBe('opening prompt only on disk');
  });

  it('keeps the archived tool outcomes of a thread it merges into', async () => {
    const later = Date.now() + 60_000;
    const state = continuityState('outcomes', {
      conversationHistory: [entry('outcomes-u2', 'user', 'second prompt', later)],
    });
    const { history, service, run } = await setup([state]);
    const { createInstance } = await import('../../shared/types/instance.types');
    const { recordToolOutcome } = await import('../learning/tool-outcome-store');
    const earlier = createInstance({
      workingDirectory: '/workspace/project',
      provider: 'claude',
      historyThreadId: 'thread-outcomes',
      sessionId: 'session-outcomes',
    });
    earlier.id = 'earlier-outcomes';
    earlier.status = 'idle';
    earlier.outputBuffer = [message('outcomes-u1', 'user', 'first prompt', NOW - 60_000)];
    recordToolOutcome('earlier-outcomes', {
      ...message('outcomes-o1', 'tool_outcome', 'exit 1', NOW - 59_000),
      metadata: { tool_use_id: 'toolu_1', is_error: true },
    });
    await history.archiveInstance(earlier, 'completed');
    service.invalidate();

    await run();

    const [archived] = history.getEntries();
    const conversation = await history.loadConversation(archived!.id);
    expect(conversation?.messages.map((item) => [item.id, item.type])).toEqual([
      ['outcomes-u1', 'user'],
      ['outcomes-o1', 'tool_outcome'],
      ['outcomes-u2', 'user'],
    ]);
  });

  it('leaves child and legacy autosaves for manual recovery', async () => {
    const legacy = continuityState('legacy');
    delete legacy.parentId;
    const { history, service, run, archiveInstance } = await setup([
      continuityState('child', { parentId: 'parent-instance' }),
      legacy,
    ]);

    const result = await run();

    expect(result).toEqual({ archived: 0, declined: 0, skipped: 0, failed: [] });
    expect(archiveInstance).not.toHaveBeenCalled();
    expect(history.getEntries()).toEqual([]);
    expect((await service.listCandidates()).map((item) => item.sourceInstanceId)).toEqual(['legacy']);
  });

  it('files an internal session in History hidden and never offers it for recovery', async () => {
    const { history, service, run } = await setup([
      continuityState('node-run', { hideFromProjectRail: true }),
      continuityState('own'),
    ]);
    expect((await service.listCandidates()).map((item) => item.sourceInstanceId)).toEqual(['own']);

    const result = await run();

    expect(result).toEqual({ archived: 2, declined: 0, skipped: 0, failed: [] });
    const byInstance = new Map(history.getEntries().map((item) => [item.originalInstanceId, item]));
    expect(byInstance.get('node-run')?.hideFromProjectRail).toBe(true);
    expect(byInstance.get('own')?.hideFromProjectRail).toBeUndefined();
    expect(await service.listCandidates()).toEqual([]);
  });

  it('files a crash-recovered Sort out agent with its folder, so reopening it keeps its tools', async () => {
    const { history, run } = await setup([
      continuityState('sort-out', { planQueueSetAsideFolder: '/work/project' }),
      continuityState('own'),
    ]);

    await run();

    const byInstance = new Map(history.getEntries().map((item) => [item.originalInstanceId, item]));
    expect(byInstance.get('sort-out')?.planQueueSetAsideFolder).toBe('/work/project');
    expect(byInstance.get('own')?.planQueueSetAsideFolder).toBeUndefined();
  });

  it('files a crash-recovered Linear run session with its mark, so reopening it keeps Linear\'s tools away', async () => {
    const { history, run } = await setup([
      continuityState('ticket', { linearRunSession: true }),
      continuityState('own'),
    ]);

    await run();

    const byInstance = new Map(history.getEntries().map((item) => [item.originalInstanceId, item]));
    expect(byInstance.get('ticket')?.linearRunSession).toBe(true);
    expect(byInstance.get('own')?.linearRunSession).toBeUndefined();
  });

  it('files a crash-recovered session that an email started as one, so reopening it still only reads', async () => {
    const { history, run } = await setup([
      continuityState('ticket', { mailTriage: true }),
      continuityState('own'),
    ]);

    await run();

    const byInstance = new Map(history.getEntries().map((item) => [item.originalInstanceId, item]));
    expect(byInstance.get('ticket')?.mailTriage).toBe(true);
    expect(byInstance.get('own')?.mailTriage).toBeUndefined();
  });

  it('files a crash-recovered session the user switched off for the watcher with that switch, so reopening it keeps it off', async () => {
    const { history, run } = await setup([
      continuityState('muted', { watcherMuted: true }),
      continuityState('own'),
    ]);

    await run();

    const byInstance = new Map(history.getEntries().map((item) => [item.originalInstanceId, item]));
    expect(byInstance.get('muted')?.watcherMuted).toBe(true);
    expect(byInstance.get('own')?.watcherMuted).toBeUndefined();
  });

  it('archives only the unattended temporary session after a crash', async () => {
    const { automationProvenanceFromMetadata } = await import('../session/continuity-automation-provenance');
    const workingDirectory = '/private/tmp/aio-review-check/one';
    const { history, run } = await setup([
      continuityState('quiet', { workingDirectory, automation: automationProvenanceFromMetadata({ automationHidden: true }) }),
      continuityState('taken-over', { workingDirectory, automation: automationProvenanceFromMetadata({
        automationHidden: true, automationRevealed: true,
      }) }),
      continuityState('own', { workingDirectory }),
    ]);
    expect(await run()).toMatchObject({ archived: 3, failed: [] });
    const entries = history.getEntries();
    expect(entries.filter(entry => entry.archivedAt).map(entry => entry.originalInstanceId)).toEqual(['quiet']);
    expect(entries.some(entry => entry.isAutomation)).toBe(false);
  });

  it('keeps temporary chats visible after a crash if they failed or were waiting for a person', async () => {
    const { createInstance } = await import('../../shared/types/instance.types');
    const { instanceToContinuityState } = await import('../session/session-continuity-instance-state');
    const { createInitialUserMessage } = await import('../instance/lifecycle/initial-user-message');
    const statuses = ['failed', 'error', 'waiting_for_input', 'waiting_for_permission'] as const;
    const states = statuses.map(status => {
      const instance = createInstance({
        workingDirectory: '/private/tmp/aio-review-check/one', metadata: { automationHidden: true },
        historyThreadId: status, provider: 'claude',
      });
      instance.status = status;
      const opening = createInitialUserMessage({
        workingDirectory: instance.workingDirectory,
        agentOpeningPrompt: { text: 'review', beforeDispatch: vi.fn(), onDelivery: vi.fn() },
      })!;
      expect(opening.type).toBe('system');
      instance.outputBuffer = [opening];
      return instanceToContinuityState(instance, { persistSessionContent: true, redactToolOutputs: false });
    });
    const { history, run } = await setup(states);
    expect(await run()).toMatchObject({ archived: statuses.length, failed: [] });
    expect(history.getEntries().filter(item => !item.archivedAt).map(item => item.historyThreadId).sort())
      .toEqual([...statuses].sort());
  });

  it('files crash-recovered automation runs with the labels a clean shutdown would give them', async () => {
    const { history, run } = await setup([
      continuityState('quiet', { automation: { automationId: 'auto-1', hidden: true, runSucceeded: true } }),
      continuityState('taken-over', {
        automation: { automationId: 'auto-1', hidden: true, runSucceeded: true, revealed: true },
      }),
      continuityState('unfinished', { automation: { automationId: 'auto-1', hidden: true } }),
      continuityState('visible-automation', { automation: { automationId: 'auto-2' } }),
    ]);

    await run();

    const byInstance = new Map(history.getEntries().map((item) => [item.originalInstanceId, item]));
    expect(byInstance.get('quiet')).toMatchObject({ isAutomation: true, isHiddenAutomation: true });
    for (const visible of ['taken-over', 'unfinished', 'visible-automation']) {
      expect(byInstance.get(visible), visible).toMatchObject({ isAutomation: true });
      expect(byInstance.get(visible)?.isHiddenAutomation, visible).toBeUndefined();
    }
  });

  it('does not resurrect a thread the user deleted from History', async () => {
    const { history, service, run, archiveInstance } = await setup([continuityState('deleted')]);
    await run();
    const [archived] = history.getEntries();
    await history.deleteEntry(archived!.id);
    service.invalidate();

    expect(await service.listCandidates()).toEqual([]);
    archiveInstance.mockClear();
    await run();
    expect(archiveInstance).not.toHaveBeenCalled();
    expect(history.getEntries()).toEqual([]);
  });

  it('does not refill History with autosaves from before a clear', async () => {
    const { history, service, run } = await setup([continuityState('cleared')]);
    await history.clearAll();
    service.invalidate();

    await run();

    expect(history.getEntries()).toEqual([]);
    expect(await service.listCandidates()).toEqual([]);
  });

  it.each(['reading messages', 'saving the conversation'])(
    'respects a History clear while %s and leaves no file to recover on restart', async (stage) => {
      const { history, service, run } = await setup([continuityState('clearing')]);
      const { getOutputStorageManager } = await import('../memory/output-storage');
      const rename = fs.promises.rename;
      const clear = vi.spyOn(history, 'clearAll');
      const pause = stage === 'reading messages'
        ? vi.spyOn(getOutputStorageManager(), 'loadMessages').mockImplementationOnce(async () => {
          await history.clearAll();
          return [];
        })
        : vi.spyOn(fs.promises, 'rename').mockImplementation(async (from, to) => {
          if (String(to).endsWith('.json.gz')) await history.clearAll();
          return rename(from, to);
        });
      try {
        const result = await run();
        expect(clear).toHaveBeenCalledOnce();
        expect(result).toMatchObject({ archived: 0, failed: [] });
        expect(history.getEntries()).toEqual([]);
        expect(fs.readdirSync(history.getStoragePath()).filter(file => file.endsWith('.json.gz'))).toEqual([]);
        expect(await service.listCandidates()).toEqual([]);
      } finally {
        pause.mockRestore();
        clear.mockRestore();
      }
    },
  );

  it('counts a candidate that fails validation and still archives the rest', async () => {
    const broken = continuityState('broken');
    broken.conversationHistory.push({
      ...entry('broken-x', 'assistant', 'unreadable', NOW - 2_000),
      role: 'robot' as ConversationEntry['role'],
    });
    const { history, run } = await setup([broken, continuityState('healthy')]);

    const result = await run();

    expect(result).toEqual({
      archived: 1,
      declined: 0,
      skipped: 0,
      failed: [{ instanceId: 'broken', error: 'Recovery candidate validation failed' }],
    });
    expect(history.getEntries().map((item) => item.historyThreadId)).toEqual(['thread-healthy']);
  });
});
