import { CLAUDE_REVIEWER_MAX_TURNS } from '../cli/adapters/claude-machine-session-policy';
import { EventEmitter } from 'events';
import { getLogger } from '../logging/logger';
import { getSettingsManager } from '../core/config/settings-manager';
import { registerCleanup } from '../util/cleanup-registry';
import { getCircuitBreakerRegistry } from '../core/circuit-breaker';
import { resolveCliType } from '../cli/adapters/adapter-factory';
import { attachProviderRoutes } from '../instance/lifecycle/provider-route-preflight';
import { getProviderRuntimeService } from '../providers/provider-runtime-service';
import { getPauseCoordinator } from '../pause/pause-coordinator';
import type { InstanceManager } from '../instance/instance-manager';
import type { Instance } from '../../shared/types/instance.types';
import type { CliMessage, CliResponse } from '../cli/adapters/base-cli-adapter';
import type { CliType as SettingsCliType } from '../../shared/types/settings.types';
import { CliDetectionService } from '../cli/cli-detection';
import { OutputClassifier } from './output-classifier';
import { ReviewerPool } from './reviewer-pool';
import { captureReviewSource, reviewSourceUserMessage, reviewSourceIsCurrent, type ReviewSource } from './review-staleness-abort';
import {
  buildReviewFormatRepairPrompt,
  buildReviewReaskPrompt,
  buildStructuredReviewPrompt,
  buildTieredReviewPrompt,
} from './review-prompts';
import { combineAbortSignals } from '../util/abort-signals';
import { logPromptInjection } from '../logging/prompt-injection-log';
import { serializeReviewResultJsonSchema } from '../../shared/validation/cross-model-review-schemas';
import type {
  AggregatedReview,
  ReviewOutputType,
  ReviewResult,
  CrossModelReviewStatus,
} from '../../shared/types/cross-model-review.types';
import { reviewResultHasConcerns } from '../../shared/utils/cross-model-review-concerns';
import type { OutputBuffer, ReviewDispatchRequest } from './cross-model-review.types';
import {
  resolveReviewerModelOverride,
  sendAbortableReviewerMessage,
  type HeadlessReviewRequest,
  type ReviewExecutionHost,
} from '../review/review-execution-host';
import {
  MIN_COOLDOWN_MS,
  MAX_REVIEW_HISTORY,
  RATE_LIMIT_CHECK_INTERVAL_MS,
  AVAILABILITY_REFRESH_INTERVAL_MS,
  SUPPORTED_REVIEWER_CLIS,
  normalizeAgenticReviewerCliList,
  normalizeReviewerCli,
  normalizeReviewerCliList,
  isReviewerRateLimitError,
} from './cross-model-review-service.constants';
import { filterProvidersForAutomation } from '../providers/automation-provider-exclusions';
import { resolveCheckerPlan, type CheckerCandidate } from '../review/checker-plan';
import { learnFromCheckerFailure } from '../review/copilot-model-entitlements';
import { getLocalModelInventoryService } from '../local-models/local-model-inventory-service';
import { LocalReviewer } from '../review/local-reviewer';
import { createLocalReviewExecutionPlan, runReviewExecutionBatch } from './review-execution-batch';
import { isLikelyReviewRefusal, parseCrossModelReviewResponse } from './review-response-parser';
import { withReadableEvidence } from './readable-review-evidence';
import { getProviderQuotaService } from '../core/system/provider-quota-service';
import { resolveAntigravityReviewModelPlan } from './antigravity-review-model-routing';
import { runHeadlessReviewCommand } from './headless-review-runner';
import { DEFAULT_SETTINGS } from '../../shared/types/settings.types';
import { automaticReviewSkipReason } from './automatic-review-skip';
import { ReviewedTurns } from './reviewed-turns';
import { buildCrossModelReviewDispatch } from './cross-model-review-dispatch';
import { changedReposOutside } from './cross-model-review-service.helpers';
import { getReviewDailyUsage, reserveReviewDispatch, recordReviewLifecycle } from './review-dispatch-ledger';
import { getWorkAdmission } from '../work-admission/work-admission';
import { runTrackedConsult, trackConsult, waitForConsult } from '../work-admission/consult-admission';
import { trackConsultAdapter } from '../work-admission/consult-adapter-lifecycle';
import { waitForGlobalPauseInput } from '../global-pause/global-pause-input';
const logger = getLogger('CrossModelReviewService');

// Codex and Antigravity both run noticeably slower than other reviewer CLIs
// and have been observed cutting reviews off at the configured timeout before
// they can finish (Antigravity's observed cutoff was 120s). Both get the same
// floor; every other reviewer keeps the user-configured timeout as-is.
const REVIEWER_TIMEOUT_FLOOR_MS: Readonly<Record<string, number>> = {
  codex: 300_000,
  antigravity: 300_000,
};

function isCliAdapterLike(adapter: unknown): adapter is { sendMessage: (m: CliMessage) => Promise<CliResponse> } {
  return typeof (adapter as Record<string, unknown>)?.['sendMessage'] === 'function';
}

function isTerminableAdapter(adapter: unknown): adapter is { terminate: (graceful?: boolean) => Promise<void> } {
  return typeof (adapter as Record<string, unknown>)?.['terminate'] === 'function';
}

function resolveReviewerTimeoutMs(cliType: string, timeoutSeconds: number): number {
  const configuredSeconds = Number.isFinite(timeoutSeconds)
    ? Math.max(1, Math.floor(timeoutSeconds))
    : 30;
  const configuredMs = configuredSeconds * 1000;
  const floorMs = REVIEWER_TIMEOUT_FLOOR_MS[cliType];
  return floorMs ? Math.max(configuredMs, floorMs) : configuredMs;
}

function readHeadlessReviewSettings() {
  try {
    return getSettingsManager().getAll();
  } catch (error) {
    logger.warn('Headless review settings unavailable; using defaults', {
      error: error instanceof Error ? error.message : String(error),
    });
    // The product default enables the local advisory pass, but discovering its
    // configured target reaches persisted remote-node state too. With no
    // settings manager there is no authoritative local target to run, so keep
    // the standalone fallback remote-only.
    return { ...DEFAULT_SETTINGS, crossModelReviewLocalEnabled: false };
  }
}

