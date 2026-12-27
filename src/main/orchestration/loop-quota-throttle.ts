/**
 * Loop quota throttle ladder (preventive half of usage-aware throttling).
 *
 * Pure decision function consumed by the LoopCoordinator's pre-iteration
 * pre-flight. Given the active provider's latest `ProviderQuotaSnapshot`, it
 * decides whether the loop may spawn another (paid) iteration or must hold:
 *
 *   • continue       — headroom remains; spawn the next iteration.
 *   • throttle        — binding window ≥ throttle threshold (default 90%);
 *                       finish nothing new, park until the window resets.
 *   • park-exhausted  — binding window ≥ 100%; the next request would spill.
 *   • overage-guard   — a paid credits/overage window is already being consumed
 *                       (decision #3 default: never ride paid overage).
 *
 * Each iteration is a full paid agent turn, so "slow down" == "don't start
 * another one" — exactly what the coordinator does when it parks. The decision
 * is intentionally conservative: a missing/stale/failed snapshot yields
 * `continue` so a flaky usage endpoint never wedges a loop.
 */

import {
  claudeReadingCoversAccount,
  type ProviderQuotaSnapshot,
  type ProviderQuotaWindow,
} from '../../shared/types/provider-quota.types';
import { weeklyWindowAppliesTo } from '../providers/account-pool/weekly-window-model';
import { clearElapsedQuotaWindows } from '../core/system/provider-quota-service';

export type QuotaThrottleAction =
  | 'continue'
  | 'downshift'
  | 'throttle'
  | 'park-exhausted'
  | 'overage-guard';

export interface QuotaDownshiftTarget {
  windowId: string;
  model: string;
  reason: string;
}

export interface QuotaThrottleDecision {
  action: QuotaThrottleAction;
  /** The window that drove a non-`continue` decision. */
  window?: ProviderQuotaWindow;
  /** Cheaper same-provider model/bucket to use instead of parking. */
  downshift?: QuotaDownshiftTarget;
  /** Human-readable reason for logs / UI / terminal reason. */
  reason?: string;
  /** Epoch ms to auto-resume at (the binding window's reset), when known. */
  resumeAt?: number | null;
}

export interface QuotaThrottleOptions {
  /** Park when a window's utilization reaches this %. Default 90. */
  throttlePct?: number;
  /**
   * Whether paid overage is allowed. Default false (hard-never, decision #3).
   * When true, the overage-guard is skipped (the loop may consume credits).
   */
  allowOverage?: boolean;
  /**
   * The model the loop's next round runs, or the models it may run on. A
   * model-scoped window binds only a loop on (one of) those models; unknown
   * (null) keeps every window binding.
   */
  model?: QuotaModel;
}

/**
 * The model a turn runs on: one model, the models it may run on (a window
 * counts when it limits any of them), or null when unknown (every window counts).
 */
export type QuotaModel = string | readonly string[] | null | undefined;

const DEFAULT_THROTTLE_PCT = 90;

/** Shown on the loop's end card, so it names no setting. */
const OVERAGE_OFF_REASON =
  'The plan allowance is used up and paid overage is switched off, so Harness is not starting another round.';

/**
 * A window is the "credits/overage" bucket when the probe says so. `unit` is
 * only a fallback for windows that predate the explicit flag: inferring overage
 * from `unit === 'usd'` alone misclassified Cursor's and Grok's percent-valued
 * plan windows, which excluded them from the binding-constraint scan and parked
 * those loops on a phantom overage at any usage above 0%.
 */
function isOverageWindow(w: ProviderQuotaWindow): boolean {
  return w.overage ?? w.unit === 'usd';
}

/**
 * Whether a window limits turns on `model`. Claude's model-scoped weekly
 * windows (`claude.weekly-sonnet`, `claude.weekly-fable-5-2`, …) limit only that
 * model: a full Fable window must not park a Sonnet loop (LT-1244). The match is
 * the account pool's (`weeklyWindowAppliesTo`), so both judge a window alike.
 * Unlike the account pool, an unknown model keeps every window binding, and a
 * set of possible models counts a window that limits any of them.
 */
export function quotaWindowLimitsModel(w: Pick<ProviderQuotaWindow, 'id'>, model: QuotaModel): boolean {
  if (!model || model.length === 0) return true;
  return typeof model === 'string' ? weeklyWindowAppliesTo(w, model) : model.some((m) => weeklyWindowAppliesTo(w, m));
}

/** A plan (not overage) window with a known cap that limits `model`: the windows the ladder can bind on. */
function isPlanWindowFor(w: ProviderQuotaWindow, model: QuotaModel): boolean {
  return !isOverageWindow(w) && w.limit > 0 && quotaWindowLimitsModel(w, model);
}

