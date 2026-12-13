/**
 * Instance Store - Angular Signals-based state management
 *
 * This is the main store coordinator that:
 * 1. Injects all sub-stores
 * 2. Sets up IPC listeners and routes events
 * 3. Exposes a unified public API
 * 4. Re-exports queries for consumers
 */

import type { TerminationPolicy } from '../../../../../shared/types/supervision.types';
import { Injectable, inject, OnDestroy, signal } from '@angular/core';
import { InstanceIpcService, IpcEventBusService } from '../../services/ipc';
import { StatsIpcService } from '../../services/ipc/stats-ipc.service';
import { UpdateBatcherService, StateUpdate } from '../../services/update-batcher.service';
import { ActivityDebouncerService } from '../../services/activity-debouncer.service';
import { ToastService } from '../../services/toast.service';
import { SessionNavigator } from '../../services/session-navigator.service';
import { ProviderStateService, type ProviderType } from '../../services/provider-state.service';
import { activityFromOutput } from '../../utils/tool-activity-map';

// Sub-stores
import { InstanceStateService } from './instance-state.service';
import { InstanceQueries } from './instance.queries';
import { InstanceListStore } from './instance-list.store';
import { InstanceSelectionStore } from './instance-selection.store';
import { InstanceOutputStore } from './instance-output.store';
import { InstanceMessagingStore } from './instance-messaging.store';
import { AutomationStore } from '../automation.store';

// Types
import type { Instance, InstanceStatus, CreateInstanceConfig, OutputMessage } from './instance.types';
import type {
  CreateInstanceWithMessageOptions,
  CreateInstanceWithMessageResult,
} from './instance-list.store';
import type { HistoryRestoreMode } from '../../../../../shared/types/history.types';
import type { ReasoningEffort } from '../../../../../shared/types/provider.types';
import type { ModelRuntimeTarget } from '../../../../../shared/types/local-model-runtime.types';
import {
  isActiveTurnStatus,
  isReadyForInputStatus,
  isTerminalStatus,
} from './instance-messaging-queue-utils';
import { withStatusTimeline } from './instance-status-timeline';
import { withAutomationRevealed } from './instance-automation-metadata';
import { RespawnWatchdog } from './instance-respawn-watchdog';
import { InstanceTranscriptResync } from './instance-transcript-resync';
import { projectActiveTurnId } from './turn-settlement';
import { InstancePendingApprovals } from './instance-pending-approvals';

@Injectable({ providedIn: 'root' })
export class InstanceStore implements OnDestroy {
  // Inject sub-stores
  private listStore = inject(InstanceListStore);
  private selectionStore = inject(InstanceSelectionStore);
  private outputStore = inject(InstanceOutputStore);
  private messagingStore = inject(InstanceMessagingStore);

  // Inject shared state and queries
  private stateService = inject(InstanceStateService);
  private queries = inject(InstanceQueries);

  // Infrastructure
  private instanceIpc = inject(InstanceIpcService);
  private eventBus = inject(IpcEventBusService);
  private statsIpc = inject(StatsIpcService);
  private batcher = inject(UpdateBatcherService);
  private activityDebouncer = inject(ActivityDebouncerService);
  private automationStore = inject(AutomationStore);
  private toast = inject(ToastService);
  private readonly sessionNavigator = inject(SessionNavigator);
  private providerState = inject(ProviderStateService);
  private unsubscribes: (() => void)[] = [];
  private readonly pendingApprovals = new InstancePendingApprovals();

  // Compaction state (tracked per instance)
  private _compactingInstances = signal(new Set<string>());

  // Track when each instance entered 'busy' status (for elapsed time display)
  private _busySince = signal(new Map<string, number>());

  // Respawn timeout watchdog: force-terminates instances stuck in 'respawning'
  private readonly respawnWatchdog = new RespawnWatchdog(this.stateService, this.listStore);
  private readonly transcriptResync = new InstanceTranscriptResync(this.stateService,
    incarnations => this.listStore.loadInitialInstances(incarnations), () => this.outputStore.reportReplayFailure());

  // ============================================
  // Re-export Queries for backwards compatibility
  // ============================================

