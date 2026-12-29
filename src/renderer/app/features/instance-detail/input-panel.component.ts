/**
 * Input Panel Component - Text input for sending messages to Claude
 */

import { composerSendDisabledReason, voiceTooltipParts } from './input-panel-tooltips';
import { AppIconButtonDirective } from '../../shared/tooltip/icon-button.directive';
import { copyFor } from '../../shared/tooltip/tooltip-copy';
import {
  afterNextRender,
  Component,
  ChangeDetectionStrategy,
  computed,
  effect,
  ElementRef,
  HostListener,
  inject,
  Injector,
  input,
  OnDestroy,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { DOCUMENT } from '@angular/common';
import { AioTooltipDirective } from '../../shared/tooltip/aio-tooltip.directive';
import { composerAttachmentDisabledReason, composerAttachmentProvider } from './composer-attachment-support';
import { runtimePreviewIdentityOf } from './runtime-change-preview.controller';
import { hardenedProviderName, isHardenedModeSupported } from '../../../../shared/hardened-mode-support';
import { CopilotAccountChipComponent } from '../../shared/components/copilot-account-chip.component';
import { ProviderAccountChipComponent } from '../../shared/components/provider-account-chip.component';
import { CommandStore } from '../../core/state/command.store';
import type { ExtendedCommand } from '../../core/state/command.store';
import { ActionDispatchService } from '../../core/services/action-dispatch.service';
import { DraftService } from '../../core/services/draft.service';
import { ComposerFocusService } from '../../core/services/composer-focus.service';
import { KeybindingService, type KeybindingEvent } from '../../core/services/keybinding.service';
import { FileIpcService, OrchestrationIpcService } from '../../core/services/ipc';
import { InstanceIpcService } from '../../core/services/ipc/instance-ipc.service';
import { ElectronIpcService } from '../../core/services/ipc/electron-ipc.service';
import { InstanceStore } from '../../core/state/instance.store';
import {
  VoiceConversationSessionContext,
  VoiceConversationStore,
} from '../../core/voice/voice-conversation.store';
import { PromptSuggestionService } from '../../core/services/prompt-suggestion.service';
import { PerfInstrumentationService } from '../../core/services/perf-instrumentation.service';
import { PromptHistoryStore } from '../../core/state/prompt-history.store';
import { AgentSelectorComponent } from '../agents/agent-selector.component';
import { CompactModelPickerComponent } from '../models/compact-model-picker.component';
import { LoopConfigPanelComponent } from '../loop/loop-config-panel.component';
import { LoopPanelOpenerService } from '../loop/loop-panel-opener.service';
import type { LoopStartConfigInput } from '../../core/services/ipc/loop-ipc.service';
import {
  DEFAULT_INSTANCE_PROVIDERS,
} from '../models/provider-menu.constants';
import type {
  PendingSelection,
  PickerProvider,
} from '../models/compact-model-picker.types';
import { ProviderStateService, type ProviderType } from '../../core/services/provider-state.service';
import { NewSessionDraftService } from '../../core/services/new-session-draft.service';
import { SettingsStore } from '../../core/state/settings.store';
import { getPrimaryModelForProvider, normalizeModelForProvider } from '../../../../shared/types/provider.types';
import type { ReasoningEffort } from '../../../../shared/types/provider.types';
import type { AgentProfile } from '../../../../shared/types/agent.types';
import type { CommandResolutionResult } from '../../../../shared/types/command.types';
import {
  PROMPT_HISTORY_STASH_KEY_PREFIX,
  createPromptHistoryEntryId,
  type PromptHistoryEntry,
} from '../../../../shared/types/prompt-history.types';
import {
  isCaretOnFirstVisualLine,
  isCaretOnLastVisualLine,
} from '../../core/services/textarea-caret-position.util';
import {
  COMPOSER_EDITING_ACTIONS,
  ComposerUndoStack,
  KillRing,
  applyComposerEditingActionToTextarea,
  type ComposerEditingAction,
} from './composer-editing';
import { ComposerAutocompleteComponent } from './composer-autocomplete';
import { FixedAboveDirective } from '../../shared/fixed-above.directive';
import {
  ComposerQueueComponent,
  type ComposerQueuedMessage,
} from './composer-queue.component';
import type {
  ContextUsage,
  InstanceLaunchMode,
  InstanceProvider,
  InstanceStatus,
  OutputMessage,
} from '../../core/state/instance/instance.types';
import type { InstanceRuntimeSummary } from '../../../../shared/types/local-model-runtime.types';
import {
  INTERACTIVE_LAUNCH_MODE_AVAILABLE,
  type InstanceWaitReason,
  type DesiredRuntime,
} from '../../../../shared/types/instance.types';
import type { AccountRouteSource } from '../../../../shared/types/provider-account.types';
import { ComposerToolbarComponent } from './composer-toolbar.component';
import { QuickAskPanelComponent } from './quick-ask-panel.component';
import { ColdCacheChipComponent } from './cold-cache-chip.component';
import { ColdCacheResumeService } from './cold-cache-resume.service';
import { setTextareaValueAtEnd } from './input-panel-textarea';
import { ComposerQuotaNoticeComponent } from './composer-quota-notice.component';
import { CAPABILITY_WORDS, describePostureSentence, postureFromInstance } from '../../../../shared/session-posture';
import { ComposerBannersComponent } from './composer-banners.component';
import { ToolLoopBannerComponent } from './tool-loop-banner.component';
import { ComposerRecoveryBannerComponent } from './composer-recovery-banner.component';
import { RunReadinessBannerComponent, RunReadinessGate } from './run-readiness-banner.component';
import { runRestoreFrame } from './restore-frame';
import {
  tryStartLoopFromPanel,
  type LoopStartRequestPayload,
} from './input-panel-loop-start';
import { tryKeepGoingOnPlan } from './keep-going-plan';
import { PlanQueueIpcService } from '../../core/services/ipc/plan-queue-ipc.service';
import { ComposerFilePreviews } from './composer-file-previews';
import { ToastService } from '../../core/services/toast.service';
import {
  NewSessionSubmissionController,
  NOT_SENT_AFTER_MOVING,
  type NewSessionSubmitRequest,
} from './input-panel-new-session-submit';
import { ComposerSubmissionService } from '../../core/services/composer-submission.service';
import type { ComposerSubmissionRecord } from '../../core/services/composer-submission.types';
import { InterruptedContinuationComponent } from './interrupted-continuation.component';
import { UserInputRequestRegistry } from './user-input-request.registry';
import {
  ImageLightboxComponent,
  type LightboxItem,
} from '../../shared/components/image-lightbox/image-lightbox.component';
import type { NlWorkflowSuggestion } from '../../../../shared/types/workflow.types';
import {
  commandSuggestionText,
  defaultWakeupLocal,
  formatWaitReasonLabel,
  formatFileSize,
  formatVoiceStatusLabel,
  getFolderDisplayName,
  parseWakeupLocal,
  startsWithLikelyPath,
  toLoopPickerProvider,
} from './input-panel-formatters';
import { createComposerHint } from './composer-hint';
import { mergeComposerRestoreText } from './composer-restore-text';
import { fuzzyRank } from '../../shared/utils/fuzzy';
import { InlineHintComponent } from '../../shared/hint/inline-hint.component';
import { shouldHintQueuedWhileLooping } from '../../../../shared/types/hint-policy';
import { LoopStore } from '../../core/state/loop.store';
import {
  stepPromptRecall,
  type PromptRecallDirection,
} from './input-panel-prompt-recall';

const LOOP_START_ACK_TIMEOUT_MS = 30_000;

@Component({
  selector: 'app-input-panel',
  standalone: true,
  imports: [InlineHintComponent,
    InterruptedContinuationComponent,
    AioTooltipDirective,
    AppIconButtonDirective,
    AgentSelectorComponent,
    CompactModelPickerComponent,
    ComposerAutocompleteComponent,
    FixedAboveDirective,
    ComposerBannersComponent,
    ToolLoopBannerComponent,
    ComposerQueueComponent,
    ComposerRecoveryBannerComponent,
    ComposerToolbarComponent,
    QuickAskPanelComponent,
    ColdCacheChipComponent,
    ComposerQuotaNoticeComponent,
    RunReadinessBannerComponent,
    LoopConfigPanelComponent,
    ImageLightboxComponent,
    CopilotAccountChipComponent,
    ProviderAccountChipComponent,
  ],
  templateUrl: './input-panel.component.html',
  styleUrl: './input-panel.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class InputPanelComponent implements OnDestroy {
  protected readonly copy = copyFor;
  protected readonly sendDisabledReason = computed(() => composerSendDisabledReason(this));
  protected readonly voiceTooltip = computed(() => voiceTooltipParts(this));
  private document = inject(DOCUMENT);
  private injector = inject(Injector);
  private composerFocus = inject(ComposerFocusService);
  protected commandStore = inject(CommandStore);
  private draftService = inject(DraftService);
  private suggestionService = inject(PromptSuggestionService);
  private perf = inject(PerfInstrumentationService);
  private providerState = inject(ProviderStateService);
  protected newSessionDraft = inject(NewSessionDraftService);
  private settingsStore = inject(SettingsStore);
  private actionDispatch = inject(ActionDispatchService);
  private keybindingService = inject(KeybindingService);
  private orchestrationIpc = inject(OrchestrationIpcService);
  private instanceIpc = inject(InstanceIpcService);
  private electronIpc = inject(ElectronIpcService);
  private instanceStoreRef = inject(InstanceStore);
  protected coldCache = inject(ColdCacheResumeService);
  private promptHistoryStore = inject(PromptHistoryStore);
  private loopPanelOpener = inject(LoopPanelOpenerService);
  private submissions = inject(ComposerSubmissionService);
  private questions = inject(UserInputRequestRegistry);
  protected voice = inject(VoiceConversationStore);
  private fileIpc = inject(FileIpcService);
  private toast = inject(ToastService);
  private planQueueIpc = inject(PlanQueueIpcService);
  private filePreviews = new ComposerFilePreviews((file) => this.fileIpc.convertHeicToJpeg(file));
  private textareaRef = viewChild<ElementRef<HTMLTextAreaElement>>('textareaRef');
  private wakeupControlRef = viewChild<ElementRef<HTMLElement>>('wakeupControl');
  private imageLightbox = viewChild(ImageLightboxComponent);

  instanceId = input.required<string>();
  disabled = input<boolean>(false);
  /** The host explains why this composer is paused. */
  disabledReason = input<string | null>(null);
  placeholder = input<string>('Send a message...');
  pendingFiles = input<File[]>([]);
  pendingFolders = input<string[]>([]);
  queuedCount = input<number>(0);
  queuedMessages = input<ComposerQueuedMessage[]>([]);
  isBusy = input<boolean>(false);
  isCompacting = input<boolean>(false);
  isRespawning = input<boolean>(false);
  outputMessages = input<OutputMessage[]>([]);
  instanceStatus = input<InstanceStatus>('idle');
  provider = input<InstanceProvider>('claude');
  attachmentProviderOverride = input<string | null>(null);
  currentModel = input<string | undefined>(undefined);
  currentReasoningEffort = input<ReasoningEffort | null | undefined>(undefined);
  runtimeSummary = input<InstanceRuntimeSummary | undefined>(undefined);
  /** Provider/model change queued while busy — forwarded to the composer toolbar's pending chip. */
  desiredRuntime = input<DesiredRuntime | undefined>(undefined);
  /** Claude/Codex pool account this live session runs on — forwarded to the toolbar chip. */
  accountProfileId = input<string | null | undefined>(undefined);
  accountRoutingSource = input<AccountRouteSource | null | undefined>(undefined);
  workingDirectory = input<string | null>(null);
  loopChatId = input<string | null>(null);
  contextUsage = input<ContextUsage | undefined>(undefined);
  residentClaude = input(false);
  /** Host opt-in: only the instance-detail composer compacts first; Chat's send path does not. */
  coldCacheCompactFirst = input(false);
  remoteExecution = input(false);
  readonly quickAskOpen = signal(false);
  isReplayFallback = input<boolean>(false);
  showWakeupControls = input<boolean>(false);
  hasThreadWakeups = input<boolean>(false);
  showWakeupReviveToggle = input<boolean>(false);
  waitReason = input<InstanceWaitReason | undefined>(undefined);

  readonly holdReasonLabel = computed<string | null>(() => formatWaitReasonLabel(this.waitReason()));
  readonly runReadiness = new RunReadinessGate(this.provider);
  readonly attachmentDisabledReason = computed(() => composerAttachmentDisabledReason(this, this.newSessionDraft.modelRuntimeTarget));
  readonly attachDisabledTip = computed(() => !this.attachmentDisabledReason() ? 'Add files'
    : composerAttachmentProvider(this, this.newSessionDraft.modelRuntimeTarget) === 'antigravity' ? copyFor('composer.attachAntigravity')
    : copyFor('composer.attachLocalModel'));

  // Computed preview data for pending files
  pendingFilePreviews = computed(() => {
    const files = this.pendingFiles();
    return files.map(file => {
      // Null for non-images, and for a HEIC photo until its JPEG thumbnail is ready.
      const thumbnail = this.filePreviews.thumbnailFor(file);
      return {
        file,
        isImage: thumbnail !== null,
        previewUrl: thumbnail ?? '',
        size: formatFileSize(file.size),
      };
    });
  });

  // Items shown in the full-screen lightbox (mirrors pendingFilePreviews order)
  lightboxItems = computed<LightboxItem[]>(() =>
    this.pendingFilePreviews().map(preview => ({
      name: preview.file.name,
      src: preview.previewUrl,
      isImage: preview.isImage,
      size: preview.size,
    })),
  );

  openLightbox(file: File): void {
    const index = this.pendingFilePreviews().findIndex(preview => preview.file === file);
    if (index >= 0) {
      this.imageLightbox()?.open(index);
    }
  }

  sendMessage = output<string>();
  /**
   * New-session submission. Unlike `sendMessage` this carries an
   * `onResolved` callback: the composer is not cleared until the handler
   * confirms an instance id.
   */
  newSessionSubmit = output<NewSessionSubmitRequest>();
  steerMessage = output<string>();
  startSessionWithWorkflow = output<{ message: string; templateId: string }>();
  draftStarted = output<void>();
  executeCommand = output<{ commandId: string; args: string[] }>();
  removeFile = output<File>();
  removeFolder = output<string>();
  addFiles = output<void>();
  createWakeup = output<{
    prompt: string;
    runAt: number;
    intervalMinutes?: number;
    reviveIfArchived: boolean;
  }>();
  cancelWakeups = output<void>();
  cancelQueuedMessage = output<number>(); // Emits the index of the message to cancel
  editQueuedMessage = output<number>();
  steerQueuedMessage = output<number>();
  resendEdited = output<{
    messageIndex: number;
    messageId?: string;
    text: string;
    attachments?: OutputMessage['attachments'];
    retryMode: 'transcript-only';
  }>();
  loopStartRequested = output<LoopStartRequestPayload>();
  /**
   * Emitted when the user clicks the stop button rendered in place of the
   * send button while the instance is busy/respawning. The parent should
   * interrupt the active turn (same effect as pressing Esc).
   */
  interruptRequested = output<void>();

  /**
   * New-session submission state: in-flight flag, last error, and the unsent
   * composition recovered from the durable journal.
   */
  readonly submission = new NewSessionSubmissionController({
    submissions: this.submissions,
    draftKey: () => this.newSessionDraft.activeKey(),
    workingDirectory: () => this.workingDirectory(),
    pendingFolders: () => this.pendingFolders(),
    pendingFiles: () => this.pendingFiles(),
    currentText: () => this.message(),
    isDraftComposer: () => this.isDraftComposer(),
    emit: (request) => this.newSessionSubmit.emit(request),
    clearComposer: (sent) => this.clearSentDraft(sent),
  });

  loopArmed = signal(false);
  showLoopPanel = signal(false);
  /** Seed value pushed into the loop-config panel's `seedPrompt` input
   *  when the user clicks "Reattempt" on a past loop run. Bumped via a
   *  monotonic id (consumed alongside `LoopPanelOpenerService.pending`)
   *  so two reattempts of the same prompt still re-seed the panel. */
  protected pendingSeedPrompt = signal<string | null>(null);
  /** True while a loop start IPC is in flight. Prevents double-start races
   *  (Send + Enter, Enter + Enter, etc.). Reset by the parent's resolver. */
  loopStarting = signal(false);
  /** Last error message from a failed loop start. Surfaced inline above the
   *  composer so the user knows what happened — input is preserved. */
  loopStartError = signal<string | null>(null);

  /** Latest config emitted by the panel via (configChange). Null while panel
   *  is closed or has invalid input. We mirror it here instead of using a
   *  viewChild because signal-based viewChild + @if has timing surprises. */
  private latestLoopConfig = signal<LoopStartConfigInput | null>(null);
  /** Latest validity from the panel via (validityChange). */
  private latestLoopValid = signal(false);

  /** True when the currently armed loop config validates. */
  loopPanelValid = computed(() => {
    if (!this.loopArmed()) return true;
    return this.latestLoopValid();
  });

  onLoopConfigChange(config: LoopStartConfigInput | null): void {
    this.latestLoopConfig.set(config);
  }

  onLoopValidityChange(valid: boolean): void {
    this.latestLoopValid.set(valid);
  }

  /** The panel's Close button is the off switch: closing it puts Send back to an ordinary send. */
  onLoopPanelDismissed(): void {
    this.showLoopPanel.set(false);
    this.loopArmed.set(false);
    this.loopStartError.set(null);
    this.pendingSeedPrompt.set(null);
  }

  /**
   * Pull the panel's current config, route textarea/panel prompts to
   * `initialPrompt` (iter 0) and `iterationPrompt` (iter 1+), serialize
   * attachments, and emit a loop-start request. Called when the user hits
   * Send (or Enter) while the panel is open.
   *
   * Critically: textarea + panel are NOT cleared until the parent reports
   * a successful start via `onResolved(true)`. Any IPC/coordinator failure
   * bounces back through `onResolved(false, message)` and we restore the
   * panel + show the error so the user doesn't lose work.
   */
  private async tryStartLoopFromPanel(): Promise<boolean> {
    return tryStartLoopFromPanel({
      sessionId: () => this.composerTarget(),
      notify: (message, kind = 'warning') => this.toast.show(message, kind),
      isLoopStarting: () => this.loopStarting(),
      panelConfig: () => this.latestLoopConfig(),
      message: () => this.message(),
      setMessage: (value) => this.message.set(value),
      pendingFiles: () => this.pendingFiles(),
      convertHeic: (file) => this.fileIpc.convertHeicToJpeg(file),
      setLoopStarting: (value) => this.loopStarting.set(value),
      setLoopArmed: (value) => this.loopArmed.set(value),
      setShowLoopPanel: (value) => this.showLoopPanel.set(value),
      setLoopStartError: (value) => this.loopStartError.set(value),
      requestLoopStart: (payload) => this.loopStartRequested.emit(payload),
    }, LOOP_START_ACK_TIMEOUT_MS);
  }

  editMode = signal(false);
  private stashedDraft = signal<string | null>(null);
  private editMessageIndex = signal<number | null>(null);

  protected readonly hasConversation = computed(() => this.outputMessages().some(m => m.type === 'user' || m.type === 'assistant'));

  private lastUserMessage = computed(() => {
    const msgs = this.outputMessages();
    for (let i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i].type === 'user') {
        return {
          text: msgs[i].content,
          bufferIndex: i,
          messageId: msgs[i].id,
          attachments: msgs[i].attachments,
        };
      }
    }
    return null;
  });

  message = signal('');
  showCommandSuggestions = signal(false);
  selectedCommandIndex = signal(0);
  slashResolution = signal<CommandResolutionResult | null>(null);
  private recallIndex = signal<number | null>(null);
  private recalledEntryId = signal<string | null>(null);
  private recallEntries = computed(() =>
    this.promptHistoryStore.getEntriesForRecall({
      scope: 'project',
      instanceId: this.instanceId(),
      workingDirectory: this.workingDirectory(),
    })
  );
  // Computed: filter commands based on input
  filteredCommands = computed(() => {
    const msg = this.message();
    if (this.questions.hasWaitingQuestion(this.instanceId()) || !msg.startsWith('/')) return [];

    const query = msg.slice(1).toLowerCase().split(/\s/)[0];
    const commands = this.commandStore.commands();

    const visible = commands.filter((command) => {
      const eligibility = this.commandEligibility(command);
      return eligibility.eligible || command.applicability?.hideWhenIneligible !== true;
    });

    if (!query) return visible.slice(0, 8); // Show first 8 commands when just "/" is typed

    return fuzzyRank(query, visible, commandSuggestionText)
      .slice(0, 8)
      .map(result => result.item);
  });
  resolutionCommands = computed((): ExtendedCommand[] => {
    const resolution = this.slashResolution();
    if (!resolution) return [];
    if (resolution.kind === 'fuzzy') {
      return resolution.suggestions as ExtendedCommand[];
    }
    if (resolution.kind === 'ambiguous') {
      return resolution.candidates as ExtendedCommand[];
    }
    return [];
  });
  visibleCommandSuggestions = computed(() => {
    if (this.questions.hasWaitingQuestion(this.instanceId())) return [];
    const resolution = this.resolutionCommands();
    return resolution.length > 0 ? resolution : this.filteredCommands();
  });

  slashResolutionLabel = computed(() => {
    const resolution = this.slashResolution();
    if (!resolution) return null;
    if (resolution.kind === 'fuzzy') {
      return `Did you mean one of these commands for /${resolution.query}?`;
    }
    if (resolution.kind === 'ambiguous') {
      return `/${resolution.query} matches more than one command`;
    }
    if (resolution.kind === 'none') {
      return `No command found for /${resolution.query}`;
    }
    return null;
  });
  slashCommandError = computed(() => {
    const resolution = this.slashResolution();
    if (!this.showCommandSuggestions() || resolution?.kind !== 'none') return null;

    const commandText = resolution.query ? `/${resolution.query}` : '/';
    return `No slash command found for ${commandText}. Messages that start with / are treated as commands; start with regular text if you meant to send a path.`;
  });

  isDraftComposer = computed(() => this.instanceId() === 'new');
  /** The folder a new session will start in; its commands are not those of a selected session's folder. */
  private readonly draftFolder = computed(() => this.isDraftComposer() ? this.workingDirectory() ?? undefined : undefined);
  coldCacheOffered = computed(() => this.coldCacheCompactFirst() && !this.isDraftComposer());
  /**
   * UX3 — the composer's primary control. Its only content is a glyph
   * (`↑` / `↻`), so without this it has NO accessible name at all: a screen
   * reader announces an unlabelled button. One string serves as both the
   * tooltip and the accessible name (the TooltipIconButton contract), and the
   * glyph is `aria-hidden` so it is not announced as the name.
   */
  readonly sendButtonLabel = computed(() => {
    if (this.loopStarting()) return 'Starting loop…';
    if (this.submission.submitting()) return 'Sending…';
    if (this.loopArmed()) return 'Start loop';
    if (this.coldCacheOffered() && this.coldCache.shouldCompactFirst(this.instanceId())) return 'Compact and send';
    return this.isInitializing() || this.isSteeringTarget()
      ? 'Queue message'
      : 'Send message';
  });
  readonly isInitializing = computed(() => {
    const status = this.instanceStatus();
    return status === 'initializing' || status === 'waking';
  });
  readonly isSteeringTarget = computed(() => {
    const status = this.instanceStatus();
    return status === 'busy'
      || status === 'processing'
      || status === 'thinking_deeply'
      || status === 'waiting_for_permission'
      || status === 'respawning'
      || status === 'interrupting'
      || status === 'cancelling'
      || status === 'interrupt-escalating';
  });
  /**
   * B7 — is this instance's queue held back after a Stop?
   *
   * Read from the store rather than passed in: the parked state is owned by the
   * messaging store, and threading it through the parent would give two sources
   * of truth for the same fact.
   */
  private readonly loopStoreForHints = inject(LoopStore);

  /** UX5 — predicate lives in `hint-policy.ts` beside the copy it gates. */
  readonly showQueuedWhileLoopingHint = computed(() => shouldHintQueuedWhileLooping(
    this.queuedMessages().length,
    this.loopStoreForHints.runningChatIds().has(this.instanceId()),
  ));

  readonly queueParked = computed(() => this.instanceStoreRef.isQueueParked(this.instanceId()));
  readonly composerRuntimeIdentity = computed(() => runtimePreviewIdentityOf(this.instanceStoreRef.getInstance(this.instanceId())));

  /** B7 — the Resume button on the parked-queue banner. */
  onResumeQueue(): void {
    this.instanceStoreRef.resumeParkedQueue(this.instanceId());
  }

  readonly queueHeldForRestart = computed(() => this.instanceStoreRef.queueRestartHold.isHeld(this.instanceId()));

  onSendHeldQueue(): void {
    void this.instanceStoreRef.queueRestartHold.sendNow(this.instanceId());
  }

  readonly canSteerActiveTurn = computed(() => {
    const status = this.instanceStatus();
    return status === 'busy'
      || status === 'processing'
      || status === 'thinking_deeply'
      || status === 'waiting_for_permission';
  });
  /**
   * Stop shows whenever a turn is running or recovering, whatever is typed, armed
   * (loop) or disabled (emergency context) in the composer. With something to send
   * it sits beside Send/Steer as a small button; otherwise it is the main button.
   * Esc interrupts in every case.
   */
  readonly showStopButton = computed(() => this.isBusy() || this.isRespawning());
  selectedProvider = computed(() =>
    this.isDraftComposer()
      ? (this.newSessionDraft.provider() ?? this.providerState.selectedProvider())
      : this.providerState.selectedProvider()
  );
  selectedModel = computed(() =>
    this.isDraftComposer()
      ? (
          (() => {
            const provider = this.selectedProvider();
            const draftProvider = this.newSessionDraft.provider();
            const fallbackModel =
              draftProvider && draftProvider !== 'auto'
                ? (getPrimaryModelForProvider(provider) ?? this.providerState.selectedModel())
                : this.providerState.selectedModel();

            return normalizeModelForProvider(
              provider,
              this.newSessionDraft.model(),
              fallbackModel,
            ) ?? fallbackModel;
          })()
        )
      : this.providerState.selectedModel()
  );

  readonly selectedAgentId = computed(() => this.newSessionDraft.agentId());

  onAgentSelected(agent: AgentProfile): void {
    this.newSessionDraft.setAgentId(agent.id);
  }

  /**
   * The compact picker's two-way selection bound to the draft composer.
   * Maps the new-session draft's `auto`/`null` provider to the picker's
   * default `'claude'` (which the user can change). Reads update the
   * picker via `[selection]`; writes flow back through
   * `onCompactPickerSelectionChange`.
   */
  /** Set by <app-copilot-account-chip> when Copilot routing is unresolved. */
  readonly copilotRouteBlocked = signal(false);
  /** The Copilot account this draft resolved to, sent with the create. */
  readonly copilotAccountProfileId = signal<string | null>(null);

  onCopilotRouteBlocked(blocked: boolean): void {
    this.copilotRouteBlocked.set(blocked);
  }

  onCopilotAccountResolved(profileId: string | null): void {
    this.copilotAccountProfileId.set(profileId);
    // Carried on the draft so the create sends the account the user was shown,
    // not whatever the rules resolve to a moment later.
    this.newSessionDraft.setCopilotAccountProfileId(profileId);
  }

  readonly draftPickerSelection = computed<PendingSelection>(() => {
    const modelRuntimeTarget = this.newSessionDraft.modelRuntimeTarget();
    if (modelRuntimeTarget?.kind === 'local-model') {
      return {
        provider: 'local-model',
        model: modelRuntimeTarget.selectorId,
        reasoning: null,
        modelRuntimeTarget,
      };
    }

    const provider = this.newSessionDraft.provider();
    const pickerProvider: PickerProvider = (provider && provider !== 'auto')
      ? (provider as PickerProvider)
      : 'claude';
    return {
      provider: pickerProvider,
      model: this.newSessionDraft.model(),
      reasoning: this.newSessionDraft.reasoningEffort(),
    };
  });

  /** Provider list shown in the compact picker on the new-session surface. */
  readonly draftPickerProviders: PickerProvider[] = DEFAULT_INSTANCE_PROVIDERS;
  readonly draftSelectedNodeId = computed(() => this.newSessionDraft.nodeId());
  readonly loopProviderOptions: PickerProvider[] = DEFAULT_INSTANCE_PROVIDERS;
  readonly loopDefaultProvider = computed<PickerProvider>(() =>
    toLoopPickerProvider(
      this.isDraftComposer()
        ? this.selectedProvider()
        : this.provider(),
    ),
  );

  onCompactPickerSelectionChange(selection: PendingSelection): void {
    this.newSessionDraft.setModelRuntimeTarget(selection.modelRuntimeTarget ?? null);
    if (selection.provider === 'local-model') {
      if (selection.modelRuntimeTarget?.kind === 'local-model' && selection.modelRuntimeTarget.nodeId) {
        this.newSessionDraft.setNodeId(selection.modelRuntimeTarget.nodeId);
      }
      this.newSessionDraft.setReasoningEffort(null);
      return;
    }

    // Order matters: setProvider clears model+reasoning to per-provider
    // remembered defaults. Apply provider first, then overwrite model and
    // reasoning with the picker's chosen values.
    this.newSessionDraft.setProvider(selection.provider as ProviderType);
    this.newSessionDraft.setModel(selection.model);
    this.newSessionDraft.setReasoningEffort(selection.reasoning);
  }

  /** Effective YOLO mode: draft override ?? settings default */
  effectiveYoloMode = computed(() => {
    const draftValue = this.newSessionDraft.yoloMode();
    return draftValue ?? this.settingsStore.defaultYoloMode();
  });
  readonly draftPostureSentence = computed(() => describePostureSentence({
    ...postureFromInstance({
      agentId: this.selectedAgentId(), yoloMode: this.effectiveYoloMode(),
      hardened: this.draftHardened() && !this.hardenedUnavailable(),
    }),
    signalFenceOff: this.draftFenceOff() && !this.draftHardened(),
    interactive: this.effectiveLaunchMode() === 'interactive',
  }));
  /** The Session options panel on the new-session row. */
  readonly draftOptionsOpen = signal(false);

  /** Fast mode is supported by Claude and Codex and remembered per provider. */
  readonly showDraftFastModeToggle = computed(() => {
    const provider = this.selectedProvider();
    return this.isDraftComposer() && (provider === 'claude' || provider === 'codex');
  });

  readonly effectiveDraftFastMode = computed(() =>
    this.providerState.getFastModeForProvider(this.selectedProvider()),
  );

  onToggleDraftFastMode(): void {
    const provider = this.selectedProvider();
    if (provider !== 'claude' && provider !== 'codex') {
      return;
    }

    this.providerState.rememberFastModeForProvider(
      provider,
      !this.effectiveDraftFastMode(),
    );
  }

  readonly effectiveLaunchMode = computed<InstanceLaunchMode>(() => {
    if (this.selectedProvider() !== 'claude') {
      return 'orchestrated';
    }
    return this.newSessionDraft.launchMode()
      ?? this.providerState.getLaunchModeForProvider('claude');
  });

  readonly showLaunchModeSelector = computed(() =>
    INTERACTIVE_LAUNCH_MODE_AVAILABLE
      && this.isDraftComposer()
      && this.selectedProvider() === 'claude',
  );

  onLaunchModeSelected(launchMode: InstanceLaunchMode): void {
    this.newSessionDraft.setLaunchMode(launchMode);
  }

  // Ghost text suggestion state
  ghostSuggestion = signal<string | null>(null);
  nlWorkflowSuggestion = signal<NlWorkflowSuggestion | null>(null);
  nlWorkflowSuggestionError = signal<string | null>(null);
  showVoiceKeyInput = signal(false);
  temporaryVoiceKey = signal('');
  showWakeupMenu = signal(false);
  wakeupMode = signal<'once' | 'loop'>('once');
  wakeupRunAtLocal = signal(defaultWakeupLocal());
  wakeupIntervalMinutes = signal(20);
  wakeupReviveIfArchived = signal(true);
  private isFocused = signal(false);
  private nlWorkflowSuggestionTimer: ReturnType<typeof setTimeout> | null = null;

  // Computed: whether to show ghost text
  showGhostText = computed(() => {
    const suggestion = this.ghostSuggestion();
    if (!suggestion) return false;
    if (!this.isFocused()) return false;
    if (this.showCommandSuggestions()) return false;
    if (this.isBusy()) return false;
    if (this.isRespawning()) return false;
    if (this.disabled()) return false;

    const msg = this.message();
    // Show if empty, or if current text is a case-insensitive prefix of suggestion
    return !msg || suggestion.toLowerCase().startsWith(msg.toLowerCase());
  });

  readonly composerHint = createComposerHint(this);

  // Computed: the remaining ghost text after what the user has typed
  ghostRemainder = computed(() => {
    const suggestion = this.ghostSuggestion();
    if (!suggestion) return '';
    const msg = this.message();
    if (!msg) return suggestion;
    return suggestion.slice(msg.length);
  });
  voiceMode = computed(() => this.voice.mode());
  isVoiceActive = computed(() => {
    const mode = this.voiceMode();
    return mode !== 'off' && mode !== 'error';
  });
  canUseVoice = computed(() =>
    !this.disabled()
    && !this.isDraftComposer()
    && !this.isInitializing()
  );
  voiceStatusLabel = computed(() =>
    formatVoiceStatusLabel(this.voiceMode(), this.voice.error(), this.voice.partialTranscript()),
  );
  voiceProviderSummary = computed(() => this.voice.providerSummary());
  voiceMeterStyle = computed(() => `${Math.max(0.12, this.voice.audioLevel()).toFixed(3)}`);

  constructor() {
    this.document.addEventListener('keydown', this.wakeupEscapeCapture, true);
    this.registerComposerEditingKeybindings();

    // Load commands on init, and again when a new session's folder changes: it can define its own.
    effect(() => {
      const folder = this.draftFolder();
      untracked(() => { void this.commandStore.loadCommands(folder); });
    });

    // Surface any composition that was still unsent when the app last closed.
    void this.submissions.restore();

    // Reset edit-mode state when switching between instances. The composer is
    // mounted once at the dashboard level and reused for every session, so
    // component-local signals (editMode, stashedDraft, editMessageIndex)
    // persist when instanceId changes unless we explicitly clear them.
    // Without this, entering edit mode on session A leaves the "Editing last
    // message" banner visible after switching to session B.
    effect(() => {
      this.instanceId(); // track changes to the active instance
      untracked(() => {
        this.quickAskOpen.set(false);
        if (this.editMode()) {
          this.editMode.set(false);
          this.stashedDraft.set(null);
          this.editMessageIndex.set(null);
        }
        this.resetPromptRecall({ restoreStash: false });
      });
    });
    // Opening a session from the list, or starting a new one, asks for the
    // caret to land here. The request can arrive before this composer is
    // mounted or before its view has rendered the new session, so focus waits
    // for the next render. Caret goes to the end so a saved draft continues.
    effect(() => {
      const request = this.composerFocus.pending();
      if (!request || request.target !== this.instanceId()) return;
      untracked(() => {
        this.composerFocus.consume(request);
        afterNextRender(() => {
          const textarea = this.textareaRef()?.nativeElement;
          if (!textarea || textarea.disabled) return;
          textarea.focus();
          textarea.setSelectionRange(textarea.value.length, textarea.value.length);
        }, { injector: this.injector });
      });
    });
    effect(() => {
      const requested = this.promptHistoryStore.requestedRecallEntry();
      if (!requested) {
        return;
      }

      untracked(() => {
        this.applyRecalledEntry(requested);
        this.promptHistoryStore.clearRequestedRecallEntry(requested);
      });
    });

    // ────── "Reattempt past run" → open loop config panel pre-filled ──────
    //
    // The loop-control component publishes a request via
    // LoopPanelOpenerService when the user clicks Reattempt on a past
    // loop run. We consume requests targeting *this chat* and apply the
    // seed: textarea (iter 0 goal) + panel prompt (iter 1+ directive).
    //
    // `consume()` clears the pending request after we read it so the
    // effect doesn't re-fire on unrelated re-renders. The service issues
    // a fresh `id` per `open()` call so consecutive Reattempts of the
    // same prompt still re-seed the panel.
    effect(() => {
      const pending = this.loopPanelOpener.pending();
      const id = this.loopChatId();
      if (!pending || !id || pending.chatId !== id) return;
      untracked(() => {
        const consumed = this.loopPanelOpener.consume(id);
        if (!consumed) return;
        // Open the panel and arm the loop toggle so the UI matches state.
        this.loopArmed.set(true);
        this.showLoopPanel.set(true);
        this.loopStartError.set(null);
        // Seed iter 0 (textarea) when the past run had a distinct goal.
        if (consumed.seedMessage != null) {
          this.message.set(consumed.seedMessage);
        }
        // Seed iter 1+ (panel prompt) — passed via [seedPrompt] input.
        this.pendingSeedPrompt.set(consumed.seedPrompt ?? null);
      });
    });

    // Keep the composer input synchronized with the correct backing draft store.
    effect(() => {
      if (this.editMode()) return;

      if (this.isDraftComposer()) {
        this.newSessionDraft.revision();
        const savedDraft = this.newSessionDraft.prompt();
        if (untracked(() => this.message()) !== savedDraft) {
          this.message.set(savedDraft);
        }
        return;
      }

      const currentId = this.instanceId();
      this.draftService.textVersion();
      const savedDraft = this.draftService.getDraft(currentId);
      if (untracked(() => this.message()) !== savedDraft) {
        this.message.set(savedDraft);
      }
    });

    // Programmatic draft restoration must derive height just like user input.
    effect(() => {
      this.message();
      const textarea = this.textareaRef()?.nativeElement;
      if (textarea) this.scheduleTextareaResize(textarea);
    });

    // Revoke preview URLs for files that are no longer staged
    effect(() => {
      this.filePreviews.retainOnly(this.pendingFiles());
    });

    // Generate ghost text suggestion when conversation state changes
    effect(() => {
      // Track these signals to re-run when they change
      this.outputMessages();
      this.isReplayFallback();
      const status = this.instanceStatus();
      const currentText = this.message();

      // Don't generate while busy, starting up, or when user has typed something
      if (
        status === 'busy'
        || status === 'initializing'
        || status === 'waking'
        || status === 'respawning'
        || status === 'interrupting'
        || status === 'cancelling'
        || status === 'interrupt-escalating'
        || currentText
      ) {
        this.ghostSuggestion.set(null);
        return;
      }

      this.generateSuggestion();
    });

    effect(() => {
      const context = this.buildVoiceContext();
      untracked(() => this.voice.updateContext(context));
    });

    effect(() => {
      const canUseVoice = this.canUseVoice();
      untracked(() => {
        if (!canUseVoice && this.voice.mode() !== 'off') {
          this.voice.stop();
        }
      });
    });
  }

  ngOnDestroy(): void {
    this.document.removeEventListener('keydown', this.wakeupEscapeCapture, true);
    this.textareaResizeTarget = null;
    for (const unsubscribe of this.composerEditingUnsubscribers.splice(0)) {
      unsubscribe();
    }
    if (this.nlWorkflowSuggestionTimer) {
      clearTimeout(this.nlWorkflowSuggestionTimer);
      this.nlWorkflowSuggestionTimer = null;
    }
    this.filePreviews.dispose();
    this.keybindingService.setContext('global');
    this.voice.stop();
  }
  canSend(): boolean {
    if (this.coldCacheOffered() && this.coldCache.phaseFor(this.instanceId()) === 'compacting') return false;
    if (this.loopStarting()) return false; // double-start dedupe
    if (this.submission.submitting()) return false; // one in-flight submission at a time
    if (this.runReadiness.blocking()) return false; // WS-C3: readiness checkpoint
    // A Copilot session whose GitHub account cannot be resolved must not
    // start: the chip already shows the specific fix, and starting anyway
    // would either fail at spawn or run under an account the user did not
    // choose.
    //
    // Scoped to the draft composer deliberately. The chip only renders there,
    // so it only ever CLEARS this flag there — without the guard, a blocked
    // draft would leave a stale `true` behind and disable sending in an
    // existing session that shares this panel.
    if (this.isDraftComposer() && this.copilotRouteBlocked()) return false;
    if (this.loopArmed()) {
      // When the loop panel is open, Send means "start loop". Validity is
      // owned by the panel's config, not the textarea. Keep the button
      // clickable so an invalid/missing config surfaces an inline error
      // instead of falling through to normal send.
      return true;
    }
    return this.message().trim().length > 0 || this.pendingFilePreviews().length > 0 || this.pendingFolders().length > 0;
  }

  getFolderDisplayName = getFolderDisplayName;

  onInput(event: Event): void {
    const stopComposer = this.perf.markComposerLatency();
    const textarea = event.target as HTMLTextAreaElement;
    const value = textarea.value;
    this.message.set(value);
    this.voice.detachTranscript();
    stopComposer(); // Measure composer latency

    if (value.trim().length > 0) {
      this.draftStarted.emit();
    }

    if (this.recallIndex() !== null && value !== this.currentRecalledText()) {
      this.resetPromptRecall({ restoreStash: false });
    }

    this.persistComposerText(value);

    // Show command suggestions when typing "/" unless the leading token is a
    // path like "/Users/foo/file.md".
    if (!this.questions.hasWaitingQuestion(this.instanceId()) && value.startsWith('/') && !value.includes('\n') && !startsWithLikelyPath(value)) {
      this.showCommandSuggestions.set(true);
      this.selectedCommandIndex.set(0);
      void this.refreshSlashResolution(value);
    } else {
      this.showCommandSuggestions.set(false);
      this.slashResolution.set(null);
    }

    // Update ghost text suggestion
    this.updateGhostSuggestion(value);
    this.scheduleNlWorkflowSuggestion(value);

    // Auto-resize textarea - debounced via requestAnimationFrame to avoid blocking input
    this.scheduleTextareaResize(textarea);
  }

  onToggleWakeupMenu(): void {
    this.showWakeupMenu.update((open) => !open);
    if (!this.wakeupRunAtLocal()) {
      this.wakeupRunAtLocal.set(defaultWakeupLocal());
    }
  }

  /** Dismiss the wakeup popover when clicking anywhere outside the wakeup control. */
  @HostListener('document:click', ['$event'])
  onDocumentClickForWakeup(event: MouseEvent): void {
    if (!this.showWakeupMenu()) return;
    const control = this.wakeupControlRef()?.nativeElement;
    const target = event.target as Node | null;
    if (control && target && !control.contains(target)) {
      this.showWakeupMenu.set(false);
    }
  }

  /**
   * Dismiss the wakeup popover on Escape.
   *
   * Registered in the CAPTURE phase, unlike the composer's other Escape
   * handling. `cancel-operation` is a document-level bubble-phase Escape
   * binding that interrupts the running instance, and the wakeup control is
   * rendered unconditionally — so a bubble-phase handler here would close the
   * popover AND kill the turn. `stopPropagation` cannot fix that: both
   * listeners sit on `document`, where only ordering (not propagation) decides
   * who runs, and `KeybindingService` registers first. Capture runs before any
   * bubble listener regardless of registration order, and
   * `stopImmediatePropagation` then stops the whole dispatch.
   *
   * Relies on an invariant the render tree currently guarantees: at most one
   * `InputPanelComponent` is mounted at a time (`dashboard.component.html` and
   * `instance-detail.component.html` select between surfaces with mutually
   * exclusive `@if` chains, and the side chat has its own hand-rolled
   * composer). If a second composer is ever built on this component, both
   * listeners would see every keydown and the first-registered instance's
   * popover state could swallow an Escape meant for the other — scope this
   * listener to the owning instance before that happens.
   */
  private readonly wakeupEscapeCapture = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape' || !this.showWakeupMenu()) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    this.showWakeupMenu.set(false);
  };

  onWakeupRunAtInput(event: Event): void {
    this.wakeupRunAtLocal.set((event.target as HTMLInputElement).value);
  }

  onWakeupMode(mode: 'once' | 'loop'): void {
    this.wakeupMode.set(mode);
  }

  onWakeupInterval(minutes: number): void {
    this.wakeupIntervalMinutes.set(minutes);
  }

  onCreateWakeup(): void {
    const prompt = this.message().trim() || 'Continue from here.';
    const runAt = parseWakeupLocal(this.wakeupRunAtLocal()) ?? Date.now() + 60 * 60 * 1000;
    this.createWakeup.emit({
      prompt,
      runAt,
      intervalMinutes: this.wakeupMode() === 'loop' ? this.wakeupIntervalMinutes() : undefined,
      reviveIfArchived: this.showWakeupReviveToggle() ? this.wakeupReviveIfArchived() : true,
    });
    this.showWakeupMenu.set(false);
  }

  onCancelWakeups(): void {
    this.cancelWakeups.emit();
    this.showWakeupMenu.set(false);
  }

  private scheduleNlWorkflowSuggestion(value: string): void {
    if (this.nlWorkflowSuggestionTimer) {
      clearTimeout(this.nlWorkflowSuggestionTimer);
      this.nlWorkflowSuggestionTimer = null;
    }

    const text = value.trim();
    if (
      text.length < 12 ||
      text.startsWith('/') ||
      this.showCommandSuggestions() ||
      this.disabled() ||
      this.isBusy() ||
      this.isRespawning() ||
      this.isInitializing()
    ) {
      this.nlWorkflowSuggestion.set(null);
      this.nlWorkflowSuggestionError.set(null);
      return;
    }

    this.nlWorkflowSuggestionTimer = setTimeout(() => {
      void this.refreshNlWorkflowSuggestion(text);
    }, 450);
  }

  private async refreshNlWorkflowSuggestion(text: string): Promise<void> {
    if (this.message().trim() !== text) {
      return;
    }

    const response = await this.orchestrationIpc.workflowNlSuggest({
      promptText: text,
      provider: this.provider(),
      workingDirectory: this.workingDirectory() ?? undefined,
    });

    if (this.message().trim() !== text) {
      return;
    }

    if (response.success && response.data) {
      // The classifier always returns a suggestion for text ≥ 12 chars,
      // falling back to a `small`/`slash-command` `/explain` default when no
      // workflow signals are present. Per the spec, the slash-command surface
      // was meant to surface in the `/` dropdown, not as an interrupting
      // banner — so suppress it here and only show banners for medium
      // (template-confirm) and large (preflight-modal) suggestions.
      if (response.data.surface === 'slash-command') {
        this.nlWorkflowSuggestion.set(null);
        this.nlWorkflowSuggestionError.set(null);
        return;
      }
      this.nlWorkflowSuggestion.set(response.data);
      this.nlWorkflowSuggestionError.set(null);
    }
  }

  async acceptNlWorkflowSuggestion(): Promise<void> {
    const suggestion = this.nlWorkflowSuggestion();
    if (!suggestion?.suggestedRef) {
      return;
    }

    console.info('nl-classifier.acted-on', { classification: suggestion, action: 'accepted' });

    if (suggestion.suggestedRef.startsWith('/')) {
      const current = this.message().trim();
      const next = `${suggestion.suggestedRef} ${current}`.trim();
      this.message.set(next);
      this.persistComposerText(next);
      this.nlWorkflowSuggestion.set(null);
      return;
    }

    const instanceId = this.instanceId();
    if (instanceId === 'new') {
      const message = this.message().trim();
      if (!message) {
        this.nlWorkflowSuggestionError.set('Describe the session before launching a workflow.');
        return;
      }

      this.startSessionWithWorkflow.emit({
        message,
        templateId: suggestion.suggestedRef,
      });
      this.nlWorkflowSuggestion.set(null);
      this.nlWorkflowSuggestionError.set(null);
      return;
    }

    const transition = await this.orchestrationIpc.workflowCanTransition({
      instanceId,
      templateId: suggestion.suggestedRef,
      source: 'nl-suggestion',
    });
    const policy = transition.data?.policy;
    if (!transition.success || policy?.kind === 'deny') {
      this.nlWorkflowSuggestionError.set(
        policy?.kind === 'deny'
          ? policy.reason
          : transition.error?.message || 'Workflow cannot start.',
      );
      return;
    }

    const started = await this.orchestrationIpc.workflowStart({
      instanceId,
      templateId: suggestion.suggestedRef,
      source: 'nl-suggestion',
    });
    if (started.success) {
      this.nlWorkflowSuggestion.set(null);
      this.nlWorkflowSuggestionError.set(null);
      return;
    }

    this.nlWorkflowSuggestionError.set(started.error?.message || 'Workflow start failed.');
  }

  dismissNlWorkflowSuggestion(): void {
    const suggestion = this.nlWorkflowSuggestion();
    if (suggestion) {
      console.info('nl-classifier.acted-on', { classification: suggestion, action: 'dismissed' });
    }
    this.nlWorkflowSuggestion.set(null);
    this.nlWorkflowSuggestionError.set(null);
  }

  private resizeScheduled = false;
  private textareaResizeTarget: HTMLTextAreaElement | null = null;
  private scheduleTextareaResize(textarea: HTMLTextAreaElement): void {
    this.textareaResizeTarget = textarea;
    if (this.resizeScheduled) return;
    this.resizeScheduled = true;

    // LT-033: rAF never fires while hidden, so clearing the guard only inside
    // it meant one backgrounded keystroke stopped the composer auto-growing.
    runRestoreFrame(() => {
      this.resizeScheduled = false;
      const target = this.textareaResizeTarget;
      this.textareaResizeTarget = null;
      if (!target) return;
      const maxHeight = Math.min(window.innerHeight * 0.3, 220);
      target.style.height = 'auto';
      target.style.height = `${Math.min(target.scrollHeight, maxHeight)}px`;
    });
  }

  /** Task 16: per-composer kill ring for emacs-style word kill/yank. */
  private readonly killRing = new KillRing();
  private readonly composerUndoStack = new ComposerUndoStack();
  private readonly composerEditingUnsubscribers: (() => void)[] = [];

  private registerComposerEditingKeybindings(): void {
    for (const actionId of COMPOSER_EDITING_ACTIONS) {
      this.composerEditingUnsubscribers.push(
        this.keybindingService.onAction(actionId, (event) => this.handleComposerEditingAction(actionId, event)),
      );
    }
  }

  /**
   * Task 16: handle remappable composer editing actions (kill word, yank, word
   * motion, explicit undo) via the pure primitives. Key matching belongs to the
   * keybinding service so user customizations and import/export apply here too.
   */
  private handleComposerEditingAction(actionId: ComposerEditingAction, bindingEvent: KeybindingEvent): boolean {
    if (this.showCommandSuggestions()) return false;
    const event = bindingEvent.event;
    const textarea = (event.target instanceof HTMLTextAreaElement ? event.target : null)
      ?? this.textareaRef()?.nativeElement
      ?? null;
    if (!textarea) return false;
    const result = applyComposerEditingActionToTextarea(textarea, actionId, this.killRing, this.composerUndoStack);
    if (!result.handled) return false;
    event.preventDefault();
    if (result.changed) {
      // Run the SAME pipeline as ordinary typing (draft persistence, command/
      // ghost suggestions, prompt-recall reset, message signal, resize) so an
      // editing command isn't a second-class input. The editing helper already
      // set value + selection; dispatch a real input event to sync the rest
      // without duplicating onInput's logic here.
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    }
    return true;
  }

  /**
   * Consume an Escape this component has handled locally, so it cannot also
   * reach the document-level `cancel-operation` binding.
   *
   * `cancel-operation` is a global Escape keybinding whose `when` includes
   * `instance-running`, and `KeybindingService`'s input-element guard only
   * skips single-character unmodified keys — so `Escape` typed in this
   * textarea still reaches it and interrupts the running turn. Every branch
   * that dismisses a composer affordance with Escape must route through here;
   * a bare Escape with nothing to dismiss deliberately still falls through,
   * because "Escape stops the turn" is the intended shortcut. Same defect
   * class WS-C9 fixed in `overlay-shell.component.ts`, and the same reason
   * `composer-autocomplete.ts` has `consumeKeyboardEvent`.
   */
  private consumeLocalEscape(event: KeyboardEvent): void {
    event.preventDefault();
    event.stopPropagation();
  }

  onKeyDown(event: KeyboardEvent): void {
    // Handle command suggestions navigation
    if (!this.questions.hasWaitingQuestion(this.instanceId()) && this.showCommandSuggestions() && this.visibleCommandSuggestions().length > 0) {
      const commands = this.visibleCommandSuggestions();

      switch (event.key) {
        case 'ArrowDown':
          event.preventDefault();
          this.selectedCommandIndex.update(i =>
            i < commands.length - 1 ? i + 1 : 0
          );
          return;

        case 'ArrowUp':
          event.preventDefault();
          this.selectedCommandIndex.update(i =>
            i > 0 ? i - 1 : commands.length - 1
          );
          return;

        case 'Tab':
        case 'Enter': {
          event.preventDefault();
          const selected = commands[this.selectedCommandIndex()];
          if (selected) {
            this.onSelectCommand(selected);
          }
          return;
        }

        case 'Escape':
          this.consumeLocalEscape(event);
          this.showCommandSuggestions.set(false);
          return;
      }
    }

    if (event.key.toLowerCase() === 'r' && event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      void this.actionDispatch.dispatch('open-prompt-history-search');
      return;
    }

    if (event.key === 'ArrowUp' && !this.editMode()) {
      const textarea = event.target as HTMLTextAreaElement;
      if (isCaretOnFirstVisualLine(textarea) && this.recallPrompt(-1)) {
        event.preventDefault();
        return;
      }
    }

    if (event.key === 'ArrowDown' && !this.editMode()) {
      const textarea = event.target as HTMLTextAreaElement;
      if (isCaretOnLastVisualLine(textarea) && this.recallPrompt(1)) {
        event.preventDefault();
        return;
      }
    }

    if (event.key === 'Escape' && this.recallIndex() !== null && !this.editMode()) {
      this.consumeLocalEscape(event);
      this.resetPromptRecall({ restoreStash: true });
      return;
    }

    // Ghost text acceptance
    if (this.showGhostText()) {
      if (event.key === 'Tab') {
        event.preventDefault();
        this.acceptGhostSuggestion();
        return;
      }

      if (event.key === 'ArrowRight') {
        const textarea = event.target as HTMLTextAreaElement;
        if (textarea.selectionStart === this.message().length) {
          event.preventDefault();
          this.acceptGhostSuggestion();
          return;
        }
      }

      if (event.key === 'Escape') {
        this.consumeLocalEscape(event);
        this.dismissGhostSuggestion();
        return;
      }
    }

    // Edit mode: Escape to cancel
    if (event.key === 'Escape' && this.editMode()) {
      this.consumeLocalEscape(event);
      this.cancelEditMode();
      return;
    }

    // UP arrow at cursor position 0 to enter edit mode
    // enterEditMode() auto-interrupts if the instance is busy
    if (event.key === 'ArrowUp' && !this.editMode()) {
      const textarea = event.target as HTMLTextAreaElement;
      if (textarea.selectionStart === 0 && textarea.selectionEnd === 0 && this.lastUserMessage()) {
        event.preventDefault();
        this.enterEditMode();
        return;
      }
    }

    // Edit mode: Enter to resend edited message
    if (event.key === 'Enter' && !event.shiftKey && this.editMode()) {
      event.preventDefault();
      this.sendEditedMessage();
      return;
    }

    // Normal enter to send
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      this.onSend();
    }
  }

  protected commandEligibility(command: ExtendedCommand): { eligible: boolean; reason?: string } {
    return this.commandStore.commandEligibility(command, this.isDraftComposer() ? { workingDirectory: this.workingDirectory() } : undefined);
  }

  onSelectCommand(command: ExtendedCommand): void {
    if (!this.commandEligibility(command).eligible) return;
    this.showCommandSuggestions.set(false);
    this.slashResolution.set(null);

    // Get any args after the command name in the current message
    const msg = this.message();
    const parts = msg.slice(1).split(/\s+/);
    const args = parts.slice(1).filter(Boolean);

    if (command.execution?.type === 'ui') {
      this.recordPromptHistory(msg.trim(), true);
      void this.actionDispatch.dispatch(command.execution.actionId);
      this.executeCommand.emit({ commandId: command.id, args });
      this.clearSubmittedMessage();
      return;
    }

    if (this.isDraftComposer()) {
      // There is no session to run it in yet. Send it as the first message, which is kept until a session accepts it.
      const text = `/${command.name}${msg.trim().replace(/^\/\S*/, '')}`;
      this.message.set(text);
      this.persistComposerText(text);
      if (this.canSend()) void this.submission.submit(text);
      return;
    }

    // Execute the command
    this.recordPromptHistory(msg.trim(), true);
    this.commandStore.executeCommand(command.id, this.instanceId(), args);
    this.executeCommand.emit({ commandId: command.id, args });

    this.clearSubmittedMessage();
  }

  async onSend(): Promise<void> {
    if (!this.canSend() || this.disabled() || this.submission.submitting()) return;

    const text = this.message().trim();
    const questionSession = this.instanceId();
    // A waiting question gets typed text before commands or a new loop can consume it.
    if (await this.questions.handleComposerText(questionSession, text, { current: () => this.instanceId() === questionSession ? this.message() : '', clear: () => this.clearSubmittedMessage() })) return;
    if (this.loopArmed()) {
      await this.tryStartLoopFromPanel();
      return;
    }
    if (!this.isDraftComposer() && await this.tryKeepGoingOnPlan(text)) return;
    if (await this.handleSlashCommand(text)) return;

    // New sessions have nothing durable behind them until the main process
    // returns an instance id, so the composer must survive until it does.
    if (this.isDraftComposer()) {
      await this.submission.submit(text);
      return;
    }

    this.recordPromptHistory(text, false);
    this.sendMessage.emit(text);
    this.clearSubmittedMessage();
  }

  onInterruptClick(): void {
    this.interruptRequested.emit();
  }

  async onSteer(): Promise<void> {
    if (!this.canSend() || this.disabled() || this.isInitializing()) return;

    const text = this.message().trim();

    if (await this.handleSlashCommand(text)) return;

    this.recordPromptHistory(text, false);
    this.steerMessage.emit(text);
    this.clearSubmittedMessage();
  }

  private async handleSlashCommand(text: string): Promise<boolean> {
    if (!text.startsWith('/') || startsWithLikelyPath(text)) {
      return false;
    }

    const parts = text.slice(1).split(/\s+/);
    const cmdName = parts[0];

    const command = this.commandStore.getCommandByName(cmdName);
    if (command) {
      this.onSelectCommand(command as ExtendedCommand);
      return true;
    }

    const target = this.composerTarget();
    const resolved = await this.commandStore.resolveCommand(text, this.draftFolder());
    if (this.composerTarget() !== target) {
      this.toast.show(NOT_SENT_AFTER_MOVING, 'warning');
      return true;
    }
    if (resolved?.kind === 'exact' || resolved?.kind === 'alias') {
      this.onSelectCommand(resolved.command as ExtendedCommand);
      return true;
    }
    if (resolved?.kind === 'fuzzy' || resolved?.kind === 'ambiguous' || resolved?.kind === 'none') {
      this.slashResolution.set(resolved);
      this.showCommandSuggestions.set(true);
      return true;
    }

    return false;
  }

  /** A plan file dropped with "keep going" goes to the Plan Queue, or starts `/goal` where the queue cannot take it. */
  private tryKeepGoingOnPlan(text: string): Promise<boolean> {
    return tryKeepGoingOnPlan({
      sessionId: () => this.instanceId(),
      hasLiveSession: () => !!this.instanceStoreRef.getInstance(this.instanceId()),
      folder: () => this.workingDirectory(),
      pendingFiles: () => this.pendingFiles(),
      pendingFolders: () => this.pendingFolders(),
      savedFolders: () => this.settingsStore.settings().planQueueFolders ?? [],
      linkedFolders: () => (this.settingsStore.settings().planQueueLinearFolderLinks ?? []).map((link) => link.folder),
      preview: (payload) => this.planQueueIpc.preview(payload),
      start: (payload) => this.planQueueIpc.start(payload),
      goalCommandId: () => this.commandStore.getCommandByName('goal')?.id,
      executeCommand: (id, instanceId, args) => this.commandStore.executeCommand(id, instanceId, args),
      toast: (message, kind) => this.toast.show(message, kind),
      removeFile: (file) => this.removeFile.emit(file),
      clearMessage: () => this.clearSubmittedMessage(),
    }, text);
  }

  /** What the box is writing to: this chat (its live instance can change), the session shown, or one project's draft. */
  private composerTarget(): string {
    return this.loopChatId() ?? (this.isDraftComposer() ? `new:${this.newSessionDraft.activeKey()}` : this.instanceId());
  }

  /** The box keeps showing the open draft, which may be another project's or may have been rewritten since the send. */
  private clearSentDraft(sent: ComposerSubmissionRecord): void {
    this.newSessionDraft.clearSent(sent.draftKey, sent);
    this.showInBox(this.newSessionDraft.prompt());
  }

  private clearSubmittedMessage(): void {
    this.clearComposerDraft();
    this.showInBox('');
  }

  private showInBox(text: string): void {
    if (text && this.message() === text) return;
    this.message.set(text);
    this.showCommandSuggestions.set(false);
    this.slashResolution.set(null);
  }

  // ============================================
  // Edit Mode Methods
  // ============================================

  /**
   * Enter edit mode, loading the last user message into the input.
   * Public so instance-detail can trigger it from the output stream's edit button.
   */
  enterEditMode(): void {
    const last = this.lastUserMessage();
    if (!last || this.editMode()) return;

    // Don't interrupt the CLI — sending the edit forks to a new instance and
    // force-terminates this one, so any --resume against the old session is
    // both wasteful and prone to spurious "resume failed" errors.
    this.stashedDraft.set(this.message());
    this.message.set(last.text);
    this.editMessageIndex.set(last.bufferIndex);
    this.editMode.set(true);

    // Place cursor at end of loaded text and focus
    requestAnimationFrame(() => {
      const textarea = this.textareaRef()?.nativeElement;
      if (textarea) {
        textarea.value = last.text;
        textarea.selectionStart = last.text.length;
        textarea.selectionEnd = last.text.length;
        textarea.focus();
        this.scheduleTextareaResize(textarea);
      }
    });
  }

  private cancelEditMode(): void {
    this.message.set(this.stashedDraft() ?? '');
    this.editMode.set(false);
    this.stashedDraft.set(null);
    this.editMessageIndex.set(null);

    // Restore textarea content
    requestAnimationFrame(() => {
      const textarea = this.textareaRef()?.nativeElement;
      if (textarea) {
        textarea.value = this.message();
        this.scheduleTextareaResize(textarea);
      }
    });
  }

  private sendEditedMessage(): void {
    // Allow resend even while busy/respawning — onResendEdited forks to a new
    // instance and force-terminates this one, so the old CLI's state doesn't
    // matter. `disabled` still blocks during initialization.
    if (!this.canSend() || this.disabled()) return;

    const idx = this.editMessageIndex();
    if (idx === null) return;

    this.resendEdited.emit({
      messageIndex: idx,
      messageId: this.lastUserMessage()?.messageId,
      text: this.message(),
      attachments: this.lastUserMessage()?.attachments,
      retryMode: 'transcript-only',
    });

    this.editMode.set(false);
    this.stashedDraft.set(null);
    this.editMessageIndex.set(null);
    this.clearSubmittedMessage();
  }

  // ============================================
  // Ghost Text Suggestion Methods
  // ============================================

  onFocus(): void {
    this.isFocused.set(true);
    this.keybindingService.setContext('input');
  }

  onBlur(): void {
    this.isFocused.set(false);
    this.keybindingService.setContext('global');
  }

  private generateSuggestion(): void {
    const suggestion = this.suggestionService.getSuggestion({
      messages: this.outputMessages(),
      status: this.instanceStatus(),
      hasFiles: this.pendingFiles().length > 0,
      currentText: this.message(),
      isReplayFallback: this.isReplayFallback(),
    });
    this.ghostSuggestion.set(suggestion);
  }

  private updateGhostSuggestion(currentText: string): void {
    // Don't show ghost text when command suggestions are active
    if (this.showCommandSuggestions()) {
      this.ghostSuggestion.set(null);
      return;
    }

    // If user typed text that still matches current suggestion prefix, keep it
    const current = this.ghostSuggestion();
    if (current && currentText && current.toLowerCase().startsWith(currentText.toLowerCase())) {
      return; // Still a prefix match, keep the ghost
    }

    // If field is now empty, regenerate suggestion
    if (!currentText) {
      this.generateSuggestion();
    } else {
      // User typed something that doesn't match — dismiss
      this.ghostSuggestion.set(null);
    }
  }

  private async refreshSlashResolution(value: string): Promise<void> {
    const query = value.slice(1).trim().split(/\s+/)[0] ?? '';
    if (query.length < 2) {
      this.slashResolution.set(null);
      return;
    }

    const resolved = await this.commandStore.resolveCommand(value, this.draftFolder());
    if (this.message() !== value) return;

    if (resolved?.kind === 'fuzzy' || resolved?.kind === 'ambiguous') {
      this.slashResolution.set(resolved);
      return;
    }
    this.slashResolution.set(null);
  }

  private acceptGhostSuggestion(): void {
    const suggestion = this.ghostSuggestion();
    if (!suggestion) return;

    this.message.set(suggestion);
    this.ghostSuggestion.set(null);

    this.persistComposerText(suggestion);

    // Update textarea value and resize
    const el = this.textareaRef();
    if (el) {
      el.nativeElement.value = suggestion;
      this.scheduleTextareaResize(el.nativeElement);
    }
  }

  private dismissGhostSuggestion(): void {
    this.ghostSuggestion.set(null);
  }

  onRemoveFile(file: File): void {
    this.filePreviews.release(file);
    this.removeFile.emit(file);
  }

  onAddFiles(): void {
    if (this.disabled() || this.attachmentDisabledReason()) return;
    this.addFiles.emit();
  }

  async onToggleVoice(): Promise<void> {
    if (this.isVoiceActive()) {
      this.voice.stop();
      return;
    }

    if (!this.canUseVoice()) {
      return;
    }

    await this.voice.start(this.buildVoiceContext());
    if (this.voice.errorCode() === 'missing-api-key') {
      this.showVoiceKeyInput.set(true);
    }
  }

  async onSubmitVoiceKey(): Promise<void> {
    const apiKey = this.temporaryVoiceKey().trim();
    if (!apiKey) {
      return;
    }

    await this.voice.setTemporaryOpenAiKey(apiKey);
    this.temporaryVoiceKey.set('');
    this.showVoiceKeyInput.set(false);
    if (this.canUseVoice()) {
      await this.voice.start(this.buildVoiceContext());
    }
  }

  onCancelVoiceKey(): void {
    this.temporaryVoiceKey.set('');
    this.showVoiceKeyInput.set(false);
  }

  onRemoveFolder(folder: string): void {
    this.removeFolder.emit(folder);
  }

  onCancelQueuedMessage(index: number): void {
    this.cancelQueuedMessage.emit(index);
  }

  onEditQueuedMessage(index: number): void {
    this.editQueuedMessage.emit(index);
  }

  onSteerQueuedMessage(index: number): void {
    this.steerQueuedMessage.emit(index);
  }

  onToggleYoloMode(): void {
    this.newSessionDraft.setYoloMode(!this.effectiveYoloMode());
  }

  /** WS13 — hardened (Seatbelt) create toggle; macOS-only, default OFF (Decision 4). */
  readonly showHardenedToggle = computed(
    () => this.isDraftComposer() && this.electronIpc.platform === 'darwin',
  );
  readonly draftHardened = computed(() => this.newSessionDraft.hardened() ?? false);
  /** The picked provider cannot run hardened; `auto` is only decided at spawn. */
  readonly hardenedUnavailable = computed(() => {
    const provider = this.selectedProvider();
    return provider !== 'auto' && !isHardenedModeSupported(provider);
  });
  readonly hardenedLabel = computed(() => {
    if (!this.hardenedUnavailable()) return this.draftHardened() ? 'on' : 'off';
    return CAPABILITY_WORDS.unavailable(hardenedProviderName(this.selectedProvider()));
  });
  readonly hardenedTitle = computed(() => {
    if (this.hardenedUnavailable()) {
      const name = hardenedProviderName(this.selectedProvider());
      return this.draftHardened()
        ? this.copy('composer.hardenedUnsupportedOn').replace('{provider}', name)
        : this.copy('composer.hardenedUnsupported').replace('{provider}', name);
    }
    return this.draftHardened()
      ? this.copy('composer.hardenedOn')
      : this.copy('composer.hardenedOff');
  });

  onToggleHardened(): void {
    // null (not false) keeps the draft's "no override" semantics when turning off.
    if (!(this.hardenedUnavailable() && !this.draftHardened())) this.newSessionDraft.setHardened(this.draftHardened() ? null : true);
  }

  /** macOS signal fence: shown with Hardened; a hardened jail already blocks cross-session signals. */
  readonly fenceOffInSettings = computed(() => this.settingsStore.settings().providerSignalFenceEnabled === false);
  readonly draftFenceOff = computed(() => this.fenceOffInSettings() || this.newSessionDraft.signalFenceOff());
  readonly fenceTitle = computed(() => {
    if (this.fenceOffInSettings()) return this.copy('composer.fenceSettings');
    if (this.draftHardened()) return this.copy('composer.fenceHardened');
    return this.draftFenceOff()
      ? this.copy('composer.fenceOff')
      : this.copy('composer.fenceOn');
  });
  onToggleFence(): void {
    if (!(this.fenceOffInSettings() || this.draftHardened())) this.newSessionDraft.setSignalFenceOff(!this.newSessionDraft.signalFenceOff());
  }

  private persistComposerText(value: string): void {
    // While the last sent message is being edited the box holds that message,
    // not the draft. The draft stays saved as it was, so Escape, a session
    // switch or a reload brings it back instead of the half-edited message.
    if (this.editMode()) return;

    if (this.isDraftComposer()) {
      this.newSessionDraft.setPrompt(value);
      return;
    }

    this.draftService.setDraft(this.instanceId(), value);
  }

  private clearComposerDraft(): void {
    if (this.isDraftComposer()) {
      this.newSessionDraft.clearActiveComposer();
      return;
    }

    this.draftService.clearDraft(this.instanceId());
  }

  private recallPrompt(direction: PromptRecallDirection): boolean {
    return stepPromptRecall({
      entries: () => this.recallEntries(),
      recallIndex: () => this.recallIndex(),
      recalledEntryId: () => this.recalledEntryId(),
      apply: (entry, index) => this.applyRecalledEntry(entry, index),
      reset: (options) => this.resetPromptRecall(options),
    }, direction);
  }

  private applyRecalledEntry(entry: PromptHistoryEntry, index?: number): void {
    if (this.recallIndex() === null) {
      this.draftService.setDraft(this.stashKey(), this.message());
    }

    this.recallIndex.set(index ?? Math.max(0, this.recallEntries().findIndex((candidate) => candidate.id === entry.id)));
    this.recalledEntryId.set(entry.id);
    this.message.set(entry.text);
    this.persistComposerText(entry.text);
    this.syncTextareaValue(entry.text);
  }

  private resetPromptRecall(options: { restoreStash: boolean; preserveStash?: boolean }): void {
    const stashKey = this.stashKey();
    const stashed = this.draftService.getDraft(stashKey);
    this.recallIndex.set(null);
    this.recalledEntryId.set(null);
    if (!options.preserveStash) this.draftService.clearDraft(stashKey);

    if (options.restoreStash) {
      this.message.set(stashed);
      this.persistComposerText(stashed);
      this.syncTextareaValue(stashed);
    }
  }

  private currentRecalledText(): string | null {
    const entryId = this.recalledEntryId();
    if (!entryId) {
      return null;
    }
    return this.recallEntries().find((entry) => entry.id === entryId)?.text ?? null;
  }

  private stashKey(): string {
    return `${PROMPT_HISTORY_STASH_KEY_PREFIX}${this.instanceId()}`;
  }

  private syncTextareaValue(value: string): void {
    requestAnimationFrame(() => {
      const textarea = this.textareaRef()?.nativeElement;
      if (!textarea) return;
      setTextareaValueAtEnd(textarea, value);
      this.scheduleTextareaResize(textarea);
    });
  }

  restoreTextToComposer(value: string, placement: 'prepend' | 'append' = 'prepend'): void {
    const stash = this.editMode() ? this.stashedDraft() : this.recallIndex() !== null ? this.draftService.getDraft(this.stashKey()) : null;
    const existing = stash && stash !== this.message() ? mergeComposerRestoreText(stash, this.message(), 'append') : this.message();
    const merged = mergeComposerRestoreText(value, existing, placement);
    this.editMode.set(false);
    this.editMessageIndex.set(null);
    this.message.set(merged);
    this.showCommandSuggestions.set(false);
    this.slashResolution.set(null);
    this.persistComposerText(merged);
    this.resetPromptRecall({ restoreStash: false, preserveStash: true });
    this.syncTextareaValue(merged);
  }

  private buildVoiceContext(): VoiceConversationSessionContext {
    return {
      instanceId: this.instanceId(),
      status: this.instanceStatus(),
      messages: this.outputMessages(),
      provider: this.provider(),
      sendInput: (message) => {
        this.recordPromptHistory(message, false);
        this.sendMessage.emit(message);
      },
      steerInput: (message) => {
        this.recordPromptHistory(message, false);
        this.steerMessage.emit(message);
      },
    };
  }

  private recordPromptHistory(text: string, wasSlashCommand: boolean): void {
    if (!text.trim() || this.isDraftComposer()) {
      return;
    }

    this.promptHistoryStore.record({
      instanceId: this.instanceId(),
      id: createPromptHistoryEntryId(),
      text,
      createdAt: Date.now(),
      projectPath: this.workingDirectory() ?? undefined,
      provider: this.provider(),
      model: this.currentModel(),
      wasSlashCommand,
    });
    this.resetPromptRecall({ restoreStash: false });
  }
}
