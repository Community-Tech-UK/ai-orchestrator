import type { InstanceInputContextDeliveredEvent } from '../../shared/types/input-context-delivery.types';
import { isAutomationAttentionStatus } from '../../shared/types/instance-status-policy';
import { isThrowawayChat } from '../../shared/utils/throwaway-chat';
import { machineSessionReasonOf } from '../../shared/utils/machine-session';
import { memberProfileIdOf } from '../../shared/utils/mobile-profile-stamp';
import { isOperatorSession } from '../mobile-gateway/mobile-gateway-session-visibility';
import { sessionHostsActiveLoop } from '../orchestration/session-hosts-active-loop';
import { applyInputContextDelivery } from '../../shared/utils/input-context-delivery';
import { getOutputStorageManager } from '../memory/output-storage';
import { forwardCrossModelReviewEvents } from './cross-model-review-event-forwarding';
import { attachReviewStalenessAbort } from '../orchestration/review-staleness-abort';
import { registerCleanup } from '../util/cleanup-registry';
import { isOccupancyPressureReading } from '../../shared/utils/context-occupancy';
import { getContextEngine } from '../context/context-engine';
import { evaluateContextWindowGuard } from '../context/context-window-guard';
import { getCrossModelReviewService } from '../orchestration/cross-model-review-service';
import { getDebateCoordinator } from '../orchestration/debate-coordinator';
import { getDoomLoopDetector } from '../orchestration/doom-loop-detector';
import { shouldTellUserAboutToolLoop, toolLoopNotice, toolLoopTranscriptNotice } from '../orchestration/tool-loop-notice';
import { willAutoInterruptToolLoop } from '../instance/instance-tool-loop-wiring';
import { getNotificationService } from '../notifications/notification-service';
import { getSettingsManager } from '../core/config/settings-manager';
import type { UserActionRequest } from '../orchestration/orchestration-handler';
import { getOrchestrationActivityBridge } from '../orchestration/orchestration-activity-bridge';
import { getMultiVerifyCoordinator } from '../orchestration/multi-verify-coordinator';
import { getLogger } from '../logging/logger';
import { textDiagnostic } from '../logging/source-diagnostics';
import { getMemoryMonitor } from '../memory/memory-monitor';
import { getRemoteObserverServer } from '../remote/observer-server';
import { getRepoJobService } from '../repo-jobs';
import { getGovernedProposalStore } from '../memory/governed-proposal-store';
import { bindInboxChangeForwarding } from './inbox-change-forwarding';
import {
  getSessionContinuityManager,
} from '../session/session-continuity';
import {
  outputMessageToContinuityEntry,
  providerRuntimeEnvelopeToContinuityEntry,
} from '../session/continuity-message-projection';
import { ContinuityToolEntryMerger } from '../session/continuity-tool-entry-merger';
import {
  getAppStore,
  setGlobalState,
} from '../state';
import { getLoadBalancer } from '../process/load-balancer';
import { getWorkflowManager } from '../workflows/workflow-manager';
import { toOutputMessageFromProviderEnvelope } from '../providers/provider-output-event';
import { recordProviderRuntimeEventSpan } from '../observability/otel-spans';
import { getProviderRuntimeTraceSink } from '../observability/provider-runtime-trace-sink';
import { createContinuityForwardingQueue } from './continuity-forwarding-queue';
import { setupInstanceTranscriptReplayForwarding } from './instance-transcript-replay-forwarding';
import { recordProviderThreadCompactionMarker } from './compaction-runtime';
import type { StatelessExecProviderPredicate } from './stateless-exec-provider';
import { IPC_CHANNELS } from '@contracts/channels';
import { ProviderRuntimeEventEnvelopeSchema } from '@contracts/schemas/provider-runtime-events';
import { isFastModeUnavailableNotice } from '../instance/lifecycle/fast-mode-notice';
import type { InstanceManager } from '../instance/instance-manager';
import type { WindowManager } from '../window-manager';
import type { Instance, InstanceStatus, OutputMessage, ContextUsage } from '../../shared/types/instance.types';
import type { ProviderRuntimeEventEnvelope } from '@contracts/types/provider-runtime-events';
import {
  buildProviderCompactionStatusEvent,
  ProviderCompactionLifecycleRecorder,
} from './provider-compaction-lifecycle';
import { ProviderCompactionUsageTracker } from './provider-compaction-usage';
import { routeFinishedNotice } from '../session-watcher/watcher-notices';
import { broadcastSettingsChanged } from '../ipc/handlers/settings-broadcast';
import type { SavedModelSettingChange } from '../instance/lifecycle/saved-model-repair';