export class CrossModelReviewService extends EventEmitter {
  private static instance: CrossModelReviewService | null = null;

  private classifier = new OutputClassifier();
  private reviewerPool = new ReviewerPool();
  private buffers = new Map<string, OutputBuffer>();
  private lastReviewTime = new Map<string, number>();
  private reviewHistory = new Map<string, AggregatedReview[]>();
  private reviewContexts = new Map<string, ReviewDispatchRequest>();
  private pendingReviews = new Map<string, AbortController>();
  private pendingReviewInstances = new Map<string, string>();
  private rateLimitTimer: ReturnType<typeof setInterval> | null = null;
  private availabilityRefreshTimer: ReturnType<typeof setInterval> | null = null;
  // Dedupes configured-but-unavailable warnings/events across refreshes.
  private lastUnavailableKey = '';
  // Retained for renderer badge rehydration through getStatus().
  private unavailableReviewers: { cli: string; error?: string }[] = [];
  private initialized = false;
  private stopped = false;
  private reviewGeneration = 0;
  private readonly userTurnEpoch = new Map<string, number>();
  private instanceManager: InstanceManager | null = null;
  private reviewExecutionHost: ReviewExecutionHost | null = null;
  private localReviewer: Pick<LocalReviewer, 'review'> = new LocalReviewer();
  private localModelInventory: Pick<ReturnType<typeof getLocalModelInventoryService>, 'list'> &
    Partial<Pick<ReturnType<typeof getLocalModelInventoryService>, 'resolveTarget'>> =
    getLocalModelInventoryService();
  private readonly reviewedTurns = new ReviewedTurns();
  private isLoopActive: (instanceId: string) => boolean = () => false;
  private isPaused = getPauseCoordinator().isPaused();
  private readonly handlePause = (): void => {
    this.isPaused = true;
    this.cancelAllPendingReviews('Harness paused');
  };
  private readonly handleResume = (): void => {
    this.isPaused = false;
  };

  static getInstance(): CrossModelReviewService {
    if (!this.instance) {
      this.instance = new CrossModelReviewService();
    }
    return this.instance;
  }

  static _resetForTesting(): void {
    if (this.instance) {
      this.instance.shutdown();
      this.instance = null;
    }
  }

  private constructor() {
    super();
    const pauseCoordinator = getPauseCoordinator();
    pauseCoordinator.on('pause', this.handlePause);
    pauseCoordinator.on('resume', this.handleResume);
    registerCleanup(() => this.shutdown());
  }

  /**
   * Inject the InstanceManager. Main process startup calls this after
   * InstanceManager is constructed so this service can look up instances
   * without a global singleton accessor.
   */
  setActiveLoopPredicate(predicate: (instanceId: string) => boolean): void { this.isLoopActive = predicate; }

  setInstanceManager(im: InstanceManager): void {
    this.instanceManager = im;
  }

  setReviewExecutionHost(host: ReviewExecutionHost): void {
    this.reviewExecutionHost = host;
  }

  setLocalReviewDependenciesForTesting(
    reviewer: Pick<LocalReviewer, 'review'>,
    inventory: Pick<ReturnType<typeof getLocalModelInventoryService>, 'list'>,
  ): void {
    this.localReviewer = reviewer;
    this.localModelInventory = inventory;
  }

  async initialize(): Promise<void> {
    if (this.initialized || this.stopped) return;
    this.initialized = true;
    await this.refreshAvailability();
    if (this.stopped) return;
    this.rateLimitTimer = setInterval(() => {
      const cleared = this.reviewerPool.checkRateLimitRecovery();
      for (const cliType of cleared) {
        // Let the UI drop the "rate-limited" badge once the cooldown elapses.
        this.emit('review:reviewer-rate-limit-cleared', { cliType });
      }
      this.reviewerPool.checkAvailabilityRecovery();
    }, RATE_LIMIT_CHECK_INTERVAL_MS);
    this.availabilityRefreshTimer = setInterval(() => {
      void this.refreshAvailability();
    }, AVAILABILITY_REFRESH_INTERVAL_MS);
    logger.info('CrossModelReviewService initialized', {
      reviewers: this.reviewerPool.getStatus(),
    });
  }

  // === Message Buffering ===

  bufferMessage(
    instanceId: string,
    messageType: string,
    content: string,
    primaryProvider = 'claude',
    firstUserPrompt = '',
    messageId?: string,
    accumulatedContent?: string,
  ): void {
    if (this.stopped || messageType !== 'assistant') return;
    if (automaticReviewSkipReason(this.instanceManager?.getInstance(instanceId), this.isLoopActive)) return;
    let buffer = this.buffers.get(instanceId);
    if (!buffer) {
      buffer = { instanceId, messages: [], primaryProvider, firstUserPrompt, lastUpdated: Date.now() };
      this.buffers.set(instanceId, buffer);
    }
    const id = messageId || `anonymous-${buffer.messages.length}`;
    const canonicalContent = accumulatedContent ?? content;
    const existing = buffer.messages.find(message => message.id === id);
    if (existing) {
      existing.content = canonicalContent;
    } else {
      buffer.messages.push({ id, content: canonicalContent });
    }
    buffer.lastUpdated = Date.now();
  }

  getBufferSize(instanceId: string): number {
    return this.buffers.get(instanceId)?.messages.length ?? 0;
  }

  clearBuffer(instanceId: string): void {
    this.buffers.delete(instanceId);
  }

  // === Trigger (called when instance goes idle) ===

