/**
 * Tests for instance IPC handlers
 *
 * Strategy: mock `electron` to capture ipcMain.handle registrations, then
 * invoke the captured handlers directly to test validation + delegation logic
 * without spawning an Electron process.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IpcRenderer } from 'electron';
import { createInstanceDomain } from '../../../../preload/domains/instance.preload';
import type { IpcResponse } from '../../../../shared/types/ipc.types';
import type { InstanceManager } from '../../../instance/instance-manager';
import type { WindowManager } from '../../../window-manager';
import { getInterruptedContextQueue, InterruptedContextQueue } from '../../../instance/instance-interrupted-context';

// ============================================================
// 1. Mock electron BEFORE any import that would pull it in
// ============================================================

type IpcHandler = (event: unknown, payload?: unknown) => Promise<unknown>;
const handlers = new Map<string, IpcHandler>();

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, handler: IpcHandler) => {
      handlers.set(channel, handler);
    }),
  },
  app: { getPath: () => '/tmp/test' },
}));

// ============================================================
// 2. Mock the logger (avoids fs / Electron app.getPath usage)
// ============================================================

const mockHeldDecisionWarn = vi.hoisted(() => vi.fn());
const mailWait = vi.hoisted(() => ({ conversationEnded: vi.fn() }));
vi.mock('../../../instance/instance-continuation-runtime', async (original) => ({ ...await original<object>(), getActiveMailWait: () => mailWait }));
vi.mock('../../../logging/logger', () => ({
  getLogger: () => ({
    info: vi.fn(),
    warn: mockHeldDecisionWarn,
    debug: vi.fn(),
    error: vi.fn(),
  }),
}));

// ============================================================
// 3. Mock settings manager (avoids ElectronStore / Electron)
// ============================================================

const mockSettingsGet = vi.fn().mockReturnValue(undefined);
const mockClearPrompt = vi.fn();
const mockGrant = vi.fn();
const mockPauseIsPaused = vi.fn(() => false);

vi.mock('../../../core/config/settings-manager', () => ({
  getSettingsManager: () => ({
    get: mockSettingsGet,
    getAll: vi.fn().mockReturnValue({
      maxTotalInstances: 10,
      maxChildrenPerParent: 5,
      allowNestedOrchestration: false,
    }),
  }),
}));

// ============================================================
// 3b. Mock command-manager (avoids transitive ElectronStore init)
// ============================================================

vi.mock('../../../commands/command-manager', () => ({
  getCommandManager: () => ({
    executeCommand: vi.fn(),
    getCommands: vi.fn().mockReturnValue([]),
  }),
  CommandManager: vi.fn(),
}));

vi.mock('../../../remote/observer-server', () => ({
  getRemoteObserverServer: () => ({
    clearPrompt: mockClearPrompt,
  }),
}));

vi.mock('../../../security/self-permission-granter', () => ({
  getSelfPermissionGranter: () => ({
    grant: mockGrant,
  }),
}));

vi.mock('../../../pause/pause-coordinator', () => ({
  getPauseCoordinator: () => ({
    isPaused: mockPauseIsPaused,
  }),
}));

// ============================================================
// 4. Import SUT + helpers (after mocks are registered)
// ============================================================

import { registerInstanceHandlers } from '../instance-handlers';
import { IPC_CHANNELS } from '../../../../shared/types/ipc.types';

// ============================================================
// 5. Helper: cast handler result to IpcResponse
// ============================================================

/** Invoke a registered handler and return the result as IpcResponse. */
async function invoke(
  channel: string,
  payload?: unknown
): Promise<IpcResponse<Record<string, unknown>>> {
  const handler = handlers.get(channel);
  if (!handler) throw new Error(`No handler registered for channel: ${channel}`);
  return handler({} /* event */, payload) as Promise<IpcResponse<Record<string, unknown>>>;
}

// ============================================================
// 6. Mock InstanceManager / WindowManager factories
// ============================================================

function makeMockInstanceManager(): InstanceManager {
  const orchestration = {
    respondToUserAction: vi.fn(),
    getPendingUserActions: vi.fn().mockReturnValue([]),
    getPendingUserActionsForInstance: vi.fn().mockReturnValue([]),
  };

  return {
    createInstance: vi.fn(),
    getInstance: vi.fn(),
    setComputerUseMode: vi.fn(),
    getAllInstancesForIpc: vi.fn(),
    getAllInstances: vi.fn(() => []),
    terminateInstance: vi.fn(),
    terminateAllInstances: vi.fn(),
    sendInput: vi.fn(),
    steerInput: vi.fn(),
    interruptInstance: vi.fn(),
    restartInstance: vi.fn(),
    restartFreshInstance: vi.fn(),
    renameInstance: vi.fn(),
    changeAgentMode: vi.fn(),
    toggleYoloMode: vi.fn(),
    requestYoloModeToggle: vi.fn(),
    setYoloMode: vi.fn(),
    changeModel: vi.fn(),
    requestModelChange: vi.fn(),
    serializeForIpc: vi.fn((inst: unknown) => inst as Record<string, unknown>),
    getOrchestrationHandler: vi.fn().mockReturnValue(orchestration),
    sendInputResponse: vi.fn(),
    // The receipt for a reply is covered in input-required-respond.spec.ts; here it only has to exist.
    getRequestReceipts: vi.fn(() => ({ beginReply: vi.fn(() => ({ commit: vi.fn(), abort: vi.fn() })) })),
    resumeAfterDeferredPermission: vi.fn(),
    respawnAfterUnexpectedExit: vi.fn(),
    emitSystemMessage: vi.fn(),
    clearPendingInputRequiredPermission: vi.fn(),
    recordInputRequiredPermissionDecision: vi.fn(),
    isPendingInputRequiredPermission: vi.fn().mockReturnValue(true),
  } as unknown as InstanceManager;
}

function makeMockWindowManager(): WindowManager {
  return {} as unknown as WindowManager;
}

// ============================================================
// 7. Tests
// ============================================================

