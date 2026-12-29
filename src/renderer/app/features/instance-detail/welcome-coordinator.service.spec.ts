import { TestBed } from '@angular/core/testing';
import { effect, Injector, runInInjectionContext, signal } from '@angular/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { InstanceStore } from '../../core/state/instance.store';
import { RemoteNodeStore } from '../../core/state/remote-node.store';
import { SettingsStore } from '../../core/state/settings.store';
import { RecentDirectoriesIpcService, VcsIpcService } from '../../core/services/ipc';
import { ProviderStateService } from '../../core/services/provider-state.service';
import { NewSessionDraftService } from '../../core/services/new-session-draft.service';
import { ComposerFocusService } from '../../core/services/composer-focus.service';
import { OrchestrationIpcService } from '../../core/services/ipc';
import { FileAttachmentService } from './file-attachment.service';
import { WelcomeCoordinatorService } from './welcome-coordinator.service';
import { CLAUDE_MODELS } from '../../../../shared/types/provider.types';
import type { ModelRuntimeTarget } from '../../../../shared/types/local-model-runtime.types';
import type { ReasoningEffort } from '../../../../shared/types/provider.types';
import type { RemoteNodeRosterEntry } from '../../../../shared/types/worker-node.types';

function makeRemoteNode(
  status: RemoteNodeRosterEntry['status'],
  connected: boolean,
): RemoteNodeRosterEntry {
  const capabilities: RemoteNodeRosterEntry['capabilities'] = {
    platform: 'linux',
    arch: 'x64',
    cpuCores: 8,
    totalMemoryMB: 16384,
    availableMemoryMB: 8192,
    supportedClis: ['claude'],
    hasBrowserRuntime: false,
    hasBrowserMcp: false,
    hasAndroidMcp: false,
    hasDocker: false,
    maxConcurrentInstances: 4,
    workingDirectories: ['/repo'],
    browsableRoots: [],
    discoveredProjects: [],
  };

  return {
    id: 'node-1',
    name: 'Remote worker',
    status,
    connected,
    platform: 'linux',
    address: '100.64.1.3',
    supportedClis: capabilities.supportedClis,
    hasBrowserRuntime: false,
    hasBrowserMcp: false,
    hasAndroidMcp: false,
    hasDocker: false,
    activeInstances: 0,
    maxConcurrentInstances: 4,
    workingDirectories: ['/repo'],
    capabilities,
  };
}

