import type { InstanceInputContextDeliveredEvent } from '../../shared/types/input-context-delivery.types';
import { EventEmitter } from 'events';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi, type Mock } from 'vitest';
import { OutputPublicationOrder } from './instance-communication-output-order';
import type { CliAdapter } from '../cli/adapters/adapter-factory';
import type { Instance, OutputMessage } from '../../shared/types/instance.types';
import type { SessionDiffTracker } from './session-diff-tracker';
import { PINNED_PROMPT_LIMIT } from './prompt-retention';

// Mutable so LT-046's regression tests can flip `sessionHandoffStateEnabled`
// without disturbing every other test's fixed defaults (outputBufferSize /
// enableDiskStorage are read verbatim elsewhere in this file).
const settingsManagerState = vi.hoisted(() => ({
  outputBufferSize: 100,
  enableDiskStorage: false,
  sessionHandoffStateEnabled: false,
}));

const communicationLoggerMocks = vi.hoisted(() => ({
  debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(),
}));
const lifecycleHookMocks = vi.hoisted(() => ({
  triggerLifecycleHooks: vi.fn().mockResolvedValue({ blocked: false }),
}));

vi.mock('../logging/logger', () => ({
  getLogger: () => communicationLoggerMocks,
}));

vi.mock('../core/config/settings-manager', () => ({
  getSettingsManager: () => ({
    getAll: () => settingsManagerState,
  }),
}));

const outputStorageMocks = vi.hoisted(() => ({
  storeMessages: vi.fn<(instanceId: string, messages: unknown[]) => Promise<void>>(
    () => Promise.resolve(),
  ),
  deleteInstance: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../memory/output-storage', () => ({
  getOutputStorageManager: () => outputStorageMocks,
}));

vi.mock('../hooks/hook-manager', () => ({
  getHookManager: () => ({
    triggerHooks: vi.fn().mockResolvedValue(undefined),
    triggerLifecycleHooks: lifecycleHookMocks.triggerLifecycleHooks,
  }),
}));

vi.mock('../plugins/hook-emitter', () => ({
  emitPluginHook: vi.fn(),
}));

vi.mock('../core/error-recovery', () => ({
  getErrorRecoveryManager: () => ({
    classifyError: vi.fn(() => ({ category: 'unknown', technicalDetails: '' })),
  }),
}));

const mockWriteThroughIdentity = vi.fn().mockResolvedValue(undefined);
vi.mock('../session/session-continuity', () => ({
  getSessionContinuityManagerIfInitialized: () => ({
    writeThroughIdentity: mockWriteThroughIdentity,
    markConversationIncomplete: vi.fn(),
  }),
}));

const admissionMocks = vi.hoisted(() => ({
  recordUserSend: vi.fn<() => { admissionId: string } | null>(() => ({ admissionId: 'adm-default' })),
  markDelivered: vi.fn(),
  markFailed: vi.fn(),
}));
vi.mock('../session/session-admission-service', () => ({
  getSessionAdmissionService: () => admissionMocks,
}));

// LT-004 tests below drive a real CodexCliAdapter through app-server mode.
// Keep all real exports; only stub the process-tree killer and the browser
// approval store lookup so nothing in that codepath touches a real process
// or real approval state (mirrors codex-cli-adapter.app-server.spec.ts).
const listBrowserApprovalRequestsMock = vi.hoisted(() => vi.fn(() => []));
vi.mock('../cli/adapters/codex/app-server-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../cli/adapters/codex/app-server-client')>();
  return { ...actual, terminateProcessTree: vi.fn() };
});
vi.mock('../browser-gateway/browser-approval-store', () => ({
  getBrowserApprovalStore: () => ({
    listRequests: listBrowserApprovalRequestsMock,
  }),
}));

import { InstanceCommunicationManager } from './instance-communication';
import type { CommunicationDependencies } from './instance-communication.types';
import { _resetSessionMutexForTesting, getSessionMutex } from '../session/session-mutex';
import { _resetToolOutcomeStoreForTesting, getToolOutcomes } from '../learning/tool-outcome-store';
import { IllegalTransitionError, InstanceStateMachine } from './instance-state-machine';
import { TokenBudgetTracker } from '../context/token-budget-tracker';
import { AcpCliAdapter } from '../cli/adapters/acp-cli-adapter';
import { CodexCliAdapter } from '../cli/adapters/codex-cli-adapter';
import { emitPluginHook } from '../plugins/hook-emitter';
import { getCostTracker } from '../core/system/cost-tracker';
import { getTokenCounter, TokenCounter } from '../rlm/token-counter';
import { getCacheAnalyticsService, CacheAnalyticsService } from '../context/cache-analytics-service';
import { getHandoffStateService, HandoffStateService } from '../session/handoff-state-service';
import type { CliResponse } from '../cli/adapters/base-cli-adapter';
import { ProviderAuthenticationError } from '../cli/adapters/provider-authentication-error';
import { getInstanceProviderLimitHandler } from './instance-provider-limit-handler';
import { reportUsageLimitHandling } from '../cli/usage-limit-dispatch';
import { USAGE_LIMIT_WINDOW_KEY, usageLimitWindow } from '../cli/usage-limit-window';
import { errorMessageText } from '../util/error-utils';

const emitPluginHookMock = vi.mocked(emitPluginHook);

class FakeAdapter extends EventEmitter {
  sendInput = vi.fn().mockResolvedValue(undefined);
  terminate = vi.fn().mockResolvedValue(undefined);
  currentTurnId: string | null = null;

  constructor(private readonly adapterName: string) {
    super();
  }

  getName(): string {
    return this.adapterName;
  }

  getSessionId(): string | null {
    return null;
  }

  getCurrentTurnId(): string | null {
    return this.currentTurnId;
  }

  override removeAllListeners(): this {
    return super.removeAllListeners();
  }
}

function createInstance(status: Instance['status'] = 'idle'): Instance {
  return {
    id: 'instance-1',
    displayName: 'Test Instance',
    createdAt: Date.now(),
    historyThreadId: 'thread-1',
    parentId: null,
    childrenIds: [],
    supervisorNodeId: '',
    workerNodeId: undefined,
    depth: 0,
    terminationPolicy: 'terminate-children',
    launchMode: 'orchestrated',
    executionLocation: { type: 'local' },
    contextInheritance: {} as Instance['contextInheritance'],
    agentId: 'build',
    agentMode: 'build',
    planMode: {
      enabled: false,
      state: 'off',
    },
    status,
    contextUsage: {
      used: 0,
      total: 200000,
      percentage: 0,
    },
    lastActivity: Date.now(),
    processId: 12345,
    sessionId: 'session-1',
    providerSessionId: 'session-1',
    workingDirectory: '/tmp/project',
    yoloMode: false,
    provider: 'claude',
    currentModel: undefined,
    outputBuffer: [],
    outputBufferMaxSize: 1000,
    communicationTokens: new Map(),
    subscribedTo: [],
    totalTokensUsed: 0,
    requestCount: 0,
    errorCount: 0,
    restartCount: 0,
    restartEpoch: 0,
  };
}

let msgCounter = 0;
function createMessage(
  type: OutputMessage['type'],
  content: string,
  options: { metadata?: Record<string, unknown> } = {}
): OutputMessage {
  return {
    id: `msg-${++msgCounter}`,
    timestamp: Date.now(),
    type,
    content,
    metadata: options.metadata,
  };
}

interface DiagnosticError extends Error {
  code?: string;
  cause?: unknown;
  metadata?: Record<string, unknown>;
}

function createDiagnosticError(
  message: string,
  nameAlias: string,
  codeAlias: string,
): DiagnosticError {
  const cause = Object.assign(new Error(`nested failure for ${codeAlias}`), {
    code: `CAUSE_${nameAlias}`,
    metadata: { sessionRef: codeAlias },
  });
  cause.name = `Cause_${nameAlias}`;
  const error = Object.assign(new Error(message), {
    code: `PROVIDER_${codeAlias}`,
    cause,
    metadata: { recoveryRef: nameAlias },
    requestId: `request-${codeAlias}`,
    quota: { exhausted: true, message: `quota for ${nameAlias}` },
  }) as DiagnosticError;
  error.name = `Provider_${nameAlias}`;
  return error;
}

