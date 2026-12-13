import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Instance, OutputMessage } from '../../../shared/types/instance.types';
import type { InstanceContextPort } from '../instance-context-port';
import type { RlmContextInfo, UnifiedMemoryContextInfo } from '../instance-types';
import type { IndexedCodebaseContextInfo } from '../../indexing/indexed-codebase-context';
import { getHarnessGuidance } from '../../orchestration/harness-guidance';
import { _resetContextEngineForTesting } from '../../context/context-engine';

const CONTEXT_DEADLINE_MS = 500;
let InstanceManager: typeof import('../instance-manager').InstanceManager;

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

const {
  mockCommunicationSendInput,
  mockCommunicationHooks,
  mockCommandExecuteCommandString,
  mockIndexedBuildContext,
  mockIndexedFormatContextBlock,
  mockPromptHistoryRecord,
  mockQueueContinuityPreamble,
  mockQueueRetrievedContext,
  mockQueueUpdate,
  mockStateInstances,
  MockEmitter,
} = vi.hoisted(() => ({
  mockCommunicationSendInput: vi.fn(),
  mockCommunicationHooks: { compactContext: undefined as undefined | ((id: string, resumeTurn?: unknown) => Promise<unknown>) },
  mockCommandExecuteCommandString: vi.fn(),
  mockIndexedBuildContext: vi.fn(),
  mockIndexedFormatContextBlock: vi.fn(),
  mockPromptHistoryRecord: vi.fn(),
  mockQueueContinuityPreamble: vi.fn(),
  mockQueueRetrievedContext: vi.fn(),
  mockQueueUpdate: vi.fn(),
  mockStateInstances: new Map<string, Instance>(),
  MockEmitter: class {
    on(): this { return this; }
    emit(): boolean { return false; }
    removeListener(): this { return this; }
  },
}));

vi.mock('electron', () => ({
  app: {
    getPath: vi.fn(() => '/tmp/test'),
    isPackaged: false,
  },
}));

vi.mock('electron-store', () => ({
  default: vi.fn().mockImplementation(() => ({
    get: vi.fn(),
    set: vi.fn(),
    store: {},
  })),
}));

vi.mock('../../logging/logger', () => ({
  getLogger: vi.fn(() => ({
    debug: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
  })),
}));

vi.mock('../../core/config/settings-manager', () => ({
  getSettingsManager: vi.fn(() => ({
    getAll: vi.fn(() => ({
      allowNestedOrchestration: false,
      maxChildrenPerParent: 10,
      maxTotalInstances: 20,
      outputBufferSize: 500,
    })),
    on: vi.fn(),
  })),
}));

vi.mock('../../commands/command-manager', () => ({
  getCommandManager: vi.fn(() => ({
    executeCommandString: mockCommandExecuteCommandString,
  })),
}));

vi.mock('../../prompt-history/prompt-history-service', () => ({
  getPromptHistoryService: vi.fn(() => ({
    record: mockPromptHistoryRecord,
  })),
}));

vi.mock('../../indexing/indexed-codebase-context', () => ({
  getIndexedCodebaseContextService: vi.fn(() => ({
    buildContext: mockIndexedBuildContext,
    formatContextBlock: mockIndexedFormatContextBlock,
  })),
}));

vi.mock('../../pause/pause-coordinator', () => ({
  getPauseCoordinator: vi.fn(() => ({
    isPaused: vi.fn(() => false),
    on: vi.fn(),
    removeListener: vi.fn(),
  })),
  OrchestratorPausedError: class OrchestratorPausedError extends Error {},
}));

vi.mock('../../plugins/hook-emitter', () => ({
  emitPluginHook: vi.fn(),
}));

vi.mock('../../process/resource-governor', () => ({
  getResourceGovernor: vi.fn(() => ({
    getCreationBlockReason: vi.fn(() => null),
  })),
}));

vi.mock('../../orchestration/task-manager', () => ({
  getTaskManager: vi.fn(() => ({
    startTimeoutChecker: vi.fn(),
    stopTimeoutChecker: vi.fn(),
  })),
}));

vi.mock('../../context/compaction-coordinator.js', () => ({
  getCompactionCoordinator: vi.fn(() => ({
    compactInstance: vi.fn().mockResolvedValue(undefined),
    getBudgetTracker: vi.fn(() => undefined),
  })),
}));

vi.mock('../../session/session-continuity', () => ({
  getSessionContinuityManager: vi.fn(() => ({
    createSnapshot: vi.fn(),
    updateState: vi.fn(),
  })),
}));

