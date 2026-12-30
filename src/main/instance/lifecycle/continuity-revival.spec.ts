/**
 * Revival rebuilds a new instance from durable session state and keeps only the
 * newest slice of it, so it is another place the user's opening prompt can be
 * dropped for good. See prompt-retention.ts.
 */

import { describe, expect, it, vi } from 'vitest';

const revivalMembers = vi.hoisted(() => new Map<string, unknown>());
vi.mock('../../mobile-gateway/mobile-device-registry', () => ({
  getMobileDeviceRegistry: () => ({ getMember: (profileId: string) => revivalMembers.get(profileId) }),
}));
import type { ConversationData } from '../../../shared/types/history.types';
import type { Instance, InstanceCreateConfig, OutputMessage } from '../../../shared/types/instance.types';
import type { ResolvedRecoveryCandidate } from '../../session/session-recovery-candidate-service';
import type { SessionState, StoppedHelper } from '../../session/session-continuity.types';
import { computeResumeConfigFingerprint } from './session-recovery';
import { reviveContinuitySession } from './continuity-revival';
import {
  stoppedHelperNoticeText,
  stoppedHelperUserText,
} from '../../session/stopped-helper-resume-notice';

const NOW = Date.UTC(2026, 7, 30, 12);

function history(count: number) {
  return Array.from({ length: count }, (_, i) => ({
    id: `msg-${i}`,
    role: i === 0 ? 'user' : 'assistant',
    content: i === 0 ? 'Migrate the billing service.' : `turn ${i}`,
    timestamp: i + 1,
  }));
}

function makeDeps(entryCount: number) {
  const createInstance = vi.fn(async (config: InstanceCreateConfig) =>
    ({ id: 'revived-1', ...config }) as unknown as Instance);
  const deps = {
    resumeSession: vi.fn(async () => ({
      sessionId: 'sess-1',
      workingDirectory: '/repo',
      displayName: 'Revived',
      conversationHistory: history(entryCount),
    }) as unknown as SessionState),
    createInstance,
    queueContinuityPreamble: vi.fn(),
    takeStoppedHelpers: vi.fn(async (): Promise<StoppedHelper[] | null> => null),
    now: () => NOW,
  };
  return { deps, createInstance };
}

function archivedConversation(messages: OutputMessage[]): ConversationData {
  return {
    entry: {
      id: 'history-entry-1',
      displayName: 'Recovered fixture',
      historyThreadId: 'history-thread-1',
      createdAt: NOW - 20_000,
      endedAt: NOW - 10_000,
      workingDirectory: '/repo',
      messageCount: messages.length,
      firstUserMessage: 'Opening fixture request',
      lastUserMessage: 'Opening fixture request',
      status: 'terminated',
      originalInstanceId: 'source-1',
      parentId: null,
      sessionId: 'archived-provider-session',
      provider: 'claude',
    },
    messages,
  };
}

function resolvedCandidate(
  overrides: {
    state?: Partial<SessionState>;
    historyMessages?: OutputMessage[];
  } = {},
): ResolvedRecoveryCandidate {
  const workingDirectory = '/repo';
  const provider = 'claude' as const;
  const state: SessionState = {
    instanceId: 'source-1',
    historyThreadId: 'history-thread-1',
    displayName: 'Recovered fixture',
    agentId: 'build',
    modelId: 'opus',
    provider,
    workingDirectory,
    conversationHistory: [
      {
        id: 'continuity-replay-user',
        role: 'user',
        content: 'Opening fixture request',
        timestamp: NOW - 8_000,
      },
      {
        id: 'continuity-suffix',
        role: 'assistant',
        content: 'Recovered suffix',
        timestamp: NOW - 2_000,
        toolUse: {
          toolName: 'FixtureTool',
          input: { value: 'placeholder' },
        },
      },
    ],
    contextUsage: { used: 12, total: 1_000 },
    pendingTasks: [],
    environmentVariables: {},
    activeFiles: [],
    skillsLoaded: [],
    hooksActive: [],
    resumeCursor: {
      provider,
      threadId: 'native-thread-1',
      workspacePath: workingDirectory,
      capturedAt: NOW - 1_000,
      scanSource: 'native',
      configFingerprint: computeResumeConfigFingerprint({
        provider,
        model: 'opus',
        cwd: workingDirectory,
      }),
    },
    ...overrides.state,
  };
  const historyMessages = overrides.historyMessages ?? [
    {
      id: 'archived-user',
      type: 'user',
      content: 'Opening fixture request',
      timestamp: NOW - 8_500,
      metadata: { fixture: true },
    },
    {
      id: 'archived-assistant',
      type: 'assistant',
      content: 'Archived response',
      timestamp: NOW - 5_000,
    },
  ];
  return {
    candidate: {
      recoveryKey: 'history:claude:history-thread-1',
      sourceInstanceId: 'source-1',
      historyThreadId: 'history-thread-1',
      provider,
      modelId: 'opus',
      displayName: 'Recovered fixture',
      workingDirectory,
      lastActivityAt: NOW - 1_000,
      historyCoveredThrough: NOW - 5_000,
      recoveredMessageCount: 1,
      reason: 'newer-than-history',
      nativeResumeAvailable: true,
    },
    continuityState: state,
    historyConversation: archivedConversation(historyMessages),
  };
}

