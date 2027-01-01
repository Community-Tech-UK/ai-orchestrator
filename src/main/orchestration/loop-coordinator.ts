/**
 * Loop Coordinator
 *
 * Per-chat-session loop orchestration with structural progress detection,
 * verification-gated completion, and boundary-only child invocation through
 * `loop:invoke-iteration`. The coordinator never asks the agent whether it is
 * stuck; stuck/done decisions come from hashes, counters, files, and gates.
 */

import { EventEmitter } from 'events';
import { consumeGlobalPauseInterruption, loopRoundAdmitted, pauseLoopForGlobalPause, syncLoopGlobalPauseClock } from './loop-work-admission';
import { pauseLoopGlobalClock } from './loop-active-clock';
import { isFinishedAwaitingSignOff } from '../../shared/attention/loop-pause';
import { randomUUID } from 'crypto';
import * as path from 'path';
import { setTimeout as rawSetTimeout } from 'node:timers';
import { getLogger } from '../logging/logger';
import {
  defaultCrossModelReviewConfig,
  type LoopConfig,
  type LoopFinalAuditResult,
  type LoopIteration,
  type LoopStage,
  type LoopState,
  type LoopWorktreeLifecycle,
  type LoopStreamEvent,
  type CompletionSignalEvidence,
  type ProgressSignalEvidence,
  type LoopTerminalIntent,
  type NextObjectivePlanner,
  coercePendingInput,
  createLoopPendingInput,
  type LoopPendingInput,
  type LoopPendingInputKind,
  type LoopQueueDrainMode,
  type LoopPendingInputSource,
} from '../../shared/types/loop.types';
import {
  LoopCompletionDetector,
  CompletedFileWatcher,
  parseAgentMoreWorkRemaining,
  type VerifyOutcome,
} from './loop-completion-detector';
import { queueQuietTurnNudge } from './loop-idle-nudge';
import {
  maybeParkReviewDrivenRun,
  pauseLoopForNoProgress,
  resolveParkSignal,
} from './loop-nonconvergence';
import { rejectCompletionOnStaleArtifacts } from './loop-artifact-freshness';
import { handleFailedAttempt, timedOutStepOutcome } from './loop-attempt-review-pause';
import { resetFinishBudget, updateFinishPhase, type ReviewDrivenTerminal } from './loop-finish-phase';
import { applyReviewDrivenTerminal } from './loop-review-driven-terminal';
import { stageMergeHold } from './loop-merge-hold';
import { noteBuilderSpend, foldPingPongSpend } from './loop-spend-ledger';
import { reviewBudgetExceeded } from './loop-review-budget';
import { applyOutstandingCompletionGate } from './loop-outstanding-completion';
import { regenerateLoopPlanOnStall } from './loop-plan-regeneration-runtime';
import { getLoopStore } from './loop-store';
import { wireLoopCompletionWatcher } from './loop-completion-watcher-runtime';
import { LoopProgressDetector } from './loop-progress-detector';
import { LoopStageMachine } from './loop-stage-machine';
import { resolveLoopArtifactPaths } from './loop-artifact-paths';
import {
  saveLoopAttachments,
  cleanupLoopAttachments,
  renderAttachmentBlock,
  ensureLoopAttachmentsIgnored,
} from './loop-attachments';
import type { LoopAttachment } from '@contracts/schemas/loop';
import {
  buildLoopControlEnv,
  cleanupLoopControl,
  cloneIntentWithStatus,
  prepareLoopControl,
  publicLoopControlMetadata,
  summarizeLoopControlPrompt,
  writeLoopControlFile,
  type LoopControlRuntime,
} from './loop-control';
import { invokeLoopChildIteration, loopPromptSurface, type LoopPromptSurface } from './loop-child-invoker';
import { harnessStopLoopEndReason, isHarnessStopError } from '../../shared/utils/harness-stop';
import { LoopColdCacheTracker } from './loop-cold-cache';
import { computeWorkHash } from './loop-work-hash';
import { detectConvergeUntilCleanIntent, resolveLoopGoalIntent } from './loop-intent';
import {
  boundFullOutput,
  applyVerifyOutcomeToIteration,
  buildOperatorReviewPauseMessages,
  completedPlanWatchDirs,
  confirmLoopStablyStopped,
  excerpt,
  jaccard,
  selectedVerifyFailureKind,
  sleep,
  verifyFailureIntervention,
} from './loop-coordinator-utils';
import { runLoopVerify } from './loop-verify-runner';
import { hasMatchingVerificationExecution, resolveCompletion } from './evidence-resolver';
import {
  captureAndPersistLoopRepoBaseline,
  ensureLoopRepoBaselineForRestore,
  runLoopFinalAudit,
  runLoopPreflight,
  writeLoopPreflightArtifact,
} from './loop-audit-runtime';
import { loopExecutionCwd, loopStateCwd } from './loop-cwd';
import { EvidenceStore } from './evidence-store';
import { VerificationRunRecorder } from './verification-run-recorder';
import type { VerificationRunStore } from './verification-run-store';
import { LoopVerificationRunLedger } from './loop-verification-run-ledger';
import {
  recordCompletionEvidence as recordCompletionEvidenceToStore,
  type CompletionEvidenceInput,
} from './loop-coordinator-evidence-recorder';
import { summarizeVerifyOutput } from './verify-output-summarizer';
import { getRLMDatabase } from '../persistence/rlm-database';
import {
  defaultFreshEyesReviewer,
  type FreshEyesReviewer,
} from './loop-fresh-eyes-reviewer';
import {
  applySemanticProgressModifier,
  defaultSemanticProgressReviewer,
  type LoopSemanticProgressReviewer,
} from './loop-semantic-progress';
import {
  defaultCleanReviewClassifier,
  type LoopCleanReviewClassifier,
} from './loop-clean-review-classifier';
import { enforceReviewBackEdgeAction } from './loop-review-backedge';
import {
  buildEnvelopeRewrapCorrection,
  detectMalformedCompletionEnvelope,
} from './loop-envelope-rewrap';
import { defaultBranchSelector, type LoopBranchSelector } from './loop-branch-select';
import { defaultLoopMemoryStore, type LoopMemoryStore } from './loop-memory';
import { applyLoopContextSurvivalDecision, defaultLoopContextSurvivalManager, type LoopContextSurvivalManager } from './loop-context-survival';
import {
  decideDegradedRetry,
  resolveAttemptEvidence,
  unreplayableAttemptResult,
  withoutAttemptReviewEndEvidence,
  type LoopInvocationAttemptEvidence,
} from './loop-invocation-attempt';
import {
  classifyDegradedIteration as classifyDegradedIterationHelper,
  drainFollowUpsForCompletion,
  evaluatePostCompactionCanaryPause,
  isCircuitBreakerOpenError,
  isToolchainClassBlock as isToolchainClassBlockHelper,
  runWorkspaceLivenessProbe as runWorkspaceLivenessProbeHelper,
} from './loop-coordinator-block-utils';
import { ackLeasedInterventions, prepareIterationInterventions } from './loop-intervention-lease';
import { reconcileImportedIntentOrphans } from './loop-imported-intent-reconcile';
import { defaultLoopExplorationConfig } from '../../shared/types/loop.types';
import type {
  ProviderId,
  ProviderQuotaSnapshot,
} from '../../shared/types/provider-quota.types';
import type { ProviderLimitLedger } from '../core/system/provider-limit-ledger';
import { isLoopProviderLimitOutput } from './loop-copilot-limit';
import { transportOutagePauseReason } from './loop-transport-failure-output';
import { resolveIterationCost } from './loop-iteration-cost';
import { prepareLoopIterationPrompt } from './loop-iteration-prompt';
import { recordLoopThreadCaps } from './loop-goal-reanchor';
import { isParkingDecision } from './loop-quota-throttle';
import {
  DEFAULT_ITERATION_TIMEOUT_MS,
  LOOP_BREAKER_OPEN_BACKOFF_MS,
  LOOP_MAX_BREAKER_OPEN_WAITS,
  LOOP_TRANSPORT_FAILURE_BACKOFF_MS,
  type LoopAdapterCleanupHook,
  type LoopChildResult,
  type LoopIntentPersistHook,
  type LoopIterationHook,
  type LoopPreIterationHook,
  type LoopResumeTrigger,
  type LoopRuntimeContext,
  type ProviderLimitResumeScheduler,
} from './loop-coordinator.types';
import { LoopLifecycleStateManager } from './loop-lifecycle-state-manager';
import { LoopCompletionContextStore } from './loop-completion-context-store';
import { LoopPreIterationGuard } from './loop-pre-iteration-guard';
import {
  finishCapWrapUpTurn,
  hydrateCapWrapUpStore,
  resolveCapWrapUpIntent,
} from './loop-cap-wrap-up-runtime';
import { LoopBlockedFileHandler } from './loop-blocked-file-handler';
import { LoopProviderLimitHandler } from './loop-provider-limit-handler';
import { streamLoopEvents } from './loop-stream';
import {
  evaluateReviewDrivenCompletion as evaluateReviewDrivenCompletionGate,
  isReviewDrivenProductionChange,
  runFreshEyesReviewGate as runFreshEyesReviewGateHelper,
  trackRepeatedCompletionEvidence,
  type FreshEyesGateResult,
} from './loop-coordinator-completion-gates';
import {
  evaluatePingPongCompletion as evaluatePingPongCompletionGate,
  type PingPongTerminal,
} from './loop-pingpong-completion';
import { runLoopAutoUnstick } from './loop-auto-unstick';
import { handleLoopFinalAuditBlockedCompletion, handleVerifiedNoChangeReviewDrivenCompletion } from './loop-final-audit-blocked-completion';
import { isVerifiedNoChangeCompletionClaim } from './loop-verified-completion-claim';
import type { PingPongReviewer } from './agentic-pingpong-reviewer';
import type { PingPongSubject } from '../../shared/types/loop-pingpong.types';
import {
  captureLoopOutstanding,
  canRegenerateLoopPlanOnStall,
  checkLoopHardCaps,
  cloneLoopStateForBroadcast,
  blindReviewerWorkspaceStartError,
  emitNonGitReviewWorkspaceWarning,
  materializeLoopConfig,
  moveBlockedFileAside as moveBlockedFileAsideHelper,
  preflightBlockedSignal,
  rememberLoopTerminalIntent,
  recordLoopPause, pauseHasOwnNotice,
  readBlockedFileIfPresent as readBlockedFileIfPresentHelper,
  clearFreshEyesReuseCache,
  reconcileRestoredLoopState,
  resourceGovernorPauseSignal,
  syntheticChildResultFromTerminalIntent as syntheticChildResultFromTerminalIntentHelper,
} from './loop-coordinator-state-helpers';
import {
  pauseForBlockIntentAction,
  scheduleWakeupIntent,
  type ScheduledWakeup,
} from './loop-terminal-intent-actions';
import {
  isActiveLoopRuntimeState,
  isParkedLoopRuntimeState,
  isStickyWaitingForInput,
  isTerminalLoopRuntimeState,
  isTerminalLoopRuntimeStatus, isWaitingOnTimer,
} from './loop-runtime-status';
import { recordLoopLearningForState } from './loop-learning-recorder';
import { assemblePlanStageContext } from './loop-prior-context';
import { CodeRetrievalService } from '../codemem/code-retrieval-service';
import { getLessonStore } from '../memory/lesson-store';
import { getRecallTraceStore } from '../memory/retrieval-eval/recall-trace-store';
import { getSettingsManager } from '../core/config/settings-manager';
import { notifyLoopTerminal } from './loop-terminal-notification';
import { notifyLoopPaused } from './loop-pause-notification';
import { reportInterventionReceipts } from './intervention-receipt';
import { clearInFlightIteration } from './loop-state-helpers';
import { captureReviewLessonForVerdict } from './loop-review-lesson-capture-wiring';
import { creditSurfacedLessonUse } from './loop-lesson-use-credit';
import {
  computeObjectiveEvidenceKey,
  isLedgerConvergenceStalled,
  unresolvedKnownTaskIds,
  updateLedgerConvergence,
} from './loop-ledger-progress';
import { lintTaskLedger } from './loop-ledger-lint';
import { importTerminalIntentsForBoundary as importTerminalIntentsForBoundaryHelper } from './loop-terminal-intent-importer';
import type { LoopCheckpoint, LoopCheckpointContext } from './loop-checkpoint';
import type { LongRunResourceDecision } from '../runtime/long-run-resource-governor';
import { createAuxiliaryNextObjectivePlanner } from './loop-next-objective-planner';
import { LoopPingPongReviewAbortRegistry } from './loop-pingpong-review-abort';
import { getWorktreeManager } from '../workspace/git/worktree-manager';
import { verifyManagedWorktreeOwnership } from '../workspace/git/worktree-cleanup';
import { routeClassifiedLoopInvocationFailure } from './loop-invocation-error-routing';
import { LoopFailoverRunner } from './loop-failover';
import { cleanupLoopWorktreeAfterTerminate } from './loop-worktree-termination-cleanup';
import { evaluateReviewStall } from './loop-review-stall-policy';
import { chargeFailedAttemptUsage } from './loop-failed-attempt-usage';
import { ownProductionChanges } from './loop-own-changes';
import { startVerifyBaseline } from './loop-verify-baseline';
import { classifyVerifyAgainstBaseline } from './loop-verify-baseline-compare';
import { getElectronUserDataPath } from '../logging/log-paths';
import { tmpdir } from 'node:os';
import { OUTSTANDING_INFO_HEADING } from './loop-stage-files';
export { computeWorkHash } from './loop-work-hash';
export type {
  FreshEyesFinding,
  FreshEyesReviewer,
  FreshEyesReviewerInput,
  FreshEyesReviewerResult,
  FreshEyesSeverity,
} from './loop-fresh-eyes-reviewer';
export type {
  LoopAdapterCleanupHook,
  LoopChildInvocationCallbackResult,
  LoopChildInvocationError,
  LoopChildResult,
  LoopChildUsage,
  LoopIntentPersistHook,
  LoopIterationHook,
  LoopRuntimeContext,
  ProviderLimitResumeScheduleRequest,
  ProviderLimitResumeScheduler,
} from './loop-coordinator.types';

const logger = getLogger('LoopCoordinator');
type LoopResourceGovernor = (state: LoopState) => LongRunResourceDecision | null;

export class LoopCoordinator extends EventEmitter {
  private static instance: LoopCoordinator | null = null;

  override emit(eventName: string | symbol, ...args: unknown[]): boolean {
    if (eventName === 'loop:paused-no-progress') {
      const pause = recordLoopPause(args[0], (id) => this.lifecycle.getState(id));
      if (pause && !pauseHasOwnNotice(args[0])) notifyLoopPaused(pause.loopRunId, pause.reason);
    }
    return super.emit(eventName, ...args);
  }

  private lifecycle = new LoopLifecycleStateManager();
  /** Transient per-run convergence, reset, failover, and cap hints. */
  private completionContext = new LoopCompletionContextStore();
  private readonly coldCacheTracker = new LoopColdCacheTracker();
  private loopFailover = new LoopFailoverRunner({
    completionContext: this.completionContext,
    emit: (eventName, payload) => this.emit(eventName, payload),
  });
  /** Compatibility seam for existing black-box specs that inspect live state. */
  private get active(): Map<string, LoopState> {
    return this.lifecycle.statesForTesting();
  }
  /** Compatibility seam for evidence-journal specs that inspect convergence notes. */
  private get convergenceNotes(): Map<string, string> {
    return this.completionContext.convergenceNotesForHelpers();
  }
  private watchers = new Map<string, CompletedFileWatcher>();
  private restoredLoops = new Set<string>();
  private runtimeContexts = new Map<string, LoopRuntimeContext>();
  private loopControls = new Map<string, LoopControlRuntime>();
  private nextObjectivePlanners = new Map<string, NextObjectivePlanner>();
  private preIterationHooks: LoopPreIterationHook[] = [];
  private iterationHooks: LoopIterationHook[] = [];
  private intentPersistHook: LoopIntentPersistHook | null = null;
  private adapterCleanupHook: LoopAdapterCleanupHook | null = null;
  private resourceGovernor: LoopResourceGovernor | null = null;
  /** Prevents new child turns while storage maintenance owns the RLM DB. */
  private maintenanceGate: (() => boolean) | null = null;
  private startGuard: ((chatId: string) => void) | null = null;
  private preIterationGuard = new LoopPreIterationGuard({
    isCancelled: (loopRunId) => this.lifecycle.isCancelled(loopRunId),
    waitWhilePaused: (loopRunId) => this.waitWhilePaused(loopRunId),
    maintenanceActive: () => this.maintenanceGate?.() ?? false,
    getConvergenceNote: (loopRunId) => this.completionContext.getConvergenceNote(loopRunId),
    getCapWrapUp: (loopRunId) => this.completionContext.getCapWrapUp(loopRunId),
    setCapWrapUp: (loopRunId, cap) => this.completionContext.setCapWrapUp(loopRunId, cap),
    terminate: (state, status, reason) => this.terminate(state, status, reason),
    emit: (eventName, payload) => { this.emit(eventName, payload); },
    cloneStateForBroadcast: (state) => this.cloneStateForBroadcast(state),
    sleep,
    onCapWrapUp: (loopRunId, cap) => { logger.info('Loop cap reached — running one final wrap-up iteration', { loopRunId, cap }); },
  });
  private blockedFileHandler = new LoopBlockedFileHandler({
    readBlockedFile: readBlockedFileIfPresentHelper,
    isToolchainClassBlock: isToolchainClassBlockHelper,
    runLivenessProbe: runWorkspaceLivenessProbeHelper,
    moveBlockedFileAside: async (state, outcome) => {
      const loopControl = this.loopControls.get(state.id);
      return moveBlockedFileAsideHelper({
        state,
        outcome,
        loopControlDir: loopControl?.controlDir,
        warn: ({ errorCode, error }) => {
          logger.warn('Failed to move BLOCKED.md aside', {
            outcome,
            loopRunId: state.id,
            errorCode,
            error,
          });
        },
      });
    },
    setConvergenceNote: (loopRunId, note) => {
      this.completionContext.setConvergenceNote(loopRunId, note);
    },
    cloneStateForBroadcast: (state) => this.cloneStateForBroadcast(state),
    emit: (eventName, payload) => { this.emit(eventName, payload); },
    onOverridden: (loopRunId, probe) => {
      logger.info('BLOCKED.md override by liveness probe', { loopRunId, probe });
    },
    onPaused: (loopRunId, probeDetail) => {
      logger.info('Loop paused because the iteration wrote BLOCKED.md', {
        loopRunId,
        probeDetail,
      });
    },
  });
  private pingPongReviewAborts = new LoopPingPongReviewAbortRegistry();

  private progressDetector = new LoopProgressDetector();
  private completionDetector = LoopCompletionDetector.withActivity(this);
  /**
   * Injectable cross-model fresh-eyes reviewer. Defaults to the production
   * implementation that calls `CrossModelReviewService.runHeadlessReview`,
   * but tests (and future alternate runners) can swap it out without
   * mocking the entire orchestration service.
   */
  private freshEyesReviewer: FreshEyesReviewer = defaultFreshEyesReviewer;

  /** Override the fresh-eyes reviewer (tests / DI). */
  setFreshEyesReviewer(reviewer: FreshEyesReviewer): void {
    this.freshEyesReviewer = reviewer;
  }

  /**
   * Ping-pong agentic reviewer. Undefined ⇒ the dedicated branch uses the real
   * `agenticPingPongReviewer`. Resolved per-run inside the branch (NOT a shared
   * mutable global), so concurrent ping-pong + normal loops can't corrupt each
   * other. Injectable for tests.
   */
  private pingPongReviewer: PingPongReviewer | undefined;

  /** Optional plan/impl subject resolver (P6 intent classifier). */
  private pingPongSubjectResolver:
    | ((state: LoopState, fullOutput: string) => Promise<PingPongSubject>)
    | undefined;

  /** Override the ping-pong reviewer (tests / DI). */
  setPingPongReviewerForTesting(reviewer: PingPongReviewer): void {
    this.pingPongReviewer = reviewer;
  }

  /** Inject the ping-pong subject (plan/impl) resolver. */
  setPingPongSubjectResolver(
    resolver: (state: LoopState, fullOutput: string) => Promise<PingPongSubject>,
  ): void {
    this.pingPongSubjectResolver = resolver;
  }

  /**
   * LF-2 — semantic-progress reviewer. Injectable like the fresh-eyes
   * reviewer; defaults to a cheap single-LLM-call implementation. Only invoked
   * when `LoopConfig.semanticProgress.enabled` is true.
   */
  private semanticProgressReviewer: LoopSemanticProgressReviewer = defaultSemanticProgressReviewer;

  /** Override the semantic-progress reviewer (tests / DI). */
  setSemanticProgressReviewer(reviewer: LoopSemanticProgressReviewer): void {
    this.semanticProgressReviewer = reviewer;
  }

  /**
   * Review-driven completion classifier. It judges the child's review message
   * semantically ("no actionable issues remain") instead of requiring one
   * exact magic phrase.
   */
  private cleanReviewClassifier: LoopCleanReviewClassifier = defaultCleanReviewClassifier;

  /** Override the clean-review classifier (tests / DI). */
  setCleanReviewClassifier(classifier: LoopCleanReviewClassifier): void {
    this.cleanReviewClassifier = classifier;
  }

  /**
   * LF-5 — branch-and-select selector. Injectable like the reviewers; the
   * default degrades to a normal pause unless the host wires a runtime fan-out.
   * Only invoked when `LoopConfig.exploration.enabled` and a cost cap is set.
   */
  private branchSelector: LoopBranchSelector = defaultBranchSelector;

  /** Override the branch-and-select selector (tests / runtime wiring). */
  setBranchSelector(selector: LoopBranchSelector): void {
    this.branchSelector = selector;
  }

  /**
   * LF-6 — cross-loop memory store. Distilled learnings are written on
   * terminal/CRITICAL and surfaced into the next run's prompt. Injectable so
   * tests use a stub and the host can wire durable persistence.
   */
  private loopMemoryStore: LoopMemoryStore = defaultLoopMemoryStore;

  /** Override the cross-loop memory store (tests / durable persistence). */
  setLoopMemoryStore(store: LoopMemoryStore): void {
    this.loopMemoryStore = store;
  }

  private contextSurvivalManager: LoopContextSurvivalManager | null = defaultLoopContextSurvivalManager;
  setContextSurvivalManager(manager: LoopContextSurvivalManager | null): void { this.contextSurvivalManager = manager; }
  setResourceGovernor(governor: LoopResourceGovernor | null): void { this.resourceGovernor = governor; }
  /** Called before every start. It throws, in plain words, for a session that may not run a loop. */
  setStartGuard(guard: ((chatId: string) => void) | null): void { this.startGuard = guard; }
  setMaintenanceGate(gate: (() => boolean) | null): void { this.maintenanceGate = gate; }

