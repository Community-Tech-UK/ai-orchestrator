import { Injectable, inject } from '@angular/core';
import type {
  LoopActivityKind,
  LoopRunSummaryPayload,
  LoopStatePayload,
  LoopIterationPayload,
  VerificationRunPayload,
  LoopOutstandingItemPayload,
  LoopTerminalIntentPayload,
  LoopAnswerOutstandingPayload,
} from '@contracts/schemas/loop';
import type { AwayRecapPayload } from '@contracts/schemas/loop';
import { ElectronIpcService, type IpcResponse } from './electron-ipc.service';
import type { PersonInputOrigin } from '../../../../../shared/types/input-provenance.types';
import type { AnchorStatus, EvidenceClass, FindingAnchor } from '../../../../../shared/types/review-evidence';

/**
 * WS-A3: renderer-facing summary of a fresh-eyes finding. Mirrors the fields
 * of `FreshEyesFinding` (`src/main/orchestration/loop-fresh-eyes-reviewer.ts`)
 * that the UI actually needs to display; kept local (not imported from main)
 * rather than because the renderer needs less — N4 widened this to carry the
 * anchor, which was on the wire all along.
 * All fields beyond `title`/`severity` are optional and absence is normal —
 * older/degraded events simply carry fewer of them.
 */
/**
 * N3 — renderer-facing shape of `loop:branch-select`. Mirrors
 * `BranchSelectResult` (`src/main/orchestration/loop-branch-select.ts`) plus
 * the run/iteration identity the coordinator spreads alongside it.
 */
export interface LoopBranchSelectPayload {
  loopRunId: string;
  seq: number;
  adopted: boolean;
  reason: string;
  candidateCount: number;
  winnerId?: string;
  winnerProvider?: string;
  scores?: Record<string, number>;
  /** The whole round's spend, when any candidate reported a cost. */
  totalCostUsd?: number;
}

export interface FreshEyesFindingSummary {
  title: string;
  body?: string;
  severity?: string;
  file?: string;
  advisory?: boolean;
  anchorStatus?: AnchorStatus;
  evidenceClass?: EvidenceClass;
  /**
   * N4: the citation — quote plus best-effort file/line hints. This was always
   * on the wire (`loop-coordinator-completion-gates.ts` emits the findings
   * unfiltered); only this declaration was narrower than the payload.
   */
  anchor?: FindingAnchor;
  /** Set only on a finding demoted from blocking to advisory (WS-A3). */
  demotedReason?: string;
}

/**
 * WS-B9: renderer-facing per-angle reviewer coverage summary for one
 * fresh-eyes review attempt. Mirrors `LoopReviewAngleCoverageEntry`
 * (`src/main/orchestration/review-coverage.ts`); kept local for the same
 * "renderer doesn't need main-only detail" reason as
 * {@link FreshEyesFindingSummary}.
 */
export interface ReviewAngleCoverageSummary {
  angle: string;
  reviewerProvider?: string;
  model?: string;
  status: 'used' | 'cached' | 'skipped' | 'failed' | 'parse_failed';
  activationReason?: string;
  findingCount: number;
  required: boolean;
}

/**
 * The verify command detected for a workspace. `scope` mirrors
 * `InferredVerifyScope` in `src/main/orchestration/loop-verify-command.ts`:
 * only a non-`ancestor` verifier is auto-adopted at loop start, because an
 * ancestor's suite belongs to an enclosing project the loop was not aimed at.
 */
export interface InferredVerifyPayload {
  command: string;
  source: string;
  scope: 'workspace' | 'descendant' | 'ancestor';
}

export type LoopOutstandingStatus = 'open' | 'resolved' | 'dismissed';
export interface LoopOutstandingQuery {
  chatId?: string;
  workspaceCwd?: string;
  status?: LoopOutstandingStatus | 'all';
  limit?: number;
}

export interface LoopActivityPayload {
  loopRunId: string;
  seq: number;
  stage: string;
  // LT-021: derived from the contract, never re-declared — a hand-copied union
  // here is how the boundary schema drifted and dropped 8 of the 11 kinds.
  kind: LoopActivityKind;
  message: string;
  timestamp: number;
  detail?: Record<string, unknown>;
}