/**
 * Whether a snapshot reports the plan allowance every model draws on (not one model's own week), so it can show an
 * account-wide limit lifted. A reply with only a model's own week, or paid credits, says nothing about it. A Claude
 * account has two such windows, five hours and the all-models week, and a saved limit does not say which one set it,
 * so a Claude reply needs both: one without the week says nothing about a spent week (LT-1361). A plan with no 5-hour
 * limit (`noFiveHourLimit`) has only the week.
 */
export function snapshotReportsAccountWindow(snapshot: ProviderQuotaSnapshot): boolean {
  const accountWindows = snapshot.windows.filter((w) => !isModelScopedQuotaWindow(w.id) && isPlanWindowFor(w, null));
  if (snapshot.provider !== 'claude') return accountWindows.length > 0;
  return claudeReadingCoversAccount(accountWindows, snapshot.noFiveHourLimit);
}

/** Whether a window limits one model only (a Claude model's own weekly allowance), not every turn on the account. */
export function isModelScopedQuotaWindow(windowId: string): boolean {
  return !weeklyWindowAppliesTo({ id: windowId }, null);
}

/**
 * The model a limit on `windowId` binds, when that is one model: the window is
 * that model's own weekly allowance, and recording the park for the whole
 * account would park loops and sessions on the account's other models
 * (LT-1244). A loop whose next round may run on several models (the `auto`
 * policy) is bound to the one of them the window limits: the park is recorded
 * for that model, so a fixed Sonnet loop on the account still starts when only
 * the Opus week is spent. Null, so the limit is the account's, for a window that
 * limits every model, no window, an unknown model, or a window that limits
 * several of the loop's models.
 */
export function modelLimitedByWindow(windowId: string | undefined, model: QuotaModel): string | null {
  if (windowId === undefined || !model || !isModelScopedQuotaWindow(windowId)) return null;
  const limited = (typeof model === 'string' ? [model] : model).filter((m) => weeklyWindowAppliesTo({ id: windowId }, m));
  return limited.length === 1 ? limited[0] : null;
}

/**
 * Whether a snapshot says anything about a turn on `model`: it holds a plan
 * window that limits that model, or, when paid overage is allowed, a credits
 * window with headroom the turn may run on. A snapshot without one (only
 * another model's window, plus an unused credits entry the loop may not spend)
 * must not end a park, although the ladder alone would read it as `continue`.
 * For a set of models each one needs such a window: a reply that shows only
 * Sonnet says nothing about an Opus round the router may still pick.
 */
export function snapshotSpeaksForModel(
  snapshot: ProviderQuotaSnapshot,
  model: QuotaModel,
  allowOverage: boolean,
): boolean {
  const models: readonly QuotaModel[] = typeof model === 'string' || !model || model.length === 0 ? [model] : model;
  return models.every((m) => snapshot.windows.some((w) =>
    isPlanWindowFor(w, m)
    || (allowOverage && isOverageWindow(w) && w.limit > 0 && w.used < w.limit)));
}

/**
 * Whether a fresh snapshot ends a loop's quota park early: the exact inverse
 * of the parking decision (a looser rule resumed loops the pre-flight re-parked
 * milliseconds later, an endless cycle), on a snapshot that speaks for every
 * model the next round may use and still reports the window that parked the
 * loop: a reply without it does not show it lifted (LT-1361). A fresh park names
 * the window (`parkWindowId`); a park on a saved limit knows only the model the
 * limit names (`parkModel`), whose own week the reply must then report, unless
 * the reply shows that model has none (`snapshotReportsParkWindow`).
 * A missing or failed snapshot proves nothing and holds the park, the opposite
 * of the throttle's own default for a loop that is already running.
 */
export function quotaSnapshotEndsPark(
  snapshot: ProviderQuotaSnapshot | null,
  options: { model: QuotaModel; allowOverage: boolean; parkWindowId?: string; parkModel?: string | null },
): boolean {
  if (!snapshot || !snapshot.ok) return false;
  if (!snapshotReportsParkWindow(snapshot, options)) return false;
  if (!snapshotSpeaksForModel(snapshot, options.model, options.allowOverage)) return false;
  return !isParkingDecision(evaluateQuotaThrottle(snapshot, { allowOverage: options.allowOverage, model: options.model }));
}

/**
 * A full reading that lists another model's own week but none for the parked model shows that model has no week of its
 * own (Opus, December 2026): the account's windows are its only limits, and a regular session judges it the same way.
 */
function snapshotReportsParkWindow(
  snapshot: ProviderQuotaSnapshot,
  park: { parkWindowId?: string; parkModel?: string | null },
): boolean {
  const { parkWindowId, parkModel } = park;
  if (parkWindowId !== undefined) return snapshot.windows.some((w) => w.id === parkWindowId);
  if (!parkModel) return true;
  const modelWeeks = snapshot.windows.filter((w) => isModelScopedQuotaWindow(w.id));
  return modelWeeks.some((w) => weeklyWindowAppliesTo(w, parkModel))
    || (modelWeeks.length > 0 && snapshotReportsAccountWindow(snapshot));
}