function makeCrashDeps(options: {
  readyPromise?: Promise<void>;
  replacementStatus?: Instance['status'];
} = {}) {
  const replacement = (config: InstanceCreateConfig) => ({
    id: 'replacement-1',
    status: options.replacementStatus ?? 'idle',
    readyPromise: options.readyPromise,
    ...config,
  }) as unknown as Instance;
  const createInstance = vi.fn(async (config: InstanceCreateConfig) => replacement(config));
  const publish = vi.fn();
  const rollback = vi.fn(async () => undefined);
  const createRecoveryInstance = vi.fn(async (config: InstanceCreateConfig) => ({
    instance: replacement(config),
    publish,
    rollback,
  }));
  return {
    deps: {
      resumeSession: vi.fn(),
      createInstance,
      createRecoveryInstance,
      queueContinuityPreamble: vi.fn(),
      now: () => NOW,
    },
    createInstance,
    createRecoveryInstance,
    publish,
    rollback,
  };
}

describe('reviveContinuitySession prompt retention', () => {
  it('carries an opening prompt that falls outside the restored window', async () => {
    const { deps, createInstance } = makeDeps(150);

    const result = await reviveContinuitySession(deps, {
      sourceInstanceId: 'src-1',
      initialPrompt: 'continue',
      reason: 'doc-review-submission',
    });

    const config = createInstance.mock.calls[0][0];
    // The opening prompt is genuinely outside the restored buffer...
    expect(config.initialOutputBuffer?.some((m) => m.content === 'Migrate the billing service.'))
      .toBe(false);
    // ...but survives on the retained set.
    expect(config.initialRetainedPrompts?.map((m) => m.content))
      .toEqual(['Migrate the billing service.']);
    expect(result).toEqual({ instanceId: 'revived-1', restoreMode: 'native' });
  });

  it('retains nothing when the whole history fits in the restored window', async () => {
    const { deps, createInstance } = makeDeps(10);

    await reviveContinuitySession(deps, {
      sourceInstanceId: 'src-1',
      initialPrompt: 'continue',
      reason: 'doc-review-submission',
    });

    const config = createInstance.mock.calls[0][0];
    expect(config.initialRetainedPrompts).toEqual([]);
    expect(config.initialOutputBuffer?.some((m) => m.content === 'Migrate the billing service.'))
      .toBe(true);
  });
});

describe('reviveContinuitySession session watcher mute', () => {
  it('carries the mute onto a session woken from its saved state', async () => {
    const { deps, createInstance } = makeDeps(10);
    deps.resumeSession.mockResolvedValueOnce({
      sessionId: 'sess-1', workingDirectory: '/repo', displayName: 'Revived', conversationHistory: history(10), watcherMuted: true,
    } as unknown as SessionState);

    await reviveContinuitySession(deps, { sourceInstanceId: 'src-1', initialPrompt: 'continue', reason: 'doc-review-submission' });

    expect(createInstance.mock.calls[0][0].watcherMuted).toBe(true);
  });

  it('leaves a session that was never muted unmuted', async () => {
    const { deps, createInstance } = makeDeps(10);

    await reviveContinuitySession(deps, { sourceInstanceId: 'src-1', initialPrompt: 'continue', reason: 'doc-review-submission' });

    expect('watcherMuted' in createInstance.mock.calls[0][0]).toBe(false);
  });

  it('keeps the Linear run mark on a session woken by a document review, and gives none to any other', async () => {
    const marked = makeDeps(10);
    marked.deps.resumeSession.mockResolvedValueOnce({
      sessionId: 'sess-1', workingDirectory: '/repo', displayName: 'Revived', conversationHistory: history(10), linearRunSession: true,
    } as unknown as SessionState);
    await reviveContinuitySession(marked.deps, { sourceInstanceId: 'src-1', initialPrompt: 'continue', reason: 'doc-review-submission' });
    expect(marked.createInstance.mock.calls[0][0].metadata).toMatchObject({ linearRunSession: true, continuityRevival: true });

    const plain = makeDeps(10);
    await reviveContinuitySession(plain.deps, { sourceInstanceId: 'src-1', initialPrompt: 'continue', reason: 'doc-review-submission' });
    expect(plain.createInstance.mock.calls[0][0].metadata).not.toHaveProperty('linearRunSession');
  });

  it('keeps a session that an email started to reading when a document review wakes it', async () => {
    const marked = makeDeps(10);
    marked.deps.resumeSession.mockResolvedValueOnce({
      sessionId: 'sess-1', workingDirectory: '/repo', displayName: 'Revived', conversationHistory: history(10), mailTriage: true,
    } as unknown as SessionState);
    await reviveContinuitySession(marked.deps, { sourceInstanceId: 'src-1', initialPrompt: 'continue', reason: 'doc-review-submission' });
    expect(marked.createInstance.mock.calls[0][0].metadata).toMatchObject({ mailTriage: true, continuityRevival: true });

    const plain = makeDeps(10);
    await reviveContinuitySession(plain.deps, { sourceInstanceId: 'src-1', initialPrompt: 'continue', reason: 'doc-review-submission' });
    expect(plain.createInstance.mock.calls[0][0].metadata).not.toHaveProperty('mailTriage');
  });

  it('recovers a crashed session whose saved state an older build marked as a job tied to one account', async () => {
    const { deps, createRecoveryInstance } = makeCrashDeps();
    const oldState = { accountTied: true } as Partial<SessionState>;

    await reviveContinuitySession(deps, { sourceInstanceId: 'source-1', reason: 'crash-recovery', resolvedCandidate: resolvedCandidate({ state: oldState }) });

    expect(createRecoveryInstance).toHaveBeenCalledOnce();
  });

  it('carries the mute onto a crash-recovered session', async () => {
    const { deps, createRecoveryInstance } = makeCrashDeps();

    await reviveContinuitySession(deps, {
      sourceInstanceId: 'source-1', reason: 'crash-recovery', resolvedCandidate: resolvedCandidate({ state: { watcherMuted: true } }),
    });

    expect(createRecoveryInstance.mock.calls[0][0].watcherMuted).toBe(true);
  });
});

