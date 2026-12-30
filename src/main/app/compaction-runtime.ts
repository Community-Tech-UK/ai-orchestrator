import { prepareRestartCompaction } from '../context/restart-compaction';
import { CompactionInputBudgetError } from '../context/compaction-summary-fit';
import type { ContinuityStats } from '../context/compaction-continuity';
import { activeMessagesOf } from '../context/compaction-tail';
import {
  getCompactionCoordinator,
  type CompactionResult,
  type ContextPolicyEvent,
} from '../context/compaction-coordinator';
import { getContextEngine } from '../context/context-engine';
import { loadAuthenticatedEvidencePreviews } from '../context/compaction-evidence-preview';
import { buildCompactionDecisionLogLines } from '../context/compaction-decision-log';
import { getCompleteInstanceMessages } from '../history/complete-instance-messages';
import { isOrchestratorToolsBridgeAvailable } from '../mcp/orchestrator-tools-mcp-config';
import { getOrchestratorToolsRpcSocketPath } from '../mcp/orchestrator-tools-rpc-server';
import { projectSessionTranscript } from '../session/session-transcript-view';
import { resolveAioMcpCliPath } from '../util/aio-mcp-cli-path';
import type { ProviderContextCapabilities } from '@contracts/types/context-evidence';
import { getSettingsManager } from '../core/config/settings-manager';
import { getHookManager } from '../hooks/hook-manager';
import { getLogger } from '../logging/logger';
import { getRLMDatabase } from '../persistence/rlm-database';
import {
  recordCompactionMarker,
  type RecordCompactionMarkerParams,
} from '../persistence/rlm/rlm-compaction-markers';
import { getCheckpointManager } from '../session/checkpoint-manager';
import { CheckpointType } from '../../shared/types/error-recovery.types';
import type { InstanceManager } from '../instance/instance-manager';
import { getActiveMailWait } from '../instance/instance-continuation-runtime';
import { internalInputMetadata } from '../instance/internal-input-provenance';
import type { WindowManager } from '../window-manager';
import type { ContextUsage, Instance } from '../../shared/types/instance.types';
import type { CompactionBoundaryOptions } from '../../shared/types/compaction-preview.types';
import { POST_COMPACTION_ESTIMATE_SOURCE } from '../../shared/utils/context-occupancy';
import type { CompactionExecutionOptions } from '../context/compaction-execution-options';
import { getConversationLedgerService } from '../conversation-ledger';
import {
  ProviderContextActionExecutor,
  type ProviderContextActionHandlerResult,
  type ProviderContextExecutableAction,
} from '../context-evidence/provider-context-action-executor';

const logger = getLogger('CompactionRuntime');

/** Transcript record of a context-policy steer; the instruction itself goes to the agent as developer input. */
export const CONTEXT_POLICY_STEER_NOTICE =
  'Harness context policy: context usage is high, so Harness told the agent to wrap up broad exploration '
  + 'for the current turn and then continue your task. This was an automated instruction, not a message from you.';

/**
 * Checkpoint created by `applyCompaction()` (WS-B7) just before triggering
 * this instance's compaction, consumed (and attached to the compaction
 * boundary message) by the `compaction-completed` listener below. Cleared
 * defensively by `applyCompaction()` itself in case no event fires (e.g. the
 * "already in progress" early return).
 */
const pendingManualCheckpoints = new Map<string, string>();
const pendingRestartStats = new Map<string, { continuityStats: ContinuityStats; restartArchiveId?: string; previousProviderSessionId?: string }>();
const pendingNativeUsage = new Map<string, { previousUsage?: ContextUsage; newUsage?: ContextUsage }>();