export interface LoopControlResult {
  ok: boolean;
  state?: LoopStatePayload | null;
}

export type LoopPendingInputKind = 'steer' | 'queue' | 'follow-up';
export type LoopQueueDrainMode = 'all' | 'one-at-a-time';

export interface LoopSteeringDowngradedPayload {
  loopRunId: string;
  requestedKind: 'steer';
  effectiveKind: 'queue';
  reason: string;
}

export interface LoopFollowUpDrainedPayload {
  loopRunId: string;
  seq: number;
  count: number;
  remaining: number;
}

export interface LoopStartConfigInput {
  initialPrompt: string;
  /** Optional continuation directive used on iterations 1+. If omitted,
   *  the runtime re-uses `initialPrompt` for every iteration. */
  iterationPrompt?: string;
  workspaceCwd: string;
  planFile?: string;
  provider?: 'claude' | 'codex' | 'antigravity' | 'copilot' | 'cursor' | 'grok' | 'opencode';
  contextStrategy?: 'fresh-child' | 'hybrid' | 'same-session';
  /** WS6: per-iteration agentic turn cap (`null` = provider default). */
  maxTurnsPerIteration?: number | null;
  /** Fable WS6: named loop recipe pack for the per-stage work prompts. */
  loopRecipe?: string;
  /** WS7 Phase A: opt-in provider failover for this run. */
  failover?: {
    enabled: boolean;
    providers: ('claude' | 'codex' | 'antigravity' | 'copilot' | 'cursor' | 'grok' | 'opencode')[];
    maxSwitches: number;
  };
  caps?: Partial<{
    maxIterations: number | null;
    maxWallTimeMs: number;
    maxTokens: number | null;
    maxCostCents: number | null;
  }>;
  completion?: Partial<{
    mode: 'review-driven' | 'gated';
    requiredCleanReviewPasses: number;
    noOutstandingPhrase: string;
    completedFilenamePattern: string;
    donePromiseRegex: string;
    doneSentinelFile: string;
    verifyCommand: string;
    quickVerifyCommand: string;
    quickVerifyTimeoutMs: number;
    allowOperatorReviewedCompletion: boolean;
    verifyTimeoutMs: number;
    runVerifyTwice: boolean;
    requireCompletedFileRename: boolean;
    crossModelReview: {
      enabled: boolean;
      reviewers?: string[];
      blockingSeverities: ('critical' | 'high' | 'medium' | 'low')[];
      timeoutSeconds: number;
      reviewDepth: 'structured' | 'tiered';
      pingPong?: {
        enabled: boolean;
        reviewerProvider?: 'auto' | 'claude' | 'codex' | 'antigravity' | 'copilot' | 'cursor' | 'grok' | 'opencode';
        subject?: 'auto' | 'plan' | 'impl';
        maxRounds?: number;
        freshReviewerEachRound?: boolean;
      };
    };
  }>;
  /**
   * Progress-detector thresholds. Optional; if omitted, the main process
   * applies the canonical defaults from `defaultLoopConfig()`. When set,
   * Zod requires the full strict shape (matching `LoopProgressThresholds`)
   * so the renderer should spread the canonical defaults and override only
   * what it actually changes.
   */
  progressThresholds?: {
    identicalHashWarnConsecutive: number;
    identicalHashCriticalConsecutive: number;
    identicalHashCriticalWindow: number;
    similarityWarnMean: number;
    similarityCriticalMean: number;
    stageWarnIterations: { PLAN: number; REVIEW: number; IMPLEMENT: number };
    stageCriticalIterations: { PLAN: number; REVIEW: number; IMPLEMENT: number };
    errorRepeatWarnInWindow: number;
    errorRepeatCriticalInWindow: number;
    tokensWithoutProgressWarn: number;
    tokensWithoutProgressCritical: number;
    pauseOnTokenBurn: boolean;
    toolRepeatWarnPerIteration: number;
    toolRepeatCriticalPerIteration: number;
    identicalToolCallConsecutiveCritical: number;
    idempotentReadRepeatWarn: number;
    testStagnationWarnIterations: number;
    testStagnationCriticalIterations: number;
    churnRatioWarn: number;
    churnRatioCritical: number;
    warnEscalationWindow: number;
    warnEscalationCount: number;
  };
  semanticProgress?: {
    enabled: boolean;
    cadence: number;
    confidenceFloor: number;
  };
  exploration?: {
    enabled: boolean;
    fanout: number;
    crossModel: boolean;
    selector: 'verify' | 'verify+listwise';
  };
  nextObjectivePlanning?: {
    enabled: boolean;
    cadence: number;
  };
  audit?: {
    finalAuditMode: 'off' | 'observe' | 'gate';
    preflightMode: 'off' | 'record' | 'block';
    planPacketMode: 'off' | 'prompted';
    cleanlinessScan: boolean;
  };
  initialStage?: 'PLAN' | 'REVIEW' | 'IMPLEMENT';
  allowDestructiveOps?: boolean;
  /** Run in an AIO-owned per-loop worktree (interactive default: true). */
  isolateLoopWorkspaces?: boolean;
  /** Harvest, integrate, and promote the managed branch on terminal success. */
  autoIntegrateWorktree?: boolean;
  /** Wall-clock cap per iteration (ms). */
  iterationTimeoutMs?: number;
  /** Stream-idle threshold per iteration (ms). */
  streamIdleTimeoutMs?: number;
  /** LF-1: context discipline (recycle the same-session adapter on long runs). */
  context?: {
    compaction: { enabled: boolean; resetAtUtilization: number; clearToolResults: boolean };
  };
  /** LF-4: disposable-plan behaviour (regenerate the plan on stall). */
  plan?: { regenerateOnStall: boolean };
}