  readonly instances = this.queries.instances;
  readonly instancesMap = this.queries.instancesMap;
  readonly selectedInstanceId = this.queries.selectedInstanceId;
  readonly selectedInstance = this.queries.selectedInstance;
  readonly selectedInstanceIdentity = this.queries.selectedInstanceIdentity;
  readonly selectedInstanceSessionId = this.queries.selectedInstanceSessionId;
  readonly loading = this.queries.loading;
  readonly error = this.queries.error;
  readonly listLoadFailure = this.queries.listLoadFailure;
  readonly instanceCount = this.queries.instanceCount;
  readonly instancesByStatus = this.queries.instancesByStatus;
  readonly totalContextUsage = this.queries.totalContextUsage;
  readonly costByProvider = this.queries.costByProvider;
  readonly rootInstances = this.queries.rootInstances;
  readonly selectedInstanceActivity = this.queries.selectedInstanceActivity;
  readonly instanceActivities = this.queries.instanceActivities;
  readonly liveActivities = this.activityDebouncer.activities;
  readonly fastUnavailableProviders = signal<ReadonlySet<string>>(new Set<string>());

  // ============================================
  // Constructor & Lifecycle
  // ============================================

  constructor() {
    this.setupIpcListeners();
    this.setupBatcher();
    this.listStore.loadInitialInstances();
  }

  ngOnDestroy(): void {
    for (const unsubscribe of this.unsubscribes) {
      unsubscribe();
    }
    this.batcher.destroy();
    this.outputStore.cleanupAll();
    this.transcriptResync.clear();
    this.pendingApprovals.clearAll();

    // Clean up respawn watchdog timers
    this.respawnWatchdog.clearAll();
  }

  // ============================================
  // Setup Methods
  // ============================================

  private setupIpcListeners(): void {
    this.addSubscription(
      this.eventBus.instanceCreated$.subscribe((data) => {
        this.listStore.addInstance(data);
        // Record session start for stats tracking
        const inst = data as { id?: string; sessionId?: string; agentId?: string; workingDirectory?: string };
        if (inst.sessionId && inst.id) {
          this.statsIpc.statsRecordSessionStart(
            inst.sessionId, inst.id, inst.agentId || 'build', inst.workingDirectory || ''
          ).catch(() => { /* stats recording is best-effort */ });
        }
      })
    );
    this.addSubscription(
      this.eventBus.instanceRemoved$.subscribe((instanceId) => {
        this.clearPendingApprovals(instanceId);
        this.transcriptResync.remove(instanceId);
        this.activityDebouncer.clearActivity(instanceId);
        this.outputStore.cleanupInstance(instanceId);
        this.listStore.removeInstance(instanceId);
      })
    );
    this.addSubscription(this.eventBus.inputContextDelivered$.subscribe((delivery) => {
      this.batcher.forceFlush();
      this.outputStore.acceptInputContextDelivery(delivery);
    }));
    this.addSubscription(this.eventBus.instanceTranscriptChunk$.subscribe((payload) => {
      this.batcher.forceFlush();
      const id = (payload as { instanceId?: unknown } | null)?.instanceId;
      if (typeof id === 'string' && !this.stateService.getInstance(id)) {
        this.transcriptResync.request(payload);
        return;
      }
      this.outputStore.acceptTranscriptChunk(payload);
    }));
    this.addSubscription(
      this.eventBus.instanceStateUpdate$.subscribe((update) => {
        if (update.status === 'error' || update.status === 'terminated') {
          // Drain earlier activity before the terminal clear so it cannot revive helpers later.
          this.batcher.forceFlush();
          this.applyUpdate(update);
        } else {
          this.batcher.queueUpdate(update);
        }
      })
    );
    this.addSubscription(
      this.eventBus.yoloToggled$.subscribe(({ instanceId, yoloMode, pendingYoloMode }) => {
        // Applied toggle → yoloMode flips, pendingYoloMode clears.
        // Queued/cancelled while busy → yoloMode unchanged, pendingYoloMode set/cleared.
        this.stateService.updateInstance(instanceId, { yoloMode, pendingYoloMode });
        if (yoloMode) this.clearPendingApprovals(instanceId);
      })
    );
    this.addSubscription(
      this.eventBus.fastToggled$.subscribe(({ instanceId, fastMode, reason }) => {
        this.stateService.updateInstance(instanceId, { fastMode });
        if (reason === 'unavailable') {
          this.toast.show('Fast mode unavailable for this provider — turned off.', 'error');
          // Stop new instances of this provider from re-trying fast mode (and
          // flickering the toggle) now that we know it isn't honored.
          const provider = this.stateService.getInstance(instanceId)?.provider;
          if (provider) {
            this.fastUnavailableProviders.update(values => new Set([...values, provider]));
            this.providerState.rememberFastModeForProvider(provider as ProviderType, false);
          }
        }
      })
    );
    this.addSubscription(
      this.eventBus.instanceOutput$.subscribe(({ instanceId, message }) => {

        // Surface model-change problems as toasts — these system messages are
        // easy to miss in the transcript, and a silently-degraded model is the
        // main reason a swap can look like it "didn't work". A closest-equivalent replacement stays a transcript note.
        const kind = message.type === 'system' ? message.metadata?.['kind'] : undefined;
        if ((kind === 'model-selection-degraded' && message.metadata?.['fallbackKind'] !== 'equivalent')
          || kind === 'pending-model-change-failed') {
          this.toast.show(message.content, 'error', { key: `model-change:${instanceId}`,
            action: { label: 'Show session', run: () => this.sessionNavigator.openSession(instanceId) } });
        }

        const activity = activityFromOutput(message); if (activity) this.activityDebouncer.setActivity(instanceId, activity.activity, activity.tool);
        // Count actual tool calls independently of thinking activity.
        if (message.type === 'tool_use' && message.metadata?.['name']) {
          const toolName = message.metadata['name'] as string;
          // Record tool usage for stats
          const inst = this.stateService.state().instances.get(instanceId);
          if (inst?.sessionId) {
            this.statsIpc.statsRecordToolUsage(inst.sessionId, toolName)
              .catch(() => { /* stats recording is best-effort */ });
          }
        }

        // A reply means the model has any condensed history it was sent.
        if (message.type === 'assistant' || message.type === 'tool_use') {
          const replying = this.stateService.getInstance(instanceId);
          if (replying) this.messagingStore.clearRecoveryMarkers(instanceId, replying);
        }

        // Queue output with throttling
        this.outputStore.queueOutput(instanceId, message);
      })
    );
    this.addSubscription(
      this.eventBus.batchUpdate$.subscribe((data) => {
        if (data.updates) {
          this.batcher.queueUpdates(data.updates);
        }
      })
    );
    this.addSubscription(
      this.eventBus.orchestrationActivity$.subscribe((data) => {
        if (data.instanceId && data.activity) {
          this.activityDebouncer.setActivity(
            data.instanceId,
            data.activity,
            `orch:${data.category}`
          );
        }
      })
    );
    this.addSubscription(
      this.eventBus.compactStatus$.subscribe((data) => {
        if (data.status === 'started') {
          this._compactingInstances.update(set => {
            if (set.has(data.instanceId)) return set; // already compacting — no-op
            const next = new Set(set);
            next.add(data.instanceId);
            return next;
          });
        } else {
          // completed or error
          this._compactingInstances.update(set => {
            if (!set.has(data.instanceId)) return set; // not compacting — no-op
            const next = new Set(set);
            next.delete(data.instanceId);
            return next;
          });
        }
      })
    );
    this.addSubscription(
      this.eventBus.inputRequired$.subscribe((payload) => {
        if (payload.instanceId) {
          const inst = this.stateService.getInstance(payload.instanceId);
          if (!inst) return;
          const count = this.pendingApprovals.add(inst, payload.requestId, payload.metadata?.['type']);
          if (count !== undefined) this.stateService.updateInstance(inst.id, { pendingApprovalCount: count });
        }
      })
    );
    // Settled without the user (timeout, auto-approve, cancel): no longer pending. A card the model
    // raised itself never counted as pending, so its closing takes nothing away.
    this.addSubscription(
      this.eventBus.inputRequiredResolved$.subscribe((payload) => {
        if (payload.kind !== 'user-action') this.decrementPendingApproval(payload.instanceId, payload.requestId);
      })
    );
  }

