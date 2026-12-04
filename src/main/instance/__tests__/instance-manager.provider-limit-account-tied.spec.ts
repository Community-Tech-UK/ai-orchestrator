/**
 * The one line that tells the provider-limit handler a session belongs to a job Harness runs on one account.
 *
 * `InstanceManager` configures the handler with `getProviderModel`, and the handler reads its `accountTied` to give
 * such a session no automatic resume (no timer, no durable resume automation): the job is over when it hits a limit,
 * and its ticket goes back on the Spare time list. The handler's own specs inject `getProviderModel`, so without this
 * file nothing fails when the manager stops passing the mark on.
 *
 * Mock preamble duplicated from `instance-manager.guidance-eligibility.spec.ts` (same pattern as the other
 * InstanceManager specs) so Vitest mock hoisting stays reliable.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Instance, OutputMessage } from '../../../shared/types/instance.types';
import type { InstanceContextPort } from '../instance-context-port';
import type { RlmContextInfo, UnifiedMemoryContextInfo } from '../instance-types';
import { getInstanceProviderLimitHandler, type InstanceProviderLimitHandlerDeps } from '../instance-provider-limit-handler';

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

describe('InstanceManager tells the provider-limit handler which sessions are tied to one account', () => {
  beforeAll(async () => {
    ({ InstanceManager } = await import('../instance-manager'));
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mockStateInstances.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    getInstanceProviderLimitHandler()._resetForTesting();
  });

  function configuredDeps(): InstanceProviderLimitHandlerDeps {
    const configure = vi.spyOn(getInstanceProviderLimitHandler(), 'configure');
    new InstanceManager(undefined, createContextPort());
    const deps = configure.mock.calls.at(-1)?.[0];
    expect(deps).toBeDefined();
    return deps!;
  }

  it('passes accountTied for a spare job\'s session and not for an ordinary one', () => {
    mockStateInstances.set('tied', makeInstance({ id: 'tied', accountTied: true, allowedAccountProfileIds: ['acct-2'] }));
    mockStateInstances.set('ordinary', makeInstance({ id: 'ordinary' }));
    const deps = configuredDeps();
    expect(deps.getProviderModel?.('tied')).toMatchObject({ provider: 'claude', accountTied: true });
    expect(deps.getProviderModel?.('ordinary')).toMatchObject({ provider: 'claude', accountTied: false });
    expect(deps.getProviderModel?.('missing')).toBeNull();
  });
});
