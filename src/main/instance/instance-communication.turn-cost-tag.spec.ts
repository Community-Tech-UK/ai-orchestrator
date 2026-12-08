import { EventEmitter } from 'events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createInstance, type Instance } from '../../shared/types/instance.types';
import type { CliAdapter } from '../cli/adapters/adapter-factory';
import type { CliResponse } from '../cli/adapters/base-cli-adapter';
import { deferResponseUsage } from '../cli/adapters/deferred-response-usage';
import { _resetTurnCostTagsForTesting, peekTurnCostTag, setTurnCostTag } from './turn-cost-tag';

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

const queueTag = { purpose: 'plan-queue-parent', internalSource: 'plan-queue' };

function chat(status: Instance['status'] = 'busy') {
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

afterEach(() => { _resetTurnCostTagsForTesting(); recordAttribution.mockClear(); });

describe('a turn Harness started in a chat for the Plan Queue', () => {
  it('is costed as queue reporting, and the next turn goes back to ordinary chat', async () => {
    const { adapter } = chat();
    setTurnCostTag('chat-instance', queueTag);
    adapter.emit('complete', turn('queue-turn'));
    await settle();
    expect(lastAttribution()).toMatchObject({ purpose: 'plan-queue-parent', internalSource: 'plan-queue' });
    expect(peekTurnCostTag('chat-instance')).toBeUndefined();

    adapter.emit('complete', turn('user-turn'));
    await settle();
    expect(lastAttribution()).toMatchObject({ purpose: 'chat' });
    expect(lastAttribution()).not.toHaveProperty('internalSource');
  });

  it('tags usage booked mid-turn, before the completion that ends the tag', () => {
    const { adapter } = chat();
    setTurnCostTag('chat-instance', queueTag);
    adapter.emit('usage', { inputTokens: 20, outputTokens: 5, cost: 0.05 });
    expect(lastAttribution()).toMatchObject({ purpose: 'plan-queue-parent', internalSource: 'plan-queue' });
    expect(peekTurnCostTag('chat-instance')).toEqual(queueTag);
  });

  it('keeps the tag when the provider settles the turn usage after the completion cleared it', async () => {
    const { adapter } = chat();
    setTurnCostTag('chat-instance', queueTag);
    const response: CliResponse = { id: 'late', content: 'done', role: 'assistant' };
    const settleUsage = deferResponseUsage(response);
    adapter.emit('complete', response);
    await settle();
    expect(peekTurnCostTag('chat-instance')).toBeUndefined();
    expect(recordAttribution).not.toHaveBeenCalled();
    response.usage = { inputTokens: 100, outputTokens: 10, cost: 0.1 };
    settleUsage();
    expect(lastAttribution()).toMatchObject({ purpose: 'plan-queue-parent', internalSource: 'plan-queue' });
  });

  it('leaves another session untagged', async () => {
    const { adapter } = chat();
    setTurnCostTag('some-other-chat', queueTag);
    adapter.emit('complete', turn('mine'));
    await settle();
    expect(lastAttribution()).toMatchObject({ purpose: 'chat' });
    expect(peekTurnCostTag('some-other-chat')).toEqual(queueTag);
  });
});

describe('the queue label is committed with the send, so it never reaches a later turn', () => {
  it('holds when the provider finishes the turn before its send returns, as Gemini does', async () => {
    const { adapter, manager } = chat('idle');
    adapter.sendInput.mockImplementationOnce(async () => { adapter.emit('complete', turn('queue-turn')); });
    await manager.sendInput('chat-instance', 'Run ended', undefined, null, { automatedInput: true, internalSource: 'plan-queue', turnCostTag: queueTag });
    await settle();
    expect(lastAttribution()).toMatchObject({ purpose: 'plan-queue-parent', internalSource: 'plan-queue' });
    expect(peekTurnCostTag('chat-instance')).toBeUndefined();

    adapter.sendInput.mockImplementationOnce(async () => { adapter.emit('complete', turn('user-turn')); });
    await manager.sendInput('chat-instance', 'Thanks', undefined, null);
    await settle();
    expect(lastAttribution()).toMatchObject({ purpose: 'chat' });
    expect(lastAttribution()).not.toHaveProperty('internalSource');
  });

  it('is replaced by the next send when a queue turn never completed', async () => {
    const { adapter, manager } = chat('idle');
    await manager.sendInput('chat-instance', 'Run ended', undefined, null, { automatedInput: true, internalSource: 'plan-queue', turnCostTag: queueTag });
    expect(peekTurnCostTag('chat-instance')).toEqual(queueTag);

    await manager.sendInput('chat-instance', 'Next question', undefined, null);
    expect(peekTurnCostTag('chat-instance')).toBeUndefined();
    adapter.emit('usage', { inputTokens: 20, outputTokens: 5, cost: 0.05 });
    expect(lastAttribution()).toMatchObject({ purpose: 'chat' });
  });

  it('ends when the provider process exits before the turn completes', () => {
    const { adapter } = chat();
    setTurnCostTag('chat-instance', queueTag);
    adapter.emit('exit', 1, null);
    expect(peekTurnCostTag('chat-instance')).toBeUndefined();
  });
});