@Injectable({ providedIn: 'root' })
export class LoopIpcService {
  private base = inject(ElectronIpcService);

  private get api() {
    return this.base.getApi();
  }

  private get ngZone() {
    return this.base.getNgZone();
  }

  /** Fable WS6: list available loop recipe packs for the config picker. */
  async listRecipes(): Promise<IpcResponse<{
    recipes: { name: string; description: string; source: 'built-in' | 'user'; verifyCommandSuggestions: string[] }[];
    diagnostics: { recipe: string; kind: string; detail: string }[];
  }>> {
    const api = this.base.getApi() as unknown as { loopListRecipes?: () => Promise<unknown> } | null;
    if (!api?.loopListRecipes) {
      return { success: false, error: { message: 'Not in Electron' } } as never;
    }
    return (await api.loopListRecipes()) as never;
  }

  async start(
    chatId: string,
    config: LoopStartConfigInput,
    attachments?: { name: string; data: Uint8Array }[],
    origin?: PersonInputOrigin,
  ): Promise<IpcResponse<{ state: LoopStatePayload }>> {
    const api = this.api;
    if (!api) return notInElectron();
    if (typeof api.loopStart !== 'function') {
      return {
        success: false,
        error: {
          message: 'Loop IPC bridge is unavailable. Reload the app and try again.',
        },
      };
    }
    return api.loopStart(chatId, config, attachments, origin) as Promise<IpcResponse<{ state: LoopStatePayload }>>;
  }

  async pause(loopRunId: string): Promise<IpcResponse<LoopControlResult>> {
    if (!this.api) return notInElectron();
    return this.api.loopPause(loopRunId) as Promise<IpcResponse<LoopControlResult>>;
  }

  async resume(loopRunId: string): Promise<IpcResponse<LoopControlResult>> {
    if (!this.api) return notInElectron();
    return this.api.loopResume(loopRunId) as Promise<IpcResponse<LoopControlResult>>;
  }

  async intervene(
    loopRunId: string,
    message: string,
    kind?: LoopPendingInputKind,
    drainMode?: LoopQueueDrainMode,
    origin?: PersonInputOrigin,
  ): Promise<IpcResponse<LoopControlResult>> {
    if (!this.api) return notInElectron();
    return this.api.loopIntervene(loopRunId, message, kind, drainMode, origin) as Promise<IpcResponse<LoopControlResult>>;
  }