vi.mock('../../security/permission-enforcer', () => ({
  getPermissionEnforcer: vi.fn(() => ({
    recordUserDecision: vi.fn(),
  })),
}));

vi.mock('../../security/permission-manager', () => ({
  getPermissionManager: vi.fn(() => ({
    loadProjectRules: vi.fn(),
  })),
}));

vi.mock('../../security/tool-execution-gate', () => ({
  getToolExecutionGate: vi.fn(() => ({
    evaluate: vi.fn(() => ({
      action: 'ask',
      reason: 'test',
      source: 'test',
      permission: { action: 'prompt', reason: 'test', mode: 'default' },
    })),
  })),
}));

vi.mock('../../providers/provider-runtime-service', () => ({
  getProviderRuntimeService: vi.fn(() => ({
    createAdapter: vi.fn(),
  })),
}));

vi.mock('../../providers/provider-output-event', () => ({
  toProviderOutputEvent: vi.fn((message: OutputMessage) => ({
    kind: 'output',
    messageType: message.type,
    content: message.content,
  })),
}));

vi.mock('../../cli/adapters/adapter-factory', () => ({
  resolveCliType: vi.fn().mockResolvedValue('claude'),
}));

vi.mock('../../cli/adapters/base-cli-adapter', () => ({
  BaseCliAdapter: class {},
}));

vi.mock('../../remote-node/worker-node-registry', () => ({
  getWorkerNodeRegistry: vi.fn(() => ({
    getHealthyNodes: vi.fn(() => []),
  })),
}));

vi.mock('../instance-state', () => {
  class InstanceStateManager extends MockEmitter {
    getInstance(id: string): Instance | undefined {
      return mockStateInstances.get(id);
    }

    getAllInstances(): Instance[] {
      return [...mockStateInstances.values()];
    }

    getInstanceCount(): number {
      return mockStateInstances.size;
    }

    getAdapter(): undefined {
      return undefined;
    }

    setAdapter(): void { return undefined; }
    deleteAdapter(): boolean { return true; }
    getDiffTracker(): undefined { return undefined; }
    setDiffTracker(): void { return undefined; }
    deleteDiffTracker(): void { return undefined; }
    getStateMachine(): undefined { return undefined; }
    setStateMachine(): void { return undefined; }
    deleteStateMachine(): void { return undefined; }
    setInstance(instance: Instance): void { mockStateInstances.set(instance.id, instance); }
    deleteInstance(id: string): boolean { return mockStateInstances.delete(id); }
    destroy(): void { return undefined; }
    serializeForIpc(instance: Instance): Record<string, unknown> { return { id: instance.id }; }
    getAllInstancesForIpc(): Record<string, unknown>[] { return []; }
    queueUpdate(...args: unknown[]): void { mockQueueUpdate(...args); }
  }

  return { InstanceStateManager };
});

vi.mock('../instance-communication', () => {
  class InstanceCommunicationManager extends MockEmitter {
    constructor(deps: { compactContext: (id: string, resumeTurn?: unknown) => Promise<unknown> }) {
      super();
      mockCommunicationHooks.compactContext = deps.compactContext;
    }
    sendInput = mockCommunicationSendInput;
    queueContinuityPreamble = mockQueueContinuityPreamble;
    queueRetrievedContext = mockQueueRetrievedContext;
    setupAdapterEvents(): void { return undefined; }
    markInterrupted(): void { return undefined; }
    clearInterrupted(): void { return undefined; }
    cleanupCircuitBreaker(): void { return undefined; }
    cleanupToolResultDedup(): void { return undefined; }
    sendInputResponse(): Promise<void> { return Promise.resolve(); }
    addToOutputBuffer(instance: Instance, message: OutputMessage): void {
      instance.outputBuffer.push(message);
    }
  }

  return { InstanceCommunicationManager };
});

