import { CodexAppServerAdapter } from './codex-app-server-adapter';
import type { AdapterInputDispatch, CliMessage } from './base-cli-adapter';
import type { FileAttachment } from '../../../shared/types/instance.types';
import { extractThinkingContent } from '../../../shared/utils/thinking-extractor';
import { generateId } from '../../../shared/utils/id-generator';
import { getLogger } from '../../logging/logger';
import { errorDiagnostic, textDiagnostic } from '../../logging/source-diagnostics';
import { recordSessionPolicy } from '../../core/system/session-policy-log';
import type {
  AppServerNotification,
  CodexMessagePhase,
  StreamingAgentMessage,
  ThreadItem,
  TurnCaptureState,
  TurnPhase,
} from './codex/app-server-types';
import { isAsyncDeliveryAgentMessage, toCodexMessagePhase } from './codex/app-server-types';
import { extractCodexAppServerError } from './codex/app-server-errors';
import { createCodexTerminalError } from './codex/turn-failure';
import { tokenCount } from './codex/token-usage-breakdown';
import { CodexTurnUsageOwner } from './codex/codex-turn-usage-owner';
import { CodexTurnCeilingController, codexCeilingTrial, interruptHelperTurns, readAppSettings } from './codex/codex-turn-ceiling-controller';
import { CodexThreadCreditsLedger, recordCodexThreadCredits } from './codex/codex-credit-reader';
import { publishSessionThreadCredits, publishSessionTurnShare } from './codex/codex-session-telemetry';
import { handleItemCompleted, handleItemStarted, handlePlanUpdated, type CodexItemNotificationHost } from './codex/codex-notification-item-events';

const logger = getLogger('CodexCliAdapter');
const INFERRED_COMPLETION_MS = 250;

/** App-server notification routing and streamed-message reconciliation. */
export abstract class CodexAppServerNotificationAdapter extends CodexAppServerAdapter {
  private readonly reportedStreamedCharacters = new WeakMap<TurnCaptureState, number>();
  /** Distinct helper threads seen under each root thread, across all of its turns. */
  private readonly helperThreadsByRoot = new Map<string, Set<string>>();

  /** Per-round processed-token ceiling (Oct-2 Phase D Step 1): root and helper threads together. */
  protected readonly turnCeiling = new CodexTurnCeilingController({
    sessionKind: () => this.cliConfig.sessionKind,
    trial: () => codexCeilingTrial(this.cliConfig),
    threadId: () => this.getAppServerThreadId(),
    instanceId: () => this.cliConfig.harnessInstanceId,
    cumulativeTokens: () => this.usageAccounting.cumulativeTokens,
    readSettings: () => readAppSettings(),
    publishShare: (record) => publishSessionTurnShare(this, record),
    deliverWrapUp: (text) => this.appServerRuntime.steerActiveTurn(text),
    requestStop: () => {
      void this.stopProviderAutoContinuation().catch(() => false); // a paused goal cannot restart an interrupted turn
      this.interruptHelperTurns();
      this.interrupt();
    },
    emitSystem: (content, metadata) => { this.emit('output', { id: generateId(), timestamp: Date.now(), type: 'system', content, metadata }); },
  });

  abstract stopProviderAutoContinuation(): Promise<boolean>;
  private readonly usageOwner = new CodexTurnUsageOwner(this.turnCeiling, () => this.getAppServerThreadId(), () => this.usageAccounting.cumulativeTokens);

  private runningCapture: TurnCaptureState | null = null;

  private interruptHelperTurns(): void { interruptHelperTurns(this.runningCapture, this.getAppServerClient()); }

  private readonly threadCredits = new CodexThreadCreditsLedger();

  protected override handleIdleAppServerNotification(notification: AppServerNotification): void {
    // The active capture can filter an earlier helper's items out; ownership must still see its spawns.
    if (notification.method === 'item/started' || notification.method === 'item/completed') {
      this.usageOwner.trackItemChildren(this.runningCapture, notification.params, this.usageAccounting);
    }
    super.handleIdleAppServerNotification(notification);
  }

  override async terminate(graceful = true): Promise<void> {
    this.turnCeiling.flush();
    if (graceful) await this.recordThreadCredits();
    await super.terminate(graceful);
  }

