import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  Component,
  EventEmitter,
  Input,
  Output,
  signal,
  ɵresolveComponentResources as resolveComponentResources,
} from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProviderType } from '../../core/services/provider-state.service';
import { ActionDispatchService } from '../../core/services/action-dispatch.service';
import { InstanceStore } from '../../core/state/instance.store';
import { InstanceMessagingStore } from '../../core/state/instance/instance-messaging.store';
import { DraftService } from '../../core/services/draft.service';
import { KeybindingService } from '../../core/services/keybinding.service';
import { OrchestrationIpcService } from '../../core/services/ipc';
import { PerfInstrumentationService } from '../../core/services/perf-instrumentation.service';
import { PromptSuggestionService } from '../../core/services/prompt-suggestion.service';
import { NewSessionDraftService } from '../../core/services/new-session-draft.service';
import { ProviderStateService } from '../../core/services/provider-state.service';
import { CommandStore } from '../../core/state/command.store';
import { PromptHistoryStore } from '../../core/state/prompt-history.store';
import { SettingsStore } from '../../core/state/settings.store';
import { VoiceConversationStore } from '../../core/voice/voice-conversation.store';
import type { InstanceWaitReason } from '../../../../shared/types/instance.types';
import { PlanQueueIpcService } from '../../core/services/ipc/plan-queue-ipc.service';
import { ToastService } from '../../core/services/toast.service';
import { InputPanelComponent } from './input-panel.component';

const directory = dirname(fileURLToPath(import.meta.url));
const template = readFileSync(resolve(directory, './input-panel.component.html'), 'utf8');
const styles = readFileSync(resolve(directory, './input-panel.component.scss'), 'utf8');

await resolveComponentResources((url) => {
  if (url.endsWith('input-panel.component.html')) return Promise.resolve(template);
  if (url.endsWith('input-panel.component.scss')) return Promise.resolve(styles);
  if (url.endsWith('.html') || url.endsWith('.scss')) return Promise.resolve('');
  return Promise.reject(new Error(`Unexpected component resource: ${url}`));
});

@Component({ selector: 'app-agent-selector', standalone: true, template: '' })
class AgentSelectorStub {
  @Input() selectedAgentId = 'build';
  @Output() agentSelected = new EventEmitter<unknown>();
}
@Component({ selector: 'app-loop-config-panel', standalone: true, template: '' })
class LoopConfigPanelStub {
  @Input() workspaceCwd = '';
  @Input() firstMessageHint = '';
  @Input() seedPrompt: string | null = null;
  @Input() defaultProvider = 'claude';
  @Input() availableProviders: string[] = [];
  @Output() dismissed = new EventEmitter<void>();
  @Output() validityChange = new EventEmitter<boolean>();
  @Output() configChange = new EventEmitter<unknown>();
}
@Component({ selector: 'app-composer-toolbar', standalone: true, template: '' })
class ComposerToolbarStub {
  @Input() instanceId = '';
  @Input() contextUsage: unknown = undefined;
  @Input() provider = 'claude';
  @Input() currentModel: string | undefined = undefined;
  @Input() currentReasoningEffort: unknown = undefined;
  @Input() instanceStatus = 'idle';
  @Input() accountProfileId: string | undefined = undefined;
  @Input() accountRoutingSource: string | undefined = undefined;
}
@Component({ selector: 'app-composer-queue', standalone: true, template: '' })
class ComposerQueueStub {
  @Input() messages: { message: string }[] = [];
  @Input() holdReasonLabel: string | null = null;
  @Input() waitReason: InstanceWaitReason | undefined = undefined;
  @Input() canSteer = false;
  @Input() parked = false;
  @Output() editMessage = new EventEmitter<number>();
  @Output() steerMessage = new EventEmitter<number>();
  @Output() cancelMessage = new EventEmitter<number>();
  @Output() resumeQueue = new EventEmitter<void>();
}
@Component({ selector: 'app-interrupted-continuation', standalone: true, template: '' })
class InterruptedContinuationStub {
  @Input() instanceId = '';
}
@Component({ selector: 'app-composer-autocomplete', standalone: true, template: '' })
class ComposerAutocompleteStub {
  @Input() textarea: HTMLTextAreaElement | null = null;
  @Input() workspaceCwd: string | null = null;
}
@Component({ selector: 'app-image-lightbox', standalone: true, template: '' })
class ImageLightboxStub {
  @Input() items: unknown[] = [];
}

