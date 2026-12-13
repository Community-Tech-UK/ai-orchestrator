/**
 * Tests that InstanceManager re-emits 'provider:normalized-event' from its
 * internal InstanceCommunicationManager onto itself, so main/index.ts can
 * forward those envelopes to the renderer via IPC (wave2-task19-minimal).
 *
 * Uses the same vi.mock() approach as instance-manager.spec.ts.
 * vi.mock() paths are relative to THIS file:
 *   src/main/instance/__tests__/instance-manager.normalized-event.spec.ts
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { EventEmitter } from 'events';
import type { ProviderRuntimeEventEnvelope } from '@contracts/types/provider-runtime-events';
import type { Instance, OutputMessage } from '../../../shared/types/instance.types';

// ---------------------------------------------------------------------------
// Fake communication manager — returned by the mocked constructor.
// Captured at module scope so tests can emit events on it.
// ---------------------------------------------------------------------------
let fakeCommunication: EventEmitter;
let capturedCommunicationDeps: Record<string, unknown> | undefined;

vi.mock('../instance-communication', () => {
  return {
    InstanceCommunicationManager: vi.fn().mockImplementation(function (deps: Record<string, unknown>) {
      capturedCommunicationDeps = deps;
      fakeCommunication = new EventEmitter();
      // Minimal surface expected by InstanceManager
      (fakeCommunication as EventEmitter & Record<string, unknown>)['addToOutputBuffer'] = vi.fn();
      (fakeCommunication as EventEmitter & Record<string, unknown>)['setupInputHandling'] = vi.fn();
      return fakeCommunication;
    }),
  };
});

// ---------------------------------------------------------------------------
// All the other mocks required to get through InstanceManager's constructor.
// Copied / condensed from instance-manager.spec.ts.
// ---------------------------------------------------------------------------

vi.mock('electron', () => ({
  app: {
    getPath: vi.fn((name: string) => {
      if (name === 'home') return '/home/testuser';
      if (name === 'userData') return '/tmp/test-userData';
      return '/tmp/test-path';
    }),
    isPackaged: false,
  },
}));

vi.mock('electron-store', () => ({
  default: vi.fn().mockImplementation(() => ({
    store: {
      defaultYoloMode: false,
      defaultWorkingDirectory: '',
      defaultCli: 'auto',
      defaultModel: 'opus',
      theme: 'dark',
      maxChildrenPerParent: 10,
      maxTotalInstances: 20,
      autoTerminateIdleMinutes: 30,
      allowNestedOrchestration: false,
      outputBufferSize: 500,
      enableDiskStorage: true,
      maxDiskStorageMB: 500,
      memoryWarningThresholdMB: 1024,
      autoTerminateOnMemoryPressure: true,
      persistSessionContent: true,
      fontSize: 14,
      contextWarningThreshold: 80,
      showToolMessages: true,
      showThinking: true,
      thinkingDefaultExpanded: false,
      maxRecentDirectories: 20,
      customModelOverride: '',
      parserBufferMaxKB: 512,
    },
    path: '/tmp/test-userData/settings.json',
    get: vi.fn(),
    set: vi.fn(),
    clear: vi.fn(),
  })),
}));

vi.mock('../../core/config/settings-manager', () => ({
  getSettingsManager: vi.fn(() => ({
    getAll: vi.fn(() => ({
      defaultYoloMode: false,
      defaultWorkingDirectory: '',
      defaultCli: 'auto',
      defaultModel: 'opus',
      theme: 'dark',
      maxChildrenPerParent: 10,
      maxTotalInstances: 20,
      autoTerminateIdleMinutes: 30,
      allowNestedOrchestration: false,
      outputBufferSize: 500,
      enableDiskStorage: true,
      maxDiskStorageMB: 500,
      memoryWarningThresholdMB: 1024,
      autoTerminateOnMemoryPressure: true,
      persistSessionContent: true,
      fontSize: 14,
      contextWarningThreshold: 80,
      showToolMessages: true,
      showThinking: true,
      thinkingDefaultExpanded: false,
      maxRecentDirectories: 20,
      customModelOverride: '',
      parserBufferMaxKB: 512,
    })),
    get: vi.fn(),
    on: vi.fn(),
    emit: vi.fn(),
  })),
  SettingsManager: vi.fn().mockImplementation(() => ({
    getAll: vi.fn(() => ({})),
    get: vi.fn(),
    on: vi.fn(),
  })),
}));

vi.mock('../../logging/logger', () => ({
  getLogger: vi.fn(() => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  })),
  getLogManager: vi.fn(() => ({
    getLogger: vi.fn(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() })),
  })),
}));

function makeMockAdapter() {
  const adapter = new EventEmitter() as EventEmitter & {
    spawn: () => Promise<number>;
    sendInput: () => Promise<void>;
    terminate: () => Promise<void>;
    isRunning: () => boolean;
  };
  adapter.spawn = vi.fn().mockResolvedValue(12345);
  adapter.sendInput = vi.fn().mockResolvedValue(undefined);
  adapter.terminate = vi.fn().mockResolvedValue(undefined);
  adapter.isRunning = vi.fn().mockReturnValue(true);
  return adapter;
}

vi.mock('../../cli/adapters/adapter-factory', () => ({
  createCliAdapter: vi.fn(() => makeMockAdapter()),
  resolveCliType: vi.fn().mockResolvedValue('claude'),
  getCliDisplayName: vi.fn(() => 'Claude Code'),
}));

vi.mock('../../cli/hooks/hook-path-resolver', () => ({
  ensureHookScript: vi.fn(() => '/tmp/test-hooks/defer-permission-hook.mjs'),
}));

vi.mock('../auto-title-service', () => ({
  getAutoTitleService: vi.fn(() => ({
    maybeGenerateTitle: vi.fn().mockResolvedValue(undefined),
    clearInstance: vi.fn(),
  })),
}));

vi.mock('../../cli/cli-detection', () => ({
  CliDetectionService: {
    getInstance: vi.fn().mockReturnValue({
      detectAll: vi.fn().mockResolvedValue({ available: [] }),
      detectCli: vi.fn().mockResolvedValue({ name: 'claude', version: '2.0.0' }),
    }),
  },
}));

vi.mock('../../process', () => ({
  getSupervisorTree: vi.fn(() => ({
    registerInstance: vi.fn().mockReturnValue({ supervisorNodeId: 's1', workerNodeId: 'w1' }),
    unregisterInstance: vi.fn(),
    terminate: vi.fn(),
  })),
}));

vi.mock('../../process/supervisor-tree', () => ({
  getSupervisorTree: vi.fn(() => ({
    registerInstance: vi.fn().mockReturnValue({ supervisorNodeId: 's1', workerNodeId: 'w1' }),
    unregisterInstance: vi.fn(),
    terminate: vi.fn(),
  })),
  SupervisorTree: {
    getInstance: vi.fn(() => ({
      registerInstance: vi.fn().mockReturnValue({ supervisorNodeId: 's1', workerNodeId: 'w1' }),
      unregisterInstance: vi.fn(),
    })),
    _resetForTesting: vi.fn(),
  },
}));

vi.mock('../../agents/agent-registry', () => ({
  getAgentRegistry: vi.fn(() => ({ resolveAgent: vi.fn() })),
}));

vi.mock('../../../shared/types/agent.types', () => ({
  getDefaultAgent: vi.fn(() => ({ id: 'build', name: 'Build', mode: 'build' })),
  getAgentById: vi.fn(() => ({ id: 'build', name: 'Build', mode: 'build' })),
}));

vi.mock('../../security/permission-manager', () => ({
  getPermissionManager: vi.fn(() => ({
    loadProjectRules: vi.fn(),
    checkPermission: vi.fn().mockReturnValue({ action: 'prompt' }),
    recordUserDecision: vi.fn(),
  })),
}));

vi.mock('../../../shared/utils/permission-mapper', () => ({
  getDisallowedTools: vi.fn().mockReturnValue([]),
}));

vi.mock('../../orchestration/orchestration-protocol', () => ({
  generateChildPrompt: vi.fn().mockReturnValue('child prompt'),
  formatCommandResponse: vi.fn(() => '[Orchestrator Response]'),
}));

vi.mock('../../commands/command-manager', () => ({
  getCommandManager: vi.fn(() => ({ getCommandByName: vi.fn().mockReturnValue(null) })),
}));

vi.mock('../../commands/markdown-command-registry', () => ({
  getMarkdownCommandRegistry: vi.fn(() => ({ getCommand: vi.fn().mockResolvedValue(null) })),
}));

vi.mock('../../orchestration/task-manager', () => ({
  getTaskManager: vi.fn(() => ({
    startTimeoutChecker: vi.fn(),
    stopTimeoutChecker: vi.fn(),
    getTaskByChildId: vi.fn().mockReturnValue(null),
    cleanupChildTasks: vi.fn(),
  })),
}));

vi.mock('../../orchestration/child-result-storage', () => ({
  getChildResultStorage: vi.fn(() => ({
    whenReported: vi.fn().mockResolvedValue(undefined),
    hasResult: vi.fn().mockReturnValue(false),
    storeFromOutputBuffer: vi.fn().mockResolvedValue(undefined),
    getChildSummary: vi.fn().mockResolvedValue(null),
  })),
}));

vi.mock('../../routing', () => ({
  getModelRouter: vi.fn(() => ({
    route: vi.fn().mockReturnValue({ model: 'claude-sonnet', provider: 'claude' }),
  })),
}));

vi.mock('../../rlm/context-manager', () => {
  const rlmInstance = {
    initSession: vi.fn().mockResolvedValue(undefined),
    endSession: vi.fn(),
    query: vi.fn().mockResolvedValue({ sections: [] }),
    ingest: vi.fn(),
    createStore: vi.fn().mockResolvedValue('store-id'),
    deleteStore: vi.fn().mockResolvedValue(undefined),
  };
  const RLMContextManagerMock = vi.fn().mockImplementation(() => rlmInstance);
  Object.assign(RLMContextManagerMock, { getInstance: vi.fn().mockReturnValue(rlmInstance) });
  return { RLMContextManager: RLMContextManagerMock };
});

vi.mock('../../memory', () => ({
  getUnifiedMemory: vi.fn(() => ({
    retrieve: vi.fn().mockResolvedValue({ results: [] }),
    processInput: vi.fn().mockResolvedValue(undefined),
    ingest: vi.fn(),
  })),
  getMemoryMonitor: vi.fn(() => ({
    on: vi.fn(),
    start: vi.fn(),
    stop: vi.fn(),
    getStats: vi.fn().mockReturnValue({ heapUsedMB: 100 }),
    getPressureLevel: vi.fn().mockReturnValue('normal'),
  })),
  getOutputStorageManager: vi.fn(() => ({
    appendMessages: vi.fn().mockResolvedValue(undefined),
    loadMessages: vi.fn().mockResolvedValue([]),
    getInstanceStats: vi.fn().mockReturnValue({ totalMessages: 0 }),
    getTotalStats: vi.fn().mockReturnValue({ totalMessages: 0, totalSizeMB: 0 }),
    deleteInstance: vi.fn().mockResolvedValue(undefined),
  })),
}));

vi.mock('../../persistence/output-storage', () => ({
  getOutputStorageManager: vi.fn(() => ({
    appendMessages: vi.fn().mockResolvedValue(undefined),
    loadMessages: vi.fn().mockResolvedValue([]),
    getInstanceStats: vi.fn().mockReturnValue({ totalMessages: 0 }),
    getTotalStats: vi.fn().mockReturnValue({ totalMessages: 0, totalSizeMB: 0 }),
    deleteInstance: vi.fn().mockResolvedValue(undefined),
  })),
}));

vi.mock('../../memory/output-storage', () => ({
  getOutputStorageManager: vi.fn(() => ({
    appendMessages: vi.fn().mockResolvedValue(undefined),
    loadMessages: vi.fn().mockResolvedValue([]),
    getInstanceStats: vi.fn().mockReturnValue({ totalMessages: 0 }),
    getTotalStats: vi.fn().mockReturnValue({ totalMessages: 0, totalSizeMB: 0 }),
    deleteInstance: vi.fn().mockResolvedValue(undefined),
  })),
}));

vi.mock('../../history', () => ({
  getHistoryManager: vi.fn(() => ({ archiveInstance: vi.fn().mockResolvedValue(undefined) })),
}));

vi.mock('../../observation/policy-adapter', () => ({
  getPolicyAdapter: vi.fn(() => ({
    buildObservationContext: vi.fn().mockResolvedValue(null),
  })),
}));

vi.mock('../../memory/wake-context-builder', () => ({
  getWakeContextBuilder: vi.fn(() => ({ getWakeUpText: vi.fn(() => '') })),
}));

vi.mock('../../memory/project-knowledge-coordinator', () => ({
  getProjectKnowledgeCoordinator: vi.fn(() => ({ ensureProjectKnown: vi.fn().mockResolvedValue(undefined) })),
}));

vi.mock('../../context/jit-loader', () => {
  const jitInstance = {
    load: vi.fn().mockResolvedValue(null),
    registerLoader: vi.fn(),
    unregisterLoader: vi.fn(),
    registerResource: vi.fn(),
    unregisterResource: vi.fn(),
    clearResources: vi.fn(),
    loadAll: vi.fn().mockResolvedValue([]),
  };
  return {
    JITContextLoader: vi.fn().mockImplementation(() => jitInstance),
    getJITLoader: vi.fn(() => jitInstance),
    FileSystemLoader: vi.fn().mockImplementation(() => ({ load: vi.fn().mockResolvedValue(null) })),
    MemoryStoreLoader: vi.fn().mockImplementation(() => ({ load: vi.fn().mockResolvedValue(null) })),
  };
});

vi.mock('../../hooks/hook-manager', () => ({
  getHookManager: vi.fn(() => ({
    executeHook: vi.fn().mockResolvedValue(undefined),
    triggerLifecycleHooks: vi.fn().mockResolvedValue({ blocked: false }),
  })),
}));

vi.mock('../../core/error-recovery', () => ({
  getErrorRecoveryManager: vi.fn(() => ({ handleError: vi.fn() })),
}));

vi.mock('../../../shared/types/error-recovery.types', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../shared/types/error-recovery.types')>();
  return {
    ...actual,
    ErrorCategory: {
      ...actual.ErrorCategory,
      PROCESS: 'process',
      TIMEOUT: 'timeout',
    },
  };
});

vi.mock('../../../shared/types/provider.types', async (importOriginal) => ({
  // Spread the real module so eval-time consumers (e.g. cursor-cli-adapter.models
  // referencing PROVIDER_MODEL_LIST) load; explicit stubs below still override.
  ...(await importOriginal<typeof import('../../../shared/types/provider.types')>()),
  COPILOT_MODELS: {
    AUTO: 'auto',
    CLAUDE_SONNET_46: 'claude-sonnet-4.6',
    CLAUDE_SONNET_45: 'claude-sonnet-4.5',
    CLAUDE_HAIKU_45: 'claude-haiku-4.5',
    CLAUDE_OPUS_47: 'claude-opus-4.7',
    CLAUDE_OPUS_46: 'claude-opus-4.6',
    CLAUDE_SONNET_4: 'claude-sonnet-4',
    GPT55: 'gpt-5.5',
    GPT53_CODEX: 'gpt-5.3-codex',
    GPT52_CODEX: 'gpt-5.2-codex',
    GPT52: 'gpt-5.2',
    GPT55_MINI: 'gpt-5.5-mini',
    GPT5_MINI: 'gpt-5-mini',
    GPT41: 'gpt-4.1',
    GEMINI_3_1_PRO: 'gemini-3.1-pro-preview',
    GEMINI_3_PRO: 'gemini-3-pro-preview',
    GEMINI_3_FLASH: 'gemini-3-flash-preview',
    GEMINI_25_PRO: 'gemini-2.5-pro',
    GEMINI_25_FLASH: 'gemini-2.5-flash',
  },
  getModelsForProvider: vi.fn().mockReturnValue([]),
  getProviderModelContextWindow: vi.fn(() => 200000),
  isModelTier: vi.fn().mockReturnValue(false),
  looksLikeCodexModelId: vi.fn().mockReturnValue(false),
  resolveModelForTier: vi.fn().mockReturnValue(undefined),
  MODEL_PRICING: {},
}));

vi.mock('../../../shared/types/supervision.types', () => ({
  createDefaultContextInheritance: vi.fn().mockReturnValue({
    inheritWorkingDirectory: true,
    inheritYoloMode: false,
    inheritAgentSettings: false,
  }),
}));

vi.mock('../../../shared/constants/limits', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../shared/constants/limits')>();
  return {
    ...actual,
    LIMITS: {
      ...actual.LIMITS,
      OUTPUT_BATCH_INTERVAL_MS: 100,
      OUTPUT_BUFFER_MAX_SIZE: 500,
      DEFAULT_MAX_CONTEXT_TOKENS: 1000000,
    },
  };
});

let idCounter = 0;
vi.mock('../../../shared/utils/id-generator', () => ({
  generateId: vi.fn(() => `test-id-${++idCounter}`),
  generateInstanceId: vi.fn(() => `test-id-${++idCounter}`),
  generatePrefixedId: vi.fn((prefix: string) => `${prefix}-test-${++idCounter}`),
  generateShortId: vi.fn(() => `short-${++idCounter}`),
  generateToken: vi.fn(() => `token-${++idCounter}`),
  generateTimestampedId: vi.fn(() => `ts-${++idCounter}`),
  generateOrchestrationId: vi.fn((type: string) => `${type}-${++idCounter}`),
  INSTANCE_ID_PREFIXES: { claude: 'c', gemini: 'g', codex: 'x', copilot: 'p', generic: 'i' },
  ORCHESTRATION_ID_PREFIXES: { debate: 'd', consensus: 'n', verification: 'v', worktree: 'w' },
}));

vi.mock('fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs/promises')>();
  return {
    ...actual,
    readFile: vi.fn().mockRejectedValue(Object.assign(new Error('ENOENT'), { code: 'ENOENT' })),
    writeFile: vi.fn().mockResolvedValue(undefined),
    mkdir: vi.fn().mockResolvedValue(undefined),
    readdir: vi.fn().mockResolvedValue([]),
  };
});

vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  return {
    ...actual,
    existsSync: vi.fn().mockReturnValue(false),
    copyFileSync: vi.fn(),
    mkdirSync: vi.fn(),
    readdirSync: vi.fn().mockReturnValue([]),
  };
});

vi.mock('../../learning/outcome-tracker', () => ({
  OutcomeTracker: {
    getInstance: vi.fn().mockReturnValue({
      recordOutcome: vi.fn(),
      initialize: vi.fn().mockResolvedValue(undefined),
    }),
  },
}));

vi.mock('../../learning/strategy-learner', () => ({
  StrategyLearner: {
    getInstance: vi.fn().mockReturnValue({
      learnFromOutcome: vi.fn(),
      initialize: vi.fn().mockResolvedValue(undefined),
    }),
  },
}));

vi.mock('../../../shared/types/command.types', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../shared/types/command.types')>()),
  parseCommandString: vi.fn().mockReturnValue(null),
  resolveTemplate: vi.fn((t: string) => t),
}));

vi.mock('../../persistence/rlm-database', () => ({
  RLMDatabase: vi.fn().mockImplementation(() => ({
    initialize: vi.fn().mockResolvedValue(undefined),
    query: vi.fn().mockReturnValue([]),
    insert: vi.fn(),
    close: vi.fn(),
  })),
  getRLMDatabase: vi.fn(() => ({
    initialize: vi.fn().mockResolvedValue(undefined),
    query: vi.fn().mockReturnValue([]),
    insert: vi.fn(),
    close: vi.fn(),
  })),
}));

// ---------------------------------------------------------------------------
// Import after all mocks are defined
// ---------------------------------------------------------------------------
import { InstanceManager } from '../instance-manager';
import { InstanceSettledTracker } from '../instance-settled-tracker';
import { DoomLoopDetector, getDoomLoopDetector, type ToolLoopDetectionEvent } from '../../orchestration/doom-loop-detector';
import { getSettingsManager } from '../../core/config/settings-manager';

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('InstanceManager provider:normalized-event emission', () => {
  beforeEach(() => {
    idCounter = 0;
    capturedCommunicationDeps = undefined;
  });

  it('publishes provider runtime envelopes through the manager sequencer', () => {
    const manager = new InstanceManager();

    const envelope: ProviderRuntimeEventEnvelope = {
      eventId: 'a1b2c3d4-e5f6-4890-abcd-ef0123456789',
      seq: 0,
      timestamp: Date.now(),
      provider: 'claude',
      instanceId: 'inst-1',
      event: { kind: 'output', content: 'hello' },
    };

    const received: ProviderRuntimeEventEnvelope[] = [];
    manager.on('provider:normalized-event', (env) => received.push(env));

    const emitProviderRuntimeEvent = capturedCommunicationDeps?.['emitProviderRuntimeEvent'];
    expect(typeof emitProviderRuntimeEvent).toBe('function');
    (emitProviderRuntimeEvent as (
      instanceId: string,
      event: ProviderRuntimeEventEnvelope['event'],
      options?: {
        provider?: ProviderRuntimeEventEnvelope['provider'];
        raw?: ProviderRuntimeEventEnvelope['raw'];
      },
    ) => void)('inst-1', envelope.event, {
      provider: 'claude',
      raw: { source: 'adapter-event:output', payload: { nativeType: 'assistant' } },
    });

    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({
      provider: 'claude',
      instanceId: 'inst-1',
      event: envelope.event,
      raw: { source: 'adapter-event:output', payload: { nativeType: 'assistant' } },
      seq: 0,
    });
  });

  it('emits every raw-backed ingress before renderer status deduplication', () => {
    const manager = new InstanceManager();
    const rawEvents: ProviderRuntimeEventEnvelope[] = [];
    const normalizedEvents: ProviderRuntimeEventEnvelope[] = [];
    manager.on('provider:raw-event', (env) => rawEvents.push(env));
    manager.on('provider:normalized-event', (env) => normalizedEvents.push(env));

    const emitProviderRuntimeEvent = capturedCommunicationDeps?.['emitProviderRuntimeEvent'];
    expect(typeof emitProviderRuntimeEvent).toBe('function');
    const emit = emitProviderRuntimeEvent as (
      instanceId: string,
      event: ProviderRuntimeEventEnvelope['event'],
      options: { provider: ProviderRuntimeEventEnvelope['provider']; raw: NonNullable<ProviderRuntimeEventEnvelope['raw']> },
    ) => void;
    const raw = { source: 'adapter-event:status', payload: 'busy' };

    emit('inst-raw', { kind: 'status', status: 'busy' }, { provider: 'claude', raw });
    emit('inst-raw', { kind: 'status', status: 'busy' }, { provider: 'claude', raw });

    expect(rawEvents).toHaveLength(2);
    expect(rawEvents.map((event) => event.seq)).toEqual([0, 1]);
    expect(normalizedEvents).toHaveLength(1);
  });

  it('captures a user echo without publishing a duplicate renderer event', () => {
    const manager = new InstanceManager();
    const rawEvents: ProviderRuntimeEventEnvelope[] = [];
    const normalizedEvents: ProviderRuntimeEventEnvelope[] = [];
    manager.on('provider:raw-event', (env) => rawEvents.push(env));
    manager.on('provider:normalized-event', (env) => normalizedEvents.push(env));

    const captureProviderRuntimeEvent = capturedCommunicationDeps?.['captureProviderRuntimeEvent'];
    expect(typeof captureProviderRuntimeEvent).toBe('function');
    (captureProviderRuntimeEvent as (
      instanceId: string,
      event: ProviderRuntimeEventEnvelope['event'],
      options: { provider: ProviderRuntimeEventEnvelope['provider']; raw: NonNullable<ProviderRuntimeEventEnvelope['raw']> },
    ) => void)('inst-user-echo', {
      kind: 'output',
      content: 'user prompt',
      messageType: 'user',
    }, {
      provider: 'claude',
      raw: { source: 'adapter-event:output', payload: { type: 'user', content: 'user prompt' } },
    });

    expect(rawEvents).toHaveLength(1);
    expect(rawEvents[0]).toMatchObject({ event: { kind: 'output', messageType: 'user' } });
    expect(normalizedEvents).toHaveLength(0);
  });
});

describe('InstanceManager settled events', () => {
  function output(type: OutputMessage['type'], timestamp: number): OutputMessage {
    return {
      id: `${type}-${timestamp}`,
      timestamp,
      type,
      content: type,
    };
  }

  function instance(overrides: Partial<Instance> = {}): Instance {
    return {
      id: 'inst-settled',
      displayName: 'Settled test',
      createdAt: 1_000,
      historyThreadId: 'thread-settled',
      parentId: null,
      childrenIds: [],
      supervisorNodeId: '',
      workerNodeId: undefined,
      depth: 0,
      terminationPolicy: 'terminate-children',
      launchMode: 'orchestrated',
      contextInheritance: {} as Instance['contextInheritance'],
      agentId: 'build',
      agentMode: 'build',
      planMode: { enabled: false, state: 'off' },
      status: 'idle',
      contextUsage: { used: 0, total: 200000, percentage: 0 },
      lastActivity: 1_200,
      processId: null,
      providerSessionId: 'session-settled',
      sessionId: 'session-settled',
      restartEpoch: 0,
      workingDirectory: '/tmp/project',
      yoloMode: false,
      provider: 'claude',
      executionLocation: { type: 'local' },
      outputBuffer: [output('assistant', 1_100)],
      outputBufferMaxSize: 1000,
      communicationTokens: new Map(),
      subscribedTo: [],
      totalTokensUsed: 0,
      requestCount: 0,
      errorCount: 0,
      restartCount: 0,
      ...overrides,
    };
  }

  function lightweightTracker(current: Instance): {
    emitter: EventEmitter;
    tracker: InstanceSettledTracker;
  } {
    const emitter = new EventEmitter();
    const tracker = new InstanceSettledTracker({
      getInstance: (id: string) => (id === current.id ? current : undefined),
      emitter,
    });
    return { emitter, tracker };
  }

  it('emits instance:settled only after the state-machine predicate passes', () => {
    const current = instance();
    const { emitter, tracker } = lightweightTracker(current);
    const settled: unknown[] = [];
    emitter.on('instance:settled', (event) => settled.push(event));

    tracker.maybeEmit(current.id);

    expect(settled).toHaveLength(1);
    expect(settled[0]).toMatchObject({
      instanceId: current.id,
      status: 'idle',
      outputMessageId: 'assistant-1100',
    });
  });

  it('waits for a later instance:settled event and re-checks the watched turn timestamp', async () => {
    const current = instance({
      outputBuffer: [output('assistant', 900)],
    });
    const { emitter, tracker } = lightweightTracker(current);
    const waiting = tracker.waitForSettled(current.id, {
      afterTimestamp: 1_000,
      timeoutMs: 1_000,
      debounceMs: 0,
    });

    current.outputBuffer.push(output('assistant', 1_100));
    emitter.emit('instance:settled', {
      instanceId: current.id,
      status: 'idle',
      timestamp: Date.now(),
      instance: current,
    });

    await expect(waiting).resolves.toBe(current);
  });
});

// ---------------------------------------------------------------------------
// WS-A2: result-aware tool-loop protection wiring
// ---------------------------------------------------------------------------

describe('InstanceManager tool-loop detector wiring (WS-A2)', () => {
  beforeEach(() => {
    idCounter = 0;
    capturedCommunicationDeps = undefined;
    DoomLoopDetector._resetForTesting();
  });

  function repeatToolRoundTrip(manager: InstanceManager, instanceId: string, count: number): void {
    for (let i = 0; i < count; i++) {
      manager.emitProviderRuntimeEvent(instanceId, {
        kind: 'tool_use',
        toolName: 'read_file',
        toolUseId: `call-${i}`,
        input: { path: '/tmp/same.txt' },
      });
      manager.emitProviderRuntimeEvent(instanceId, {
        kind: 'tool_result',
        toolName: 'read_file',
        toolUseId: `call-${i}`,
        success: true,
        output: 'identical content',
      });
    }
  }

  it('a synthetic normalized tool_use/tool_result stream reaches the doom-loop detector', () => {
    const manager = new InstanceManager();
    const detected: ToolLoopDetectionEvent[] = [];
    getDoomLoopDetector().on('tool-loop-detected', (event: ToolLoopDetectionEvent) => detected.push(event));

    repeatToolRoundTrip(manager, 'inst-loop', 3);

    expect(detected).toHaveLength(1);
    expect(detected[0]).toMatchObject({
      instanceId: 'inst-loop',
      detector: 'repeat-no-progress',
      severity: 'warn',
      toolName: 'read_file',
    });
  });

  it('does not auto-interrupt when toolLoopAutoInterrupt is off (default)', () => {
    const manager = new InstanceManager();
    const interruptSpy = vi.spyOn(manager, 'interruptInstance').mockReturnValue(true);

    // 6 identical round trips crosses the default critical threshold (3 x 2).
    repeatToolRoundTrip(manager, 'inst-loop', 6);

    expect(interruptSpy).not.toHaveBeenCalled();
  });

  it('auto-interrupts exactly once when toolLoopAutoInterrupt is on and a critical detection fires', () => {
    vi.mocked(getSettingsManager).mockReturnValueOnce({
      getAll: vi.fn(() => ({})),
      get: vi.fn((key: string) => (key === 'toolLoopAutoInterrupt' ? true : undefined)),
      on: vi.fn(),
      emit: vi.fn(),
    } as unknown as ReturnType<typeof getSettingsManager>);

    const manager = new InstanceManager();
    const interruptSpy = vi.spyOn(manager, 'interruptInstance').mockReturnValue(true);

    // 8 identical round trips: crosses both the warn (3) and critical (6) thresholds,
    // then keeps going — the idempotency guard must still cap this at one interrupt.
    repeatToolRoundTrip(manager, 'inst-loop', 8);

    expect(interruptSpy).toHaveBeenCalledTimes(1);
    expect(interruptSpy).toHaveBeenCalledWith('inst-loop', 'tool-loop-auto');
  });

  it('uses constructor-injected interrupt instead of a post-construction spy', () => {
    const interruptInstance = vi.fn(() => true);
    const manager = new InstanceManager(undefined, undefined, {
      getAutoInterruptSetting: () => true,
      interruptInstance,
    });

    repeatToolRoundTrip(manager, 'inst-loop', 8);

    expect(interruptInstance).toHaveBeenCalledTimes(1);
    expect(interruptInstance).toHaveBeenCalledWith('inst-loop');
  });
});

// ---------------------------------------------------------------------------
// LT-062: non-ACP providers (Claude/Codex/Gemini/Antigravity/Ollama) surface
// tool activity as 'output' messages, not raw tool_use/tool_result events —
// InstanceManager.publishOutput() funnels every OutputMessage through this
// same emitProviderRuntimeEvent() call, as a 'output' kind. Prove the bridge
// reaches the detector through the real InstanceManager entry point, not
// just the wiring module in isolation.
// ---------------------------------------------------------------------------

describe('InstanceManager tool-loop detector wiring — LT-062 output-message bridge', () => {
  beforeEach(() => {
    idCounter = 0;
    capturedCommunicationDeps = undefined;
    DoomLoopDetector._resetForTesting();
  });

  it('a Claude-shaped tool_use output paired with a raw tool_result reaches the detector', () => {
    const manager = new InstanceManager();
    const detected: ToolLoopDetectionEvent[] = [];
    getDoomLoopDetector().on('tool-loop-detected', (event: ToolLoopDetectionEvent) => detected.push(event));

    for (let i = 0; i < 3; i++) {
      manager.emitProviderRuntimeEvent('inst-claude', {
        kind: 'output',
        content: 'Using tool: Bash',
        messageType: 'tool_use',
        metadata: { name: 'Bash', id: `c${i}`, input: { command: 'cat watch.txt' } },
      });
      manager.emitProviderRuntimeEvent('inst-claude', {
        kind: 'tool_result',
        toolName: 'Bash',
        toolUseId: `c${i}`,
        success: true,
        output: 'unchanged contents',
      });
    }

    expect(detected).toHaveLength(1);
    expect(detected[0]).toMatchObject({
      instanceId: 'inst-claude',
      detector: 'repeat-no-progress',
      severity: 'warn',
      toolName: 'Bash',
    });
  });

  it('an ACP output echo alongside its own raw tool_use/tool_result is not double-counted', () => {
    const manager = new InstanceManager();
    const detected: ToolLoopDetectionEvent[] = [];
    getDoomLoopDetector().on('tool-loop-detected', (event: ToolLoopDetectionEvent) => detected.push(event));

    for (let i = 0; i < 3; i++) {
      manager.emitProviderRuntimeEvent('inst-acp', {
        kind: 'tool_use',
        toolName: 'edit',
        toolUseId: `c${i}`,
        // A populated rawInput: a `{ kind }`-only ACP argument object is
        // "uncaptured" (see tool-call-argument-material.ts) and fails open,
        // which would mask the double-counting this test guards against.
        input: { kind: 'edit', rawInput: { path: 'watch.txt' } },
      });
      manager.emitProviderRuntimeEvent('inst-acp', {
        kind: 'output',
        content: 'title',
        messageType: 'tool_use',
        metadata: { toolCallId: `c${i}`, kind: 'edit', name: 'edit', transport: 'acp' },
      });
      manager.emitProviderRuntimeEvent('inst-acp', {
        kind: 'tool_result',
        toolName: 'edit',
        toolUseId: `c${i}`,
        success: true,
        output: 'same',
      });
    }

    // If the ACP 'output' echo were also counted, 3 rounds would look like 6
    // recorded pairs and would already be at/past critical (escalation x2).
    expect(detected).toHaveLength(1);
    expect(detected[0]).toMatchObject({ severity: 'warn', count: 3 });
  });
});
