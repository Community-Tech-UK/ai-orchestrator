import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDefaultAgent } from '../../shared/types/agent.types';
import type { Instance, InstanceCreateConfig } from '../../shared/types/instance.types';
import type { InstanceManager } from './instance-manager';
import { buildInstanceRecord } from './lifecycle/instance-create-builder';
import { reviveContinuitySession } from './lifecycle/continuity-revival';
import { SessionContinuityManager } from '../session/session-continuity';
import { instanceToContinuityState } from '../session/session-continuity-instance-state';
import { HistoryManager } from '../history/history-manager';
import { HistoryRestoreCoordinator } from '../history/history-restore-coordinator';
import { buildArchiveInstanceFromRecovery } from '../history/archive-recoverable-sessions';
import type { ResolvedRecoveryCandidate } from '../session/session-recovery-candidate-service';
import { claimSessionOwnership, sessionOwnerId } from './session-ownership';

const paths = vi.hoisted(() => ({ dir: '' }));
vi.mock('electron', () => ({ app: { getPath: () => paths.dir } }));
vi.mock('../core/config/settings-manager', () => ({ getSettingsManager: () => ({ getAll: () => ({}) }) }));
vi.mock('../memory/output-storage', () => ({
  getOutputStorageManager: () => ({ flushInstance: vi.fn(), loadMessages: async () => [] }),
}));

function build(config: Partial<InstanceCreateConfig> = {}, live = new Map<string, Instance>()) {
  const instance = buildInstanceRecord({
    workingDirectory: '/repo', provider: 'claude',
    initialOutputBuffer: [{ id: 'message', timestamp: 100, content: 'Continue', type: 'user' }],
    ...config,
  }, getDefaultAgent(), { defaultYoloMode: false, getParent: () => undefined });
  claimSessionOwnership(instance, config, cb => live.forEach(cb));
  return instance;
}

function recovery(instance: Instance): ResolvedRecoveryCandidate {
  const state = instanceToContinuityState(instance, { persistSessionContent: true, redactToolOutputs: false });
  return {
    candidate: {
      recoveryKey: 'history:' + instance.historyThreadId, sourceInstanceId: instance.id,
      historyThreadId: instance.historyThreadId, provider: instance.provider, modelId: state.modelId,
      displayName: instance.displayName, workingDirectory: instance.workingDirectory, lastActivityAt: 100,
      recoveredMessageCount: 1, reason: 'newer-than-history', nativeResumeAvailable: false,
    },
    continuityState: JSON.parse(JSON.stringify(state)),
    historyConversation: null,
  };
}

async function revive(source: Instance) {
  let replacement!: Instance;
  await reviveContinuitySession({
    createRecoveryInstance: async config => {
      replacement = build(config);
      return { instance: replacement, publish: vi.fn(), rollback: vi.fn() };
    },
    createInstance: vi.fn(), resumeSession: vi.fn(), queueContinuityPreamble: vi.fn(),
  }, { sourceInstanceId: source.id, reason: 'crash-recovery', resolvedCandidate: recovery(source) });
  return replacement;
}

describe('session ownership', () => {
  beforeEach(() => { paths.dir = mkdtempSync(join(tmpdir(), 'session-ownership-')); });
  afterEach(() => { rmSync(paths.dir, { force: true, recursive: true }); });

  it('preserves both identities across a crash, History and a second crash, but never a fork', async () => {
    const caller = build();
    const target = build({ agentOpenedBy: { kind: 'project', ownerId: caller.id } });
    expect(target.agentOpenedBy?.ownerId).toBe(caller.id);
    const history = new HistoryManager();
    await history.startupTasks;
    await history.archiveInstance(await revive(caller));
    await history.archiveInstance(buildArchiveInstanceFromRecovery(recovery(target))!.instance);

    const reopened = new HistoryManager();
    await reopened.startupTasks;
    const coordinator = new HistoryRestoreCoordinator({ history: () => reopened });
    const live = new Map<string, Instance>();
    const manager = {
      createInstance: async (config: InstanceCreateConfig) => {
        await new Promise(resolve => setTimeout(resolve, 20));
        const instance = build(config, live);
        live.set(instance.id, instance);
        return instance;
      },
      getAllInstances: () => [...live.values()],
      queueContinuityPreamble: vi.fn(),
    } as unknown as InstanceManager;
    async function restore(source: Instance, fork = false) {
      const entry = reopened.getEntries().find(e => e.historyThreadId === source.historyThreadId)!;
      const result = await coordinator.restore(manager, entry.id, {
        forceFallback: true, forkAs: fork ? { historyThreadId: 'fork', sessionId: 'fork' } : undefined,
      });
      return live.get(result.instanceId)!;
    }
    const copies = await Promise.all([restore(caller), restore(caller)]);
    const restoredCaller = copies.find(copy => sessionOwnerId(copy) === caller.id)!;
    const duplicate = copies.find(copy => copy !== restoredCaller)!;
    expect(sessionOwnerId(duplicate)).toBe(duplicate.id);
    const owner = await revive(restoredCaller);
    const chat = await revive(await restore(target));
    expect(owner.id).not.toBe(caller.id);
    expect(chat.id).not.toBe(target.id);
    expect(sessionOwnerId(owner)).toBe(caller.id);
    expect(chat.agentOpenedBy).toEqual({ kind: 'project', ownerId: sessionOwnerId(owner) });
    expect((await restore(target, true)).agentOpenedBy).toBeUndefined();
    const copied = await restore(caller, true);
    expect(sessionOwnerId(copied)).toBe(copied.id);
  });

  it('discards ownership on a continuity import, including when archived from an autosave', async () => {
    const manager = new SessionContinuityManager({ autoSaveEnabled: false });
    try {
      const source = build({ agentOpenedBy: { kind: 'project', ownerId: 'caller' } });
      const candidate = recovery(source);
      await manager.importSession({ state: candidate.continuityState });
      const imported = await manager.loadRecoveryState(source.id);
      expect(imported?.sessionOwnership).toBeUndefined();
      const history = new HistoryManager();
      await history.startupTasks;
      const archive = buildArchiveInstanceFromRecovery({ ...candidate, continuityState: imported! });
      await history.archiveInstance(archive!.instance, 'completed', { fromAutosave: true });
      expect(history.getEntries()[0].sessionOwnership).toBeUndefined();
    } finally {
      manager.shutdown();
    }
  });

  it('ignores copied metadata and a shared history thread, and drops trial grants on restart', async () => {
    const owner = build();
    const agentOpenedBy = { kind: 'trial' as const, ownerId: owner.id };
    const copy = build({ historyThreadId: owner.historyThreadId, metadata: { agentOpenedBy, sessionOriginId: owner.id } });
    expect(sessionOwnerId(copy)).toBe(copy.id);
    expect(copy.agentOpenedBy).toBeUndefined();
    const trial = build({ agentOpenedBy });
    expect(trial.agentOpenedBy).toEqual(agentOpenedBy);
    expect((await revive(trial)).agentOpenedBy).toBeUndefined();
  });
});