describe('reviveContinuitySession doc-review buffer fidelity', () => {
  it('revives tool traffic as typed tool messages rather than assistant/system text', async () => {
    const { deps, createInstance } = makeDeps(0);
    deps.resumeSession.mockResolvedValueOnce({
      sessionId: 'sess-1',
      workingDirectory: '/repo',
      displayName: 'Revived',
      conversationHistory: [
        { id: 'ask', role: 'user', content: 'Review it.', timestamp: 1 },
        {
          id: 'call', role: 'assistant', content: '', timestamp: 2,
          toolUse: { kind: 'call', toolName: 'view', callId: 'c1', input: { path: 'a.ts' } },
        },
        {
          id: 'result', role: 'tool', content: 'body', timestamp: 3,
          toolUse: { kind: 'result', toolName: 'view', resultForCallId: 'c1', input: null, output: 'body' },
        },
      ],
    } as unknown as SessionState);

    await reviveContinuitySession(deps, {
      sourceInstanceId: 'src-1',
      initialPrompt: 'continue',
      reason: 'doc-review-submission',
    });

    const buffer = createInstance.mock.calls[0][0].initialOutputBuffer ?? [];
    expect(buffer.map((m) => [m.id, m.type])).toEqual([
      ['continuity-ask', 'user'],
      ['continuity-call', 'tool_use'],
      ['continuity-result', 'tool_result'],
    ]);
    expect(buffer[1].metadata).toMatchObject({ id: 'c1', toolName: 'view' });
  });
});

