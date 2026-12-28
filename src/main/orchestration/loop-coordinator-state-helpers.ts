import { assertLoopExecutionAuthority } from './loop-execution-authority';
import * as path from 'path';
import { createHash } from 'crypto';
import { existsSync, readdirSync, type Dirent } from 'fs';
import { getLogger } from '../logging/logger';
import { loopActiveElapsedMs } from '../../shared/utils/loop-active-elapsed';
import { backfillSignOffClock } from './loop-active-clock';
import type {
  LoopConfig,
  LoopPreflightResult,
  LoopState,
  LoopTerminalIntent,
  ProgressSignalEvidence,
} from '../../shared/types/loop.types';
import type { LongRunResourceDecision } from '../runtime/long-run-resource-governor';
import {
  coercePendingInput,
  createLoopPendingInput,
  defaultLoopConfig,
  LOOP_MAX_PLAN_REGENERATIONS,
} from '../../shared/types/loop.types';
import { resolveLoopArtifactPaths } from './loop-artifact-paths';
import { loopExecutionCwd } from './loop-cwd';
import { isDiffCapableWorkspace } from './loop-diff';
import { LOOP_TEXT_FILE_MAX_BYTES, readUtf8FileHead, readUtf8FileHeadSync } from './bounded-file-read';
import { parseOutstandingSections } from './loop-stage-markdown';

const logger = getLogger('LoopCoordinatorStateHelpers');

function normalizeLoopCaps(
  base: LoopConfig['caps'],
  patch: Partial<LoopConfig['caps']> | undefined,
): LoopConfig['caps'] {
  const merged = { ...base, ...patch };
  const maxTokens = merged.maxTokens == null
    ? null
    : Math.max(1, Math.floor(merged.maxTokens));
  return {
    ...merged,
    maxTokens,
    maxWallTimeMs: Math.max(1, Math.floor(merged.maxWallTimeMs)),
  };
}

export function materializeLoopConfig(
  p: Partial<LoopConfig> & { initialPrompt: string; workspaceCwd: string },
): LoopConfig {
  assertLoopExecutionAuthority(p);
  const base = defaultLoopConfig(p.workspaceCwd, p.initialPrompt);
  if (p.planFile && p.completion?.requireCompletedFileRename === undefined) {
    base.completion.requireCompletedFileRename = true;
  }
  return {
    ...base,
    ...p,
    caps: normalizeLoopCaps(base.caps, p.caps),
    progressThresholds: {
      ...base.progressThresholds,
      ...p.progressThresholds,
      stageWarnIterations: { ...base.progressThresholds.stageWarnIterations, ...p.progressThresholds?.stageWarnIterations },
      stageCriticalIterations: { ...base.progressThresholds.stageCriticalIterations, ...p.progressThresholds?.stageCriticalIterations },
    },
    completion: { ...base.completion, ...p.completion },
    audit: { ...base.audit, ...p.audit },
  };
}

/**
 * D2 (#6, prompt-only interim): the directive injected into the ONE final
 * wrap-up iteration a capped loop runs before terminating. Claude enforces
 * `disableTools` via `setDisallowedToolsOverride`; Read/Edit/Write stay
 * allowed so NOTES.md can be written. Other providers still receive a
 * tool-capable wrap-up turn (T45 Wave 2 parks those).
 */
export function buildCapWrapUpDirective(
  cap: 'iterations' | 'wall-time' | 'tokens' | 'cost',
  reason: string,
): string {
  return (
    `FINAL ITERATION — the loop's ${cap} cap has been reached (${reason}). ` +
    `This is a wrap-up turn, not a work turn. Do NOT start new work, do NOT ` +
    `begin new edits, and do NOT run long commands. Produce a structured ` +
    `hand-off: (1) work completed this run, (2) work remaining (each item ` +
    `with enough detail to resume), (3) the exact next step you would have ` +
    `taken, and (4) current verify/build status as last observed. Update ` +
    `LOOP_TASKS.md and NOTES.md to match, then stop.`
  );
}

