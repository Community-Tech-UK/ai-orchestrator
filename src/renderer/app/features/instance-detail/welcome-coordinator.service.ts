import { Injectable, inject, signal, computed, effect, untracked } from '@angular/core';
import { InstanceStore } from '../../core/state/instance.store';
import { RemoteNodeStore } from '../../core/state/remote-node.store';
import { SettingsStore } from '../../core/state/settings.store';
import { isRemoteNodeOnline } from '../../core/state/remote-node-connectivity';
import {
  OrchestrationIpcService,
  RecentDirectoriesIpcService,
  VcsIpcService,
} from '../../core/services/ipc';
import { ProviderStateService } from '../../core/services/provider-state.service';
import { UndoService } from '../../core/services/undo.service';
import { snapshotActiveComposer, restoreComposerSnapshot } from '../../core/services/new-session-draft-undo';
import { NewSessionDraftService } from '../../core/services/new-session-draft.service';
import type { SentComposition } from '../../core/services/new-session-draft-sent';
import { ComposerFocusService } from '../../core/services/composer-focus.service';
import { FileAttachmentService } from './file-attachment.service';
import { normalizeModelForProvider } from '../../../../shared/types/provider.types';
import { hardenedProviderName, isHardenedModeSupported } from '../../../../shared/hardened-mode-support';
import { normalizeCrossPlatformPath } from '../../../../shared/utils/cross-platform-path';
import type { ReasoningEffort } from '../../../../shared/types/provider.types';
import type { RecentDirectoryEntry } from '../../../../shared/types/recent-directories.types';
import type { InstanceLaunchMode } from '../../../../shared/types/instance.types';
import type { ModelRuntimeTarget } from '../../../../shared/types/local-model-runtime.types';
import type { LoopStartConfigInput } from '../../core/services/ipc/loop-ipc.service';
import { startsWithLikelyPath } from './input-panel-formatters';
import { NOT_SENT_AFTER_MOVING, type NewSessionSubmitRequest } from './input-panel-new-session-submit';

export interface WelcomeProjectContext {
  branch: string | null;
  hasChanges: boolean;
  isRepo: boolean;
  lastAccessed: number | null;
  draftUpdatedAt: number | null;
  hasDraft: boolean;
}

interface WelcomeLaunchConfig {
  message: string;
  files: File[];
  workingDirectory: string;
  agentId: string;
  provider?: 'claude' | 'codex' | 'antigravity' | 'copilot' | 'cursor' | 'grok' | 'opencode' | 'auto';
  model?: string;
  /** Omitted = spawn path applies the app-level per-provider default. */
  reasoningEffort?: ReasoningEffort | null;
  modelRuntimeTarget?: ModelRuntimeTarget;
  yoloMode?: boolean;
  /** WS13 — run the CLI inside the macOS Seatbelt jail. */
  hardened?: boolean;
  /** `false` = signal fence off for this session only. */
  signalFence?: boolean;
  copilotAccountProfileId?: string;
  accountProfileId?: string;
  launchMode?: InstanceLaunchMode;
  forceNodeId?: string;
  preferOtherComputer?: boolean;
}

type SubmittedContent = Pick<NewSessionSubmitRequest, 'draftKey' | 'files' | 'pendingFolders'>;

interface WelcomeLaunchPlan {
  config: WelcomeLaunchConfig;
  /** The draft being sent. The user may open another project before the session is confirmed. */
  draftKey: string;
  sent: SentComposition;
  effectiveWorkingDir: string;
  forceNodeId?: string;
}

@Injectable({ providedIn: 'root' })
export class WelcomeCoordinatorService {
  private store = inject(InstanceStore);
  private remoteNodeStore = inject(RemoteNodeStore);
  private settings = inject(SettingsStore);
  private recentDirsService = inject(RecentDirectoriesIpcService);
  private vcsIpc = inject(VcsIpcService);
  private orchestrationIpc = inject(OrchestrationIpcService);
  private providerState = inject(ProviderStateService);
  private newSessionDraft = inject(NewSessionDraftService);
  private composerFocus = inject(ComposerFocusService);
  private undo = inject(UndoService);
  private fileAttachment = inject(FileAttachmentService);

