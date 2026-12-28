/**
 * InstanceManager sendInput Tests
 *
 * Split from instance-manager.spec.ts. Full mock preamble duplicated
 * (same pattern as instance-manager.normalized-event.spec.ts) so Vitest
 * mock hoisting stays reliable.
 *
 * Note: vi.mock() paths are resolved relative to THIS test file location:
 *   src/main/instance/__tests__/instance-manager.send-input.spec.ts
 * So paths like '../../cli/...' resolve to src/main/cli/...
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'events';
import Database from 'better-sqlite3';
import type { SqliteDriver } from '../../db/sqlite-driver';
import type { UserActionRequest } from '../../orchestration/orchestration-handler';

let admissionTestDb: SqliteDriver | undefined;

// These member sessions run on this Mac only so the adapter mock serves them; the real rule has its own spec.
const mockMemberSpawnGuard = vi.hoisted(() => vi.fn());
vi.mock('../lifecycle/member-session-spawn-guard', () => ({ assertMemberSpawnsOnTheirComputer: mockMemberSpawnGuard }));

const {
  mockCreateCliAdapter,
  mockCommandExecuteCommandString,
  mockIndexedBuildContext,
  mockIndexedFormatContextBlock,
  mockIndexedBuildFastPathResult,
  mockContextWorkerBuildProjectMemoryBrief,
  mockProjectMemoryBuildBrief,
  mockPromptHistoryRecord,
  mockPromptHistoryClearForInstance,
  mockSessionContinuity,
  mockResourceGovernorGetCreationBlockReason,
  mockLoopCoordinator,
  mockLoopStore,
  mockPrepareLoopStartConfig,
  mockAppendLoopStartPrompt,
  mockChatService,
  mockGetModelsForProvider,
  mockGetKnownCatalogModelIdsForProvider,
  mockGetDefaultModelForCli,
  mockGetProviderModelContextWindow,
  mockIsModelTier,
  mockLooksLikeCodexModelId,
  mockResolveModelForTier,
  mockLocalModelInventory,
  mockLocalModelRefresh,
  mockGuidanceLogInfo,
} = vi.hoisted(() => ({
  // Records the `HarnessGuidance` logger's info calls (the delivery log).
  mockGuidanceLogInfo: vi.fn(),
  mockCreateCliAdapter: vi.fn(),
  mockCommandExecuteCommandString: vi.fn().mockResolvedValue(null),
  mockIndexedBuildContext: vi.fn(),
  mockIndexedFormatContextBlock: vi.fn(),
  mockIndexedBuildFastPathResult: vi.fn(),
  mockContextWorkerBuildProjectMemoryBrief: vi.fn().mockResolvedValue(null),
  mockProjectMemoryBuildBrief: vi.fn().mockResolvedValue({
    text: '',
    sections: [],
    sources: [],
    stats: {
      projectKey: '/tmp/test-project',
      candidatesScanned: 0,
      candidatesIncluded: 0,
      truncated: false,
    },
  }),
  mockPromptHistoryRecord: vi.fn(),
  mockPromptHistoryClearForInstance: vi.fn(),
  mockSessionContinuity: {
    startTracking: vi.fn().mockResolvedValue(undefined),
    stopTracking: vi.fn().mockResolvedValue(undefined),
    resumeSession: vi.fn().mockResolvedValue(null),
    updateState: vi.fn().mockResolvedValue(undefined),
    markNativeResumeFailed: vi.fn().mockResolvedValue(undefined),
    writeThroughIdentityLocked: vi.fn().mockResolvedValue(undefined),
    createSnapshot: vi.fn().mockResolvedValue({ id: 'snapshot-1' }),
  },
  mockResourceGovernorGetCreationBlockReason: vi.fn<() => string | null>(() => null),
  mockLoopCoordinator: {
    startLoop: vi.fn(),
    getActiveLoops: vi.fn(),
    pauseLoop: vi.fn(),
    resumeLoop: vi.fn(),
    cancelLoop: vi.fn(),
    getLoop: vi.fn(),
  },
  mockLoopStore: {
    upsertRun: vi.fn(),
  },
  mockPrepareLoopStartConfig: vi.fn(),
  mockAppendLoopStartPrompt: vi.fn(),
  mockChatService: {
    tryGetChat: vi.fn(),
  },
  mockGetModelsForProvider: vi.fn(),
  mockGetKnownCatalogModelIdsForProvider: vi.fn(),
  mockGetDefaultModelForCli: vi.fn(),
  mockGetProviderModelContextWindow: vi.fn(),
  mockIsModelTier: vi.fn(),
  mockLooksLikeCodexModelId: vi.fn(),
  mockResolveModelForTier: vi.fn(),
  mockLocalModelInventory: [] as unknown[],
  mockLocalModelRefresh: vi.fn(),
}));

// ---------------------------------------------------------------------------
// Module-level mocks
// ---------------------------------------------------------------------------

// Mock electron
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

// Mock electron-store
vi.mock('electron-store', () => {
  return {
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
      get: vi.fn((key: string) => {
        const defaults: Record<string, unknown> = {
          defaultModel: 'opus',
          defaultCli: 'auto',
          maxChildrenPerParent: 10,
          maxTotalInstances: 20,
          allowNestedOrchestration: false,
        };
        return defaults[key];
      }),
      set: vi.fn(),
      clear: vi.fn(),
    })),
  };
});

// ---------------------------------------------------------------------------
// Shared mock for settings manager (used in many sub-modules)
// ---------------------------------------------------------------------------
const mockSettingsData = {
  defaultYoloMode: false,
  defaultWorkingDirectory: '',
  defaultCli: 'auto' as const,
  defaultModel: 'opus',
  theme: 'dark' as const,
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
};

const mockSettingsGetAll = vi.fn(() => ({ ...mockSettingsData }));
const mockSettingsOn = vi.fn();
const mockSettingsManager = {
  getAll: mockSettingsGetAll,
  get: vi.fn((key: string) => mockSettingsData[key as keyof typeof mockSettingsData]),
  on: mockSettingsOn,
  emit: vi.fn(),
};

vi.mock('../../core/config/settings-manager', () => ({
  getSettingsManager: vi.fn(() => mockSettingsManager),
  SettingsManager: vi.fn().mockImplementation(() => mockSettingsManager),
}));

vi.mock('../../indexing/indexed-codebase-context', () => ({
  getIndexedCodebaseContextService: vi.fn(() => ({
    buildContext: mockIndexedBuildContext,
    formatContextBlock: mockIndexedFormatContextBlock,
    buildFastPathResult: mockIndexedBuildFastPathResult,
  })),
}));

// ---------------------------------------------------------------------------
// Logger mock
// ---------------------------------------------------------------------------
vi.mock('../../logging/logger', () => ({
  getLogger: vi.fn((subsystem?: string) => ({
    info: subsystem === 'HarnessGuidance' ? mockGuidanceLogInfo : vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  })),
  getLogManager: vi.fn(() => ({
    getLogger: vi.fn(() => ({
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      debug: vi.fn(),
    })),
  })),
}));

// ---------------------------------------------------------------------------
// CLI adapter mock - must intercept the real factory module
// ---------------------------------------------------------------------------
const mockAdapterSpawn = vi.fn().mockResolvedValue(12345);
const mockAdapterSendInput = vi.fn().mockResolvedValue(undefined);
const acceptedInterruptResult = () => ({
  status: 'accepted' as const,
  completion: Promise.resolve({ status: 'interrupted' as const }),
});
const mockAdapterInterrupt = vi.fn(acceptedInterruptResult);
const mockAdapterTerminate = vi.fn().mockResolvedValue(undefined);
const mockAutoTitleMaybeGenerate = vi.fn().mockResolvedValue(undefined);
const mockAutoTitleClearInstance = vi.fn();
let mockAdapterName = 'claude-cli';
let mockProviderCompacting = false;

// Build a per-test adapter factory so we can get fresh adapters
function makeMockAdapter() {
  const adapter = new EventEmitter() as EventEmitter & {
    spawn: () => Promise<number>;
    sendInput: (msg: string, attachments?: unknown[]) => Promise<void>;
    interrupt: () => ReturnType<typeof acceptedInterruptResult>;
    terminate: (graceful: boolean) => Promise<void>;
    getName: () => string;
    isProviderCompacting: () => boolean;
    getRuntimeCapabilities: () => {
      supportsResume: boolean;
      supportsForkSession: boolean;
      supportsNativeCompaction: boolean;
      supportsPermissionPrompts: boolean;
      supportsDeferPermission: boolean;
      selfManagedAutoCompaction: boolean;
    };
    formatter: { isWritable: () => boolean };
  };
  adapter.spawn = mockAdapterSpawn;
  adapter.sendInput = mockAdapterSendInput;
  adapter.interrupt = mockAdapterInterrupt;
  adapter.terminate = mockAdapterTerminate;
  adapter.getName = () => mockAdapterName;
  adapter.isProviderCompacting = () => mockProviderCompacting;
  adapter.getRuntimeCapabilities = () => ({
    supportsResume: true,
    supportsForkSession: false,
    supportsNativeCompaction: false,
    supportsPermissionPrompts: false,
    supportsDeferPermission: false,
    selfManagedAutoCompaction: false,
  });
  adapter.formatter = { isWritable: () => true };
  return adapter;
}

vi.mock('../../cli/adapters/adapter-factory', () => ({
  createCliAdapter: mockCreateCliAdapter,
  resolveCliType: vi.fn().mockResolvedValue('claude'),
  getCliDisplayName: vi.fn(() => 'Claude Code'),
}));

vi.mock('../../local-models/local-model-inventory-service', () => ({
  getLocalModelInventoryService: () => ({
    list: () => mockLocalModelInventory,
    refresh: mockLocalModelRefresh,
  }),
}));

vi.mock('../../cli/hooks/hook-path-resolver', () => ({
  ensureHookScript: vi.fn(() => '/tmp/test-hooks/defer-permission-hook.mjs'),
}));

vi.mock('../auto-title-service', () => ({
  getAutoTitleService: vi.fn(() => ({
    maybeGenerateTitle: mockAutoTitleMaybeGenerate,
    clearInstance: mockAutoTitleClearInstance,
  })),
}));

// ---------------------------------------------------------------------------
// CLI detection mock (used by adapter factory's resolveCliType in real code)
// ---------------------------------------------------------------------------
vi.mock('../../cli/cli-detection', () => ({
  CliDetectionService: {
    getInstance: vi.fn().mockReturnValue({
      detectAll: vi.fn().mockResolvedValue({ available: [{ name: 'claude', version: '2.0.0' }] }),
      detectCli: vi.fn().mockResolvedValue({ name: 'claude', version: '2.0.0' }),
    }),
  },
}));

// ---------------------------------------------------------------------------
// Supervisor tree mock
// ---------------------------------------------------------------------------
const mockSupervisorTree = {
  registerInstance: vi.fn().mockReturnValue({
    supervisorNodeId: 'supervisor-node-1',
    workerNodeId: 'worker-node-1',
  }),
  unregisterInstance: vi.fn(),
  terminate: vi.fn(),
};

vi.mock('../../process', () => ({
  getSupervisorTree: vi.fn(() => mockSupervisorTree),
}));

vi.mock('../../process/supervisor-tree', () => ({
  getSupervisorTree: vi.fn(() => mockSupervisorTree),
  SupervisorTree: {
    getInstance: vi.fn(() => mockSupervisorTree),
    _resetForTesting: vi.fn(),
  },
}));

vi.mock('../../process/resource-governor', () => ({
  getResourceGovernor: vi.fn(() => ({
    getCreationBlockReason: mockResourceGovernorGetCreationBlockReason,
  })),
}));

// ---------------------------------------------------------------------------
// Agent registry mock
// ---------------------------------------------------------------------------
const mockResolveAgent = vi.fn().mockResolvedValue({
  id: 'build',
  name: 'Build Agent',
  mode: 'build',
  systemPrompt: 'You are a helpful build agent.',
  permissions: { allowFileRead: true, allowFileWrite: true, allowShellExec: true },
  modelOverride: undefined,
});

vi.mock('../../agents/agent-registry', () => ({
  getAgentRegistry: vi.fn(() => ({
    resolveAgent: mockResolveAgent,
  })),
}));

vi.mock('../../../shared/types/agent.types', () => ({
  getDefaultAgent: vi.fn(() => ({ id: 'build', name: 'Build', mode: 'build' })),
  getAgentById: vi.fn(() => ({ id: 'build', name: 'Build', mode: 'build' })),
}));

// ---------------------------------------------------------------------------
// Security / permission manager mock
// ---------------------------------------------------------------------------
const mockPermissionManager = {
  loadProjectRules: vi.fn(),
  checkPermission: vi.fn().mockReturnValue({ action: 'prompt' }),
  recordUserDecision: vi.fn(),
};

vi.mock('../../security/permission-manager', () => ({
  getPermissionManager: vi.fn(() => mockPermissionManager),
}));

vi.mock('../../../shared/utils/permission-mapper', () => ({
  getDisallowedTools: vi.fn().mockReturnValue([]),
}));

// ---------------------------------------------------------------------------
// Orchestration protocol mock
// ---------------------------------------------------------------------------
vi.mock('../../orchestration/orchestration-protocol', () => ({
  generateChildPrompt: vi.fn().mockReturnValue('child prompt'),
  formatCommandResponse: vi.fn((action: string, success: boolean, data: unknown) =>
    `[Orchestrator Response]\nAction: ${action}\nStatus: ${success ? 'SUCCESS' : 'FAILED'}\n${JSON.stringify(data)}\n[/Orchestrator Response]`
  ),
  detectsConsensusIntent: vi.fn().mockReturnValue(false),
  detectsSchedulingIntent: vi.fn().mockReturnValue(false),
}));

// ---------------------------------------------------------------------------
// Command manager / markdown registry mocks
// ---------------------------------------------------------------------------
vi.mock('../../commands/command-manager', () => ({
  getCommandManager: vi.fn(() => ({
    executeCommandString: mockCommandExecuteCommandString,
  })),
}));

vi.mock('../../orchestration/loop-coordinator', () => ({
  getLoopCoordinator: vi.fn(() => mockLoopCoordinator),
}));

vi.mock('../../orchestration/loop-store', () => ({
  getLoopStore: vi.fn(() => mockLoopStore),
}));

vi.mock('../../orchestration/loop-start-config', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../orchestration/loop-start-config')>(),
  prepareLoopStartConfig: mockPrepareLoopStartConfig,
}));

vi.mock('../../ipc/handlers/loop-transcript-dispatch', () => ({
  appendLoopStartPrompt: mockAppendLoopStartPrompt,
}));

vi.mock('../../chats', () => ({
  getChatService: vi.fn(() => mockChatService),
}));

vi.mock('../../commands/markdown-command-registry', () => ({
  getMarkdownCommandRegistry: vi.fn(() => ({
    getCommand: vi.fn().mockResolvedValue(null),
  })),
}));

// ---------------------------------------------------------------------------
// Task manager mock
// ---------------------------------------------------------------------------
const mockTaskManager = {
  startTimeoutChecker: vi.fn(),
  stopTimeoutChecker: vi.fn(),
  getTaskByChildId: vi.fn().mockReturnValue(null),
  cleanupChildTasks: vi.fn(),
};

vi.mock('../../orchestration/task-manager', () => ({
  getTaskManager: vi.fn(() => mockTaskManager),
}));

// ---------------------------------------------------------------------------
// Child result storage mock
// ---------------------------------------------------------------------------
const mockChildResultStorage = {
  whenReported: vi.fn().mockResolvedValue(undefined),
  hasResult: vi.fn().mockReturnValue(false),
  storeFromOutputBuffer: vi.fn().mockResolvedValue(undefined),
  getChildSummary: vi.fn().mockResolvedValue(null),
};

vi.mock('../../orchestration/child-result-storage', () => ({
  getChildResultStorage: vi.fn(() => mockChildResultStorage),
}));

// ---------------------------------------------------------------------------
// Routing mock
// ---------------------------------------------------------------------------
vi.mock('../../routing', () => ({
  applyProviderResolution: (decision: import('../../routing').RoutingDecision) => decision,
  getModelRouter: vi.fn(() => ({
    route: vi.fn().mockReturnValue({ model: 'claude-sonnet', provider: 'claude' }),
  })),
}));

// ---------------------------------------------------------------------------
// RLM context manager mock
// Must be defined inline in the factory (vi.mock is hoisted, cannot reference
// variables declared in the module scope at the time of hoisting)
// ---------------------------------------------------------------------------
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
  Object.assign(RLMContextManagerMock, {
    getInstance: vi.fn().mockReturnValue(rlmInstance),
  });
  return { RLMContextManager: RLMContextManagerMock };
});

// ---------------------------------------------------------------------------
// Memory mocks
// ---------------------------------------------------------------------------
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

// ---------------------------------------------------------------------------
// History manager mock
// ---------------------------------------------------------------------------
vi.mock('../../history', () => ({
  getHistoryManager: vi.fn(() => ({
    archiveInstance: vi.fn().mockResolvedValue(undefined),
  })),
}));

// ---------------------------------------------------------------------------
// Policy adapter mock
// ---------------------------------------------------------------------------
vi.mock('../../observation/policy-adapter', () => ({
  getPolicyAdapter: vi.fn(() => ({
    buildObservationContext: vi.fn().mockResolvedValue(null),
  })),
}));

vi.mock('../../memory/wake-context-builder', () => ({
  getWakeContextBuilder: vi.fn(() => ({
    getWakeUpText: vi.fn(() => ''),
  })),
}));

vi.mock('../../memory/project-memory-brief', () => ({
  getProjectMemoryBriefService: vi.fn(() => ({
    buildBrief: mockProjectMemoryBuildBrief,
  })),
}));

vi.mock('../context-worker-client', () => ({
  getContextWorkerClient: vi.fn(() => ({
    buildProjectMemoryBrief: mockContextWorkerBuildProjectMemoryBrief,
    initializeRlm: vi.fn().mockResolvedValue(undefined),
    endRlmSession: vi.fn(),
    ingestInitialOutputToRlm: vi.fn().mockResolvedValue(undefined),
    ingestToRLM: vi.fn(),
    ingestToUnifiedMemory: vi.fn(),
    recordTaskOutcome: vi.fn(),
    calculateContextBudget: vi.fn(() => ({ totalTokens: 0, rlmMaxTokens: 0, unifiedMaxTokens: 0, rlmTopK: 0 })),
    buildRlmContext: vi.fn().mockResolvedValue(null),
    buildUnifiedMemoryContext: vi.fn().mockResolvedValue(null),
    buildObservationContext: vi.fn().mockResolvedValue(null),
    buildWakeContextText: vi.fn().mockResolvedValue(null),
    buildMcpRuntimeToolContextSelection: vi.fn().mockResolvedValue(null),
    formatRlmContextBlock: vi.fn(() => null),
    formatUnifiedMemoryContextBlock: vi.fn(() => null),
    compactContext: vi.fn().mockResolvedValue(undefined),
  })),
}));

vi.mock('../../prompt-history/prompt-history-service', () => ({
  getPromptHistoryService: vi.fn(() => ({
    record: mockPromptHistoryRecord,
    clearForInstance: mockPromptHistoryClearForInstance,
  })),
}));

vi.mock('../../session/session-continuity', () => ({
  getSessionContinuityManager: vi.fn(() => mockSessionContinuity),
  getSessionContinuityManagerIfInitialized: vi.fn(() => mockSessionContinuity),
}));

vi.mock('../../memory/project-knowledge-coordinator', () => ({
  getProjectKnowledgeCoordinator: vi.fn(() => ({
    ensureProjectKnown: vi.fn().mockResolvedValue(undefined),
  })),
}));

// ---------------------------------------------------------------------------
// JIT loader mock
// ---------------------------------------------------------------------------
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
    FileSystemLoader: vi.fn().mockImplementation(() => ({
      load: vi.fn().mockResolvedValue(null),
    })),
    MemoryStoreLoader: vi.fn().mockImplementation(() => ({
      load: vi.fn().mockResolvedValue(null),
    })),
  };
});

// ---------------------------------------------------------------------------
// Hook manager mock
// ---------------------------------------------------------------------------
vi.mock('../../hooks/hook-manager', () => ({
  getHookManager: vi.fn(() => ({
    executeHook: vi.fn().mockResolvedValue(undefined),
    triggerLifecycleHooks: vi.fn().mockResolvedValue({ blocked: false }),
  })),
}));

// ---------------------------------------------------------------------------
// Error recovery mock
// ---------------------------------------------------------------------------
vi.mock('../../core/error-recovery', () => ({
  getErrorRecoveryManager: vi.fn(() => ({
    handleError: vi.fn(),
  })),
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

// ---------------------------------------------------------------------------
// Provider types mock
// ---------------------------------------------------------------------------
vi.mock('../../../shared/types/provider.types', async (importOriginal) => ({
  // Spread the real module first. Module-eval-time consumers read constants we
  // don't stub here (settings-defaults.ts reads CLAUDE_MODELS/OPENAI_MODELS at
  // module scope), and a bare factory drops them, blowing up the whole suite
  // before a single test runs. The explicit stubs below still override.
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
  CLAUDE_LEGACY_PRICING_ALIASES: {
    SONNET_35: 'claude-3-5-sonnet',
    HAIKU_35: 'claude-3-5-haiku',
    OPUS_3: 'claude-3-opus',
    SONNET_3: 'claude-3-sonnet',
    HAIKU_3: 'claude-3-haiku',
  },
  MAX_MODEL_ID_LENGTH: 512,
  getModelsForProvider: mockGetModelsForProvider,
  getKnownCatalogModelIdsForProvider: mockGetKnownCatalogModelIdsForProvider,
  getDefaultModelForCli: mockGetDefaultModelForCli,
  // Read at module-load time by cursor-cli-adapter.models.ts
  // (`PROVIDER_MODEL_LIST['cursor'] ?? []`), which is now pulled in via
  // create-validation-helpers' dynamic Cursor model lookup. Empty is fine —
  // this spec doesn't exercise the Cursor model catalog.
  PROVIDER_MODEL_LIST: {},
  getProviderModelContextWindow: mockGetProviderModelContextWindow,
  isModelTier: mockIsModelTier,
  looksLikeCodexModelId: mockLooksLikeCodexModelId,
  resolveModelForTier: mockResolveModelForTier,
  // Consumed at module load time by src/main/rlm/token-counter.ts via Object.entries().
  // This spec does not exercise cost/pricing paths, so an empty table is sufficient.
  MODEL_PRICING: {},
}));

// ---------------------------------------------------------------------------
// Supervision types mock
// ---------------------------------------------------------------------------
vi.mock('../../../shared/types/supervision.types', () => ({
  createDefaultContextInheritance: vi.fn().mockReturnValue({
    inheritWorkingDirectory: true,
    inheritYoloMode: false,
    inheritAgentSettings: false,
  }),
}));

// ---------------------------------------------------------------------------
// Constants mock
// ---------------------------------------------------------------------------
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

// ---------------------------------------------------------------------------
// ID generator mock
// ---------------------------------------------------------------------------
let idCounter = 0;
vi.mock('../../../shared/utils/id-generator', () => ({
  generateId: vi.fn(() => `test-id-${++idCounter}`),
  generateInstanceId: vi.fn(() => `test-id-${++idCounter}`),
  generatePrefixedId: vi.fn((prefix: string) => `${prefix}-test-${++idCounter}`),
  generateShortId: vi.fn(() => `short-${++idCounter}`),
  generateToken: vi.fn(() => `token-${++idCounter}`),
  generateTimestampedId: vi.fn(() => `ts-${++idCounter}`),
  generateOrchestrationId: vi.fn((type: string) => `${type}-${++idCounter}`),
  INSTANCE_ID_PREFIXES: { claude: 'c', codex: 'x', copilot: 'p', generic: 'i' },
  ORCHESTRATION_ID_PREFIXES: { debate: 'd', consensus: 'n', verification: 'v', worktree: 'w' },
}));

// ---------------------------------------------------------------------------
// fs/promises mock (used by lifecycle for CLAUDE.md loading)
// ---------------------------------------------------------------------------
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

// ---------------------------------------------------------------------------
// fs mock (sync, used by settings manager migration + MCP config check)
// ---------------------------------------------------------------------------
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

// ---------------------------------------------------------------------------
// Learning module mocks
// ---------------------------------------------------------------------------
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
      getRecommendation: vi.fn(() => null),
      learnFromOutcome: vi.fn(),
      initialize: vi.fn().mockResolvedValue(undefined),
    }),
  },
}));

// ---------------------------------------------------------------------------
// Command types mock
// ---------------------------------------------------------------------------
vi.mock('../../../shared/types/command.types', () => ({
  parseCommandString: vi.fn().mockReturnValue(null),
  resolveTemplate: vi.fn((template: string) => template),
}));

// ---------------------------------------------------------------------------
// RLM database mock (avoid SQLite binary issues)
// ---------------------------------------------------------------------------
vi.mock('../../persistence/rlm-database', () => {
  const rawDb = {
    prepareCached: vi.fn(() => ({
      run: vi.fn(() => ({ changes: 0, lastInsertRowid: 0 })),
      get: vi.fn(() => undefined),
      all: vi.fn(() => []),
    })),
  };
  const rlmDatabase = {
    initialize: vi.fn().mockResolvedValue(undefined),
    query: vi.fn().mockReturnValue([]),
    insert: vi.fn(),
    close: vi.fn(),
    getRawDb: vi.fn(() => admissionTestDb ?? rawDb),
  };
  return {
    RLMDatabase: vi.fn().mockImplementation(() => rlmDatabase),
    getRLMDatabase: vi.fn(() => rlmDatabase),
  };
});

// ---------------------------------------------------------------------------
// Codemem mock — CodememService's field initializer calls `new Database()`
// from better-sqlite3, whose .node binary is compiled for Electron's ABI
// (postinstall rebuilds for Electron). Under plain Node.js (Vitest runtime),
// that ABI mismatch throws ERR_DLOPEN_FAILED on class instantiation, which
// cascades into spawn failure → `failed` state → InvalidTransitionError during
// teardown. Mocking the module prevents any CodememService construction.
// The test surface we need: getCodemem() must return an object with
// isEnabled() (used by warmCodememWithTimeout to short-circuit).
// ---------------------------------------------------------------------------
vi.mock('../../codemem', () => {
  const stub = {
    isEnabled: vi.fn(() => false),
    isLspEnabled: vi.fn(() => false),
    initialize: vi.fn().mockResolvedValue(undefined),
    shutdown: vi.fn().mockResolvedValue(undefined),
    warmWorkspace: vi.fn().mockResolvedValue({ ready: false, filePath: null }),
    store: {},
    indexManager: {},
    periodicScan: {},
    gateway: {},
    facade: {},
  };
  return {
    CodememService: vi.fn(() => stub),
    getCodemem: vi.fn(() => stub),
    initializeCodemem: vi.fn().mockResolvedValue(stub),
    resetCodememForTesting: vi.fn(),
  };
});

// ---------------------------------------------------------------------------
// Now import the class under test (after all mocks are defined)
// ---------------------------------------------------------------------------

import { InstanceManager } from '../instance-manager';
import { getContextEngine } from '../../context/context-engine';
import { getHarnessGuidance } from '../../orchestration/harness-guidance';
import { SCHEDULING_RULES_REPEAT_LINE } from '../../orchestration/orchestration-protocol.prompts';
import type { ProviderRuntimeEventEnvelope } from '@contracts/types/provider-runtime-events';
import { createInstanceInputReceipt } from '../instance-adapter-input-dispatch';
import { getInstanceProviderLimitHandler } from '../instance-provider-limit-handler';
import { getAccountFailoverCoordinator, type AccountFailoverDeps } from '../../providers/account-pool/account-failover-coordinator';
import { buildReplayContinuityMessage } from '../../session/replay-continuity';
import { buildFallbackHistoryMessage } from '../../session/fallback-history';
import { getInputTurnRegistry, InputTurnRegistry } from '../input-turn-registry';
import { OrchestratorPausedError } from '../../pause/orchestrator-paused-error';
import type { InstanceCreateConfig } from '../../../shared/types/instance.types';
import { WorkerNodeRegistry } from '../../remote-node/worker-node-registry';
import { SessionAdmissionStore } from '../../session/session-admission-store';
import { _resetSessionAdmissionServiceForTesting } from '../../session/session-admission-service';
import { ProviderLimitLedger, createProviderLimitLedgerSchema } from '../../core/system/provider-limit-ledger';

// ---------------------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------------------

const TEST_WORKING_DIR = '/tmp/test-project';

function createManager(): InstanceManager {
  return new InstanceManager();
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('InstanceManager', () => {
  let manager: InstanceManager;
  let originalHome: string | undefined;
  let originalUserProfile: string | undefined;

  beforeEach(() => {
    vi.clearAllMocks();
    idCounter = 0;
    originalHome = process.env['HOME'];
    originalUserProfile = process.env['USERPROFILE'];
    process.env['HOME'] = '/tmp/test-empty-home';
    process.env['USERPROFILE'] = '/tmp/test-empty-home';

    // Restore default mocks after clearAllMocks wipes them
    mockAdapterSpawn.mockResolvedValue(12345);
    mockAdapterSendInput.mockResolvedValue(undefined);
    mockAdapterInterrupt.mockImplementation(acceptedInterruptResult);
    mockAdapterTerminate.mockResolvedValue(undefined);
    mockProviderCompacting = false;
    mockCreateCliAdapter.mockImplementation(() => makeMockAdapter());
    mockCommandExecuteCommandString.mockReset();
    mockCommandExecuteCommandString.mockResolvedValue(null);
    mockIndexedBuildContext.mockReset();
    mockIndexedBuildContext.mockResolvedValue(null);
    mockIndexedFormatContextBlock.mockReset();
    mockIndexedFormatContextBlock.mockReturnValue(null);
    mockIndexedBuildFastPathResult.mockReset();
    mockIndexedBuildFastPathResult.mockResolvedValue(null);
    mockAutoTitleMaybeGenerate.mockResolvedValue(undefined);
    mockAutoTitleClearInstance.mockReset();
    mockContextWorkerBuildProjectMemoryBrief.mockReset();
    mockContextWorkerBuildProjectMemoryBrief.mockResolvedValue(null);
    mockProjectMemoryBuildBrief.mockResolvedValue({
      text: '',
      sections: [],
      sources: [],
      stats: {
        projectKey: TEST_WORKING_DIR,
        candidatesScanned: 0,
        candidatesIncluded: 0,
        truncated: false,
      },
    });
    mockPromptHistoryRecord.mockReset();
    mockPromptHistoryClearForInstance.mockReset();
    mockSessionContinuity.startTracking.mockResolvedValue(undefined);
    mockSessionContinuity.stopTracking.mockResolvedValue(undefined);
    mockSessionContinuity.resumeSession.mockResolvedValue(null);
    mockSessionContinuity.updateState.mockResolvedValue(undefined);
    mockSessionContinuity.markNativeResumeFailed.mockResolvedValue(undefined);
    mockSessionContinuity.writeThroughIdentityLocked.mockResolvedValue(undefined);
    mockSessionContinuity.createSnapshot.mockResolvedValue({ id: 'snapshot-1' });
    mockAdapterName = 'claude-cli';
    mockLoopCoordinator.startLoop.mockImplementation(async (chatId: string, config: unknown) => ({
      id: 'loop-goal-1',
      chatId,
      config,
      status: 'running',
      startedAt: 1,
      endedAt: null,
      currentStage: 'IMPLEMENT',
      totalIterations: 0,
      totalTokens: 0,
      totalCostCents: 0,
      lastIteration: null,
      pendingInterventions: [],
      errors: [],
      filesChanged: [],
      convergenceNote: null,
      manualReviewOnly: true,
    }));
    mockLoopCoordinator.getActiveLoops.mockReturnValue([]);
    mockLoopCoordinator.pauseLoop.mockReturnValue(true);
    mockLoopCoordinator.resumeLoop.mockReturnValue(true);
    mockLoopCoordinator.cancelLoop.mockResolvedValue(true);
    mockLoopCoordinator.getLoop.mockReturnValue(undefined);
    mockLoopStore.upsertRun.mockReset();
    mockPrepareLoopStartConfig.mockImplementation(async (config: unknown) => config);
    mockAppendLoopStartPrompt.mockReset();
    mockChatService.tryGetChat.mockReturnValue(null);

    mockResolveAgent.mockResolvedValue({
      id: 'build',
      name: 'Build Agent',
      mode: 'build',
      systemPrompt: 'You are a helpful build agent.',
      permissions: { allowFileRead: true, allowFileWrite: true, allowShellExec: true },
      modelOverride: undefined,
    });

    mockSupervisorTree.registerInstance.mockReturnValue({
      supervisorNodeId: 'supervisor-node-1',
      workerNodeId: 'worker-node-1',
    });

    mockTaskManager.startTimeoutChecker.mockImplementation(() => undefined);
    mockSettingsGetAll.mockReturnValue({ ...mockSettingsData });
    mockGetModelsForProvider.mockReset();
    mockGetModelsForProvider.mockReturnValue([]);
    mockGetKnownCatalogModelIdsForProvider.mockReset();
    mockGetKnownCatalogModelIdsForProvider.mockReturnValue([]);
    mockGetDefaultModelForCli.mockReset();
    mockGetDefaultModelForCli.mockImplementation((provider: string) => {
      if (provider === 'claude') return 'opus';
      if (provider === 'codex') return 'gpt-5.3-codex';
      return 'auto';
    });
    mockGetProviderModelContextWindow.mockReset();
    mockGetProviderModelContextWindow.mockImplementation((provider: string, model?: string) => {
      if (provider === 'claude' && model?.endsWith('[1m]')) return 1000000;
      if (provider === 'claude' && model?.includes('opus')) return 1000000;
      if (provider === 'claude') return 1000000;
      return 200000;
    });
    mockIsModelTier.mockReset();
    mockIsModelTier.mockReturnValue(false);
    mockLooksLikeCodexModelId.mockReset();
    mockLooksLikeCodexModelId.mockReturnValue(false);
    mockResolveModelForTier.mockReset();
    mockResolveModelForTier.mockReturnValue(undefined);
    mockResourceGovernorGetCreationBlockReason.mockReturnValue(null);
    mockLocalModelInventory.length = 0;
    mockLocalModelRefresh.mockReset();
    mockLocalModelRefresh.mockResolvedValue(mockLocalModelInventory);
    WorkerNodeRegistry._resetForTesting();

    manager = createManager();
  });

  afterEach(async () => {
    try {
      manager.destroy();
    } catch {
      // Ignore errors on destroy in cleanup
    }

    // Drain async adapter.terminate leftovers from terminateInstance /
    // destroy so the next test's mockAdapterTerminate assertions stay clean.
    await new Promise((resolve) => setTimeout(resolve, 0));

    if (originalHome === undefined) {
      delete process.env['HOME'];
    } else {
      process.env['HOME'] = originalHome;
    }

    if (originalUserProfile === undefined) {
      delete process.env['USERPROFILE'];
    } else {
      process.env['USERPROFILE'] = originalUserProfile;
    }
  });

  describe('getIdleInstances', () => {
    it('honours the age threshold instead of returning every idle session', async () => {
      const fresh = await manager.createInstance({ workingDirectory: TEST_WORKING_DIR });
      const stale = await manager.createInstance({ workingDirectory: TEST_WORKING_DIR });

      fresh.status = 'idle';
      stale.status = 'idle';
      fresh.lastActivity = Date.now() - 1_000;
      stale.lastActivity = Date.now() - 60 * 60 * 1000;

      const ids = manager.getIdleInstances(5 * 60 * 1000).map((i) => i.id);
      expect(ids).toContain(stale.id);
      expect(ids).not.toContain(fresh.id);
    });

    it('returns candidates oldest-activity-first', async () => {
      const a = await manager.createInstance({ workingDirectory: TEST_WORKING_DIR });
      const b = await manager.createInstance({ workingDirectory: TEST_WORKING_DIR });

      a.status = 'idle';
      b.status = 'idle';
      a.lastActivity = Date.now() - 10 * 60 * 1000;
      b.lastActivity = Date.now() - 90 * 60 * 1000;

      expect(manager.getIdleInstances(60_000).map((i) => i.id)).toEqual([b.id, a.id]);
    });

    it('flags instances holding user messages so callers can hibernate instead of terminate', async () => {
      const withWork = await manager.createInstance({ workingDirectory: TEST_WORKING_DIR });
      const empty = await manager.createInstance({ workingDirectory: TEST_WORKING_DIR });

      for (const inst of [withWork, empty]) {
        inst.status = 'idle';
        inst.lastActivity = Date.now() - 60 * 60 * 1000;
        inst.outputBuffer = [];
      }
      withWork.outputBuffer = [
        { id: 'm1', timestamp: Date.now(), type: 'user', content: 'deploy please' },
      ] as typeof withWork.outputBuffer;

      const byId = new Map(manager.getIdleInstances(60_000).map((i) => [i.id, i]));
      expect(byId.get(withWork.id)?.hasConversation).toBe(true);
      expect(byId.get(empty.id)?.hasConversation).toBe(false);
    });
  });

  describe('queued local action ownership', () => {
    let db: Database.Database;
    let store: SessionAdmissionStore;
    beforeEach(() => {
      db = new Database(':memory:');
      admissionTestDb = db as unknown as SqliteDriver;
      SessionAdmissionStore._resetForTesting();
      _resetSessionAdmissionServiceForTesting();
      store = SessionAdmissionStore.getInstance(admissionTestDb);
      ProviderLimitLedger._resetForTesting();
      createProviderLimitLedgerSchema(admissionTestDb);
    });
    afterEach(() => {
      admissionTestDb = undefined;
      SessionAdmissionStore._resetForTesting();
      _resetSessionAdmissionServiceForTesting();
      ProviderLimitLedger._resetForTesting();
      db.close();
      vi.restoreAllMocks();
    });
    function promote(instanceId: string, message: string): string {
      const admissionId = 'queued-local-action';
      store.createQueued({ admissionId, instanceId, message });
      store.promoteQueued(admissionId);
      return admissionId;
    }
    function pendingModeReply(instanceId: string): UserActionRequest {
      const request: UserActionRequest = { id: 'pending-mode', instanceId, requestType: 'switch_mode',
        title: 'Switch mode', message: 'Switch to build?', targetMode: 'build', createdAt: Date.now(),
        context: { suppressInjectResponse: true } };
      const handler = manager.getOrchestrationHandler() as unknown as { userActions: import('../../orchestration/user-action-lifecycle').UserActionLifecycle };
      handler.userActions.open(request);
      return request;
    }

    it('claims and delivers a consumed mode reply before removing the pending request, without replay after reload', async () => {
      const instance = await manager.createInstance({ workingDirectory: TEST_WORKING_DIR });
      await instance.readyPromise;
      const request = pendingModeReply(instance.id);
      const admissionId = promote(instance.id, 'no');
      const handler = manager.getOrchestrationHandler();
      const respondToUserAction = handler.respondToUserAction.bind(handler);
      const respond = vi.spyOn(handler, 'respondToUserAction');
      respond.mockImplementation((...args) => {
        expect(store.get(admissionId)?.state).toBe('recorded');
        return respondToUserAction(...args);
      });
      mockAdapterSendInput.mockClear();
      await manager.sendInput(instance.id, 'no', undefined, { queuedAdmissionId: admissionId, automatedInput: true });
      expect(respond).toHaveBeenCalledExactlyOnceWith(request.id, false, undefined, 'typed-reply');
      expect(instance.outputBuffer.filter(m => m.metadata?.['presentationKind'] === 'request-receipt' && m.metadata?.['requestId'] === request.id).map(m => m.content)).toEqual(['You said no: Switch mode']);
      expect(handler.getPendingUserActionsForInstance(instance.id)).toEqual([]);
      expect(store.get(admissionId)?.state).toBe('delivered');
      expect(store.listQueued(instance.id)).toEqual([]);
      expect(mockAdapterSendInput).not.toHaveBeenCalled();
      await expect(manager.sendInput(instance.id, 'no', undefined, { queuedAdmissionId: admissionId })).rejects.toThrow('no longer available');
      expect(mockAdapterSendInput).not.toHaveBeenCalled();
      expect(respond).toHaveBeenCalledTimes(1);
      expect(store.promoteQueued(admissionId)).toBeUndefined();
    });

    it.each(['compact', 'ui', 'goal', 'subtask'] as const)('claims and settles a queued %s action exactly once before its side effect', async kind => {
      const instance = await manager.createInstance({ workingDirectory: TEST_WORKING_DIR });
      await instance.readyPromise;
      const admissionId = promote(instance.id, `/${kind} status`);
      const command = { command: { id: `builtin-${kind}`, name: kind, template: '', builtIn: true,
        createdAt: 1, updatedAt: 1, source: 'builtin', ...(kind === 'subtask' ? { subtask: true } : {}) },
        args: kind === 'goal' ? [] : ['status'], resolvedPrompt: kind === 'subtask' ? 'child task' : '',
        execution: kind === 'ui' ? { type: 'ui', actionId: 'test-ui' } : { type: kind === 'subtask' ? 'prompt' : kind } };
      mockCommandExecuteCommandString.mockResolvedValue(command);
      const action = vi.fn(() => { expect(store.get(admissionId)?.state).toBe('recorded'); });
      if (kind === 'compact') vi.spyOn(getContextEngine(), 'compactInstance').mockImplementation(async () => {
        action(); return { success: true, method: 'native', blocking: false };
      });
      if (kind === 'goal') mockLoopCoordinator.getActiveLoops.mockImplementation(() => { action(); return []; });
      if (kind === 'ui') {
        const emit = manager.emitSystemMessage.bind(manager);
        vi.spyOn(manager, 'emitSystemMessage').mockImplementation((...args) => { action(); emit(...args); });
      }
      if (kind === 'subtask') vi.spyOn(manager, 'createInstance').mockImplementation(async () => {
        action(); return { ...instance, id: 'command-child', parentId: instance.id };
      });
      mockAdapterSendInput.mockClear();
      await manager.sendInput(instance.id, `/${kind} status`, undefined, { queuedAdmissionId: admissionId });
      expect(action).toHaveBeenCalledOnce();
      expect(store.get(admissionId)?.state).toBe('delivered');
      expect(store.listQueued(instance.id)).toEqual([]);
      await expect(manager.sendInput(instance.id, `/${kind} status`, undefined, { queuedAdmissionId: admissionId })).rejects.toThrow('no longer available');
      expect(action).toHaveBeenCalledOnce();
      expect(mockAdapterSendInput).not.toHaveBeenCalled();
    });

    it('gives a command run in a child session the files attached to it', async () => {
      const instance = await manager.createInstance({ workingDirectory: TEST_WORKING_DIR });
      await instance.readyPromise;
      mockCommandExecuteCommandString.mockResolvedValueOnce({ command: { id: 'project-check', name: 'check', template: '', model: 'haiku',
        builtIn: false, createdAt: 1, updatedAt: 1, source: 'file' }, args: [], resolvedPrompt: 'check it', execution: { type: 'prompt' } });
      const create = vi.spyOn(manager, 'createInstance').mockResolvedValue({ ...instance, id: 'command-child', parentId: instance.id });
      const attachments = [{ name: 'shot.png', type: 'image/png', size: 1, data: 'data:image/png;base64,YQ==' }];
      await manager.sendInput(instance.id, '/check', attachments);
      expect(create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ parentId: instance.id, attachments }));
    });

    it('settles queued compaction on dispatcher acceptance while native compaction remains in progress', async () => {
      const instance = await manager.createInstance({ workingDirectory: TEST_WORKING_DIR });
      await instance.readyPromise;
      const admissionId = promote(instance.id, '/compact');
      mockCommandExecuteCommandString.mockResolvedValueOnce({ command: { id: 'builtin-compact', name: 'compact', template: '',
        builtIn: true, createdAt: 1, updatedAt: 1, source: 'builtin' }, args: [], resolvedPrompt: '', execution: { type: 'compact' } });
      vi.spyOn(getContextEngine(), 'compactInstance').mockReturnValue(new Promise(() => undefined));
      await manager.sendInput(instance.id, '/compact', undefined, { queuedAdmissionId: admissionId });
      expect(store.get(admissionId)?.state).toBe('delivered');
      expect(store.listQueued(instance.id)).toEqual([]);
    });

    it('does not fall through to provider input when a claimed mode change outlasts preflight timeout', async () => {
      const instance = await manager.createInstance({ workingDirectory: TEST_WORKING_DIR });
      await instance.readyPromise;
      const admissionId = promote(instance.id, 'yes');
      pendingModeReply(instance.id);
      let finishModeChange!: () => void;
      vi.spyOn(manager, 'changeAgentMode').mockImplementation(() => new Promise(resolve => {
        finishModeChange = () => resolve(instance);
      }));
      mockAdapterSendInput.mockClear();
      vi.useFakeTimers();
      try {
        let settled = false;
        const sending = manager.sendInput(instance.id, 'yes', undefined, { queuedAdmissionId: admissionId }).then(() => { settled = true; });
        await vi.advanceTimersByTimeAsync(6_000);
        expect(settled).toBe(false);
        expect(store.get(admissionId)?.state).toBe('recorded');
        expect(mockAdapterSendInput).not.toHaveBeenCalled();
        finishModeChange();
        await sending;
        expect(store.get(admissionId)?.state).toBe('delivered');
        expect(mockAdapterSendInput).not.toHaveBeenCalled();
      } finally { vi.useRealTimers(); }
    });

    it('marks a claimed local action failed when its side effect rejects', async () => {
      const instance = await manager.createInstance({ workingDirectory: TEST_WORKING_DIR });
      await instance.readyPromise;
      const admissionId = promote(instance.id, 'yes');
      pendingModeReply(instance.id);
      vi.spyOn(manager, 'changeAgentMode').mockRejectedValue(new Error('mode change failed'));
      await expect(manager.sendInput(instance.id, 'yes', undefined, { queuedAdmissionId: admissionId })).rejects.toThrow('mode change failed');
      expect(store.get(admissionId)).toMatchObject({ state: 'failed', errorText: 'mode change failed' });
      expect(store.listQueued(instance.id)).toEqual([]);
    });

    it.each([true, false])('handles a stale mode reply without losing delivery ownership (queued=%s)', async queued => {
      const instance = await manager.createInstance({ workingDirectory: TEST_WORKING_DIR });
      await instance.readyPromise;
      const request = pendingModeReply(instance.id);
      const admissionId = queued ? promote(instance.id, 'yes') : undefined;
      const handler = manager.getOrchestrationHandler();
      const original = handler.respondToUserAction.bind(handler);
      const respond = vi.spyOn(handler, 'respondToUserAction').mockImplementation((...args) => {
        original(request.id, false); // A competing answer closes the card first.
        return original(...args);
      });
      const changeMode = vi.spyOn(manager, 'changeAgentMode');
      mockAdapterSendInput.mockClear();
      const sending = manager.sendInput(instance.id, 'yes', undefined, { queuedAdmissionId: admissionId });
      if (queued) {
        const message = 'That request closed before your reply arrived, so nothing was sent. Send your message again.';
        await expect(sending).rejects.toThrow(message);
        expect(store.get(admissionId!)).toMatchObject({ state: 'failed', errorText: message });
        expect(mockAdapterSendInput).not.toHaveBeenCalled();
        expect(instance.outputBuffer.filter(m => m.type === 'user' && m.content === 'yes')).toEqual([]);
      } else {
        await sending;
        expect(mockAdapterSendInput).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('yes'), undefined);
        expect(instance.outputBuffer.filter(m => m.type === 'user' && m.content === 'yes')).toHaveLength(1);
      }
      expect(respond).toHaveBeenCalledExactlyOnceWith(request.id, true, undefined, 'typed-reply');
      expect(changeMode).not.toHaveBeenCalled();
      expect(handler.getPendingUserActionsForInstance(instance.id)).toEqual([]);
      expect(store.listQueued(instance.id)).toEqual([]);
    });
  });


  describe('who typed a message, and which turn it started (Plan Queue "Land anyway")', () => {
    /** An adapter that reports turn starts, as the Claude CLI and the Codex app-server adapters do. */
    const reportingAdapter = () => Object.assign(makeMockAdapter(), {
      getAdapterCapabilities: () => ({ residentSession: true, liveInterrupt: true, liveSteer: true, reportsTurnStarts: true }),
    });
    async function reportingInstance(config: Partial<InstanceCreateConfig> = {}, given?: EventEmitter): Promise<{ id: string; instance: Awaited<ReturnType<InstanceManager['createInstance']>>; adapter: EventEmitter }> {
      InputTurnRegistry._resetForTesting();
      mockCreateCliAdapter.mockImplementation(() => given ?? reportingAdapter());
      const instance = await manager.createInstance({ workingDirectory: TEST_WORKING_DIR, ...config });
      await instance.readyPromise;
      const adapter = given ?? mockCreateCliAdapter.mock.results.at(-1)!.value as EventEmitter;
      return { id: instance.id, instance, adapter };
    }
    const userMessages = (instance: { outputBuffer: { type: string; metadata?: Record<string, unknown> }[] }) =>
      instance.outputBuffer.filter((message) => message.type === 'user');
    const person = (typedAt = Date.now()) => ({ origin: { kind: 'person' as const, typedAt } });
    const harnessSend = { source: 'harness-send' };
    const providerStart = { source: 'provider' };

    it('stores the person origin on the user message and accepts the turn it started', async () => {
      const { id, instance, adapter } = await reportingInstance();
      const typedAt = Date.now() - 5_000;

      await manager.sendInput(id, 'land it anyway', undefined, person(typedAt));
      adapter.emit('turn_started', harnessSend);

      expect(userMessages(instance).at(-1)?.metadata?.['inputOrigin']).toEqual({ kind: 'person', typedAt });
      expect(getInputTurnRegistry().checkPersonTurn(id)).toMatchObject({ ok: true, typedAt });
    });

    it('keeps the mark on a message that waited in the queue and was drained as automated input', async () => {
      const { id, instance, adapter } = await reportingInstance();
      await manager.sendInput(id, 'typed while busy', undefined, { automatedInput: true, ...person() });
      adapter.emit('turn_started', harnessSend);
      expect(userMessages(instance).at(-1)?.metadata?.['inputOrigin']).toMatchObject({ kind: 'person' });
      expect(getInputTurnRegistry().checkPersonTurn(id).ok).toBe(true);
    });

    it.each([
      ['an automation prompt', { automatedInput: true }],
      ['another agent\'s message', { crossSessionSourceId: 'other-agent' }],
      ['a Harness queue notice', { internalSource: 'plan-queue' as const }],
      ['a review packet or question-card answer (sent with no origin)', {}],
    ])('refuses once %s arrives after the person\'s message', async (_label, options) => {
      const { id, adapter } = await reportingInstance();
      await manager.sendInput(id, 'land it anyway', undefined, person());
      adapter.emit('turn_started', harnessSend);
      expect(getInputTurnRegistry().checkPersonTurn(id).ok).toBe(true);

      await manager.sendInput(id, 'something else', undefined, options);
      adapter.emit('turn_started', harnessSend);

      expect(getInputTurnRegistry().checkPersonTurn(id)).toEqual({ ok: false, reason: 'latest-input-not-person' });
    });

    it('counts a message a person typed into a running reply, whose late "finished" line arrives after it', async () => {
      const { id, instance, adapter } = await reportingInstance();
      await manager.sendInput(id, 'an automation prompt', undefined, { automatedInput: true });
      adapter.emit('turn_started', harnessSend);
      instance.status = 'busy';
      const typedAt = Date.now() - 1_000;

      await manager.steerInput(id, 'resume the parked jobs', undefined, { kind: 'person', typedAt });
      expect(getInputTurnRegistry().checkPersonTurn(id)).toEqual({ ok: false, reason: 'turn-not-started' });
      // The order a real Claude CLI writes them: the interrupted reply ends, then the new message's turn begins.
      adapter.emit('status', 'idle');
      adapter.emit('turn_started', harnessSend);

      expect(userMessages(instance).at(-1)?.metadata?.['inputOrigin']).toEqual({ kind: 'person', typedAt });
      expect(getInputTurnRegistry().checkPersonTurn(id)).toMatchObject({ ok: true, typedAt });
    });

    it('does not count a steer nobody typed, even after a message a person did type', async () => {
      const { id, instance, adapter } = await reportingInstance();
      await manager.sendInput(id, 'land it anyway', undefined, person());
      adapter.emit('turn_started', harnessSend);

      await manager.steerInput(id, 'actually do it differently');
      adapter.emit('turn_started', harnessSend);

      expect(userMessages(instance).at(-1)?.metadata?.['inputOrigin']).toBeUndefined();
      expect(getInputTurnRegistry().checkPersonTurn(id)).toEqual({ ok: false, reason: 'latest-input-not-person' });
    });

    it('stores the watcher approval marker on a "Yes, go ahead" click, with no person origin, and counts it as the user\'s own input', async () => {
      const { id, instance } = await reportingInstance();
      const started: { autoContinuation: boolean }[] = [];
      manager.on('instance:input-started', (event: { autoContinuation: boolean }) => started.push(event));

      await manager.sendInput(id, 'Yes, go ahead.', undefined, { watcherApproval: { question: 'Shall I push it?' } });

      const stored = userMessages(instance).at(-1);
      expect(stored?.metadata?.['sessionWatcherApproval']).toEqual({ question: 'Shall I push it?' });
      expect(stored?.metadata?.['inputOrigin']).toBeUndefined();
      expect(stored?.metadata?.['internalInput']).toBeUndefined();
      expect(started.at(-1)).toEqual(expect.objectContaining({ autoContinuation: false }));
    });

    it.each([
      ['Harness-written text', { internalSource: 'plan-queue' as const }],
      ['a cross-session message', { crossSessionSourceId: 'other-agent' }],
      ['an automatic continuation', { autoContinuation: true }],
    ])('ignores a person origin sent with %s', async (_label, options) => {
      const { id, instance, adapter } = await reportingInstance();
      await manager.sendInput(id, 'not James', undefined, { ...options, ...person() });
      adapter.emit('turn_started', harnessSend);
      const message = instance.outputBuffer.at(-1);
      expect(message?.metadata?.['inputOrigin']).toBeUndefined();
      expect(getInputTurnRegistry().checkPersonTurn(id)).toEqual({ ok: false, reason: 'latest-input-not-person' });
    });

    describe('the message a new session opens with', () => {
      const prompt = 'take over sorting the Set aside list';
      const typedAt = 1_000;
      const origin = { kind: 'person' as const, typedAt };
      const typedSeed = [{ id: 'first', type: 'user' as const, content: prompt, timestamp: 1, metadata: { inputOrigin: origin } }];

      it.each([
        ['typed on the new-session screen', { initialUserMessageSource: 'current-submission' as const, initialOutputBuffer: typedSeed }],
        ['typed on the phone, or edited and sent again', { initialPromptOrigin: origin }],
      ])('counts one %s', async (_label, config) => {
        const { id, adapter } = await reportingInstance({ initialPrompt: prompt, ...config });
        expect(getInputTurnRegistry().checkPersonTurn(id)).toEqual({ ok: false, reason: 'turn-not-started' });
        adapter.emit('turn_started', harnessSend);
        expect(getInputTurnRegistry().checkPersonTurn(id)).toEqual({ ok: true, messageId: expect.any(String), typedAt });
        adapter.emit('turn_started', providerStart);
        expect(getInputTurnRegistry().checkPersonTurn(id)).toEqual({ ok: false, reason: 'another-turn-started' });
      });

      it.each([
        ['nobody typed, such as an automation or a queue worker', {}],
        ['Harness wrote for a plan hand-off', { initialUserMessageSource: 'current-submission' as const, initialOutputBuffer: [{ id: 'first', type: 'user' as const, content: prompt, timestamp: 1 }] }],
        ['replayed from an earlier transcript', { initialOutputBuffer: typedSeed }],
        ['of a restored session', { initialUserMessageSource: 'current-submission' as const, isRestoredSession: true, initialOutputBuffer: typedSeed }],
        ['of a crash recovery', { initialUserMessageSource: 'current-submission' as const, metadata: { reason: 'crash-recovery' }, initialOutputBuffer: typedSeed }],
      ])('never counts one %s', async (_label, config) => {
        const { id, adapter } = await reportingInstance({ initialPrompt: prompt, ...config });
        adapter.emit('turn_started', harnessSend);
        expect(getInputTurnRegistry().checkPersonTurn(id)).toEqual({ ok: false, reason: 'latest-input-not-person' });
      });

      it.each([['a fresh spawn', false], ['a warm-start adapter', true]])('counts one whose turn starts while it is still being sent, as Codex reports it, on %s', async (_label, warm) => {
        const adapter = reportingAdapter();
        if (warm) vi.spyOn((manager as unknown as { warmStart: { consume(): unknown } }).warmStart, 'consume').mockReturnValue(adapter);
        mockAdapterSendInput.mockImplementationOnce(async () => { adapter.emit('turn_started', harnessSend); });
        const { id } = await reportingInstance({ provider: 'claude', initialPrompt: prompt, initialPromptOrigin: origin }, adapter);
        expect(getInputTurnRegistry().checkPersonTurn(id)).toMatchObject({ ok: true, typedAt });
      });

      it.each(['a usage limit before sending', 'a usage limit while sending', 'a pause'])('does not credit Harness\'s next message to one held by %s', async (held) => {
        const limit = getInstanceProviderLimitHandler();
        const known = vi.spyOn(limit, 'maybeParkKnown').mockReturnValue(held.endsWith('before sending') ? 'switching-account' : 'skipped');
        const park = vi.spyOn(limit, 'maybePark').mockReturnValue('switching-account');
        mockAdapterSendInput.mockClear();
        if (held.endsWith('while sending')) mockAdapterSendInput.mockRejectedValueOnce(Object.assign(new Error('usage limit reached'), { quota: { exhausted: true } }));
        if (held === 'a pause') mockAdapterSendInput.mockRejectedValueOnce(new OrchestratorPausedError('paused'));
        try {
          const { id, adapter } = await reportingInstance({ initialPrompt: prompt, initialPromptOrigin: origin });
          expect(mockAdapterSendInput).toHaveBeenCalledTimes(held.endsWith('before sending') ? 0 : 1);
          // An account-change notice goes straight to the adapter, so nothing replaces the held message as the latest input.
          adapter.emit('turn_started', harnessSend);
          expect(getInputTurnRegistry().checkPersonTurn(id)).toEqual({ ok: false, reason: 'turn-not-started' });
        } finally { known.mockRestore(); park.mockRestore(); }
      });

      it('does not count one that could not be sent', async () => {
        mockAdapterSendInput.mockRejectedValueOnce(new Error('provider refused'));
        const { id, adapter } = await reportingInstance({ initialPrompt: prompt, initialPromptOrigin: origin });
        adapter.emit('turn_started', harnessSend);
        expect(getInputTurnRegistry().checkPersonTurn(id)).toEqual({ ok: false, reason: 'turn-not-started' });
      });
    });

    it('refuses once a turn starts by itself after the message (background job ended, goal turn)', async () => {
      const { id, adapter } = await reportingInstance();
      await manager.sendInput(id, 'land it anyway', undefined, person());
      adapter.emit('turn_started', harnessSend);
      adapter.emit('turn_started', providerStart);
      expect(getInputTurnRegistry().checkPersonTurn(id)).toEqual({ ok: false, reason: 'another-turn-started' });

      // The same, with the provider's own turn first: it is never taken for the message's turn.
      await manager.sendInput(id, 'land it anyway again', undefined, person());
      adapter.emit('turn_started', providerStart);
      adapter.emit('turn_started', harnessSend);
      expect(getInputTurnRegistry().checkPersonTurn(id)).toEqual({ ok: false, reason: 'turn-not-started' });
    });

    it('refuses a provider whose adapter cannot report turn starts', async () => {
      InputTurnRegistry._resetForTesting();
      const instance = await manager.createInstance({ workingDirectory: TEST_WORKING_DIR });
      await instance.readyPromise;
      await manager.sendInput(instance.id, 'land it anyway', undefined, person());
      expect(getInputTurnRegistry().checkPersonTurn(instance.id)).toEqual({ ok: false, reason: 'provider-cannot-report' });
    });

    it('does not count a message whose send failed', async () => {
      const { id, adapter } = await reportingInstance();
      mockAdapterSendInput.mockRejectedValueOnce(new Error('provider refused'));
      await expect(manager.sendInput(id, 'land it anyway', undefined, person())).rejects.toThrow('provider refused');
      adapter.emit('turn_started', harnessSend);
      expect(getInputTurnRegistry().checkPersonTurn(id)).toEqual({ ok: false, reason: 'turn-not-started' });
    });

    it('does not credit Harness\'s next message to one a usage limit held', async () => {
      const { id, adapter } = await reportingInstance();
      const known = vi.spyOn(getInstanceProviderLimitHandler(), 'maybeParkKnown').mockReturnValue('switching-account');
      mockAdapterSendInput.mockClear();
      try {
        await manager.sendInput(id, 'land it anyway', undefined, person());
        expect(mockAdapterSendInput).not.toHaveBeenCalled();
        adapter.emit('turn_started', harnessSend);
        expect(getInputTurnRegistry().checkPersonTurn(id)).toEqual({ ok: false, reason: 'turn-not-started' });
      } finally { known.mockRestore(); }
    });

    it('never records a time in the future for a message', async () => {
      const { id, instance, adapter } = await reportingInstance();
      await manager.sendInput(id, 'land it anyway', undefined, person(Date.now() + 3_600_000));
      adapter.emit('turn_started', harnessSend);
      const stored = userMessages(instance).at(-1)?.metadata?.['inputOrigin'] as { typedAt: number };
      expect(stored.typedAt).toBeLessThanOrEqual(Date.now());
    });

    it('after a restart the stored message keeps its origin but the new registry refuses until a new message', async () => {
      const { id, instance, adapter } = await reportingInstance();
      await manager.sendInput(id, 'land it anyway', undefined, person());
      adapter.emit('turn_started', harnessSend);

      InputTurnRegistry._resetForTesting(); // the app restarted: nothing is remembered
      expect(userMessages(instance).at(-1)?.metadata?.['inputOrigin']).toMatchObject({ kind: 'person' });
      expect(getInputTurnRegistry().checkPersonTurn(id).ok).toBe(false);
    });

    it('forgets a session when it is removed', async () => {
      const { id, adapter } = await reportingInstance();
      await manager.sendInput(id, 'land it anyway', undefined, person());
      adapter.emit('turn_started', harnessSend);
      await manager.terminateInstance(id, false);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(getInputTurnRegistry().checkPersonTurn(id).ok).toBe(false);
    });
  });

  describe('sendInput', () => {
    it('announces each provider-limit park so a tracked automation run can end at once', () => {
      // The automation runner listens for this; without it a held run stayed "running" until its time limit.
      const deps = (getInstanceProviderLimitHandler() as unknown as { deps: { onParked?: (event: { instanceId: string; provider: 'codex'; resumeAt: number; autoResume: boolean; assumedReset: boolean }) => void } }).deps;
      const parked = vi.fn();
      manager.on('instance:provider-limit-parked', parked);
      deps.onParked?.({ instanceId: 'held-session', provider: 'codex', resumeAt: 1_234, autoResume: true, assumedReset: false });
      expect(parked).toHaveBeenCalledWith({ instanceId: 'held-session', provider: 'codex', resumeAt: 1_234, autoResume: true, assumedReset: false });
    });
    it.each(['accepted','early-known-limit','parked','already-parked','switching-account','unhandled','observer-failure'])('real manager guidance receipt remains honest for %s',async mode=>{
      const instance=await manager.createInstance({workingDirectory:TEST_WORKING_DIR});await instance.readyPromise;
      instance.provider='codex';instance.currentModel='fixture';
      const guidance=getHarnessGuidance();guidance._resetForTesting();
      const limit=getInstanceProviderLimitHandler();
      const known=vi.spyOn(limit,'maybeParkKnown').mockReturnValue(mode==='early-known-limit'?'already-parked':'skipped');
      const park=vi.spyOn(limit,'maybePark').mockReturnValue(mode==='unhandled'?'skipped':mode==='already-parked'?'already-parked':mode==='switching-account'?'switching-account':'parked');
      const observer=vi.fn(()=>{if(mode==='observer-failure')throw new Error('inert delivery observer failure');});
      mockAdapterSendInput.mockClear();
      if(['parked','already-parked','switching-account','unhandled'].includes(mode))mockAdapterSendInput.mockRejectedValueOnce(Object.assign(new Error('usage limit reached'),{quota:{exhausted:true}}));
      const prompt='Set up a daily check of CI at 9am';
      try{
        const first=manager.sendInput(instance.id,prompt,undefined,{onProviderInputDelivered:observer});
        if(mode==='unhandled')await expect(first).rejects.toThrow('usage limit reached');else await expect(first).resolves.toBeUndefined();
        expect(mockAdapterSendInput).toHaveBeenCalledTimes(mode==='early-known-limit'?0:1);
        const accepted=mode==='accepted'||mode==='observer-failure';expect(observer).toHaveBeenCalledTimes(accepted?1:0);
        known.mockReturnValue('skipped');mockAdapterSendInput.mockClear();mockAdapterSendInput.mockResolvedValue(undefined);
        await manager.sendInput(instance.id,prompt);
        const actual=mockAdapterSendInput.mock.calls.at(-1)?.[0];expect(actual).toEqual(expect.any(String));
        if(accepted)expect(actual).toContain(SCHEDULING_RULES_REPEAT_LINE);else expect(actual).toContain('## Harness scheduling rules');
        const next=guidance.takeHarnessGuidance(instance,prompt,'later-turn');expect(next.text).toBe(SCHEDULING_RULES_REPEAT_LINE);
      }finally{known.mockRestore();park.mockRestore();guidance._resetForTesting();}
    });
    // Plan 10 item 4 / review W7. The first-message guidance is committed ONLY by
    // `guidance: initialPromptGuidance` in `instance-lifecycle.ts`' two
    // `sendInitialPromptWithAttachmentFallback` calls: without it the rules still
    // reach the first send (they ride in the context block), but the latch never
    // commits, the delivery log never fires, and the next scheduling message gets
    // the full rules again instead of the one-line repeat.
    it.each([
      { route: 'fresh spawn', warm: false },
      { route: 'warm-start adapter', warm: true },
    ])('real createInstance ($route) delivers scheduling rules on a typed first message once, then a later sendInput gets only the repeat line', async ({ warm }) => {
      const guidance = getHarnessGuidance(); guidance._resetForTesting();
      // The two `guidance: initialPromptGuidance` call sites are the fresh-spawn
      // branch and the warm-adapter branch of `createInstance`.
      if (warm) {
        vi.spyOn((manager as unknown as { warmStart: { consume(): unknown } }).warmStart, 'consume')
          .mockReturnValue(makeMockAdapter());
      }
      const prompt = 'Every weekday at 9am check CI';
      const fullRules = '## Harness scheduling rules';
      mockAdapterSendInput.mockClear(); mockGuidanceLogInfo.mockClear();
      try {
        const instance = await manager.createInstance({
          workingDirectory: TEST_WORKING_DIR, provider: 'claude',
          initialPrompt: prompt, initialUserMessageSource: 'current-submission',
        });
        await instance.readyPromise;

        expect(mockAdapterSendInput).toHaveBeenCalledTimes(1);
        const first = mockAdapterSendInput.mock.calls[0][0] as string;
        expect(first.split(fullRules)).toHaveLength(2);
        expect(first).not.toContain(SCHEDULING_RULES_REPEAT_LINE);
        expect(first.endsWith(`\n\n${prompt}`)).toBe(true);
        const added = mockGuidanceLogInfo.mock.calls.filter(([message]) => message === 'Harness guidance added');
        expect(added).toHaveLength(1);
        expect(added[0][1]).toMatchObject({ instanceId: instance.id, path: 'first-message', added: ['scheduling'], repeated: [] });

        mockAdapterSendInput.mockClear(); mockGuidanceLogInfo.mockClear();
        await manager.sendInput(instance.id, 'And also every Monday at 8am check the dependency audit');
        expect(mockAdapterSendInput).toHaveBeenCalledTimes(1);
        const later = mockAdapterSendInput.mock.calls[0][0] as string;
        expect(later).toContain(SCHEDULING_RULES_REPEAT_LINE);
        expect(later).not.toContain(fullRules);
        const repeats = mockGuidanceLogInfo.mock.calls.filter(([message]) => message === 'Harness guidance added');
        expect(repeats).toHaveLength(1);
        expect(repeats[0][1]).toMatchObject({ path: 'later-turn', added: [], repeated: ['scheduling'] });
      } finally { guidance._resetForTesting(); }
    });
    it('updates the original bubble after a known-refusal retry receives native acceptance', async () => {
      const instance = await manager.createInstance({ workingDirectory: TEST_WORKING_DIR });
      await instance.readyPromise;
      const communication = (manager as unknown as { communication: import('../instance-communication').InstanceCommunicationManager }).communication;
      const send = vi.spyOn(communication, 'sendInput')
        .mockRejectedValueOnce(new Error('Cannot send while compacting'))
        .mockImplementationOnce(async () => {
          const receipt = createInstanceInputReceipt(instance.id, () => ({ message: 'same request' }));
          receipt.record(); receipt.delivered();
        });
      const identity = { isRetry: false, userMessageId: 'logical-send-first' };
      const published: ProviderRuntimeEventEnvelope[] = [];
      manager.on('provider:normalized-event', event => published.push(event));
      try {
        await expect(manager.sendInput(instance.id, 'same request', undefined, identity)).rejects.toThrow('Cannot send while compacting');
        const original = instance.outputBuffer.find(output => output.type === 'user')!;
        expect(original.metadata?.['deliveryState']).toBe('not-accepted');
        const timestamp = original.timestamp;
        original.metadata = { ...original.metadata, fixtureMetadata: 'preserve' };
        await manager.sendInput(instance.id, 'same request', undefined, { ...identity, isRetry: true });
        expect(original.metadata?.['deliveryState']).toBe('accepted');
        expect(original.metadata?.['fixtureMetadata']).toBe('preserve');
        expect(published.at(-1)?.event).toMatchObject({ kind: 'output', messageId: identity.userMessageId,
          metadata: { deliveryState: 'accepted', fixtureMetadata: 'preserve' } });
        expect(instance.outputBuffer.filter(output => output.type === 'user')).toEqual([original]);
        expect(original.id).toBe(identity.userMessageId);
        expect(original.timestamp).toBe(timestamp);
        expect(send).toHaveBeenCalledTimes(2);
      } finally { send.mockRestore(); }
    });

    it('keeps concurrent identical logical sends separate when only one retry is accepted', async () => {
      const instance = await manager.createInstance({ workingDirectory: TEST_WORKING_DIR });
      await instance.readyPromise;
      const communication = (manager as unknown as { communication: import('../instance-communication').InstanceCommunicationManager }).communication;
      const send = vi.spyOn(communication, 'sendInput').mockRejectedValue(new Error('Cannot send while compacting'));
      const first = { userMessageId: 'logical-send-first', isRetry: false };
      const second = { userMessageId: 'logical-send-second', isRetry: false };
      try {
        await Promise.all([
          expect(manager.sendInput(instance.id, 'identical request', undefined, first)).rejects.toThrow('Cannot send while compacting'),
          expect(manager.sendInput(instance.id, 'identical request', undefined, second)).rejects.toThrow('Cannot send while compacting'),
        ]);
        const originals = instance.outputBuffer.filter(output => output.type === 'user');
        expect(originals.map(output => output.id).sort()).toEqual([first.userMessageId, second.userMessageId]);
        send.mockImplementationOnce(async () => {
          const receipt = createInstanceInputReceipt(instance.id, () => ({ message: 'identical request' }));
          receipt.record(); receipt.delivered();
        });
        await manager.sendInput(instance.id, 'identical request', undefined, { ...first, isRetry: true });
        expect(originals.find(output => output.id === first.userMessageId)?.metadata?.['deliveryState']).toBe('accepted');
        expect(originals.find(output => output.id === second.userMessageId)?.metadata?.['deliveryState']).toBe('not-accepted');
        send.mockRejectedValueOnce(new Error('Delivery uncertain'));
        await expect(manager.sendInput(instance.id, 'identical request', undefined, { ...second, isRetry: true })).rejects.toThrow('Delivery uncertain');
        expect(originals.find(output => output.id === first.userMessageId)?.metadata?.['deliveryState']).toBe('accepted');
        expect(originals.find(output => output.id === second.userMessageId)?.metadata?.['deliveryState']).toBe('uncertain');
        expect(instance.outputBuffer.filter(output => output.type === 'user')).toEqual(originals);
      } finally { send.mockRestore(); }
    });

    it('publishes one identified bubble when an earlier refusal happened before bubble creation', async () => {
      const instance = await manager.createInstance({ workingDirectory: TEST_WORKING_DIR });
      await instance.readyPromise;
      const communication = (manager as unknown as { communication: import('../instance-communication').InstanceCommunicationManager }).communication;
      const send = vi.spyOn(communication, 'sendInput').mockImplementationOnce(async () => {
        const receipt = createInstanceInputReceipt(instance.id, () => ({ message: 'held during initialization' }));
        receipt.record(); receipt.delivered();
      });
      try {
        await manager.sendInput(instance.id, 'held during initialization', undefined, { userMessageId: 'logical-held-send', isRetry: true });
        expect(instance.outputBuffer.filter(output => output.type === 'user')).toEqual([
          expect.objectContaining({ id: 'logical-held-send', metadata: expect.objectContaining({ deliveryState: 'accepted' }) }),
        ]);
      } finally { send.mockRestore(); }
    });

    it('forwards the repeatable native owner fence through the real manager preparation path', async () => {
      const instance = await manager.createInstance({ workingDirectory: TEST_WORKING_DIR });
      await instance.readyPromise;
      const communication = (manager as unknown as { communication: import('../instance-communication').InstanceCommunicationManager }).communication;
      const sending = vi.spyOn(communication, 'sendInput');
      let paused = false;
      const ownerFence = (): void => { if (paused) throw new Error('Owner paused after input admission'); };
      try {
        await manager.sendInput(instance.id, 'Harness continuation', undefined, {
          autoContinuation: true, internalSource: 'reasoning-collapse-continuation',
          beforeProviderDispatch: vi.fn(), assertProviderDispatchCurrent: ownerFence,
        });
        const forwarded = sending.mock.calls.at(-1)?.[4]?.assertProviderDispatchCurrent;
        expect(forwarded).toBe(ownerFence);
        expect(() => forwarded?.()).not.toThrow();
        paused = true;
        expect(() => forwarded?.()).toThrow('Owner paused after input admission');
        expect(mockAdapterSendInput.mock.calls.at(-1)?.[2]).toEqual({ internalSource: 'reasoning-collapse-continuation' });
      } finally { sending.mockRestore(); }
    });
    it('keeps internal input inside the current logical user-turn budget', async () => {
      const instance = await manager.createInstance({ workingDirectory: TEST_WORKING_DIR });
      const started = vi.fn();
      manager.on('instance:input-started', started);
      await manager.sendInput(instance.id, 'child result arrived', undefined, { internalSource: 'child-announcement' });
      expect(started).toHaveBeenCalledWith({ instanceId: instance.id, autoContinuation: true });
      await manager.sendInput(instance.id, 'next real request');
      expect(started).toHaveBeenLastCalledWith({ instanceId: instance.id, autoContinuation: false });
    });
    it('throws for non-existent instance', async () => {
      await expect(
        manager.sendInput('non-existent-id', 'hello')
      ).rejects.toThrow('Instance non-existent-id not found');
    });

    it('times out the init-wait at the base budget and does NOT abort a still-progressing init', async () => {
      const instance = await manager.createInstance({ workingDirectory: TEST_WORKING_DIR });
      await instance.readyPromise;

      // Simulate an init that is still in progress (never settles within the budget).
      let resolveInit!: () => void;
      instance.readyPromise = new Promise<void>((res) => { resolveInit = res; });
      const abort = vi.fn();
      instance.abortController = { abort, signal: { aborted: false } } as unknown as AbortController;
      instance.contextUsage = { used: 0, total: 200_000, percentage: 0 };

      vi.useFakeTimers();
      try {
        const sendPromise = manager.sendInput(instance.id, 'queued while initializing');
        const rejects = expect(sendPromise).rejects.toThrow('Instance initialization timed out');
        // Base budget for 0 tokens at multiplier 1 (VITEST forces multiplier=1) is 30s.
        await vi.advanceTimersByTimeAsync(30_000);
        await rejects;
      } finally {
        vi.useRealTimers();
        resolveInit();
      }

      // Fix: a slow-but-healthy replay must not be killed by the send timeout —
      // the renderer re-queues and a later attempt awaits the same readyPromise.
      expect(abort).not.toHaveBeenCalled();
    });

    it('fails fast instead of delivering input when the instance terminates during the init wait', async () => {
      const instance = await manager.createInstance({ workingDirectory: TEST_WORKING_DIR });
      await instance.readyPromise;

      // Simulate a wedged init whose promise only settles around termination —
      // the exact shape of the "send lands in a terminated instance" incident.
      let resolveInit!: () => void;
      instance.readyPromise = new Promise<void>((res) => { resolveInit = res; });
      instance.contextUsage = { used: 0, total: 200_000, percentage: 0 };
      mockAdapterSendInput.mockClear();

      const sendPromise = manager.sendInput(instance.id, 'wedged message');
      const rejects = expect(sendPromise).rejects.toThrow(
        'terminated while waiting to deliver input',
      );

      await manager.terminateInstance(instance.id);
      resolveInit();
      await rejects;

      expect(mockAdapterSendInput).not.toHaveBeenCalled();
    });

    it('scales the init-wait budget by context size, not the old fixed 30s cap', async () => {
      const instance = await manager.createInstance({ workingDirectory: TEST_WORKING_DIR });
      await instance.readyPromise;

      instance.readyPromise = new Promise<void>(() => { /* never settles */ });
      // budget = (30_000 + (250_000-50_000)/1000*500) * 1 = 130_000ms (< 180s cap).
      instance.contextUsage = { used: 250_000, total: 258_400, percentage: 97 };

      vi.useFakeTimers();
      try {
        const sendPromise = manager.sendInput(instance.id, 'big-context queued message');
        const rejects = expect(sendPromise).rejects.toThrow('Instance initialization timed out');
        let settled = false;
        void sendPromise.then(() => { settled = true; }, () => { settled = true; });

        // Past the OLD fixed 30s cap but before the scaled 130s budget — still waiting.
        await vi.advanceTimersByTimeAsync(120_000);
        expect(settled).toBe(false);

        // Past the scaled budget — now it times out.
        await vi.advanceTimersByTimeAsync(15_000);
        await rejects;
      } finally {
        vi.useRealTimers();
      }
    });

    it('increments requestCount on the instance', async () => {
      const instance = await manager.createInstance({
        workingDirectory: TEST_WORKING_DIR,
        displayName: 'Message Test',
      });

      expect(instance.requestCount).toBe(0);

      await manager.sendInput(instance.id, 'hello world');

      const updated = manager.getInstance(instance.id);
      expect(updated?.requestCount).toBe(1);
    });

    it('updates lastActivity timestamp', async () => {
      const before = Date.now();

      const instance = await manager.createInstance({
        workingDirectory: TEST_WORKING_DIR,
        displayName: 'Activity Test',
      });

      await manager.sendInput(instance.id, 'test message');

      const updated = manager.getInstance(instance.id);
      expect(updated?.lastActivity).toBeGreaterThanOrEqual(before);
    });

    it('stamps lastActivity before the send parks, so a reclaimer cannot see it as idle', async () => {
      const instance = await manager.createInstance({ workingDirectory: TEST_WORKING_DIR });
      await instance.readyPromise;

      // Park the send inside the init wait. lastActivity used to be stamped
      // only after these awaits, so a memory-pressure sweep sampling mid-send
      // saw a stale timestamp and reclaimed a session the user had just used.
      instance.readyPromise = new Promise<void>(() => { /* never settles */ });
      instance.contextUsage = { used: 0, total: 200_000, percentage: 0 };
      const staleAt = Date.now() - 60 * 60 * 1000;
      instance.lastActivity = staleAt;

      void manager.sendInput(instance.id, 'live message').catch(() => { /* parked */ });
      await Promise.resolve();

      expect(manager.getInstance(instance.id)?.lastActivity).toBeGreaterThan(staleAt);
      expect(manager.getIdleInstances(5 * 60 * 1000).map((i) => i.id)).not.toContain(instance.id);
    });

    it("keeps a phone-app member's messages out of the owner's prompt history", async () => {
      const instance = await manager.createInstance({ workingDirectory: TEST_WORKING_DIR, metadata: { mobileProfileId: 'member-1' } });

      await manager.sendInput(instance.id, 'her private words');

      expect(mockPromptHistoryRecord).not.toHaveBeenCalled();
    });

    it('records sent prompts in main-process prompt history', async () => {
      const instance = await manager.createInstance({
        workingDirectory: TEST_WORKING_DIR,
        displayName: 'Prompt History Test',
      });

      await manager.sendInput(instance.id, 'remember this normal prompt');

      expect(mockPromptHistoryRecord).toHaveBeenCalledWith(expect.objectContaining({
        instanceId: instance.id,
        text: 'remember this normal prompt',
        projectPath: TEST_WORKING_DIR,
        provider: 'claude',
        model: 'opus',
        wasSlashCommand: false,
      }));
    });

    it('routes raw /goal slash commands into Loop Mode without forwarding provider text', async () => {
      const instance = await manager.createInstance({
        workingDirectory: TEST_WORKING_DIR,
        displayName: 'Goal Command Test',
      });
      await instance.readyPromise;
      mockAdapterSendInput.mockClear();
      mockCommandExecuteCommandString.mockResolvedValueOnce({
        command: {
          id: 'builtin-goal',
          name: 'goal',
          template: '',
          builtIn: true,
          createdAt: 1,
          updatedAt: 1,
          source: 'builtin',
        },
        args: ['ship', 'settings'],
        resolvedPrompt: '',
        execution: { type: 'goal' },
      });

      await manager.sendInput(instance.id, '/goal ship settings');

      expect(mockAdapterSendInput).not.toHaveBeenCalled();
      expect(instance.metadata?.['goal']).toBeUndefined();
      expect(mockPrepareLoopStartConfig).toHaveBeenCalledWith(expect.objectContaining({
        initialPrompt: 'ship settings',
        workspaceCwd: TEST_WORKING_DIR,
        provider: 'claude',
        goalIntent: 'implementation',
        completion: expect.objectContaining({
          mode: 'gated',
          verifyCommand: '',
          allowOperatorReviewedCompletion: true,
        }),
      }), { allowUncappedOperatorReview: true });
      expect(mockLoopCoordinator.startLoop).toHaveBeenCalledWith(
        instance.id,
        expect.objectContaining({ initialPrompt: 'ship settings', workspaceCwd: TEST_WORKING_DIR, onFailedStep: 'pause' }),
        undefined,
        { existingSessionContext: undefined },
      );
      expect(mockLoopStore.upsertRun).toHaveBeenCalledWith(expect.objectContaining({
        id: 'loop-goal-1',
        chatId: instance.id,
      }));
      expect(mockAppendLoopStartPrompt).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'loop-goal-1', chatId: instance.id }),
        mockChatService,
        manager,
      );
    });

    it('Step 7 item 5: a typed /compact is a manual compaction, so the helper limit does not refuse its summary', async () => {
      const instance = await manager.createInstance({ workingDirectory: TEST_WORKING_DIR });
      await instance.readyPromise;
      const compact = vi.spyOn(getContextEngine(), 'compactInstance')
        .mockResolvedValue({ success: true, method: 'restart-with-summary', blocking: true });
      try {
        mockCommandExecuteCommandString.mockResolvedValueOnce({
          command: { id: 'builtin-compact', name: 'compact', template: '', builtIn: true, createdAt: 1, updatedAt: 1, source: 'builtin' },
          args: [],
          resolvedPrompt: '',
          execution: { type: 'compact' },
        });

        await manager.sendInput(instance.id, '/compact');

        expect(compact).toHaveBeenCalledTimes(1);
        expect(compact).toHaveBeenCalledWith(instance.id, { trigger: 'manual' });
      } finally {
        compact.mockRestore();
      }
    });

    it('does not create legacy active-goal metadata after raw /goal starts Loop Mode', async () => {
      const instance = await manager.createInstance({
        workingDirectory: TEST_WORKING_DIR,
        displayName: 'Goal Context Test',
      });
      await instance.readyPromise;
      mockCommandExecuteCommandString.mockResolvedValueOnce({
        command: {
          id: 'builtin-goal',
          name: 'goal',
          template: '',
          builtIn: true,
          createdAt: 1,
          updatedAt: 1,
          source: 'builtin',
        },
        args: ['ship', 'settings'],
        resolvedPrompt: '',
        execution: { type: 'goal' },
      });
      await manager.sendInput(instance.id, '/goal ship settings');
      mockAdapterSendInput.mockClear();
      mockCommandExecuteCommandString.mockResolvedValueOnce(null);

      await manager.sendInput(instance.id, 'what is next?');

      const sentMessage = mockAdapterSendInput.mock.calls.at(-1)?.[0] as string;
      expect(instance.metadata?.['goal']).toBeUndefined();
      expect(sentMessage).not.toContain('## Active /goal');
      expect(sentMessage).toContain('what is next?');
    });

    it('allows raw /goal for Antigravity because Loop Mode owns execution', async () => {
      const instance = await manager.createInstance({
        workingDirectory: TEST_WORKING_DIR,
        displayName: 'Antigravity Goal Provider Test',
      });
      await instance.readyPromise;
      instance.provider = 'antigravity';
      mockAdapterSendInput.mockClear();
      mockCommandExecuteCommandString.mockResolvedValueOnce({
        command: {
          id: 'builtin-goal',
          name: 'goal',
          template: '',
          builtIn: true,
          createdAt: 1,
          updatedAt: 1,
          source: 'builtin',
        },
        args: ['ship', 'settings'],
        resolvedPrompt: '',
        execution: { type: 'goal' },
      });

      await manager.sendInput(instance.id, '/goal ship settings');

      expect(instance.metadata?.['goal']).toBeUndefined();
      expect(mockAdapterSendInput).not.toHaveBeenCalled();
      expect(mockLoopCoordinator.startLoop).toHaveBeenCalledWith(
        instance.id,
        expect.objectContaining({ provider: 'antigravity', initialPrompt: 'ship settings' }),
        undefined,
        expect.any(Object),
      );
    });

    it('does not prepend orchestration context to restored conversations with prior history', async () => {
      const instance = await manager.createInstance({
        workingDirectory: TEST_WORKING_DIR,
        displayName: 'Restored Prompt Context Test',
        initialOutputBuffer: [
          {
            id: 'restored-user',
            timestamp: Date.now() - 2000,
            type: 'user',
            content: 'previous instruction',
          },
          {
            id: 'restored-assistant',
            timestamp: Date.now() - 1000,
            type: 'assistant',
            content: 'previous response',
          },
        ],
      });
      await instance.readyPromise;

      const firstMessageTracking = (
        manager as unknown as { hasReceivedFirstMessage: Set<string> }
      ).hasReceivedFirstMessage;
      firstMessageTracking.delete(instance.id);
      mockAdapterSendInput.mockClear();

      await manager.sendInput(instance.id, '1) do this please');

      expect(mockAdapterSendInput).toHaveBeenCalledWith('1) do this please', undefined);
    });

    it('retains the original name on restore even when the prior transcript did not load (isRestoredSession)', async () => {
      // Regression: an auto-titled session (isRenamed=false) restored with an
      // empty/unloaded transcript would re-fire auto-title on the first
      // follow-up message, overwriting the original name. The explicit
      // isRestoredSession flag must suppress re-titling regardless of buffer
      // contents.
      const instance = await manager.createInstance({
        workingDirectory: TEST_WORKING_DIR,
        displayName: 'Original Restored Name',
        isRenamed: false,
        isRestoredSession: true,
        // Prior transcript could not be loaded — buffer is empty, so the
        // buffer-content heuristic alone would NOT suppress auto-title.
        initialOutputBuffer: [],
      });
      await instance.readyPromise;

      mockAutoTitleMaybeGenerate.mockClear();

      await manager.sendInput(instance.id, 'Hmm thanks');

      expect(mockAutoTitleMaybeGenerate).not.toHaveBeenCalled();
      expect(instance.displayName).toBe('Original Restored Name');
    });

    it.each(['first send', 'initial prompt', 'synthetic input'] as const)(
      'keeps the sidechat name and skips title generation for %s',
      async (route) => {
        const prompt = 'Is the next release available yet?';
        mockAutoTitleMaybeGenerate.mockImplementation(async (
          id: string,
          _message: string,
          applyTitle: (id: string, title: string, source: 'instant' | 'ai') => void,
        ) => applyTitle(id, 'Unexpected runtime title', 'ai'));
        const instance = await manager.createInstance({
          workingDirectory: TEST_WORKING_DIR,
          displayName: 'Release question',
          metadata: { hideFromProjectRail: true, sideChatId: 'release-sidechat' },
          ...(route === 'initial prompt' ? { initialPrompt: prompt } : {}),
        });
        await instance.readyPromise;

        if (route === 'first send') await manager.sendInput(instance.id, prompt);
        if (route === 'synthetic input') {
          manager.appendSyntheticUserMessage(instance.id, prompt, { autoTitle: true });
        }

        expect(instance.outputBuffer.some((message) => message.type === 'user' && message.content === prompt)).toBe(true);
        expect(instance.displayName).toBe('Release question');
        expect(instance.aiTitle).toBeUndefined();
        expect(mockAutoTitleMaybeGenerate).not.toHaveBeenCalled();
      },
    );

    it('still titles an ordinary hidden runtime with an initial prompt', async () => {
      mockAutoTitleMaybeGenerate.mockImplementation(async (
        id: string,
        _message: string,
        applyTitle: (id: string, title: string, source: 'instant' | 'ai') => void,
      ) => applyTitle(id, 'Worker release check', 'ai'));
      const instance = await manager.createInstance({
        workingDirectory: TEST_WORKING_DIR,
        initialPrompt: 'Check whether the next release is available.',
        metadata: { hideFromProjectRail: true },
      });
      await instance.readyPromise;

      expect(instance.displayName).toBe('Worker release check');
      expect(instance.aiTitle).toBe('Worker release check');
    });

    it('never auto-titles again on a follow-up message, even when Phase 2 never landed', async () => {
      const instance = await manager.createInstance({
        workingDirectory: TEST_WORKING_DIR,
        initialPrompt: undefined,
      });
      await instance.readyPromise;

      await manager.sendInput(instance.id, 'First message');
      expect(mockAutoTitleMaybeGenerate).toHaveBeenCalledTimes(1);
      const nameAfterFirstMessage = instance.displayName;

      // The mocked Phase 2 never called back, so no `aiTitle` exists. A
      // follow-up used to queue a deferred retry that renamed the session
      // long after the user had seen its name.
      await manager.sendInput(instance.id, 'Second message');

      expect(mockAutoTitleMaybeGenerate).toHaveBeenCalledTimes(1);
      expect(instance.displayName).toBe(nameAfterFirstMessage);
    });

    it('auto-titles a loop kickoff in a fresh session', async () => {
      const instance = await manager.createInstance({
        workingDirectory: TEST_WORKING_DIR,
        initialPrompt: undefined,
      });
      await instance.readyPromise;
      mockAutoTitleMaybeGenerate.mockClear();

      manager.appendSyntheticUserMessage(instance.id, 'Loop: fix the flaky specs', { autoTitle: true });

      expect(mockAutoTitleMaybeGenerate).toHaveBeenCalledTimes(1);
    });

    it('does not retitle an existing session when a loop starts in it', async () => {
      const instance = await manager.createInstance({
        workingDirectory: TEST_WORKING_DIR,
        initialPrompt: undefined,
      });
      await instance.readyPromise;
      await manager.sendInput(instance.id, 'First message');
      mockAutoTitleMaybeGenerate.mockClear();
      // A revived session has its transcript but no in-process title tracking.
      (manager as unknown as { hasReceivedFirstMessage: Set<string> }).hasReceivedFirstMessage.delete(instance.id);

      manager.appendSyntheticUserMessage(instance.id, 'Loop: fix the flaky specs', { autoTitle: true });

      expect(mockAutoTitleMaybeGenerate).not.toHaveBeenCalled();
    });

    it('emits provider:normalized-event for the user message', async () => {
      const instance = await manager.createInstance({
        workingDirectory: TEST_WORKING_DIR,
        displayName: 'Output Event Test',
      });

      const outputEvents: unknown[] = [];
      manager.on('provider:normalized-event', (payload) => outputEvents.push(payload));

      await manager.sendInput(instance.id, 'user message text');

      const userOutputs = (
        outputEvents as {
          instanceId: string;
          event: { kind: string; messageType?: string; content?: string };
        }[]
      ).filter(
        (event) =>
          event.instanceId === instance.id &&
          event.event.kind === 'output' &&
          event.event.messageType === 'user' &&
          event.event.content === 'user message text',
      );
      expect(userOutputs.length).toBeGreaterThanOrEqual(1);
    });

    it('steerInput interrupts the active turn then sends the follow-up through the main send path', async () => {
      const instance = await manager.createInstance({
        workingDirectory: TEST_WORKING_DIR,
        displayName: 'Main Steer Test',
      });
      await instance.readyPromise;
      manager.updateInstanceStatus(instance.id, 'ready');
      manager.updateInstanceStatus(instance.id, 'busy');
      mockAdapterSendInput.mockClear();
      mockAdapterInterrupt.mockClear();

      await manager.steerInput(instance.id, 'stop and inspect the failing spec');

      expect(mockAdapterInterrupt).toHaveBeenCalledTimes(1);
      expect(mockAdapterSendInput).toHaveBeenCalledWith(
        expect.stringContaining('stop and inspect the failing spec'),
        undefined,
      );
      const userMessages = instance.outputBuffer.filter(
        (message) =>
          message.type === 'user' &&
          message.content === 'stop and inspect the failing spec',
      );
      expect(userMessages).toHaveLength(1);
    });

    it('steerInput queues through the send path without interrupting a provider compaction', async () => {
      const instance = await manager.createInstance({
        workingDirectory: TEST_WORKING_DIR,
        displayName: 'Compaction Steer Test',
      });
      await instance.readyPromise;
      manager.updateInstanceStatus(instance.id, 'ready');
      manager.updateInstanceStatus(instance.id, 'busy');
      mockProviderCompacting = true;
      mockAdapterSendInput.mockClear();
      mockAdapterInterrupt.mockClear();

      await manager.steerInput(instance.id, 'send after compaction');

      expect(mockAdapterInterrupt).not.toHaveBeenCalled();
      expect(mockAdapterSendInput).toHaveBeenCalledWith(
        expect.stringContaining('send after compaction'),
        undefined,
      );
    });

    // LT-657: AIO-authored input (continuations, check-ins, child announcements,
    // policy nudges) used to be stored and published as `type: 'user'`, recorded
    // in prompt history, and sent unmarked, so the transcript, replay and model
    // all attributed Harness text to the human.
    describe('internal (Harness-authored) input provenance', () => {
      const CHECK_IN = 'Automatic check-in: background work you started is still running. Check its output now.';

      it('stores internal input as a Harness system message, never as the user, and marks it for the provider', async () => {
        const instance = await manager.createInstance({ workingDirectory: TEST_WORKING_DIR });
        await instance.readyPromise;
        const events: { event: { kind: string; messageType?: string; content?: string } }[] = [];
        manager.on('provider:normalized-event', (payload) => events.push(payload));
        mockAdapterSendInput.mockClear();

        await manager.sendInput(instance.id, CHECK_IN, undefined, {
          autoContinuation: true,
          internalSource: 'async-work-continuation',
        });

        expect(instance.outputBuffer.filter((message) => message.type === 'user')).toEqual([]);
        const stored = instance.outputBuffer.filter((message) => message.content === CHECK_IN);
        expect(stored).toHaveLength(1);
        expect(stored[0]).toMatchObject({
          type: 'system',
          metadata: { internalInput: { actor: 'harness', source: 'async-work-continuation' } },
        });
        expect(events.some((e) => e.event.messageType === 'user' && e.event.content === CHECK_IN)).toBe(false);
        expect(mockPromptHistoryRecord).not.toHaveBeenCalled();

        const sent = mockAdapterSendInput.mock.calls.at(-1)?.[0] as string;
        // Adapters with a non-user channel (Codex developer items) get the source explicitly.
        expect(mockAdapterSendInput.mock.calls.at(-1)?.[2]).toEqual({ internalSource: 'async-work-continuation' });
        expect(sent).toContain('<harness_internal_message source="async-work-continuation">');
        expect(sent).toContain('not written by the user');
        expect(sent).toContain('never describe it as something the user said');
        expect(sent).toContain(CHECK_IN);
      });

      it('keeps genuine user messages as user-role, unwrapped, and in order around internal input', async () => {
        const instance = await manager.createInstance({ workingDirectory: TEST_WORKING_DIR });
        await instance.readyPromise;
        mockAdapterSendInput.mockClear();

        await manager.sendInput(instance.id, 'first real request');
        await manager.sendInput(instance.id, CHECK_IN, undefined, {
          autoContinuation: true,
          internalSource: 'async-work-continuation',
        });
        await manager.sendInput(instance.id, 'second real request');

        const conversational = instance.outputBuffer
          .filter((message) => message.type === 'user' || message.metadata?.['internalInput'])
          .map((message) => [message.type, message.content]);
        expect(conversational).toEqual([
          ['user', 'first real request'],
          ['system', CHECK_IN],
          ['user', 'second real request'],
        ]);
        const userSends = mockAdapterSendInput.mock.calls
          .map(([text]) => text as string)
          .filter((text) => text.includes('real request'));
        expect(userSends).toHaveLength(2);
        for (const text of userSends) expect(text).not.toContain('harness_internal_message');
        const userCallOptions = mockAdapterSendInput.mock.calls
          .filter(([text]) => (text as string).includes('real request'))
          .map((call) => call[2]);
        expect(userCallOptions).toEqual([undefined, undefined]);
        expect(mockPromptHistoryRecord.mock.calls.map(([entry]) => entry.text)).toEqual([
          'first real request',
          'second real request',
        ]);
      });

      it('never reintroduces internal input as a user message on retry or duplicate delivery', async () => {
        const instance = await manager.createInstance({ workingDirectory: TEST_WORKING_DIR });
        await instance.readyPromise;
        mockAdapterSendInput.mockClear();
        const options = { autoContinuation: true, internalSource: 'child-announcement' as const };

        await manager.sendInput(instance.id, 'Child agent finished: summary attached.', undefined, options);
        await manager.sendInput(instance.id, 'Child agent finished: summary attached.', undefined, { ...options, isRetry: true });
        await manager.sendInput(instance.id, 'Child agent finished: summary attached.', undefined, options);

        expect(instance.outputBuffer.filter((message) => message.type === 'user')).toEqual([]);
        expect(instance.outputBuffer.filter((message) => message.metadata?.['internalInput'])).toHaveLength(2);
        for (const [text] of mockAdapterSendInput.mock.calls) {
          expect(text).toContain('<harness_internal_message source="child-announcement">');
        }
      });

      it('keeps Harness provenance when a provider-limit resume re-sends the dispatched turn', async () => {
        const instance = await manager.createInstance({ workingDirectory: TEST_WORKING_DIR });
        await instance.readyPromise;
        mockAdapterSendInput.mockClear();
        await manager.sendInput(instance.id, CHECK_IN, undefined, {
          autoContinuation: true,
          internalSource: 'async-work-continuation',
        });
        const dispatched = mockAdapterSendInput.mock.calls.at(-1)?.[0] as string;
        const providerTurn = dispatched.slice(dispatched.indexOf('<harness_internal_message'));

        // The remembered resume prompt is the provider text; re-send it the way
        // the real resume wiring does.
        getInstanceProviderLimitHandler().resumeNow(instance.id, { resumePromptFallback: providerTurn });
        await vi.waitFor(() => expect(mockAdapterSendInput).toHaveBeenCalledTimes(2));

        expect(instance.outputBuffer.filter((message) => message.type === 'user')).toEqual([]);
        const harnessTurns = instance.outputBuffer.filter((message) => message.metadata?.['internalInput']);
        expect(harnessTurns.map((message) => [message.type, message.content])).toEqual([
          ['system', CHECK_IN],
          ['system', CHECK_IN],
        ]);
        const resent = mockAdapterSendInput.mock.calls.at(-1)?.[0] as string;
        expect(resent.match(/<harness_internal_message /g)).toHaveLength(1);
        expect(mockPromptHistoryRecord).not.toHaveBeenCalled();
      });

      it('re-sends a held user turn after an account switch without showing it twice', async () => {
        const instance = await manager.createInstance({ workingDirectory: TEST_WORKING_DIR });
        await instance.readyPromise;
        await manager.sendInput(instance.id, 'copy Jim on the daily email');
        mockAdapterSendInput.mockClear();
        mockPromptHistoryRecord.mockClear();

        // The account-switch wiring re-sends the held turn on the new account.
        const coordinator = getAccountFailoverCoordinator() as unknown as { deps: AccountFailoverDeps };
        await coordinator.deps.resendInput(instance.id, 'copy Jim on the daily email');

        expect(mockAdapterSendInput).toHaveBeenCalledOnce();
        expect(mockAdapterSendInput.mock.calls[0]?.[0]).toContain('copy Jim on the daily email');
        expect(instance.outputBuffer.filter((message) => message.type === 'user').map((message) => message.content))
          .toEqual(['copy Jim on the daily email']);
        expect(mockPromptHistoryRecord).not.toHaveBeenCalled();
      });

      it('never serialises internal input as the user when a resumed session replays the transcript', async () => {
        const instance = await manager.createInstance({ workingDirectory: TEST_WORKING_DIR });
        await instance.readyPromise;
        await manager.sendInput(instance.id, 'please fix the reply-review defects');
        instance.outputBuffer.push({ id: 'a1', timestamp: Date.now(), type: 'assistant', content: 'Working on it.' });
        await manager.sendInput(instance.id, 'Stop broad exploration and persist durable notes.', undefined, {
          autoContinuation: true,
          internalSource: 'context-policy',
        });

        const replay = buildReplayContinuityMessage(instance.outputBuffer, { reason: 'interrupt-resume' }) ?? '';
        expect(replay).toContain('Current objective:\nplease fix the reply-review defects');
        expect(replay).toContain('Human: please fix the reply-review defects');
        expect(replay).not.toContain('Human: Stop broad exploration');
        const fallback = buildFallbackHistoryMessage(instance.outputBuffer, 'resume-failed', 200_000) ?? '';
        expect(fallback).toContain('please fix the reply-review defects');
        expect(fallback).not.toContain('Stop broad exploration');
      });

      it('does not resolve internal text as a user slash command', async () => {
        const instance = await manager.createInstance({ workingDirectory: TEST_WORKING_DIR });
        await instance.readyPromise;
        mockCommandExecuteCommandString.mockClear();

        await manager.sendInput(instance.id, '/compact now', undefined, {
          automatedInput: true,
          internalSource: 'reaction',
        });

        expect(mockCommandExecuteCommandString).not.toHaveBeenCalled();
      });
    });

    it('injects indexed codebase context into normal root user turns', async () => {
      const indexedContext = {
        context: '- src/auth/middleware.ts:10\n```typescript\nrequireAuth();\n```',
        tokens: 16,
        storeId: 'ctx-codebase',
        workspacePath: TEST_WORKING_DIR,
        results: [
          {
            sectionId: 'sec-1',
            filePath: `${TEST_WORKING_DIR}/src/auth/middleware.ts`,
            relativePath: 'src/auth/middleware.ts',
            content: 'requireAuth();',
            startLine: 10,
            endLine: 10,
            score: 0.4,
            matchType: 'hybrid' as const,
          },
        ],
        durationMs: 7,
      };
      mockIndexedBuildContext.mockResolvedValueOnce(indexedContext);
      mockIndexedFormatContextBlock.mockReturnValueOnce(
        '[Indexed Codebase Context]\nsrc/auth/middleware.ts:10\nrequireAuth();\n[End Indexed Codebase Context]',
      );
      const instance = await manager.createInstance({
        workingDirectory: TEST_WORKING_DIR,
        displayName: 'Indexed Context Test',
      });

      await manager.sendInput(instance.id, 'where is auth middleware handled?');

      expect(mockIndexedBuildContext).toHaveBeenCalledWith(expect.objectContaining({
        workspacePath: TEST_WORKING_DIR,
        query: 'where is auth middleware handled?',
      }));
      const sentMessage = mockAdapterSendInput.mock.calls.at(-1)?.[0] as string;
      expect(sentMessage).toContain('[Indexed Codebase Context]');
      expect(sentMessage).toContain('src/auth/middleware.ts:10');

      const userMessage = instance.outputBuffer.find(
        (message) => message.type === 'user' && message.content === 'where is auth middleware handled?',
      );
      expect(userMessage?.metadata?.['indexedCodebaseContext']).toEqual(expect.objectContaining({
        injected: true,
        tokens: 16,
        resultCount: 1,
        storeId: 'ctx-codebase',
        durationMs: 7,
      }));
    });
  });
});
