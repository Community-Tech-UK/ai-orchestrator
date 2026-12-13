/**
 * Interrupt / Respawn Handler
 *
 * Owns the three-stage interrupt flow that used to live on
 * InstanceLifecycleManager:
 *   - `interrupt()`               — user-initiated ESC: interrupts the CLI
 *                                    and flips the instance into
 *                                    `interrupting`. Providers with explicit
 *                                    turn-completion proof can settle back to
 *                                    idle without respawn; process CLIs still
 *                                    recover through `respawning` after exit.
 *                                    A second interrupt escalates cancellation.
 *   - `respawnAfterInterrupt()`   — follow-up to an interrupt: spawns a new
 *                                    adapter, attempts native --resume, and
 *                                    falls back to a fresh session + replay
 *                                    continuity message if resume fails.
 *   - `respawnAfterUnexpectedExit()` — auto-respawn flow invoked by the
 *                                    exit handler when a CLI process dies
 *                                    unexpectedly. Same resume/fallback logic.
 *
 * The pending-respawn promise that `sendInput()` waits on is tracked in a
 * module-scoped WeakMap keyed on the Instance, so messages queued during
 * respawn aren't rejected.
 *
 * Behaviour here is intentionally identical to the previous private methods
 * on `InstanceLifecycleManager` — this is extraction without logic change.
 */
import {
  type CliAdapter,
  type UnifiedSpawnOptions,
} from '../../cli/adapters/adapter-factory';
import type { CliType } from '../../cli/cli-detection';
import type {
  AdapterRuntimeCapabilities,
  InterruptResult,
  TurnInterruptCompletion,
} from '../../cli/adapters/base-cli-adapter';
import { getSessionMutex, type SessionLockOwnerMetadata } from '../../session/session-mutex';
import { planSessionRecovery, computeResumeConfigFingerprint } from './session-recovery';
import { generateId } from '../../../shared/utils/id-generator';
import { ROUTINE_AUDIENCE_METADATA } from '../../../shared/utils/system-message-audience';
import { getLogger } from '../../logging/logger';
import {
  emitInterruptBoundaryDisplayMarker,
  type InterruptBoundaryMarker,
} from '../../display-items/interrupt-boundary-renderer';
import { INTERRUPT_SETTLED_NOTICE, INTERRUPT_RESTARTED_NOTICE } from '../../../shared/copy/interrupt-copy';
import type {
  Instance,
  InstanceStatus,
  InterruptOrigin,
  OutputMessage,
} from '../../../shared/types/instance.types';
import type { ExecutionLocation } from '../../../shared/types/worker-node.types';
import type { BrowserGatewayMcpConfigOptions } from '../../browser-gateway/browser-mcp-config';
import type {
  RecoveryRespawnHooks,
  RecoveryRespawnOutcome,
  RecoveryRespawnRequest,
} from './runtime-reconciler.types';
import type { ChromeDevtoolsMcpConfigOptions } from '../../browser-gateway/chrome-devtools-mcp-config';
import { stampRtkArm, type RtkSpawnConfig } from '../../cli/rtk/rtk-rollout';
import { withOperationDeadline, isDeadlineExceeded } from '../../runtime/operation-deadline';
import { getOrCreateTurnSupervisor } from '../../session/session-turn-supervisor';
import { getOrCreateCircuitBreaker } from './respawn-circuit-breaker';
import { getSessionContinuityManagerIfInitialized } from '../../session/session-continuity';
import { getLastStopSnapshotIfInitialized } from '../../session/last-stop-snapshot';
import { globalPauseHoldsAutomaticInput } from '../../global-pause/global-pause-service';
import { removeTurnStart } from '../turn-start-registry';
import { appendLostSelfWakeupNotice } from '../self-wakeup-tracker';
import {
  type QueueUpdate,
  INTERRUPT_FORCE_ABORT_MS,
  INTERRUPT_COMPLETION_DEADLINE_MS,
  residentClaudeForSpawn,
} from './interrupt-utils';
import {
  isCrashRecoveryInstance,
  recoverySessionDiagnostic,
  redactRecoveryError,
  redactRecoveryOutputMessage,
  redactRecoveryText,
} from '../instance-recovery-redaction';

const logger = getLogger('InterruptRespawn');

/**
 * Stash for respawn-promise resolvers. Keyed on Instance so the pending
 * respawn can be resolved (or discarded) without mutating the Instance type.
 * Module-scoped — the handler is the only writer/reader.
 */
const respawnResolvers = new WeakMap<Instance, () => void>();

/**
 * Force-abort net: timers that unconditionally terminate + settle the
 * respawnPromise if the graceful interrupt path does not complete in time.
 * Armed on every accepted interrupt; cancelled by resolveRespawnPromise().
 */
const forceAbortTimers = new WeakMap<Instance, ReturnType<typeof setTimeout>>();

export interface InterruptRespawnDeps {
  // readers
  getInstance: (id: string) => Instance | undefined;
  getAdapter: (id: string) => CliAdapter | undefined;

  // writers
  setAdapter: (id: string, adapter: CliAdapter) => void;
  deleteAdapter: (id: string) => void;
  queueUpdate: QueueUpdate;
  markInterrupted: (id: string) => void;
  clearInterrupted: (id: string) => void;
  addToOutputBuffer: (instance: Instance, message: OutputMessage) => void;
  setupAdapterEvents: (id: string, adapter: CliAdapter) => void;

  // lifecycle helpers (private on the lifecycle manager)
  transitionState: (instance: Instance, newState: InstanceStatus) => void;
  getAdapterRuntimeCapabilities: (adapter?: CliAdapter) => AdapterRuntimeCapabilities;
  resolveCliTypeForInstance: (instance: Instance) => Promise<CliType>;
  getMcpConfig: (
    location?: ExecutionLocation,
    instanceId?: string,
    provider?: CliType,
  ) => string[];
  getHarnessCliEnv?: (
    location?: ExecutionLocation,
    instanceId?: string,
    baseEnv?: Record<string, string>,
  ) => Record<string, string> | undefined;
  getBrowserGatewayMcpOptions?: (
    location?: ExecutionLocation,
    instanceId?: string,
    provider?: CliType,
  ) => BrowserGatewayMcpConfigOptions | null;
  getChromeDevtoolsMcpOptions?: (
    location: ExecutionLocation | undefined,
    instanceId: string | undefined,
  ) => ChromeDevtoolsMcpConfigOptions | null;
  getPermissionHookPath: (yoloMode: boolean) => string | undefined;
  /**
   * RTK spawn config for this session key (18b item 4), the same resolver the
   * lifecycle spawn sites use. A recovery respawn must pass it or an on-arm
   * auto-approve session loses its rewrite-only hook.
   */
  getRtkSpawnConfig: (key?: string) => RtkSpawnConfig | undefined;
  waitForResumeHealth: (instanceId: string, timeoutMs?: number) => Promise<boolean>;
  waitForAdapterWritable: (instanceId: string, timeoutMs: number) => Promise<boolean>;
  buildReplayContinuityMessage: (instance: Instance, reason: string) => string;
  buildFallbackHistory: (instance: Instance, reason: string) => Promise<string>;
  queueContinuityPreamble?: (instanceId: string, preamble: string) => void;

  /**
   * Spec item 2: the RuntimeReconciler's recovery-respawn spawn core
   * (spawn → resume-health → fresh-fallback → identity persist → continuity).
   * The handler stays the recovery orchestrator (breaker, lock, abort
   * decisions, interrupt phases); called under the handler-held session lock.
   */
  applyRecoveryRespawn: (
    instanceId: string,
    request: RecoveryRespawnRequest,
    hooks: RecoveryRespawnHooks,
  ) => Promise<RecoveryRespawnOutcome>;