  async onInstanceIdle(instanceId: string): Promise<void> {
    if (this.stopped) return;
    const generation = this.reviewGeneration;
    const source = captureReviewSource(instanceId, this.instanceManager?.getInstance(instanceId), this.userTurnEpoch.get(instanceId) ?? 0);
    await getWorkAdmission().wait('timed-wakeup');
    await waitForGlobalPauseInput(instanceId, { automatedInput: true });
    if (this.stopped || generation !== this.reviewGeneration || this.isPaused || getPauseCoordinator().isPaused() || !this.isReviewRequestCurrent(source)) return;
    const instance = this.instanceManager?.getInstance(instanceId);
    const turn = this.instanceManager?.getTurnFileChanges(instanceId);
    if (!getSettingsManager().getAll().crossModelReviewEnabled || automaticReviewSkipReason(instance, this.isLoopActive)) { this.buffers.delete(instanceId); return this.reviewedTurns.cover(instanceId, turn?.seq ?? 0); }
    if (!instance || !turn || !this.reviewedTurns.isNew(instanceId, turn.seq)) return;
    const due = this.reviewedTurns.due(instanceId, seq => this.instanceManager!.getTurnFileChanges(instanceId, seq));
    const buffer = this.buffers.get(instanceId);
    this.buffers.delete(instanceId);
    if (!due || !buffer?.messages.length || Date.now() - (this.lastReviewTime.get(instanceId) ?? 0) < MIN_COOLDOWN_MS) return;
    const reopen = this.reviewedTurns.start(instanceId, due.seq);
    const { status } = await this.dispatchReview(instance, buffer.messages.map(message => message.content).join('\n\n'),
      buffer.primaryProvider, buffer.firstUserPrompt, due.files, buffer.messages[0].id, due.seq, 'automatic', due.namedPaths);
    if (status === 'no-output' || (status === 'no-reviewers' && generation !== this.reviewGeneration)) reopen();
    else if (status === 'no-reviewers') this.reviewedTurns.cover(instanceId, due.seq);
  }

  async requestReview(instanceId: string): Promise<{ status: 'started' | 'no-output' | 'no-reviewers'; reviewId?: string }> {
    const instance = this.instanceManager?.getInstance(instanceId);
    const reply = instance?.outputBuffer.slice().reverse().find(message => message.type === 'assistant' && message.content.trim());
    if (!instance || !reply) return { status: 'no-output' };
    const turn = this.instanceManager?.getTurnFileChanges(instanceId);
    return this.dispatchReview(instance, reply.content, instance.provider, '',
      [...(turn?.outsideCodePaths ?? []), ...(turn?.editedPaths ?? []), ...Object.keys(instance.diffStats?.files ?? {})], reply.id, turn?.seq, 'manual');
  }

  private async dispatchReview(instance: Instance, content: string, primaryProvider: string, firstUserPrompt: string,
    changedFiles: string[], firstReplyId: string, turnSeq: number | undefined, trigger: 'automatic' | 'manual', namedPaths: string[] = []) {
    const capturedAt = Date.now();
    const source = captureReviewSource(instance.id, instance, this.userTurnEpoch.get(instance.id) ?? 0);
    const generation = this.reviewGeneration;
    if (this.stopped || this.isPaused || getPauseCoordinator().isPaused()) return { status: 'no-reviewers' as const };
    await waitForConsult();
    if (this.stopped || generation !== this.reviewGeneration || this.isPaused || getPauseCoordinator().isPaused()) return { status: 'no-reviewers' as const };
    if (!this.isReviewRequestCurrent(source)) return { status: 'no-output' as const };
    const settings = getSettingsManager().getAll();
    const classification = this.classifier.classify(content);
    if (classification.type === 'conversation') classification.type = 'code';
    if (trigger === 'automatic' && !(settings.crossModelReviewTypes as string[]).includes(classification.type)) return { status: 'no-reviewers' as const };
    const sourceUserMessage = reviewSourceUserMessage(instance);
    await this.refreshAvailability();
    if (this.stopped || generation !== this.reviewGeneration || this.isPaused || getPauseCoordinator().isPaused()) return { status: 'no-reviewers' as const };
    if (!this.isReviewRequestCurrent(source)) return { status: 'no-output' as const };
    const dispatch = buildCrossModelReviewDispatch({ instance, primaryProvider, content,
      taskDescription: sourceUserMessage?.content.trim() || firstUserPrompt || instance.displayName || 'No task description available',
      classification, reviewDepth: settings.crossModelReviewDepth === 'structured' && classification.isComplex ? 'tiered' : settings.crossModelReviewDepth as 'structured' | 'tiered',
      preferredReviewers: normalizeReviewerCliList(settings.crossModelReviewProviders as string[]),
      maxReviewers: settings.crossModelReviewMaxReviewers, selectReviewers: (...args) => this.reviewerPool.selectReviewers(...args),
      changedFiles, namedPaths, firstReplyId, turnSeq, trigger, capturedAt });
    if (!dispatch.reviewers.length && dispatch.blockedReason) return { status: 'no-reviewers' as const };
    const { request } = dispatch;
    Object.assign(request, source);
    const reservation = reserveReviewDispatch({ limit: settings.crossModelReviewDailyLimit ?? DEFAULT_SETTINGS.crossModelReviewDailyLimit,
      reviewId: request.id, instanceId: instance.id, trigger });
    if (!reservation.allowed) {
      const { allowed: _allowed, ...dailyUsage } = reservation;
      this.emit('review:skipped', { instanceId: instance.id, reason: 'daily-limit', dailyUsage });
      return { status: 'no-reviewers' as const };
    }
    this.lastReviewTime.set(instance.id, Date.now());
    this.reviewContexts.set(request.id, request);
    this.emit('review:started', { instanceId: instance.id, reviewId: request.id, reviewStartedAt: request.timestamp });
    void this.executeReviews(request, dispatch.reviewers, settings.crossModelReviewTimeout)
      .catch(error => logger.error('Review execution failed', error, { reviewId: request.id }));
    return { status: 'started' as const, reviewId: request.id };
  }

  // === Review Execution ===