const SAVED_FOLDER = '/work/app';
const GOAL_OBJECTIVE = ['Keep', 'going', 'on', 'the', 'plan', 'named', 'a_plan.md', 'in', 'this', 'folder.'];
const ordinary = { success: true, data: { found: 1, hiddenCopies: 0, hiddenCountComplete: true } };

describe('InputPanelComponent "keep going" with a dropped plan file', () => {
  let fixture: ComponentFixture<InputPanelComponent>;
  let component: InputPanelComponent;
  let planFile: File;
  let sent: string[];
  let removed: File[];
  let getInstance: ReturnType<typeof vi.fn<(id: string) => unknown>>;
  const queue = {
    preview: vi.fn(),
    start: vi.fn(),
  };
  const commands = {
    loadCommands: vi.fn(), commands: signal([]), commandEligibility: vi.fn(() => ({ eligible: true })),
    getCommandByName: vi.fn(), resolveCommand: vi.fn(async () => null), executeCommand: vi.fn(),
  };
  const toast = { show: vi.fn() };
  const settings = signal<Record<string, unknown>>({ providerSignalFenceEnabled: true, planQueueFolders: [SAVED_FOLDER] });

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.stubGlobal('URL', Object.assign(globalThis.URL, {
      createObjectURL: vi.fn(() => 'blob:preview'),
      revokeObjectURL: vi.fn(),
    }));
    queue.preview.mockResolvedValue(ordinary);
    queue.start.mockResolvedValue({ success: true, data: { run: {}, excluded: [] } });
    commands.getCommandByName.mockImplementation((name: string) => (name === 'goal' ? { id: 'builtin-goal', name: 'goal' } : undefined));
    commands.executeCommand.mockResolvedValue({ success: true });
    settings.set({ providerSignalFenceEnabled: true, planQueueFolders: [SAVED_FOLDER] });
    getInstance = vi.fn<(id: string) => unknown>(() => ({ id: 'inst-1' }));
    planFile = new File(['# plan'], 'a_plan.md', { type: 'text/markdown' });
    sent = [];
    removed = [];

    TestBed.resetTestingModule();
    TestBed.overrideComponent(InputPanelComponent, {
      set: {
        template,
        templateUrl: undefined,
        styles: [styles],
        styleUrl: undefined,
        styleUrls: [],
        imports: [
          AgentSelectorStub, LoopConfigPanelStub, ComposerToolbarStub, ComposerQueueStub,
          ComposerAutocompleteStub, ImageLightboxStub, InterruptedContinuationStub,
        ],
      },
    });
    await TestBed.configureTestingModule({
      imports: [InputPanelComponent],
      providers: [
        { provide: CommandStore, useValue: commands },
        { provide: PlanQueueIpcService, useValue: queue },
        { provide: ToastService, useValue: toast },
        { provide: DraftService, useValue: { textVersion: signal(0), getDraft: vi.fn(() => ''), setDraft: vi.fn(), clearDraft: vi.fn() } },
        { provide: PromptSuggestionService, useValue: { getSuggestion: vi.fn(() => null) } },
        { provide: PerfInstrumentationService, useValue: { markComposerLatency: vi.fn(() => vi.fn()) } },
        {
          provide: ProviderStateService,
          useValue: {
            selectedProvider: signal<ProviderType>('claude'), selectedModel: signal('opus'), setProvider: vi.fn(), setModel: vi.fn(),
            getFastModeForProvider: vi.fn(() => false), getLaunchModeForProvider: vi.fn(() => 'orchestrated'),
            rememberFastModeForProvider: vi.fn(), rememberModelForProvider: vi.fn(),
          },
        },
        {
          provide: NewSessionDraftService,
          useValue: {
            revision: signal(0), activeKey: signal('__default__'), prompt: signal(''), provider: signal(null), model: signal(null),
            modelRuntimeTarget: signal(null), reasoningEffort: signal(null), nodeId: signal(null), hardened: signal(null),
            launchMode: signal(null), signalFenceOff: signal(false), yoloMode: signal(null), agentId: signal('build'),
            accountProfileId: signal(null), setAccountProfileId: vi.fn(),
            setProvider: vi.fn(), setModel: vi.fn(), setAgentId: vi.fn(), setYoloMode: vi.fn(), setHardened: vi.fn(),
            setSignalFenceOff: vi.fn(), setModelRuntimeTarget: vi.fn(), setReasoningEffort: vi.fn(), setNodeId: vi.fn(),
            setLaunchMode: vi.fn(), setPrompt: vi.fn(), clearActiveComposer: vi.fn(),
          },
        },
        { provide: SettingsStore, useValue: { defaultYoloMode: signal(false), settings } },
        { provide: ActionDispatchService, useValue: { dispatch: vi.fn() } },
        { provide: InstanceStore, useValue: { getInstance, isQueueParked: () => false, queueRestartHold: { isHeld: () => false } } },
        { provide: InstanceMessagingStore, useValue: { getQueuedMessageCount: vi.fn(() => 0) } },
        { provide: KeybindingService, useValue: { setContext: vi.fn(), onAction: vi.fn(() => vi.fn()) } },
        { provide: OrchestrationIpcService, useValue: { workflowNlSuggest: vi.fn(), workflowCanTransition: vi.fn(), workflowStart: vi.fn() } },
        { provide: PromptHistoryStore, useValue: { requestedRecallEntry: signal(null), getEntriesForRecall: vi.fn(() => []), clearRequestedRecallEntry: vi.fn(), record: vi.fn() } },
        {
          provide: VoiceConversationStore,
          useValue: {
            mode: signal('off'), partialTranscript: signal(''), error: signal(null), errorCode: signal(null),
            transcriptDetached: signal(false), audioLevel: signal(0), updateContext: vi.fn(), stop: vi.fn(),
            detachTranscript: vi.fn(), start: vi.fn(), setTemporaryOpenAiKey: vi.fn(),
          },
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(InputPanelComponent);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('instanceId', 'inst-1');
    fixture.componentRef.setInput('workingDirectory', SAVED_FOLDER);
    fixture.componentRef.setInput('pendingFiles', [planFile]);
    fixture.detectChanges();
    component.sendMessage.subscribe((text) => sent.push(text));
    component.removeFile.subscribe((file) => removed.push(file));
    component.message.set('keep going');
  });

  it('(a) sends a plan in a listed folder to the Plan Queue, clears the message and takes the file off', async () => {
    await component.onSend();

    expect(queue.start).toHaveBeenCalledTimes(1);
    expect(queue.start).toHaveBeenCalledWith({
      parentInstanceId: 'inst-1', kind: 'plans', workspaceCwd: SAVED_FOLDER, glob: '**/a_plan.md',
    });
    expect(toast.show).toHaveBeenCalledWith('Sent to the Plan Queue: a_plan.md. Follow it on the Plan Queue page.', 'success');
    expect(component.message()).toBe('');
    expect(sent).toEqual([]);
    expect(commands.executeCommand).not.toHaveBeenCalled();
    expect(removed).toEqual([planFile]);
  });

  it('(b) sends an ordinary message when the plan is not found in the folder', async () => {
    queue.preview.mockResolvedValue({ success: true, data: { found: 0, hiddenCopies: 0, hiddenCountComplete: true } });

    await component.onSend();

    expect(sent).toEqual(['keep going']);
    expect(queue.start).not.toHaveBeenCalled();
    expect(commands.executeCommand).not.toHaveBeenCalled();
    expect(removed).toEqual([]);
  });

  it('(c) starts /goal by the goal command\'s real id when the folder is not on the saved list', async () => {
    settings.set({ providerSignalFenceEnabled: true, planQueueFolders: ['/work/other'] });

    await component.onSend();

    expect(queue.start).not.toHaveBeenCalled();
    expect(commands.executeCommand).toHaveBeenCalledWith('builtin-goal', 'inst-1', GOAL_OBJECTIVE);
    expect(toast.show).toHaveBeenCalledWith(
      'The Plan Queue cannot take a_plan.md from this folder, so this session is working on it as a goal instead.', 'warning',
    );
    expect(component.message()).toBe('');
    expect(sent).toEqual([]);
    expect(removed).toEqual([planFile]);
  });

  it('(c) also counts a folder linked to Linear as listed', async () => {
    settings.set({ providerSignalFenceEnabled: true, planQueueFolders: [], planQueueLinearFolderLinks: [{ folder: SAVED_FOLDER }] });

    await component.onSend();

    expect(queue.start).toHaveBeenCalledTimes(1);
  });

  it('(d) starts /goal when the queue refuses to start', async () => {
    queue.start.mockResolvedValue({ success: false, error: { message: 'not on a branch' } });

    await component.onSend();

    expect(queue.start).toHaveBeenCalledTimes(1);
    expect(commands.executeCommand).toHaveBeenCalledWith('builtin-goal', 'inst-1', GOAL_OBJECTIVE);
    expect(removed).toEqual([planFile]);
    expect(sent).toEqual([]);
  });

  it('(e) leaves a new-session composer alone', async () => {
    fixture.componentRef.setInput('instanceId', 'new');
    fixture.detectChanges();
    component.message.set('keep going');
    const submit = vi.spyOn(component.submission, 'submit').mockResolvedValue(true);

    await component.onSend();

    expect(queue.preview).not.toHaveBeenCalled();
    expect(queue.start).not.toHaveBeenCalled();
    expect(commands.executeCommand).not.toHaveBeenCalled();
    expect(submit).toHaveBeenCalledWith('keep going');
  });

  it('(f) sends the message normally when /goal fails', async () => {
    settings.set({ providerSignalFenceEnabled: true, planQueueFolders: [] });
    commands.executeCommand.mockResolvedValue({ success: false, error: 'no loops here' });

    await component.onSend();

    expect(toast.show).not.toHaveBeenCalled();
    expect(sent).toEqual(['keep going']);
    expect(removed).toEqual([]);
  });

  it('(f) sends the message normally when the store has no goal command', async () => {
    settings.set({ providerSignalFenceEnabled: true, planQueueFolders: [] });
    commands.getCommandByName.mockReturnValue(undefined);

    await component.onSend();

    expect(commands.executeCommand).not.toHaveBeenCalled();
    expect(toast.show).not.toHaveBeenCalled();
    expect(sent).toEqual(['keep going']);
    expect(removed).toEqual([]);
  });

  it('(g) starts /goal without starting a queue job when the folder is not a Git repository', async () => {
    queue.preview.mockResolvedValue({ success: false, error: { message: 'not a git repository' } });

    await component.onSend();

    expect(queue.start).not.toHaveBeenCalled();
    expect(commands.executeCommand).toHaveBeenCalledWith('builtin-goal', 'inst-1', GOAL_OBJECTIVE);
    expect(sent).toEqual([]);
    expect(component.message()).toBe('');
  });

  it('(h) says the plan is already in a run, and starts nothing else, when another run holds it', async () => {
    queue.start.mockResolvedValue({ success: true, data: { run: {}, excluded: ['/work/app/docs/plans/a_plan.md'] } });

    await component.onSend();

    expect(toast.show).toHaveBeenCalledWith('a_plan.md is already in a Plan Queue run. Follow it on the Plan Queue page.', 'warning');
    expect(component.message()).toBe('');
    expect(commands.executeCommand).not.toHaveBeenCalled();
    expect(sent).toEqual([]);
    expect(removed).toEqual([planFile]);
  });

  it('(i) sends an ordinary message in a chat with no live session', async () => {
    getInstance.mockReturnValue(undefined);

    await component.onSend();

    expect(queue.preview).not.toHaveBeenCalled();
    expect(queue.start).not.toHaveBeenCalled();
    expect(commands.executeCommand).not.toHaveBeenCalled();
    expect(sent).toEqual(['keep going']);
    expect(removed).toEqual([]);
  });

  it('sends anything that is not a go-ahead as an ordinary message', async () => {
    component.message.set('keep going and also fix the tests');

    await component.onSend();

    expect(queue.preview).not.toHaveBeenCalled();
    expect(sent).toEqual(['keep going and also fix the tests']);
  });

  it('leaves the other session\'s message and files alone when the session is switched while the queue answers', async () => {
    queue.start.mockImplementation(async () => {
      fixture.componentRef.setInput('instanceId', 'inst-2');
      return { success: true, data: { run: {}, excluded: [] } };
    });

    await component.onSend();

    expect(toast.show).toHaveBeenCalledTimes(1);
    expect(removed).toEqual([]);
    expect(component.message()).toBe('keep going');
  });
});
