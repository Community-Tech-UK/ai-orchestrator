/**
 * Spawn-as-transaction rollback integration tests (pi-borrowed-capabilities Task 8).
 *
 * Exercises the REAL InstanceLifecycleManager.createInstance() against a mocked
 * environment and injects failures at each resource-acquisition point:
 *
 *   1. RLM init failure          → published session KEPT in `error` with a
 *      notice (instance store, output storage, state machine, parent-child
 *      link, supervisor tree, orchestration registry all retained so the
 *      session does not vanish; termination cleans them up later)
 *   2. adapter.spawn() failure   → same record retention, while runtime
 *      resources roll back: RLM session and adapter registration (listeners
 *      removed, adapter deleted, process terminated). Unpublished recovery
 *      creations still roll back completely.
 *   3. initial-prompt send fail  → session PRESERVED after a successful spawn
 *      (the CLI is already live; a failed first turn must not delete the
 *       session — it settles to idle with a notice so the user can resend)
 *   4. success                   → commit; nothing is torn down
 */
import { assert, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Instance, InstanceCreateConfig } from '../../../shared/types/instance.types';
import type { ExecutionLocation } from '../../../shared/types/worker-node.types';
import type { SessionState } from '../../session/session-continuity.types';
import type { LifecycleDependencies } from '../instance-lifecycle.types';
import type { InstanceStateMachine } from '../instance-state-machine';
import {
  getOrCreateTurnSupervisor,
  getTurnSupervisor,
} from '../../session/session-turn-supervisor';
import { ProviderConcurrencyTimeoutError } from '../../cli/provider-concurrency-limiter';

const mocks = vi.hoisted(() => ({
  resolveAgent: vi.fn(),
  loadProjectRules: vi.fn(),
  supervisorRegister: vi.fn(() => ({ supervisorNodeId: 'sup-1', workerNodeId: 'worker-1' })),
  supervisorUnregister: vi.fn(),
  outputStorageDelete: vi.fn().mockResolvedValue(undefined),
  createAdapter: vi.fn(),
  resolveCliType: vi.fn().mockResolvedValue('claude'),
  promptHistoryRecord: vi.fn(),
  promptHistoryClear: vi.fn(),
  maybeGenerateTitle: vi.fn().mockResolvedValue(undefined),
  clearAutoTitleInstance: vi.fn(),
  localModelInventory: [] as unknown[],
  localModelRefresh: vi.fn(),
  getProviderCapabilities: vi.fn(),
  loggerInfo: vi.fn(),
  loggerWarn: vi.fn(),
  loggerError: vi.fn(),
  archiveInstance: vi.fn(),
  continuityStartTracking: vi.fn().mockResolvedValue(undefined),
  continuityStopTracking: vi.fn().mockResolvedValue(undefined),
  continuityResumeSession: vi.fn<() => Promise<SessionState | null>>().mockResolvedValue(null),
  continuityMarkNativeResumeFailed: vi.fn().mockResolvedValue(undefined),
  continuityUpdateState: vi.fn().mockResolvedValue(undefined),
  evaluateResumeHealth: vi.fn().mockResolvedValue('healthy'),
  resolveExecutionLocation: vi.fn<(config: InstanceCreateConfig) => ExecutionLocation>(
    () => ({ type: 'local' }),
  ),
  getKnownModelsForCli: vi.fn().mockResolvedValue([]),
  settings: {
    defaultYoloMode: false,
    defaultCli: 'claude',
    outputStyle: 'default',
    injectRepoMap: false,
    defaultModel: undefined as string | undefined,
    defaultModelByProvider: {} as Record<string, string>,
  },
}));

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/aio-test', isPackaged: false },
}));

vi.mock('electron-store', () => ({
  default: vi.fn().mockImplementation(() => ({ get: vi.fn(), set: vi.fn(), store: {} })),
}));

vi.mock('../../logging/logger', () => ({
  getLogger: () => ({
    debug: vi.fn(),
    error: mocks.loggerError,
    info: mocks.loggerInfo,
    warn: mocks.loggerWarn,
  }),
}));

vi.mock('../../core/config/settings-manager', () => ({
  getSettingsManager: () => ({
    getAll: () => ({ ...mocks.settings }),
    get: vi.fn(),
    on: vi.fn(),
  }),
}));

vi.mock('../../memory', () => ({
  getOutputStorageManager: () => ({
    deleteInstance: mocks.outputStorageDelete,
    loadMessages: vi.fn().mockResolvedValue([]),
    getTotalStats: vi.fn(() => ({})),
  }),
  getMemoryMonitor: () => ({ on: vi.fn(), start: vi.fn(), stop: vi.fn() }),
  getUnifiedMemory: () => ({}),
}));

vi.mock('../../memory/output-storage', () => ({
  getOutputStorageManager: () => ({
    deleteInstance: mocks.outputStorageDelete,
    loadMessages: vi.fn().mockResolvedValue([]),
    getTotalStats: vi.fn(() => ({})),
  }),
}));

vi.mock('../../process', () => ({
  getSupervisorTree: () => ({
    registerInstance: mocks.supervisorRegister,
    unregisterInstance: mocks.supervisorUnregister,
    reparentInstance: vi.fn(),
  }),
}));

vi.mock('../../process/hibernation-manager', () => ({
  getHibernationManager: () => ({ markHibernated: vi.fn(), markAwoken: vi.fn() }),
}));

vi.mock('../../history', () => ({
  getHistoryManager: () => ({ archiveInstance: mocks.archiveInstance }),
}));

vi.mock('../../agents/agent-registry', () => ({
  getAgentRegistry: () => ({ resolveAgent: mocks.resolveAgent }),
}));

vi.mock('../../security/permission-manager', () => ({
  getPermissionManager: () => ({ loadProjectRules: mocks.loadProjectRules }),
}));

vi.mock('../../core/config/instruction-resolver', () => ({
  resolveInstructionStack: vi.fn().mockResolvedValue({ sources: [], mergedContent: null }),
}));

vi.mock('../context-worker-client', () => ({
  getContextWorkerClient: () => ({
    buildProjectMemoryBrief: vi.fn().mockResolvedValue({
      text: '',
      stats: { projectKey: 'test', candidatesScanned: 0, candidatesIncluded: 0, truncated: false },
      sources: [],
    }),
  }),
}));

vi.mock('../../memory/project-memory-brief', () => ({
  getProjectMemoryBriefService: () => ({ buildBrief: vi.fn() }),
}));

vi.mock('../../memory/project-story-convention', () => ({
  extractAuthoredLessons: vi.fn(() => null),
}));

vi.mock('../../memory/project-knowledge-coordinator', () => ({
  getProjectKnowledgeCoordinator: () => ({
    ensureProjectKnown: vi.fn().mockResolvedValue(undefined),
  }),
}));

vi.mock('../../memory/conversation-miner', () => ({
  getConversationMiner: () => ({ importFromString: vi.fn() }),
}));

vi.mock('../../mcp/mcp-manager', () => ({
  getMcpManager: () => ({
    exportRuntimeToolContextSnapshot: vi.fn(() => ({ servers: [], tools: [] })),
    hydrateRuntimeToolContextSelection: vi.fn(),
    formatRuntimeToolContext: vi.fn(),
  }),
}));

vi.mock('../../indexing/indexed-codebase-context', () => ({
  getIndexedCodebaseContextService: () => ({
    buildContext: vi.fn().mockResolvedValue(null),
    formatContextBlock: vi.fn(() => null),
  }),
}));

vi.mock('../../cli/adapters/adapter-factory', () => ({
  resolveCliType: mocks.resolveCliType,
  getCliDisplayName: vi.fn(() => 'Claude'),
}));

// Pass-through spies: the real account routing runs, and its requests are visible.
const accountRouteCalls = vi.hoisted(() => [] as { origin: unknown; options: Record<string, unknown> }[]);
vi.mock('../lifecycle/account-route-preflight', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lifecycle/account-route-preflight')>();
  return {
    ...actual,
    attachAccountRoute: (...args: Parameters<typeof actual.attachAccountRoute>) => {
      accountRouteCalls.push({ origin: args[2], options: { ...args[3] } });
      return actual.attachAccountRoute(...args);
    },
  };
});

vi.mock('../lifecycle/create-validation-helpers', () => ({
  getKnownModelsForCli: mocks.getKnownModelsForCli,
  isRestoreOrReplayContinuity: vi.fn(() => false),
  requiresFreshConfiguredModelSpawn: vi.fn(() => false),
}));

vi.mock('../lifecycle/execution-location-resolver', () => ({
  resolveExecutionLocation: mocks.resolveExecutionLocation,
}));

vi.mock('../../providers/provider-runtime-service', () => ({
  getProviderRuntimeService: () => ({
    createAdapter: mocks.createAdapter,
    getCapabilities: mocks.getProviderCapabilities,
    getRuntimeSnapshot: () => undefined,
  }),
}));

vi.mock('../../providers/activity-state-detector', () => ({
  ActivityStateDetector: class {
    setPid(): void { /* stub */ }
  },
}));

vi.mock('../../prompt-history/prompt-history-service', () => ({
  getPromptHistoryService: () => ({
    record: mocks.promptHistoryRecord,
    getForInstance: () => ({ entries: [] }),
    clearForInstance: mocks.promptHistoryClear,
  }),
}));

vi.mock('../auto-title-service', () => ({
  getAutoTitleService: () => ({
    maybeGenerateTitle: mocks.maybeGenerateTitle,
    clearInstance: mocks.clearAutoTitleInstance,
  }),
}));

vi.mock('../../observability/lifecycle-trace', () => ({
  recordLifecycleTrace: vi.fn(),
}));

vi.mock('../../local-models/local-model-inventory-service', () => ({
  getLocalModelInventoryService: () => ({
    list: () => mocks.localModelInventory,
    refresh: mocks.localModelRefresh,
  }),
}));

vi.mock('../warm-codemem', () => ({
  warmCodememWithTimeout: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../codemem', () => ({
  getCodemem: () => ({}),
}));

vi.mock('../../session/session-mutex', () => ({
  getSessionMutex: () => ({
    acquire: vi.fn().mockResolvedValue(() => undefined),
    forceRelease: vi.fn(),
  }),
}));

vi.mock('../../session/session-continuity', () => {
  const inertContinuityManager = () => ({
    startTracking: mocks.continuityStartTracking,
    stopTracking: mocks.continuityStopTracking,
    updateState: mocks.continuityUpdateState,
    resumeSession: mocks.continuityResumeSession,
    markNativeResumeFailed: mocks.continuityMarkNativeResumeFailed,
    writeThroughIdentityLocked: vi.fn(),
    takeStoppedHelpers: vi.fn(async () => null),
  });
  return {
    getSessionContinuityManager: inertContinuityManager,
    getSessionContinuityManagerIfInitialized: inertContinuityManager,
  };
});

vi.mock('../../session/checkpoint-manager', () => ({
  getCheckpointManager: () => ({}),
}));

vi.mock('../../cli/hooks/defer-decision-store', () => ({
  getDeferDecisionStore: () => ({
    writeDecision: vi.fn(),
    getDecisionDir: () => '/tmp/aio-test/decisions',
  }),
}));

vi.mock('../../context/compaction-coordinator', () => ({
  getCompactionCoordinator: () => ({ resetBudgetTracker: vi.fn() }),
}));

vi.mock('../lifecycle/spawn-config-builder', () => ({
  SpawnConfigBuilder: class {
    getMcpConfig(): string[] { return []; }
    getChromeDevtoolsMcpOptions(): null { return null; }
    getBrowserGatewayMcpOptions(): null { return null; }
    getHarnessCliEnv(): undefined { return undefined; }
    getPermissionHookPath(): undefined { return undefined; }
    getRtkSpawnConfig(): undefined { return undefined; }
  },
}));

vi.mock('../lifecycle/runtime-readiness', () => ({
  RuntimeReadinessCoordinator: class {
    getAdapterRuntimeCapabilities(): { supportsResume: boolean; supportsForkSession: boolean } {
      return { supportsResume: false, supportsForkSession: false };
    }
    waitForResumeHealth(): Promise<boolean> { return Promise.resolve(true); }
    evaluateResumeHealth(): Promise<'healthy' | 'unrecoverable'> {
      return mocks.evaluateResumeHealth();
    }
    waitForAdapterWritable(): Promise<boolean> { return Promise.resolve(true); }
    waitForInputReadinessBoundary(): Promise<void> { return Promise.resolve(); }
  },
}));

vi.mock('../lifecycle/idle-monitor', () => ({
  IdleMonitor: class {
    start(): void { /* stub */ }
    stop(): void { /* stub */ }
    terminateIdleHalf(): Promise<void> { return Promise.resolve(); }
  },
}));

vi.mock('../lifecycle/memory-pressure-monitor', () => ({
  LifecycleMemoryPressureMonitor: class {
    start(): void { /* stub */ }
    stop(): void { /* stub */ }
    getStats(): Record<string, unknown> { return {}; }
  },
}));

