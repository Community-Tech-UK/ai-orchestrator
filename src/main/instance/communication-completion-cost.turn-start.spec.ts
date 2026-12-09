import { EventEmitter } from 'events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createInstance, type Instance } from '../../shared/types/instance.types';
import type { CliAdapter } from '../cli/adapters/adapter-factory';
import type { CliResponse } from '../cli/adapters/base-cli-adapter';
import { deferResponseUsage } from '../cli/adapters/deferred-response-usage';
import { _resetForTesting as resetTurnStarts, noteTurnStart, peekTurnStart } from './turn-start-registry';

const recordUsage = vi.hoisted(() => vi.fn(() => ({ cost: 0.1 })));
const recordAttribution = vi.hoisted(() => vi.fn());
vi.mock('../core/config/settings-manager', () => ({ getSettingsManager: () => ({ getAll: () => ({}) }) }));
vi.mock('../memory/output-storage', () => ({ getOutputStorageManager: () => ({}) }));
vi.mock('../hooks/hook-manager', () => ({ getHookManager: () => ({
  triggerHooks: vi.fn().mockResolvedValue(undefined), triggerLifecycleHooks: vi.fn().mockResolvedValue({ blocked: false }) }) }));
vi.mock('../plugins/hook-emitter', () => ({ emitPluginHook: vi.fn() }));
vi.mock('../core/system/cost-tracker', () => ({ getCostTracker: () => ({ recordUsage }) }));
vi.mock('../core/system/cost-attribution', () => ({ recordInstanceTurnAttribution: recordAttribution }));
vi.mock('../context/cache-analytics-service', () => ({ getCacheAnalyticsService: () => ({ recordTurn: vi.fn() }) }));
import { InstanceCommunicationManager } from './instance-communication';
import { sendInitialPromptToAdapter } from './lifecycle/initial-prompt-dispatch';

function chat(status: Instance['status'] = 'idle') {
  const adapter = Object.assign(new EventEmitter(), {
    getName: () => 'claude-cli', getSessionId: () => 'chat-session', sendInput: vi.fn(async () => undefined),
  }) as unknown as CliAdapter & { sendInput: ReturnType<typeof vi.fn> };
  const instance: Instance = {
    ...createInstance({ workingDirectory: '/fixture', provider: 'claude' }),
    id: 'chat-instance', sessionId: 'chat-session', status, provider: 'claude',
    currentModel: 'claude-sonnet-4-6-20260401', restartEpoch: 0, parentId: null, agentId: 'build',
    contextUsage: { used: 0, total: 200_000, percentage: 0 },
  };
  const manager = new InstanceCommunicationManager({
    getInstance: () => instance, getAdapter: () => adapter, setAdapter: vi.fn(), deleteAdapter: () => false,
    queueUpdate: vi.fn(), processOrchestrationOutput: vi.fn(), onInterruptedExit: vi.fn().mockResolvedValue(undefined),
    ingestToRLM: vi.fn(), ingestToUnifiedMemory: vi.fn(),
  });
  manager.setupAdapterEvents(instance.id, adapter);
  return { adapter, instance, manager };
}
const turn = (id: string): CliResponse => ({ id, content: 'done', role: 'assistant', usage: { inputTokens: 100, outputTokens: 10, cost: 0.1 } });
const settle = () => new Promise<void>(resolve => setImmediate(resolve));
const lastAttribution = () => recordAttribution.mock.calls.at(-1)?.[0] as Record<string, unknown>;

afterEach(() => { resetTurnStarts(); recordAttribution.mockClear(); });

describe('cost rows say what started the turn', () => {
  it.each([
    ['a person', undefined, 'person'],
    ['a Harness check-in', { automatedInput: true, internalSource: 'waiting-check-in' as const }, 'waiting-check-in'],
    ['another session', { crossSessionSourceId: 'other-chat' }, 'other-session'],
    ['a bare carry-on', { autoContinuation: true }, 'carry-on'],
    ['a queued message', { automatedInput: true }, 'queued'],
  ])('books a turn started by %s as %s', async (_who, options, label) => {
    const { adapter, manager } = chat();
    adapter.sendInput.mockImplementationOnce(async () => { adapter.emit('complete', turn('t1')); });
    await manager.sendInput('chat-instance', 'Hello', undefined, null, options);
    await settle();
    expect(lastAttribution()).toMatchObject({ turnStart: label });
    expect(peekTurnStart('chat-instance')).toBeUndefined();
  });

  it('books a session\'s create-time first turn as first-prompt', async () => {
    const { adapter, instance } = chat();
    adapter.sendInput.mockImplementationOnce(async () => { adapter.emit('complete', turn('first')); });
    await sendInitialPromptToAdapter(instance, adapter, 'Do the thing');
    await settle();
    expect(lastAttribution()).toMatchObject({ turnStart: 'first-prompt' });
  });

  it('books a turn started on a path that notes nothing with no label, even when the turn before it had one', async () => {
    const { adapter, manager } = chat();
    adapter.sendInput.mockImplementationOnce(async () => { adapter.emit('complete', turn('t1')); });
    await manager.sendInput('chat-instance', 'Hello', undefined, null);
    await settle();
    expect(lastAttribution()).toMatchObject({ turnStart: 'person' });

    adapter.emit('complete', turn('retry-turn'));
    await settle();
    expect(lastAttribution()).not.toHaveProperty('turnStart');
  });

  it('keeps its own turn\'s label when the provider settles the usage after the next turn has started', async () => {
    const { adapter, manager } = chat();
    noteTurnStart('chat-instance', 'carry-on');
    const response: CliResponse = { id: 'late', content: 'done', role: 'assistant' };
    const settleUsage = deferResponseUsage(response);
    adapter.emit('complete', response);
    await settle();
    await manager.sendInput('chat-instance', 'Next', undefined, null);
    expect(peekTurnStart('chat-instance')).toBe('person');
    response.usage = { inputTokens: 100, outputTokens: 10, cost: 0.1 };
    settleUsage();
    expect(lastAttribution()).toMatchObject({ turnStart: 'carry-on' });
    expect(peekTurnStart('chat-instance')).toBe('person');
  });

  it('labels usage booked mid-turn without using the label up', () => {
    const { adapter } = chat();
    noteTurnStart('chat-instance', 'queued');
    adapter.emit('usage', { inputTokens: 20, outputTokens: 5, cost: 0.05 });
    expect(lastAttribution()).toMatchObject({ turnStart: 'queued' });
    expect(peekTurnStart('chat-instance')).toBe('queued');
  });
});