  private addSubscription(subscription: { unsubscribe(): void }): void {
    this.unsubscribes.push(() => subscription.unsubscribe());
  }

  private setupBatcher(): void {
    this.unsubscribes.push(
      this.batcher.onFlush((updates) => {
        this.applyBatchUpdates(updates);
      })
    );
  }

  // ============================================
  // State Update Methods
  // ============================================

  private applyUpdate(update: StateUpdate): void {
    const newStatus = update.status as InstanceStatus | undefined;

    // Read previous status BEFORE applying update
    const instance = this.stateService.getInstance(update.instanceId);
    const previousStatus = instance?.status;

    // Clear activity on idle/ready/terminated/hibernated
    if (newStatus === 'idle' || newStatus === 'ready' || newStatus === 'terminated' || newStatus === 'hibernated') {
      this.activityDebouncer.clearActivity(update.instanceId);
      this.outputStore.flushInstanceOutput(update.instanceId);
    }

    // Record session end for stats tracking on termination
    if (newStatus === 'terminated') {
      const inst = this.stateService.state().instances.get(update.instanceId);
      if (inst?.sessionId) {
        this.statsIpc.statsRecordSessionEnd(inst.sessionId)
          .catch(() => { /* stats recording is best-effort */ });
      }
    }

    // Track busy-since timestamps for elapsed time display
    if (newStatus) {
      this.updateBusySince(update.instanceId, newStatus);

      // Track respawn timeouts — force-terminate if stuck
      this.respawnWatchdog.update(update.instanceId, newStatus);
    }

    // Clear pending approval count when instance resumes work or is terminated
    if (newStatus === 'busy' || newStatus === 'terminated') {
      this.clearPendingApprovals(update.instanceId);
    }

    // Update state FIRST so processMessageQueue sees the new status
    this.stateService.state.update((current) => {
      const newMap = new Map(current.instances);
      const inst = newMap.get(update.instanceId);

      if (inst) {
        newMap.set(update.instanceId, {
            ...inst,
            status: newStatus || inst.status,
            activityState: update.activityState ?? inst.activityState,
            contextUsage: update.contextUsage || inst.contextUsage,
            lastActivity: Date.now(),
            metadata: withAutomationRevealed(
              newStatus
                ? withStatusTimeline(inst.metadata, newStatus, Date.now())
                : inst.metadata,
              update.automationRevealed,
            ),
          diffStats:
            update.diffStats !== undefined ? update.diffStats ?? undefined : inst.diffStats,
          // currentModel is populated by Phase 2 of createInstance (and any
          // later lifecycle hop that resolves the model). Falls back to the
          // existing value so status-only updates don't wipe it.
          currentModel: update.currentModel ?? inst.currentModel,
          runtimeSummary:
            update.runtimeSummary !== undefined ? (update.runtimeSummary ?? undefined) : inst.runtimeSummary,
          reasoningEffort:
            update.reasoningEffort === null
              ? undefined
              : update.reasoningEffort ?? inst.reasoningEffort,
          // LT-651: sibling of reasoningEffort's LT-602 fix above.
          contextEvidence: update.contextEvidence ?? inst.contextEvidence,
          providerSessionId: update.providerSessionId ?? inst.providerSessionId,
          restartEpoch: update.restartEpoch ?? inst.restartEpoch,
          adapterGeneration: update.adapterGeneration ?? inst.adapterGeneration,
          activeTurnId: projectActiveTurnId(inst, update),
          interruptRequestId: update.interruptRequestId ?? inst.interruptRequestId,
          interruptRequestedAt: update.interruptRequestedAt ?? inst.interruptRequestedAt,
          interruptPhase: update.interruptPhase ?? inst.interruptPhase,
          lastTurnOutcome: update.lastTurnOutcome ?? inst.lastTurnOutcome,
          supersededBy: update.supersededBy ?? inst.supersededBy,
          cancelledForEdit: update.cancelledForEdit ?? inst.cancelledForEdit,
          recoveryMethod: update.recoveryMethod ?? inst.recoveryMethod,
          archivedUpToMessageId:
            update.archivedUpToMessageId ?? inst.archivedUpToMessageId,
          historyThreadId: update.historyThreadId ?? inst.historyThreadId,
          // null clears waitReason; undefined preserves existing.
          waitReason: update.waitReason !== undefined ? (update.waitReason ?? undefined) : inst.waitReason,
          // null clears backgroundWork and wakeupDueAt; undefined preserves existing.
          backgroundWork: update.backgroundWork !== undefined ? (update.backgroundWork ?? undefined) : inst.backgroundWork,
          wakeupDueAt: update.wakeupDueAt !== undefined ? (update.wakeupDueAt ?? undefined) : inst.wakeupDueAt,
          nativeHelpers: update.nativeHelpers !== undefined ? (update.nativeHelpers ?? undefined) : inst.nativeHelpers,
          selfManagesAutoCompaction:
            update.selfManagesAutoCompaction ?? inst.selfManagesAutoCompaction,
          residentClaude: update.residentClaude ?? inst.residentClaude,
          // Provider changes after a cross-provider swap of an existing session.
          ...(update.provider ? { provider: update.provider as Instance['provider'] } : {}),
          // null clears a queued model change; undefined preserves existing.
          desiredRuntime:
            update.desiredRuntime !== undefined
              ? (update.desiredRuntime ?? undefined)
              : inst.desiredRuntime,
          computerUseMode:
            update.computerUseMode !== undefined
              ? (update.computerUseMode ?? undefined)
              : inst.computerUseMode,
          accountProfileId: update.accountProfileId ?? inst.accountProfileId,
          accountRoutingSource: update.accountRoutingSource ?? inst.accountRoutingSource,
          parentId: update.parentId !== undefined ? update.parentId : inst.parentId,
          ...(update.displayName ? { displayName: update.displayName } : {}),
          ...(update.executionLocation ? { executionLocation: update.executionLocation } : {}),
        });
      }

      return { ...current, instances: newMap };
    });

    // Set unread completion flag on active-turn→idle/ready/waiting_for_input/error.
    // Codex can pass through processing/thinking_deeply before settling.
    if (isActiveTurnStatus(previousStatus) && (isReadyForInputStatus(newStatus) || newStatus === 'error')) {
      if (this.queries.selectedInstanceId() !== update.instanceId) {
        this.stateService.updateInstance(update.instanceId, { hasUnreadCompletion: true });
      }
    }

    // Process queued messages AFTER state is updated
    if (newStatus === 'busy' && update.queuedInputReadyId) {
      void this.messagingStore.processReadyHandoff(update.instanceId, update.queuedInputReadyId, update.adapterGeneration);
    }
    if (isReadyForInputStatus(newStatus)) {
      this.messagingStore.processMessageQueue(update.instanceId);
    }

    // Clear stuck queued messages when instance enters a terminal/fatal state
    if (isTerminalStatus(newStatus)) {
      this.messagingStore.clearQueueWithNotification(update.instanceId);
    }
  }