  protected override async reopenAppServerThread(): Promise<void> {
    await this.recordThreadCredits();
    await super.reopenAppServerThread();
  }

  protected override async sendInputImpl(message: string, attachments?: FileAttachment[], metadata?: CliMessage['metadata'], dispatch?: AdapterInputDispatch): Promise<void> {
    if (!this.useAppServer) this.turnCeiling.noteCommandMode(this.isHardenedModeConfigured());
    return super.sendInputImpl(message, attachments, metadata, dispatch);
  }

  protected override handleIdleUsage(notification: AppServerNotification, flush = true): void {
    const threadId = notification.params['threadId'];
    if (typeof threadId !== 'string') return;
    const turn = notification.params['turn'] as { id?: string } | undefined;
    this.usageOwner.measure(threadId, () => super.handleIdleUsage(notification, flush), 'late', turn?.id ?? (typeof notification.params['turnId'] === 'string' ? notification.params['turnId'] : undefined));
  }

  /** The root thread's own end-of-round usage, booked to the round it belongs to. */
  protected settleRootTurnUsage(rootThreadId: string, turnId: string | null, usage: unknown): void {
    this.turnCeiling.measure(false, () => this.usageAccounting.fallback(rootThreadId, usage as Record<string, unknown> | undefined), 'late', turnId ?? undefined);
  }

  /** Step 11.1: Codex's own credit estimate for the root thread that is ending (rules: recordCodexThreadCredits). */
  private recordThreadCredits(): Promise<void> {
    const { arm, key } = codexCeilingTrial(this.cliConfig);
    const instanceId = this.cliConfig.harnessInstanceId;
    return recordCodexThreadCredits(this.threadCredits, {
      client: this.getAppServerClient(), threadId: this.getAppServerThreadId(),
      live: this.useAppServer && this.appServerRuntime.isRunning(),
      record: { provider: 'codex', sessionKind: this.cliConfig.sessionKind ?? 'chat', ...(instanceId ? { instanceId } : {}),
        ...(arm ? { arm } : {}), ...(key ? { armKey: key } : {}) },
      publish: (record) => publishSessionThreadCredits(this, record),
    });
  }

  /** A round Harness stopped on purpose ends its send with a typed, non-retryable error. */
  protected throwIfStoppedByHarness(state: TurnCaptureState, beforeThrow: () => void): void {
    if (state.finalTurn?.status !== 'interrupted') return;
    const stop = this.turnCeiling.consumeStop();
    if (!stop) return;
    this.clearPendingContextCost();
    beforeThrow();
    throw stop;
  }

  /** The same stop for a round Codex started by itself, which has no send to fail. */
  protected reportProviderHarnessStop(state: TurnCaptureState): void {
    const stop = state.finalTurn?.status === 'interrupted' ? this.turnCeiling.consumeStop() : null;
    if (stop) this.emit('turn_error', Object.assign(stop, { willRetry: false, providerStarted: true }));
  }

  protected unreportedStreamedCharacters(state: TurnCaptureState): number {
    const streamed = Array.from(state.streamingAgentMessages.values())
      .reduce((sum, stream) => sum + stream.content.length, 0);
    return Math.max(0, streamed - (this.reportedStreamedCharacters.get(state) ?? 0));
  }

  private itemNotificationHost(): CodexItemNotificationHost {
    return {
      emitReasoningHeadline: (text) => this.emit('reasoning-headline', text),
      emitOutput: (payload) => {
        this.emit('output', payload);
      },
      scheduleInferredCompletion: (state) => this.scheduleInferredCompletion(state),
      reconcileCompletedAgentMessage: (state, itemId, text, phase) =>
        this.reconcileCompletedAgentMessage(state, itemId, text, phase),
    };
  }

