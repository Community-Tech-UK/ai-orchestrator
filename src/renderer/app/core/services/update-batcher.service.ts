/**
 * Update Batcher Service - Batches high-frequency updates to prevent UI thrashing
 */

import { Injectable } from '@angular/core';
import type { ExecutionLocation } from '../../../../shared/types/worker-node.types';
import type { ActivityState } from '../../../../shared/types/activity.types';
import type { ReasoningEffort } from '../../../../shared/types/provider.types';
import type { InstanceWaitReason, InstanceBackgroundWork, DesiredRuntime, ContextUsage, InstanceContextEvidenceState } from '../../../../shared/types/instance.types';
import type { InstanceRuntimeSummary } from '../../../../shared/types/local-model-runtime.types';
import type { ComputerUseAutonomyLevel } from '../../../../shared/types/desktop-gateway-settings.types';
import type { AccountRouteSource } from '../../../../shared/types/provider-account.types';
import { projectActiveTurnId } from '../state/instance/turn-settlement';

export interface StateUpdate {
  instanceId: string;
  queuedInputReadyId?: string;
  /** Transient catalog invalidation; consumed by CommandStore, never persisted. */
  commandsChanged?: true;
  status?: string;
  activityState?: ActivityState;
  // LT-018: the full ContextUsage, not a hand-rolled subset. A narrowed local
  // shape here would let a future field-by-field rebuild silently drop
  // `occupancyReported` with no compiler error, blanking the context ring.
  contextUsage?: ContextUsage;
  diffStats?: {
    totalAdded: number;
    totalDeleted: number;
    files: Record<string, { path: string; status: 'added' | 'modified' | 'deleted'; added: number; deleted: number }>;
  } | null;
  displayName?: string;
  /**
   * Resolved model identifier emitted from the main process after the
   * lifecycle's Phase 2 model resolution completes. The IPC response from
   * `INSTANCE_CREATE` returns at Phase 1 with `currentModel: undefined`,
   * so the renderer relies on this field to learn the resolved model
   * without polling. Optional because most state updates don't change it.
   */
  currentModel?: string;
  runtimeSummary?: InstanceRuntimeSummary | null;
  reasoningEffort?: ReasoningEffort | null;
  /**
   * Resolved after `initializeInstanceEvidenceOwnership` completes in the
   * same background-init continuation that resolves `reasoningEffort` — see
   * the follow-up `state-update` emit in `instance-lifecycle.ts` (LT-651,
   * sibling to LT-602's `reasoningEffort` fix). Undefined preserves existing.
   */
  contextEvidence?: InstanceContextEvidenceState;
  executionLocation?: ExecutionLocation;
  providerSessionId?: string;
  restartEpoch?: number;
  adapterGeneration?: number;
  activeTurnId?: string;
  interruptRequestId?: string;
  interruptRequestedAt?: number;
  interruptPhase?: 'requested' | 'accepted' | 'completed' | 'timed-out' | 'escalated';
  lastTurnOutcome?: 'completed' | 'interrupted' | 'cancelled' | 'failed';
  supersededBy?: string;
  cancelledForEdit?: boolean;
  recoveryMethod?: 'native' | 'replay' | 'fresh' | 'failed';
  archivedUpToMessageId?: string;
  historyThreadId?: string;
  /**
   * Machine-readable wait reason (Phase 6 / §G). null means "clear"; undefined
   * means "preserve existing value" — same semantics as optional fields above.
   */
  waitReason?: InstanceWaitReason | null;
  /** Live provider-owned background work. null means "clear"; undefined preserves. */
  backgroundWork?: InstanceBackgroundWork | null;
  /** When Claude's own pending wake-up is due. null means "clear"; undefined preserves. */
  wakeupDueAt?: number | null;
  nativeHelpers?: import('../../../../shared/types/instance.types').NativeHelperSummary | null;
  /**
   * True when the instance's adapter self-manages context auto-compaction
   * (Claude CLI always; Codex in app-server mode). Suppresses the orchestrator's
   * context-warning banner since AIO does not auto-compact these instances.
   */
  selfManagesAutoCompaction?: boolean;
  /**
   * Resident Claude process, so a model/effort change is applied in place.
   * Resolved after the created event, so it arrives on later updates.
   * undefined preserves existing.
   */
  residentClaude?: boolean;
  /** Provider after a cross-provider swap; undefined preserves existing. */
  provider?: string;
  /**
   * Model/provider change queued while busy. null means "clear"; undefined
   * means "preserve existing value" — same semantics as waitReason above.
   */
  desiredRuntime?: DesiredRuntime | null;
  /** null clears the live-session override; undefined preserves it. */
  computerUseMode?: ComputerUseAutonomyLevel | null;
  /** Claude/Codex account-pool profile and how it was chosen; undefined preserves. */
  accountProfileId?: string;
  accountRoutingSource?: AccountRouteSource;
  automationHidden?: boolean;
  /** Sticky: keep this hidden automation's session in the rail. undefined preserves. */
  automationRevealed?: boolean;
  /** Live parent link; set when a parentless session is adopted. undefined preserves. */
  parentId?: string | null;
}