  async cancel(loopRunId: string): Promise<IpcResponse<LoopControlResult>> {
    if (!this.api) return notInElectron();
    return this.api.loopCancel(loopRunId) as Promise<IpcResponse<LoopControlResult>>;
  }

  /** Ping-pong operator control: skip the next reviewer round. */
  async pingPongSkipRound(loopRunId: string): Promise<IpcResponse<LoopControlResult>> {
    if (!this.api) return notInElectron();
    return this.api.loopPingPongSkipRound(loopRunId) as Promise<IpcResponse<LoopControlResult>>;
  }

  /** Ping-pong operator control: force human arbitration. */
  async pingPongForceArbitration(loopRunId: string): Promise<IpcResponse<LoopControlResult>> {
    if (!this.api) return notInElectron();
    return this.api.loopPingPongForceArbitration(loopRunId) as Promise<IpcResponse<LoopControlResult>>;
  }

  /** LF-7: operator accepts a paused, done-but-ungated run. */
  async acceptCompletion(loopRunId: string): Promise<IpcResponse<LoopControlResult>> {
    if (!this.api) return notInElectron();
    const fn = (this.api as unknown as {
      loopAcceptCompletion?: (id: string) => Promise<IpcResponse<LoopControlResult>>;
    }).loopAcceptCompletion;
    if (typeof fn !== 'function') {
      return { success: false, error: { message: 'Accept-completion IPC bridge unavailable. Reload the app.' } };
    }
    return fn(loopRunId);
  }

  /**
   * 4a change 3: report the loop the HUD shows (or null when none is on
   * screen), so a pause notice is suppressed only while that loop is visible.
   * Fire-and-forget: the report is advisory and must never disturb the UI.
   */
  reportViewFocus(loopRunId: string | null): void {
    const fn = (this.api as unknown as {
      loopReportViewFocus?: (id: string | null) => Promise<IpcResponse>;
    } | null)?.loopReportViewFocus;
    if (typeof fn !== 'function') return;
    void fn(loopRunId).catch(() => { /* best-effort view report */ });
  }

  async getState(loopRunId: string): Promise<IpcResponse<{ state: LoopStatePayload | null; summary?: LoopRunSummaryPayload | null; source: 'live' | 'store' }>> {
    if (!this.api) return notInElectron();
    return this.api.loopGetState(loopRunId) as Promise<IpcResponse<{ state: LoopStatePayload | null; summary?: LoopRunSummaryPayload | null; source: 'live' | 'store' }>>;
  }

  async listRunsForChat(chatId: string, limit?: number): Promise<IpcResponse<{ runs: LoopRunSummaryPayload[] }>> {
    if (!this.api) return notInElectron();
    return this.api.loopListRunsForChat(chatId, limit) as Promise<IpcResponse<{ runs: LoopRunSummaryPayload[] }>>;
  }

  /** Bounded, newest-first recent loop runs across all chats (defaults to 100,
   *  caps at 200 server-side). Powers the Workboard's global loop read model. */
  async listRuns(limit = 100): Promise<IpcResponse<{ runs: LoopRunSummaryPayload[] }>> {
    if (!this.api) return notInElectron();
    const fn = (this.api as unknown as {
      loopListRuns?: (limit?: number) => Promise<IpcResponse<{ runs: LoopRunSummaryPayload[] }>>;
    }).loopListRuns;
    if (typeof fn !== 'function') {
      return { success: false, error: { message: 'list-runs bridge unavailable. Reload the app.' } };
    }
    return fn(limit);
  }

  /**
   * N12: runs that ended after `awaySince`, summarised. Guarded the same way as
   * `listRuns` — an older preload has no bridge, and a missing bridge must read
   * as "unavailable, reload" rather than a silent empty recap.
   */
  async getAwayRecap(awaySince: number): Promise<IpcResponse<{ recap: AwayRecapPayload | null }>> {
    if (!this.api) return notInElectron();
    const fn = (this.api as unknown as {
      loopGetAwayRecap?: (since: number) => Promise<IpcResponse<{ recap: AwayRecapPayload | null }>>;
    }).loopGetAwayRecap;
    if (typeof fn !== 'function') {
      return { success: false, error: { message: 'away-recap bridge unavailable. Reload the app.' } };
    }
    return fn(awaySince);
  }