  protected handleTurnNotification(state: TurnCaptureState, notification: AppServerNotification): void {
    this.runningCapture = state;
    // Drop notifications that arrive after the turn has already completed.
    // This prevents orphaned output events from violating the event ordering
    // contract (all output must arrive before 'complete').
    if (state.completed) {
      // Usage may trail completion in the same provider batch. Keep it in the
      // pending response until the runtime finishes capture and drains costs.
      this.handleIdleUsage(notification, false);
      return;
    }

    this.recordContextPressureNotification(state, notification);

    const { method, params } = notification;

    // Record native activity from structured events
    if (this.activityDetector) {
      if (method === 'item/started' || method === 'item/completed' || method === 'turn/started') {
        this.activityDetector.recordActivityEntry({
          ts: Date.now(),
          state: 'active',
          source: 'native',
          provider: 'openai',
        }).catch((error: unknown) => {
          logger.debug('Failed to record Codex native activity', {
            ...errorDiagnostic(error),
          });
        });
      }
    }

    switch (method) {
      case 'thread/started': {
        // Handle both flat (params.threadId) and nested (params.thread.id) formats
        const threadObj = params['thread'] as Record<string, unknown> | undefined;
        const tId = (threadObj?.['id'] as string) || params['threadId'] as string | undefined;
        if (tId) {
          this.usageAccounting.trackThread(tId);
          state.threadIds.add(tId);
          const parentId = threadObj?.['parentThreadId'];
          if (typeof parentId === 'string') this.usageOwner.discoverHelper(tId, parentId);
          else this.usageOwner.trackHelper(tId);
          // Extract label from multiple sources (matches codex-plugin-cc)
          const label = (threadObj?.['name'] as string)
            || (params['name'] as string)
            || (threadObj?.['agentNickname'] as string)
            || (threadObj?.['agentRole'] as string)
            || (params['label'] as string)
            || tId;
          state.threadLabels.set(tId, label);
        }
        break;
      }

      case 'thread/name/updated': {
        const tId = params['threadId'] as string | undefined;
        const name = (params['threadName'] as string) || (params['name'] as string) || undefined;
        if (tId && name) {
          state.threadLabels.set(tId, name);
        }
        break;
      }

      case 'turn/started': {
        const turnId = params['turn'] && typeof params['turn'] === 'object'
          ? (params['turn'] as Record<string, unknown>)['id'] as string | undefined
          : undefined;
        const tId = params['threadId'] as string | undefined;
        if (turnId && tId) {
          this.usageAccounting.beginNativeTurn(tId, turnId);
          if (tId === state.threadId) {
            this.usageOwner.beginRoot(turnId);
            this.threadCredits.noteTurn(tId);
          }
          state.threadTurnIds.set(tId, turnId);
          // Track subagent turns
          if (tId !== state.threadId) {
            this.usageOwner.beginHelperTurn(tId, turnId);
            state.activeSubagentTurns.add(turnId);
          }
        }
        break;
      }

      case 'item/started': {
        this.trackItemChildThreads(state, params);
        this.usageOwner.trackItemChildren(state, params, this.usageAccounting);
        handleItemStarted(this.itemNotificationHost(), state, params);
        break;
      }

      case 'item/completed': {
        this.trackItemChildThreads(state, params);
        this.usageOwner.trackItemChildren(state, params, this.usageAccounting);
        handleItemCompleted(this.itemNotificationHost(), state, params);
        if (params['threadId'] === state.threadId && (params['item'] as ThreadItem | undefined)?.type === 'contextCompaction') {
          this.scheduleInferredCompletion(state);
        }
        break;
      }

      case 'turn/plan/updated':
        handlePlanUpdated(this.itemNotificationHost(), state, params);
        break;

      case 'turn/completed': {
        const turn = params['turn'] as TurnCaptureState['finalTurn'] | undefined;
        const tId = params['threadId'] as string | undefined;
        const helperTurn = !!tId && tId !== state.threadId;
        // A helper receipt stays with its launch turn; root completion ends the round.
        this.usageOwner.measure(tId ?? state.threadId, () => this.usageAccounting.fallback(tId ?? state.threadId, turn?.usage as Record<string, unknown> | undefined, helperTurn, turn?.id), helperTurn ? 'live' : 'late', turn?.id);

        // If this is a subagent turn completing, just remove from tracking
        if (tId && tId !== state.threadId) {
          const turnId = turn?.id;
          if (turnId) {
            state.activeSubagentTurns.delete(turnId);
          }
          // Check if we should infer completion
          this.scheduleInferredCompletion(state);
          break;
        }

        // Root thread turn completed
        this.completeTurn(state, turn || null);
        break;
      }

      case 'thread/tokenUsage/updated': {
        // Codex app-server provides accurate per-turn and cumulative token data.
        // Structure: { tokenUsage: { total: {...}, last: {...}, modelContextWindow: N } }
        // Field names may be camelCase or snake_case depending on Codex version.
        const tokenUsage = (params['tokenUsage'] ?? params['token_usage']) as Record<string, unknown> | undefined;
        if (!tokenUsage) break;

        const last = (tokenUsage['last'] ?? tokenUsage['last_token_usage']) as Record<string, unknown> | undefined;
        const total = (tokenUsage['total'] ?? tokenUsage['total_token_usage']) as Record<string, unknown> | undefined;

        // last.totalTokens = actual context window occupancy for the most recent API call.
        // Guard against NaN from malformed fields (empty strings, objects, etc.).
        const threadId = typeof params['threadId'] === 'string' ? params['threadId'] : state.threadId;
        const isChild = threadId !== state.threadId;
        const previousCumulative = this.usageAccounting.cumulativeTokens;
        this.usageOwner.measure(threadId, () => this.usageAccounting.observe(threadId, total, last, isChild, tokenCount(tokenUsage['modelContextWindow'] ?? tokenUsage['model_context_window'])), 'live', typeof params['turnId'] === 'string' ? params['turnId'] : undefined);
        if (!isChild && this.usageAccounting.cumulativeTokens > previousCumulative) {
          const streamed = Array.from(state.streamingAgentMessages.values())
            .reduce((sum, stream) => sum + stream.content.length, 0);
          this.reportedStreamedCharacters.set(state, streamed);
        }
        this.cumulativeTokensUsed = this.usageAccounting.cumulativeTokens;
        const costEstimate = this.cumulativeCostUsd + (this.usageAccounting.peek(this.cliConfig.model)?.cost ?? 0);
        if (isChild) {
          const contextWindow = this.resolveContextWindow();
          this.emit('context', {
            used: this.lastTurnTokens, total: contextWindow,
            percentage: Math.min((this.lastTurnTokens / contextWindow) * 100, 100),
            cumulativeTokens: this.cumulativeTokensUsed, costEstimate,
            ...(this.lastTurnTokens === 0 ? { isEstimated: true } : {}),
          });
          break;
        }
        const lastTotal = tokenCount(last?.['totalTokens'] ?? last?.['total_tokens']);

        // Use model_context_window from Codex when available (authoritative source)
        // Persist Codex-reported context window for future resolveContextWindow() calls
        const codexContextWindow = tokenCount(tokenUsage['modelContextWindow'] ?? tokenUsage['model_context_window']);
        if (codexContextWindow > 0) {
          this.codexReportedContextWindow = codexContextWindow;
        }
        const contextWindow = codexContextWindow > 0 ? codexContextWindow : this.resolveContextWindow();

        // Prefer last.totalTokens (actual context-window occupancy for the most
        // recent API call). Do NOT fall back to cumulativeTotal — that's lifetime
        // spend, not occupancy, and would always inflate the context bar.
        const hasAccurateOccupancy = lastTotal > 0;
        const used = hasAccurateOccupancy ? lastTotal : this.lastTurnTokens;
        if (hasAccurateOccupancy) {
          this.lastTurnTokens = lastTotal;
        }
        this.hasTokenUsageNotification = true;

        this.emit('context', {
          used,
          total: contextWindow,
          percentage: Math.min((used / contextWindow) * 100, 100),
          cumulativeTokens: this.cumulativeTokensUsed,
          costEstimate,
          // If we don't have per-call occupancy AND no prior occupancy, flag it
          ...(!hasAccurateOccupancy && used === 0 ? { isEstimated: true } : {}),
        });
        if (this.cumulativeTokensUsed > 0) {
          this.contextCostController.observe(this.cumulativeTokensUsed, contextWindow);
        }
        break;
      }

      case 'error': {
        const errorDetails = extractCodexAppServerError(params);
        if (errorDetails.willRetry === true) {
          this.emit('output', {
            id: generateId(), timestamp: Date.now(),
            type: 'system', content: 'Codex is retrying a temporary provider failure. Work is preserved.',
            metadata: { willRetry: true, source: 'codex-native-retry' },
          });
          logger.warn('Retrying error notification from app-server', {
            additionalDetails: textDiagnostic(errorDetails.additionalDetails ?? ''),
            codexErrorInfo: textDiagnostic(errorDetails.codexErrorInfo ?? ''),
            ...textDiagnostic(errorDetails.message),
            willRetry: true,
          });
          break;
        }
        this.emit('output', {
          id: generateId(), timestamp: Date.now(),
          type: 'system', content: 'Codex stopped retrying the provider failure. Work is preserved.',
          metadata: { willRetry: false, source: 'codex-native-retry' },
        });
        state.error = createCodexTerminalError(errorDetails);
        logger.warn('Error notification from app-server', {
          additionalDetails: textDiagnostic(errorDetails.additionalDetails ?? ''),
          codexErrorInfo: textDiagnostic(errorDetails.codexErrorInfo ?? ''),
          ...textDiagnostic(errorDetails.message),
          willRetry: errorDetails.willRetry,
        });
        break;
      }

      case 'thread/compacted': {
        if (params['threadId'] && params['threadId'] !== state.threadId) break;
        this.handleObservedThreadCompaction(state.threadId);
        break;
      }

      // ── Streaming deltas ──
      // Codex app-server emits fine-grained deltas during reasoning and
      // agent message generation. These notifications prove the turn is
      // alive even when no tool_use/tool_result output events are emitted.
      // Without a heartbeat here, the stuck-process detector fires during
      // long reasoning phases (>120 s with no visible output).
      case 'item/agentMessage/delta': {
        this.handleAgentMessageDelta(state, params);
        break;
      }
      case 'item/reasoning/summaryPartAdded':
      case 'item/reasoning/summaryTextDelta': {
        // The app-server thread runtime emits exactly one heartbeat for every
        // provider notification before dispatching it here.
        break;
      }

      default:
        break;
    }
  }