  /** Forward an 'output' event onto the lifecycle EventEmitter. */
  emitOutput: (instanceId: string, message: OutputMessage) => void;

  /**
   * Idle the stuck-process watchdog when an interrupt settles in place.
   * Instance status going idle is not enough — the detector tracks a separate
   * generating/tool_executing clock and will otherwise false-alarm over the
   * silence that follows Stop.
   */
  onToolStateChange?: (instanceId: string, state: 'generating' | 'tool_executing' | 'idle') => void;

  /** Optional marker bridge for transcript-visible recovery boundaries. */
  emitDisplayMarker?: (instance: Instance, message: OutputMessage) => void;

  /**
   * WS7 Phase B (optional, fail-soft): invoked when the recovery ladder has
   * fully exhausted and the instance is about to become a dead corpse in
   * `error` state. Wired to the regular-session provider-failover orchestrator;
   * when it swaps the session to a fallback provider the instance recovers
   * instead of staying errored. Best-effort — a throw here never affects the
   * terminal error path.
   */
  onRecoveryLadderExhausted?: (instanceId: string, error: unknown) => void;
}

export class InterruptRespawnHandler {
  constructor(private readonly deps: InterruptRespawnDeps) {}

  private recoverySafeSessionState(
    instance: Instance,
    sessionState: NonNullable<Parameters<QueueUpdate>[7]>,
  ): NonNullable<Parameters<QueueUpdate>[7]> {
    if (!isCrashRecoveryInstance(instance)) return sessionState;
    const safeState = { ...sessionState };
    delete safeState.providerSessionId;
    delete safeState.historyThreadId;
    return safeState;
  }

  private emitRecoverySafeOutput(instance: Instance, message: OutputMessage): void {
    const safeMessage = redactRecoveryOutputMessage(instance, message);
    this.deps.addToOutputBuffer(instance, safeMessage);
    this.deps.emitOutput(instance.id, safeMessage);
  }

  private shouldAbortRespawn(instanceId: string, instance: Instance): boolean {
    const current = this.deps.getInstance(instanceId);
    if (!current || current !== instance) {
      return true;
    }

    return current.status === 'terminated'
      || current.status === 'failed'
      || current.status === 'superseded'
      || current.status === 'cancelled'
      || current.status === 'error';
  }

  private async cleanupAbortedRespawnAdapter(
    instanceId: string,
    instance: Instance,
    adapter: CliAdapter,
    reason: string,
  ): Promise<void> {
    const safeReason = redactRecoveryText(instance, reason);
    logger.info('Respawn aborted; cleaning up replacement adapter', {
      instanceId,
      status: this.deps.getInstance(instanceId)?.status,
      reason: safeReason,
    });

    adapter.removeAllListeners();
    try {
      await adapter.terminate(false);
    } catch (error) {
      const safeError = redactRecoveryError(instance, error);
      logger.warn('Failed to terminate aborted respawn adapter', {
        instanceId,
        error: safeError.message,
      });
    }

    if (this.deps.getAdapter(instanceId) === adapter) {
      this.deps.deleteAdapter(instanceId);
    }

    if (this.deps.getInstance(instanceId) === instance) {
      instance.processId = null;
    }
  }

  private emitInterruptBoundary(instance: Instance, marker: InterruptBoundaryMarker): void {
    const addToOutputBuffer = this.deps.addToOutputBuffer;
    const emitOutput = this.deps.emitOutput;
    if (this.deps.emitDisplayMarker) {
      const captured: OutputMessage[] = [];
      emitInterruptBoundaryDisplayMarker(instance, marker, {
        addToOutputBuffer: (_instance, message) => captured.push(message),
        emitOutput: () => undefined,
      });
      const [message] = captured;
      if (message) {
        this.deps.emitDisplayMarker(instance, message);
      }
      return;
    }

    emitInterruptBoundaryDisplayMarker(instance, marker, {
      addToOutputBuffer,
      emitOutput,
    });
  }

  private isInterruptRecoveryStatus(status: InstanceStatus): boolean {
    return status === 'interrupting'
      || status === 'cancelling'
      || status === 'respawning'
      || status === 'interrupt-escalating';
  }