export function checkLoopHardCaps(state: LoopState): null | 'iterations' | 'wall-time' | 'tokens' | 'cost' {
  const caps = state.config.caps;
  if (caps.maxIterations !== null && state.totalIterations >= caps.maxIterations) return 'iterations';
  if (loopActiveElapsedMs(state) >= caps.maxWallTimeMs) return 'wall-time';
  if (caps.maxTokens !== null && state.totalTokens >= caps.maxTokens) return 'tokens';
  if (caps.maxCostCents !== null && state.totalCostCents >= caps.maxCostCents) return 'cost';
  return null;
}

export function describeLoopCapReason(
  state: LoopState,
  cap: 'iterations' | 'wall-time' | 'tokens' | 'cost',
  convergenceNote: string | undefined,
): string {
  const parts = [`cap=${cap}`, `after ${state.totalIterations} iteration(s)`];
  if (convergenceNote) {
    parts.push(`stopped while ${convergenceNote}`);
  } else {
    const verify = state.lastIteration?.verifyStatus;
    if (verify === 'failed') {
      parts.push('stopped while the last verify was FAILING');
    } else if (verify === 'passed') {
      parts.push('last verify passed but no clean completion was accepted');
    } else {
      parts.push('no completion was attempted (agent never reached a verifiable done state)');
    }
  }
  return parts.join('; ');
}

export function cloneLoopStateForBroadcast(s: LoopState): LoopState {
  const config = { ...s.config };
  delete (config as { nextObjectivePlanner?: unknown }).nextObjectivePlanner;
  return {
    ...s,
    config,
    globalPauseClock: s.globalPauseClock ? { ...s.globalPauseClock } : undefined,
    // WS-A3: durably persisted review artifacts (diff/verify-output text,
    // bounded but still up to ~192KB) are proof material for the completion
    // gate only — the renderer never needs the raw text, just the
    // anchor/anchorStatus/demotedReason fields already carried on individual
    // findings in the fresh-eyes IPC events. Stripping this keeps every
    // routine state broadcast from re-sending it.
    reviewArtifacts: undefined,
    // WS-B9: same rationale — the per-attempt coverage report and per-angle
    // cache are internal completion-gate working state (findings text,
    // reviewer verdicts). The renderer gets a lightweight `coverage` summary
    // on the fresh-eyes IPC events instead (see `loop-coordinator-completion-
    // gates.ts`).
    reviewCoverageReports: undefined,
    reviewAngleCache: undefined,
    pendingInterventions: s.pendingInterventions.map((item) => ({ ...coercePendingInput(item) })),
    recentWarnIterationSeqs: [...s.recentWarnIterationSeqs],
    completionAttempts: s.completionAttempts,
    contextWindowCalibration: s.contextWindowCalibration ? { ...s.contextWindowCalibration } : undefined,
    loopControl: s.loopControl ? { ...s.loopControl } : undefined,
    autoUnstick: s.autoUnstick ? { ...s.autoUnstick } : undefined,
    inFlightIteration: s.inFlightIteration ? { ...s.inFlightIteration } : undefined,
    terminalIntentPending: s.terminalIntentPending
      ? { ...s.terminalIntentPending, evidence: s.terminalIntentPending.evidence.map((item) => ({ ...item })) }
      : undefined,
    terminalIntentHistory: (s.terminalIntentHistory ?? []).map((intent) => ({
      ...intent,
      evidence: intent.evidence.map((item) => ({ ...item })),
    })),
  };
}

/**
 * Drop any cached clean fresh-eyes verdict and the tree it was anchored to.
 *
 * One function rather than three inline pairs, because the bug this guards
 * against was exactly a missed invalidation site: `resumeLoop()` never cleared
 * the cache, so a loop parked on a provider limit for hours kept a verdict
 * covering a tree it had stopped watching. Returns whether anything was
 * actually cached, so callers can report it.
 */
export function clearFreshEyesReuseCache(state: LoopState): boolean {
  if (!state.freshEyesCleanForWorkState) return false;
  state.freshEyesCleanForWorkState = false;
  state.freshEyesCleanWorkspaceDigest = undefined;
  return true;
}