  // ---------------------------------------------------------------------------
  // Public signals — bound in the component template
  // ---------------------------------------------------------------------------

  /** The node ID currently selected in the welcome node picker. */
  welcomeSelectedNodeId = signal<string | null>(null);

  /**
   * True once the person picked This Mac in the computer menu. The menu reports "no computer" for both that pick and
   * never having chosen, and only a pick keeps the session here when Harness may choose another computer.
   */
  private choseThisMac = false;

  /** Controls visibility of the remote-browse modal. */
  remoteBrowseOpen = signal(false);

  /** Node ID passed to the remote-browse modal. */
  remoteBrowseNodeId = signal<string | null>(null);

  /** True while the async project-context load is in flight. */
  isWelcomeProjectContextLoading = signal(false);

  // ---------------------------------------------------------------------------
  // Private state
  // ---------------------------------------------------------------------------

  private welcomeProjectSnapshot = signal<{
    branch: string | null;
    hasChanges: boolean;
    isRepo: boolean;
    lastAccessed: number | null;
  } | null>(null);

  private welcomeContextRequestId = 0;

  /** Reason the last `prepareWelcomeLaunch` bailed out, for the caller to surface. */
  private lastPreparationError: string | null = null;

  constructor() {
    effect(() => {
      this.welcomeSelectedNodeId.set(this.newSessionDraft.nodeId());
    });
  }

  // ---------------------------------------------------------------------------
  // Delegated signals from NewSessionDraftService (convenience re-exports)
  // ---------------------------------------------------------------------------

  readonly pendingFiles = this.newSessionDraft.pendingFiles;
  readonly pendingFolders = this.newSessionDraft.pendingFolders;
  readonly workingDirectory = this.newSessionDraft.workingDirectory;
  readonly modelRuntimeTarget = this.newSessionDraft.modelRuntimeTarget;

  // ---------------------------------------------------------------------------
  // Computed values
  // ---------------------------------------------------------------------------

  readonly selectedCli = computed(
    () =>
      this.newSessionDraft.provider() ??
      this.providerState.getProviderForCreation() ??
      'auto',
  );

  readonly projectContext = computed<WelcomeProjectContext | null>(() => {
    const workingDirectory = this.workingDirectory();
    if (!workingDirectory) {
      return null;
    }

    const snapshot = this.welcomeProjectSnapshot();
    return {
      branch: snapshot?.branch ?? null,
      hasChanges: snapshot?.hasChanges ?? false,
      isRepo: snapshot?.isRepo ?? false,
      lastAccessed: snapshot?.lastAccessed ?? null,
      draftUpdatedAt: this.newSessionDraft.updatedAt(),
      hasDraft:
        this.newSessionDraft.hasActiveContent() ||
        this.pendingFiles().length > 0,
    };
  });

  // ---------------------------------------------------------------------------
  // Lifecycle helpers (called by the component on instance change)
  // ---------------------------------------------------------------------------

  /**
   * Resets all welcome-screen transient state.
   * Call this whenever the selected instance changes so state doesn't bleed
   * across sessions.
   *
   * The caller is an effect that watches the visible session. Reading the draft's computer here must not make that
   * effect watch the computer too: choosing "This Mac" changes it, and the effect would run again and erase the pick.
   */
  resetState(): void {
    // A "This Mac" pick belongs to the draft being written, not to the next session shown.
    this.choseThisMac = false;
    this.welcomeSelectedNodeId.set(untracked(() => this.newSessionDraft.nodeId()));
    this.remoteBrowseOpen.set(false);
    this.remoteBrowseNodeId.set(null);
    this.welcomeProjectSnapshot.set(null);
    this.isWelcomeProjectContextLoading.set(false);
  }

