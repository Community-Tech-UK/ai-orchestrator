/**
 * Per-call-site cost attribution sink (claude-fanout-audit, Phase 1).
 *
 * Flag-gated, fail-soft JSONL writer that tags every LLM invocation with the
 * orchestration feature that triggered it, so token/dollar spend can be
 * aggregated per task-type instead of only per instance/session.
 *
 * Three seams feed it:
 *   - `invokeCliTextResponse` (default-invokers) — one-shot orchestration
 *     calls (loop iterations, verify/review/debate gates, workflows,
 *     branch-select). `taskType` is the breaker key.
 *   - `recordCompletionCost` (instance-communication) — interactive chat
 *     turns and spawned child instances. `taskType` derives from the
 *     instance's parent/agent shape.
 *   - `AuxiliaryLlmService.generate` — the 11 helper slots (compaction, memory
 *     distillation, scoring, titles, ...). `taskType` is `aux:<slot>`. These
 *     were previously uninstrumented, which made the local-vs-frontier split
 *     unmeasurable — and three slots (`compression`, `memoryDistillation`,
 *     `branchScoring`) silently escalate to a frontier model when no local
 *     endpoint is healthy, so their spend was completely invisible.
 *
 * Enabled by default (opt-out with AIO_COST_ATTRIBUTION=0 or "false") so
 * day-to-day burn is always attributable. Output directory:
 * AIO_COST_ATTRIBUTION_DIR if set, otherwise `<userData>/cost-attribution`.
 * Outside Electron with no explicit dir the sink stays disabled, so worker
 * and test contexts stay silent unless they opt in with an explicit dir.
 * Writes must never break the invocation path: every failure is swallowed
 * after a single warning.
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { getLogger } from '../../logging/logger';
import type { ModelCallPurpose, ModelCallCostSource, ModelCallOutcome } from '../../../shared/types/cost-attribution.types';
import type { SessionKind } from '../../../shared/types/session-kind.types';
import { getLocalAiCostCorrelationId } from '../../local-ai-guard/local-ai-cost-correlation';
import { computeTokenCost, hasModelRate } from '../../../shared/data/model-pricing';

const logger = getLogger('CostAttribution');

export interface CostAttributionModelUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

export interface CostAttributionUsage {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  cacheWrite5mTokens?: number;
  cacheWrite1hTokens?: number;
  reasoningTokens?: number;
  totalTokens?: number;
  /** Provider-reported cost in USD (e.g. claude --print `total_cost_usd`). */
  cost?: number;
}

/** Captured queue ownership survives deferred usage after session removal. */
export interface PlanQueueCostContext {
  runId: string;
  itemId: string | null;
  role: string;
  round: number | null;
}