/**
 * Crash-restore reconciliation applied to a checkpointed LoopState before it
 * re-enters the active map. Pure state mutation; returns human-readable notes
 * for the caller to log. Four rules:
 *
 * 1. Ping-pong (bigchange_pingpong_review §4.12): a reviewer instance that was
 *    mid-run at crash is dead. NEVER resume pointing at its instance id — drop
 *    the in-flight pointer so the next builder done-declaration re-runs that
 *    round fresh. The interrupted round was never counted (roundCount only
 *    increments on a reliable verdict), so no double-counting occurs.
 * 2. A 'running' checkpoint is an interrupted run — restore it as paused.
 * 3. D6 (#7) part 3, fail-closed: the cached clean fresh-eyes verdict is only
 *    valid while the coordinator OBSERVES every production change. While the
 *    app was down the workspace could have changed unobserved, so a restored
 *    loop must re-earn the verdict with a real review. (lastVerifiedWorkHash
 *    deliberately survives restore — it is the staleness ANCHOR the resolver
 *    compares against; clearing it would fail open, not closed.)
 * 4. A run saved while waiting for a sign-off by a build that kept its clock
 *    running gets the wait taken back out of its time.
 */
export function reconcileRestoredLoopState(state: LoopState): string[] {
  const notes: string[] = [];
  if (state.pingPong?.inFlightReviewerInstanceId) {
    notes.push(
      `dropped in-flight ping-pong reviewer ${state.pingPong.inFlightReviewerInstanceId}` +
      ` (round ${state.pingPong.inFlightRound ?? '?'}) — crash reconciliation`,
    );
    state.pingPong.inFlightReviewerInstanceId = undefined;
    state.pingPong.inFlightRound = undefined;
  }
  if (backfillSignOffClock(state)) notes.push('stopped the time-limit clock at the start of the sign-off wait');
  if (state.status === 'running') {
    state.status = 'paused';
    state.endReason = state.endReason ?? 'app-restart';
    notes.push(
      `treating running checkpoint as interrupted paused state (inFlightSeq ${state.inFlightIteration?.seq ?? 'none'})`,
    );
  }
  if (clearFreshEyesReuseCache(state)) {
    notes.push('cleared cached clean fresh-eyes verdict (unobserved offline changes possible)');
  }
  return notes;
}

export function rememberLoopTerminalIntent(state: LoopState, intent: LoopTerminalIntent): void {
  const history = state.terminalIntentHistory ?? [];
  const existingIndex = history.findIndex((item) => item.id === intent.id);
  if (existingIndex >= 0) {
    history[existingIndex] = intent;
  } else {
    history.push(intent);
  }
  state.terminalIntentHistory = history;
}

export function syntheticChildResultFromTerminalIntent(
  intent: LoopTerminalIntent,
  invocationError: string | null,
): {
  childInstanceId: null;
  output: string;
  tokens: number;
  filesChanged: [];
  toolCalls: [];
  errors: { bucket: string; exactHash: string; excerpt: string }[];
  testPassCount: null;
  testFailCount: null;
  exitedCleanly: false;
} {
  const output = [
    `Loop-control ${intent.kind} intent recorded: ${intent.summary}`,
    invocationError ? `Provider invocation also failed: ${invocationError}` : '',
  ].filter(Boolean).join('\n');
  return {
    childInstanceId: null,
    output,
    tokens: 0,
    filesChanged: [],
    toolCalls: [],
    errors: invocationError
      ? [{ bucket: 'provider-invocation-error', exactHash: createHash('sha256').update(invocationError).digest('hex'), excerpt: invocationError }]
      : [],
    testPassCount: null,
    testFailCount: null,
    exitedCleanly: false,
  };
}

export function canRegenerateLoopPlanOnStall(state: LoopState, done: number): boolean {
  if (!state.config.plan?.regenerateOnStall) return false;
  return done < LOOP_MAX_PLAN_REGENERATIONS;
}

