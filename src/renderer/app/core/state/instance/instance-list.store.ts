/**
 * Instance List Store - Manages instance CRUD operations
 *
 * Handles: add, remove, create, terminate, restart, rename instances.
 * Also includes file handling helpers for attachments.
 */

import type { TerminationPolicy } from '../../../../../shared/types/supervision.types';
import { Injectable, inject } from '@angular/core';
import { FileIpcService, IpcFacadeService } from '../../services/ipc';
import { ProviderStateService, type ProviderType } from '../../services/provider-state.service';
import { InstanceStateService } from './instance-state.service';
import { ToastService } from '../../services/toast.service';
import type {
  Instance,
  InstanceStatus,
  OutputMessage,
  CreateInstanceConfig,
  CreateInstanceWithMessageOptions,
} from './instance.types';
import { REASONING_EFFORTS, type ReasoningEffort } from '../../../../../shared/types/provider.types';
import type { HistoryRestoreMode } from '../../../../../shared/types/history.types';
import type { ModelRuntimeTarget } from '../../../../../shared/types/local-model-runtime.types';
import { normalizeOpenCodeAdditionalDirectories } from '../../../../../shared/utils/opencode-additional-directories';
import { toAvailableLaunchMode } from '../../../../../shared/types/instance.types';
import { buildCreateWithMessagePayload } from './instance-create-payload';
import {
  fileToAttachments,
  validateAttachmentCount,
  validateFiles,
  type InstanceAttachment,
} from './instance-attachments';
import { deserializeInstanceProvider } from './instance-list-provider-helpers';
import { UpdateBatcherService } from '../../services/update-batcher.service';

export type { CreateInstanceWithMessageOptions };

/**
 * Outcome of a create-with-message attempt.
 *
 * The old contract collapsed every failure to `null`, so the caller could not
 * tell the user *why* the session was not created — and the composer had
 * already been cleared by then anyway. Callers now get a reason they can show.
 */
export type CreateInstanceWithMessageResult =
  | { ok: true; instanceId: string }
  | { ok: false; error: string };

/** The reason a state snapshot was refused, as support would want it: "IPC_AUTH_FAILED: Missing or invalid auth token…". */
function describeResyncFailure(error: { code?: string; message?: string } | undefined): string {
  return [error?.code, error?.message].filter(Boolean).join(': ') || 'The state snapshot did not include a session list.';
}

@Injectable({ providedIn: 'root' })
export class InstanceListStore {
  private stateService = inject(InstanceStateService);
  private batcher = inject(UpdateBatcherService);
  private ipc = inject(IpcFacadeService);
  private fileIpc = inject(FileIpcService);
  private providerState = inject(ProviderStateService);
  private toast = inject(ToastService);

  /**
   * Resolve the fast-mode preference for a new instance: an explicit override
   * wins, otherwise fall back to the provider's remembered preference (which
   * itself falls back to the global default). Mirrors how the backend resolves
   * fast mode, so the renderer chip matches from the first frame.
   */
  private resolveFastModeForCreate(
    explicit: boolean | undefined,
    provider: CreateInstanceConfig['provider'],
  ): boolean {
    if (typeof explicit === 'boolean') return explicit;
    const target = (provider ?? this.providerState.selectedProvider()) as ProviderType;
    return this.providerState.getFastModeForProvider(target);
  }

  private static readonly CREATE_INSTANCE_EVENT_FALLBACK_TIMEOUT_MS = 10_000;
  private static readonly CREATE_INSTANCE_EVENT_POLL_MS = 50;

  // ============================================
  // Instance CRUD Operations
  // ============================================

  /**
   * Add an instance to the store (called from IPC listener)
   *
   * Passive backend events must NEVER change the selection — sessions can be
   * created by background work (remote-node children, run_on_node workers,
   * loop agents) and stealing focus from whatever the user is looking at is
   * always wrong. Explicit create/restore flows select their returned
   * instance themselves.
   */
  addInstance(data: unknown): void {
    const instance = this.deserializeInstance(data);
    this.stateService.addInstance(instance);
  }