  /** Mark a run's blocked managed worktree resolved by hand. Deletes nothing. */
  async resolveBlockedWorktree(loopRunId: string): Promise<IpcResponse> {
    if (!this.api) return notInElectron();
    const fn = (this.api as unknown as {
      loopResolveBlockedWorktree?: (id: string) => Promise<IpcResponse>;
    }).loopResolveBlockedWorktree;
    if (typeof fn !== 'function') {
      return { success: false, error: { message: 'resolve-worktree bridge unavailable. Reload the app.' } };
    }
    return fn(loopRunId);
  }

  async getIterations(loopRunId: string, fromSeq?: number, toSeq?: number): Promise<IpcResponse<{ iterations: LoopIterationPayload[] }>> {
    if (!this.api) return notInElectron();
    return this.api.loopGetIterations(loopRunId, fromSeq, toSeq) as Promise<IpcResponse<{ iterations: LoopIterationPayload[] }>>;
  }

  /** Read only the durable execution fields required by loop history UI. */
  async listVerificationRuns(params: { loopRunId?: string; instanceId?: string }): Promise<IpcResponse<{ runs: VerificationRunPayload[] }>> {
    if (!this.api) return notInElectron();
    const fn = (this.api as unknown as {
      verificationRunsList?: (query: { loopRunId?: string; instanceId?: string }) => Promise<IpcResponse<{ runs: VerificationRunPayload[] }>>;
    }).verificationRunsList;
    if (typeof fn !== 'function') {
      return { success: false, error: { message: 'verification-run history bridge unavailable. Reload the app.' } };
    }
    return fn(params);
  }

  /** LF-3a: preview the auto-inferred verify command for a workspace. */
  async inferVerify(workspaceCwd: string): Promise<IpcResponse<{ inferred: InferredVerifyPayload | null }>> {
    if (!this.api) return notInElectron();
    const fn = (this.api as unknown as {
      loopInferVerify?: (cwd: string) => Promise<IpcResponse<{ inferred: InferredVerifyPayload | null }>>;
    }).loopInferVerify;
    if (typeof fn !== 'function') {
      return { success: false, error: { message: 'infer-verify bridge unavailable' } };
    }
    return fn(workspaceCwd);
  }

  /** List outstanding items, optionally scoped to a session and/or workspace. */
  async listOutstanding(params: LoopOutstandingQuery = {}): Promise<IpcResponse<{ items: LoopOutstandingItemPayload[] }>> {
    if (!this.api) return notInElectron();
    const fn = (this.api as unknown as {
      loopListOutstanding?: (p: LoopOutstandingQuery) => Promise<IpcResponse<{ items: LoopOutstandingItemPayload[] }>>;
    }).loopListOutstanding;
    if (typeof fn !== 'function') {
      return { success: false, error: { message: 'list-outstanding bridge unavailable' } };
    }
    return fn(params);
  }

  /** Set one outstanding item's resolution status, optionally persisting the
   *  human's answer/decision in the same call. `response` undefined leaves any
   *  existing answer untouched; '' clears it. */
  async setOutstandingStatus(
    id: string,
    status: LoopOutstandingStatus,
    response?: string,
  ): Promise<IpcResponse<{ ok: boolean }>> {
    if (!this.api) return notInElectron();
    const fn = (this.api as unknown as {
      loopSetOutstandingStatus?: (
        id: string,
        status: LoopOutstandingStatus,
        response?: string,
      ) => Promise<IpcResponse<{ ok: boolean }>>;
    }).loopSetOutstandingStatus;
    if (typeof fn !== 'function') {
      return { success: false, error: { message: 'set-outstanding-status bridge unavailable' } };
    }
    return fn(id, status, response);
  }

  async answerOutstanding(payload: LoopAnswerOutstandingPayload): Promise<IpcResponse<{ ok: boolean; delivery: 'sent-to-loop' | 'saved-for-resume' | 'recorded' }>> {
    if (!this.api) return notInElectron();
    return this.api.loopAnswerOutstanding(payload) as Promise<IpcResponse<{ ok: boolean; delivery: 'sent-to-loop' | 'saved-for-resume' | 'recorded' }>>;
  }