import { InstanceLifecycleManager } from '../instance-lifecycle';
import { getDefaultAgent } from '../../../shared/types/agent.types';
import { createInstanceWithMessage } from '../../ipc/handlers/instance-create-with-message';
import { InstanceCreatePayloadSchema, InstanceCreateWithMessagePayloadSchema } from '@contracts/schemas/instance';
import { EventEmitter } from 'events';
import { RemoteCliAdapter } from '../../cli/adapters/remote-cli-adapter';
import * as workerRegistry from '../../remote-node/worker-node-registry';
import * as rlmDatabase from '../../persistence/rlm-database';
import { getSessionQueueService, SessionQueueService } from '../../session/session-queue-service';
import { SessionAdmissionStore } from '../../session/session-admission-store';
import { GlobalPauseService } from '../../global-pause/global-pause-service';
import { GlobalPauseStore } from '../../global-pause/global-pause-store';
import { createGlobalPauseRuntime } from '../../global-pause/global-pause-runtime';
import type { InstanceManager } from '../instance-manager';
import { runAutomaticStartup, type AutomaticStartup } from '../../work-admission/automatic-startup';
import { getWorkAdmission, WorkAdmission } from '../../work-admission/work-admission';
import { pauseConsults } from '../../work-admission/consult-admission';

import { defaultDriverFactory } from '../../db/better-sqlite3-driver';
import { createMigrationsTable, createTables, runMigrations } from '../../persistence/rlm/rlm-schema';
import { AutomationStore } from '../../automations/automation-store';
import { AutomationRunner } from '../../automations/automation-runner';
vi.mock('../../plugins/hook-emitter', () => ({ emitPluginHook: vi.fn() }));

interface FakeAdapter {
  spawn: ReturnType<typeof vi.fn>;
  sendInput: ReturnType<typeof vi.fn>;
  terminate: ReturnType<typeof vi.fn>;
  removeAllListeners: ReturnType<typeof vi.fn>;
  getName: () => string;
  getRuntimeCapabilities: () => {
    supportsResume: boolean;
    supportsForkSession: boolean;
    supportsNativeCompaction: boolean;
    supportsPermissionPrompts: boolean;
    supportsDeferPermission: boolean;
    selfManagedAutoCompaction: boolean;
  };
  on: ReturnType<typeof vi.fn>;
}

function makeFakeAdapter(): FakeAdapter {
  return {
    spawn: vi.fn().mockResolvedValue(4242),
    sendInput: vi.fn().mockResolvedValue(undefined),
    terminate: vi.fn().mockResolvedValue(undefined),
    removeAllListeners: vi.fn(),
    getName: () => 'claude',
    getRuntimeCapabilities: () => ({
      supportsResume: true,
      supportsForkSession: false,
      supportsNativeCompaction: false,
      supportsPermissionPrompts: false,
      supportsDeferPermission: false,
      selfManagedAutoCompaction: false,
    }),
    on: vi.fn(),
  };
}

interface Harness {
  manager: InstanceLifecycleManager;
  deps: LifecycleDependencies;
  instances: Map<string, Instance>;
  pendingInstances: Map<string, Instance>;
  adapters: Map<string, unknown>;
  stateMachines: Map<string, InstanceStateMachine>;
  removedEvents: string[];
  initializeRlm: ReturnType<typeof vi.fn>;
  endRlmSession: ReturnType<typeof vi.fn>;
  unregisterOrchestration: ReturnType<typeof vi.fn>;
  setupAdapterEvents: ReturnType<typeof vi.fn>;
  deleteDiffTracker: ReturnType<typeof vi.fn>;
}

function makeHarness(): Harness {
  const instances = new Map<string, Instance>();
  const pendingInstances = new Map<string, Instance>();
  const adapters = new Map<string, unknown>();
  const stateMachines = new Map<string, InstanceStateMachine>();

  const initializeRlm = vi.fn().mockResolvedValue(undefined);
  const endRlmSession = vi.fn();
  const unregisterOrchestration = vi.fn();
  const setupAdapterEvents = vi.fn();
  const deleteDiffTracker = vi.fn();

  const deps = {
    getInstance: (id: string) => instances.get(id) ?? pendingInstances.get(id),
    setInstance: (instance: Instance) => { instances.set(instance.id, instance); },
    setPendingInstance: (instance: Instance) => { pendingInstances.set(instance.id, instance); },
    publishPendingInstance: (id: string) => {
      const instance = pendingInstances.get(id);
      if (!instance) throw new Error('fixture pending instance missing');
      pendingInstances.delete(id);
      instances.set(id, instance);
      return instance;
    },
    deleteInstance: (id: string) => instances.delete(id) || pendingInstances.delete(id),
    deleteRuntimeInstance: (id: string) => instances.delete(id) || pendingInstances.delete(id),
    isInstancePublished: (id: string) => instances.has(id),
    getAdapter: (id: string) => adapters.get(id),
    setAdapter: (id: string, adapter: unknown) => { adapters.set(id, adapter); },
    deleteAdapter: (id: string) => adapters.delete(id),
    getInstanceCount: () => instances.size,
    forEachInstance: (cb: (instance: Instance, id: string) => void) => {
      instances.forEach(cb);
    },
    queueUpdate: vi.fn(),
    serializeForIpc: (instance: Instance) => ({ id: instance.id }),
    setupAdapterEvents,
    initializeRlm,
    endRlmSession,
    ingestInitialOutputToRlm: vi.fn().mockResolvedValue(undefined),
    buildObservationContext: vi.fn().mockResolvedValue(''),
    buildWakeContextText: vi.fn().mockResolvedValue(null),
    buildMcpRuntimeToolContextSelection: vi.fn().mockResolvedValue(null),
    registerOrchestration: vi.fn(),
    unregisterOrchestration,
    markInterrupted: vi.fn(),
    clearInterrupted: vi.fn(),
    addToOutputBuffer: (instance: Instance, message: { id: string }) => {
      instance.outputBuffer.push(message as Instance['outputBuffer'][number]);
    },
    clearFirstMessageTracking: vi.fn(),
    markFirstMessageReceived: vi.fn(),
    deleteDiffTracker,
    getStateMachine: (id: string) => stateMachines.get(id),
    setStateMachine: (id: string, machine: InstanceStateMachine) => {
      stateMachines.set(id, machine);
    },
    deleteStateMachine: (id: string) => { stateMachines.delete(id); },
  } as unknown as LifecycleDependencies;

  const manager = new InstanceLifecycleManager(deps);
  const removedEvents: string[] = [];
  manager.on('removed', (id: string) => removedEvents.push(id));

  return {
    manager,
    deps,
    instances,
    pendingInstances,
    adapters,
    stateMachines,
    removedEvents,
    initializeRlm,
    endRlmSession,
    unregisterOrchestration,
    setupAdapterEvents,
    deleteDiffTracker,
  };
}

async function createAndAwaitFailure(
  harness: Harness,
  config: Parameters<InstanceLifecycleManager['createInstance']>[0],
): Promise<Instance> {
  const instance = await harness.manager.createInstance(config);
  const ready = instance.readyPromise;
  expect(ready).toBeDefined();
  await expect(ready).rejects.toThrow();
  return instance;
}