export interface CostAttributionRecord {
  planQueue?: PlanQueueCostContext;
  sessionId?: string;
  /**
   * `instance-turn` only: the effort setting the session ran this turn at
   * (`max`, `workflow`, ...). Lets "Where your usage went" tell max-effort and
   * workflow usage apart; turns recorded before this field existed have none.
   */
  reasoningEffort?: string;
  /** `instance-turn` rows: chat, helper, loop, plan queue, scheduled job or review (drives "Biggest turns"). */
  sessionKind?: SessionKind;
  /** Native Codex identity when reported by that response. Absent in legacy/command-mode rows; never inferred from session or time. */
  codexTurn?: { threadId: string; turnId: string };
  subagentUsage?: true;
  /** `subagentUsage` rows: true when this helper's spend is already inside the parent turn's cost. */
  includedInParentTurn?: true;
  finalContextTokens?: number;
  toolUses?: number;
  durationMs?: number;
  toolUseId?: string;
  /** `subagentUsage` rows: where the helper's model came from, and how it was started. */
  helperModelSource?: 'stream' | 'transcript' | 'requested';
  helperAgentType?: string;
  helperFork?: boolean;
  helperDepth?: number;
  helperMode?: 'foreground' | 'background';
  /** `subagentUsage` rows: usage summed from the helper's own transcript when its cost was priced. */
  helperTranscriptUsage?: {
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
    cacheWrite5mTokens: number;
    cacheWrite1hTokens: number;
  };
  /** `subagentUsage` rows: cost computed from `helperTranscriptUsage` at the model's rate. */
  helperTranscriptCost?: number;
  reviewLifecycle?: boolean;
  reviewVerdict?: string;
  reviewAction?: string;
  reviewerId?: string;
  /** Canonical values are {@link ModelCallPurpose}; open tags (e.g. `plan-queue`) pass through. */
  purpose?: ModelCallPurpose | (string & {});
  /** User or machine session origin; future open tags pass through unchanged. */
  origin?: string;
  costSource?: ModelCallCostSource;
  /** Resolved dollar cost from {@link resolveModelCallCost} when a caller books one. */
  costUsd?: number | null;
  outcome?: ModelCallOutcome;
  purposeDetail?: string;
  /** Instance turns Harness started itself in a session of another kind (a Plan Queue report to the chat that owns the run). */
  internalSource?: string;
  /** `instance-turn` rows: what started the turn (`person`, `queued`, `carry-on`, `other-session`, `first-prompt` or a Harness feature's name); none when the start was not noted. */
  turnStart?: string;
  rtkArm?: 'on' | 'off' | 'n/a';
  /** Explicit Claude auto-approve trial membership, never inferred from arm alone. */
  rtkTrialEligible?: boolean;
  /** Raw stable assignment key for offline arm and session reconciliation. */
  rtkTrialKey?: string;
  rtkTrialSurface?: 'interactive' | 'loop';
  /** Which seam produced the record. */
  source: 'one-shot' | 'instance-turn' | 'auxiliary';
  /**
   * Feature/task-type tag. One-shot calls use the breaker key
   * (`loop-orchestration:claude`, `verify-orchestration`, ...); instance
   * turns use `chat:<agentId>` or `child:<agentId>`.
   */
  taskType: string;
  correlationId?: string;
  instanceId?: string;
  parentId?: string | null;
  agentId?: string;
  /** Resolved CLI/provider type (claude, gemini, codex, ollama, ...). */
  provider?: string;
  model?: string;
  usage?: CostAttributionUsage;
  /**
   * `instance-turn` only: the four token figures summed over every model the
   * turn used (main conversation plus helpers), written when the provider
   * reported per-model rows. `usage` stays the main conversation, because the
   * audit scripts read it that way; the purpose summary prefers this field.
   * Older rows have none.
   */
  modelUsage?: CostAttributionModelUsage;
  /** False when the provider reported no cost and 0 was assumed. */
  costKnown?: boolean;
  /**
   * `instance-turn` only (LT-100): true when `usage` is a heuristic estimate
   * rather than a provider-measured count — e.g. an ACP-transport turn whose
   * server sent no `usage` at all. Any offline analysis over this JSONL sink
   * must keep estimated rows distinguishable from measured ones.
   */
  isEstimated?: boolean;
  /** `auxiliary` only: where the slot actually ran. */
  auxRoutedTo?: 'local' | 'cheap-cloud' | 'fallback';
  /**
   * `auxiliary` only: true when no local endpoint was usable AND the slot
   * permits frontier fallback, so the caller is about to re-run this prompt on
   * a paid model. Aggregate these to size the silent cloud escalation.
   */
  auxEscalatedToFrontier?: boolean;
  /** `auxiliary` only: which configured endpoint served the call. */
  auxEndpointId?: string;
  /** `auxiliary` only: why the slot resolved the way it did. */
  auxReason?: string;
  /** Pre-dispatch reservation used to enforce the configured daily aux cap. */
  auxiliarySpendReservationUsd?: number;
}

