import { EventEmitter } from 'events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createInstance, type Instance } from '../../shared/types/instance.types';
import type { CliAdapter } from '../cli/adapters/adapter-factory';

vi.mock('../core/config/settings-manager', () => ({ getSettingsManager: () => ({ getAll: () => ({}) }) }));
vi.mock('../memory/output-storage', () => ({ getOutputStorageManager: () => ({}) }));
vi.mock('../hooks/hook-manager', () => ({ getHookManager: () => ({
  triggerHooks: vi.fn().mockResolvedValue(undefined), triggerLifecycleHooks: vi.fn().mockResolvedValue({ blocked: false }) }) }));
vi.mock('../plugins/hook-emitter', () => ({ emitPluginHook: vi.fn() }));
import { InstanceCommunicationManager } from './instance-communication';
import { getSelfWakeupTracker, SelfWakeupTracker } from './self-wakeup-tracker';
import { markAdapterStopping } from '../providers/adapter-stop-state';

function session(status: Instance['status']) {
  const adapter = Object.assign(new EventEmitter(), {
    getName: () => 'claude-cli', getSessionId: () => 'wake-session',
  }) as unknown as CliAdapter;
  const instance: Instance = {
    ...createInstance({ workingDirectory: '/fixture', provider: 'claude' }),
    id: 'wake-instance', sessionId: 'wake-session', status, provider: 'claude', restartEpoch: 0, parentId: null,
  };
  const manager = new InstanceCommunicationManager({
    getInstance: () => instance, getAdapter: () => adapter, setAdapter: vi.fn(), deleteAdapter: () => false,
    queueUpdate: vi.fn(), processOrchestrationOutput: vi.fn(), onInterruptedExit: vi.fn().mockResolvedValue(undefined),
    ingestToRLM: vi.fn(), ingestToUnifiedMemory: vi.fn(),
  });
  manager.setupAdapterEvents(instance.id, adapter);
  return { adapter, instance, manager };
}

/** A wake-up due `dueInMs` from now, asked for `requestedAgoMs` ago. */
function requestWakeup(dueInMs: number, requestedAgoMs = 0): void {
  const now = Date.now();
  const requestedAt = now - requestedAgoMs;
  getSelfWakeupTracker().observe('wake-instance', {
    kind: 'requested', toolUseId: `wake-${requestedAt}-${dueInMs}`, requestedAt,
    delaySeconds: (dueInMs + requestedAgoMs) / 1000, dueAt: now + dueInMs, reason: '',
  });
}

afterEach(() => SelfWakeupTracker._resetForTesting());

describe("Claude's pending wake-up in a session", () => {
  it('keeps a wake-up set during the running turn, though that turn keeps reporting busy', () => {
    const { adapter } = session('busy');
    requestWakeup(60_000);
    adapter.emit('status', 'busy');
    expect(getSelfWakeupTracker().hasPending('wake-instance')).toBe(true);
  });

  it('keeps the wake-up when an earlier turn starts, and clears it when the woken turn starts', () => {
    const early = session('idle');
    requestWakeup(30 * 60_000);
    early.adapter.emit('status', 'busy');
    expect(getSelfWakeupTracker().hasPending('wake-instance')).toBe(true);

    SelfWakeupTracker._resetForTesting();
    const woken = session('idle');
    requestWakeup(30_000, 10 * 60_000);
    woken.adapter.emit('status', 'busy');
    expect(getSelfWakeupTracker().hasPending('wake-instance')).toBe(false);
  });

  it('is reported lost when the Claude process exits outside hibernation', () => {
    const { adapter, manager } = session('idle');
    const output = vi.fn();
    manager.on('output', output);
    requestWakeup(30 * 60_000);

    adapter.emit('exit', 0, null);

    expect(getSelfWakeupTracker().hasPending('wake-instance')).toBe(false);
    expect(output).toHaveBeenCalledWith(expect.objectContaining({
      instanceId: 'wake-instance',
      message: expect.objectContaining({ content: 'Claude stopped running before its wake-up was due, so the wake-up will not happen.' }),
    }));
  });

  it('is reported lost when Harness stops the process itself, as a restart or agent-mode change does', () => {
    const { adapter, manager } = session('idle');
    const output = vi.fn();
    manager.on('output', output);
    requestWakeup(30 * 60_000);

    markAdapterStopping(adapter);
    adapter.emit('exit', 143, null);

    expect(getSelfWakeupTracker().hasPending('wake-instance')).toBe(false);
    expect(output).toHaveBeenCalledOnce();
  });
});
