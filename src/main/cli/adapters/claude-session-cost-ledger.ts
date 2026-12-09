import type { ClaudeModelUsageSnapshot, ModelUsageDelta } from '../../../shared/types/provider-model-usage.types';

function valid(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

/** One ledger per adapter. Parsing does not mutate it; only final completion settles. */
export class ClaudeSessionCostLedger {
  private baseline: number | undefined = 0;
  private lastReported: number | undefined;
  private resumePending = false;
  private startsAtZero = false;
  private models: ClaudeModelUsageSnapshot | undefined;
  private deltas: ModelUsageDelta[] | undefined;

  get lastTotalUsd(): number | undefined { return this.lastReported; }
  get lastModelUsage(): ClaudeModelUsageSnapshot | undefined { return this.models; }
  get byModel(): ModelUsageDelta[] | undefined { return this.deltas; }

  onSpawn(mode: 'fresh' | 'fork' | 'resume', seedTotalUsd?: number,
    seedModels?: ClaudeModelUsageSnapshot): void {
    // Native --fork-session inherits both cumulative dollars and model usage.
    // Only a genuinely fresh conversation starts at zero.
    this.resumePending = mode !== 'fresh';
    this.baseline = this.resumePending ? (valid(seedTotalUsd) ? seedTotalUsd : undefined) : 0;
    this.models = this.resumePending ? seedModels : undefined;
    this.startsAtZero = !this.resumePending;
    this.deltas = undefined;
  }

  settle(reportedTotalUsd: number | undefined, mainThreadPricedUsd: number,
    reportedModels?: ClaudeModelUsageSnapshot): number | undefined {
    this.deltas = undefined;
    if (!valid(reportedTotalUsd)) return undefined;
    const baseline = this.baseline;
    // A fresh conversation's per-model counters start at zero, so that snapshot is known too.
    const previous = this.models ?? (this.startsAtZero ? {} : undefined);
    const judgedByModels = reportedModels !== undefined && previous !== undefined;
    // Per-model figures say exactly which counters fell; the dollar tests only decide when a snapshot is missing.
    const reset = baseline !== undefined && (judgedByModels ? hasFallen(reportedModels, previous)
      : reportedTotalUsd < baseline || (this.resumePending && reportedTotalUsd - baseline < 0.8 * mainThreadPricedUsd));
    let cost: number | undefined;
    if (baseline !== undefined) {
      // Dollars known but no previous snapshot (seed gap): book dollars, no per-model rows this turn.
      if (judgedByModels) this.deltas = modelDifferences(reportedModels, reset ? undefined : previous);
      const rise = reportedTotalUsd - baseline;
      cost = reset ? reportedTotalUsd : rise >= 0 ? rise : this.deltas?.reduce((sum, delta) => sum + (delta.costUsd ?? 0), 0) ?? 0;
    }
    if (reportedModels) this.models = structuredClone(reportedModels);
    this.baseline = reportedTotalUsd;
    this.lastReported = reportedTotalUsd;
    this.resumePending = false;
    this.startsAtZero = false;
    return cost;
  }
}

const usageKeys = ['inputTokens', 'outputTokens', 'cacheReadInputTokens', 'cacheCreationInputTokens', 'costUSD'] as const;

function isUsageRow(usage: unknown): usage is ClaudeModelUsageSnapshot[string] {
  return !!usage && typeof usage === 'object' && !Array.isArray(usage)
    && !usageKeys.some(key => (usage as Record<string, unknown>)[key] !== undefined && !valid((usage as Record<string, unknown>)[key]));
}

/** True when any figure of a model is lower than before: the provider's counters restarted. */
function hasFallen(current: ClaudeModelUsageSnapshot, previous: ClaudeModelUsageSnapshot): boolean {
  return Object.entries(current).some(([model, usage]) => {
    const prior = previous[model];
    return isUsageRow(usage) && !!prior && usageKeys.some(key => (usage[key] ?? 0) < (prior[key] ?? 0));
  });
}

function modelDifferences(current: ClaudeModelUsageSnapshot, previous?: ClaudeModelUsageSnapshot): ModelUsageDelta[] {
  return Object.entries(current).flatMap(([model, usage]) => {
    if (!isUsageRow(usage)) return [];
    const prior = previous?.[model];
    const difference = (key: typeof usageKeys[number]): number => Math.max(0, (usage[key] ?? 0) - (prior?.[key] ?? 0));
    return [{ model, inputTokens: difference('inputTokens'), outputTokens: difference('outputTokens'),
      cacheReadTokens: difference('cacheReadInputTokens'), cacheWriteTokens: difference('cacheCreationInputTokens'),
      ...(usage.costUSD !== undefined ? { costUsd: difference('costUSD') } : {}) }];
  });
}