function pct(w: ProviderQuotaWindow): number {
  return w.limit > 0 ? (w.used / w.limit) * 100 : 0;
}

function findClaudeDownshiftTarget(
  binding: ProviderQuotaWindow,
  windows: ProviderQuotaWindow[],
  throttlePct: number,
): QuotaDownshiftTarget | null {
  if (!binding.id.startsWith('claude.')) return null;
  if (binding.id === 'claude.5h' || binding.id === 'claude.weekly-sonnet') return null;

  const sonnet = windows.find((w) => w.id === 'claude.weekly-sonnet' && w.limit > 0);
  if (!sonnet || pct(sonnet) >= throttlePct) return null;

  const remainingPct = Math.max(0, Math.round(100 - pct(sonnet)));
  return {
    windowId: sonnet.id,
    model: 'sonnet',
    reason: `${sonnet.label} has ${remainingPct}% remaining`,
  };
}

/**
 * Evaluate the throttle ladder for one provider snapshot.
 */
export function evaluateQuotaThrottle(
  snapshot: ProviderQuotaSnapshot | null | undefined,
  options: QuotaThrottleOptions = {},
): QuotaThrottleDecision {
  if (!snapshot || !snapshot.ok || snapshot.windows.length === 0) {
    return { action: 'continue' };
  }
  // A window whose reset has passed since the reading has started over: it counts at 0%, so a stale full reading can
  // neither park the loop nor hide another window that is still spent (LT-1361).
  snapshot = clearElapsedQuotaWindows(snapshot);

  const throttlePct = options.throttlePct ?? DEFAULT_THROTTLE_PCT;
  const allowOverage = options.allowOverage ?? false;

  // 1. Find the most-utilized non-overage window that limits this loop's
  // model — the binding constraint. A window still in force beats one whose
  // reset has passed: a decision on a past reset is dropped as stale, and must
  // not take a spent window down with it (LT-1361).
  const now = Date.now();
  const resetPassed = (w: ProviderQuotaWindow) => w.resetsAt !== null && w.resetsAt <= now;
  let binding: ProviderQuotaWindow | null = null;
  let bindingPct = -1;
  for (const w of snapshot.windows) {
    if (!isPlanWindowFor(w, options.model)) continue;
    const p = pct(w);
    if (binding === null || (resetPassed(w) === resetPassed(binding) ? p > bindingPct : resetPassed(binding))) {
      binding = w;
      bindingPct = p;
    }
  }

  const credits = snapshot.windows.find(
    (w) => isOverageWindow(w) && w.limit > 0 && w.used > 0,
  );

  if (!binding) {
    if (!allowOverage && credits) {
      return {
        action: 'overage-guard',
        window: credits,
        reason: OVERAGE_OFF_REASON,
        resumeAt: credits.resetsAt,
      };
    }
    return { action: 'continue' };
  }

  // 2. Hard real-money guard: if a paid credits window is the only usable
  // quota signal, stop unless the operator explicitly opted in. Do not let a
  // nonzero credits bucket preempt normal-window headroom: Claude reports
  // extra_usage.used_credits as monthly cumulative usage, not proof that the
  // next request would currently consume paid overage.
  if (!allowOverage && bindingPct >= throttlePct) {
    if (credits && bindingPct >= 100) {
      // The plan window is what spent out, so the loop parks until it resets
      // (the credits entry is a monthly total and carries no reset of its own).
      // Naming it keeps a model's own week recorded for that model (LT-1244).
      return {
        action: 'overage-guard',
        window: binding,
        reason: OVERAGE_OFF_REASON,
        resumeAt: binding.resetsAt ?? credits.resetsAt,
      };
    }
  }

  if (bindingPct >= 100) {
    return {
      action: 'park-exhausted',
      window: binding,
      reason: `${binding.label} exhausted (${Math.round(bindingPct)}%) — parking until it resets`,
      resumeAt: binding.resetsAt,
    };
  }

  if (bindingPct >= throttlePct) {
    const downshift = findClaudeDownshiftTarget(binding, snapshot.windows, throttlePct);
    if (downshift) {
      return {
        action: 'downshift',
        window: binding,
        downshift,
        reason: `${binding.label} at ${Math.round(bindingPct)}% — downshifting to ${downshift.model}`,
      };
    }
    return {
      action: 'throttle',
      window: binding,
      reason: `${binding.label} at ${Math.round(bindingPct)}% (≥ ${throttlePct}%) — parking before spilling into paid overage`,
      resumeAt: binding.resetsAt,
    };
  }

  return { action: 'continue' };
}

/** True when a decision means the loop must NOT spawn another iteration. */
export function isParkingDecision(d: QuotaThrottleDecision): boolean {
  return d.action !== 'continue' && d.action !== 'downshift';
}