  /**
   * Remove an instance from the store (called from IPC listener)
   */
  removeInstance(instanceId: string): void {
    // A short helper reports its cost and leaves within seconds: apply that last update before it goes.
    this.batcher.forceFlush();
    this.stateService.removeInstance(instanceId);
  }

  async loadInitialInstances(repairedIncarnations?: ReadonlyMap<string, number>): Promise<void> {
    const requestedRevision = this.stateService.captureTranscriptRevision();
    this.stateService.setLoading(true);
    try {
      interface Resync { success: boolean; error?: { code?: string; message?: string }; data?: { instances?: unknown[] } }
      let response = (await this.ipc.stateResync()) as Resync;
      if (!response.success) {
        await this.ipc.appReady();
        response = (await this.ipc.stateResync()) as Resync;
      }
      const snapshotInstances = response.data?.instances;
      if (response.success && Array.isArray(snapshotInstances)) {
        const instances = new Map<string, Instance>();
        for (const data of snapshotInstances) {
          const item = data as Record<string, unknown>;
          instances.set(item['id'] as string, this.deserializeInstance(item));
        }
        this.stateService.setInstances(instances, requestedRevision);
        for (const [id, createdAt] of repairedIncarnations ?? []) {
          if (this.stateService.getInstance(id)?.createdAt === createdAt) this.stateService.recordTranscriptReplay(id);
        }
        return;
      }
      this.stateService.failListLoad(describeResyncFailure(response.error));
    } catch (err) {
      console.error('Failed to load instances:', err);
      this.stateService.failListLoad(err instanceof Error ? err.message : String(err));
    }
  }

  /**
   * Create a new instance
   */
  async createInstance(config: CreateInstanceConfig): Promise<void> {
    await this.createInstanceAndReturnId(config);
  }

  /**
   * Create a new instance, returning the new instance ID.
   */
  async createInstanceAndReturnId(config: CreateInstanceConfig): Promise<string | null> {
    console.log('InstanceListStore: createInstance called with:', config);
    this.stateService.setLoading(true);
    const beforeIds = new Set(this.stateService.state().instances.keys());
    const eventFallback = this.watchCreatedInstanceFromState(beforeIds, config);

    try {
      const payload = {
        workingDirectory: config.workingDirectory || '.',
        ...(config.additionalDirectories ? { additionalDirectories: [...config.additionalDirectories] } : {}),
        displayName: config.displayName,
        parentInstanceId: config.parentId,
        yoloMode: config.yoloMode,
        launchMode: config.launchMode,
        agentId: config.agentId,
        provider: config.provider,
        model: config.model,
        ...(config.reasoningEffort !== undefined
          ? { reasoningEffort: config.reasoningEffort }
          : {}),
        ...(config.modelRuntimeTarget ? { modelRuntimeTarget: config.modelRuntimeTarget } : {}),
        bareMode: config.bareMode,
        fastMode: this.resolveFastModeForCreate(config.fastMode, config.provider),
        forceNodeId: config.forceNodeId,
        ...(config.browserToolsMode ? { browserToolsMode: config.browserToolsMode } : {}),
        ...(config.hardened ? { hardened: true } : {}),
        ...(config.signalFence === false ? { signalFence: false } : {}),
        ...(config.accountProfileId ? { accountProfileId: config.accountProfileId } : {}),
        ...(config.copilotAccountProfileId
          ? { copilotAccountProfileId: config.copilotAccountProfileId }
          : {}),
        ...(config.copilotConfirmProtectedOverride
          ? { copilotConfirmProtectedOverride: true }
          : {}),
      };
      const result = await Promise.race([
        this.ipc.createInstance(payload).then((response) => ({
          kind: 'response' as const,
          response,
        })),
        eventFallback.promise.then((instanceId) => ({
          kind: 'event' as const,
          instanceId,
        })),
      ]);
      eventFallback.cancel();

      if (result.kind === 'event') {
        this.stateService.setLoading(false);
        if (result.instanceId) {
          this.stateService.setSelectedInstance(result.instanceId);
          return result.instanceId;
        }
        this.stateService.setError('Failed to create session');
        return null;
      }

      const response = result.response;
      console.log('InstanceListStore: createInstance result:', response);
      this.stateService.setLoading(false);
      if (response.success) {
        return this.syncInstanceFromResponse(response.data, true);
      } else {
        this.stateService.setError(response.error?.message || 'Failed to create session');
      }
      return null;
    } catch (error) {
      eventFallback.cancel();
      console.error('InstanceListStore: createInstance error:', error);
      this.stateService.setLoading(false);
      this.stateService.setError('Failed to create session');
      return null;
    }
  }