vi.mock('../instance-lifecycle', () => {
  class InstanceLifecycleManager extends MockEmitter {
    transitionStatePublic(instance: Instance, status: Instance['status']): void {
      instance.status = status;
    }

    createInstance(): Promise<Instance> { return Promise.reject(new Error('not implemented')); }
    terminateInstance(): Promise<void> { return Promise.resolve(); }
    restartInstance(): Promise<void> { return Promise.resolve(); }
    restartFreshInstance(): Promise<void> { return Promise.resolve(); }
    terminateAll(): Promise<void> { return Promise.resolve(); }
    renameInstance(): void { return undefined; }
    changeAgentMode(): Promise<Instance> { return Promise.reject(new Error('not implemented')); }
    toggleYoloMode(): Promise<Instance> { return Promise.reject(new Error('not implemented')); }
    resumeAfterDeferredPermission(): Promise<void> { return Promise.resolve(); }
    changeModel(): Promise<Instance> { return Promise.reject(new Error('not implemented')); }
    interruptInstance(): boolean { return true; }
    hibernateInstance(): Promise<void> { return Promise.resolve(); }
    wakeInstance(): Promise<void> { return Promise.resolve(); }
    whenRuntimeChangeSettled(): Promise<void> | undefined { return undefined; }
    enterPlanMode(): Instance { throw new Error('not implemented'); }
    exitPlanMode(): Instance { throw new Error('not implemented'); }
    approvePlan(): Instance { throw new Error('not implemented'); }
    updatePlanContent(): Instance { throw new Error('not implemented'); }
    getPlanModeState(): { enabled: boolean; state: string } { return { enabled: false, state: 'idle' }; }
    respawnAfterInterrupt(): Promise<void> { return Promise.resolve(); }
    respawnAfterUnexpectedExit(): Promise<void> { return Promise.resolve(); }
    getMemoryStats(): Record<string, unknown> { return {}; }
    destroy(): void { return undefined; }
  }

  return { InstanceLifecycleManager };
});

vi.mock('../instance-orchestration', async () => {
  const { EventEmitter } = await import('node:events');
  class InstanceOrchestrationManager {
    setupOrchestrationHandlers(): void { return undefined; }
    processOrchestrationOutput(): void { return undefined; }
    registerInstance(): void { return undefined; }
    unregisterInstance(): void { return undefined; }
    hasActiveWork(): boolean { return false; }
    getOrchestrationHandler() {
      return Object.assign(new EventEmitter(), {
        getPendingUserActionsForInstance: vi.fn(() => []),
        respondToUserAction: vi.fn(),
      });
    }
  }

  return { InstanceOrchestrationManager };
});

vi.mock('../instance-persistence', () => ({
  InstancePersistenceManager: class {
    forkInstance(): Promise<Instance> { return Promise.reject(new Error('not implemented')); }
    exportSession(): Record<string, unknown> { return {}; }
    exportSessionMarkdown(): string { return ''; }
    importSession(): Promise<Instance> { return Promise.reject(new Error('not implemented')); }
    loadHistoricalOutput(): Promise<OutputMessage[]> { return Promise.resolve([]); }
    getInstanceStorageStats(): Record<string, unknown> { return {}; }
  },
}));

vi.mock('../instance-event-aggregator', () => ({
  InstanceEventAggregator: class {
    recordCreated(): Record<string, unknown> { return {}; }
    recordRemoved(): Record<string, unknown> { return {}; }
    recordStateUpdate(): Record<string, unknown> { return {}; }
  },
}));

vi.mock('../instance-settled-tracker', () => ({
  InstanceSettledTracker: class {
    recordActivity(): void { return undefined; }
    clear(): void { return undefined; }
    destroy(): void { return undefined; }
    waitForSettled(): Promise<undefined> { return Promise.resolve(undefined); }
  },
}));

vi.mock('../instance-child-completion-handler', () => ({
  InstanceChildCompletionHandler: class {
    handleChildExit(): Promise<void> { return Promise.resolve(); }
  },
}));

vi.mock('../warm-start-manager', () => ({
  WarmStartManager: class {},
}));

vi.mock('../stuck-process-detector', () => ({
  StuckProcessDetector: class extends MockEmitter {
    recordOutput(): void { return undefined; }
    updateState(): void { return undefined; }
    startTracking(): void { return undefined; }
    stopTracking(): void { return undefined; }
  },
}));

vi.mock('../stale-runtime-reconciler', () => ({
  StaleRuntimeReconciler: {
    getInstance: vi.fn(() => ({})),
  },
}));

vi.mock('../auto-title-service', () => ({
  getAutoTitleService: vi.fn(() => ({
    maybeGenerateTitle: vi.fn().mockResolvedValue(undefined),
    clearInstance: vi.fn(),
  })),
}));

vi.mock('../instance-deps', () => ({
  productionCoreDeps: vi.fn(() => undefined),
}));

function makeInstance(overrides: Partial<Instance> = {}): Instance {
  return {
    id: 'inst-1',
    sessionId: 'session-1',
    displayName: 'Test Instance',
    workingDirectory: '/tmp/project',
    status: 'idle',
    provider: 'claude',
    currentModel: 'sonnet',
    requestCount: 0,
    lastActivity: 0,
    outputBuffer: [
      {
        id: 'prior-user',
        timestamp: 1,
        type: 'user',
        content: 'prior turn',
      },
    ],
    contextUsage: { used: 0, total: 1000, percentage: 0 },
    parentId: null,
    depth: 0,
    providerSessionId: 'provider-session-1',
    childrenIds: [],
    processId: 123,
    errorCount: 0,
    restartCount: 0,
    yoloMode: false,
    isRenamed: false,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    lastOutputAt: Date.now(),
    metadata: {},
    ...overrides,
  } as Instance;
}