  private async executeReviews(request: ReviewDispatchRequest, reviewerClis: CheckerCandidate[], timeoutSeconds: number): Promise<void> {
    if (this.stopped || this.isPaused || getPauseCoordinator().isPaused() || !this.isReviewRequestCurrent(request)) {
      this.reviewContexts.delete(request.id);
      this.emit('review:discarded', { instanceId: request.instanceId, reviewId: request.id, reviewStartedAt: request.timestamp, reason: 'superseded' });
      return;
    }
    const abort = new AbortController();
    const untrack = trackConsult(() => abort.abort());
    this.pendingReviews.set(request.id, abort);
    this.pendingReviewInstances.set(request.id, request.instanceId);
    try {
      await getWorkAdmission().wait('consult', {}, abort.signal);
      abort.signal.throwIfAborted();
      const settings = getSettingsManager().getAll();
      const localPlan = createLocalReviewExecutionPlan({
        enabled: settings.crossModelReviewLocalEnabled,
        selectorId: settings.crossModelReviewLocalSelectorId,
        auxiliaryQualityModel: settings.auxiliaryLlmQualityModel,
        timeoutSeconds: settings.crossModelReviewLocalTimeout,
        maxToolRounds: settings.crossModelReviewLocalMaxToolRounds,
        inventory: settings.crossModelReviewLocalEnabled ? this.localModelInventory.list() : [],
        ...(this.localModelInventory.resolveTarget
          ? { resolveTarget: (selectorId: string) => this.localModelInventory.resolveTarget!(selectorId) }
          : {}),
        reviewer: this.localReviewer,
        request: {
          workspaceRoot: request.workingDirectory,
          taskDescription: request.taskDescription,
          content: request.content,
          reviewDepth: request.reviewDepth,
        },
        ...(request.builderModelRuntimeTarget?.kind === 'local-model'
          ? { builderSelectorId: request.builderModelRuntimeTarget.selectorId }
          : {}),
        signal: abort.signal,
      });
      const batch = await runReviewExecutionBatch({
        collectRemoteReviews: () => this.collectSuccessfulReviews(
          request,
          reviewerClis,
          timeoutSeconds,
          abort.signal,
        ),
        runLocalReview: localPlan.run,
      });
      if (abort.signal.aborted) return;
      if (!this.isReviewRequestCurrent(request)) {
        this.reviewContexts.delete(request.id);
        logger.info('Discarding stale cross-model review after a newer user turn', {
          instanceId: request.instanceId,
          reviewId: request.id,
        });
        this.emit('review:discarded', {
          instanceId: request.instanceId,
          reviewId: request.id,
          reviewStartedAt: request.timestamp,
          reason: 'superseded',
        });
        return;
      }
      if (batch.remoteError) logger.warn('Remote review collection failed', { error: batch.remoteError });
      const localParticipant = localPlan.participant(batch.localOutcome);
      const localReview = batch.localOutcome.status === 'used'
        ? [{ ...batch.localOutcome.review, source: 'local' as const }]
        : [];
      const successfulResults = [...batch.remoteReviews, ...localReview].map(withReadableEvidence);
      for (const result of successfulResults) recordReviewLifecycle({ reviewId: request.id, instanceId: request.instanceId,
        verdict: result.overallVerdict, reviewerId: result.reviewerId });
      const aggregated: AggregatedReview = {
        id: request.id,
        instanceId: request.instanceId,
        outputType: request.classification.type as ReviewOutputType,
        reviewDepth: request.reviewDepth,
        turnSeq: request.turnSeq,
        reviews: successfulResults,
        localReviewer: localParticipant,
        hasDisagreement: this.detectDisagreement(batch.remoteReviews),
        reviewStartedAt: request.timestamp,
        timestamp: Date.now(),
      };

      if (successfulResults.length === 0) {
        // Nothing was actually reviewed. Only surface a panel when the local
        // reviewer genuinely *failed* — worth flagging that the safety net
        // errored. A *skipped* local reviewer (or local review disabled) means
        // nothing ran at all, so route it to the quiet "all unavailable" state
        // instead of showing an empty "advisory only" review with no findings.
        if (settings.crossModelReviewLocalEnabled && localParticipant.status === 'failed') {
          this.addToHistory(request.instanceId, aggregated);
          this.emit('review:result', aggregated);
        } else {
          this.reviewContexts.delete(request.id);
          this.emit('review:all-unavailable', {
            instanceId: request.instanceId,
            reviewId: request.id,
            reviewStartedAt: request.timestamp,
          });
        }
        return;
      }

      this.reviewedTurns.finish(request, seq => this.instanceManager!.getTurnFileChanges(request.instanceId, seq));
      this.addToHistory(request.instanceId, aggregated);
      this.emit('review:result', aggregated);
    } catch (error) {
      if (!abort.signal.aborted) throw error;
    } finally {
      untrack();
      this.pendingReviews.delete(request.id);
      this.pendingReviewInstances.delete(request.id);
    }
  }

  private async collectSuccessfulReviews(
    request: ReviewDispatchRequest,
    checkers: CheckerCandidate[],
    timeoutSeconds: number,
    signal: AbortSignal,
  ): Promise<ReviewResult[]> {
    const attempted = new Set<string>();
    const successful: ReviewResult[] = [];
    // Candidates, not provider names. A licence-pinned plan is several checkers
    // on ONE Copilot seat with different models; keying by provider would run
    // just the first and silently ignore `crossModelReviewMaxReviewers`.
    let candidates = checkers.filter((c) =>
      (SUPPORTED_REVIEWER_CLIS as ReadonlySet<string>).has(normalizeReviewerCli(c.provider)));
    const desiredCount = candidates.length;
    // Honour the user's configured reviewer order when picking fallbacks too,
    // so a failed active reviewer is replaced by the next one in priority order.
    const preferredOrder = normalizeReviewerCliList(getSettingsManager().getAll().crossModelReviewProviders as string[]);

    while (candidates.length > 0 && successful.length < desiredCount) {
      signal.throwIfAborted();
      for (const checker of candidates) attempted.add(normalizeReviewerCli(checker.provider));

      const results = await Promise.allSettled(
        candidates.map(checker =>
          this.executeOneReview(
            request, normalizeReviewerCli(checker.provider), timeoutSeconds, signal, checker.model,
          ),
        )
      );

      for (const result of results) {
        if (result.status === 'fulfilled' && result.value) {
          successful.push(result.value);
        }
      }

      signal.throwIfAborted();
      const remaining = desiredCount - successful.length;
      if (remaining <= 0) break;

      // Inside a protected enterprise scope the plan IS the permitted universe.
      // Widening reaches into the general reviewer pool, which would take
      // employer code off its own licence to replace a failed checker.
      if (request.licencePinned) break;

      const widened = this.reviewerPool.selectReviewers(
        normalizeReviewerCli(request.primaryProvider),
        remaining,
        Array.from(attempted),
        preferredOrder,
      );
      candidates = resolveCheckerPlan(widened, {
        ...(request.primaryProvider ? { implementerProvider: request.primaryProvider } : {}),
        ...(request.implementerModel ? { implementerModel: request.implementerModel } : {}),
        workingDirectory: request.workingDirectory,
        context: 'crossModelReview.widened',
      }).candidates;
    }

    return successful;
  }