  /**
   * Interrupt the currently-busy instance. Returns true if the interrupt
   * signal was delivered (and the instance transitioned into `interrupting`).
   *
   * If the instance is already interrupting/cancelling/respawning, a second
   * interrupt escalates to adapter termination and leaves the instance in a
   * recoverable `cancelled` state.
   */
  interrupt(instanceId: string, origin: InterruptOrigin = 'unknown'): boolean {
    const adapter = this.deps.getAdapter(instanceId);
    const instance = this.deps.getInstance(instanceId);

    if (!adapter || !instance) {
      logger.warn('Cannot interrupt instance: not found', { instanceId, origin });
      return false;
    }

    // Single attribution point for every interrupt surface (renderer Escape /
    // stop button, mobile gateway, chat `/stop`, steer, pause, tool-loop
    // auto-interrupt). Without this a killed turn was indistinguishable in the
    // logs from a provider stall.
    logger.info('Interrupt requested', {
      instanceId,
      origin,
      status: instance.status,
      provider: instance.provider,
    });

    if (this.isInterruptRecoveryStatus(instance.status)) {
      logger.info('Escalating interrupt on second request', {
        instanceId,
        origin,
        status: instance.status,
        interruptRequestId: instance.interruptRequestId,
      });

      instance.interruptPhase = 'escalated';
      instance.lastTurnOutcome = 'cancelled';
      this.emitInterruptBoundary(instance, {
        phase: 'escalated',
        requestId: instance.interruptRequestId ?? generateId(),
        outcome: 'cancelled',
        reason: 'second interrupt',
      });
      this.deps.transitionState(instance, 'interrupt-escalating');
      this.deps.queueUpdate(instanceId, 'interrupt-escalating', instance.contextUsage, undefined, undefined, undefined, undefined, {
        activeTurnId: instance.activeTurnId,
        interruptRequestId: instance.interruptRequestId,
        interruptRequestedAt: instance.interruptRequestedAt,
        interruptPhase: instance.interruptPhase,
        lastTurnOutcome: instance.lastTurnOutcome,
        adapterGeneration: instance.adapterGeneration,
      });

      // A1: Pre-capture processId before clearing so terminate() keeps its
      // reference even after we null it on the instance.
      // Note: adapter.terminate() already holds its own `this.process`
      // reference internally, so it can SIGKILL even after we clear ours.

      // C5/§3.6: Snapshot recoverable session state before destructive escalation
      // so a forced-quit or crash doesn't lose the resume cursor.
      try {
        const continuity = getSessionContinuityManagerIfInitialized();
        const snapshotMgr = getLastStopSnapshotIfInitialized();
        if (continuity && snapshotMgr) {
          snapshotMgr.saveSnapshot(continuity.buildRecoverableSessionList());
        }
      } catch { /* best effort — never block escalation */ }

      // A4: Delete the adapter from the registry BEFORE clearing processId so
      // no new operations can grab the stale adapter.
      this.deps.deleteAdapter(instanceId);

      // Resolve the respawnPromise BEFORE the (async) terminate so that any
      // waiting sendInput() unblocks immediately (they will see 'cancelled').
      this.resolveRespawnPromise(instance);

      // Initiate bounded terminate (fire-and-forget — adapter.terminate already
      // SIGTERM→SIGKILL after 5s; we don't block the state machine on this).
      adapter.terminate(true).catch((err) => {
        const safeError = redactRecoveryError(instance, err);
        logger.warn('Escalated interrupt terminate failed', {
          error: safeError.message,
          instanceId,
        });
      });

      this.deps.clearInterrupted(instanceId);
      this.deps.transitionState(instance, 'cancelled');
      instance.processId = null;
      const message: OutputMessage = {
        id: generateId(),
        timestamp: Date.now(),
        type: 'system',
        content: 'Interrupt escalated — session cancelled. Restart to continue.',
        metadata: {
          interruptRequestId: instance.interruptRequestId,
          interruptPhase: 'escalated',
          turnId: instance.activeTurnId,
        },
      };
      this.emitRecoverySafeOutput(instance, message);
      this.deps.queueUpdate(instanceId, 'cancelled', instance.contextUsage, undefined, undefined, undefined, undefined, {
        activeTurnId: instance.activeTurnId,
        interruptRequestId: instance.interruptRequestId,
        interruptRequestedAt: instance.interruptRequestedAt,
        interruptPhase: instance.interruptPhase,
        lastTurnOutcome: instance.lastTurnOutcome,
        adapterGeneration: instance.adapterGeneration,
      }, undefined, undefined, null); // clear waitReason — escalated cancel is terminal
      return true;
    }

    const interruptibleStatuses = new Set<InstanceStatus>([
      'busy',
      'processing',
      'thinking_deeply',
      'waiting_for_input',
      'waiting_for_permission',
    ]);
    if (!interruptibleStatuses.has(instance.status)) {
      logger.warn('Cannot interrupt instance: not interruptible', { instanceId, origin, status: instance.status });
      return false;
    }

    this.deps.markInterrupted(instanceId);

    const interruptResult = adapter.interrupt();
    if (this.isAcceptedInterrupt(interruptResult)) {
      const requestedAt = Date.now();
      instance.interruptRequestId = generateId();
      instance.interruptRequestedAt = requestedAt;
      instance.interruptPhase = interruptResult.status === 'escalated' ? 'escalated' : 'accepted';
      // A user interrupt is an explicit "stop". Suppress the exit-handler's
      // unexpected-exit auto-respawn for the duration of interrupt handling (the
      // force-abort window plus a short margin). Otherwise, if the CLI process
      // exits while the instance is briefly idle (e.g. a provider that exits the
      // process after the interrupted turn settles), the auto-respawn path
      // replays the conversation and drives the model to *continue working* —
      // the exact "I pressed stop and it auto-restarted" regression. The
      // dedicated interrupted-exit path (onInterruptedExit → respawnAfterInterrupt)
      // is checked before this flag and is unaffected, so legitimate
      // interrupt-respawn (which leaves the model idle) still runs.
      instance.autoRespawnSuppressedUntil = requestedAt + INTERRUPT_FORCE_ABORT_MS + 5_000;
      // Bump message generation so wake messages are only consumed by the
      // freshly-spawned process, not the dying one still in its grace period.
      instance.messageGenerationId = (instance.messageGenerationId ?? 0) + 1;
      instance.activeTurnId = interruptResult.turnId ?? instance.activeTurnId;
      // Record interrupt in the per-instance supervisor (interruptSeq fence, §4.A).
      getOrCreateTurnSupervisor(instanceId).recordInterrupt();
      this.emitInterruptBoundary(instance, {
        phase: 'requested',
        requestId: instance.interruptRequestId,
        outcome: 'unresolved',
        at: requestedAt,
      });

      this.deps.transitionState(instance, 'interrupting');
      instance.lastActivity = Date.now();
      this.deps.queueUpdate(instanceId, 'interrupting', instance.contextUsage, undefined, undefined, undefined, undefined, {
        activeTurnId: instance.activeTurnId,
        interruptRequestId: instance.interruptRequestId,
        interruptRequestedAt: instance.interruptRequestedAt,
        interruptPhase: instance.interruptPhase,
        adapterGeneration: instance.adapterGeneration,
      }, undefined, undefined, {
        kind: 'interrupt-ack',
        startedAt: Date.now(),
        deadlineAt: Date.now() + INTERRUPT_FORCE_ABORT_MS,
        attempt: 1,
      });

      // Expose a promise that resolves when respawn completes.
      // sendInput() awaits this so messages sent during interrupt/recovery are
      // held (not rejected) until the adapter is ready or cancelled.
      let resolveRespawn!: () => void;
      instance.respawnPromise = new Promise<void>((resolve) => {
        resolveRespawn = resolve;
      });
      respawnResolvers.set(instance, resolveRespawn);

      // A2: Force-abort net — arm an unconditional timer BEFORE and INDEPENDENT
      // of the graceful path.  If neither handleInterruptCompletion nor
      // respawnAfterInterrupt settles the respawnPromise within the deadline,
      // we forcibly terminate the adapter and settle to 'cancelled'.
      // The timer is cancelled by resolveRespawnPromise() on the happy path.
      const capturedInstance = instance;
      const capturedInstanceId = instanceId;
      const capturedAdapter = adapter;
      const forceAbortTimer = setTimeout(() => {
        const current = this.deps.getInstance(capturedInstanceId);
        if (!current || current !== capturedInstance) return;
        if (!respawnResolvers.has(capturedInstance)) return; // already resolved

        // Stand down if a respawn already recovered the session. If the active
        // adapter is no longer the one we captured, an in-flight respawn has
        // installed a healthy replacement — force-cancelling now would tear that
        // adapter down and stamp a contradictory "force-cancelled" banner on a
        // live session (then leave it dead). The respawn owns the outcome and
        // will disarm this net via resolveRespawnPromise() when it settles.
        if (this.deps.getAdapter(capturedInstanceId) !== capturedAdapter) {
          logger.info('Force-abort net standing down: respawn already replaced the adapter', {
            instanceId: capturedInstanceId,
            status: current.status,
            interruptRequestId: current.interruptRequestId,
          });
          return;
        }

        logger.warn('Force-abort net fired: interrupt did not settle within deadline', {
          instanceId: capturedInstanceId,
          status: current.status,
          interruptRequestId: current.interruptRequestId,
          deadlineMs: INTERRUPT_FORCE_ABORT_MS,
        });

        // Delete stale adapter and force-terminate it.
        if (this.deps.getAdapter(capturedInstanceId) === capturedAdapter) {
          this.deps.deleteAdapter(capturedInstanceId);
        }
        capturedAdapter.removeAllListeners();
        capturedAdapter.terminate(true).catch(() => {/* ignore — best effort */});

        // Settle the instance into cancelled state.
        this.deps.clearInterrupted(capturedInstanceId);
        this.deps.transitionState(capturedInstance, 'cancelled');
        // A cancelled session has no turn; the update below must not tell the window it still does (LT-1228).
        capturedInstance.activeTurnId = undefined;
        capturedInstance.processId = null;
        capturedInstance.interruptPhase = 'escalated';
        capturedInstance.lastTurnOutcome = 'cancelled';

        const forceMessage: OutputMessage = {
          id: generateId(),
          timestamp: Date.now(),
          type: 'system',
          content: 'Interrupt timed out — session force-cancelled. Restart to continue.',
          metadata: { interruptRequestId: capturedInstance.interruptRequestId, interruptPhase: 'escalated', forceAborted: true },
        };
        this.emitRecoverySafeOutput(capturedInstance, forceMessage);
        this.deps.queueUpdate(capturedInstanceId, 'cancelled', capturedInstance.contextUsage, undefined, undefined, undefined, undefined, {
          activeTurnId: capturedInstance.activeTurnId,
          interruptPhase: capturedInstance.interruptPhase,
          lastTurnOutcome: capturedInstance.lastTurnOutcome,
          adapterGeneration: capturedInstance.adapterGeneration,
        }, undefined, undefined, null); // clear waitReason — force-cancelled terminal state

        // Resolve so sendInput() waiters unblock (they'll see 'cancelled' and throw).
        this.resolveRespawnPromise(capturedInstance);
      }, INTERRUPT_FORCE_ABORT_MS);
      if (typeof forceAbortTimer.unref === 'function') forceAbortTimer.unref();
      forceAbortTimers.set(instance, forceAbortTimer);

      if (interruptResult.completion) {
        void this.handleInterruptCompletion(instanceId, instance, interruptResult.completion);
      }
    } else {
      logger.warn('Interrupt was not accepted by adapter', {
        instanceId,
        status: interruptResult.status,
        reason: interruptResult.reason
          ? redactRecoveryText(instance, interruptResult.reason)
          : undefined,
      });
      this.deps.clearInterrupted(instanceId);
    }

    return this.isAcceptedInterrupt(interruptResult);
  }