interface NativeCompactionAdapter {
  compactContext?: (options?: { userInitiated?: boolean }) => Promise<boolean>;
  getTurnCompaction?: () => { count: number; preTokens?: number; postTokens?: number };
  /**
   * True once this adapter has proven, within its own lifetime, that the
   * connected provider build accepts a compact RPC but never confirms it
   * (LT-017's per-adapter sticky flag). Read immediately after a failed
   * `compactContext()` call so the coordinator-level record (LT-045, which
   * survives an adapter respawn) can distinguish "confirmed unsupported"
   * from an ordinary transient failure.
   */
  nativeCompactionKnownUnsupported?: () => boolean;
  getContextCapabilities?: () => ProviderContextCapabilities;
  executeContextAction?: (
    action: ProviderContextExecutableAction,
  ) => Promise<ProviderContextActionHandlerResult>;
  setContextActionProofRecorder?: (
    recorder: ((
      action: string,
      stage: 'requested' | 'acknowledged' | 'observed',
    ) => void) | null,
  ) => void;
  getRuntimeSnapshot?: () => { turnPhase?: string; activeTurnId?: string | null };
  getContextOuterSendId?: () => string | null;
}

/** Same live-turn test as session admission: any phase between turn start and settle. */
function hasLiveProviderTurn(adapter: NativeCompactionAdapter | undefined): boolean {
  const snapshot = adapter?.getRuntimeSnapshot?.();
  return Boolean(snapshot?.activeTurnId)
    || snapshot?.turnPhase === 'starting'
    || snapshot?.turnPhase === 'running'
    || snapshot?.turnPhase === 'interrupting';
}

type CompactionMarkerRecorder = (params: RecordCompactionMarkerParams) => string | null | undefined;

/** Provider boundary samples replace stale occupancy; absent/invalid samples stay unknown. */
function nativeBoundaryUsage(tokens: number | undefined, baseline: ContextUsage | undefined): ContextUsage | undefined {
  if (typeof tokens !== 'number' || !Number.isFinite(tokens) || tokens < 0
    || !baseline || !Number.isFinite(baseline.total) || baseline.total <= 0) return undefined;
  return {
    used: tokens, total: baseline.total, percentage: Math.min(100, tokens / baseline.total * 100),
    occupancyReported: true, source: 'provider-compact-boundary', isEstimated: false,
    ...(baseline.cumulativeTokens !== undefined ? { cumulativeTokens: baseline.cumulativeTokens } : {}),
    ...(baseline.costEstimate !== undefined ? { costEstimate: baseline.costEstimate } : {}),
  };
}

let compactionMarkerRecorder: CompactionMarkerRecorder = recordCompactionMarkerToRlm;

export function setCompactionMarkerRecorderForTesting(
  recorder: CompactionMarkerRecorder | null,
): void {
  compactionMarkerRecorder = recorder ?? recordCompactionMarkerToRlm;
}

/**
 * Phase 5 (A11 part 1b): the `<context_recovery>` pointer for the continuity
 * package, built only for sessions that really have the orchestrator-tools
 * bridge (`read_session`) at spawn — local placement, an injection-capable
 * provider, and the aio-mcp binary plus RPC socket present. Remote sessions and
 * anything in doubt get no block and no look-up sentence, so the package never
 * names a tool the model cannot call.
 */
async function getContextRecoveryMessageCount(
  instance: Instance,
): Promise<number | undefined> {
  if (instance.executionLocation?.type === 'remote') return undefined;
  if (!isOrchestratorToolsBridgeAvailable(instance.provider, {
    resolveAioMcpCliPath,
    getSocketPath: getOrchestratorToolsRpcSocketPath,
  })) return undefined;
  try {
    const merged = await getCompleteInstanceMessages(instance);
    return projectSessionTranscript(merged, { view: 'messages', limit: 1 }).totalItems;
  } catch (error) {
    // The pointer is an enhancement: a failed transcript read must never abort
    // the compaction itself, so the package simply omits the pointer.
    logger.warn('Context recovery pointer unavailable', {
      instanceId: instance.id,
      error: error instanceof Error ? error.message : String(error),
    });
    return undefined;
  }
}

