import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ContextUsage, Instance, SessionDiffStats } from '../../shared/types/instance.types';
import type { BatchUpdatePayload } from '../../shared/types/ipc.types';
import { InstanceStateManager } from './instance-state';
import { SessionDiffTracker } from './session-diff-tracker';

function makeInstance(overrides: Partial<Instance> = {}): Instance {
  return {
    id: 'instance-1',
    displayName: 'Session',
    provider: 'claude',
    status: 'idle',
    ...overrides,
  } as unknown as Instance;
}

describe('InstanceStateManager', () => {
  it('keeps pending recovery instances and their updates out of public state', () => {
    vi.useFakeTimers();
    const state = new InstanceStateManager();
    const pending = makeInstance({
      sessionId: 'recovery-cursor-placeholder',
      metadata: { reason: 'crash-recovery', continuityRevival: true },
    });
    const batches: unknown[] = [];
    state.on('batch-update', (batch) => batches.push(batch));

    state.setPendingInstance(pending);
    state.queueUpdate(pending.id, 'busy');
    vi.advanceTimersByTime(1_000);

    expect(state.getInstance(pending.id)).toBeUndefined();
    expect(state.getAllInstances()).toEqual([]);
    expect(state.getInstanceCount()).toBe(0);
    expect(state.getRuntimeInstance(pending.id)).toBe(pending);
    expect(batches).toEqual([]);

    state.destroy();
    vi.useRealTimers();
  });

  it('publishes a pending instance before releasing its last buffered update', () => {
    vi.useFakeTimers();
    const state = new InstanceStateManager();
    const pending = makeInstance();
    const batches: Array<{ updates: Array<{ instanceId: string }> }> = [];
    state.on('batch-update', (batch) => batches.push(batch));
    state.setPendingInstance(pending);
    state.queueUpdate(pending.id, 'idle');

    state.publishPendingInstance(pending.id);
    expect(state.getInstance(pending.id)).toBe(pending);
    vi.advanceTimersByTime(1_000);
    expect(batches).toEqual([]);

    state.releasePendingUpdate(pending.id);
    vi.advanceTimersByTime(1_000);
    expect(batches.flatMap((batch) => batch.updates).map((update) => update.instanceId))
      .toEqual([pending.id]);

    state.destroy();
    vi.useRealTimers();
  });

  it('redacts crash-recovery session identity and internal metadata from IPC', () => {
    const state = new InstanceStateManager();
    const cursor = 'recovery-cursor-placeholder';
    const sourceInstanceId = 'source-instance-placeholder';
    const instance = makeInstance({
      sessionId: cursor,
      providerSessionId: cursor,
      historyThreadId: 'history-thread-placeholder',
      metadata: { reason: 'crash-recovery', continuityRevival: true, sourceInstanceId },
      communicationTokens: new Map(),
    });

    const serialized = state.serializeForIpc(instance);

    expect(JSON.stringify(serialized)).not.toContain(cursor);
    expect(JSON.stringify(serialized)).not.toContain(sourceInstanceId);
    expect(serialized['metadata']).toEqual({ reason: 'crash-recovery', continuityRevival: true });
    state.destroy();
  });

  it("keeps a revived Set aside agent's folder, so the Plan Queue page still sees the agent", () => {
    const state = new InstanceStateManager();
    const instance = makeInstance({
      metadata: { reason: 'crash-recovery', continuityRevival: true, planQueueSetAsideFolder: '/repo' },
      communicationTokens: new Map(),
    });

    // The folder marker makes it a Linear run session too, so the mark is written out with it.
    expect(state.serializeForIpc(instance)['metadata']).toEqual({ reason: 'crash-recovery', continuityRevival: true, planQueueSetAsideFolder: '/repo', linearRunSession: true });
    state.destroy();
  });

  it('keeps the Linear run mark on crash-recovery metadata, and adds none to an unmarked session', () => {
    const state = new InstanceStateManager();
    const sourceInstanceId = 'source-instance-placeholder';
    const marked = makeInstance({
      metadata: { reason: 'crash-recovery', continuityRevival: true, linearRunSession: true, sourceInstanceId },
      communicationTokens: new Map(),
    });
    const plain = makeInstance({
      metadata: { reason: 'crash-recovery', continuityRevival: true, sourceInstanceId },
      communicationTokens: new Map(),
    });

    expect(state.serializeForIpc(marked)['metadata']).toEqual({ reason: 'crash-recovery', continuityRevival: true, linearRunSession: true });
    expect(state.serializeForIpc(plain)['metadata']).toEqual({ reason: 'crash-recovery', continuityRevival: true });
    state.destroy();
  });

  it('keeps the mark of a session that an email started on crash-recovery metadata', () => {
    const state = new InstanceStateManager();
    const sourceInstanceId = 'source-instance-placeholder';
    const marked = makeInstance({
      metadata: { reason: 'crash-recovery', continuityRevival: true, mailTriage: true, sourceInstanceId },
      communicationTokens: new Map(),
    });
    const plain = makeInstance({
      metadata: { reason: 'crash-recovery', continuityRevival: true, sourceInstanceId },
      communicationTokens: new Map(),
    });

    expect(state.serializeForIpc(marked)['metadata']).toEqual({ reason: 'crash-recovery', continuityRevival: true, mailTriage: true });
    expect(state.serializeForIpc(plain)['metadata']).toEqual({ reason: 'crash-recovery', continuityRevival: true });
    state.destroy();
  });

  it('redacts crash-recovery identities from batched renderer state updates', () => {
    vi.useFakeTimers();
    const state = new InstanceStateManager();
    const replacementAlias = 'recovery-batch-replacement-placeholder';
    const sourceAlias = 'recovery-batch-source-placeholder';
    const batches: Array<{ updates: Array<Record<string, unknown>> }> = [];
    state.on('batch-update', (batch) => batches.push(batch));
    state.setInstance(makeInstance({
      sessionId: replacementAlias,
      providerSessionId: replacementAlias,
      historyThreadId: sourceAlias,
      metadata: { reason: 'crash-recovery', continuityRevival: true },
    }));

    state.queueUpdate(
      'instance-1',
      'idle',
      undefined, undefined, undefined,
      {
        code: `RECOVERY_${sourceAlias}`,
        message: `fixture failure for ${replacementAlias}`,
        stack: `fixture stack for ${sourceAlias}`,
        timestamp: 1,
      },
      undefined,
      { providerSessionId: replacementAlias, historyThreadId: sourceAlias },
      undefined, undefined,
      { kind: 'resume-proof', provider: 'claude', sessionId: replacementAlias, startedAt: 1 },
    );
    vi.advanceTimersByTime(1_000);

    expect(JSON.stringify(batches)).not.toContain(replacementAlias);
    expect(JSON.stringify(batches)).not.toContain(sourceAlias);
    expect(batches[0]?.updates[0]?.['providerSessionId']).toBeUndefined();
    expect(batches[0]?.updates[0]?.['historyThreadId']).toBeUndefined();
    expect(batches[0]?.updates[0]?.['waitReason']).toEqual({
      kind: 'resume-proof', provider: 'claude',
      sessionId: '[recovery session omitted]', startedAt: 1,
    });
    state.destroy();
    vi.useRealTimers();
  });

  it('keeps ordinary-session ErrorInfo fields raw in batched renderer state updates', () => {
    vi.useFakeTimers();
    const state = new InstanceStateManager();
    const rawAlias = 'ordinary-error-code-alias-placeholder';
    const batches: Array<{ updates: Array<Record<string, unknown>> }> = [];
    state.on('batch-update', (batch) => batches.push(batch));
    state.setInstance(makeInstance({ metadata: { reason: 'ordinary-session' } }));

    state.queueUpdate(
      'instance-1', 'error', undefined, undefined, undefined,
      {
        code: `RAW_${rawAlias}`,
        message: `ordinary failure for ${rawAlias}`,
        stack: `ordinary stack for ${rawAlias}`,
        timestamp: 1,
      },
    );
    vi.advanceTimersByTime(1_000);

    expect(JSON.stringify(batches)).toContain(rawAlias);
    expect(batches[0]?.updates[0]?.['error']).toMatchObject({
      code: `RAW_${rawAlias}`,
      message: `ordinary failure for ${rawAlias}`,
    });
    state.destroy();
    vi.useRealTimers();
  });
  it('preserves queued context usage and diff stats when later updates omit them', () => {
    const state = new InstanceStateManager();
    const contextUsage: ContextUsage = {
      used: 100,
      total: 1000,
      percentage: 10,
    };
    const diffStats: SessionDiffStats = {
      totalAdded: 4,
      totalDeleted: 2,
      files: {
        'src/example.ts': {
          path: 'src/example.ts',
          status: 'modified',
          added: 4,
          deleted: 2,
        },
      },
    };

    state.queueUpdate('instance-1', 'busy', contextUsage, diffStats);
    state.queueUpdate('instance-1', 'idle');

    expect(
      (state as unknown as { pendingUpdates: Map<string, unknown> }).pendingUpdates.get('instance-1')
    ).toMatchObject({
      instanceId: 'instance-1',
      status: 'idle',
      contextUsage,
      diffStats,
    });

    state.destroy();
  });

  it('LT-160: writes waitReason directly onto the live instance, not only the pending broadcast', () => {
    const state = new InstanceStateManager();
    state.setInstance(makeInstance());

    state.queueUpdate(
      'instance-1',
      'idle',
      undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
      { kind: 'quota-park', provider: 'claude', resumeAt: Date.now() + 60_000 },
    );

    // The synchronous, main-process source of truth (what SessionAdmissionService
    // and the mobile input queue read) must see the wait reason immediately —
    // not only the batched renderer-broadcast payload, which flushes later.
    expect(state.getInstance('instance-1')?.waitReason).toMatchObject({ kind: 'quota-park', provider: 'claude' });

    // `null` clears it on both the live object and the pending broadcast.
    state.queueUpdate('instance-1', 'idle', undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, null);
    expect(state.getInstance('instance-1')?.waitReason).toBeUndefined();

    state.destroy();
  });

  it('writes backgroundWork onto the live instance and the broadcast, where null clears and undefined preserves', () => {
    vi.useFakeTimers();
    const state = new InstanceStateManager();
    state.setInstance(makeInstance());
    const batches: Array<{ updates: Array<{ backgroundWork?: unknown }> }> = [];
    state.on('batch-update', (batch) => batches.push(batch));
    const noPositional = [undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined] as const;

    state.queueUpdate('instance-1', 'idle', ...noPositional, { backgroundWork: { count: 1, since: 500 } });
    expect(state.getInstance('instance-1')?.backgroundWork).toEqual({ count: 1, since: 500 });

    // A later status-only update in the same batch window keeps it.
    state.queueUpdate('instance-1', 'idle');
    vi.advanceTimersByTime(1_000);
    expect(batches.at(-1)?.updates[0]?.backgroundWork).toEqual({ count: 1, since: 500 });

    state.queueUpdate('instance-1', 'idle', ...noPositional, { backgroundWork: null });
    expect(state.getInstance('instance-1')?.backgroundWork).toBeUndefined();
    vi.advanceTimersByTime(1_000);
    expect(batches.at(-1)?.updates[0]?.backgroundWork).toBeNull();

    state.destroy();
    vi.useRealTimers();
  });

  it('writes wakeupDueAt onto the live instance, the broadcast and the IPC snapshot, where null clears and undefined preserves', () => {
    vi.useFakeTimers();
    const state = new InstanceStateManager();
    state.setInstance(makeInstance());
    const batches: Array<{ updates: Array<{ wakeupDueAt?: number | null }> }> = [];
    state.on('batch-update', (batch) => batches.push(batch));
    const noPositional = [undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined] as const;

    state.queueUpdate('instance-1', 'idle', ...noPositional, { wakeupDueAt: 9_000 });
    expect(state.getInstance('instance-1')?.wakeupDueAt).toBe(9_000);
    expect(state.serializeForIpc({ ...state.getInstance('instance-1')!, communicationTokens: new Map() }))
      .toMatchObject({ wakeupDueAt: 9_000 });

    // A later status-only update in the same batch window keeps it.
    state.queueUpdate('instance-1', 'idle');
    vi.advanceTimersByTime(1_000);
    expect(batches.at(-1)?.updates[0]?.wakeupDueAt).toBe(9_000);

    state.queueUpdate('instance-1', 'idle', ...noPositional, { wakeupDueAt: null });
    expect(state.getInstance('instance-1')?.wakeupDueAt).toBeUndefined();
    vi.advanceTimersByTime(1_000);
    expect(batches.at(-1)?.updates[0]?.wakeupDueAt).toBeNull();

    state.destroy();
    vi.useRealTimers();
  });

  it('broadcasts a restored hidden flag without a status change and keeps it on a desktop refresh', () => {
    const state = new InstanceStateManager();
    const instance = makeInstance({ metadata: { reason: 'crash-recovery' }, communicationTokens: new Map() });
    state.setInstance(instance);
    const batches: BatchUpdatePayload[] = [];
    state.on('batch-update', batch => batches.push(batch));
    state.queueUpdate(instance.id, instance.status);
    instance.metadata = { ...instance.metadata, automationHidden: true };
    state.queueUpdate(instance.id, instance.status);
    const snapshot = state.serializeForIpc(instance);
    state.destroy(); // Flush the queued batch.

    expect(batches[0].updates[0]).toMatchObject({ automationHidden: true, status: 'idle' });
    expect(snapshot['metadata']).toEqual({ reason: 'crash-recovery', automationHidden: true });
  });

  it('does not turn a redacted automation into a throwaway chat', () => {
    const state = new InstanceStateManager();
    const instance = makeInstance({
      metadata: { reason: 'crash-recovery', automationHidden: true, automationId: 'automation-1' },
      communicationTokens: new Map(),
    });
    state.setInstance(instance);
    const batches: BatchUpdatePayload[] = [];
    state.on('batch-update', batch => batches.push(batch));
    state.queueUpdate(instance.id, instance.status);
    const snapshot = state.serializeForIpc(instance);
    state.destroy();

    expect(batches[0].updates[0].automationHidden).toBeUndefined();
    expect(snapshot['metadata']).toEqual({ reason: 'crash-recovery' });
  });

  it('carries the live automationRevealed stamp on every broadcast once set', () => {
    vi.useFakeTimers();
    const state = new InstanceStateManager();
    const instance = makeInstance({ metadata: { automationHidden: true } });
    state.setInstance(instance);
    const batches: Array<{ updates: Array<{ automationRevealed?: boolean }> }> = [];
    state.on('batch-update', (batch) => batches.push(batch));

    state.queueUpdate('instance-1', 'busy');
    vi.advanceTimersByTime(1_000);
    expect(batches.at(-1)?.updates[0]?.automationRevealed).toBeUndefined();

    instance.metadata = { ...instance.metadata, automationRevealed: true };
    state.queueUpdate('instance-1', 'error');
    vi.advanceTimersByTime(1_000);
    expect(batches.at(-1)?.updates[0]?.automationRevealed).toBe(true);

    // Restarting the session to carry on must not drop it.
    state.queueUpdate('instance-1', 'busy');
    vi.advanceTimersByTime(1_000);
    expect(batches.at(-1)?.updates[0]?.automationRevealed).toBe(true);

    state.destroy();
    vi.useRealTimers();
  });

  it('carries the live parent link, so an adopted session reaches the renderer nested', () => {
    vi.useFakeTimers();
    const state = new InstanceStateManager();
    const instance = makeInstance({ parentId: null });
    state.setInstance(instance);
    const batches: Array<{ updates: Array<{ parentId?: string | null }> }> = [];
    state.on('batch-update', (batch) => batches.push(batch));

    state.queueUpdate('instance-1', 'busy');
    vi.advanceTimersByTime(1_000);
    // Explicit null now detaches helpers as well as representing an initial root.
    expect(batches.at(-1)?.updates[0]?.parentId).toBeNull();

    instance.parentId = 'parent-1';
    state.queueUpdate('instance-1', 'busy');
    vi.advanceTimersByTime(1_000);
    expect(batches.at(-1)?.updates[0]?.parentId).toBe('parent-1');

    state.destroy();
    vi.useRealTimers();
  });
});