  private isAcceptedInterrupt(result: InterruptResult): boolean {
    return result.status === 'accepted' || result.status === 'escalated';
  }

  private resolveRespawnPromise(instance: Instance): void {
    // Cancel force-abort net if it was armed.
    const forceAbortTimer = forceAbortTimers.get(instance);
    if (forceAbortTimer !== undefined) {
      clearTimeout(forceAbortTimer);
      forceAbortTimers.delete(instance);
    }

    const resolveRespawn = respawnResolvers.get(instance);
    if (!resolveRespawn) {
      instance.respawnPromise = undefined;
      return;
    }

    resolveRespawn();
    respawnResolvers.delete(instance);
    instance.respawnPromise = undefined;
  }

  /**
   * Settle an in-flight interrupt in place when the adapter reports a settled
   * status (idle / ready / waiting_for_input) while still in an `interrupting`
   * or `cancelling` state.
   *
   * A resident CLI (e.g. Claude in `--print --input-format stream-json` mode)
   * interrupts the current turn *without* exiting the process and *without*
   * returning a completion promise — it simply goes back to idle. Neither the
   * completion path (no promise) nor the exit→respawn path (no exit) fires, so
   * the force-abort net would otherwise wait out its full deadline and wrongly
   * force-cancel a perfectly healthy, idle session ~30s after the user already
   * saw the model stop. This disarms the net and clears the interrupt
   * bookkeeping so the interrupt is treated as completed in place.
   *
   * No-op unless an interrupt is actually in flight (force-abort armed or a
   * respawn resolver pending), so an ordinary turn settling is unaffected.
   * Status is intentionally NOT changed here — the adapter `status` handler has
   * already moved the instance to its settled state.
   */
  noteInterruptSettled(instanceId: string): void {
    const instance = this.deps.getInstance(instanceId);
    if (!instance) return;
    if (!forceAbortTimers.has(instance) && !respawnResolvers.has(instance)) return;

    logger.info('Interrupt settled in place via adapter status; disarming force-abort net', {
      instanceId,
      status: instance.status,
      interruptRequestId: instance.interruptRequestId,
    });

    this.deps.clearInterrupted(instanceId);
    instance.interruptPhase = 'completed';
    instance.lastTurnOutcome = 'interrupted';
    // An in-place settle has finished the interrupt owner flow. Some resident
    // CLIs exit just after reporting idle; that later exit must use recovery.
    instance.autoRespawnSuppressedUntil = undefined;
    this.deps.onToolStateChange?.(instanceId, 'idle');
    this.emitInterruptBoundary(instance, {
      phase: 'completed',
      requestId: instance.interruptRequestId ?? generateId(),
      outcome: instance.cancelledForEdit ? 'cancelled-for-edit' : 'cancelled',
    });
    this.emitRecoverySafeOutput(instance, {
      id: generateId(),
      timestamp: Date.now(),
      type: 'system',
      content: INTERRUPT_SETTLED_NOTICE,
      metadata: { ...ROUTINE_AUDIENCE_METADATA, interruptStatus: 'interrupted', turnId: instance.activeTurnId },
    });
    this.deps.queueUpdate(instanceId, instance.status, instance.contextUsage, undefined, undefined, undefined, undefined, {
      activeTurnId: instance.activeTurnId,
      interruptRequestId: instance.interruptRequestId,
      interruptRequestedAt: instance.interruptRequestedAt,
      interruptPhase: instance.interruptPhase,
      lastTurnOutcome: instance.lastTurnOutcome,
      adapterGeneration: instance.adapterGeneration,
    }, undefined, undefined, null);
    // Clears the force-abort timer and resolves any sendInput() waiters.
    this.resolveRespawnPromise(instance);
  }

  private async handleInterruptCompletion(
    instanceId: string,
    instanceAtInterrupt: Instance,
    completion: Promise<TurnInterruptCompletion>,
  ): Promise<void> {
    let result: TurnInterruptCompletion;
    try {
      // A3: deadline prevents a wedged provider from blocking recovery indefinitely.
      result = await withOperationDeadline({
        name: 'interrupt-completion',
        owner: instanceId,
        deadlineMs: INTERRUPT_COMPLETION_DEADLINE_MS,
        operation: completion,
        onTimeout: (name, owner) => {
          logger.warn('Interrupt completion timed out; force-abort net will handle cleanup', { name, owner, instanceId });
        },
      });
    } catch (err) {
      if (isDeadlineExceeded(err)) {
        // A3: completion deadline exceeded — the adapter accepted the interrupt
        // but did not deliver a completion event within INTERRUPT_COMPLETION_DEADLINE_MS.
        // Do NOT settle the instance to idle here. The force-abort net (armed at
        // INTERRUPT_FORCE_ABORT_MS before this call) will fire, terminate the adapter,
        // and settle the instance to 'cancelled'. Returning early keeps the timer active.
        logger.warn('Interrupt completion deadline exceeded; deferring to force-abort net', {
          instanceId,
          deadlineMs: INTERRUPT_COMPLETION_DEADLINE_MS,
        });
        return;
      }
      result = {
        status: 'rejected',
        reason: redactRecoveryError(instanceAtInterrupt, err).message,
      };
    }

    const instance = this.deps.getInstance(instanceId);
    if (!instance || instance !== instanceAtInterrupt) {
      return;
    }
    if (!this.isInterruptRecoveryStatus(instance.status)) {
      this.resolveRespawnPromise(instance);
      return;
    }

    this.deps.clearInterrupted(instanceId);
    instance.interruptPhase = 'completed';
    instance.lastTurnOutcome =
      result.status === 'interrupted' || result.status === 'rejected' ? 'interrupted'
      : result.status === 'cancelled' ? 'cancelled'
      : result.status === 'completed' ? 'completed'
      : 'interrupted';

    if (instance.status === 'interrupting') {
      this.deps.transitionState(instance, 'cancelling');
      this.emitInterruptBoundary(instance, {
        phase: 'cancelling',
        requestId: instance.interruptRequestId ?? generateId(),
        outcome: instance.cancelledForEdit ? 'cancelled-for-edit' : 'unresolved',
      });
      this.deps.queueUpdate(instanceId, 'cancelling', instance.contextUsage, undefined, undefined, undefined, undefined, {
        activeTurnId: instance.activeTurnId,
        interruptRequestId: instance.interruptRequestId,
        interruptRequestedAt: instance.interruptRequestedAt,
        interruptPhase: instance.interruptPhase,
        lastTurnOutcome: instance.lastTurnOutcome,
        adapterGeneration: instance.adapterGeneration,
      });
    }

    if (result.status === 'rejected') {
      logger.warn('Accepted interrupt completed with a rejected turn result; treating as interrupted', {
        instanceId,
        turnId: result.turnId
          ? redactRecoveryText(instance, result.turnId)
          : undefined,
        reason: result.reason
          ? redactRecoveryText(instance, result.reason)
          : undefined,
      });
    }

    this.deps.transitionState(instance, 'idle');
    // The stopped turn is over. The state machine's own transition does not clear its id (only the adapter-status path
    // does, after this update has gone out), and an explicit id in the update outranks the idle status in the window,
    // so a stale one left Continue unavailable after Stop on Codex (LT-1228).
    instance.activeTurnId = undefined;
    instance.autoRespawnSuppressedUntil = undefined;
    instance.lastActivity = Date.now();
    this.resolveRespawnPromise(instance);
    this.deps.onToolStateChange?.(instanceId, 'idle');

    // The transcript divider only shows a settled boundary (LT-1191); without this one a normal
    // Stop left only the folded "1 system event" notice below.
    this.emitInterruptBoundary(instance, {
      phase: 'completed',
      requestId: instance.interruptRequestId ?? generateId(),
      outcome: instance.cancelledForEdit ? 'cancelled-for-edit' : 'cancelled',
    });

    const message: OutputMessage = {
      id: generateId(),
      timestamp: Date.now(),
      type: 'system',
      content: INTERRUPT_SETTLED_NOTICE,
      metadata: {
        ...ROUTINE_AUDIENCE_METADATA,
        interruptStatus: result.status,
        ...(result.turnId ? { turnId: result.turnId } : {}),
        ...(result.reason ? { interruptReason: result.reason } : {}),
      },
    };
    this.emitRecoverySafeOutput(instance, message);
    this.deps.queueUpdate(instanceId, 'idle', instance.contextUsage, undefined, undefined, undefined, undefined, {
      activeTurnId: instance.activeTurnId,
      interruptRequestId: instance.interruptRequestId,
      interruptRequestedAt: instance.interruptRequestedAt,
      interruptPhase: instance.interruptPhase,
      lastTurnOutcome: instance.lastTurnOutcome,
      adapterGeneration: instance.adapterGeneration,
    }, undefined, undefined, null); // clear waitReason on idle
  }