function buildPostCompactionUsage(previousUsage: ContextUsage): ContextUsage {
  // No fresh occupancy came back. Keep the last real reading as an estimate for display
  // rather than presenting a fabricated 0% (LT-681); `isOccupancyPressureReading` keeps
  // every decision from acting on it until a measured reply arrives.
  return {
    used: previousUsage.used,
    total: previousUsage.total,
    percentage: previousUsage.percentage,
    ...(previousUsage.cumulativeTokens !== undefined
      ? { cumulativeTokens: previousUsage.cumulativeTokens }
      : {}),
    ...(previousUsage.costEstimate !== undefined
      ? { costEstimate: previousUsage.costEstimate }
      : {}),
    // LT-018: a post-compaction `used: 0` is a real measurement — the context
    // genuinely was reset — so occupancy stays *reported* if it was before.
    // Dropping the flag here would blank the ring to "no data" after every
    // compaction on providers that do report occupancy.
    ...(previousUsage.occupancyReported ? { occupancyReported: true } : {}),
    // LT-034: compaction does not change what the provider is capable of
    // reporting, so an aggregate-only session is still aggregate-only
    // afterwards. This function rebuilds the object field by field — the same
    // shape that silently dropped `occupancyReported` and would have regressed
    // LT-018 — so the flag has to be carried explicitly here too.
    ...(previousUsage.occupancyIsAggregate ? { occupancyIsAggregate: true } : {}),
    source: POST_COMPACTION_ESTIMATE_SOURCE,
    isEstimated: true,
  };
}

