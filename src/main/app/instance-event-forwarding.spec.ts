/**
 * Tests for instance-event-forwarding.ts
 *
 * Focuses on the provider:normalized-event hot path:
 *   - renderer IPC is called synchronously for every emitted event
 *   - trace sink receives all events
 *   - continuity failures are caught without surfacing
 *   - duplicate context events do not produce info logs
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'events';
import { randomUUID } from 'node:crypto';
import type { ProviderRuntimeEventEnvelope } from '@contracts/types/provider-runtime-events';
import { InstanceCompactStatusEventSchema } from '@contracts/schemas/instance';

// ── Hoisted mocks (vi.mock factories are hoisted above const declarations) ────

const {
  mockTraceSink,
  mockRecordSpan,
  mockContinuity,
  mockRecordProviderThreadCompactionMarker,
  mockRecordLifecycleTrace,
  mockCrossModelReview,
} = vi.hoisted(() => ({
  mockTraceSink: { enqueue: vi.fn() },
  mockRecordSpan: vi.fn(),
  mockContinuity: {
    startTracking: vi.fn(),
    markConversationIncomplete: vi.fn(),
    captureConversationCheckpoint: vi.fn(() => 7),
    checkpointCompleteConversation: vi.fn(async () => undefined),
    stopTracking: vi.fn(),
    updateState: vi.fn(),
    addConversationEntry: vi.fn(),
    patchConversationEntry: vi.fn(async () => true),
  },
  mockRecordProviderThreadCompactionMarker: vi.fn(),
  mockRecordLifecycleTrace: vi.fn(),
  mockCrossModelReview: {
    bufferMessage: vi.fn(),
    onInstanceIdle: vi.fn().mockResolvedValue(undefined),
    cancelPendingReviews: vi.fn(),
    abortSupersededReviews: vi.fn(),
    on: vi.fn(),
  },
}));

vi.mock('../observability/provider-runtime-trace-sink', () => ({
  getProviderRuntimeTraceSink: vi.fn(() => mockTraceSink),
}));

vi.mock('../observability/otel-spans', () => ({
  recordProviderRuntimeEventSpan: mockRecordSpan,
}));

vi.mock('../observability/lifecycle-trace', () => ({
  recordLifecycleTrace: mockRecordLifecycleTrace,
}));

vi.mock('../session/session-continuity', () => ({
  getSessionContinuityManager: vi.fn(() => mockContinuity),
}));

vi.mock('./compaction-runtime', () => ({
  recordProviderThreadCompactionMarker: mockRecordProviderThreadCompactionMarker,
}));

vi.mock('../observability', () => ({}));
vi.mock('../observability/otel-setup', () => ({ getOrchestratorTracer: vi.fn(() => ({ startSpan: vi.fn(() => ({ end: vi.fn() })) })) }));
vi.mock('../context/compaction-coordinator', () => ({ getCompactionCoordinator: vi.fn(() => ({ cleanupInstance: vi.fn(), onContextUpdate: vi.fn() })) }));
vi.mock('../context/context-window-guard', () => ({ evaluateContextWindowGuard: vi.fn(() => ({ shouldWarn: false, allowed: true })) }));
vi.mock('../orchestration/cross-model-review-service', () => ({
  getCrossModelReviewService: vi.fn(() => mockCrossModelReview),
}));
vi.mock('../orchestration/debate-coordinator', () => ({ getDebateCoordinator: vi.fn(() => ({})) }));
vi.mock('../orchestration/doom-loop-detector', () => ({ getDoomLoopDetector: vi.fn(() => ({ cleanupInstance: vi.fn(), on: vi.fn() })) }));
vi.mock('../orchestration/orchestration-activity-bridge', () => ({ getOrchestrationActivityBridge: vi.fn(() => ({ initialize: vi.fn() })) }));
vi.mock('../orchestration/multi-verify-coordinator', () => ({ getMultiVerifyCoordinator: vi.fn(() => ({})) }));
vi.mock('../memory/memory-monitor', () => ({ getMemoryMonitor: vi.fn(() => ({ on: vi.fn() })) }));
const mockObserverClearPrompt = vi.hoisted(() => vi.fn());
const inboxSources = { proposals: new EventEmitter(), jobs: new EventEmitter() };
vi.mock('../memory/governed-proposal-store', () => ({ getGovernedProposalStore: () => inboxSources.proposals }));
vi.mock('../remote/observer-server', () => ({ getRemoteObserverServer: vi.fn(() => ({ publishInstanceState: vi.fn(), publishInstanceOutput: vi.fn(), publishRepoJob: vi.fn(), recordPrompt: vi.fn(), clearPrompt: mockObserverClearPrompt })) }));
vi.mock('../repo-jobs', () => ({ getRepoJobService: vi.fn(() => inboxSources.jobs) }));
vi.mock('../process/load-balancer', () => ({ getLoadBalancer: vi.fn(() => ({ removeMetrics: vi.fn(), updateMetrics: vi.fn() })) }));
vi.mock('../workflows/workflow-manager', () => ({ getWorkflowManager: vi.fn(() => ({ cleanupInstance: vi.fn() })) }));
vi.mock('../state', () => ({ getAppStore: vi.fn(), setGlobalState: vi.fn() }));

// ── Non-hoisted mocks (not used inside vi.mock factories) ─────────────────────

const mockSendToRenderer = vi.fn();
const mockWindowManager = { sendToRenderer: mockSendToRenderer } as unknown as import('../window-manager').WindowManager;

beforeEach(() => {
  inboxSources.proposals.removeAllListeners();
  inboxSources.jobs.removeAllListeners();
});

import { setupInstanceEventForwarding } from './instance-event-forwarding';
import { createStatelessExecProviderPredicate } from './stateless-exec-provider';
import type { CliAdapter } from '../cli/adapters/adapter-factory.types';
import { _resetContextEngineForTesting, setContextEngine } from '../context/context-engine';
import { IPC_CHANNELS } from '@contracts/channels';
import { mapAdapterRuntimeEvent } from '../providers/adapter-runtime-event-bridge';
import { buildObservedCompactionEvents } from '../cli/adapters/codex/compaction-presentation';

function makeEnvelope(kind: string, instanceId = 'inst-1', seq = 0): ProviderRuntimeEventEnvelope {
  return {
    eventId: randomUUID(),
    seq,
    timestamp: Date.now(),
    provider: 'claude',
    instanceId,
    sessionId: 'session-1',
    event: kind === 'output'
      ? { kind: 'output', content: 'hello' }
      : { kind: 'error', message: 'boom' },
  } as ProviderRuntimeEventEnvelope;
}

function buildManager(instances: Record<string, unknown> = {}): import('../instance/instance-manager').InstanceManager {
  const emitter = new EventEmitter();
  const mgr = Object.assign(emitter, {
    getInstance: (id: string) => instances[id] ?? null,
    getOrchestrationHandler: () => Object.assign(new EventEmitter(), {}),
  });
  return mgr as unknown as import('../instance/instance-manager').InstanceManager;
}

describe('setupInstanceEventForwarding', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRecordProviderThreadCompactionMarker.mockReturnValue('marker-1');
  });

  it('pushes inbox changes immediately and coalesces a bulk burst into one trailing push', () => {
    vi.useFakeTimers();
    vi.setSystemTime(1000);
    try {
      setupInstanceEventForwarding({
        instanceManager: buildManager(), windowManager: mockWindowManager,
        isStatelessExecProvider: () => false, getNodeLatencyForInstance: () => undefined,
      });
      const pushes = () => mockSendToRenderer.mock.calls.filter(([channel]) =>
        channel === 'memory-review:changed' || channel === 'repo-job:changed');
      inboxSources.proposals.emit('proposal:created', { description: 'EXAMPLE_PRIVATE_CONTENT' });
      inboxSources.jobs.emit('repo-job:submitted', { description: 'EXAMPLE_PRIVATE_CONTENT' });
      expect(pushes()).toEqual([
        ['memory-review:changed', { changedAt: 1000 }],
        ['repo-job:changed', { changedAt: 1000 }],
      ]);
      for (let index = 0; index < 20; index++) {
        inboxSources.proposals.emit('proposal:reinforced', {});
        inboxSources.jobs.emit('repo-job:progress', {});
      }
      inboxSources.proposals.emit('proposal:decided', {});
      inboxSources.jobs.emit('repo-job:completed', {});
      vi.advanceTimersByTime(999);
      expect(pushes()).toHaveLength(2);
      vi.advanceTimersByTime(1);
      expect(pushes()).toHaveLength(4);
      expect(pushes().slice(2)).toEqual([
        ['memory-review:changed', { changedAt: 2000 }],
        ['repo-job:changed', { changedAt: 2000 }],
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('aborts stale reviews on human input admission while leaving automatic continuation alone', () => {
    const mgr = buildManager();
    setupInstanceEventForwarding({ instanceManager: mgr, windowManager: mockWindowManager,
      isStatelessExecProvider: () => false, getNodeLatencyForInstance: () => undefined });
    mgr.emit('instance:input-started', { instanceId: 'inst-1', autoContinuation: true });
    expect(mockCrossModelReview.abortSupersededReviews).not.toHaveBeenCalled();
    mgr.emit('instance:input-started', { instanceId: 'inst-1', autoContinuation: false });
    expect(mockCrossModelReview.abortSupersededReviews).toHaveBeenCalledExactlyOnceWith('inst-1', true);
  });

  it('tells the renderer and the remote observer when a prompt is settled without an answer', () => {
    const mgr = buildManager();
    setupInstanceEventForwarding({
      instanceManager: mgr,
      windowManager: mockWindowManager,
      isStatelessExecProvider: () => false,
      getNodeLatencyForInstance: () => undefined,
    });

    const payload = { instanceId: 'inst-1', requestId: 'acp_permission:7', reason: 'timeout' };
    mgr.emit('instance:input-required-resolved', payload);

    expect(mockSendToRenderer).toHaveBeenCalledWith(IPC_CHANNELS.INPUT_REQUIRED_RESOLVED, payload);
    expect(mockObserverClearPrompt).toHaveBeenCalledWith('acp_permission:7');
  });

  it('forwards one resolution per request even when an adapter echoes after acknowledgement', () => {
    const mgr = buildManager();
    setupInstanceEventForwarding({ instanceManager: mgr, windowManager: mockWindowManager, isStatelessExecProvider: () => false, getNodeLatencyForInstance: () => undefined });
    const payload = { instanceId: 'inst-1', requestId: 'shared', reason: 'decided' };
    mgr.emit('instance:input-required-resolved', payload);
    mgr.emit('instance:input-required-resolved', payload);
    mgr.emit('instance:input-required-resolved', { ...payload, instanceId: 'inst-2' });
    expect(mockSendToRenderer.mock.calls.filter(([channel]) => channel === IPC_CHANNELS.INPUT_REQUIRED_RESOLVED)).toHaveLength(2);
    // An adapter can reuse its id for a later request.
    mgr.emit('instance:input-required', { instanceId: 'inst-1', requestId: 'shared', prompt: 'Which?', timestamp: 2 });
    mgr.emit('instance:input-required-resolved', payload);
    expect(mockSendToRenderer.mock.calls.filter(([channel]) => channel === IPC_CHANNELS.INPUT_REQUIRED_RESOLVED)).toHaveLength(3);
  });

  it('carries a durable receipt through the real ordered continuity queue', async () => {
    const mgr = buildManager();
    setupInstanceEventForwarding({ instanceManager: mgr, windowManager: mockWindowManager, isStatelessExecProvider: () => false, getNodeLatencyForInstance: () => undefined });
    mgr.emit('provider:normalized-event', {
      ...makeEnvelope('output'), event: { kind: 'output', messageType: 'system', content: 'You answered: Bun', messageId: 'receipt', timestamp: 2,
        metadata: { audience: 'attention', presentationKind: 'request-receipt', requestId: 'request-1', requestedAt: 1, outcome: 'answered' } },
    } as ProviderRuntimeEventEnvelope);
    await vi.waitFor(() => expect(mockContinuity.addConversationEntry).toHaveBeenCalledWith('inst-1', expect.objectContaining({
      role: 'system', content: 'You answered: Bun', notice: expect.objectContaining({
        audience: 'attention', presentationKind: 'request-receipt', requestId: 'request-1', requestedAt: 1, outcome: 'answered',
      }),
    })));
    expect(mockSendToRenderer.mock.calls.filter(([channel]) => channel === IPC_CHANNELS.PROVIDER_RUNTIME_EVENT)).toHaveLength(1);
  });

  it('forwards provider:normalized-event to renderer IPC', () => {
    const mgr = buildManager();
    setupInstanceEventForwarding({
      instanceManager: mgr,
      windowManager: mockWindowManager,
      isStatelessExecProvider: () => false,
      getNodeLatencyForInstance: () => undefined,
    });

    const envelope = makeEnvelope('output');
    mgr.emit('provider:normalized-event', envelope);

    expect(mockSendToRenderer).toHaveBeenCalledWith(
      IPC_CHANNELS.PROVIDER_RUNTIME_EVENT,
      expect.objectContaining({ instanceId: 'inst-1' }),
    );
  });

  it('enqueues event to the trace sink', () => {
    const mgr = buildManager();
    setupInstanceEventForwarding({
      instanceManager: mgr,
      windowManager: mockWindowManager,
      isStatelessExecProvider: () => false,
      getNodeLatencyForInstance: () => undefined,
    });

    const envelope = makeEnvelope('output');
    mgr.emit('provider:normalized-event', envelope);

    expect(mockTraceSink.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ instanceId: 'inst-1' }),
    );
  });

  it('calls recordProviderRuntimeEventSpan for each event', () => {
    const mgr = buildManager();
    setupInstanceEventForwarding({
      instanceManager: mgr,
      windowManager: mockWindowManager,
      isStatelessExecProvider: () => false,
      getNodeLatencyForInstance: () => undefined,
    });

    mgr.emit('provider:normalized-event', makeEnvelope('output', 'inst-1', 0));
    mgr.emit('provider:normalized-event', makeEnvelope('output', 'inst-1', 1));

    expect(mockRecordSpan).toHaveBeenCalledTimes(2);
  });

  it('renderer IPC is called even when continuity throws', async () => {
    mockContinuity.updateState.mockRejectedValueOnce(new Error('continuity fail'));

    const mgr = buildManager({ 'inst-1': { id: 'inst-1', sessionId: 's1' } });
    setupInstanceEventForwarding({
      instanceManager: mgr,
      windowManager: mockWindowManager,
      isStatelessExecProvider: () => false,
      getNodeLatencyForInstance: () => undefined,
    });

    const envelope = makeEnvelope('output');
    // Should not throw
    expect(() => mgr.emit('provider:normalized-event', envelope)).not.toThrow();
    expect(mockSendToRenderer).toHaveBeenCalled();
  });

  it('enriches envelope with currentModel when instance has one', () => {
    const mgr = buildManager({ 'inst-1': { id: 'inst-1', currentModel: 'claude-opus-4-7', provider: 'claude' } });
    setupInstanceEventForwarding({
      instanceManager: mgr,
      windowManager: mockWindowManager,
      isStatelessExecProvider: () => false,
      getNodeLatencyForInstance: () => undefined,
    });

    const envelope = makeEnvelope('output');
    mgr.emit('provider:normalized-event', envelope);

    const sent = mockSendToRenderer.mock.calls[0][1] as ProviderRuntimeEventEnvelope;
    expect(sent.model).toBe('claude-opus-4-7');
  });

  it('records provider-managed thread compaction markers and forwards the marker id in output metadata', async () => {
    const instance = {
      id: 'inst-1',
      provider: 'codex',
      providerSessionId: 'provider-thread-1',
      sessionId: 'session-1',
      workingDirectory: '/repo',
      contextUsage: { used: 25_000, total: 100_000, percentage: 25 },
    };
    const mgr = buildManager({ 'inst-1': instance });
    setupInstanceEventForwarding({
      instanceManager: mgr,
      windowManager: mockWindowManager,
      isStatelessExecProvider: () => false,
      getNodeLatencyForInstance: () => undefined,
    });

    mgr.emit('provider:normalized-event', {
      ...makeEnvelope('output'),
      provider: 'codex',
      sessionId: 'provider-thread-1',
      event: {
        kind: 'output',
        content: 'Codex automatically compacted the conversation to free context space.',
        messageType: 'system',
        messageId: 'msg-compact',
        timestamp: 1234,
        metadata: { threadCompacted: true },
      },
    } as ProviderRuntimeEventEnvelope);

    expect(mockRecordProviderThreadCompactionMarker).toHaveBeenCalledWith({
      instanceId: 'inst-1',
      instance,
      provider: 'codex',
      sessionId: 'provider-thread-1',
      messageId: 'msg-compact',
      createdAt: 1234,
      // The transport writes the default audience onto every system message it carries.
      messageMetadata: { threadCompacted: true, audience: 'attention' },
    });
    expect(mockSendToRenderer).toHaveBeenCalledWith(
      IPC_CHANNELS.PROVIDER_RUNTIME_EVENT,
      expect.objectContaining({
        event: expect.objectContaining({
          metadata: expect.objectContaining({
            threadCompacted: true,
            compactionMarkerId: 'marker-1',
            isCompactionBoundary: true,
            method: 'self-managed',
          }),
        }),
      }),
    );
    const boundaryEnvelope = mockSendToRenderer.mock.calls
      .find(([channel, payload]) => channel === IPC_CHANNELS.PROVIDER_RUNTIME_EVENT
        && (payload as ProviderRuntimeEventEnvelope).event.kind === 'output'
        && (payload as ProviderRuntimeEventEnvelope & { event: { metadata?: Record<string, unknown> } })
          .event.metadata?.['threadCompacted'] === true)?.[1] as ProviderRuntimeEventEnvelope | undefined;
    expect(boundaryEnvelope?.event.kind === 'output' ? boundaryEnvelope.event.metadata : undefined)
      .not.toHaveProperty('previousUsage');
    await vi.waitFor(() => expect(mockContinuity.addConversationEntry).toHaveBeenCalledWith(
      'inst-1',
      expect.objectContaining({
        id: 'msg-compact', role: 'system', isCompacted: true,
      }),
    ));
  });

  it('keeps the pre-compaction usage when fresh post-compaction usage arrives before the boundary', () => {
    const instance = {
      id: 'inst-1',
      provider: 'codex',
      providerSessionId: 'provider-thread-1',
      sessionId: 'session-1',
      workingDirectory: '/repo',
      contextUsage: { used: 211_011, total: 258_400, percentage: 81.6606 },
    };
    const mgr = buildManager({ 'inst-1': instance });
    setupInstanceEventForwarding({
      instanceManager: mgr,
      windowManager: mockWindowManager,
      isStatelessExecProvider: () => false,
      getNodeLatencyForInstance: () => undefined,
    });

    mgr.emit('provider:normalized-event', {
      ...makeEnvelope('output'),
      provider: 'codex',
      sessionId: 'provider-thread-1',
      event: {
        kind: 'output',
        content: 'Codex is compacting the conversation before continuing.',
        messageType: 'system',
        metadata: { providerCompaction: 'started' },
      },
    } as ProviderRuntimeEventEnvelope);
    instance.contextUsage = { used: 33_095, total: 258_400, percentage: 12.8077 };
    mgr.emit('provider:normalized-event', {
      ...makeEnvelope('output'),
      provider: 'codex',
      sessionId: 'provider-thread-1',
      event: {
        kind: 'output',
        content: 'Codex compacted the conversation to free context space.',
        messageType: 'system',
        metadata: { threadCompacted: true, providerCompaction: 'completed' },
      },
    } as ProviderRuntimeEventEnvelope);

    const boundary = mockSendToRenderer.mock.calls
      .filter(([channel]) => channel === IPC_CHANNELS.PROVIDER_RUNTIME_EVENT)
      .map(([, payload]) => payload as ProviderRuntimeEventEnvelope)
      .find((payload) => payload.event.kind === 'output' && payload.event.metadata?.['threadCompacted'] === true);
    expect(boundary?.event.kind === 'output' ? boundary.event.metadata : undefined).toMatchObject({
      previousUsage: { percentage: 81.6606 },
      newUsage: { percentage: 12.8077 },
    });
  });

  it('does not reuse pre-compaction usage after an aborted lifecycle', () => {
    const instance = {
      id: 'inst-1', provider: 'codex',
      contextUsage: { used: 211_011, total: 258_400, percentage: 81.6606 },
    };
    const mgr = buildManager({ 'inst-1': instance });
    setupInstanceEventForwarding({
      instanceManager: mgr,
      windowManager: mockWindowManager,
      isStatelessExecProvider: () => false,
      getNodeLatencyForInstance: () => undefined,
    });

    mgr.emit('provider:normalized-event', {
      ...makeEnvelope('output'), provider: 'codex',
      event: {
        kind: 'output', content: 'Codex is compacting.', messageType: 'system',
        metadata: { providerCompaction: 'started' },
      },
    } as ProviderRuntimeEventEnvelope);
    mgr.emit('provider:normalized-event', {
      ...makeEnvelope('output'), provider: 'codex',
      event: {
        kind: 'output', content: 'Codex compaction aborted.', messageType: 'system',
        metadata: { providerCompaction: 'completed', providerCompactionOutcome: 'aborted' },
      },
    } as ProviderRuntimeEventEnvelope);
    instance.contextUsage = { used: 33_095, total: 258_400, percentage: 12.8077 };
    mgr.emit('provider:normalized-event', {
      ...makeEnvelope('output'), provider: 'codex',
      event: {
        kind: 'output', content: 'Legacy compaction boundary.', messageType: 'system',
        metadata: { threadCompacted: true },
      },
    } as ProviderRuntimeEventEnvelope);

    const boundary = mockSendToRenderer.mock.calls
      .filter(([channel]) => channel === IPC_CHANNELS.PROVIDER_RUNTIME_EVENT)
      .map(([, payload]) => payload as ProviderRuntimeEventEnvelope)
      .find((payload) => payload.event.kind === 'output' && payload.event.metadata?.['threadCompacted'] === true);
    const metadata = boundary?.event.kind === 'output' ? boundary.event.metadata : undefined;
    expect(metadata).not.toHaveProperty('previousUsage');
    expect(metadata).not.toHaveProperty('newUsage');
  });

  it('does not reuse pre-compaction usage after the adapter generation changes', () => {
    const instance = {
      id: 'inst-1', provider: 'codex',
      contextUsage: { used: 211_011, total: 258_400, percentage: 81.6606 },
    };
    const mgr = buildManager({ 'inst-1': instance });
    setupInstanceEventForwarding({
      instanceManager: mgr,
      windowManager: mockWindowManager,
      isStatelessExecProvider: () => false,
      getNodeLatencyForInstance: () => undefined,
    });

    mgr.emit('provider:normalized-event', {
      ...makeEnvelope('output'), provider: 'codex', adapterGeneration: 1,
      event: {
        kind: 'output', content: 'Codex is compacting.', messageType: 'system',
        metadata: { providerCompaction: 'started' },
      },
    } as ProviderRuntimeEventEnvelope);
    instance.contextUsage = { used: 33_095, total: 258_400, percentage: 12.8077 };
    mgr.emit('provider:normalized-event', {
      ...makeEnvelope('output'), provider: 'codex', adapterGeneration: 2,
      event: {
        kind: 'output', content: 'Boundary after adapter replacement.', messageType: 'system',
        metadata: { threadCompacted: true },
      },
    } as ProviderRuntimeEventEnvelope);

    const boundary = mockSendToRenderer.mock.calls
      .filter(([channel]) => channel === IPC_CHANNELS.PROVIDER_RUNTIME_EVENT)
      .map(([, payload]) => payload as ProviderRuntimeEventEnvelope)
      .find((payload) => payload.event.kind === 'output' && payload.event.metadata?.['threadCompacted'] === true);
    const metadata = boundary?.event.kind === 'output' ? boundary.event.metadata : undefined;
    expect(metadata).not.toHaveProperty('previousUsage');
    expect(metadata).not.toHaveProperty('newUsage');
  });

  it('discards pre-compaction usage when marker persistence rejects the boundary', () => {
    mockRecordProviderThreadCompactionMarker
      .mockReturnValueOnce(null)
      .mockReturnValueOnce('marker-2');
    const instance = {
      id: 'inst-1', provider: 'codex',
      contextUsage: { used: 211_011, total: 258_400, percentage: 81.6606 },
    };
    const mgr = buildManager({ 'inst-1': instance });
    setupInstanceEventForwarding({
      instanceManager: mgr,
      windowManager: mockWindowManager,
      isStatelessExecProvider: () => false,
      getNodeLatencyForInstance: () => undefined,
    });

    mgr.emit('provider:normalized-event', {
      ...makeEnvelope('output'), provider: 'codex',
      event: {
        kind: 'output', content: 'Codex is compacting.', messageType: 'system',
        metadata: { providerCompaction: 'started' },
      },
    } as ProviderRuntimeEventEnvelope);
    instance.contextUsage = { used: 33_095, total: 258_400, percentage: 12.8077 };
    for (const content of ['Rejected boundary.', 'Next boundary.']) {
      mgr.emit('provider:normalized-event', {
        ...makeEnvelope('output'), provider: 'codex',
        event: {
          kind: 'output', content, messageType: 'system', metadata: { threadCompacted: true },
        },
      } as ProviderRuntimeEventEnvelope);
    }

    const acceptedBoundary = mockSendToRenderer.mock.calls
      .filter(([channel]) => channel === IPC_CHANNELS.PROVIDER_RUNTIME_EVENT)
      .map(([, payload]) => payload as ProviderRuntimeEventEnvelope)
      .find((payload) => payload.event.kind === 'output'
        && payload.event.metadata?.['compactionMarkerId'] === 'marker-2');
    const metadata = acceptedBoundary?.event.kind === 'output' ? acceptedBoundary.event.metadata : undefined;
    expect(metadata).not.toHaveProperty('previousUsage');
    expect(metadata).not.toHaveProperty('newUsage');
  });

  it.each(['started', 'completed'] as const)(
    'forwards provider compaction %s through the validated compact-status channel',
    (status) => {
      const mgr = buildManager({ 'inst-1': { id: 'inst-1', provider: 'codex' } });
      setupInstanceEventForwarding({
        instanceManager: mgr,
        windowManager: mockWindowManager,
        isStatelessExecProvider: () => false,
        getNodeLatencyForInstance: () => undefined,
      });

      mgr.emit('provider:normalized-event', {
        ...makeEnvelope('output'),
        provider: 'codex',
        event: {
          kind: 'output', content: 'provider compaction', messageType: 'system',
          metadata: { providerCompaction: status },
        },
      } as ProviderRuntimeEventEnvelope);

      expect(mockSendToRenderer).toHaveBeenCalledWith(
        IPC_CHANNELS.INSTANCE_COMPACT_STATUS,
        status === 'started'
          ? { instanceId: 'inst-1', status }
          : {
              instanceId: 'inst-1', status, success: true, method: 'native', blocking: false,
            },
      );
      const compactStatusPayload = mockSendToRenderer.mock.calls.find(
        ([channel]) => channel === IPC_CHANNELS.INSTANCE_COMPACT_STATUS,
      )?.[1];
      expect(InstanceCompactStatusEventSchema.safeParse(compactStatusPayload).success).toBe(true);
      expect(mockRecordLifecycleTrace).toHaveBeenCalledWith(expect.objectContaining({
        instanceId: 'inst-1',
        provider: 'codex',
        eventType: 'provider-compaction',
        status,
        metadata: expect.objectContaining({ phase: status }),
      }));
    },
  );

  it('forwards aborted provider compaction as a validated failure and records its outcome', () => {
    const mgr = buildManager({ 'inst-1': { id: 'inst-1', provider: 'codex' } });
    setupInstanceEventForwarding({
      instanceManager: mgr,
      windowManager: mockWindowManager,
      isStatelessExecProvider: () => false,
      getNodeLatencyForInstance: () => undefined,
    });

    mgr.emit('provider:normalized-event', {
      ...makeEnvelope('output'),
      provider: 'codex',
      event: {
        kind: 'output', content: 'Codex compaction aborted', messageType: 'system',
        metadata: { providerCompaction: 'completed', providerCompactionOutcome: 'aborted' },
      },
    } as ProviderRuntimeEventEnvelope);

    const compactStatusPayload = mockSendToRenderer.mock.calls.find(
      ([channel]) => channel === IPC_CHANNELS.INSTANCE_COMPACT_STATUS,
    )?.[1];
    expect(compactStatusPayload).toEqual({
      instanceId: 'inst-1', status: 'completed', success: false,
      method: 'native', blocking: false, error: 'Codex compaction aborted',
    });
    expect(InstanceCompactStatusEventSchema.safeParse(compactStatusPayload).success).toBe(true);
    expect(mockRecordLifecycleTrace).toHaveBeenCalledWith(expect.objectContaining({
      eventType: 'provider-compaction',
      status: 'aborted',
      metadata: expect.objectContaining({ phase: 'completed', outcome: 'aborted' }),
    }));
  });

  it('passes message identity and accumulated streaming content to cross-model review', () => {
    const mgr = buildManager({ 'inst-1': { id: 'inst-1', provider: 'codex' } });
    setupInstanceEventForwarding({
      instanceManager: mgr,
      windowManager: mockWindowManager,
      isStatelessExecProvider: () => false,
      getNodeLatencyForInstance: () => undefined,
    });

    mgr.emit('provider:normalized-event', {
      ...makeEnvelope('output'),
      provider: 'codex',
      event: {
        kind: 'output',
        content: ' delta',
        messageType: 'assistant',
        messageId: 'assistant-1',
        metadata: { accumulatedContent: 'Complete streamed answer' },
      },
    } as ProviderRuntimeEventEnvelope);

    expect(mockCrossModelReview.bufferMessage).toHaveBeenCalledWith(
      'inst-1',
      'assistant',
      ' delta',
      'codex',
      '',
      'assistant-1',
      'Complete streamed answer',
    );
  });

  it('persists typed tool identity, thinking, tokens, and compaction metadata', async () => {
    const mgr = buildManager({
      'inst-1': {
        id: 'inst-1', provider: 'claude', sessionId: 'session-1',
        historyThreadId: 'history-1', displayName: 'Fixture', workingDirectory: '/repo',
      },
    });
    setupInstanceEventForwarding({
      instanceManager: mgr,
      windowManager: mockWindowManager,
      isStatelessExecProvider: () => false,
      getNodeLatencyForInstance: () => undefined,
    });

    mgr.emit('provider:normalized-event', {
      ...makeEnvelope('output', 'inst-1', 1),
      event: {
        kind: 'output',
        content: '',
        messageType: 'tool_use',
        messageId: 'tool-call-1',
        timestamp: 100,
        metadata: {
          toolName: 'Read', input: { path: '/fixture' }, tokens: 17, isCompacted: true,
        },
        thinking: [{
          id: 'thinking-1', content: 'Inspect the fixture.', format: 'structured', tokenCount: 4,
        }],
        thinkingExtracted: true,
      },
    } as ProviderRuntimeEventEnvelope);
    mgr.emit('provider:normalized-event', {
      ...makeEnvelope('output', 'inst-1', 2),
      event: {
        kind: 'output',
        content: 'fixture result',
        messageType: 'tool_result',
        messageId: 'tool-result-1',
        timestamp: 101,
        metadata: { toolName: 'Read', output: 'fixture result' },
      },
    } as ProviderRuntimeEventEnvelope);

    await vi.waitFor(() => expect(mockContinuity.addConversationEntry).toHaveBeenCalledTimes(2));
    expect(mockContinuity.addConversationEntry).toHaveBeenNthCalledWith(1, 'inst-1', {
      id: 'tool-call-1',
      role: 'assistant',
      content: '',
      timestamp: 100,
      tokens: 17,
      toolUse: { kind: 'call', toolName: 'Read', input: { path: '/fixture' } },
      thinking: 'Inspect the fixture.',
      thinkingBlocks: [{
        id: 'thinking-1', content: 'Inspect the fixture.', format: 'structured', tokenCount: 4,
      }],
      isCompacted: true,
      compaction: { boundary: true },
    });
    expect(mockContinuity.addConversationEntry).toHaveBeenNthCalledWith(2, 'inst-1', {
      id: 'tool-result-1',
      role: 'tool',
      content: 'fixture result',
      timestamp: 101,
      toolUse: {
        kind: 'result', toolName: 'Read', input: null,
        output: 'fixture result',
      },
    });
  });

  it('persists actual bridged tool, thinking, completion, and compaction shapes', async () => {
    const mgr = buildManager({
      'inst-1': {
        id: 'inst-1', provider: 'claude', displayName: 'Fixture', workingDirectory: '/repo',
      },
    });
    setupInstanceEventForwarding({
      instanceManager: mgr,
      windowManager: mockWindowManager,
      isStatelessExecProvider: () => false,
      getNodeLatencyForInstance: () => undefined,
    });
    const toolUse = mapAdapterRuntimeEvent('tool_use', [{
      id: 'call-placeholder', name: 'Read', input: { path: '/fixture' },
    }]);
    const toolResult = mapAdapterRuntimeEvent('tool_result', [{
      tool_use_id: 'call-placeholder', name: 'Read', content: 'denied fixture', is_error: true,
    }]);
    const complete = mapAdapterRuntimeEvent('complete', [{ usage: {
      inputTokens: 11, outputTokens: 7, cacheReadTokens: 5,
      cacheWriteTokens: 3, reasoningTokens: 2, totalTokens: 28,
    } }]);
    const thinking = mapAdapterRuntimeEvent('output', [{
      id: 'assistant-thinking-placeholder', timestamp: 90, type: 'assistant', content: 'answer fixture',
      thinking: [{
        id: 'thinking-placeholder', content: 'reasoning fixture',
        format: 'structured', tokenCount: 4,
      }],
      thinkingExtracted: true,
    }]);
    const observedCompaction = buildObservedCompactionEvents({
      contextWindow: 1_000, cumulativeTokens: 30, costEstimate: 0,
    });
    observedCompaction.output.id = 'compaction-placeholder';
    observedCompaction.output.timestamp = 95;
    const compaction = mapAdapterRuntimeEvent('output', [observedCompaction.output]);
    expect(toolUse && toolResult && complete && thinking && compaction).toBeTruthy();

    mgr.emit('provider:normalized-event', {
      ...makeEnvelope('output', 'inst-1', 1), eventId: 'event-thinking', event: thinking!.event,
    });
    mgr.emit('provider:normalized-event', {
      ...makeEnvelope('output', 'inst-1', 2), provider: 'codex',
      eventId: 'event-compaction', event: compaction!.event,
    });
    mgr.emit('provider:normalized-event', {
      ...makeEnvelope('output', 'inst-1', 3), eventId: 'event-tool-use', event: toolUse!.event,
    });
    mgr.emit('provider:normalized-event', {
      ...makeEnvelope('output', 'inst-1', 4), eventId: 'event-tool-result', event: toolResult!.event,
    });
    mgr.emit('provider:normalized-event', {
      ...makeEnvelope('output', 'inst-1', 5), eventId: 'event-complete', event: complete!.event,
    });

    await vi.waitFor(() => expect(mockContinuity.addConversationEntry).toHaveBeenCalledTimes(4));
    expect(mockContinuity.addConversationEntry).toHaveBeenNthCalledWith(1, 'inst-1',
      expect.objectContaining({
        id: 'assistant-thinking-placeholder', role: 'assistant',
        thinkingBlocks: [expect.objectContaining({
          id: 'thinking-placeholder', content: 'reasoning fixture', tokenCount: 4,
        })],
      }));
    expect(mockContinuity.addConversationEntry).toHaveBeenNthCalledWith(2, 'inst-1',
      expect.objectContaining({
        id: 'compaction-placeholder', role: 'system', isCompacted: true,
        compaction: expect.objectContaining({
          boundary: true, markerId: 'marker-1', method: 'self-managed',
        }),
      }));
    expect(mockContinuity.addConversationEntry).toHaveBeenNthCalledWith(3, 'inst-1', {
      id: 'tool-call:call-placeholder', role: 'assistant', content: '',
      timestamp: expect.any(Number),
      toolUse: {
        kind: 'call', toolName: 'Read', callId: 'call-placeholder',
        input: { path: '/fixture' },
      },
    });
    expect(mockContinuity.addConversationEntry).toHaveBeenNthCalledWith(4, 'inst-1', {
      id: 'tool-result:call-placeholder:event-tool-result', role: 'tool',
      content: 'denied fixture', timestamp: expect.any(Number),
      toolUse: {
        kind: 'result', toolName: 'Read', resultForCallId: 'call-placeholder',
        input: null, output: 'denied fixture', isError: true,
      },
    });
    await vi.waitFor(() => expect(mockContinuity.patchConversationEntry).toHaveBeenCalledWith(
      'inst-1',
      'tool-call:call-placeholder',
      {
        tokens: 28,
        tokenUsage: {
          input: 11, output: 7, cacheRead: 5, cacheWrite: 3, reasoning: 2, total: 28,
        },
      },
    ));
  });

  it('does not reuse the prior token owner for a consecutive completion without new output', async () => {
    const mgr = buildManager({
      'inst-1': {
        id: 'inst-1', provider: 'claude', displayName: 'Fixture', workingDirectory: '/repo',
      },
    });
    setupInstanceEventForwarding({
      instanceManager: mgr,
      windowManager: mockWindowManager,
      isStatelessExecProvider: () => false,
      getNodeLatencyForInstance: () => undefined,
    });
    const assistant = mapAdapterRuntimeEvent('output', [{
      id: 'assistant-token-owner', timestamp: 100, type: 'assistant', content: 'fixture answer',
    }]);
    const firstComplete = mapAdapterRuntimeEvent('complete', [{ usage: {
      inputTokens: 11, outputTokens: 7, totalTokens: 18,
    } }]);
    const ownerlessComplete = mapAdapterRuntimeEvent('complete', [{ usage: {
      inputTokens: 99, outputTokens: 88, totalTokens: 187,
    } }]);
    expect(assistant && firstComplete && ownerlessComplete).toBeTruthy();

    mgr.emit('provider:normalized-event', {
      ...makeEnvelope('output', 'inst-1', 1), eventId: 'owner-output', event: assistant!.event,
    });
    mgr.emit('provider:normalized-event', {
      ...makeEnvelope('output', 'inst-1', 2), eventId: 'owner-complete', event: firstComplete!.event,
    });
    mgr.emit('provider:normalized-event', {
      ...makeEnvelope('output', 'inst-1', 3), eventId: 'ownerless-complete', event: ownerlessComplete!.event,
    });

    await vi.waitFor(() => expect(mockContinuity.updateState).toHaveBeenCalledTimes(3));
    expect(mockContinuity.patchConversationEntry).toHaveBeenCalledTimes(1);
    expect(mockContinuity.patchConversationEntry).toHaveBeenCalledWith(
      'inst-1',
      'assistant-token-owner',
      expect.objectContaining({ tokens: 18 }),
    );
  });

  it('persists one entry per ACP tool call and result though both the raw event and the message arrive', async () => {
    // Live-observed in a woken grok session: the ACP adapter emits the raw
    // `tool_use`/`tool_result` events AND the visible output messages, and
    // continuity stored both, so the wake restored every tool card twice.
    const mgr = buildManager({
      'inst-1': { id: 'inst-1', provider: 'grok', displayName: 'Fixture', workingDirectory: '/repo' },
    });
    setupInstanceEventForwarding({
      instanceManager: mgr,
      windowManager: mockWindowManager,
      isStatelessExecProvider: () => false,
      getNodeLatencyForInstance: () => undefined,
    });
    const rawCall = mapAdapterRuntimeEvent('tool_use', [{
      id: 'acp-call-1', name: 'run_terminal_command', arguments: { kind: 'execute', rawInput: { command: 'ls' } },
    }]);
    const rawResult = mapAdapterRuntimeEvent('tool_result', [{
      id: 'acp-call-1', name: 'run_terminal_command', arguments: {}, result: 'a.ts',
    }]);
    const complete = mapAdapterRuntimeEvent('complete', [{ usage: { inputTokens: 3, outputTokens: 4, totalTokens: 7 } }]);
    expect(rawCall && rawResult && complete).toBeTruthy();

    mgr.emit('provider:normalized-event', { ...makeEnvelope('output', 'inst-1', 1), eventId: 'raw-call', event: rawCall!.event });
    mgr.emit('provider:normalized-event', {
      ...makeEnvelope('output', 'inst-1', 2),
      event: {
        kind: 'output', messageId: 'message-call', timestamp: 100, messageType: 'tool_use', content: 'run_terminal_command',
        metadata: { toolCallId: 'acp-call-1', name: 'execute', title: 'run_terminal_command', transport: 'acp' },
      },
    });
    mgr.emit('provider:normalized-event', {
      ...makeEnvelope('output', 'inst-1', 3),
      event: {
        kind: 'output', messageId: 'message-result', timestamp: 101, messageType: 'tool_result', content: 'a.ts',
        metadata: { toolCallId: 'acp-call-1', status: 'failed', is_error: true, transport: 'acp' },
      },
    });
    mgr.emit('provider:normalized-event', { ...makeEnvelope('output', 'inst-1', 4), eventId: 'raw-result', event: rawResult!.event });
    mgr.emit('provider:normalized-event', { ...makeEnvelope('output', 'inst-1', 5), eventId: 'done', event: complete!.event });

    await vi.waitFor(() => expect(mockContinuity.patchConversationEntry).toHaveBeenCalledTimes(2));
    expect(mockContinuity.addConversationEntry.mock.calls.map(([, entry]) => entry.id))
      .toEqual(['tool-call:acp-call-1', 'message-result']);
    expect(mockContinuity.patchConversationEntry).toHaveBeenNthCalledWith(1, 'inst-1', 'tool-call:acp-call-1',
      expect.objectContaining({ content: 'run_terminal_command' }),
      expect.objectContaining({ id: 'tool-call:acp-call-1' }));
    // The raw result adds nothing and must not overwrite the visible is_error.
    expect(mockContinuity.addConversationEntry.mock.calls[1][1].toolUse).toMatchObject({ isError: true });
    // Token usage lands on the surviving call entry.
    expect(mockContinuity.patchConversationEntry).toHaveBeenNthCalledWith(2, 'inst-1', 'tool-call:acp-call-1',
      expect.objectContaining({ tokens: 7 }));
  });

  it('hands continuity the whole merged tool entry to re-add if its first copy never arrived', async () => {
    // The continuity queue drops tasks when full; the later merge must not
    // silently patch an entry that was never stored.
    const mgr = buildManager({
      'inst-1': { id: 'inst-1', provider: 'grok', displayName: 'Fixture', workingDirectory: '/repo' },
    });
    setupInstanceEventForwarding({
      instanceManager: mgr,
      windowManager: mockWindowManager,
      isStatelessExecProvider: () => false,
      getNodeLatencyForInstance: () => undefined,
    });
    const rawCall = mapAdapterRuntimeEvent('tool_use', [{ id: 'acp-call-2', name: 'read_file', arguments: {} }]);

    mgr.emit('provider:normalized-event', { ...makeEnvelope('output', 'inst-1', 1), event: rawCall!.event });
    mgr.emit('provider:normalized-event', {
      ...makeEnvelope('output', 'inst-1', 2),
      event: {
        kind: 'output', messageId: 'message-call-2', timestamp: 100, messageType: 'tool_use', content: 'read_file',
        metadata: { toolCallId: 'acp-call-2', name: 'read' },
      },
    });

    await vi.waitFor(() => expect(mockContinuity.patchConversationEntry).toHaveBeenCalledTimes(1));
    expect(mockContinuity.patchConversationEntry).toHaveBeenCalledWith(
      'inst-1',
      'tool-call:acp-call-2',
      expect.objectContaining({ content: 'read_file' }),
      expect.objectContaining({ id: 'tool-call:acp-call-2', content: 'read_file' }),
    );
  });

  it('never merges tool entries across adapter generations', async () => {
    const mgr = buildManager({
      'inst-1': { id: 'inst-1', provider: 'grok', displayName: 'Fixture', workingDirectory: '/repo' },
    });
    setupInstanceEventForwarding({
      instanceManager: mgr,
      windowManager: mockWindowManager,
      isStatelessExecProvider: () => false,
      getNodeLatencyForInstance: () => undefined,
    });
    const rawCall = mapAdapterRuntimeEvent('tool_use', [{ id: 'call-0', name: 'read_file', arguments: {} }]);

    mgr.emit('provider:normalized-event', { ...makeEnvelope('output', 'inst-1', 1), adapterGeneration: 1, event: rawCall!.event });
    mgr.emit('provider:normalized-event', {
      ...makeEnvelope('output', 'inst-1', 2),
      adapterGeneration: 2,
      event: {
        kind: 'output', messageId: 'respawned-call', timestamp: 100, messageType: 'tool_use', content: 'list_dir',
        metadata: { toolCallId: 'call-0', name: 'list' },
      },
    });

    await vi.waitFor(() => expect(mockContinuity.addConversationEntry).toHaveBeenCalledTimes(2));
    expect(mockContinuity.patchConversationEntry).not.toHaveBeenCalled();
  });

  it('stores a respawned adapter\'s raw call under a new id rather than over the earlier call', async () => {
    // Continuity replaces entries by id, so two raw calls sharing `tool-call:<callId>`
    // would collapse into one slot and lose the first call.
    const mgr = buildManager({
      'inst-1': { id: 'inst-1', provider: 'grok', displayName: 'Fixture', workingDirectory: '/repo' },
    });
    setupInstanceEventForwarding({
      instanceManager: mgr,
      windowManager: mockWindowManager,
      isStatelessExecProvider: () => false,
      getNodeLatencyForInstance: () => undefined,
    });
    const rawCall = mapAdapterRuntimeEvent('tool_use', [{ id: 'call-0', name: 'read_file', arguments: {} }]);

    mgr.emit('provider:normalized-event', { ...makeEnvelope('output', 'inst-1', 1), adapterGeneration: 1, event: rawCall!.event });
    mgr.emit('provider:normalized-event', { ...makeEnvelope('output', 'inst-1', 2), adapterGeneration: 2, event: rawCall!.event });

    await vi.waitFor(() => expect(mockContinuity.addConversationEntry).toHaveBeenCalledTimes(2));
    const ids = mockContinuity.addConversationEntry.mock.calls.map(([, entry]) => entry.id);
    expect(new Set(ids).size).toBe(2);
  });

  it('correlates the actual Claude output tool-result shape with its tool call', async () => {
    const mgr = buildManager({
      'inst-1': {
        id: 'inst-1', provider: 'claude', displayName: 'Fixture', workingDirectory: '/repo',
      },
    });
    setupInstanceEventForwarding({
      instanceManager: mgr,
      windowManager: mockWindowManager,
      isStatelessExecProvider: () => false,
      getNodeLatencyForInstance: () => undefined,
    });

    mgr.emit('provider:normalized-event', {
      ...makeEnvelope('output', 'inst-1', 1),
      eventId: 'event-actual-tool-use',
      event: {
        kind: 'output', messageId: 'actual-tool-use', timestamp: 100,
        messageType: 'tool_use', content: 'Using tool: Read',
        metadata: { id: 'call-placeholder', name: 'Read', input: { path: '/fixture' } },
      },
    });
    mgr.emit('provider:normalized-event', {
      ...makeEnvelope('output', 'inst-1', 2),
      eventId: 'event-actual-tool-result',
      event: {
        kind: 'output', messageId: 'actual-tool-result', timestamp: 101,
        messageType: 'tool_result', content: 'denied fixture',
        metadata: { tool_use_id: 'call-placeholder', is_error: true },
      },
    });

    await vi.waitFor(() => expect(mockContinuity.addConversationEntry).toHaveBeenCalledTimes(2));
    expect(mockContinuity.addConversationEntry).toHaveBeenNthCalledWith(2, 'inst-1', {
      id: 'actual-tool-result', role: 'tool', content: 'denied fixture', timestamp: 101,
      toolUse: {
        kind: 'result', toolName: 'Read', resultForCallId: 'call-placeholder',
        input: null, output: 'denied fixture', isError: true,
      },
    });
  });

  it('forwards a schema-invalid envelope to the renderer instead of throwing (Fix B)', () => {
    const mgr = buildManager();
    setupInstanceEventForwarding({
      instanceManager: mgr,
      windowManager: mockWindowManager,
      isStatelessExecProvider: () => false,
      getNodeLatencyForInstance: () => undefined,
    });

    // pid -2 is below the remote sentinel and fails schema validation. Before
    // Fix B the strict .parse() threw synchronously back into the emitter; now
    // it is logged and the event still forwards.
    const invalid = {
      ...makeEnvelope('output'),
      event: { kind: 'spawned', pid: -2 },
    } as unknown as ProviderRuntimeEventEnvelope;

    expect(() => mgr.emit('provider:normalized-event', invalid)).not.toThrow();
    expect(mockSendToRenderer).toHaveBeenCalledWith(
      IPC_CHANNELS.PROVIDER_RUNTIME_EVENT,
      expect.objectContaining({ instanceId: 'inst-1' }),
    );
    expect(mockTraceSink.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ instanceId: 'inst-1' }),
    );
  });

  it('accepts the remote spawned pid sentinel (-1) on the hot path', () => {
    const mgr = buildManager();
    setupInstanceEventForwarding({
      instanceManager: mgr,
      windowManager: mockWindowManager,
      isStatelessExecProvider: () => false,
      getNodeLatencyForInstance: () => undefined,
    });

    const remoteSpawned = {
      ...makeEnvelope('output'),
      event: { kind: 'spawned', pid: -1 },
    } as unknown as ProviderRuntimeEventEnvelope;

    expect(() => mgr.emit('provider:normalized-event', remoteSpawned)).not.toThrow();
    expect(mockSendToRenderer).toHaveBeenCalledWith(
      IPC_CHANNELS.PROVIDER_RUNTIME_EVENT,
      expect.objectContaining({ instanceId: 'inst-1' }),
    );
  });

  it('forwards discarded reviews as a terminal renderer event', () => {
    const mgr = buildManager();
    setupInstanceEventForwarding({
      instanceManager: mgr,
      windowManager: mockWindowManager,
      isStatelessExecProvider: () => false,
      getNodeLatencyForInstance: () => undefined,
    });
    const discardedHandler = mockCrossModelReview.on.mock.calls
      .find(([eventName]) => eventName === 'review:discarded')?.[1] as
        | ((data: Record<string, string>) => void)
        | undefined;

    discardedHandler?.({
      instanceId: 'inst-1',
      reviewId: 'review-1',
      reason: 'superseded',
    });

    expect(mockSendToRenderer).toHaveBeenCalledWith(
      IPC_CHANNELS.CROSS_MODEL_REVIEW_DISCARDED,
      {
        instanceId: 'inst-1',
        reviewId: 'review-1',
        reason: 'superseded',
      },
    );
  });
});

/**
 * LT-018. `session-continuity.updateState` does a shallow `Object.assign`, so
 * whatever is enqueued here REPLACES the stored `contextUsage` wholesale.
 * Narrowing it to `{used, total}` therefore dropped `occupancyReported`,
 * `percentage` and `costEstimate` from the on-disk record on every ordinary
 * turn — accrued spend vanished on any hibernate/wake or restart, and the wake
 * restore lost the one flag it exists to recover.
 */