type FlushCallback = (updates: StateUpdate[]) => void;

@Injectable({ providedIn: 'root' })
export class UpdateBatcherService {
  private queue = new Map<string, StateUpdate>();
  private flushCallbacks: FlushCallback[] = [];
  private flushInterval: ReturnType<typeof setInterval> | null = null;
  private readonly BATCH_INTERVAL = 50; // 50ms batching window

  constructor() {
    this.startBatching();
  }

  /**
   * Queue a single update
   */
  queueUpdate(update: StateUpdate): void {
    // Later updates for same instance override earlier ones
    const existing = this.queue.get(update.instanceId);
    this.queue.set(update.instanceId, {
      ...existing,
      ...update,
      queuedInputReadyId: update.queuedInputReadyId ?? existing?.queuedInputReadyId,
      activeTurnId: projectActiveTurnId(existing ?? {}, update),
      // Preserve diffStats only when the new update doesn't carry them at all.
      diffStats: update.diffStats !== undefined ? update.diffStats : existing?.diffStats,
      // Preserve displayName if the new update doesn't carry it
      displayName: update.displayName ?? existing?.displayName,
      // Preserve executionLocation if the new update doesn't carry it
      executionLocation: update.executionLocation ?? existing?.executionLocation,
      activityState: update.activityState ?? existing?.activityState,
      // Preserve currentModel if the new update doesn't carry it. Phase 2 of
      // createInstance emits a single update with this field; intervening
      // status-only updates must not wipe it out.
      currentModel: update.currentModel ?? existing?.currentModel,
      runtimeSummary: update.runtimeSummary !== undefined
        ? update.runtimeSummary
        : existing?.runtimeSummary,
      reasoningEffort: update.reasoningEffort !== undefined
        ? update.reasoningEffort
        : existing?.reasoningEffort,
      contextEvidence: update.contextEvidence !== undefined
        ? update.contextEvidence
        : existing?.contextEvidence,
      providerSessionId: update.providerSessionId ?? existing?.providerSessionId,
      restartEpoch: update.restartEpoch ?? existing?.restartEpoch,
      recoveryMethod: update.recoveryMethod ?? existing?.recoveryMethod,
      archivedUpToMessageId:
        update.archivedUpToMessageId ?? existing?.archivedUpToMessageId,
      historyThreadId: update.historyThreadId ?? existing?.historyThreadId,
      // null clears waitReason; undefined preserves existing.
      waitReason: update.waitReason !== undefined ? update.waitReason : existing?.waitReason,
      // Status-only IPC packets carry undefined; retain the last runtime update.
      provider: update.provider ?? existing?.provider,
      desiredRuntime: update.desiredRuntime !== undefined
        ? update.desiredRuntime
        : existing?.desiredRuntime,
      backgroundWork: update.backgroundWork !== undefined ? update.backgroundWork : existing?.backgroundWork,
      wakeupDueAt: update.wakeupDueAt !== undefined ? update.wakeupDueAt : existing?.wakeupDueAt,
      nativeHelpers: update.nativeHelpers !== undefined ? update.nativeHelpers : existing?.nativeHelpers,
      computerUseMode: update.computerUseMode !== undefined
        ? update.computerUseMode
        : existing?.computerUseMode,
      automationHidden: update.automationHidden ?? existing?.automationHidden,
      automationRevealed: update.automationRevealed ?? existing?.automationRevealed,
      residentClaude: update.residentClaude ?? existing?.residentClaude,
      parentId: update.parentId !== undefined ? update.parentId : existing?.parentId,
    });
  }

  /**
   * Queue multiple updates
   */
  queueUpdates(updates: StateUpdate[]): void {
    for (const update of updates) {
      this.queueUpdate(update);
    }
  }

  /**
   * Register a callback for when updates are flushed
   */
  onFlush(callback: FlushCallback): () => void {
    this.flushCallbacks.push(callback);
    return () => {
      const index = this.flushCallbacks.indexOf(callback);
      if (index > -1) {
        this.flushCallbacks.splice(index, 1);
      }
    };
  }

  /**
   * Start the batching interval
   */
  private startBatching(): void {
    this.flushInterval = setInterval(() => {
      this.flush();
    }, this.BATCH_INTERVAL);
  }

  /**
   * Flush all queued updates
   */
  private flush(): void {
    if (this.queue.size === 0) return;

    const updates = Array.from(this.queue.values());
    this.queue.clear();

    for (const callback of this.flushCallbacks) {
      try {
        callback(updates);
      } catch (error) {
        console.error('Error in flush callback:', error);
      }
    }
  }

  /**
   * Force flush immediately
   */
  forceFlush(): void {
    this.flush();
  }

  /**
   * Get pending update count
   */
  get pendingCount(): number {
    return this.queue.size;
  }

  /**
   * Cleanup
   */
  destroy(): void {
    if (this.flushInterval !== null) {
      clearInterval(this.flushInterval);
    }
    this.queue.clear();
    this.flushCallbacks = [];
  }
}