describe('detached child state broadcasts', () => {
  afterEach(() => vi.useRealTimers());
  it('broadcasts an explicit cleared parent link on later status batches', () => {
    vi.useFakeTimers();
    const state = new InstanceStateManager();
    const batches: BatchUpdatePayload[] = [];
    state.on('batch-update', batch => batches.push(batch));
    try {
      state.setInstance({ id: 'child', status: 'busy', parentId: null } as Instance);
      state.queueUpdate('child', 'busy');
      vi.advanceTimersByTime(1000);
      expect(batches[0].updates[0]).toMatchObject({ instanceId: 'child', parentId: null });
    } finally { state.destroy(); }
  });
});

describe('turn numbers across a chat\'s restarts', () => {
  const turnsOf = (state: InstanceStateManager) => state.getDiffTracker('chat')!.getTurnChanges().seq;
  const finishTurns = (state: InstanceStateManager, count: number) => {
    for (let turn = 0; turn < count; turn++) state.getDiffTracker('chat')!.computeDiff();
  };

  it.each(['asleep', 'replaced'] as const)('carries on counting when the tracker is %s', how => {
    const state = new InstanceStateManager();
    try {
      state.setDiffTracker('chat', new SessionDiffTracker('/tmp'));
      finishTurns(state, 3);
      if (how === 'asleep') state.deleteDiffTracker('chat');
      state.setDiffTracker('chat', new SessionDiffTracker('/tmp'));
      expect(turnsOf(state)).toBe(3);
      finishTurns(state, 1);
      expect(turnsOf(state)).toBe(4);
    } finally { state.destroy(); }
  });

  it('notices an edit that lands while a turn is being stopped', () => {
    const folder = mkdtempSync(join(tmpdir(), 'stopping-'));
    const state = new InstanceStateManager();
    try {
      writeFileSync(join(folder, 'a.ts'), 'before\n');
      state.setInstance({ id: 'chat', status: 'busy', outputBuffer: [] } as unknown as Instance);
      state.setDiffTracker('chat', new SessionDiffTracker(folder));
      state.getDiffTracker('chat')!.captureBaseline('a.ts');
      state.queueUpdate('chat', 'interrupting');
      writeFileSync(join(folder, 'a.ts'), 'after\n');
      state.queueUpdate('chat', 'idle');
      expect(state.getDiffTracker('chat')!.getTurnChanges().changedPaths).toEqual([]);
      finishTurns(state, 1);
      expect(state.getDiffTracker('chat')!.getTurnChanges().changedPaths).toEqual(['a.ts']);
    } finally { state.destroy(); rmSync(folder, { recursive: true, force: true }); }
  });

  it('keeps the count through two restarts with no turn between them', () => {
    const state = new InstanceStateManager();
    try {
      state.setDiffTracker('chat', new SessionDiffTracker('/tmp'));
      finishTurns(state, 2);
      for (let restart = 0; restart < 2; restart++) {
        state.deleteDiffTracker('chat');
        state.deleteDiffTracker('chat');
        state.setDiffTracker('chat', new SessionDiffTracker('/tmp'));
      }
      expect(turnsOf(state)).toBe(2);
    } finally { state.destroy(); }
  });

  it.each(['deleteInstance', 'deleteRuntimeInstance'] as const)('starts again after %s removes the chat', remove => {
    const state = new InstanceStateManager();
    try {
      state.setInstance(makeInstance({ id: 'chat' }));
      state.setDiffTracker('chat', new SessionDiffTracker('/tmp'));
      finishTurns(state, 2);
      state.deleteDiffTracker('chat');
      state[remove]('chat');
      state.setDiffTracker('chat', new SessionDiffTracker('/tmp'));
      expect(turnsOf(state)).toBe(0);
    } finally { state.destroy(); }
  });
});
