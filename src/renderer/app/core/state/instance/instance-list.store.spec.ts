import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IpcFacadeService } from '../../services/ipc';
import { ProviderStateService } from '../../services/provider-state.service';
import { getInstanceThreadId } from '../../../features/instance-list/instance-list.types';
import { InstanceListStore } from './instance-list.store';
import { InstanceStateService } from './instance-state.service';
import { INTERACTIVE_LAUNCH_MODE_AVAILABLE } from '../../../../../shared/types/instance.types';
import { REASONING_EFFORTS } from '../../../../../shared/types/provider.types';

describe('InstanceListStore', () => {
  let store: InstanceListStore;
  let stateService: InstanceStateService;
  let providerState: {
    selectedProvider: ReturnType<typeof vi.fn>;
    getFastModeForProvider: ReturnType<typeof vi.fn>;
    rememberFastModeForProvider: ReturnType<typeof vi.fn>;
  };
  let ipc: {
    createInstance: ReturnType<typeof vi.fn>;
    createInstanceWithMessage: ReturnType<typeof vi.fn>;
    listInstances: ReturnType<typeof vi.fn>;
    stateResync: ReturnType<typeof vi.fn>;
    appReady: ReturnType<typeof vi.fn>;
    restartInstance: ReturnType<typeof vi.fn>;
    restartFreshInstance: ReturnType<typeof vi.fn>;
    changeModel: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    providerState = {
      selectedProvider: vi.fn(() => 'claude'),
      getFastModeForProvider: vi.fn(() => false),
      rememberFastModeForProvider: vi.fn(),
    };
    ipc = {
      createInstance: vi.fn().mockResolvedValue({
        success: true,
        data: {
          id: 'created-instance',
          displayName: 'Created instance',
          createdAt: 1,
          historyThreadId: 'thread-created',
          parentId: null,
          childrenIds: [],
          status: 'idle',
          lastActivity: 2,
          sessionId: 'session-created',
          workingDirectory: '/tmp/project',
          yoloMode: false,
          launchMode: 'orchestrated',
          provider: 'claude',
          outputBuffer: [],
        },
      }),
      createInstanceWithMessage: vi.fn().mockResolvedValue({
        success: true,
        data: {
          id: 'created-message-instance',
          displayName: 'Created message instance',
          createdAt: 1,
          historyThreadId: 'thread-created-message',
          parentId: null,
          childrenIds: [],
          status: 'idle',
          lastActivity: 2,
          sessionId: 'session-created-message',
          workingDirectory: '/tmp/project',
          yoloMode: false,
          launchMode: 'orchestrated',
          provider: 'claude',
          outputBuffer: [],
        },
      }),
      listInstances: vi.fn().mockResolvedValue({ success: true, data: [] }),
      appReady: vi.fn().mockResolvedValue({ success: true, data: { ipcAuthToken: 'token' } }),
      stateResync: vi.fn().mockResolvedValue({
        success: true,
        data: {
          instances: [],
          loopRuns: [],
          automationRuns: [],
          pauseState: { isPaused: false, reasons: [], pausedAt: null, lastChange: 0 },
          memoryPressure: 'normal',
          seq: 0,
        },
      }),
      restartInstance: vi.fn().mockResolvedValue({ success: true }),
      restartFreshInstance: vi.fn().mockResolvedValue({ success: true }),
      changeModel: vi.fn().mockResolvedValue({ success: true }),
    };

    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        InstanceListStore,
        InstanceStateService,
        { provide: IpcFacadeService, useValue: ipc },
        { provide: ProviderStateService, useValue: providerState },
      ],
    });

    store = TestBed.inject(InstanceListStore);
    stateService = TestBed.inject(InstanceStateService);
  });

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('preserves the current model and infers antigravity from a Gemini model when provider is omitted', () => {
    const instance = store.deserializeInstance({
      id: 'instance-1',
      displayName: 'Hey Gemini',
      createdAt: 1,
      historyThreadId: 'thread-1',
      parentId: null,
      childrenIds: [],
      status: 'idle',
      contextUsage: {
        used: 0,
        total: 200000,
        percentage: 0,
      },
      lastActivity: 2,
      sessionId: 'legacy-session-1',
      workingDirectory: '/tmp/project',
      yoloMode: false,
      currentModel: 'gemini-2.5-pro',
      outputBuffer: [],
    });

    expect(instance.provider).toBe('antigravity');
    expect(instance.currentModel).toBe('gemini-2.5-pro');
  });

  it('keeps the limits of the scheduled job that started a session, so the screen can say what it forbids', () => {
    const automationAuthority = { provider: 'claude', model: 'sonnet', modelTier: 'balanced', reasoningEffort: 'high', yoloMode: false };
    const base = { id: 'instance-2', displayName: 'Night job', createdAt: 1, status: 'idle', workingDirectory: '/tmp/project', yoloMode: false, provider: 'claude', outputBuffer: [] };

    expect(store.deserializeInstance({ ...base, automationAuthority }).automationAuthority).toEqual(automationAuthority);
    expect(store.deserializeInstance(base).automationAuthority).toBeUndefined();
  });

  it('LT-161: carries failoverProviders from the snapshot payload so the WS7 Switch-provider button can render', () => {
    const instance = store.deserializeInstance({
      id: 'instance-failover',
      displayName: 'Failover-configured instance',
      createdAt: 1,
      historyThreadId: 'thread-failover',
      parentId: null,
      childrenIds: [],
      status: 'idle',
      contextUsage: { used: 0, total: 200000, percentage: 0 },
      lastActivity: 2,
      sessionId: 'session-failover',
      workingDirectory: '/tmp/project',
      yoloMode: false,
      provider: 'claude',
      failoverProviders: ['claude', 'codex'],
      outputBuffer: [],
    });

    expect(instance.failoverProviders).toEqual(['claude', 'codex']);
  });

  /**
   * LT-161 (completeness pass): a deserializer missing one field usually means
   * it is missing others — `failoverProviders` was not the only one dropped.
   * `hardened`, `contextEvidence`, `fastMode`, and `executionLocation` were
   * also silently gone, each with a real, silently-broken consumer (WS13
   * hardened-denial banner, context-evidence panel, FAST badge, remote-node
   * badge/grouping). This test enumerates every field main can send over the
   * wire (`Instance` in `instance.types.ts`) except `pendingYoloMode`, which is
   * sourced from `desiredRuntime` instead, per the comment at the yolo-toggle
   * site. This fails if a
   * future field is added to the wire type but not wired into
   * `deserializeInstance()`, instead of passing silently the way this bug did.
   *
   * Keep this field list in sync with `Instance` in `instance.types.ts` when
   * either changes.
   */
  it('LT-161: deserializeInstance carries every wire field forward (structural completeness)', () => {
    const fixture: Record<string, unknown> = {
      id: 'instance-complete',
      displayName: 'Complete instance',
      isRenamed: true,
      createdAt: 111,
      historyThreadId: 'thread-complete',
      contextEvidence: { mode: 'shadow', conversationId: 'conv-1', captureFailureCount: 0 },
      parentId: 'parent-1',
      childrenIds: ['child-1'],
      agentId: 'build',
      agentMode: 'build',
      provider: 'claude',
      accountProfileId: 'example-profile',
      accountRoutingSource: 'persisted',
      status: 'idle',
      contextUsage: { used: 5, total: 200000, percentage: 0.0025 },
      lastActivity: 222,
      activityState: 'idle',
      currentActivity: 'thinking',
      currentTool: 'Bash',
      providerSessionId: 'provider-session-1',
      sessionId: 'session-complete',
      restartEpoch: 3,
      adapterGeneration: 4,
      activeTurnId: 'turn-1',
      interruptRequestId: 'interrupt-1',
      interruptRequestedAt: 333,
      interruptPhase: 'requested',
      lastTurnOutcome: 'completed',
      supersededBy: 'instance-superseder',
      cancelledForEdit: true,
      recoveryMethod: 'native',
      archivedUpToMessageId: 'msg-1',
      workingDirectory: '/tmp/complete-project',
      yoloMode: true,
      failoverProviders: ['claude', 'codex'],
      hardened: true,
      containedExecution: true,
      browserToolsMode: 'off',
      desiredRuntime: { provider: 'codex' },
      fastMode: true,
      watcherMuted: true,
      launchMode: 'orchestrated',
      currentModel: 'opus',
      reasoningEffort: 'high',
      runtimeSummary: { kind: 'local' },
      outputBuffer: [],
      restoreMode: 'native-resume',
      retainedPrompts: [{ id: 'opening', timestamp: 1, type: 'user', content: 'Original task' }],
      diffStats: { totalAdded: 1, totalDeleted: 0, files: {} },
      executionLocation: { type: 'remote', nodeId: 'node-1' },
      metadata: { key: 'value' },
      waitReason: { kind: 'quota-park', provider: 'claude', resumeAt: 999 },
      backgroundWork: { count: 2, since: 444 },
      wakeupDueAt: 555,
      selfManagesAutoCompaction: true,
      residentClaude: true,
    };

    // Deliberately NOT wire-carried by design — excluded from this check.
    const intentionallyExcluded = new Set(['pendingYoloMode']);

    const instance = store.deserializeInstance(fixture) as unknown as Record<string, unknown>;

    for (const [key, value] of Object.entries(fixture)) {
      if (intentionallyExcluded.has(key)) continue;
      expect(instance[key], `field "${key}" should survive deserializeInstance()`).toEqual(value);
    }
  });

  it('ignores containment and browser-mode values that are not on the wire shape', () => {
    const instance = store.deserializeInstance({
      id: 'instance-odd', createdAt: 1, status: 'idle', provider: 'claude', workingDirectory: '/tmp/project',
      outputBuffer: [], containedExecution: 'yes', browserToolsMode: 'sometimes',
    });
    expect(instance.containedExecution).toBeUndefined();
    expect(instance.browserToolsMode).toBeUndefined();
  });

  it('forwards only boolean resident Claude state from snapshots and created events', async () => {
    store.addInstance({ id: 'resident', provider: 'claude', residentClaude: true });
    expect(stateService.getInstance('resident')?.residentClaude).toBe(true);
    ipc.stateResync.mockResolvedValue({ success: true, data: { instances: [
      { id: 'resident', provider: 'claude', residentClaude: false },
      { id: 'unknown', provider: 'claude', residentClaude: 'true' },
    ] } });
    await store.loadInitialInstances();
    expect(stateService.getInstance('resident')?.residentClaude).toBe(false);
    expect(stateService.getInstance('unknown')?.residentClaude).toBeUndefined();
  });

  it('keeps every shared reasoning effort, including max, ultra and workflow', () => {
    // A hand-written subset dropped `max` here, so a Max session's chip read
    // "Provider default" until a later state-update, and again after reload.
    for (const effort of REASONING_EFFORTS) {
      const instance = store.deserializeInstance({
        id: `instance-${effort}`, createdAt: 1, status: 'initializing', provider: 'claude',
        workingDirectory: '/tmp/project', outputBuffer: [], reasoningEffort: effort,
      });
      expect(instance.reasoningEffort).toBe(effort);
    }
    expect(store.deserializeInstance({
      id: 'instance-bogus', createdAt: 1, provider: 'claude', outputBuffer: [], reasoningEffort: 'bogus',
    }).reasoningEffort).toBeUndefined();
  });

  /**
   * Main deliberately omits `sessionId`, `providerSessionId` and
   * `historyThreadId` from a crash-recovery instance's IPC payload
   * (`InstanceStateManager.serializeForIpc`). Passing those `undefined`s
   * through as the `string` fields `Instance` promises made the project rail's
   * `getInstanceThreadId()` throw on `.trim()`, which froze the whole rail: no
   * live session in any project appeared until the recovered one closed.
   */
  it('gives a redacted crash-recovery payload empty-string identities and an id-based thread', () => {
    const instance = store.deserializeInstance({
      id: 'recovered-instance',
      displayName: 'Recovered thread',
      createdAt: 1,
      parentId: null,
      childrenIds: [],
      status: 'busy',
      lastActivity: 2,
      workingDirectory: '/tmp/project',
      yoloMode: true,
      provider: 'codex',
      metadata: { reason: 'crash-recovery', continuityRevival: true },
      outputBuffer: [],
    });

    expect(instance.historyThreadId).toBe('');
    expect(instance.sessionId).toBe('');
    expect(instance.providerSessionId).toBe('');
    expect(getInstanceThreadId(instance)).toBe('recovered-instance');
  });

  it('preserves account identity across a created event and an authoritative resync', async () => {
    const payload = {
      id: 'restored-account-instance',
      provider: 'codex',
      status: 'idle',
      accountProfileId: 'example-original-profile',
      accountRoutingSource: 'persisted',
    };
    store.addInstance(payload);
    expect(stateService.getInstance(payload.id)).toMatchObject({
      accountProfileId: 'example-original-profile',
      accountRoutingSource: 'persisted',
    });

    ipc.stateResync.mockResolvedValue({
      success: true,
      data: {
        instances: [{ ...payload, accountProfileId: 'example-chosen-profile', accountRoutingSource: 'explicit' }],
      },
    });
    await store.loadInitialInstances();
    expect(stateService.getInstance(payload.id)).toMatchObject({
      accountProfileId: 'example-chosen-profile',
      accountRoutingSource: 'explicit',
    });
  });

  it('keeps absent or malformed account metadata unknown', () => {
    for (const account of [
      {},
      { accountProfileId: 1, accountRoutingSource: 'unknown-source' },
      { accountProfileId: '', accountRoutingSource: null },
    ]) {
      const instance = store.deserializeInstance({ id: 'example-instance', provider: 'codex', ...account });
      expect(instance.accountProfileId).toBeUndefined();
      expect(instance.accountRoutingSource).toBeUndefined();
    }
  });

  it('carries selfManagesAutoCompaction from the snapshot payload', () => {
    const selfManaged = store.deserializeInstance({
      id: 'instance-sm',
      displayName: 'Codex app-server',
      createdAt: 1,
      historyThreadId: 'thread-sm',
      parentId: null,
      childrenIds: [],
      status: 'idle',
      lastActivity: 2,
      sessionId: 'codex-session-sm',
      workingDirectory: '/tmp/project',
      yoloMode: false,
      selfManagesAutoCompaction: true,
      outputBuffer: [],
    });
    expect(selfManaged.selfManagesAutoCompaction).toBe(true);

    const orchestratorManaged = store.deserializeInstance({
      id: 'instance-om',
      displayName: 'Antigravity',
      createdAt: 1,
      historyThreadId: 'thread-om',
      parentId: null,
      childrenIds: [],
      status: 'idle',
      lastActivity: 2,
      sessionId: 'antigravity-session-om',
      workingDirectory: '/tmp/project',
      yoloMode: false,
      outputBuffer: [],
    });
    expect(orchestratorManaged.selfManagesAutoCompaction).toBeUndefined();
  });

  it('preserves runtimeSummary when deserializing instance payloads', () => {
    const runtimeSummary = {
      kind: 'local-model' as const,
      label: 'qwen2.5 on Windows PC',
      nodeId: 'node-win',
      nodeName: 'Windows PC',
      endpointProvider: 'ollama' as const,
      modelId: 'qwen2.5',
    };

    const instance = store.deserializeInstance({
      id: 'instance-runtime-summary',
      displayName: 'Local model',
      createdAt: 1,
      historyThreadId: 'thread-runtime-summary',
      parentId: null,
      childrenIds: [],
      status: 'idle',
      lastActivity: 2,
      sessionId: 'local-model-session',
      workingDirectory: '/tmp/project',
      yoloMode: false,
      provider: 'claude',
      runtimeSummary,
      outputBuffer: [],
    });

    expect(instance.runtimeSummary).toEqual(runtimeSummary);
  });

  it('infers codex from restore identifiers when provider and model are missing', () => {
    const instance = store.deserializeInstance({
      id: 'instance-2',
      displayName: 'Recovered thread',
      createdAt: 1,
      historyThreadId: 'codex-restore-123',
      parentId: null,
      childrenIds: [],
      status: 'idle',
      lastActivity: 2,
      sessionId: 'codex-session-456',
      workingDirectory: '/tmp/project',
      yoloMode: false,
      outputBuffer: [],
    });

    expect(instance.provider).toBe('codex');
  });

  it('preserves activityState when deserializing instance payloads', () => {
    const instance = store.deserializeInstance({
      id: 'instance-activity',
      displayName: 'Observed thread',
      createdAt: 1,
      historyThreadId: 'thread-activity',
      parentId: null,
      childrenIds: [],
      status: 'processing',
      activityState: 'blocked',
      contextUsage: {
        used: 0,
        total: 200000,
        percentage: 0,
      },
      lastActivity: 2,
      sessionId: 'session-activity',
      workingDirectory: '/tmp/project',
      yoloMode: false,
      outputBuffer: [],
    });

    expect(instance.activityState).toBe('blocked');
  });

  it.runIf(!INTERACTIVE_LAUNCH_MODE_AVAILABLE)('recreates a failed interactive session as orchestrated when its folder changes', async () => {
    const ipcWithTerminate = ipc as typeof ipc & { terminateInstance: ReturnType<typeof vi.fn> };
    ipcWithTerminate.terminateInstance = vi.fn().mockResolvedValue({ success: true });
    stateService.addInstance(store.deserializeInstance({
      id: 'failed-interactive',
      displayName: 'Failed interactive',
      createdAt: 1,
      historyThreadId: 'thread-failed-interactive',
      parentId: null,
      childrenIds: [],
      status: 'error',
      lastActivity: 2,
      sessionId: 'session-failed-interactive',
      workingDirectory: '/tmp/old-project',
      yoloMode: false,
      launchMode: 'interactive',
      provider: 'claude',
      outputBuffer: [],
    }));

    await store.setWorkingDirectory('failed-interactive', '/tmp/project');

    expect(ipcWithTerminate.terminateInstance).toHaveBeenCalledWith('failed-interactive', true);
    expect(ipc.createInstance).toHaveBeenCalledWith(expect.objectContaining({
      workingDirectory: '/tmp/project',
      launchMode: 'orchestrated',
    }));
  });

  it('never auto-selects instances arriving via passive instance:created events', () => {
    // Even with nothing selected, a backend-created session (e.g. a child
    // spawned on a remote node) must not steal focus.
    store.addInstance({
      id: 'background-instance',
      displayName: 'Background-created thread',
      createdAt: 1,
      historyThreadId: 'thread-background',
      parentId: null,
      childrenIds: [],
      status: 'idle',
      lastActivity: 2,
      sessionId: 'session-background',
      workingDirectory: '/tmp/project',
      yoloMode: false,
      outputBuffer: [],
    });

    expect(stateService.getInstance('background-instance')).toBeDefined();
    expect(stateService.state().selectedInstanceId).toBeNull();
  });

  it('does not change an existing selection when a passive instance event arrives', () => {
    stateService.addInstance(
      store.deserializeInstance({
        id: 'current-instance',
        displayName: 'Current thread',
        createdAt: 1,
        historyThreadId: 'thread-current',
        parentId: null,
        childrenIds: [],
        status: 'idle',
        lastActivity: 2,
        sessionId: 'session-current',
        workingDirectory: '/tmp/project',
        yoloMode: false,
        outputBuffer: [],
      }),
    );
    stateService.setSelectedInstance('current-instance');

    store.addInstance({
      id: 'remote-child-instance',
      displayName: 'Remote child',
      createdAt: 3,
      historyThreadId: 'thread-remote-child',
      parentId: null,
      childrenIds: [],
      status: 'idle',
      lastActivity: 4,
      sessionId: 'session-remote-child',
      workingDirectory: '/tmp/project',
      yoloMode: false,
      outputBuffer: [],
    });

    expect(stateService.getInstance('remote-child-instance')).toBeDefined();
    expect(stateService.state().selectedInstanceId).toBe('current-instance');
  });

  it('loads initial instances from the state:resync snapshot instead of the legacy instance list', async () => {
    ipc.stateResync.mockResolvedValue({
      success: true,
      data: {
        instances: [
          {
            id: 'snapshot-instance',
            displayName: 'Snapshot instance',
            createdAt: 1,
            historyThreadId: 'thread-snapshot',
            parentId: null,
            childrenIds: [],
            status: 'idle',
            lastActivity: 2,
            sessionId: 'session-snapshot',
            workingDirectory: '/tmp/project',
            yoloMode: false,
            provider: 'claude',
            outputBuffer: [],
          },
        ],
        loopRuns: [],
        automationRuns: [],
        pauseState: { isPaused: false, reasons: [], pausedAt: null, lastChange: 0 },
        memoryPressure: 'normal',
        seq: 5,
      },
    });

    await store.loadInitialInstances();

    expect(ipc.stateResync).toHaveBeenCalledOnce();
    expect(ipc.listInstances).not.toHaveBeenCalled();
    expect(stateService.getInstance('snapshot-instance')).toMatchObject({
      id: 'snapshot-instance',
      displayName: 'Snapshot instance',
    });
    expect(stateService.state().loading).toBe(false);
    expect(stateService.state().listLoadFailure).toBeNull();
  });

  it('retries the initial load after appReady when the first resync is refused', async () => {
    ipc.stateResync
      .mockResolvedValueOnce({ success: false, error: { code: 'IPC_AUTH_FAILED', message: 'Missing or invalid auth token for state:resync' } })
      .mockResolvedValueOnce({
        success: true,
        data: {
          instances: [{
            id: 'recovered-instance',
            displayName: 'Recovered',
            createdAt: 1,
            historyThreadId: 'thread-recovered',
            parentId: null,
            childrenIds: [],
            status: 'idle',
            lastActivity: 2,
            sessionId: 'session-recovered',
            workingDirectory: '/tmp/project',
            yoloMode: false,
            provider: 'claude',
            outputBuffer: [],
          }],
        },
      });

    await store.loadInitialInstances();

    expect(ipc.appReady).toHaveBeenCalledOnce();
    expect(ipc.stateResync).toHaveBeenCalledTimes(2);
    expect(stateService.getInstance('recovered-instance')?.displayName).toBe('Recovered');
    expect(stateService.state().loading).toBe(false);
    expect(stateService.state().error).toBeNull();
    expect(stateService.state().listLoadFailure).toBeNull();
  });

  describe('when the session list cannot be loaded (LT-719)', () => {
    const snapshotPayload = {
      id: 'snapshot-instance',
      displayName: 'Snapshot instance',
      createdAt: 1,
      historyThreadId: 'thread-snapshot',
      parentId: null,
      childrenIds: [],
      status: 'idle',
      lastActivity: 2,
      sessionId: 'session-snapshot',
      workingDirectory: '/tmp/project',
      yoloMode: false,
      provider: 'claude',
      outputBuffer: [],
    };

    // The shape main returns (see IpcMainHandler.ensureAuthorized): an object, never a string.
    const refused = { success: false, error: { code: 'IPC_AUTH_FAILED', message: 'Missing or invalid auth token for state:resync' } };
    const refusedDetail = 'IPC_AUTH_FAILED: Missing or invalid auth token for state:resync';

    it('clears loading and records a persistent failure when the initial load keeps failing', async () => {
      ipc.stateResync.mockResolvedValue(refused);

      await store.loadInitialInstances();

      expect(stateService.state().loading).toBe(false);
      expect(stateService.state().listLoadFailure).toEqual({ detail: refusedDetail });
      // The shared message used by create and restart flows is left alone, so it can neither leak nor go stale here.
      expect(stateService.state().error).toBeNull();
      expect(stateService.state().instances.size).toBe(0);
    });

    it('describes whatever reason came back, and a snapshot that has no session list', async () => {
      const noList = { detail: 'The state snapshot did not include a session list.' };

      ipc.stateResync.mockResolvedValue({ success: true, data: {} });
      await store.loadInitialInstances();
      expect(stateService.state().listLoadFailure).toEqual(noList);

      ipc.stateResync.mockResolvedValue({ success: false });
      await store.loadInitialInstances();
      expect(stateService.state().listLoadFailure).toEqual(noList);

      ipc.stateResync.mockResolvedValue({ success: false, error: { message: 'Not in Electron' } });
      await store.loadInitialInstances();
      expect(stateService.state().listLoadFailure).toEqual({ detail: 'Not in Electron' });
    });

    it('records the message when the resync itself throws, whatever it throws', async () => {
      const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      try {
        ipc.stateResync.mockRejectedValueOnce(new Error('socket closed'));
        await store.loadInitialInstances();
        expect(stateService.state().listLoadFailure).toEqual({ detail: 'socket closed' });
        expect(stateService.state().loading).toBe(false);

        ipc.stateResync.mockRejectedValueOnce('plain refusal');
        await store.loadInitialInstances();
        expect(stateService.state().listLoadFailure).toEqual({ detail: 'plain refusal' });
      } finally {
        logged.mockRestore();
      }
    });

    it('keeps the failure through live events and clears it only when a full snapshot loads', async () => {
      ipc.stateResync.mockResolvedValue(refused);
      await store.loadInitialInstances();

      store.addInstance(snapshotPayload);
      expect(stateService.getInstance('snapshot-instance')).toBeDefined();
      expect(stateService.state().listLoadFailure).toEqual({ detail: refusedDetail });

      ipc.stateResync.mockResolvedValue({ success: true, data: { instances: [snapshotPayload] } });
      await store.loadInitialInstances();

      expect(stateService.state().listLoadFailure).toBeNull();
      expect(stateService.getInstance('snapshot-instance')?.displayName).toBe('Snapshot instance');
    });

    it('replaces the failure when a retry fails again, and does not blank a list that already loaded', async () => {
      ipc.stateResync.mockResolvedValue({ success: true, data: { instances: [snapshotPayload] } });
      await store.loadInitialInstances();
      expect(stateService.state().listLoadFailure).toBeNull();

      ipc.stateResync.mockResolvedValue({ success: false, error: { message: 'first refusal' } });
      await store.loadInitialInstances();
      const first = stateService.state().listLoadFailure;
      ipc.stateResync.mockResolvedValue({ success: false, error: { message: 'second refusal' } });
      await store.loadInitialInstances();

      expect(first).toEqual({ detail: 'first refusal' });
      expect(stateService.state().listLoadFailure).toEqual({ detail: 'second refusal' });
      expect(stateService.state().listLoadFailure).not.toBe(first);
      expect(stateService.getInstance('snapshot-instance')).toBeDefined();
    });
  });

  it('returns the created instance id when creating a blank instance', async () => {
    const id = await store.createInstanceAndReturnId({
      workingDirectory: '/tmp/project',
      agentId: 'build',
      provider: 'claude',
      model: 'opus',
      bareMode: true,
      launchMode: 'interactive',
    });

    expect(id).toBe('created-instance');
    expect(ipc.createInstance).toHaveBeenCalledWith({
      workingDirectory: '/tmp/project',
      displayName: undefined,
      parentInstanceId: undefined,
      yoloMode: undefined,
      agentId: 'build',
      provider: 'claude',
      model: 'opus',
      bareMode: true,
      fastMode: false,
      launchMode: 'interactive',
      forceNodeId: undefined,
    });
    expect(stateService.getInstance('created-instance')).toBeDefined();
    expect(stateService.state().selectedInstanceId).toBe('created-instance');
  });

  it('forwards only an explicit fence-off choice on both create paths', async () => {
    await store.createInstanceAndReturnId({ workingDirectory: '/tmp/project', signalFence: false });
    expect(ipc.createInstance.mock.lastCall?.[0]).toMatchObject({ signalFence: false });
    await store.createInstanceAndReturnId({ workingDirectory: '/tmp/project', signalFence: true });
    expect(ipc.createInstance.mock.lastCall?.[0]).not.toHaveProperty('signalFence');

    await store.createInstanceWithMessageResult({ workingDirectory: '/tmp/project', message: 'hi', signalFence: false });
    expect(ipc.createInstanceWithMessage.mock.lastCall?.[0]).toMatchObject({ signalFence: false });
    await store.createInstanceWithMessageResult({ workingDirectory: '/tmp/project', message: 'hi' });
    expect(ipc.createInstanceWithMessage.mock.lastCall?.[0]).not.toHaveProperty('signalFence');
  });

  it('forwards modelRuntimeTarget when creating a blank instance', async () => {
    const modelRuntimeTarget = {
      kind: 'local-model' as const,
      source: 'worker-node' as const,
      selectorId: 'lm://worker-node/node-win/ollama/ollama/qwen2.5',
      nodeId: 'node-win',
      endpointProvider: 'ollama' as const,
      endpointId: 'ollama',
      modelId: 'qwen2.5',
    };

    await store.createInstanceAndReturnId({
      workingDirectory: '/tmp/project',
      provider: 'auto',
      model: 'qwen2.5',
      modelRuntimeTarget,
    });

    expect(ipc.createInstance).toHaveBeenCalledWith(expect.objectContaining({
      provider: 'auto',
      model: 'qwen2.5',
      modelRuntimeTarget,
    }));
  });

  it('forwards bare mode when creating an instance with an initial message', async () => {
    const id = await store.createInstanceWithMessageAndReturnId({
      workingDirectory: '/tmp/project',
      message: 'hello',
      provider: 'claude',
      bareMode: true,
    });

    expect(id).toBe('created-message-instance');
    expect(ipc.createInstanceWithMessage).toHaveBeenCalledWith(expect.objectContaining({
      workingDirectory: '/tmp/project',
      message: 'hello',
      provider: 'claude',
      bareMode: true,
    }));
  });

  it('forwards yolo mode when creating an instance with an initial message', async () => {
    const id = await store.createInstanceWithMessageAndReturnId({
      workingDirectory: '/tmp/project',
      message: 'delete the stale copy',
      provider: 'codex',
      yoloMode: true,
    });

    expect(id).toBe('created-message-instance');
    expect(ipc.createInstanceWithMessage).toHaveBeenCalledWith(expect.objectContaining({
      workingDirectory: '/tmp/project',
      message: 'delete the stale copy',
      provider: 'codex',
      yoloMode: true,
    }));
  });

  it('uses the target provider remembered fast preference for a new session', async () => {
    providerState.getFastModeForProvider.mockImplementation(
      (provider: string) => provider === 'codex',
    );

    await store.createInstanceWithMessageAndReturnId({
      workingDirectory: '/tmp/project',
      message: 'investigate the latency',
      provider: 'codex',
    });

    expect(providerState.getFastModeForProvider).toHaveBeenCalledWith('codex');
    expect(ipc.createInstanceWithMessage).toHaveBeenCalledWith(expect.objectContaining({
      provider: 'codex',
      fastMode: true,
    }));
  });

  it('forwards modelRuntimeTarget when creating an instance with an initial message', async () => {
    const modelRuntimeTarget = {
      kind: 'local-model' as const,
      source: 'worker-node' as const,
      selectorId: 'lm://worker-node/node-win/ollama/ollama/qwen2.5',
      nodeId: 'node-win',
      endpointProvider: 'ollama' as const,
      endpointId: 'ollama',
      modelId: 'qwen2.5',
    };

    await store.createInstanceWithMessageAndReturnId({
      workingDirectory: '/tmp/project',
      message: 'hello',
      provider: 'auto',
      model: 'qwen2.5',
      modelRuntimeTarget,
    });

    expect(ipc.createInstanceWithMessage).toHaveBeenCalledWith(expect.objectContaining({
      provider: undefined,
      model: 'qwen2.5',
      modelRuntimeTarget,
    }));
  });

  it('returns the created instance id from state when the create invoke does not resolve', async () => {
    ipc.createInstance.mockReturnValue(new Promise(() => undefined));

    const pending = store.createInstanceAndReturnId({
      workingDirectory: '/tmp/project',
      agentId: 'build',
      provider: 'claude',
    });

    stateService.addInstance(
      store.deserializeInstance({
        id: 'event-created-instance',
        displayName: 'Event-created instance',
        createdAt: 1,
        historyThreadId: 'thread-event-created',
        parentId: null,
        childrenIds: [],
        status: 'idle',
        lastActivity: 2,
        sessionId: 'session-event-created',
        workingDirectory: '/tmp/project',
        yoloMode: false,
        provider: 'claude',
        outputBuffer: [],
      }),
    );

    const id = await pending;

    expect(id).toBe('event-created-instance');
    expect(stateService.state().loading).toBe(false);
    expect(stateService.state().selectedInstanceId).toBe('event-created-instance');
  });

  it('defaults legacy deserialized instances to orchestrated launch mode', () => {
    const instance = store.deserializeInstance({
      id: 'legacy-launch-mode',
      displayName: 'Legacy instance',
      createdAt: 1,
      historyThreadId: 'thread-legacy-launch',
      parentId: null,
      childrenIds: [],
      status: 'idle',
      lastActivity: 2,
      sessionId: 'session-legacy-launch',
      workingDirectory: '/tmp/project',
      yoloMode: false,
      outputBuffer: [],
    });

    expect(instance.launchMode).toBe('orchestrated');
  });

  it('preserves transcript and diff stats on resume restart', async () => {
    const instance = store.deserializeInstance({
      id: 'instance-3',
      displayName: 'Restart me',
      createdAt: 1,
      historyThreadId: 'thread-3',
      parentId: null,
      childrenIds: [],
      status: 'busy',
      contextUsage: {
        used: 12,
        total: 200000,
        percentage: 0.006,
      },
      lastActivity: 2,
      sessionId: 'session-3',
      workingDirectory: '/tmp/project',
      yoloMode: false,
      outputBuffer: [
        {
          id: 'msg-1',
          timestamp: 3,
          type: 'assistant',
          content: 'done',
        },
      ],
      diffStats: {
        totalAdded: 5,
        totalDeleted: 1,
        files: {
          'src/main.ts': {
            path: 'src/main.ts',
            status: 'modified',
            added: 5,
            deleted: 1,
          },
        },
      },
    });

    stateService.addInstance({
      ...instance,
      hasUnreadCompletion: true,
    });

    const restarted = await store.restartInstance(instance.id);

    expect(restarted).toBe(true);
    expect(ipc.restartInstance).toHaveBeenCalledWith(instance.id);
    expect(stateService.getInstance(instance.id)).toMatchObject({
      status: 'busy',
      outputBuffer: instance.outputBuffer,
      diffStats: instance.diffStats,
      hasUnreadCompletion: true,
    });
  });

  it('restarts a provider without native resume through the resuming restart, never the fresh one', async () => {
    // 16 Nov 2026: typing into an errored MiMo session restarted it through the
    // fresh route, which archived the conversation and left the model with no task.
    const instance = store.deserializeInstance({
      id: 'instance-opencode',
      displayName: 'MiMo session',
      createdAt: 1,
      historyThreadId: 'thread-opencode',
      parentId: null,
      childrenIds: [],
      status: 'error',
      provider: 'opencode',
      contextUsage: { used: 0, total: 200000, percentage: 0 },
      lastActivity: 2,
      sessionId: 'session-opencode',
      workingDirectory: '/tmp/project',
      yoloMode: false,
      outputBuffer: [],
    });
    stateService.addInstance(instance);

    await expect(store.restartInstance(instance.id)).resolves.toBe(true);

    expect(ipc.restartInstance).toHaveBeenCalledWith(instance.id);
    expect(ipc.restartFreshInstance).not.toHaveBeenCalled();
  });

  it('delegates fresh restart without mutating renderer state optimistically', async () => {
    const instance = store.deserializeInstance({
      id: 'instance-4',
      displayName: 'Fresh restart me',
      createdAt: 1,
      historyThreadId: 'thread-4',
      parentId: null,
      childrenIds: [],
      status: 'idle',
      contextUsage: {
        used: 0,
        total: 200000,
        percentage: 0,
      },
      lastActivity: 2,
      sessionId: 'session-4',
      workingDirectory: '/tmp/project',
      yoloMode: false,
      outputBuffer: [
        {
          id: 'msg-1',
          timestamp: 3,
          type: 'assistant',
          content: 'keep visible until backend archives it',
        },
      ],
    });

    stateService.addInstance(instance);

    const restarted = await store.restartFreshInstance(instance.id);

    expect(restarted).toBe(true);
    expect(ipc.restartFreshInstance).toHaveBeenCalledWith(instance.id);
    expect(stateService.getInstance(instance.id)?.outputBuffer).toEqual(
      instance.outputBuffer
    );
  });

  it('returns false and surfaces the backend error when restart fails', async () => {
    const instance = store.deserializeInstance({
      id: 'instance-restart-fails',
      displayName: 'Restart fails',
      createdAt: 1,
      historyThreadId: 'thread-restart-fails',
      parentId: null,
      childrenIds: [],
      status: 'terminated',
      contextUsage: {
        used: 0,
        total: 200000,
        percentage: 0,
      },
      lastActivity: 2,
      sessionId: 'session-restart-fails',
      workingDirectory: '/tmp/project',
      yoloMode: false,
      provider: 'claude',
      outputBuffer: [],
    });
    ipc.restartInstance.mockResolvedValue({
      success: false,
      error: { message: 'Illegal transition: terminated → initializing' },
    });
    stateService.addInstance(instance);

    const restarted = await store.restartInstance(instance.id);

    expect(restarted).toBe(false);
    expect(stateService.state().error).toBe('Illegal transition: terminated → initializing');
  });

  it('sends a busy-instance model change and stores the queued pending state', async () => {
    // The backend queues changes requested while busy (desiredRuntime)
    // and applies them on the next idle, so the store no longer gates on
    // status — it forwards the request and mirrors the parked state.
    ipc.changeModel.mockResolvedValue({
      success: true,
      data: {
        currentModel: 'sonnet',
        status: 'processing',
        desiredRuntime: { model: 'sonnet[1m]' },
      },
    });
    const instance = store.deserializeInstance({
      id: 'instance-model-blocked',
      displayName: 'Queued model switch',
      createdAt: 1,
      historyThreadId: 'thread-model-blocked',
      parentId: null,
      childrenIds: [],
      status: 'processing',
      contextUsage: {
        used: 0,
        total: 200000,
        percentage: 0,
      },
      lastActivity: 2,
      sessionId: 'session-model-blocked',
      workingDirectory: '/tmp/project',
      yoloMode: false,
      currentModel: 'sonnet',
      outputBuffer: [],
    });
    stateService.addInstance(instance);

    await store.changeModel(instance.id, 'sonnet[1m]');

    expect(ipc.changeModel).toHaveBeenCalledWith(
      instance.id,
      'sonnet[1m]',
      undefined,
      undefined,
      undefined,
    );
    expect(stateService.getInstance(instance.id)).toMatchObject({
      currentModel: 'sonnet',
      desiredRuntime: { model: 'sonnet[1m]' },
    });
  });

  it('passes reasoning effort through model changes and stores the returned value', async () => {
    ipc.changeModel.mockResolvedValue({
      success: true,
      data: {
        currentModel: 'sonnet[1m]',
        reasoningEffort: 'high',
        status: 'idle',
      },
    });
    const instance = store.deserializeInstance({
      id: 'instance-model-thinking',
      displayName: 'Thinking model switch',
      createdAt: 1,
      historyThreadId: 'thread-model-thinking',
      parentId: null,
      childrenIds: [],
      status: 'idle',
      contextUsage: {
        used: 0,
        total: 200000,
        percentage: 0,
      },
      lastActivity: 2,
      sessionId: 'session-model-thinking',
      workingDirectory: '/tmp/project',
      yoloMode: false,
      currentModel: 'sonnet',
      outputBuffer: [],
    });
    stateService.addInstance(instance);

    await (store as InstanceListStore & {
      changeModel: (instanceId: string, newModel: string, reasoningEffort?: 'high') => Promise<void>;
    }).changeModel(instance.id, 'sonnet[1m]', 'high');

    expect(ipc.changeModel).toHaveBeenCalledWith(instance.id, 'sonnet[1m]', 'high', undefined, undefined);
    expect(stateService.getInstance(instance.id)).toMatchObject({
      currentModel: 'sonnet[1m]',
      reasoningEffort: 'high',
      status: 'idle',
    });
  });
});