describe('WelcomeCoordinatorService workflow launch', () => {
  let service: WelcomeCoordinatorService;
  let store: {
    createInstanceWithMessageResult: ReturnType<typeof vi.fn>;
    createInstanceAndReturnId: ReturnType<typeof vi.fn>;
    createInstanceWithMessageAndReturnId: ReturnType<typeof vi.fn>;
    setError: ReturnType<typeof vi.fn>;
  };
  let orchestration: {
    workflowCanTransition: ReturnType<typeof vi.fn>;
    workflowStart: ReturnType<typeof vi.fn>;
  };
  let newSessionDraft: {
    pendingFiles: ReturnType<typeof signal<File[]>>;
    pendingFolders: ReturnType<typeof signal<string[]>>;
    workingDirectory: ReturnType<typeof signal<string | null>>;
    provider: ReturnType<typeof signal<'claude' | 'codex' | 'ollama' | null>>;
    model: ReturnType<typeof signal<string | null>>;
    modelRuntimeTarget: ReturnType<typeof signal<ModelRuntimeTarget | null>>;
    reasoningEffort: ReturnType<typeof signal<ReasoningEffort | null>>;
    agentId: ReturnType<typeof signal<string>>;
    yoloMode: ReturnType<typeof signal<boolean | null>>;
    hardened: ReturnType<typeof signal<boolean | null>>;
    signalFenceOff: ReturnType<typeof signal<boolean>>;
    copilotAccountProfileId: ReturnType<typeof signal<string | null>>;
    accountProfileId: ReturnType<typeof signal<string | null>>;
    launchMode: ReturnType<typeof signal<'orchestrated' | 'interactive' | null>>;
    nodeId: ReturnType<typeof signal<string | null>>;
    updatedAt: ReturnType<typeof signal<number>>;
    hasActiveContent: ReturnType<typeof signal<boolean>>;
    setNodeId: ReturnType<typeof vi.fn>;
    activeKey: ReturnType<typeof signal<string>>;
    clearSent: ReturnType<typeof vi.fn>;
  };
  let recentDirs: {
    addDirectory: ReturnType<typeof vi.fn>;
  };
  let settingValues: Record<string, unknown>;
  let remoteNodeStore: {
    nodeById: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    settingValues = {};
    store = {
      createInstanceWithMessageResult: vi.fn().mockResolvedValue({ ok: true, instanceId: 'inst-new' }),
      createInstanceAndReturnId: vi.fn().mockResolvedValue('inst-new'),
      createInstanceWithMessageAndReturnId: vi.fn().mockResolvedValue('inst-new'),
      setError: vi.fn(),
    };
    orchestration = {
      workflowCanTransition: vi.fn().mockResolvedValue({
        success: true,
        data: {
          policy: { kind: 'allow' },
          activeExecutionId: null,
          requestedTemplateId: 'pr-review',
        },
      }),
      workflowStart: vi.fn().mockResolvedValue({ success: true }),
    };
    newSessionDraft = {
      pendingFiles: signal<File[]>([]),
      pendingFolders: signal<string[]>(['plans']),
      workingDirectory: signal<string | null>('/repo'),
      provider: signal<'claude' | 'codex' | 'ollama' | null>('claude'),
      model: signal<string | null>(null),
      modelRuntimeTarget: signal<ModelRuntimeTarget | null>(null),
      reasoningEffort: signal<ReasoningEffort | null>('high'),
      agentId: signal('build'),
      yoloMode: signal<boolean | null>(null),
      hardened: signal<boolean | null>(null),
      signalFenceOff: signal(false),
      copilotAccountProfileId: signal<string | null>(null),
      accountProfileId: signal<string | null>(null),
      launchMode: signal<'orchestrated' | 'interactive' | null>('orchestrated'),
      nodeId: signal<string | null>(null),
      updatedAt: signal(1),
      hasActiveContent: signal(true),
      setNodeId: vi.fn((nodeId: string | null) => {
        newSessionDraft.nodeId.set(nodeId);
      }),
      activeKey: signal('project:/repo'),
      clearSent: vi.fn((key: string) => key),
    };
    recentDirs = {
      addDirectory: vi.fn().mockResolvedValue(undefined),
    };
    remoteNodeStore = {
      nodeById: vi.fn(),
    };

    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        WelcomeCoordinatorService,
        { provide: InstanceStore, useValue: store },
        { provide: RemoteNodeStore, useValue: remoteNodeStore },
        { provide: SettingsStore, useValue: { get: (key: string) => settingValues[key] } },
        { provide: RecentDirectoriesIpcService, useValue: recentDirs },
        { provide: VcsIpcService, useValue: { vcsIsRepo: vi.fn(), vcsGetStatus: vi.fn() } },
        {
          provide: ProviderStateService,
          useValue: {
            getProviderForCreation: vi.fn(() => 'claude'),
            getModelForCreation: vi.fn(() => undefined),
            getLaunchModeForProvider: vi.fn(() => 'orchestrated'),
          },
        },
        { provide: NewSessionDraftService, useValue: newSessionDraft },
        { provide: OrchestrationIpcService, useValue: orchestration },
        {
          provide: FileAttachmentService,
          useValue: {
            prependPendingFolders: vi.fn((message: string, folders: string[]) =>
              folders.length > 0 ? `Folders:\n${folders.join('\n')}\n\n${message}` : message,
            ),
          },
        },
      ],
    });

    service = TestBed.inject(WelcomeCoordinatorService);
  });

  it('creates the welcome session before starting the accepted workflow', async () => {
    const creatingStates: boolean[] = [];

    const launched = await service.onWelcomeStartSessionWithWorkflow(
      'Please review this plan',
      'pr-review',
      (creating) => creatingStates.push(creating),
    );

    expect(launched).toBe(true);
    expect(store.createInstanceWithMessageAndReturnId).toHaveBeenCalledWith({
      message: 'Folders:\nplans\n\nPlease review this plan',
      files: [],
      workingDirectory: '/repo',
      agentId: 'build',
      provider: 'claude',
      model: CLAUDE_MODELS.OPUS_1M,
      reasoningEffort: 'high',
      launchMode: 'orchestrated',
      forceNodeId: undefined,
      typedByPerson: true,
    });
    expect(orchestration.workflowCanTransition).toHaveBeenCalledWith({
      instanceId: 'inst-new',
      templateId: 'pr-review',
      source: 'nl-suggestion',
    });
    expect(orchestration.workflowStart).toHaveBeenCalledWith({
      instanceId: 'inst-new',
      templateId: 'pr-review',
      source: 'nl-suggestion',
    });
    expect(newSessionDraft.clearSent).toHaveBeenCalledWith('project:/repo', expect.anything());
    expect(recentDirs.addDirectory).toHaveBeenCalledWith('/repo', undefined);
    expect(creatingStates).toEqual([true]);
    expect(TestBed.inject(ComposerFocusService).pending()).toEqual({ target: 'inst-new' });
  });

  it.each([
    ['/goal Tidy the notes', '/goal Tidy the notes\n\nFolders:\nplans\n\n'],
    ['/Users/me/notes.md please read', 'Folders:\nplans\n\n/Users/me/notes.md please read'],
  ])('keeps a command first when a folder is attached: %s', async (typed, sent) => {
    await service.onWelcomeStartSessionWithWorkflow(typed, 'pr-review', () => undefined);
    expect(store.createInstanceWithMessageAndReturnId).toHaveBeenCalledWith(expect.objectContaining({ message: sent }));
  });

  it('creates a blank welcome session before starting loop mode', async () => {
    const creatingStates: boolean[] = [];
    const startLoop = vi.fn().mockResolvedValue({ ok: true });

    const launched = await service.onWelcomeStartSessionWithLoop(
      'Please implement this plan',
      {
        initialPrompt: 'Please implement this plan',
        iterationPrompt: 'Continue until done',
        workspaceCwd: '/repo',
        provider: 'claude',
        contextStrategy: 'fresh-child',
      },
      (creating) => creatingStates.push(creating),
      startLoop,
    );

    expect(launched).toBe(true);
    expect(store.createInstanceAndReturnId).toHaveBeenCalledWith({
      workingDirectory: '/repo',
      agentId: 'build',
      provider: 'claude',
      model: CLAUDE_MODELS.OPUS_1M,
      reasoningEffort: 'high',
      launchMode: 'orchestrated',
      forceNodeId: undefined,
    });
    expect(store.createInstanceWithMessageAndReturnId).not.toHaveBeenCalled();
    expect(startLoop).toHaveBeenCalledWith('inst-new', {
      initialPrompt: 'Folders:\nplans\n\nPlease implement this plan',
      iterationPrompt: 'Folders:\nplans\n\nContinue until done',
      workspaceCwd: '/repo',
      provider: 'claude',
      contextStrategy: 'fresh-child',
    });
    expect(newSessionDraft.clearSent).toHaveBeenCalledWith('project:/repo', expect.anything());
    expect(recentDirs.addDirectory).toHaveBeenCalledWith('/repo', undefined);
    expect(creatingStates).toEqual([true]);
    expect(TestBed.inject(ComposerFocusService).pending()).toEqual({ target: 'inst-new' });
  });

  it('asks for the new session\'s message box as soon as it exists, before the slower follow-up work', async () => {
    const focus = TestBed.inject(ComposerFocusService);
    let pendingDuringFollowUp: unknown = 'not reached';
    recentDirs.addDirectory.mockImplementationOnce(async () => { pendingDuringFollowUp = focus.pending(); });

    const result = await service.submitWelcomeMessage('Start here', vi.fn());

    expect(result).toEqual({ ok: true, instanceId: 'inst-new' });
    expect(pendingDuringFollowUp).toEqual({ target: 'inst-new' });
    expect(focus.pending()).toEqual({ target: 'inst-new' });
  });

  it('passes interactive launch mode through normal welcome session creation', async () => {
    newSessionDraft.launchMode.set('interactive');

    const launched = (await service.submitWelcomeMessage(
      'Open a terminal session',
      vi.fn(),
    )).ok;

    expect(launched).toBe(true);
    expect(store.createInstanceWithMessageAndReturnId).not.toHaveBeenCalled();
    expect(store.createInstanceWithMessageResult).toHaveBeenCalledWith({
      message: 'Folders:\nplans\n\nOpen a terminal session',
      files: [],
      workingDirectory: '/repo',
      agentId: 'build',
      provider: 'claude',
      model: CLAUDE_MODELS.OPUS_1M,
      reasoningEffort: 'high',
      launchMode: 'interactive',
      forceNodeId: undefined,
      typedByPerson: true,
    });
  });

  describe('asking for another computer', () => {
    const launch = async () => {
      await service.submitWelcomeMessage('Look at this', vi.fn());
      return store.createInstanceWithMessageResult.mock.calls.at(-1)?.[0] as Record<string, unknown>;
    };

    it('asks when the setting is on and no computer was chosen', async () => {
      settingValues['preferOtherComputers'] = true;
      expect((await launch())['preferOtherComputer']).toBe(true);
    });

    it('does not ask when the setting is off', async () => {
      expect('preferOtherComputer' in (await launch())).toBe(false);
    });

    it('keeps the session here when the person picked This Mac, until they pick otherwise or launch', async () => {
      settingValues['preferOtherComputers'] = true;
      service.onWelcomeNodeChange(null);
      expect('preferOtherComputer' in (await launch())).toBe(false);
      // The launch clears the pick, so the next session asks again.
      expect((await launch())['preferOtherComputer']).toBe(true);
    });

    it('forgets a This Mac pick when the visible session changes', async () => {
      settingValues['preferOtherComputers'] = true;
      service.onWelcomeNodeChange(null);
      service.resetState();
      expect((await launch())['preferOtherComputer']).toBe(true);
    });

    it('keeps a This Mac pick when the screen opened with another computer already chosen, while the visible session is unchanged', async () => {
      settingValues['preferOtherComputers'] = true;
      remoteNodeStore.nodeById.mockReturnValue(makeRemoteNode('connected', true));
      newSessionDraft.nodeId.set('node-1');
      // The same shape as the instance view's effect: it watches the visible session only, then resets the screen.
      const visibleSession = signal('session-1');
      runInInjectionContext(TestBed.inject(Injector), () => effect(() => {
        void visibleSession();
        service.resetState();
      }));
      TestBed.flushEffects();
      expect(service.welcomeSelectedNodeId()).toBe('node-1');

      service.onWelcomeNodeChange(null);
      TestBed.flushEffects();

      expect(service.welcomeSelectedNodeId()).toBeNull();
      expect('preferOtherComputer' in (await launch())).toBe(false);
    });

    it('does not ask when a computer is named or a local model is chosen', async () => {
      settingValues['preferOtherComputers'] = true;
      remoteNodeStore.nodeById.mockReturnValue(makeRemoteNode('connected', true));
      service.onWelcomeNodeChange('node-1');
      expect('preferOtherComputer' in (await launch())).toBe(false);
      service.onWelcomeNodeChange(null);
      service.onWelcomeNodeChange(null);
      newSessionDraft.modelRuntimeTarget.set({ kind: 'local-model', source: 'this-device', endpointProvider: 'ollama', endpointId: 'e', modelId: 'm', selectorId: 's' } as never);
      expect('preferOtherComputer' in (await launch())).toBe(false);
    });
  });

  it('passes the explicit draft yolo override through normal welcome session creation', async () => {
    newSessionDraft.yoloMode.set(true);

    const launched = (await service.submitWelcomeMessage(
      'Delete the stale copy',
      vi.fn(),
    )).ok;

    expect(launched).toBe(true);
    expect(store.createInstanceWithMessageResult).toHaveBeenCalledWith(expect.objectContaining({
      message: 'Folders:\nplans\n\nDelete the stale copy',
      workingDirectory: '/repo',
      yoloMode: true,
    }));
  });

  it('passes the draft hardened toggle through normal welcome session creation', async () => {
    newSessionDraft.hardened.set(true);

    const launched = (await service.submitWelcomeMessage(
      'Investigate the flaky spec',
      vi.fn(),
    )).ok;

    expect(launched).toBe(true);
    expect(store.createInstanceWithMessageResult).toHaveBeenCalledWith(expect.objectContaining({
      workingDirectory: '/repo',
      hardened: true,
    }));
  });

  it('sends signalFence false only for an unhardened fence-off draft', async () => {
    newSessionDraft.signalFenceOff.set(true);
    await service.submitWelcomeMessage('Clean up', vi.fn());
    expect(store.createInstanceWithMessageResult).toHaveBeenLastCalledWith(expect.objectContaining({
      signalFence: false,
    }));

    newSessionDraft.hardened.set(true);
    await service.submitWelcomeMessage('Clean up again', vi.fn());
    expect(store.createInstanceWithMessageResult.mock.lastCall?.[0]).not.toHaveProperty('signalFence');

    newSessionDraft.hardened.set(null);
    newSessionDraft.signalFenceOff.set(false);
    await service.submitWelcomeMessage('And again', vi.fn());
    expect(store.createInstanceWithMessageResult.mock.lastCall?.[0]).not.toHaveProperty('signalFence');
  });

  it('refuses a hardened launch for a provider with no jail evidence, keeping the draft', async () => {
    newSessionDraft.provider.set('ollama');
    newSessionDraft.hardened.set(true);
    const creatingChange = vi.fn();

    const result = await service.submitWelcomeMessage('Check the docs are correct', creatingChange);

    expect(result).toEqual({
      ok: false,
      error: 'Not available for Ollama: turn off "Can only write inside this folder" in Session options or choose Claude, then send again.',
    });
    expect(store.setError).toHaveBeenCalledWith(
      'Not available for Ollama: turn off "Can only write inside this folder" in Session options or choose Claude, then send again.',
    );
    expect(store.createInstanceWithMessageResult).not.toHaveBeenCalled();
    expect(creatingChange).not.toHaveBeenCalled();
  });

  it('launches a hardened Codex session now that Codex is proven in the jail', async () => {
    newSessionDraft.provider.set('codex');
    newSessionDraft.hardened.set(true);

    const result = await service.submitWelcomeMessage('Check the docs are correct', vi.fn());

    expect(result.ok).toBe(true);
    expect(store.createInstanceWithMessageResult).toHaveBeenCalledWith(expect.objectContaining({
      provider: 'codex',
      hardened: true,
    }));
  });

  it('forwards an explicit provider-decide effort instead of collapsing it to the default', async () => {
    // The picker's "Provider — let the provider decide" row stores null. Once a
    // provider has been chosen the draft's effort is authoritative, so null must
    // reach the backend as null rather than being dropped (which would re-apply
    // the app default and make the control do the opposite of its label).
    newSessionDraft.reasoningEffort.set(null);

    const launched = (await service.submitWelcomeMessage('Provider decides', vi.fn())).ok;

    expect(launched).toBe(true);
    expect(store.createInstanceWithMessageResult).toHaveBeenCalledWith(
      expect.objectContaining({ reasoningEffort: null }),
    );
  });

  it('omits reasoning effort entirely for a pristine draft', async () => {
    // A draft that never had a provider picked carries a meaningless null, so
    // the field is omitted and the spawn path applies the app default.
    newSessionDraft.provider.set(null);
    newSessionDraft.reasoningEffort.set(null);

    const launched = (await service.submitWelcomeMessage('Untouched draft', vi.fn())).ok;

    expect(launched).toBe(true);
    const payload = store.createInstanceWithMessageResult.mock.calls[0][0] as Record<string, unknown>;
    expect('reasoningEffort' in payload).toBe(false);
  });

  it('passes local model runtime targets through normal welcome session creation', async () => {
    const modelRuntimeTarget: ModelRuntimeTarget = {
      kind: 'local-model',
      source: 'worker-node',
      selectorId: 'lm://worker-node/node-1/ollama/ollama/qwen',
      nodeId: 'node-1',
      endpointProvider: 'ollama',
      endpointId: 'ollama',
      modelId: 'qwen',
    };
    newSessionDraft.provider.set(null);
    newSessionDraft.model.set('qwen');
    newSessionDraft.modelRuntimeTarget.set(modelRuntimeTarget);
    remoteNodeStore.nodeById.mockReturnValue(makeRemoteNode('connected', true));

    const launched = (await service.submitWelcomeMessage(
      'Use the worker model',
      vi.fn(),
    )).ok;

    expect(launched).toBe(true);
    expect(store.createInstanceWithMessageResult).toHaveBeenCalledWith({
      message: 'Folders:\nplans\n\nUse the worker model',
      files: [],
      workingDirectory: '/repo',
      agentId: 'build',
      provider: undefined,
      model: 'qwen',
      modelRuntimeTarget,
      launchMode: undefined,
      forceNodeId: 'node-1',
      typedByPerson: true,
    });
  });

  it('syncs welcome node selection from the active draft node', async () => {
    const creatingChange = vi.fn();
    newSessionDraft.nodeId.set('node-stale');
    TestBed.flushEffects();
    newSessionDraft.nodeId.set(null);
    TestBed.flushEffects();

    const launched = (await service.submitWelcomeMessage(
      'Start locally',
      creatingChange,
    )).ok;

    expect(launched).toBe(true);
    expect(store.createInstanceWithMessageResult).toHaveBeenCalledWith({
      message: 'Folders:\nplans\n\nStart locally',
      files: [],
      workingDirectory: '/repo',
      agentId: 'build',
      provider: 'claude',
      model: CLAUDE_MODELS.OPUS_1M,
      reasoningEffort: 'high',
      launchMode: 'orchestrated',
      forceNodeId: undefined,
      typedByPerson: true,
    });
  });

  it('blocks launch when the selected node has stale connected status but no live socket', async () => {
    remoteNodeStore.nodeById.mockReturnValue(makeRemoteNode('connected', false));
    service.onWelcomeNodeChange('node-1');
    const creatingChange = vi.fn();

    const launched = (await service.submitWelcomeMessage(
      'Run on the selected node',
      creatingChange,
    )).ok;

    expect(launched).toBe(false);
    expect(store.setError).toHaveBeenCalledWith(
      'The selected computer is no longer connected. Choose another computer or run the session on this computer.',
    );
    expect(store.createInstanceWithMessageResult).not.toHaveBeenCalled();
    expect(creatingChange).not.toHaveBeenCalled();
  });

  it('blocks workflow orchestration for interactive launch mode', async () => {
    newSessionDraft.launchMode.set('interactive');

    const launched = await service.onWelcomeStartSessionWithWorkflow(
      'Please review this plan',
      'pr-review',
      vi.fn(),
    );

    expect(launched).toBe(false);
    expect(store.createInstanceWithMessageAndReturnId).not.toHaveBeenCalled();
    expect(orchestration.workflowCanTransition).not.toHaveBeenCalled();
    expect(TestBed.inject(ComposerFocusService).pending()).toBeNull();
    expect(store.setError).toHaveBeenCalledWith(
      'Interactive Claude sessions are human-driven and cannot start workflows. Switch to Orchestrated to use workflows.',
    );
  });

  it('blocks loop orchestration for interactive launch mode', async () => {
    newSessionDraft.launchMode.set('interactive');
    const startLoop = vi.fn().mockResolvedValue({ ok: true });

    const launched = await service.onWelcomeStartSessionWithLoop(
      'Please implement this plan',
      {
        initialPrompt: 'Please implement this plan',
        iterationPrompt: 'Continue until done',
        workspaceCwd: '/repo',
        provider: 'claude',
        contextStrategy: 'fresh-child',
      },
      vi.fn(),
      startLoop,
    );

    expect(launched).toBe(false);
    expect(store.createInstanceAndReturnId).not.toHaveBeenCalled();
    expect(startLoop).not.toHaveBeenCalled();
    expect(store.setError).toHaveBeenCalledWith(
      'Interactive Claude sessions are human-driven and cannot start Loop Mode. Switch to Orchestrated to use Loop Mode.',
    );
  });

  it('uses the submission-supplied attachments rather than the live draft', async () => {
    // A retry of a composition recovered after a restart has an empty live
    // draft — `pendingFilesByKey` is in-memory only. Reading the draft here
    // would send a text-only message and then delete the images as "accepted".
    newSessionDraft.pendingFiles.set([]);
    newSessionDraft.pendingFolders.set([]);
    const journalled = new File([new Uint8Array(16)], 'pasted-image-1.png', { type: 'image/png' });

    const result = await service.submitWelcomeMessage(
      'recovered prompt',
      vi.fn(),
      'sub-42',
      { draftKey: 'project:/repo', files: [journalled], pendingFolders: ['plans'] },
    );

    expect(result.ok).toBe(true);
    expect(store.createInstanceWithMessageResult).toHaveBeenCalledWith(
      expect.objectContaining({
        files: [journalled],
        message: 'Folders:\nplans\n\nrecovered prompt',
        idempotencyKey: 'sub-42',
      }),
    );
  });

  it('keeps the selected remote node after a failure so a retry still targets it', async () => {
    remoteNodeStore.nodeById.mockReturnValue(makeRemoteNode('connected', true));
    service.onWelcomeNodeChange('node-1');
    store.createInstanceWithMessageResult.mockResolvedValue({ ok: false, error: 'spawn failed' });

    const result = await service.submitWelcomeMessage('try this', vi.fn(), 'sub-1');

    expect(result).toEqual({ ok: false, error: 'spawn failed' });
    // Clearing it here would make the retry silently launch on the local
    // machine instead of the node the user picked.
    expect(service.welcomeSelectedNodeId()).toBe('node-1');
    expect(newSessionDraft.nodeId()).toBe('node-1');
  });

  it('reports the preparation failure reason instead of a bare false', async () => {
    remoteNodeStore.nodeById.mockReturnValue(makeRemoteNode('disconnected', false));
    service.onWelcomeNodeChange('node-1');

    const result = await service.submitWelcomeMessage('go', vi.fn(), 'sub-2');

    expect(result.ok).toBe(false);
    expect(result.ok === false && result.error).toContain('no longer connected');
    expect(store.createInstanceWithMessageResult).not.toHaveBeenCalled();
  });
});