  private trackItemChildThreads(state: TurnCaptureState, params: Record<string, unknown>): void {
    const parentId = params['threadId'];
    if (parentId !== state.threadId && (typeof parentId !== 'string' || !this.usageAccounting.ownsThread(parentId))) return;
    const item = params['item'] as ThreadItem | undefined;
    if (!item) return;
    const activityChild = item.type === 'subAgentActivity' || item.type === 'SubAgentActivity'
      ? item['agentThreadId'] ?? item['agent_thread_id']
      : undefined;
    const ids = [activityChild, ...(item.type === 'collabAgentToolCall' ? item.receiverThreadIds ?? [] : [])];
    const helpers = this.helperThreadsByRoot.get(state.threadId) ?? new Set<string>();
    const known = helpers.size;
    for (const id of ids) {
      if (typeof id !== 'string' || !id || id === state.threadId) continue;
      this.usageAccounting.trackThread(id);
      state.threadIds.add(id);
      helpers.add(id);
    }
    // Plan-queue threads are ephemeral, so Codex's state database never records
    // their helpers. Log the running count when it grows, for the trial report.
    if (helpers.size > known) {
      this.helperThreadsByRoot.set(state.threadId, helpers);
      recordSessionPolicy({
        provider: 'codex', recordType: 'helper-count', threadId: state.threadId,
        ...(this.cliConfig.harnessInstanceId ? { instanceId: this.cliConfig.harnessInstanceId } : {}),
        helperThreads: helpers.size,
      });
    }
  }