  /**
   * Create instance and immediately send a message, returning the new instance ID.
   */
  async createInstanceWithMessageAndReturnId(
    options: CreateInstanceWithMessageOptions,
  ): Promise<string | null> {
    const result = await this.createInstanceWithMessageResult(options);
    return result.ok ? result.instanceId : null;
  }

  /**
   * Create instance and immediately send a message, reporting the failure
   * reason so the caller can surface it and offer a retry.
   */
  async createInstanceWithMessageResult(
    options: CreateInstanceWithMessageOptions,
  ): Promise<CreateInstanceWithMessageResult> {
    const files = options.files;

    const fileError = files?.length ? this.validateFiles(files).join('\n') : '';
    if (fileError) {
      this.stateService.setError(`Cannot create session:\n${fileError}`);
      return { ok: false, error: fileError };
    }

    this.stateService.setLoading(true);

    try {
      const attachments = files?.length
        ? (await Promise.all(files.map((f) => this.fileToAttachments(f)))).flat()
        : undefined;

      // Large images are tiled into several attachments, so the staged file
      // count is not the payload count. Past the main-process cap the whole
      // payload is rejected by Zod with nothing logged, so refuse here where we
      // can still explain what happened.
      const countError = attachments
        ? validateAttachmentCount(attachments, files?.length ?? 0)
        : null;
      if (countError) {
        this.stateService.setLoading(false);
        this.stateService.setError(`Cannot create session:\n${countError}`);
        return { ok: false, error: countError };
      }

      const result = await this.ipc.createInstanceWithMessage(
        buildCreateWithMessagePayload(
          options,
          attachments,
          this.resolveFastModeForCreate(options.fastMode, options.provider),
        ),
      );
      this.stateService.setLoading(false);
      if (!result.success) {
        const error = result.error?.message || 'Failed to create session';
        this.stateService.setError(error);
        return { ok: false, error };
      }

      const instanceId = this.syncInstanceFromResponse(result.data, true);
      if (!instanceId) {
        const error = 'The session was created but returned no id.';
        this.stateService.setError(error);
        return { ok: false, error };
      }
      return { ok: true, instanceId };
    } catch (error) {
      console.error('InstanceListStore: createInstanceWithMessage error:', error);
      this.stateService.setLoading(false);
      const message = `Failed to create session: ${(error as Error).message}`;
      this.stateService.setError(message);
      return { ok: false, error: message };
    }
  }

  /**
   * Create a child instance
   */
  async createChildInstance(parentId: string): Promise<void> {
    const parent = this.stateService.getInstance(parentId);
    if (!parent) return;

    await this.createInstance({
      workingDirectory: parent.workingDirectory,
      displayName: `${parent.displayName} > Child`,
      parentId,
    });
  }

  /**
   * Terminate an instance
   */
  async terminateInstance(instanceId: string, graceful = true, childPolicy?: TerminationPolicy): Promise<void> {
    if (childPolicy) await this.ipc.terminateInstance(instanceId, graceful, childPolicy);
    else await this.ipc.terminateInstance(instanceId, graceful);
  }

  /**
   * Interrupt an instance (Ctrl+C equivalent)
   *
   * NOTE: We intentionally do NOT set an optimistic status here.
   * The main process sets status to 'respawning' and then 'idle' once
   * the new CLI process is ready. Setting an optimistic 'waiting_for_input'
   * would trigger processMessageQueue prematurely, causing sendInput to
   * fail because the main process rejects messages during respawning.
   *
   * @returns true if the interrupt was accepted by the backend, false otherwise
   */
  async interruptInstance(instanceId: string, options: { toSendQueued?: boolean } = {}): Promise<boolean> {
    const result = await this.ipc.interruptInstance(instanceId, options);
    const data = result.data as { interrupted?: boolean } | undefined;
    return result.success && data?.interrupted === true;
  }