  private applyBatchUpdates(updates: StateUpdate[]): void {
    // Capture previous statuses BEFORE applying updates
    const previousStatuses = new Map<string, InstanceStatus | undefined>();
    for (const update of updates) {
      const inst = this.stateService.getInstance(update.instanceId);
      previousStatuses.set(update.instanceId, inst?.status);
    }

    // Handle activity clearing, approval clearing, and busy-since tracking
    for (const update of updates) {
      const newStatus = update.status as InstanceStatus | undefined;
      if (newStatus === 'idle' || newStatus === 'ready' || newStatus === 'terminated' || newStatus === 'hibernated') {
        this.activityDebouncer.clearActivity(update.instanceId);
        this.outputStore.flushInstanceOutput(update.instanceId);
      }
      // Clear pending approval count when instance resumes work or is terminated
      if (newStatus === 'busy' || newStatus === 'terminated') {
        this.clearPendingApprovals(update.instanceId);
      }
      if (newStatus) {
        this.updateBusySince(update.instanceId, newStatus);
        this.respawnWatchdog.update(update.instanceId, newStatus);
      }
    }

    // Update state FIRST so processMessageQueue sees the new statuses
    this.stateService.state.update((current) => {
      const newMap = new Map(current.instances);

      for (const update of updates) {
        const instance = newMap.get(update.instanceId);
        if (instance) {
          const timestamp = Date.now();
          const status = (update.status as InstanceStatus | undefined) || instance.status;
          newMap.set(update.instanceId, {
            ...instance,
            status,
            activityState: update.activityState ?? instance.activityState,
            contextUsage: update.contextUsage || instance.contextUsage,
            lastActivity: timestamp,
            metadata: withAutomationRevealed(
              update.status
                ? withStatusTimeline(instance.metadata, status, timestamp)
                : instance.metadata,
              update.automationRevealed,
            ),
            diffStats:
              update.diffStats !== undefined ? update.diffStats ?? undefined : instance.diffStats,
            // Same Phase 2 propagation rationale as in applyUpdate above.
            currentModel: update.currentModel ?? instance.currentModel,
            runtimeSummary:
              update.runtimeSummary !== undefined ? (update.runtimeSummary ?? undefined) : instance.runtimeSummary,
            reasoningEffort:
              update.reasoningEffort === null
                ? undefined
                : update.reasoningEffort ?? instance.reasoningEffort,
            // LT-651 — see applyUpdate's identical handling above.
            contextEvidence: update.contextEvidence ?? instance.contextEvidence,
            providerSessionId: update.providerSessionId ?? instance.providerSessionId,
            restartEpoch: update.restartEpoch ?? instance.restartEpoch,
            adapterGeneration: update.adapterGeneration ?? instance.adapterGeneration,
            activeTurnId: projectActiveTurnId(instance, update),
            interruptRequestId: update.interruptRequestId ?? instance.interruptRequestId,
            interruptRequestedAt: update.interruptRequestedAt ?? instance.interruptRequestedAt,
            interruptPhase: update.interruptPhase ?? instance.interruptPhase,
            lastTurnOutcome: update.lastTurnOutcome ?? instance.lastTurnOutcome,
            supersededBy: update.supersededBy ?? instance.supersededBy,
            cancelledForEdit: update.cancelledForEdit ?? instance.cancelledForEdit,
            recoveryMethod: update.recoveryMethod ?? instance.recoveryMethod,
            archivedUpToMessageId:
              update.archivedUpToMessageId ?? instance.archivedUpToMessageId,
            historyThreadId: update.historyThreadId ?? instance.historyThreadId,
            // null clears waitReason; undefined preserves existing.
            waitReason: update.waitReason !== undefined ? (update.waitReason ?? undefined) : instance.waitReason,
            // null clears backgroundWork and wakeupDueAt; undefined preserves existing.
            backgroundWork: update.backgroundWork !== undefined ? (update.backgroundWork ?? undefined) : instance.backgroundWork,
            wakeupDueAt: update.wakeupDueAt !== undefined ? (update.wakeupDueAt ?? undefined) : instance.wakeupDueAt,
            nativeHelpers: update.nativeHelpers !== undefined ? (update.nativeHelpers ?? undefined) : instance.nativeHelpers,
            selfManagesAutoCompaction:
              update.selfManagesAutoCompaction ?? instance.selfManagesAutoCompaction,
            residentClaude: update.residentClaude ?? instance.residentClaude,
            // Provider changes after a cross-provider swap of an existing session.
            ...(update.provider ? { provider: update.provider as Instance['provider'] } : {}),
            // null clears a queued model change; undefined preserves existing.
            desiredRuntime:
              update.desiredRuntime !== undefined
                ? (update.desiredRuntime ?? undefined)
                : instance.desiredRuntime,
            computerUseMode:
              update.computerUseMode !== undefined
                ? (update.computerUseMode ?? undefined)
                : instance.computerUseMode,
            accountProfileId: update.accountProfileId ?? instance.accountProfileId,
            accountRoutingSource: update.accountRoutingSource ?? instance.accountRoutingSource,
            parentId: update.parentId !== undefined ? update.parentId : instance.parentId,
            ...(update.displayName ? { displayName: update.displayName } : {}),
            ...(update.executionLocation ? { executionLocation: update.executionLocation } : {}),
          });
        }
      }

      return { ...current, instances: newMap };
    });

    // Set unread completion flags and process message queues
    const selectedId = this.queries.selectedInstanceId();
    for (const update of updates) {
      const newStatus = update.status as InstanceStatus;
      const prevStatus = previousStatuses.get(update.instanceId);

      // Set unread flag on active-turn→completion transitions.
      if (isActiveTurnStatus(prevStatus) && (isReadyForInputStatus(newStatus) || newStatus === 'error')) {
        if (selectedId !== update.instanceId) {
          this.stateService.updateInstance(update.instanceId, { hasUnreadCompletion: true });
        }
      }

      // Process queued messages
      if (newStatus === 'busy' && update.queuedInputReadyId) {
        void this.messagingStore.processReadyHandoff(update.instanceId, update.queuedInputReadyId, update.adapterGeneration);
      }
      if (isReadyForInputStatus(newStatus)) {
        this.messagingStore.processMessageQueue(update.instanceId);
      }

      // Clear stuck queued messages when instance enters a terminal/fatal state
      if (isTerminalStatus(newStatus)) {
        this.messagingStore.clearQueueWithNotification(update.instanceId);
      }
    }
  }