  /** Export open outstanding items to a consolidated OUTSTANDING.md. */
  async exportOutstanding(
    workspaceCwd: string,
    destPath?: string,
    chatId?: string,
  ): Promise<IpcResponse<{ path: string; itemCount: number }>> {
    if (!this.api) return notInElectron();
    const fn = (this.api as unknown as {
      loopExportOutstanding?: (
        cwd: string,
        dest?: string,
        chatId?: string,
      ) => Promise<IpcResponse<{ path: string; itemCount: number }>>;
    }).loopExportOutstanding;
    if (typeof fn !== 'function') {
      return { success: false, error: { message: 'export-outstanding bridge unavailable' } };
    }
    return fn(workspaceCwd, destPath, chatId);
  }

  /** Start a fresh loop run that applies the saved answers on the open
   *  outstanding items for a scope (reusing the source run's config). */
  async resumeWithAnswers(
    chatId: string,
    workspaceCwd: string,
    loopRunId?: string,
  ): Promise<IpcResponse<{ state: LoopStatePayload; resumedFromRunId: string; appliedCount: number }>> {
    if (!this.api) return notInElectron();
    const fn = (this.api as unknown as {
      loopResumeWithAnswers?: (
        chatId: string,
        workspaceCwd: string,
        loopRunId?: string,
      ) => Promise<IpcResponse<{ state: LoopStatePayload; resumedFromRunId: string; appliedCount: number }>>;
    }).loopResumeWithAnswers;
    if (typeof fn !== 'function') {
      return { success: false, error: { message: 'resume-with-answers bridge unavailable' } };
    }
    return fn(chatId, workspaceCwd, loopRunId);
  }