describe('instance:batch-update contextUsage persistence (LT-018)', () => {
  it('persists the whole ContextUsage, not a narrowed subset', async () => {
    const mgr = buildManager({ 'inst-1': { id: 'inst-1', sessionId: 's1' } });
    setupInstanceEventForwarding({
      instanceManager: mgr,
      windowManager: mockWindowManager,
      isStatelessExecProvider: () => false,
      getNodeLatencyForInstance: () => undefined,
    });

    mgr.emit('instance:batch-update', {
      updates: [{
        instanceId: 'inst-1',
        status: 'idle',
        contextUsage: {
          used: 124_000,
          total: 200_000,
          percentage: 62,
          costEstimate: 4.25,
          occupancyReported: true,
        },
      }],
    });
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(mockContinuity.updateState).toHaveBeenCalledWith(
      'inst-1',
      expect.objectContaining({
        contextUsage: expect.objectContaining({
          used: 124_000,
          total: 200_000,
          percentage: 62,
          costEstimate: 4.25,
          occupancyReported: true,
        }),
      }),
    );
  });
});

/**
 * LT-034 (gate round 3, finding 3). The context-window guard derives pressure
 * from `total - used`. For an aggregate-only provider `used` is cumulative turn
 * spend and — unlike `percentage` — is NOT clamped, so it grows past `total` and
 * drives `remaining` negative, firing a false "context window is low" warning
 * and a false hard-block classification over a nearly-empty context.
 */
