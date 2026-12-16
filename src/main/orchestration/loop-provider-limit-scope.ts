import { isLogicalMiMoModel } from '../../shared/types/provider-account.types';
import type { ProviderId, ProviderQuotaSnapshot } from '../../shared/types/provider-quota.types';
import type { ProviderLimitEvent, ProviderLimitLedger } from '../core/system/provider-limit-ledger';
import { sameClaudeModelAllowance } from '../providers/account-pool/weekly-window-model';
import { quotaSnapshotEndsPark, snapshotReportsAccountWindow, type QuotaModel } from './loop-quota-throttle';

/** Accepted attribution travels with the limit decision, independently of mutable settings. */
export interface LoopProviderLimitScope {
  /** Accepted logical identity for lookup, candidate selection and recovery. */
  readonly model: string | null;
  readonly recordModel: string | null;
  readonly accountProfileId: string | null;
  readonly recordable: boolean;
  readonly quotaApplies: boolean;
}

export function resolveLoopProviderLimitScope(
  provider: ProviderId, model: string | null, currentProfileId: string | null,
): LoopProviderLimitScope {
  const accountProfileId = provider === 'opencode' && model !== null && !isLogicalMiMoModel(model)
    ? null : currentProfileId;
  const mimo = provider === 'opencode' && (accountProfileId !== null || isLogicalMiMoModel(model));
  return Object.freeze({
    model: provider === 'opencode' ? model : null,
    recordModel: provider === 'opencode' && !mimo ? model : null,
    accountProfileId,
    // Unknown native backends cannot alias the account-wide MiMo legacy ledger scope.
    recordable: provider !== 'opencode' || mimo || Boolean(model),
    quotaApplies: provider !== 'opencode' || mimo,
  });
}

/** The models whose saved limits a resume clears, each with the account-wide one; null clears the scope's gates. */
export type GateModels = readonly string[] | null;

/**
 * What a resume of a park clears: the model whose own allowance parked the loop,
 * else every model its next round may use (`loopModels`). Another model's own
 * limit on the account stays (LT-1244). Null for OpenCode, which keeps its
 * accepted scope, and for an unknown model, which clears every gate as before.
 */
export function resolveParkGateModels(provider: ProviderId, limitedModel: string | null, loopModels: QuotaModel): GateModels {
  if (provider === 'opencode') return null;
  if (limitedModel) return [limitedModel];
  if (typeof loopModels === 'string') return [loopModels];
  return loopModels && loopModels.length > 0 ? loopModels : null;
}

type SavedLimitLedger = Pick<ProviderLimitLedger, 'getActive' | 'listActive'>;

/**
 * The saved limit that holds a loop's next round on `models` (null: the account's
 * own limit only). A Claude row names one model's own weekly allowance, which
 * covers every name of that model (LT-1361): an `opus` row saved by an `auto`
 * loop holds a loop pinned to `claude-opus-5-5`, and the reverse. Of the rows
 * that hold the round (those, and the account-wide one) the one that resets last
 * wins: a resume clears every one of them, so parking on a sooner one would let
 * the round start on a week that is still spent. Other providers match the exact
 * model.
 */
export function findSavedLoopLimit(
  ledger: SavedLimitLedger, provider: ProviderId, models: readonly (string | null)[], accountProfileId: string | null, now: number,
): ProviderLimitEvent | null {
  if (provider !== 'claude') {
    return models.map((model) => ledger.getActive({ provider, model, accountProfileId, now })).find((limit) => limit) ?? null;
  }
  return ledger.listActive({ provider, accountProfileId, now })
    .filter(({ model: saved }) => saved === null || models.some((m) => m !== null && sameClaudeModelAllowance(saved, m)))
    .reduce<ProviderLimitEvent | null>((latest, row) => (latest === null || row.resumeAt > latest.resumeAt ? row : latest), null);
}

/**
 * Whether a quota reply shows every saved limit that ending the park clears as lifted (LT-1361). An account-wide
 * limit needs a plan window every model draws on, and a Claude model's own limit needs that model's own week with
 * room (the park's clear list was fixed when it parked, so it can name a model the chat has since left): a reply that
 * shows only one of them says nothing about the other, and the clear would drop a limit still in force. Other
 * providers have no one-model windows, so the account's windows speak for their model limits.
 */
export function replyShowsClearedLimitsLifted(
  snapshot: ProviderQuotaSnapshot, ledger: SavedLimitLedger, provider: ProviderId,
  scope: Pick<LoopProviderLimitScope, 'model' | 'accountProfileId'>, gateModels: GateModels, allowOverage: boolean,
): boolean {
  const rows = ledger.listActive({ provider, accountProfileId: scope.accountProfileId });
  if (rows.some((row) => row.model === null) && !snapshotReportsAccountWindow(snapshot)) return false;
  if (provider !== 'claude') return true;
  // The names `clearParkGates` removes; an unknown model clears every saved limit on the account.
  const cleared = new Set((gateModels ?? [scope.model]).flatMap((model) => model === null
    ? rows.map((row) => row.model)
    : savedLimitModelsFor(ledger, provider, model, scope.accountProfileId)));
  return rows.every(({ model }) => model === null || !cleared.has(model)
    || quotaSnapshotEndsPark(snapshot, { model, allowOverage, parkModel: model }));
}

/** The saved model names a resume clears for `model`: for Claude, every saved name of the same model (see {@link findSavedLoopLimit}). */
export function savedLimitModelsFor(
  ledger: SavedLimitLedger, provider: ProviderId, model: string | null, accountProfileId: string | null,
): (string | null)[] {
  if (provider !== 'claude' || model === null) return [model];
  const saved = ledger.listActive({ provider, accountProfileId })
    .flatMap((row) => row.model !== null && sameClaudeModelAllowance(row.model, model) ? [row.model] : []);
  return [...new Set([model, ...saved])];
}