/** Derive a purpose for historical JSONL rows written before explicit tags. */
export function purposeOf(record: Pick<CostAttributionRecord, 'purpose' | 'taskType'>): string {
  if (record.purpose) return record.purpose;
  const task = record.taskType;
  if (task.startsWith('aux:') || task === 'local-ai-frontier-fallback') return 'helper';
  const prefixes: ModelCallPurpose[] = [
    'cross-model-review', 'fresh-eyes-review', 'review-cli', 'multi-verify-synthesis',
    'cli-verification', 'branch-select', 'magic-prompt', 'consensus', 'automation',
    'channel', 'council', 'compare', 'workflow', 'debate', 'verify', 'review', 'loop', 'child', 'chat', 'helper',
  ];
  return prefixes.find(prefix => task === prefix || task.startsWith(`${prefix}:`) || task.startsWith(`${prefix}-`)) ?? 'unknown';
}

let cachedDir: string | null | undefined;
let warnedOnce = false;
const attributionListeners = new Set<(record: CostAttributionRecord) => void>();

function isEnabled(): boolean {
  // Default-on: only an explicit opt-out disables the sink. '1'/'true' remain
  // valid (legacy opt-in invocations keep working unchanged).
  const raw = process.env['AIO_COST_ATTRIBUTION'];
  return raw !== '0' && raw !== 'false';
}

function resolveElectronUserData(): string | undefined {
  try {
    // Lazy, guarded require — this module must also load in worker/test
    // contexts where electron is unavailable (same pattern as rlm-database).
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const electron = require('electron') as { app?: { getPath?: (n: string) => string } };
    return electron.app?.getPath?.('userData');
  } catch {
    return undefined;
  }
}

function resolveDir(): string | null {
  if (cachedDir !== undefined) return cachedDir;
  const explicit = process.env['AIO_COST_ATTRIBUTION_DIR'];
  const base = explicit && explicit.trim()
    ? explicit.trim()
    : (() => {
        const userData = resolveElectronUserData();
        return userData ? join(userData, 'cost-attribution') : null;
      })();
  if (base) {
    try {
      mkdirSync(base, { recursive: true });
    } catch (err) {
      if (!warnedOnce) {
        warnedOnce = true;
        logger.warn('Cost attribution directory could not be created; sink disabled', {
          dir: base,
          error: err instanceof Error ? err.message : String(err),
        });
      }
      cachedDir = null;
      return cachedDir;
    }
  }
  cachedDir = base;
  return cachedDir;
}

/** Current target file, or null when the sink is disabled/unavailable. */
export function getCostAttributionDirectory(): string | null {
  return resolveDir();
}

export function getCostAttributionFilePath(): string | null {
  if (!isEnabled()) return null;
  const dir = getCostAttributionDirectory();
  if (!dir) return null;
  const day = new Date().toISOString().slice(0, 10);
  return join(dir, `cost-attribution-${day}.jsonl`);
}

/**
 * Append one attribution record. No-op when AIO_COST_ATTRIBUTION opts out
 * ('0'/'false') or no sink directory is resolvable. Never throws.
 */