export function applyLoopPlanRegenerationOnStall(params: {
  state: LoopState;
  seq: number;
  done: number;
  emit: (eventName: string, payload: unknown) => boolean;
}): boolean {
  if (!params.state.config.plan?.regenerateOnStall) return false;
  if (params.done >= LOOP_MAX_PLAN_REGENERATIONS) return false;
  params.state.recentWarnIterationSeqs = [];
  params.state.pendingInterventions.push(
    createLoopPendingInput(
      'The current plan/approach is STALLING (repeated no-progress). Treat the plan as ' +
      'disposable: throw it out and regenerate it from the goal. Re-derive the task list in ' +
      '`LOOP_TASKS.md` from scratch, pick a DIFFERENT approach for the stuck part, and proceed. ' +
      `(disposable-plan regeneration ${params.done + 1}/${LOOP_MAX_PLAN_REGENERATIONS})`,
      { source: 'plan-regen' },
    ),
  );
  params.emit('loop:plan-regenerated', {
    loopRunId: params.state.id,
    seq: params.seq,
    attempt: params.done + 1,
    max: LOOP_MAX_PLAN_REGENERATIONS,
  });
  return true;
}

function blockedFileCandidates(state: LoopState): string[] {
  const scoped = resolveLoopArtifactPaths(state.config.workspaceCwd, state.id).blocked;
  // When isolation is active, skip the root BLOCKED.md fallback: a stale or
  // concurrent root file from another run would pause the wrong loop.
  if (state.config.isolateLoopWorkspaces) {
    return [scoped];
  }
  return [scoped, path.join(state.config.workspaceCwd, 'BLOCKED.md')];
}

export async function firstExistingBlockedFile(state: LoopState): Promise<string | null> {
  const fs = await import('node:fs/promises');
  for (const candidate of blockedFileCandidates(state)) {
    try {
      await fs.access(candidate);
      return candidate;
    } catch {
      // Try the next candidate.
    }
  }
  return null;
}

export async function readBlockedFileIfPresent(state: LoopState): Promise<{ message: string } | null> {
  const target = await firstExistingBlockedFile(state);
  if (!target) return null;
  try {
    const trimmed = (await readUtf8FileHead(target, 8 * 1024)).text.trim();
    if (!trimmed) return null;
    const message = trimmed.length > 4096 ? `${trimmed.slice(0, 4096)}\n…(truncated)` : trimmed;
    return { message };
  } catch {
    return null;
  }
}

/** Resolves false when the file is still there, so it would be read again at the next boundary. */
export async function moveBlockedFileAside(params: {
  state: LoopState;
  outcome: 'overridden' | 'handled';
  loopControlDir?: string;
  warn: (details: { errorCode: string | null; error: string }) => void;
}): Promise<boolean> {
  const fs = await import('node:fs/promises');
  const blockedPath = await firstExistingBlockedFile(params.state);
  if (!blockedPath) return true;
  const workspaceTarget = path.join(params.state.config.workspaceCwd, `BLOCKED.${params.outcome}.md`);
  const preferredTarget = params.loopControlDir
    ? path.join(params.loopControlDir, `blocked-${params.outcome}-${params.state.totalIterations}.md`)
    : workspaceTarget;

  try {
    await fs.rename(blockedPath, preferredTarget);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === 'ENOENT') return true;
    if (!params.loopControlDir) {
      params.warn({ errorCode: code ?? null, error: err instanceof Error ? err.message : String(err) });
      return false;
    }
  }

  try {
    await fs.rename(blockedPath, workspaceTarget);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === 'ENOENT') return true;
    params.warn({ errorCode: code ?? null, error: err instanceof Error ? err.message : String(err) });
    return false;
  }
}