  // ============================================
  // Busy-Since Tracking
  // ============================================

  private updateBusySince(instanceId: string, newStatus: InstanceStatus): void {
    this._busySince.update(map => {
      if (newStatus === 'busy') {
        // Only set if not already tracking (so we record the initial transition).
        // Instances stay 'busy' across many streaming updates, so short-circuit
        // when already tracked: returning the same Map reference skips waking
        // every _busySince subscriber on a no-op.
        if (map.has(instanceId)) {
          return map;
        }
        const next = new Map(map);
        next.set(instanceId, Date.now());
        return next;
      }

      // Non-busy: remove if present; otherwise it's a no-op, keep the reference.
      if (!map.has(instanceId)) {
        return map;
      }
      const next = new Map(map);
      next.delete(instanceId);
      return next;
    });
  }

  /** Get the timestamp when the selected instance became busy (for elapsed time) */
  getSelectedInstanceBusySince(): number | undefined {
    const id = this.queries.selectedInstanceId();
    if (!id) return undefined;
    return this._busySince().get(id);
  }

  // ============================================
  // Public Actions - Delegation to Sub-stores
  // ============================================

  /** Get instance by ID */
  getInstance(id: string) {
    return this.stateService.getInstance(id);
  }

  /** Set selected instance */
  setSelectedInstance(id: string | null): void {
    this.selectionStore.setSelectedInstance(id);
    if (id) {
      const instance = this.stateService.getInstance(id);
      if (instance?.hasUnreadCompletion) {
        this.stateService.updateInstance(id, { hasUnreadCompletion: false });
      }
      // Viewing an automation-born session counts as viewing that run, so the
      // sidebar automations badge reduces (and disappears once all are seen).
      const automationId = instance?.metadata?.['automationId'];
      const automationRunId = instance?.metadata?.['automationRunId'];
      if (typeof automationId === 'string' && typeof automationRunId === 'string') {
        void this.automationStore.markRunSeen(automationRunId, automationId);
      }
    }
  }