  // ---------------------------------------------------------------------------
  // Node selection
  // ---------------------------------------------------------------------------

  onWelcomeNodeChange(nodeId: string | null): void {
    this.choseThisMac = nodeId === null;
    this.welcomeSelectedNodeId.set(nodeId);
    this.newSessionDraft.setNodeId(nodeId);
  }

  // ---------------------------------------------------------------------------
  // Send message / session creation
  // ---------------------------------------------------------------------------

  /**
   * Acknowledgement-driven new-session launch.
   *
   * The composer keeps its text and attachments until this resolves, so the
   * result must say what happened — a bare `false` used to mean the user lost
   * the composition with no idea why.
   *
   * `submissionId` is threaded to the main process as an idempotency key so a
   * retry after a slow acknowledgement returns the original session rather than
   * starting a second one.
   */
  async submitWelcomeMessage(
    message: string,
    onCreatingChange: (creating: boolean) => void,
    submissionId?: string,
    content?: SubmittedContent,
  ): Promise<{ ok: true; instanceId: string } | { ok: false; error: string }> {
    const plan = this.prepareWelcomeLaunch(message, content);
    if (!plan) {
      // `prepareWelcomeLaunch` has already published the specific reason
      // (offline node / working directory unavailable on the node).
      return { ok: false, error: this.lastPreparationError ?? 'The session could not be prepared.' };
    }

    onCreatingChange(true);
    // The composer's text is James's own words, so it is marked as typed by a person.
    const result = await this.store.createInstanceWithMessageResult({
      ...plan.config,
      typedByPerson: true,
      ...(submissionId ? { idempotencyKey: submissionId } : {}),
    });

    if (!result.ok) {
      onCreatingChange(false);
      // The node selection is deliberately NOT cleared here. It feeds
      // `forceNodeId` in `prepareWelcomeLaunch`, so clearing it would make a
      // retry of this composition silently launch locally instead of on the
      // node the user picked. It is cleared on success, in
      // `finalizeWelcomeLaunch`.
      return result;
    }

    this.composerFocus.request(result.instanceId);
    await this.finalizeWelcomeLaunch(plan);
    return result;
  }

  async onWelcomeStartSessionWithLoop(
    firstMessage: string,
    config: LoopStartConfigInput,
    onCreatingChange: (creating: boolean) => void,
    startLoop: (chatId: string, loopConfig: LoopStartConfigInput) => Promise<{ ok: boolean; error?: string }>,
  ): Promise<boolean> {
    // The loop coordinator must be the first consumer of the user's prompt.
    // Creating the session with an initial message starts a normal provider
    // turn before Loop Mode has acknowledged, which makes the UI look like
    // Loop silently disappeared.
    const sessionMessage = firstMessage.trim() || config.initialPrompt;
    const plan = this.prepareWelcomeLaunch(sessionMessage);
    if (!plan) return false;
    if (plan.config.launchMode === 'interactive') {
      this.store.setError(
        'Interactive Claude sessions are human-driven and cannot start Loop Mode. Switch to Orchestrated to use Loop Mode.',
      );
      return false;
    }

    onCreatingChange(true);
    const instanceId = await this.store.createInstanceAndReturnId({
      workingDirectory: plan.effectiveWorkingDir,
      agentId: plan.config.agentId,
      provider: plan.config.provider,
      model: plan.config.model,
      ...(plan.config.reasoningEffort !== undefined
        ? { reasoningEffort: plan.config.reasoningEffort }
        : {}),
      ...(plan.config.modelRuntimeTarget ? { modelRuntimeTarget: plan.config.modelRuntimeTarget } : {}),
      ...(typeof plan.config.yoloMode === 'boolean' ? { yoloMode: plan.config.yoloMode } : {}),
      ...(plan.config.hardened ? { hardened: true } : {}),
      ...(plan.config.signalFence === false ? { signalFence: false } : {}),
      launchMode: plan.config.launchMode,
      forceNodeId: plan.forceNodeId,
    });
    if (!instanceId) {
      onCreatingChange(false);
      this.clearWelcomeNodeSelection(plan.draftKey);
      return false;
    }

    this.composerFocus.request(instanceId);
    const loopConfig = this.buildWelcomeLoopConfig(config, plan);
    const r = await startLoop(instanceId, loopConfig);
    if (!r.ok) {
      this.store.setError(r.error || 'Loop start failed.');
      return false;
    }
    void this.finalizeWelcomeLaunch(plan).catch((error) => {
      console.warn('Failed to finalize welcome loop launch', error);
    });
    return true;
  }

