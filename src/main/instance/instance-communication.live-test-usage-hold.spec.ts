import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createInstance, type Instance } from '../../shared/types/instance.types';
import type { CliAdapter } from '../cli/adapters/adapter-factory';
import { ClaudeCliAdapter } from '../cli/adapters/claude-cli-adapter';
import type { CliResponse } from '../cli/adapters/base-cli-adapter';

const spies = vi.hoisted(() => ({ recordUsage: vi.fn(), attribution: vi.fn() }));
vi.mock('../core/config/settings-manager', () => ({ getSettingsManager: () => ({ getAll: () => ({}) }) }));
vi.mock('../memory/output-storage', () => ({ getOutputStorageManager: () => ({}) }));
vi.mock('../hooks/hook-manager', () => ({ getHookManager: () => ({}) }));
vi.mock('../core/system/cost-tracker', () => ({ getCostTracker: () => ({ recordUsage: spies.recordUsage }) }));
vi.mock('../core/system/cost-attribution', () => ({ recordInstanceTurnAttribution: spies.attribution }));
vi.mock('../context/cache-analytics-service', () => ({ getCacheAnalyticsService: () => ({ recordTurn: vi.fn() }) }));
vi.mock('./instance-lifecycle-hooks', () => ({ dispatchInstanceLifecycleHook: vi.fn() }));
import { InstanceCommunicationManager } from './instance-communication';
import { _resetForTesting, armLiveTestUsageHold, liveTestUsageHoldStatus, releaseLiveTestUsageHold } from './live-test-usage-hold';

async function flush() { for (let i = 0; i < 12; i++) await Promise.resolve(); }

/** One Claude session wired to the real completion path, with a hold armed on it. */
function armedSession(adapter: CliAdapter, drainContextEvidence?: () => Promise<void>) {
  const instances = new Map<string, Instance>();
  const adapters = new Map<string, CliAdapter>();
  const published: string[] = [];
  const manager = new InstanceCommunicationManager({
    getInstance: id => instances.get(id), getAdapter: id => adapters.get(id),
    setAdapter: (id, next) => { adapters.set(id, next); }, deleteAdapter: id => adapters.delete(id),
    queueUpdate: vi.fn(), processOrchestrationOutput: vi.fn(), onInterruptedExit: vi.fn(),
    ingestToRLM: vi.fn(), ingestToUnifiedMemory: vi.fn(), drainContextEvidence,
    emitProviderRuntimeEvent: (_instanceId, event) => { published.push(event.kind); },
  });
  const instance: Instance = {
    ...createInstance({ workingDirectory: '/synthetic/usage-hold', provider: 'claude', agentId: 'build' }),
    id: 'held', sessionId: 'session-original', status: 'busy', provider: 'claude', currentModel: 'sonnet',
    reasoningEffort: 'max', restartEpoch: 0, requestCount: 1, metadata: {}, outputBuffer: [],
    contextUsage: { used: 0, total: 200000, percentage: 0 },
  };
  instances.set('held', instance);
  adapters.set('held', adapter);
  manager.setupAdapterEvents('held', adapter);
  const hold = armLiveTestUsageHold('held', 60_000, () => instance, () => true)!;
  return { instance, hold, published, manager, adapters };
}

const measured = (): CliResponse =>
  ({ id: 'turn', role: 'assistant', content: 'ok', usage: { inputTokens: 10, outputTokens: 2 } });

describe('a held turn through the real completion path', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetForTesting();
    spies.recordUsage.mockReturnValue({ cost: 0.1 });
  });
  afterEach(() => _resetForTesting());

  it('is booked under the effort and provider session it ran with, after both have changed', async () => {
    const adapter = new EventEmitter() as CliAdapter;
    const { instance, hold, published } = armedSession(adapter);

    adapter.emit('complete', measured());
    await flush();
    expect(spies.recordUsage).not.toHaveBeenCalled();
    expect(spies.attribution).not.toHaveBeenCalled();
    expect(published).toEqual([]);

    instance.reasoningEffort = 'low';
    instance.sessionId = 'session-after-switch';
    instance.status = 'idle';
    expect(releaseLiveTestUsageHold(hold.holdId)).toMatchObject({ state: 'released' });
    await flush();

    expect(spies.attribution).toHaveBeenCalledOnce();
    expect(spies.attribution.mock.calls[0][0]).toMatchObject({
      instanceId: 'held', reasoningEffort: 'max', sessionId: 'session-original',
      usage: { inputTokens: 10, outputTokens: 2 },
    });
    expect(published).toEqual(['complete']);
  });

  it('holds a turn only once its booking waits, so a restart before then cannot lose a released turn', async () => {
    const adapter = new EventEmitter() as CliAdapter;
    let finishDrain!: () => void;
    const drain = new Promise<void>(resolve => { finishDrain = resolve; });
    const { instance, hold, manager, adapters } = armedSession(adapter, () => drain);

    adapter.emit('complete', measured());
    await flush();
    expect(liveTestUsageHoldStatus(hold.holdId)).toMatchObject({ state: 'armed', heldAt: null });

    // An effort change that restarts the session while the completion is still draining: this turn is never booked.
    const replacement = new EventEmitter() as CliAdapter;
    manager.setupAdapterEvents('held', replacement);
    adapters.set('held', replacement);
    instance.reasoningEffort = 'low';
    finishDrain();
    await flush();

    expect(spies.attribution).not.toHaveBeenCalled();
    expect(releaseLiveTestUsageHold(hold.holdId)).toBe('not_held');
    expect(liveTestUsageHoldStatus(hold.holdId)).toMatchObject({ state: 'armed', heldAt: null });
  });

  it('books a real Claude result that carries no usage at once, and stays armed', async () => {
    const adapter = new ClaudeCliAdapter();
    const { hold, published } = armedSession(adapter);
    const result = { type: 'result', subtype: 'success', is_error: false, result: 'done', session_id: 'session-original' };
    const internals = adapter as unknown as {
      resetResidentTurn: () => void; residentTurnRawOutput: string; processCliMessage: (message: unknown) => void;
    };

    internals.resetResidentTurn();
    internals.residentTurnRawOutput = `${JSON.stringify(result)}\n`;
    internals.processCliMessage(result);
    await flush();

    expect(spies.attribution).toHaveBeenCalledOnce();
    expect(published).toContain('complete');
    expect(liveTestUsageHoldStatus(hold.holdId)).toMatchObject({ state: 'armed', heldAt: null });
  });

  it('books another provider\'s turn at once after the session has switched, and stays armed', async () => {
    const adapter = new EventEmitter() as CliAdapter;
    const { instance, hold, published } = armedSession(adapter);
    instance.provider = 'opencode';

    adapter.emit('complete', measured());
    await flush();

    expect(spies.attribution).toHaveBeenCalledOnce();
    expect(spies.attribution.mock.calls[0][0]).toMatchObject({ provider: 'opencode' });
    expect(published).toEqual(['complete']);
    expect(liveTestUsageHoldStatus(hold.holdId)).toMatchObject({ state: 'armed', heldAt: null });
  });
});