describe('instance-handlers', () => {
  let mockInstanceManager: InstanceManager;

  beforeEach(() => {
    handlers.clear();
    vi.clearAllMocks();
    mockSettingsGet.mockReturnValue(undefined);
    mockGrant.mockReset();
    mockClearPrompt.mockReset();
    mockPauseIsPaused.mockReturnValue(false);

    mockInstanceManager = makeMockInstanceManager();

    registerInstanceHandlers({
      instanceManager: mockInstanceManager,
      windowManager: makeMockWindowManager(),
    });
  });

  describe('INSTANCE_SET_COMPUTER_USE_MODE', () => {
    it('sets the live override once and records the user decision', async () => {
      const instance = { id: 'instance-1', status: 'idle', computerUseMode: 'trusted' };
      vi.mocked(mockInstanceManager.getInstance).mockReturnValue(instance as never);
      vi.mocked(mockInstanceManager.setComputerUseMode).mockReturnValue({
        ...instance,
        computerUseMode: 'unrestricted',
      } as never);
      const recordComputerUseModeChange = vi.fn().mockResolvedValue(undefined);
      handlers.clear();
      registerInstanceHandlers({
        instanceManager: mockInstanceManager,
        windowManager: makeMockWindowManager(),
        recordComputerUseModeChange,
      });

      const response = await invoke(IPC_CHANNELS.INSTANCE_SET_COMPUTER_USE_MODE, {
        instanceId: 'instance-1',
        mode: 'unrestricted',
        ipcAuthToken: 'preload-stamped-token',
      });

      expect(response.success).toBe(true);
      expect(mockInstanceManager.setComputerUseMode).toHaveBeenCalledOnce();
      expect(mockInstanceManager.setComputerUseMode).toHaveBeenCalledWith(
        'instance-1',
        'unrestricted',
      );
      expect(recordComputerUseModeChange).toHaveBeenCalledWith(
        'instance-1',
        'trusted',
        'unrestricted',
      );
    });

    it('maps null to clearing the live override', async () => {
      const instance = { id: 'instance-1', status: 'idle', computerUseMode: 'guarded' };
      vi.mocked(mockInstanceManager.getInstance).mockReturnValue(instance as never);
      vi.mocked(mockInstanceManager.setComputerUseMode).mockReturnValue({
        ...instance,
        computerUseMode: undefined,
      } as never);
      handlers.clear();
      registerInstanceHandlers({
        instanceManager: mockInstanceManager,
        windowManager: makeMockWindowManager(),
        recordComputerUseModeChange: vi.fn().mockResolvedValue(undefined),
      });

      const response = await invoke(IPC_CHANNELS.INSTANCE_SET_COMPUTER_USE_MODE, {
        instanceId: 'instance-1',
        mode: null,
      });

      expect(response.success).toBe(true);
      expect(mockInstanceManager.setComputerUseMode).toHaveBeenCalledWith('instance-1', undefined);
    });

    it('rejects invalid modes before touching the instance manager', async () => {
      const response = await invoke(IPC_CHANNELS.INSTANCE_SET_COMPUTER_USE_MODE, {
        instanceId: 'instance-1',
        mode: 'dangerously-unbounded',
      });

      expect(response.success).toBe(false);
      expect(response.error?.code).toBe('VALIDATION_FAILED');
      expect(mockInstanceManager.setComputerUseMode).not.toHaveBeenCalled();
    });

    it('returns a structured error when the instance no longer exists', async () => {
      const response = await invoke(IPC_CHANNELS.INSTANCE_SET_COMPUTER_USE_MODE, {
        instanceId: 'missing-instance',
        mode: 'guarded',
      });

      expect(response.success).toBe(false);
      expect(response.error).toMatchObject({
        code: 'SET_COMPUTER_USE_MODE_FAILED',
        message: 'Instance missing-instance not found',
      });
    });

    it('does not activate an override when its required audit write fails', async () => {
      vi.mocked(mockInstanceManager.getInstance).mockReturnValue({
        id: 'instance-1',
        status: 'idle',
        computerUseMode: undefined,
      } as never);
      const recordComputerUseModeChange = vi.fn().mockRejectedValue(new Error('audit unavailable'));
      handlers.clear();
      registerInstanceHandlers({
        instanceManager: mockInstanceManager,
        windowManager: makeMockWindowManager(),
        recordComputerUseModeChange,
      });

      const response = await invoke(IPC_CHANNELS.INSTANCE_SET_COMPUTER_USE_MODE, {
        instanceId: 'instance-1',
        mode: 'unrestricted',
      });

      expect(response.success).toBe(false);
      expect(response.error?.message).toBe('audit unavailable');
      expect(mockInstanceManager.setComputerUseMode).not.toHaveBeenCalled();
    });

    it('rejects a non-string preload token as an invalid strict payload', async () => {
      const response = await invoke(IPC_CHANNELS.INSTANCE_SET_COMPUTER_USE_MODE, {
        instanceId: 'instance-1',
        mode: 'trusted',
        ipcAuthToken: 123,
      });

      expect(response.success).toBe(false);
      expect(response.error?.code).toBe('VALIDATION_FAILED');
      expect(mockInstanceManager.setComputerUseMode).not.toHaveBeenCalled();
    });

    it('rejects an untrusted renderer before validation or mutation', async () => {
      const ensureTrustedSender = vi.fn().mockReturnValue({
        success: false,
        error: { code: 'IPC_TRUST_FAILED', message: 'Untrusted sender', timestamp: 1 },
      });
      handlers.clear();
      registerInstanceHandlers({
        instanceManager: mockInstanceManager,
        windowManager: makeMockWindowManager(),
        ensureTrustedSender,
      });

      const response = await invoke(IPC_CHANNELS.INSTANCE_SET_COMPUTER_USE_MODE, {
        instanceId: 'instance-1',
        mode: 'unrestricted',
      });

      expect(response.success).toBe(false);
      expect(response.error?.code).toBe('IPC_TRUST_FAILED');
      expect(mockInstanceManager.setComputerUseMode).not.toHaveBeenCalled();
    });
  });

  // ----------------------------------------------------------
  // INSTANCE_CREATE
  // ----------------------------------------------------------

  describe('INSTANCE_CREATE', () => {
    it('validates payload with Zod schema on INSTANCE_CREATE', async () => {
      const fakeInstance = { id: 'inst-1', communicationTokens: new Map() };
      vi.mocked(mockInstanceManager.createInstance).mockResolvedValue(
        fakeInstance as unknown as Awaited<ReturnType<typeof mockInstanceManager.createInstance>>
      );

      const result = await invoke(IPC_CHANNELS.INSTANCE_CREATE, {
        workingDirectory: '/home/user/project',
      });

      expect(result.success).toBe(true);
      expect(mockInstanceManager.createInstance).toHaveBeenCalledOnce();
    });

    it('rejects invalid payload for INSTANCE_CREATE with structured error', async () => {
      // Missing required workingDirectory field
      const result = await invoke(IPC_CHANNELS.INSTANCE_CREATE, { sessionId: 'abc' });

      expect(result.success).toBe(false);
      expect(result.error).toBeDefined();
      expect(result.error?.code).toBe('CREATE_FAILED');
      expect(typeof result.error?.message).toBe('string');
      // createInstance should never have been called
      expect(mockInstanceManager.createInstance).not.toHaveBeenCalled();
    });

    it('creates instance on valid INSTANCE_CREATE and returns serialized data', async () => {
      const fakeInstance = {
        id: 'inst-42',
        displayName: 'My Agent',
        communicationTokens: new Map([['token-key', 'token-value']]),
      };
      vi.mocked(mockInstanceManager.createInstance).mockResolvedValue(
        fakeInstance as unknown as Awaited<ReturnType<typeof mockInstanceManager.createInstance>>
      );

      const result = await invoke(IPC_CHANNELS.INSTANCE_CREATE, {
        workingDirectory: '/projects/my-app',
        displayName: 'My Agent',
        initialPrompt: 'Hello Claude',
      });

      expect(result.success).toBe(true);
      expect(result.data).toBeDefined();
      expect(result.data?.['id']).toBe('inst-42');
      // communicationTokens Map should be serialized to plain object
      expect(result.data?.['communicationTokens']).toEqual({ 'token-key': 'token-value' });
    });

    it('forwards bare mode from INSTANCE_CREATE payloads', async () => {
      const fakeInstance = { id: 'inst-bare', communicationTokens: undefined };
      vi.mocked(mockInstanceManager.createInstance).mockResolvedValue(
        fakeInstance as unknown as Awaited<ReturnType<typeof mockInstanceManager.createInstance>>
      );

      await invoke(IPC_CHANNELS.INSTANCE_CREATE, {
        workingDirectory: '/projects/my-app',
        provider: 'claude',
        bareMode: true,
      });

      expect(mockInstanceManager.createInstance).toHaveBeenCalledWith(
        expect.objectContaining({ bareMode: true }),
      );
    });

    it('forwards a per-session fence-off choice from INSTANCE_CREATE payloads', async () => {
      const fakeInstance = { id: 'inst-unfenced', communicationTokens: undefined };
      vi.mocked(mockInstanceManager.createInstance).mockResolvedValue(
        fakeInstance as unknown as Awaited<ReturnType<typeof mockInstanceManager.createInstance>>
      );

      await invoke(IPC_CHANNELS.INSTANCE_CREATE, {
        workingDirectory: '/projects/my-app',
        provider: 'claude',
        signalFence: false,
      });

      expect(mockInstanceManager.createInstance).toHaveBeenCalledWith(
        expect.objectContaining({ signalFence: false }),
      );
    });

    it('forwards reasoning effort from INSTANCE_CREATE payloads', async () => {
      // This hop was the bug: the payload schema had no `reasoningEffort`, so
      // the picker's choice could never reach a new session.
      const fakeInstance = { id: 'inst-effort', communicationTokens: undefined };
      vi.mocked(mockInstanceManager.createInstance).mockResolvedValue(
        fakeInstance as unknown as Awaited<ReturnType<typeof mockInstanceManager.createInstance>>
      );

      await invoke(IPC_CHANNELS.INSTANCE_CREATE, {
        workingDirectory: '/projects/my-app',
        provider: 'codex',
        reasoningEffort: 'xhigh',
      });

      expect(mockInstanceManager.createInstance).toHaveBeenCalledWith(
        expect.objectContaining({ reasoningEffort: 'xhigh' }),
      );
    });

    it('forwards an explicit provider-decide (null) reasoning effort unchanged', async () => {
      // `null` is the picker's "let the provider decide" row. Collapsing it to
      // undefined here would silently re-apply the app default.
      const fakeInstance = { id: 'inst-effort-null', communicationTokens: undefined };
      vi.mocked(mockInstanceManager.createInstance).mockResolvedValue(
        fakeInstance as unknown as Awaited<ReturnType<typeof mockInstanceManager.createInstance>>
      );

      await invoke(IPC_CHANNELS.INSTANCE_CREATE, {
        workingDirectory: '/projects/my-app',
        provider: 'codex',
        reasoningEffort: null,
      });

      expect(mockInstanceManager.createInstance).toHaveBeenCalledWith(
        expect.objectContaining({ reasoningEffort: null }),
      );
    });

    it('forwards reasoning effort from create-with-message payloads', async () => {
      const fakeInstance = { id: 'inst-effort-msg', communicationTokens: undefined };
      vi.mocked(mockInstanceManager.createInstance).mockResolvedValue(
        fakeInstance as unknown as Awaited<ReturnType<typeof mockInstanceManager.createInstance>>
      );

      await invoke(IPC_CHANNELS.INSTANCE_CREATE_WITH_MESSAGE, {
        workingDirectory: '/projects/my-app',
        message: 'Ship it',
        provider: 'codex',
        reasoningEffort: 'high',
      });

      expect(mockInstanceManager.createInstance).toHaveBeenCalledWith(
        expect.objectContaining({ reasoningEffort: 'high' }),
      );
    });

    it('forwards local-model runtime targets from INSTANCE_CREATE payloads', async () => {
      const fakeInstance = { id: 'inst-local-model', communicationTokens: undefined };
      const modelRuntimeTarget = {
        kind: 'local-model' as const,
        source: 'worker-node' as const,
        selectorId: 'lm://worker-node/node-win/ollama/ollama/qwen',
        nodeId: 'node-win',
        endpointProvider: 'ollama' as const,
        endpointId: 'ollama',
        modelId: 'qwen',
      };
      vi.mocked(mockInstanceManager.createInstance).mockResolvedValue(
        fakeInstance as unknown as Awaited<ReturnType<typeof mockInstanceManager.createInstance>>
      );

      await invoke(IPC_CHANNELS.INSTANCE_CREATE, {
        workingDirectory: '/projects/my-app',
        provider: 'auto',
        modelRuntimeTarget,
      });

      expect(mockInstanceManager.createInstance).toHaveBeenCalledWith(
        expect.objectContaining({ modelRuntimeTarget }),
      );
    });

    it('falls back to process.cwd() when workingDirectory is "."', async () => {
      const fakeInstance = { id: 'inst-cwd', communicationTokens: undefined };
      vi.mocked(mockInstanceManager.createInstance).mockResolvedValue(
        fakeInstance as unknown as Awaited<ReturnType<typeof mockInstanceManager.createInstance>>
      );

      await invoke(IPC_CHANNELS.INSTANCE_CREATE, { workingDirectory: '.' });

      expect(mockInstanceManager.createInstance).toHaveBeenCalledOnce();
      const callArg = vi.mocked(mockInstanceManager.createInstance).mock.calls[0][0];
      expect(callArg.workingDirectory).toBe(process.cwd());
    });

    it('uses defaultWorkingDirectory from settings when payload uses "."', async () => {
      mockSettingsGet.mockReturnValue('/settings/default/dir');
      const fakeInstance = { id: 'inst-settings', communicationTokens: undefined };
      vi.mocked(mockInstanceManager.createInstance).mockResolvedValue(
        fakeInstance as unknown as Awaited<ReturnType<typeof mockInstanceManager.createInstance>>
      );

      await invoke(IPC_CHANNELS.INSTANCE_CREATE, { workingDirectory: '.' });

      const callArg = vi.mocked(mockInstanceManager.createInstance).mock.calls[0][0];
      expect(callArg.workingDirectory).toBe('/settings/default/dir');
    });

    it('propagates instanceManager errors as { success: false, error }', async () => {
      vi.mocked(mockInstanceManager.createInstance).mockRejectedValue(new Error('Disk full'));

      const result = await invoke(IPC_CHANNELS.INSTANCE_CREATE, { workingDirectory: '/tmp' });

      expect(result.success).toBe(false);
      expect(result.error?.code).toBe('CREATE_FAILED');
      expect(result.error?.message).toBe('Disk full');
    });
  });

  // ----------------------------------------------------------
  // INSTANCE_CREATE_WITH_MESSAGE
  // ----------------------------------------------------------

  describe('INSTANCE_CREATE_WITH_MESSAGE', () => {
    it('strips non-cloneable lifecycle fields from create-with-message responses', async () => {
      const fakeInstance = {
        id: 'inst-with-message',
        displayName: 'With Message',
        communicationTokens: new Map([['token-key', 'token-value']]),
        readyPromise: Promise.resolve(),
        respawnPromise: Promise.resolve(),
        abortController: new AbortController(),
      };
      vi.mocked(mockInstanceManager.createInstance).mockResolvedValue(
        fakeInstance as unknown as Awaited<ReturnType<typeof mockInstanceManager.createInstance>>
      );

      const result = await invoke(IPC_CHANNELS.INSTANCE_CREATE_WITH_MESSAGE, {
        workingDirectory: '/projects/my-app',
        message: 'Hello Claude',
      });

      expect(result.success).toBe(true);
      expect(result.data?.['id']).toBe('inst-with-message');
      expect(result.data?.['communicationTokens']).toEqual({ 'token-key': 'token-value' });
      expect(result.data).not.toHaveProperty('readyPromise');
      expect(result.data).not.toHaveProperty('respawnPromise');
      expect(result.data).not.toHaveProperty('abortController');
    });

    it('forwards bare mode from create-with-message payloads', async () => {
      const fakeInstance = { id: 'inst-with-message-bare', communicationTokens: undefined };
      vi.mocked(mockInstanceManager.createInstance).mockResolvedValue(
        fakeInstance as unknown as Awaited<ReturnType<typeof mockInstanceManager.createInstance>>
      );

      await invoke(IPC_CHANNELS.INSTANCE_CREATE_WITH_MESSAGE, {
        workingDirectory: '/projects/my-app',
        message: 'Hello Claude',
        provider: 'claude',
        bareMode: true,
      });

      expect(mockInstanceManager.createInstance).toHaveBeenCalledWith(
        expect.objectContaining({ bareMode: true }),
      );
    });

    it('forwards yolo mode from create-with-message payloads', async () => {
      const fakeInstance = { id: 'inst-with-message-yolo', communicationTokens: undefined };
      vi.mocked(mockInstanceManager.createInstance).mockResolvedValue(
        fakeInstance as unknown as Awaited<ReturnType<typeof mockInstanceManager.createInstance>>
      );

      await invoke(IPC_CHANNELS.INSTANCE_CREATE_WITH_MESSAGE, {
        workingDirectory: '/projects/my-app',
        message: 'Delete the stale copy',
        provider: 'codex',
        yoloMode: true,
      });

      expect(mockInstanceManager.createInstance).toHaveBeenCalledWith(
        expect.objectContaining({ yoloMode: true }),
      );
    });

    it('forwards local-model runtime targets from create-with-message payloads', async () => {
      const fakeInstance = { id: 'inst-with-message-local-model', communicationTokens: undefined };
      const modelRuntimeTarget = {
        kind: 'local-model' as const,
        source: 'worker-node' as const,
        selectorId: 'lm://worker-node/node-win/ollama/ollama/qwen',
        nodeId: 'node-win',
        endpointProvider: 'ollama' as const,
        endpointId: 'ollama',
        modelId: 'qwen',
      };
      vi.mocked(mockInstanceManager.createInstance).mockResolvedValue(
        fakeInstance as unknown as Awaited<ReturnType<typeof mockInstanceManager.createInstance>>
      );

      await invoke(IPC_CHANNELS.INSTANCE_CREATE_WITH_MESSAGE, {
        workingDirectory: '/projects/my-app',
        message: 'hello',
        provider: 'auto',
        modelRuntimeTarget,
      });

      expect(mockInstanceManager.createInstance).toHaveBeenCalledWith(
        expect.objectContaining({ modelRuntimeTarget }),
      );
    });
  });

  // ----------------------------------------------------------
  // INSTANCE_CHANGE_MODEL
  // ----------------------------------------------------------

  describe('INSTANCE_CHANGE_MODEL', () => {
    it('forwards local-model runtime targets from change-model payloads', async () => {
      const fakeInstance = { id: 'inst-local-model-change', communicationTokens: undefined };
      const modelRuntimeTarget = {
        kind: 'local-model' as const,
        source: 'worker-node' as const,
        selectorId: 'lm://worker-node/node-win/ollama/ollama/qwen',
        nodeId: 'node-win',
        endpointProvider: 'ollama' as const,
        endpointId: 'ollama',
        modelId: 'qwen',
      };
      vi.mocked(mockInstanceManager.requestModelChange).mockResolvedValue(
        fakeInstance as unknown as Awaited<ReturnType<typeof mockInstanceManager.requestModelChange>>
      );

      const result = await invoke(IPC_CHANNELS.INSTANCE_CHANGE_MODEL, {
        instanceId: 'inst-1',
        model: modelRuntimeTarget.modelId,
        reasoningEffort: null,
        modelRuntimeTarget,
      });

      expect(result.success).toBe(true);
      expect(mockInstanceManager.requestModelChange).toHaveBeenCalledWith(
        'inst-1',
        {
          model: modelRuntimeTarget.modelId,
          reasoningEffort: null,
          modelRuntimeTarget,
          provider: undefined,
        },
      );
    });

    it('forwards a cross-provider swap request', async () => {
      const fakeInstance = { id: 'inst-swap', communicationTokens: undefined };
      vi.mocked(mockInstanceManager.requestModelChange).mockResolvedValue(
        fakeInstance as unknown as Awaited<ReturnType<typeof mockInstanceManager.requestModelChange>>
      );

      const result = await invoke(IPC_CHANNELS.INSTANCE_CHANGE_MODEL, {
        instanceId: 'inst-1',
        provider: 'codex',
      });

      expect(result.success).toBe(true);
      expect(mockInstanceManager.requestModelChange).toHaveBeenCalledWith(
        'inst-1',
        {
          model: undefined,
          reasoningEffort: undefined,
          modelRuntimeTarget: undefined,
          provider: 'codex',
        },
      );
    });
  });

  // ----------------------------------------------------------
  // INSTANCE_LIST
  // ----------------------------------------------------------

  describe('INSTANCE_LIST', () => {
    it('returns instance list on INSTANCE_LIST', async () => {
      const fakeInstances = [
        { id: 'inst-a', status: 'idle' },
        { id: 'inst-b', status: 'running' },
      ];
      vi.mocked(mockInstanceManager.getAllInstancesForIpc).mockReturnValue(fakeInstances);

      const result = await invoke(IPC_CHANNELS.INSTANCE_LIST);

      expect(result.success).toBe(true);
      expect(result.data).toEqual(fakeInstances);
      expect(mockInstanceManager.getAllInstancesForIpc).toHaveBeenCalledOnce();
    });

    it('returns { success: false } when getAllInstancesForIpc throws', async () => {
      vi.mocked(mockInstanceManager.getAllInstancesForIpc).mockImplementation(() => {
        throw new Error('State corrupted');
      });

      const result = await invoke(IPC_CHANNELS.INSTANCE_LIST);

      expect(result.success).toBe(false);
      expect(result.error?.code).toBe('LIST_FAILED');
      expect(result.error?.message).toBe('State corrupted');
    });
  });

  // ----------------------------------------------------------
  // INSTANCE_TERMINATE
  // ----------------------------------------------------------

  describe('INSTANCE_TERMINATE', () => {
    it('terminates instance on valid INSTANCE_TERMINATE', async () => {
      vi.mocked(mockInstanceManager.terminateInstance).mockResolvedValue(undefined);

      const result = await invoke(IPC_CHANNELS.INSTANCE_TERMINATE, {
        instanceId: 'inst-99',
      });

      expect(result.success).toBe(true);
      expect(mockInstanceManager.terminateInstance).toHaveBeenCalledWith('inst-99', true);
    });

    it('passes graceful=false to terminateInstance when explicitly set', async () => {
      vi.mocked(mockInstanceManager.terminateInstance).mockResolvedValue(undefined);

      await invoke(IPC_CHANNELS.INSTANCE_TERMINATE, {
        instanceId: 'inst-50',
        graceful: false,
      });

      expect(mockInstanceManager.terminateInstance).toHaveBeenCalledWith('inst-50', false);
    });

    it('rejects missing instanceId with structured error', async () => {
      const result = await invoke(IPC_CHANNELS.INSTANCE_TERMINATE, {});

      expect(result.success).toBe(false);
      expect(result.error?.code).toBe('TERMINATE_FAILED');
      expect(mockInstanceManager.terminateInstance).not.toHaveBeenCalled();
    });

    it('rejects empty string instanceId with structured error', async () => {
      const result = await invoke(IPC_CHANNELS.INSTANCE_TERMINATE, { instanceId: '' });

      expect(result.success).toBe(false);
      expect(result.error?.code).toBe('TERMINATE_FAILED');
    });
  });

  // INSTANCE_SEND_INPUT
  // ----------------------------------------------------------

  describe('operator takeover of a hidden automation session', () => {
    it.each([
      [IPC_CHANNELS.INSTANCE_SEND_INPUT, { instanceId: 'inst-hidden', message: 'carry on' }],
      [IPC_CHANNELS.INSTANCE_STEER_INPUT, { instanceId: 'inst-hidden', message: 'also this' }],
      [IPC_CHANNELS.INSTANCE_RESTART, { instanceId: 'inst-hidden' }],
      [IPC_CHANNELS.INSTANCE_RESTART_FRESH, { instanceId: 'inst-hidden' }],
    ])('%s reveals the session so the rail keeps it', async (channel, payload) => {
      const instance = { id: 'inst-hidden', metadata: { automationId: 'a1', automationHidden: true } };
      const queueInstanceUpdate = vi.fn();
      Object.assign(mockInstanceManager, { queueInstanceUpdate });
      vi.mocked(mockInstanceManager.getInstance).mockReturnValue(instance as never);
      vi.mocked(mockInstanceManager.restartInstance).mockResolvedValue({ success: true, method: 'native-resume' });

      const result = await invoke(channel, payload);

      expect(result.success).toBe(true);
      expect(instance.metadata).toEqual(expect.objectContaining({ automationRevealed: true }));
      expect(queueInstanceUpdate).toHaveBeenCalledWith('inst-hidden', {});
    });
  });

  describe('INSTANCE_SEND_INPUT', () => {
    it('preserves the exact bubble identity through preload and validation on safe retries', async () => {
      const ipcRenderer = { invoke: (channel: string, payload: unknown) => invoke(channel, payload) } as unknown as IpcRenderer;
      const api = createInstanceDomain(ipcRenderer, IPC_CHANNELS);
      vi.mocked(mockInstanceManager.sendInput)
        .mockRejectedValueOnce(new Error('Cannot send while compacting'))
        .mockResolvedValueOnce(undefined);
      const payload = { instanceId: 'inst-7', message: 'same request', userMessageId: 'original-bubble' };
      expect((await api.sendInput(payload)).success).toBe(false);
      expect((await api.sendInput({ ...payload, isRetry: true })).success).toBe(true);
      expect(mockInstanceManager.sendInput).toHaveBeenNthCalledWith(1, 'inst-7', payload.message, undefined,
        { isRetry: undefined, userMessageId: payload.userMessageId, automatedInput: undefined, queuedAdmissionId: undefined });
      expect(mockInstanceManager.sendInput).toHaveBeenNthCalledWith(2, 'inst-7', payload.message, undefined,
        { isRetry: true, userMessageId: payload.userMessageId, automatedInput: undefined, queuedAdmissionId: undefined });
    });

    it.each(['', 'x'.repeat(201)])('rejects an invalid bubble identity before dispatch', async userMessageId => {
      const result = await invoke(IPC_CHANNELS.INSTANCE_SEND_INPUT, { instanceId: 'inst-7', message: 'request', userMessageId });
      expect(result.success).toBe(false);
      expect(mockInstanceManager.sendInput).not.toHaveBeenCalled();
    });

    it('sends message on valid INSTANCE_SEND_INPUT', async () => {
      vi.mocked(mockInstanceManager.sendInput).mockResolvedValue(undefined);

      const result = await invoke(IPC_CHANNELS.INSTANCE_SEND_INPUT, {
        instanceId: 'inst-7',
        message: 'Hello from test',
      });

      expect(result.success).toBe(true);
      expect(mockInstanceManager.sendInput).toHaveBeenCalledWith(
        'inst-7',
        'Hello from test',
        undefined,
        { isRetry: undefined }
      );
    });

    it('passes attachments through to sendInput', async () => {
      vi.mocked(mockInstanceManager.sendInput).mockResolvedValue(undefined);

      const attachments = [
        { name: 'file.txt', type: 'text/plain', size: 100, data: 'aGVsbG8=' },
      ];

      const result = await invoke(IPC_CHANNELS.INSTANCE_SEND_INPUT, {
        instanceId: 'inst-7',
        message: '',
        attachments,
      });

      expect(result.success).toBe(true);
      expect(mockInstanceManager.sendInput).toHaveBeenCalledWith('inst-7', '', attachments, { isRetry: undefined });
    });

    it('passes a person origin through to sendInput, and rejects one that claims to be anything else', async () => {
      vi.mocked(mockInstanceManager.sendInput).mockResolvedValue(undefined);
      const origin = { kind: 'person', typedAt: 1_700_000_000_000 };

      const sent = await invoke(IPC_CHANNELS.INSTANCE_SEND_INPUT, { instanceId: 'inst-7', message: 'land it anyway', origin });
      expect(sent.success).toBe(true);
      expect(mockInstanceManager.sendInput).toHaveBeenCalledWith('inst-7', 'land it anyway', undefined,
        expect.objectContaining({ origin }));

      for (const bad of [{ kind: 'harness', typedAt: 1 }, { kind: 'person' }, { kind: 'person', typedAt: 1, extra: true }]) {
        vi.mocked(mockInstanceManager.sendInput).mockClear();
        const refused = await invoke(IPC_CHANNELS.INSTANCE_SEND_INPUT, { instanceId: 'inst-7', message: 'x', origin: bad });
        expect(refused.success).toBe(false);
        expect(mockInstanceManager.sendInput).not.toHaveBeenCalled();
      }
    });

    it('rejects missing instanceId in INSTANCE_SEND_INPUT', async () => {
      const result = await invoke(IPC_CHANNELS.INSTANCE_SEND_INPUT, { message: 'Hello' });

      expect(result.success).toBe(false);
      expect(result.error?.code).toBe('SEND_FAILED');
      expect(mockInstanceManager.sendInput).not.toHaveBeenCalled();
    });

    it('rejects missing message field in INSTANCE_SEND_INPUT', async () => {
      const result = await invoke(IPC_CHANNELS.INSTANCE_SEND_INPUT, { instanceId: 'inst-7' });

      expect(result.success).toBe(false);
      expect(result.error?.code).toBe('SEND_FAILED');
    });
  });

  // ----------------------------------------------------------
  // INSTANCE_STEER_INPUT
  // ----------------------------------------------------------

  describe('INSTANCE_STEER_INPUT', () => {
    it('steers an active turn through the main-process steer operation', async () => {
      vi.mocked(mockInstanceManager.steerInput).mockResolvedValue(undefined);

      const result = await invoke(IPC_CHANNELS.INSTANCE_STEER_INPUT, {
        instanceId: 'inst-7',
        message: 'Stop and inspect the failing spec instead',
      });

      expect(result.success).toBe(true);
      expect(mockInstanceManager.steerInput).toHaveBeenCalledWith(
        'inst-7',
        'Stop and inspect the failing spec instead',
        undefined,
        undefined,
      );
    });

    it('passes on that a person typed it', async () => {
      const origin = { kind: 'person' as const, typedAt: 42 };
      const result = await invoke(IPC_CHANNELS.INSTANCE_STEER_INPUT, { instanceId: 'inst-7', message: 'resume', origin });
      expect(result.success).toBe(true);
      expect(mockInstanceManager.steerInput).toHaveBeenCalledWith('inst-7', 'resume', undefined, origin);
    });

    it('passes attachments through to steerInput', async () => {
      vi.mocked(mockInstanceManager.steerInput).mockResolvedValue(undefined);

      const attachments = [
        { name: 'screenshot.png', type: 'image/png', size: 100, data: 'aGVsbG8=' },
      ];

      const result = await invoke(IPC_CHANNELS.INSTANCE_STEER_INPUT, {
        instanceId: 'inst-7',
        message: 'Use this image as the new direction',
        attachments,
      });

      expect(result.success).toBe(true);
      expect(mockInstanceManager.steerInput).toHaveBeenCalledWith(
        'inst-7',
        'Use this image as the new direction',
        attachments,
        undefined,
      );
    });

    it('rejects invalid payload for INSTANCE_STEER_INPUT', async () => {
      const result = await invoke(IPC_CHANNELS.INSTANCE_STEER_INPUT, {
        instanceId: 'inst-7',
        message: '',
      });

      expect(result.success).toBe(false);
      expect(result.error?.code).toBe('STEER_FAILED');
      expect(mockInstanceManager.steerInput).not.toHaveBeenCalled();
    });
  });

  // ----------------------------------------------------------
  // INSTANCE_TERMINATE_ALL
  // ----------------------------------------------------------

  describe('INSTANCE_TERMINATE_ALL', () => {
    it('terminates all instances and returns success', async () => {
      vi.mocked(mockInstanceManager.terminateAllInstances).mockResolvedValue(undefined);

      const result = await invoke(IPC_CHANNELS.INSTANCE_TERMINATE_ALL);

      expect(result.success).toBe(true);
      expect(mockInstanceManager.terminateAllInstances).toHaveBeenCalledOnce();
    });
  });

  // ----------------------------------------------------------
  // INSTANCE_INTERRUPT
  // ----------------------------------------------------------

  describe('INSTANCE_INTERRUPT', () => {
    it('interrupts instance and returns { interrupted: true } on success', async () => {
      vi.mocked(mockInstanceManager.interruptInstance).mockReturnValue(true);

      const result = await invoke(IPC_CHANNELS.INSTANCE_INTERRUPT, { instanceId: 'inst-11' });

      expect(result.success).toBe(true);
      expect(result.data).toEqual({ interrupted: true });
      expect(mockInstanceManager.interruptInstance).toHaveBeenCalledWith('inst-11', 'renderer-ipc');
    });

    it('tells making way for a queued message apart from Stop', async () => {
      vi.mocked(mockInstanceManager.interruptInstance).mockReturnValue(true);

      await invoke(IPC_CHANNELS.INSTANCE_INTERRUPT, { instanceId: 'inst-11', toSendQueued: true });

      expect(mockInstanceManager.interruptInstance).toHaveBeenCalledWith('inst-11', 'queued-send');
    });

    it('returns { interrupted: false } when instance cannot be interrupted', async () => {
      vi.mocked(mockInstanceManager.interruptInstance).mockReturnValue(false);

      const result = await invoke(IPC_CHANNELS.INSTANCE_INTERRUPT, {
        instanceId: 'inst-missing',
      });

      expect(result.success).toBe(false);
      expect(result.data).toEqual({ interrupted: false });
    });

    it('rejects invalid payload for INSTANCE_INTERRUPT', async () => {
      const result = await invoke(IPC_CHANNELS.INSTANCE_INTERRUPT, {});

      expect(result.success).toBe(false);
      expect(result.error?.code).toBe('INTERRUPT_FAILED');
    });
  });

  // ----------------------------------------------------------
  // INSTANCE_RENAME
  // ----------------------------------------------------------

  describe('INSTANCE_RENAME', () => {
    it('renames instance on valid payload', async () => {
      const result = await invoke(IPC_CHANNELS.INSTANCE_RENAME, {
        instanceId: 'inst-22',
        displayName: 'New Name',
      });

      expect(result.success).toBe(true);
      expect(mockInstanceManager.renameInstance).toHaveBeenCalledWith('inst-22', 'New Name');
    });

    it('rejects rename with missing displayName', async () => {
      const result = await invoke(IPC_CHANNELS.INSTANCE_RENAME, { instanceId: 'inst-22' });

      expect(result.success).toBe(false);
      expect(result.error?.code).toBe('RENAME_FAILED');
    });
  });

  // ----------------------------------------------------------
  // INSTANCE_RESTART
  // ----------------------------------------------------------

  describe('INSTANCE_RESTART', () => {
    it('restarts instance on valid payload', async () => {
      vi.mocked(mockInstanceManager.restartInstance).mockResolvedValue({
        success: true,
        method: 'native-resume',
      });

      const result = await invoke(IPC_CHANNELS.INSTANCE_RESTART, { instanceId: 'inst-33' });

      expect(result.success).toBe(true);
      expect(mockInstanceManager.restartInstance).toHaveBeenCalledWith('inst-33');
    });

    it('reports a failed resume instead of answering success', async () => {
      // Regression: restartInstance resolves (it does not throw) when session
      // recovery fails, so the handler used to answer `{ success: true }` and
      // the restart button looked inert while the session stayed in `error`.
      vi.mocked(mockInstanceManager.restartInstance).mockResolvedValue({
        success: false,
        error: 'Codex app-server runtime closed',
      });

      const result = await invoke(IPC_CHANNELS.INSTANCE_RESTART, { instanceId: 'inst-33' });

      expect(result.success).toBe(false);
      expect(result.error?.code).toBe('RESTART_FAILED');
      expect(result.error?.message).toContain('Codex app-server runtime closed');
    });

    it('returns structured error when restart fails', async () => {
      vi.mocked(mockInstanceManager.restartInstance).mockRejectedValue(
        new Error('Cannot restart')
      );

      const result = await invoke(IPC_CHANNELS.INSTANCE_RESTART, { instanceId: 'inst-33' });

      expect(result.success).toBe(false);
      expect(result.error?.code).toBe('RESTART_FAILED');
      expect(result.error?.message).toBe('Cannot restart');
    });
  });

  describe('INSTANCE_RESTART_FRESH', () => {
    it('restarts instance with fresh context on valid payload', async () => {
      vi.mocked(mockInstanceManager.restartFreshInstance).mockResolvedValue(undefined);

      const result = await invoke(IPC_CHANNELS.INSTANCE_RESTART_FRESH, { instanceId: 'inst-34' });

      expect(result.success).toBe(true);
      expect(mockInstanceManager.restartFreshInstance).toHaveBeenCalledWith('inst-34');
    });

    it('ends the old conversation\'s email waits once the session has a new lasting id, even if the restart then fails', async () => {
      const instance = { id: 'inst-34', historyThreadId: 'thread-before' };
      vi.mocked(mockInstanceManager.getInstance).mockReturnValue(instance as never);
      vi.mocked(mockInstanceManager.restartFreshInstance).mockRejectedValueOnce(new Error('Cannot restart fresh'));
      await invoke(IPC_CHANNELS.INSTANCE_RESTART_FRESH, { instanceId: 'inst-34' });
      expect(mailWait.conversationEnded).not.toHaveBeenCalled();
      vi.mocked(mockInstanceManager.restartFreshInstance).mockImplementationOnce(async () => { instance.historyThreadId = 'thread-after'; return undefined; });
      await invoke(IPC_CHANNELS.INSTANCE_RESTART_FRESH, { instanceId: 'inst-34' });
      expect(mailWait.conversationEnded).toHaveBeenCalledExactlyOnceWith('thread-before');
      vi.mocked(mockInstanceManager.restartFreshInstance).mockImplementationOnce(async () => { instance.historyThreadId = 'thread-later'; throw new Error('The tool would not start'); });
      await invoke(IPC_CHANNELS.INSTANCE_RESTART_FRESH, { instanceId: 'inst-34' });
      expect(mailWait.conversationEnded).toHaveBeenLastCalledWith('thread-after');
    });

    it('drops a pending tool-loop stop note only once the fresh restart has succeeded', async () => {
      getInterruptedContextQueue().queueStopNote('inst-34', 'STOP_NOTE');
      vi.mocked(mockInstanceManager.restartFreshInstance).mockRejectedValueOnce(new Error('Cannot restart fresh'));
      await invoke(IPC_CHANNELS.INSTANCE_RESTART_FRESH, { instanceId: 'inst-34' });
      expect(getInterruptedContextQueue().prepare('inst-34').value).toBe('STOP_NOTE');

      vi.mocked(mockInstanceManager.restartFreshInstance).mockResolvedValue(undefined);
      await invoke(IPC_CHANNELS.INSTANCE_RESTART_FRESH, { instanceId: 'inst-34' });
      expect(getInterruptedContextQueue().prepare('inst-34').value).toBeUndefined();
      InterruptedContextQueue._resetForTesting();
    });

    it('returns structured error when fresh restart fails', async () => {
      vi.mocked(mockInstanceManager.restartFreshInstance).mockRejectedValue(
        new Error('Cannot restart fresh')
      );

      const result = await invoke(IPC_CHANNELS.INSTANCE_RESTART_FRESH, { instanceId: 'inst-34' });

      expect(result.success).toBe(false);
      expect(result.error?.code).toBe('RESTART_FRESH_FAILED');
      expect(result.error?.message).toBe('Cannot restart fresh');
    });
  });

  // ----------------------------------------------------------
  // USER_ACTION_RESPOND
  // ----------------------------------------------------------

  describe('USER_ACTION_RESPOND', () => {
    it('refuses secret cards on the generic response channel', async () => {
      const orchestration = mockInstanceManager.getOrchestrationHandler();
      vi.mocked(orchestration.getPendingUserActions).mockReturnValue([{ id: 'uar-secret', requestType: 'secret_required' }] as never);

      const result = await invoke(IPC_CHANNELS.USER_ACTION_RESPOND, {
        requestId: 'uar-secret', approved: true, selectedOption: 'PLACEHOLDER_ONLY',
      });

      expect(result.success).toBe(false);
      expect(orchestration.respondToUserAction).not.toHaveBeenCalled();
      expect(mockClearPrompt).not.toHaveBeenCalled();
    });
    it('dispatches approval to orchestration handler', async () => {
      const result = await invoke(IPC_CHANNELS.USER_ACTION_RESPOND, {
        requestId: 'req-1',
        approved: true,
      });

      expect(result.success).toBe(true);
      expect(result.data).toEqual({ requestId: 'req-1', responded: true });

      const orchestration = mockInstanceManager.getOrchestrationHandler();
      expect(orchestration.respondToUserAction).toHaveBeenCalledWith('req-1', true, undefined, 'window');
    });

    it('says plainly when the request had already closed, rather than reporting a success', async () => {
      const orchestration = mockInstanceManager.getOrchestrationHandler();
      vi.mocked(orchestration.respondToUserAction).mockReturnValue('not-pending');

      const result = await invoke(IPC_CHANNELS.USER_ACTION_RESPOND, { requestId: 'req-late', approved: true });

      expect(result.success).toBe(false);
      expect(result.error?.code).toBe('USER_ACTION_NOT_PENDING');
      expect(result.data).toBeUndefined();
      // The window and the phone must stop offering the card.
      expect(mockClearPrompt).toHaveBeenCalledWith('req-late');
    });

    it('reports a success only when the request was really answered', async () => {
      const orchestration = mockInstanceManager.getOrchestrationHandler();
      vi.mocked(orchestration.respondToUserAction).mockReturnValue('resolved');

      const result = await invoke(IPC_CHANNELS.USER_ACTION_RESPOND, { requestId: 'req-ok', approved: true });

      expect(result).toMatchObject({ success: true, data: { requestId: 'req-ok', responded: true } });
    });

    it('dispatches rejection when approved=false', async () => {
      await invoke(IPC_CHANNELS.USER_ACTION_RESPOND, {
        requestId: 'req-2',
        approved: false,
        selectedOption: 'cancel',
      });

      const orchestration = mockInstanceManager.getOrchestrationHandler();
      expect(orchestration.respondToUserAction).toHaveBeenCalledWith('req-2', false, 'cancel', 'window');
    });

    it('rejects missing requestId with structured error', async () => {
      const result = await invoke(IPC_CHANNELS.USER_ACTION_RESPOND, { approved: true });

      expect(result.success).toBe(false);
      expect(result.error?.code).toBe('USER_ACTION_RESPOND_FAILED');
    });
  });

  // ----------------------------------------------------------
  // USER_ACTION_LIST
  // ----------------------------------------------------------

  describe('USER_ACTION_LIST', () => {
    it('returns all pending user actions', async () => {
      const fakeRequests = [{ requestId: 'r1', requestType: 'confirm' }];
      const orchestration = mockInstanceManager.getOrchestrationHandler();
      vi.mocked(orchestration.getPendingUserActions).mockReturnValue(
        fakeRequests as unknown as ReturnType<typeof orchestration.getPendingUserActions>
      );

      const result = await invoke(IPC_CHANNELS.USER_ACTION_LIST);

      expect(result.success).toBe(true);
      expect(result.data).toEqual(fakeRequests);
    });
  });

  // ----------------------------------------------------------
  // INPUT_REQUIRED_RESPOND
  // ----------------------------------------------------------

  describe('INPUT_REQUIRED_RESPOND', () => {
    it.each([false, true])('refuses a held command without a decision even with enableYolo=%s', async enableYolo => {
      const result = await invoke(IPC_CHANNELS.INPUT_REQUIRED_RESPOND, {
        instanceId: 'example-instance',
        requestId: 'example-held-request',
        response: 'approved',
        decisionScope: 'always',
        metadata: { type: 'deferred_permission', enableYolo },
        updatedInput: { command: 'echo EXAMPLE' },
      });

      expect(result).toMatchObject({ success: true, data: { responded: true, resumed: true } });
      expect(result.data).not.toHaveProperty('yoloMode');
      expect(mockInstanceManager.resumeAfterDeferredPermission).toHaveBeenCalledExactlyOnceWith(
        'example-instance', false, undefined, expect.not.objectContaining({ yoloMode: true }),
      );
      expect(mockInstanceManager.recordInputRequiredPermissionDecision).not.toHaveBeenCalled();
      expect(mockInstanceManager.clearPendingInputRequiredPermission).toHaveBeenCalledWith(
        'example-instance', 'example-held-request',
      );
      expect(mockClearPrompt).toHaveBeenCalledWith('example-held-request');
      expect(mockHeldDecisionWarn).toHaveBeenCalledWith('Held command answered without a decision; refused');
    });

    it('forwards the request id and refusal note to the held or live answer', async () => {
      const result = await invoke(IPC_CHANNELS.INPUT_REQUIRED_RESPOND, {
        instanceId: 'inst-live', requestId: 'perm-live-example', response: 'Use the local data instead.',
        decisionAction: 'deny', decisionScope: 'once', metadata: { type: 'deferred_permission', denyNote: 'Use the local data instead.' },
      });
      expect(result.success).toBe(true);
      expect(mockInstanceManager.resumeAfterDeferredPermission).toHaveBeenCalledWith(
        'inst-live', false, undefined, { requestId: 'perm-live-example', denyNote: 'Use the local data instead.' },
      );
      expect(mockInstanceManager.setYoloMode).not.toHaveBeenCalled();
    });

    it('rejects a deferred reply whose request id is not pending for the instance', async () => {
      vi.mocked(mockInstanceManager.isPendingInputRequiredPermission).mockReturnValue(false);

      const result = await invoke(IPC_CHANNELS.INPUT_REQUIRED_RESPOND, {
        instanceId: 'inst-live', requestId: 'cancelled-card', response: 'approved',
        decisionAction: 'allow', decisionScope: 'once', metadata: { type: 'deferred_permission' },
      });

      expect(result.success).toBe(false);
      expect(result.error?.code).toBe('INPUT_REQUIRED_NOT_PENDING');
      expect(mockInstanceManager.resumeAfterDeferredPermission).not.toHaveBeenCalled();
      expect(mockInstanceManager.recordInputRequiredPermissionDecision).not.toHaveBeenCalled();
      expect(mockInstanceManager.clearPendingInputRequiredPermission).not.toHaveBeenCalled();
    });

    it('responds to input required prompt and clears pending request', async () => {
      vi.mocked(mockInstanceManager.sendInputResponse).mockResolvedValue(undefined);

      const result = await invoke(IPC_CHANNELS.INPUT_REQUIRED_RESPOND, {
        instanceId: 'inst-55',
        requestId: 'req-input-1',
        response: 'y',
      });

      expect(result.success).toBe(true);
      expect(result.data).toEqual({ requestId: 'req-input-1', responded: true });
      expect(mockInstanceManager.sendInputResponse).toHaveBeenCalledWith(
        'inst-55',
        'y',
        undefined
      );
      expect(mockInstanceManager.clearPendingInputRequiredPermission).toHaveBeenCalledWith(
        'inst-55',
        'req-input-1'
      );
    });

    it('records permission decision when decisionAction and decisionScope are provided', async () => {
      vi.mocked(mockInstanceManager.sendInputResponse).mockResolvedValue(undefined);

      await invoke(IPC_CHANNELS.INPUT_REQUIRED_RESPOND, {
        instanceId: 'inst-55',
        requestId: 'req-perm-1',
        response: 'y',
        decisionAction: 'allow',
        decisionScope: 'session',
      });

      expect(mockInstanceManager.recordInputRequiredPermissionDecision).toHaveBeenCalledWith({
        instanceId: 'inst-55',
        requestId: 'req-perm-1',
        action: 'allow',
        scope: 'session',
      });
      expect(mockInstanceManager.clearPendingInputRequiredPermission).not.toHaveBeenCalled();
      expect(mockClearPrompt).toHaveBeenCalledWith('req-perm-1');
    });

    it('records deferred permission decisions before finalizing the prompt', async () => {
      vi.mocked(mockInstanceManager.resumeAfterDeferredPermission).mockResolvedValue(undefined);

      const result = await invoke(IPC_CHANNELS.INPUT_REQUIRED_RESPOND, {
        instanceId: 'inst-56',
        requestId: 'req-defer-1',
        response: 'approved',
        decisionAction: 'allow',
        decisionScope: 'session',
        metadata: { type: 'deferred_permission' },
      });

      expect(result.success).toBe(true);
      expect(result.data).toEqual({
        requestId: 'req-defer-1',
        responded: true,
        resumed: true,
      });
      expect(mockInstanceManager.resumeAfterDeferredPermission).toHaveBeenCalledWith(
        'inst-56',
        true,
        undefined,
        { requestId: 'req-defer-1' },
      );
      expect(mockInstanceManager.recordInputRequiredPermissionDecision).toHaveBeenCalledWith({
        instanceId: 'inst-56',
        requestId: 'req-defer-1',
        action: 'allow',
        scope: 'session',
      });
      expect(mockInstanceManager.clearPendingInputRequiredPermission).not.toHaveBeenCalled();
      expect(mockClearPrompt).toHaveBeenCalledWith('req-defer-1');
    });

    it('can resume a deferred permission with YOLO enabled', async () => {
      vi.mocked(mockInstanceManager.resumeAfterDeferredPermission).mockResolvedValue(undefined);

      const result = await invoke(IPC_CHANNELS.INPUT_REQUIRED_RESPOND, {
        instanceId: 'inst-56',
        requestId: 'req-defer-yolo',
        response: 'approved',
        decisionAction: 'allow',
        decisionScope: 'once',
        metadata: { type: 'deferred_permission', enableYolo: true },
      });

      expect(result.success).toBe(true);
      expect(result.data).toEqual({
        requestId: 'req-defer-yolo',
        responded: true,
        resumed: true,
        yoloMode: true,
      });
      expect(mockInstanceManager.resumeAfterDeferredPermission).toHaveBeenCalledWith(
        'inst-56',
        true,
        undefined,
        { requestId: 'req-defer-yolo', yoloMode: true },
      );
    });

    it('rejects deferred permission responses while paused', async () => {
      mockPauseIsPaused.mockReturnValue(true);

      const result = await invoke(IPC_CHANNELS.INPUT_REQUIRED_RESPOND, {
        instanceId: 'inst-56',
        requestId: 'req-defer-paused',
        response: 'approved',
        decisionAction: 'allow',
        decisionScope: 'session',
        metadata: { type: 'deferred_permission' },
      });

      expect(result.success).toBe(false);
      expect(result.error?.code).toBe('ORCHESTRATOR_PAUSED');
      expect(mockInstanceManager.resumeAfterDeferredPermission).not.toHaveBeenCalled();
      expect(mockInstanceManager.recordInputRequiredPermissionDecision).not.toHaveBeenCalled();
      expect(mockClearPrompt).not.toHaveBeenCalled();
    });

    it('records allow/always only when the self-permission grant succeeds', async () => {
      mockGrant.mockReturnValue({
        ok: true,
        rulePattern: 'Edit(/Users/test/.claude/settings.json)',
        settingsFile: '/Users/test/.claude/settings.json',
        alreadyExisted: false,
      });
      vi.mocked(mockInstanceManager.respawnAfterUnexpectedExit).mockResolvedValue(undefined);

      const result = await invoke(IPC_CHANNELS.INPUT_REQUIRED_RESPOND, {
        instanceId: 'inst-57',
        requestId: 'req-self-1',
        response: 'allow',
        decisionAction: 'allow',
        decisionScope: 'always',
        metadata: {
          type: 'permission_denial',
          tool_name: 'Edit',
          full_path: '/Users/test/.claude/settings.json',
        },
      });

      expect(result.success).toBe(true);
      expect(result.data).toEqual({
        requestId: 'req-self-1',
        responded: true,
        granted: true,
        rulePattern: 'Edit(/Users/test/.claude/settings.json)',
        alreadyExisted: false,
        respawned: true,
      });
      expect(mockGrant).toHaveBeenCalledWith({
        toolName: 'Edit',
        action: undefined,
        path: '/Users/test/.claude/settings.json',
        scopeTree: false,
        instanceId: 'inst-57',
        requestId: 'req-self-1',
      });
      expect(mockInstanceManager.recordInputRequiredPermissionDecision).toHaveBeenCalledWith({
        instanceId: 'inst-57',
        requestId: 'req-self-1',
        action: 'allow',
        scope: 'always',
      });
      expect(mockInstanceManager.clearPendingInputRequiredPermission).not.toHaveBeenCalled();
      expect(mockInstanceManager.respawnAfterUnexpectedExit).toHaveBeenCalledWith('inst-57');
      expect(mockClearPrompt).toHaveBeenCalledWith('req-self-1');
    });

    it('does not persist allow/always when the self-permission grant fails', async () => {
      mockGrant.mockReturnValue({
        ok: false,
        code: 'WRITE_FAILED',
        message: 'disk full',
        settingsFile: '/Users/test/.claude/settings.json',
      });

      const result = await invoke(IPC_CHANNELS.INPUT_REQUIRED_RESPOND, {
        instanceId: 'inst-58',
        requestId: 'req-self-2',
        response: 'allow',
        decisionAction: 'allow',
        decisionScope: 'always',
        metadata: {
          type: 'permission_denial',
          tool_name: 'Edit',
          full_path: '/Users/test/.claude/settings.json',
        },
      });

      expect(result.success).toBe(false);
      expect(result.error?.code).toBe('PERMISSION_GRANT_FAILED');
      expect(result.data).toBeUndefined();
      expect(mockInstanceManager.recordInputRequiredPermissionDecision).not.toHaveBeenCalled();
      expect(mockInstanceManager.clearPendingInputRequiredPermission).not.toHaveBeenCalled();
      expect(mockInstanceManager.respawnAfterUnexpectedExit).not.toHaveBeenCalled();
      expect(mockClearPrompt).not.toHaveBeenCalled();
    });

    it('rejects permission denial responses while paused before self-grant work', async () => {
      mockPauseIsPaused.mockReturnValue(true);

      const result = await invoke(IPC_CHANNELS.INPUT_REQUIRED_RESPOND, {
        instanceId: 'inst-57',
        requestId: 'req-self-paused',
        response: 'allow',
        decisionAction: 'allow',
        decisionScope: 'always',
        metadata: {
          type: 'permission_denial',
          tool_name: 'Edit',
          full_path: '/Users/test/.claude/settings.json',
        },
      });

      expect(result.success).toBe(false);
      expect(result.error?.code).toBe('ORCHESTRATOR_PAUSED');
      expect(mockGrant).not.toHaveBeenCalled();
      expect(mockInstanceManager.respawnAfterUnexpectedExit).not.toHaveBeenCalled();
      expect(mockClearPrompt).not.toHaveBeenCalled();
    });

    it('rejects plain input-required responses while paused', async () => {
      mockPauseIsPaused.mockReturnValue(true);

      const result = await invoke(IPC_CHANNELS.INPUT_REQUIRED_RESPOND, {
        instanceId: 'inst-55',
        requestId: 'req-input-paused',
        response: 'y',
      });

      expect(result.success).toBe(false);
      expect(result.error?.code).toBe('ORCHESTRATOR_PAUSED');
      expect(mockInstanceManager.sendInputResponse).not.toHaveBeenCalled();
      expect(mockInstanceManager.clearPendingInputRequiredPermission).not.toHaveBeenCalled();
      expect(mockClearPrompt).not.toHaveBeenCalled();
    });

    it('rejects missing instanceId with structured error', async () => {
      const result = await invoke(IPC_CHANNELS.INPUT_REQUIRED_RESPOND, {
        requestId: 'req-bad',
        response: 'y',
      });

      expect(result.success).toBe(false);
      expect(result.error?.code).toBe('INPUT_REQUIRED_RESPOND_FAILED');
      expect(mockInstanceManager.sendInputResponse).not.toHaveBeenCalled();
    });

    // ----------------------------------------------------------
    // modify decision — updatedInput threading + fail-safe guard
    // ----------------------------------------------------------

    it('threads updatedInput to resumeAfterDeferredPermission on modify decision', async () => {
      vi.mocked(mockInstanceManager.resumeAfterDeferredPermission).mockResolvedValue(undefined);
      const replacement = { command: 'echo safe' };

      const result = await invoke(IPC_CHANNELS.INPUT_REQUIRED_RESPOND, {
        instanceId: 'inst-60',
        requestId: 'req-modify-1',
        response: 'approved',
        decisionAction: 'modify',
        decisionScope: 'once',
        metadata: { type: 'deferred_permission' },
        updatedInput: replacement,
      });

      expect(result.success).toBe(true);
      expect(result.data).toEqual({ requestId: 'req-modify-1', responded: true, resumed: true });
      expect(mockInstanceManager.resumeAfterDeferredPermission).toHaveBeenCalledWith(
        'inst-60',
        true, // approved (modify is not deny)
        replacement,
        { requestId: 'req-modify-1' },
      );
      // 'modify' maps to 'allow' for PermissionManager
      expect(mockInstanceManager.recordInputRequiredPermissionDecision).toHaveBeenCalledWith({
        instanceId: 'inst-60',
        requestId: 'req-modify-1',
        action: 'allow',
        scope: 'once',
      });
    });

    it('rejects modify decision without updatedInput (fail-safe: no silent degrade to allow)', async () => {
      // Schema-level: updatedInput required when decisionAction is 'modify'
      const result = await invoke(IPC_CHANNELS.INPUT_REQUIRED_RESPOND, {
        instanceId: 'inst-60',
        requestId: 'req-modify-bad',
        response: 'approved',
        decisionAction: 'modify',
        decisionScope: 'once',
        metadata: { type: 'deferred_permission' },
        // updatedInput intentionally absent
      });

      expect(result.success).toBe(false);
      // Either schema validation or the defensive handler check fires
      expect(result.error).toBeDefined();
      expect(mockInstanceManager.resumeAfterDeferredPermission).not.toHaveBeenCalled();
    });

    it('rejects modify decision with empty updatedInput object (fail-safe)', async () => {
      const result = await invoke(IPC_CHANNELS.INPUT_REQUIRED_RESPOND, {
        instanceId: 'inst-60',
        requestId: 'req-modify-empty',
        response: 'approved',
        decisionAction: 'modify',
        decisionScope: 'once',
        metadata: { type: 'deferred_permission' },
        updatedInput: {}, // empty — invalid
      });

      expect(result.success).toBe(false);
      expect(result.error).toBeDefined();
      expect(mockInstanceManager.resumeAfterDeferredPermission).not.toHaveBeenCalled();
    });

    it('schema accepts allow with no updatedInput (backward-compat)', async () => {
      vi.mocked(mockInstanceManager.resumeAfterDeferredPermission).mockResolvedValue(undefined);

      const result = await invoke(IPC_CHANNELS.INPUT_REQUIRED_RESPOND, {
        instanceId: 'inst-61',
        requestId: 'req-allow-plain',
        response: 'approved',
        decisionAction: 'allow',
        decisionScope: 'session',
        metadata: { type: 'deferred_permission' },
      });

      expect(result.success).toBe(true);
      expect(mockInstanceManager.resumeAfterDeferredPermission).toHaveBeenCalledWith(
        'inst-61',
        true,
        undefined, // no updatedInput for plain allow
        { requestId: 'req-allow-plain' },
      );
    });

    it('schema accepts deny with no updatedInput (backward-compat)', async () => {
      vi.mocked(mockInstanceManager.resumeAfterDeferredPermission).mockResolvedValue(undefined);

      const result = await invoke(IPC_CHANNELS.INPUT_REQUIRED_RESPOND, {
        instanceId: 'inst-62',
        requestId: 'req-deny-plain',
        response: 'denied',
        decisionAction: 'deny',
        metadata: { type: 'deferred_permission' },
      });

      expect(result.success).toBe(true);
      expect(mockInstanceManager.resumeAfterDeferredPermission).toHaveBeenCalledWith(
        'inst-62',
        false, // denied
        undefined,
        { requestId: 'req-deny-plain', denyNote: undefined },
      );
    });
  });
});