describe('reviveContinuitySession crash recovery', () => {
  it('validates and starts a new native-resume instance with the lossless reconciled buffer', async () => {
    const resolved = resolvedCandidate();
    const original = structuredClone(resolved);
    const { deps, createRecoveryInstance, publish, rollback } = makeCrashDeps();

    const result = await reviveContinuitySession(deps, {
      sourceInstanceId: 'source-1',
      reason: 'crash-recovery',
      resolvedCandidate: resolved,
    });

    const config = createRecoveryInstance.mock.calls[0][0];
    expect(config).toMatchObject({
      historyThreadId: 'history-thread-1',
      sessionId: 'native-thread-1',
      resume: true,
      isRestoredSession: true,
      metadata: { transcriptKnown: false },
    });
    expect(config.initialPrompt).toBeUndefined();
    expect(config.initialOutputBuffer?.map((message) => message.id)).toEqual([
      'archived-user',
      'archived-assistant',
      'continuity-suffix',
    ]);
    expect(config.initialOutputBuffer?.[0]?.metadata).toEqual({ fixture: true });
    expect(config.initialOutputBuffer?.[2]).toMatchObject({
      type: 'tool_use',
      metadata: {
        toolName: 'FixtureTool',
        input: { value: 'placeholder' },
      },
    });
    expect(deps.queueContinuityPreamble).not.toHaveBeenCalled();
    expect(publish).toHaveBeenCalledOnce();
    expect(rollback).not.toHaveBeenCalled();
    expect(result).toEqual({
      instanceId: 'replacement-1',
      restoreMode: 'native',
      recoveredMessageCount: 1,
    });
    expect(resolved).toEqual(original);
  });

  it.each([
    ['expired cursor', { resumeCursor: {
      provider: 'claude',
      threadId: 'native-thread-1',
      workspacePath: '/repo',
      capturedAt: NOW - (8 * 24 * 60 * 60 * 1_000),
      scanSource: 'native' as const,
    } }],
    ['previous native failure', { nativeResumeFailedAt: NOW - 500 }],
    ['legacy native failure marker', { nativeResumeFailedAt: 0 }],
    ['cursor config mismatch', { resumeCursor: {
      provider: 'claude',
      threadId: 'native-thread-1',
      workspacePath: '/repo',
      capturedAt: NOW - 1_000,
      scanSource: 'native' as const,
      configFingerprint: 'mismatched-placeholder',
    } }],
  ])('uses replay for %s and queues continuity only after readiness', async (_label, state) => {
    let resolveReady: (() => void) | undefined;
    const readyPromise = new Promise<void>((resolve) => {
      resolveReady = resolve;
    });
    const resolved = resolvedCandidate({ state });
    const { deps, createRecoveryInstance, publish } = makeCrashDeps({ readyPromise });

    const pending = reviveContinuitySession(deps, {
      sourceInstanceId: 'source-1',
      reason: 'crash-recovery',
      resolvedCandidate: resolved,
    });
    await vi.waitFor(() => expect(createRecoveryInstance).toHaveBeenCalledOnce());
    expect(deps.queueContinuityPreamble).not.toHaveBeenCalled();
    resolveReady?.();
    const result = await pending;

    const config = createRecoveryInstance.mock.calls[0][0];
    expect(config.sessionId).toBeUndefined();
    expect(config.resume).toBeUndefined();
    expect(deps.queueContinuityPreamble).toHaveBeenCalledWith(
      'replacement-1',
      expect.stringContaining('replay fallback (crash-recovery)'),
    );
    expect(result.restoreMode).toBe('replay');
    expect(publish).toHaveBeenCalledOnce();
  });

  it("keeps a member's revived session theirs, on their worker, accounts and approvals", async () => {
    revivalMembers.set('member-1', {
      profileId: 'member-1',
      name: 'Second person',
      createdAt: 1,
      session: { workerNodeId: 'her-worker', workingDirectory: '/home/member/work', allowedAccounts: [{ provider: 'claude', id: 'acct-claude' }] },
    });
    const resolved = resolvedCandidate({ state: {
      mobileProfileId: 'member-1',
      accountProfileId: 'acct-claude',
      executionLocation: { type: 'remote', nodeId: 'her-worker' },
    } });
    const { deps, createRecoveryInstance } = makeCrashDeps();

    await reviveContinuitySession(deps, { sourceInstanceId: 'source-1', reason: 'crash-recovery', resolvedCandidate: resolved });

    expect(createRecoveryInstance.mock.calls[0][0]).toMatchObject({
      forceNodeId: 'her-worker',
      // The folder saved for her now, not the one the crashed session archived ('/repo').
      workingDirectory: '/home/member/work',
      yoloMode: true,
      allowedAccountProfileIds: ['acct-claude'],
      // Named, so a native resume stays on her account instead of falling to the default one.
      accountProfileId: 'acct-claude',
      metadata: { mobileProfileId: 'member-1', continuityRevival: true, reason: 'crash-recovery' },
    });
    revivalMembers.clear();
  });

  it.each([
    ['moved to another computer since', { executionLocation: { type: 'remote' as const, nodeId: 'old-worker' } }],
    ['with no computer recorded', {}],
    ['recorded as running here', { executionLocation: { type: 'local' as const } }],
  ])("does not revive a member's session that ran %s", async (_label, location) => {
    revivalMembers.set('member-1', {
      profileId: 'member-1', name: 'Second person', createdAt: 1,
      session: { workerNodeId: 'her-worker', workingDirectory: '/home/member/work', allowedAccounts: [{ provider: 'claude', id: 'acct-claude' }] },
    });
    const resolved = resolvedCandidate({ state: { mobileProfileId: 'member-1', ...location } });
    const { deps, createRecoveryInstance } = makeCrashDeps();

    await expect(reviveContinuitySession(deps, { sourceInstanceId: 'source-1', reason: 'crash-recovery', resolvedCandidate: resolved }))
      .rejects.toThrow('Recovery candidate validation failed');
    expect(createRecoveryInstance).not.toHaveBeenCalled();
    revivalMembers.clear();
  });

  it("does not revive a member's session on an AI they are allowed no account of any more", async () => {
    revivalMembers.set('member-1', {
      profileId: 'member-1', name: 'Second person', createdAt: 1,
      session: { workerNodeId: 'her-worker', workingDirectory: '/home/member/work', allowedAccounts: [{ provider: 'codex', id: 'acct-codex' }] },
    });
    const resolved = resolvedCandidate({ state: {
      mobileProfileId: 'member-1',
      executionLocation: { type: 'remote', nodeId: 'her-worker' },
    } });
    const { deps, createRecoveryInstance } = makeCrashDeps();

    await expect(reviveContinuitySession(deps, { sourceInstanceId: 'source-1', reason: 'crash-recovery', resolvedCandidate: resolved }))
      .rejects.toThrow('Recovery candidate validation failed');
    expect(createRecoveryInstance).not.toHaveBeenCalled();
    revivalMembers.clear();
  });

  it.each([['an account since unticked', 'acct-removed-tick'], ['the default account, never ticked', undefined]])(
    "does not revive a member's session that ran on %s", async (_label, accountProfileId) => {
      revivalMembers.set('member-1', {
        profileId: 'member-1', name: 'Second person', createdAt: 1,
        session: { workerNodeId: 'her-worker', workingDirectory: '/home/member/work', allowedAccounts: [{ provider: 'claude', id: 'acct-claude' }] },
      });
      const resolved = resolvedCandidate({ state: {
        mobileProfileId: 'member-1', accountProfileId, executionLocation: { type: 'remote', nodeId: 'her-worker' },
      } });
      const { deps, createRecoveryInstance } = makeCrashDeps();

      await expect(reviveContinuitySession(deps, { sourceInstanceId: 'source-1', reason: 'crash-recovery', resolvedCandidate: resolved }))
        .rejects.toThrow('Recovery candidate validation failed');
      expect(createRecoveryInstance).not.toHaveBeenCalled();
      revivalMembers.clear();
    });

  it("replays a member's session on a ticked account when there is nothing to resume natively", async () => {
    revivalMembers.set('member-1', {
      profileId: 'member-1', name: 'Second person', createdAt: 1,
      session: { workerNodeId: 'her-worker', workingDirectory: '/home/member/work', allowedAccounts: [{ provider: 'claude', id: 'acct-claude' }] },
    });
    const resolved = resolvedCandidate({ state: {
      mobileProfileId: 'member-1', accountProfileId: 'acct-removed-tick', nativeResumeFailedAt: NOW - 500,
      executionLocation: { type: 'remote', nodeId: 'her-worker' },
    } });
    const { deps, createRecoveryInstance } = makeCrashDeps();

    await reviveContinuitySession(deps, { sourceInstanceId: 'source-1', reason: 'crash-recovery', resolvedCandidate: resolved });

    expect(createRecoveryInstance).toHaveBeenCalledWith(expect.objectContaining({ allowedAccountProfileIds: ['acct-claude'] }));
    expect(createRecoveryInstance.mock.calls[0]![0]).not.toHaveProperty('accountProfileId');
    revivalMembers.clear();
  });

  it('revives the Set aside agent as the Set aside agent for its folder', async () => {
    const resolved = resolvedCandidate({ state: { planQueueSetAsideFolder: '/repo' } });
    const { deps, createRecoveryInstance } = makeCrashDeps();

    await reviveContinuitySession(deps, { sourceInstanceId: 'source-1', reason: 'crash-recovery', resolvedCandidate: resolved });

    expect(createRecoveryInstance.mock.calls[0][0].metadata).toMatchObject({ planQueueSetAsideFolder: '/repo', continuityRevival: true });
  });

  it('revives a Linear run session with its mark, and gives none to any other', async () => {
    const marked = makeCrashDeps();
    await reviveContinuitySession(marked.deps, { sourceInstanceId: 'source-1', reason: 'crash-recovery', resolvedCandidate: resolvedCandidate({ state: { linearRunSession: true } }) });
    expect(marked.createRecoveryInstance.mock.calls[0][0].metadata).toMatchObject({ linearRunSession: true, continuityRevival: true });

    const plain = makeCrashDeps();
    await reviveContinuitySession(plain.deps, { sourceInstanceId: 'source-1', reason: 'crash-recovery', resolvedCandidate: resolvedCandidate() });
    expect(plain.createRecoveryInstance.mock.calls[0][0].metadata).not.toHaveProperty('linearRunSession');
  });

  it('revives a session that an email started as one that only reads', async () => {
    const marked = makeCrashDeps();
    await reviveContinuitySession(marked.deps, { sourceInstanceId: 'source-1', reason: 'crash-recovery', resolvedCandidate: resolvedCandidate({ state: { mailTriage: true } }) });
    expect(marked.createRecoveryInstance.mock.calls[0][0].metadata).toMatchObject({ mailTriage: true, continuityRevival: true });

    const plain = makeCrashDeps();
    await reviveContinuitySession(plain.deps, { sourceInstanceId: 'source-1', reason: 'crash-recovery', resolvedCandidate: resolvedCandidate() });
    expect(plain.createRecoveryInstance.mock.calls[0][0].metadata).not.toHaveProperty('mailTriage');
  });

  it('gives no other revived session the Set aside marker', async () => {
    const { deps, createRecoveryInstance } = makeCrashDeps();

    await reviveContinuitySession(deps, { sourceInstanceId: 'source-1', reason: 'crash-recovery', resolvedCandidate: resolvedCandidate() });

    expect(createRecoveryInstance.mock.calls[0][0].metadata).not.toHaveProperty('planQueueSetAsideFolder');
  });

  it("revives a removed person's session as the owner's, as before", async () => {
    revivalMembers.clear();
    const resolved = resolvedCandidate({ state: { mobileProfileId: 'gone' } });
    const { deps, createRecoveryInstance } = makeCrashDeps();

    await reviveContinuitySession(deps, { sourceInstanceId: 'source-1', reason: 'crash-recovery', resolvedCandidate: resolved });

    const config = createRecoveryInstance.mock.calls[0][0];
    expect(config.metadata).not.toHaveProperty('mobileProfileId');
    expect(config.yoloMode).toBeUndefined();
  });

  it('rejects identity corruption before creating a replacement', async () => {
    const resolved = resolvedCandidate({ state: { instanceId: 'different-source' } });
    const original = structuredClone(resolved);
    const { deps, createRecoveryInstance } = makeCrashDeps();

    await expect(reviveContinuitySession(deps, {
      sourceInstanceId: 'source-1',
      reason: 'crash-recovery',
      resolvedCandidate: resolved,
    })).rejects.toThrow('Recovery candidate validation failed');

    expect(createRecoveryInstance).not.toHaveBeenCalled();
    expect(resolved).toEqual(original);
  });

  it('tears down only a partial replacement when startup fails', async () => {
    const startupFailure = new Error('fixture startup failure');
    const resolved = resolvedCandidate();
    const original = structuredClone(resolved);
    const { deps, rollback, publish } = makeCrashDeps({
      readyPromise: Promise.reject(startupFailure),
    });

    await expect(reviveContinuitySession(deps, {
      sourceInstanceId: 'source-1',
      reason: 'crash-recovery',
      resolvedCandidate: resolved,
    })).rejects.toThrow('Recovery replacement failed to start');

    expect(rollback).toHaveBeenCalledOnce();
    expect(rollback).toHaveBeenCalledWith(startupFailure);
    expect(publish).not.toHaveBeenCalled();
    expect(resolved).toEqual(original);
  });

  it('rolls back a seeded replay replacement when continuity queuing fails', async () => {
    const resolved = resolvedCandidate({ state: { resumeCursor: null } });
    const original = structuredClone(resolved);
    const { deps, createRecoveryInstance, rollback, publish } = makeCrashDeps();
    const queueFailure = new Error('fixture replay queue failure');
    deps.queueContinuityPreamble.mockImplementation(() => {
      throw queueFailure;
    });

    await expect(reviveContinuitySession(deps, {
      sourceInstanceId: 'source-1',
      reason: 'crash-recovery',
      resolvedCandidate: resolved,
    })).rejects.toThrow('Recovery replacement failed to start');

    expect(createRecoveryInstance.mock.calls[0][0].initialOutputBuffer).toHaveLength(3);
    expect(rollback).toHaveBeenCalledOnce();
    expect(rollback).toHaveBeenCalledWith(queueFailure);
    expect(publish).not.toHaveBeenCalled();
    expect(resolved).toEqual(original);
  });

  it('does not manufacture a history identity when the source has none', async () => {
    const resolved = resolvedCandidate({ state: {
      historyThreadId: undefined,
      sessionId: 'persisted-session-1',
      resumeCursor: null,
    } });
    resolved.candidate = {
      ...resolved.candidate,
      recoveryKey: 'session:claude:persisted-session-1',
      historyThreadId: undefined,
      nativeResumeAvailable: false,
    };
    resolved.historyConversation = null;
    const { deps, createRecoveryInstance } = makeCrashDeps();

    await reviveContinuitySession(deps, {
      sourceInstanceId: 'source-1',
      reason: 'crash-recovery',
      resolvedCandidate: resolved,
    });

    expect(createRecoveryInstance.mock.calls[0][0].historyThreadId).toBeUndefined();
  });

  it('restores a legacy role-tool record as a tool result', async () => {
    const resolved = resolvedCandidate({ state: {
      resumeCursor: null,
      conversationHistory: [{
        id: 'legacy-tool-result',
        role: 'tool',
        content: 'legacy fixture result',
        timestamp: NOW - 1_000,
      }],
    } });
    resolved.historyConversation = null;
    resolved.candidate.nativeResumeAvailable = false;
    const { deps, createRecoveryInstance } = makeCrashDeps();

    await reviveContinuitySession(deps, {
      sourceInstanceId: 'source-1',
      reason: 'crash-recovery',
      resolvedCandidate: resolved,
    });

    expect(createRecoveryInstance.mock.calls[0][0].initialOutputBuffer).toEqual([
      expect.objectContaining({
        id: 'legacy-tool-result', type: 'tool_result', content: 'legacy fixture result',
      }),
    ]);
  });
});