  /**
   * Usage-aware throttling: supplies the latest quota snapshot for a provider
   * so the pre-iteration pre-flight can park the loop *before* it spills into
   * paid overage. Defaults to "no data" (always returns null ⇒ no throttling),
   * so the behaviour is a clean no-op unless the host wires the real
   * `ProviderQuotaService`. Injectable for tests.
   */
  private providerLimitHandler = new LoopProviderLimitHandler({
    emit: (eventName, payload) => this.emit(eventName, payload),
    cloneStateForBroadcast: (state) => this.cloneStateForBroadcast(state),
    setConvergenceNote: (loopRunId, reason) => this.completionContext.setConvergenceNote(loopRunId, reason),
    terminate: (state, status, reason) => this.terminate(state, status, reason),
    resumeLoop: (loopRunId) => this.resumeLoop(loopRunId, 'limit-wake'),
    requestContextReset: (loopRunId) => this.completionContext.requestContextReset(loopRunId),
    tryProviderFailover: (state, reason) => this.loopFailover.onProviderLimit(state, reason),
  });

  private scheduledWakeups = new Map<string, ScheduledWakeup>();

  /** Override the quota snapshot source (production wiring / tests). */
  setQuotaSnapshotProvider(fn: (provider: ProviderId, accountProfileId?: string | null) => ProviderQuotaSnapshot | null): void {
    this.providerLimitHandler.setQuotaSnapshotProvider(fn);
  }

  /** Override active quota refresh used after provider-limit notices. */
  setQuotaSnapshotRefresher(fn: ((provider: ProviderId, accountProfileId?: string | null) => Promise<ProviderQuotaSnapshot | null>) | null): void {
    this.providerLimitHandler.setQuotaSnapshotRefresher(fn);
  }

  /** Opt into riding paid overage credits; pass a function to read it lazily. */
  setAllowOverage(allow: boolean | (() => boolean)): void {
    this.providerLimitHandler.setAllowOverage(allow);
  }

  /** Bind the durable cross-runtime provider-limit ledger (runtime / tests). */
  setProviderLimitLedger(ledger: Pick<ProviderLimitLedger, 'record' | 'getActive' | 'listActive' | 'clearActive'> | null): void {
    this.providerLimitHandler.setProviderLimitLedger(ledger);
  }

  /** Override provider-limit resume scheduling (production automation wiring / tests). */
  setProviderLimitResumeScheduler(scheduler: ProviderLimitResumeScheduler | null): void {
    this.providerLimitHandler.setProviderLimitResumeScheduler(scheduler);
  }

  /**
   * A4 — durable evidence journal. Records the distinct authority states
   * (`verified` / `reviewed` / `fixed`) gathered at the completion-decision
   * seam so completion evidence survives a restart and so a later attempt can
   * detect a contradiction (e.g. verify regressing after a previous pass).
   *
   * Injectable for tests; lazily bound to the RLM database on first use in
   * production. `null` (the unbound default) means "evidence journalling is a
   * no-op" — the loop must never break because the journal is unavailable.
   */
  private evidenceStore: EvidenceStore | null = null;
  /** True once we've attempted the lazy production bind (so we only try once). */
  private evidenceStoreResolved = false;

  private verificationRunLedger = new LoopVerificationRunLedger();
  /** Override the evidence store (tests / durable persistence). */
  setEvidenceStore(store: EvidenceStore | null): void {
    this.evidenceStore = store;
    this.evidenceStoreResolved = true;
  }

  setVerificationRunRecorder(recorder: Pick<VerificationRunRecorder, 'record'> | null): void {
    this.verificationRunLedger.setRecorder(recorder);
  }

  setVerificationRunReader(reader: Pick<VerificationRunStore, 'listForLoop'> | null): void {
    this.verificationRunLedger.setRunReader(reader);
  }
  /**
   * Resolve the evidence store fail-soft. Returns the injected store if set;
   * otherwise lazily binds to the RLM database, but only once it is
   * initialised. If the database isn't ready (e.g. a unit test that never
   * stood up RLM), returns `null` and journalling is skipped silently.
   */
  private resolveEvidenceStore(): EvidenceStore | null {
    if (this.evidenceStore) return this.evidenceStore;
    if (this.evidenceStoreResolved) return null;
    this.evidenceStoreResolved = true;
    try {
      const rlm = getRLMDatabase();
      if (!rlm.isInitialized()) return null;
      this.evidenceStore = EvidenceStore.getInstance(rlm.getDb());
      return this.evidenceStore;
    } catch (err) {
      logger.warn('LoopCoordinator: evidence store unavailable (journalling disabled)', {
        error: err instanceof Error ? err.message : String(err),
      });
      return null;
    }
  }

  private async runRecordedVerify(
    state: LoopState,
    iteration: LoopIteration | undefined,
    kind: 'verify' | 'quick-verify',
  ): Promise<VerifyOutcome> {
    return await this.verificationRunLedger.run(state, iteration, kind, this.completionDetector);
  }

  /**
   * A4 — persist the authority evidence gathered at a completion attempt and
   * detect contradictions against previously-persisted evidence.
   *
   * Records the three resolver authority states distinctly:
   *   - `verified` when the verify command passed this attempt.
   *   - `reviewed` when the fresh-eyes cross-model review ran clean.
   * (`fixed` is written separately by the operator-acceptance flow.)
   *
   * Contradiction: if verify FAILS this attempt but a `verified` record
   * already exists for the same target, the work regressed something it had
   * passing — surface a convergence note so the operator/agent sees it.
   *
   * Fail-soft throughout: a journal failure must never break the loop.
   */
  private recordCompletionEvidence(
    state: LoopState,
    candidate: CompletionSignalEvidence,
    ev: CompletionEvidenceInput,
  ): void {
    const store = this.resolveEvidenceStore();
    if (!store) return;
    recordCompletionEvidenceToStore(
      state,
      candidate,
      ev,
      store,
      this.completionContext.convergenceNotesForHelpers(),
    );
  }

  static getInstance(): LoopCoordinator {
    if (!this.instance) this.instance = new LoopCoordinator();
    return this.instance;
  }

  static _resetForTesting(): void {
    if (this.instance) {
      // best-effort cleanup of any active watchers — tests should already have
      // stopped loops, but guard against leaks.
      for (const w of this.instance.watchers.values()) {
        void w.stop();
      }
      this.instance.lifecycle.reset();
      this.instance.completionContext.reset();
      this.instance.watchers.clear();
      this.instance.restoredLoops.clear();
      this.instance.runtimeContexts.clear();
      this.instance.loopControls.clear();
      this.instance.nextObjectivePlanners.clear();
      this.instance.maintenanceGate = null;
      this.instance.preIterationHooks = [];
      this.instance.iterationHooks = [];
      this.instance.intentPersistHook = null;
      this.instance.adapterCleanupHook = null;
      this.instance.pingPongReviewAborts.abortAll('test reset');
      this.instance.pingPongReviewAborts.clear();
      this.instance.contextSurvivalManager = defaultLoopContextSurvivalManager;
      this.instance.scheduledWakeups.clear();
      this.instance.evidenceStore = null;
      this.instance.evidenceStoreResolved = false;
      this.instance.verificationRunLedger.resetForTesting();
      this.instance.removeAllListeners();
      this.instance = null;
    }
  }

  /**
   * Register a pre-iteration hook. Hooks run after the next iteration's
   * idempotency marker is installed on state and before the child provider is
   * invoked. Unlike post-iteration hooks, failures are load-bearing: throwing
   * aborts the spawn so a loop does not begin paid work without a durable
   * pre-iteration checkpoint.
   */
  registerPreIterationHook(hook: LoopPreIterationHook): () => void {
    this.preIterationHooks.push(hook);
    return () => {
      const i = this.preIterationHooks.indexOf(hook);
      if (i >= 0) this.preIterationHooks.splice(i, 1);
    };
  }

  /**
   * Register a post-iteration hook. Hooks run after the iteration is sealed
   * but before the iteration-complete event fires. Errors are logged but do
   * not abort the loop.
   */
  registerIterationHook(hook: LoopIterationHook): () => void {
    this.iterationHooks.push(hook);
    return () => {
      const i = this.iterationHooks.indexOf(hook);
      if (i >= 0) this.iterationHooks.splice(i, 1);
    };
  }

  /**
   * Install a hook the coordinator awaits before archiving an imported
   * intent file. Called once for each intent the coordinator adds to
   * `state.terminalIntentHistory` during a boundary import (winner +
   * any superseded peers). Returning normally indicates durable
   * persistence; throwing leaves the source file in `intents/` so the
   * next boundary will re-import. There is one hook per coordinator;
   * the most recent registration wins.
   */
  setIntentPersistHook(hook: LoopIntentPersistHook | null): void {
    this.intentPersistHook = hook;
  }

  /**
   * Register the per-loop adapter teardown hook (FU-8). The default
   * invoker installs this so the coordinator can await CLI child
   * termination before reporting a cancellation/completion as fully
   * done, avoiding orphaned children.
   */
  setAdapterCleanupHook(hook: LoopAdapterCleanupHook | null): void {
    this.adapterCleanupHook = hook;
  }

  /**
   * Return the in-flight adapter-cleanup promise for a loop, or a
   * resolved promise if there's nothing to wait for. Used by
   * `cancelLoop` and external callers (graceful app shutdown) that
   * need to wait until child processes are torn down.
   */
  awaitTerminalCleanup(loopRunId: string, timeoutMs = 5_000): Promise<void> {
    const pending = this.lifecycle.getTerminalCleanup(loopRunId);
    if (!pending) return Promise.resolve();
    return Promise.race([
      pending,
      new Promise<void>((resolve) => {
        const timer = rawSetTimeout(resolve, Math.max(1, timeoutMs));
        if (typeof timer.unref === 'function') timer.unref();
      }),
    ]);
  }

  /**
   * Reconcile intent files left in `<controlDir>/imported/` that the caller's
   * durable store does not already know about. See
   * `loop-imported-intent-reconcile.ts` for the full contract.
   */
  async reconcileImportedOrphans(
    loopRunId: string,
    persistedIntentIds: ReadonlySet<string>,
  ): Promise<LoopTerminalIntent[]> {
    const loopControl = this.loopControls.get(loopRunId);
    if (!loopControl) return [];
    return reconcileImportedIntentOrphans({
      loopRunId,
      loopControl,
      persistedIntentIds,
      persistHook: this.intentPersistHook,
    });
  }

  // ============ Public API ============