  private async executeOneReview(request: ReviewDispatchRequest, cliType: string, timeoutSeconds: number, signal: AbortSignal, plannedModelForCli?: string): Promise<ReviewResult | null> {
    const startTime = Date.now();
    const reviewerCli = normalizeReviewerCli(cliType);
    if (this.reviewerPool.isValidationRetired(reviewerCli)) return null;
    const breaker = getCircuitBreakerRegistry().getBreaker(`cross-review-${reviewerCli}`, {
      failureThreshold: 3, resetTimeoutMs: 60000,
      trackSlowCalls: false, // a normal review outlasts the breaker's 10-second slow call; count failures only
    });

    // Codex and Antigravity are slow: a tiered review at default effort blows
    // the per-review deadline because the configured `timeout` is the
    // adapter's absolute total process budget. Force structured depth + low
    // reasoning effort for codex only, and give both a provider-specific
    // timeout floor; other reviewers keep the configured depth and timeout.
    // Declared in the outer scope so the parse below uses the same depth the
    // adapter was prompted with.
    const isCodex = reviewerCli === 'codex';
    const effectiveDepth: 'structured' | 'tiered' = isCodex ? 'structured' : request.reviewDepth;
    const timeoutMs = resolveReviewerTimeoutMs(reviewerCli, timeoutSeconds);

    // One operation deadline covers the initial send and its single
    // format-repair retry, so a hanging repair can't buy the reviewer a
    // second full timeout window. `deadlineExceeded` distinguishes this from
    // an upstream cancellation in the catch block below — both reject through
    // the same combined signal with the same "Review cancelled" message.
    const deadlineController = new AbortController();
    let deadlineExceeded = false;
    const deadlineTimer = setTimeout(() => {
      deadlineExceeded = true;
      deadlineController.abort();
    }, timeoutMs);
    const operationSignal = combineAbortSignals([signal, deadlineController.signal]);

    try {
      const outcome = await breaker.execute(async () => {
        if (operationSignal.aborted) throw new Error('Review cancelled');
        if (this.isPaused || getPauseCoordinator().isPaused()) throw new Error('Review skipped while Harness is paused');

        const resolvedCli = await resolveCliType(reviewerCli as SettingsCliType);
        operationSignal.throwIfAborted();
        // A policy-chosen model wins over the per-provider setting — that is how
        // a checker ends up on a different family. Absent = policy left this
        // checker alone, so existing resolution stands (incl. Antigravity's plan).
        const plannedModel = plannedModelForCli;
        const configuredModel = plannedModel ?? resolveReviewerModelOverride(reviewerCli);
        const reviewerModels = reviewerCli === 'antigravity' && !plannedModel
          ? resolveAntigravityReviewModelPlan(
              configuredModel,
              getProviderQuotaService().getSnapshot('antigravity'),
            )
          : [configuredModel];

        for (const [modelIndex, reviewerModel] of reviewerModels.entries()) {
          // Copilot account routing: a review is an automatic surface, so a
          // manual-only profile must not be reachable from here.
          const reviewerSpawnOptions = await attachProviderRoutes(
            resolvedCli,
            {
              workingDirectory: request.workingDirectory,
              instanceId: request.instanceId,
              jobId: request.id,
              sessionKind: 'review',
              timeout: timeoutMs,
              yoloMode: false,
              ...(resolvedCli === 'claude' ? { readOnlyReview: true, maxTurns: CLAUDE_REVIEWER_MAX_TURNS, maxBudgetUsd: 1, noSessionPersistence: true,
                readOnlyReviewDirs: changedReposOutside(request.workingDirectory, request.changedFiles ?? []) } : {}),
              ...(isCodex ? { reasoningEffort: 'low' as const } : {}),
              // When no override is configured, leave `model` unset so the
              // reviewer CLI uses its own default/auto routing.
              ...(reviewerModel ? { model: reviewerModel } : {}),
              // WS14: Claude one-shots take the verdict schema natively.
              ...(resolvedCli === 'claude'
                ? { jsonSchema: serializeReviewResultJsonSchema(effectiveDepth) }
                : {}),
            },
            'review',
          );
          operationSignal.throwIfAborted();
          const adapter = getProviderRuntimeService().createAdapter({
            cliType: resolvedCli,
            options: reviewerSpawnOptions,
          });
          const finishConsult = trackConsultAdapter(adapter, async () => {
            if (isTerminableAdapter(adapter)) await adapter.terminate(false);
          });

          let cancelled = false;
          try {
            if (!isCliAdapterLike(adapter)) {
              throw new Error(`CLI adapter "${reviewerCli}" does not support sendMessage`);
            }

            if (operationSignal.aborted || this.isPaused || getPauseCoordinator().isPaused()) {
              throw new Error('Review cancelled');
            }

            const prompt = effectiveDepth === 'tiered'
              ? buildTieredReviewPrompt(request.taskDescription, request.content, undefined, request.changedFiles)
              : buildStructuredReviewPrompt(request.taskDescription, request.content, undefined, request.changedFiles);
            logPromptInjection(`${effectiveDepth}Review`, prompt, request.instanceId);
            const usageContext = {
              purpose: 'cross-model-review',
              taskType: `cross-model-review:${request.trigger ?? 'automatic'}`,
              correlationId: request.id,
              instanceId: request.instanceId,
              provider: resolvedCli,
              model: reviewerModel,
            };

            const initialResponse = await sendAbortableReviewerMessage(
              adapter,
              { role: 'user', content: prompt },
              operationSignal,
              () => { cancelled = true; },
              usageContext,
            );

            if (initialResponse.metadata?.['budgetExceeded'] === true) throw new Error('Reviewer budget exceeded');

            const initialParsed = this.parseReviewResponse(reviewerCli, initialResponse.content, effectiveDepth, Date.now() - startTime);
            if (initialParsed) return { result: initialParsed, repaired: false };

            if (isLikelyReviewRefusal(initialResponse.content)) {
              logger.warn('Reviewer refused the review request', { cliType: reviewerCli, reviewId: request.id, model: reviewerModel });
            } else {
              // A blank reply holds nothing to reformat, so the one retry asks for the review again.
              const blank = !initialResponse.content.trim();
              logger.info(blank ? 'Reviewer reply was empty — asking for the review once more'
                : 'Reviewer response failed validation — attempting one format-repair retry',
              { cliType: reviewerCli, reviewId: request.id, model: reviewerModel });
              const retryPrompt = blank ? buildReviewReaskPrompt(prompt) : buildReviewFormatRepairPrompt(effectiveDepth, initialResponse.content);
              logPromptInjection(`${effectiveDepth}${blank ? 'Reask' : 'Repair'}`, retryPrompt, request.instanceId);
              const retryResponse = await sendAbortableReviewerMessage(
                adapter,
                { role: 'user', content: retryPrompt },
                operationSignal,
                () => { cancelled = true; },
                usageContext,
              );
              if (retryResponse.metadata?.['budgetExceeded'] === true) throw new Error('Reviewer budget exceeded');
              const retryParsed = this.parseReviewResponse(reviewerCli, retryResponse.content, effectiveDepth, Date.now() - startTime);
              if (retryParsed) return { result: retryParsed, repaired: !blank };
              logger.warn('Reviewer retry response also failed validation', {
                cliType: reviewerCli,
                reviewId: request.id,
                model: reviewerModel,
              });
            }

            if (modelIndex < reviewerModels.length - 1) {
              logger.info('Retrying Antigravity review with fallback model', {
                reviewId: request.id,
                fromModel: reviewerModel,
                toModel: reviewerModels[modelIndex + 1],
              });
            }
          } finally {
            if (!cancelled) {
              await finishConsult().catch((cleanupError: unknown) => {
                logger.warn('Review adapter cleanup failed', {
                  cliType: reviewerCli,
                  error: cleanupError instanceof Error ? cleanupError.message : String(cleanupError),
                });
              });
            }
          }
        }
        return { result: null, repaired: false };
      }, signal);

      if (signal.aborted) throw new Error('Review cancelled');
      if (!outcome.result) {
        this.reviewerPool.recordValidationFailure(reviewerCli);
        logger.warn('Skipping unparseable reviewer response', { cliType: reviewerCli, reviewId: request.id });
        return null;
      }

      this.reviewerPool.recordSuccess(reviewerCli);
      logger.info('Review completed', {
        cliType: reviewerCli,
        reviewId: request.id,
        durationMs: Date.now() - startTime,
        repaired: outcome.repaired,
      });
      return outcome.result;
    } catch (err) {
      if (signal.aborted) throw new Error('Review cancelled', { cause: err });
      if (deadlineExceeded) {
        this.reviewerPool.recordFailure(reviewerCli);
        logger.warn('Review exceeded its operation deadline', { cliType: reviewerCli, reviewId: request.id, timeoutMs });
        throw new Error(`Reviewer "${reviewerCli}" exceeded its ${timeoutMs}ms review deadline`);
      }
      const message = err instanceof Error ? err.message : String(err);
      // A seat only reveals what it serves by refusing; without this the same
      // refused model is re-chosen on every future dispatch for that seat.
      learnFromCheckerFailure(request.copilotProfileId, message);
      if (isReviewerRateLimitError(message)) {
        this.reviewerPool.markRateLimited(reviewerCli);
        // Surface it: a rate-limited/quota-capped reviewer is silently skipped
        // by selectReviewers, so without this the only trace is app.log. Lets
        // the UI show when a subscription reviewer (e.g. Grok Build) hits its cap.
        this.emit('review:reviewer-rate-limited', {
          instanceId: request.instanceId,
          reviewId: request.id,
          cliType: reviewerCli,
        });
      } else {
        this.reviewerPool.recordFailure(reviewerCli);
      }
      logger.warn('Review failed', { cliType: reviewerCli, error: message });
      throw err;
    } finally {
      clearTimeout(deadlineTimer);
    }
  }