  /** Refresh the live instance list from main-process state. */
  async refreshInstances(): Promise<void> {
    return this.listStore.loadInitialInstances();
  }

  /** Create a new instance */
  async createInstance(config: CreateInstanceConfig): Promise<void> {
    return this.listStore.createInstance(config);
  }

  /** Create a new instance, returning the new instance ID. */
  async createInstanceAndReturnId(config: CreateInstanceConfig): Promise<string | null> {
    return this.listStore.createInstanceAndReturnId(config);
  }

  /** Create instance and immediately send a message, returning the new instance ID. */
  async createInstanceWithMessageAndReturnId(
    options: CreateInstanceWithMessageOptions,
  ): Promise<string | null> {
    return this.listStore.createInstanceWithMessageAndReturnId(options);
  }

  /** Create instance and immediately send a message, reporting the failure reason. */
  async createInstanceWithMessageResult(
    options: CreateInstanceWithMessageOptions,
  ): Promise<CreateInstanceWithMessageResult> {
    return this.listStore.createInstanceWithMessageResult(options);
  }

  /** Set an error message */
  setError(error: string | null): void {
    this.stateService.setError(error);
  }

  /** Create a child instance */
  async createChildInstance(parentId: string): Promise<void> {
    return this.listStore.createChildInstance(parentId);
  }