  private recordContextPressureNotification(state: TurnCaptureState, notification: AppServerNotification): void {
    const collector = this.contextDiagnostics;
    if (!collector) return;

    const { method, params } = notification;
    if (method === 'turn/started' && params['threadId'] === state.threadId) {
      collector.startTurn(this.lastTurnTokens > 0 ? this.lastTurnTokens : null);
    } else if (method === 'item/completed' && params['item']) {
      const threadId = params['threadId'];
      collector.recordItemCompleted(params['item'], !threadId || threadId === state.threadId);
    } else if (method === 'thread/tokenUsage/updated' && (!params['threadId'] || params['threadId'] === state.threadId)) {
      const usage = params['tokenUsage'] ?? params['token_usage'];
      if (usage) collector.recordTokenUsage(usage);
    } else if (method === 'thread/compacted') {
      collector.recordCompactionObserved();
    }
  }

  private handleAgentMessageDelta(state: TurnCaptureState, params: Record<string, unknown>): void {
    const threadId = params['threadId'] as string | undefined;
    if (threadId && threadId !== state.threadId) {
      return;
    }

    const delta = typeof params['delta'] === 'string' ? params['delta'] : '';
    if (!delta) {
      return;
    }

    const itemId = typeof params['itemId'] === 'string' ? params['itemId'] : null;
    this.emitStreamingAgentDelta(state, itemId, delta);
  }