  /**
   * Start a loop for the given chat. Caller is responsible for persisting
   * the returned `LoopState` (e.g. via LoopStore) — the coordinator only
   * holds it in memory.
   */
  async startLoop(
    chatId: string,
    partialConfig: Partial<LoopConfig> & { initialPrompt: string; workspaceCwd: string },
    attachments?: LoopAttachment[],
    runtimeContext?: LoopRuntimeContext,
  ): Promise<LoopState> {
    this.startGuard?.(chatId);
    // Remember whether the caller explicitly configured belt-and-braces.
    // `materializeConfig` collapses `undefined` into a concrete boolean so
    // this is our only chance to distinguish "default off" from
    // "user said off".  Used after the startup snapshot to auto-enable the
    // rename gate when uncompleted plan files are found in the workspace.
    const userExplicitlySetCompletedRename =
      partialConfig.completion?.requireCompletedFileRename !== undefined;
    // Likewise for the fresh-eyes cross-model review gate: distinguish
    // "caller said nothing" (eligible for intent-based auto-enable) from
    // "caller explicitly chose on/off" (their choice always wins).
    const userExplicitlySetCrossModelReview =
      partialConfig.completion?.crossModelReview !== undefined;
    const { nextObjectivePlanner, ...serializablePartialConfig } = partialConfig;
    const config = materializeLoopConfig(serializablePartialConfig);
    if (!config.initialPrompt.trim()) throw new Error('initialPrompt is required');
    if (!config.workspaceCwd.trim()) throw new Error('workspaceCwd is required');
    // Fail fast, BEFORE any side effect (worktree, store row, state files): a
    // reviewer-backed loop outside a git repository gets an empty diff every
    // round, so its review gate silently approves nothing. See
    // `blindReviewerWorkspaceStartError`.
    const blindReviewer = blindReviewerWorkspaceStartError(config);
    if (blindReviewer) throw new Error(blindReviewer);

    // Derive the goal intent (implementation vs investigation/audit) when the
    // caller didn't set it explicitly. An investigation loop ANSWERS the goal
    // and writes a REPORT.md instead of editing production code — so this gates
    // the per-iteration prompt (answer/report, not implement), suppresses the
    // plan-file rename gate (we're auditing those files, not finishing them),
    // and adds a report-required completion check. An explicit caller value
    // always wins. Conservative: implementation is the safe default and wins on
    // ambiguity, so a real implement goal is never mistaken for a question.
    // Classify the GOAL only (config.initialPrompt) — never the iteration
    // directive, which defaults to a generic "continue… update… rename"
    // boilerplate that would mask an audit goal as implementation.
    // WS6: same shared resolver as `prepareLoopStartConfig` and the renderer's
    // submit gate — the verification policy must see one consistent intent.
    const resolvedIntent = resolveLoopGoalIntent(partialConfig.goalIntent, config.initialPrompt);
    if (!resolvedIntent.explicit) {
      config.goalIntent = resolvedIntent.intent;
      if (resolvedIntent.intent === 'investigation') {
        logger.info(
          'Loop start: detected investigation goal — answer/report mode (no production edits)',
          { workspaceCwd: config.workspaceCwd, reason: resolvedIntent.reason },
        );
      }
    }
    const isInvestigation = config.goalIntent === 'investigation';
    // An investigation/audit must never be pushed to rename the very plan/
    // backlog files it is auditing. `materializeConfig` auto-enables the rename
    // gate whenever a `planFile` is set, so explicitly clear it here (unless the
    // caller pinned it) — the `uncompletedPlanFilesAtStart` auto-enable below is
    // separately guarded by `!isInvestigation`.
    if (isInvestigation && !userExplicitlySetCompletedRename) {
      config.completion.requireCompletedFileRename = false;
    }

    // FU-2: a loop with no `verifyCommand` cannot auto-complete — every
    // completion attempt is "skipped" by verify and the coordinator pauses
    // the loop for operator review. The runtime behaviour already handles
    // this gracefully, but the agent doesn't learn about it until the
    // first completion attempt is rejected, which wastes an iteration.
    // We mark this state up front (`manualReviewOnly`) so the prompt
    // builder can tell the agent upfront and the UI can label the run.
    const manualReviewOnly = !config.completion.verifyCommand.trim();
    if (manualReviewOnly) {
      logger.info('Loop start: no verifyCommand — loop is manual-review-only', { workspaceCwd: config.workspaceCwd });
    }

    // Enforce one-active-loop-per-chat. Without this, double-start races
    // (Send + Enter, Enter + Enter) can spawn duplicate runs in the same
    // workspace — they'd fight over STAGE.md, NOTES.md, and the plan file.
    for (const existing of this.lifecycle.listStates()) {
      if (existing.chatId !== chatId) continue;
      if (isActiveLoopRuntimeState(existing)) {
        throw new Error(
          `A loop is already ${existing.status} for this chat (id ${existing.id}). ` +
          'Cancel it before starting a new one.',
        );
      }
    }

    // Refuse a second concurrent loop driving the SAME plan file in the same
    // workspace (even from a different chat). The loop-owned state files are now
    // per-run isolated and the completed-rename signal is matched to each loop's
    // OWN plan, so loops on DISTINCT plans (or no-plan loops) coexist safely —
    // but two loops sharing one plan file would both watch it and both complete
    // on its single `_completed` rename, which is inherently ambiguous.
    if (config.planFile) {
      const thisPlan = path.resolve(config.workspaceCwd, config.planFile);
      for (const existing of this.lifecycle.listStates()) {
        if (!isActiveLoopRuntimeState(existing)) continue;
        if (!existing.config.planFile) continue;
        const otherPlan = path.resolve(existing.config.workspaceCwd, existing.config.planFile);
        if (otherPlan === thisPlan) {
          throw new Error(
            `Another loop (id ${existing.id}) is already ${existing.status} on the same plan file ` +
            `(${config.planFile}) in this workspace. Concurrent loops on one plan file collide on its ` +
            'completion rename — cancel the other loop or point this one at a separate plan file.',
          );
        }
      }
    }

    const id = `loop-${Date.now()}-${randomUUID().slice(0, 8)}`;
    const runtimeNextObjectivePlanner = nextObjectivePlanner
      ?? (config.nextObjectivePlanning?.enabled ? createAuxiliaryNextObjectivePlanner() : undefined);
    let acquiredWorktreeLifecycle: LoopWorktreeLifecycle | undefined;

    // P2: Acquire a per-session worktree when isolation is requested.
    // The worktree path becomes executionCwd (CLI spawn dir); workspaceCwd
    // stays the repo root so durable state is never reaped with the worktree.
    if (config.isolateLoopWorkspaces && !config.executionCwd) {
      try {
        const worktreeManager = getWorktreeManager();
        const worktreeSession = await worktreeManager.createWorktree(
          id,
          config.initialPrompt.slice(0, 60),
          {
            repoRoot: config.workspaceCwd,
            // T37: the worktree used to be created empty, so the loop's own
            // `npm run verify` failed on a missing `node_modules` and the child
            // was told to fix tests that were never broken. Provisioning now
            // runs; with `.worktreeinclude` present it is a handful of symlinks.
            taskType: 'feature',
            onPrepared: (candidate) => {
              config.executionCwd = candidate.worktreePath;
              config.worktreeBranch = candidate.branchName;
              config.worktreeBaseBranch = candidate.baseBranch;
              const acquiredLifecycle = {
                managedByAio: true as const,
                phase: 'acquired' as const,
                baseBranch: candidate.baseBranch,
                sessionBranch: candidate.branchName,
                sessionTip: candidate.baseCommit,
                updatedAt: Date.now(),
              };
              acquiredWorktreeLifecycle = acquiredLifecycle;
              getLoopStore().reserveManagedWorktree({
                id,
                chatId,
                config,
                lifecycle: acquiredLifecycle,
              });
            },
          },
        );
        this.lifecycle.setWorktreeSession(id, worktreeSession.id);
        logger.info('Loop start: acquired worktree', {
          loopRunId: id,
          worktreePath: worktreeSession.worktreePath,
          branch: worktreeSession.branchName,
        });
      } catch (err) {
        if (acquiredWorktreeLifecycle) {
          getLoopStore().updateWorktreeLifecycle(id, {
            ...acquiredWorktreeLifecycle,
            phase: 'cleaned',
            lastError: 'Managed worktree acquisition failed',
            updatedAt: Date.now(),
          });
          getLoopStore().clearWorktreeInfo(id);
        }
        // Decision D (fail-closed): isolation was requested — a silent fallback
        // to the shared root would recreate the exact collision/data-loss class
        // isolation is meant to prevent, but invisibly. Surface a block instead.
        const errorMsg = err instanceof Error ? err.message : String(err);
        logger.error('Loop start: failed to acquire worktree — blocking loop (isolation required, fail-closed)', err instanceof Error ? err : new Error(errorMsg), { loopRunId: id });
        // Write a root BLOCKED.md so the operator can diagnose the failure.
        try {
          const { writeFile: wf } = await import('node:fs/promises');
          await wf(
            path.join(config.workspaceCwd, 'BLOCKED.md'),
            `# Worktree Acquisition Failed\n\nLoop start aborted: could not acquire an isolated worktree.\n\nError: ${errorMsg}\n\nResolve the issue (check \`.worktrees/\`, disk space, and git status) and restart the loop.\n`,
          );
        } catch {
          // best-effort — don't mask the original error
        }
        throw new Error(`isolateLoopWorkspaces: worktree acquisition failed — ${errorMsg}`);
      }
    }

    const loopControl = await prepareLoopControl(
      config.workspaceCwd,
      id,
      [...this.lifecycle.listStates().map((state) => state.id), id],
    );

    // Persist attachments to the workspace and prepend their paths to BOTH
    // prompts so every iteration (not just iter 0) sees the file references.
    // Each iteration is a fresh CLI process — without this, iter 1+ has no
    // way to know the attachments exist.
    if (attachments && attachments.length > 0) {
      const saved = await saveLoopAttachments(config.workspaceCwd, id, attachments);
      const block = renderAttachmentBlock(saved);
      if (block) {
        config.initialPrompt = `${block}\n\n${config.initialPrompt}`;
        if (config.iterationPrompt) {
          config.iterationPrompt = `${block}\n\n${config.iterationPrompt}`;
        }
      }
      // Best-effort gitignore so attachments aren't accidentally committed.
      void ensureLoopAttachmentsIgnored(config.workspaceCwd);
    }
    const watcher = new CompletedFileWatcher(
      // The plan being renamed is work product, so watch where the agent works.
      loopExecutionCwd(config),
      config.completion.completedFilenamePattern,
      completedPlanWatchDirs(config),
    );
    watcher.start();
    // Log pre-existing matches for observability, but do NOT treat them as
    // evidence of completion. The completion semantic we care about is "the
    // rename happened during *this* run" — anything that pre-existed is noise
    // (typical workspaces accumulate `*_completed.md` plan files over time
    // and would otherwise instantly false-positive iteration 0). The chokidar
    // watcher uses `ignoreInitial: true`, so genuine in-run renames will fire
    // an `add` event and flip state.completedFileRenameObserved correctly.
    const existing = watcher.scanOnce();
    if (existing) {
      logger.info(
        'Loop start: pre-existing *_Completed.md present in workspace — ignored (only in-run renames count)',
        { id, file: existing },
      );
    }

    const stageMachine = new LoopStageMachine(loopStateCwd(config), id, loopExecutionCwd(config));
    const initialStage = await stageMachine.bootstrap(config);
    const repoBaseline = await captureAndPersistLoopRepoBaseline(
      loopExecutionCwd(config),
      id,
      stageMachine.paths.repoBaseline,
    );

    // Snapshot the workspace's "starting state" so completion signals can
    // distinguish in-run progress from stale artefacts left over from prior
    // runs. Captured after bootstrap so it reflects post-cleanup state
    // (bootstrap unlinks any lingering `DONE.txt`). The snapshot lives on
    // `LoopState` and is the only baseline the detector consults — it never
    // re-measures.
    const snapshot = await stageMachine.captureStartupSnapshot(config);
    if (snapshot.doneSentinelPresent) {
      logger.warn(
        'Loop start: done-sentinel survived bootstrap unlink — ignored (only in-run creation counts)',
        { id, sentinel: config.completion.doneSentinelFile },
      );
    }
    if (snapshot.planChecklistFullyChecked) {
      logger.info(
        'Loop start: planFile already fully checked — ignored (only an in-run transition counts)',
        { id, planFile: config.planFile },
      );
    }
    // Auto-enable belt-and-braces when the workspace contains uncompleted
    // plan-like markdown files at start and the caller did not explicitly
    // pin `requireCompletedFileRename`. Without this, a DONE.txt sentinel
    // alone can terminate the loop even when the prompt asked the agent to
    // rename plan files with `_completed` — the default prompt promises
    // "rename it with _completed before stopping" and this gate enforces
    // that contract on the loop side.
    if (
      !isInvestigation &&
      config.completion.mode !== 'review-driven' &&
      !config.completion.crossModelReview?.pingPong?.enabled &&
      !userExplicitlySetCompletedRename &&
      !config.completion.requireCompletedFileRename &&
      snapshot.uncompletedPlanFilesAtStart.length > 0
    ) {
      config.completion.requireCompletedFileRename = true;
      logger.info(
        'Loop start: auto-enabled requireCompletedFileRename — uncompleted plan files present',
        { id, count: snapshot.uncompletedPlanFilesAtStart.length, files: snapshot.uncompletedPlanFilesAtStart.slice(0, 8) },
      );
    }
    // Fresh-eyes cross-model review is normally opt-in (a reviewer that
    // disagrees about style shouldn't block valid completions for hours).
    // The exception is the "converge until clean" intent — e.g. "keep
    // reviewing with fresh eyes and fix any issues until there are no
    // issues." That intent's whole point is that completion must be
    // confirmed by an *independent* reviewer, not the agent's own say-so,
    // so we auto-enable the gate when the caller didn't configure it
    // explicitly. An explicit `{ enabled: false }` (or `true`) always wins.
    if (!userExplicitlySetCrossModelReview && !config.completion.crossModelReview) {
      const intent = detectConvergeUntilCleanIntent(config.initialPrompt);
      if (intent.matched) {
        config.completion.crossModelReview = defaultCrossModelReviewConfig();
        logger.info(
          'Loop start: auto-enabled fresh-eyes cross-model review — converge-until-clean intent detected',
          { id, reason: intent.reason },
        );
      }
    }

    const state: LoopState = {
      id,
      chatId,
      config,
      ...(acquiredWorktreeLifecycle
        ? { worktreeLifecycle: acquiredWorktreeLifecycle }
        : {}),
      status: 'running',
      startedAt: Date.now(),
      endedAt: null,
      totalIterations: 0,
      totalTokens: 0,
      totalCostCents: 0,
      currentStage: initialStage,
      repoBaseline,
      pendingInterventions: [],
      loopControl: publicLoopControlMetadata(loopControl),
      terminalIntentHistory: [],
      // Always start false — see scan note above. Only in-run rename events
      // flip this to true (via watcher.onCompleted below).
      completedFileRenameObserved: false,
      doneSentinelPresentAtStart: snapshot.doneSentinelPresent,
      planChecklistFullyCheckedAtStart: snapshot.planChecklistFullyChecked,
      uncompletedPlanFilesAtStart: snapshot.uncompletedPlanFilesAtStart,
      loopTasksLedgerResolvedAtStart: snapshot.loopTasksLedgerResolvedAtStart,
      manualReviewOnly,
      tokensSinceLastTestImprovement: 0,
      highestTestPassCount: 0,
      iterationsOnCurrentStage: 0,
      recentWarnIterationSeqs: [],
      completionAttempts: 0,
      announceThenHaltNudgeCount: 0,
      unresolvedReviewThreads: [],
      recentEvidenceHashes: [],
      repeatedEvidenceCount: 0,
      consecutiveCleanReviewPasses: 0,
    };
    if (runtimeNextObjectivePlanner) {
      this.nextObjectivePlanners.set(id, runtimeNextObjectivePlanner);
    }
    syncLoopGlobalPauseClock(state); this.lifecycle.register(state, []);
    this.watchers.set(id, watcher);
    this.loopControls.set(id, loopControl);
    // LF-6: surface prior-run learnings for this workspace (best-effort,
    // token-bounded). Injected into each iteration prompt as non-binding
    // "prior observations".
    let priorObservations: string[] | undefined;
    try {
      const surfaced = await this.loopMemoryStore.surfaceLearnings(config.workspaceCwd, 3);
      if (surfaced.length > 0) {
        priorObservations = surfaced;
        logger.info('Loop start: surfaced prior-run observations', { id, count: surfaced.length });
      }
    } catch (err) {
      logger.warn('Loop start: surfacing prior observations failed', {
        id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    // Fable WS6 Task 3: assemble the bounded PLAN-stage prior context
    // (codemem hits for the goal + surfaced lessons). Best-effort and
    // settings-gated (both default ON); failures degrade to no block.
    let planStageContext: string | undefined;
    const surfacedLessonsForRun: { id: string; text: string }[] = [];
    try {
      const appSettings = getSettingsManager().getAll() as {
        codememEnabled?: boolean;
        loopSurfaceCodemem?: boolean;
        loopSurfaceLessons?: boolean;
      };
      const block = await assemblePlanStageContext({
        goal: config.initialPrompt,
        workspaceCwd: config.workspaceCwd,
        surfaceCodemem: (appSettings.codememEnabled ?? false) && (appSettings.loopSurfaceCodemem ?? true),
        surfaceLessons: appSettings.loopSurfaceLessons ?? true,
        searchCodemem: async (goal, workspaceCwd, limit) => {
          const results = await new CodeRetrievalService().search({
            query: goal,
            workspacePath: workspaceCwd,
            limit,
            strongMatchOnly: true,
          });
          return results.map((result) => ({
            path: result.relativePath,
            startLine: result.startLine,
            excerpt: result.content,
          }));
        },
        surfaceLearnings: async (workspaceCwd, limit) => {
          const learnings = await this.loopMemoryStore.surfaceLearnings(workspaceCwd, limit);
          // WS16: digest() honours reinforcement-on-use ranking; remember the
          // surfaced lessons so a later echo can reinforce them on use.
          const surfaced = getLessonStore().digest(limit, { workspace: workspaceCwd });
          surfacedLessonsForRun.push(...surfaced.map((l) => ({ id: l.id, text: l.text })));
          // LT-29x: record a 'lessons' recall trace so markUsed() has one to credit.
          if (surfaced.length > 0) getRecallTraceStore().record({ surface: 'lessons', query: config.initialPrompt,
            returned: surfaced.map((l, i) => ({ id: l.id, score: 1 - i / surfaced.length })) });
          return [
            // loop-memory's renderLearningLine already appends "(N days ago)"
            // per line (P0.3) — no separate timestamp here, so
            // assemblePlanStageContext doesn't double-append an age suffix.
            ...learnings.map((text) => ({ text })),
            ...surfaced.map((l) => ({ text: l.text, createdAt: l.createdAt, updatedAt: l.updatedAt })),
          ].slice(0, limit);
        },
      });
      if (block) planStageContext = block;
    } catch (err) {
      logger.warn('Loop start: PLAN prior-context assembly failed (skipped)', {
        id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    // T14: one injection site. Prefer plan-stage context on iter 0; keep
    // priorObservations only when that block is empty.
    if (planStageContext?.trim()) {
      priorObservations = undefined;
    }
    const existingSessionContext = runtimeContext?.existingSessionContext?.trim() || undefined;
    if (existingSessionContext || priorObservations || planStageContext) {
      this.runtimeContexts.set(id, {
        existingSessionContext,
        priorObservations,
        planStageContext,
        ...(surfacedLessonsForRun.length > 0 ? { surfacedLessons: surfacedLessonsForRun } : {}),
      });
    }

    wireLoopCompletionWatcher(watcher, state, (eventName, payload) => this.emit(eventName, payload));

    this.emit('loop:started', { loopRunId: id, chatId });
    this.emit('loop:state-changed', { loopRunId: id, state: this.cloneStateForBroadcast(state) });

    // Start-time ledger lint: warn when LOOP_TASKS.md has structurally
    // unclosable OPEN items (open-ended "continue remaining…" buckets or
    // hardware/manual-gated items) that the completion gate can never clear.
    // Advisory only — surfaced to the operator and (via the event) the UI so the
    // ledger can be split into finite slices / deferred before it spins to a cap.
    try {
      const lintFindings = lintTaskLedger(await stageMachine.readTaskLedger());
      if (lintFindings.length > 0) {
        logger.warn('Loop start: ledger has structurally unclosable open items', {
          loopRunId: id,
          findings: lintFindings.map((f) => `[${f.category}] ${f.item}`),
        });
        this.emit('loop:ledger-lint', { loopRunId: id, findings: lintFindings });
      }
    } catch {
      // Ledger unreadable / absent — lint inactive, no effect.
    }
    emitNonGitReviewWorkspaceWarning(config, repoBaseline.source, id, initialStage, (e, p) => this.emit(e, p));

    // Run the loop in the background. Errors propagate via 'loop:error'.
    void this.runLoop(state, stageMachine).catch((err) => {
      logger.error('Loop runtime error', err instanceof Error ? err : new Error(String(err)), { loopRunId: id });
      this.terminate(state, 'error', err instanceof Error ? err.message : String(err));
    });

    return state;
  }

  async restoreLoopFromCheckpoint(checkpoint: LoopCheckpoint): Promise<LoopState> {
    const state = checkpoint.state;
    const existing = this.lifecycle.getState(state.id);
    if (existing) {
      return existing;
    }
    state.config = materializeLoopConfig(state.config);
    // Crash-restore reconciliation (ping-pong in-flight drop, running→paused,
    // D6 fresh-eyes cache clear) — see reconcileRestoredLoopState for the rules.
    const reconciliationNotes = reconcileRestoredLoopState(state);
    for (const note of reconciliationNotes) {
      logger.info(`Loop restore: ${note}`, { id: state.id });
    }
    if (state.status === 'provider-limit' && state.endedAt != null) {
      throw new Error('Cannot restore terminal provider-limit loop checkpoint');
    }
    state.pendingInterventions = (state.pendingInterventions as (string | LoopPendingInput)[])
      .map((item) => coercePendingInput(item));
    state.repoBaseline = await ensureLoopRepoBaselineForRestore(state);
    if (state.status !== 'paused' && state.status !== 'provider-limit') {
      throw new Error(`Cannot restore non-paused loop checkpoint: ${state.status}`);
    }

    // Decision D (fail-closed): when isolation is required, a missing worktree
    // must surface a block — silently falling back to workspaceCwd recreates the
    // exact collision/data-loss class isolation is meant to prevent.
    if (state.config.isolateLoopWorkspaces) {
      const missingCwd = !state.config.executionCwd
        || state.config.executionCwd === state.config.workspaceCwd;
      let pathMissing = false;
      if (!missingCwd) {
        try {
          const { stat } = await import('fs/promises');
          await stat(state.config.executionCwd!);
        } catch {
          pathMissing = true;
        }
      }
      if (missingCwd || pathMissing) {
        const missingPath = state.config.executionCwd ?? '(not set)';
        logger.error('Loop restore: worktree missing/unset — blocking loop (isolation required, fail-closed)', undefined, { id: state.id, missingPath });
        const paths = resolveLoopArtifactPaths(state.config.workspaceCwd, state.id);
        try {
          const { mkdir: mkd, writeFile: wf } = await import('node:fs/promises');
          await mkd(paths.dir, { recursive: true });
          await wf(
            paths.blocked,
            `# Worktree Missing on Restore\n\nLoop restore aborted: the isolated worktree no longer exists.\n\nMissing path: ${missingPath}\n\nResolve by cleaning up the loop or creating a replacement worktree, then restart.\n`,
          );
        } catch {
          // best-effort
        }
        throw new Error(`isolateLoopWorkspaces: worktree missing on restore (fail-closed) — ${missingPath}`);
      }
      // Worktree exists — re-register it with WorktreeManager so the normal
      // terminate path (harvestWorktree + cleanupWorktree) works correctly.
      // Without this the in-memory worktreeSessionIds map is empty for restored
      // loops and the terminate path silently skips cleanup.
      if (
        state.worktreeLifecycle?.managedByAio === true
        && !this.lifecycle.hasWorktreeSession(state.id)
      ) {
        try {
          const ownershipVerified = await verifyManagedWorktreeOwnership({
            repoRoot: state.config.workspaceCwd,
            worktreePath: state.config.executionCwd!,
            baseDir: '.worktrees',
            expectedBranch: state.worktreeLifecycle.sessionBranch,
          });
          if (!ownershipVerified) {
            throw new Error('managed worktree ownership could not be verified');
          }
          const worktreeManager = getWorktreeManager();
          const adopted = await worktreeManager.adoptWorktree(
            state.id,
            state.config.executionCwd!,
            state.config.initialPrompt.slice(0, 60),
            {
              baseBranch:
                state.worktreeLifecycle?.baseBranch
                ?? state.config.worktreeBaseBranch,
            },
          );
          this.lifecycle.setWorktreeSession(state.id, adopted.id);
          logger.info('Loop restore: re-registered existing worktree', {
            id: state.id,
            worktreePath: state.config.executionCwd,
            sessionId: adopted.id,
          });
        } catch (err) {
          logger.warn('Loop restore: failed to re-register worktree — cleanup deferred to next-boot reconcile', {
            id: state.id,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
    } else if (state.config.executionCwd && state.config.executionCwd !== state.config.workspaceCwd) {
      // Non-isolated loop with executionCwd: if the path is gone, degrade
      // gracefully to workspaceCwd (no isolation contract to enforce).
      try {
        const { stat } = await import('fs/promises');
        await stat(state.config.executionCwd);
      } catch {
        logger.warn('Loop restore: executionCwd worktree missing — falling back to workspaceCwd', {
          id: state.id,
          missingPath: state.config.executionCwd,
        });
        state.config.executionCwd = undefined;
      }
    }

    const loopControl = await prepareLoopControl(
      state.config.workspaceCwd,
      state.id,
      [...this.lifecycle.listStates().map((activeState) => activeState.id), state.id],
    );
    const watcher = new CompletedFileWatcher(
      // Same as the fresh-start path: watch the agent's tree, not loop state.
      loopExecutionCwd(state.config),
      state.config.completion.completedFilenamePattern,
      completedPlanWatchDirs(state.config),
    );
    watcher.start();
    const existingCompletedFile = watcher.scanOnce();
    if (existingCompletedFile) {
      logger.info('Loop restore: pre-existing *_Completed.md present — ignored (only post-resume renames count)', {
        id: state.id,
        file: existingCompletedFile,
      });
    }
    wireLoopCompletionWatcher(watcher, state, (eventName, payload) => this.emit(eventName, payload));
    state.loopControl = publicLoopControlMetadata(loopControl);
    this.loopControls.set(state.id, loopControl);
    if (state.config.nextObjectivePlanning?.enabled) {
      this.nextObjectivePlanners.set(state.id, createAuxiliaryNextObjectivePlanner());
    }
    this.watchers.set(state.id, watcher);
    this.lifecycle.register(state, checkpoint.historyTail);
    this.restoredLoops.add(state.id);
    if (checkpoint.convergenceNote) {
      this.completionContext.setConvergenceNote(state.id, checkpoint.convergenceNote);
    }
    if (checkpoint.planRegenerationCount > 0) {
      this.completionContext.setPlanRegenerationCount(state.id, checkpoint.planRegenerationCount);
    }
    const restoredAutoUnstickAttempts = state.autoUnstick?.attempt ?? 0;
    if (restoredAutoUnstickAttempts > 0) {
      this.completionContext.setAutoUnstickCount(state.id, restoredAutoUnstickAttempts);
    }
    if (checkpoint.pendingContextReset) this.completionContext.requestContextReset(state.id);
    this.emit('loop:state-changed', { loopRunId: state.id, state: this.cloneStateForBroadcast(state) });
    return state;
  }

  /** The loop's next iteration starts in a fresh session (used before a long sleep, T13.1). */
  requestContextReset(loopRunId: string): void { this.completionContext.requestContextReset(loopRunId); }
  async pauseForGlobalPause(id: string): Promise<void> { await pauseLoopForGlobalPause(this, id, this.lifecycle.getState(id)); }

  /** Pause the loop. Iteration in-flight finishes; next pre-flight blocks. */
  pauseLoop(loopRunId: string): boolean {
    const state = this.lifecycle.getState(loopRunId);
    if (!state) return false;
    if (state.status !== 'running') return false;
    state.status = 'paused';
    state.endReason = 'Paused by request';
    this.pingPongReviewAborts.abortPause(loopRunId, 'loop paused');
    this.emit('loop:state-changed', { loopRunId, state: this.cloneStateForBroadcast(state) });
    logger.info('Loop paused (manual)', { loopRunId });
    return true;
  }

  /** Banner "Cancel": disarm a provider-limit auto-resume, staying parked. */
  cancelProviderLimitResume(loopRunId: string): boolean {
    if (this.lifecycle.getState(loopRunId)?.status !== 'provider-limit') return false;
    this.providerLimitHandler.clearResumeTimer(loopRunId, true);
    return true;
  }

  /** Fail the loop immediately through the normal terminal cleanup path. */
  failLoop(loopRunId: string, reason = 'failed'): boolean {
    const state = this.lifecycle.getState(loopRunId);
    if (!state) return false;
    if (isTerminalLoopRuntimeState(state)) return false;
    this.lifecycle.setCancelled(loopRunId, true);
    this.lifecycle.releasePause(loopRunId);
    this.terminate(state, 'failed', reason);
    return true;
  }

  /**
   * Operator control (bigchange_pingpong_review §4.12): skip the NEXT ping-pong
   * reviewer round. The next builder done-declaration won't spawn a reviewer —
   * useful when the operator already trusts the latest change. Returns false if
   * the loop isn't in ping-pong mode.
   */
  requestPingPongSkipRound(loopRunId: string): boolean {
    const state = this.lifecycle.getState(loopRunId);
    if (!state?.pingPong) return false;
    state.pingPong.skipNextRound = true;
    this.emit('loop:state-changed', { loopRunId, state: this.cloneStateForBroadcast(state) });
    logger.info('Ping-pong: operator requested skip of next reviewer round', { loopRunId });
    return true;
  }

  /**
   * Operator control (bigchange_pingpong_review §4.12): force the ping-pong
   * loop straight to `needs-human-arbitration` at the next completion check,
   * surfacing the open issue ledger. Returns false if not in ping-pong mode.
   */
  requestPingPongArbitration(loopRunId: string): boolean {
    const state = this.lifecycle.getState(loopRunId);
    if (!state?.pingPong) return false;
    state.pingPong.forceArbitration = true;
    this.emit('loop:state-changed', { loopRunId, state: this.cloneStateForBroadcast(state) });
    logger.info('Ping-pong: operator forced human arbitration', { loopRunId });
    return true;
  }

  /** Resume a paused or provider-limited loop; `trigger` says who resumed it (see applyResumeOverride). A `limit-wake` never overrides a pause. */
  resumeLoop(loopRunId: string, trigger: LoopResumeTrigger = 'user'): boolean {
    const state = this.lifecycle.getState(loopRunId);
    if (!state || (trigger === 'limit-wake' && !isWaitingOnTimer(state))) return false;
    if (state.status !== 'paused' && state.status !== 'provider-limit') return false;
    if (state.status === 'provider-limit' && state.endedAt != null) return false;
    const wakeup = this.scheduledWakeups.get(loopRunId);
    if (wakeup) {
      state.pendingInterventions.push(
        createLoopPendingInput(
          `Wakeup resumed: ${wakeup.summary}`,
          { source: 'wakeup' },
        ),
      );
      this.scheduledWakeups.delete(loopRunId);
    }
    // A manual resume supersedes any pending provider-limit auto-resume timer.
    this.providerLimitHandler.clearResumeTimer(loopRunId, state.status === 'provider-limit');
    // A person's resume clears both park gates; a wake clears none — see applyResumeOverride.
    if (state.status === 'provider-limit') this.providerLimitHandler.applyResumeOverride(state, trigger);
    // Resumes the cap clock only if restart admission is open; otherwise the next pre-iteration sync does, before caps are checked.
    state.status = 'running'; syncLoopGlobalPauseClock(state);
    state.endReason = undefined; state.endEvidence = withoutAttemptReviewEndEvidence(state.endEvidence); // LT-1381: no stale "a step failed"
    if (state.lastCompletionOutcome === 'unverifiable') state.lastCompletionOutcome = undefined;
    // A3 (#29): no longer waiting on input once the operator resumes.
    state.pausedForInput = false; state.pauseSignalId = undefined;
    resetFinishBudget(state);
    // D6 (#7) part 3: a paused or parked loop observes nothing for what can be
    // hours — the same exposure as a checkpoint restore, which already clears
    // this. The digest is the real guard; this keeps the documented list true.
    clearFreshEyesReuseCache(state);
    if (!this.lifecycle.releasePause(loopRunId) && this.restoredLoops.delete(loopRunId)) {
      this.startRestoredLoopRunner(state);
    }
    this.emit('loop:state-changed', { loopRunId, state: this.cloneStateForBroadcast(state) });
    logger.info('Loop resumed', { loopRunId });
    return true;
  }

  private startRestoredLoopRunner(state: LoopState): void {
    const stageMachine = new LoopStageMachine(loopStateCwd(state.config), state.id, loopExecutionCwd(state.config));
    void this.runLoop(state, stageMachine).catch((err) => {
      logger.error('Restored loop runtime error', err instanceof Error ? err : new Error(String(err)), { loopRunId: state.id });
      this.terminate(state, 'error', err instanceof Error ? err.message : String(err));
    });
  }

  /** Queue a user-supplied hint. See `LoopPendingInputKind` for drain timing. */
  intervene(
    loopRunId: string,
    message: string,
    kind: LoopPendingInputKind = 'queue',
    drainMode?: LoopQueueDrainMode,
    source: LoopPendingInputSource = 'human',
  ): boolean {
    const state = this.lifecycle.getState(loopRunId);
    if (!state) return false;
    if (!isActiveLoopRuntimeState(state)) return false;
    // Pi Task 18: live mid-iteration steering requires a provider adapter that
    // accepts input while a turn is in flight. The loop invokes discrete turns
    // (no live-input channel today), so a `steer` request is downgraded to a
    // next-iteration hint and the downgrade is surfaced so the UI never pretends
    // the message was delivered live.
    let effectiveKind = kind;
    if (kind === 'steer' && !this.supportsLiveSteering()) {
      effectiveKind = 'queue';
      this.emit('loop:steering-downgraded', {
        loopRunId,
        requestedKind: 'steer',
        effectiveKind: 'queue',
        reason: 'active loop provider does not accept mid-iteration input; queued for the next iteration',
      });
      logger.info('Loop steering downgraded to next-iteration', { loopRunId });
    }
    // Task 18: drainMode only affects follow-up drain cadence; it is harmless on
    // other kinds but only meaningful for `follow-up`.
    const intervention = createLoopPendingInput(message, {
      kind: effectiveKind,
      source,
      ...(drainMode ? { drainMode } : {}),
    });
    state.pendingInterventions.push(intervention);
    this.emit('loop:intervention-applied', { loopRunId, message, kind: effectiveKind });
    // Task 18: make the queued message DURABLE immediately. The loop:state-changed
    // handler persists a checkpoint (state_json carries pendingInterventions), so
    // a queued/follow-up message survives an app restart even while the loop sits
    // idle/paused between iterations — not only after the next iteration's own
    // checkpoint write.
    this.emit('loop:state-changed', { loopRunId, state: this.cloneStateForBroadcast(state) });
    logger.info('Loop intervention queued', { loopRunId, kind: effectiveKind, length: state.pendingInterventions.length });
    return true;
  }

  /**
   * Pi Task 18: whether the active loop can deliver a "steering" message live to
   * an in-flight turn. No current loop provider adapter exposes a mid-iteration
   * input channel in the loop path (turns are discrete), so this is false and
   * `intervene('steer')` downgrades to next-iteration. A future adapter that
   * genuinely supports live input registers via `setLiveSteeringSupported(true)`;
   * kept as real state (not a call-site literal) so the non-downgrade path stays
   * reachable and testable.
   */
  private liveSteeringSupported = false;
  setLiveSteeringSupported(supported: boolean): void {
    this.liveSteeringSupported = supported;
  }
  private supportsLiveSteering(): boolean {
    return this.liveSteeringSupported;
  }

  /**
   * Cancel a running or paused loop. Idempotent.
   *
   * Critically: this terminates state IMMEDIATELY rather than just setting
   * a flag for `runLoop` to read at the next checkpoint. If the loop is
   * mid-iteration (`await invokeChild(...)`) on a hung CLI process, the
   * flag-only path leaves the UI stuck for up to the iteration timeout
   * (5 minutes). With immediate termination, the renderer sees the loop
   * cancelled and disappears from the active-loops list right away. The
   * orphaned in-flight Promise resolves later into a now-idempotent
   * `terminate()` call that no-ops because the state is already terminal.
   */
  async cancelLoop(loopRunId: string): Promise<boolean> {
    const state = this.lifecycle.getState(loopRunId);
    if (!state) return false;
    if (isTerminalLoopRuntimeState(state)) return false;
    this.lifecycle.setCancelled(loopRunId, true);
    this.pingPongReviewAborts.abortTerminal(loopRunId, 'loop cancelled');
    // unblock pause if any
    this.lifecycle.releasePause(loopRunId);
    // Force-terminate now so the UI escapes a hung in-flight iteration.
    this.terminate(state, 'cancelled', 'user cancelled');
    // LT-350: preflight verify has no adapter for awaitTerminalCleanup below
    // to reach, so force-kill it directly to avoid an orphaned verify child.
    await this.completionDetector.abortVerify(loopRunId);
    // FU-8: wait for the adapter-cleanup hook (if registered) to actually
    // tear down any CLI children before returning. Callers — IPC handlers,
    // graceful-shutdown logic, tests — get a real "fully shut down" signal,
    // not just "state is terminal but the CLI child may still be running".
    try {
      await this.awaitTerminalCleanup(loopRunId);
    } catch (err) {
      logger.warn('cancelLoop: adapter cleanup hook rejected', {
        loopRunId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    // A2 (#18): verify-the-abort. Cleanup resolving is a claim, not proof —
    // confirm the child actually went quiet, and escalate a zombie turn
    // (activity arriving after terminate) to a hard adapter cleanup.
    await this.confirmStablyStopped(loopRunId);
    this.emit('loop:cancel-confirmed', { loopRunId });
    return true;
  }

  /** A2 (#18): see `confirmLoopStablyStopped` in loop-coordinator-utils.ts. */
  private async confirmStablyStopped(loopRunId: string): Promise<void> {
    await confirmLoopStablyStopped({
      loopRunId,
      hasAdapterCleanupHook: this.adapterCleanupHook !== null,
      inFlight: this.lifecycle.getState(loopRunId)?.inFlightIteration !== undefined,
      subscribeActivity: (listener) => {
        this.on('loop:activity', listener);
        return () => this.off('loop:activity', listener);
      },
      escalate: async () => {
        await this.adapterCleanupHook?.(loopRunId);
      },
      warn: (message, meta) => logger.warn(message, meta),
    });
  }

  /**
   * LF-7 — operator accepts a paused, done-but-ungated run. This is the missing
   * "accept completion" action that previously left manual-review loops stuck
   * paused forever (loopfixex §12.2 #1): the renderer only exposed
   * start/pause/resume/intervene/cancel, so a loop with no verify command could
   * never reach a clean terminal state from the UI.
   *
   * Valid only when the loop is `paused` AND it is awaiting review from an
   * actual completion attempt (`lastCompletionOutcome === 'unverifiable'`) or
   * has a pending `complete` terminal intent. `manualReviewOnly` is startup
   * config, not completion evidence. When a verify command exists, it is run
   * once: pass → terminate `completed`, fail → reject (stay paused, surface
   * the failure). With no verify command, terminate `completed-needs-review`.
   * Returns true iff the loop terminated.
   */
  async acceptCompletion(loopRunId: string): Promise<boolean> {
    const state = this.lifecycle.getState(loopRunId);
    if (!state) return false;
    if (state.status !== 'paused') {
      logger.info('acceptCompletion ignored — loop is not paused', { loopRunId, status: state.status });
      return false;
    }
    const eligible = state.lastCompletionOutcome === 'unverifiable' || state.terminalIntentPending?.kind === 'complete';
    if (!eligible) {
      logger.info('acceptCompletion ignored — loop is not awaiting review', {
        loopRunId,
        manualReviewOnly: state.manualReviewOnly,
        lastCompletionOutcome: state.lastCompletionOutcome,
        pendingKind: state.terminalIntentPending?.kind,
      });
      return false;
    }

    const resumeVersion = this.lifecycle.resumeVersionFor(loopRunId);
    const stillOwnsPause = (): boolean => state.status === 'paused'
      && !this.lifecycle.isCancelled(loopRunId)
      && this.lifecycle.resumeVersionFor(loopRunId) === resumeVersion;
    const hasVerifyCommand = !!state.config.completion.verifyCommand.trim();
    if (hasVerifyCommand) {
      const verify = await this.runRecordedVerify(state, state.lastIteration, 'verify');
      // Resume or Stop supersedes this Accept, including Resume then Pause.
      if (!stillOwnsPause()) return false;
      const verificationClass = classifyVerifyAgainstBaseline(state, verify);
      const inheritedOnly = typeof verificationClass === 'object' && verificationClass.kind === 'already-failing-only';
      if (verify.status === 'failed' && !inheritedOnly) {
        state.lastCompletionOutcome = 'verify-failed';
        this.completionContext.setConvergenceNote(state.id, 'operator-accept verify failed');
        if (state.lastIteration) {
          applyVerifyOutcomeToIteration(state.lastIteration, verify);
          void this.enrichVerifyFailureSummary(state, state.lastIteration, verify.output);
        }
        this.emit('loop:claimed-done-but-failed', {
          loopRunId: state.id,
          signal: 'declared-complete',
          failure: 'Operator accept was rejected. ' + verifyFailureIntervention('verify', verify.output, verify.failureKind),
        });
        this.emit('loop:state-changed', { loopRunId: state.id, state: this.cloneStateForBroadcast(state) });
        return false;
      }
      const finalAudit = await runLoopFinalAudit(
        state,
        state.lastIteration,
        inheritedOnly ? 'passed' : verify.status,
        new LoopStageMachine(loopStateCwd(state.config), state.id, loopExecutionCwd(state.config)),
      );
      if (!stillOwnsPause()) return false;
      if (state.config.audit.finalAuditMode === 'gate' && finalAudit.status === 'failed') {
        const handled = await this.handleFinalAuditBlockedCompletion({
          state,
          iteration: state.lastIteration,
          finalAudit,
          stageMachine: new LoopStageMachine(loopStateCwd(state.config), state.id, loopExecutionCwd(state.config)),
          signal: 'declared-complete',
          operatorAccept: true,
        });
        this.emit('loop:state-changed', { loopRunId: state.id, state: this.cloneStateForBroadcast(state) });
        return handled === 'terminal';
      }
      // verify passed → clean completion
      if (state.terminalIntentPending?.kind === 'complete') {
        this.transitionTerminalIntent(state, state.terminalIntentPending, 'accepted', 'operator accepted completion');
        state.terminalIntentPending = undefined;
      }
      state.lastCompletionOutcome = 'accepted';
      if (state.lastIteration) {
        applyVerifyOutcomeToIteration(state.lastIteration, verify);
      }
      if (inheritedOnly || (state.config.audit.finalAuditMode === 'gate' && finalAudit.status === 'needs-review')) {
        const reason = inheritedOnly ? `Operator accepted completion with checks already failing before this run:\n${verificationClass.keys.join('\n')}` : 'operator accepted completion; final audit requires review';
        this.emit('loop:completed-needs-review', {
          loopRunId: state.id,
          reason,
          acceptedByOperator: true,
        });
        this.terminate(state, 'completed-needs-review', reason);
      } else {
        this.emit('loop:completed', {
          loopRunId: state.id,
          signal: 'declared-complete',
          verifyOutput: excerpt(verify.output, 4096),
          acceptedByOperator: true,
        });
        this.terminate(state, 'completed', 'operator accepted completion (verify passed)');
      }
    } else {
      // No verify command — the operator vouches for the work; flag for review.
      if (state.terminalIntentPending?.kind === 'complete') {
        this.transitionTerminalIntent(state, state.terminalIntentPending, 'accepted', 'operator accepted completion (needs review)');
        state.terminalIntentPending = undefined;
      }
      const acceptedUnchecked = isFinishedAwaitingSignOff(state, state.pauseSignalId);
      if (acceptedUnchecked) state.endEvidence = { ...state.endEvidence, acceptedUnchecked };
      state.lastCompletionOutcome = 'accepted';
      const reason = 'operator accepted completion; no verify command — needs review';
      this.emit('loop:completed-needs-review', { loopRunId: state.id, reason, acceptedByOperator: true });
      this.terminate(state, 'completed-needs-review', reason);
    }

    // Wake the parked runLoop so it observes the now-terminal state and exits
    // cleanly. terminate() already flipped the status; the cancel flag makes
    // the post-pause check return, and its terminate('cancelled') no-ops
    // because we are already terminal (idempotent guard).
    this.lifecycle.setCancelled(loopRunId, true);
    this.lifecycle.releasePause(loopRunId);
    try {
      await this.awaitTerminalCleanup(loopRunId);
    } catch (err) {
      logger.warn('acceptCompletion: adapter cleanup hook rejected', {
        loopRunId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return true;
  }

  /**
   * Best-effort, fire-and-forget local-model TL;DR of a FAILED verify command,
   * attached to the iteration for operator display. Off the decision path (zero
   * completion latency), never influences completion (resolver reads only
   * verifyStatus), never throws. Guarded: only mutates/broadcasts when the
   * iteration is still current and the loop still live.
   */
  private async enrichVerifyFailureSummary(
    state: LoopState,
    iteration: LoopIteration | undefined,
    rawOutput: string,
  ): Promise<void> {
    if (!iteration || !rawOutput) return;
    try {
      const summary = await summarizeVerifyOutput(rawOutput);
      if (!summary || state.lastIteration !== iteration) return;
      iteration.verifySummary = summary.text;
      if (!isTerminalLoopRuntimeState(state)) {
        this.emit('loop:state-changed', { loopRunId: state.id, state: this.cloneStateForBroadcast(state) });
      }
    } catch {
      /* operator-UX enrichment must never disturb the loop */
    }
  }

  /** Snapshot of the live loop state. */
  getLoop(loopRunId: string): LoopState | undefined {
    const s = this.lifecycle.getState(loopRunId);
    return s ? this.cloneStateForBroadcast(s) : undefined;
  }

  getCheckpointContext(loopRunId: string): LoopCheckpointContext { return this.completionContext.checkpointContext(loopRunId); }

  getActiveLoops(): LoopState[] {
    return this.lifecycle.listStates().map((s) => this.cloneStateForBroadcast(s));
  }

  /** Snapshot of the recent iteration history (oldest → newest). */
  getIterations(loopRunId: string): LoopIteration[] {
    return [...this.lifecycle.historyFor(loopRunId)];
  }

  // ============ Stream API ============

  async *streamLoop(loopRunId: string): AsyncGenerator<LoopStreamEvent> {
    const active = this.lifecycle.getState(loopRunId);
    if (!active) {
      yield { type: 'error', loopRunId, error: `Loop ${loopRunId} not found` };
      return;
    }
    yield* streamLoopEvents({ emitter: this, loopRunId, chatId: active.chatId });
  }

  // ============ Internal — main loop ============

  private async runLoop(state: LoopState, stageMachine: LoopStageMachine): Promise<void> {
    hydrateCapWrapUpStore(
      state,
      this.completionContext.getCapWrapUp(state.id),
      (intent) => this.completionContext.setCapWrapUp(state.id, intent),
    );
    // review-driven mode (the default for user-started loops) replaces the
    // evidence-ladder completion machinery with a relentless fresh-eyes
    // self-review: keep iterating until the model emits the no-outstanding
    // phrase with no production-code changes for N consecutive rounds. The
    // stage machinery, verify/rename gates, and no-progress pause are bypassed
    // because "no changes" is the SUCCESS condition here, not a stall.
    const reviewDriven = state.config.completion.mode === 'review-driven';
    // Ping-pong mode rides on top of review-driven: a dedicated completion
    // branch runs a full agentic reviewer on every builder done-declaration.
    const pingPongEnabled =
      reviewDriven && state.config.completion.crossModelReview?.pingPong?.enabled === true;
    iterationLoop: while (true) {
      const guardResult = await this.preIterationGuard.run(state);
      if (guardResult === 'terminal') return;
      if (guardResult === 'restart') continue;
      if (!loopRoundAdmitted(state, this.lifecycle.listStates())) { await sleep(250); continue; }

      // -- usage-aware throttle (preventive) --
      // Before spawning another paid iteration, consult the active provider's
      // quota window. At ≥90% (or exhausted, or already on paid overage) we
      // park instead of starting a turn that would spill into real money.
      if (state.status === 'running') {
        await this.loopFailover.warmCliDetection(state);
        const downshifted = this.completionContext.getDownshiftModel(state.id) ?? null;
        const ledgerOutcome = this.providerLimitHandler.maybeParkKnownProviderLimit(state, downshifted);
        if (ledgerOutcome === 'terminated') return;
        if (ledgerOutcome !== 'skipped') continue;

        const throttle = this.providerLimitHandler.evaluateLoopQuotaThrottle(state);
        if (throttle.action === 'downshift' && throttle.downshift) {
          // A model the gate above has not checked meets its saved limit first; after a switch the next pass re-checks (LT-1361).
          const targetOutcome = throttle.downshift.model === downshifted ? 'skipped'
            : this.providerLimitHandler.maybeParkKnownProviderLimit(state, throttle.downshift.model);
          if (targetOutcome === 'terminated') return;
          if (targetOutcome !== 'skipped') continue;
          this.completionContext.setDownshiftModel(state.id, throttle.downshift.model);
          this.emit('loop:activity', {
            loopRunId: state.id, seq: state.totalIterations, stage: state.currentStage, timestamp: Date.now(), kind: 'status',
            message: `Provider quota high — downshifting to ${throttle.downshift.model}`,
            detail: { reason: throttle.reason, bindingWindowId: throttle.window?.id, targetWindowId: throttle.downshift.windowId },
          });
        } else if (isParkingDecision(throttle)) {
          const outcome = this.providerLimitHandler.handleProviderLimit(state, {
            reason: throttle.reason ?? 'provider usage limit reached',
            resumeAt: throttle.resumeAt ?? null,
            source: 'quota',
            action: throttle.action,
            windowId: throttle.window?.id,
            limitScope: throttle.limitScope,
          });
          if (outcome === 'terminated') return;
          // parked: blocks in waitWhilePaused; a switch: the next pass meets the new account's or provider's limits (LT-1361).
          if (outcome !== 'skipped') continue;
        } else {
          this.completionContext.clearDownshiftModel(state.id);
          // Off the downshift, the round runs on the loop's own model: meet that model's saved limit first (LT-1361).
          const ownOutcome = downshifted === null ? 'skipped' : this.providerLimitHandler.maybeParkKnownProviderLimit(state);
          if (ownOutcome === 'terminated') return;
          if (ownOutcome !== 'skipped') continue;
        }
      }
      const resourceDecision = this.resourceGovernor?.(state);
      if (resourceDecision?.actions.includes('pause-loop')) {
        state.status = 'paused';
        const reason = `Paused by resource governor: ${resourceDecision.reasons.join(', ')}`;
        const signal = resourceGovernorPauseSignal(reason, resourceDecision);
        this.completionContext.setConvergenceNote(state.id, reason);
        this.emit('loop:paused-no-progress', {
          loopRunId: state.id,
          reason: 'resource-governor',
          decision: resourceDecision,
          signal,
        });
        this.emit('loop:state-changed', { loopRunId: state.id, state: this.cloneStateForBroadcast(state) });
        continue;
      }
      await this.importTerminalIntentsForBoundary(state, {
        maxIterationSeq: state.totalIterations,
        terminalEligible: state.status === 'running',
      });
      if (isParkedLoopRuntimeState(state)) continue;
      if (state.terminalIntentPending?.kind === 'fail') {
        const intent = state.terminalIntentPending;
        this.transitionTerminalIntent(state, intent, 'accepted', 'fail intent imported before next iteration');
        state.terminalIntentPending = undefined;
        this.terminate(state, 'failed', intent.summary);
        return;
      }
      if (state.terminalIntentPending?.kind === 'block' && state.status === 'running') {
        await this.pauseForBlockIntent(state, state.terminalIntentPending);
        continue;
      }

      const blockedFileResult = await this.blockedFileHandler.handle(state);
      if (blockedFileResult === 'restart') continue;

      if (
        state.totalIterations === 0
        && !state.preflight
        && state.config.audit.preflightMode !== 'off'
        && state.status === 'running'
      ) {
        if (state.config.audit.preflightMode === 'record') {
          void startVerifyBaseline(state, { dataDir: getElectronUserDataPath() ?? path.join(tmpdir(), 'harness-loop-baselines'),
            runVerify: (config, runId) => this.completionDetector.runVerify(config, runId),
            isActive: () => !isTerminalLoopRuntimeState(state) && !this.lifecycle.isCancelled(state.id),
            emit: (_event, _payload) => this.emit('loop:state-changed', { loopRunId: state.id, state: this.cloneStateForBroadcast(state) }),
            informationHeading: OUTSTANDING_INFO_HEADING, outstandingPath: stageMachine.paths.outstanding });
        } else {
        const preflight = await runLoopPreflight(state, this.completionDetector, (execution) => {
          this.verificationRunLedger.record(state, undefined, execution);
        });
        // The loop can be cancelled (or otherwise terminated) while this
        // preflight verify is in flight — no iteration exists yet, so the
        // in-flight-iteration cancel guard elsewhere has nothing to catch.
        // Without this check, a preflight that resolves 'failed' (e.g. its
        // verify child was killed by cancelLoop) fell straight through to
        // pauseWithBlockedSignal below, which sets status unconditionally and
        // resurrected an already-'cancelled' run back to 'paused'.
        if (isTerminalLoopRuntimeState(state) || this.lifecycle.isCancelled(state.id)) {
          continue;
        }
        state.preflight = preflight;
        await writeLoopPreflightArtifact(state, preflight);
        this.emit('loop:state-changed', { loopRunId: state.id, state: this.cloneStateForBroadcast(state) });
        if (state.config.audit.preflightMode === 'block' && preflight.status === 'failed') {
          const reason = 'preflight verification failed before implementation';
          state.lastCompletionOutcome = 'unverifiable';
          this.pauseWithBlockedSignal(state, reason, preflightBlockedSignal(reason, preflight));
          continue;
        }
        }
      }

      // -- pre-iteration kill switch --
      const history = this.lifecycle.historyFor(state.id);
      // review-driven loops converge by going quiet (no changes + clean review),
      // which the structural no-progress detector would mistake for a stall. The
      // clean-pass counter + hard caps bound these runs instead.
      // A3 (#29): a loop waiting on (or just handed) operator input is a
      // sticky state — the stall kill switch must not fire before the loop
      // gets an iteration to act on that input.
      const block = reviewDriven || isStickyWaitingForInput(state)
        ? null
        : this.progressDetector.shouldRefuseToSpawnNext(state, history);
      if (block) {
        // LF-4: when disposable-plan regeneration is enabled and budget remains,
        // bypass the kill switch (spawn an iteration so the post-iteration
        // CRITICAL path can inject ONE regenerate directive) rather than pause.
        // This is a READ-ONLY check — the single increment + directive happens
        // in `maybeRegeneratePlanOnStall` at the post-iteration site, so a stall
        // never burns two of the cap budget in one pass.
        if (canRegenerateLoopPlanOnStall(
          state,
          this.completionContext.getPlanRegenerationCount(state.id),
        )) {
          logger.info('Loop kill switch bypassed for disposable-plan regeneration', {
            loopRunId: state.id,
            signal: block.id,
          });
          // fall through to spawn (do NOT pause/continue)
        } else {
          // Pause and wait for user.
          state.status = 'paused';
          this.emit('loop:paused-no-progress', { loopRunId: state.id, signal: block });
          this.emit('loop:state-changed', { loopRunId: state.id, state: this.cloneStateForBroadcast(state) });
          logger.info('Loop pre-iteration kill switch fired', { loopRunId: state.id, signal: block });
          continue; // re-enter pause loop on next iteration
        }
      }

      // -- read current stage --
      const stage = await stageMachine.readStage(state.config);
      if (stage !== state.currentStage) {
        // PLAN→IMPLEMENT always refreshes the full goal/control instructions.
        // Context discipline additionally discards the planning transcript;
        // disabling compaction preserves the session, not the old anchor.
        const contextEnabled = (state.config.context?.compaction.enabled) ?? true;
        if (state.currentStage === 'PLAN' && stage === 'IMPLEMENT') state.lastFullAnchorSeq = undefined;
        if (state.currentStage === 'PLAN' && stage === 'IMPLEMENT' && contextEnabled) {
          this.completionContext.requestContextReset(state.id);
          logger.info('Loop PLAN→IMPLEMENT: scheduling context reset for the first IMPLEMENT iteration', {
            loopRunId: state.id,
          });
        }
        state.currentStage = stage;
        state.iterationsOnCurrentStage = 0;
      }

      // -- spawn iteration --
      const seq = state.totalIterations;
      const iterStart = Date.now();
      const loopControl = this.loopControls.get(state.id);
      if (loopControl) {
        await writeLoopControlFile(loopControl, seq);
        state.loopControl = publicLoopControlMetadata(loopControl);
      }
      // The "manual-review-only → completion will pause for the operator"
      // prompt block only applies when there is NO independent completion
      // authority. When fresh-eyes cross-model review is enabled it IS the
      // authority for a no-verify loop (the loop auto-completes on a clean
      // review), so showing the pause warning would be misleading — the
      // separate fresh-eyes review block already explains that path.
      const crossModelReviewEnabled = !!state.config.completion.crossModelReview?.enabled;
      // L8: lease next-iteration/steer hints into this prompt instead of
      // emptying the queue up front, so a crash between inject and delivery
      // re-queues the operator's direction rather than losing it.
      const lease = prepareIterationInterventions(state.pendingInterventions, seq);
      // B3: receipts say where each operator message actually went. Silent when
      // everything was simply delivered; speaks only when one did NOT.
      const receipts = reportInterventionReceipts({ ...lease, releasedCount: lease.released, seq });
      if (receipts.line) {
        logger.warn('Loop intervention receipts', { loopRunId: state.id, seq, ...receipts });
      }
      const drainNowInterventions = lease.leased;
      const runtimeCtx = this.runtimeContexts.get(state.id);
      const coldReason = this.coldCacheTracker.consumeResetReason(state);
      if (coldReason) {
        this.completionContext.requestContextReset(state.id);
        this.emit('loop:activity', { loopRunId: state.id, seq, stage, timestamp: Date.now(), kind: 'status', message: coldReason });
      }
      const iterationPrompts = await prepareLoopIterationPrompt({
        reviewDriven,
        stageMachine,
        state,
        seq,
        drainNowInterventions,
        existingSessionContext: runtimeCtx?.existingSessionContext,
        priorObservations: runtimeCtx?.priorObservations,
        planStageContext: runtimeCtx?.planStageContext,
        crossModelReviewEnabled,
        pendingContextReset: this.completionContext.peekContextReset(state.id),
        downshiftModel: this.completionContext.getDownshiftModel(state.id),
        appendLoopControlPrompt: (text) => {
          const loopControl = this.loopControls.get(state.id);
          return loopControl ? `${text}\n${summarizeLoopControlPrompt(loopControl)}` : text;
        },
      });
      const { routingPrompt } = iterationPrompts;
      // L8: a sealed batch says so in the prompt — silently shipping a partial
      // list reads to the child as "this is everything the operator asked for".
      // The leased payloads stay on state until the ack below.
      const freshSessionPrompt = `${iterationPrompts.freshSessionPrompt}${lease.sealNote}`;
      let prompt = `${iterationPrompts.prompt}${lease.sealNote}`;
      state.pendingInterventions = lease.queue;

      const inFlightIteration = {
        seq,
        stage,
        startedAt: iterStart,
        idempotencyKey: this.iterationIdempotencyKey(state.id, seq),
      };
      if (!loopRoundAdmitted(state, this.lifecycle.listStates())) { await sleep(250); continue; }
      state.inFlightIteration = inFlightIteration;
      // L4: the phase belongs to the turn that is starting, not the last one.
      state.inferredPhase = undefined;
      state.inferredPhaseAt = undefined;
      await this.runPreIterationHooks(state, inFlightIteration);

      this.emit('loop:iteration-started', { loopRunId: state.id, seq, stage });

      let childResult: LoopChildResult | null = null;
      let invocationError: string | null = null;
      let invocationFailure: unknown = null;
      // LF-4 RPI: consume a one-shot PLAN→IMPLEMENT context reset request.
      let forceContextReset = this.completionContext.consumeContextReset(state.id);
      let contextOverflowRecoveryAttempted = false;

      // Degraded-iteration resilience: a single transient invocation failure or a
      // "void" iteration (no output, no files, no tool calls) should not kill a
      // long loop or be miscounted as no-progress. Retry the SAME seq a bounded
      // number of times with a fresh session before falling through to the
      // existing error / normal-processing path. Disabled → exactly one attempt.
      const retryCfg = state.config.degradedIterationRetry;
      const maxRetries = retryCfg?.enabled === false ? 0 : Math.max(0, retryCfg?.maxRetries ?? 2);
      let degradedAttempts = 0;
      let breakerOpenWaits = 0;
      let invocationAttempts = 0;
      for (;;) {
        childResult = null;
        invocationError = null;
        invocationFailure = null;
        try {
          // A forced reset means this attempt runs in a brand-new session, so
          // it needs the full bootstrap: the goal re-anchor (T2) AND the
          // parent-chat replay (T15). `routingPrompt` only carries the first —
          // on a later iteration the replay is deliberately omitted — so swap
          // in `freshSessionPrompt`, which carries both. Identical to
          // `routingPrompt` whenever the replay was already included, so this
          // is a no-op on iteration 0 and self-disables across retries.
          if (forceContextReset && prompt !== freshSessionPrompt) {
            prompt = freshSessionPrompt;
          }
          if (iterationPrompts.reanchorGoal || forceContextReset) state.lastFullAnchorSeq = seq;
          if (!loopRoundAdmitted(state, this.lifecycle.listStates())) { clearInFlightIteration(state, seq); continue iterationLoop; }
          childResult = await this.invokeChild(state, prompt, routingPrompt, stage, loopPromptSurface({ reviewDriven, seq, reanchored: iterationPrompts.reanchorGoal || forceContextReset }), forceContextReset);
          if (consumeGlobalPauseInterruption(state.id)) childResult = null;
        } catch (err) {
          invocationFailure = err;
          invocationError = err instanceof Error ? err.message : String(err);
          logger.error('Iteration invocation failed', err instanceof Error ? err : new Error(invocationError), { loopRunId: state.id, seq, attempt: invocationAttempts });
        } finally {
          await this.importTerminalIntentsForBoundary(state, {
            maxIterationSeq: seq,
            exactIterationSeq: seq,
            terminalEligible: state.status === 'running',
          });
        }
        invocationAttempts++;

        // A user cancellation owns the final state immediately; don't mutate a
        // terminal checkpoint later when the abandoned provider promise rejects.
        if (isTerminalLoopRuntimeState(state) || this.lifecycle.isCancelled(state.id)) break;
        const failedAttemptCharge = invocationFailure
          ? chargeFailedAttemptUsage(state, invocationFailure)
          : null;
        if (failedAttemptCharge) {
          const qualifier = failedAttemptCharge.estimated ? 'Estimated' : 'Measured';
          this.emit('loop:activity', {
            loopRunId: state.id,
            seq,
            stage,
            timestamp: Date.now(),
            kind: 'status',
            message: `${qualifier} ${failedAttemptCharge.tokens.toLocaleString()} tokens used before the failed turn ended`,
            detail: {
              accounting: 'failed-attempt',
              estimated: failedAttemptCharge.estimated,
              tokens: failedAttemptCharge.tokens,
              costCents: failedAttemptCharge.costCents,
              model: failedAttemptCharge.model,
            },
          });
          this.emit('loop:state-changed', {
            loopRunId: state.id,
            state: this.cloneStateForBroadcast(state),
          });
          // Cap enforcement deliberately stays with LoopPreIterationGuard: it
          // owns the `capWrapUpIteration` wrap-up turn, and terminating here
          // would skip it. The charge above is already visible to that check.
        }

        // Never retry over a filed terminal intent (block/complete/fail) — hand
        // off to the normal terminal-intent flow. Also stop if the loop was
        // parked mid-attempt.
        if (state.terminalIntentPending) break;
        // D6: if the parent instance was interrupted (pauseLoop() was called inside
        // the invoker), or the loop parks on a provider limit, exit the retry
        // inner loop so runLoop's top-of-iteration pause check can wait for
        // a resume signal.
        if (isParkedLoopRuntimeState(state)) break;

        // WS5: workspace-effect evidence for this attempt (unknown when a
        // throw bypassed the invoker's observers — never assumed clean).
        const attemptEvidence = resolveAttemptEvidence(childResult, invocationFailure, invocationError);

        const failedWrapUpCapIntent = !childResult
          ? resolveCapWrapUpIntent(state, this.completionContext.getCapWrapUp(state.id))
          : null;
        if (failedWrapUpCapIntent) {
          finishCapWrapUpTurn({
            state,
            intent: failedWrapUpCapIntent,
            extraEvidence: {
              wrapUpFailure: invocationError ?? 'iteration invocation failed',
            },
            extraCapReached: {
              secondaryFailure: invocationError ?? 'iteration invocation failed',
            },
            emit: (eventName, payload) => this.emit(eventName, payload),
            terminate: (target, status, reason) => this.terminate(target, status, reason),
          });
          return;
        }

        // Harness stopped this round at its own token limit. A retry, or the next
        // round, would run into the same limit and spend the same tokens again, so
        // the loop ends here and says why.
        if (!childResult && isHarnessStopError(invocationFailure)) {
          this.terminate(state, 'error', harnessStopLoopEndReason(invocationFailure.details));
          return;
        }

        if (!childResult && invocationFailure) {
          const route = routeClassifiedLoopInvocationFailure({
            state, error: invocationFailure, seq, stage,
            model: this.completionContext.getDownshiftModel(state.id),
            contextOverflowRecoveryAttempted,
            providerLimitHandler: this.providerLimitHandler,
            emit: (eventName, payload) => this.emit(eventName, payload),
          });
          if (route === 'retry-fresh') {
            // WS5 matrix: a fresh-context overflow recovery is allowed ONLY
            // when the failed attempt provably wrote nothing.
            if (attemptEvidence.workspaceEffect === 'none-observed') {
              contextOverflowRecoveryAttempted = true;
              forceContextReset = true;
              continue;
            }
            if (this.parkAttemptForReview(state, seq, attemptEvidence,
              'context-overflow recovery blocked: the failed attempt has '
              + (attemptEvidence.workspaceEffect === 'writes-observed'
                ? 'already written into the workspace'
                : 'an unprovable workspace state')) === 'paused') break;
            return;
          }
          if (route === 'terminated') return;
          // A switch retries in a new pass that first meets the new account's or provider's limits (LT-1361); a recycle retries now.
          if (route === 'switched-account' || route === 'switched-provider') { clearInFlightIteration(state, seq); continue iterationLoop; }
          if (route === 'recycled') { this.completionContext.consumeContextReset(state.id); forceContextReset = true; continue; }
          if (route !== 'none') break;
        }

        // Circuit-breaker-OPEN is a transient, self-healing rejection — NOT a
        // degraded iteration and NOT a fatal error. The breaker reopens to
        // HALF_OPEN after its reset window, so retrying immediately (the old
        // behaviour) just gets every attempt re-rejected inside the same OPEN
        // window and kills an otherwise-progressing loop. Back off past the
        // reset window and retry on a fresh session, bounded and independent of
        // the degraded-iteration retry budget.
        if (!childResult && isCircuitBreakerOpenError(invocationError)) {
          if (breakerOpenWaits >= LOOP_MAX_BREAKER_OPEN_WAITS) break;
          breakerOpenWaits++;
          this.emit('loop:activity', {
            loopRunId: state.id,
            seq,
            stage,
            timestamp: Date.now(),
            kind: 'status',
            message: `Circuit breaker open — backing off ${Math.round(LOOP_BREAKER_OPEN_BACKOFF_MS / 1000)}s before retry (${breakerOpenWaits}/${LOOP_MAX_BREAKER_OPEN_WAITS})`,
            detail: { reason: 'circuit-breaker-open', invocationError: invocationError ?? undefined },
          });
          logger.warn('Loop iteration rejected by open circuit breaker; backing off before retry', {
            loopRunId: state.id,
            seq,
            attempt: breakerOpenWaits,
            invocationError,
          });
          await sleep(LOOP_BREAKER_OPEN_BACKOFF_MS);
          // The loop may have been cancelled/terminated while we waited.
          if (isTerminalLoopRuntimeState(state) || this.lifecycle.isCancelled(state.id)) break;
          // Force a fresh session so a wedged same-session adapter recycles.
          forceContextReset = true;
          continue;
        }

        // Degraded-iteration resilience (transient invocation error / void
        // iteration): retry the SAME seq a bounded number of times — but WS5:
        // ONLY when the failed attempt provably made no workspace writes.
        // Writes-observed attempts are booked as a spent iteration and the loop
        // moves on; `unknown` still parks for review. Neither ever replays (a
        // blind replay can double-apply work). maxRetries 0 keeps the old flow.
        if (degradedAttempts >= maxRetries) break;
        const degraded = classifyDegradedIterationHelper(childResult, invocationError);
        if (!degraded) break;
        const retryDecision = decideDegradedRetry({ evidence: attemptEvidence, degradedReason: degraded, attemptsSoFar: degradedAttempts, maxRetries });
        if (retryDecision.action === 'pause-review') {
          if (this.parkAttemptForReview(state, seq, attemptEvidence, retryDecision.reason) === 'paused') { childResult = null; break; }
          return;
        }
        if (retryDecision.action !== 'retry') {
          // WS5 writes-observed: book the spent attempt so the run survives it (a null childResult here ends the run).
          if (retryDecision.action === 'continue-without-replay') childResult = unreplayableAttemptResult(attemptEvidence, invocationError, retryDecision.reason);
          break;
        }
        degradedAttempts++;

        this.emit('loop:activity', {
          loopRunId: state.id,
          seq,
          stage,
          timestamp: Date.now(),
          kind: 'status',
          message: `Degraded iteration (${degraded}) — ${retryDecision.note} (attempt ${degradedAttempts + 1}/${maxRetries + 1})`,
          detail: { reason: degraded, invocationError: invocationError ?? undefined, workspaceEffect: attemptEvidence.workspaceEffect },
        });
        logger.warn('Retrying degraded loop iteration', { loopRunId: state.id, seq, attempt: degradedAttempts, reason: degraded, workspaceEffect: attemptEvidence.workspaceEffect });
        // A transport failure fails again immediately if retried immediately —
        // give the network a moment before spending the next attempt.
        if (degraded === 'transport-failure') {
          await sleep(LOOP_TRANSPORT_FAILURE_BACKOFF_MS);
          if (isTerminalLoopRuntimeState(state) || this.lifecycle.isCancelled(state.id)) break;
        }
        // WS5: preserve the surviving native thread when the adapter proved it
        // is reusable; otherwise force a fresh session so a wedged same-session
        // adapter recycles.
        forceContextReset = !retryDecision.preserveThread;
      }
      if (!childResult) {
        if (state.terminalIntentPending) {
          childResult = syntheticChildResultFromTerminalIntentHelper(state.terminalIntentPending, invocationError);
        } else if (isParkedLoopRuntimeState(state)) {
          // D6: inner retry loop exited because the parent instance was interrupted
          // or the loop parked. Propagate to runLoop's top-of-iteration pause check.
          clearInFlightIteration(state, seq);
          this.emit('loop:state-changed', { loopRunId: state.id, state: this.cloneStateForBroadcast(state) });
          continue;
        } else {
          // WS7 Phase A: an opt-in failover run whose recovery exhausted on a
          // provider-fault category retries the iteration on a fallback
          // provider (iteration boundary; fresh session) instead of dying.
          if (invocationFailure && await this.loopFailover.afterInvocationFailure(state, invocationFailure, seq, stage)) {
            clearInFlightIteration(state, seq);
            this.emit('loop:state-changed', { loopRunId: state.id, state: this.cloneStateForBroadcast(state) });
            continue;
          }
          const timedOut = timedOutStepOutcome(state, invocationError, invocationAttempts, resolveAttemptEvidence(null, invocationFailure, invocationError)); // LT-1087: after any provider switch
          if (timedOut?.action === 'pause') { this.parkAttemptForReview(state, seq, timedOut.evidence, timedOut.reason); continue; }
          if (!timedOut) { this.terminate(state, 'error', invocationError ?? 'iteration invocation failed'); return; }
          childResult = timedOut.result; // it changed files: a spent step, and the loop carries on
        }
      }
      clearInFlightIteration(state, seq);

      // If the loop was cancelled (or terminated otherwise) while the
      // iteration was in flight, drop the result silently. Don't accumulate
      // stats, don't emit iteration-complete, don't run progress detection
      // — the loop is over from the user's perspective.
      if (isTerminalLoopRuntimeState(state) || this.lifecycle.isCancelled(state.id)) {
        logger.info('Iteration completed after loop was cancelled — dropping result', {
          loopRunId: state.id,
          seq,
        });
        return;
      }

      // -- usage-aware reactive backstop --
      // Independent of polling: a throttled/over-limit provider does NOT throw
      // — it prints a human-readable notice ("You've hit your session limit ·
      // resets 6:30pm") as the assistant message and exits 0. Without this
      // guard the loop would record that notice as a normal iteration and grind
      // to `cap-reached`, spending real money the whole way. Detect it BEFORE
      // counting the turn: don't accumulate stats, don't run progress/completion
      // detection — park (auto-resume when we know the reset) or terminate with
      // a distinct `provider-limit` reason.
      if (isLoopProviderLimitOutput(state, childResult)) {
        const derived = await this.providerLimitHandler.deriveProviderLimitResumeAfterRefresh(state, childResult.output);
        const outcome = this.providerLimitHandler.handleProviderLimit(state, {
          reason: `provider usage/limit notice in iteration output: "${excerpt(childResult.output).slice(0, 160)}"`,
          ...derived,
          source: 'notice',
          action: 'notice',
          mustStop: true,
        });
        logger.warn('Loop hit a provider usage/limit notice', {
          loopRunId: state.id,
          seq,
          outcome,
          resumeAt: derived.resumeAt,
        });
        if (outcome === 'parked' || outcome === 'switched-account' || outcome === 'switched-provider' || outcome === 'recycled') continue;
        return;
      }

      // -- B5: post-compaction health canary --
      // The prior iteration reset/compacted the context, so this turn started
      // from a fresh session. If it came back "void" (no output, no tool calls,
      // no file changes) the executor may not have survived the reset. Run one
      // cheap workspace liveness probe (exec + fs); if the workspace/executor is
      // genuinely unresponsive, pause with a loud BLOCKED rather than grinding
      // out more corrupt turns. A responsive workspace defers to normal
      // no-progress handling (see evaluatePostCompactionCanary).
      const postCompaction = state.justCompacted;
      state.justCompacted = undefined;
      const canaryPause = await evaluatePostCompactionCanaryPause({
        postCompaction,
        childResultVoid: classifyDegradedIterationHelper(childResult, null) === 'void-iteration',
        // Probe where the agent actually runs — under isolation a healthy repo
        // root says nothing about a wedged worktree. See `loop-cwd.ts`.
        workspaceCwd: loopExecutionCwd(state.config),
        probeTimeoutMs: 5000,
      });
      if (canaryPause) {
        this.pauseWithBlockedSignal(state, canaryPause.reason, {
          id: 'BLOCKED',
          verdict: 'CRITICAL',
          message: canaryPause.reason,
          detail: { canary: 'post-compaction', compactedAtSeq: canaryPause.compactedAtSeq, probeDetail: canaryPause.probeDetail },
        }, { seq, cause: 'post-compaction canary' });
        continue;
      }

      // -- provider transport outage backstop --
      // The bounded retries above absorb a blip. If the retries are spent and
      // the turn is STILL nothing but a transport error, and the previous
      // recorded iteration was too, the provider endpoint is unreachable — the
      // agent is not stalling. Recording these as real iterations is what let a
      // DNS outage burn sub-second turns straight through the cap while the UI
      // blamed the agent ("re-reading the same files"). Nothing was written
      // (no files, no tool calls), so pausing is safe and resumable.
      const outageReason = transportOutagePauseReason(childResult, history[history.length - 1]);
      if (outageReason) {
        this.pauseWithBlockedSignal(state, outageReason, {
          id: 'BLOCKED',
          verdict: 'CRITICAL',
          message: outageReason,
          detail: { cause: 'provider-transport-failure', seq },
        }, { seq, cause: 'provider transport failure' });
        continue;
      }

      // -- assemble iteration record --
      // L8 ack: the child returned, so the leased payloads were delivered.
      // Interventions queued DURING the turn carry no lease and survive.
      state.pendingInterventions = ackLeasedInterventions(state.pendingInterventions, seq);
      const iterEnd = Date.now();
      this.coldCacheTracker.record(state, childResult, iterEnd);
      const tokens = childResult.tokens;
      const usage = childResult.usage;
      // See loop-iteration-cost.ts: prefers provider-reported dollars, then a
      // per-model computeTokenCost over the usage breakdown, and only falls
      // back to the legacy flat $15/Mtok when no usage was reported at all.
      const { costCents, costKnown, basis: costBasis } = resolveIterationCost(childResult, state.config.provider);

      const prevIter = history[history.length - 1];
      const outputExcerpt = excerpt(childResult.output);
      const outputFull = boundFullOutput(childResult.output);
      const outputSimToPrev = prevIter
        ? jaccard(outputExcerpt, prevIter.outputExcerpt)
        : null;

      const workHash = computeWorkHash({
        stage,
        filesChanged: childResult.filesChanged,
        toolCalls: childResult.toolCalls,
      });

      const iteration: LoopIteration = {
        id: `iter-${state.id}-${seq}-${randomUUID().slice(0, 6)}`,
        loopRunId: state.id,
        seq,
        stage,
        startedAt: iterStart,
        endedAt: iterEnd,
        childInstanceId: childResult.childInstanceId,
        tokens,
        costCents,
        // Persist the cache split + model so loop spend can be audited against
        // the same rates the CostTracker uses, and so a future re-pricing pass
        // can distinguish reported cost from an estimate.
        ...(typeof usage?.cacheReadTokens === 'number' ? { cacheReadTokens: usage.cacheReadTokens } : {}),
        ...(typeof usage?.cacheWriteTokens === 'number' ? { cacheWriteTokens: usage.cacheWriteTokens } : {}),
        ...(childResult.model ? { model: childResult.model } : {}),
        costKnown,
        filesChanged: childResult.filesChanged,
        filesRead: childResult.filesRead ?? [],
        toolCalls: childResult.toolCalls,
        errors: childResult.errors,
        testPassCount: childResult.testPassCount,
        testFailCount: childResult.testFailCount,
        ...(childResult.finishReason ? { finishReason: childResult.finishReason } : {}),
        ...(childResult.promptBytes !== undefined ? { promptBytes: childResult.promptBytes } : {}),
        ownWritePaths: childResult.ownWritePaths, ownWritesComplete: childResult.ownWritesComplete,
        // WS7: first iteration after a provider switch records where it came from.
        ...(this.completionContext.peekPendingFailover(state.id)
          ? { failedOverFrom: this.completionContext.peekPendingFailover(state.id)! }
          : {}),
        unresolvedToolCalls: childResult.unresolvedToolCalls ?? false,
        workHash,
        outputSimilarityToPrev: outputSimToPrev,
        outputExcerpt,
        outputFull,
        progressVerdict: 'OK',
        progressSignals: [],
        completionSignalsFired: [],
        verifyStatus: 'not-run',
        verifyOutputExcerpt: '',
        transcriptBound: childResult.transcriptBound ?? false,
      };
      this.completionContext.consumePendingFailover(state.id);

      // D6 (#7) part 3: any production-file change invalidates the cached
      // clean fresh-eyes verdict (edit-invalidates-proof for reviews).
      if (iteration.filesChanged.some((f) => isReviewDrivenProductionChange(f.path))) {
        clearFreshEyesReuseCache(state);
      }

      // -- update state aggregates pre-detection --
      state.totalIterations = seq + 1;
      state.totalTokens += tokens;
      state.totalCostCents += costCents;
      noteBuilderSpend(state, { tokens, costCents, costKnown, basis: costBasis });
      state.iterationsOnCurrentStage += 1;
      // Token-burn-without-progress accounting:
      const previousHighestTestPassCount = state.highestTestPassCount;
      const newPasses = childResult.testPassCount ?? 0;
      if (newPasses > state.highestTestPassCount) {
        state.highestTestPassCount = newPasses;
        state.tokensSinceLastTestImprovement = 0;
      } else {
        state.tokensSinceLastTestImprovement += tokens;
      }

      // -- WS3: transition-based ledger convergence --
      // Reads the ledger snapshot directly (not CompletionSignalEvidence
      // openCount): known leaf tasks that actually transition are progress even
      // when the raw open count rises because new tasks were discovered.
      // Runs BEFORE progress detection so Signal C can see a meaningful
      // transition made this iteration.
      let ledgerStalled = false;
      let ledgerMeaningfulTransition = false;
      const ledgerSnapshot = await stageMachine.readTaskLedger();
      const convergenceUpdate = updateLedgerConvergence(
        state.ledgerConvergence,
        ledgerSnapshot,
        computeObjectiveEvidenceKey({
          verificationRuns: this.verificationRunLedger.listForLoop(state.id) ?? [],
          testPassCount: childResult.testPassCount ?? null,
          previousHighestTestPassCount,
        }),
      );
      if (convergenceUpdate) {
        // The tracker is now the single writer; the two legacy count fields
        // (ledgerOpenCountBest / ledgerNoImprovementIterations) stay readable
        // on old checkpoints but are no longer written.
        state.ledgerConvergence = convergenceUpdate.next;
        ledgerMeaningfulTransition = convergenceUpdate.meaningfulTransition;
        for (const warning of convergenceUpdate.warnings) {
          logger.warn('Loop ledger convergence warning', { loopRunId: state.id, warning });
        }
        ledgerStalled = reviewDriven && isLedgerConvergenceStalled(
          convergenceUpdate.next,
          state.config.completion.maxLedgerStallIterations,
        );
      }

      if (reviewDriven && !pingPongEnabled) updateFinishPhase(state, iteration, (event, payload) => this.emit(event, payload));

      // -- progress detection --
      const evaluation = this.progressDetector.evaluate(state, history, iteration, {
        meaningfulLedgerActivity: ledgerMeaningfulTransition,
      });
      iteration.progressVerdict = evaluation.verdict;
      iteration.progressSignals = evaluation.signals;

      // -- LF-2: semantic progress signal (escalation modifier; default OFF) --
      // Cadence-gated model check that confirms/softens the structural verdict
      // (mutates evaluation.verdict/iteration.progressVerdict on a confirmed
      // flip). Runs BEFORE the WARN-tracking and CRITICAL-pause below so any
      // flip propagates downstream. See loop-semantic-progress.ts.
      await applySemanticProgressModifier({
        state,
        iteration,
        evaluation,
        seq,
        history,
        reviewer: this.semanticProgressReviewer,
        readNotes: () => stageMachine.readNotes(),
        emit: (eventName, payload) => this.emit(eventName, payload),
        log: logger,
      });

      if (evaluation.verdict === 'WARN') {
        state.recentWarnIterationSeqs.push(seq);
        // keep last warnEscalationWindow + a few
        const keep = state.config.progressThresholds.warnEscalationWindow + 5;
        if (state.recentWarnIterationSeqs.length > keep) {
          state.recentWarnIterationSeqs.splice(0, state.recentWarnIterationSeqs.length - keep);
        }
      }

      const terminalIntentForIteration = state.terminalIntentPending;

      // -- completion detection --
      const completionSignals = await this.completionDetector.observe({
        iteration,
        config: state.config,
        state,
        verificationRuns: this.verificationRunLedger.listForLoop(state.id),
      });
      iteration.completionSignalsFired = completionSignals;

      // -- verify-before-stop --
      // I/O (verify runs, fresh-eyes gate) is performed here as before;
      // the pure resolveCompletion() function consumes those results and
      // returns the decision, which we map onto the existing coordinator actions.
      let stopWithSignal: CompletionSignalEvidence | null = null;
      let verifyOutputForEmit = '';
      let unconfirmedCompletion: { signal: string; failure: string } | undefined;
      // LF-7: set when the completion-attempt budget is exhausted (verify keeps
      // passing but the rename gate never does). Acted on after the iteration
      // is logged so the terminal iteration still appears in history/log, and
      // resolves to a SUCCESSFUL `completed-needs-review` terminal (verify is
      // green) rather than a misleading `cap-reached`.
      let completionNeedsReviewReason: string | null = null;
      // review-driven terminal decision (computed below, acted on after the
      // iteration is logged so the converging iteration still lands in history).
      let reviewDrivenTerminal: ReviewDrivenTerminal | null = null;
      // F2 (#22): the fresh-eyes gate outcome for THIS iteration, when a
      // completion attempt ran it. Feeds the REVIEW→PLAN back-edge veto below.
      let freshEyesGateForBackEdge: FreshEyesGateResult | null = null;
      // Ping-pong terminal decision (broad LoopStatus — can carry the new
      // arbitration / unreliable / cost-exceeded terminals).
      let pingPongTerminal: PingPongTerminal | null = null;
      const spendBeforeReview = { tokens: state.totalTokens, costCents: state.totalCostCents };
      completionEvaluation: if (pingPongEnabled) {
        pingPongTerminal = await this.evaluatePingPongCompletion(
          state,
          iteration,
          childResult.output,
          seq,
          stage,
        );
      } else if (reviewDriven) {
        reviewDrivenTerminal = await this.evaluateReviewDrivenCompletion(
          state,
          iteration,
          childResult.output,
          stageMachine,
          seq,
          stage,
        );
      } else if (this.completionDetector.hasSufficientSignal(completionSignals)) {
        // Pick the highest-priority sufficient signal for the stop attempt.
        // LF-7: prefer the structured `declared-complete` terminal intent over
        // the forensic signals (rename / sentinel / checklist) when present —
        // it is the in-band "done tool" equivalent (loopfixex §16) and the
        // authoritative completion signal. Forensic signals stay as fallbacks
        // and corroboration.
        const sufficientList = completionSignals.filter((c) => c.sufficient);
        const candidate =
          sufficientList.find((c) => c.id === 'declared-complete') ?? sufficientList[0]!;

        // FU-6: optional quick-verify pre-flight. When configured, the
        // cheap check (typecheck, lint) runs FIRST so the loop can reject
        // an obviously-broken completion without spending minutes on the
        // full verify. When `quickVerifyCommand` is undefined, the call
        // returns 'skipped' and the full verify runs as before.
        const { quick, first: v1, final: v2, verifyLabel, resolverVerifyLabel } = await runLoopVerify({
          runQuickVerify: () => this.runRecordedVerify(state, iteration, 'quick-verify'),
          runVerify: () => this.runRecordedVerify(state, iteration, 'verify'),
          runVerifyTwice: state.config.completion.runVerifyTwice === true,
          replay: this.verificationRunLedger.replayPortFor(state, 'verify'),
        });
        applyVerifyOutcomeToIteration(iteration, v2);
        verifyOutputForEmit = v2.output;

        // Run the fresh-eyes gate and check belt-and-braces BEFORE calling the
        // resolver, so the resolver only consumes results. We run the gate when
        // verify PASSED *or* was SKIPPED: for a no-verify loop the fresh-eyes
        // review is the completion authority (Option B default), so it must run
        // for the loop to be able to converge at all.
        const beltAndBracesPassed = this.completionDetector.passesBeltAndBraces(state, state.config);
        const verifyOkOrSkipped = v2.status === 'passed' || v2.status === 'skipped';
        let freshEyesRan = false;
        let freshEyesBlockingCount = 0;
        let freshEyesErrored = false;

        // LF-7: increment the rename-gate attempt counter here so the resolver
        // sees the updated count (it decides continue vs stop-needs-review based
        // on completionAttempts >= maxCompletionAttempts). Only increment when we
        // actually hit the rename gate (verify passed/skipped but belt-and-braces failed).
        if (verifyOkOrSkipped && !beltAndBracesPassed) {
          state.completionAttempts += 1;
        }

        if (verifyOkOrSkipped && beltAndBracesPassed) {
          // Fresh-eyes cross-model review gate. The previous loop bug was
          // that DONE.txt + passing verify was enough to stop, even when
          // the actual goal hadn't been substantively addressed (orphan
          // code, missed renames, half-done specs). This hook calls a
          // different CLI provider with the iteration output + workspace
          // context and asks "is this really done?". Any blocking finding
          // becomes a user intervention and the loop continues.
          const review = await this.runFreshEyesReviewGate(state, candidate.id, iteration, verifyOutputForEmit);
          if (review.budgetExceeded) break completionEvaluation;
          freshEyesRan = review.ran;
          freshEyesBlockingCount = review.blocked ? 1 : 0;
          freshEyesErrored = review.errored;
          freshEyesGateForBackEdge = review;
        }

        const finalAudit = await runLoopFinalAudit(state, iteration, v2.status, stageMachine);

        // D6 (#7) edit-invalidates-proof: a fresh passing verify (re)anchors
        // the staleness fingerprint. The resolver rejects any 'passed' status
        // whose recorded anchor no longer matches the current work-hash — a
        // carried-over pass (restored run / future re-verify skip) can't
        // satisfy the gate after the workspace changed.
        if (v2.status === 'passed') {
          state.lastVerifiedWorkHash = iteration.workHash;
        }

        // L7: a green check against a stale build proves nothing (LT-012).
        // Only positively-established staleness blocks, and only twice.
        if (v2.status === 'passed' && await rejectCompletionOnStaleArtifacts({
          state,
          iteration,
          emit: (eventName, payload) => this.emit(eventName, payload),
          cloneForBroadcast: () => this.cloneStateForBroadcast(state),
        })) {
          continue;
        }

        // --- evidence-precedence resolution ---
        const resolution = resolveCompletion({
          signals: completionSignals,
          candidate,
          quickVerifyStatus: quick.status,
          verifyStatus: v2.status,
          verifyLabel: resolverVerifyLabel,
          beltAndBracesPassed,
          freshEyesRan,
          freshEyesBlockingCount,
          freshEyesErrored,
          manualReviewOnly: state.manualReviewOnly,
          allowOperatorReviewedCompletion: state.config.completion.allowOperatorReviewedCompletion,
          completionAttempts: state.completionAttempts,
          maxCompletionAttempts: state.config.caps.maxCompletionAttempts ?? 3,
          finalAuditMode: state.config.audit.finalAuditMode,
          finalAuditStatus: finalAudit.status,
          finalAuditFindings: finalAudit.findings,
          antiSelfGrading: state.config.completion.antiSelfGrading === true,
          currentWorkHash: iteration.workHash,
          lastVerifiedWorkHash: state.lastVerifiedWorkHash ?? null,
          evidenceLedgerEnabled: state.config.completion.evidenceLedger === true,
          verifyCommand: state.config.completion.verifyCommand,
          verifyWindowStartedAt: iteration.startedAt,
          verificationRuns: this.verificationRunLedger.listForLoop(state.id),
        });

        // --- map resolution to coordinator actions ---
        state.lastCompletionOutcome = resolution.outcome ?? state.lastCompletionOutcome;

        // A4: durably journal the authority evidence gathered this attempt
        // (verify-passed → 'verified', clean fresh-eyes → 'reviewed') and
        // detect contradictions (verify regressing after a prior pass).
        this.recordCompletionEvidence(state, candidate, {
          verifyPassed: v2.status === 'passed',
          freshEyesRan,
          freshEyesBlockingCount,
          freshEyesErrored,
          resolution,
        });

        // claude2_todo #1c: bounded evidence-hash ring buffer — identical weak
        // evidence re-presented across attempts surfaces a stuck-evidence note
        // (see trackRepeatedCompletionEvidence in loop-coordinator-completion-gates).
        trackRepeatedCompletionEvidence({
          state,
          candidate,
          verifyStatus: v2.status,
          beltAndBracesPassed,
          resolution,
          convergenceNotes: this.completionContext.convergenceNotesForHelpers(),
        });

        if (resolution.decision === 'stop') {
          stopWithSignal = candidate;
        } else if (resolution.decision === 'stop-needs-review') {
          // rename-gate budget exhausted; fall through to post-log terminal handling
          completionNeedsReviewReason = resolution.needsReviewReason!;
        } else if (resolution.decision === 'pause-operator-review') {
          // Completion reached a state that needs operator judgment. Two
          // distinct situations land here, and they MUST read differently to
          // the operator:
          //   (a) freshEyesErrored — the review ran but produced no verdict (the
          //       reviewer threw, returned unparseable output, or no reviewer CLI
          //       was available). If verify passed, that evidence is preserved,
          //       but the explicitly enabled review gate still did not pass.
          //   (b) otherwise — fresh-eyes review was never enabled (or did not run)
          //       and there is no verify command, so there is no authority at all.
          // The resolver already distinguishes the two in `resolution.reason`;
          // surface it verbatim instead of the old one-size "no verify command
          // configured" string, which hid a crashed reviewer behind a config nag.
          this.rejectPendingCompleteIntent(state, resolution.reason);
          const pauseMessages = buildOperatorReviewPauseMessages({
            freshEyesErrored,
            verifyStatus: v2.status,
          });
          state.pendingInterventions.push(createLoopPendingInput(pauseMessages.intervention));
          this.completionContext.setConvergenceNote(
            state.id,
            resolution.convergenceNote ?? 'completion was unverifiable (no verify command configured)',
          );
          state.endReason = resolution.reason;
          unconfirmedCompletion = { signal: candidate.id, failure: pauseMessages.failure };
        } else {
          if (resolution.outcome === 'verify-failed') {
            if (v2.status === 'passed') {
              this.rejectCompletionAttempt(state, resolution.reason, resolution.reason);
              this.emit('loop:claimed-done-but-failed', {
                loopRunId: state.id,
                signal: candidate.id,
                failure: resolution.reason,
              });
            } else {
              const failedVerifyOutput = (v2 !== v1 && v2.status === 'failed') ? v2.output : v1.output;
              const friendlyLabel = quick.status === 'failed' ? 'quick verify'
                : (v2 !== v1 && v2.status === 'failed') ? 'anti-flake second verify'
                : verifyLabel;
              if (v2 !== v1 && v2.status === 'failed') {
                this.rejectCompletionAttempt(
                  state,
                  'second verify failed',
                  verifyFailureIntervention(
                    'anti-flake second verify',
                    v2.output,
                    v2.failureKind,
                  ),
                );
                this.emit('loop:claimed-done-but-failed', {
                  loopRunId: state.id,
                  signal: candidate.id,
                  failure: 'verify flake suspected: ' + excerpt(v2.output, 4096),
                });
              } else {
                this.rejectCompletionAttempt(
                  state,
                  `${friendlyLabel} failed`,
                  verifyFailureIntervention(
                    friendlyLabel,
                    failedVerifyOutput,
                    selectedVerifyFailureKind(v1, v2),
                  ),
                );
                this.emit('loop:claimed-done-but-failed', {
                  loopRunId: state.id,
                  signal: candidate.id,
                  failure: excerpt(failedVerifyOutput, 4096),
                });
              }
            }
          } else if (resolution.outcome === 'review-blocked') {
            if (state.config.audit.finalAuditMode === 'gate' && finalAudit.status === 'failed') {
              const handled = await this.handleFinalAuditBlockedCompletion({
                state,
                iteration,
                finalAudit,
                stageMachine,
                signal: candidate.id,
              });
              if (handled === 'terminal') return;
            } else {
              // Fresh-eyes review blocked — convergenceNote set by runFreshEyesReviewGate
              this.rejectPendingCompleteIntent(state, 'fresh-eyes review blocked completion');
            }
          } else if (resolution.outcome === 'rename-gate') {
            // Rename gate blocked, budget not exhausted
            const maxCompletionAttempts = state.config.caps.maxCompletionAttempts ?? 3;
            this.rejectCompletionAttempt(
              state,
              'completed-file rename gate did not pass',
              'Your completion was rejected because the completed-file rename gate did not pass ' +
                `(attempt ${state.completionAttempts}/${maxCompletionAttempts}). ` +
                'A *_Completed.md rename is required before this loop can stop. ' +
                'Rename the relevant plan file to *_Completed.md, then re-declare completion.',
            );
            this.emit('loop:claimed-done-but-failed', {
              loopRunId: state.id,
              signal: candidate.id,
              failure: 'Verify passed but no *_Completed.md rename observed. Rename the plan file to confirm.',
            });
          }
        }
      }

      const reviewSpent = state.totalTokens > spendBeforeReview.tokens || state.totalCostCents > spendBeforeReview.costCents;
      if (reviewSpent) pingPongTerminal = reviewBudgetExceeded(state) ?? pingPongTerminal;

      // -- LF-1: context-discipline observability --
      // The invoker recycles the loop's persistent same-session adapter when
      // context utilization crosses the threshold and reports it here. Surface
      // it as an event + an ITERATION_LOG note so long-run context management is
      // auditable (never silent — a loop strength).
      if (childResult.contextCompacted) {
        this.emit('loop:context-compacted', {
          loopRunId: state.id,
          seq,
          previousUtilization: childResult.contextCompacted.previousUtilization,
          newUtilization: childResult.contextCompacted.newUtilization,
          reason: childResult.contextCompacted.reason,
        });
        // B5: arm the post-compaction canary for the next iteration's fresh
        // session. Consumed at the top of the next iteration.
        state.justCompacted = { seq, reason: childResult.contextCompacted.reason };
        logger.info('Loop context recycled to fresh session', {
          loopRunId: state.id,
          seq,
          previousUtilization: childResult.contextCompacted.previousUtilization,
        });
      }
      recordLoopThreadCaps(state, childResult);

      // -- persist iteration in history (sliding window of last 50) --
      history.push(iteration);
      if (history.length > 50) history.splice(0, history.length - 50);
      state.lastIteration = iteration;

      // Operator-UX only: best-effort local-model TL;DR of failed verify output.
      if (iteration.verifyStatus === 'failed') {
        void this.enrichVerifyFailureSummary(state, iteration, verifyOutputForEmit);
      }

      // -- run iteration log + post-iteration hooks --
      try {
        await stageMachine.appendIterationLog({
          seq,
          stage,
          verdict: iteration.progressVerdict,
          tokens,
          durationMs: iterEnd - iterStart,
          filesChanged: iteration.filesChanged.length,
          progressNotes: [
            ...iteration.progressSignals.map((s) => `[${s.id}/${s.verdict}] ${s.message}`),
            // LF-2: record the semantic-progress verdict in the durable log when
            // the check ran this iteration, so done-vs-stuck decisions are auditable.
            ...(iteration.semanticProgress
              ? [
                  `[semantic] advanced=${iteration.semanticProgress.advanced} ` +
                    `conf=${iteration.semanticProgress.confidence.toFixed(2)} — ${iteration.semanticProgress.whatChanged}`,
                ]
              : []),
            // LF-1: durable record of a context recycle this iteration.
            ...(childResult.contextCompacted
              ? [`[context] recycled to fresh session — ${childResult.contextCompacted.reason}`]
              : []),
          ],
          completionNotes: iteration.completionSignalsFired.map((c) => `[${c.id}] ${c.detail}`),
        });
      } catch (err) {
        logger.warn('appendIterationLog failed', { error: String(err) });
      }

      // -- LF-3: bound NOTES.md growth --
      // NOTES.md is agent-maintained and re-read every iteration; left
      // unbounded it eats the context LF-1 conserves. Curate older entries
      // while preserving the completion inventory verbatim. Best-effort; never
      // blocks the loop.
      try {
        const curated = await stageMachine.curateNotesIfNeeded();
        if (curated.changed) {
          logger.info('Curated NOTES.md to bound context', {
            loopRunId: state.id,
            seq,
            elidedChars: curated.elidedChars,
          });
          this.emit('loop:notes-curated', {
            loopRunId: state.id,
            seq,
            elidedChars: curated.elidedChars,
          });
        }
      } catch (err) {
        logger.warn('NOTES.md curation failed', { loopRunId: state.id, error: String(err) });
      }

      if (hasToolRwLockConflict(iteration)) {
        const reason = 'phase4.toolRwLocks safety violation: overlapping write tool calls observed';
        logger.warn('Loop failed closed for tool rw-lock conflict', { loopRunId: state.id, seq });
        this.terminate(state, 'failed', reason);
        return;
      }

      // Pi Task 18: follow-up drain. A `follow-up` intervention is one the
      // operator queued to run "after an iteration would otherwise stop but
      // before terminal completion is accepted." When THIS iteration would
      // complete successfully (a sufficient completion signal, or a review-driven
      // convergence), convert any pending follow-ups into next-iteration hints
      // and keep going instead of stopping. Pauses / needs-review / deadlock
      // terminals are NOT a successful finish and do not consume follow-ups.
      // Ping-pong runs its own dedicated convergence branch and is left intact.
      if (state.status === 'running' && (stopWithSignal || reviewDrivenTerminal?.status === 'completed')) {
        const drained = drainFollowUpsForCompletion(state.pendingInterventions);
        if (drained) {
          state.pendingInterventions = drained.requeued;
          stopWithSignal = null;
          reviewDrivenTerminal = null;
          this.rejectPendingCompleteIntent(state, 'deferring completion to run queued follow-up messages');
          // `remaining` > 0 means a `one-at-a-time` follow-up deferred the rest to
          // the next completion seam — surfaced so the UI/log can show the queue is
          // draining sequentially rather than all at once.
          this.emit('loop:follow-up-drained', {
            loopRunId: state.id,
            seq,
            count: drained.followUpCount,
            remaining: drained.remainingFollowUps,
          });
          logger.info('Loop completion deferred to run queued follow-up messages', {
            loopRunId: state.id,
            seq,
            count: drained.followUpCount,
            remaining: drained.remainingFollowUps,
          });
        }
      }

      // D5: self-declared "more work remaining". The executor that just did the
      // work is the authority on whether it is finished, so an explicit sentinel
      // in its output vetoes a would-be completion (e.g. a sub-task
      // `*_Completed.md` rename or a stray DONE.txt fired a forensic signal).
      // Fail-safe: it ONLY suppresses a clean stop — it can never cause a false
      // stop, and the hard caps bound how long it can keep the loop running.
      if (state.status === 'running' && (stopWithSignal || reviewDrivenTerminal?.status === 'completed')
          && parseAgentMoreWorkRemaining(childResult.output)) {
        stopWithSignal = null;
        reviewDrivenTerminal = null;
        this.rejectPendingCompleteIntent(state, 'agent self-declared more work remaining');
        this.emit('loop:more-work-declared', { loopRunId: state.id, seq });
        logger.info('Loop completion vetoed by self-declared more-work-remaining', { loopRunId: state.id, seq });
      }

      const completionWillStopOrPause = Boolean(
        pingPongTerminal || reviewDrivenTerminal || stopWithSignal || completionNeedsReviewReason
        || unconfirmedCompletion !== undefined,
      );
      // L1: a quiet turn gets ONE nudge into the same session rather than a
      // whole new iteration. See `loop-idle-nudge.ts` for which nudge wins.
      if (!completionWillStopOrPause && state.status === 'running') {
        queueQuietTurnNudge(state, iteration, {
          openLeaves: Math.max(0, ledgerSnapshot.total - ledgerSnapshot.resolved),
        });
      }
      // D4 (#28): self-correcting output-envelope re-wrap. A near-miss
      // completion marker (unclosed/misspelled/paraphrased promise) means the
      // agent believes it declared done but no parser saw it — queue a
      // one-shot correction so the next iteration can stop cleanly. Bounded
      // by maxCompletionAttempts per run; gated mode only (review-driven and
      // ping-pong converge on their own phrases, not the promise envelope).
      if (
        !completionWillStopOrPause &&
        state.status === 'running' &&
        !reviewDriven &&
        !pingPongEnabled &&
        !this.completionDetector.hasSufficientSignal(completionSignals)
      ) {
        const rewraps = this.completionContext.getEnvelopeRewrapCount(state.id);
        if (rewraps < (state.config.caps.maxCompletionAttempts ?? 3)) {
          const detection = detectMalformedCompletionEnvelope(
            childResult.output,
            state.config.completion.donePromiseRegex,
          );
          if (detection.malformed) {
            this.completionContext.setEnvelopeRewrapCount(state.id, rewraps + 1);
            state.pendingInterventions.push(
              createLoopPendingInput(buildEnvelopeRewrapCorrection(detection.excerpt ?? '')),
            );
            this.emit('loop:envelope-rewrap', {
              loopRunId: state.id,
              seq,
              excerpt: detection.excerpt,
              attempt: rewraps + 1,
            });
            logger.info('Loop malformed completion envelope — one-shot correction queued', {
              loopRunId: state.id,
              seq,
              excerpt: detection.excerpt,
            });
          }
        }
      }
      if (!completionWillStopOrPause && state.status === 'running') {
        // B5a rehydration must fire whenever a context reset happened, even if
        // the operator/reviewer already queued interventions — surviving the
        // reset is orthogonal to steering. Only the budget nudge yields to a
        // non-empty queue (suppressNudge), preserving the old "don't pile
        // automated nudges on active steering" behaviour.
        await applyLoopContextSurvivalDecision({ manager: this.contextSurvivalManager, state, iteration, childResult, pendingContextReset: this.completionContext.pendingContextResetsForHelpers(), emit: (eventName, payload) => this.emit(eventName, payload), suppressNudge: state.pendingInterventions.length > 0 });
      }

      // F2 (#22): coordinator-enforced REVIEW→PLAN back-edge. Only for
      // gated-mode loops (review-driven and ping-pong have their own
      // convergence machinery) that just ran a REVIEW iteration and are
      // continuing. Agent proposes stage transitions; coordinator disposes.
      if (
        !completionWillStopOrPause &&
        state.status === 'running' &&
        !reviewDriven &&
        !pingPongEnabled &&
        stage === 'REVIEW'
      ) {
        await this.enforceReviewBackEdge(state, iteration, stageMachine, freshEyesGateForBackEdge, seq);
      }
      for (const hook of this.iterationHooks) {
        try { await hook({ state, iteration }); } catch (err) {
          logger.warn('Iteration hook threw', { error: String(err) });
        }
      }
      if (isTerminalLoopRuntimeState(state) || this.lifecycle.isCancelled(state.id)) {
        logger.info('Loop terminated by iteration hook; stopping post-iteration flow', {
          loopRunId: state.id,
          seq,
          status: state.status,
        });
        return;
      }

      this.emit('loop:iteration-complete', { loopRunId: state.id, seq, verdict: iteration.progressVerdict });
      this.emit('loop:state-changed', { loopRunId: state.id, state: this.cloneStateForBroadcast(state) });

      if (terminalIntentForIteration?.kind === 'block' && state.terminalIntentPending?.id === terminalIntentForIteration.id) {
        await this.pauseForBlockIntent(state, terminalIntentForIteration);
        continue;
      }
      if (terminalIntentForIteration?.kind === 'fail' && state.terminalIntentPending?.id === terminalIntentForIteration.id) {
        this.transitionTerminalIntent(state, terminalIntentForIteration, 'accepted', 'fail intent accepted');
        state.terminalIntentPending = undefined;
        this.terminate(state, 'failed', terminalIntentForIteration.summary);
        return;
      }

      // -- terminal: ping-pong convergence / deadlock / unreliability --
      // The dedicated ping-pong branch resolves mutual convergence (completed),
      // human-glance (completed-needs-review), or one of the surfaced deadlock /
      // unreliable / cost terminals.
      const activeCapIntent = resolveCapWrapUpIntent(
        state,
        this.completionContext.getCapWrapUp(state.id),
      );
      if (pingPongTerminal && activeCapIntent && pingPongTerminal.status !== 'completed') {
        logger.info('Cap wrap-up suppressed a secondary ping-pong terminal', {
          loopRunId: state.id,
          cap: activeCapIntent.cap,
          suppressedStatus: pingPongTerminal.status,
          suppressedReason: pingPongTerminal.reason,
        });
        pingPongTerminal = null;
      }
      if (pingPongTerminal) {
        if (
          pingPongTerminal.status === 'completed'
          || pingPongTerminal.status === 'completed-needs-review'
        ) {
          const finalAudit = await runLoopFinalAudit(
            state,
            iteration,
            iteration.verifyStatus === 'passed'
              ? 'passed'
              : iteration.verifyStatus === 'failed'
                ? 'failed'
                : 'skipped',
            stageMachine,
          );
          if (isTerminalLoopRuntimeState(state) || this.lifecycle.isCancelled(state.id)) return;
          if (isParkedLoopRuntimeState(state)) continue;
          if (state.config.audit.finalAuditMode === 'gate' && finalAudit.status === 'failed') {
            const handled = await this.handleFinalAuditBlockedCompletion({
              state,
              iteration,
              finalAudit,
              stageMachine,
              signal: 'ping-pong',
            });
            if (handled === 'terminal') return;
            continue;
          }
          if (
            (pingPongTerminal.status === 'completed' || pingPongTerminal.status === 'completed-needs-review')
            && state.config.audit.finalAuditMode === 'gate'
            && finalAudit.status === 'needs-review'
          ) {
            if (pingPongTerminal.status === 'completed') {
              pingPongTerminal = {
                status: 'completed-needs-review',
                reason: 'Final audit requires operator review before this loop can be considered cleanly complete.',
              };
            }
            stageMergeHold(state, 'final-audit-blocked');
          }
        }
        if (pingPongTerminal.status === 'completed') {
          const questions = await applyOutstandingCompletionGate({ status: 'completed', reason: pingPongTerminal.reason }, stageMachine);
          if (isTerminalLoopRuntimeState(state) || this.lifecycle.isCancelled(state.id)) return;
          if (isParkedLoopRuntimeState(state)) continue;
          pingPongTerminal = { ...pingPongTerminal, status: questions.status === 'completed' ? 'completed' : 'completed-needs-review', reason: questions.reason };
        }
        if (pingPongTerminal.status === 'completed') {
          this.emit('loop:completed', { loopRunId: state.id, signal: 'ping-pong', verifyOutput: '' });
        } else if (pingPongTerminal.status === 'completed-needs-review') {
          this.emit('loop:completed-needs-review', {
            loopRunId: state.id,
            reason: pingPongTerminal.reason,
            acceptedByOperator: false,
          });
        }
        // Other ping-pong terminals (needs-human-arbitration, reviewer-unreliable,
        // builder-unreliable, cost-exceeded, cap-reached) surface via terminate()'s
        // state-changed broadcast with their distinct status + reason.
        this.terminate(state, pingPongTerminal.status, pingPongTerminal.reason);
        return;
      }

      const reviewTerminalAction = await applyReviewDrivenTerminal({ state, iteration, stageMachine,
        terminal: reviewDrivenTerminal, capWrapUpActive: Boolean(activeCapIntent),
        emit: (event, payload) => this.emit(event, payload),
        terminate: (status, reason) => this.terminate(state, status, reason),
        pause: (reason) => this.pauseWithBlockedSignal(state, reason, { id: 'BLOCKED', verdict: 'CRITICAL', message: reason }),
        handleAuditBlocked: (finalAudit) => this.handleFinalAuditBlockedCompletion({ state, iteration, finalAudit, stageMachine, signal: 'self-declared' }),
      });
      if (reviewTerminalAction === 'terminal') return;
      if (reviewTerminalAction === 'continue') continue;

      // -- terminal: review-driven stall → clean stop --
      // review-driven loops are exempt from the structural no-progress *pause*
      // (their convergence looks like a stall to the detector). But a loop that
      // is NEITHER converging (no clean-review streak) NOR making production
      // changes, while the detector reports CRITICAL, is genuinely stuck
      // re-reviewing settled work. Without this guard it burns tokens until a
      // hard cap or the circuit breaker trips — surfacing as a misleading
      // `error` (see the one-more-floor 3h/$8 spin). Stop as a SUCCESSFUL
      // `completed-needs-review` so a human can glance, with a convergence note.
      // -- terminal: ledger-convergence stall (non-convergence backstop) --
      // The file-churn stall guard below resets whenever ANY production file
      // changes, so a loop that edits files every round but never CLOSES a
      // ledger item (an open-ended "continue remaining slices" bucket that
      // re-expands as fast as it drains, or a hardware/manual-gated item that
      // can never reach [x]) never trips it and spins to the iteration cap.
      // WS3: this check keys off known leaf TASKS failing to transition for N
      // iterations — resolving distinct leaves counts as progress even while
      // discoveries keep the raw open count flat (the old historical-minimum
      // measure read that as a stall). Terminal is a SUCCESSFUL
      // completed-needs-review so a human can glance and either finish the
      // bookkeeping or defer the open items.
      if (ledgerStalled && state.ledgerConvergence && activeCapIntent) {
        state.endEvidence = {
          ...state.endEvidence,
          secondaryLedgerStallIterations:
            state.ledgerConvergence.noMeaningfulTransitionIterations,
          secondaryLedgerStallLimit:
            state.config.completion.maxLedgerStallIterations,
        };
        logger.info('Cap wrap-up suppressed a secondary ledger-stall terminal', {
          loopRunId: state.id,
          cap: activeCapIntent.cap,
          stalledFor: state.ledgerConvergence.noMeaningfulTransitionIterations,
          limit: state.config.completion.maxLedgerStallIterations,
        });
      }
      if (ledgerStalled && state.ledgerConvergence && !activeCapIntent) {
        const tracker = state.ledgerConvergence;
        const openIds = unresolvedKnownTaskIds(tracker);
        const stalledFor = tracker.noMeaningfulTransitionIterations;
        const limit = state.config.completion.maxLedgerStallIterations;
        const idList = (ids: string[]): string =>
          ids.slice(0, 12).join(', ') + (ids.length > 12 ? `, … ${ids.length - 12} more` : '');
        const reason =
          `Review-driven loop stalled: no meaningful LOOP_TASKS.md task transition for ` +
          `${stalledFor} consecutive iteration(s) (limit ${limit}). ` +
          `Unchanged open leaf task(s): ${idList(openIds)}.` +
          (tracker.discoveredLeafIds.length > 0
            ? ` Discovered during the run: ${idList(tracker.discoveredLeafIds)}.`
            : '') +
          ` The loop is changing files each round but not closing ledger items — likely an ` +
          `open-ended or externally-gated item that can never reach [x]. Stopped for human ` +
          `review instead of spinning to a hard cap.`;
        if (!this.completionContext.hasConvergenceNote(state.id)) {
          this.completionContext.setConvergenceNote(
            state.id,
            `ledger stall: ${openIds.length} open, no meaningful transition for ${stalledFor} iters`,
          );
        }
        recordLoopLearningForState({
          state,
          status: 'no-progress',
          note: this.completionContext.getConvergenceNote(state.id),
          store: this.loopMemoryStore,
        });
        this.emit('loop:completed-needs-review', {
          loopRunId: state.id,
          reason,
          acceptedByOperator: false,
        });
        stageMergeHold(state, 'stalled');
        this.terminate(state, 'completed-needs-review', reason);
        return;
      }

      if (reviewDriven) {
        const madeProductionChange = ownProductionChanges(state, iteration).productionChanges.length > 0;
        const advancingConvergence = (state.consecutiveCleanReviewPasses ?? 0) > 0;
        if (
          evaluation.verdict === 'CRITICAL'
          && !ledgerMeaningfulTransition
          && !madeProductionChange
          && !advancingConvergence
          && isVerifiedNoChangeCompletionClaim(iteration)
        ) {
          const handled = await handleVerifiedNoChangeReviewDrivenCompletion({
            state,
            iteration,
            stageMachine,
            primary: evaluation.primary ?? evaluation.signals[0],
            handleBlockedCompletion: (args) => this.handleFinalAuditBlockedCompletion(args),
            emitCompletedNeedsReview: (payload) => this.emit('loop:completed-needs-review', payload),
            terminate: (target, status, reason) => this.terminate(target, status, reason),
          });
          if (handled === 'terminal') return;
          continue;
        }
        const stallDecision = evaluateReviewStall({
          critical: evaluation.verdict === 'CRITICAL',
          productionChangesObserved: madeProductionChange,
          ledgerMeaningfulTransition,
          cleanReviewConvergenceActive: advancingConvergence,
          consecutiveStallCount: state.reviewDrivenStallIterations ?? 0,
          limit: state.config.completion.maxStalledReviewIterations ?? 3,
          capWrapUpActive: Boolean(
            resolveCapWrapUpIntent(state, this.completionContext.getCapWrapUp(state.id)),
          ),
        });
        state.reviewDrivenStallIterations = stallDecision.nextCount;
        if (
          stallDecision.action === 'terminalize'
          && !ledgerMeaningfulTransition
          && !madeProductionChange
          && !advancingConvergence
        ) {
          const primary = evaluation.primary ?? evaluation.signals[0];
          const reason =
            `Review-driven loop stalled: ${state.reviewDrivenStallIterations} consecutive ` +
            `CRITICAL no-progress iterations with no production changes, meaningful ledger ` +
            `transition, or clean-review convergence` +
            (primary ? ` (${primary.message})` : '') +
            `. Stopped for human review instead of spinning to a cap / circuit breaker.`;
          if (!this.completionContext.hasConvergenceNote(state.id)) {
            this.completionContext.setConvergenceNote(
              state.id,
              `review-driven stall: ${primary?.message ?? 'no progress, no convergence'}`,
            );
          }
          recordLoopLearningForState({
            state,
            status: 'no-progress',
            note: this.completionContext.getConvergenceNote(state.id),
            store: this.loopMemoryStore,
          });
          this.emit('loop:completed-needs-review', {
            loopRunId: state.id,
            reason,
            acceptedByOperator: false,
          });
          stageMergeHold(state, 'stalled');
          this.terminate(state, 'completed-needs-review', reason);
          return;
        }
        if (stallDecision.action === 'increment' || stallDecision.action === 'suppress') {
          const limit = Math.max(1, state.config.completion.maxStalledReviewIterations ?? 3);
          logger.info('Review-driven stall accumulating', {
            loopRunId: state.id,
            seq,
            stall: state.reviewDrivenStallIterations,
            limit,
            policyReason: stallDecision.reason,
            signal: evaluation.primary?.message ?? evaluation.signals[0]?.message,
          });
        }
      }

      // -- terminal: completion --
      if (stopWithSignal) {
        if (state.terminalIntentPending?.kind === 'complete') {
          this.transitionTerminalIntent(state, state.terminalIntentPending, 'accepted', `completion accepted via ${stopWithSignal.id}`);
          state.terminalIntentPending = undefined;
        }
        this.emit('loop:completed', {
          loopRunId: state.id,
          signal: stopWithSignal.id,
          verifyOutput: excerpt(verifyOutputForEmit, 4096),
        });
        this.terminate(state, 'completed', `signal=${stopWithSignal.id}`);
        return;
      }

      const capIntent = resolveCapWrapUpIntent(
        state,
        this.completionContext.getCapWrapUp(state.id),
      );
      if (capIntent) {
        finishCapWrapUpTurn({
          state,
          intent: capIntent,
          extraEvidence: {
            capMeasurement: capIntent.measurement,
            capLimit: capIntent.limit,
            secondaryReviewStallCount: state.reviewDrivenStallIterations ?? 0,
          },
          emit: (eventName, payload) => this.emit(eventName, payload),
          terminate: (target, status, reason) => this.terminate(target, status, reason),
        });
        return;
      }

      // -- LF-7: completion-attempt budget exhausted → accept as needs-review --
      // Verify is passing every attempt; only the *_Completed.md rename gate is
      // unmet. Rather than oscillate to maxIterations or report a misleading
      // `cap-reached`, accept the work as a SUCCESSFUL `completed-needs-review`
      // terminal so a human can do the bookkeeping rename / glance.
      if (completionNeedsReviewReason) {
        if (state.terminalIntentPending?.kind === 'complete') {
          this.transitionTerminalIntent(state, state.terminalIntentPending, 'accepted', completionNeedsReviewReason);
          state.terminalIntentPending = undefined;
        }
        this.emit('loop:completed-needs-review', {
          loopRunId: state.id,
          reason: completionNeedsReviewReason,
          acceptedByOperator: false,
        });
        this.terminate(state, 'completed-needs-review', completionNeedsReviewReason);
        return;
      }

      const runAutoUnstickDecision = (): boolean => {
        const previousAutoUnstick = state.autoUnstick;
        const injected = runLoopAutoUnstick({
          state,
          seq,
          verdict: evaluation.verdict,
          signals: evaluation.signals,
          verifyPassed: iteration.verifyStatus === 'passed',
          getAttempts: () => this.completionContext.getAutoUnstickCount(state.id),
          setAttempts: (count) => this.completionContext.setAutoUnstickCount(state.id, count),
          emit: (eventName, payload) => this.emit(eventName, payload),
        });
        if (injected || previousAutoUnstick !== state.autoUnstick) {
          this.emit('loop:state-changed', { loopRunId: state.id, state: this.cloneStateForBroadcast(state) });
        }
        return injected;
      };
      const autoUnstickRecovered = evaluation.verdict === 'OK' || iteration.verifyStatus === 'passed';
      let autoUnstuck = autoUnstickRecovered ? runAutoUnstickDecision() : false;

      if (unconfirmedCompletion) {
        state.status = 'paused'; pauseLoopGlobalClock(state); // Waiting for a person is not working time.
        this.emit('loop:state-changed', { loopRunId: state.id, state: this.cloneStateForBroadcast(state) });
        // After the pause, so a screen never shows it as a rejected completion of a loop that is still running.
        this.emit('loop:claimed-done-but-failed', { loopRunId: state.id, ...unconfirmedCompletion });
        logger.info('Loop paused — completion requires operator review', { loopRunId: state.id });
        continue;
      }

      // -- post-iteration: critical no-progress → pause --
      // LF-7: a verified-done iteration (verify PASSED this iteration) must
      // never fall through to a no-progress pause. The loopfixex §12.1 failure
      // was "declare done + CRITICAL same iteration → pause forever". When
      // verify passes the loop is converging, not stuck; the rename-gate budget
      // above bounds any genuine oscillation. So only pause for no-progress
      // when this iteration did NOT pass verify.
      // Review-driven loops and cap wrap-up turns are exempt: both must be
      // allowed to reach their own terminal decision path instead of pausing.
      const suppressNoProgressForCapWrapUp = Boolean(
        this.completionContext.getCapWrapUp(state.id) && checkLoopHardCaps(state) !== null,
      );
      if (!autoUnstickRecovered) {
        autoUnstuck = runAutoUnstickDecision();
      }
      if (!autoUnstuck && !reviewDriven && !suppressNoProgressForCapWrapUp && evaluation.verdict === 'CRITICAL' && iteration.verifyStatus !== 'passed') {
        // -- LF-5: branch-and-select before pausing (opt-in, default off) --
        // When exploration is enabled and a cost cap is set, fan out candidate
        // iterations, verify + select the best, and adopt the winner instead of
        // pausing. Any failure / no-winner / disabled path returns adopted:false
        // and we fall through to the normal pause.
        const explorationCfg = state.config.exploration ?? defaultLoopExplorationConfig();
        if (explorationCfg.enabled) {
          const branchResult = await this.branchSelector({
            loopRunId: state.id,
            workspaceCwd: state.config.workspaceCwd,
            goal: state.config.initialPrompt,
            exploration: explorationCfg,
            caps: state.config.caps,
            spentTokens: state.totalTokens,
            spentCents: state.totalCostCents,
            prompt,
            provider: state.config.provider,
            verifyCommand: state.config.completion.verifyCommand,
            verifyTimeoutMs: state.config.completion.verifyTimeoutMs,
            iterationTimeoutMs: state.config.iterationTimeoutMs ?? DEFAULT_ITERATION_TIMEOUT_MS,
            phase4: state.config.phase4,
          }).catch((err) => {
            logger.warn('Branch-select threw; falling back to pause', {
              loopRunId: state.id,
              error: err instanceof Error ? err.message : String(err),
            });
            return { adopted: false, reason: 'branch-select threw', candidateCount: 0 } as Awaited<ReturnType<LoopBranchSelector>>;
          });
          this.emit('loop:branch-select', { loopRunId: state.id, seq, ...branchResult });
          logger.info('Loop branch-select outcome', {
            loopRunId: state.id,
            seq,
            adopted: branchResult.adopted,
            reason: branchResult.reason,
            candidates: branchResult.candidateCount,
          });
          if (branchResult.adopted) {
            // Winner adopted into the workspace — continue serially from it
            // instead of pausing for a human.
            await sleep(1500);
            continue;
          }
        }

        // -- LF-4: disposable plan — regenerate on stall before pausing --
        // RPI: "if the plan is wrong, throw it out; regeneration is one planning
        // loop, cheap vs. going in circles." Bounded so it can't loop forever.
        if (this.maybeRegeneratePlanOnStall(state, seq)) {
          await sleep(1500);
          continue;
        }

        // L6: name WHY the run is not converging, defer a leaf that has
        // outlasted every cheaper option, then pause. See the module for the
        // ordering rationale; the work is never dropped.
        pauseLoopForNoProgress({
          state,
          iteration,
          history,
          seq,
          nextTodo: ledgerSnapshot.nextTodo,
          primary: evaluation.primary ?? evaluation.signals[0],
          autoUnstickAttempts: this.completionContext.getAutoUnstickCount(state.id),
          convergenceNotes: this.completionContext.convergenceNotesForHelpers(),
          memoryStore: this.loopMemoryStore,
          emit: (eventName, payload) => this.emit(eventName, payload),
          cloneForBroadcast: () => this.cloneStateForBroadcast(state),
        });
        // loop continues after user resumes/cancels
      // L14: review-driven skips the gated no-progress pause, so after
      // auto-unstick's two attempts nothing stops the run before the cap.
      } else if (reviewDriven && !autoUnstuck && maybeParkReviewDrivenRun({
        state,
        seq,
        verdict: evaluation.verdict,
        // The signal auto-unstick ACTED on, not the detector's `primary` (A
        // always wins that order) — see resolveParkSignal.
        signal: resolveParkSignal(state, evaluation),
        autoUnstickAttempts: this.completionContext.getAutoUnstickCount(state.id),
        convergenceNotes: this.completionContext.convergenceNotesForHelpers(),
        memoryStore: this.loopMemoryStore,
        emit: (eventName, payload) => this.emit(eventName, payload),
        cloneForBroadcast: () => this.cloneStateForBroadcast(state),
      })) { /* parked — the operator can hint once and resume */
      } else if (!reviewDriven && evaluation.verdict === 'CRITICAL') {
        logger.info('Suppressed no-progress pause', {
          loopRunId: state.id,
          seq,
          reason: autoUnstuck
            ? 'auto-unstick'
            : suppressNoProgressForCapWrapUp
              ? 'cap-wrap-up'
              : 'verify-passed',
        });
      }

      // -- G3: next-objective planner (flag-gated, off by default) --
      // Only runs when the loop is still `running` (not paused/terminal) and
      // a planner is configured. The planner's output is injected as an
      // intervention for the next iteration. It can never produce a stop —
      // stop authority remains exclusively with evidence-resolver.
      const nextObjectivePlanner = this.nextObjectivePlanners.get(state.id);
      const planningCadence = state.config.nextObjectivePlanning?.enabled
        ? Math.max(1, state.config.nextObjectivePlanning.cadence)
        : 1;
      const shouldRunPlanner = nextObjectivePlanner
        && (state.config.nextObjectivePlanning?.enabled ? (seq + 1) % planningCadence === 0 : true);
      if (state.status === 'running' && !checkLoopHardCaps(state) && shouldRunPlanner) {
        try {
          const nextObj = await nextObjectivePlanner({
            lastOutput: childResult.output,
            originalGoal: state.config.initialPrompt,
            seq,
          });
          if (nextObj && typeof nextObj === 'string' && nextObj.trim()) {
            state.pendingInterventions.push(
              createLoopPendingInput(nextObj.trim(), { source: 'plan-regen' }),
            );
            logger.info('Next-objective planner injected focus', {
              loopRunId: state.id,
              seq,
              objectivePreview: nextObj.slice(0, 120),
            });
          }
        } catch (err) {
          logger.warn('Next-objective planner threw; skipping injection', {
            loopRunId: state.id,
            seq,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }

      await sleep(1500);
    }
  }

  private async evaluateReviewDrivenCompletion(
    state: LoopState,
    iteration: LoopIteration,
    fullOutput: string,
    stageMachine: LoopStageMachine,
    seq: number,
    stage: LoopStage,
  ): Promise<ReviewDrivenTerminal | null> {
    return evaluateReviewDrivenCompletionGate({
      state,
      iteration,
      fullOutput,
      stageMachine,
      seq,
      stage,
      completionDetector: this.completionDetector,
      // T30 / L2: review-driven verifies use the same recorded runner and the
      // same identical-tree replay port as the gated path.
      runRecordedVerify: (kind) => this.runRecordedVerify(state, iteration, kind),
      verifyReplay: this.verificationRunLedger.replayPortFor(state, 'verify'),
      runFreshEyesReviewGate: (signalId, reviewIteration, verifyOutput) => this.runFreshEyesReviewGate(state, signalId, reviewIteration, verifyOutput),
      classifyCleanReview: this.cleanReviewClassifier,
      emit: (eventName, payload) => this.emit(eventName, payload),
    });
  }

  private async evaluatePingPongCompletion(
    state: LoopState,
    iteration: LoopIteration,
    fullOutput: string,
    seq: number,
    stage: LoopStage,
  ): Promise<PingPongTerminal | null> {
    const reviewAbort = this.pingPongReviewAborts.create(state.id);
    try {
      return await evaluatePingPongCompletionGate({
        state,
        iteration,
        fullOutput,
        seq,
        stage,
        classifyCleanReview: this.cleanReviewClassifier,
        emit: (eventName, payload) => this.emit(eventName, payload),
        isCancelled: () => this.lifecycle.isCancelled(state.id) || isParkedLoopRuntimeState(state),
        signal: reviewAbort.signal,
        foldReviewerSpend: (tokens, costCents, exactCostCents, spendRecords, basis, spendBreakdown) => {
          foldPingPongSpend(state, seq, tokens, costCents, basis, exactCostCents, spendRecords, undefined, spendBreakdown);
        },
        reviewer: this.pingPongReviewer,
        resolveSubject: this.pingPongSubjectResolver,
        runVerify: async () => {
          const { final: v } = await runLoopVerify({
            runQuickVerify: () => this.runRecordedVerify(state, iteration, 'quick-verify'),
            runVerify: () => this.runRecordedVerify(state, iteration, 'verify'),
            runVerifyTwice: state.config.completion.runVerifyTwice === true,
            replay: this.verificationRunLedger.replayPortFor(state, 'verify'),
          });
          applyVerifyOutcomeToIteration(iteration, v);
          const verificationRuns = this.verificationRunLedger.listForLoop(state.id);
          const ledgerVerified = v.status !== 'passed' || state.config.completion.evidenceLedger !== true
            || verificationRuns === undefined || hasMatchingVerificationExecution({ verifyCommand: state.config.completion.verifyCommand, currentWorkHash: iteration.workHash, verifyWindowStartedAt: iteration.startedAt, verificationRuns });
          return { ok: v.status !== 'failed' && ledgerVerified, output: ledgerVerified ? v.output : 'Verification ledger has no matching current full verify execution.' };
        },
      });
    } finally {
      reviewAbort.cleanup();
    }
  }

  private async runFreshEyesReviewGate(
    state: LoopState,
    signalId: string,
    iteration: LoopIteration,
    verifyOutput: string,
  ): Promise<FreshEyesGateResult> {
    return runFreshEyesReviewGateHelper({
      state,
      signalId,
      iteration,
      verifyOutput,
      reviewer: this.freshEyesReviewer,
      emit: (eventName, payload) => this.emit(eventName, payload),
      setConvergenceNote: (note) => this.completionContext.setConvergenceNote(state.id, note),
      captureReviewLesson: (verdict) => captureReviewLessonForVerdict({
        loopRunId: state.id, workspaceCwd: state.config.workspaceCwd,
        goal: state.config.initialPrompt,
        kind: 'fresh-eyes',
        verdict,
      }),
    });
  }

  /**
   * F2 (#22): coordinator-enforced REVIEW→PLAN back-edge. See
   * `loop-review-backedge.ts` for the veto derivation and application.
   */
  private async enforceReviewBackEdge(
    state: LoopState,
    iteration: LoopIteration,
    stageMachine: LoopStageMachine,
    freshEyesGate: FreshEyesGateResult | null,
    seq: number,
  ): Promise<void> {
    await enforceReviewBackEdgeAction({
      state,
      iteration,
      stageMachine,
      freshEyesGate,
      seq,
      classifyCleanReview: this.cleanReviewClassifier,
      emit: (eventName, payload) => this.emit(eventName, payload),
      setConvergenceNote: (note) => this.completionContext.setConvergenceNote(state.id, note),
    });
  }

  // ============ Internal — child invocation (extensibility) ============

  private invokeChild(
    state: LoopState,
    prompt: string,
    routingPrompt: string,
    stage: LoopStage, promptSurface: LoopPromptSurface,
    forceContextReset = false,
  ): Promise<LoopChildResult> {
    const control = this.loopControls.get(state.id);
    return invokeLoopChildIteration({
      emitter: this,
      state,
      prompt,
      routingPrompt,
      stage, promptSurface,
      forceContextReset,
      downshiftModel: this.completionContext.getDownshiftModel(state.id),
      loopControlEnv: control ? buildLoopControlEnv(control) : undefined,
      idempotencyKey: state.inFlightIteration?.idempotencyKey
        ?? this.iterationIdempotencyKey(state.id, state.totalIterations),
      // D2 (#6): the cap wrap-up turn runs with new-work tools disabled where
      // the provider supports enforcement (bookkeeping tools stay available —
      // the directive requires LOOP_TASKS.md/NOTES.md updates).
      disableTools: this.completionContext.getCapWrapUp(state.id) !== undefined,
      // L4: advisory HUD phase. Recorded on state and broadcast; nothing
      // terminal reads it.
      onPhase: (phase) => {
        state.inferredPhase = phase;
        state.inferredPhaseAt = Date.now();
        this.emit('loop:phase-changed', { loopRunId: state.id, phase, at: state.inferredPhaseAt });
      },
    });
  }

  // ============ Internal — helpers ============

  /**
   * Pause the run on a structural BLOCKED condition (preflight gate, health
   * canary, provider outage): mark paused, seal the reason as the convergence
   * note, and broadcast the signal so the UI shows WHY rather than falling
   * through to a generic no-progress verdict.
   */
  private pauseWithBlockedSignal(
    state: LoopState,
    reason: string,
    signal: ProgressSignalEvidence,
    log?: { seq: number; cause: string },
  ): void {
    state.status = 'paused';
    if (!this.completionContext.hasConvergenceNote(state.id)) {
      this.completionContext.setConvergenceNote(state.id, reason);
    }
    this.emit('loop:paused-no-progress', { loopRunId: state.id, reason, signal });
    this.emit('loop:state-changed', { loopRunId: state.id, state: this.cloneStateForBroadcast(state) });
    if (log) logger.warn(`Loop paused — ${log.cause}`, { loopRunId: state.id, seq: log.seq, reason });
  }

  private iterationIdempotencyKey(loopRunId: string, seq: number): string {
    return `${loopRunId}:iteration:${seq}`;
  }

  private async runPreIterationHooks(
    state: LoopState,
    inFlightIteration: NonNullable<LoopState['inFlightIteration']>,
  ): Promise<void> {
    for (const hook of this.preIterationHooks) {
      try {
        await hook({ state, inFlightIteration });
      } catch (err) {
        logger.warn('Pre-iteration hook threw; aborting child invocation', {
          loopRunId: state.id,
          seq: inFlightIteration.seq,
          error: err instanceof Error ? err.message : String(err),
        });
        throw err;
      }
    }
  }

  private parkAttemptForReview(
    state: LoopState, seq: number, evidence: LoopInvocationAttemptEvidence, reason: string,
  ): 'stopped' | 'paused' {
    clearInFlightIteration(state, seq);
    return handleFailedAttempt({
      state, seq, evidence, reason,
      emit: (eventName, payload) => this.emit(eventName, payload),
      terminate: (status, fullReason) => this.terminate(state, status, fullReason),
      pause: (fullReason, signal) => this.pauseWithBlockedSignal(state, fullReason, signal),
    });
  }

  private async importTerminalIntentsForBoundary(
    state: LoopState,
    options: { maxIterationSeq: number; exactIterationSeq?: number; terminalEligible: boolean },
  ): Promise<void> {
    await importTerminalIntentsForBoundaryHelper({
      state,
      loopControl: this.loopControls.get(state.id),
      options,
      isTerminalStatus: (status) => isTerminalLoopRuntimeStatus(status),
      isCancelled: (loopRunId) => this.lifecycle.isCancelled(loopRunId),
      emit: (eventName, payload) => this.emit(eventName, payload),
      transitionTerminalIntent: (targetState, intent, status, reason) =>
        this.transitionTerminalIntent(targetState, intent, status, reason),
      rememberTerminalIntent: (targetState, intent) => this.rememberTerminalIntent(targetState, intent),
      handleWakeupIntent: (targetState, intent) => this.handleWakeupIntent(targetState, intent),
      persistHook: this.intentPersistHook,
    });
  }

  private rememberTerminalIntent(state: LoopState, intent: LoopTerminalIntent): void {
    rememberLoopTerminalIntent(state, intent);
  }

  private transitionTerminalIntent(
    state: LoopState,
    intent: LoopTerminalIntent,
    status: LoopTerminalIntent['status'],
    reason: string,
  ): LoopTerminalIntent {
    const updated = cloneIntentWithStatus(intent, status, reason);
    this.rememberTerminalIntent(state, updated);
    if (state.terminalIntentPending?.id === intent.id) {
      state.terminalIntentPending = updated;
    }
    if (status === 'rejected') {
      this.emit('loop:terminal-intent-rejected', { loopRunId: state.id, intent: updated, reason });
    }
    return updated;
  }

  private rejectPendingCompleteIntent(state: LoopState, reason: string): void {
    if (state.terminalIntentPending?.kind !== 'complete') return;
    this.transitionTerminalIntent(state, state.terminalIntentPending, 'rejected', reason);
    state.terminalIntentPending = undefined;
  }

  private rejectCompletionAttempt(state: LoopState, reason: string, intervention: string): void {
    this.rejectPendingCompleteIntent(state, reason);
    state.pendingInterventions.push(createLoopPendingInput(intervention));
    // Record the obstacle so a later hard-cap stop can explain why the loop
    // never converged (see describeCapReason).
    this.completionContext.setConvergenceNote(state.id, reason);
  }

  private handleWakeupIntent(state: LoopState, intent: LoopTerminalIntent): LoopTerminalIntent | undefined {
    return scheduleWakeupIntent({
      state,
      intent,
      scheduledWakeups: this.scheduledWakeups,
      transitionTerminalIntent: (targetState, targetIntent, status, reason) =>
        this.transitionTerminalIntent(targetState, targetIntent, status, reason),
      scheduleWakeupResume: (targetState, opts) =>
        this.providerLimitHandler.scheduleWakeupResume(targetState, opts),
      setConvergenceNote: (loopRunId, note) => this.completionContext.setConvergenceNote(loopRunId, note),
      cloneStateForBroadcast: (targetState) => this.cloneStateForBroadcast(targetState),
      emit: (eventName, payload) => this.emit(eventName, payload),
    });
  }

  private async handleFinalAuditBlockedCompletion(params: {
    state: LoopState;
    iteration: LoopIteration | undefined;
    finalAudit: LoopFinalAuditResult;
    stageMachine: LoopStageMachine;
    signal: string;
    operatorAccept?: boolean;
  }): Promise<'continue' | 'terminal'> {
    const result = await handleLoopFinalAuditBlockedCompletion({
      ...params,
      rejectPendingCompleteIntent: (state, reason) => this.rejectPendingCompleteIntent(state, reason),
      rejectCompletionAttempt: (state, reason, intervention) =>
        this.rejectCompletionAttempt(state, reason, intervention),
      setConvergenceNote: (loopRunId, note) => this.completionContext.setConvergenceNote(loopRunId, note),
      emitClaimedDoneButFailed: (payload) => this.emit('loop:claimed-done-but-failed', payload),
      emitCompletedNeedsReview: (payload) => this.emit('loop:completed-needs-review', payload),
      terminate: (state, status, reason) => this.terminate(state, status, reason),
    });
    if (result === 'continue') {
      this.emit('loop:state-changed', {
        loopRunId: params.state.id,
        state: this.cloneStateForBroadcast(params.state),
      });
    }
    return result;
  }

  private async pauseForBlockIntent(state: LoopState, intent: LoopTerminalIntent): Promise<void> {
    const loopControl = this.loopControls.get(state.id);
    await pauseForBlockIntentAction({
      state,
      intent,
      loopControlDir: loopControl?.controlDir,
      transitionTerminalIntent: (targetState, targetIntent, status, reason) =>
        this.transitionTerminalIntent(targetState, targetIntent, status, reason),
      setConvergenceNote: (loopRunId, note) => this.completionContext.setConvergenceNote(loopRunId, note),
      cloneStateForBroadcast: (targetState) => this.cloneStateForBroadcast(targetState),
      emit: (eventName, payload) => this.emit(eventName, payload),
    });
  }

  private async waitWhilePaused(loopRunId: string): Promise<void> {
    // already pause-emitted by the caller; just wait until resumed.
    await this.lifecycle.waitUntilResumed(loopRunId);
  }

  private terminate(state: LoopState, status: LoopState['status'], reason?: string): void {
    // Idempotent: if we're already in a terminal state we must not emit
    // duplicate cancelled/error events. Without this, a force-terminate from
    // `cancelLoop` followed by runLoop's own next-iter cancel check would
    // emit `loop:cancelled` twice and double-clean attachments.
    if (isTerminalLoopRuntimeState(state)) return;
    // Cancel any pending provider-limit auto-resume; this run is over.
    this.providerLimitHandler.clearResumeTimer(state.id);
    this.pingPongReviewAborts.abortTerminal(state.id, reason ?? status);
    this.scheduledWakeups.delete(state.id);
    // L2: replayable verify reds are per-run; a finished run keeps none.
    this.verificationRunLedger.clearReplayCache(state.id);
    state.status = status;
    state.inFlightIteration = undefined;
    state.endedAt = Date.now();
    state.endReason = reason ?? status;
    state.endEvidence = {
      // WS5: preserve evidence staged by the terminal decision (e.g. the
      // attempt-review pause records changed paths / observer failures here).
      ...state.endEvidence,
      lastIterationSeq: state.totalIterations - 1,
      terminalIntent: state.terminalIntentHistory?.at(-1),
    };
    // Capture the agent's OUTSTANDING.md (Needs human / Open questions) so the
    // human-gated work is persisted + surfaced instead of being lost in the
    // hidden per-run state dir. Best-effort; failures never block termination.
    captureLoopOutstanding(state);
    notifyLoopTerminal(state, status, reason); // N1
    // LF-6: distill a terminal learning BEFORE the convergence note is cleared.
    recordLoopLearningForState({
      state,
      status,
      note: this.completionContext.getConvergenceNote(state.id),
      store: this.loopMemoryStore,
    });
    // WS16: reinforce-on-use (fail-soft). LT-29x: fall back to the accepted
    // terminal intent's summary — convergenceNote is null on a clean success.
    creditSurfacedLessonUse(
      this.runtimeContexts.get(state.id)?.surfacedLessons,
      this.completionContext.getConvergenceNote(state.id) ?? state.terminalIntentHistory?.at(-1)?.summary,
    );
    const watcher = this.watchers.get(state.id);
    this.watchers.delete(state.id);
    this.runtimeContexts.delete(state.id);
    this.nextObjectivePlanners.delete(state.id);
    this.completionContext.clearRun(state.id);
    const loopControl = this.loopControls.get(state.id);
    this.loopControls.delete(state.id);
    if (status === 'cancelled') this.emit('loop:cancelled', { loopRunId: state.id });
    if (status === 'failed') this.emit('loop:failed', { loopRunId: state.id, reason: reason ?? 'failed' });
    if (status === 'error') this.emit('loop:error', { loopRunId: state.id, error: reason ?? 'unknown error' });
    this.emit('loop:state-changed', { loopRunId: state.id, state: this.cloneStateForBroadcast(state) });
    logger.info('Loop terminated', { loopRunId: state.id, status, reason });
    // Remove the files we wrote into the workspace (neither call throws); the terminal cleanup below waits for this.
    const fileCleanup = Promise.all([cleanupLoopAttachments(state.config.workspaceCwd, state.id), cleanupLoopControl(loopControl)]);
    // P2/P3: harvest uncommitted session output then reap the worktree.
    // Fire-and-forget (best-effort): worktree cleanup never blocks termination.
    const worktreeSessionId = this.lifecycle.takeWorktreeSession(state.id);
    cleanupLoopWorktreeAfterTerminate({
      state,
      status,
      worktreeSessionId,
      getTerminalCleanup: (loopRunId) => this.lifecycle.getTerminalCleanup(loopRunId),
      onTransition: () => {
        this.emit('loop:state-changed', {
          loopRunId: state.id,
          state: this.cloneStateForBroadcast(state),
          lifecycleOnly: true,
        });
      },
    });
    // A4: drop this run's evidence journal so the table stays compact. Evidence
    // is per-loop-run and only consumed within the run (contradiction
    // detection); a terminated run never resumes under the same id. Fail-soft.
    this.evidenceStore?.deleteForLoop(state.id);
    // FU-8: kick off terminal cleanup (watcher close, optional adapter teardown,
    // file removal) and remember the promise so `awaitTerminalCleanup` /
    // `cancelLoop` callers can wait for real shutdown before deleting the
    // workspace. Watcher close is load-bearing under FSEvents pressure —
    // leaving it fire-and-forget let `rmSync` hang in test teardown.
    const adapterCleanupHook = this.adapterCleanupHook;
    const loopRunId = state.id;
    const cleanupPromise = Promise.resolve()
      .then(async () => {
        if (watcher) {
          await watcher.stop();
        }
        if (adapterCleanupHook) {
          await adapterCleanupHook(loopRunId);
        }
      })
      .catch((err) => {
        logger.warn('Loop terminal cleanup threw', {
          loopRunId,
          error: err instanceof Error ? err.message : String(err),
        });
      })
      .then(async () => { await fileCleanup; })
      .finally(() => {
        this.lifecycle.clearTerminalCleanup(loopRunId, cleanupPromise);
      });
    this.lifecycle.setTerminalCleanup(loopRunId, cleanupPromise);
  }

  private maybeRegeneratePlanOnStall(state: LoopState, seq: number): boolean {
    return regenerateLoopPlanOnStall({
      state,
      seq,
      done: this.completionContext.getPlanRegenerationCount(state.id),
      setDone: (count) => this.completionContext.setPlanRegenerationCount(state.id, count),
      emit: (eventName, payload) => this.emit(eventName, payload),
    });
  }

  /** Deep-ish clone for safe broadcast — strips cycles and large arrays. */
  cloneStateForBroadcast(s: LoopState): LoopState {
    return cloneLoopStateForBroadcast(s);
  }
}

function hasToolRwLockConflict(iteration: LoopIteration): boolean {
  return iteration.errors.some((error) => error.bucket === 'tool-rw-lock-conflict');
}

export function getLoopCoordinator(): LoopCoordinator {
  return LoopCoordinator.getInstance();
}