  async onWelcomeStartSessionWithWorkflow(
    message: string,
    templateId: string,
    onCreatingChange: (creating: boolean) => void,
  ): Promise<boolean> {
    const plan = this.prepareWelcomeLaunch(message);
    if (!plan) return false;
    if (plan.config.launchMode === 'interactive') {
      this.store.setError(
        'Interactive Claude sessions are human-driven and cannot start workflows. Switch to Orchestrated to use workflows.',
      );
      return false;
    }

    onCreatingChange(true);
    const instanceId = await this.store.createInstanceWithMessageAndReturnId({ ...plan.config, typedByPerson: true });
    if (!instanceId) {
      onCreatingChange(false);
      this.clearWelcomeNodeSelection(plan.draftKey);
      return false;
    }

    this.composerFocus.request(instanceId);
    await this.finalizeWelcomeLaunch(plan);

    const transition = await this.orchestrationIpc.workflowCanTransition({
      instanceId,
      templateId,
      source: 'nl-suggestion',
    });
    const policy = transition.data?.policy;
    if (!transition.success || policy?.kind === 'deny') {
      this.store.setError(
        policy?.kind === 'deny'
          ? policy.reason
          : transition.error?.message || 'Workflow cannot start.',
      );
      return false;
    }

    const started = await this.orchestrationIpc.workflowStart({
      instanceId,
      templateId,
      source: 'nl-suggestion',
    });
    if (!started.success) {
      this.store.setError(started.error?.message || 'Workflow start failed.');
      return false;
    }

    return true;
  }

  private failPreparation(reason: string): null {
    this.lastPreparationError = reason;
    this.store.setError(reason);
    return null;
  }