describe('continuity revival OpenCode extra folders', () => {
  it.each([false, true])('retains cloned roots during crash recovery (replay=%s)', async (replay) => {
    const directories = ['/repo/second', 'C:\\repo\\third'];
    const resolved = resolvedCandidate({ state: { provider: 'opencode', additionalDirectories: directories, resumeCursor: null } });
    resolved.candidate.provider = 'opencode';
    resolved.historyConversation = null;
    const { deps, createRecoveryInstance } = makeCrashDeps();
    if (!replay) resolved.continuityState.resumeCursor = { provider: 'opencode', threadId: 'oc-session', workspacePath: '/repo', capturedAt: NOW - 100, scanSource: 'native' };
    await reviveContinuitySession(deps, { sourceInstanceId: 'source-1', reason: 'crash-recovery', resolvedCandidate: resolved });
    const config = createRecoveryInstance.mock.calls[0][0];
    expect(config).toMatchObject({ provider: 'opencode', additionalDirectories: directories });
    expect(config.additionalDirectories).not.toBe(directories);
  });
  it('retains folder roots for document-review revival', async () => {
    const { deps, createInstance } = makeDeps(0);
    deps.resumeSession.mockResolvedValueOnce({ provider: 'opencode', workingDirectory: '/repo', additionalDirectories: ['/repo/second'], conversationHistory: [] } as unknown as SessionState);
    await reviveContinuitySession(deps, { sourceInstanceId: 'src-1', initialPrompt: 'continue', reason: 'doc-review-submission' });
    expect(createInstance.mock.calls[0][0]).toMatchObject({ provider: 'opencode', additionalDirectories: ['/repo/second'] });
  });
  it('refuses a corrupted folder list before starting recovery', async () => {
    const resolved = resolvedCandidate({ state: { provider: 'opencode', additionalDirectories: ['relative-root'] } });
    resolved.candidate.provider = 'opencode';
    resolved.historyConversation = null;
    const { deps, createRecoveryInstance } = makeCrashDeps();
    await expect(reviveContinuitySession(deps, { sourceInstanceId: 'source-1', reason: 'crash-recovery', resolvedCandidate: resolved })).rejects.toThrow('validation');
    expect(createRecoveryInstance).not.toHaveBeenCalled();
  });
});