  /**
   * Restart an instance. The main process keeps the conversation for every
   * provider: native resume where the CLI supports it, otherwise a replayed
   * transcript.
   */
  async restartInstance(instanceId: string): Promise<boolean> {
    return this.handleRestartResponse(
      await this.ipc.restartInstance(instanceId),
      'Failed to restart session'
    );
  }

  /**
   * Restart an instance with fresh context
   */
  async restartFreshInstance(instanceId: string): Promise<boolean> {
    return this.handleRestartResponse(
      await this.ipc.restartFreshInstance(instanceId),
      'Failed to restart session with fresh context'
    );
  }

  /**
   * Rename an instance
   */
  async renameInstance(instanceId: string, displayName: string): Promise<void> {
    // Optimistic update
    this.stateService.updateInstance(instanceId, { displayName, isRenamed: true });
    await this.ipc.renameInstance(instanceId, displayName);
  }

  /**
   * Terminate all instances
   */
  async terminateAllInstances(): Promise<void> {
    await this.ipc.terminateAllInstances();
  }

  /**
   * Toggle YOLO mode for an instance
   */
  async toggleYoloMode(instanceId: string): Promise<void> {
    const instance = this.stateService.getInstance(instanceId);
    if (!instance) return;

    console.log('[InstanceListStore] toggleYoloMode called for:', instanceId);

    const response = await this.ipc.toggleYoloMode(instanceId);

    if (response.success && 'data' in response) {
      // Queue-aware: when settled, yoloMode flips; when busy, yoloMode is
      // unchanged and the parked value rides in desiredRuntime.yoloMode
      // (auto-applied on idle, at which point a yolo-toggled push clears it).
      // The wire Instance no longer carries pendingYoloMode — the renderer's
      // convenience field is fed from desiredRuntime here and kept in sync by
      // the authoritative yolo-toggled event. This is immediate feedback.
      const data = response.data as
        | { yoloMode?: boolean; desiredRuntime?: { yoloMode?: boolean } | null; status?: string }
        | undefined;
      const newYoloMode = data?.yoloMode ?? !instance.yoloMode;

      this.stateService.updateInstance(instanceId, {
        yoloMode: newYoloMode,
        pendingYoloMode: data?.desiredRuntime?.yoloMode,
        status: (data?.status as InstanceStatus) || instance.status,
      });
    } else if ('error' in response) {
      console.error('Failed to toggle YOLO mode:', response.error);
      this.toast.show('Could not change Auto-approve. Please try again.', 'error');
    }
  }

  /**
   * Toggle or set fast mode for an instance. Omit `fastMode` to flip.
   */
  async toggleFastMode(instanceId: string, fastMode?: boolean): Promise<void> {
    const instance = this.stateService.getInstance(instanceId);
    if (!instance) return;

    const response = await this.ipc.toggleFastMode(instanceId, fastMode);

    if (response.success && 'data' in response) {
      const data = response.data as { fastMode?: boolean; status?: string } | undefined;
      const newFastMode = data?.fastMode ?? fastMode ?? !instance.fastMode;
      this.stateService.updateInstance(instanceId, {
        fastMode: newFastMode,
        status: (data?.status as InstanceStatus) || instance.status,
      });
      // Remember the choice per-provider so new instances of this provider
      // start with it (mirrors per-provider model memory).
      this.providerState.rememberFastModeForProvider(
        instance.provider as ProviderType,
        newFastMode,
      );
    } else if ('error' in response) {
      console.error('Failed to toggle fast mode:', response.error);
    }
  }