export async function archiveBlockedFileForIntent(params: {
  state: LoopState;
  intent: LoopTerminalIntent;
  loopControlDir?: string;
  debugAbsent: () => void;
  warn: (details: { errorCode: string | null; error: string }) => void;
  emitArchiveFailure: (failure: string) => void;
}): Promise<void> {
  if (!params.loopControlDir) return;
  const fs = await import('node:fs/promises');
  const blockedPath = await firstExistingBlockedFile(params.state);
  if (!blockedPath) return;
  const target = path.join(params.loopControlDir, `blocked-handled-${params.intent.iterationSeq}.md`);
  try {
    await fs.rename(blockedPath, target);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === 'ENOENT') {
      params.debugAbsent();
      return;
    }
    const reason = err instanceof Error ? err.message : String(err);
    params.warn({ errorCode: code ?? null, error: reason });
    params.emitArchiveFailure(
      `block intent recorded but BLOCKED.md could not be archived (${code ?? 'unknown'}): ${reason}. The next iteration will re-pause on the residual file until you resolve it manually.`,
    );
  }
}

export function captureLoopOutstanding(state: LoopState): void {
  try {
    const paths = resolveLoopArtifactPaths(state.config.workspaceCwd, state.id);
    const raw = readUtf8FileHeadSync(paths.outstanding, LOOP_TEXT_FILE_MAX_BYTES).text;
    const { needsHuman, openQuestions, decisionsApplied, forInformation } = parseOutstandingSections(raw);
    state.outstanding = {
      needsHuman,
      openQuestions,
      decisionsApplied,
      forInformation,
      raw,
      capturedAt: Date.now(),
    };
  } catch {
    // Missing or unreadable OUTSTANDING.md should never block loop termination.
  }
}

export function resourceGovernorPauseSignal(
  reason: string,
  decision: LongRunResourceDecision,
): ProgressSignalEvidence {
  return {
    id: 'BLOCKED',
    verdict: 'CRITICAL',
    message: reason,
    detail: { reason: 'resource-governor', decision },
  };
}

export function preflightBlockedSignal(
  reason: string,
  preflight: LoopPreflightResult,
): ProgressSignalEvidence {
  return {
    id: 'BLOCKED',
    verdict: 'CRITICAL',
    message: reason,
    detail: { preflight },
  };
}

/**
 * Does this loop run a reviewer that is fed a git diff?
 *
 * The only two `collectWorkspaceDiff` consumers on the loop path are the
 * ping-pong reviewer (`loop-pingpong-completion.ts`) and the fresh-eyes review
 * gate (`loop-coordinator-completion-gates.ts`), and the fresh-eyes gate only
 * runs when `crossModelReview.enabled` is set. `mode: 'review-driven'` on its
 * own does NOT build a diff, so it deliberately does not qualify — warning on
 * it would be a false positive that devalues the advisory.
 */
export function isReviewerBackedLoop(config: LoopConfig): boolean {
  return config.completion.crossModelReview?.enabled === true
    || config.completion.crossModelReview?.pingPong?.enabled === true;
}

/**
 * Advisory text for a reviewer-backed loop whose workspace is not a git
 * repository, or null when that does not apply.
 *
 * `collectWorkspaceDiff` returns an empty diff with `source: 'none'` outside a
 * repository, so the reviewer is handed nothing — which reads as "no
 * objections" unless it is told otherwise. Previously the only trace was an
 * `info` log from `normalizeManagedIsolation`, so a loop pointed at a parent
 * directory of the real repo got silently rubber-stamped reviews.
 *
 * Advisory only: a non-git workspace is legitimate, it just must not be
 * invisible.
 */
export function nonGitReviewWorkspaceWarning(
  config: LoopConfig,
  baselineSource: 'git' | 'none',
): string | null {
  if (baselineSource !== 'none' || !isReviewerBackedLoop(config)) return null;
  return 'Workspace is not a git repository — review rounds will receive no diff. '
    + 'Point the loop at the repository itself if you want diff-based review.';
}

/** Immediate subdirectories of `dir` that are themselves git repositories. */
function gitRepoChildren(dir: string): string[] {
  let entries: Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
    .map((entry) => path.join(dir, entry.name))
    .filter((child) => existsSync(path.join(child, '.git')));
}