function recordCompactionMarkerToRlm(params: RecordCompactionMarkerParams): string | null {
  try {
    return recordCompactionMarker(getRLMDatabase().getRawDb(), params);
  } catch (error) {
    logger.warn('Failed to record compaction marker', {
      instanceId: params.instanceId,
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

function recordCompactionBoundary(
  instanceId: string,
  instance: Instance,
  result: CompactionResult,
  restartMetadata?: Record<string, unknown>,
): string | null {
  const createdAt = Date.now();
  return compactionMarkerRecorder({
    instanceId,
    threadId: instance.providerSessionId || instance.sessionId || null,
    projectKey: instance.workingDirectory,
    method: result.method,
    createdAt,
    utilizationBefore: result.previousUsage?.percentage ?? null,
    utilizationAfter: result.newUsage?.percentage ?? null,
    ledgerAnchor: createdAt,
    metadata: {
      previousUsage: result.previousUsage ?? null,
      newUsage: result.newUsage ?? null,
      ...restartMetadata,
    },
  }) ?? null;
}

export function recordProviderThreadCompactionMarker(params: {
  instanceId: string;
  instance?: Instance | null;
  provider?: string;
  sessionId?: string;
  messageId?: string;
  createdAt?: number;
  messageMetadata?: Record<string, unknown>;
}): string | null {
  const createdAt = params.createdAt ?? Date.now();
  const usage = params.instance?.contextUsage;
  getCompactionCoordinator().recordObservedCompaction(
    params.instanceId,
    usage?.cumulativeTokens ?? 0,
  );
  return compactionMarkerRecorder({
    instanceId: params.instanceId,
    threadId: params.sessionId || params.instance?.providerSessionId || params.instance?.sessionId || null,
    projectKey: params.instance?.workingDirectory ?? null,
    method: 'self-managed',
    createdAt,
    utilizationBefore: null,
    utilizationAfter: usage?.percentage ?? null,
    ledgerAnchor: createdAt,
    metadata: {
      source: 'provider-thread-compacted',
      provider: params.provider ?? params.instance?.provider ?? null,
      messageId: params.messageId ?? null,
      contextUsage: usage ?? null,
      messageMetadata: params.messageMetadata ?? null,
    },
  }) ?? null;
}

export function setupCompactionCoordinator(
  instanceManager: InstanceManager,
  windowManager: WindowManager,
): void {
  const coordinator = getCompactionCoordinator();

  // Cost-cap compaction trigger (claude2_todo #34b): apply the current setting
  // and keep it live across changes. Default 0 = disabled.
  const settings = getSettingsManager();
  const applyCumulativeTrigger = () => {
    try {
      coordinator.setCumulativeTokenTrigger(settings.get('cumulativeTokenCompactionTrigger') ?? 0);
    } catch (error) {
      logger.warn('Failed to apply cumulative-token compaction trigger setting', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };
  applyCumulativeTrigger();
  settings.on('setting-changed', applyCumulativeTrigger);

  coordinator.configure({
    getContextCapabilities: (instanceId: string) => {
      const adapter = instanceManager.getAdapter(instanceId) as NativeCompactionAdapter | undefined;
      return adapter?.getContextCapabilities?.() ?? null;
    },
    getContextEvidenceMode: (instanceId: string) => (
      instanceManager.getInstance(instanceId)?.contextEvidence?.mode ?? 'off'
    ),
    getProviderActionExecutor: (instanceId: string) => {
      const adapter = instanceManager.getAdapter(instanceId) as NativeCompactionAdapter | undefined;
      adapter?.setContextActionProofRecorder?.((action, stage) => {
        coordinator.recordProviderActionProof(instanceId, action, stage);
      });
      const handlers: ConstructorParameters<typeof ProviderContextActionExecutor>[0] = {
        'rebuild-working-set': async () => {
          if (!(await coordinator.compactInstance(instanceId)).success) {
            throw new Error('CONTEXT_REBUILD_PROOF_UNAVAILABLE');
          }
          return { proof: 'observed' };
        },
      };
      if (adapter?.compactContext) {
        handlers['native-compaction'] = async () => {
          if (!await adapter.compactContext!()) {
            throw new Error('NATIVE_COMPACTION_PROOF_UNAVAILABLE');
          }
          return { proof: 'observed' };
        };
      }
      if (adapter?.executeContextAction) {
        const execute = async (action: ProviderContextExecutableAction) => {
          const result = await adapter.executeContextAction!(action);
          if (result.proof === 'none' && !result.skipped) throw new Error('PROVIDER_ACTION_PROOF_UNAVAILABLE');
          return result;
        };
        handlers['controlled-interrupt'] = () => execute('controlled-interrupt');
        handlers['controlled-recovery'] = () => execute('controlled-recovery');
        handlers['same-thread-continuation'] = () => execute('same-thread-continuation');
        handlers['steer-turn'] = async () => {
          const result = await execute('steer-turn');
          // LT-657: the steer travels as a developer-role instruction the
          // transcript never shows, so record that Harness (not the user) sent it.
          if (result.proof === 'acknowledged') {
            instanceManager.emitSystemMessage(instanceId, CONTEXT_POLICY_STEER_NOTICE, {
              internalInput: internalInputMetadata('context-policy'),
            });
          }
          return result;
        };
      }
      return new ProviderContextActionExecutor(handlers);
    },
    getAtSafeProviderBoundary: (instanceId: string) => {
      const adapter = instanceManager.getAdapter(instanceId) as NativeCompactionAdapter | undefined;
      return adapter?.getRuntimeSnapshot?.()?.turnPhase === 'idle';
    },
    getOuterSendId: (instanceId: string) => {
      const adapter = instanceManager.getAdapter(instanceId) as NativeCompactionAdapter | undefined;
      return adapter?.getContextOuterSendId?.() ?? null;
    },
    isTurnActive: (instanceId: string) => (
      hasLiveProviderTurn(instanceManager.getAdapter(instanceId) as NativeCompactionAdapter | undefined)
    ),
    recordPolicyEvent: async (event: ContextPolicyEvent) => {
      const instance = instanceManager.getInstance(event.instanceId);
      const conversationId = instance?.contextEvidence?.conversationId;
      if (!conversationId) return;
      await getConversationLedgerService().recordContextEvidenceEvent({
        conversationId,
        provider: instance.provider,
        eventKind: `context-policy-${event.eventKind}`,
        recoveryEpoch: event.recoveryEpoch,
        thresholdCode: event.thresholdCode ?? null,
        actionCode: event.actionCode ?? null,
        proofStage: event.proofStage ?? null,
        occupancyUsed: event.occupancyUsed ?? null,
        occupancyTotal: event.occupancyTotal ?? null,
        cumulativeTokens: event.cumulativeTokens ?? null,
        outputBytes: event.outputBytes,
        providerRequestCount: event.providerRequestCount,
        newEvidenceCount: event.newEvidenceCount,
        newFindingCount: event.newFindingCount,
        failureCode: event.failureCode ?? null,
        createdAt: event.createdAt,
      });
    },
    nativeCompact: async (instanceId: string, options?: CompactionBoundaryOptions) => {
      // The adapter's own native compaction has no boundary hook — WS-B7's
      // "keep latest N exchanges" control only applies to the AIO-managed
      // restart-with-summary path below. `previewCompaction()` labels this
      // provider `adapter-self-managed` and says so honestly.
      const adapter = instanceManager.getAdapter(instanceId) as NativeCompactionAdapter | undefined;
      pendingNativeUsage.delete(instanceId);
      if (!adapter || typeof adapter.compactContext !== 'function') {
        // Raw /compact belongs to the version-gated resident Claude adapter.
        // Providers without a confirmed native hook use restart-with-summary.
        return false;
      }

      // LT-045: a prior compaction for this same AIO instance already proved
      // the connected provider build never confirms native compaction. That
      // proof was recorded on the coordinator (which survives an adapter
      // respawn) precisely because the adapter's own per-attempt sticky flag
      // (LT-017) does not — restart-with-summary replaces the adapter
      // wholesale, so without this check every single manual compaction paid
      // the full confirmation-timeout wait again, not just the first.
      if (coordinator.isNativeCompactionProvenUnsupported(instanceId)) {
        logger.info('Skipping native compaction — already proven unsupported this session', { instanceId });
        return false;
      }

      try {
        const baseline = instanceManager.getInstance(instanceId)?.contextUsage;
        // Only a person asking (Step 7 item 5) tells the adapter its summary helper is not capped.
        const result = await (options?.trigger === 'manual'
          ? adapter.compactContext({ userInitiated: true })
          : adapter.compactContext());
        const boundary = result ? adapter.getTurnCompaction?.() : undefined;
        if (boundary && boundary.count > 0) pendingNativeUsage.set(instanceId, {
          previousUsage: nativeBoundaryUsage(boundary.preTokens, baseline),
          newUsage: nativeBoundaryUsage(boundary.postTokens, baseline),
        });
        if (!result && adapter.nativeCompactionKnownUnsupported?.()) {
          coordinator.recordNativeCompactionProvenUnsupported(instanceId);
        }
        return result;
      } catch (error) {
        logger.warn('Native compaction strategy failed', {
          instanceId,
          error: error instanceof Error ? error.message : String(error),
        });
        return false;
      }
    },
    supportsNativeCompaction: (instanceId: string) => {
      const capabilities = instanceManager.getAdapterRuntimeCapabilities(instanceId);
      return capabilities?.supportsNativeCompaction ?? false;
    },
    selfManagesAutoCompaction: (instanceId: string) => {
      const capabilities = instanceManager.getAdapterRuntimeCapabilities(instanceId);
      return capabilities?.selfManagedAutoCompaction === true;
    },
    restartCompact: async (instanceId: string, options?: CompactionExecutionOptions) => {
      try {
        const instance = instanceManager.getInstance(instanceId);
        if (!instance) return false;
        const owner = options?.recoveryOwner;
        owner?.assertCurrent();
        const evidencePreviews = await loadAuthenticatedEvidencePreviews(instance);
        owner?.assertCurrent();
        const prepared = await prepareRestartCompaction(instance, {
          keepLatestExchanges: options?.trigger === 'overflow' ? 0 : options?.keepLatestExchanges,
          resumeTurn: options?.resumeTurn,
          recoveryMessageCount: await getContextRecoveryMessageCount(instance),
          evidence: evidencePreviews.length
            ? evidencePreviews.map(preview => preview.preview).join('\n\n')
            : '',
          decisions: buildCompactionDecisionLogLines(instanceId, activeMessagesOf(instance)).join('\n'),
          // The helper's daily limit never refuses a summary the person asked for (Step 7 item 5).
          userInitiated: options?.trigger === 'manual',
        });
        const previousProviderSessionId = instance.sessionId;
        owner?.assertBeforeRestart();
        const previousThreadId = instance.historyThreadId;
        let restartArchiveId: string | undefined;
        try {
          restartArchiveId = owner
            ? await instanceManager.restartFreshInstance(instanceId, owner.assertBeforeRestart)
            : await instanceManager.restartFreshInstance(instanceId);
        } finally {
          // The same work carries on under a new lasting id, even if the restart failed after giving it one.
          getActiveMailWait()?.conversationMoved(previousThreadId, instance.historyThreadId);
        }
        owner?.assertCurrent();
        let providerInputDelivered = false;
        await instanceManager.sendInput(instanceId, prepared.text, options?.resumeTurn?.attachments,
          { automatedInput: true, internalSource: options?.trigger === 'overflow'
            ? options.resumeTurn?.internalSource ?? 'compaction-continuity'
            : 'compaction-continuity',
          ...(owner ? {
            // A signal also defers the package's requestCount/transcript commit until admission.
            signal: owner.signal ?? new AbortController().signal,
            beforeProviderDispatch: owner.assertProviderDispatchCurrent,
            assertProviderDispatchCurrent: owner.assertProviderDispatchCurrent,
          } : {}),
          onProviderInputDelivered: () => { providerInputDelivered = true; } });
        pendingRestartStats.set(instanceId, { continuityStats: prepared.stats, restartArchiveId, previousProviderSessionId });
        logger.info('restart-with-summary compaction completed', { instanceId, ...prepared.stats });
        return { success: true, resumeDelivered: Boolean(options?.resumeTurn) && providerInputDelivered };
      } catch (error) {
        pendingRestartStats.delete(instanceId);
        if (error instanceof CompactionInputBudgetError) {
          coordinator.emit('compaction-refused', { instanceId, error: error.message });
        }
        logger.error('Restart-with-summary compaction failed', error instanceof Error ? error : undefined);
        return false;
      }
    },
  });

  coordinator.on('context-warning', (payload) => {
    windowManager.sendToRenderer('context:warning', payload);
  });

  coordinator.on('compaction-started', (payload) => {
    windowManager.sendToRenderer('instance:compact-status', {
      ...payload,
      status: 'started',
    });
  });

  coordinator.on('compaction-completed', (payload) => {
    const { instanceId, result } = payload;
    // WS-B7: consume this instance's pre-compaction checkpoint (if
    // `applyCompaction()` created one) regardless of outcome, so a failed
    // compaction never leaves a stale entry behind.
    const checkpointId = pendingManualCheckpoints.get(instanceId) ?? null;
    pendingManualCheckpoints.delete(instanceId);
    const restartStats = pendingRestartStats.get(instanceId);
    pendingRestartStats.delete(instanceId);
    const nativeUsage = pendingNativeUsage.get(instanceId);
    pendingNativeUsage.delete(instanceId);

    if (result.success) {
      const instance = instanceManager.getInstance(instanceId);
      if (instance) {
        if (result.method === 'native' && nativeUsage) {
          if (nativeUsage.previousUsage) result.previousUsage = nativeUsage.previousUsage;
          if (nativeUsage.newUsage) {
            result.newUsage = nativeUsage.newUsage;
            instance.contextUsage = nativeUsage.newUsage;
            coordinator.onContextUpdate(instanceId, nativeUsage.newUsage);
            instanceManager.updateInstanceStatus(instanceId, instance.status, { reason: 'context-compacted', method: result.method });
          }
        }
        if (!result.newUsage && result.previousUsage) {
          result.newUsage = buildPostCompactionUsage(result.previousUsage);
          instance.contextUsage = result.newUsage;
          instanceManager.updateInstanceStatus(instanceId, instance.status, {
            reason: 'context-compacted',
            method: result.method,
          });
        }

        const markerId = recordCompactionBoundary(instanceId, instance, result, restartStats);
        const boundaryMessage = {
          id: crypto.randomUUID(),
          timestamp: Date.now(),
          type: 'system' as const,
          content: '— Context compacted —',
          metadata: {
            isCompactionBoundary: true,
            method: result.method,
            previousUsage: result.previousUsage,
            newUsage: result.newUsage,
            ...restartStats,
            ...(markerId ? { compactionMarkerId: markerId } : {}),
            ...(checkpointId ? { checkpointId } : {}),
          },
        };
        instanceManager.emitOutputMessage(instanceId, boundaryMessage);
      }

      void getHookManager().triggerLifecycleHooks('PostCompact', {
        instanceId,
        sessionId: instance?.sessionId,
        workingDirectory: instance?.workingDirectory,
        compactionMethod: result.method,
        compactionSuccess: true,
        previousContextUsage: result.previousUsage?.percentage,
      }).catch((error: unknown) => {
        logger.warn('PostCompact hook dispatch failed', {
          instanceId,
          error: error instanceof Error ? error.message : String(error),
        });
      });
    }

    // Recovery receipts and fallback diagnostics remain internal; this event
    // must match the strict public compaction-status contract.
    windowManager.sendToRenderer('instance:compact-status', {
      instanceId,
      status: 'completed',
      success: result.success,
      method: result.method,
      blocking: result.blocking,
      previousUsage: result.previousUsage,
      newUsage: result.newUsage,
      summary: result.summary,
      error: result.error,
    });
  });

  // A busy refusal fires no other event. Posting it here reaches the user however compaction was
  // asked for: Compact now, a composer /compact (COMMAND_EXECUTE), or /compact through sendInput.
  coordinator.on('compaction-refused', ({ instanceId, error }: { instanceId: string; error: string }) => {
    instanceManager.emitOutputMessage(instanceId, {
      id: crypto.randomUUID(),
      timestamp: Date.now(),
      type: 'system',
      content: error,
      metadata: { compactionRefused: true },
    });
  });

  coordinator.on('compaction-error', (payload) => {
    pendingNativeUsage.delete(payload.instanceId);
    pendingRestartStats.delete(payload.instanceId);
    windowManager.sendToRenderer('instance:compact-status', {
      ...payload,
      status: 'error',
    });
  });
}

/**
 * Manual compaction entry point (WS-B7): creates a labeled pre-compaction
 * checkpoint, then runs the existing compaction path with an optional
 * "keep latest N exchanges" boundary honored. Both the plain "Compact Now"
 * button and the boundary-aware preview dialog's Confirm route through this
 * — the only difference is whether `opts.keepLatestExchanges` is set.
 * Checkpoint creation failures are logged and swallowed; compaction still
 * proceeds (a missing checkpoint should never block manual compaction).
 */
export async function applyCompaction(
  instanceManager: InstanceManager,
  instanceId: string,
  opts?: CompactionBoundaryOptions,
): Promise<CompactionResult> {
  const label = opts?.keepLatestExchanges !== undefined
    ? `Before manual compaction (keep latest ${opts.keepLatestExchanges} exchange${opts.keepLatestExchanges === 1 ? '' : 's'})`
    : 'Before manual compaction';

  let checkpointId: string | null = null;
  // A running turn makes compactInstance() refuse as busy, so do not leave an unused checkpoint behind.
  if (!hasLiveProviderTurn(instanceManager.getAdapter(instanceId) as NativeCompactionAdapter | undefined)) {
    try {
      const checkpoint = await getCheckpointManager().createCheckpoint(instanceId, CheckpointType.MANUAL, label);
      checkpointId = checkpoint?.id ?? null;
    } catch (error) {
      logger.warn('Failed to create pre-compaction checkpoint', {
        instanceId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  if (checkpointId) pendingManualCheckpoints.set(instanceId, checkpointId);

  try {
    // Compact now and the boundary dialog's Confirm are explicit user actions: typed, never inferred.
    return await getContextEngine().compactInstance(instanceId, { ...opts, trigger: 'manual' });
  } finally {
    // Defensive: the `compaction-completed` listener normally consumes this
    // entry synchronously before `compactInstance()` resolves, but an early
    // "already in progress" return never emits that event at all.
    pendingManualCheckpoints.delete(instanceId);
  }
}
