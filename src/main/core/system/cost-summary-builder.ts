import type { ModelUsageDelta } from '../../../shared/types/provider-model-usage.types';
import type { CostEntry, CostSummary } from './cost-tracker';

function sumModelTokens(rows: readonly ModelUsageDelta[]) {
  const sum = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  for (const row of rows) {
    sum.input += row.inputTokens;
    sum.output += row.outputTokens;
    sum.cacheRead += row.cacheReadTokens;
    sum.cacheWrite += row.cacheWriteTokens;
  }
  return sum;
}

/**
 * Child rows already include main-model use: never add the parent a second time.
 * An entry with per-model rows adds its tokens from those rows (the whole turn, helpers included), so the headline
 * totals and the session column agree with the "by model" table; the entry's own figures hold the main conversation only.
 */
export function buildCostSummary(entries: readonly CostEntry[], startTime = 0, endTime = Date.now()): CostSummary {
  const summary: CostSummary = { totalCost: 0, totalAiCreditsNano: 0, totalEstimatedCost: 0, hasEstimatedEntries: false,
    totalInputTokens: 0, totalOutputTokens: 0, totalCacheReadTokens: 0, totalCacheWriteTokens: 0, totalReasoningTokens: 0,
    byModel: {}, bySession: {}, providers: [], requestCount: 0, startTime, endTime };
  for (const entry of entries) {
    if (entry.timestamp < startTime || entry.timestamp > endTime) continue;
    summary.requestCount++;
    if (!summary.providers!.includes(entry.provider ?? 'unknown')) summary.providers!.push(entry.provider ?? 'unknown');
    summary.totalCost += entry.cost;
    summary.totalAiCreditsNano += entry.aiCreditsNano ?? 0;
    if (entry.aiCreditsNano !== undefined) summary.firstCreditsAt = Math.min(summary.firstCreditsAt ?? Infinity, entry.timestamp);
    const rows = entry.byModel?.length ? entry.byModel : undefined;
    const tokens = rows ? sumModelTokens(rows) : { input: entry.inputTokens, output: entry.outputTokens,
      cacheRead: entry.cacheReadTokens ?? 0, cacheWrite: entry.cacheWriteTokens ?? 0 };
    summary.totalInputTokens += tokens.input;
    summary.totalOutputTokens += tokens.output;
    summary.totalCacheReadTokens += tokens.cacheRead;
    summary.totalCacheWriteTokens += tokens.cacheWrite;
    summary.totalReasoningTokens += entry.reasoningTokens ?? 0;
    if (entry.isEstimated) { summary.hasEstimatedEntries = true; summary.totalEstimatedCost += entry.cost; }
    for (const model of rows ?? [{ ...entry, costUsd: entry.cost }]) {
      const row = summary.byModel[model.model] ??= { cost: 0, inputTokens: 0, outputTokens: 0, reasoningTokens: 0,
        requests: 0, hasEstimated: false };
      row.cost += model.costUsd ?? 0;
      if (model.costUsd === undefined) row.hasUnknownCost = true;
      row.inputTokens += model.inputTokens;
      row.outputTokens += model.outputTokens;
      row.reasoningTokens += model.model === entry.model ? entry.reasoningTokens ?? 0 : 0;
      row.requests++;
      row.hasEstimated ||= !!entry.isEstimated;
      if (model.model === entry.model && entry.aiCreditsNano !== undefined) row.aiCreditsNano = (row.aiCreditsNano ?? 0) + (entry.aiCreditsNano ?? 0);
    }
    const row = summary.bySession[entry.sessionId] ??= { cost: 0, tokens: 0, requests: 0, hasEstimated: false };
    row.instanceId = entry.instanceId;
    row.provider = entry.provider;
    row.cost += entry.cost;
    row.tokens += tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite + (entry.reasoningTokens ?? 0);
    row.requests++;
    row.hasEstimated ||= !!entry.isEstimated;
    if (entry.aiCreditsNano !== undefined) row.aiCreditsNano = (row.aiCreditsNano ?? 0) + entry.aiCreditsNano;
  }
  return summary;
}