function createContextPort(overrides: Partial<InstanceContextPort> = {}): InstanceContextPort {
  return {
    initializeRlm: vi.fn().mockResolvedValue(undefined),
    endRlmSession: vi.fn(),
    ingestInitialOutputToRlm: vi.fn().mockResolvedValue(undefined),
    ingestToRLM: vi.fn(),
    ingestToUnifiedMemory: vi.fn(),
    recordTaskOutcome: vi.fn(),
    calculateContextBudget: vi.fn(() => ({
      totalTokens: 1000,
      rlmMaxTokens: 300,
      unifiedMaxTokens: 300,
      rlmTopK: 2,
    })),
    buildRlmContext: vi.fn().mockResolvedValue(null),
    buildUnifiedMemoryContext: vi.fn().mockResolvedValue(null),
    buildObservationContext: vi.fn().mockResolvedValue(null),
    buildWakeContextText: vi.fn().mockResolvedValue(null),
    buildMcpRuntimeToolContextSelection: vi.fn().mockResolvedValue(null),
    formatRlmContextBlock: vi.fn((context: RlmContextInfo | null) =>
      context ? `[RLM]\n${context.context}` : null
    ),
    formatUnifiedMemoryContextBlock: vi.fn((context: UnifiedMemoryContextInfo | null) =>
      context ? `[Memory]\n${context.context}` : null
    ),
    compactContext: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 10; i += 1) {
    await Promise.resolve();
  }
}

async function advancePastContextDeadline(): Promise<void> {
  await flushMicrotasks();
  await vi.advanceTimersByTimeAsync(CONTEXT_DEADLINE_MS + 100);
  await flushMicrotasks();
}