  async runHeadlessReview(request: HeadlessReviewRequest) {
    return runTrackedConsult(async signal => {
    // `aio review` is a plain Node/tsx entrypoint. In that process Electron's
    // `app` and userData path do not exist, so electron-store can reject before
    // the routing layer reaches its own manager-unavailable fallback. A missing
    // settings manager means no persisted local-review configuration is
    // available; use the immutable defaults while preserving normal persisted
    // settings in every Electron-hosted call.
    const settings = readHeadlessReviewSettings();
    return runHeadlessReviewCommand({ ...request, signal }, {
      host: this.reviewExecutionHost,
      resolveReviewers: (headlessRequest) => this.resolveHeadlessReviewers(headlessRequest),
      localEnabled: settings.crossModelReviewLocalEnabled === true,
      createLocalPlan: ({ workspaceRoot, taskDescription, content, reviewDepth, signal }) =>
        createLocalReviewExecutionPlan({
          enabled: settings.crossModelReviewLocalEnabled,
          selectorId: settings.crossModelReviewLocalSelectorId ?? '',
          auxiliaryQualityModel: settings.auxiliaryLlmQualityModel ?? '',
          timeoutSeconds: settings.crossModelReviewLocalTimeout ?? 120,
          maxToolRounds: settings.crossModelReviewLocalMaxToolRounds ?? 12,
          inventory: settings.crossModelReviewLocalEnabled ? this.localModelInventory.list() : [],
          ...(this.localModelInventory.resolveTarget
            ? { resolveTarget: (selectorId: string) => this.localModelInventory.resolveTarget!(selectorId) }
            : {}),
          reviewer: this.localReviewer,
          request: { workspaceRoot, taskDescription, content, reviewDepth },
          signal,
        }),
    });
    }, request.signal);
  }