  /**
   * Acquire the per-instance session lock, surfacing a `mutex` waitReason while
   * the lock is contended (C3/§4.G) so a blocked respawn/save isn't a silent
   * spinner. The reason is cleared the instant we own the lock (the caller then
   * sets its own `respawning` reason). When the lock is free there is no
   * waitReason churn at all. Returns the same release fn as the underlying
   * mutex, so the caller's `finally { release() }` is unaffected.
   */
  private async acquireSessionLock(
    instanceId: string,
    instance: Instance,
    source: string,
    owner: SessionLockOwnerMetadata,
  ): Promise<() => void> {
    const heldBy = getSessionMutex().getLockInfo(instanceId);
    if (heldBy) {
      this.deps.queueUpdate(instanceId, instance.status, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, {
        kind: 'mutex',
        operation: owner.operation ?? source,
        owner: heldBy.owner?.operation ?? heldBy.source,
        startedAt: Date.now(),
      });
    }
    const release = await getSessionMutex().acquire(instanceId, source, owner);
    if (heldBy) {
      // We now own the lock; the contended wait is over. Clear the reason so the
      // respawn's own waitReason (or none) takes over.
      this.deps.queueUpdate(instanceId, instance.status, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, null);
    }
    return release;
  }

  /** Claude's wake-up timer dies with a process killed here, and its exit never reaches the exit handler. */
  private reportLostWakeup(instance: Instance): void {
    const notice = appendLostSelfWakeupNotice(instance);
    if (notice) this.deps.emitOutput(instance.id, notice);
  }