describe('InstanceManager context deadline', () => {
  beforeAll(async () => {
    ({ InstanceManager } = await import('../instance-manager'));
  });

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    _resetContextEngineForTesting();
    mockStateInstances.clear();
    mockCommunicationSendInput.mockResolvedValue(undefined);
    mockCommunicationHooks.compactContext = undefined;
    mockCommandExecuteCommandString.mockReset();
    mockCommandExecuteCommandString.mockResolvedValue(null);
    mockIndexedBuildContext.mockResolvedValue(null);
    mockIndexedFormatContextBlock.mockReturnValue('[Indexed]\nindex context');
    getHarnessGuidance()._resetForTesting();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([false, true])('cancels pending automatic input before interrupt delegation (accepted: %s)', async (accepted) => {
    const { InstanceLifecycleManager } = await import('../instance-lifecycle');
    const instance = makeInstance({ status: accepted ? 'busy' : 'idle' });
    mockStateInstances.set(instance.id, instance);
    const manager = new InstanceManager(undefined, createContextPort());
    const controller = new AbortController();
    manager.on('instance:interrupt-requested', ({ instanceId, origin }) => {
      expect(instanceId).toBe(instance.id);
      expect(origin).toBe('renderer-ipc');
      controller.abort();
    });
    const interrupt = vi.spyOn(InstanceLifecycleManager.prototype, 'interruptInstance')
      .mockImplementation(() => {
        expect(controller.signal.aborted).toBe(true);
        return accepted;
      });
    try {
      expect(manager.interruptInstance(instance.id, 'renderer-ipc')).toBe(accepted);
      expect(interrupt).toHaveBeenCalledWith(instance.id, 'renderer-ipc');
    } finally {
      interrupt.mockRestore();
    }
  });

  it('wires overflow through the context engine with the interrupted turn', async () => {
    const { getContextEngine } = await import('../../context/context-engine.js');
    const compact = vi.spyOn(getContextEngine(), 'compactInstance').mockResolvedValue({
      success: true, method: 'restart-with-summary', blocking: false, resumeDelivered: true,
    });
    const instance = makeInstance({ provider: 'antigravity' });
    mockStateInstances.set(instance.id, instance);
    try {
      new InstanceManager(undefined, createContextPort());
      const resumeTurn = { text: 'Finish the interrupted request.', attachments: [] };
      const result = await mockCommunicationHooks.compactContext?.(instance.id, resumeTurn);
      const owner = compact.mock.calls[0]?.[1]?.recoveryOwner;
      expect(compact).toHaveBeenCalledWith(instance.id, {
        trigger: 'overflow', resumeTurn: { ...resumeTurn, internalSource: undefined },
        recoveryOwner: { assertCurrent: expect.any(Function), assertBeforeRestart: expect.any(Function),
          assertProviderDispatchCurrent: expect.any(Function) },
      });
      owner!.assertCurrent();
      owner!.assertBeforeRestart();
      owner!.assertProviderDispatchCurrent();
      expect(result).toEqual({ method: 'restart-with-summary', resumeDelivered: true });
    } finally {
      compact.mockRestore();
    }
  });

  it.each([undefined, false])('does not acknowledge overflow resume delivery without a receipt: %s', async (resumeDelivered) => {
    const { getContextEngine } = await import('../../context/context-engine.js');
    const compact = vi.spyOn(getContextEngine(), 'compactInstance').mockResolvedValue({
      success: true, method: 'restart-with-summary', blocking: false, resumeDelivered,
    });
    const instance = makeInstance({ provider: 'antigravity' });
    mockStateInstances.set(instance.id, instance);
    try {
      new InstanceManager(undefined, createContextPort());
      const resumeTurn = { text: 'Finish the interrupted request.', attachments: [] };
      const result = await mockCommunicationHooks.compactContext?.(instance.id, resumeTurn);
      const owner = compact.mock.calls[0]?.[1]?.recoveryOwner;
      expect(compact).toHaveBeenCalledWith(instance.id, {
        trigger: 'overflow', resumeTurn: { ...resumeTurn, internalSource: undefined },
        recoveryOwner: { assertCurrent: expect.any(Function), assertBeforeRestart: expect.any(Function),
          assertProviderDispatchCurrent: expect.any(Function) },
      });
      owner!.assertCurrent();
      owner!.assertBeforeRestart();
      owner!.assertProviderDispatchCurrent();
      expect(result).toEqual({ method: 'restart-with-summary', resumeDelivered: false });
    } finally {
      compact.mockRestore();
    }
  });

  it('still cancels pending input and interrupts when an earlier observer throws', async () => {
    const { InstanceLifecycleManager } = await import('../instance-lifecycle');
    const instance = makeInstance();
    mockStateInstances.set(instance.id, instance);
    const manager = new InstanceManager(undefined, createContextPort());
    const controller = new AbortController();
    manager.on('instance:interrupt-requested', () => { throw new Error('observer failed'); });
    manager.on('instance:interrupt-requested', () => controller.abort());
    const interrupt = vi.spyOn(InstanceLifecycleManager.prototype, 'interruptInstance')
      .mockReturnValue(false);
    try {
      expect(manager.interruptInstance(instance.id)).toBe(false);
      expect(controller.signal.aborted).toBe(true);
      expect(interrupt).toHaveBeenCalledWith(instance.id, 'unknown');
    } finally {
      interrupt.mockRestore();
    }
  });

  it('sendInput completes within the context deadline when context builders hang', async () => {
    const contextPort = createContextPort({
      buildRlmContext: vi.fn(() => new Promise<RlmContextInfo | null>(() => undefined)),
      buildUnifiedMemoryContext: vi.fn(() => new Promise<UnifiedMemoryContextInfo | null>(() => undefined)),
    });
    mockIndexedBuildContext.mockImplementation(() => new Promise(() => undefined));
    const instance = makeInstance();
    mockStateInstances.set(instance.id, instance);
    const manager = new InstanceManager(undefined, contextPort);

    const sendPromise = manager.sendInput(instance.id, 'Explain the migration sequencing and recovery behavior');
    await advancePastContextDeadline();
    await sendPromise;

    expect(mockCommunicationSendInput).toHaveBeenCalledTimes(1);
    expect(contextPort.buildRlmContext).toHaveBeenCalledOnce();
  });

  it('passes the context block to communication.sendInput when context resolves within the deadline', async () => {
    const rlmContext: RlmContextInfo = {
      context: 'rlm context',
      tokens: 10,
      sectionsAccessed: ['s1'],
      durationMs: 3,
      source: 'semantic',
    };
    const unifiedContext: UnifiedMemoryContextInfo = {
      context: 'memory context',
      tokens: 11,
      longTermCount: 1,
      proceduralCount: 0,
      durationMs: 4,
    };
    const indexedContext = {
      context: 'index context',
      tokens: 12,
      storeId: 'store-1',
      workspacePath: '/tmp/project',
      results: [{ sectionId: 'code-1', filePath: '/tmp/project/src/main/index.ts', relativePath: 'src/main/index.ts',
        content: 'index context', startLine: 1, endLine: 1, score: 0.9, matchType: 'bm25' }],
      durationMs: 5,
    } satisfies IndexedCodebaseContextInfo;
    const contextPort = createContextPort({
      buildRlmContext: vi.fn().mockResolvedValue(rlmContext),
      buildUnifiedMemoryContext: vi.fn().mockResolvedValue(unifiedContext),
    });
    mockIndexedBuildContext.mockResolvedValue(indexedContext);
    const instance = makeInstance();
    mockStateInstances.set(instance.id, instance);
    const manager = new InstanceManager(undefined, contextPort);

    await manager.sendInput(instance.id, 'Explain the migration sequencing in src/main/index.ts');

    const contextBlock = mockCommunicationSendInput.mock.calls[0]?.[3] as string | null;
    expect(contextBlock).toContain('[Memory]\nmemory context');
    expect(contextBlock).toContain('[Indexed]\nindex context');
    expect(contextBlock).toContain('[RLM]\nrlm context');
  });

  it('passes null as contextBlock when context exceeds the deadline', async () => {
    const contextPort = createContextPort({
      buildRlmContext: vi.fn(() => new Promise<RlmContextInfo | null>(() => undefined)),
      buildUnifiedMemoryContext: vi.fn(() => new Promise<UnifiedMemoryContextInfo | null>(() => undefined)),
    });
    mockIndexedBuildContext.mockImplementation(() => new Promise(() => undefined));
    const instance = makeInstance();
    mockStateInstances.set(instance.id, instance);
    const manager = new InstanceManager(undefined, contextPort);

    const sendPromise = manager.sendInput(instance.id, 'Explain the migration sequencing and recovery behavior');
    await advancePastContextDeadline();
    await sendPromise;

    expect(mockCommunicationSendInput.mock.calls[0]?.[3]).toBeNull();
    expect(contextPort.buildRlmContext).toHaveBeenCalledOnce();
  });

  it('does not commit cancellable input state before provider dispatch', async () => {
    const enteredCommunication = deferred<void>();
    const releaseCommunication = deferred<void>();
    mockCommunicationSendInput.mockImplementation(async (
      _instanceId: string,
      _message: string,
      _attachments: unknown,
      _contextBlock: unknown,
      rawOptions: unknown,
    ) => {
      const options = rawOptions as {
        signal?: AbortSignal;
        beforeProviderDispatch?: () => void;
      };
      enteredCommunication.resolve();
      await releaseCommunication.promise;
      if (options.signal?.aborted) {
        const error = new Error('cancelled');
        error.name = 'AbortError';
        throw error;
      }
      options.beforeProviderDispatch?.();
    });
    const instance = makeInstance();
    mockStateInstances.set(instance.id, instance);
    const manager = new InstanceManager(undefined, createContextPort());
    const controller = new AbortController();

    const send = manager.sendInput(
      instance.id,
      'Continue now.',
      undefined,
      { autoContinuation: true, signal: controller.signal },
    );
    await enteredCommunication.promise;
    controller.abort();
    releaseCommunication.resolve();

    await expect(send).rejects.toMatchObject({ name: 'AbortError' });
    expect(instance.requestCount).toBe(0);
    expect(instance.outputBuffer).toHaveLength(1);
    expect(mockPromptHistoryRecord).not.toHaveBeenCalled();
  });

  it('commits cancellable input state at the provider-dispatch boundary', async () => {
    mockCommunicationSendInput.mockImplementation(async (
      _instanceId: string,
      _message: string,
      _attachments: unknown,
      _contextBlock: unknown,
      rawOptions: unknown,
    ) => {
      const options = rawOptions as { beforeProviderDispatch?: () => void };
      options.beforeProviderDispatch?.();
    });
    const instance = makeInstance();
    mockStateInstances.set(instance.id, instance);
    const manager = new InstanceManager(undefined, createContextPort());

    await manager.sendInput(
      instance.id,
      'Continue now.',
      undefined,
      { autoContinuation: true, signal: new AbortController().signal },
    );

    expect(instance.requestCount).toBe(1);
    expect(instance.outputBuffer.at(-1)).toMatchObject({
      type: 'user',
      content: 'Continue now.',
    });
    expect(mockPromptHistoryRecord).toHaveBeenCalledOnce();
  });

  it('rechecks a caller dispatch guard before committing cancellable input state', async () => {
    const enteredCommunication = deferred<void>();
    const releaseCommunication = deferred<void>();
    let providerDispatched = false;
    mockCommunicationSendInput.mockImplementation(async (
      _instanceId: string,
      _message: string,
      _attachments: unknown,
      _contextBlock: unknown,
      rawOptions: unknown,
    ) => {
      const options = rawOptions as { beforeProviderDispatch?: () => void };
      enteredCommunication.resolve();
      await releaseCommunication.promise;
      options.beforeProviderDispatch?.();
      providerDispatched = true;
    });
    const instance = makeInstance();
    mockStateInstances.set(instance.id, instance);
    const manager = new InstanceManager(undefined, createContextPort());
    let eligible = true;
    const dispatchGuard = vi.fn(() => {
      if (eligible) return;
      const error = new Error('automatic input is no longer eligible');
      error.name = 'AbortError';
      throw error;
    });

    const send = manager.sendInput(
      instance.id,
      'Continue now.',
      undefined,
      {
        autoContinuation: true,
        signal: new AbortController().signal,
        beforeProviderDispatch: dispatchGuard,
      },
    );
    await enteredCommunication.promise;
    eligible = false;
    releaseCommunication.resolve();

    await expect(send).rejects.toMatchObject({ name: 'AbortError' });

    expect(dispatchGuard).toHaveBeenCalledOnce();
    expect(providerDispatched).toBe(false);
    expect(instance.requestCount).toBe(0);
    expect(instance.outputBuffer).toHaveLength(1);
    expect(mockPromptHistoryRecord).not.toHaveBeenCalled();
  });

  it('marks non-continuation automated sends as chain-preserving input', async () => {
    const instance = makeInstance();
    mockStateInstances.set(instance.id, instance);
    const manager = new InstanceManager(undefined, createContextPort());
    const inputStarted = vi.fn();
    manager.on('instance:input-started', inputStarted);

    await manager.sendInput(
      instance.id,
      'Automated feedback.',
      undefined,
      { automatedInput: true },
    );

    expect(inputStarted).toHaveBeenCalledWith({
      instanceId: instance.id,
      autoContinuation: true,
    });
    expect(mockCommunicationSendInput.mock.calls[0]?.[4]).toMatchObject({
      autoContinuation: false,
    });
    expect(mockPromptHistoryRecord).toHaveBeenCalledOnce();
  });

  it('queues late context for the next turn after sending without it', async () => {
    const rlm = deferred<RlmContextInfo | null>();
    const unified = deferred<UnifiedMemoryContextInfo | null>();
    const indexed = deferred<IndexedCodebaseContextInfo | null>();
    const contextPort = createContextPort({
      buildRlmContext: vi.fn(() => rlm.promise),
      buildUnifiedMemoryContext: vi.fn(() => unified.promise),
    });
    mockIndexedBuildContext.mockImplementation(() => indexed.promise);
    const instance = makeInstance();
    mockStateInstances.set(instance.id, instance);
    const manager = new InstanceManager(undefined, contextPort);

    const sendPromise = manager.sendInput(instance.id, 'Explain the migration sequencing and recovery behavior');
    await advancePastContextDeadline();
    await sendPromise;
    expect(mockCommunicationSendInput.mock.calls[0]?.[3]).toBeNull();

    rlm.resolve({
      context: 'late rlm context',
      tokens: 10,
      sectionsAccessed: ['s1'],
      durationMs: 501,
      source: 'semantic',
    });
    unified.resolve(null);
    indexed.resolve(null);
    await vi.advanceTimersByTimeAsync(0);
    await flushMicrotasks();

    expect(mockQueueRetrievedContext).toHaveBeenCalledWith(
      instance.id,
      expect.stringContaining('late rlm context'),
      4,
    );
  });

  it('queues late context after a cancellable send reaches provider dispatch', async () => {
    const rlm = deferred<RlmContextInfo | null>();
    const unified = deferred<UnifiedMemoryContextInfo | null>();
    const indexed = deferred<IndexedCodebaseContextInfo | null>();
    const contextPort = createContextPort({
      buildRlmContext: vi.fn(() => rlm.promise),
      buildUnifiedMemoryContext: vi.fn(() => unified.promise),
    });
    mockIndexedBuildContext.mockImplementation(() => indexed.promise);
    mockCommunicationSendInput.mockImplementation(async (
      _instanceId: string,
      _message: string,
      _attachments: unknown,
      _contextBlock: unknown,
      rawOptions: unknown,
    ) => {
      const options = rawOptions as { beforeProviderDispatch?: () => void };
      options.beforeProviderDispatch?.();
    });
    const instance = makeInstance();
    mockStateInstances.set(instance.id, instance);
    const manager = new InstanceManager(undefined, contextPort);

    const sendPromise = manager.sendInput(
      instance.id,
      'Explain the migration sequencing and recovery behavior',
      undefined,
      { autoContinuation: true, signal: new AbortController().signal },
    );
    await advancePastContextDeadline();
    await sendPromise;

    rlm.resolve({
      context: 'late automatic context',
      tokens: 10,
      sectionsAccessed: ['s1'],
      durationMs: 501,
      source: 'semantic',
    });
    unified.resolve(null);
    indexed.resolve(null);
    await vi.advanceTimersByTimeAsync(0);
    await flushMicrotasks();

    expect(mockQueueRetrievedContext).toHaveBeenCalledWith(
      instance.id,
      expect.stringContaining('late automatic context'),
      6,
    );
  });

  it('fails slash-command sends when command resolution exceeds the preflight deadline', async () => {
    mockCommandExecuteCommandString.mockImplementation(() => new Promise(() => undefined));
    const instance = makeInstance();
    mockStateInstances.set(instance.id, instance);
    const manager = new InstanceManager(undefined, createContextPort());

    const sendResult = manager
      .sendInput(instance.id, '/explain src/main/index.ts')
      .then(
        () => ({ status: 'resolved' as const }),
        (error: unknown) => ({ status: 'rejected' as const, error }),
      );

    await flushMicrotasks();
    await vi.advanceTimersByTimeAsync(5_100);
    await flushMicrotasks();

    const result = await Promise.race([
      sendResult,
      Promise.resolve({ status: 'pending' as const }),
    ]);

    expect(result.status).toBe('rejected');
    expect(result.status === 'rejected' ? result.error : undefined).toMatchObject({
      message: expect.stringContaining('Slash command resolution timed out'),
    });
    expect(mockCommunicationSendInput).not.toHaveBeenCalled();
  });

  it('injects scheduling rules into the context block on a later-turn scheduling request', async () => {
    const contextPort = createContextPort({
      buildRlmContext: vi.fn().mockResolvedValue(null),
      buildUnifiedMemoryContext: vi.fn().mockResolvedValue(null),
    });
    mockIndexedBuildContext.mockResolvedValue(null);
    mockIndexedFormatContextBlock.mockReturnValue(null);
    const instance = makeInstance();
    mockStateInstances.set(instance.id, instance);
    const manager = new InstanceManager(undefined, contextPort);

    await manager.sendInput(instance.id, 'please create an automation for this');

    const contextBlock = mockCommunicationSendInput.mock.calls[0]?.[3] as string | null;
    expect(contextBlock).toContain('## Harness scheduling rules');
  });

  it('adds scheduling rules alongside retrieved context without dropping it', async () => {
    const contextPort = createContextPort({
      buildRlmContext: vi.fn().mockResolvedValue({
        context: 'rlm context',
        tokens: 10,
        sectionsAccessed: ['s1'],
        durationMs: 3,
        source: 'semantic',
      } satisfies RlmContextInfo),
      buildUnifiedMemoryContext: vi.fn().mockResolvedValue(null),
    });
    mockIndexedBuildContext.mockResolvedValue(null);
    mockIndexedFormatContextBlock.mockReturnValue(null);
    const instance = makeInstance();
    mockStateInstances.set(instance.id, instance);
    const manager = new InstanceManager(undefined, contextPort);

    await manager.sendInput(instance.id, 'schedule the migration review reminder daily');

    const contextBlock = mockCommunicationSendInput.mock.calls[0]?.[3] as string | null;
    expect(contextBlock).toContain('## Harness scheduling rules');
    expect(contextBlock).toContain('[RLM]\nrlm context');
  });

  it('injects consensus rules on a later-turn high-risk validation request', async () => {
    const instance = makeInstance();
    mockStateInstances.set(instance.id, instance);
    const manager = new InstanceManager(undefined, createContextPort());

    await manager.sendInput(instance.id, 'run a consensus check on this migration');

    expect(mockCommunicationSendInput.mock.calls[0]?.[1]).toBe(
      'run a consensus check on this migration',
    );
    const contextBlock = mockCommunicationSendInput.mock.calls[0]?.[3] as string | null;
    expect(contextBlock).toContain('## Harness consensus rules');
    expect(contextBlock).not.toContain('## Harness commands');
  });

  it('does not inject guidance for routine messages', async () => {
    const instance = makeInstance();
    mockStateInstances.set(instance.id, instance);
    const manager = new InstanceManager(undefined, createContextPort());

    await manager.sendInput(instance.id, 'fix the failing test');

    const contextBlock = mockCommunicationSendInput.mock.calls[0]?.[3] as string | null;
    expect(contextBlock ?? '').not.toContain('## Harness scheduling rules');
  });
});