  /**
   * Change agent mode for an instance
   */
  async changeAgentMode(instanceId: string, newAgentId: string): Promise<void> {
    const instance = this.stateService.getInstance(instanceId);
    if (!instance || instance.agentId === newAgentId) return;

    const response = await this.ipc.changeAgentMode(instanceId, newAgentId);

    if (response.success && 'data' in response && response.data) {
      const data = response.data as { agentMode?: string; status?: string };
      this.stateService.updateInstance(instanceId, {
        agentId: newAgentId,
        agentMode: (data.agentMode as 'build' | 'plan' | 'review') || instance.agentMode,
        status: (data.status as InstanceStatus) || 'idle',
      });
    } else if ('error' in response) {
      console.error('Failed to change agent mode:', response.error);
    }
  }

  /**
   * Change model — and optionally provider — for an instance. Queue-aware:
   * a change requested while the instance is busy is parked by the backend
   * (`desiredRuntime`) and auto-applied on the next idle, so there is no
   * renderer-side status gate here anymore.
   */
  async changeModel(
    instanceId: string,
    newModel: string | undefined,
    reasoningEffort?: ReasoningEffort | null,
    modelRuntimeTarget?: ModelRuntimeTarget,
    provider?: Exclude<Instance['provider'], 'ollama'>,
  ): Promise<void> {
    const instance = this.stateService.getInstance(instanceId);
    if (!instance) return;

    const nextReasoningEffort =
      reasoningEffort === undefined
        ? instance.reasoningEffort
        : reasoningEffort ?? undefined;
    const sameProvider = provider === undefined || provider === instance.provider;
    if (
      !modelRuntimeTarget &&
      sameProvider &&
      instance.currentModel === newModel &&
      instance.reasoningEffort === nextReasoningEffort &&
      instance.desiredRuntime === undefined
    ) {
      return;
    }

    const response = await this.ipc.changeModel(
      instanceId,
      newModel,
      reasoningEffort,
      modelRuntimeTarget,
      provider,
    );

    if (response.success && 'data' in response && response.data) {
      const data = response.data as {
        currentModel?: string;
        provider?: Instance['provider'];
        reasoningEffort?: ReasoningEffort | null;
        runtimeSummary?: Instance['runtimeSummary'] | null;
        status?: string;
        desiredRuntime?: Instance['desiredRuntime'];
      };
      // When the change was queued (instance busy), currentModel/provider are
      // unchanged and desiredRuntime carries the parked request.
      this.stateService.updateInstance(instanceId, {
        currentModel: data.currentModel ?? instance.currentModel,
        provider: data.provider ?? instance.provider,
        reasoningEffort: data.reasoningEffort ?? undefined,
        runtimeSummary: data.runtimeSummary ?? undefined,
        status: (data.status as InstanceStatus) || instance.status,
        desiredRuntime: data.desiredRuntime,
      });
    } else if ('error' in response) {
      console.error('Failed to change model:', response.error);
      const message = (response.error as { message?: string } | undefined)?.message;
      this.toast.show(message || 'Could not change model. Please try again.', 'error');
    }
  }

  /**
   * Open folder picker and change working directory for an instance
   */
  async selectWorkingDirectory(instanceId: string): Promise<void> {
    const instance = this.stateService.getInstance(instanceId);
    if (!instance) return;

    const folder = await this.ipc.selectFolder();
    if (!folder) return; // User cancelled

    const { displayName, parentId, yoloMode, launchMode } = instance;
    await this.terminateInstance(instanceId);

    await this.createInstance({
      workingDirectory: folder,
      displayName,
      parentId: parentId || undefined,
      yoloMode,
      launchMode: toAvailableLaunchMode(launchMode),
    });
  }

  /**
   * Set working directory for an instance (terminates and recreates)
   * Similar to selectWorkingDirectory but accepts a path directly
   */
  async setWorkingDirectory(instanceId: string, folder: string): Promise<void> {
    const instance = this.stateService.getInstance(instanceId);
    if (!instance || !folder) return;

    const { displayName, parentId, yoloMode, launchMode } = instance;
    await this.terminateInstance(instanceId);

    await this.createInstance({
      workingDirectory: folder,
      displayName,
      parentId: parentId || undefined,
      yoloMode,
      launchMode: toAvailableLaunchMode(launchMode),
    });
  }