  /**
   * Synchronously add an instance to renderer state from an IPC response payload.
   * Use when an IPC handler (e.g., forkSession) returns a new instance and callers
   * need it present in state before the async 'instance:created' event arrives.
   * Idempotent — the 'instance:created' listener will safely overwrite with the
   * same data when it eventually fires.
   */
  addInstanceFromData(data: unknown): void {
    this.listStore.addInstance(data);
  }

  /** Send input to an instance (queues if busy). `typedByPerson` is only for words James typed or spoke himself. */
  async sendInput(instanceId: string, message: string, files?: File[], options?: { typedByPerson?: boolean }): Promise<void> {
    return this.messagingStore.sendInput(instanceId, message, files, options);
  }

  /** Steer the active turn, interrupting once if the provider needs a prompt first. */
  async steerInput(instanceId: string, message: string, files?: File[]): Promise<void> {
    return this.messagingStore.steerInput(instanceId, message, files);
  }

  /** Promote an existing queued message into a steer request. */
  async steerQueuedMessage(instanceId: string, index: number): Promise<void> {
    return this.messagingStore.steerQueuedMessage(instanceId, index);
  }

  /** Terminate an instance */
  async terminateInstance(instanceId: string, graceful = true, childPolicy?: TerminationPolicy): Promise<void> {
    return childPolicy ? this.listStore.terminateInstance(instanceId, graceful, childPolicy) : this.listStore.terminateInstance(instanceId, graceful);
  }

  /** Interrupt an instance (Ctrl+C equivalent) */
  async interruptInstance(instanceId: string): Promise<boolean> {
    this.messagingStore.noteInterruptRequested(instanceId);
    return this.listStore.interruptInstance(instanceId);
  }

  /** Restart an instance */
  async restartInstance(instanceId: string): Promise<void> {
    await this.listStore.restartInstance(instanceId);
  }

  /** Restart an instance with fresh context */
  async restartFreshInstance(instanceId: string): Promise<void> {
    await this.listStore.restartFreshInstance(instanceId);
  }

  /** Rename an instance */
  async renameInstance(instanceId: string, displayName: string): Promise<void> {
    return this.listStore.renameInstance(instanceId, displayName);
  }

  /** Terminate all instances */
  async terminateAllInstances(): Promise<void> {
    return this.listStore.terminateAllInstances();
  }

  /** Open folder picker and change working directory for an instance */
  async selectWorkingDirectory(instanceId: string): Promise<void> {
    return this.listStore.selectWorkingDirectory(instanceId);
  }

  /** Set working directory for an instance */
  async setWorkingDirectory(instanceId: string, folder: string): Promise<void> {
    return this.listStore.setWorkingDirectory(instanceId, folder);
  }

  /** Toggle YOLO mode for an instance */
  async toggleYoloMode(instanceId: string): Promise<void> {
    return this.listStore.toggleYoloMode(instanceId);
  }

  /** Toggle or set fast mode for an instance (omit value to flip) */
  async toggleFastMode(instanceId: string, fastMode?: boolean): Promise<void> {
    return this.listStore.toggleFastMode(instanceId, fastMode);
  }

  /** Change agent mode for an instance */
  async changeAgentMode(instanceId: string, newAgentId: string): Promise<void> {
    return this.listStore.changeAgentMode(instanceId, newAgentId);
  }