describe('recovery transcript completeness proof', () => {
  it.each([undefined, false])('uses history loading for an old or incomplete transcript (%s)', async (complete) => {
    const resolved = resolvedCandidate({ state: { conversationHistoryComplete: complete } });
    resolved.historyConversation = null;
    const { deps, createRecoveryInstance } = makeCrashDeps();
    await reviveContinuitySession(deps, { sourceInstanceId: 'source-1', reason: 'crash-recovery', resolvedCandidate: resolved });
    expect(createRecoveryInstance.mock.calls[0][0]).toMatchObject({ resume: true, metadata: { transcriptKnown: false } });
  });
  it('permits no-replay resume only for an explicitly complete checkpoint whose entries are all restored', async () => {
    const resolved = resolvedCandidate({ state: { conversationHistoryComplete: true } });
    resolved.historyConversation = null;
    const { deps, createRecoveryInstance } = makeCrashDeps();
    await reviveContinuitySession(deps, { sourceInstanceId: 'source-1', reason: 'crash-recovery', resolvedCandidate: resolved });
    expect(createRecoveryInstance.mock.calls[0][0]).toMatchObject({ resume: true, metadata: { transcriptKnown: true } });
  });
  it('does not claim completeness when reconciliation discards an unrepresented checkpoint entry', async () => {
    const resolved = resolvedCandidate({ state: { conversationHistoryComplete: true } });
    const { deps, createRecoveryInstance } = makeCrashDeps();
    await reviveContinuitySession(deps, { sourceInstanceId: 'source-1', reason: 'crash-recovery', resolvedCandidate: resolved });
    expect(createRecoveryInstance.mock.calls[0][0].metadata?.['transcriptKnown']).toBe(false);
  });
  it('requires the restored checkpoint content to match, not just its message IDs', async () => {
    const resolved = resolvedCandidate({ state: { conversationHistoryComplete: true,
      conversationHistory: [{ id: 'same-id', role: 'user', content: 'fresh full request', timestamp: NOW - 8000 }] },
      historyMessages: [{ id: 'same-id', type: 'user', content: 'older partial request', timestamp: NOW - 8000 }] });
    const { deps, createRecoveryInstance } = makeCrashDeps();
    await reviveContinuitySession(deps, { sourceInstanceId: 'source-1', reason: 'crash-recovery', resolvedCandidate: resolved });
    expect(createRecoveryInstance.mock.calls[0][0].metadata?.['transcriptKnown']).toBe(false);
  });
  it.each(['crash-recovery', 'doc-review-submission'] as const)('keeps the original worker for %s', async (reason) => {
    if (reason === 'doc-review-submission') {
      const { deps, createInstance } = makeDeps(0);
      deps.resumeSession.mockResolvedValueOnce({ workingDirectory: '/repo', conversationHistory: [], executionLocation: { type: 'remote', nodeId: 'worker-placeholder' } } as unknown as SessionState);
      await reviveContinuitySession(deps, { sourceInstanceId: 'source-1', reason, initialPrompt: 'continue' });
      expect(createInstance.mock.calls[0][0].forceNodeId).toBe('worker-placeholder');
    } else {
      const resolved = resolvedCandidate({ state: { executionLocation: { type: 'remote', nodeId: 'worker-placeholder' } } });
      const { deps, createRecoveryInstance } = makeCrashDeps();
      await reviveContinuitySession(deps, { sourceInstanceId: 'source-1', reason, resolvedCandidate: resolved });
      expect(createRecoveryInstance.mock.calls[0][0].forceNodeId).toBe('worker-placeholder');
    }
  });
});