  onStateChanged(cb: (data: { loopRunId: string; state: LoopStatePayload }) => void): () => void {
    if (!this.api) return () => { /* noop */ };
    return this.api.onLoopStateChanged((payload) => {
      this.ngZone.run(() => cb(payload as { loopRunId: string; state: LoopStatePayload }));
    });
  }
  /** Fires when outstanding items are persisted or change status. */
  onOutstandingChanged(cb: (data: { loopRunId?: string; chatId?: string; workspaceCwd?: string; itemId?: string }) => void): () => void {
    if (!this.api) return () => { /* noop */ };
    const subscribe = (this.api as unknown as {
      onLoopOutstandingChanged?: (cb: (p: unknown) => void) => () => void;
    }).onLoopOutstandingChanged;
    if (typeof subscribe !== 'function') return () => { /* noop */ };
    return subscribe((p) => this.ngZone.run(() => cb(p as { loopRunId?: string; chatId?: string; workspaceCwd?: string; itemId?: string })));
  }
  onIterationStarted(cb: (data: { loopRunId: string; seq: number; stage: string }) => void): () => void {
    if (!this.api) return () => { /* noop */ };
    return this.api.onLoopIterationStarted((p) => this.ngZone.run(() => cb(p as { loopRunId: string; seq: number; stage: string })));
  }
  onActivity(cb: (data: LoopActivityPayload) => void): () => void {
    if (!this.api) return () => { /* noop */ };
    const subscribe = (this.api as unknown as { onLoopActivity?: (cb: (p: unknown) => void) => () => void }).onLoopActivity;
    if (typeof subscribe !== 'function') return () => { /* noop */ };
    return subscribe((p) => this.ngZone.run(() => cb(p as LoopActivityPayload)));
  }
  onIterationComplete(cb: (data: { loopRunId: string; seq: number; verdict: string }) => void): () => void {
    if (!this.api) return () => { /* noop */ };
    return this.api.onLoopIterationComplete((p) => this.ngZone.run(() => cb(p as { loopRunId: string; seq: number; verdict: string })));
  }
  onPausedNoProgress(cb: (data: {
    loopRunId: string;
    signal: { id: string; message: string; verdict: string };
    nonConvergence?: { reason: string; message: string; seq: number };
    autoUnstickExhausted?: boolean;
  }) => void): () => void {
    if (!this.api) return () => { /* noop */ };
    return this.api.onLoopPausedNoProgress((p) => this.ngZone.run(() => cb(p as { loopRunId: string; signal: { id: string; message: string; verdict: string } })));
  }
  onClaimedDoneButFailed(cb: (data: { loopRunId: string; signal: string; failure: string }) => void): () => void {
    if (!this.api) return () => { /* noop */ };
    return this.api.onLoopClaimedDoneButFailed((p) => this.ngZone.run(() => cb(p as { loopRunId: string; signal: string; failure: string })));
  }
  onTerminalIntentRecorded(cb: (data: { loopRunId: string; intent: LoopTerminalIntentPayload }) => void): () => void {
    if (!this.api) return () => { /* noop */ };
    return this.api.onLoopTerminalIntentRecorded((p) => this.ngZone.run(() => cb(p as { loopRunId: string; intent: LoopTerminalIntentPayload })));
  }
  onTerminalIntentRejected(cb: (data: { loopRunId: string; intent: LoopTerminalIntentPayload; reason: string }) => void): () => void {
    if (!this.api) return () => { /* noop */ };
    return this.api.onLoopTerminalIntentRejected((p) => this.ngZone.run(() => cb(p as { loopRunId: string; intent: LoopTerminalIntentPayload; reason: string })));
  }
  onFreshEyesReviewStarted(cb: (data: { loopRunId: string; signal: string }) => void): () => void {
    if (!this.api) return () => { /* noop */ };
    return this.api.onLoopFreshEyesReviewStarted((p) => this.ngZone.run(() => cb(p as { loopRunId: string; signal: string })));
  }
  onFreshEyesReviewPassed(cb: (data: { loopRunId: string; signal: string; reviewersUsed: string[]; nonBlockingFindings: number; summary?: string; infrastructureError?: string; demotedFindings?: FreshEyesFindingSummary[]; advisoryFindings?: FreshEyesFindingSummary[]; coverage?: ReviewAngleCoverageSummary[]; instantAllow?: boolean }) => void): () => void {
    if (!this.api) return () => { /* noop */ };
    return this.api.onLoopFreshEyesReviewPassed((p) => this.ngZone.run(() => cb(p as { loopRunId: string; signal: string; reviewersUsed: string[]; nonBlockingFindings: number; summary?: string; infrastructureError?: string; demotedFindings?: FreshEyesFindingSummary[]; advisoryFindings?: FreshEyesFindingSummary[]; coverage?: ReviewAngleCoverageSummary[]; instantAllow?: boolean })));
  }
  onFreshEyesReviewFailed(cb: (data: { loopRunId: string; signal: string; error: string; coverage?: ReviewAngleCoverageSummary[] }) => void): () => void {
    if (!this.api) return () => { /* noop */ };
    return this.api.onLoopFreshEyesReviewFailed((p) => this.ngZone.run(() => cb(p as { loopRunId: string; signal: string; error: string; coverage?: ReviewAngleCoverageSummary[] })));
  }
  onFreshEyesReviewBlocked(cb: (data: { loopRunId: string; signal: string; reviewersUsed: string[]; blockingFindings: FreshEyesFindingSummary[]; summary?: string; demotedFindings?: FreshEyesFindingSummary[]; coverage?: ReviewAngleCoverageSummary[] }) => void): () => void {
    if (!this.api) return () => { /* noop */ };
    return this.api.onLoopFreshEyesReviewBlocked((p) => this.ngZone.run(() => cb(p as { loopRunId: string; signal: string; reviewersUsed: string[]; blockingFindings: FreshEyesFindingSummary[]; summary?: string; demotedFindings?: FreshEyesFindingSummary[]; coverage?: ReviewAngleCoverageSummary[] })));
  }
  /**
   * N3 — a branch-and-select fan-out round.
   *
   * Optional-subscribe like its siblings: an older preload has no such method,
   * and the renderer must degrade to "no card" rather than throwing.
   */
  onBranchSelect(cb: (data: LoopBranchSelectPayload) => void): () => void {
    if (!this.api) return () => { /* noop */ };
    const subscribe = (this.api as unknown as {
      onLoopBranchSelect?: (cb: (p: unknown) => void) => () => void;
    }).onLoopBranchSelect;
    if (typeof subscribe !== 'function') return () => { /* noop */ };
    return subscribe((p) => this.ngZone.run(() => cb(p as LoopBranchSelectPayload)));
  }
  onSteeringDowngraded(cb: (data: LoopSteeringDowngradedPayload) => void): () => void {
    if (!this.api) return () => { /* noop */ };
    const subscribe = (this.api as unknown as {
      onLoopSteeringDowngraded?: (cb: (p: unknown) => void) => () => void;
    }).onLoopSteeringDowngraded;
    if (typeof subscribe !== 'function') return () => { /* noop */ };
    return subscribe((p) => this.ngZone.run(() => cb(p as LoopSteeringDowngradedPayload)));
  }
  onFollowUpDrained(cb: (data: LoopFollowUpDrainedPayload) => void): () => void {
    if (!this.api) return () => { /* noop */ };
    const subscribe = (this.api as unknown as {
      onLoopFollowUpDrained?: (cb: (p: unknown) => void) => () => void;
    }).onLoopFollowUpDrained;
    if (typeof subscribe !== 'function') return () => { /* noop */ };
    return subscribe((p) => this.ngZone.run(() => cb(p as LoopFollowUpDrainedPayload)));
  }
  onCompleted(cb: (data: { loopRunId: string; signal: string; verifyOutput: string; acceptedByOperator?: boolean }) => void): () => void {
    if (!this.api) return () => { /* noop */ };
    return this.api.onLoopCompleted((p) => this.ngZone.run(() => cb(p as { loopRunId: string; signal: string; verifyOutput: string; acceptedByOperator?: boolean })));
  }
  /** LF-7: terminal "done, needs a human glance" event. */
  onCompletedNeedsReview(cb: (data: { loopRunId: string; reason: string; acceptedByOperator: boolean }) => void): () => void {
    if (!this.api) return () => { /* noop */ };
    const subscribe = (this.api as unknown as {
      onLoopCompletedNeedsReview?: (cb: (p: unknown) => void) => () => void;
    }).onLoopCompletedNeedsReview;
    if (typeof subscribe !== 'function') return () => { /* noop */ };
    return subscribe((p) => this.ngZone.run(() => cb(p as { loopRunId: string; reason: string; acceptedByOperator: boolean })));
  }
  onFailed(cb: (data: { loopRunId: string; reason: string }) => void): () => void {
    if (!this.api) return () => { /* noop */ };
    return this.api.onLoopFailed((p) => this.ngZone.run(() => cb(p as { loopRunId: string; reason: string })));
  }
  onCapReached(cb: (data: { loopRunId: string; cap: string }) => void): () => void {
    if (!this.api) return () => { /* noop */ };
    return this.api.onLoopCapReached((p) => this.ngZone.run(() => cb(p as { loopRunId: string; cap: string })));
  }
  onProviderLimit(
    cb: (data: {
      loopRunId: string;
      reason: string;
      source: 'quota' | 'notice';
      action: string;
      windowId?: string;
      resumeAt: number | null;
      willResume: boolean;
    }) => void,
  ): () => void {
    if (!this.api) return () => { /* noop */ };
    return this.api.onLoopProviderLimit((p) =>
      this.ngZone.run(() =>
        cb(
          p as {
            loopRunId: string;
            reason: string;
            source: 'quota' | 'notice';
            action: string;
            windowId?: string;
            resumeAt: number | null;
            willResume: boolean;
          },
        ),
      ),
    );
  }
  onCancelled(cb: (data: { loopRunId: string }) => void): () => void {
    if (!this.api) return () => { /* noop */ };
    return this.api.onLoopCancelled((p) => this.ngZone.run(() => cb(p as { loopRunId: string })));
  }
  onError(cb: (data: { loopRunId: string; error: string }) => void): () => void {
    if (!this.api) return () => { /* noop */ };
    return this.api.onLoopError((p) => this.ngZone.run(() => cb(p as { loopRunId: string; error: string })));
  }
}

function notInElectron<T>(): IpcResponse<T> {
  return { success: false, error: { message: 'Not in Electron' } };
}