  /** Change model — and optionally provider — for an instance (queue-aware). */
  async changeModel(
    instanceId: string,
    newModel: string | undefined,
    reasoningEffort?: ReasoningEffort | null,
    modelRuntimeTarget?: ModelRuntimeTarget,
    provider?: Exclude<Instance['provider'], 'ollama'>,
  ): Promise<void> {
    return this.listStore.changeModel(instanceId, newModel, reasoningEffort, modelRuntimeTarget, provider);
  }

  /** Clear error state */
  clearError(): void {
    this.stateService.setError(null);
  }

  /** Set output messages for an instance (used for restoring history) */
  setInstanceMessages(instanceId: string, messages: OutputMessage[]): void {
    this.listStore.setInstanceMessages(instanceId, messages);
  }

  /** Set the restore mode for an instance (called after history restore) */
  setInstanceRestoreMode(instanceId: string, restoreMode: HistoryRestoreMode): void {
    this.listStore.setInstanceRestoreMode(instanceId, restoreMode);
  }

  /** Clear the restore mode for an instance */
  clearInstanceRestoreMode(instanceId: string): void {
    this.listStore.clearInstanceRestoreMode(instanceId);
  }

  /** Force flush output for an instance (call on completion) */
  flushInstanceOutput(instanceId: string): void {
    this.outputStore.flushInstanceOutput(instanceId);
  }

  /** B7 — Stop parks the queue; these expose it to the composer. */
  parkQueueAfterInterrupt(instanceId: string): void {
    this.messagingStore.parkQueueAfterInterrupt(instanceId);
  }

  resumeParkedQueue(instanceId: string): void {
    this.messagingStore.resumeParkedQueue(instanceId);
  }

  isQueueParked(instanceId: string): boolean {
    return this.messagingStore.isQueueParked(instanceId);
  }

  readonly queueRestartHold = this.messagingStore.restartHold;

  /** Get queued message count for an instance (reactive) */
  getQueuedMessageCount(instanceId: string): number {
    return this.messagingStore.getQueuedMessageCount(instanceId);
  }

  /** Get the message queue for an instance (reactive) */
  getMessageQueue(instanceId: string): { message: string; files?: File[]; kind?: 'queue' | 'steer' }[] {
    return this.messagingStore.getMessageQueue(instanceId);
  }

  /** Clear the message queue for an instance */
  clearMessageQueue(instanceId: string): void {
    this.messagingStore.clearMessageQueue(instanceId);
  }

  /** Remove a specific message from the queue and return it */
  removeFromQueue(instanceId: string, index: number): { message: string; files?: File[]; kind?: 'queue' | 'steer' } | null {
    return this.messagingStore.removeFromQueue(instanceId, index);
  }

  /** Remove a queued message AND cancel its durable row — use for cancel/edit-to-composer flows. */
  cancelQueuedMessage(instanceId: string, index: number): { message: string; files?: File[]; kind?: 'queue' | 'steer' } | null {
    return this.messagingStore.cancelQueuedMessage(instanceId, index);
  }

  /** Validate files before sending - returns array of error messages */
  validateFiles(files: File[]): string[] {
    return this.listStore.validateFiles(files);
  }

  /** Check if an instance is currently compacting */
  isInstanceCompacting(instanceId: string): boolean {
    return this._compactingInstances().has(instanceId);
  }

  /** Compact context for an instance */
  async compactInstance(instanceId: string): Promise<boolean> {
    const response = await this.instanceIpc.compactInstance(instanceId);
    const completed = response.success && (response.data as { success?: boolean } | undefined)?.success === true;
    if (!completed) {
      console.error('Compaction failed:', response.error?.message);
    }
    return completed;
  }

  /** Settle one permission; duplicate or late replies cannot consume another request. */
  decrementPendingApproval(instanceId: string, requestId: string): void {
    const count = this.pendingApprovals.settle(instanceId, this.stateService.getInstance(instanceId), requestId);
    if (count !== undefined) this.stateService.updateInstance(instanceId, { pendingApprovalCount: count });
  }

  /** Clear all pending approvals for an instance (e.g., when YOLO mode is toggled on) */
  clearPendingApprovals(instanceId: string): void {
    this.pendingApprovals.clear(instanceId);
    const inst = this.stateService.getInstance(instanceId);
    if (inst && (inst.pendingApprovalCount ?? 0) > 0) {
      this.stateService.updateInstance(instanceId, {
        pendingApprovalCount: 0,
      });
    }
  }

  setLocalYoloMode(instanceId: string, yoloMode: boolean): void {
    const inst = this.stateService.getInstance(instanceId);
    if (inst && inst.yoloMode !== yoloMode) {
      this.stateService.updateInstance(instanceId, { yoloMode });
    }
  }
}