  private emitStreamingAgentDelta(state: TurnCaptureState, itemId: string | null, delta: string): void {
    const stream = this.getStreamingAgentMessage(state, itemId);
    this.emitStreamingAgentDeltaForStream(state, stream, delta);
  }

  private emitStreamingAgentDeltaForStream(
    state: TurnCaptureState,
    stream: StreamingAgentMessage,
    delta: string,
  ): void {
    stream.content += delta;
    stream.deltaSeen = true;

    const extracted = extractThinkingContent(stream.content, { headerStyle: false });
    const accumulatedContent = extracted.hasThinking ? extracted.response : stream.content;
    this.emit('output', {
      id: stream.outputId,
      timestamp: Date.now(),
      type: 'assistant',
      content: delta,
      metadata: {
        streaming: true,
        accumulatedContent,
        thinkingExtracted: true,
        phase: 'finalizing' as TurnPhase,
        ...(stream.phase ? { messagePhase: stream.phase } : {}),
        ...(state.turnId ? { turnId: state.turnId } : {}),
      },
      thinking: extracted.thinking.length > 0 ? extracted.thinking : undefined,
      thinkingExtracted: true,
    });
  }

  /**
   * Re-emit a streamed message so the renderer picks up its now-known phase.
   *
   * The phase only arrives with `item/completed`, after every delta for that
   * message has already been emitted, so the transcript would otherwise keep
   * the phase-less metadata it saw first. An empty delta leaves the accumulated
   * text untouched; only the metadata bag changes.
   *
   * Only commentary needs the extra frame. Every other message renders exactly
   * as it already did, so refreshing those would be pure overhead.
   */
  private emitStreamingAgentPhase(state: TurnCaptureState, stream: StreamingAgentMessage): void {
    if (!stream.deltaSeen || stream.phase !== 'commentary') return;
    this.emitStreamingAgentDeltaForStream(state, stream, '');
  }

  private getStreamingAgentMessage(
    state: TurnCaptureState,
    itemId: string | null,
  ): StreamingAgentMessage {
    const key = this.getAgentMessageStreamKey(state, itemId);
    let stream = state.streamingAgentMessages.get(key);
    if (!stream) {
      const turnId = state.turnId ?? this.appServerRuntime.getCurrentTurnId() ?? 'turn';
      stream = {
        outputId: `codex-agent-message:${state.threadId}:${turnId}:${key}`,
        content: '',
        deltaSeen: false,
      };
      state.streamingAgentMessages.set(key, stream);
    }
    return stream;
  }

  private findStreamingAgentMessage(
    state: TurnCaptureState,
    itemId: string | null,
  ): StreamingAgentMessage | null {
    if (itemId) {
      const exact = state.streamingAgentMessages.get(itemId);
      if (exact) {
        return exact;
      }
      if (state.streamingAgentMessages.size === 1) {
        return Array.from(state.streamingAgentMessages.values())[0] ?? null;
      }
      return null;
    }
    if (state.streamingAgentMessages.size === 1) {
      return Array.from(state.streamingAgentMessages.values())[0] ?? null;
    }
    return state.streamingAgentMessages.get(this.getAgentMessageStreamKey(state, null)) ?? null;
  }

  private getAgentMessageStreamKey(state: TurnCaptureState, itemId: string | null): string {
    return itemId || state.turnId || this.appServerRuntime.getCurrentTurnId() || 'root-agent-message';
  }