describe('InstanceCommunicationManager', () => {
  let instance: Instance;
  let adapters: Map<string, CliAdapter>;
  let queueUpdate: Mock<NonNullable<CommunicationDependencies['queueUpdate']>>;
  let emitProviderRuntimeEvent: Mock<NonNullable<CommunicationDependencies['emitProviderRuntimeEvent']>>;
  let captureProviderRuntimeEvent: Mock<NonNullable<CommunicationDependencies['captureProviderRuntimeEvent']>>;
  let manager: InstanceCommunicationManager;

  async function flushOutputHandlers(): Promise<void> {
    // Async output handlers may need multiple event-loop ticks to complete,
    // especially under parallel test load where hooks and other async ops yield.
    for (let i = 0; i < 10; i++) {
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
  }

  beforeEach(() => {
    instance = createInstance();
    adapters = new Map();
    queueUpdate = vi.fn();
    emitProviderRuntimeEvent = vi.fn();
    captureProviderRuntimeEvent = vi.fn();

    manager = new InstanceCommunicationManager({
      getInstance: (id) => (id === instance.id ? instance : undefined),
      getAdapter: (id) => adapters.get(id),
      setAdapter: (id, adapter) => {
        adapters.set(id, adapter);
      },
      deleteAdapter: (id) => adapters.delete(id),
      queueUpdate,
      processOrchestrationOutput: vi.fn(),
      onInterruptedExit: vi.fn().mockResolvedValue(undefined),
      ingestToRLM: vi.fn(),
      ingestToUnifiedMemory: vi.fn(),
      emitProviderRuntimeEvent,
      captureProviderRuntimeEvent,
    });
  });

  it('ignores normal exit events from stateless exec adapters like codex', () => {
    const adapter = new FakeAdapter('codex-cli') as unknown as CliAdapter;
    adapters.set(instance.id, adapter);

    manager.setupAdapterEvents(instance.id, adapter);
    (adapter as unknown as EventEmitter).emit('exit', 0, null);

    expect(instance.status).toBe('idle');
    expect(instance.processId).toBe(12345);
    expect(queueUpdate).not.toHaveBeenCalled();
  });

  it('attaches the original adapter payload when emitting a canonical runtime event', async () => {
    const adapter = new FakeAdapter('claude-cli') as unknown as CliAdapter;
    adapters.set(instance.id, adapter);
    const message = createMessage('assistant', 'captured answer', {
      metadata: { nativeMessageId: 'native-1' },
    });

    const output = vi.fn();
    manager.on('output', output);
    manager.setupAdapterEvents(instance.id, adapter);
    (adapter as unknown as EventEmitter).emit('output', message);
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(output).toHaveBeenCalledWith(expect.objectContaining({
      instanceId: instance.id,
      message: expect.objectContaining({ type: 'assistant', content: 'captured answer' }),
      raw: {
        source: 'adapter-event:output',
        payload: expect.objectContaining({
          id: message.id,
          content: 'captured answer',
          metadata: { nativeMessageId: 'native-1' },
        }),
      },
    }));
  });

  it('publishes a synchronous tool/answer burst in adapter order while tool hooks are still pending', async () => {
    // Codex exec mode delivers tool_use, tool_result and the final answer in one
    // synchronous burst after the process exits. Slow tool hooks must not let
    // the answer overtake its tool records: turn-ending classification would
    // otherwise see an unanswered tool result and auto-continue a finished turn.
    const adapter = new FakeAdapter('codex-cli') as unknown as CliAdapter;
    adapters.set(instance.id, adapter);
    let releaseHooks!: () => void;
    const hooksReleased = new Promise<void>((resolve) => { releaseHooks = resolve; });
    lifecycleHookMocks.triggerLifecycleHooks.mockClear();
    lifecycleHookMocks.triggerLifecycleHooks.mockImplementation(async () => {
      await hooksReleased;
      return { blocked: false };
    });
    const published: string[] = [];
    manager.on('output', (event: { message: OutputMessage }) => published.push(event.message.type));

    try {
      manager.setupAdapterEvents(instance.id, adapter);
      const emitter = adapter as unknown as EventEmitter;
      emitter.emit('output', createMessage('tool_use', 'Using tool: read', {
        metadata: { id: 'call-1', name: 'read', arguments: { path: 'plan.md' } },
      }));
      emitter.emit('output', createMessage('tool_result', 'plan text', {
        metadata: { id: 'call-1', name: 'read', is_error: false },
      }));
      emitter.emit('output', createMessage('assistant', 'Yes. The plan covers both.'));
      await flushOutputHandlers();

      expect(published).toEqual(['tool_use', 'tool_result', 'assistant']);
      expect(instance.outputBuffer.map((message) => message.type)).toEqual(['tool_use', 'tool_result', 'assistant']);
      expect(lifecycleHookMocks.triggerLifecycleHooks).toHaveBeenCalledWith('PreToolUse', expect.objectContaining({ toolName: 'read' }));
      expect(lifecycleHookMocks.triggerLifecycleHooks).toHaveBeenCalledWith('PostToolUse', expect.objectContaining({ toolOutput: 'plan text' }));
    } finally {
      releaseHooks();
      await flushOutputHandlers();
      lifecycleHookMocks.triggerLifecycleHooks.mockReset();
      lifecycleHookMocks.triggerLifecycleHooks.mockResolvedValue({ blocked: false });
    }
  });

  it('LT-196: holds a tool_outcome in the side store, never in outputBuffer or the event stream', async () => {
    _resetToolOutcomeStoreForTesting();
    const adapter = new FakeAdapter('claude-cli') as unknown as CliAdapter;
    adapters.set(instance.id, adapter);
    const output = vi.fn();
    manager.on('output', output);
    const outcome = createMessage('tool_outcome', 'grep: unknown option', {
      metadata: { tool_use_id: 'tu-1', is_error: true },
    });

    manager.setupAdapterEvents(instance.id, adapter);
    (adapter as unknown as EventEmitter).emit('output', outcome);
    await flushOutputHandlers();

    expect(getToolOutcomes(instance.id)).toEqual([outcome]);
    expect(instance.outputBuffer.some((m) => m.type === 'tool_outcome')).toBe(false);
    expect(output).not.toHaveBeenCalled();
    expect(emitProviderRuntimeEvent).not.toHaveBeenCalled();
    expect(captureProviderRuntimeEvent).not.toHaveBeenCalled();
  });

  it('LT-196: does not record a child instance tool_outcome, since children are never archived', async () => {
    _resetToolOutcomeStoreForTesting();
    instance.parentId = 'parent-1';
    const adapter = new FakeAdapter('claude-cli') as unknown as CliAdapter;
    adapters.set(instance.id, adapter);

    manager.setupAdapterEvents(instance.id, adapter);
    (adapter as unknown as EventEmitter).emit('output', createMessage('tool_outcome', '', {
      metadata: { tool_use_id: 'tu-1', is_error: false },
    }));
    await flushOutputHandlers();

    expect(getToolOutcomes(instance.id)).toEqual([]);
    expect(instance.outputBuffer.some((m) => m.type === 'tool_outcome')).toBe(false);
  });

  it('captures a CLI user-message echo without republishing the duplicate transcript event', async () => {
    const adapter = new FakeAdapter('claude-cli') as unknown as CliAdapter;
    adapters.set(instance.id, adapter);
    const message = createMessage('user', 'private prompt echoed by the CLI');
    const output = vi.fn();
    manager.on('output', output);

    manager.setupAdapterEvents(instance.id, adapter);
    (adapter as unknown as EventEmitter).emit('output', message);
    await flushOutputHandlers();

    expect(captureProviderRuntimeEvent).toHaveBeenCalledWith(
      instance.id,
      expect.objectContaining({
        kind: 'output',
        content: 'private prompt echoed by the CLI',
        messageType: 'user',
      }),
      expect.objectContaining({ raw: expect.objectContaining({ source: 'adapter-event:output' }) }),
    );
    expect(emitProviderRuntimeEvent).not.toHaveBeenCalled();
    expect(output).not.toHaveBeenCalled();
  });

  it('preserves a JSON-safe raw context payload alongside the canonical event', () => {
    const adapter = new FakeAdapter('claude-cli') as unknown as CliAdapter;
    adapters.set(instance.id, adapter);

    manager.setupAdapterEvents(instance.id, adapter);
    (adapter as unknown as EventEmitter).emit('context', {
      used: 80,
      total: 100,
      percentage: 80,
    });

    expect(emitProviderRuntimeEvent).toHaveBeenCalledWith(
      instance.id,
      expect.objectContaining({ kind: 'context', used: 80 }),
      expect.objectContaining({
        raw: {
          source: 'adapter-event:context',
          payload: expect.objectContaining({
            used: 80,
          }),
        },
      }),
    );
  });

  /**
   * LT-018 regression. The 'context' handler clones the incoming usage to add
   * `occupancyReported`, so it is no longer the same object as `usage`. What
   * the renderer's context ring actually renders is what reaches `queueUpdate`
   * — so queuing the raw `usage` would make a *reporting* provider display
   * "Context window: no data" for most of an active turn, since 'context'
   * events are the highest-frequency per-instance update during a turn.
   */
  it('queues the flagged usage, not the raw event payload, so the ring shows real occupancy', () => {
    const adapter = new FakeAdapter('claude-cli') as unknown as CliAdapter;
    adapters.set(instance.id, adapter);

    manager.setupAdapterEvents(instance.id, adapter);
    (adapter as unknown as EventEmitter).emit('context', {
      used: 80,
      total: 100,
      percentage: 80,
    });

    expect(instance.contextUsage).toMatchObject({ used: 80, occupancyReported: true });
    expect(queueUpdate).toHaveBeenCalledWith(
      instance.id,
      instance.status,
      expect.objectContaining({ used: 80, total: 100, occupancyReported: true }),
    );
  });

  /**
   * LT-018 at the source. The Codex app-server adapter emits a `context` event
   * with `used: 0, isEstimated: true` to mean "no per-call occupancy yet and no
   * prior occupancy" (`!hasAccurateOccupancy && used === 0`). Stamping
   * `occupancyReported` on that would republish the exact confident zero this
   * fix removes — straight from the provider, past every renderer gate.
   */
  it('does not mark occupancy reported for a no-reading context event', () => {
    const adapter = new FakeAdapter('codex-cli') as unknown as CliAdapter;
    adapters.set(instance.id, adapter);

    manager.setupAdapterEvents(instance.id, adapter);
    (adapter as unknown as EventEmitter).emit('context', {
      used: 0,
      total: 200_000,
      percentage: 0,
      isEstimated: true,
    });

    expect(instance.contextUsage.occupancyReported).toBeUndefined();
  });

  it('still marks occupancy reported for an ESTIMATED reading with real tokens', () => {
    const adapter = new FakeAdapter('codex-cli') as unknown as CliAdapter;
    adapters.set(instance.id, adapter);

    manager.setupAdapterEvents(instance.id, adapter);
    (adapter as unknown as EventEmitter).emit('context', {
      used: 90_000,
      total: 200_000,
      percentage: 45,
      isEstimated: true,
    });

    // An estimate off real token spend is still a measurement; it keeps its "~".
    expect(instance.contextUsage.occupancyReported).toBe(true);
    expect(instance.contextUsage.isEstimated).toBe(true);
  });

  /**
   * A provider-observed compaction (`codex/compaction-presentation.ts`) emits
   * the SAME `{used: 0, isEstimated: true}` shape as Codex's "no reading yet",
   * but means the opposite: occupancy was genuinely measured and genuinely
   * reset. Shape alone cannot tell them apart, so history does — a reset must
   * not un-report. Without this, a session at 62% would drop to "no data" on
   * every surface the moment Codex compacted itself.
   */
  it('keeps occupancy reported when a compaction resets a session that had reported', () => {
    const adapter = new FakeAdapter('codex-cli') as unknown as CliAdapter;
    adapters.set(instance.id, adapter);
    manager.setupAdapterEvents(instance.id, adapter);

    (adapter as unknown as EventEmitter).emit('context', {
      used: 124_000, total: 200_000, percentage: 62,
    });
    expect(instance.contextUsage.occupancyReported).toBe(true);

    (adapter as unknown as EventEmitter).emit('context', {
      used: 0, total: 200_000, percentage: 0, isEstimated: true, source: 'thread-compacted',
    });

    expect(instance.contextUsage.used).toBe(0);
    expect(instance.contextUsage.occupancyReported).toBe(true);
  });

  it('forwards the occupancy flag on the provider runtime event too, not just the instance', () => {
    const adapter = new FakeAdapter('codex-cli') as unknown as CliAdapter;
    adapters.set(instance.id, adapter);
    manager.setupAdapterEvents(instance.id, adapter);

    (adapter as unknown as EventEmitter).emit('context', {
      used: 0, total: 200_000, percentage: 0, isEstimated: true,
    });

    expect(emitProviderRuntimeEvent).toHaveBeenCalledWith(
      instance.id,
      expect.objectContaining({ kind: 'context', occupancyReported: false }),
      expect.anything(),
    );
  });

  it('clears an expired provider-limit gate after a non-limit turn completes', () => {
    const adapter = new FakeAdapter('claude-cli') as unknown as CliAdapter;
    const clearProviderLimitAfterSuccessfulTurn = vi.fn();
    adapters.set(instance.id, adapter);
    manager = new InstanceCommunicationManager({
      getInstance: (id) => (id === instance.id ? instance : undefined),
      getAdapter: (id) => adapters.get(id),
      setAdapter: (id, nextAdapter) => adapters.set(id, nextAdapter),
      deleteAdapter: (id) => adapters.delete(id),
      queueUpdate,
      processOrchestrationOutput: vi.fn(),
      onInterruptedExit: vi.fn().mockResolvedValue(undefined),
      ingestToRLM: vi.fn(),
      ingestToUnifiedMemory: vi.fn(),
      clearProviderLimitAfterSuccessfulTurn,
    });

    instance.currentModel = 'claude-sonnet-4-5';
    manager.setupAdapterEvents(instance.id, adapter);
    (adapter as unknown as EventEmitter).emit('complete', {
      id: 'r1', content: 'completed normally', role: 'assistant', usage: { outputTokens: 1 },
    } satisfies CliResponse);

    expect(clearProviderLimitAfterSuccessfulTurn).toHaveBeenCalledWith({
      provider: 'claude', model: 'claude-sonnet-4-5', accountProfileId: null, now: expect.any(Number),
    });
  });

  // A scheduled job's run waits one tick after the event that ends a turn before it judges a usage limit
  // (settleTurnEndedOnLimit). That only works while the limit handling starts in the same task as the event.
  it('starts usage-limit handling in the same task as the completion it follows', async () => {
    const adapter = new FakeAdapter('claude-cli') as unknown as CliAdapter;
    adapters.set(instance.id, adapter);
    const onProviderLimitTurn = vi.fn().mockReturnValue('switching-account');
    const handledBeforeNextTick: number[] = [];
    manager = new InstanceCommunicationManager({
      getInstance: (id) => (id === instance.id ? instance : undefined),
      getAdapter: (id) => adapters.get(id),
      setAdapter: (id, nextAdapter) => adapters.set(id, nextAdapter),
      deleteAdapter: (id) => adapters.delete(id),
      queueUpdate,
      processOrchestrationOutput: vi.fn(),
      onInterruptedExit: vi.fn().mockResolvedValue(undefined),
      ingestToRLM: vi.fn(),
      ingestToUnifiedMemory: vi.fn(),
      onProviderLimitTurn,
      emitProviderRuntimeEvent: (_id, event) => {
        if (event.kind === 'complete') setImmediate(() => handledBeforeNextTick.push(onProviderLimitTurn.mock.calls.length));
      },
    });

    manager.setupAdapterEvents(instance.id, adapter);
    (adapter as unknown as EventEmitter).emit('complete', {
      id: 'r1', content: "You've hit your 5-hour limit · resets 11pm (Europe/Athens)", role: 'assistant',
    } satisfies CliResponse);
    await vi.waitFor(() => expect(handledBeforeNextTick).toHaveLength(1));

    expect(handledBeforeNextTick).toEqual([1]);
  });

  it('does not treat an errored turn as a success that clears the provider-limit gate (LT-105)', () => {
    const adapter = new FakeAdapter('claude-cli') as unknown as CliAdapter;
    const clearProviderLimitAfterSuccessfulTurn = vi.fn();
    adapters.set(instance.id, adapter);
    manager = new InstanceCommunicationManager({
      getInstance: (id) => (id === instance.id ? instance : undefined),
      getAdapter: (id) => adapters.get(id),
      setAdapter: (id, nextAdapter) => adapters.set(id, nextAdapter),
      deleteAdapter: (id) => adapters.delete(id),
      queueUpdate,
      processOrchestrationOutput: vi.fn(),
      onInterruptedExit: vi.fn().mockResolvedValue(undefined),
      ingestToRLM: vi.fn(),
      ingestToUnifiedMemory: vi.fn(),
      clearProviderLimitAfterSuccessfulTurn,
    });

    manager.setupAdapterEvents(instance.id, adapter);
    (adapter as unknown as EventEmitter).emit('complete', {
      id: 'r1', content: 'partial', role: 'assistant', metadata: { turnErrored: true },
    } satisfies CliResponse);

    expect(clearProviderLimitAfterSuccessfulTurn).not.toHaveBeenCalled();
  });

  it('records an errored resident completion before error cleanup drops the adapter (LT-674)', async () => {
    const adapter = new FakeAdapter('claude-cli');
    adapter.terminate.mockImplementation(async () => {
      await Promise.resolve();
      adapters.delete(instance.id);
    });
    adapters.set(instance.id, adapter as unknown as CliAdapter);
    getCostTracker().clearEntries();
    lifecycleHookMocks.triggerLifecycleHooks.mockClear();
    emitProviderRuntimeEvent.mockClear();
    manager = new InstanceCommunicationManager({
      getInstance: (id) => (id === instance.id ? instance : undefined),
      getAdapter: (id) => adapters.get(id),
      setAdapter: (id, nextAdapter) => adapters.set(id, nextAdapter),
      deleteAdapter: (id) => adapters.delete(id),
      queueUpdate,
      processOrchestrationOutput: vi.fn(),
      onInterruptedExit: vi.fn().mockResolvedValue(undefined),
      ingestToRLM: vi.fn(),
      ingestToUnifiedMemory: vi.fn(),
      emitProviderRuntimeEvent,
      drainContextEvidence: async () => {
        await Promise.resolve();
      },
    });

    manager.setupAdapterEvents(instance.id, adapter as unknown as CliAdapter);
    (adapter as unknown as EventEmitter).emit('error', new Error('legacy stream error'));
    (adapter as unknown as EventEmitter).emit('complete', {
      id: 'r1',
      content: 'partial essay',
      role: 'assistant',
      usage: { inputTokens: 10, outputTokens: 12, totalTokens: 22, cost: 0.01 },
      metadata: { turnErrored: true },
    } satisfies CliResponse);
    await flushOutputHandlers();

    const completeCaptures = emitProviderRuntimeEvent.mock.calls.filter(
      (call) => (call[2] as { raw?: { source?: string } } | undefined)?.raw?.source === 'adapter-event:complete',
    );
    expect(completeCaptures).toHaveLength(1);
    expect(getCostTracker().getEntries()).toHaveLength(1);
    expect(lifecycleHookMocks.triggerLifecycleHooks).toHaveBeenCalledWith(
      'Stop',
      expect.objectContaining({ stopReason: 'error' }),
    );
  });

  it('forwards tool and spawn adapter events through the raw-backed runtime stream', () => {
    const adapter = new FakeAdapter('claude-cli') as unknown as CliAdapter;
    adapters.set(instance.id, adapter);

    manager.setupAdapterEvents(instance.id, adapter);
    (adapter as unknown as EventEmitter).emit('spawned', 4321);
    (adapter as unknown as EventEmitter).emit('tool_use', {
      id: 'tool-1',
      name: 'Read',
      arguments: { path: 'README.md' },
    });
    (adapter as unknown as EventEmitter).emit('tool_result', {
      id: 'tool-1',
      name: 'Read',
      arguments: { path: 'README.md' },
      result: 'contents',
    });

    expect(emitProviderRuntimeEvent).toHaveBeenCalledWith(
      instance.id,
      { kind: 'spawned', pid: 4321 },
      expect.objectContaining({ raw: { source: 'adapter-event:spawned', payload: 4321 } }),
    );
    expect(emitProviderRuntimeEvent).toHaveBeenCalledWith(
      instance.id,
      { kind: 'tool_use', toolName: 'Read', toolUseId: 'tool-1', input: { path: 'README.md' } },
      expect.objectContaining({ raw: expect.objectContaining({ source: 'adapter-event:tool_use' }) }),
    );
    expect(emitProviderRuntimeEvent).toHaveBeenCalledWith(
      instance.id,
      { kind: 'tool_result', toolName: 'Read', toolUseId: 'tool-1', success: true, output: 'contents' },
      expect.objectContaining({ raw: expect.objectContaining({ source: 'adapter-event:tool_result' }) }),
    );
  });

  it('still marks persistent adapters as terminated on exit', () => {
    const adapter = new FakeAdapter('claude-cli') as unknown as CliAdapter;
    adapters.set(instance.id, adapter);

    manager.setupAdapterEvents(instance.id, adapter);
    (adapter as unknown as EventEmitter).emit('exit', 0, null);

    expect(instance.status).toBe('terminated');
    expect(instance.processId).toBeNull();
    expect(queueUpdate).toHaveBeenCalledWith(instance.id, 'terminated', undefined, undefined, undefined, undefined);
  });

  it('treats ACP-backed adapters as persistent sessions on exit', () => {
    const adapter = new AcpCliAdapter({
      adapterName: 'copilot-acp',
      command: process.execPath,
      workingDirectory: '/tmp',
    });
    adapters.set(instance.id, adapter as unknown as CliAdapter);

    manager.setupAdapterEvents(instance.id, adapter as unknown as CliAdapter);
    adapter.emit('exit', 0, null);

    expect(instance.status).toBe('terminated');
    expect(instance.processId).toBeNull();
    expect(queueUpdate).toHaveBeenCalledWith(instance.id, 'terminated', undefined, undefined, undefined, undefined);
  });

  it('§3.2: emits a typed invalid-session notice (not just raw error) when resume fails', async () => {
    instance.provider = 'claude';
    instance.providerSessionId = 'sess-xyz';
    const adapter = new FakeAdapter('claude-cli') as unknown as CliAdapter;
    adapters.set(instance.id, adapter);

    const outputs: OutputMessage[] = [];
    manager.on('output', (e: { instanceId: string; message: OutputMessage }) => outputs.push(e.message));

    manager.setupAdapterEvents(instance.id, adapter);
    (adapter as unknown as EventEmitter).emit('output', createMessage('error', 'session not found: sess-xyz'));
    await flushOutputHandlers();

    expect(instance.sessionResumeBlacklisted).toBe(true);
    const notice = outputs.find(
      (m) => (m.metadata?.['notice'] as { kind?: string } | undefined)?.kind === 'invalid-session',
    );
    expect(notice).toBeDefined();
    expect(notice!.type).toBe('system');
    expect((notice!.metadata!['notice'] as { sessionId?: string }).sessionId).toBe('sess-xyz');
  });

  it('omits a crash-recovery cursor from invalid-session notice metadata', async () => {
    const cursor = 'invalid-recovery-cursor-placeholder';
    instance.provider = 'claude';
    instance.sessionId = cursor;
    instance.providerSessionId = cursor;
    instance.metadata = { continuityRevival: true, reason: 'crash-recovery' };
    const adapter = new FakeAdapter('claude-cli') as unknown as CliAdapter;
    adapters.set(instance.id, adapter);
    const outputs: OutputMessage[] = [];
    manager.on('output', (event: { message: OutputMessage }) => outputs.push(event.message));

    manager.setupAdapterEvents(instance.id, adapter);
    (adapter as unknown as EventEmitter).emit(
      'output', createMessage('error', `session not found: ${cursor}`),
    );
    await flushOutputHandlers();

    const notice = outputs.find(
      (message) => (message.metadata?.['notice'] as { kind?: string } | undefined)?.kind
        === 'invalid-session',
    );
    expect(JSON.stringify(outputs)).not.toContain(cursor);
    expect(notice?.metadata?.['notice']).toMatchObject({ recoverySession: true });
  });

  it('redacts crash-recovery adapter errors from buffers, logs, runtime events, and StopFailure hooks', async () => {
    const replacementAlias = 'adapter-error-replacement-fixture-placeholder';
    const sourceAlias = 'adapter-error-source-fixture-placeholder';
    instance.provider = 'cursor';
    instance.sessionId = replacementAlias;
    instance.providerSessionId = replacementAlias;
    instance.historyThreadId = sourceAlias;
    instance.metadata = { continuityRevival: true, reason: 'crash-recovery' };
    const adapter = new FakeAdapter('cursor-acp') as unknown as CliAdapter;
    adapters.set(instance.id, adapter);
    const outputs: OutputMessage[] = [];
    manager.on('output', (event: { message: OutputMessage }) => outputs.push(event.message));
    for (const logger of Object.values(communicationLoggerMocks)) logger.mockClear();
    lifecycleHookMocks.triggerLifecycleHooks.mockClear();
    emitProviderRuntimeEvent.mockClear();

    manager.setupAdapterEvents(instance.id, adapter);
    (adapter as unknown as EventEmitter).emit(
      'error',
      createDiagnosticError(
        `ACP session/prompt request timed out after 100ms (id=${replacementAlias}).`,
        sourceAlias,
        replacementAlias,
      ),
    );
    await flushOutputHandlers();
    (adapter as unknown as EventEmitter).emit(
      'error',
      createDiagnosticError(
        `terminal adapter failure for ${replacementAlias}`,
        sourceAlias,
        replacementAlias,
      ),
    );
    await flushOutputHandlers();

    const observable = JSON.stringify({
      outputBuffer: instance.outputBuffer,
      outputs,
      logs: Object.fromEntries(Object.entries(communicationLoggerMocks).map(
        ([level, logger]) => [level, logger.mock.calls],
      )),
      runtimeEvents: emitProviderRuntimeEvent.mock.calls,
      hooks: lifecycleHookMocks.triggerLifecycleHooks.mock.calls,
    });
    expect(observable).not.toContain(replacementAlias);
    expect(observable).not.toContain(sourceAlias);
    expect(observable).toContain('[recovery identity omitted]');
    expect(lifecycleHookMocks.triggerLifecycleHooks).toHaveBeenCalledWith(
      'StopFailure',
      expect.objectContaining({
        errorMessage: 'terminal adapter failure for [recovery identity omitted]',
      }),
    );
  });

  it('keeps the classifier identity of an inaccessible-path error on the error output message', async () => {
    const adapter = new FakeAdapter('claude-cli') as unknown as CliAdapter;
    adapters.set(instance.id, adapter);
    manager.setupAdapterEvents(instance.id, adapter);

    (adapter as unknown as EventEmitter).emit('error', Object.assign(new Error('spawn claude ENOENT'), { code: 'ENOENT' }));
    await flushOutputHandlers();

    const errorOutput = instance.outputBuffer.filter((message) => message.type === 'error').pop();
    expect(errorOutput?.metadata).toMatchObject({ errorCode: 'ENOENT' });
    // The person reads plain words; the provider's own text is behind Details.
    expect(errorOutput?.content).toBe('Claude couldn\'t finish this request. What to do: Check Details, then try again. Your message and the work above are kept.');
    expect(errorOutput?.metadata?.['errorPresentation']).toMatchObject({ category: 'unknown', rawDetail: 'spawn claude ENOENT' });
  });

  it('shows a failed turn in plain words, with the real reason under Details and still readable for programs', async () => {
    const adapter = new FakeAdapter('claude-cli') as unknown as CliAdapter;
    adapters.set(instance.id, adapter);
    manager.setupAdapterEvents(instance.id, adapter);

    (adapter as unknown as EventEmitter).emit('error', Object.assign(new Error('read ECONNRESET at 10.0.0.7:443'), { code: 'ECONNRESET' }));
    await flushOutputHandlers();

    const shown = instance.outputBuffer.filter((message) => message.type === 'error');
    expect(shown).toHaveLength(1);
    expect(shown[0].content).toBe('The connection to Claude was interrupted. What to do: Check your connection, then try again.');
    expect(shown[0].content).not.toMatch(/ECONNRESET|10\.0\.0\.7/);
    expect(shown[0].metadata?.['errorPresentation']).toMatchObject({ category: 'network', action: 'retry', rawDetail: 'read ECONNRESET at 10.0.0.7:443' });
    expect(errorMessageText(shown[0])).toBe('read ECONNRESET at 10.0.0.7:443');
    // The stop hook and the log still get the real reason, not the sentence.
    expect(lifecycleHookMocks.triggerLifecycleHooks).toHaveBeenCalledWith(
      'StopFailure',
      expect.objectContaining({ errorMessage: 'read ECONNRESET at 10.0.0.7:443' }),
    );
  });

  it('does not let a changed reason hide behind identical plain words: different failures are all shown, however often they come in a row', async () => {
    // A stateless exec adapter stays alive after a failed turn, so failures can follow one another.
    const adapter = new FakeAdapter('copilot-cli') as unknown as CliAdapter;
    adapters.set(instance.id, adapter);
    manager.setupAdapterEvents(instance.id, adapter);

    for (const reason of ['first reason', 'second reason', 'third reason', 'fourth reason', 'fifth reason']) {
      instance.status = 'idle';
      instance.outputBuffer.forEach((message) => { message.timestamp -= 10_000; });
      (adapter as unknown as EventEmitter).emit('error', new Error(reason));
      await flushOutputHandlers();
    }

    expect(instance.outputBuffer.filter((message) => message.type === 'error').map(errorMessageText))
      .toEqual(['first reason', 'second reason', 'third reason', 'fourth reason', 'fifth reason']);
  });

  it('does not show one failure twice just because its reason holds a secret that is hidden on screen', async () => {
    const adapter = new FakeAdapter('copilot-cli') as unknown as CliAdapter;
    adapters.set(instance.id, adapter);
    manager.setupAdapterEvents(instance.id, adapter);

    for (let attempt = 0; attempt < 2; attempt++) {
      (adapter as unknown as EventEmitter).emit('error', new Error('request failed: token=PLACEHOLDER-NOT-A-REAL-SECRET'));
      await flushOutputHandlers();
    }

    const shown = instance.outputBuffer.filter((message) => message.type === 'error');
    expect(shown).toHaveLength(1);
    expect(errorMessageText(shown[0])).not.toContain('PLACEHOLDER-NOT-A-REAL-SECRET');
  });

  it('still stops repeating one failure that comes in again and again', async () => {
    const adapter = new FakeAdapter('copilot-cli') as unknown as CliAdapter;
    adapters.set(instance.id, adapter);
    manager.setupAdapterEvents(instance.id, adapter);

    for (let attempt = 0; attempt < 6; attempt++) {
      instance.status = 'idle';
      instance.outputBuffer.forEach((message) => { message.timestamp -= 10_000; });
      (adapter as unknown as EventEmitter).emit('error', new Error('same reason every time'));
      await flushOutputHandlers();
    }

    expect(instance.outputBuffer.filter((message) => message.type === 'error')).toHaveLength(3);
  });

  it('says the limit in plain words, once, when nothing held the session and the adapter had already said it', async () => {
    const adapter = new FakeAdapter('claude-cli') as unknown as CliAdapter;
    Object.assign(adapter, { getLastRateLimitInfo: () => ({ status: 'rejected', rateLimitType: 'seven_day', resetsAt: Math.floor((Date.now() + 3_600_000) / 1000) }) });
    adapters.set(instance.id, adapter);
    manager.setupAdapterEvents(instance.id, adapter);
    const reset = Date.now() + 3_600_000;
    instance.outputBuffer.push({
      id: 'earlier-note', timestamp: Date.now() - 5_000, type: 'system', content: 'Your Claude account has used its weekly allowance.',
      metadata: { [USAGE_LIMIT_WINDOW_KEY]: usageLimitWindow({ provider: 'claude', resetAt: reset, now: Date.now() - 5_000 }) },
    });

    (adapter as unknown as EventEmitter).emit('error', new Error('Claude stream closed before the turn finished'));
    await flushOutputHandlers();

    expect(instance.outputBuffer.filter((message) => message.type === 'error')).toHaveLength(0);
    expect(instance.status).toBe('error');
  });

  it('says the limit in plain words, with the account, when nothing held the session and nothing had said it yet', async () => {
    const adapter = new FakeAdapter('claude-cli') as unknown as CliAdapter;
    Object.assign(adapter, { getLastRateLimitInfo: () => ({ status: 'rejected', rateLimitType: 'seven_day', resetsAt: Math.floor((Date.now() + 3_600_000) / 1000) }) });
    adapters.set(instance.id, adapter);
    manager.setupAdapterEvents(instance.id, adapter);

    (adapter as unknown as EventEmitter).emit('error', new Error('Claude stream closed before the turn finished'));
    await flushOutputHandlers();

    const [shown] = instance.outputBuffer.filter((message) => message.type === 'error');
    expect(shown.content).toMatch(/^Your Claude account has used its current allowance\. It resets at \d\d:\d\d\. What to do: Wait for the allowance to reset, or switch account\.$/);
    expect(shown.metadata?.['errorPresentation']).toMatchObject({ category: 'quota', rawDetail: 'Claude stream closed before the turn finished' });
    expect(shown.metadata?.[USAGE_LIMIT_WINDOW_KEY]).toMatchObject({ provider: 'claude', account: 'default' });
  });

  it('keeps ordinary adapter Error identity and payload for consumers while projecting diagnostic logs', async () => {
    const rawAlias = 'ordinary-adapter-error-alias-placeholder';
    const adapter = new FakeAdapter('claude-cli') as unknown as CliAdapter;
    const error = createDiagnosticError(
      `ordinary failure for ${rawAlias}`,
      rawAlias,
      rawAlias,
    );
    adapters.set(instance.id, adapter);
    for (const logger of Object.values(communicationLoggerMocks)) logger.mockClear();
    const received = vi.fn();
    (adapter as unknown as EventEmitter).on('error', received);

    manager.setupAdapterEvents(instance.id, adapter);
    (adapter as unknown as EventEmitter).emit('error', error);
    await flushOutputHandlers();

    const loggedError = communicationLoggerMocks.error.mock.calls
      .flat()
      .find((value): value is DiagnosticError => value instanceof Error);
    expect(loggedError).toBeUndefined();
    expect(received).toHaveBeenCalledExactlyOnceWith(error);
    expect(error.name).toBe(`Provider_${rawAlias}`);
    expect(error.code).toBe(`PROVIDER_${rawAlias}`);
    expect(error.cause).toBeDefined();
    expect(error.metadata).toEqual({ recoveryRef: rawAlias });
    expect(instance.outputBuffer.some((message) => message.type === 'error' && errorMessageText(message) === error.message)).toBe(true);
    expect(JSON.stringify(emitProviderRuntimeEvent.mock.calls)).toContain(rawAlias);
    expect(JSON.stringify(communicationLoggerMocks.error.mock.calls)).not.toContain(rawAlias);
    expect(communicationLoggerMocks.error).toHaveBeenCalledWith('Instance error', undefined,
      expect.objectContaining({ errorKind: 'Error', textChars: error.message.length, textHash: expect.stringMatching(/^[a-f0-9]{16}$/) }));
  });

  it.each(['interrupted', 'automatic'] as const)(
    'redacts crash-recovery identity when %s exit recovery rejects',
    async (recoveryPath) => {
      const replacementAlias = 'exit-recovery-replacement-fixture-placeholder';
      const sourceAlias = 'exit-recovery-source-fixture-placeholder';
      instance.status = 'idle';
      instance.sessionId = replacementAlias;
      instance.providerSessionId = replacementAlias;
      instance.historyThreadId = sourceAlias;
      instance.metadata = { continuityRevival: true, reason: 'crash-recovery' };
      instance.outputBuffer = [createMessage('user', 'recover this turn')];
      const onInterruptedExit = vi.fn().mockRejectedValue(
        createDiagnosticError(
          `interrupt recovery failed for ${replacementAlias}`,
          sourceAlias,
          replacementAlias,
        ),
      );
      const onUnexpectedExit = vi.fn().mockRejectedValue(
        createDiagnosticError(
          `automatic recovery failed for ${replacementAlias}`,
          sourceAlias,
          replacementAlias,
        ),
      );
      manager = new InstanceCommunicationManager({
        getInstance: (id) => (id === instance.id ? instance : undefined),
        getAdapter: (id) => adapters.get(id),
        setAdapter: (id, replacement) => adapters.set(id, replacement),
        deleteAdapter: (id) => adapters.delete(id),
        queueUpdate,
        processOrchestrationOutput: vi.fn(),
        onInterruptedExit,
        onUnexpectedExit,
        ingestToRLM: vi.fn(),
        ingestToUnifiedMemory: vi.fn(),
      });
      const adapter = new FakeAdapter('claude-cli') as unknown as CliAdapter;
      adapters.set(instance.id, adapter);
      if (recoveryPath === 'interrupted') manager.markInterrupted(instance.id);
      for (const log of Object.values(communicationLoggerMocks)) log.mockClear();

      manager.setupAdapterEvents(instance.id, adapter);
      (adapter as unknown as EventEmitter).emit('exit', null, 'SIGKILL');
      await flushOutputHandlers();

      const observable = JSON.stringify({
        logs: Object.fromEntries(Object.entries(communicationLoggerMocks).map(
          ([level, log]) => [level, log.mock.calls],
        )),
        updates: queueUpdate.mock.calls,
      });
      expect(observable).not.toContain(replacementAlias);
      expect(observable).not.toContain(sourceAlias);
      expect(observable).toContain('[recovery identity omitted]');
      const loggedErrors = communicationLoggerMocks.error.mock.calls
        .flat()
        .filter((value): value is DiagnosticError => value instanceof Error);
      expect(loggedErrors).toEqual([]);
      expect(communicationLoggerMocks.error).toHaveBeenCalledWith(expect.any(String), undefined,
        expect.objectContaining({ errorKind: 'Error', textHash: expect.stringMatching(/^[a-f0-9]{16}$/) }));
    },
  );

  it('§3.2: does not emit a second invalid-session notice once already blacklisted', async () => {
    instance.provider = 'claude';
    instance.sessionResumeBlacklisted = true;
    const adapter = new FakeAdapter('claude-cli') as unknown as CliAdapter;
    adapters.set(instance.id, adapter);

    const outputs: OutputMessage[] = [];
    manager.on('output', (e: { message: OutputMessage }) => outputs.push(e.message));

    manager.setupAdapterEvents(instance.id, adapter);
    (adapter as unknown as EventEmitter).emit('output', createMessage('error', 'session not found'));
    await flushOutputHandlers();

    const notices = outputs.filter(
      (m) => (m.metadata?.['notice'] as { kind?: string } | undefined)?.kind === 'invalid-session',
    );
    expect(notices).toHaveLength(0);
  });

  it('reconciles a Cursor instance whose model is the auto sentinel to the agent-reported model', () => {
    instance.provider = 'cursor';
    instance.currentModel = 'auto';
    const adapter = new FakeAdapter('cursor-acp') as unknown as CliAdapter;
    adapters.set(instance.id, adapter);

    manager.setupAdapterEvents(instance.id, adapter);
    (adapter as unknown as EventEmitter).emit('model', 'composer-2.5');

    expect(instance.currentModel).toBe('composer-2.5');
    expect(queueUpdate).toHaveBeenCalledWith(
      instance.id, 'idle', instance.contextUsage,
      undefined, undefined, undefined, undefined, undefined, undefined, 'composer-2.5',
    );
  });

  it('does NOT overwrite an explicit Cursor model pick on a model event', () => {
    instance.provider = 'cursor';
    instance.currentModel = 'claude-opus-4-8-thinking-high';
    const adapter = new FakeAdapter('cursor-acp') as unknown as CliAdapter;
    adapters.set(instance.id, adapter);

    manager.setupAdapterEvents(instance.id, adapter);
    (adapter as unknown as EventEmitter).emit('model', 'claude-opus-4-8');

    expect(instance.currentModel).toBe('claude-opus-4-8-thinking-high');
    expect(queueUpdate).not.toHaveBeenCalled();
  });

  it('ignores model events for non-Cursor providers', () => {
    instance.provider = 'copilot';
    instance.currentModel = 'auto';
    const adapter = new FakeAdapter('copilot-acp') as unknown as CliAdapter;
    adapters.set(instance.id, adapter);

    manager.setupAdapterEvents(instance.id, adapter);
    (adapter as unknown as EventEmitter).emit('model', 'gpt-5.5');

    expect(instance.currentModel).toBe('auto');
    expect(queueUpdate).not.toHaveBeenCalled();
  });

  it('updates a Claude instance model when Claude reports a safety-route switch', async () => {
    instance.provider = 'claude';
    instance.currentModel = 'claude-fable-5-1';
    const adapter = new FakeAdapter('claude-cli') as unknown as CliAdapter;
    adapters.set(instance.id, adapter);

    manager.setupAdapterEvents(instance.id, adapter);
    (adapter as unknown as EventEmitter).emit(
      'output',
      createMessage(
        'system',
        'Fable 5.1\'s safeguards flagged this message. Switched to Opus 4.8. Send feedback with /feedback.',
      ),
    );
    await flushOutputHandlers();

    expect(instance.currentModel).toBe('claude-opus-4-8');
    expect(queueUpdate).toHaveBeenCalledWith(
      instance.id, 'idle', instance.contextUsage,
      undefined, undefined, undefined, undefined, undefined, undefined, 'claude-opus-4-8',
    );
  });

  it('preserves provider context diagnostics when forwarding adapter context events', () => {
    const adapter = new FakeAdapter('claude-cli') as unknown as CliAdapter;
    adapters.set(instance.id, adapter);

    manager.setupAdapterEvents(instance.id, adapter);
    (adapter as unknown as EventEmitter).emit('context', {
      used: 80,
      total: 100,
      percentage: 80,
      inputTokens: 60,
      outputTokens: 20,
      source: 'provider-usage',
      promptWeight: 0.75,
    });

    expect(emitProviderRuntimeEvent).toHaveBeenCalledWith(instance.id, {
      kind: 'context',
      used: 80,
      total: 100,
      percentage: 80,
      inputTokens: 60,
      outputTokens: 20,
      source: 'provider-usage',
      promptWeight: 0.75,
      // LT-018: the diagnostics panel renders this event rather than the
      // instance's contextUsage, so it carries the same flag. A real
      // provider-usage reading is reported.
      occupancyReported: true,
    }, expect.objectContaining({
      raw: {
        source: 'adapter-event:context',
        payload: expect.objectContaining({ used: 80, total: 100, percentage: 80 }),
      },
    }));
  });

  describe('cost recording on turn completion', () => {
    beforeEach(() => {
      getCostTracker().clearEntries();
    });

    function emitComplete(adapterName: string, usage: CliResponse['usage']): void {
      const adapter = new FakeAdapter(adapterName) as unknown as CliAdapter;
      adapters.set(instance.id, adapter);
      manager.setupAdapterEvents(instance.id, adapter);
      const response: CliResponse = { id: 'r1', content: 'done', role: 'assistant', usage };
      (adapter as unknown as EventEmitter).emit('complete', response);
    }

    it('records a cost entry from completed-turn usage, trusting a provider-supplied cost', () => {
      instance.currentModel = 'claude-sonnet-4-6';
      emitComplete('claude-cli', {
        inputTokens: 1000,
        outputTokens: 500,
        cacheReadTokens: 200,
        cacheWriteTokens: 100,
        totalTokens: 1500,
        cost: 0.0421,
      });

      const entries = getCostTracker().getEntries();
      expect(entries).toHaveLength(1);
      const entry = entries[0];
      expect(entry.instanceId).toBe(instance.id);
      expect(entry.sessionId).toBe('session-1');
      expect(entry.model).toBe('claude-sonnet-4-6');
      expect(entry.inputTokens).toBe(1000);
      expect(entry.outputTokens).toBe(500);
      expect(entry.cacheReadTokens).toBe(200);
      expect(entry.cacheWriteTokens).toBe(100);
      // Provider-supplied total_cost_usd is trusted verbatim.
      expect(entry.cost).toBeCloseTo(0.0421, 6);
    });

    it('records reasoning tokens from completed-turn usage as a separate cost dimension', () => {
      instance.currentModel = 'claude-sonnet-4-6';
      emitComplete('claude-cli', {
        inputTokens: 100,
        outputTokens: 50,
        reasoningTokens: 25,
      });

      const entries = getCostTracker().getEntries();
      expect(entries).toHaveLength(1);
      expect(entries[0].reasoningTokens).toBe(25);
      expect(getCostTracker().getSummary().totalReasoningTokens).toBe(25);
    });

    it('feeds clean output-token pairs into calibration only when calibration is enabled', () => {
      TokenCounter._resetForTesting();
      instance.currentModel = 'claude-sonnet-4-6';
      const counter = getTokenCounter();
      counter.setCalibrateTokenCounts(true);
      const text = 'calibration sample text';
      const raw = counter.countTokensRaw(text, instance.currentModel);

      const adapter = new FakeAdapter('claude-cli') as unknown as CliAdapter;
      adapters.set(instance.id, adapter);
      manager.setupAdapterEvents(instance.id, adapter);
      const response: CliResponse = {
        id: 'r-cal',
        content: text,
        role: 'assistant',
        usage: { outputTokens: raw * 2 },
      };
      (adapter as unknown as EventEmitter).emit('complete', response);

      expect(counter.getCorrectionFactor(instance.currentModel)).toBeGreaterThan(1);
      counter.setCalibrateTokenCounts(false);
    });

    it('computes cost from tokens when the provider does not supply one', () => {
      instance.currentModel = 'claude-sonnet-4-6-20260401';
      emitComplete('claude-cli', {
        inputTokens: 1_000_000,
        outputTokens: 0,
      });

      const entries = getCostTracker().getEntries();
      expect(entries).toHaveLength(1);
      // No provider cost → derived from the per-model rate table (non-zero).
      expect(entries[0].cost).toBeGreaterThan(0);
    });

    it('falls back to the provider name as the model label when no model is set', () => {
      instance.currentModel = undefined;
      emitComplete('claude-cli', { inputTokens: 10, outputTokens: 5, cost: 0.001 });

      const entries = getCostTracker().getEntries();
      expect(entries).toHaveLength(1);
      expect(entries[0].model).toBe('claude');
    });

    it('books one zero-cost record when the turn carried no token usage (A#158)', () => {
      emitComplete('claude-cli', { duration: 1234 });
      const entries = getCostTracker().getEntries();
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({ cost: 0, inputTokens: 0, outputTokens: 0, origin: 'user' });
    });

    it('books one zero-cost record when usage is absent entirely (A#158)', () => {
      emitComplete('claude-cli', undefined);
      const entries = getCostTracker().getEntries();
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({ cost: 0, inputTokens: 0, outputTokens: 0, origin: 'user' });
    });

    it('fires the cost-recorded event so downstream consumers (circuit breaker) see spend', () => {
      instance.currentModel = 'claude-sonnet-4-6';
      const recorded = vi.fn();
      getCostTracker().on('cost-recorded', recorded);
      emitComplete('claude-cli', { inputTokens: 100, outputTokens: 50, cost: 0.002 });
      getCostTracker().off('cost-recorded', recorded);
      expect(recorded).toHaveBeenCalledTimes(1);
      expect(recorded.mock.calls[0][0]).toMatchObject({ instanceId: instance.id, cost: 0.002 });
    });

    // LT-100: ACP-transport providers (Cursor/Grok/Copilot) whose server sends
    // no `usage` at all now fall back to a heuristic estimate rather than
    // recording zero cost. The estimate must stay visibly tagged all the way
    // through to the cost entry, never blended in as if it were measured.
    describe('LT-100 — estimated ACP usage stays visibly tagged', () => {
      it('carries isEstimated through to the cost entry', () => {
        instance.currentModel = 'cursor-composer';
        emitComplete('cursor-acp', { inputTokens: 40, outputTokens: 60, totalTokens: 100, isEstimated: true });

        const entries = getCostTracker().getEntries();
        expect(entries).toHaveLength(1);
        expect(entries[0].isEstimated).toBe(true);
      });

      it('does not tag a measured entry as estimated', () => {
        instance.currentModel = 'claude-sonnet-4-6';
        emitComplete('claude-cli', { inputTokens: 40, outputTokens: 60, cost: 0.002 });

        const entries = getCostTracker().getEntries();
        expect(entries).toHaveLength(1);
        expect(entries[0].isEstimated).toBeFalsy();
      });

      it('does not feed an estimated turn into token-counter calibration (would compare the heuristic against itself)', () => {
        TokenCounter._resetForTesting();
        instance.currentModel = 'cursor-composer';
        const counter = getTokenCounter();
        counter.setCalibrateTokenCounts(true);
        const text = 'calibration sample text that must not be used';

        const adapter = new FakeAdapter('cursor-acp') as unknown as CliAdapter;
        adapters.set(instance.id, adapter);
        manager.setupAdapterEvents(instance.id, adapter);
        const response: CliResponse = {
          id: 'r-est',
          content: text,
          role: 'assistant',
          usage: { outputTokens: 999, isEstimated: true },
        };
        (adapter as unknown as EventEmitter).emit('complete', response);

        // No genuine sample was recorded, so the correction factor stays at
        // its untouched default (1) rather than being skewed by a
        // self-referential "estimate vs. itself" comparison.
        expect(counter.getCorrectionFactor(instance.currentModel)).toBe(1);
        counter.setCalibrateTokenCounts(false);
      });

      it('does not feed an estimated turn into prompt-cache analytics (no real cache signal exists for it)', () => {
        CacheAnalyticsService._resetForTesting();
        instance.currentModel = 'cursor-composer';
        const recordTurnSpy = vi.spyOn(getCacheAnalyticsService(), 'recordTurn');

        emitComplete('cursor-acp', { inputTokens: 40, outputTokens: 60, isEstimated: true });

        expect(recordTurnSpy).not.toHaveBeenCalled();
        recordTurnSpy.mockRestore();
      });
    });
  });

  // LT-046: `noteTurnCompleted` used to live inside `recordCompletionCost`,
  // which then returned early on turns without billable `response.usage`. A real
  // resident-Claude-CLI session with 14 completed turns and correctly growing
  // `contextUsage`/`totalTokensUsed` still recorded zero cost-tracker entries,
  // so the handoff state was silently never populated despite the setting
  // being ON — confirmed live via `RestartPolicyHelpers`'s new rung-choice
  // debug log, not by asking a model. `noteTurnCompleted` must fire on every
  // completed turn, independently of cost/usage settlement. A#158 now books
  // a zero-cost entry even when no billable usage is present.
  describe('LT-046: rolling handoff state is maintained even when the turn carried no billable usage', () => {
    function emitComplete(usage: CliResponse['usage']): void {
      const adapter = new FakeAdapter('claude-cli') as unknown as CliAdapter;
      adapters.set(instance.id, adapter);
      manager.setupAdapterEvents(instance.id, adapter);
      const response: CliResponse = { id: 'r1', content: 'done', role: 'assistant', usage };
      (adapter as unknown as EventEmitter).emit('complete', response);
    }

    beforeEach(() => {
      HandoffStateService._resetForTesting();
      // The cost tracker is a singleton shared across the whole spec file —
      // an earlier describe (e.g. "cost recording on turn completion") can
      // leave entries behind, which would make the per-turn booking assertion
      // below flaky depending on run order/file-scope. Match that describe's
      // own beforeEach.
      getCostTracker().clearEntries();
    });

    afterEach(() => {
      settingsManagerState.sessionHandoffStateEnabled = false;
      HandoffStateService._resetForTesting();
    });

    it('maintains handoff state from a turn with zero token usage when the setting is ON', () => {
      settingsManagerState.sessionHandoffStateEnabled = true;
      instance.outputBuffer.push(
        createMessage('user', 'remember X'),
        createMessage('assistant', 'X remembered'),
      );

      emitComplete({ duration: 1234 }); // no billable usage — the exact shape that starved LT-046

      expect(getCostTracker().getEntries()).toHaveLength(1);
      expect(getCostTracker().getEntries()[0]).toMatchObject({ cost: 0, inputTokens: 0, outputTokens: 0, origin: 'user' });
      expect(getHandoffStateService().buildHandoffDocument(instance, 'test')).not.toBeNull();
    });

    it('maintains handoff state from a turn with no usage object at all when the setting is ON', () => {
      settingsManagerState.sessionHandoffStateEnabled = true;
      instance.outputBuffer.push(
        createMessage('user', 'remember Y'),
        createMessage('assistant', 'Y remembered'),
      );

      emitComplete(undefined);

      expect(getHandoffStateService().buildHandoffDocument(instance, 'test')).not.toBeNull();
    });

    it('does not maintain handoff state when the setting is OFF (default)', () => {
      instance.outputBuffer.push(
        createMessage('user', 'remember Z'),
        createMessage('assistant', 'Z remembered'),
      );

      emitComplete({ inputTokens: 100, outputTokens: 50, cost: 0.002 });

      expect(getHandoffStateService().buildHandoffDocument(instance, 'test')).toBeNull();
    });
  });

  it('refreshes adapter runtime config before sending normal user input', async () => {
    const adapter = new FakeAdapter('claude-cli') as unknown as CliAdapter;
    adapters.set(instance.id, adapter);
    const refreshAdapterRuntimeConfig = vi.fn().mockResolvedValue(undefined);
    manager = new InstanceCommunicationManager({
      getInstance: (id) => (id === instance.id ? instance : undefined),
      getAdapter: (id) => adapters.get(id),
      setAdapter: (id, currentAdapter) => {
        adapters.set(id, currentAdapter);
      },
      deleteAdapter: (id) => adapters.delete(id),
      queueUpdate,
      processOrchestrationOutput: vi.fn(),
      onInterruptedExit: vi.fn().mockResolvedValue(undefined),
      ingestToRLM: vi.fn(),
      ingestToUnifiedMemory: vi.fn(),
      refreshAdapterRuntimeConfig,
      emitProviderRuntimeEvent,
    });

    await manager.sendInput(instance.id, 'click the button');

    expect(refreshAdapterRuntimeConfig).toHaveBeenCalledWith(instance.id);
    expect((adapter as unknown as FakeAdapter).sendInput).toHaveBeenCalledWith(
      'click the button',
      undefined,
    );
  });

  it('forwards adapter complete events as provider runtime events', () => {
    const adapter = new FakeAdapter('claude-cli') as unknown as CliAdapter;
    adapters.set(instance.id, adapter);

    manager.setupAdapterEvents(instance.id, adapter);
    (adapter as unknown as EventEmitter).emit('complete', {
      id: 'response-1',
      role: 'assistant',
      content: 'done',
      usage: {
        totalTokens: 42,
        cost: 0.25,
        duration: 500,
      },
      metadata: {
        requestId: 'req_complete_123',
        stopReason: 'end_turn',
        rateLimit: { remaining: 9, resetAt: 1_717_000_060_000 },
        quota: { exhausted: false, message: 'ok' },
      },
    });

    expect(emitProviderRuntimeEvent).toHaveBeenCalledWith(instance.id, {
      kind: 'complete',
      requestCountAtCompletion: instance.requestCount,
      tokensUsed: 42,
      costUsd: 0.25,
      durationMs: 500,
      requestId: 'req_complete_123',
      stopReason: 'end_turn',
      rateLimit: { remaining: 9, resetAt: 1_717_000_060_000 },
      quota: { exhausted: false, message: 'ok' },
    }, expect.objectContaining({
      raw: expect.objectContaining({ source: 'adapter-event:complete' }),
    }));
  });

  it('repairs a truncated Codex stream from the canonical completed response', async () => {
    instance.provider = 'codex';
    const adapter = new FakeAdapter('codex-cli') as unknown as CliAdapter;
    adapters.set(instance.id, adapter);
    const partial = 'If no remote browser is available, I';
    const complete = `${partial} will stop and tell you rather than falling back to your computer.`;
    const completionOrder: string[] = [];
    manager.on('output', ({ message }: { message: OutputMessage }) => {
      if (message.id === 'codex-agent-message-1') {
        completionOrder.push(`output:${message.content}`);
      }
    });
    emitProviderRuntimeEvent.mockImplementation((_instanceId, event) => {
      if (event.kind === 'complete') {
        completionOrder.push('complete');
      }
    });

    manager.setupAdapterEvents(instance.id, adapter);
    (adapter as unknown as EventEmitter).emit('output', {
      id: 'codex-agent-message-1',
      timestamp: Date.now(),
      type: 'assistant',
      content: partial,
      metadata: {
        streaming: false,
        accumulatedContent: partial,
        turnId: 'turn-1',
      },
    } satisfies OutputMessage);
    await flushOutputHandlers();
    completionOrder.length = 0;

    (adapter as unknown as EventEmitter).emit('complete', {
      id: 'response-1',
      role: 'assistant',
      content: complete,
    } satisfies CliResponse);
    await flushOutputHandlers();

    expect(instance.outputBuffer).toHaveLength(1);
    expect(instance.outputBuffer[0]).toMatchObject({
      id: 'codex-agent-message-1',
      type: 'assistant',
      content: complete,
      metadata: expect.objectContaining({
        streaming: false,
        accumulatedContent: complete,
      }),
    });
    expect(completionOrder).toEqual([`output:${complete}`, 'complete']);
  });

  it('does not replace divergent Codex output from the completed response', async () => {
    instance.provider = 'codex';
    const adapter = new FakeAdapter('codex-cli') as unknown as CliAdapter;
    adapters.set(instance.id, adapter);

    manager.setupAdapterEvents(instance.id, adapter);
    (adapter as unknown as EventEmitter).emit('output', {
      id: 'codex-agent-message-1',
      timestamp: Date.now(),
      type: 'assistant',
      content: 'Visible answer from another phase',
      metadata: {
        streaming: false,
        accumulatedContent: 'Visible answer from another phase',
      },
    } satisfies OutputMessage);
    await flushOutputHandlers();

    (adapter as unknown as EventEmitter).emit('complete', {
      id: 'response-1',
      role: 'assistant',
      content: 'Different canonical answer',
    } satisfies CliResponse);
    await flushOutputHandlers();

    expect(instance.outputBuffer[0]?.content).toBe('Visible answer from another phase');
    expect(instance.outputBuffer[0]?.metadata?.['completionReconciled']).toBeUndefined();
  });

  it('does not replace a non-Codex streamed prefix from the completed response', async () => {
    instance.provider = 'claude';
    const adapter = new FakeAdapter('claude-cli') as unknown as CliAdapter;
    adapters.set(instance.id, adapter);
    const partial = 'A partial answer';

    manager.setupAdapterEvents(instance.id, adapter);
    (adapter as unknown as EventEmitter).emit('output', {
      id: 'claude-message-1',
      timestamp: Date.now(),
      type: 'assistant',
      content: partial,
      metadata: {
        streaming: false,
        accumulatedContent: partial,
      },
    } satisfies OutputMessage);
    await flushOutputHandlers();

    (adapter as unknown as EventEmitter).emit('complete', {
      id: 'response-1',
      role: 'assistant',
      content: `${partial} with more detail`,
    } satisfies CliResponse);
    await flushOutputHandlers();

    expect(instance.outputBuffer[0]?.content).toBe(partial);
    expect(instance.outputBuffer[0]?.metadata?.['completionReconciled']).toBeUndefined();
  });

  it('drops a Codex completion that becomes stale while context evidence drains', async () => {
    instance.provider = 'codex';
    const oldAdapter = new FakeAdapter('codex-cli') as unknown as CliAdapter;
    const newAdapter = new FakeAdapter('codex-cli') as unknown as CliAdapter;
    const partial = 'Partial answer from the old generation';
    let releaseDrain: (() => void) | undefined;
    const drainContextEvidence = vi.fn().mockImplementation(
      () => new Promise<void>((resolve) => {
        releaseDrain = resolve;
      }),
    );
    manager = new InstanceCommunicationManager({
      getInstance: (id) => (id === instance.id ? instance : undefined),
      getAdapter: (id) => adapters.get(id),
      setAdapter: (id, currentAdapter) => {
        adapters.set(id, currentAdapter);
      },
      deleteAdapter: (id) => adapters.delete(id),
      queueUpdate,
      processOrchestrationOutput: vi.fn(),
      onInterruptedExit: vi.fn().mockResolvedValue(undefined),
      ingestToRLM: vi.fn(),
      ingestToUnifiedMemory: vi.fn(),
      drainContextEvidence,
      emitProviderRuntimeEvent,
    });

    adapters.set(instance.id, oldAdapter);
    manager.setupAdapterEvents(instance.id, oldAdapter);
    (oldAdapter as unknown as EventEmitter).emit('output', {
      id: 'old-codex-message',
      timestamp: Date.now(),
      type: 'assistant',
      content: partial,
      metadata: {
        streaming: false,
        accumulatedContent: partial,
      },
    } satisfies OutputMessage);
    await flushOutputHandlers();

    (oldAdapter as unknown as EventEmitter).emit('complete', {
      id: 'old-response',
      role: 'assistant',
      content: `${partial} with text that must not be restored`,
    } satisfies CliResponse);
    expect(drainContextEvidence).toHaveBeenCalledWith(instance.id);

    manager.setupAdapterEvents(instance.id, newAdapter);
    adapters.set(instance.id, newAdapter);
    releaseDrain?.();
    await flushOutputHandlers();

    expect(instance.outputBuffer[0]?.content).toBe(partial);
    expect(instance.outputBuffer[0]?.metadata?.['completionReconciled']).toBeUndefined();
    expect(emitProviderRuntimeEvent).not.toHaveBeenCalledWith(
      instance.id,
      expect.objectContaining({ kind: 'complete' }),
      expect.anything(),
    );
  });

  it('captures the completion request count before context evidence drains', async () => {
    const adapter = new FakeAdapter('claude-cli') as unknown as CliAdapter;
    let releaseDrain: (() => void) | undefined;
    const drainContextEvidence = vi.fn().mockImplementation(
      () => new Promise<void>((resolve) => {
        releaseDrain = resolve;
      }),
    );
    manager = new InstanceCommunicationManager({
      getInstance: (id) => (id === instance.id ? instance : undefined),
      getAdapter: (id) => adapters.get(id),
      setAdapter: (id, currentAdapter) => {
        adapters.set(id, currentAdapter);
      },
      deleteAdapter: (id) => adapters.delete(id),
      queueUpdate,
      processOrchestrationOutput: vi.fn(),
      onInterruptedExit: vi.fn().mockResolvedValue(undefined),
      ingestToRLM: vi.fn(),
      ingestToUnifiedMemory: vi.fn(),
      drainContextEvidence,
      emitProviderRuntimeEvent,
    });
    adapters.set(instance.id, adapter);
    manager.setupAdapterEvents(instance.id, adapter);

    (adapter as unknown as EventEmitter).emit('complete', {
      id: 'response-before-new-turn',
      role: 'assistant',
      content: "I'll now run the tests.",
    } satisfies CliResponse);
    expect(drainContextEvidence).toHaveBeenCalledWith(instance.id);
    instance.requestCount = 1;
    releaseDrain?.();
    await flushOutputHandlers();

    expect(emitProviderRuntimeEvent).toHaveBeenCalledWith(
      instance.id,
      expect.objectContaining({
        kind: 'complete',
        requestCountAtCompletion: 0,
      }),
      expect.anything(),
    );
  });

  it('propagates the A3 degradedReason tag onto the complete runtime event', () => {
    const adapter = new FakeAdapter('claude-cli') as unknown as CliAdapter;
    adapters.set(instance.id, adapter);

    manager.setupAdapterEvents(instance.id, adapter);
    (adapter as unknown as EventEmitter).emit('complete', {
      id: 'response-degraded',
      role: 'assistant',
      content: '',
      degradedReason: 'delayed',
    });

    expect(emitProviderRuntimeEvent).toHaveBeenCalledWith(
      instance.id,
      { kind: 'complete', degradedReason: 'delayed', requestCountAtCompletion: 0 },
      expect.objectContaining({ raw: expect.objectContaining({ source: 'adapter-event:complete' }) }),
    );
  });

  it('omits degradedReason on healthy completions', () => {
    const adapter = new FakeAdapter('claude-cli') as unknown as CliAdapter;
    adapters.set(instance.id, adapter);

    manager.setupAdapterEvents(instance.id, adapter);
    (adapter as unknown as EventEmitter).emit('complete', {
      id: 'response-healthy',
      role: 'assistant',
      content: 'all good',
    });

    expect(emitProviderRuntimeEvent).toHaveBeenCalledWith(
      instance.id,
      { kind: 'complete', requestCountAtCompletion: 0 },
      expect.objectContaining({ raw: expect.objectContaining({ source: 'adapter-event:complete' }) }),
    );
  });

  it('preserves provider diagnostics from adapter error objects', () => {
    const adapter = new FakeAdapter('claude-cli') as unknown as CliAdapter;
    adapters.set(instance.id, adapter);
    const error = Object.assign(new Error('Rate limited'), {
      requestId: 'req_error_123',
      stopReason: 'rate_limit',
      rateLimit: { remaining: 0, resetAt: 1_717_000_060_000 },
      quota: { exhausted: true, message: 'quota exhausted' },
    });

    manager.setupAdapterEvents(instance.id, adapter);
    (adapter as unknown as EventEmitter).emit('error', error);

    expect(emitProviderRuntimeEvent).toHaveBeenCalledWith(instance.id, {
      kind: 'error',
      message: 'Rate limited',
      recoverable: false,
      turnEnding: { reason: 'quota', evidence: 'provider_quota_error' },
      requestId: 'req_error_123',
      stopReason: 'rate_limit',
      rateLimit: { remaining: 0, resetAt: 1_717_000_060_000 },
      quota: { exhausted: true, message: 'quota exhausted' },
    }, expect.objectContaining({
      raw: expect.objectContaining({ source: 'adapter-event:error' }),
    }));
  });

  it.each([
    [
      'legacy timeout text',
      'ACP session/prompt request timed out after 600000ms (id=3). The agent may be stuck on an orphaned tool call or permission request.',
    ],
    [
      'session/update timeout text',
      'ACP session/prompt request timed out after 600000ms without a session/update (id=3). The agent may be stuck on an orphaned tool call or permission request.',
    ],
  ])('keeps ACP session/prompt %s retryable instead of poisoning the instance', async (_caseName, timeoutError) => {
    const adapter = new AcpCliAdapter({
      adapterName: 'copilot-acp',
      command: process.execPath,
      workingDirectory: '/tmp',
    });
    adapters.set(instance.id, adapter as unknown as CliAdapter);
    instance.status = 'busy';

    manager.setupAdapterEvents(instance.id, adapter as unknown as CliAdapter);
    adapter.emit(
      'output',
      createMessage('error', timeoutError, {
        metadata: {
          source: 'acp-send-input',
          transport: 'acp',
          recoverable: true,
          retryKind: 'acp-prompt-timeout',
        },
      }),
    );
    adapter.emit('status', 'idle');
    adapter.emit('error', new Error(timeoutError));
    await flushOutputHandlers();

    expect(instance.status).toBe('idle');
    expect(adapters.get(instance.id)).toBe(adapter);
    expect(queueUpdate).toHaveBeenCalledWith(instance.id, 'idle', instance.contextUsage);
    expect(
      instance.outputBuffer.filter(
        (message) => message.type === 'error' && message.content === timeoutError,
      ),
    ).toHaveLength(1);
  });

  it('captures baselines from tool_result messages', async () => {
    const captureBaseline = vi.fn();
    const tracker = {
      captureBaseline,
      computeDiff: vi.fn(),
    } as unknown as SessionDiffTracker;
    const adapter = new FakeAdapter('claude-cli') as unknown as CliAdapter;
    adapters.set(instance.id, adapter);

    manager = new InstanceCommunicationManager({
      getInstance: (id) => (id === instance.id ? instance : undefined),
      getAdapter: (id) => adapters.get(id),
      setAdapter: (id, currentAdapter) => {
        adapters.set(id, currentAdapter);
      },
      deleteAdapter: (id) => adapters.delete(id),
      queueUpdate,
      getDiffTracker: () => tracker,
      processOrchestrationOutput: vi.fn(),
      onInterruptedExit: vi.fn().mockResolvedValue(undefined),
      ingestToRLM: vi.fn(),
      ingestToUnifiedMemory: vi.fn(),
    });

    manager.setupAdapterEvents(instance.id, adapter);
    (adapter as unknown as EventEmitter).emit('output', {
      id: 'tool-result-1',
      timestamp: Date.now(),
      type: 'tool_result',
      content: '',
      metadata: {
        name: 'Write',
        input: {
          file_path: '/tmp/project/src/main.ts',
          content: 'updated',
        },
      },
    });
    await flushOutputHandlers();

    expect(captureBaseline).toHaveBeenCalledWith('/tmp/project/src/main.ts', { editIntent: true });
  });

  it('emits file.edited on a mutating tool_use, independent of a diff tracker', async () => {
    emitPluginHookMock.mockClear();
    const adapter = new FakeAdapter('claude-cli') as unknown as CliAdapter;
    adapters.set(instance.id, adapter);

    // The default beforeEach manager has no getDiffTracker — proves file.edited
    // is decoupled from diff tracking.
    manager.setupAdapterEvents(instance.id, adapter);
    (adapter as unknown as EventEmitter).emit('output', {
      id: 'tool-use-1',
      timestamp: Date.now(),
      type: 'tool_use',
      content: '',
      metadata: {
        name: 'Edit',
        input: { file_path: '/tmp/project/src/main.ts', old_string: 'a', new_string: 'b' },
      },
    });
    await flushOutputHandlers();

    const fileEditedCalls = emitPluginHookMock.mock.calls.filter((c) => c[0] === 'file.edited');
    expect(fileEditedCalls).toHaveLength(1);
    expect(fileEditedCalls[0][1]).toMatchObject({
      instanceId: instance.id,
      filePath: '/tmp/project/src/main.ts',
      toolName: 'Edit',
      provider: 'claude',
    });
  });

  it('does not emit file.edited for read-only tools or tool_result messages', async () => {
    emitPluginHookMock.mockClear();
    const adapter = new FakeAdapter('claude-cli') as unknown as CliAdapter;
    adapters.set(instance.id, adapter);

    manager.setupAdapterEvents(instance.id, adapter);
    // Read-only tool → no mutation paths → no file.edited.
    (adapter as unknown as EventEmitter).emit('output', {
      id: 'tool-use-read',
      timestamp: Date.now(),
      type: 'tool_use',
      content: '',
      metadata: { name: 'Read', input: { file_path: '/tmp/project/src/main.ts' } },
    });
    // tool_result carrying a write path → baseline still captured elsewhere, but
    // file.edited is gated to tool_use so it must NOT fire here.
    (adapter as unknown as EventEmitter).emit('output', {
      id: 'tool-result-write',
      timestamp: Date.now(),
      type: 'tool_result',
      content: '',
      metadata: { name: 'Write', input: { file_path: '/tmp/project/src/main.ts', content: 'x' } },
    });
    await flushOutputHandlers();

    const fileEditedCalls = emitPluginHookMock.mock.calls.filter((c) => c[0] === 'file.edited');
    expect(fileEditedCalls).toHaveLength(0);
  });

  it('stores diffStats on busy to idle transitions', () => {
    const diffStats = {
      totalAdded: 8,
      totalDeleted: 3,
      files: {
        'src/main.ts': {
          path: 'src/main.ts',
          status: 'modified' as const,
          added: 8,
          deleted: 3,
        },
      },
    };
    const tracker = {
      captureBaseline: vi.fn(),
      computeDiff: vi.fn(() => diffStats),
    } as unknown as SessionDiffTracker;
    const adapter = new FakeAdapter('claude-cli') as unknown as CliAdapter;
    adapters.set(instance.id, adapter);
    instance.status = 'busy';

    manager = new InstanceCommunicationManager({
      getInstance: (id) => (id === instance.id ? instance : undefined),
      getAdapter: (id) => adapters.get(id),
      setAdapter: (id, currentAdapter) => {
        adapters.set(id, currentAdapter);
      },
      deleteAdapter: (id) => adapters.delete(id),
      queueUpdate,
      getDiffTracker: () => tracker,
      processOrchestrationOutput: vi.fn(),
      onInterruptedExit: vi.fn().mockResolvedValue(undefined),
      ingestToRLM: vi.fn(),
      ingestToUnifiedMemory: vi.fn(),
    });

    manager.setupAdapterEvents(instance.id, adapter);
    (adapter as unknown as EventEmitter).emit('status', 'idle');

    expect(instance.diffStats).toEqual(diffStats);
    expect(queueUpdate).toHaveBeenCalledWith(instance.id, 'idle', instance.contextUsage, diffStats);
    expect(tracker.computeDiff).toHaveBeenCalledWith(instance.outputBuffer);
  });

  it('notifies the parent when a child finishes a turn without exiting', () => {
    const adapter = new FakeAdapter('codex-cli') as unknown as CliAdapter;
    const onChildExit = vi.fn();
    adapters.set(instance.id, adapter);
    instance.parentId = 'parent-1';
    instance.status = 'busy';

    manager = new InstanceCommunicationManager({
      getInstance: (id) => (id === instance.id ? instance : undefined),
      getAdapter: (id) => adapters.get(id),
      setAdapter: (id, currentAdapter) => {
        adapters.set(id, currentAdapter);
      },
      deleteAdapter: (id) => adapters.delete(id),
      queueUpdate,
      processOrchestrationOutput: vi.fn(),
      onInterruptedExit: vi.fn().mockResolvedValue(undefined),
      onChildExit,
      ingestToRLM: vi.fn(),
      ingestToUnifiedMemory: vi.fn(),
    });

    manager.setupAdapterEvents(instance.id, adapter);
    (adapter as unknown as EventEmitter).emit('status', 'idle');

    expect(onChildExit).toHaveBeenCalledWith(instance.id, instance, 0);
  });

  it('waits for output still queued when a child turn ends before notifying the parent (LT-1293)', async () => {
    let publishHeld!: () => void;
    const held = new Promise<void>((resolve) => { publishHeld = resolve; });
    const pending = vi.spyOn(OutputPublicationOrder.prototype, 'pending').mockReturnValue(held);
    onTestFinished(() => pending.mockRestore());
    const adapter = new FakeAdapter('codex-cli') as unknown as CliAdapter;
    const onChildExit = vi.fn();
    adapters.set(instance.id, adapter);
    instance.parentId = 'parent-1';
    instance.status = 'busy';

    manager = new InstanceCommunicationManager({
      getInstance: (id) => (id === instance.id ? instance : undefined),
      getAdapter: (id) => adapters.get(id),
      setAdapter: (id, currentAdapter) => {
        adapters.set(id, currentAdapter);
      },
      deleteAdapter: (id) => adapters.delete(id),
      queueUpdate,
      processOrchestrationOutput: vi.fn(),
      onInterruptedExit: vi.fn().mockResolvedValue(undefined),
      onChildExit,
      ingestToRLM: vi.fn(),
      ingestToUnifiedMemory: vi.fn(),
    });

    manager.setupAdapterEvents(instance.id, adapter);
    (adapter as unknown as EventEmitter).emit('status', 'idle');
    await Promise.resolve();
    expect(onChildExit).not.toHaveBeenCalled();

    publishHeld();
    await held;
    await Promise.resolve();
    expect(onChildExit).toHaveBeenCalledWith(instance.id, instance, 0);
  });

  it('waits for output still queued when a child process exits before notifying the parent (LT-1293)', async () => {
    let publishHeld!: () => void;
    const held = new Promise<void>((resolve) => { publishHeld = resolve; });
    const pending = vi.spyOn(OutputPublicationOrder.prototype, 'pending').mockReturnValue(held);
    onTestFinished(() => pending.mockRestore());
    const adapter = new FakeAdapter('claude-cli') as unknown as CliAdapter;
    const onChildExit = vi.fn();
    adapters.set(instance.id, adapter);
    instance.parentId = 'parent-1';

    manager = new InstanceCommunicationManager({
      getInstance: (id) => (id === instance.id ? instance : undefined),
      getAdapter: (id) => adapters.get(id),
      setAdapter: (id, currentAdapter) => {
        adapters.set(id, currentAdapter);
      },
      deleteAdapter: (id) => adapters.delete(id),
      queueUpdate,
      processOrchestrationOutput: vi.fn(),
      onInterruptedExit: vi.fn().mockResolvedValue(undefined),
      onChildExit,
      ingestToRLM: vi.fn(),
      ingestToUnifiedMemory: vi.fn(),
    });

    manager.setupAdapterEvents(instance.id, adapter);
    (adapter as unknown as EventEmitter).emit('exit', 1, null);
    await Promise.resolve();
    expect(onChildExit).not.toHaveBeenCalled();

    publishHeld();
    await held;
    await Promise.resolve();
    expect(onChildExit).toHaveBeenCalledWith(instance.id, instance, 1);
  });

  it('does not notify child completion for the initial adapter idle status', () => {
    const adapter = new FakeAdapter('codex-cli') as unknown as CliAdapter;
    const onChildExit = vi.fn();
    adapters.set(instance.id, adapter);
    instance.parentId = 'parent-1';
    instance.status = 'initializing';

    manager = new InstanceCommunicationManager({
      getInstance: (id) => (id === instance.id ? instance : undefined),
      getAdapter: (id) => adapters.get(id),
      setAdapter: (id, currentAdapter) => {
        adapters.set(id, currentAdapter);
      },
      deleteAdapter: (id) => adapters.delete(id),
      queueUpdate,
      processOrchestrationOutput: vi.fn(),
      onInterruptedExit: vi.fn().mockResolvedValue(undefined),
      onChildExit,
      ingestToRLM: vi.fn(),
      ingestToUnifiedMemory: vi.fn(),
    });

    manager.setupAdapterEvents(instance.id, adapter);
    (adapter as unknown as EventEmitter).emit('status', 'idle');

    expect(onChildExit).not.toHaveBeenCalled();
  });

  it('does not count local system messages as process output', () => {
    const onOutput = vi.fn();

    manager = new InstanceCommunicationManager({
      getInstance: (id) => (id === instance.id ? instance : undefined),
      getAdapter: (id) => adapters.get(id),
      setAdapter: (id, currentAdapter) => {
        adapters.set(id, currentAdapter);
      },
      deleteAdapter: (id) => adapters.delete(id),
      queueUpdate,
      processOrchestrationOutput: vi.fn(),
      onInterruptedExit: vi.fn().mockResolvedValue(undefined),
      ingestToRLM: vi.fn(),
      ingestToUnifiedMemory: vi.fn(),
      onOutput,
    });

    manager.addToOutputBuffer(instance, createMessage('system', 'Internal warning'));
    expect(onOutput).not.toHaveBeenCalled();

    manager.addToOutputBuffer(instance, createMessage('assistant', 'Real adapter output'), {
      countAsProcessOutput: true,
    });
    // Content is forwarded as the evidence argument for the stuck-detector
    // evidence-hash fence (P4.5).
    expect(onOutput).toHaveBeenCalledWith(instance.id, 'Real adapter output');

    // A watchdog's own "this looks stuck" notice arrives through the adapter
    // output path with countAsProcessOutput set, but it is not the process
    // making progress. Counting it resets the stuck detector's clock and its
    // softWarningEmitted latch, so a repeating watchdog would indefinitely
    // postpone the escalation it exists to trigger.
    onOutput.mockClear();
    manager.addToOutputBuffer(
      instance,
      createMessage('system', 'This turn hasn\'t produced any output for 300s', {
        metadata: { watchdogWarning: true, source: 'acp-stall-warning' },
      }),
      { countAsProcessOutput: true },
    );
    expect(onOutput).not.toHaveBeenCalled();
  });

  it('does not rewind committed streaming assistant text when a later chunk shrinks', () => {
    manager = new InstanceCommunicationManager({
      getInstance: (id) => (id === instance.id ? instance : undefined),
      getAdapter: (id) => adapters.get(id),
      setAdapter: (id, currentAdapter) => {
        adapters.set(id, currentAdapter);
      },
      deleteAdapter: (id) => adapters.delete(id),
      queueUpdate,
      processOrchestrationOutput: vi.fn(),
      onInterruptedExit: vi.fn().mockResolvedValue(undefined),
      ingestToRLM: vi.fn(),
      ingestToUnifiedMemory: vi.fn(),
    });

    const streamId = 'cursor-acp-stream-1';
    manager.addToOutputBuffer(instance, {
      id: streamId,
      timestamp: Date.now(),
      type: 'assistant',
      content: "I'll check those attached todo files and whether a single de-duplicated merge already exists.",
      metadata: {
        streaming: true,
        accumulatedContent:
          "I'll check those attached todo files and whether a single de-duplicated merge already exists.",
      },
    });
    manager.addToOutputBuffer(instance, {
      id: streamId,
      timestamp: Date.now(),
      type: 'assistant',
      content: "I'll",
      metadata: {
        streaming: true,
        accumulatedContent: "I'll",
      },
    });

    expect(instance.outputBuffer.find((message) => message.id === streamId)?.content).toBe(
      "I'll check those attached todo files and whether a single de-duplicated merge already exists.",
    );
  });

  it('drops stale output listeners from an older adapter generation', async () => {
    const adapter = new FakeAdapter('claude-cli') as unknown as CliAdapter;
    adapters.set(instance.id, adapter);

    manager.setupAdapterEvents(instance.id, adapter);
    manager.setupAdapterEvents(instance.id, adapter);

    (adapter as unknown as EventEmitter).emit(
      'output',
      createMessage('assistant', 'only once'),
    );
    await flushOutputHandlers();

    const matches = instance.outputBuffer.filter((message) => message.content === 'only once');
    expect(matches).toHaveLength(1);
    expect(matches[0]?.metadata?.['adapterGeneration']).toBe(2);
  });

  it('tags output with adapter generation and active turn id when available', async () => {
    const adapter = new FakeAdapter('codex-cli');
    adapter.currentTurnId = 'turn-123';
    adapters.set(instance.id, adapter as unknown as CliAdapter);

    manager.setupAdapterEvents(instance.id, adapter as unknown as CliAdapter);
    adapter.emit('output', createMessage('tool_use', 'running'));
    await flushOutputHandlers();

    expect(instance.activeTurnId).toBe('turn-123');
    expect(instance.outputBuffer[0]?.metadata).toMatchObject({
      adapterGeneration: 1,
      turnId: 'turn-123',
    });
  });

  // LT-1155: Claude reports no turn id, so no `activeTurnId` marks its turn. Its outcome stayed on whatever an
  // earlier stop set, which hid the failed-edit warning and kept offering Continue after a normal reply.
  it('records a completed outcome when a turn without a turn id settles after an earlier stop', () => {
    const adapter = new FakeAdapter('claude-cli') as unknown as CliAdapter;
    adapters.set(instance.id, adapter);
    instance.status = 'busy';
    instance.lastTurnOutcome = 'interrupted';

    manager.setupAdapterEvents(instance.id, adapter);
    (adapter as unknown as EventEmitter).emit('status', 'idle');

    expect(instance.lastTurnOutcome).toBe('completed');
  });

  it('does not read a finished stop as the next turn\'s own stop', async () => {
    const adapter = new FakeAdapter('claude-cli') as unknown as CliAdapter;
    adapters.set(instance.id, adapter);
    instance.status = 'idle';
    instance.interruptPhase = 'completed';
    instance.interruptRequestId = 'stop-1';
    instance.lastTurnOutcome = 'interrupted';

    manager.setupAdapterEvents(instance.id, adapter);
    await manager.sendInput(instance.id, 'next request');
    expect(instance.interruptPhase).toBeUndefined();
    expect(instance.interruptRequestId).toBeUndefined();

    instance.status = 'busy';
    (adapter as unknown as EventEmitter).emit('status', 'idle');
    expect(instance.lastTurnOutcome).toBe('completed');
  });

  it('gives adapter output that arrives without an id or time both before buffering it', async () => {
    const adapter = new FakeAdapter('codex-cli');
    adapters.set(instance.id, adapter as unknown as CliAdapter);

    manager.setupAdapterEvents(instance.id, adapter as unknown as CliAdapter);
    adapter.emit('output', { type: 'system', content: 'provider notice' });
    const wellFormed = createMessage('assistant', 'well formed');
    adapter.emit('output', wellFormed);
    await flushOutputHandlers();

    const [notice, answer] = instance.outputBuffer;
    expect(notice).toMatchObject({ type: 'system', content: 'provider notice' });
    expect(typeof notice?.id).toBe('string');
    expect(notice?.id).not.toBe('');
    expect(Number.isFinite(notice?.timestamp)).toBe(true);
    expect(answer).toMatchObject({ id: wellFormed.id, timestamp: wellFormed.timestamp });
  });

  it('resets tool state to idle when adapter becomes ready for input', () => {
    const onToolStateChange = vi.fn();
    const adapter = new FakeAdapter('claude-cli') as unknown as CliAdapter;
    adapters.set(instance.id, adapter);
    instance.status = 'busy';

    manager = new InstanceCommunicationManager({
      getInstance: (id) => (id === instance.id ? instance : undefined),
      getAdapter: (id) => adapters.get(id),
      setAdapter: (id, currentAdapter) => {
        adapters.set(id, currentAdapter);
      },
      deleteAdapter: (id) => adapters.delete(id),
      queueUpdate,
      processOrchestrationOutput: vi.fn(),
      onInterruptedExit: vi.fn().mockResolvedValue(undefined),
      ingestToRLM: vi.fn(),
      ingestToUnifiedMemory: vi.fn(),
      onToolStateChange,
    });

    manager.setupAdapterEvents(instance.id, adapter);
    (adapter as unknown as EventEmitter).emit('status', 'waiting_for_input');

    expect(onToolStateChange).toHaveBeenCalledWith(instance.id, 'idle');
  });

  it('clears active turn metadata when adapter returns to an idle-like status', () => {
    const adapter = new FakeAdapter('claude-cli') as unknown as CliAdapter;
    adapters.set(instance.id, adapter);
    instance.status = 'busy';
    instance.activeTurnId = 'turn-123';

    manager.setupAdapterEvents(instance.id, adapter);
    (adapter as unknown as EventEmitter).emit('status', 'idle');

    expect(instance.activeTurnId).toBeUndefined();
    expect(instance.interruptPhase).toBeUndefined();
    expect(instance.lastTurnOutcome).toBe('completed');
  });

  it('preserves interrupted outcome when an idle status follows a user Stop', () => {
    const adapter = new FakeAdapter('codex-cli') as unknown as CliAdapter;
    adapters.set(instance.id, adapter);
    instance.status = 'interrupting';
    instance.activeTurnId = 'turn-stop';
    instance.interruptPhase = 'accepted';

    manager.setupAdapterEvents(instance.id, adapter);
    (adapter as unknown as EventEmitter).emit('status', 'idle');

    expect(instance.lastTurnOutcome).toBe('interrupted');
    expect(instance.activeTurnId).toBeUndefined();
  });

  it('does not overwrite an explicit interrupt completion on a following idle event', () => {
    const adapter = new FakeAdapter('codex-cli') as unknown as CliAdapter;
    adapters.set(instance.id, adapter);
    instance.status = 'idle';
    instance.activeTurnId = 'turn-stop';
    instance.interruptPhase = 'completed';
    instance.lastTurnOutcome = 'interrupted';

    manager.setupAdapterEvents(instance.id, adapter);
    (adapter as unknown as EventEmitter).emit('status', 'idle');

    expect(instance.lastTurnOutcome).toBe('interrupted');
  });

  it('normalizes idle to busy status updates through ready', () => {
    const adapter = new FakeAdapter('copilot-cli') as unknown as CliAdapter;
    adapters.set(instance.id, adapter);
    instance.status = 'idle';
    const transitionState = vi.fn((target: Instance, status: Instance['status']) => {
      if (target.status === 'idle' && status === 'busy') {
        throw new Error('Illegal transition: idle → busy');
      }
      target.status = status;
    });

    manager = new InstanceCommunicationManager({
      getInstance: (id) => (id === instance.id ? instance : undefined),
      getAdapter: (id) => adapters.get(id),
      setAdapter: (id, currentAdapter) => {
        adapters.set(id, currentAdapter);
      },
      deleteAdapter: (id) => adapters.delete(id),
      transitionState,
      queueUpdate,
      processOrchestrationOutput: vi.fn(),
      onInterruptedExit: vi.fn().mockResolvedValue(undefined),
      ingestToRLM: vi.fn(),
      ingestToUnifiedMemory: vi.fn(),
    });

    manager.setupAdapterEvents(instance.id, adapter);
    (adapter as unknown as EventEmitter).emit('status', 'busy');

    expect(transitionState).toHaveBeenNthCalledWith(1, instance, 'ready');
    expect(transitionState).toHaveBeenNthCalledWith(2, instance, 'busy');
    expect(instance.status).toBe('busy');
    expect(queueUpdate).toHaveBeenCalledWith(instance.id, 'busy', instance.contextUsage);
  });

  it('drops unsupported attachments and retries the message without them', async () => {
    const adapter = new FakeAdapter('copilot-cli');
    adapter.sendInput
      .mockRejectedValueOnce(new Error('Copilot adapter does not currently support attachments in orchestrator mode.'))
      .mockResolvedValueOnce(undefined);
    adapters.set(instance.id, adapter as unknown as CliAdapter);

    const attachments = [
      { name: 'screenshot.png', type: 'image/png', size: 3, data: 'abc' },
    ];

    await expect(
      manager.sendInput(instance.id, 'Inspect this screenshot', attachments),
    ).resolves.toBeUndefined();

    expect(adapter.sendInput).toHaveBeenNthCalledWith(1, 'Inspect this screenshot', attachments);
    expect(adapter.sendInput).toHaveBeenNthCalledWith(2, 'Inspect this screenshot', undefined);
    expect(
      instance.outputBuffer.some(
        (message) =>
          message.type === 'system'
          && /copilot-cli can.t take image attachments, so 1 image was left out/i.test(message.content),
      ),
    ).toBe(true);
  });

  describe('context overflow printed by an exec CLI before it exits', () => {
    const overflowText = 'context_length_exceeded: input exceeds the maximum context length';
    const isStopNotice = (message: OutputMessage) => message.metadata?.['contextOverflow'] === true && message.metadata?.['fatal'] === true;

    function createExecManager(
      adapter: FakeAdapter,
      compactContext?: () => Promise<void>,
      transitionState?: (target: Instance, status: Instance['status']) => void,
    ): InstanceCommunicationManager {
      adapters.set(instance.id, adapter as unknown as CliAdapter);
      const created = new InstanceCommunicationManager({
        getInstance: (id) => (id === instance.id ? instance : undefined),
        getAdapter: (id) => adapters.get(id),
        setAdapter: (id, currentAdapter) => adapters.set(id, currentAdapter),
        deleteAdapter: (id) => adapters.delete(id),
        queueUpdate,
        processOrchestrationOutput: vi.fn(),
        onInterruptedExit: vi.fn().mockResolvedValue(undefined),
        ingestToRLM: vi.fn(),
        ingestToUnifiedMemory: vi.fn(),
        ...(compactContext ? { compactContext } : {}),
        ...(transitionState ? { transitionState } : {}),
        emitProviderRuntimeEvent,
      });
      created.setupAdapterEvents(instance.id, adapter as unknown as CliAdapter);
      return created;
    }

    function printOverflowThen(adapter: FakeAdapter, outcome: () => Promise<void>, cliSessionId?: string): void {
      adapter.sendInput.mockImplementationOnce(async () => {
        // A CLI that assigns its own session id reports it with its first output.
        if (cliSessionId) adapter.getSessionId = () => cliSessionId;
        adapter.emit('output', createMessage('error', overflowText));
        await outcome();
      });
    }
    const afterOutputSettles = () => new Promise<void>((resolve) => setTimeout(resolve, 5));

    it('lets the send recover when its process rejects with only an exit code', async () => {
      const adapter = new FakeAdapter('antigravity-cli');
      printOverflowThen(adapter, () => Promise.reject(new Error('Antigravity exited with code 1')));
      adapter.sendInput.mockResolvedValueOnce(undefined);
      const compactContext = vi.fn().mockResolvedValue(undefined);
      const execManager = createExecManager(adapter, compactContext);

      await execManager.sendInput(instance.id, 'summarize the workspace', undefined, null, {
        internalSource: 'async-work-continuation',
      });

      expect(compactContext).toHaveBeenCalledWith(instance.id, {
        text: 'summarize the workspace', attachments: undefined,
        internalSource: 'async-work-continuation',
        recoveryOwner: {
          signal: undefined,
          assertCurrent: expect.any(Function),
          assertBeforeRestart: expect.any(Function),
          assertProviderDispatchCurrent: expect.any(Function),
        },
      });
      expect(adapter.sendInput).toHaveBeenCalledTimes(2);
      expect(instance.status).not.toBe('error');
      expect(instance.outputBuffer.some(isStopNotice)).toBe(false);
      expect(instance.outputBuffer.some((message) => message.type === 'error' && message.content === overflowText)).toBe(true);
    });

    it('stops the instance when the printed overflow cannot be recovered', async () => {
      const adapter = new FakeAdapter('antigravity-cli');
      printOverflowThen(adapter, () => Promise.reject(new Error('Antigravity exited with code 1')));
      const execManager = createExecManager(adapter);

      await expect(execManager.sendInput(instance.id, 'summarize the workspace')).rejects.toThrow('Antigravity exited with code 1');

      expect(instance.status).toBe('error');
      expect(instance.outputBuffer.filter(isStopNotice)).toHaveLength(1);
    });

    it('stops the instance when the send still succeeds after printing an overflow', async () => {
      const adapter = new FakeAdapter('antigravity-cli');
      printOverflowThen(adapter, () => Promise.resolve());
      const execManager = createExecManager(adapter, vi.fn().mockResolvedValue(undefined));

      await execManager.sendInput(instance.id, 'summarize the workspace');

      expect(instance.status).toBe('error');
      expect(instance.outputBuffer.filter(isStopNotice)).toHaveLength(1);
    });

    it('stops after a printed overflow on the reply where the CLI assigns its own session id', async () => {
      const adapter = new FakeAdapter('codex-cli');
      printOverflowThen(adapter, afterOutputSettles, 'cli-thread-1');
      const execManager = createExecManager(adapter, vi.fn().mockResolvedValue(undefined));

      await execManager.sendInput(instance.id, 'summarize the workspace');

      expect(instance.sessionId).toBe('cli-thread-1');
      expect(instance.status).toBe('error');
      expect(instance.outputBuffer.filter(isStopNotice)).toHaveLength(1);
    });

    it('stops an unrecoverable printed overflow on the reply where the CLI assigns its own session id', async () => {
      const adapter = new FakeAdapter('codex-cli');
      printOverflowThen(adapter, async () => {
        await afterOutputSettles();
        throw new Error('Codex exited with code 1');
      }, 'cli-thread-1');
      const execManager = createExecManager(adapter);

      await expect(execManager.sendInput(instance.id, 'summarize the workspace')).rejects.toThrow('Codex exited with code 1');

      expect(instance.status).toBe('error');
      expect(instance.outputBuffer.filter(isStopNotice)).toHaveLength(1);
    });

    it('lets the error event recover on the reply where the CLI assigns its own session id', async () => {
      const adapter = new FakeAdapter('antigravity-cli');
      printOverflowThen(adapter, async () => {
        await afterOutputSettles();
        adapter.emit('error', new Error(overflowText));
        throw new Error(overflowText);
      }, 'cli-thread-1');
      adapter.sendInput.mockResolvedValueOnce(undefined);
      const compactContext = vi.fn().mockResolvedValue(undefined);
      const execManager = createExecManager(adapter, compactContext);

      await execManager.sendInput(instance.id, 'summarize the workspace');

      expect(compactContext).toHaveBeenCalledTimes(1);
      expect(adapter.sendInput).toHaveBeenCalledTimes(2);
      expect(instance.status).not.toBe('error');
      expect(instance.outputBuffer.some(isStopNotice)).toBe(false);
    });

    it('keeps a successful send successful when the lifecycle refuses the overflow stop', async () => {
      const adapter = new FakeAdapter('antigravity-cli');
      printOverflowThen(adapter, () => Promise.resolve());
      const transitionState = vi.fn((target: Instance, status: Instance['status']) => {
        if (status === 'error') throw new IllegalTransitionError(target.status, status);
        target.status = status;
      });
      const compactContext = vi.fn().mockResolvedValue(undefined);
      const execManager = createExecManager(adapter, compactContext, transitionState);

      await expect(execManager.sendInput(instance.id, 'summarize the workspace')).resolves.toBeUndefined();

      expect(transitionState).toHaveBeenCalledWith(instance, 'error');
      // The refusal must not be treated as a failed send and retried.
      expect(adapter.sendInput).toHaveBeenCalledTimes(1);
      expect(compactContext).not.toHaveBeenCalled();
      // Nor may the notice claim a stop that did not happen.
      await flushOutputHandlers();
      expect(instance.outputBuffer.some(isStopNotice)).toBe(false);
      expect(instance.status).not.toBe('error');
      expect(adapter.terminate).not.toHaveBeenCalled();
    });

    it('never resends a delivered message when the overflow stop fails unexpectedly', async () => {
      const adapter = new FakeAdapter('antigravity-cli');
      printOverflowThen(adapter, () => Promise.resolve());
      const transitionState = vi.fn((target: Instance, status: Instance['status']) => {
        if (status === 'error') throw new Error('state-update listener failed');
        target.status = status;
      });
      const compactContext = vi.fn().mockResolvedValue(undefined);
      const execManager = createExecManager(adapter, compactContext, transitionState);

      await expect(execManager.sendInput(instance.id, 'summarize the workspace')).resolves.toBeUndefined();

      expect(adapter.sendInput).toHaveBeenCalledTimes(1);
      expect(compactContext).not.toHaveBeenCalled();
    });

    it('finishes the stop when a status listener fails after the instance already stopped', async () => {
      const adapter = new FakeAdapter('antigravity-cli');
      const transitionState = vi.fn((target: Instance, status: Instance['status']) => {
        target.status = status;
        // The lifecycle sets the status before notifying listeners; one fails.
        if (status === 'error') throw new Error('state-update listener failed');
      });
      createExecManager(adapter, vi.fn().mockResolvedValue(undefined), transitionState);
      instance.activeTurnId = 'turn-1';

      adapter.emit('output', createMessage('error', overflowText));
      await flushOutputHandlers();

      expect(instance.status).toBe('error');
      expect(instance.activeTurnId).toBeUndefined();
      expect(instance.outputBuffer.filter(isStopNotice)).toHaveLength(1);
      expect(queueUpdate).toHaveBeenCalledWith(instance.id, 'error');
      expect(adapter.terminate).toHaveBeenCalled();
    });

    it('claims no stop when the status change fails without stopping the instance', async () => {
      const adapter = new FakeAdapter('antigravity-cli');
      const transitionState = vi.fn((target: Instance, status: Instance['status']) => {
        if (status === 'error') throw new Error('state machine unavailable');
        target.status = status;
      });
      createExecManager(adapter, vi.fn().mockResolvedValue(undefined), transitionState);

      adapter.emit('output', createMessage('error', overflowText));
      await flushOutputHandlers();

      expect(instance.status).not.toBe('error');
      expect(instance.outputBuffer.some(isStopNotice)).toBe(false);
      expect(queueUpdate).not.toHaveBeenCalledWith(instance.id, 'error');
      expect(adapter.terminate).not.toHaveBeenCalled();
    });

    it('keeps the provider error when the overflow stop fails before rethrowing a failed send', async () => {
      const adapter = new FakeAdapter('antigravity-cli');
      printOverflowThen(adapter, () => Promise.reject(new Error('Antigravity exited with code 1')));
      const transitionState = vi.fn((target: Instance, status: Instance['status']) => {
        if (status === 'error') throw new Error('state machine unavailable');
        target.status = status;
      });
      const execManager = createExecManager(adapter, undefined, transitionState);

      await expect(execManager.sendInput(instance.id, 'summarize the workspace')).rejects.toThrow('Antigravity exited with code 1');
      expect(adapter.sendInput).toHaveBeenCalledTimes(1);
    });

    it('shows the overflow without a stop notice when the lifecycle refuses an immediate stop', async () => {
      const adapter = new FakeAdapter('antigravity-cli');
      const transitionState = vi.fn((target: Instance, status: Instance['status']) => {
        if (status === 'error') throw new IllegalTransitionError(target.status, status);
        target.status = status;
      });
      createExecManager(adapter, vi.fn().mockResolvedValue(undefined), transitionState);

      adapter.emit('output', createMessage('error', overflowText));
      await flushOutputHandlers();

      expect(instance.status).not.toBe('error');
      expect(instance.outputBuffer.some((message) => message.type === 'error' && message.content === overflowText)).toBe(true);
      expect(instance.outputBuffer.some(isStopNotice)).toBe(false);
      expect(adapter.terminate).not.toHaveBeenCalled();
    });

    it('leaves a printed overflow alone once the user has stopped the send', async () => {
      const adapter = new FakeAdapter('antigravity-cli');
      const controller = new AbortController();
      printOverflowThen(adapter, async () => {
        controller.abort();
        throw new Error('Antigravity exited with code 1');
      });
      const compactContext = vi.fn().mockResolvedValue(undefined);
      const execManager = createExecManager(adapter, compactContext);

      await expect(execManager.sendInput(instance.id, 'summarize the workspace', undefined, undefined, { signal: controller.signal }))
        .rejects.toThrow('Antigravity exited with code 1');

      // A stopped send owns neither recovery nor the stop: no compact, no retry.
      expect(compactContext).not.toHaveBeenCalled();
      expect(adapter.sendInput).toHaveBeenCalledTimes(1);
      expect(instance.status).not.toBe('error');
      expect(instance.outputBuffer.some(isStopNotice)).toBe(false);
    });

    it('stops at once when the overflow arrives with no send in flight', () => {
      const adapter = new FakeAdapter('antigravity-cli');
      createExecManager(adapter, vi.fn().mockResolvedValue(undefined));

      adapter.emit('output', createMessage('error', overflowText));

      expect(instance.status).toBe('error');
      expect(instance.outputBuffer.filter(isStopNotice)).toHaveLength(1);
    });
  });

  it('compacts and retries when sendInput throws a provider-specific context overflow', async () => {
    const adapter = new FakeAdapter('antigravity-cli');
    adapter.sendInput
      .mockRejectedValueOnce(new Error('The input token count (201,000) exceeds the maximum number of tokens allowed (200,000).'))
      .mockResolvedValueOnce(undefined);
    const compactContext = vi.fn().mockResolvedValue(undefined);
    adapters.set(instance.id, adapter as unknown as CliAdapter);

    manager = new InstanceCommunicationManager({
      getInstance: (id) => (id === instance.id ? instance : undefined),
      getAdapter: (id) => adapters.get(id),
      setAdapter: (id, currentAdapter) => {
        adapters.set(id, currentAdapter);
      },
      deleteAdapter: (id) => adapters.delete(id),
      queueUpdate,
      processOrchestrationOutput: vi.fn(),
      onInterruptedExit: vi.fn().mockResolvedValue(undefined),
      ingestToRLM: vi.fn(),
      ingestToUnifiedMemory: vi.fn(),
      compactContext,
      emitProviderRuntimeEvent,
    });

    await manager.sendInput(instance.id, 'summarize the workspace');

    expect(compactContext).toHaveBeenCalledWith(instance.id, {
      text: 'summarize the workspace', attachments: undefined, internalSource: undefined,
      recoveryOwner: {
        signal: undefined,
        assertCurrent: expect.any(Function),
        assertBeforeRestart: expect.any(Function),
        assertProviderDispatchCurrent: expect.any(Function),
      },
    });
    expect(adapter.sendInput).toHaveBeenCalledTimes(2);
    expect(adapter.sendInput.mock.calls[1][0]).toBe('summarize the workspace');
    expect(instance.outputBuffer.some(message => message.metadata?.['contextOverflow'] === true)).toBe(true);
  });

  it('retries a Codex context overflow from idle under the real lifecycle rules', async () => {
    // Codex settles a failed overflow turn on idle before rejecting the send.
    // The retry must reach busy through ready, as ordinary adapter sends do;
    // a direct idle → busy write is illegal and failed the send instead.
    const overflow = '{"type":"error","error":{"message":"Your input exceeds the context window of this model. '
      + 'Please adjust your input and try again.","type":"invalid_request_error","param":"input","code":"context_length_exceeded"},'
      + '"status":400,"sequence_number":3} - [codex_error_info: other]';
    const adapter = new FakeAdapter('codex-cli');
    adapter.sendInput
      .mockImplementationOnce(async () => {
        adapter.emit('status', 'busy');
        adapter.emit('status', 'idle');
        throw new Error(overflow);
      })
      .mockImplementationOnce(async () => {
        adapter.emit('status', 'busy');
      });
    adapters.set(instance.id, adapter as unknown as CliAdapter);
    instance.status = 'idle';
    const stateMachine = new InstanceStateMachine('idle');
    const compactContext = vi.fn().mockResolvedValue(undefined);

    manager = new InstanceCommunicationManager({
      getInstance: (id) => (id === instance.id ? instance : undefined),
      getAdapter: (id) => adapters.get(id),
      setAdapter: (id, currentAdapter) => {
        adapters.set(id, currentAdapter);
      },
      deleteAdapter: (id) => adapters.delete(id),
      transitionState: (target, status) => {
        stateMachine.transition(status);
        target.status = stateMachine.current;
      },
      queueUpdate,
      processOrchestrationOutput: vi.fn(),
      onInterruptedExit: vi.fn().mockResolvedValue(undefined),
      ingestToRLM: vi.fn(),
      ingestToUnifiedMemory: vi.fn(),
      compactContext,
      emitProviderRuntimeEvent,
    });
    manager.setupAdapterEvents(instance.id, adapter as unknown as CliAdapter);

    await manager.sendInput(instance.id, 'continue');

    expect(compactContext).toHaveBeenCalledWith(instance.id, {
      text: 'continue', attachments: undefined, internalSource: undefined,
      recoveryOwner: {
        signal: undefined,
        assertCurrent: expect.any(Function),
        assertBeforeRestart: expect.any(Function),
        assertProviderDispatchCurrent: expect.any(Function),
      },
    });
    expect(adapter.sendInput).toHaveBeenCalledTimes(2);
    expect(adapter.sendInput.mock.calls[1][0]).toBe('continue');
    expect(instance.status).toBe('busy');
  });

  it('compacts immediately on a silent empty assistant response near the context ceiling', async () => {
    const adapter = new FakeAdapter('codex-cli') as unknown as CliAdapter;
    const compactContext = vi.fn().mockResolvedValue(undefined);
    adapters.set(instance.id, adapter);
    instance.status = 'busy';
    instance.contextUsage = {
      used: 198_200,
      total: 200_000,
      percentage: 99.1,
      inputTokens: 198_200,
      outputTokens: 0,
    };

    manager = new InstanceCommunicationManager({
      getInstance: (id) => (id === instance.id ? instance : undefined),
      getAdapter: (id) => adapters.get(id),
      setAdapter: (id, currentAdapter) => {
        adapters.set(id, currentAdapter);
      },
      deleteAdapter: (id) => adapters.delete(id),
      queueUpdate,
      processOrchestrationOutput: vi.fn(),
      onInterruptedExit: vi.fn().mockResolvedValue(undefined),
      ingestToRLM: vi.fn(),
      ingestToUnifiedMemory: vi.fn(),
      compactContext,
      emitProviderRuntimeEvent,
    });

    manager.setupAdapterEvents(instance.id, adapter);
    (adapter as unknown as EventEmitter).emit('output', createMessage('assistant', ''));
    await flushOutputHandlers();

    expect(compactContext).toHaveBeenCalledWith(instance.id);
    expect(instance.outputBuffer.some(message => message.metadata?.['contextOverflow'] === true)).toBe(true);
    expect(instance.outputBuffer.some(message => message.type === 'assistant' && message.content === '')).toBe(false);
  });

  it('suppresses duplicate UI errors while keeping transient stateless exec failures retryable', async () => {
    const adapter = new FakeAdapter('copilot-cli') as unknown as CliAdapter;
    const forwarded: OutputMessage[] = [];
    adapters.set(instance.id, adapter);

    manager.on('output', ({ message }) => {
      forwarded.push(message as OutputMessage);
    });

    manager.setupAdapterEvents(instance.id, adapter);
    (adapter as unknown as EventEmitter).emit(
      'output',
      createMessage('error', 'Copilot CLI timeout after 300000ms'),
    );
    await flushOutputHandlers();

    (adapter as unknown as EventEmitter).emit(
      'error',
      new Error('Copilot CLI timeout after 300000ms'),
    );
    await flushOutputHandlers();

    expect(
      instance.outputBuffer.filter(
        (message) => message.type === 'error' && message.content === 'Copilot CLI timeout after 300000ms',
      ),
    ).toHaveLength(1);
    expect(
      forwarded.filter(
        (message) => message.type === 'error' && message.content === 'Copilot CLI timeout after 300000ms',
      ),
    ).toHaveLength(1);
    expect(instance.status).toBe('idle');
    expect(queueUpdate).toHaveBeenCalledWith(instance.id, 'idle', instance.contextUsage);
  });

  it('blacklists resume session ids when missing conversations arrive as output errors', async () => {
    const adapter = new FakeAdapter('claude-cli') as unknown as CliAdapter;
    adapters.set(instance.id, adapter);

    manager.setupAdapterEvents(instance.id, adapter);
    (adapter as unknown as EventEmitter).emit(
      'output',
      createMessage('error', 'No conversation found with session ID: session-1'),
    );
    await flushOutputHandlers();

    expect(instance.sessionResumeBlacklisted).toBe(true);
  });

  it('preserves same-content errors when they are separated beyond the duplicate window', async () => {
    const adapter = new FakeAdapter('copilot-cli') as unknown as CliAdapter;
    adapters.set(instance.id, adapter);

    manager.setupAdapterEvents(instance.id, adapter);
    (adapter as unknown as EventEmitter).emit(
      'output',
      {
        ...createMessage('error', 'Copilot CLI timeout after 300000ms'),
        timestamp: Date.now() - 1_001,
      },
    );
    await flushOutputHandlers();

    (adapter as unknown as EventEmitter).emit(
      'error',
      new Error('Copilot CLI timeout after 300000ms'),
    );
    await flushOutputHandlers();

    // The adapter's own line and the app's plain-words message for the same failure, told apart by the real reason behind each.
    expect(
      instance.outputBuffer.filter(
        (message) => message.type === 'error' && errorMessageText(message) === 'Copilot CLI timeout after 300000ms',
      ),
    ).toHaveLength(2);
  });

  describe('writeThroughIdentity on session ID change (B4/C1)', () => {
    it('calls writeThroughIdentity immediately when adapter reports a new session ID', async () => {
      mockWriteThroughIdentity.mockClear();

      // Adapter that returns a new session ID different from the instance's current one.
      const adapter = new FakeAdapter('claude-cli') as unknown as CliAdapter;
      (adapter as unknown as FakeAdapter & { getSessionId(): string }).getSessionId = () => 'provider-assigned-id';
      adapters.set(instance.id, adapter);
      (instance as unknown as { providerSessionId: string | undefined }).providerSessionId = undefined;

      manager.setupAdapterEvents(instance.id, adapter);
      // Emit any output — the session ID sync runs on every output message.
      (adapter as unknown as EventEmitter).emit('output', createMessage('assistant', 'hello'));
      await flushOutputHandlers();

      expect(mockWriteThroughIdentity).toHaveBeenCalledWith(
        instance.id,
        { sessionId: 'provider-assigned-id' },
      );
    });

    it('keeps a burst in emit order while the first message saves a new session ID', async () => {
      // A new Codex exec thread reports its session ID just before the turn's
      // burst. Only the first message saves it; the rest must not overtake it.
      let releaseSave!: () => void;
      mockWriteThroughIdentity.mockClear();
      mockWriteThroughIdentity.mockImplementationOnce(() => new Promise<void>((resolve) => { releaseSave = resolve; }));
      const adapter = new FakeAdapter('codex-cli') as unknown as CliAdapter;
      (adapter as unknown as FakeAdapter & { getSessionId(): string }).getSessionId = () => 'codex-thread-1';
      adapters.set(instance.id, adapter);
      (instance as unknown as { providerSessionId: string | undefined }).providerSessionId = undefined;
      const published: string[] = [];
      manager.on('output', (event: { message: OutputMessage }) => published.push(event.message.type));

      manager.setupAdapterEvents(instance.id, adapter);
      const emitter = adapter as unknown as EventEmitter;
      emitter.emit('output', createMessage('tool_use', 'Using tool: read', { metadata: { id: 'call-1', name: 'read' } }));
      emitter.emit('output', createMessage('tool_result', 'plan text', { metadata: { id: 'call-1', name: 'read' } }));
      emitter.emit('output', createMessage('assistant', 'Done.'));
      emitProviderRuntimeEvent.mockImplementation((_id: string, event: { kind: string }) => {
        if (event.kind === 'complete') published.push('complete');
      });
      emitter.emit('complete', { id: 'r1', content: 'Done.', role: 'assistant' } satisfies CliResponse);
      await flushOutputHandlers();

      // Save first, then tell the UI (B4/C1): nothing publishes ahead of the save.
      expect(published).toEqual([]);
      expect(queueUpdate).not.toHaveBeenCalled();

      releaseSave();
      await flushOutputHandlers();
      expect(published).toEqual(['tool_use', 'tool_result', 'assistant', 'complete']);
      expect(instance.outputBuffer.map((message) => message.type)).toEqual(['tool_use', 'tool_result', 'assistant']);
      expect(mockWriteThroughIdentity).toHaveBeenCalledTimes(1);
      expect(queueUpdate).toHaveBeenCalledWith(
        instance.id, instance.status, instance.contextUsage, instance.diffStats,
        undefined, undefined, undefined,
        expect.objectContaining({ providerSessionId: 'codex-thread-1' }),
      );

      // Once the save has settled, later messages publish immediately again.
      emitter.emit('output', createMessage('assistant', 'Next turn.'));
      expect(published).toEqual(['tool_use', 'tool_result', 'assistant', 'complete', 'assistant']);
    });

    it('does not call writeThroughIdentity when the session ID is unchanged', async () => {
      mockWriteThroughIdentity.mockClear();

      const adapter = new FakeAdapter('claude-cli') as unknown as CliAdapter;
      (adapter as unknown as FakeAdapter & { getSessionId(): string }).getSessionId = () => 'session-1';
      adapters.set(instance.id, adapter);
      instance.providerSessionId = 'session-1'; // Same as what adapter returns

      manager.setupAdapterEvents(instance.id, adapter);
      (adapter as unknown as EventEmitter).emit('output', createMessage('assistant', 'hello'));
      await flushOutputHandlers();

      expect(mockWriteThroughIdentity).not.toHaveBeenCalled();
    });
  });
});

/**
 * LT-034: the 80 % context warning injects "your context is at N% capacity,
 * delegate to children" INTO the conversation. For a provider that reports
 * cumulative spend rather than window occupancy, that threshold fires on total
 * tokens billed while the real context is nearly empty — so a false positive
 * actively degrades the run, not just the UI.
 */
describe('LT-034: context warning suppression for aggregate-only providers', () => {
  class OccupancyAdapter extends FakeAdapter {
    constructor(
      private readonly reporting: 'current' | 'aggregate-only',
      private readonly runtime = {
        supportsNativeCompaction: false,
        selfManagedAutoCompaction: false,
      },
    ) {
      super('claude-cli');
    }
    getContextCapabilities() {
      return { occupancyReporting: this.reporting };
    }
    getRuntimeCapabilities() {
      return this.runtime;
    }
  }

  function runWithAdapter(
    reporting: 'current' | 'aggregate-only',
    runtime?: { supportsNativeCompaction: boolean; selfManagedAutoCompaction: boolean },
    percentage = 85,
    source?: 'thread-compacted',
  ): OutputMessage[] {
    const instance = createInstance('busy');
    const adapters = new Map<string, CliAdapter>();
    const manager = new InstanceCommunicationManager({
      getInstance: (id) => (id === instance.id ? instance : undefined),
      getAdapter: (id) => adapters.get(id),
      setAdapter: (id, adapter) => { adapters.set(id, adapter); },
      deleteAdapter: (id) => adapters.delete(id),
      queueUpdate: vi.fn(),
      processOrchestrationOutput: vi.fn(),
      onInterruptedExit: vi.fn().mockResolvedValue(undefined),
      ingestToRLM: vi.fn(),
      ingestToUnifiedMemory: vi.fn(),
      emitProviderRuntimeEvent: vi.fn(),
      captureProviderRuntimeEvent: vi.fn(),
    });

    const adapter = new OccupancyAdapter(reporting, runtime) as unknown as CliAdapter;
    adapters.set(instance.id, adapter);
    const messages: OutputMessage[] = [];
    manager.on('output', (e: { message: OutputMessage }) => messages.push(e.message));
    manager.setupAdapterEvents(instance.id, adapter);

    // 170k of 200k: well past the 80 % threshold on either reading.
    (adapter as unknown as EventEmitter).emit('context', {
      used: 170_000, total: 200_000, percentage, cumulativeTokens: 170_000,
      ...(source ? { source, isEstimated: true } : {}),
    });
    return messages;
  }

  it('does NOT inject a context warning when the number is cumulative spend', () => {
    const warnings = runWithAdapter('aggregate-only')
      .filter((m) => m.metadata?.['contextWarning'] === true);
    expect(warnings).toHaveLength(0);
  });

  it('still injects the warning for a provider that reports real occupancy', () => {
    const warnings = runWithAdapter('current')
      .filter((m) => m.metadata?.['contextWarning'] === true);
    expect(warnings).toHaveLength(1);
    expect(warnings[0].content).toContain('85%');
  });

  it('does not warn from the preserved pre-compaction display estimate', () => {
    const warnings = runWithAdapter('current', undefined, 85, 'thread-compacted')
      .filter((m) => m.metadata?.['contextWarning'] === true);
    expect(warnings).toHaveLength(0);
  });

  it('rounds a fractional percentage to two decimals in the warning', () => {
    const warnings = runWithAdapter('current', undefined, 80.48258513931889)
      .filter((m) => m.metadata?.['contextWarning'] === true);
    expect(warnings).toHaveLength(1);
    expect(warnings[0].content).toContain('Context usage at 80.48% ');
  });

  it('still injects the warning when native compaction exists but is not self-managed', () => {
    const warnings = runWithAdapter('current', {
      supportsNativeCompaction: true,
      selfManagedAutoCompaction: false,
    }).filter((m) => m.metadata?.['contextWarning'] === true);
    expect(warnings).toHaveLength(1);
  });

  it('skips the warning only for adapters that auto-compact internally', () => {
    const warnings = runWithAdapter('current', {
      supportsNativeCompaction: false,
      selfManagedAutoCompaction: true,
    }).filter((m) => m.metadata?.['contextWarning'] === true);
    expect(warnings).toHaveLength(0);
  });
});

describe('LT-004: Codex app-server exit classification', () => {
  // Reproduces the live-test defect at the instance-communication integration
  // level: a resident Codex app-server process dying was logged as "Ignoring
  // per-turn process exit for stateless exec adapter" and skipped recovery
  // entirely, because the exit-time classification read state that the
  // adapter had already reset to its non-resident value. These tests drive a
  // real CodexCliAdapter into app-server mode, crash its app-server
  // connection, and assert the exit handler now takes the unexpected-exit
  // (or interrupted-exit) recovery branch instead of the early
  // stateless-exec-adapter return.
  let instance: Instance;
  let adapters: Map<string, CliAdapter>;
  let queueUpdate: Mock<NonNullable<CommunicationDependencies['queueUpdate']>>;
  let onUnexpectedExit: Mock<NonNullable<CommunicationDependencies['onUnexpectedExit']>>;
  let onInterruptedExit: Mock<NonNullable<CommunicationDependencies['onInterruptedExit']>>;
  let manager: InstanceCommunicationManager;

  function buildInstance(status: Instance['status']): Instance {
    const built = createInstance(status);
    // canAutoRespawn requires conversation worth preserving.
    built.outputBuffer = [createMessage('user', 'do the thing')];
    return built;
  }

  beforeEach(() => {
    adapters = new Map();
    queueUpdate = vi.fn();
    onUnexpectedExit = vi.fn().mockResolvedValue(undefined);
    onInterruptedExit = vi.fn().mockResolvedValue(undefined);
    manager = new InstanceCommunicationManager({
      getInstance: (id) => (id === instance.id ? instance : undefined),
      getAdapter: (id) => adapters.get(id),
      setAdapter: (id, adapter) => adapters.set(id, adapter),
      deleteAdapter: (id) => adapters.delete(id),
      queueUpdate,
      processOrchestrationOutput: vi.fn(),
      onInterruptedExit,
      onUnexpectedExit,
      ingestToRLM: vi.fn(),
      ingestToUnifiedMemory: vi.fn(),
    });
  });

  interface FakeAppServerClient {
    request: ReturnType<typeof vi.fn>;
    exitPromise: Promise<void>;
    getExitError(): Error | null;
    subscribeNotifications: ReturnType<typeof vi.fn>;
  }

  /** Drives a real CodexCliAdapter into app-server mode and returns a
   * `crash()` helper that fails its app-server connection, mirroring what
   * happens when the resident process's verified PID is killed. */
  async function spawnResidentCodexAdapter(): Promise<{
    adapter: CodexCliAdapter;
    crash(error: Error | null): Promise<void>;
  }> {
    const adapter = new CodexCliAdapter();
    let resolveExit!: () => void;
    let exitError: Error | null = null;
    const exitPromise = new Promise<void>((resolve) => {
      resolveExit = resolve;
    });
    const client: FakeAppServerClient = {
      request: vi.fn(async () => ({ threadId: 'thread-lt004-ic' })),
      exitPromise,
      getExitError: () => exitError,
      subscribeNotifications: vi.fn(() => () => undefined),
    };
    vi.spyOn(
      adapter as unknown as { connectAppServer(cwd: string): Promise<unknown> },
      'connectAppServer',
    ).mockResolvedValue(client);

    await (adapter as unknown as { initAppServerMode(): Promise<void> }).initAppServerMode();
    (adapter as unknown as { isSpawned: boolean }).isSpawned = true;
    (adapter as unknown as { useAppServer: boolean }).useAppServer = true;
    expect(adapter.isAppServerMode()).toBe(true);

    return {
      adapter,
      async crash(error) {
        exitError = error;
        resolveExit();
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      },
    };
  }

  it('routes an app-server exit while busy through unexpected-exit recovery instead of the stateless-exec ignore path', async () => {
    instance = buildInstance('busy');
    const { adapter, crash } = await spawnResidentCodexAdapter();
    adapters.set(instance.id, adapter as unknown as CliAdapter);
    manager.setupAdapterEvents(instance.id, adapter as unknown as CliAdapter);

    await crash(new Error('codex app-server crashed'));

    expect(onUnexpectedExit).toHaveBeenCalledWith(instance.id);
    expect(onInterruptedExit).not.toHaveBeenCalled();
    expect(instance.status).toBe('respawning');
  });

  it('routes an app-server exit while idle through unexpected-exit recovery instead of the stateless-exec ignore path', async () => {
    instance = buildInstance('idle');
    const { adapter, crash } = await spawnResidentCodexAdapter();
    adapters.set(instance.id, adapter as unknown as CliAdapter);
    manager.setupAdapterEvents(instance.id, adapter as unknown as CliAdapter);

    await crash(new Error('codex app-server crashed'));

    expect(onUnexpectedExit).toHaveBeenCalledWith(instance.id);
    expect(onInterruptedExit).not.toHaveBeenCalled();
    expect(instance.status).toBe('respawning');
  });

  it('routes an app-server exit through the interrupted-instance recovery path, not the generic unexpected-exit path, when an interrupt is in flight', async () => {
    instance = buildInstance('busy');
    const { adapter, crash } = await spawnResidentCodexAdapter();
    adapters.set(instance.id, adapter as unknown as CliAdapter);
    manager.setupAdapterEvents(instance.id, adapter as unknown as CliAdapter);
    manager.markInterrupted(instance.id);

    await crash(new Error('codex app-server crashed'));

    expect(onInterruptedExit).toHaveBeenCalledWith(instance.id);
    expect(onUnexpectedExit).not.toHaveBeenCalled();
  });
});

describe('LT-023: a suppressed respawn defers and retries instead of dying silently', () => {
  // Reproduces the live-test defect: two CLI crashes inside the 5s
  // recent-respawn suppression window used to leave the instance in a
  // terminal `error` state with no waitReason and nothing scheduled,
  // because the suppression sat in front of the circuit breaker and the
  // normal auto-respawn call was simply never made. These tests drive the
  // exit handler directly and assert the exit is deferred and retried
  // instead of being abandoned.
  let instance: Instance;
  let adapters: Map<string, CliAdapter>;
  let queueUpdate: Mock<NonNullable<CommunicationDependencies['queueUpdate']>>;
  let onUnexpectedExit: Mock<NonNullable<CommunicationDependencies['onUnexpectedExit']>>;
  let manager: InstanceCommunicationManager;

  function buildEligibleInstance(): Instance {
    const built = createInstance('idle');
    // canAutoRespawn / wouldAutoRespawnIfNotRecent require conversation
    // worth preserving.
    built.outputBuffer = [createMessage('user', 'do the thing')];
    // A prior respawn "just" completed — inside the 5s suppression window.
    built.lastRespawnAt = Date.now();
    return built;
  }

  beforeEach(() => {
    vi.useFakeTimers();
    adapters = new Map();
    queueUpdate = vi.fn();
    onUnexpectedExit = vi.fn().mockResolvedValue(undefined);
    instance = buildEligibleInstance();
    manager = new InstanceCommunicationManager({
      getInstance: (id) => (id === instance.id ? instance : undefined),
      getAdapter: (id) => adapters.get(id),
      setAdapter: (id, adapter) => adapters.set(id, adapter),
      deleteAdapter: (id) => adapters.delete(id),
      queueUpdate,
      processOrchestrationOutput: vi.fn(),
      onInterruptedExit: vi.fn().mockResolvedValue(undefined),
      onUnexpectedExit,
      ingestToRLM: vi.fn(),
      ingestToUnifiedMemory: vi.fn(),
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('defers a suppressed exit into a scheduled retry instead of leaving the instance terminal in error', async () => {
    const adapter = new FakeAdapter('claude-cli') as unknown as CliAdapter;
    adapters.set(instance.id, adapter);
    manager.setupAdapterEvents(instance.id, adapter);

    (adapter as unknown as EventEmitter).emit('exit', null, 'SIGKILL');

    // Not left terminal: respawning with a backoff waitReason, not `error`
    // with nothing scheduled.
    expect(instance.status).toBe('respawning');
    expect(onUnexpectedExit).not.toHaveBeenCalled();
    expect(queueUpdate).toHaveBeenCalledWith(
      instance.id,
      'respawning',
      undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
      expect.objectContaining({ kind: 'backoff', retryAt: expect.any(Number) }),
    );

    // Once the suppression window elapses, the deferred retry actually fires
    // — routing through the normal auto-respawn path (and, inside it, the
    // circuit breaker's own backoff ladder).
    await vi.advanceTimersByTimeAsync(5_000);

    expect(onUnexpectedExit).toHaveBeenCalledWith(instance.id);
  });

  it('does not fire the deferred retry if the instance moved on while waiting', async () => {
    const adapter = new FakeAdapter('claude-cli') as unknown as CliAdapter;
    adapters.set(instance.id, adapter);
    manager.setupAdapterEvents(instance.id, adapter);

    (adapter as unknown as EventEmitter).emit('exit', null, 'SIGKILL');
    expect(instance.status).toBe('respawning');

    // Something else (e.g. a deliberate termination) settles the instance
    // before the deferred retry's timer fires.
    instance.status = 'terminated';

    await vi.advanceTimersByTimeAsync(5_000);

    expect(onUnexpectedExit).not.toHaveBeenCalled();
  });

  it('redacts crash-recovery identity when the deferred retry rejects', async () => {
    const replacementAlias = 'deferred-respawn-replacement-fixture-placeholder';
    const sourceAlias = 'deferred-respawn-source-fixture-placeholder';
    instance.sessionId = replacementAlias;
    instance.providerSessionId = replacementAlias;
    instance.historyThreadId = sourceAlias;
    instance.metadata = { continuityRevival: true, reason: 'crash-recovery' };
    onUnexpectedExit.mockRejectedValueOnce(createDiagnosticError(
      `deferred retry failed for ${replacementAlias}`,
      sourceAlias,
      replacementAlias,
    ));
    const adapter = new FakeAdapter('claude-cli') as unknown as CliAdapter;
    adapters.set(instance.id, adapter);
    manager.setupAdapterEvents(instance.id, adapter);
    for (const log of Object.values(communicationLoggerMocks)) log.mockClear();

    (adapter as unknown as EventEmitter).emit('exit', null, 'SIGKILL');
    await vi.advanceTimersByTimeAsync(5_000);

    const observable = JSON.stringify({
      logs: Object.fromEntries(Object.entries(communicationLoggerMocks).map(
        ([level, log]) => [level, log.mock.calls],
      )),
      updates: queueUpdate.mock.calls,
    });
    expect(observable).not.toContain(replacementAlias);
    expect(observable).not.toContain(sourceAlias);
    expect(observable).toContain('[recovery identity omitted]');
    const loggedErrors = communicationLoggerMocks.error.mock.calls
      .flat()
      .filter((value): value is DiagnosticError => value instanceof Error);
    expect(loggedErrors).toEqual([]);
    expect(communicationLoggerMocks.error).toHaveBeenCalledWith('Deferred auto-respawn failed', undefined,
      expect.objectContaining({ errorKind: 'Error', textHash: expect.stringMatching(/^[a-f0-9]{16}$/) }));
  });

  it('still terminates immediately when the restart cap is already exhausted, even inside the suppression window', () => {
    instance.restartCount = 5;
    const adapter = new FakeAdapter('claude-cli') as unknown as CliAdapter;
    adapters.set(instance.id, adapter);
    manager.setupAdapterEvents(instance.id, adapter);

    (adapter as unknown as EventEmitter).emit('exit', null, 'SIGKILL');

    expect(instance.status).toBe('error');
    expect(onUnexpectedExit).not.toHaveBeenCalled();
  });

  it('says in plain words that the process stopped, and keeps the exit facts for Details', () => {
    instance.restartCount = 5;
    const adapter = new FakeAdapter('claude-cli') as unknown as CliAdapter;
    adapters.set(instance.id, adapter);
    manager.setupAdapterEvents(instance.id, adapter);

    (adapter as unknown as EventEmitter).emit('exit', null, 'SIGKILL');

    const update = queueUpdate.mock.calls.find(([, status]) => status === 'error');
    const error = update?.[5] as { code: string; message: string; stack?: string };
    expect(error.code).toBe('SIGNAL_SIGKILL');
    expect(error.message).toContain('Claude stopped before this turn finished.');
    expect(error.message).toContain('Your message and the work above are kept.');
    expect(error.message).not.toMatch(/SIGKILL|exited unexpectedly/);
    expect(error.stack).toBe('Process exited unexpectedly with signal SIGKILL');
  });

  it('says in the transcript that the session could not restart itself when the automatic restart fails', async () => {
    instance.executionLocation = { type: 'remote', nodeId: 'worker-1' };
    instance.lastRespawnAt = undefined; // no recent restart, so the exit is not deferred
    onUnexpectedExit.mockRejectedValue(new Error('Node not connected: worker-1'));
    const adapter = new FakeAdapter('claude-cli') as unknown as CliAdapter;
    adapters.set(instance.id, adapter);
    manager.setupAdapterEvents(instance.id, adapter);

    (adapter as unknown as EventEmitter).emit('exit', 0, null);
    await vi.advanceTimersByTimeAsync(0);
    expect(instance.status).toBe('error');

    const notice = instance.outputBuffer.find((message) => message.metadata?.['source'] === 'exit-recovery-failed');
    expect(notice?.type).toBe('error');
    expect(notice?.content).toMatch(/^This session stopped and could not restart itself\./);
    expect(notice?.metadata?.['errorPresentation']).toMatchObject({ rawDetail: 'Node not connected: worker-1' });
  });

  it('writes the stop into the transcript for a session on another computer, and only for one', () => {
    instance.restartCount = 5;
    instance.executionLocation = { type: 'remote', nodeId: 'worker-1' };
    const adapter = new FakeAdapter('claude-cli') as unknown as CliAdapter;
    adapters.set(instance.id, adapter);
    manager.setupAdapterEvents(instance.id, adapter);

    (adapter as unknown as EventEmitter).emit('exit', null, 'SIGTERM');

    const notice = instance.outputBuffer.find((message) => message.metadata?.['source'] === 'remote-session-exit');
    expect(notice?.type).toBe('error');
    expect(notice?.content).toContain('Claude stopped before this turn finished.');
    expect(notice?.content).not.toMatch(/SIGTERM|exited unexpectedly/);
  });

  it('adds no extra transcript line when a session on this computer stops', () => {
    instance.restartCount = 5;
    const adapter = new FakeAdapter('claude-cli') as unknown as CliAdapter;
    adapters.set(instance.id, adapter);
    manager.setupAdapterEvents(instance.id, adapter);

    (adapter as unknown as EventEmitter).emit('exit', null, 'SIGTERM');

    expect(instance.outputBuffer.some((message) => message.metadata?.['source'] === 'remote-session-exit')).toBe(false);
  });
});

describe('an exit during a recovery respawn defers to the recovery owner', () => {
  // Copilot pogg12k15 (2026-09-28): the respawn's replacement died during its
  // native session/load. This handler settled the exit first — `respawning` is
  // not auto-respawn eligible, so code 0 became a silent `terminated` — which
  // made the owner abort instead of falling back to a fresh session.
  let instance: Instance;
  let adapters: Map<string, CliAdapter>;
  let queueUpdate: Mock<NonNullable<CommunicationDependencies['queueUpdate']>>;
  let onUnexpectedExit: Mock<NonNullable<CommunicationDependencies['onUnexpectedExit']>>;
  let manager: InstanceCommunicationManager;
  let releaseOwnerLock: () => void;

  const flushDeferredExit = () => new Promise<void>((resolve) => setImmediate(resolve));

  beforeEach(async () => {
    _resetSessionMutexForTesting();
    adapters = new Map();
    queueUpdate = vi.fn();
    onUnexpectedExit = vi.fn().mockResolvedValue(undefined);
    instance = createInstance('respawning');
    instance.outputBuffer = [createMessage('user', 'continue')];
    manager = new InstanceCommunicationManager({
      getInstance: (id) => (id === instance.id ? instance : undefined),
      getAdapter: (id) => adapters.get(id),
      setAdapter: (id, adapter) => adapters.set(id, adapter),
      deleteAdapter: (id) => adapters.delete(id),
      queueUpdate,
      processOrchestrationOutput: vi.fn(),
      onInterruptedExit: vi.fn().mockResolvedValue(undefined),
      onUnexpectedExit,
      ingestToRLM: vi.fn(),
      ingestToUnifiedMemory: vi.fn(),
    });
    // The recovery owner (respawnAfterUnexpectedExit / interrupt respawn) holds
    // the session lock across the replacement's spawn.
    releaseOwnerLock = await getSessionMutex().acquire(instance.id, 'respawn-unexpected', { operation: 'respawn' });
  });

  afterEach(() => {
    releaseOwnerLock();
    _resetSessionMutexForTesting();
  });

  function replacementAdapter(): EventEmitter {
    const adapter = new FakeAdapter('copilot-acp');
    adapters.set(instance.id, adapter as unknown as CliAdapter);
    manager.setupAdapterEvents(instance.id, adapter as unknown as CliAdapter);
    return adapter;
  }

  const queuedTerminal = () => queueUpdate.mock.calls.some(([, status]) => status === 'terminated' || status === 'error');

  it('leaves the instance to the owner instead of terminating it', () => {
    const adapter = replacementAdapter();

    adapter.emit('exit', 0, null);

    expect(instance.status).toBe('respawning');
    expect(adapters.get(instance.id)).toBe(adapter);
    expect(queuedTerminal()).toBe(false);
  });

  it('drops the deferred exit once the owner falls back to a new adapter', async () => {
    const doomed = replacementAdapter();
    doomed.emit('exit', 0, null);
    expect(instance.status).toBe('respawning');

    // Owner: resume failed → fresh-session adapter → idle.
    const fallback = replacementAdapter();
    instance.status = 'idle';
    releaseOwnerLock();
    await flushDeferredExit();

    expect(instance.status).toBe('idle');
    expect(adapters.get(instance.id)).toBe(fallback);
    expect(onUnexpectedExit).not.toHaveBeenCalled();
    expect(queuedTerminal()).toBe(false);
  });

  it('does not overwrite a state the owner already settled', async () => {
    replacementAdapter().emit('exit', 0, null);
    expect(instance.status).toBe('respawning');

    // Owner's own terminal handling (auto-respawn failed → error).
    instance.status = 'error';
    releaseOwnerLock();
    await flushDeferredExit();

    expect(instance.status).toBe('error');
    expect(onUnexpectedExit).not.toHaveBeenCalled();
    expect(queuedTerminal()).toBe(false);
  });

  it('handles the exit normally once the owner finishes with the dead adapter still current', async () => {
    replacementAdapter().emit('exit', 0, null);

    // Owner reported success (e.g. the process died after spawn resolved).
    instance.status = 'idle';
    releaseOwnerLock();
    await flushDeferredExit();

    expect(instance.status).toBe('respawning');
    expect(onUnexpectedExit).toHaveBeenCalledWith(instance.id);
  });

  it('still settles immediately when no recovery owner holds the lock', () => {
    releaseOwnerLock();
    const adapter = replacementAdapter();

    adapter.emit('exit', 0, null);

    expect(instance.status).toBe('terminated');
  });
});

describe('tool result deduplication', () => {
  let comm: InstanceCommunicationManager;

  beforeEach(() => {
    comm = new InstanceCommunicationManager({
      getInstance: (id) => (id === 'instance-1' ? createInstance() : undefined),
      getAdapter: () => undefined,
      setAdapter: vi.fn(),
      deleteAdapter: vi.fn(),
      queueUpdate: vi.fn(),
      processOrchestrationOutput: vi.fn(),
      onInterruptedExit: vi.fn().mockResolvedValue(undefined),
      ingestToRLM: vi.fn(),
      ingestToUnifiedMemory: vi.fn(),
    });
  });

  it('skips duplicate tool_result with same tool_use_id', () => {
    const instance = createInstance();
    const toolUseId = 'tool-use-123';

    const first = createMessage('tool_result', 'result content', {
      metadata: { tool_use_id: toolUseId, is_error: false },
    });
    const duplicate = createMessage('tool_result', 'result content', {
      metadata: { tool_use_id: toolUseId, is_error: false },
    });

    comm.addToOutputBuffer(instance, first);
    comm.addToOutputBuffer(instance, duplicate);

    const toolResults = instance.outputBuffer.filter(m => m.type === 'tool_result');
    expect(toolResults).toHaveLength(1);
  });

  it('allows tool_result without tool_use_id', () => {
    const instance = createInstance();

    const msg = createMessage('tool_result', 'system result', {
      metadata: {},
    });

    comm.addToOutputBuffer(instance, msg);
    comm.addToOutputBuffer(instance, { ...msg, id: 'different-id' });

    const toolResults = instance.outputBuffer.filter(m => m.type === 'tool_result');
    expect(toolResults).toHaveLength(2);
  });

  it('allows different tool_use_ids', () => {
    const instance = createInstance();

    const msg1 = createMessage('tool_result', 'result 1', {
      metadata: { tool_use_id: 'id-1', is_error: false },
    });
    const msg2 = createMessage('tool_result', 'result 2', {
      metadata: { tool_use_id: 'id-2', is_error: false },
    });

    comm.addToOutputBuffer(instance, msg1);
    comm.addToOutputBuffer(instance, msg2);

    const toolResults = instance.outputBuffer.filter(m => m.type === 'tool_result');
    expect(toolResults).toHaveLength(2);
  });
});

describe('conversation-aware rewind points', () => {
  let instance: Instance;
  let adapters: Map<string, CliAdapter>;
  let snapshotSpy: Mock<NonNullable<CommunicationDependencies['createSnapshot']>>;
  let comm: InstanceCommunicationManager;

  beforeEach(() => {
    instance = createInstance();
    adapters = new Map();
    snapshotSpy = vi.fn();

    comm = new InstanceCommunicationManager({
      getInstance: (id) => (id === instance.id ? instance : undefined),
      getAdapter: (id) => adapters.get(id),
      setAdapter: (id, adapter) => { adapters.set(id, adapter); },
      deleteAdapter: (id) => adapters.delete(id),
      queueUpdate: vi.fn(),
      processOrchestrationOutput: vi.fn(),
      onInterruptedExit: vi.fn().mockResolvedValue(undefined),
      ingestToRLM: vi.fn(),
      ingestToUnifiedMemory: vi.fn(),
      createSnapshot: snapshotSpy,
    });
  });

  it('hard checkpoint on sendInput', async () => {
    const adapter = new FakeAdapter('claude-cli') as unknown as CliAdapter;
    adapters.set(instance.id, adapter);

    await comm.sendInput(instance.id, 'fix the bug');

    expect(snapshotSpy).toHaveBeenCalledTimes(1);
    const [calledId, calledName, calledDesc, calledTrigger] = snapshotSpy.mock.calls[0];
    expect(calledId).toBe(instance.id);
    expect(calledName).toMatch(/^Before:/);
    expect(calledDesc).toBeUndefined();
    expect(calledTrigger).toBe('checkpoint');
  });

  it('adds an ultrathink turn hint for Claude while plan mode is planning', async () => {
    const adapter = new FakeAdapter('claude-cli') as unknown as CliAdapter;
    adapters.set(instance.id, adapter);
    instance.planMode = {
      enabled: true,
      state: 'planning',
    };

    await comm.sendInput(instance.id, 'draft the implementation plan');

    expect(adapter.sendInput).toHaveBeenCalledWith(
      'ultrathink\n\ndraft the implementation plan',
      undefined,
    );
  });

  it('soft checkpoint after 6+ autonomous tool results', () => {
    // Add 7 tool_result messages without any user input
    for (let i = 0; i < 7; i++) {
      comm.addToOutputBuffer(instance, createMessage('tool_result', `result ${i}`, {
        metadata: { tool_use_id: `id-${i}`, name: 'Read' },
      }));
    }

    // Checkpoint fires at count 6 (count > 5), counter resets, count 7 won't re-trigger
    expect(snapshotSpy).toHaveBeenCalledTimes(1);
    const [, , , calledTrigger] = snapshotSpy.mock.calls[0];
    expect(calledTrigger).toBe('auto');
  });

  it('counter resets on user input', async () => {
    const adapter = new FakeAdapter('claude-cli') as unknown as CliAdapter;
    adapters.set(instance.id, adapter);

    // Add 4 tool results (below threshold of 5)
    for (let i = 0; i < 4; i++) {
      comm.addToOutputBuffer(instance, createMessage('tool_result', `result ${i}`, {
        metadata: { tool_use_id: `pre-${i}`, name: 'Read' },
      }));
    }

    // User input resets the counter
    await comm.sendInput(instance.id, 'continue please');
    snapshotSpy.mockClear(); // Clear the hard checkpoint call

    // Add 4 more tool results — counter starts fresh, never exceeds 5
    for (let i = 0; i < 4; i++) {
      comm.addToOutputBuffer(instance, createMessage('tool_result', `result ${i}`, {
        metadata: { tool_use_id: `post-${i}`, name: 'Write' },
      }));
    }

    // No soft checkpoint should have been created
    expect(snapshotSpy).not.toHaveBeenCalled();
  });
});

describe('SessionAdmissionService observability on the user send path (Phase A)', () => {
  let instance: Instance;
  let adapters: Map<string, CliAdapter>;
  let comm: InstanceCommunicationManager;

  beforeEach(() => {
    admissionMocks.recordUserSend.mockReset();
    admissionMocks.recordUserSend.mockReturnValue({ admissionId: 'adm-default' });
    admissionMocks.markDelivered.mockClear();
    admissionMocks.markFailed.mockClear();

    instance = createInstance();
    adapters = new Map();

    comm = new InstanceCommunicationManager({
      getInstance: (id) => (id === instance.id ? instance : undefined),
      getAdapter: (id) => adapters.get(id),
      setAdapter: (id, adapter) => { adapters.set(id, adapter); },
      deleteAdapter: (id) => adapters.delete(id),
      queueUpdate: vi.fn(),
      processOrchestrationOutput: vi.fn(),
      onInterruptedExit: vi.fn().mockResolvedValue(undefined),
      ingestToRLM: vi.fn(),
      ingestToUnifiedMemory: vi.fn(),
    });
  });

  it('records the send before dispatch and marks it delivered on success', async () => {
    const adapter = new FakeAdapter('claude-cli') as unknown as CliAdapter;
    adapters.set(instance.id, adapter);

    await comm.sendInput(instance.id, 'fix the bug');

    expect(admissionMocks.recordUserSend).toHaveBeenCalledWith(
      instance.id, 'fix the bug', undefined, undefined,
    );
    expect(admissionMocks.markDelivered).toHaveBeenCalledWith('adm-default');
    expect(admissionMocks.markFailed).not.toHaveBeenCalled();
  });

  it('carries the durable queue identity while delivering the enriched provider prompt', async () => {
    const adapter = new FakeAdapter('claude-cli') as unknown as CliAdapter;
    adapters.set(instance.id, adapter);
    await comm.sendInput(instance.id, 'original question', undefined, 'retrieved context', { queuedAdmissionId: 'queued-original' });
    expect(adapter.sendInput).toHaveBeenCalledWith('retrieved context\n\noriginal question', undefined);
    expect(admissionMocks.recordUserSend).toHaveBeenCalledWith(
      instance.id, 'retrieved context\n\noriginal question', undefined, 'retrieved context', 'queued-original',
    );
    expect(admissionMocks.recordUserSend.mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(adapter.sendInput).mock.invocationCallOrder[0]);
  });

  it('rejects provider dispatch if the durable queued admission can no longer be claimed', async () => {
    admissionMocks.recordUserSend.mockImplementationOnce(() => { throw new Error('Queued message is no longer available for delivery'); });
    const adapter = new FakeAdapter('claude-cli') as unknown as CliAdapter;
    adapters.set(instance.id, adapter);
    await expect(comm.sendInput(instance.id, 'question', undefined, null, { queuedAdmissionId: 'cancelled-row' })).rejects.toThrow('no longer available');
    expect(adapter.sendInput).not.toHaveBeenCalled();
    expect(admissionMocks.markDelivered).not.toHaveBeenCalled();
    expect(admissionMocks.markFailed).not.toHaveBeenCalled();
  });

  it('marks the admission failed (without swallowing the original error) when the adapter send rejects', async () => {
    const adapter = new FakeAdapter('claude-cli') as unknown as CliAdapter;
    vi.mocked(adapter.sendInput).mockRejectedValue(new Error('adapter exploded'));
    adapters.set(instance.id, adapter);

    await expect(comm.sendInput(instance.id, 'fix the bug')).rejects.toThrow('adapter exploded');

    expect(admissionMocks.markFailed).toHaveBeenCalledWith('adm-default', 'adapter exploded');
    expect(admissionMocks.markDelivered).not.toHaveBeenCalled();
  });

  it('does not break the send when recordUserSend returns null (store unavailable)', async () => {
    admissionMocks.recordUserSend.mockReturnValue(null);
    const adapter = new FakeAdapter('claude-cli') as unknown as CliAdapter;
    adapters.set(instance.id, adapter);

    await comm.sendInput(instance.id, 'fix the bug');

    expect(adapter.sendInput).toHaveBeenCalledWith('fix the bug', undefined);
    expect(admissionMocks.markDelivered).not.toHaveBeenCalled();
    expect(admissionMocks.markFailed).not.toHaveBeenCalled();
  });
});

describe('budget gate', () => {
  let instance: Instance;
  let adapters: Map<string, CliAdapter>;
  let queueUpdate: Mock<NonNullable<CommunicationDependencies['queueUpdate']>>;
  let comm: InstanceCommunicationManager;
  let adapter: FakeAdapter;
  let createSnapshot: Mock<NonNullable<CommunicationDependencies['createSnapshot']>>;

  function build(overrides: { used: number; total: number }): void {
    instance = createInstance();
    instance.contextUsage = { used: overrides.used, total: overrides.total, percentage: 0 };
    adapters = new Map();
    queueUpdate = vi.fn();
    createSnapshot = vi.fn();
    adapter = new FakeAdapter('claude-cli');
    adapters.set(instance.id, adapter as unknown as CliAdapter);

    // Real TokenBudgetTracker with matching default budget
    const tracker = new TokenBudgetTracker({ totalBudget: overrides.total });

    comm = new InstanceCommunicationManager({
      getInstance: (id) => (id === instance.id ? instance : undefined),
      getAdapter: (id) => adapters.get(id),
      setAdapter: (id, a) => { adapters.set(id, a); },
      deleteAdapter: (id) => adapters.delete(id),
      queueUpdate,
      processOrchestrationOutput: vi.fn(),
      onInterruptedExit: vi.fn().mockResolvedValue(undefined),
      ingestToRLM: vi.fn(),
      ingestToUnifiedMemory: vi.fn(),
      getBudgetTracker: () => tracker,
      getContextUsage: () => instance.contextUsage,
      createSnapshot,
    });
  }

  it('silently sends user-typed input when context is 90%+ full (no visible message)', async () => {
    build({ used: 180_000, total: 200_000 });

    await comm.sendInput(instance.id, 'user says this after getting stuck');

    // No user-visible budget-gate system message
    const budgetMessages = instance.outputBuffer.filter(
      m => m.type === 'system' && /budget|90%|Sending anyway|budget limit/i.test(m.content)
    );
    expect(budgetMessages.length).toBe(0);

    // Adapter was still called (message delivered)
    expect(adapter.sendInput).toHaveBeenCalledTimes(1);
  });

  it('warns visibly when a no-compaction/no-continuation-guarantee adapter (e.g. copilot-acp) hits budget', async () => {
    instance = createInstance();
    instance.contextUsage = { used: 1_657_507, total: 200_000, percentage: 0 };
    adapters = new Map();
    queueUpdate = vi.fn();
    createSnapshot = vi.fn();
    const acpAdapter = new AcpCliAdapter({
      adapterName: 'copilot-acp',
      command: process.execPath,
      workingDirectory: '/tmp',
      contextCapabilityProfile: 'copilot-acp',
    });
    vi.spyOn(acpAdapter, 'sendInput').mockResolvedValue(undefined);
    adapters.set(instance.id, acpAdapter as unknown as CliAdapter);

    const tracker = new TokenBudgetTracker({ totalBudget: 200_000 });
    comm = new InstanceCommunicationManager({
      getInstance: (id) => (id === instance.id ? instance : undefined),
      getAdapter: (id) => adapters.get(id),
      setAdapter: (id, a) => { adapters.set(id, a); },
      deleteAdapter: (id) => adapters.delete(id),
      queueUpdate,
      processOrchestrationOutput: vi.fn(),
      onInterruptedExit: vi.fn().mockResolvedValue(undefined),
      ingestToRLM: vi.fn(),
      ingestToUnifiedMemory: vi.fn(),
      getBudgetTracker: () => tracker,
      getContextUsage: () => instance.contextUsage,
      createSnapshot,
    });

    await comm.sendInput(instance.id, 'please continue until everything is fully implemented');

    const budgetMessages = instance.outputBuffer.filter(
      m => m.type === 'system' && /critically high|cannot compact|same session thread/i.test(m.content)
    );
    expect(budgetMessages.length).toBe(1);
    expect(acpAdapter.sendInput).toHaveBeenCalledTimes(1);
  });

  it('hard-blocks auto-continuations silently when context is 90%+ full', async () => {
    build({ used: 180_000, total: 200_000 });

    await comm.sendInput(instance.id, '[auto] continue', undefined, undefined, { autoContinuation: true });

    // No user-visible budget-gate system message — hard-block is silent now
    const budgetMessages = instance.outputBuffer.filter(
      m => m.type === 'system' && /budget limit reached/i.test(m.content)
    );
    expect(budgetMessages.length).toBe(0);

    // Adapter was NOT called
    expect(adapter.sendInput).not.toHaveBeenCalled();

    // UI was unstuck via queueUpdate('idle', ...)
    const idleCall = queueUpdate.mock.calls.find(call => call[1] === 'idle');
    expect(idleCall).toBeDefined();
  });

  it('sends an arrived email when context is 90%+ full, because it is one message the session asked for', async () => {
    build({ used: 184_000, total: 200_000 });

    await comm.sendInput(instance.id, 'An email you were waiting for has arrived.', undefined, undefined, { autoContinuation: true, internalSource: 'mail-match' });

    expect(adapter.sendInput).toHaveBeenCalledTimes(1);
  });

  it('keeps queued continuity and prior send state when the auto-continuation budget gate blocks', async () => {
    build({ used: 50_000, total: 200_000 });
    await comm.sendInput(instance.id, 'original user turn');
    const internal = comm as unknown as {
      overflow: { getLastSent(id: string): { message: string } | undefined };
    };

    comm.queueContinuityPreamble(instance.id, 'queued late context');
    instance.contextUsage = { used: 180_000, total: 200_000, percentage: 90 };
    await comm.sendInput(
      instance.id,
      'automated nudge',
      undefined,
      undefined,
      { autoContinuation: true },
    );

    expect(adapter.sendInput).toHaveBeenCalledTimes(1);
    expect(createSnapshot).toHaveBeenCalledTimes(1);
    expect(internal.overflow.getLastSent(instance.id)?.message).toBe('original user turn');

    instance.contextUsage = { used: 50_000, total: 200_000, percentage: 25 };
    await comm.sendInput(instance.id, 'new human turn');
    expect(adapter.sendInput).toHaveBeenLastCalledWith(
      'queued late context\n\nnew human turn',
      undefined,
    );
  });

  it('passes through normally when context is well under 90%', async () => {
    build({ used: 50_000, total: 200_000 });

    await comm.sendInput(instance.id, 'hello');

    const systemMessages = instance.outputBuffer.filter(m => m.type === 'system');
    expect(systemMessages).toHaveLength(0);
    expect(adapter.sendInput).toHaveBeenCalledTimes(1);
  });
});

// ── A5/A6 generation fence ────────────────────────────────────────────────────

describe('sendInput generation fence (A5/A6)', () => {
  it('sends to adapter B (not A) when adapter is swapped during respawn wait', async () => {
    const instance = createInstance('interrupting');
    const adapters = new Map<string, CliAdapter>();
    const adapterA = new FakeAdapter('claude-cli');
    const adapterB = new FakeAdapter('claude-cli');
    adapters.set(instance.id, adapterA as unknown as CliAdapter);
    instance.adapterGeneration = 1;

    // Deferred respawnPromise: resolves when we call `resolve()`
    let resolveRespawn!: () => void;
    instance.respawnPromise = new Promise<void>((r) => { resolveRespawn = r; });

    const comm = new InstanceCommunicationManager({
      getInstance: (id) => (id === instance.id ? instance : undefined),
      getAdapter: (id) => adapters.get(id),
      setAdapter: (id, a) => adapters.set(id, a),
      deleteAdapter: (id) => adapters.delete(id),
      queueUpdate: vi.fn(),
      processOrchestrationOutput: vi.fn(),
      onInterruptedExit: vi.fn().mockResolvedValue(undefined),
      ingestToRLM: vi.fn(),
      ingestToUnifiedMemory: vi.fn(),
    });

    // Start sendInput — it will wait on respawnPromise (instance is 'interrupting')
    const sendPromise = comm.sendInput(instance.id, 'hello after respawn');

    // Simulate respawn: swap in adapter B, bump generation, flip to idle, resolve promise
    await Promise.resolve(); // yield so sendInput enters the respawn wait
    adapters.set(instance.id, adapterB as unknown as CliAdapter);
    instance.adapterGeneration = 2;
    instance.status = 'idle';
    instance.respawnPromise = undefined;
    resolveRespawn();

    await sendPromise;

    expect(adapterA.sendInput).not.toHaveBeenCalled();
    expect(adapterB.sendInput).toHaveBeenCalledWith('hello after respawn', undefined);
  });
});

// ── Provider-limit park on thrown sendInput errors (2026-07-11 park-fix) ─────

describe('provider-limit park on thrown sendInput errors', () => {
  const LIVE_INCIDENT_MESSAGE =
    "You've hit your usage limit. Visit https://chatgpt.com/codex/settings/usage to purchase more credits or "
    + 'try again at 5:01 PM. - [codex_error_info: usageLimitExceeded]';

  let instance: Instance;
  let adapters: Map<string, CliAdapter>;
  let queueUpdate: Mock<NonNullable<CommunicationDependencies['queueUpdate']>>;
  let onToolStateChange: Mock<NonNullable<CommunicationDependencies['onToolStateChange']>>;

  beforeEach(() => {
    instance = createInstance();
    adapters = new Map();
    queueUpdate = vi.fn();
    onToolStateChange = vi.fn();
  });

  function createManager(
    onProviderLimitTurn: Mock<NonNullable<CommunicationDependencies['onProviderLimitTurn']>>,
    transitionState?: Mock<NonNullable<CommunicationDependencies['transitionState']>>,
  ): InstanceCommunicationManager {
    return new InstanceCommunicationManager({
      getInstance: (id) => (id === instance.id ? instance : undefined),
      getAdapter: (id) => adapters.get(id),
      setAdapter: (id, adapter) => { adapters.set(id, adapter); },
      deleteAdapter: (id) => adapters.delete(id),
      transitionState,
      queueUpdate,
      processOrchestrationOutput: vi.fn(),
      onInterruptedExit: vi.fn().mockResolvedValue(undefined),
      ingestToRLM: vi.fn(),
      ingestToUnifiedMemory: vi.fn(),
      onToolStateChange,
      onProviderLimitTurn,
    });
  }

  it('parks (no rethrow, instance ends idle) when sendInput rejects with a usage-limit error', async () => {
    const adapter = new FakeAdapter('codex-cli');
    adapter.sendInput.mockRejectedValue(new Error(LIVE_INCIDENT_MESSAGE));
    adapters.set(instance.id, adapter as unknown as CliAdapter);
    instance.status = 'busy';

    const transitionState = vi.fn((inst: Instance, status) => { inst.status = status; });
    const onProviderLimitTurn = vi.fn().mockReturnValue('parked');
    const manager = createManager(onProviderLimitTurn, transitionState);

    await expect(manager.sendInput(instance.id, 'keep going')).resolves.toBeUndefined();

    expect(onProviderLimitTurn).toHaveBeenCalledTimes(1);
    const call = onProviderLimitTurn.mock.calls[0][0];
    expect(call.instanceId).toBe(instance.id);
    expect(call.resetAtHint).not.toBeNull();
    expect(call.resumePrompt).toBe('keep going');

    expect(transitionState).toHaveBeenCalledWith(instance, 'idle');
    expect(instance.status).toBe('idle');
    expect(onToolStateChange).toHaveBeenCalledWith(instance.id, 'idle');
    expect(
      instance.outputBuffer.some(
        (m) => m.type === 'system' && m.metadata?.['providerLimitParked'] === true,
      ),
    ).toBe(true);
  });

  // The runner waits one tick after a turn's error before it judges a usage limit (settleTurnEndedOnLimit).
  it('starts usage-limit handling in the same task as the adapter error event it follows', async () => {
    const adapter = new FakeAdapter('claude-cli');
    adapters.set(instance.id, adapter as unknown as CliAdapter);
    instance.status = 'busy';
    const onProviderLimitTurn = vi.fn().mockReturnValue('switching-account');
    const handledBeforeNextTick: number[] = [];
    const manager = new InstanceCommunicationManager({
      getInstance: (id) => (id === instance.id ? instance : undefined),
      getAdapter: (id) => adapters.get(id),
      setAdapter: (id, adapter) => { adapters.set(id, adapter); },
      deleteAdapter: (id) => adapters.delete(id),
      transitionState: vi.fn((inst: Instance, status) => { inst.status = status; }),
      queueUpdate,
      processOrchestrationOutput: vi.fn(),
      onInterruptedExit: vi.fn().mockResolvedValue(undefined),
      ingestToRLM: vi.fn(),
      ingestToUnifiedMemory: vi.fn(),
      onToolStateChange,
      onProviderLimitTurn,
      emitProviderRuntimeEvent: (_id, event) => {
        if (event.kind === 'error' && !event.recoverable) setImmediate(() => handledBeforeNextTick.push(onProviderLimitTurn.mock.calls.length));
      },
    });

    manager.setupAdapterEvents(instance.id, adapter as unknown as CliAdapter);
    (adapter as unknown as EventEmitter).emit('error', new Error("API Error: You've hit your 5-hour limit · resets 11pm (Europe/Athens)"));
    await vi.waitFor(() => expect(handledBeforeNextTick).toHaveLength(1));

    expect(handledBeforeNextTick).toEqual([1]);
  });

  it('routes a direct-to-adapter turn (the initial prompt) through the park funnel with that prompt', () => {
    const adapter = new FakeAdapter('codex-cli');
    instance.status = 'busy';
    const transitionState = vi.fn((inst: Instance, status) => { inst.status = status; });
    const onProviderLimitTurn = vi.fn().mockReturnValue('switching-account');
    const manager = createManager(onProviderLimitTurn, transitionState);

    const handled = manager.providerLimitGateForDirectTurn.handleSendError(
      instance,
      adapter as unknown as CliAdapter,
      new Error(LIVE_INCIDENT_MESSAGE),
      'run the daily workflow',
    );

    expect(handled).toBe(true);
    expect(onProviderLimitTurn.mock.calls[0][0]).toMatchObject({
      instanceId: instance.id,
      resumePrompt: 'run the daily workflow',
    });
    expect(instance.status).toBe('idle');
    expect(instance.outputBuffer.some((m) => m.metadata?.['accountFailover'] === true)).toBe(true);
    // A non-limit error is left to the caller's normal failure handling.
    expect(manager.providerLimitGateForDirectTurn.handleSendError(
      instance, adapter as unknown as CliAdapter, new Error('app-server dropped'), 'run the daily workflow',
    )).toBe(false);
  });

  it('lets a direct-to-adapter turn through when the known-limit preflight throws', () => {
    const manager = new InstanceCommunicationManager({
      getInstance: (id) => (id === instance.id ? instance : undefined),
      getAdapter: (id) => adapters.get(id),
      setAdapter: (id, nextAdapter) => adapters.set(id, nextAdapter),
      deleteAdapter: (id) => adapters.delete(id),
      queueUpdate,
      processOrchestrationOutput: vi.fn(),
      onInterruptedExit: vi.fn().mockResolvedValue(undefined),
      ingestToRLM: vi.fn(),
      ingestToUnifiedMemory: vi.fn(),
      checkKnownProviderLimitBeforeSend: vi.fn(() => { throw new Error('ledger unavailable'); }),
    });

    expect(manager.providerLimitGateForDirectTurn.holdBeforeSend(instance, 'run the daily workflow')).toBe(false);
  });

  it.each(['held', 'clear', 'unreadable'] as const)('keeps queued prompt ownership in admission when its provider limit is %s', async state => {
    const adapter = new FakeAdapter('claude-cli');
    adapters.set(instance.id, adapter as unknown as CliAdapter);
    const hold = vi.spyOn(getInstanceProviderLimitHandler(), 'holdAutomatedTurn');
    if (state === 'unreadable') hold.mockImplementation(() => { throw new Error('ledger unreadable'); });
    else hold.mockReturnValue(state === 'held');
    const checkKnownProviderLimitBeforeSend = vi.fn().mockReturnValue('parked');
    const manager = new InstanceCommunicationManager({
      getInstance: id => id === instance.id ? instance : undefined,
      getAdapter: id => adapters.get(id), setAdapter: (id, next) => adapters.set(id, next),
      deleteAdapter: id => adapters.delete(id), queueUpdate,
      processOrchestrationOutput: vi.fn(), onInterruptedExit: vi.fn().mockResolvedValue(undefined),
      ingestToRLM: vi.fn(), ingestToUnifiedMemory: vi.fn(), checkKnownProviderLimitBeforeSend,
    });
    admissionMocks.recordUserSend.mockReset().mockReturnValue({ admissionId: 'queued-limit-row' });
    admissionMocks.markDelivered.mockClear();
    try {
      const sending = manager.sendInput(instance.id, 'new queued question', undefined, null, { queuedAdmissionId: 'queued-limit-row' });
      if (state === 'held') {
        await expect(sending).rejects.toThrow('Queued input is waiting for the provider limit');
        expect(adapter.sendInput).not.toHaveBeenCalled();
        expect(admissionMocks.recordUserSend).not.toHaveBeenCalled();
        expect(admissionMocks.markDelivered).not.toHaveBeenCalled();
      } else {
        await sending;
        expect(adapter.sendInput).toHaveBeenCalledOnce();
        expect(admissionMocks.markDelivered).toHaveBeenCalledWith('queued-limit-row');
      }
      expect(hold).toHaveBeenCalledExactlyOnceWith(instance.id);
      expect(checkKnownProviderLimitBeforeSend).not.toHaveBeenCalled();
    } finally { hold.mockRestore(); }
  });

  it('does not dispatch a turn when the provider-limit preflight parks a known active gate', async () => {
    const adapter = new FakeAdapter('claude-cli');
    adapters.set(instance.id, adapter as unknown as CliAdapter);
    instance.currentModel = 'claude-sonnet-4-5';
    const checkKnownProviderLimitBeforeSend = vi.fn().mockReturnValue('parked');
    const manager = new InstanceCommunicationManager({
      getInstance: (id) => (id === instance.id ? instance : undefined),
      getAdapter: (id) => adapters.get(id),
      setAdapter: (id, nextAdapter) => adapters.set(id, nextAdapter),
      deleteAdapter: (id) => adapters.delete(id),
      queueUpdate,
      processOrchestrationOutput: vi.fn(),
      onInterruptedExit: vi.fn().mockResolvedValue(undefined),
      ingestToRLM: vi.fn(),
      ingestToUnifiedMemory: vi.fn(),
      checkKnownProviderLimitBeforeSend,
    });

    await expect(manager.sendInput(instance.id, 'continue the task')).resolves.toBeUndefined();

    expect(checkKnownProviderLimitBeforeSend).toHaveBeenCalledWith({
      instanceId: instance.id,
      provider: 'claude',
      model: 'claude-sonnet-4-5',
      prompt: 'continue the task',
      resumeTurn: { message: 'continue the task', attachments: undefined, contextBlock: undefined,
        internalSource: undefined, inputMessageId: undefined, inputContextDelivery: undefined },
    });
    expect(adapter.sendInput).not.toHaveBeenCalled();
  });

  it('does not dispatch a turn while the preflight moves the session to another account', async () => {
    const adapter = new FakeAdapter('claude-cli');
    adapters.set(instance.id, adapter as unknown as CliAdapter);
    const checkKnownProviderLimitBeforeSend = vi.fn().mockReturnValue('switching-account');
    const manager = new InstanceCommunicationManager({
      getInstance: (id) => (id === instance.id ? instance : undefined),
      getAdapter: (id) => adapters.get(id),
      setAdapter: (id, nextAdapter) => adapters.set(id, nextAdapter),
      deleteAdapter: (id) => adapters.delete(id),
      queueUpdate,
      processOrchestrationOutput: vi.fn(),
      onInterruptedExit: vi.fn().mockResolvedValue(undefined),
      ingestToRLM: vi.fn(),
      ingestToUnifiedMemory: vi.fn(),
      checkKnownProviderLimitBeforeSend,
    });

    await expect(manager.sendInput(instance.id, 'continue the task')).resolves.toBeUndefined();

    // The account switch re-sends this turn itself; dispatching it here as well would send it twice.
    expect(adapter.sendInput).not.toHaveBeenCalled();
  });

  it('credits late notes once only after successful send and isolates bookkeeping exceptions', async () => {
    const adapter = new FakeAdapter('claude-cli');
    adapters.set(instance.id, adapter as unknown as CliAdapter);
    const manager = createManager(vi.fn().mockReturnValue('skipped'));
    const delivered: InstanceInputContextDeliveredEvent[] = [];
    manager.on('input-context-delivered', (event: InstanceInputContextDeliveredEvent) => delivered.push(event));
    manager.queueContinuityPreamble(instance.id, 'Late retrieved note', { userOnly: true, retrievedContextTokens: 120 });
    const controller = new AbortController(); controller.abort();
    await expect(manager.sendInput(instance.id, 'Continue', undefined, null,
      { inputMessageId: 'original-user', signal: controller.signal })).rejects.toThrow('cancelled');
    expect(delivered).toEqual([]);
    await manager.sendInput(instance.id, 'Continue', undefined, null, { inputMessageId: 'original-user' });
    expect(adapter.sendInput).toHaveBeenCalledWith('Late retrieved note\n\nContinue', undefined);
    expect(delivered).toEqual([expect.objectContaining({ messageId: 'original-user', tokens: 120 })]);
    await manager.sendInput(instance.id, 'Next', undefined, null, { inputMessageId: 'next-user' });
    expect(delivered).toHaveLength(1);
    manager.on('input-context-delivered', () => { throw new Error('Synthetic UI bookkeeping rejection'); });
    manager.queueContinuityPreamble(instance.id, 'Another note', { userOnly: true, retrievedContextTokens: 80 });
    await expect(manager.sendInput(instance.id, 'Inspect', undefined, null, { inputMessageId: 'another-user' })).resolves.toBeUndefined();
    expect(adapter.sendInput).toHaveBeenCalledTimes(3);
  });

  it('preserves queued continuity context when the provider-limit preflight parks a turn', async () => {
    const adapter = new FakeAdapter('claude-cli');
    adapters.set(instance.id, adapter as unknown as CliAdapter);
    const checkKnownProviderLimitBeforeSend = vi.fn()
      .mockReturnValueOnce('parked')
      .mockReturnValueOnce('skipped');
    const manager = new InstanceCommunicationManager({
      getInstance: (id) => (id === instance.id ? instance : undefined),
      getAdapter: (id) => adapters.get(id),
      setAdapter: (id, nextAdapter) => adapters.set(id, nextAdapter),
      deleteAdapter: (id) => adapters.delete(id),
      queueUpdate,
      processOrchestrationOutput: vi.fn(),
      onInterruptedExit: vi.fn().mockResolvedValue(undefined),
      ingestToRLM: vi.fn(),
      ingestToUnifiedMemory: vi.fn(),
      checkKnownProviderLimitBeforeSend,
    });
    manager.queueContinuityPreamble(instance.id, 'Prior context that must survive the park.');

    await manager.sendInput(instance.id, 'continue the task');
    await manager.sendInput(instance.id, 'continue the task');

    expect(adapter.sendInput).toHaveBeenCalledWith(
      'Prior context that must survive the park.\n\ncontinue the task',
      undefined,
    );
  });

  // Session xwgiekaw5: after an account switch the condensed history went out
  // as its own turn, "try again" interrupted it before Codex stored it, and the
  // retry reached Codex alone.
  it('sends held history with the next input until the model replies to it', async () => {
    const adapter = new FakeAdapter('codex-cli');
    adapters.set(instance.id, adapter as unknown as CliAdapter);
    instance.recoveryMethod = 'replay';
    const manager = new InstanceCommunicationManager({
      getInstance: (id) => (id === instance.id ? instance : undefined),
      getAdapter: (id) => adapters.get(id),
      setAdapter: (id, nextAdapter) => adapters.set(id, nextAdapter),
      deleteAdapter: (id) => adapters.delete(id),
      queueUpdate,
      processOrchestrationOutput: vi.fn(),
      onInterruptedExit: vi.fn().mockResolvedValue(undefined),
      ingestToRLM: vi.fn(),
      ingestToUnifiedMemory: vi.fn(),
    });
    manager.setupAdapterEvents(instance.id, adapter as unknown as CliAdapter);
    manager.holdContinuityUntilAnswered(instance.id, 'Condensed history with the original request');

    await manager.sendInput(instance.id, 'try again');
    expect(adapter.sendInput).toHaveBeenLastCalledWith(
      'Condensed history with the original request\n\ntry again',
      undefined,
    );
    expect(instance.recoveryMethod).toBe('replay');

    adapter.emit('output', { id: 'reply-1', type: 'assistant', content: 'Running it now.', timestamp: Date.now() });
    expect(instance.recoveryMethod).toBeUndefined();

    await manager.sendInput(instance.id, 'thanks');
    expect(adapter.sendInput).toHaveBeenLastCalledWith('thanks', undefined);
  });

  it('resends the images held with unanswered history alongside the next input', async () => {
    const adapter = new FakeAdapter('codex-cli');
    adapters.set(instance.id, adapter as unknown as CliAdapter);
    const manager = new InstanceCommunicationManager({
      getInstance: (id) => (id === instance.id ? instance : undefined),
      getAdapter: (id) => adapters.get(id),
      setAdapter: (id, nextAdapter) => adapters.set(id, nextAdapter),
      deleteAdapter: (id) => adapters.delete(id),
      queueUpdate,
      processOrchestrationOutput: vi.fn(),
      onInterruptedExit: vi.fn().mockResolvedValue(undefined),
      ingestToRLM: vi.fn(),
      ingestToUnifiedMemory: vi.fn(),
    });
    const image = { name: 'who.png', type: 'image/png', size: 4, data: 'data:image/png;base64,AAAA' };
    const userFile = { name: 'notes.txt', type: 'text/plain', size: 5, data: 'hello' };
    manager.holdContinuityUntilAnswered(instance.id, 'History that showed who.png', [image]);

    await manager.sendInput(instance.id, 'try again', [userFile]);

    expect(adapter.sendInput).toHaveBeenLastCalledWith('History that showed who.png\n\ntry again', [image, userFile]);
  });

  it('tells the user the conversation is moving accounts when a thrown limit starts a switch', async () => {
    const adapter = new FakeAdapter('codex-cli');
    adapter.sendInput.mockRejectedValue(new Error(LIVE_INCIDENT_MESSAGE));
    adapters.set(instance.id, adapter as unknown as CliAdapter);
    instance.status = 'busy';

    const transitionState = vi.fn((inst: Instance, status) => { inst.status = status; });
    const onProviderLimitTurn = vi.fn().mockReturnValue('switching-account');
    const manager = createManager(onProviderLimitTurn, transitionState);

    await expect(manager.sendInput(instance.id, 'keep going')).resolves.toBeUndefined();

    expect(adapter.sendInput).toHaveBeenCalledTimes(1);
    expect(instance.status).toBe('idle');
    const notes = instance.outputBuffer.filter((m) => m.type === 'system' && m.metadata?.['accountFailover'] === true);
    expect(notes).toHaveLength(1);
    expect(notes[0].content).toContain('No action needed: Harness is moving this conversation to another account.');
    expect(notes[0].content).not.toMatch(/usage limit\.|Moving the conversation/);
    expect(instance.outputBuffer.some((m) => m.metadata?.['providerLimitParked'] === true)).toBe(false);
  });

  it('acknowledges an already-parked send quietly: no duplicate park message, no status change', async () => {
    const adapter = new FakeAdapter('codex-cli');
    adapter.sendInput.mockRejectedValue(new Error(LIVE_INCIDENT_MESSAGE));
    adapters.set(instance.id, adapter as unknown as CliAdapter);
    instance.status = 'idle';

    const transitionState = vi.fn((inst: Instance, status) => { inst.status = status; });
    const onProviderLimitTurn = vi.fn().mockReturnValue('already-parked');
    const manager = createManager(onProviderLimitTurn, transitionState);

    await expect(manager.sendInput(instance.id, 'are you there?')).resolves.toBeUndefined();

    expect(transitionState).not.toHaveBeenCalled();
    expect(instance.status).toBe('idle');
    const parkMessages = instance.outputBuffer.filter(
      (m) => m.type === 'system' && m.metadata?.['providerLimitParked'] === true,
    );
    expect(parkMessages).toHaveLength(1);
    expect(parkMessages[0].metadata?.['alreadyParked']).toBe(true);
    expect(parkMessages[0].content).toContain('Your message was not sent. Press Resume, or send it again once the allowance resets.');
    expect(parkMessages[0].content).not.toMatch(/Still parked|quota window/);
  });

  describe('the one note about a limit', () => {
    const NOON = new Date(2026, 9, 20, 12);
    const FIVE_ONE_PM = new Date(2026, 9, 20, 17, 1).getTime();

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(NOON);
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    const earlierNote = (window: Parameters<typeof usageLimitWindow>[0]): OutputMessage => ({
      id: `seeded-${++msgCounter}`,
      timestamp: window.now,
      type: 'system',
      content: 'An earlier note about the limit.',
      metadata: { [USAGE_LIMIT_WINDOW_KEY]: usageLimitWindow(window) },
    });

    async function refusedSend(outcome: 'parked' | 'already-parked' | 'switching-account', handlerReports?: () => void) {
      const adapter = new FakeAdapter('codex-cli');
      adapter.sendInput.mockRejectedValue(new Error(LIVE_INCIDENT_MESSAGE));
      adapters.set(instance.id, adapter as unknown as CliAdapter);
      instance.status = 'busy';
      const transitionState = vi.fn((inst: Instance, status) => { inst.status = status; });
      const manager = createManager(vi.fn(() => { handlerReports?.(); return outcome; }), transitionState);
      await manager.sendInput(instance.id, 'keep going');
      return { transitionState };
    }

    it('says what the limit handler reported doing, with the reset time, in the shared wording and with the provider\'s words only in Details', async () => {
      await refusedSend('parked', () => {
        reportUsageLimitHandling('claude', { kind: 'parked', autoResume: true, heldMessage: true, metadata: { providerLimitParked: true } });
      });

      const [note] = instance.outputBuffer.filter((m) => m.metadata?.['providerLimitParked'] === true);
      expect(note.content).toBe(
        'Your Claude account has used its current allowance. It resets at 17:01. '
        + 'What to do: Wait for the allowance to reset, or switch account. '
        + 'Your message will be sent again automatically once the allowance resets.',
      );
      expect(note.metadata?.['errorPresentation']).toMatchObject({
        category: 'quota',
        action: 'switch-account',
        rawDetail: expect.stringContaining('hit your usage limit'),
      });
      expect(note.metadata?.[USAGE_LIMIT_WINDOW_KEY]).toMatchObject({ provider: 'claude', account: 'default', resetAt: FIVE_ONE_PM });
      expect(note.content).not.toMatch(/hit your usage limit|chatgpt|Provider limit reached/);
    });

    it('claims only what is certainly true when the handler said nothing about what it did', async () => {
      await refusedSend('parked');

      const [note] = instance.outputBuffer.filter((m) => m.metadata?.['providerLimitParked'] === true);
      expect(note.content).toContain('Your message was not sent. Press Resume, or send it again once the allowance resets.');
      expect(note.content).not.toContain('automatically');
    });

    it.each(['parked', 'already-parked', 'switching-account'] as const)(
      'adds nothing when the transcript already holds the note for this window (%s), and still settles the session',
      async (outcome) => {
        instance.outputBuffer.push(earlierNote({ provider: 'claude', resetAt: FIVE_ONE_PM, now: NOON.getTime() - 10 * 60_000 }));

        const { transitionState } = await refusedSend(outcome);

        expect(instance.outputBuffer).toHaveLength(1);
        if (outcome === 'already-parked') expect(transitionState).not.toHaveBeenCalled();
        else expect(transitionState).toHaveBeenCalledWith(instance, 'idle');
      },
    );

    it('treats a note written moments ago as the same refusal even if its reset time was read differently', async () => {
      instance.outputBuffer.push(earlierNote({ provider: 'claude', resetAt: FIVE_ONE_PM + 3 * 24 * 60 * 60_000, now: NOON.getTime() - 30_000 }));

      await refusedSend('already-parked');

      expect(instance.outputBuffer).toHaveLength(1);
    });

    it.each([
      ['another account\'s', { provider: 'claude', accountProfileId: 'other-1', resetAt: FIVE_ONE_PM, now: NOON.getTime() - 10 * 60_000 }],
      ['another provider\'s', { provider: 'codex', resetAt: FIVE_ONE_PM, now: NOON.getTime() - 10 * 60_000 }],
      ['a finished window\'s', { provider: 'claude', resetAt: NOON.getTime() - 60 * 60_000, now: NOON.getTime() - 3 * 60 * 60_000 }],
      ['a different window\'s', { provider: 'claude', resetAt: FIVE_ONE_PM + 5 * 24 * 60 * 60_000, now: NOON.getTime() - 10 * 60_000 }],
    ] as const)('still says it when the earlier note is %s', async (_label, earlier) => {
      instance.outputBuffer.push(earlierNote({ ...earlier }));

      await refusedSend('parked');

      expect(instance.outputBuffer.filter((m) => m.metadata?.['providerLimitParked'] === true)).toHaveLength(1);
      expect(instance.outputBuffer).toHaveLength(2);
    });
  });

  it('rethrows exactly as before when the park handler skips (feature off / no hint)', async () => {
    const adapter = new FakeAdapter('codex-cli');
    adapter.sendInput.mockRejectedValue(new Error(LIVE_INCIDENT_MESSAGE));
    adapters.set(instance.id, adapter as unknown as CliAdapter);
    instance.status = 'busy';

    const transitionState = vi.fn((inst: Instance, status) => { inst.status = status; });
    const onProviderLimitTurn = vi.fn().mockReturnValue('skipped');
    const manager = createManager(onProviderLimitTurn, transitionState);

    await expect(manager.sendInput(instance.id, 'keep going')).rejects.toThrow(LIVE_INCIDENT_MESSAGE);

    expect(transitionState).not.toHaveBeenCalled();
    expect(instance.status).toBe('busy');
    expect(
      instance.outputBuffer.some(
        (m) => m.type === 'system' && m.metadata?.['providerLimitParked'] === true,
      ),
    ).toBe(false);
  });

  it('rethrows a non-limit thrown error (auth) untouched and never calls onProviderLimitTurn', async () => {
    const adapter = new FakeAdapter('codex-cli');
    adapter.sendInput.mockRejectedValue(new Error('unauthorized: authentication required'));
    adapters.set(instance.id, adapter as unknown as CliAdapter);
    instance.status = 'busy';

    const transitionState = vi.fn((inst: Instance, status) => { inst.status = status; });
    const onProviderLimitTurn = vi.fn().mockReturnValue('parked');
    const manager = createManager(onProviderLimitTurn, transitionState);

    await expect(manager.sendInput(instance.id, 'keep going')).rejects.toThrow(/unauthorized/i);

    expect(onProviderLimitTurn).not.toHaveBeenCalled();
    expect(transitionState).not.toHaveBeenCalled();
    expect(instance.status).toBe('busy');
  });

  it('reports an auth-shaped thrown error for repair while still rethrowing it', async () => {
    // In-session auth repair is additive: the caller must still see the error
    // (the transcript keeps it, the instance still errors) — the report only
    // lets the repair handler attach the banner and watch for a sign-in.
    const adapter = new FakeAdapter('claude-cli');
    adapter.sendInput.mockRejectedValue(
      new Error('Failed to authenticate: OAuth session expired and could not be refreshed'),
    );
    adapters.set(instance.id, adapter as unknown as CliAdapter);
    instance.status = 'busy';

    const onProviderLimitTurn = vi.fn().mockReturnValue('skipped');
    const onAuthFailureTurn = vi.fn();
    const manager = new InstanceCommunicationManager({
      getInstance: (id) => (id === instance.id ? instance : undefined),
      getAdapter: (id) => adapters.get(id),
      setAdapter: (id, a) => { adapters.set(id, a); },
      deleteAdapter: (id) => adapters.delete(id),
      queueUpdate,
      processOrchestrationOutput: vi.fn(),
      onInterruptedExit: vi.fn().mockResolvedValue(undefined),
      ingestToRLM: vi.fn(),
      ingestToUnifiedMemory: vi.fn(),
      onProviderLimitTurn,
      onAuthFailureTurn,
    });

    await expect(manager.sendInput(instance.id, 'keep going')).rejects.toThrow(/OAuth session expired/);

    expect(onAuthFailureTurn).toHaveBeenCalledTimes(1);
    expect(onAuthFailureTurn.mock.calls[0][0]).toMatchObject({
      instanceId: instance.id,
      resumeTurn: { message: 'keep going' },
      authoritative: false,
    });
  });

  it('reports a structured adapter auth failure authoritatively with the complete lost turn', async () => {
    const adapter = new FakeAdapter('claude-cli');
    adapters.set(instance.id, adapter as unknown as CliAdapter);
    const onAuthFailureTurn = vi.fn();
    const manager = new InstanceCommunicationManager({
      getInstance: (id) => (id === instance.id ? instance : undefined),
      getAdapter: (id) => adapters.get(id),
      setAdapter: (id, a) => { adapters.set(id, a); },
      deleteAdapter: (id) => adapters.delete(id),
      queueUpdate,
      processOrchestrationOutput: vi.fn(),
      onInterruptedExit: vi.fn().mockResolvedValue(undefined),
      ingestToRLM: vi.fn(),
      ingestToUnifiedMemory: vi.fn(),
      onAuthFailureTurn,
    });
    const attachments = [{
      name: 'notes.txt',
      type: 'text/plain',
      size: 5,
      data: 'hello',
    }];
    manager.setupAdapterEvents(instance.id, adapter as unknown as CliAdapter);
    manager.queueContinuityPreamble(instance.id, 'one-shot continuity');
    await manager.sendInput(instance.id, 'keep going', attachments, 'resolved context');

    adapter.emit('error', new ProviderAuthenticationError(
      'Failed to authenticate: OAuth session expired and could not be refreshed',
      'authentication_failed',
    ));
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(onAuthFailureTurn).toHaveBeenCalledTimes(1);
    expect(onAuthFailureTurn.mock.calls[0][0]).toEqual({
      instanceId: instance.id,
      reason: expect.stringContaining('provider protocol reported auth failure'),
      resumeTurn: {
        message: 'keep going',
        attachments,
        contextBlock: 'one-shot continuity\n\nresolved context',
      },
      authoritative: true,
    });
  });

  // LT-657: a Harness-authored turn lost to an auth failure must be re-sent as
  // Harness input after sign-in, not as the user's message.
  it('keeps Harness provenance on the auth-repair resume turn and the adapter dispatch', async () => {
    const adapter = new FakeAdapter('claude-cli');
    const sendInput = vi.spyOn(adapter, 'sendInput');
    adapters.set(instance.id, adapter as unknown as CliAdapter);
    const onAuthFailureTurn = vi.fn();
    const manager = new InstanceCommunicationManager({
      getInstance: (id) => (id === instance.id ? instance : undefined),
      getAdapter: (id) => adapters.get(id),
      setAdapter: (id, a) => { adapters.set(id, a); },
      deleteAdapter: (id) => adapters.delete(id),
      queueUpdate,
      processOrchestrationOutput: vi.fn(),
      onInterruptedExit: vi.fn().mockResolvedValue(undefined),
      ingestToRLM: vi.fn(),
      ingestToUnifiedMemory: vi.fn(),
      onAuthFailureTurn,
    });
    manager.setupAdapterEvents(instance.id, adapter as unknown as CliAdapter);
    await manager.sendInput(instance.id, '<harness_internal_message source="async-work-continuation">…', undefined, null, {
      autoContinuation: true,
      internalSource: 'async-work-continuation',
    });

    expect(sendInput.mock.calls.at(-1)?.[2]).toEqual({ internalSource: 'async-work-continuation' });
    adapter.emit('error', new ProviderAuthenticationError(
      'Failed to authenticate: OAuth session expired and could not be refreshed',
      'authentication_failed',
    ));
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(onAuthFailureTurn.mock.calls[0][0].resumeTurn).toMatchObject({
      internalSource: 'async-work-continuation',
    });
  });

  it('notifies auth repair only after the adapter emits a real completion', async () => {
    const adapter = new FakeAdapter('claude-cli');
    adapters.set(instance.id, adapter as unknown as CliAdapter);
    const onAuthRepairReplayComplete = vi.fn();
    const manager = new InstanceCommunicationManager({
      getInstance: (id) => (id === instance.id ? instance : undefined),
      getAdapter: (id) => adapters.get(id),
      setAdapter: (id, a) => { adapters.set(id, a); },
      deleteAdapter: (id) => adapters.delete(id),
      queueUpdate,
      processOrchestrationOutput: vi.fn(),
      onInterruptedExit: vi.fn().mockResolvedValue(undefined),
      ingestToRLM: vi.fn(),
      ingestToUnifiedMemory: vi.fn(),
      onAuthRepairReplayComplete,
    });
    manager.setupAdapterEvents(instance.id, adapter as unknown as CliAdapter);

    adapter.emit('complete', {
      id: 'replay-response',
      role: 'assistant',
      content: 'Recovered response',
    } satisfies CliResponse);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(onAuthRepairReplayComplete).toHaveBeenCalledWith(instance.id);
  });

  it('does not report an ordinary thrown failure as an auth failure', async () => {
    const adapter = new FakeAdapter('claude-cli');
    adapter.sendInput.mockRejectedValue(new Error('Process exited unexpectedly with code 143'));
    adapters.set(instance.id, adapter as unknown as CliAdapter);
    instance.status = 'busy';

    const onAuthFailureTurn = vi.fn();
    const manager = new InstanceCommunicationManager({
      getInstance: (id) => (id === instance.id ? instance : undefined),
      getAdapter: (id) => adapters.get(id),
      setAdapter: (id, a) => { adapters.set(id, a); },
      deleteAdapter: (id) => adapters.delete(id),
      queueUpdate,
      processOrchestrationOutput: vi.fn(),
      onInterruptedExit: vi.fn().mockResolvedValue(undefined),
      ingestToRLM: vi.fn(),
      ingestToUnifiedMemory: vi.fn(),
      onAuthFailureTurn,
    });

    await expect(manager.sendInput(instance.id, 'keep going')).rejects.toThrow(/exited unexpectedly/);

    expect(onAuthFailureTurn).not.toHaveBeenCalled();
  });

  it('leaves the thrown-overflow compaction path untouched when both are wired', async () => {
    const adapter = new FakeAdapter('antigravity-cli');
    adapter.sendInput
      .mockRejectedValueOnce(new Error('The input token count (201,000) exceeds the maximum number of tokens allowed (200,000).'))
      .mockResolvedValueOnce(undefined);
    adapters.set(instance.id, adapter as unknown as CliAdapter);
    const compactContext = vi.fn().mockResolvedValue(undefined);
    const onProviderLimitTurn = vi.fn().mockReturnValue('parked');

    const manager = new InstanceCommunicationManager({
      getInstance: (id) => (id === instance.id ? instance : undefined),
      getAdapter: (id) => adapters.get(id),
      setAdapter: (id, a) => { adapters.set(id, a); },
      deleteAdapter: (id) => adapters.delete(id),
      queueUpdate,
      processOrchestrationOutput: vi.fn(),
      onInterruptedExit: vi.fn().mockResolvedValue(undefined),
      ingestToRLM: vi.fn(),
      ingestToUnifiedMemory: vi.fn(),
      compactContext,
      onProviderLimitTurn,
    });

    await manager.sendInput(instance.id, 'summarize the workspace');

    expect(compactContext).toHaveBeenCalledWith(instance.id, {
      text: 'summarize the workspace', attachments: undefined, internalSource: undefined,
      recoveryOwner: {
        signal: undefined,
        assertCurrent: expect.any(Function),
        assertBeforeRestart: expect.any(Function),
        assertProviderDispatchCurrent: expect.any(Function),
      },
    });
    expect(onProviderLimitTurn).not.toHaveBeenCalled();
    expect(adapter.sendInput).toHaveBeenCalledTimes(2);
  });
});

// ---------------------------------------------------------------------------
// Adapter status events during a hibernate-wake
// ---------------------------------------------------------------------------

describe('InstanceCommunicationManager – adapter status during wake', () => {
  let instance: Instance;
  let adapters: Map<string, CliAdapter>;

  function createWakeManager(): InstanceCommunicationManager {
    const stateMachines = new Map<string, InstanceStateMachine>();
    return new InstanceCommunicationManager({
      getInstance: (id) => (id === instance.id ? instance : undefined),
      getAdapter: (id) => adapters.get(id),
      setAdapter: (id, adapter) => { adapters.set(id, adapter); },
      deleteAdapter: (id) => adapters.delete(id),
      transitionState: (inst, status) => {
        let sm = stateMachines.get(inst.id);
        if (!sm) {
          sm = new InstanceStateMachine(inst.status);
          stateMachines.set(inst.id, sm);
        }
        sm.transition(status);
        inst.status = sm.current;
      },
      queueUpdate: vi.fn(),
      processOrchestrationOutput: vi.fn(),
      onInterruptedExit: vi.fn().mockResolvedValue(undefined),
      ingestToRLM: vi.fn(),
      ingestToUnifiedMemory: vi.fn(),
    });
  }

  beforeEach(() => {
    instance = createInstance('waking');
    adapters = new Map();
  });

  it('accepts the idle status stateless exec adapters emit from spawn()', () => {
    const adapter = new FakeAdapter('codex-cli') as unknown as CliAdapter;
    adapters.set(instance.id, adapter);
    const manager = createWakeManager();
    manager.setupAdapterEvents(instance.id, adapter);

    expect(() => adapter.emit('status', 'idle')).not.toThrow();
    expect(instance.status).toBe('idle');
  });

  it('ignores a status the state machine rejects instead of throwing into the adapter', () => {
    const adapter = new FakeAdapter('codex-cli') as unknown as CliAdapter;
    adapters.set(instance.id, adapter);
    const manager = createWakeManager();
    manager.setupAdapterEvents(instance.id, adapter);

    expect(() => adapter.emit('status', 'waiting_for_input')).not.toThrow();
    expect(instance.status).toBe('waking');
  });
});

describe('prompt retention across output buffer overflow', () => {
  let instance: Instance;
  let manager: InstanceCommunicationManager;
  const bufferSize = 100;

  beforeEach(() => {
    outputStorageMocks.storeMessages.mockClear();
    settingsManagerState.outputBufferSize = bufferSize;
    instance = createInstance();
    manager = new InstanceCommunicationManager({
      getInstance: (id) => (id === instance.id ? instance : undefined),
      getAdapter: () => undefined,
      setAdapter: () => undefined,
      deleteAdapter: () => false,
      queueUpdate: vi.fn(),
      processOrchestrationOutput: vi.fn(),
      onInterruptedExit: vi.fn().mockResolvedValue(undefined),
      ingestToRLM: vi.fn(),
      ingestToUnifiedMemory: vi.fn(),
      emitProviderRuntimeEvent: vi.fn(),
      captureProviderRuntimeEvent: vi.fn(),
    });
  });

  afterEach(() => {
    settingsManagerState.enableDiskStorage = false;
  });

  /** Push an opening prompt, then enough tool traffic to overflow the buffer. */
  function overflowWithOpeningPrompt(opening: string, extra = bufferSize * 2): OutputMessage {
    const prompt = createMessage('user', opening);
    manager.addToOutputBuffer(instance, prompt);
    for (let i = 0; i < extra; i++) {
      manager.addToOutputBuffer(instance, createMessage('tool_result', `noise ${i}`));
    }
    return prompt;
  }

  it('retains the opening prompt after it is evicted from the buffer', () => {
    const prompt = overflowWithOpeningPrompt('Migrate the billing service.');

    expect(instance.outputBuffer.some((m) => m.id === prompt.id)).toBe(false);
    expect(instance.retainedPrompts?.map((m) => m.content)).toEqual(['Migrate the billing service.']);
  });

  it('retains the opening prompt even when disk storage is disabled', () => {
    settingsManagerState.enableDiskStorage = false;

    const prompt = overflowWithOpeningPrompt('Disk storage is off.');

    expect(outputStorageMocks.storeMessages).not.toHaveBeenCalled();
    expect(instance.retainedPrompts?.some((m) => m.id === prompt.id)).toBe(true);
  });

  it('leaves outputBuffer positions untouched so fork and rewind stay addressable', () => {
    overflowWithOpeningPrompt('First thing asked.');

    // Only the newest messages, in order, nothing spliced in front. Overflow moves a batch of a tenth of the buffer at
    // a time, so between 91 and 100 remain.
    expect(instance.outputBuffer.length).toBeGreaterThan(bufferSize - bufferSize / 10);
    expect(instance.outputBuffer.length).toBeLessThanOrEqual(bufferSize);
    expect(instance.outputBuffer.map((m) => m.content)).toEqual(
      Array.from({ length: instance.outputBuffer.length }, (_, i) => `noise ${bufferSize * 2 - instance.outputBuffer.length + i}`));
  });

  it('moves overflow to disk storage in batches, not one message per write', () => {
    settingsManagerState.enableDiskStorage = true;

    overflowWithOpeningPrompt('Anything.');

    const writes = outputStorageMocks.storeMessages.mock.calls.map(([, messages]) => (messages as OutputMessage[]).length);
    expect(writes.length).toBe(11);
    expect(writes.every((count) => count === bufferSize / 10)).toBe(true);
  });

  it('keeps the retained set bounded under sustained prompt traffic', () => {
    manager.addToOutputBuffer(instance, createMessage('user', 'opening'));
    for (let i = 0; i < bufferSize * 5; i++) {
      manager.addToOutputBuffer(instance, createMessage('user', `prompt ${i}`));
    }

    expect(instance.retainedPrompts!.length).toBeLessThanOrEqual(PINNED_PROMPT_LIMIT);
    expect(instance.retainedPrompts![0].content).toBe('opening');
  });

  it('does not touch retainedPrompts when the buffer never overflows', () => {
    manager.addToOutputBuffer(instance, createMessage('user', 'short session'));

    expect(instance.retainedPrompts).toBeUndefined();
  });

  it('still persists overflow to disk when disk storage is on', () => {
    settingsManagerState.enableDiskStorage = true;

    const prompt = overflowWithOpeningPrompt('Anything.');

    const persisted = outputStorageMocks.storeMessages.mock.calls
      .flatMap(([, messages]) => messages as OutputMessage[]);
    expect(persisted.some((m) => m.id === prompt.id)).toBe(true);
    expect(persisted.some((m) => m.type === 'tool_result')).toBe(true);
  });
});