  /**
   * Respawn an instance after interrupt to continue the session.
   */
  async respawnAfterInterrupt(instanceId: string): Promise<void> {
    logger.info('Starting respawn after interrupt', { instanceId });

    const instance = this.deps.getInstance(instanceId);
    if (!instance) {
      throw new Error(`Instance ${instanceId} not found`);
    }

    // §6.3: Circuit breaker — exponential backoff on repeated respawns.
    const breaker = getOrCreateCircuitBreaker(instanceId);
    const breakerDelay = breaker.recordAttempt();
    if (breakerDelay > 0) {
      // Surface the backoff as a waitReason so the user knows why respawn is delayed.
      this.deps.queueUpdate(instanceId, instance.status, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, {
        kind: 'backoff',
        attempt: breaker.snapshot().attempt,
        retryAt: Date.now() + breakerDelay,
      });
      await new Promise<void>(resolve => setTimeout(resolve, breakerDelay));
      // Clear waitReason once the backoff expires (respawn will set its own reason).
      this.deps.queueUpdate(instanceId, instance.status, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, null);
    }
    const hasActiveInterruptRequest =
      !!instance.interruptRequestId && instance.interruptPhase !== 'completed';
    const triggeredByInterrupt =
      this.isInterruptRecoveryStatus(instance.status) || hasActiveInterruptRequest;
    const replayReason = triggeredByInterrupt ? 'interrupt-respawn' : 'stuck-auto-respawn';

    const release = await this.acquireSessionLock(instanceId, instance, 'respawn-interrupt', {
      operation: 'respawn',
      recoveryReason: triggeredByInterrupt ? 'interrupt' : 'unexpected-exit',
      turnId: instance.activeTurnId,
      adapterGeneration: instance.adapterGeneration,
    });
    try {
      if (this.shouldAbortRespawn(instanceId, instance)) {
        logger.info('Skipping respawn after interrupt because instance is no longer recoverable', {
          instanceId,
          status: this.deps.getInstance(instanceId)?.status,
        });
        return;
      }

      // C5: Snapshot session state before discarding the current adapter, so
      // a crash/error during respawn does not lose the last known good state.
      void getSessionContinuityManagerIfInitialized()
        ?.createSnapshot(instanceId, 'pre-respawn', 'State captured before interrupt-respawn', 'checkpoint')
        .catch(() => undefined);

      const previousAdapter = this.deps.getAdapter(instanceId);
      const capabilities = this.deps.getAdapterRuntimeCapabilities(previousAdapter);
      const sessionId = instance.sessionId;
      logger.debug('Respawning with session ID', {
        instanceId,
        ...recoverySessionDiagnostic(instance, 'sessionId', sessionId),
      });
      if (!sessionId && capabilities.supportsResume) {
        throw new Error(`Instance ${instanceId} has no session ID to resume`);
      }
      const hasConversation = instance.outputBuffer.some(
        (msg) => msg.type === 'user' || msg.type === 'assistant',
      );
      // Skip --resume entirely if we previously observed that this session id
      // is unknown to the CLI. Falls through to the fresh-session + replay path.
      const resumeBlacklisted = instance.sessionResumeBlacklisted === true;
      if (resumeBlacklisted) {
        logger.info('Skipping --resume for blacklisted session id', {
          instanceId,
          ...recoverySessionDiagnostic(instance, 'sessionId', sessionId),
        });
      }
      const continuityState = getSessionContinuityManagerIfInitialized()?.getSessionState(instanceId);
      const recoveryPlan = planSessionRecovery({
        instanceId,
        reason: triggeredByInterrupt ? 'interrupt' : 'unexpected-exit',
        previousAdapterId: previousAdapter?.getName(),
        previousProviderSessionId: sessionId,
        provider: instance.provider,
        model: instance.currentModel,
        agent: instance.agentId,
        cwd: instance.workingDirectory,
        yolo: instance.yoloMode,
        executionLocation: instance.executionLocation.type,
        resumeCursor: continuityState?.resumeCursor ?? null,
        capabilities,
        activeTurnId: instance.activeTurnId,
        adapterGeneration: instance.adapterGeneration ?? 0,
        hasConversation,
        sessionResumeBlacklisted: resumeBlacklisted,
        providerSessionPersisted: instance.providerSessionPersisted,
        currentConfigFingerprint: computeResumeConfigFingerprint({
          provider: instance.provider,
          model: instance.currentModel,
          cwd: instance.workingDirectory,
          // Cross-account resume guard: a native Copilot session belongs to one
          // GitHub identity. Empty for every other provider, which keeps the
          // hash byte-identical to pre-existing cursors.
          copilotProfileId: instance.copilotAccountProfileId,
        }),
      });
      const canAttemptNativeResume =
        recoveryPlan.kind === 'native-resume' || recoveryPlan.kind === 'provider-fork';
      const shouldResume = canAttemptNativeResume;
      const shouldForkSession = shouldResume && recoveryPlan.kind === 'provider-fork';

      // Transition to respawning now that we know the strategy.
      // (Moved here from before the plan so we can include the strategy in waitReason.)
      if (triggeredByInterrupt && instance.status !== 'respawning') {
        this.deps.transitionState(instance, 'respawning');
        this.emitInterruptBoundary(instance, {
          phase: 'respawning',
          requestId: instance.interruptRequestId ?? generateId(),
          outcome: 'unresolved',
        });
        this.deps.queueUpdate(instanceId, 'respawning', instance.contextUsage, undefined, undefined, undefined, undefined, {
          activeTurnId: instance.activeTurnId,
          interruptRequestId: instance.interruptRequestId,
          interruptRequestedAt: instance.interruptRequestedAt,
          interruptPhase: instance.interruptPhase,
          lastTurnOutcome: instance.lastTurnOutcome,
          adapterGeneration: instance.adapterGeneration,
          recoveryMethod: shouldResume ? 'native' : (hasConversation ? 'replay' : 'fresh'),
        }, undefined, undefined, {
          kind: 'respawning',
          strategy: shouldResume ? 'native-resume' : 'fresh-replay',
          startedAt: Date.now(),
        });
      }

      const newSessionId = shouldResume && shouldForkSession
        ? generateId()
        : shouldResume
          ? sessionId
          : generateId();
      instance.sessionId = newSessionId;

      const cliType = await this.deps.resolveCliTypeForInstance(instance);
      if (this.shouldAbortRespawn(instanceId, instance)) {
        logger.info('Skipping respawn after interrupt after CLI resolution', {
          instanceId,
          status: this.deps.getInstance(instanceId)?.status,
        });
        return;
      }

      // After an interrupt the old CLI has already exited, but the stuck
      // detector calls this on a LIVE process. `setupAdapterEvents` only strips
      // the old adapter's listeners, so without this the process leaked: it kept
      // running beside its resumed replacement, and when its orphaned ACP prompt
      // later timed out, `emit('error')` with no listener threw into the
      // initial-prompt path as a phantom "could not be delivered" notice.
      // Same teardown as `respawnAfterUnexpectedExit`. Skipped for interrupts:
      // an exited ACP child still reads `isRunning()` (exit never nulls
      // `process`), and terminate() would then wait 5s for an exit that
      // already happened.
      if (!triggeredByInterrupt && previousAdapter?.isRunning()) {
        logger.info('Previous CLI process still running at respawn; terminating it first', {
          instanceId,
          pid: previousAdapter.getPid?.() ?? null,
        });
        this.reportLostWakeup(instance);
        previousAdapter.removeAllListeners();
        await previousAdapter.terminate(true).catch(() => undefined);
      }

      const spawnOptions: UnifiedSpawnOptions = {
        instanceId: instance.id,
        sessionId: shouldResume ? sessionId : newSessionId,
        workingDirectory: instance.workingDirectory,
        yoloMode: instance.yoloMode,
        model: instance.currentModel,
        reasoningEffort: instance.reasoningEffort,
        bare: instance.bareMode === true,
        residentClaude: residentClaudeForSpawn(instance),
        resume: shouldResume,
        forkSession: shouldForkSession,
        ...(instance.modelRuntimeTarget ? { modelRuntimeTarget: instance.modelRuntimeTarget } : {}),
        mcpConfig: this.deps.getMcpConfig(instance.executionLocation, instance.id, cliType),
        chromeDevtoolsMcp: this.deps.getChromeDevtoolsMcpOptions?.(instance.executionLocation, instance.id) ?? undefined,
        browserGatewayMcp: this.deps.getBrowserGatewayMcpOptions?.(
          instance.executionLocation,
          instance.id,
          cliType,
        ) ?? undefined,
        permissionHookPath: this.deps.getPermissionHookPath(instance.yoloMode),
        rtk: stampRtkArm(instance, this.deps.getRtkSpawnConfig(instance.id), cliType, instance.executionLocation.type === 'local'),
      };
      try {
        logger.debug('Spawning new process after interrupt', { instanceId });
        // Spec item 2: the spawn core (spawn → resume-health → fresh-fallback
        // ordering → writeThroughIdentityLocked → continuity delivery) is owned
        // by the RuntimeReconciler; this handler stays the recovery
        // orchestrator. Called under the session lock acquired above.
        const outcome = await this.deps.applyRecoveryRespawn(
          instanceId,
          {
            cliType,
            spawnOptions,
            shouldResume,
            hasConversation,
            postSpawnProviderSessionId: newSessionId,
            replayReason,
            fallbackReason: 'resume-failed-fallback',
          },
          {
            shouldAbort: () => this.shouldAbortRespawn(instanceId, instance),
            onAborted: (abortedAdapter, note) =>
              this.cleanupAbortedRespawnAdapter(instanceId, instance, abortedAdapter, note),
            waitReady: () => this.deps.waitForAdapterWritable(instanceId, 3000),
            deliverContinuity: async (deliveryAdapter, preamble) => {
              if (this.deps.queueContinuityPreamble) {
                this.deps.queueContinuityPreamble(instanceId, preamble);
                return false;
              }
              if (globalPauseHoldsAutomaticInput(instanceId)) throw new Error('Recovery input is held until Resume');
              removeTurnStart(instanceId); // a recovery turn carries no label, not the unfinished turn's
              await deliveryAdapter.sendInput(preamble);
              return true;
            },
          },
        );
        if (outcome.status === 'aborted') {
          return;
        }
        const { pid, actuallyResumed, recoveryInputSent } = outcome;
        logger.info('Process respawned successfully', { instanceId, pid, resumed: actuallyResumed });

        if (recoveryInputSent) {
          if (this.isInterruptRecoveryStatus(instance.status)) {
            this.deps.transitionState(instance, 'busy');
          }
        } else {
          this.deps.transitionState(instance, 'idle');
          this.deps.onToolStateChange?.(instanceId, 'idle');
        }
        if (triggeredByInterrupt) {
          instance.interruptPhase = 'completed';
          instance.lastTurnOutcome = recoveryInputSent ? 'completed' : 'interrupted';
          this.emitInterruptBoundary(instance, {
            phase: 'completed',
            requestId: instance.interruptRequestId ?? generateId(),
            outcome: actuallyResumed ? 'respawn-success' : 'respawn-fallback',
            fallbackMode: actuallyResumed ? 'native-resume' : 'replay-fallback',
          });
        }
        instance.lastActivity = Date.now();

        // Both interrupt notices are routine (folded, not hidden, in the transcript);
        // a failed resume carries a warning so the folded row still shows it. Every
        // "(resume failed)" notice also says so in `resumeFailed`, so recovery does not
        // have to match its wording.
        const interruptResumeFailed = triggeredByInterrupt && !actuallyResumed && canAttemptNativeResume;
        const message = {
          id: generateId(),
          type: 'system' as const,
          content: triggeredByInterrupt
            ? (interruptResumeFailed
                ? INTERRUPT_RESTARTED_NOTICE
                : INTERRUPT_SETTLED_NOTICE)
            : (actuallyResumed ? 'Session reconnected automatically' : 'Session restarted automatically (resume failed)'),
          timestamp: Date.now(),
          metadata: triggeredByInterrupt
            ? { ...ROUTINE_AUDIENCE_METADATA, ...(interruptResumeFailed ? { severity: 'warning' as const, resumeFailed: true } : {}) }
            : { autoRespawn: true, recoveryCause: 'stuck', ...(actuallyResumed ? {} : { resumeFailed: true }) },
        };
        this.emitRecoverySafeOutput(instance, message);

        instance.lastRespawnAt = Date.now();
        this.deps.queueUpdate(
          instanceId,
          instance.status,
          instance.contextUsage,
          undefined,
          undefined,
          undefined,
          undefined,
          this.recoverySafeSessionState(instance, {
            providerSessionId: instance.providerSessionId,
            restartEpoch: instance.restartEpoch,
            activeTurnId: instance.activeTurnId,
            interruptRequestId: instance.interruptRequestId,
            interruptRequestedAt: instance.interruptRequestedAt,
            interruptPhase: instance.interruptPhase,
            lastTurnOutcome: instance.lastTurnOutcome,
            adapterGeneration: instance.adapterGeneration,
            recoveryMethod: instance.recoveryMethod,
            archivedUpToMessageId: instance.archivedUpToMessageId,
            historyThreadId: instance.historyThreadId,
          }),
          undefined,
          undefined,
          null, // clear waitReason — respawn complete
        );
        logger.info('Respawn after interrupt complete', { instanceId });
      } catch (error) {
        if (this.shouldAbortRespawn(instanceId, instance)) {
          const currentAdapter = this.deps.getAdapter(instanceId);
          if (currentAdapter) {
            await this.cleanupAbortedRespawnAdapter(instanceId, instance, currentAdapter, 'interrupt respawn error after cancellation');
          }
          return;
        }

        const safeError = redactRecoveryError(instance, error);
        logger.error('Failed to spawn after interrupt', safeError, { instanceId });
        this.deps.transitionState(instance, 'error');
        instance.processId = null;
        instance.recoveryMethod = 'failed';
        instance.lastTurnOutcome = 'failed';
        this.deps.queueUpdate(
          instanceId,
          'error',
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          this.recoverySafeSessionState(instance, {
            providerSessionId: instance.providerSessionId,
            restartEpoch: instance.restartEpoch,
            activeTurnId: instance.activeTurnId,
            interruptRequestId: instance.interruptRequestId,
            interruptRequestedAt: instance.interruptRequestedAt,
            interruptPhase: instance.interruptPhase,
            lastTurnOutcome: instance.lastTurnOutcome,
            adapterGeneration: instance.adapterGeneration,
            recoveryMethod: instance.recoveryMethod,
            archivedUpToMessageId: instance.archivedUpToMessageId,
            historyThreadId: instance.historyThreadId,
          }),
          undefined,
          undefined,
          null, // clear waitReason — error terminal state
        );
        // WS7 Phase B: the recovery ladder has fully exhausted — offer a
        // provider failover before the instance stays a dead corpse.
        // Fail-soft: never let it perturb the terminal error path.
        try {
          this.deps.onRecoveryLadderExhausted?.(instanceId, safeError);
        } catch {
          // best-effort
        }
        throw safeError;
      }
    } finally {
      release();

      // Resolve the respawn promise so any sendInput() calls waiting on it
      // can proceed (or fail cleanly if the instance is now in error state).
      // Use resolveRespawnPromise() (not a bare resolver) so the force-abort net
      // armed by interrupt() is disarmed now that the respawn has settled. A bare
      // resolve left the 30s timer running, so it could later fire on an
      // already-recovered session and wrongly force-cancel it.
      this.resolveRespawnPromise(instance);
    }
  }