/**
 * Start-time guard: a reviewer-backed loop pointed at a non-git directory can
 * never obtain a diff, so `collectWorkspaceDiff` hands every reviewer an empty
 * string. A reviewer shown nothing has nothing to object to, which reads as
 * approval — the loop then converges on a rubber stamp, or (with ping-pong, the
 * only terminal path) never converges at all while burning full-price reviewer
 * sessions on an empty diff.
 *
 * This used to be an advisory log only. It fired eight times in a single
 * app.log while the affected loops silently produced meaningless reviews, so it
 * is now a hard refusal: fail fast at start with an actionable message rather
 * than run a review gate that cannot work.
 *
 * Returns the error message, or null when the loop may proceed.
 */
export function blindReviewerWorkspaceStartError(
  config: Pick<LoopConfig, 'workspaceCwd' | 'executionCwd' | 'completion'>,
  isDiffCapable: (cwd: string) => boolean = isDiffCapableWorkspace,
): string | null {
  if (!isReviewerBackedLoop(config as LoopConfig)) return null;
  const cwd = loopExecutionCwd(config);
  // Ask the SAME question `collectWorkspaceDiff` asks. Stat-ing `.git` would
  // wrongly refuse a subdirectory of a repository (no `.git` of its own, diffs
  // fine) and is redundant for a linked worktree (`.git` is a file there).
  if (isDiffCapable(cwd)) return null;

  const candidates = gitRepoChildren(cwd);
  const hint = candidates.length === 1
    ? ` Did you mean ${candidates[0]}?`
    : candidates.length > 1
      ? ` Git repositories directly below it: ${candidates.slice(0, 5).join(', ')}.`
      : '';
  return (
    `This loop runs a cross-model or ping-pong reviewer, but its workspace `
    + `(${cwd}) is not a git repository, so every review round would be handed an `
    + `empty diff and would approve by default.${hint} `
    + `Point the loop at the repository itself, or turn the reviewer off `
    + `(completion.crossModelReview.enabled = false).`
  );
}

/**
 * Log + emit the non-git review-workspace advisory, when it applies.
 *
 * Kept out of the coordinator so the whole advisory (predicate, wording, log,
 * event) lives in one place and the coordinator keeps a single call.
 */
export function emitNonGitReviewWorkspaceWarning(
  config: LoopConfig,
  baselineSource: 'git' | 'none',
  loopRunId: string,
  stage: string,
  emit: (eventName: string, payload: unknown) => void,
): void {
  const message = nonGitReviewWorkspaceWarning(config, baselineSource);
  if (!message) return;
  const workspaceCwd = loopExecutionCwd(config);
  logger.warn('Loop start: workspace is not a git repository — reviewers will receive no diff', {
    loopRunId,
    workspaceCwd,
  });
  emit('loop:activity', {
    loopRunId,
    seq: 0,
    stage,
    timestamp: Date.now(),
    kind: 'status',
    message,
    detail: { workspaceCwd },
  });
}

interface LoopPausePayload {
  loopRunId?: string;
  reason?: string;
  signal?: { id?: string; message?: string };
  nonConvergence?: { message: string };
}

/**
 * A failed-step pause sends its own, more urgent desktop notice ("Loop paused: a
 * step failed", `notifyLoopFailedStepPause`), so the general "Loop paused" notice
 * leaves it alone: one pause, one notice.
 */
export function pauseHasOwnNotice(payload: unknown): boolean {
  return (payload as LoopPausePayload | undefined)?.signal?.id === 'STEP_FAILED';
}

/** Record the supplied pause explanation before listeners snapshot the state. */
export function recordLoopPause(
  payload: unknown,
  findState: (loopRunId: string) => Pick<LoopState, 'endReason' | 'pauseSignalId'> | undefined,
): { loopRunId: string; reason: string | undefined } | undefined {
  const pause = payload as LoopPausePayload | undefined;
  if (!pause?.loopRunId) return undefined;
  const reason = pause.signal?.message ?? pause.reason ?? pause.nonConvergence?.message;
  const state = findState(pause.loopRunId);
  if (state) { state.endReason = reason; state.pauseSignalId = pause.signal?.id ?? 'UNKNOWN'; }
  return { loopRunId: pause.loopRunId, reason };
}