  /**
   * Set output messages for an instance (used for restoring history)
   */
  setInstanceMessages(instanceId: string, messages: OutputMessage[]): void {
    this.stateService.updateInstance(instanceId, {
      outputBuffer: messages,
      hasLoadedTranscript: true,
    });
  }

  /**
   * Set the restore mode for an instance (called after history restore)
   */
  setInstanceRestoreMode(instanceId: string, restoreMode: HistoryRestoreMode): void {
    this.stateService.updateInstance(instanceId, { restoreMode });
  }

  /**
   * Clear the restore mode for an instance
   */
  clearInstanceRestoreMode(instanceId: string): void {
    this.stateService.updateInstance(instanceId, { restoreMode: undefined });
  }

  // ============================================
  // Helpers
  // ============================================

  private syncInstanceFromResponse(data: unknown, selectRoot: boolean): string | null {
    if (!data || typeof data !== 'object') {
      return null;
    }

    const id = (data as Record<string, unknown>)['id'];
    if (typeof id !== 'string' || id.length === 0) {
      return null;
    }

    const instance = this.deserializeInstance(data);
    this.stateService.addInstance(instance);

    if (selectRoot && !instance.parentId) {
      this.stateService.setSelectedInstance(instance.id);
    }

    return instance.id;
  }

  private watchCreatedInstanceFromState(
    beforeIds: Set<string>,
    config: CreateInstanceConfig,
  ): { promise: Promise<string | null>; cancel: () => void } {
    let interval: ReturnType<typeof setInterval> | null = null;
    let timeout: ReturnType<typeof setTimeout> | null = null;
    let settle: (value: string | null) => void = () => undefined;
    let settled = false;

    const finish = (value: string | null) => {
      if (settled) return;
      settled = true;
      if (interval) clearInterval(interval);
      if (timeout) clearTimeout(timeout);
      settle(value);
    };

    const promise = new Promise<string | null>((resolve) => {
      settle = resolve;
      interval = setInterval(() => {
        const instanceId = this.findCreatedInstanceFromState(beforeIds, config);
        if (instanceId) {
          finish(instanceId);
        }
      }, InstanceListStore.CREATE_INSTANCE_EVENT_POLL_MS);
      timeout = setTimeout(
        () => finish(null),
        InstanceListStore.CREATE_INSTANCE_EVENT_FALLBACK_TIMEOUT_MS,
      );
    });

    return {
      promise,
      cancel: () => finish(null),
    };
  }

  private findCreatedInstanceFromState(
    beforeIds: Set<string>,
    config: CreateInstanceConfig,
  ): string | null {
    const expectedWorkingDirectory = config.workingDirectory
      ? this.normalizePathForComparison(config.workingDirectory)
      : null;
    const expectedParentId = config.parentId ?? null;

    for (const instance of this.stateService.state().instances.values()) {
      if (beforeIds.has(instance.id)) continue;
      if ((instance.parentId ?? null) !== expectedParentId) continue;
      if (
        expectedWorkingDirectory
        && this.normalizePathForComparison(instance.workingDirectory) !== expectedWorkingDirectory
      ) {
        continue;
      }
      return instance.id;
    }

    return null;
  }

  private normalizePathForComparison(path: string): string {
    return path.trim().replace(/\\/g, '/').replace(/\/+$/, '');
  }