describe('context:warning guard for aggregate-only providers (LT-034)', () => {
  const emitUsage = (contextUsage: Record<string, unknown>) => {
    const mgr = buildManager({ 'inst-1': { id: 'inst-1', sessionId: 's1' } });
    setupInstanceEventForwarding({
      instanceManager: mgr,
      windowManager: mockWindowManager,
      isStatelessExecProvider: () => false,
      getNodeLatencyForInstance: () => undefined,
    });
    mgr.emit('instance:batch-update', {
      updates: [{ instanceId: 'inst-1', status: 'idle', contextUsage }],
    });
  };

  const warnings = () =>
    mockSendToRenderer.mock.calls.filter(([channel]) => channel === 'context:warning');

  beforeEach(async () => {
    mockSendToRenderer.mockClear();
    // The threshold function is module-mocked to never warn. Force it to WANT
    // to warn, so these tests isolate the occupancy gate rather than
    // re-testing `evaluateContextWindowGuard`'s own bands.
    const guard = await import('../context/context-window-guard');
    vi.mocked(guard.evaluateContextWindowGuard).mockReturnValue({
      shouldWarn: true, allowed: false, remainingTokens: 5_000,
      source: 'default', message: 'low',
    } as ReturnType<typeof guard.evaluateContextWindowGuard>);
  });

  it('does not warn on cumulative spend that has overrun the window', async () => {
    emitUsage({
      used: 260_000, total: 200_000, percentage: 100,
      occupancyReported: true, occupancyIsAggregate: true,
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(warnings()).toHaveLength(0);
  });

  it('still warns on genuine low remaining context', async () => {
    emitUsage({
      used: 195_000, total: 200_000, percentage: 97.5, occupancyReported: true,
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(warnings().length).toBeGreaterThan(0);
  });

  it('does not warn off an unreported placeholder reading', async () => {
    emitUsage({ used: 195_000, total: 200_000, percentage: 97.5 });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(warnings()).toHaveLength(0);
  });
});

/**
 * W6 item 1. Every other test here stubs `isStatelessExecProvider` to false.
 * The real predicate used to skip every `codex` instance by provider name, so
 * mid-turn Codex app-server occupancy never reached the context engine (and
 * therefore never reached ContextSafetyPolicy). These tests wire in the real
 * predicate, built the same way `src/main/index.ts` builds it.
 */
describe('mid-turn context usage forwarding with the real stateless-exec predicate', () => {
  const usage = { used: 82_000, total: 100_000, percentage: 82, occupancyReported: true };

  const forward = (
    instance: Record<string, unknown>,
    adapter: unknown,
    contextUsage = usage,
  ) => {
    const onContextUpdate = vi.fn();
    setContextEngine({
      onContextUpdate,
      ingest: vi.fn(),
      assemble: vi.fn(),
      afterTurn: vi.fn(),
      compactInstance: vi.fn(),
      getStatus: vi.fn(),
      cleanupInstance: vi.fn(),
    } as unknown as Parameters<typeof setContextEngine>[0]);
    const mgr = Object.assign(buildManager({ 'inst-1': instance }), {
      getAdapter: (id: string) => (id === 'inst-1' ? adapter : undefined),
    });
    setupInstanceEventForwarding({
      instanceManager: mgr,
      windowManager: mockWindowManager,
      isStatelessExecProvider: createStatelessExecProviderPredicate(
        (id) => mgr.getAdapter(id) as CliAdapter | undefined,
      ),
      getNodeLatencyForInstance: () => undefined,
    });
    // Mid-turn: the instance is busy, so this is not the afterTurn path.
    mgr.emit('instance:batch-update', {
      updates: [{ instanceId: 'inst-1', status: 'busy', contextUsage }],
    });
    return onContextUpdate;
  };

  const codexAdapter = (occupancyReporting: string) => ({
    getContextCapabilities: () => ({ occupancyReporting }),
  });

  afterEach(() => {
    _resetContextEngineForTesting();
  });

  it('forwards mid-turn usage for a Codex instance running in app-server mode', () => {
    const onContextUpdate = forward({ id: 'inst-1', provider: 'codex' }, codexAdapter('current'));
    expect(onContextUpdate).toHaveBeenCalledWith('inst-1', usage);
  });

  it('keeps a post-compaction occupancy estimate display-only until fresh usage arrives', () => {
    const displayOnly = {
      ...usage,
      source: 'thread-compacted' as const,
      isEstimated: true,
    };
    const onContextUpdate = forward(
      { id: 'inst-1', provider: 'codex' },
      codexAdapter('current'),
      displayOnly,
    );

    expect(onContextUpdate).not.toHaveBeenCalled();
  });

  it('still skips mid-turn usage for a Codex instance in exec mode', () => {
    const onContextUpdate = forward({ id: 'inst-1', provider: 'codex' }, codexAdapter('aggregate-only'));
    expect(onContextUpdate).not.toHaveBeenCalled();
  });

  it('skips Codex when the adapter is missing or exposes no context capabilities', () => {
    expect(forward({ id: 'inst-1', provider: 'codex' }, undefined)).not.toHaveBeenCalled();
    expect(forward({ id: 'inst-1', provider: 'codex' }, {})).not.toHaveBeenCalled();
  });

  it('keeps Antigravity skipped and Claude forwarded regardless of adapter capabilities', () => {
    expect(forward({ id: 'inst-1', provider: 'antigravity' }, codexAdapter('current'))).not.toHaveBeenCalled();
    expect(forward({ id: 'inst-1', provider: 'claude' }, undefined)).toHaveBeenCalledOnce();
  });
});


describe('OpenCode continuity checkpoint forwarding', () => {
  beforeEach(() => vi.clearAllMocks());
  it('invalidates completeness when a queued content write fails', async () => {
    mockContinuity.addConversationEntry.mockRejectedValueOnce(new Error('placeholder failure'));
    const mgr = buildManager();
    setupInstanceEventForwarding({ instanceManager: mgr, windowManager: mockWindowManager, isStatelessExecProvider: () => false, getNodeLatencyForInstance: () => undefined });
    mgr.emit('provider:normalized-event', { ...makeEnvelope('output'), provider: 'opencode' });
    await vi.waitFor(() => expect(mockContinuity.markConversationIncomplete).toHaveBeenCalledWith('inst-1'));
  });
  it('captures the completion epoch immediately but waits for prior transcript entries before checkpointing', async () => {
    let release!: () => void;
    mockContinuity.addConversationEntry.mockImplementationOnce(() => new Promise<void>((resolve) => { release = resolve; }));
    const mgr = buildManager();
    setupInstanceEventForwarding({ instanceManager: mgr, windowManager: mockWindowManager, isStatelessExecProvider: () => false, getNodeLatencyForInstance: () => undefined });
    mgr.emit('provider:normalized-event', { ...makeEnvelope('output'), provider: 'opencode' });
    mgr.emit('provider:normalized-event', { ...makeEnvelope('output'), provider: 'opencode', event: { kind: 'complete' } } as ProviderRuntimeEventEnvelope);
    expect(mockContinuity.captureConversationCheckpoint).toHaveBeenCalledWith('inst-1');
    expect(mockContinuity.checkpointCompleteConversation).not.toHaveBeenCalled();
    release();
    await vi.waitFor(() => expect(mockContinuity.checkpointCompleteConversation).toHaveBeenCalledWith('inst-1', 7));
  });
});


it('registers the native replay snapshot bridge alongside the ordered continuity queue', async () => {
  const instance = { id: 'inst-1', createdAt: 1, adapterGeneration: 2, restartEpoch: 3, provider: 'opencode' };
  const mgr = buildManager({ 'inst-1': instance });
  setupInstanceEventForwarding({ instanceManager: mgr, windowManager: mockWindowManager, isStatelessExecProvider: () => false, getNodeLatencyForInstance: () => undefined });
  mgr.emit('history-replayed', { instanceId: 'inst-1', adapterGeneration: 2, restartEpoch: 3,
    messages: [{ id: 'restored-user', type: 'user', content: 'placeholder earlier request', timestamp: 1 }] });
  expect(mockSendToRenderer).toHaveBeenCalledWith(IPC_CHANNELS.INSTANCE_TRANSCRIPT_CHUNK, expect.objectContaining({ kind: 'history-replay', instanceId: 'inst-1' }));
  await vi.waitFor(() => expect(mockContinuity.updateState).toHaveBeenCalledWith('inst-1', expect.objectContaining({
    conversationHistory: [expect.objectContaining({ id: 'restored-user', role: 'user' })],
    conversationHistoryComplete: false, conversationHistoryOriginKnown: false,
  })));
});


it('captures the actual live instance when created observers receive an IPC serialization clone', async () => {
  const live = { id: 'live-seed', provider: 'opencode', status: 'initializing' };
  const manager = buildManager({ 'live-seed': live });
  setupInstanceEventForwarding({ instanceManager: manager, windowManager: mockWindowManager, isStatelessExecProvider: () => false, getNodeLatencyForInstance: () => undefined });
  manager.emit('instance:created', { ...live });
  expect(mockContinuity.startTracking).toHaveBeenCalledWith(live);
  expect(mockContinuity.startTracking.mock.calls.at(-1)?.[0]).toBe(live);
});