  /**
   * @param content Attachments/folders for this specific submission. Supplied
   * when retrying a composition recovered from the journal, whose files are no
   * longer in the live draft (the in-memory `pendingFilesByKey` does not
   * survive a reload). Omitted for a first send, which reads the live draft.
   */
  private prepareWelcomeLaunch(
    message: string,
    content?: SubmittedContent,
  ): WelcomeLaunchPlan | null {
    this.lastPreparationError = null;
    const draftKey = this.newSessionDraft.activeKey();
    // Everything below reads the open draft, so a message from another one would start in the wrong project.
    if (content && content.draftKey !== draftKey) return this.failPreparation(NOT_SENT_AFTER_MOVING);
    const workingDir = this.workingDirectory() || '.';
    const modelRuntimeTarget = this.newSessionDraft.modelRuntimeTarget() ?? undefined;
    const localModelTarget = modelRuntimeTarget?.kind === 'local-model'
      ? modelRuntimeTarget
      : undefined;
    const selectedProvider =
      localModelTarget
        ? 'auto'
        : (this.newSessionDraft.provider() ?? this.providerState.getProviderForCreation());
    const provider = selectedProvider === 'auto' ? undefined : selectedProvider;
    const requestedModel =
      this.newSessionDraft.model() ??
      this.providerState.getModelForCreation();
    const model = localModelTarget
      ? localModelTarget.modelId
      : provider
        ? normalizeModelForProvider(provider, requestedModel)
        : undefined;
    const launchMode = provider === 'claude' && !modelRuntimeTarget
      ? (this.newSessionDraft.launchMode() ?? this.providerState.getLaunchModeForProvider('claude'))
      : undefined;
    // The draft's effort is only meaningful once a provider has been chosen in
    // the picker — `setProvider` seeds it from the app default at that point.
    // On a pristine draft the stored `null` just means "untouched", so send
    // `undefined` and let the spawn path apply the default. Once a provider has
    // been picked, `null` is the user's explicit "let the provider decide".
    const reasoningEffort = this.newSessionDraft.provider() === null
      ? undefined
      : this.newSessionDraft.reasoningEffort();
    const yoloMode = this.newSessionDraft.yoloMode();
    const hardened = this.newSessionDraft.hardened();
    // The main process refuses hardened spawns for unproven providers. The draft
    // remembers Hardened per folder, so catch it here, before a session exists,
    // instead of creating one that can only fail.
    if (hardened && provider && !isHardenedModeSupported(provider)) {
      return this.failPreparation(
        `Not available for ${hardenedProviderName(provider)}: turn off "Can only write inside this folder" in Session options or choose Claude, then send again.`,
      );
    }
    const copilotAccountProfileId = this.newSessionDraft.copilotAccountProfileId();
    const accountProfileId = this.newSessionDraft.accountProfileId();
    const pendingFolders = content?.pendingFolders ?? this.pendingFolders();
    const files = content?.files ?? this.pendingFiles();
    // A command must stay first in the message to be recognised, so its folders follow it.
    const folderRefs = this.fileAttachment.prependPendingFolders('', pendingFolders);
    const finalMessage = folderRefs && message.startsWith('/') && !startsWithLikelyPath(message)
      ? `${message}\n\n${folderRefs}`
      : this.fileAttachment.prependPendingFolders(message, pendingFolders);
    const forceNodeId = this.welcomeSelectedNodeId() ?? localModelTarget?.nodeId ?? undefined;
    // No computer named and This Mac not picked: Harness may choose one that can run the session.
    const preferOtherComputer = this.settings.get('preferOtherComputers') === true
      && !forceNodeId && !this.choseThisMac && !modelRuntimeTarget;

    let effectiveWorkingDir = workingDir;
    if (forceNodeId) {
      const node = this.remoteNodeStore.nodeById(forceNodeId);
      if (!node || !isRemoteNodeOnline(node)) {
        return this.failPreparation(
          'The selected computer is no longer connected. Choose another computer or run the session on this computer.',
        );
      }

      // If the working directory is a local path that doesn't exist on the
      // remote node, fall back to the first browsable root from that node.
      // Drafts keep every folder with forward slashes; a Windows computer reports its own with backslashes.
      const allowedDirs = node.capabilities?.workingDirectories ?? [];
      const folder = normalizeCrossPlatformPath(workingDir);
      const isWorkingDirOnNode = allowedDirs.some((dir) => {
        const root = normalizeCrossPlatformPath(dir);
        return folder === root || folder.startsWith(`${root}/`);
      });
      if (isWorkingDirOnNode && node.platform === 'win32') {
        // Projects are grouped by the exact folder text, so use the form that computer uses.
        effectiveWorkingDir = workingDir.replace(/\//g, '\\');
      } else if (!isWorkingDirOnNode && allowedDirs.length > 0) {
        effectiveWorkingDir = allowedDirs[0];
      } else if (!isWorkingDirOnNode) {
        return this.failPreparation(
          'The current working folder is not available on the other computer. Browse and select a folder on that computer first.',
        );
      }
    }

    return {
      config: {
        message: finalMessage,
        files,
        workingDirectory: effectiveWorkingDir,
        agentId: this.newSessionDraft.agentId(),
        provider,
        model,
        ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
        ...(modelRuntimeTarget ? { modelRuntimeTarget } : {}),
        ...(typeof yoloMode === 'boolean' ? { yoloMode } : {}),
        ...(hardened ? { hardened: true } : {}),
        ...(!hardened && this.newSessionDraft.signalFenceOff() ? { signalFence: false } : {}),
        ...(copilotAccountProfileId ? { copilotAccountProfileId } : {}),
        ...(accountProfileId ? { accountProfileId } : {}),
        launchMode,
        forceNodeId,
        ...(preferOtherComputer ? { preferOtherComputer: true } : {}),
      },
      draftKey,
      sent: { text: message, files, pendingFolders },
      effectiveWorkingDir,
      forceNodeId,
    };
  }

  private buildWelcomeLoopConfig(
    config: LoopStartConfigInput,
    plan: WelcomeLaunchPlan,
  ): LoopStartConfigInput {
    const prependFolders = (prompt: string) =>
      this.fileAttachment.prependPendingFolders(prompt, plan.sent.pendingFolders);

    return {
      ...config,
      workspaceCwd: plan.effectiveWorkingDir,
      initialPrompt: prependFolders(config.initialPrompt),
      iterationPrompt: config.iterationPrompt
        ? prependFolders(config.iterationPrompt)
        : undefined,
    };
  }

  private async finalizeWelcomeLaunch(plan: WelcomeLaunchPlan): Promise<void> {
    const clearedKey = this.newSessionDraft.clearSent(plan.draftKey, plan.sent);
    if (clearedKey !== null) this.clearWelcomeNodeSelection(clearedKey);
    await this.recentDirsService.addDirectory(
      plan.effectiveWorkingDir,
      plan.forceNodeId ? { nodeId: plan.forceNodeId } : undefined,
    );
  }

  private clearWelcomeNodeSelection(draftKey: string): void {
    this.newSessionDraft.setNodeId(null, draftKey);
    // The computer menu shows the open draft's choice, which is another project's once the user has moved on.
    if (this.newSessionDraft.activeKey() !== draftKey) return;
    this.choseThisMac = false;
    this.welcomeSelectedNodeId.set(null);
  }

  // ---------------------------------------------------------------------------
  // Folder selection
  // ---------------------------------------------------------------------------

  onSelectWelcomeFolder(folder: string): void {
    if (folder) {
      this.newSessionDraft.setWorkingDirectory(folder);
    }
  }

  // ---------------------------------------------------------------------------
  // Welcome file handling
  // ---------------------------------------------------------------------------

  onWelcomeFilesDropped(files: File[]): void {
    this.newSessionDraft.addPendingFiles(files);
  }

  onWelcomeImagesPasted(images: File[]): void {
    this.newSessionDraft.addPendingFiles(images);
  }

  onWelcomeRemoveFile(file: File): void {
    this.newSessionDraft.removePendingFile(file);
  }

  async onWelcomeFilePathDropped(filePath: string): Promise<void> {
    const files = await this.fileAttachment.loadFilesFromPaths([filePath]);
    if (files.length > 0) {
      this.newSessionDraft.addPendingFiles(files);
    }
  }

  async onWelcomeFilePathsDropped(filePaths: string[]): Promise<void> {
    const files = await this.fileAttachment.loadFilesFromPaths(filePaths);
    if (files.length > 0) {
      this.newSessionDraft.addPendingFiles(files);
    }
  }

  // ---------------------------------------------------------------------------
  // Welcome folder handling
  // ---------------------------------------------------------------------------

  onWelcomeFolderDropped(folderPath: string): void {
    this.newSessionDraft.addPendingFolder(folderPath);
  }

  onWelcomeRemoveFolder(folder: string): void {
    this.newSessionDraft.removePendingFolder(folder);
  }

  // ---------------------------------------------------------------------------
  // Draft management
  // ---------------------------------------------------------------------------

  onWelcomeDiscardDraft(): void {
    const snapshot = snapshotActiveComposer(this.newSessionDraft);
    this.newSessionDraft.clearActiveComposer();
    this.undo.register({ kind: 'discard-draft', message: 'Draft discarded', undo: () => restoreComposerSnapshot(this.newSessionDraft, snapshot) });
  }

  // ---------------------------------------------------------------------------
  // Remote browsing
  // ---------------------------------------------------------------------------

  onWelcomeBrowseRemote(nodeId: string): void {
    this.remoteBrowseNodeId.set(nodeId);
    this.remoteBrowseOpen.set(true);
  }

  onRemoteFolderSelected(path: string): void {
    this.newSessionDraft.setWorkingDirectory(path);
    this.remoteBrowseOpen.set(false);

    // Track as recent directory with remote context and pre-select the
    // remote node so the node picker reflects where the folder lives.
    const nodeId = this.remoteBrowseNodeId();
    if (nodeId) {
      void this.recentDirsService.addDirectory(path, { nodeId });
      this.choseThisMac = false;
      this.welcomeSelectedNodeId.set(nodeId);
      this.newSessionDraft.setNodeId(nodeId);
    }
  }

  // ---------------------------------------------------------------------------
  // Project context loading
  // ---------------------------------------------------------------------------

  async loadWelcomeProjectContext(workingDirectory: string): Promise<void> {
    const requestId = ++this.welcomeContextRequestId;
    this.isWelcomeProjectContextLoading.set(true);

    try {
      const [recentDirectories, repoResponse] = await Promise.all([
        this.recentDirsService.getDirectories({ sortBy: 'lastAccessed' }),
        this.vcsIpc.vcsIsRepo(workingDirectory),
      ]);

      if (!this.isLatestWelcomeContextRequest(requestId, workingDirectory)) {
        return;
      }

      const recentEntry = this.findRecentDirectoryEntry(
        recentDirectories,
        workingDirectory,
      );
      const repoData = (repoResponse.data ?? null) as {
        isRepo?: boolean;
      } | null;

      if (!repoResponse.success || !repoData?.isRepo) {
        this.welcomeProjectSnapshot.set({
          branch: null,
          hasChanges: false,
          isRepo: false,
          lastAccessed: recentEntry?.lastAccessed ?? null,
        });
        return;
      }

      const statusResponse = await this.vcsIpc.vcsGetStatus(workingDirectory);
      if (!this.isLatestWelcomeContextRequest(requestId, workingDirectory)) {
        return;
      }

      const statusData = (statusResponse.data ?? null) as {
        branch?: string;
        hasChanges?: boolean;
      } | null;

      this.welcomeProjectSnapshot.set({
        branch: statusResponse.success ? (statusData?.branch ?? null) : null,
        hasChanges: statusResponse.success ? !!statusData?.hasChanges : false,
        isRepo: true,
        lastAccessed: recentEntry?.lastAccessed ?? null,
      });
    } finally {
      if (requestId === this.welcomeContextRequestId) {
        this.isWelcomeProjectContextLoading.set(false);
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Private helpers
  // ---------------------------------------------------------------------------

  private isLatestWelcomeContextRequest(
    requestId: number,
    workingDirectory: string,
  ): boolean {
    return (
      requestId === this.welcomeContextRequestId &&
      !this.store.selectedInstance() &&
      this.workingDirectory() === workingDirectory
    );
  }

  private findRecentDirectoryEntry(
    entries: RecentDirectoryEntry[],
    workingDirectory: string,
  ): RecentDirectoryEntry | null {
    const normalized = this.normalizePathForComparison(workingDirectory);
    return (
      entries.find(
        (entry) =>
          this.normalizePathForComparison(entry.path) === normalized,
      ) ?? null
    );
  }

  private normalizePathForComparison(path: string | null | undefined): string {
    return (path ?? '').trim().replace(/\\/g, '/').replace(/\/+$/, '');
  }
}