function stoppedHelperRecord(): StoppedHelper {
  return {
    toolUseId: 'toolu-1',
    agentId: 'agent-a1',
    sessionId: 'session-old',
    transcriptPath: '/tmp/subagents/agent-a1.jsonl',
    toolUseCount: 3,
    lastActivityAt: NOW - 3_000,
  };
}

describe('reviveContinuitySession stopped-helper carry-on notice', () => {
  it('joins the stopped-helper notice with the replay preamble in one queue call', async () => {
    const stopped = [stoppedHelperRecord()];
    const resolved = resolvedCandidate({
      state: { nativeResumeFailedAt: NOW - 500, stoppedHelpers: stopped },
    });
    const { deps, createRecoveryInstance } = makeCrashDeps();

    await reviveContinuitySession(deps, {
      sourceInstanceId: 'source-1',
      reason: 'crash-recovery',
      resolvedCandidate: resolved,
    });

    const notice = stoppedHelperNoticeText(stopped, 'the restart');
    expect(deps.queueContinuityPreamble).toHaveBeenCalledOnce();
    const [instanceId, body] = deps.queueContinuityPreamble.mock.calls[0] as [string, string];
    expect(instanceId).toBe('replacement-1');
    expect(body.startsWith(`${notice}\n\n`)).toBe(true);
    expect(body).toContain('replay fallback (crash-recovery)');
    expect(createRecoveryInstance.mock.calls[0][0].initialOutputBuffer?.map((m) => m.id))
      .not.toContain('continuity-stopped-helpers-source-1');
  });

  it('queues the stopped-helper notice alone on a native-cursor revival', async () => {
    const stopped = [stoppedHelperRecord()];
    const resolved = resolvedCandidate({ state: { stoppedHelpers: stopped } });
    const { deps } = makeCrashDeps();

    await reviveContinuitySession(deps, {
      sourceInstanceId: 'source-1',
      reason: 'crash-recovery',
      resolvedCandidate: resolved,
    });

    expect(deps.queueContinuityPreamble).toHaveBeenCalledOnce();
    expect(deps.queueContinuityPreamble).toHaveBeenCalledWith(
      'replacement-1',
      stoppedHelperNoticeText(stopped, 'the restart'),
    );
    expect(resolved.continuityState.stoppedHelpers).toEqual([]);
  });

  it('puts the user line in the restored buffer and queues the notice only after readiness', async () => {
    let resolveReady!: () => void;
    const readyPromise = new Promise<void>((done) => { resolveReady = done; });
    const { deps, createInstance } = makeDeps(1);
    deps.resumeSession.mockResolvedValueOnce({
      sessionId: 'sess-1',
      workingDirectory: '/repo',
      displayName: 'Revived',
      conversationHistory: history(1),
      stoppedHelpers: [stoppedHelperRecord()],
    } as unknown as SessionState);
    createInstance.mockResolvedValueOnce({ id: 'revived-1', readyPromise } as unknown as Instance);

    const pending = reviveContinuitySession(deps, {
      sourceInstanceId: 'src-1',
      initialPrompt: 'continue',
      reason: 'doc-review-submission',
    });
    await vi.waitFor(() => expect(createInstance).toHaveBeenCalledOnce());
    expect(deps.queueContinuityPreamble).not.toHaveBeenCalled();
    resolveReady();
    await pending;

    const buffer = createInstance.mock.calls[0][0].initialOutputBuffer ?? [];
    expect(buffer.at(-1)).toMatchObject({
      id: 'continuity-stopped-helpers-src-1',
      type: 'system',
      content: stoppedHelperUserText(1, 'the restart'),
      metadata: { stoppedHelperResume: true },
    });
    expect(deps.takeStoppedHelpers).toHaveBeenCalledWith('src-1');
    expect(deps.queueContinuityPreamble).toHaveBeenCalledOnce();
    expect(deps.queueContinuityPreamble).toHaveBeenCalledWith(
      'revived-1',
      stoppedHelperNoticeText([stoppedHelperRecord()], 'the restart'),
    );
    expect(deps.takeStoppedHelpers.mock.invocationCallOrder[0])
      .toBeLessThan(deps.queueContinuityPreamble.mock.invocationCallOrder[0] as number);
  });

  it('keeps the stored list for a retry when the replacement never starts', async () => {
    const { deps, createInstance } = makeDeps(1);
    deps.resumeSession.mockResolvedValueOnce({
      sessionId: 'sess-1',
      workingDirectory: '/repo',
      displayName: 'Revived',
      conversationHistory: history(1),
      stoppedHelpers: [stoppedHelperRecord()],
    } as unknown as SessionState);
    createInstance.mockRejectedValueOnce(new Error('spawn failed'));

    await expect(reviveContinuitySession(deps, {
      sourceInstanceId: 'src-1',
      initialPrompt: 'continue',
      reason: 'doc-review-submission',
    })).rejects.toThrow('spawn failed');

    expect(deps.takeStoppedHelpers).not.toHaveBeenCalled();
    expect(deps.queueContinuityPreamble).not.toHaveBeenCalled();
  });
});