describe('createInstance spawn transaction rollback', () => {
  afterEach(() => { vi.unstubAllEnvs(); });
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.createAdapter.mockReset();
    mocks.resolveCliType.mockResolvedValue('claude');
    mocks.resolveAgent.mockResolvedValue(getDefaultAgent());
    mocks.supervisorRegister.mockReturnValue({ supervisorNodeId: 'sup-1', workerNodeId: 'worker-1' });
    mocks.maybeGenerateTitle.mockResolvedValue(undefined);
    mocks.localModelInventory.length = 0;
    mocks.localModelRefresh.mockResolvedValue(mocks.localModelInventory);
    mocks.getProviderCapabilities.mockReturnValue({
      supportsResume: false,
      supportsForkSession: false,
      supportsNativeCompaction: false,
      supportsPermissionPrompts: false,
      supportsDeferPermission: false,
      selfManagedAutoCompaction: false,
    });
    mocks.continuityStartTracking.mockResolvedValue(undefined);
    mocks.continuityStopTracking.mockResolvedValue(undefined);
    mocks.continuityResumeSession.mockResolvedValue(null);
    mocks.continuityMarkNativeResumeFailed.mockResolvedValue(undefined);
    mocks.continuityUpdateState.mockResolvedValue(undefined);
    mocks.evaluateResumeHealth.mockResolvedValue('healthy');
    mocks.resolveExecutionLocation.mockImplementation((config: InstanceCreateConfig) =>
      config.modelRuntimeTarget?.kind === 'local-model' && config.modelRuntimeTarget.nodeId
      ? { type: 'remote', nodeId: config.modelRuntimeTarget.nodeId }
      : { type: 'local' });
    mocks.getKnownModelsForCli.mockResolvedValue([]);
    mocks.settings.defaultModel = undefined;
    mocks.settings.defaultModelByProvider = {};
  });

  it('starts a Plan Queue session with the push guard in its environment, and no other session', async () => {
    // A Plan Queue worker running this suite inherits the guard's own git settings; count from a clean environment.
    for (const key of Object.keys(process.env)) if (key.startsWith('GIT_CONFIG_') || key === 'AIO_QUEUE_SESSION') vi.stubEnv(key, undefined);
    const harness = makeHarness();
    mocks.createAdapter.mockReturnValue(makeFakeAdapter());
    await (await harness.manager.createInstance({ workingDirectory: '/tmp', provider: 'claude', metadata: { planQueueRole: 'worker', planQueueRunId: 'run-1' } })).readyPromise;
    const queueCall = mocks.createAdapter.mock.calls.at(-1);
    assert.isDefined(queueCall);
    const queueOptions = (queueCall[0] as { options: { env?: Record<string, string> } }).options;
    expect(queueOptions.env).toMatchObject({ AIO_QUEUE_SESSION: '1' });
    expect(queueOptions.env?.['GIT_CONFIG_KEY_0']).toMatch(/pushInsteadOf/);
    expect((queueOptions as { disallowedTools?: string[] }).disallowedTools).toContain('Bash(git push:*)');

    await (await harness.manager.createInstance({ workingDirectory: '/tmp', provider: 'claude' })).readyPromise;
    const plainCall = mocks.createAdapter.mock.calls.at(-1);
    assert.isDefined(plainCall);
    const plainOptions = (plainCall[0] as { options: { env?: Record<string, string> } }).options;
    expect(plainOptions.env?.['AIO_QUEUE_SESSION']).toBeUndefined();
    expect((plainOptions as { disallowedTools?: string[] }).disallowedTools ?? []).not.toContain('Bash(git push:*)');
  });

  it('sends a Plan Queue session on a worker node the guard flag and deny rules, not a local environment', async () => {
    for (const key of Object.keys(process.env)) if (key.startsWith('GIT_CONFIG_') || key === 'AIO_QUEUE_SESSION') vi.stubEnv(key, undefined);
    mocks.resolveExecutionLocation.mockReturnValue({ type: 'remote', nodeId: 'worker-node' });
    const harness = makeHarness();
    mocks.createAdapter.mockReturnValue(makeFakeAdapter());
    type Built = { options: { env?: Record<string, string>; queuePushGuard?: boolean; disallowedTools?: string[] }; executionLocation?: { type: string } };
    const lastBuilt = (): Built => mocks.createAdapter.mock.calls.at(-1)?.[0] as Built;

    await (await harness.manager.createInstance({ workingDirectory: '/tmp', provider: 'claude', metadata: { planQueueRole: 'worker', planQueueRunId: 'run-1' } })).readyPromise;
    expect(lastBuilt().executionLocation?.type).toBe('remote');
    expect(lastBuilt().options.queuePushGuard).toBe(true);
    expect(lastBuilt().options.disallowedTools).toContain('Bash(git push:*)');
    // The node builds the git settings from its own repository; nothing is built from this machine's folder.
    expect(lastBuilt().options.env?.['AIO_QUEUE_SESSION']).toBeUndefined();

    await (await harness.manager.createInstance({ workingDirectory: '/tmp', provider: 'claude' })).readyPromise;
    expect(lastBuilt().options.queuePushGuard).toBeUndefined();
    expect(lastBuilt().options.disallowedTools ?? []).not.toContain('Bash(git push:*)');
  });

  it.each([false, true])('waits for a public chat without inventing an unfinished task (History-only reopen: %s)', async restored => {
    const harness = makeHarness();
    const adapter = makeFakeAdapter(); mocks.createAdapter.mockReturnValue(adapter);
    let finish!: () => void;
    harness.initializeRlm.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
    const created = await harness.manager.createInstance({ workingDirectory: '/tmp', provider: 'claude', ...(restored ? { isRestoredSession: true,
      initialOutputBuffer: [{ id: 'old-user', timestamp: 1, type: 'user' as const, content: 'Earlier request' },
        { id: 'old-assistant', timestamp: 2, type: 'assistant' as const, content: 'Earlier completed reply' }] } : {}) });
    const manager = { getAllInstances: () => [created], getInstance: () => created, getAdapter: () => adapter };
    const runtime = createGlobalPauseRuntime(manager as unknown as InstanceManager);
    const snapshot = runtime.sessions()[0];
    const before = { busy: snapshot.busy, waitingForInitialization: snapshot.waitingForInitialization };
    let settled = false;
    const waiting = runtime.interruptSession(snapshot).then(() => { settled = true; });
    await new Promise<void>(resolve => setImmediate(resolve)); expect(settled).toBe(false);
    finish(); await waiting;
    expect(before).toEqual({ busy: false, waitingForInitialization: true });
    expect(adapter.sendInput).not.toHaveBeenCalled();
    harness.manager.destroy();
  });

  it.each([false, true])('waits for public first-send persistence before restart is safe (queue fails once: %s)', async queueFails => {
    GlobalPauseService._resetForTesting(); WorkAdmission._resetForTesting(); SessionAdmissionStore._resetForTesting(); SessionQueueService._resetForTesting();
    const db = defaultDriverFactory(':memory:'); createTables(db); createMigrationsTable(db); runMigrations(db);
    const database = vi.spyOn(rlmDatabase, 'getRLMDatabase').mockReturnValue({ getRawDb: () => db } as never);
    const registry = vi.spyOn(workerRegistry, 'getWorkerNodeRegistry').mockReturnValue(new EventEmitter() as never);
    const harness = makeHarness();
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const checkpoint = vi.fn().mockImplementationOnce(() => gate).mockResolvedValue(undefined);
    const sendRpc = vi.fn(async (_node: string, _method: string, _params: unknown) => ({ instanceId: 'initial-remote' }));
    const adapter = new RemoteCliAdapter({ sendRpc, isNodeConnected: () => true } as never, 'worker', 'opencode', {
      sessionId: 'initial-remote', workingDirectory: '/tmp', beforeProviderPrompt: checkpoint,
    });
    const manualAdapter = makeFakeAdapter();
    mocks.createAdapter.mockReturnValueOnce(adapter).mockReturnValue(manualAdapter);
    const manager = { getAllInstances: () => [...harness.instances.values()], getInstance: (id: string) => harness.instances.get(id),
      getAdapter: (id: string) => harness.adapters.get(id), interruptInstance: vi.fn(), waitForInstanceSettled: vi.fn(), terminateInstance: vi.fn() };
    const runtime = createGlobalPauseRuntime(manager as unknown as InstanceManager);
    runtime.level = () => 3; runtime.engines = async () => []; runtime.pauseEngines = async () => undefined; runtime.runningWork = undefined;
    const pause = GlobalPauseService.getInstance({ store: new GlobalPauseStore(db), runtime });
    const attachments = [{ name: 'notes.txt', type: 'text/plain', size: 4, data: 'dGVzdA==' }];
    let pausing: Promise<unknown> | undefined;
    const queue = getSessionQueueService();
    const enqueue = vi.spyOn(queue, 'enqueueUserMessage');
    if (queueFails) enqueue.mockRejectedValueOnce(new Error('Queue persistence unavailable'));
    try {
      const created = await harness.manager.createInstance({ workingDirectory: '/tmp', provider: 'claude', initialPrompt: 'Original request', attachments });
      const ready = created.readyPromise;
      await vi.waitFor(() => expect(checkpoint).toHaveBeenCalledOnce());
      expect(created.status).toBe('idle'); expect(ready).toBeDefined();
      pausing = pause.pauseForRestart({ withNotes: false });
      await new Promise<void>(resolve => setImmediate(resolve));
      const before = { phase: pause.getState().phase, wasBusy: pause.getState().entries[0].wasBusy };
      const manual = await harness.manager.createInstance({ workingDirectory: '/tmp', provider: 'claude', initialPrompt: 'James opens another chat' });
      await manual.readyPromise; expect(manualAdapter.sendInput).toHaveBeenCalledOnce();
      const outcome = Promise.allSettled([ready!, pausing]);
      release(); const results = await outcome;
      if (queueFails) {
        expect(results.map(result => result.status)).toEqual(['rejected', 'rejected']);
        expect(pause.getState().phase).toBe('collecting');
        await pause.pauseForRestart({ withNotes: false });
      } else expect(results.map(result => result.status)).toEqual(['fulfilled', 'fulfilled']);
      expect(before).toEqual({ phase: 'collecting', wasBusy: true });
      expect(pause.getState().phase).toBe('ready');
      expect(pause.getState().entries[0].voidReason).toBe('initial-prompt-queued');
      expect(sendRpc.mock.calls.filter(call => call[1] === 'instance.sendInput')).toHaveLength(0);
      const messages = (await queue.listQueue(created.id))[created.id];
      expect(messages).toHaveLength(1);
      expect(messages[0]).toMatchObject({ message: 'Original request', attachments, sourceMetadata: { seededAlready: true } });
      const promoted = await queue.promoteQueuedMessage(messages[0].admissionId);
      expect(await queue.promoteQueuedMessage(messages[0].admissionId)).toBeNull();
      GlobalPauseService._resetForTesting(); WorkAdmission._resetForTesting();
      if (!queueFails) {
        await adapter.sendInput(promoted!.message, promoted!.attachments);
        expect(sendRpc.mock.calls.filter(call => call[1] === 'instance.sendInput')).toHaveLength(1);
      }
    } finally {
      release(); await pausing?.catch(() => undefined); enqueue.mockRestore();
      adapter.forceCleanup(); harness.manager.destroy(); GlobalPauseService._resetForTesting(); WorkAdmission._resetForTesting();
      SessionAdmissionStore._resetForTesting(); SessionQueueService._resetForTesting(); registry.mockRestore(); database.mockRestore(); db.close();
    }
  });

  it.each([false, true])('records actual first input dispatch after provider-limit hold: %s', async held => {
    const harness = makeHarness();
    const adapter = makeFakeAdapter();
    let startup!: AutomaticStartup;
    const observed: boolean[] = [];
    adapter.sendInput.mockImplementation(async () => { observed.push(startup.wasDispatched(instance.id)); });
    harness.deps.initialPromptProviderLimitGate = { holdBeforeSend: () => held, handleSendError: () => false };
    mocks.createAdapter.mockReturnValue(adapter);
    const instance = await runAutomaticStartup(async context => {
      startup = context;
      const created = await harness.manager.createInstance({ workingDirectory: '/tmp/project', provider: 'claude', initialPrompt: 'Original work' });
      context.register(created, () => harness.manager.terminateInstance(created.id, false));
      return created;
    });
    await instance.readyPromise;
    expect(startup.wasDispatched(instance.id)).toBe(!held);
    expect(observed).toEqual(held ? [] : [true]);
    harness.manager.destroy();
  });

  it('clears an undispatched automation attachment when real lifecycle cancellation resolves readiness', async () => {
    WorkAdmission._resetForTesting();
    const harness = makeHarness(), adapter = makeFakeAdapter();
    let entered!: () => void, release!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    adapter.spawn.mockImplementation(async () => { entered(); await gate; return 4242; });
    mocks.createAdapter.mockReturnValue(adapter);
    const db = defaultDriverFactory(':memory:');
    createTables(db); createMigrationsTable(db); runMigrations(db);
    const store = new AutomationStore(db, { prepare: async () => [], replacePrepared: () => undefined, listForAutomation: async () => [] } as never);
    const runner = new AutomationRunner(store, undefined, Date.now, undefined, undefined, undefined, undefined, () => false, async (_run, _snapshot, dispatch) => dispatch());
    runner.initialize(harness.manager as never);
    try {
      const automation = await store.create({ name: 'Work', schedule: { type: 'cron', expression: '0 * * * *', timezone: 'UTC' }, action: { prompt: 'Original request', workingDirectory: '/tmp' } }, 1000);
      await runner.fire(automation.id, { trigger: 'manual' }); await started;
      const instance = [...harness.instances.values()][0], run = store.listActiveRuns()[0];
      getWorkAdmission().setGlobalPhase('collecting');
      const pausing = pauseConsults();
      await vi.waitFor(() => expect(adapter.terminate).toHaveBeenCalled());
      await new Promise<void>(resolve => setImmediate(resolve)); release();
      await instance.readyPromise; await pausing;
      expect(adapter.sendInput).not.toHaveBeenCalled();
      expect(store.getRun(run.id)?.instanceId).toBeNull();
      expect(store.getRun(run.id)?.status).toBe('running');
      expect(harness.instances.has(instance.id)).toBe(false);
    } finally { release(); harness.manager.destroy(); WorkAdmission._resetForTesting(); db.close(); }
  });

  it.each(['local', 'remote'] as const)('keeps failed %s automatic initialization teardown tracked until retry succeeds', async location => {
    WorkAdmission._resetForTesting();
    const harness = makeHarness();
    const adapter = makeFakeAdapter();
    let entered!: () => void, release!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    const spawnGate = new Promise<void>(resolve => { release = resolve; });
    let providerRunning = false;
    adapter.spawn.mockImplementation(async () => { entered(); await spawnGate; providerRunning = true; return 4242; });
    adapter.terminate.mockRejectedValue(new Error('Provider is still running'));
    mocks.createAdapter.mockReturnValue(adapter);
    if (location === 'remote') mocks.resolveExecutionLocation.mockReturnValue({ type: 'remote', nodeId: 'windows' });
    const instance = await runAutomaticStartup(async startup => {
      const created = await harness.manager.createInstance({ workingDirectory: '/tmp/project', provider: 'claude', initialPrompt: 'Original work' });
      startup.register(created, () => harness.manager.terminateInstance(created.id, false));
      return created;
    });
    const ready = instance.readyPromise;
    await started; getWorkAdmission().setGlobalPhase('collecting');
    const rejected = expect(ready).rejects.toThrow('cancelled for restart');
    release(); await rejected;
    let stopped = false;
    const pausing = pauseConsults().then(() => { stopped = true; });
    await new Promise<void>(resolve => setImmediate(resolve));
    const beforeRetry = { stopped, providerRunning, registered: harness.adapters.has(instance.id) };
    adapter.terminate.mockImplementation(async () => { providerRunning = false; });
    await pauseConsults(); await pausing;
    expect(beforeRetry).toEqual({ stopped: false, providerRunning: true, registered: true });
    expect(providerRunning).toBe(false);
    expect(adapter.sendInput).not.toHaveBeenCalled();
    harness.manager.destroy(); WorkAdmission._resetForTesting();
  });

  it('rechecks the captured provider after a delayed spawn completes beyond an early successful stop', async () => {
    WorkAdmission._resetForTesting();
    const harness = makeHarness();
    const adapter = makeFakeAdapter();
    let entered!: () => void, release!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    const spawnGate = new Promise<void>(resolve => { release = resolve; });
    let providerRunning = false;
    adapter.spawn.mockImplementation(async () => { entered(); await spawnGate; providerRunning = true; return 4242; });
    adapter.terminate.mockResolvedValueOnce(undefined).mockRejectedValue(new Error('Late provider is still running'));
    mocks.createAdapter.mockReturnValue(adapter);
    const instance = await runAutomaticStartup(async startup => {
      const created = await harness.manager.createInstance({ workingDirectory: '/tmp/project', provider: 'claude', initialPrompt: 'Original work' });
      startup.register(created, () => harness.manager.terminateInstance(created.id, false));
      return created;
    });
    const ready = instance.readyPromise;
    await started; getWorkAdmission().setGlobalPhase('collecting');
    let stopped = false;
    const pausing = pauseConsults().then(() => { stopped = true; });
    await vi.waitFor(() => expect(adapter.terminate.mock.calls.length).toBeGreaterThanOrEqual(2));
    release(); await ready;
    await new Promise<void>(resolve => setImmediate(resolve));
    const beforeRetry = { stopped, providerRunning };
    adapter.terminate.mockImplementation(async () => { providerRunning = false; });
    await pauseConsults(); await pausing;
    expect(beforeRetry).toEqual({ stopped: false, providerRunning: true });
    expect(providerRunning).toBe(false);
    expect(adapter.sendInput).not.toHaveBeenCalled();
    harness.manager.destroy(); WorkAdmission._resetForTesting();
  });

  it('keeps Phase-1 registrations and settles to error when RLM init fails (before any adapter exists)', async () => {
    const harness = makeHarness();
    harness.initializeRlm.mockRejectedValue(new Error('rlm boom'));

    const instance = await createAndAwaitFailure(harness, {
      workingDirectory: '/tmp/project',
      provider: 'claude',
    });

    // The published session record stays; termination owns its later cleanup.
    expect(harness.instances.has(instance.id)).toBe(true);
    expect(harness.stateMachines.get(instance.id)?.current).toBe('error');
    expect(mocks.supervisorUnregister).not.toHaveBeenCalledWith(instance.id);
    expect(harness.unregisterOrchestration).not.toHaveBeenCalledWith(instance.id);
    expect(mocks.outputStorageDelete).not.toHaveBeenCalledWith(instance.id);
    expect(harness.removedEvents).not.toContain(instance.id);
    // The RLM session was never created, so it must not be torn down.
    expect(harness.endRlmSession).not.toHaveBeenCalled();
    // No adapter was ever created.
    expect(mocks.createAdapter).not.toHaveBeenCalled();
    expect(harness.adapters.size).toBe(0);
  });

  it.each(['ordinary', 'with-message'] as const)('carries validated OpenCode folders through %s creation and restart without warm reuse', async (route) => {
    const harness = makeHarness();
    const adapter = makeFakeAdapter();
    mocks.resolveCliType.mockResolvedValue('opencode');
    mocks.createAdapter.mockReturnValue(adapter);
    const consume = vi.fn(() => makeFakeAdapter());
    harness.deps.warmStartManager = { consume, preWarm: vi.fn() } as unknown as LifecycleDependencies['warmStartManager'];
    const payload = { workingDirectory: '/tmp/project', provider: 'opencode', additionalDirectories: ['/tmp/shared'] };
    try {
      if (route === 'with-message') {
        const parsed = InstanceCreateWithMessagePayloadSchema.parse({ ...payload, message: 'Read both folders' });
        await createInstanceWithMessage(harness.manager as never, parsed, parsed.workingDirectory!, undefined);
      } else {
        await harness.manager.createInstance({ ...InstanceCreatePayloadSchema.parse(payload), attachments: undefined });
      }
      const instance = [...harness.instances.values()][0];
      await instance.readyPromise;
      expect(instance.additionalDirectories).toEqual(payload.additionalDirectories);
      expect(consume).not.toHaveBeenCalled();
      expect(mocks.createAdapter).toHaveBeenLastCalledWith(expect.objectContaining({ cliType: 'opencode',
        options: expect.objectContaining({ additionalDirectories: ['/tmp/shared'] }) }));
      await harness.manager.restartInstance(instance.id);
      expect(instance.additionalDirectories).toEqual(['/tmp/shared']);
      expect(mocks.createAdapter).toHaveBeenLastCalledWith(expect.objectContaining({
        options: expect.objectContaining({ additionalDirectories: ['/tmp/shared'] }) }));
      await expect(harness.manager.changeModel(instance.id, 'sonnet', undefined, undefined, 'claude')).rejects.toThrow(/OpenCode/);
      expect(instance.provider).toBe('opencode');
      expect(harness.adapters.get(instance.id)).toBe(adapter);
    } finally { harness.manager.destroy(); }
  });

  it('keeps a failed child linked to its parent so the parent sees it fail', async () => {
    const harness = makeHarness();
    const parent = {
      id: 'parent-1',
      depth: 0,
      childrenIds: [],
      workingDirectory: '/tmp/project',
      outputBuffer: [],
      contextInheritance: { mode: 'none' },
    } as unknown as Instance;
    harness.instances.set(parent.id, parent);
    harness.initializeRlm.mockRejectedValue(new Error('rlm boom'));

    const instance = await createAndAwaitFailure(harness, {
      workingDirectory: '/tmp/project',
      provider: 'claude',
      parentId: parent.id,
    });

    // The child-startup watchdog reports a failed child to its parent only
    // while the child still exists in `error`.
    expect(parent.childrenIds).toContain(instance.id);
    expect(harness.instances.get(instance.id)?.status).toBe('error');
  });

  it('rolls back adapter registration and RLM session but keeps the session record when adapter.spawn() throws', async () => {
    const harness = makeHarness();
    const adapter = makeFakeAdapter();
    adapter.spawn.mockRejectedValue(new Error('spawn ENOENT'));
    mocks.createAdapter.mockReturnValue(adapter);

    const instance = await createAndAwaitFailure(harness, {
      workingDirectory: '/tmp/project',
      provider: 'claude',
      initialPrompt: 'hello world',
    });

    // The session record the user sees is kept, in error.
    expect(harness.instances.get(instance.id)?.status).toBe('error');
    expect(harness.stateMachines.get(instance.id)?.current).toBe('error');
    expect(mocks.supervisorUnregister).not.toHaveBeenCalledWith(instance.id);
    expect(harness.unregisterOrchestration).not.toHaveBeenCalledWith(instance.id);
    expect(mocks.outputStorageDelete).not.toHaveBeenCalledWith(instance.id);
    expect(harness.removedEvents).not.toContain(instance.id);
    // Adapter listeners removed, adapter deregistered and terminated.
    expect(adapter.removeAllListeners).toHaveBeenCalled();
    expect(harness.adapters.has(instance.id)).toBe(false);
    expect(adapter.terminate).toHaveBeenCalledWith(false);
    expect(harness.deleteDiffTracker).toHaveBeenCalledWith(instance.id);
    // The RLM session is runtime and is released; the prompt stays recallable.
    expect(harness.endRlmSession).toHaveBeenCalledWith(instance.id);
    expect(mocks.promptHistoryRecord).toHaveBeenCalled();
    expect(mocks.promptHistoryClear).not.toHaveBeenCalledWith(instance.id);
  });

  it('keeps a session that could not start visible in error with its prompt, instead of deleting it', async () => {
    const harness = makeHarness();
    // The real failure that made a dingley-kpi session vanish on 2026-09-27:
    // adapter creation refused before any process existed.
    mocks.createAdapter.mockImplementation(() => {
      throw new Error('Hardened mode is not supported for Codex yet: it cannot run inside the Seatbelt sandbox. Start this session without hardened mode.');
    });

    const instance = await createAndAwaitFailure(harness, {
      workingDirectory: '/tmp/project',
      provider: 'codex',
      initialPrompt: 'check the docs are correct',
      initialOutputBuffer: [{ id: 'u1', timestamp: 1, type: 'user', content: 'check the docs are correct' }],
    });

    // The session record survives: still listed, never announced as removed.
    expect(harness.instances.has(instance.id)).toBe(true);
    expect(harness.removedEvents).not.toContain(instance.id);
    expect(mocks.outputStorageDelete).not.toHaveBeenCalledWith(instance.id);
    expect(mocks.promptHistoryClear).not.toHaveBeenCalledWith(instance.id);
    expect(mocks.supervisorUnregister).not.toHaveBeenCalledWith(instance.id);
    expect(harness.unregisterOrchestration).not.toHaveBeenCalledWith(instance.id);
    // Runtime resources are still released.
    expect(harness.endRlmSession).toHaveBeenCalledWith(instance.id);

    // It lands in `error` with the typed prompt and the reason both visible.
    expect(instance.status).toBe('error');
    expect(harness.stateMachines.get(instance.id)?.current).toBe('error');
    expect(instance.outputBuffer.some((m) => m.type === 'user' && m.content === 'check the docs are correct')).toBe(true);
    const notice = instance.outputBuffer.find((m) => m.metadata?.['source'] === 'session-start-failed');
    expect(notice?.type).toBe('error');
    // The person reads plain words; the real reason is behind Details on the same message.
    expect(notice?.content).toBe(
      'This session could not start. What to do: Check Details, then try again. Your message and the work above are kept.',
    );
    expect(notice?.metadata?.['errorPresentation']).toMatchObject({
      category: 'unknown',
      rawDetail: expect.stringContaining('Hardened mode is not supported for Codex yet'),
    });
    expect(harness.deps.queueUpdate).toHaveBeenCalledWith(instance.id, 'error', instance.contextUsage);
  });

  it('enters error with the start-failed notice last and the start still unsettled, so the Plan Queue can tell a failed start (LT-1277)', async () => {
    // `failingStart` (plan-queue-checker-spawn.ts) relies on this order: the error status is reported at once, while the
    // notice is the newest output and readyPromise is still set; the start rejects only after that.
    const harness = makeHarness();
    mocks.createAdapter.mockImplementation(() => { throw new Error('Copilot account "work" is not signed in.'); });
    const seen: { last: unknown; starting: boolean }[] = [];
    harness.manager.on('state-update', (update: { instanceId: string; status: string }) => {
      if (update.status !== 'error') return;
      const failing = harness.instances.get(update.instanceId);
      seen.push({ last: failing?.outputBuffer.at(-1)?.metadata?.['source'], starting: failing?.readyPromise !== undefined });
    });

    const instance = await createAndAwaitFailure(harness, { workingDirectory: '/tmp/project', provider: 'codex', initialPrompt: 'review it' });

    expect(seen).toEqual([{ last: 'session-start-failed', starting: true }]);
    expect(instance.readyPromise).toBeUndefined();
  });

  it('says a provider concurrency timeout in the limiter\'s own plain sentence when a session could not start', async () => {
    const harness = makeHarness();
    mocks.createAdapter.mockImplementation(() => {
      throw new ProviderConcurrencyTimeoutError('codex', 6, 60_000, 60_000);
    });

    const instance = await createAndAwaitFailure(harness, {
      workingDirectory: '/tmp/project',
      provider: 'codex',
      initialPrompt: 'check the docs are correct',
    });

    const notice = instance.outputBuffer.find((m) => m.metadata?.['source'] === 'session-start-failed');
    expect(notice?.content).toBe(
      'This session could not start. Codex is already running its maximum of 6 sessions; this one waited a minute. '
      + 'What to do: Wait for another session to finish, then try again.',
    );
    expect(notice?.metadata?.['errorPresentation']).toMatchObject({
      category: 'concurrency',
      rawDetail: "Timed out waiting 60000ms for 'codex' provider concurrency slot",
    });
  });

  it('preserves the session when the initial prompt send fails after a successful spawn', async () => {
    const harness = makeHarness();
    const adapter = makeFakeAdapter();
    // Reproduces the real Codex failure that was deleting live sessions: a
    // context-cost recovery pause thrown from the first turn.
    adapter.sendInput.mockRejectedValue(
      new Error(
        'Codex context-cost recovery paused because the active turn did not confirm interruption. The conversation was preserved; retry when ready.',
      ),
    );
    mocks.createAdapter.mockReturnValue(adapter);

    const instance = await harness.manager.createInstance({
      workingDirectory: '/tmp/project',
      provider: 'codex',
      initialPrompt: 'hello world',
    });
    // The spawn succeeded, so background init RESOLVES — a failed first turn
    // must not reject and trigger the spawn-transaction rollback.
    await expect(instance.readyPromise).resolves.toBeUndefined();

    expect(adapter.spawn).toHaveBeenCalled();
    expect(adapter.sendInput).toHaveBeenCalled();

    // The session is kept, not torn down: still in the store, adapter intact,
    // never terminated, never emitted as 'removed'.
    expect(harness.instances.has(instance.id)).toBe(true);
    expect(harness.adapters.get(instance.id)).toBe(adapter);
    expect(adapter.terminate).not.toHaveBeenCalled();
    expect(adapter.removeAllListeners).not.toHaveBeenCalled();
    expect(mocks.supervisorUnregister).not.toHaveBeenCalledWith(instance.id);
    expect(harness.unregisterOrchestration).not.toHaveBeenCalledWith(instance.id);
    expect(mocks.outputStorageDelete).not.toHaveBeenCalledWith(instance.id);
    expect(harness.endRlmSession).not.toHaveBeenCalledWith(instance.id);
    expect(harness.removedEvents).not.toContain(instance.id);

    // It settles to idle so the user can simply resend...
    expect(instance.status).toBe('idle');
    // ...and a system notice explains that the first message didn't send.
    const notice = instance.outputBuffer.find(
      (m) => (m as { metadata?: { initialPromptFailed?: boolean } }).metadata?.initialPromptFailed,
    );
    expect(notice).toBeDefined();
  });

  it('hands an initial-prompt usage-limit error to the provider-limit funnel instead of the failure notice', async () => {
    const harness = makeHarness();
    const adapter = makeFakeAdapter();
    // The live 2026-09-17 automation failure: the Codex account was out of usage.
    const limitError = new Error("You've hit your usage limit. Try again at Sep 23rd, 2026 2:11 PM. - [codex_error_info: usageLimitExceeded]");
    adapter.sendInput.mockRejectedValue(limitError);
    mocks.createAdapter.mockReturnValue(adapter);
    const gate = { holdBeforeSend: vi.fn(() => false), handleSendError: vi.fn(() => true) };
    harness.deps.initialPromptProviderLimitGate = gate;

    const instance = await harness.manager.createInstance({
      workingDirectory: '/tmp/project',
      provider: 'codex',
      initialPrompt: 'run the daily workflow',
    });
    await expect(instance.readyPromise).resolves.toBeUndefined();

    expect(gate.holdBeforeSend).toHaveBeenCalledWith(instance, 'run the daily workflow');
    expect(gate.handleSendError).toHaveBeenCalledWith(instance, adapter, limitError, 'run the daily workflow');
    expect(harness.instances.has(instance.id)).toBe(true);
    const failedNotice = instance.outputBuffer.find(
      (m) => (m as { metadata?: { initialPromptFailed?: boolean } }).metadata?.initialPromptFailed,
    );
    expect(failedNotice).toBeUndefined();
  });

  it('does not dispatch the initial prompt when a known provider limit takes the turn', async () => {
    const harness = makeHarness();
    const adapter = makeFakeAdapter();
    mocks.createAdapter.mockReturnValue(adapter);
    const gate = { holdBeforeSend: vi.fn(() => true), handleSendError: vi.fn(() => false) };
    harness.deps.initialPromptProviderLimitGate = gate;

    const instance = await harness.manager.createInstance({
      workingDirectory: '/tmp/project',
      provider: 'codex',
      initialPrompt: 'run the daily workflow',
    });
    await expect(instance.readyPromise).resolves.toBeUndefined();

    expect(gate.holdBeforeSend).toHaveBeenCalledOnce();
    expect(adapter.sendInput).not.toHaveBeenCalled();
    expect(harness.instances.has(instance.id)).toBe(true);
  });

  it('still posts the failure notice when the provider-limit funnel declines the error', async () => {
    const harness = makeHarness();
    const adapter = makeFakeAdapter();
    adapter.sendInput.mockRejectedValue(new Error('app-server dropped mid-turn'));
    mocks.createAdapter.mockReturnValue(adapter);
    harness.deps.initialPromptProviderLimitGate = {
      holdBeforeSend: vi.fn(() => false),
      handleSendError: vi.fn(() => false),
    };

    const instance = await harness.manager.createInstance({
      workingDirectory: '/tmp/project',
      provider: 'codex',
      initialPrompt: 'hello world',
    });
    await expect(instance.readyPromise).resolves.toBeUndefined();

    const failedNotice = instance.outputBuffer.find(
      (m) => (m as { metadata?: { initialPromptFailed?: boolean } }).metadata?.initialPromptFailed,
    );
    expect(failedNotice).toBeDefined();
  });

  it('routes a Plan Queue session\'s accounts as automatic work inside its fence, at first spawn and adapter construction', async () => {
    const harness = makeHarness();
    mocks.createAdapter.mockReturnValue(makeFakeAdapter());
    accountRouteCalls.length = 0;

    const instance = await harness.manager.createInstance({
      workingDirectory: '/tmp/project',
      provider: 'claude',
      accountRouteOrigin: 'automation',
      // This harness has no account store, so only the legacy profile exists.
      allowedAccountProfileIds: ['legacy'],
    });
    await instance.readyPromise;

    expect(instance).toMatchObject({ accountRouteOrigin: 'automation', allowedAccountProfileIds: ['legacy'] });
    // The preflight chain (first spawn) and createRuntimeAdapter (every adapter construction) both ask.
    expect(accountRouteCalls.length).toBeGreaterThanOrEqual(2);
    for (const call of accountRouteCalls) {
      expect(call.origin).toBe('automation');
      expect(call.options['restrictTo']).toEqual(['legacy']);
    }
    // The chain always passes `explicitProfileId`; createRuntimeAdapter never does.
    expect(accountRouteCalls.some((call) => 'explicitProfileId' in call.options)).toBe(true);
    expect(accountRouteCalls.some((call) => !('explicitProfileId' in call.options))).toBe(true);
  });

  it('routes an ordinary session as interactive with no fence', async () => {
    const harness = makeHarness();
    mocks.createAdapter.mockReturnValue(makeFakeAdapter());
    accountRouteCalls.length = 0;

    const instance = await harness.manager.createInstance({ workingDirectory: '/tmp/project', provider: 'claude' });
    await instance.readyPromise;

    expect(accountRouteCalls.length).toBeGreaterThanOrEqual(2);
    for (const call of accountRouteCalls) {
      expect(call.origin).toBe('interactive');
      expect(call.options['restrictTo']).toBeUndefined();
    }
  });

  it('commits on success and leaves every resource registered', async () => {
    const harness = makeHarness();
    const adapter = makeFakeAdapter();
    mocks.createAdapter.mockReturnValue(adapter);

    const instance = await harness.manager.createInstance({
      workingDirectory: '/tmp/project',
      provider: 'claude',
      initialPrompt: 'hello world',
    });
    await instance.readyPromise;

    expect(harness.instances.has(instance.id)).toBe(true);
    expect(harness.adapters.get(instance.id)).toBe(adapter);
    expect(instance.status).toBe('idle');
    expect(instance.processId).toBe(4242);
    // No rollback side effects on the happy path.
    expect(adapter.terminate).not.toHaveBeenCalled();
    expect(adapter.removeAllListeners).not.toHaveBeenCalled();
    expect(mocks.supervisorUnregister).not.toHaveBeenCalled();
    expect(harness.unregisterOrchestration).not.toHaveBeenCalled();
    expect(mocks.outputStorageDelete).not.toHaveBeenCalled();
    expect(harness.endRlmSession).not.toHaveBeenCalled();
    expect(mocks.promptHistoryClear).not.toHaveBeenCalled();
    expect(harness.removedEvents).toEqual([]);
    // The initial prompt actually reached the adapter.
    expect(adapter.sendInput).toHaveBeenCalledWith('hello world', undefined);
  });

  it.each(['fresh', 'warm'] as const)('publishes the actual seeded UI submission before %s provider startup without duplicating its buffer', async (route) => {
    const harness = makeHarness();
    const adapter = makeFakeAdapter();
    mocks.createAdapter.mockReturnValue(adapter);
    const outputs: Instance['outputBuffer'] = [];
    const order: string[] = [];
    harness.manager.on('output', ({ message }: { message: Instance['outputBuffer'][number] }) => {
      outputs.push(message);
      order.push(`user:${message.id}`);
    });
    adapter.spawn.mockImplementation(async () => { order.push('spawn'); return 4242; });
    adapter.sendInput.mockImplementation(async () => { order.push('send'); });
    if (route === 'warm') harness.deps.warmStartManager = {
      consume: vi.fn(() => adapter), preWarm: vi.fn().mockResolvedValue(undefined),
    } as unknown as LifecycleDependencies['warmStartManager'];

    await createInstanceWithMessage(harness.manager as never, { message: 'synthetic first request', provider: 'claude' }, '/tmp/project', undefined);
    const instance = [...harness.instances.values()][0];
    await instance.readyPromise;

    expect(instance.outputBuffer).toHaveLength(1);
    expect(outputs).toEqual([instance.outputBuffer[0]]);
    expect(outputs[0]).toBe(instance.outputBuffer[0]);
    expect(order).toEqual(route === 'fresh'
      ? [`user:${outputs[0].id}`, 'spawn', 'send'] : [`user:${outputs[0].id}`, 'send']);
    harness.manager.destroy();
  });

  it.each([
    { label: 'unmarked historical seed', options: {} },
    { label: 'restored session', options: { initialUserMessageSource: 'current-submission' as const, isRestoredSession: true } },
    { label: 'native resume', options: { initialUserMessageSource: 'current-submission' as const, resume: true } },
    { label: 'crash recovery', options: { initialUserMessageSource: 'current-submission' as const, metadata: { reason: 'crash-recovery' } } },
  ])('does not publish a $label as a current user source', async ({ options }) => {
    const harness = makeHarness();
    const adapter = makeFakeAdapter();
    mocks.createAdapter.mockReturnValue(adapter);
    const output = vi.fn();
    harness.manager.on('output', output);
    const instance = await harness.manager.createInstance({
      workingDirectory: '/tmp/project', provider: 'claude', initialPrompt: 'synthetic old request',
      initialOutputBuffer: [{ id: 'old-user', type: 'user', content: 'synthetic old request', timestamp: 1 }],
      ...options,
    });
    await instance.readyPromise;
    expect(output).not.toHaveBeenCalled();
    expect(instance.outputBuffer).toHaveLength(1);
    harness.manager.destroy();
  });

  it('does not publish a private recovery seed when its instance is later published', async () => {
    const harness = makeHarness();
    mocks.createAdapter.mockReturnValue(makeFakeAdapter());
    const output = vi.fn();
    harness.manager.on('output', output);
    const creation = await harness.manager.createUnpublishedInstance({
      workingDirectory: '/tmp/project', provider: 'claude', initialPrompt: 'synthetic old request',
      initialUserMessageSource: 'current-submission',
      initialOutputBuffer: [{ id: 'old-user', type: 'user', content: 'synthetic old request', timestamp: 1 }],
    });
    await creation.instance.readyPromise;
    await creation.publish();
    expect(output).not.toHaveBeenCalled();
    expect(creation.instance.outputBuffer).toHaveLength(1);
    harness.manager.destroy();
  });

  it('does not forward coordinator model defaults through the remote create path', async () => {
    const harness = makeHarness();
    const adapter = makeFakeAdapter();
    mocks.createAdapter.mockReturnValue(adapter);
    mocks.resolveExecutionLocation.mockReturnValue({ type: 'remote', nodeId: 'node-win' });
    mocks.settings.defaultModel = 'opus';
    mocks.settings.defaultModelByProvider = { claude: 'claude-retired-model' };

    const instance = await harness.manager.createInstance({
      workingDirectory: '/tmp/project',
      provider: 'claude',
      forceNodeId: 'node-win',
    });
    await instance.readyPromise;

    expect(instance.executionLocation).toEqual({ type: 'remote', nodeId: 'node-win' });
    expect(instance.currentModel).toBeUndefined();
    expect(mocks.getKnownModelsForCli).not.toHaveBeenCalled();
    expect(mocks.createAdapter).toHaveBeenCalledWith(expect.objectContaining({
      executionLocation: { type: 'remote', nodeId: 'node-win' },
      options: expect.objectContaining({ model: undefined }),
    }));
  });

  it('preserves an explicit provider for forced remote placement without local re-resolution', async () => {
    const harness = makeHarness();
    const adapter = makeFakeAdapter();
    mocks.createAdapter.mockReturnValue(adapter);
    mocks.resolveExecutionLocation.mockReturnValue({ type: 'remote', nodeId: 'node-win' });
    mocks.resolveCliType.mockResolvedValue('claude');

    const instance = await harness.manager.createInstance({
      workingDirectory: '/tmp/project',
      provider: 'cursor',
      forceNodeId: 'node-win',
    });
    await instance.readyPromise;

    expect(mocks.resolveCliType).not.toHaveBeenCalled();
    expect(instance.provider).toBe('cursor');
    expect(mocks.createAdapter).toHaveBeenCalledWith(expect.objectContaining({
      cliType: 'cursor',
      executionLocation: { type: 'remote', nodeId: 'node-win' },
    }));
  });

  it('keeps recovery creation private until explicit publication', async () => {
    const harness = makeHarness();
    const adapter = makeFakeAdapter();
    mocks.createAdapter.mockReturnValue(adapter);
    const createdEvents: Record<string, unknown>[] = [];
    const stateEvents: Record<string, unknown>[] = [];
    harness.manager.on('created', (payload: Record<string, unknown>) => createdEvents.push(payload));
    harness.manager.on('state-update', (payload: Record<string, unknown>) => stateEvents.push(payload));

    const creation = await harness.manager.createUnpublishedInstance({
      workingDirectory: '/tmp/project',
      provider: 'claude',
      isRestoredSession: true,
      initialOutputBuffer: [{
        id: 'recovered-message-1',
        type: 'assistant',
        content: 'fixture recovered content',
        timestamp: 1,
      }],
      metadata: { continuityRevival: true, reason: 'crash-recovery' },
    });

    expect(createdEvents).toEqual([]);
    expect(harness.instances.has(creation.instance.id)).toBe(false);
    expect(harness.pendingInstances.get(creation.instance.id)).toBe(creation.instance);
    await creation.instance.readyPromise;
    expect(createdEvents).toEqual([]);
    expect(stateEvents).toEqual([]);
    await creation.publish();

    expect(createdEvents).toEqual([{ id: creation.instance.id }]);
    expect(harness.instances.get(creation.instance.id)).toBe(creation.instance);
    expect(harness.pendingInstances.has(creation.instance.id)).toBe(false);
    expect(stateEvents).toEqual([]);
    expect(harness.removedEvents).toEqual([]);
  });

  it('rolls back a ready seeded recovery without public removal or archival', async () => {
    const harness = makeHarness();
    const adapter = makeFakeAdapter();
    mocks.createAdapter.mockReturnValue(adapter);
    const createdEvents: Record<string, unknown>[] = [];
    harness.manager.on('created', (payload: Record<string, unknown>) => createdEvents.push(payload));
    const creation = await harness.manager.createUnpublishedInstance({
      workingDirectory: '/tmp/project',
      provider: 'claude',
      isRestoredSession: true,
      initialOutputBuffer: [{
        id: 'recovered-message-1',
        type: 'assistant',
        content: 'fixture recovered content',
        timestamp: 1,
      }],
      metadata: { continuityRevival: true, reason: 'crash-recovery' },
    });
    await creation.instance.readyPromise;

    await creation.rollback(new Error('fixture replay queue failure'));
    await creation.rollback(new Error('fixture duplicate rollback'));

    expect(harness.instances.has(creation.instance.id)).toBe(false);
    expect(harness.adapters.has(creation.instance.id)).toBe(false);
    expect(adapter.terminate).toHaveBeenCalledWith(false);
    expect(createdEvents).toEqual([]);
    expect(harness.removedEvents).toEqual([]);
    expect(mocks.archiveInstance).not.toHaveBeenCalled();
    expect(harness.pendingInstances.has(creation.instance.id)).toBe(false);
  });

  it('publishes and rolls back idempotently without duplicating observers or cleanup', async () => {
    const harness = makeHarness();
    const adapter = makeFakeAdapter();
    mocks.createAdapter.mockReturnValue(adapter);
    const created = vi.fn();
    harness.manager.on('created', created);
    const creation = await harness.manager.createUnpublishedInstance({
      workingDirectory: '/tmp/project',
      provider: 'claude',
      metadata: { continuityRevival: true, reason: 'crash-recovery' },
    });
    await creation.instance.readyPromise;

    await Promise.all([creation.publish(), creation.publish()]);
    await creation.rollback(new Error('ignored after publication'));

    expect(created).toHaveBeenCalledOnce();
    expect(harness.instances.get(creation.instance.id)).toBe(creation.instance);
    expect(adapter.terminate).not.toHaveBeenCalled();
  });

  it('serializes a concurrent publication and rollback with publication as the sole winner', async () => {
    const harness = makeHarness();
    const adapter = makeFakeAdapter();
    mocks.createAdapter.mockReturnValue(adapter);
    const created = vi.fn();
    harness.manager.on('created', created);
    const creation = await harness.manager.createUnpublishedInstance({
      workingDirectory: '/tmp/project',
      provider: 'claude',
      metadata: { continuityRevival: true, reason: 'crash-recovery' },
    });
    await creation.instance.readyPromise;

    const publication = creation.publish();
    const rollback = creation.rollback(new Error('fixture concurrent rollback'));

    await expect(publication).resolves.toBeUndefined();
    await expect(rollback).rejects.toThrow('publication is in progress');
    expect(created).toHaveBeenCalledOnce();
    expect(harness.instances.get(creation.instance.id)).toBe(creation.instance);
    expect(adapter.terminate).not.toHaveBeenCalled();
  });

  it('removes the private turn supervisor during rollback', async () => {
    const harness = makeHarness();
    const adapter = makeFakeAdapter();
    mocks.createAdapter.mockReturnValue(adapter);
    const creation = await harness.manager.createUnpublishedInstance({
      workingDirectory: '/tmp/project',
      provider: 'claude',
      metadata: { continuityRevival: true, reason: 'crash-recovery' },
    });
    await creation.instance.readyPromise;
    getOrCreateTurnSupervisor(creation.instance.id);

    await creation.rollback(new Error('fixture rollback'));

    expect(getTurnSupervisor(creation.instance.id)).toBeUndefined();
  });

  it('omits a recovery cursor from the real resumed-lifecycle logger path', async () => {
    const harness = makeHarness();
    const adapter = makeFakeAdapter();
    mocks.createAdapter.mockReturnValue(adapter);
    (harness.deps as LifecycleDependencies).warmStartManager = {
      consume: vi.fn(() => null),
      preWarm: vi.fn().mockResolvedValue(undefined),
    } as unknown as LifecycleDependencies['warmStartManager'];
    const cursorPlaceholder = 'native-cursor-fixture-placeholder';

    const creation = await harness.manager.createUnpublishedInstance({
      workingDirectory: '/tmp/project',
      provider: 'claude',
      sessionId: cursorPlaceholder,
      resume: true,
      metadata: { continuityRevival: true, reason: 'crash-recovery' },
    });
    await creation.instance.readyPromise;

    const serializedLogs = JSON.stringify(mocks.loggerInfo.mock.calls);
    expect(serializedLogs).not.toContain(cursorPlaceholder);
    expect(serializedLogs).toContain('[recovery session omitted]');
    await creation.rollback(new Error('fixture cleanup'));
  });

  it('redacts recovery identity from rollback causes and cleanup failures', async () => {
    const harness = makeHarness();
    const adapter = makeFakeAdapter();
    const cursorPlaceholder = 'rollback-native-cursor-fixture-placeholder';
    harness.endRlmSession.mockImplementationOnce(() => {
      throw new Error(`fixture RLM cleanup failed for ${cursorPlaceholder}`);
    });
    mocks.createAdapter.mockReturnValue(adapter);
    const creation = await harness.manager.createUnpublishedInstance({
      workingDirectory: '/tmp/project',
      provider: 'claude',
      sessionId: cursorPlaceholder,
      resume: true,
      metadata: { continuityRevival: true, reason: 'crash-recovery' },
    });
    await creation.instance.readyPromise;
    mocks.loggerWarn.mockClear();
    mocks.loggerError.mockClear();

    await creation.rollback(new Error(`fixture recovery failed for ${cursorPlaceholder}`));

    const serializedLogs = JSON.stringify([
      mocks.loggerWarn.mock.calls,
      mocks.loggerError.mock.calls,
    ]);
    expect(serializedLogs).not.toContain(cursorPlaceholder);
    expect(serializedLogs).toContain('recoverySession');
  });

  it('redacts recovery identities from native-resume proof state and diagnostics', async () => {
    const harness = makeHarness();
    const adapter = makeFakeAdapter() as FakeAdapter & {
      getResumeAttemptResult: () => {
        source: 'cli-echo';
        requestedSessionId: string;
        actualSessionId: string;
        confirmed: false;
        reason: string;
      };
    };
    const requestedCursor = 'requested-native-cursor-placeholder';
    const actualCursor = 'actual-native-cursor-placeholder';
    adapter.getResumeAttemptResult = () => ({
      source: 'cli-echo', requestedSessionId: requestedCursor,
      actualSessionId: actualCursor, confirmed: false,
      reason: `mismatch ${requestedCursor} ${actualCursor}`,
    });
    mocks.createAdapter.mockReturnValue(adapter);
    const creation = await harness.manager.createUnpublishedInstance({
      workingDirectory: '/tmp/project', provider: 'claude',
      sessionId: requestedCursor, resume: true,
      metadata: { continuityRevival: true, reason: 'crash-recovery' },
    });
    await creation.instance.readyPromise;
    mocks.loggerInfo.mockClear();
    const evaluateResumeHealth = harness.manager as unknown as {
      evaluateResumeHealth(id: string, timeoutMs: number, pollIntervalMs: number): Promise<string>;
    };

    await expect(evaluateResumeHealth.evaluateResumeHealth(
      creation.instance.id, 1, 1,
    )).resolves.toBe('unrecoverable');

    const diagnostics = JSON.stringify([
      mocks.loggerInfo.mock.calls,
      (harness.deps.queueUpdate as ReturnType<typeof vi.fn>).mock.calls,
    ]);
    expect(diagnostics).not.toContain(requestedCursor);
    expect(diagnostics).not.toContain(actualCursor);
    await creation.rollback(new Error('fixture cleanup'));
  });

  it('creates, becomes ready, and terminates without leaving lifecycle resources behind', async () => {
    const harness = makeHarness();
    const adapter = makeFakeAdapter();
    mocks.createAdapter.mockReturnValue(adapter);

    const instance = await harness.manager.createInstance({
      workingDirectory: '/tmp/project',
      provider: 'claude',
    });
    await instance.readyPromise;

    await harness.manager.terminateInstance(instance.id);

    expect(adapter.terminate).toHaveBeenCalledWith(true);
    expect(harness.instances.has(instance.id)).toBe(false);
    expect(harness.adapters.has(instance.id)).toBe(false);
    expect(harness.stateMachines.has(instance.id)).toBe(false);
    expect(mocks.supervisorUnregister).toHaveBeenCalledWith(instance.id);
    expect(harness.unregisterOrchestration).toHaveBeenCalledWith(instance.id);
    expect(harness.endRlmSession).toHaveBeenCalledWith(instance.id);
    expect(harness.removedEvents).toContain(instance.id);
    expect(mocks.clearAutoTitleInstance).toHaveBeenCalledWith(instance.id);
  });

  it.each([
    ['closes a Plan Queue session under a helper when the caller asked for the helpers to be closed', 'terminate-children' as const, false],
    ['leaves a Plan Queue session under a helper running otherwise', undefined, true],
  ])('%s', async (_name, childPolicy, queueSessionKept) => {
    const harness = makeHarness();
    mocks.createAdapter.mockImplementation(() => makeFakeAdapter());
    const create = async (parentId?: string, metadata?: Record<string, unknown>): Promise<Instance> => {
      const created = await harness.manager.createInstance({ workingDirectory: '/tmp/project', provider: 'claude', parentId, metadata });
      await created.readyPromise;
      return created;
    };
    const parent = await create();
    const helper = await create(parent.id);
    const queueSession = await create(helper.id, { planQueueRunId: 'run', planQueueRole: 'worker' });

    await harness.manager.terminateInstance(parent.id, false, childPolicy ? { childPolicy } : {});

    expect(harness.instances.has(helper.id)).toBe(false);
    expect(harness.instances.has(queueSession.id)).toBe(queueSessionKept);
  });

  it('rolls back an in-flight create when termination wins the race', async () => {
    const harness = makeHarness();
    const adapter = makeFakeAdapter();
    mocks.createAdapter.mockReturnValue(adapter);
    let releaseRlm!: () => void;
    harness.initializeRlm.mockImplementation(
      () => new Promise<void>((resolve) => { releaseRlm = resolve; }),
    );

    const instance = await harness.manager.createInstance({
      workingDirectory: '/tmp/project',
      provider: 'claude',
    });
    const readyPromise = instance.readyPromise;

    const termination = harness.manager.terminateInstance(instance.id);
    releaseRlm();
    await termination;
    await readyPromise?.catch(() => undefined);

    expect(harness.instances.has(instance.id)).toBe(false);
    expect(harness.adapters.has(instance.id)).toBe(false);
    expect(harness.stateMachines.has(instance.id)).toBe(false);
    expect(adapter.spawn).not.toHaveBeenCalled();
    expect(harness.removedEvents).toContain(instance.id);
  });

  it('creates root Codex adapters with durable provider sessions', async () => {
    const harness = makeHarness();
    const adapter = makeFakeAdapter();
    mocks.resolveCliType.mockResolvedValue('codex');
    mocks.createAdapter.mockReturnValue(adapter);

    const instance = await harness.manager.createInstance({
      workingDirectory: '/tmp/project',
      provider: 'codex',
      initialPrompt: 'hello world',
    });
    await instance.readyPromise;

    expect(mocks.createAdapter).toHaveBeenCalledWith(
      expect.objectContaining({
        cliType: 'codex',
        options: expect.objectContaining({
          instanceId: instance.id,
          ephemeral: false,
        }),
      }),
    );
  });

  it('native-resumes from registry capabilities after the previous adapter was disposed', async () => {
    const harness = makeHarness();
    const initialAdapter = makeFakeAdapter();
    const resumedAdapter = makeFakeAdapter();
    mocks.resolveCliType.mockResolvedValue('codex');
    mocks.createAdapter
      .mockReturnValueOnce(initialAdapter)
      .mockReturnValueOnce(resumedAdapter);
    mocks.getProviderCapabilities.mockReturnValue({
      supportsResume: true,
      supportsForkSession: false,
      supportsNativeCompaction: true,
      supportsPermissionPrompts: false,
      supportsDeferPermission: false,
      selfManagedAutoCompaction: true,
    });

    const instance = await harness.manager.createInstance({
      workingDirectory: '/tmp/project',
      provider: 'codex',
      initialPrompt: 'continue the task',
    });
    await instance.readyPromise;
    instance.providerSessionId = 'provider-thread-1';
    instance.sessionId = 'provider-thread-1';
    harness.adapters.delete(instance.id);

    await harness.manager.restartInstance(instance.id);

    expect(mocks.getProviderCapabilities).toHaveBeenCalledWith(undefined, 'codex');
    expect(mocks.createAdapter).toHaveBeenLastCalledWith(expect.objectContaining({
      cliType: 'codex',
      options: expect.objectContaining({
        sessionId: 'provider-thread-1',
        resume: true,
      }),
    }));
    expect(instance.recoveryMethod).toBe('native');
    expect(harness.adapters.get(instance.id)).toBe(resumedAdapter);
  });

  describe('input sent during an in-place restart (LT-1035)', () => {
    async function restartingSession(harness: ReturnType<typeof makeHarness>) {
      mocks.resolveCliType.mockResolvedValue('codex');
      mocks.createAdapter.mockImplementation(() => makeFakeAdapter());
      mocks.getProviderCapabilities.mockReturnValue({
        supportsResume: true, supportsForkSession: false, supportsNativeCompaction: true,
        supportsPermissionPrompts: false, supportsDeferPermission: false, selfManagedAutoCompaction: true,
      });
      const instance = await harness.manager.createInstance({ workingDirectory: '/tmp/project', provider: 'codex' });
      await instance.readyPromise;
      instance.providerSessionId = 'provider-thread-1';
      instance.sessionId = 'provider-thread-1';
      harness.adapters.delete(instance.id);
      return instance;
    }

    it('holds input until the restart has rebuilt the adapter, then releases it', async () => {
      const harness = makeHarness();
      const instance = await restartingSession(harness);
      let finishSpawn!: (pid: number) => void;
      const slow = makeFakeAdapter();
      slow.spawn = vi.fn(() => new Promise<number>(resolve => { finishSpawn = resolve; }));
      mocks.createAdapter.mockImplementation(() => slow);

      const restart = harness.manager.restartInstance(instance.id);
      await vi.waitFor(() => expect(slow.spawn).toHaveBeenCalled());
      // The send path (`awaitInstanceInputReady`) waits on this promise, so a message sent now is not refused for a missing adapter.
      expect(instance.readyPromise).toBeDefined();
      let settled = false;
      void instance.readyPromise!.then(() => { settled = true; });
      await Promise.resolve();
      expect(settled).toBe(false);

      finishSpawn(4242);
      await restart;
      expect(instance.readyPromise).toBeUndefined();
    });

    it('releases the hold when the restart fails', async () => {
      const harness = makeHarness();
      const instance = await restartingSession(harness);
      const failing = makeFakeAdapter();
      failing.spawn = vi.fn().mockRejectedValue(new Error('spawn failed'));
      mocks.createAdapter.mockImplementation(() => failing);

      await harness.manager.restartInstance(instance.id).catch(() => undefined);
      expect(instance.readyPromise).toBeUndefined();
    });

    it('leaves an init or wake that already holds input in place', async () => {
      const harness = makeHarness();
      const instance = await restartingSession(harness);
      const existing = new Promise<void>(() => undefined);
      instance.readyPromise = existing;
      const slow = makeFakeAdapter();
      slow.spawn = vi.fn().mockResolvedValue(1);
      mocks.createAdapter.mockImplementation(() => slow);

      await harness.manager.restartInstance(instance.id);
      expect(instance.readyPromise).toBe(existing);
    });
  });

  describe('restart account routing (2026-10-19: a restart re-pinned a known-limited account)', () => {
    async function codexSession(harness: ReturnType<typeof makeHarness>, supportsResume: boolean) {
      mocks.resolveCliType.mockResolvedValue('codex');
      mocks.createAdapter.mockImplementation(() => makeFakeAdapter());
      mocks.getProviderCapabilities.mockReturnValue({
        supportsResume,
        supportsForkSession: false,
        supportsNativeCompaction: true,
        supportsPermissionPrompts: false,
        supportsDeferPermission: false,
        selfManagedAutoCompaction: true,
      });
      const instance = await harness.manager.createInstance({ workingDirectory: '/tmp/project', provider: 'codex' });
      await instance.readyPromise;
      instance.providerSessionId = 'provider-thread-1';
      instance.sessionId = 'provider-thread-1';
      harness.adapters.delete(instance.id);
      return instance;
    }

    it('asks to move off a known-limited account only for the restart spawn', async () => {
      const harness = makeHarness();
      accountRouteCalls.length = 0;
      const instance = await codexSession(harness, true);
      expect(accountRouteCalls.some((call) => call.options['moveOffLimitedAccount'])).toBe(false);

      accountRouteCalls.length = 0;
      await harness.manager.restartInstance(instance.id);

      expect(instance.recoveryMethod).toBe('native');
      expect(accountRouteCalls.at(-1)?.options['moveOffLimitedAccount']).toBe(true);
    });

    it('asks for the move on the replay fallback after a restart', async () => {
      const harness = makeHarness();
      const instance = await codexSession(harness, false);
      // Something to replay: without a conversation the restart plan is a plain fresh start.
      instance.outputBuffer.push(
        { id: 'u1', type: 'user', content: 'keep going', timestamp: 1 },
        { id: 'a1', type: 'assistant', content: 'working on it', timestamp: 2 },
      );
      accountRouteCalls.length = 0;
      await harness.manager.restartInstance(instance.id);

      expect(accountRouteCalls.length).toBeGreaterThan(0);
      expect(accountRouteCalls.at(-1)?.options['moveOffLimitedAccount']).toBe(true);
    });

    it('starts a clean idle session when a provider without native resume has nothing to carry over', async () => {
      // The app used to send these restarts to the fresh-restart route itself; now
      // every restart comes here, so an empty session must restart, not fail.
      const harness = makeHarness();
      const instance = await codexSession(harness, false);

      const outcome = await harness.manager.restartInstance(instance.id);

      expect(outcome.success).toBe(true);
      expect(instance.recoveryMethod).toBe('fresh');
      expect(instance.status).toBe('idle');
    });

    it('keeps the conversation when a provider without native resume restarts', async () => {
      const harness = makeHarness();
      const instance = await codexSession(harness, false);
      instance.outputBuffer.push(
        { id: 'u1', type: 'user', content: 'finish the plans', timestamp: 1 },
        { id: 'a1', type: 'assistant', content: 'resuming the paused runs', timestamp: 2 },
      );

      const outcome = await harness.manager.restartInstance(instance.id);

      expect(outcome.success).toBe(true);
      expect(instance.recoveryMethod).toBe('replay');
      expect(instance.outputBuffer.map((message) => message.content))
        .toEqual(expect.arrayContaining(['finish the plans', 'resuming the paused runs']));
    });

    it('asks for the move on a fresh restart', async () => {
      const harness = makeHarness();
      const instance = await codexSession(harness, true);
      accountRouteCalls.length = 0;
      await harness.manager.restartFreshInstance(instance.id);

      expect(accountRouteCalls.length).toBeGreaterThan(0);
      expect(accountRouteCalls.at(-1)?.options['moveOffLimitedAccount']).toBe(true);
    });
  });

  it('keeps recovery identities redacted when the published replacement later restarts', async () => {
    const harness = makeHarness();
    const initialAdapter = makeFakeAdapter();
    const resumedAdapter = makeFakeAdapter();
    const cursor = 'restart-recovery-cursor-placeholder';
    const historyThreadId = 'restart-recovery-history-placeholder';
    mocks.resolveCliType.mockResolvedValue('codex');
    mocks.createAdapter
      .mockReturnValueOnce(initialAdapter)
      .mockReturnValueOnce(resumedAdapter);
    mocks.getProviderCapabilities.mockReturnValue({
      supportsResume: true,
      supportsForkSession: false,
      supportsNativeCompaction: true,
      supportsPermissionPrompts: false,
      supportsDeferPermission: false,
      selfManagedAutoCompaction: true,
    });
    const instance = await harness.manager.createInstance({
      workingDirectory: '/tmp/project',
      provider: 'codex',
      sessionId: cursor,
      historyThreadId,
      resume: true,
      metadata: { continuityRevival: true, reason: 'crash-recovery' },
    });
    await instance.readyPromise;
    instance.providerSessionId = cursor;
    mocks.loggerInfo.mockClear();

    await harness.manager.restartInstance(instance.id);

    const serializedLogs = JSON.stringify(mocks.loggerInfo.mock.calls);
    expect(serializedLogs).not.toContain(cursor);
    expect(serializedLogs).not.toContain(historyThreadId);
    expect(serializedLogs).toContain('recoverySession');
  });

  it('keeps the recovery cursor redacted when a later native wake falls back', async () => {
    const harness = makeHarness();
    const initialAdapter = makeFakeAdapter();
    const nativeWakeAdapter = makeFakeAdapter();
    const replayWakeAdapter = makeFakeAdapter();
    const cursor = 'wake-recovery-cursor-placeholder';
    replayWakeAdapter.spawn.mockRejectedValue(
      new Error(`fallback wake failed for ${cursor}`),
    );
    mocks.createAdapter
      .mockReturnValueOnce(initialAdapter)
      .mockReturnValueOnce(nativeWakeAdapter)
      .mockReturnValueOnce(replayWakeAdapter);
    mocks.continuityResumeSession.mockResolvedValue({
      instanceId: 'source-instance-placeholder',
      sessionId: cursor,
      historyThreadId: 'wake-history-placeholder',
      displayName: 'Recovered wake fixture',
      agentId: 'build',
      modelId: '',
      provider: 'claude',
      workingDirectory: '/tmp/project',
      conversationHistory: [{
        id: 'wake-user-message', role: 'user', content: 'fixture prompt', timestamp: 1,
      }],
      contextUsage: { used: 1, total: 200_000 },
      pendingTasks: [],
      environmentVariables: {},
      activeFiles: [],
      skillsLoaded: [],
      hooksActive: [],
    });
    const instance = await harness.manager.createInstance({
      workingDirectory: '/tmp/project',
      provider: 'claude',
      sessionId: cursor,
      resume: true,
      metadata: { continuityRevival: true, reason: 'crash-recovery' },
    });
    await instance.readyPromise;
    await harness.manager.hibernateInstance(instance.id);
    mocks.evaluateResumeHealth.mockResolvedValue('unrecoverable');
    mocks.loggerWarn.mockClear();
    mocks.loggerError.mockClear();

    await expect(harness.manager.wakeInstance(instance.id))
      .rejects.toThrow('Recovery instance wake failed');

    expect(mocks.continuityResumeSession).toHaveBeenCalledWith(instance.id, {
      restoreMessages: true,
      restoreContext: true,
    });
    expect(mocks.evaluateResumeHealth).toHaveBeenCalled();
    const serializedLogs = JSON.stringify([
      mocks.loggerWarn.mock.calls,
      mocks.loggerError.mock.calls,
    ]);
    expect(serializedLogs).not.toContain(cursor);
    expect(serializedLogs).toContain('recoverySession');
  });

  it('disarms the handlers that own a hold, not just the banner', async () => {
    // Round 8, 2026-08-30. Clearing the waitReason alone HID the hold while
    // leaving its background state armed: a `quota-park` keeps its resume timer
    // and durable automation, and a handler-registered `auth-required` keeps its
    // sign-in watch. Either fires `resendInput` later with the pre-restart
    // prompt — injecting a message into a session the user restarted to move on
    // from, with the one banner that hinted at it now removed.
    //
    // Round 9 rejected the first version of this test: it only spied on the two
    // methods, and configured NEITHER handler, so both calls were no-ops and it
    // would have passed against a gutted disarm. This version arms a REAL park
    // and a REAL auth block, then asserts the state is actually gone and the
    // scheduled resume cannot fire.
    const { getInstanceProviderLimitHandler } = await import('../instance-provider-limit-handler');
    const { getInstanceAuthRepairHandler } = await import('../instance-auth-repair-handler');
    const limitHandler = getInstanceProviderLimitHandler();
    const authHandler = getInstanceAuthRepairHandler();

    const resends: { instanceId: string; prompt: string }[] = [];
    // NOT cast to `never`. The previous version silenced the type error with a
    // cast and got the shape of BOTH callbacks wrong: `scheduleResume` must
    // return a bare canceller function (returning an object made `entry.cancel()`
    // throw inside `cancel()`, which restartInstance's try/catch swallowed — so
    // the disarm never ran while `isParked()` still read false), and
    // `resumeInstance` takes `(instanceId, opts)` (calling it with no arguments
    // could never resend, making the decisive assertion vacuous).
    let scheduledResume: ((instanceId: string) => void) | null = null;
    let cancelledSchedule = false;
    limitHandler.configure({
      isEnabled: () => true,
      setWaitReason: () => undefined,
      getQuotaSnapshot: () => null,
      refreshQuotaSnapshot: () => undefined,
      getWorkspaceCwd: () => '/tmp/project',
      isResumable: () => true,
      resendInput: (id: string, prompt: string) => { resends.push({ instanceId: id, prompt }); },
      scheduleResume: ({ resumeInstance }) => {
        scheduledResume = resumeInstance;
        return () => { cancelledSchedule = true; };
      },
    });
    // Not cast to `never` either — the same suppression that hid two wrong
    // callback shapes on the other handler.
    authHandler.configure({
      setWaitReason: () => undefined,
      revive: async (id: string) => id,
      resendInput: (id, turn) => { resends.push({ instanceId: id, prompt: turn.message }); },
      probeAuth: async () => 'unauthenticated' as const,
    });

    const harness = makeHarness();
    mocks.createAdapter.mockReturnValue(makeFakeAdapter());
    const instance = await harness.manager.createInstance({
      workingDirectory: '/tmp/project',
      provider: 'copilot',
      initialPrompt: 'go',
    });
    await instance.readyPromise;

    limitHandler.maybePark({
      instanceId: instance.id,
      provider: 'claude',
      resetAtHint: Date.now() + 3_600_000,
      reason: 'limit',
      resumePrompt: 'STALE PRE-RESTART PROMPT',
    } as never);
    const blockOutcome = await authHandler.maybeBlockOnAuth({
      instanceId: instance.id,
      provider: 'claude',
      reason: 'provider auth failure on turn',
      resumeTurn: { message: 'STALE PRE-RESTART PROMPT' },
      authoritative: false,
    });
    // Both preconditions asserted. Without the auth one, a `maybeBlockOnAuth`
    // that silently returned 'skipped' would make the `not-blocked` assertion
    // below pass while proving nothing.
    expect(blockOutcome, 'precondition: really blocked on auth').toBe('blocked');
    expect(authHandler.isBlocked(instance.id), 'precondition: really blocked').toBe(true);
    expect(limitHandler.isParked(instance.id), 'precondition: really parked').toBe(true);

    try {
      await harness.manager.restartInstance(instance.id);

      expect(limitHandler.isParked(instance.id), 'the park must be gone, not just hidden').toBe(false);
      expect(cancelledSchedule, 'the scheduled resume must actually be cancelled').toBe(true);
      await expect(authHandler.retryNow(instance.id)).resolves.toEqual({ status: 'not-blocked' });

      // The decisive assertion. Invoked the way production's own timer closure
      // invokes it — WITH the instance id — so it genuinely exercises the resend
      // path. Even if a timer or durable automation still fires after a restart,
      // the stale prompt must not be re-injected into the session.
      const fire = scheduledResume as ((instanceId: string) => void) | null;
      expect(fire, 'the resume callback must have been captured').not.toBeNull();
      fire?.(instance.id);
      expect(resends, 'a restarted session must never receive its pre-restart prompt').toEqual([]);
    } finally {
      // In a finally: an assertion above throwing would otherwise leave these
      // process-global singletons configured with this test's closures for
      // every later test in the file.
      limitHandler._resetForTesting();
      (authHandler.constructor as unknown as { _resetForTesting(): void })._resetForTesting();
    }
  });

  it('disarms a hold even when the restart itself FAILS', async () => {
    // Round 11, 2026-08-30. The disarm sat after the `if (!result.success)`
    // early return, so a failed restart left the park's timer and durable
    // automation armed. The session lands in `error`, and the timer later
    // resends the pre-restart prompt into that broken session — the same harm
    // the success-path fix removed, reachable whenever recovery fails for an
    // unrelated reason (CLI missing, spawn error).
    const { getInstanceProviderLimitHandler } = await import('../instance-provider-limit-handler');
    const limitHandler = getInstanceProviderLimitHandler();

    const resends: { instanceId: string; prompt: string }[] = [];
    let scheduledResume: ((instanceId: string) => void) | null = null;
    limitHandler.configure({
      isEnabled: () => true,
      setWaitReason: () => undefined,
      getQuotaSnapshot: () => null,
      refreshQuotaSnapshot: () => undefined,
      getWorkspaceCwd: () => '/tmp/project',
      isResumable: () => true,
      resendInput: (id: string, prompt: string) => { resends.push({ instanceId: id, prompt }); },
      scheduleResume: ({ resumeInstance }) => {
        scheduledResume = resumeInstance;
        return () => undefined;
      },
    });

    const harness = makeHarness();
    mocks.createAdapter.mockReturnValue(makeFakeAdapter());
    const instance = await harness.manager.createInstance({
      workingDirectory: '/tmp/project',
      provider: 'copilot',
      initialPrompt: 'go',
    });
    await instance.readyPromise;

    limitHandler.maybePark({
      instanceId: instance.id,
      provider: 'claude',
      resetAtHint: Date.now() + 3_600_000,
      reason: 'limit',
      resumePrompt: 'STALE PRE-RESTART PROMPT',
    });
    expect(limitHandler.isParked(instance.id), 'precondition: really parked').toBe(true);

    try {
      // Make the restart's own recovery fail.
      mocks.createAdapter.mockImplementation(() => {
        throw new Error('ENOENT: cli not found');
      });
      // A missing CLI throws out of recovery rather than returning a failure
      // result, so accept either shape — both leave the session unusable.
      const outcome = await harness.manager
        .restartInstance(instance.id)
        .catch((error: unknown) => ({ success: false as const, error }));
      expect(outcome.success, 'precondition: the restart must actually fail').toBe(false);

      expect(limitHandler.isParked(instance.id), 'a FAILED restart must still disarm').toBe(false);
      const fire = scheduledResume as ((instanceId: string) => void) | null;
      fire?.(instance.id);
      expect(resends, 'a broken session must never receive its pre-restart prompt').toEqual([]);
    } finally {
      limitHandler._resetForTesting();
    }
  });

  it('does not touch the shared provider-limit gate when nothing was parked', async () => {
    // Round 12, 2026-08-30. `cancel()` is NOT a no-op for an unparked instance:
    // it also clears the durable known-limit gate, which the ledger keys by
    // PROVIDER/MODEL, not by instance. Calling it unconditionally from the
    // restart `finally` meant restarting ANY session wiped the "this provider is
    // rate-limited" gate for every other session on that provider — letting the
    // next turn sail into the limit, and letting failover pick a provider that
    // is still throttled.
    const { getInstanceProviderLimitHandler } = await import('../instance-provider-limit-handler');
    const limitHandler = getInstanceProviderLimitHandler();
    const cancelSpy = vi.spyOn(limitHandler, 'cancel');

    const harness = makeHarness();
    mocks.createAdapter.mockReturnValue(makeFakeAdapter());
    const instance = await harness.manager.createInstance({
      workingDirectory: '/tmp/project',
      provider: 'copilot',
      initialPrompt: 'go',
    });
    await instance.readyPromise;
    expect(limitHandler.isParked(instance.id), 'precondition: NOT parked').toBe(false);

    try {
      await harness.manager.restartInstance(instance.id);
      expect(cancelSpy, 'an unparked restart must not reach cancel() at all').not.toHaveBeenCalled();
    } finally {
      cancelSpy.mockRestore();
      limitHandler._resetForTesting();
    }
  });

  it('clears any hold when a restart succeeds', async () => {
    // Round 7, 2026-08-30. `queueUpdate`'s waitReason parameter treats
    // `undefined` as "preserve", and restartInstance passed nothing — so a
    // session parked on a Copilot routing failure came back fully healthy while
    // still showing a "signed out of copilot" banner it could never shed.
    const harness = makeHarness();
    mocks.createAdapter.mockReturnValue(makeFakeAdapter());

    const instance = await harness.manager.createInstance({
      workingDirectory: '/tmp/project',
      provider: 'copilot',
      initialPrompt: 'go',
    });
    await instance.readyPromise;
    (harness.deps.queueUpdate as ReturnType<typeof vi.fn>).mockClear();

    await harness.manager.restartInstance(instance.id);

    // waitReason is the 11th positional argument; `null` clears it.
    const calls = (harness.deps.queueUpdate as ReturnType<typeof vi.fn>).mock.calls;
    const cleared = calls.some((args: unknown[]) => args[10] === null);
    expect(cleared, 'a successful restart must clear the hold, not preserve it').toBe(true);
  });

  it('passes local-model runtime targets to adapter creation with resolved remote execution', async () => {
    const harness = makeHarness();
    const adapter = makeFakeAdapter();
    mocks.createAdapter.mockReturnValue(adapter);
    const runtimeTarget = {
      kind: 'local-model' as const,
      source: 'worker-node' as const,
      selectorId: 'lm://worker-node/node-win/ollama/ollama/qwen',
      nodeId: 'node-win',
      nodeName: 'windows-pc',
      endpointProvider: 'ollama' as const,
      endpointId: 'ollama',
      modelId: 'qwen',
    };
    mocks.localModelInventory.push({
      selectorId: runtimeTarget.selectorId,
      source: 'worker-node',
      nodeId: 'node-win',
      nodeName: 'windows-pc',
      endpointProvider: 'ollama',
      endpointId: 'ollama',
      modelId: 'qwen',
      healthy: true,
    });

    const instance = await harness.manager.createInstance({
      workingDirectory: '/tmp/project',
      provider: 'claude',
      modelRuntimeTarget: runtimeTarget,
    });
    await instance.readyPromise;

    expect(instance.executionLocation).toEqual({ type: 'remote', nodeId: 'node-win' });
    expect(instance.currentModel).toBe('qwen');
    expect(instance.runtimeSummary).toMatchObject({
      kind: 'local-model',
      label: 'qwen on windows-pc',
      nodeId: 'node-win',
      nodeName: 'windows-pc',
    });
    expect(mocks.createAdapter).toHaveBeenCalledWith(
      expect.objectContaining({
        cliType: 'claude',
        executionLocation: { type: 'remote', nodeId: 'node-win' },
        options: expect.objectContaining({
          model: 'qwen',
          modelRuntimeTarget: runtimeTarget,
        }),
      }),
    );
  });

  it('fails local-model launches clearly when the selected worker model is no longer healthy', async () => {
    const harness = makeHarness();
    mocks.createAdapter.mockReturnValue(makeFakeAdapter());
    const runtimeTarget = {
      kind: 'local-model' as const,
      source: 'worker-node' as const,
      selectorId: 'lm://worker-node/node-win/ollama/ollama/qwen',
      nodeId: 'node-win',
      nodeName: 'windows-pc',
      endpointProvider: 'ollama' as const,
      endpointId: 'ollama',
      modelId: 'qwen',
    };

    const instance = await harness.manager.createInstance({
      workingDirectory: '/tmp/project',
      provider: 'claude',
      modelRuntimeTarget: runtimeTarget,
    });

    await expect(instance.readyPromise).rejects.toThrow(
      'qwen is no longer available on windows-pc. Pick another model or start the endpoint on that worker.',
    );
    expect(mocks.createAdapter).not.toHaveBeenCalled();
  });

  it('refreshes local-model inventory before launch and blocks a disappeared model', async () => {
    const harness = makeHarness();
    mocks.createAdapter.mockReturnValue(makeFakeAdapter());
    const runtimeTarget = {
      kind: 'local-model' as const,
      source: 'worker-node' as const,
      selectorId: 'lm://worker-node/node-win/ollama/ollama/qwen',
      nodeId: 'node-win',
      nodeName: 'windows-pc',
      endpointProvider: 'ollama' as const,
      endpointId: 'ollama',
      modelId: 'qwen',
    };
    mocks.localModelInventory.push({
      selectorId: runtimeTarget.selectorId,
      source: 'worker-node',
      nodeId: 'node-win',
      nodeName: 'windows-pc',
      endpointProvider: 'ollama',
      endpointId: 'ollama',
      modelId: 'qwen',
      healthy: true,
    });
    mocks.localModelRefresh.mockImplementation(async () => {
      mocks.localModelInventory.length = 0;
      return mocks.localModelInventory;
    });

    const instance = await harness.manager.createInstance({
      workingDirectory: '/tmp/project',
      provider: 'claude',
      modelRuntimeTarget: runtimeTarget,
    });

    await expect(instance.readyPromise).rejects.toThrow(
      'qwen is no longer available on windows-pc. Pick another model or start the endpoint on that worker.',
    );
    expect(mocks.localModelRefresh).toHaveBeenCalledOnce();
    expect(mocks.createAdapter).not.toHaveBeenCalled();
  });

  it('does not terminate the current adapter when a local-model change target is unavailable', async () => {
    const harness = makeHarness();
    const adapter = makeFakeAdapter();
    mocks.createAdapter.mockReturnValue(adapter);
    const instance = await harness.manager.createInstance({
      workingDirectory: '/tmp/project',
      provider: 'claude',
    });
    await instance.readyPromise;
    adapter.terminate.mockClear();
    mocks.createAdapter.mockClear();
    const runtimeTarget = {
      kind: 'local-model' as const,
      source: 'worker-node' as const,
      selectorId: 'lm://worker-node/node-win/ollama/ollama/qwen',
      nodeId: 'node-win',
      nodeName: 'windows-pc',
      endpointProvider: 'ollama' as const,
      endpointId: 'ollama',
      modelId: 'qwen',
    };

    await expect(
      harness.manager.changeModel(instance.id, runtimeTarget.modelId, undefined, runtimeTarget),
    ).rejects.toThrow(
      'qwen is no longer available on windows-pc. Pick another model or start the endpoint on that worker.',
    );

    expect(adapter.terminate).not.toHaveBeenCalled();
    expect(harness.adapters.get(instance.id)).toBe(adapter);
    expect(mocks.createAdapter).not.toHaveBeenCalled();
    expect(instance.currentModel).not.toBe('qwen');
  });

  it('does not terminate the current adapter when a this-device local-model target is unavailable', async () => {
    const harness = makeHarness();
    const adapter = makeFakeAdapter();
    mocks.createAdapter.mockReturnValue(adapter);
    const instance = await harness.manager.createInstance({
      workingDirectory: '/tmp/project',
      provider: 'claude',
    });
    await instance.readyPromise;
    adapter.terminate.mockClear();
    mocks.createAdapter.mockClear();
    const runtimeTarget = {
      kind: 'local-model' as const,
      source: 'this-device' as const,
      selectorId: 'lm://this-device/ollama/ollama/qwen',
      endpointProvider: 'ollama' as const,
      endpointId: 'ollama',
      modelId: 'qwen',
    };

    await expect(
      harness.manager.changeModel(instance.id, runtimeTarget.modelId, undefined, runtimeTarget),
    ).rejects.toThrow(
      'qwen is no longer available on this device. Pick another model or start the endpoint on this device.',
    );

    expect(adapter.terminate).not.toHaveBeenCalled();
    expect(harness.adapters.get(instance.id)).toBe(adapter);
    expect(mocks.createAdapter).not.toHaveBeenCalled();
    expect(instance.currentModel).not.toBe('qwen');
  });
});