const logger = getLogger('InstanceEventForwarding');

export interface InstanceEventForwardingOptions {
  instanceManager: InstanceManager;
  windowManager: WindowManager;
  /** See `stateless-exec-provider.ts`; `instanceId` lets Codex be judged by its live mode. */
  isStatelessExecProvider: StatelessExecProviderPredicate;
  getNodeLatencyForInstance: (instanceId: string) => number | undefined;
}

function isProviderThreadCompactionMessage(message: OutputMessage): boolean {
  return message.metadata?.['threadCompacted'] === true;
}

function providerCompactionStatus(message: OutputMessage): 'started' | 'completed' | null {
  const status = message.metadata?.['providerCompaction'];
  return status === 'started' || status === 'completed' ? status : null;
}

const ACTIVE_STATUSES = new Set(['running', 'busy', 'waiting', 'waiting_for_input']);

export function setupInstanceEventForwarding(options: InstanceEventForwardingOptions): void {
  const { instanceManager, windowManager, isStatelessExecProvider, getNodeLatencyForInstance } = options;
  const observer = getRemoteObserverServer();
  const repoJobs = getRepoJobService();
  bindInboxChangeForwarding(getGovernedProposalStore(), repoJobs,
    (channel, event) => {
      if (channel === IPC_CHANNELS.MEMORY_REVIEW_CHANGED) windowManager.sendToRenderer(IPC_CHANNELS.MEMORY_REVIEW_CHANGED, event);
      if (channel === IPC_CHANNELS.REPO_JOB_CHANGED) windowManager.sendToRenderer(IPC_CHANNELS.REPO_JOB_CHANGED, event);
    },
    job => observer.publishRepoJob(job));
  const traceSink = getProviderRuntimeTraceSink();

  // Track previous statuses so we can detect active → idle transitions.
  const previousStatus = new Map<string, InstanceStatus>();
  const lastTokenOwnerEntryId = new Map<string, string>();
  const toolNamesByCallIdByInstance = new Map<string, Map<string, string>>();
  const providerCompactionUsage = new ProviderCompactionUsageTracker();
  const providerCompactionLifecycle = new ProviderCompactionLifecycleRecorder();
  const toolEntryMerger = new ContinuityToolEntryMerger();
  const resolvedRequests = new Set<string>();

  const continuityQueue = createContinuityForwardingQueue();
  setupInstanceTranscriptReplayForwarding({ instanceManager, windowManager, continuityQueue });

  instanceManager.on('instance:created', (instance) => {
    windowManager.sendToRenderer('instance:created', instance);
    observer.publishInstanceState({
      type: 'created',
      instanceId: instance.id,
      displayName: instance.displayName,
      status: instance.status,
    });
    if (instance.metadata?.reason !== 'crash-recovery') {
      try {
        void getSessionContinuityManager().startTracking(instanceManager.getInstance(instance.id) ?? instance).catch((error) => {
          logger.warn('Failed to start session tracking', {
            instanceId: instance.id,
            error: error instanceof Error ? error.message : String(error),
          });
        });
      } catch (error) {
        logger.warn('Failed to start session tracking', {
          instanceId: instance.id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  });

  instanceManager.on('instance:removed', (instanceId) => {
    windowManager.sendToRenderer('instance:removed', instanceId);
    getContextEngine().cleanupInstance(instanceId as string);
    getDoomLoopDetector().cleanupInstance(instanceId as string);
    getLoadBalancer().removeMetrics(instanceId as string);
    getWorkflowManager().cleanupInstance(instanceId as string);
    previousStatus.delete(instanceId as string);
    lastTokenOwnerEntryId.delete(instanceId as string);
    toolNamesByCallIdByInstance.delete(instanceId as string);
    providerCompactionUsage.forget(instanceId as string);
    providerCompactionLifecycle.forget(instanceId as string);
    toolEntryMerger.forget(instanceId as string);
    observer.publishInstanceState({
      type: 'removed',
      instanceId,
    });
    try {
      getSessionContinuityManager().stopTracking(instanceId as string, true);
    } catch (error) {
      logger.warn('Failed to stop session tracking', {
        instanceId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });

  instanceManager.on('instance:state-update', (update) => {
    windowManager.sendToRenderer('instance:state-update', update);
    observer.publishInstanceState(update as Record<string, unknown>);
  });

  // YOLO changes (applied toggle + queued/cancelled-while-busy) so the renderer
  // can sync the live mode and the pending affordance on the ⚡ button.
  instanceManager.on('instance:yolo-toggled', (payload) => {
    windowManager.sendToRenderer(IPC_CHANNELS.INSTANCE_YOLO_TOGGLED, payload);
  });

  // Fast-mode changes (user toggle confirmation + provider auto-revert) so the
  // renderer can sync the per-instance toggle and toast on unavailability.
  instanceManager.on('instance:fast-toggled', (payload) => {
    windowManager.sendToRenderer(IPC_CHANNELS.INSTANCE_FAST_TOGGLED, payload);
  });

  // A session start moved a saved model setting off a model its provider no longer offers. The Settings pages and
  // model pickers keep their own copy and save the whole map back, so they must take the new value.
  instanceManager.on('instance:saved-setting-changed', (change: SavedModelSettingChange) => {
    broadcastSettingsChanged(windowManager, change);
  });

  // Bookkeeping is separate from normal output: no new input, observation or mobile turn.
  instanceManager.on('instance:input-context-delivered', (delivery: InstanceInputContextDeliveredEvent) => {
    const instance = instanceManager.getInstance(delivery.instanceId);
    if (!instance) return;
    instance.outputBuffer = applyInputContextDelivery(instance.outputBuffer, delivery);
    instance.retainedPrompts = applyInputContextDelivery(instance.retainedPrompts ?? [], delivery);
    // Joins any in-flight overflow write before patching its existing disk record.
    void getOutputStorageManager().patchInputContextDelivery(delivery.instanceId, delivery).catch(error => {
      logger.warn('Unable to persist retrieved-note delivery metadata', { instanceId: delivery.instanceId,
        error: error instanceof Error ? error.message : String(error) });
    });
    continuityQueue.enqueue({ kind: 'patch', instanceId: delivery.instanceId, entryId: delivery.messageId,
      patch: { retrievedContextDeliveries: { [delivery.deliveryId]: delivery.tokens } } });
    windowManager.sendToRenderer(IPC_CHANNELS.INSTANCE_INPUT_CONTEXT_DELIVERED, delivery);
  });

  instanceManager.on('provider:normalized-event', (envelope: ProviderRuntimeEventEnvelope) => {
    const instance = instanceManager.getInstance(envelope.instanceId);
    let enrichedEnvelope: ProviderRuntimeEventEnvelope = envelope.model || !instance?.currentModel
      ? envelope
      : { ...envelope, model: instance.currentModel };

    let message = toOutputMessageFromProviderEnvelope(enrichedEnvelope);
    // LT-196: the tool-outcome record is miner-only. It carries no conversation
    // and must not be projected into the persisted continuity document, where
    // the role fallback would file it as an ordinary turn.
    if (message?.type === 'tool_outcome') return;
    if (message && isProviderThreadCompactionMessage(message)) {
      const usageBoundary = providerCompactionUsage.consumeBoundary(enrichedEnvelope.instanceId, enrichedEnvelope.adapterGeneration, instance?.contextUsage);
      const markerId = recordProviderThreadCompactionMarker({
        instanceId: enrichedEnvelope.instanceId,
        instance,
        provider: enrichedEnvelope.provider,
        sessionId: enrichedEnvelope.sessionId,
        messageId: message.id,
        createdAt: message.timestamp,
        messageMetadata: message.metadata,
      });
      if (markerId) {
        const metadata = {
          ...(enrichedEnvelope.event.kind === 'output' ? enrichedEnvelope.event.metadata : {}),
          compactionMarkerId: markerId,
          isCompactionBoundary: true,
          method: 'self-managed',
          ...usageBoundary,
        };
        enrichedEnvelope = {
          ...enrichedEnvelope,
          event: enrichedEnvelope.event.kind === 'output'
            ? { ...enrichedEnvelope.event, metadata }
            : enrichedEnvelope.event,
        };
        message = {
          ...message,
          metadata: {
            ...message.metadata,
            compactionMarkerId: markerId,
            isCompactionBoundary: true,
            method: 'self-managed',
            ...usageBoundary,
          },
        };
      }
    }

    // Defense (Fix B): validation must never kill the event path. A schema
    // mismatch is logged and the event still flows to renderer/trace/observer —
    // a strict `.parse()` here previously threw synchronously back into the
    // adapter's spawn() and destroyed the instance (remote pid=-1 regression).
    if (process.env['NODE_ENV'] !== 'production') {
      const validation = ProviderRuntimeEventEnvelopeSchema.safeParse(enrichedEnvelope);
      if (!validation.success) {
        logger.error('Provider runtime event failed schema validation (forwarding anyway)', undefined, {
          eventId: enrichedEnvelope.eventId,
          instanceId: enrichedEnvelope.instanceId,
          kind: enrichedEnvelope.event.kind,
          issues: validation.error.issues.map((issue) => ({
            path: issue.path.join('.'),
            message: issue.message,
          })),
        });
      }
    }

    // Lightweight OTel span only for diagnostic event kinds (error/complete/context/exit).
    // High-frequency output events route to the NDJSON trace sink instead.
    recordProviderRuntimeEventSpan(enrichedEnvelope);
    traceSink.enqueue(enrichedEnvelope);

    // Renderer IPC — the only synchronous operation in this hot path.
    windowManager.sendToRenderer(IPC_CHANNELS.PROVIDER_RUNTIME_EVENT, enrichedEnvelope);
    if (message) {
      const compactionStatus = providerCompactionStatus(message);
      if (compactionStatus) {
        if (compactionStatus === 'started') {
          providerCompactionUsage.started(enrichedEnvelope.instanceId, enrichedEnvelope.adapterGeneration, instance?.contextUsage);
        } else if (!isProviderThreadCompactionMessage(message)) {
          providerCompactionUsage.forget(enrichedEnvelope.instanceId);
        }
        providerCompactionLifecycle.record(enrichedEnvelope, message, compactionStatus);
        windowManager.sendToRenderer(
          IPC_CHANNELS.INSTANCE_COMPACT_STATUS,
          buildProviderCompactionStatusEvent(enrichedEnvelope.instanceId, message, compactionStatus),
        );
      }
    }

    if (instance) {
      const stateUpdate: Record<string, unknown> = {
        sessionId: instance.sessionId,
        historyThreadId: instance.historyThreadId,
        provider: instance.provider,
        displayName: instance.displayName,
        workingDirectory: instance.workingDirectory,
      };
      if (instance.currentModel) stateUpdate['modelId'] = instance.currentModel;
      continuityQueue.enqueue({
        kind: 'state', instanceId: envelope.instanceId, update: stateUpdate,
      });
    }

    let toolNamesByCallId = toolNamesByCallIdByInstance.get(envelope.instanceId);
    if (!toolNamesByCallId) {
      toolNamesByCallId = new Map<string, string>();
      toolNamesByCallIdByInstance.set(envelope.instanceId, toolNamesByCallId);
    }
    const continuityEntry = message
      ? outputMessageToContinuityEntry(message, toolNamesByCallId)
      : providerRuntimeEnvelopeToContinuityEntry(enrichedEnvelope, toolNamesByCallId);
    if (continuityEntry && (
      continuityEntry.role === 'user'
      || continuityEntry.role === 'assistant'
      || continuityEntry.role === 'system'
      || continuityEntry.role === 'tool'
    )) {
      // The raw tool event and the visible tool message describe the same call.
      // Scoped by adapter generation: a respawned adapter may reuse call ids.
      const decision = toolEntryMerger.merge(
        `${envelope.instanceId}:${enrichedEnvelope.adapterGeneration ?? 0}`,
        continuityEntry,
        message !== null,
      );
      if (decision.kind === 'add') {
        continuityQueue.enqueue({ kind: 'entry', instanceId: envelope.instanceId, entry: decision.entry });
      } else if (decision.kind === 'patch') {
        continuityQueue.enqueue({
          kind: 'patch', instanceId: envelope.instanceId, entryId: decision.entryId,
          patch: decision.patch, fallback: decision.entry,
        });
      }
      if (continuityEntry.role === 'assistant') {
        lastTokenOwnerEntryId.set(envelope.instanceId, decision.entryId);
      }
    }

    if (enrichedEnvelope.event.kind === 'complete') {
      const event = enrichedEnvelope.event;
      const entryId = lastTokenOwnerEntryId.get(envelope.instanceId);
      lastTokenOwnerEntryId.delete(envelope.instanceId);
      if (entryId) {
        const tokenUsage = {
          ...(event.inputTokens === undefined ? {} : { input: event.inputTokens }),
          ...(event.outputTokens === undefined ? {} : { output: event.outputTokens }),
          ...(event.cacheReadTokens === undefined ? {} : { cacheRead: event.cacheReadTokens }),
          ...(event.cacheWriteTokens === undefined ? {} : { cacheWrite: event.cacheWriteTokens }),
          ...(event.reasoningTokens === undefined ? {} : { reasoning: event.reasoningTokens }),
          ...(event.tokensUsed === undefined ? {} : { total: event.tokensUsed }),
        };
        continuityQueue.enqueue({
          kind: 'patch',
          instanceId: envelope.instanceId,
          entryId,
          patch: {
            ...(event.tokensUsed === undefined ? {} : { tokens: event.tokensUsed }),
            ...(Object.keys(tokenUsage).length === 0 ? {} : { tokenUsage }),
          },
        });
      }
      if (enrichedEnvelope.provider === 'opencode') {
        const epoch = getSessionContinuityManager().captureConversationCheckpoint(envelope.instanceId);
        continuityQueue.enqueue({ kind: 'checkpoint', instanceId: envelope.instanceId, epoch });
      }
    }

    if (!message) return;

    // Auto-revert: when the provider reports fast mode is unavailable (no paid
    // tier / ineligible plan), flip the stored preference off without restarting
    // (the session already ran without it). The notice itself stays in the
    // transcript, surfacing the reason to the user.
    if (instance?.fastMode && isFastModeUnavailableNotice(message.content)) {
      void instanceManager
        .setFastMode(enrichedEnvelope.instanceId, false, { restart: false, reason: 'unavailable' })
        .catch((error) => {
          logger.warn('Failed to auto-revert fast mode after unavailable notice', {
            instanceId: enrichedEnvelope.instanceId,
            error: error instanceof Error ? error.message : String(error),
          });
        });
    }

    observer.publishInstanceOutput(enrichedEnvelope.instanceId, message);

  });

  instanceManager.on('instance:batch-update', (updates) => {
    windowManager.sendToRenderer('instance:batch-update', updates);
    observer.publishInstanceState({
      type: 'batch-update',
      ...(updates as Record<string, unknown>),
    });

    const data = updates as {
      updates?: {
        instanceId: string;
        status?: string;
        // LT-018: the full ContextUsage, not a narrowed local subset — a subset
        // invites a future field-by-field rebuild that drops `occupancyReported`.
        contextUsage?: ContextUsage;
      }[];
    };
    if (data.updates) {
      const contextEngine = getContextEngine();
      for (const update of data.updates) {
        if (update.contextUsage) {
          const instance = instanceManager.getInstance(update.instanceId);
          if (isStatelessExecProvider(instance?.provider, update.instanceId)) {
            continue;
          }
          // A provider-observed compaction preserves the last known occupancy
          // for display only. It is not a fresh pressure sample and must not
          // immediately retrigger policy or context-window warnings.
          if (update.contextUsage.source === 'thread-compacted') {
            continue;
          }

          contextEngine.onContextUpdate(update.instanceId, update.contextUsage);
          // LT-034: `total - used` is only "remaining context" when `used` is a
          // real window occupancy. For an aggregate-only provider `used` is
          // cumulative turn spend and is NOT clamped (only `percentage` is —
          // `acp-cli-adapter.ts` `publishContextUsageFromTurn`), so it grows past
          // `total` and drives `remaining` negative. Every sufficiently long
          // Copilot/Cursor/non-resident-Claude session would cross the 32k warn
          // and 16k hard-block bands over a context that may be nearly empty.
          //
          // The pre-existing `isStatelessExecProvider` skip above happens to
          // exclude two of the five aggregate-only adapters, but for an
          // unrelated exec-per-message reason — it is not this guard.
          const remaining = update.contextUsage.total - update.contextUsage.used;
          const guardResult = evaluateContextWindowGuard(remaining);
          if (
            isOccupancyPressureReading(update.contextUsage)
            && (guardResult.shouldWarn || !guardResult.allowed)
          ) {
            windowManager.sendToRenderer('context:warning', {
              instanceId: update.instanceId,
              ...guardResult,
            });
          }
        }
      }
    }
    if (data.updates) {
      const loadBalancer = getLoadBalancer();
      for (const update of data.updates) {
        if (update.contextUsage) {
          // C2: Route through the continuity queue instead of calling directly,
          // so writes are serialized and awaited correctly.
          // LT-018: persist the WHOLE object. `session-continuity.updateState`
          // does a shallow `Object.assign`, so this replaces the stored
          // `contextUsage` wholesale — narrowing to `{used, total}` silently
          // dropped `occupancyReported`, `percentage` and `costEstimate` from
          // the on-disk record on every ordinary turn. The cost loss was the
          // worst of it: accrued spend vanished on any hibernate/wake or
          // restart. This is the field-by-field rebuild the type widening a few
          // lines above was meant to prevent.
          continuityQueue.enqueue({
            kind: 'state',
            instanceId: update.instanceId,
            update: { contextUsage: { ...update.contextUsage } },
          });
        }
        if (update.instanceId) {
          loadBalancer.updateMetrics(update.instanceId, {
            activeTasks: 0,
            contextUsagePercent: update.contextUsage
              ? Math.round((update.contextUsage.used / update.contextUsage.total) * 100)
              : 0,
            memoryPressure: 'normal',
            status: update.status || 'idle',
            nodeLatencyMs: getNodeLatencyForInstance(update.instanceId),
          });
        }
      }
    }
  });

  const crossModelReview = getCrossModelReviewService();
  registerCleanup(attachReviewStalenessAbort(instanceManager, crossModelReview));

  instanceManager.on('provider:normalized-event', (envelope) => {
    const message = toOutputMessageFromProviderEnvelope(envelope);
    if (!message || message.metadata?.['source'] === 'cross-model-review') return;
    const instance = instanceManager.getInstance(envelope.instanceId);
    const provider = instance?.provider ?? envelope.provider;
    const firstUserPrompt = instance?.displayName ?? '';
    crossModelReview.bufferMessage(
      envelope.instanceId,
      message.type,
      message.content,
      provider as string,
      firstUserPrompt,
      message.id,
      typeof message.metadata?.['accumulatedContent'] === 'string'
        ? message.metadata['accumulatedContent']
        : undefined,
    );
  });

  instanceManager.on('instance:batch-update', ({ updates }) => {
    for (const update of updates) {
      if (update.status === 'idle' || update.status === 'waiting_for_input') {
        crossModelReview.onInstanceIdle(update.instanceId).catch(err =>
          logger.warn('Review trigger failed', {
            instanceId: update.instanceId,
            error: String(err),
          })
        );
      }
    }
  });

  instanceManager.on('instance:removed', (instanceId: string) => {
    crossModelReview.cancelPendingReviews(instanceId);
    previousStatus.delete(instanceId);
  });

  forwardCrossModelReviewEvents(crossModelReview, windowManager);

  instanceManager.on('instance:input-required', (payload) => {
    resolvedRequests.delete(JSON.stringify([payload.instanceId, payload.requestId, 'native']));
    windowManager.sendToRenderer('instance:input-required', payload);
    observer.recordPrompt({
      id: payload.requestId,
      promptType: 'input-required',
      instanceId: payload.instanceId,
      requestId: payload.requestId,
      createdAt: payload.timestamp || Date.now(),
      title: 'Input Required',
      message: payload.prompt,
    });
  });
  instanceManager.on('instance:input-required-resolved', (payload) => {
    const key = JSON.stringify([payload.instanceId, payload.requestId, payload.kind ?? 'native']);
    if (resolvedRequests.has(key)) return;
    resolvedRequests.add(key);
    if (resolvedRequests.size > 500) resolvedRequests.delete(resolvedRequests.values().next().value!);
    windowManager.sendToRenderer(IPC_CHANNELS.INPUT_REQUIRED_RESOLVED, payload);
    observer.clearPrompt(payload.requestId);
  });

  // WS-A2: result-aware tool-loop detections (repeat-no-progress, ping-pong,
  // runaway). Channel name kept as `instance:doom-loop` for continuity with
  // the schema/validation wiring already registered for it; the payload is
  // the `ToolLoopDetectionEvent` fields plus `harnessStopping`
  // (`InstanceDoomLoopEventSchema`).
  getDoomLoopDetector().on('tool-loop-detected', (event) => {
    const instance = instanceManager.getInstance(event.instanceId);
    // Forwarded before the wiring's auto-interrupt runs, so this is the same
    // rule it is about to apply; a failed stop re-emits with `autoStopFailed`.
    const harnessStopping = event.autoStopFailed !== true && willAutoInterruptToolLoop(
      event, instance?.provider, getSettingsManager().get('toolLoopAutoInterrupt'));
    // The detector has already logged every detection; only the ones a person should act on go further.
    if (!shouldTellUserAboutToolLoop(event, harnessStopping)) return;
    const transcriptNotice = toolLoopTranscriptNotice(event, harnessStopping);
    if (instance && transcriptNotice) {
      try {
        instanceManager.emitSystemMessage(event.instanceId, transcriptNotice, {
          source: 'tool-loop-stop', severity: 'warning', detector: event.detector,
        });
      } catch {
        // A failed history/renderer observer must not prevent the interrupt.
        logger.warn('Tool loop transcript notice failed', { instanceId: event.instanceId });
      }
    }
    logger.warn('Forwarding tool loop detection to renderer', {
      instanceId: event.instanceId,
      detector: event.detector,
      severity: event.severity,
      toolName: typeof event.toolName === 'string' ? textDiagnostic(event.toolName) : undefined,
      count: event.count,
      autoStopFailed: event.autoStopFailed === true,
    });
    windowManager.sendToRenderer('instance:doom-loop', {
      instanceId: event.instanceId,
      detector: event.detector,
      severity: event.severity,
      toolName: event.toolName,
      count: event.count,
      windowDescription: event.windowDescription,
      harnessStopping,
    });
    // N2: the toast this renders is the right surface for someone watching and
    // the wrong one for someone who is not — and an agent repeating a tool call
    // burns money mostly while nobody is looking.
    try {
      const notice = toolLoopNotice({
        detector: event.detector,
        toolName: event.toolName,
        count: event.count,
        // A notice names the session: several can be stuck at once, and each entry offers to stop one.
        instanceName: instance?.displayName,
        harnessWillStop: harnessStopping,
      });
      getNotificationService().notify({
        kind: 'tool-loop',
        instanceId: event.instanceId,
        title: notice.title,
        body: notice.body,
        urgency: notice.urgency,
        // A failed automatic stop is new news: its own record and desktop alert, not a silent edit of "Harness is stopping it".
        fingerprintFields: { instanceId: event.instanceId, toolName: event.toolName, autoStopFailed: event.autoStopFailed === true },
      });
    } catch (err) {
      logger.debug('Tool loop notification failed', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  const orchestration = instanceManager.getOrchestrationHandler();
  orchestration.on('user-action-request', (request: UserActionRequest) => {
    resolvedRequests.delete(JSON.stringify([request.instanceId, request.id, 'user-action']));
    logger.info('Forwarding user action request to renderer', { requestId: request.id });
    windowManager.sendToRenderer('user-action:request', request);
    observer.recordPrompt({
      id: request.id,
      promptType: 'user-action',
      instanceId: request.instanceId,
      requestId: request.id,
      createdAt: request.createdAt,
      title: request.title,
      message: request.message,
      options: request.options?.map((option) => option.label) || request.questions,
    });

    windowManager.notifyUserActionRequest(request, instanceManager.getInstance(request.instanceId)?.displayName);
  });

  const activityBridge = getOrchestrationActivityBridge();
  activityBridge.initialize(
    windowManager,
    orchestration,
    getDebateCoordinator(),
    getMultiVerifyCoordinator()
  );

  instanceManager.on('instance:created', (instance: Instance) => {
    if (instance.status) previousStatus.set(instance.id, instance.status);
  });

  instanceManager.on('instance:batch-update', (payload: {
    updates?: { instanceId: string; status?: InstanceStatus; contextUsage?: { used: number; total: number; percentage: number } }[]
  }) => {
    if (!payload.updates) return;
    for (const update of payload.updates) {
      if (update.status) {
        const prev = previousStatus.get(update.instanceId);
        const attention = isAutomationAttentionStatus(update.status);
        if (prev !== update.status && (attention || isAutomationAttentionStatus(prev))
          && isThrowawayChat(instanceManager.getInstance(update.instanceId)?.metadata)) {
          continuityQueue.enqueue({
            kind: 'state', instanceId: update.instanceId,
            update: { throwawayAttentionStatus: attention ? update.status : undefined },
          });
        }
        if (prev && ACTIVE_STATUSES.has(prev) && update.status === 'idle') {
          const instance = instanceManager.getInstance(update.instanceId);
          if (instance) getContextEngine().afterTurn({ instance, status: update.status });
          routeFinishedNotice(update.instanceId, {
            finished: () => {
              // A helper on another computer can have no parent. Check ownership after the watcher settles.
              const current = instanceManager.getInstance(update.instanceId);
              if (!current || !isOperatorSession(current) || machineSessionReasonOf(current)
                || memberProfileIdOf(current.metadata) || (current.cancelledForEdit && current.supersededBy)
                || sessionHostsActiveLoop(current.id)) return;
              windowManager.notifyAgentCompleted(current.id, current.displayName);
            },
            needsYou: (flag) => windowManager.notifySessionNeedsYou(update.instanceId, instance?.displayName ?? update.instanceId, flag.note ?? flag.question, flag.requestCount),
          });
        }
        previousStatus.set(update.instanceId, update.status);
      }
    }
  });

  const memMonitor = getMemoryMonitor();
  memMonitor.on('memory:warning', () => {
    try { setGlobalState({ memoryPressure: 'warning' }); } catch { /* non-critical */ }
  });
  memMonitor.on('memory:critical', () => {
    try { setGlobalState({ memoryPressure: 'critical' }); } catch { /* non-critical */ }
  });
  memMonitor.on('memory:normal', () => {
    try { setGlobalState({ memoryPressure: 'normal' }); } catch { /* non-critical */ }
  });

  getAppStore();
}