export function recordCostAttribution(record: CostAttributionRecord): void {
  const correlatedRecord = record.correlationId || !getLocalAiCostCorrelationId()
    ? record
    : { ...record, correlationId: getLocalAiCostCorrelationId() };
  for (const listener of attributionListeners) {
    try {
      listener(correlatedRecord);
    } catch {
      // Attribution observers are fail-soft and cannot break provider calls.
    }
  }
  if (!isEnabled()) return;
  try {
    const file = getCostAttributionFilePath();
    if (!file) return;
    const line = JSON.stringify({ ts: Date.now(), ...correlatedRecord });
    appendFileSync(file, line + '\n', 'utf8');
  } catch (err) {
    if (!warnedOnce) {
      warnedOnce = true;
      logger.warn('Cost attribution write failed; further failures are silent', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
}

export function subscribeCostAttribution(
  listener: (record: CostAttributionRecord) => void,
): () => void {
  attributionListeners.add(listener);
  return () => {
    attributionListeners.delete(listener);
  };
}

/**
 * Convenience wrapper for the instance-turn seam: derives the task-type from
 * the instance shape so the call site stays a single line. `usage` accepts the
 * already-normalized token counts from `recordCompletionCost`.
 */
export function recordInstanceTurnAttribution(args: {
  planQueue?: PlanQueueCostContext;
  purpose?: string;
  origin?: string;
  purposeDetail?: string;
  internalSource?: string;
  turnStart?: string;
  /** The provider's own session id for the turn (the Claude transcript's session). */
  sessionId?: string;
  rtkArm?: 'on' | 'off' | 'n/a';
  rtkTrialEligible?: boolean;
  rtkTrialKey?: string;
  rtkTrialSurface?: 'interactive' | 'loop';
  instanceId: string;
  parentId?: string | null;
  agentId?: string;
  provider?: string;
  model?: string;
  usage: CostAttributionUsage;
  modelUsage?: CostAttributionModelUsage;
  costKnown: boolean;
  costSource?: CostAttributionRecord['costSource'];
  reasoningEffort?: string;
  isEstimated?: boolean;
  spendPurpose?: 'automation' | 'channel';
  sessionKind?: SessionKind;
  codexTurn?: CostAttributionRecord['codexTurn'];
}): void {
  const role = args.spendPurpose ?? (args.parentId ? 'child' : 'chat');
  recordCostAttribution({
    source: 'instance-turn',
    ...(args.planQueue ? { planQueue: args.planQueue } : {}),
    ...(args.sessionKind ? { sessionKind: args.sessionKind } : {}),
    ...(args.codexTurn ? { codexTurn: args.codexTurn } : {}),
    purpose: args.purpose ?? role,
    ...(args.origin !== undefined ? { origin: args.origin } : {}),
    purposeDetail: args.purposeDetail,
    ...(args.internalSource ? { internalSource: args.internalSource } : {}),
    ...(args.turnStart ? { turnStart: args.turnStart } : {}),
    ...(args.sessionId ? { sessionId: args.sessionId } : {}),
    rtkArm: args.rtkArm,
    rtkTrialEligible: args.rtkTrialEligible,
    rtkTrialKey: args.rtkTrialKey,
    rtkTrialSurface: args.rtkTrialSurface,
    taskType: `${role}:${args.agentId ?? 'unknown'}`,
    instanceId: args.instanceId,
    parentId: args.parentId ?? null,
    agentId: args.agentId,
    provider: args.provider,
    model: args.model,
    usage: args.usage,
    ...(args.modelUsage ? { modelUsage: args.modelUsage } : {}),
    costKnown: args.costKnown,
    costSource: args.costSource ?? (args.costKnown ? 'provider' : 'unknown'),
    ...(args.reasoningEffort ? { reasoningEffort: args.reasoningEffort } : {}),
    isEstimated: args.isEstimated,
  });
}

/**
 * Auxiliary-slot seam. Records every helper-slot generation so the local-vs-
 * frontier split is measurable.
 *
 * `escalatedToFrontier` is the number that matters: when a slot with
 * `allowFrontierFallback: true` finds no healthy local endpoint, the *caller*
 * silently re-runs the prompt against the frontier model. The aux service
 * cannot see that call's cost, but it can flag that it is about to happen —
 * which is the difference between "the 5090 is doing this" and "we are paying
 * Opus to summarise a conversation".
 *
 * Local models report no dollar cost, so `costKnown` is false for them; the
 * token counts are the useful signal.
 */
export function recordAuxiliaryAttribution(args: {
  slot: string;
  provider?: string;
  endpointId?: string;
  model?: string;
  /** Where the call actually ran. `fallback` means no endpoint was usable. */
  routedTo: 'local' | 'cheap-cloud' | 'fallback';
  /** True when this fallback will be retried against a frontier model by the caller. */
  escalatedToFrontier: boolean;
  usage?: CostAttributionUsage;
  reason?: string;
}): void {
  const pricedCost = args.routedTo === 'cheap-cloud' && args.usage && hasModelRate(args.model)
    ? computeTokenCost(args.model, args.usage)
    : undefined;
  recordCostAttribution({
    source: 'auxiliary',
    taskType: `aux:${args.slot}`,
    purpose: 'helper',
    provider: args.provider,
    model: args.model,
    usage: pricedCost === undefined ? args.usage : { ...args.usage, cost: pricedCost },
    costSource: pricedCost === undefined ? 'unknown' : 'priced',
    // These helper token counts are estimated rather than provider-reported.
    costKnown: false,
    ...(pricedCost === undefined ? {} : { isEstimated: true }),
    auxRoutedTo: args.routedTo,
    auxEscalatedToFrontier: args.escalatedToFrontier,
    ...(args.endpointId ? { auxEndpointId: args.endpointId } : {}),
    ...(args.reason ? { auxReason: args.reason } : {}),
  });
}

export interface AuxiliarySpendReservation {
  capUsd: number;
  amountUsd: number;
  slot: string;
  provider?: string;
  endpointId?: string;
  model?: string;
}

/**
 * Durably reserve an auxiliary cloud call's worst-case cost before dispatch.
 * The append is synchronous, so consecutive service calls cannot both observe
 * the same remaining balance in one Electron main process. Failed calls keep
 * their reservation deliberately: releasing an uncertain remote charge would
 * make a configured cap advisory rather than hard.
 */
export function reserveAuxiliarySpend(
  reservation: AuxiliarySpendReservation,
): { allowed: boolean; spentUsd: number } {
  if (
    !isEnabled()
    || !Number.isFinite(reservation.capUsd)
    || reservation.capUsd < 0
    || !Number.isFinite(reservation.amountUsd)
    || reservation.amountUsd < 0
  ) {
    return { allowed: false, spentUsd: 0 };
  }

  try {
    const file = getCostAttributionFilePath();
    if (!file) return { allowed: false, spentUsd: 0 };

    const spentUsd = readReservedAuxiliarySpend(file);
    if (spentUsd + reservation.amountUsd > reservation.capUsd) {
      return { allowed: false, spentUsd };
    }

    const line = JSON.stringify({
      ts: Date.now(),
      source: 'auxiliary',
      taskType: `aux:${reservation.slot}`,
      ...(reservation.provider ? { provider: reservation.provider } : {}),
      ...(reservation.model ? { model: reservation.model } : {}),
      ...(reservation.endpointId ? { auxEndpointId: reservation.endpointId } : {}),
      auxiliarySpendReservationUsd: reservation.amountUsd,
    });
    appendFileSync(file, line + '\n', 'utf8');
    return { allowed: true, spentUsd: spentUsd + reservation.amountUsd };
  } catch (err) {
    if (!warnedOnce) {
      warnedOnce = true;
      logger.warn('Auxiliary spend reservation failed; capped cloud dispatch denied', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return { allowed: false, spentUsd: 0 };
  }
}

function readReservedAuxiliarySpend(file: string): number {
  if (!existsSync(file)) return 0;
  let total = 0;
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line) continue;
    try {
      const record = JSON.parse(line) as { source?: unknown; auxiliarySpendReservationUsd?: unknown };
      const amount = record.auxiliarySpendReservationUsd;
      if (record.source === 'auxiliary' && typeof amount === 'number' && Number.isFinite(amount) && amount >= 0) {
        total += amount;
      }
    } catch {
      // A partial trailing line must never turn a spend cap into an outage.
    }
  }
  return total;
}

/**
 * UTC-day cheap-cloud reservations, for the shared helper limit. No sink or no
 * file yet really is zero (nothing can have been reserved: `reserveAuxiliarySpend`
 * refuses without a sink). A file that exists but cannot be read is unknown
 * spend, not zero spend: it returns `Infinity`, so every caller's remaining
 * limit collapses to nothing and paid helper calls are refused (Step 7: unknown
 * must not look like headroom). Callers must not report that as "limit reached".
 */
export function getReservedAuxiliarySpendToday(): number {
  try {
    const file = getCostAttributionFilePath();
    return file ? readReservedAuxiliarySpend(file) : 0;
  } catch (err) {
    if (!warnedOnce) {
      warnedOnce = true;
      logger.warn('Auxiliary spend reservations unreadable; treating today as over the helper limit', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return Number.POSITIVE_INFINITY;
  }
}

/** Test-only: clear cached directory resolution and warning latch. */
export function _resetCostAttributionForTesting(): void {
  cachedDir = undefined;
  warnedOnce = false;
}