  private async resolveHeadlessReviewers(request: HeadlessReviewRequest): Promise<CheckerCandidate[]> {
    // An explicit empty reviewer list means ZERO remote reviewers — the local-only
    // fresh-eyes pass and `aio review --reviewers none` both rely on it. Only an
    // absent list means "pick for me", where an exhausted pool should still yield
    // a checker inside an enterprise scope.
    const explicitlyNone = Array.isArray(request.reviewers) && request.reviewers.length === 0;
    const plan = resolveCheckerPlan(await this.resolveHeadlessProviders(request), {
      ...(request.primaryProvider ? { implementerProvider: request.primaryProvider } : {}),
      ...(request.primaryModel ? { implementerModel: request.primaryModel } : {}),
      workingDirectory: request.cwd,
      context: 'crossModelReview.headless',
      minCheckers: explicitlyNone ? 0 : 1,
    });
    if (plan.candidates.length === 0 && plan.blockedReason) {
      logger.warn('Headless review has no eligible checker', {
        target: request.target,
        blockedReason: plan.blockedReason,
      });
    }
    const max = request.maxReviewers;
    return typeof max === 'number' && Number.isFinite(max) && max > 0 ? plan.candidates.slice(0, Math.floor(max)) : plan.candidates;
  }

  /**
   * Providers the existing selection logic would have used, before the checking
   * policy decides their models.
   *
   * An absent `primaryProvider` means the caller genuinely does not know who
   * implemented the work. It is passed through as the empty string, which
   * excludes nothing — the previous `?? 'claude'` default silently barred Claude
   * from every review whose caller had not been updated to pass an implementer,
   * which for a Codex or Copilot session removed the single most useful checker.
   */
  private async resolveHeadlessProviders(request: HeadlessReviewRequest): Promise<string[]> {
    const max = typeof request.maxReviewers === 'number' && Number.isFinite(request.maxReviewers) && request.maxReviewers > 0 ? Math.floor(request.maxReviewers) : undefined;
    const primaryProvider = request.primaryProvider
      ? normalizeReviewerCli(request.primaryProvider)
      : '';

    if (request.reviewers) {
      return normalizeAgenticReviewerCliList(request.reviewers)
        .filter((reviewer) => reviewer !== primaryProvider).slice(0, max);
    }

    await this.refreshAvailability();
    const settings = getSettingsManager().getAll();
    const preferredReviewers = normalizeReviewerCliList(settings.crossModelReviewProviders as string[]);
    return this.reviewerPool.selectReviewers(
      primaryProvider,
      max !== undefined ? Math.min(max, settings.crossModelReviewMaxReviewers) : settings.crossModelReviewMaxReviewers,
      [],
      preferredReviewers,
    );
  }

  // === Response Parsing ===

  private parseReviewResponse(reviewerId: string, rawResponse: string, reviewDepth: 'structured' | 'tiered', durationMs: number): ReviewResult | null {
    return parseCrossModelReviewResponse(reviewerId, rawResponse, reviewDepth, durationMs);
  }

  // === Disagreement Detection ===

  private detectDisagreement(reviews: ReviewResult[]): boolean {
    if (reviews.length === 0) return false;
    return reviews.some(reviewResultHasConcerns);
  }

  // === Review History ===

  getReviewHistory(instanceId: string): AggregatedReview[] {
    return this.reviewHistory.get(instanceId) ?? [];
  }

  getReviewContext(reviewId: string): ReviewDispatchRequest | null {
    return this.reviewContexts.get(reviewId) ?? null;
  }

  /** The person dismissed these concerns, so they are never sent to the agent later. */
  dismissReview(instanceId: string, reviewId: string): void { this.emit('review:dismissed', { instanceId, reviewId }); }

  /** The concerns went to the agent without a click, so the window stops offering them. */
  markFollowUpSent(instanceId: string, reviewId: string): void {
    recordReviewLifecycle({ reviewId, instanceId, action: 'auto-ask-primary' });
    this.emit('review:follow-up-sent', { instanceId, reviewId });
  }

  private isReviewRequestCurrent(request: ReviewSource): boolean {
    return reviewSourceIsCurrent(request, this.instanceManager?.getInstance(request.instanceId), this.userTurnEpoch.get(request.instanceId) ?? 0);
  }

  private addToHistory(instanceId: string, review: AggregatedReview): void {
    let history = this.reviewHistory.get(instanceId);
    if (!history) {
      history = [];
      this.reviewHistory.set(instanceId, history);
    }
    history.push(review);
    if (history.length > MAX_REVIEW_HISTORY) {
      const removed = history.splice(0, history.length - MAX_REVIEW_HISTORY);
      for (const entry of removed) {
        this.reviewContexts.delete(entry.id);
      }
    }
  }

  // === Availability ===