  /**
   * Respawn an instance after its CLI process exited unexpectedly.
   * Uses --resume to reconnect to the existing CLI session.
   * Falls back to a fresh session with replay continuity if resume fails.
   */
  async respawnAfterUnexpectedExit(instanceId: string): Promise<void> {
    logger.info('Auto-respawning after unexpected exit', { instanceId });

    const instance = this.deps.getInstance(instanceId);
    if (!instance) {
      throw new Error(`Instance ${instanceId} not found`);
    }

    // §6.3: Circuit breaker — exponential backoff on repeated unexpected exits.
    const exitBreaker = getOrCreateCircuitBreaker(instanceId);
    const breakerDelay = exitBreaker.recordAttempt();
    if (breakerDelay > 0) {
      this.deps.queueUpdate(instanceId, instance.status, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, {
        kind: 'backoff',
        attempt: exitBreaker.snapshot().attempt,
        retryAt: Date.now() + breakerDelay,
      });
      await new Promise<void>(resolve => setTimeout(resolve, breakerDelay));
      this.deps.queueUpdate(instanceId, instance.status, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, null);
    }

    const release = await this.acquireSessionLock(instanceId, instance, 'respawn-unexpected', {
      operation: 'respawn',
      recoveryReason: 'unexpected-exit',
      turnId: instance.activeTurnId,
      adapterGeneration: instance.adapterGeneration,
    });
    try {
      if (this.shouldAbortRespawn(instanceId, instance)) {
        logger.info('Skipping auto-respawn because instance is no longer recoverable', {
          instanceId,
          status: this.deps.getInstance(instanceId)?.status,
        });
        return;
      }

      // C5: Snapshot before discarding the crashed adapter.
      void getSessionContinuityManagerIfInitialized()
        ?.createSnapshot(instanceId, 'pre-respawn', 'State captured before unexpected-exit respawn', 'checkpoint')
        .catch(() => undefined);

      // Read capabilities from the previous adapter BEFORE deleting it.
      // The exit handler in instance-communication.ts no longer calls deleteAdapter
      // so the adapter is still available here.
      const previousAdapter = this.deps.getAdapter(instanceId);
      const capabilities = this.deps.getAdapterRuntimeCapabilities(previousAdapter);

      // This path normally runs after the CLI process already exited, but some
      // callers (e.g. the self-permission-grant restart) invoke it on a LIVE
      // instance. Leaving the old process running while a new one resumes the
      // SAME session id puts two writers on one session transcript, and the
      // stale process keeps streaming into a replaced adapter. Tear it down
      // and wait for its exit before spawning the replacement. Listeners come
      // off first so this deliberate kill is not reported as another
      // unexpected exit.
      if (previousAdapter?.isRunning()) {
        logger.info('Previous CLI process still running at auto-respawn; terminating it first', {
          instanceId,
          pid: previousAdapter.getPid?.() ?? null,
        });
        this.reportLostWakeup(instance);
        previousAdapter.removeAllListeners();
        await previousAdapter.terminate(true).catch(() => undefined);
      }

      // Now clean up the previous adapter
      this.deps.deleteAdapter(instanceId);

      const sessionId = instance.sessionId;
      const hasConversation = instance.outputBuffer.some(
        (msg) => msg.type === 'user' || msg.type === 'assistant',
      );
      // Skip --resume if the current id was poisoned (e.g. "No conversation
      // found" observed from a previous CLI process).
      const resumeBlacklisted = instance.sessionResumeBlacklisted === true;
      if (resumeBlacklisted) {
        logger.info('Skipping --resume for blacklisted session id in auto-respawn', {
          instanceId,
          ...recoverySessionDiagnostic(instance, 'sessionId', sessionId),
        });
      }
      const continuityStateAuto = getSessionContinuityManagerIfInitialized()?.getSessionState(instanceId);
      const recoveryPlan = planSessionRecovery({
        instanceId,
        reason: 'unexpected-exit',
        previousAdapterId: previousAdapter?.getName(),
        previousProviderSessionId: sessionId,
        provider: instance.provider,
        model: instance.currentModel,
        agent: instance.agentId,
        cwd: instance.workingDirectory,
        yolo: instance.yoloMode,
        executionLocation: instance.executionLocation.type,
        resumeCursor: continuityStateAuto?.resumeCursor ?? null,
        capabilities,
        activeTurnId: instance.activeTurnId,
        adapterGeneration: instance.adapterGeneration ?? 0,
        hasConversation,
        sessionResumeBlacklisted: resumeBlacklisted,
        providerSessionPersisted: instance.providerSessionPersisted,
        currentConfigFingerprint: computeResumeConfigFingerprint({
          provider: instance.provider,
          model: instance.currentModel,
          cwd: instance.workingDirectory,
          // Cross-account resume guard: a native Copilot session belongs to one
          // GitHub identity. Empty for every other provider, which keeps the
          // hash byte-identical to pre-existing cursors.
          copilotProfileId: instance.copilotAccountProfileId,
        }),
      });
      const shouldResume =
        recoveryPlan.kind === 'native-resume' || recoveryPlan.kind === 'provider-fork';
      const shouldForkSession = recoveryPlan.kind === 'provider-fork';

      // Emit respawning waitReason for unexpected-exit path too.
      if (instance.status === 'respawning') {
        this.deps.queueUpdate(instanceId, 'respawning', undefined, undefined, undefined, undefined, undefined, {
          recoveryMethod: shouldResume ? 'native' : (hasConversation ? 'replay' : 'fresh'),
        }, undefined, undefined, {
          kind: 'respawning',
          strategy: shouldResume ? 'native-resume' : 'fresh-replay',
          startedAt: Date.now(),
        });
      }

      const newSessionId = shouldResume && shouldForkSession
        ? generateId()
        : shouldResume
          ? sessionId
          : generateId();
      instance.sessionId = newSessionId;

      const cliType = await this.deps.resolveCliTypeForInstance(instance);
      if (this.shouldAbortRespawn(instanceId, instance)) {
        logger.info('Skipping auto-respawn after CLI resolution', {
          instanceId,
          status: this.deps.getInstance(instanceId)?.status,
        });
        return;
      }

      const spawnOptions: UnifiedSpawnOptions = {
        instanceId: instance.id,
        sessionId: shouldResume ? sessionId : newSessionId,
        workingDirectory: instance.workingDirectory,
        yoloMode: instance.yoloMode,
        model: instance.currentModel,
        reasoningEffort: instance.reasoningEffort,
        bare: instance.bareMode === true,
        residentClaude: residentClaudeForSpawn(instance),
        resume: shouldResume,
        forkSession: shouldForkSession,
        ...(instance.modelRuntimeTarget ? { modelRuntimeTarget: instance.modelRuntimeTarget } : {}),
        mcpConfig: this.deps.getMcpConfig(instance.executionLocation, instance.id, cliType),
        chromeDevtoolsMcp: this.deps.getChromeDevtoolsMcpOptions?.(instance.executionLocation, instance.id) ?? undefined,
        browserGatewayMcp: this.deps.getBrowserGatewayMcpOptions?.(
          instance.executionLocation,
          instance.id,
          cliType,
        ) ?? undefined,
        permissionHookPath: this.deps.getPermissionHookPath(instance.yoloMode),
        rtk: stampRtkArm(instance, this.deps.getRtkSpawnConfig(instance.id), cliType, instance.executionLocation.type === 'local'),
      };
      try {
        // Spec item 3: same reconciler-owned spawn core as the interrupt path
        // (spawn → resume-health → fresh-fallback ordering →
        // writeThroughIdentityLocked → continuity delivery). Called under the
        // session lock acquired above.
        const outcome = await this.deps.applyRecoveryRespawn(
          instanceId,
          {
            cliType,
            spawnOptions,
            shouldResume,
            hasConversation,
            postSpawnProviderSessionId: newSessionId,
            replayReason: 'auto-respawn',
            fallbackReason: 'auto-respawn-fallback',
          },
          {
            shouldAbort: () => this.shouldAbortRespawn(instanceId, instance),
            onAborted: (abortedAdapter, note) =>
              this.cleanupAbortedRespawnAdapter(instanceId, instance, abortedAdapter, note),
            waitReady: () => this.deps.waitForAdapterWritable(instanceId, 3000),
            deliverContinuity: async (deliveryAdapter, preamble) => {
              if (this.deps.queueContinuityPreamble) {
                this.deps.queueContinuityPreamble(instanceId, preamble);
                return false;
              }
              if (globalPauseHoldsAutomaticInput(instanceId)) throw new Error('Recovery input is held until Resume');
              removeTurnStart(instanceId); // a recovery turn carries no label, not the unfinished turn's
              await deliveryAdapter.sendInput(preamble);
              return true;
            },
          },
        );
        if (outcome.status === 'aborted') {
          return;
        }
        const { pid, actuallyResumed, recoveryInputSent } = outcome;
        logger.info('Auto-respawn successful', { instanceId, pid, resumed: actuallyResumed });

        if (recoveryInputSent) {
          if (instance.status === 'respawning') {
            this.deps.transitionState(instance, 'busy');
          }
        } else {
          this.deps.transitionState(instance, 'idle');
          this.deps.onToolStateChange?.(instanceId, 'idle');
        }
        instance.lastActivity = Date.now();

        const message = {
          id: generateId(),
          type: 'system' as const,
          content: actuallyResumed
            ? 'Session reconnected automatically'
            : 'Session restarted automatically (resume failed)',
          timestamp: Date.now(),
          metadata: { autoRespawn: true, ...(actuallyResumed ? {} : { resumeFailed: true }) },
        };
        this.emitRecoverySafeOutput(instance, message);

        instance.lastRespawnAt = Date.now();
        this.deps.queueUpdate(
          instanceId,
          instance.status,
          instance.contextUsage,
          undefined,
          undefined,
          undefined,
          undefined,
          this.recoverySafeSessionState(instance, {
            providerSessionId: instance.providerSessionId,
            restartEpoch: instance.restartEpoch,
            recoveryMethod: instance.recoveryMethod,
            archivedUpToMessageId: instance.archivedUpToMessageId,
            historyThreadId: instance.historyThreadId,
          }),
          undefined,
          undefined,
          null, // clear waitReason — auto-respawn complete
        );
      } catch (error) {
        if (this.shouldAbortRespawn(instanceId, instance)) {
          const currentAdapter = this.deps.getAdapter(instanceId);
          if (currentAdapter) {
            await this.cleanupAbortedRespawnAdapter(instanceId, instance, currentAdapter, 'auto-respawn error after cancellation');
          }
          return;
        }

        const safeError = redactRecoveryError(instance, error);
        logger.error('Auto-respawn failed', safeError, { instanceId });
        this.deps.transitionState(instance, 'error');
        instance.processId = null;
        instance.recoveryMethod = 'failed';
        this.deps.queueUpdate(
          instanceId,
          'error',
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          this.recoverySafeSessionState(instance, {
            providerSessionId: instance.providerSessionId,
            restartEpoch: instance.restartEpoch,
            recoveryMethod: instance.recoveryMethod,
            archivedUpToMessageId: instance.archivedUpToMessageId,
            historyThreadId: instance.historyThreadId,
          }),
          undefined,
          undefined,
          null, // clear waitReason — error terminal state
        );
        // WS7 Phase B: the recovery ladder has fully exhausted — offer a
        // provider failover before the instance stays a dead corpse.
        // Fail-soft: never let it perturb the terminal error path.
        try {
          this.deps.onRecoveryLadderExhausted?.(instanceId, safeError);
        } catch {
          // best-effort
        }
        throw safeError;
      }
    } finally {
      release();
    }
  }
}