  private reconcileCompletedAgentMessage(
    state: TurnCaptureState,
    itemId: string | undefined,
    text: string,
    phase: CodexMessagePhase | null = null,
  ): string {
    const stream = this.findStreamingAgentMessage(state, itemId ?? null);
    if (!stream?.deltaSeen) {
      return text;
    }

    // Deltas carry no phase, so this is the first point at which we know
    // whether the bubble the renderer already drew is a running commentary
    // note or the turn's final answer.
    if (phase) stream.phase = phase;

    if (text === stream.content || stream.content.startsWith(text)) {
      state.finalAgentOutputId = stream.outputId;
      this.emitStreamingAgentPhase(state, stream);
      return stream.content;
    }

    if (text.startsWith(stream.content)) {
      const suffix = text.slice(stream.content.length);
      if (suffix) {
        this.emitStreamingAgentDeltaForStream(state, stream, suffix);
      } else {
        this.emitStreamingAgentPhase(state, stream);
      }
      state.finalAgentOutputId = stream.outputId;
      return text;
    }

    logger.warn('Codex assistant final did not match streamed content; using final message as canonical', {
      itemId,
      streamedLength: stream.content.length,
      finalLength: text.length,
      streamed: textDiagnostic(stream.content),
      final: textDiagnostic(text),
    });
    stream.content = text;
    state.finalAgentOutputId = stream.outputId;
    this.emitStreamingAgentPhase(state, stream);
    return text;
  }

  private getAgentMessageText(item: ThreadItem): string {
    return item.text || item.content
      || (item.message && typeof item.message === 'object' ? item.message.content : undefined)
      || '';
  }

  private reconcileCompletedTurnAgentMessages(
    state: TurnCaptureState,
    turn: TurnCaptureState['finalTurn'],
  ): void {
    if (!turn?.items || turn.items.length === 0) {
      return;
    }

    for (const item of turn.items) {
      if ((item.type !== 'agent_message' && item.type !== 'agentMessage') || isAsyncDeliveryAgentMessage(item)) {
        continue;
      }

      const text = this.getAgentMessageText(item);
      if (!text) {
        continue;
      }

      const itemPhase = item.phase || null;
      const alreadyRecorded = state.messages.some((message) =>
        message.lifecycle === 'completed' &&
        message.phase === itemPhase &&
        message.text === text
      );
      if (!alreadyRecorded) {
        state.messages.push({ lifecycle: 'completed', phase: itemPhase, text });
      }

      state.lastAgentMessage = this.reconcileCompletedAgentMessage(
        state,
        item.id,
        text,
        toCodexMessagePhase(itemPhase),
      );
      if (itemPhase === 'final_answer') {
        state.finalAnswerSeen = true;
      }
    }
  }

  /**
   * Schedules inferred completion for cases where `turn/completed` may not fire.
   * This handles multi-agent scenarios where the root turn finishes after
   * a final_answer + all subagent turns drain.
   */
  private scheduleInferredCompletion(state: TurnCaptureState): void {
    if (state.completed || !state.finalAnswerSeen || state.steeredInputAccepted) return;
    if (state.activeSubagentTurns.size > 0 || state.pendingCollaborations.size > 0) return;
    if (state.turnId && this.contextCostController.runningCompactionTurnId() === state.turnId) return;

    // Clear any existing timer
    if (state.completionTimer) {
      clearTimeout(state.completionTimer);
    }

    state.completionTimer = setTimeout(() => {
      // Inline compaction can start after the final answer armed this timer.
      if (state.turnId && this.contextCostController.runningCompactionTurnId() === state.turnId) return;
      if (!state.completed && !state.steeredInputAccepted) {
        logger.debug('Inferred turn completion after final answer + subagent drain');
        this.completeTurn(state, null);
      }
    }, INFERRED_COMPLETION_MS);
    // Don't let this timer prevent clean process exit
    if (state.completionTimer && typeof state.completionTimer === 'object' && 'unref' in state.completionTimer) {
      (state.completionTimer as NodeJS.Timeout).unref();
    }
  }

  /**
   * Marks the turn as completed and resolves the completion promise.
   */
  protected completeTurn(state: TurnCaptureState, turn: TurnCaptureState['finalTurn']): void {
    if (state.completed) return;
    const turnId = turn?.id ?? state.turnId;
    if (turnId) this.turnCeiling.endTurn(turnId);
    if (this.runningCapture === state) this.runningCapture = null;
    const completionStatus = turn?.status === 'completed' || turn?.status === 'interrupted' || turn?.status === 'failed' ? turn.status : 'unknown';
    this.contextDiagnostics?.completeTurn(completionStatus);
    this.reconcileCompletedTurnAgentMessages(state, turn);
    state.completed = true;
    state.finalTurn = turn;

    if (state.completionTimer) {
      clearTimeout(state.completionTimer);
      state.completionTimer = null;
    }

    state.resolveCompletion(state);
  }
}