  private async refreshAvailability(): Promise<void> {
    try {
      const detection = CliDetectionService.getInstance();
      const result = await detection.detectAll();
      const available = normalizeReviewerCliList(result.available.map(c => c.name));
      const settings = getSettingsManager().getAll();
      const configured = normalizeReviewerCliList(settings.crossModelReviewProviders as string[]);
      // An empty `configured` means "auto-pick whatever is installed", so an
      // operator-excluded provider would rejoin the pool the moment the reviewer
      // list is cleared. Filter at the pool boundary so neither branch can
      // reintroduce one.
      const effectiveList = filterProvidersForAutomation(
        configured.length > 0
          ? configured.filter(p => available.includes(p))
          : available,
        'crossModelReview',
      );

      // Surface configured reviewers that detection could not find. Without this
      // a top-priority reviewer (e.g. antigravity) silently drops out of the
      // pool and its slot is handed to the next available CLI (e.g. copilot)
      // with no trace — the exact failure where copilot burned usage while
      // antigravity showed zero. Deduped by the dropped set so we only warn/emit
      // when the set changes, not on every refresh.
      if (configured.length > 0) {
        const dropped = configured.filter(p => !available.includes(p));
        const detected = result.detected ?? [];
        const detail = dropped.map(name => {
          const info = detected.find(d => normalizeReviewerCli(d.name) === name);
          return { cli: name, error: info?.error ?? 'not detected on PATH' };
        });
        // Keep the snapshot current every refresh (used by getStatus rehydration),
        // even when the set is unchanged and we skip the emit below.
        this.unavailableReviewers = detail;
        const key = dropped.slice().sort().join(',');
        if (key !== this.lastUnavailableKey) {
          this.lastUnavailableKey = key;
          if (dropped.length > 0) {
            logger.warn('Configured cross-model reviewer(s) unavailable — excluded from pool', {
              dropped,
              available,
              detail,
            });
          }
          // Emit even when the set is now empty so the UI clears stale badges
          // once a reviewer (e.g. agy after a PATH fix) comes back.
          this.emit('review:reviewer-unavailable', { dropped: detail });
        }
      } else {
        // No configured reviewers → nothing can be "dropped"; reset so re-adding
        // reviewers later re-emits instead of being deduped against a stale key.
        this.unavailableReviewers = [];
        this.lastUnavailableKey = '';
      }

      this.reviewerPool.setAvailable(effectiveList);
    } catch (err) {
      logger.warn('CLI detection failed', { error: String(err) });
    }
  }

  getStatus(): CrossModelReviewStatus {
    const settings = getSettingsManager().getAll();
    return {
      enabled: settings.crossModelReviewEnabled,
      dailyUsage: getReviewDailyUsage(settings.crossModelReviewDailyLimit ?? DEFAULT_SETTINGS.crossModelReviewDailyLimit),
      reviewers: this.reviewerPool.getStatus(),
      pendingReviews: this.pendingReviews.size,
      unavailableReviewers: this.unavailableReviewers,
    };
  }

  // === Cleanup ===

  abortSupersededReviews(instanceId: string, userTurnStarted = false): void {
    if (this.stopped) return;
    if (userTurnStarted) this.userTurnEpoch.set(instanceId, (this.userTurnEpoch.get(instanceId) ?? 0) + 1);
    if (userTurnStarted) this.buffers.delete(instanceId); // Unreviewed replies must not go out with the next turn's files.
    for (const [reviewId, owner] of this.pendingReviewInstances) {
      const context = this.reviewContexts.get(reviewId);
      if (owner !== instanceId || !context || (!userTurnStarted && this.isReviewRequestCurrent(context))) continue;
      this.pendingReviews.get(reviewId)?.abort();
      this.pendingReviews.delete(reviewId); this.pendingReviewInstances.delete(reviewId); this.reviewContexts.delete(reviewId);
      this.emit('review:discarded', { instanceId, reviewId, reviewStartedAt: context.timestamp, reason: 'superseded' });
    }
  }

  cancelPendingReviews(instanceId: string): void {
    for (const [reviewId, instId] of this.pendingReviewInstances) {
      if (instId === instanceId) {
        const abort = this.pendingReviews.get(reviewId);
        if (abort) {
          abort.abort();
          this.pendingReviews.delete(reviewId);
        }
        this.pendingReviewInstances.delete(reviewId);
      }
    }
    for (const perChat of [this.buffers, this.reviewedTurns, this.userTurnEpoch, this.lastReviewTime, this.reviewHistory]) perChat.delete(instanceId);
    for (const [reviewId, context] of this.reviewContexts) {
      if (context.instanceId === instanceId) {
        this.reviewContexts.delete(reviewId);
      }
    }
  }

  shutdown(): void {
    this.stopped = true;
    if (this.rateLimitTimer) clearInterval(this.rateLimitTimer);
    this.rateLimitTimer = null;
    if (this.availabilityRefreshTimer) clearInterval(this.availabilityRefreshTimer);
    this.availabilityRefreshTimer = null;
    for (const abort of this.pendingReviews.values()) abort.abort();
    this.pendingReviews.clear();
    this.pendingReviewInstances.clear();
    this.buffers.clear();
    this.reviewHistory.clear();
    this.reviewContexts.clear();
    this.lastReviewTime.clear();
    this.reviewedTurns.clear();
    this.userTurnEpoch.clear();
    const pauseCoordinator = getPauseCoordinator();
    pauseCoordinator.removeListener('pause', this.handlePause);
    pauseCoordinator.removeListener('resume', this.handleResume);
    this.removeAllListeners();
    this.initialized = false;
  }

  private cancelAllPendingReviews(reason: string): void {
    this.reviewGeneration++;
    const pending = [...this.pendingReviews];
    this.pendingReviews.clear(); this.pendingReviewInstances.clear();
    for (const [reviewId, abort] of pending) {
      abort.abort();
      const context = this.reviewContexts.get(reviewId); this.reviewContexts.delete(reviewId);
      if (context) this.emit('review:discarded', { instanceId: context.instanceId, reviewId, reviewStartedAt: context.timestamp, reason });
    }
    logger.info('Cancelled pending cross-model reviews', { reason });
  }
}

export function getCrossModelReviewService(): CrossModelReviewService {
  return CrossModelReviewService.getInstance();
}