  /**
   * Deserialize instance data from IPC
   */
  deserializeInstance(data: unknown): Instance {
    const d = data as Record<string, unknown>;
    const currentModel =
      typeof d['currentModel'] === 'string' ? d['currentModel'] : undefined;
    const reasoningEffort = this.isReasoningEffort(d['reasoningEffort'])
      ? d['reasoningEffort']
      : undefined;
    // Crash-recovery payloads omit all three identities (InstanceStateManager.serializeForIpc);
    // '' keeps the `string` contract, so getInstanceThreadId() falls back to the id, not a throw.
    const sessionId = typeof d['sessionId'] === 'string' ? d['sessionId'] : '';
    const providerDetails = deserializeInstanceProvider(d);

    return {
      id: d['id'] as string,
      displayName: d['displayName'] as string,
      isRenamed: typeof d['isRenamed'] === 'boolean' ? d['isRenamed'] : undefined,
      createdAt: d['createdAt'] as number,
      historyThreadId: (typeof d['historyThreadId'] === 'string' && d['historyThreadId']) || sessionId,
      parentId: d['parentId'] as string | null,
      childrenIds: (d['childrenIds'] as string[]) || [],
      agentId: (d['agentId'] as string) || 'build',
      agentMode: (d['agentMode'] as 'build' | 'plan' | 'review') || 'build',
      // Older restores and some legacy payloads can arrive without provider.
      // Recover it from model/session identifiers instead of silently
      // repainting Gemini/Codex threads as Claude.
      ...providerDetails,
      status: d['status'] as InstanceStatus,
      contextUsage: (d['contextUsage'] as Instance['contextUsage']) || {
        used: 0,
        total: 200000,
        percentage: 0,
      },
      lastActivity: d['lastActivity'] as number,
      activityState:
        typeof d['activityState'] === 'string'
          ? (d['activityState'] as Instance['activityState'])
          : undefined,
      currentActivity:
        typeof d['currentActivity'] === 'string'
          ? d['currentActivity']
          : undefined,
      currentTool:
        typeof d['currentTool'] === 'string' ? d['currentTool'] : undefined,
      providerSessionId: typeof d['providerSessionId'] === 'string' ? d['providerSessionId'] : sessionId,
      sessionId,
      restartEpoch:
        typeof d['restartEpoch'] === 'number' ? d['restartEpoch'] : 0,
      adapterGeneration:
        typeof d['adapterGeneration'] === 'number' ? d['adapterGeneration'] : 0,
      activeTurnId:
        typeof d['activeTurnId'] === 'string' ? d['activeTurnId'] : undefined,
      interruptRequestId:
        typeof d['interruptRequestId'] === 'string' ? d['interruptRequestId'] : undefined,
      interruptRequestedAt:
        typeof d['interruptRequestedAt'] === 'number' ? d['interruptRequestedAt'] : undefined,
      interruptPhase:
        typeof d['interruptPhase'] === 'string'
          ? (d['interruptPhase'] as Instance['interruptPhase'])
          : undefined,
      lastTurnOutcome:
        typeof d['lastTurnOutcome'] === 'string'
          ? (d['lastTurnOutcome'] as Instance['lastTurnOutcome'])
          : undefined,
      supersededBy:
        typeof d['supersededBy'] === 'string' ? d['supersededBy'] : undefined,
      cancelledForEdit:
        typeof d['cancelledForEdit'] === 'boolean' ? d['cancelledForEdit'] : undefined,
      recoveryMethod:
        typeof d['recoveryMethod'] === 'string'
          ? (d['recoveryMethod'] as Instance['recoveryMethod'])
          : undefined,
      archivedUpToMessageId:
        typeof d['archivedUpToMessageId'] === 'string'
          ? d['archivedUpToMessageId']
          : undefined,
      waitReason: this.isRecord(d['waitReason'])
        ? (d['waitReason'] as Instance['waitReason'])
        : undefined,
      backgroundWork: this.isRecord(d['backgroundWork'])
        ? (d['backgroundWork'] as unknown as Instance['backgroundWork'])
        : undefined,
      wakeupDueAt: typeof d['wakeupDueAt'] === 'number' ? d['wakeupDueAt'] : undefined,
      nativeHelpers: this.isRecord(d['nativeHelpers'])
        ? (d['nativeHelpers'] as unknown as Instance['nativeHelpers']) : undefined,
      desiredRuntime: this.isRecord(d['desiredRuntime'])
        ? (d['desiredRuntime'] as unknown as Instance['desiredRuntime'])
        : undefined,
      selfManagesAutoCompaction: typeof d['selfManagesAutoCompaction'] === 'boolean' ? d['selfManagesAutoCompaction'] : undefined,
      residentClaude: typeof d['residentClaude'] === 'boolean' ? d['residentClaude'] : undefined,
      workingDirectory: d['workingDirectory'] as string,
      additionalDirectories: normalizeOpenCodeAdditionalDirectories(d['additionalDirectories'], providerDetails.provider),
      yoloMode: (d['yoloMode'] as boolean) ?? false,
      automationAuthority: this.isRecord(d['automationAuthority'])
        ? (d['automationAuthority'] as unknown as Instance['automationAuthority'])
        : undefined,
      // LT-161: without this, `canOfferFailover()` (composer-banners.component.ts)
      // can never see a configured fallback list, so the WS7 Phase B "Switch
      // provider" button never renders for any instance.
      failoverProviders: Array.isArray(d['failoverProviders'])
        ? (d['failoverProviders'] as string[])
        : undefined,
      // LT-161 (completeness pass): four more fields main always sends
      // (`serializeInstance`/`serializeForIpc` both spread the full live
      // object) that this allowlist mapper was silently dropping the same
      // way it dropped `failoverProviders`. Each has a real, silently-broken
      // consumer — see the LT-161 register entry for the full list.
      hardened: typeof d['hardened'] === 'boolean' ? d['hardened'] : undefined,
      containedExecution: typeof d['containedExecution'] === 'boolean' ? d['containedExecution'] : undefined,
      browserToolsMode: d['browserToolsMode'] === 'eager' || d['browserToolsMode'] === 'deferred' || d['browserToolsMode'] === 'off'
        ? d['browserToolsMode'] : undefined,
      contextEvidence: this.isRecord(d['contextEvidence'])
        ? (d['contextEvidence'] as unknown as Instance['contextEvidence'])
        : undefined,
      fastMode: typeof d['fastMode'] === 'boolean' ? d['fastMode'] : undefined,
      // Without this, a muted session that comes back (restart, wake, History) shows "Keep this session going without me" ticked.
      watcherMuted: d['watcherMuted'] === true ? true : undefined,
      executionLocation: this.isRecord(d['executionLocation'])
        ? (d['executionLocation'] as unknown as Instance['executionLocation'])
        : undefined,
      launchMode: this.isLaunchMode(d['launchMode']) ? d['launchMode'] : 'orchestrated',
      currentModel,
      reasoningEffort,
      runtimeSummary: this.isRecord(d['runtimeSummary'])
        ? (d['runtimeSummary'] as unknown as Instance['runtimeSummary'])
        : undefined,
      outputBuffer: (d['outputBuffer'] as OutputMessage[]) || [],
      hasLoadedTranscript: Array.isArray(d['outputBuffer']),
      retainedPrompts: Array.isArray(d['retainedPrompts']) ? d['retainedPrompts'] as OutputMessage[] : undefined,
      restoreMode: d['restoreMode'] as HistoryRestoreMode | undefined,
      diffStats: d['diffStats'] as Instance['diffStats'] | undefined,
      hasUnreadCompletion: false,
      pendingApprovalCount: 0,
      metadata: this.isRecord(d['metadata']) ? d['metadata'] : undefined,
    };
  }

  private isRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
  }

  private handleRestartResponse(
    response: { success: boolean; error?: { message?: string } },
    fallbackMessage: string,
  ): boolean {
    if (response.success) {
      return true;
    }

    this.stateService.setError(response.error?.message || fallbackMessage);
    return false;
  }

  private isLaunchMode(value: unknown): value is Instance['launchMode'] {
    return value === 'orchestrated' || value === 'interactive';
  }

  private isReasoningEffort(value: unknown): value is ReasoningEffort {
    return typeof value === 'string' && (REASONING_EFFORTS as readonly string[]).includes(value);
  }

  /**
   * Validate files before sending - returns array of error messages
   */
  validateFiles(files: File[]): string[] {
    return validateFiles(files);
  }

  /**
   * Convert a File to one or more attachment objects for IPC.
   * Oversized images are tiled into ≤2000px chunks to stay within
   * the Claude API's multi-image dimension limit.
   */
  async fileToAttachments(file: File): Promise<InstanceAttachment[]> {
    return fileToAttachments(file, (heic) => this.fileIpc.convertHeicToJpeg(heic));
  }
}
