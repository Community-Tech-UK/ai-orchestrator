/**
 * Provider Quota — types for tracking remaining usage budgets exposed by
 * the underlying CLIs/providers (Claude 5-hour windows, Copilot monthly
 * premium-request caps, Anthropic per-minute rate limits, etc.).
 *
 * This is distinct from `ContextUsage` (per-turn token occupancy) and from
 * `CostTracker` (USD spend). Quota is "how much do I have left right now,
 * before I hit a wall".
 */

/** Providers we currently model for quota display. */
export type ProviderId = 'claude' | 'codex' | 'antigravity' | 'copilot' | 'cursor' | 'grok' | 'opencode';

/**
 * Window kinds:
 * - `rolling-window`: sliding clock (Claude Pro 5-hour, Anthropic per-minute).
 * - `calendar-period`: bounded calendar (Copilot monthly, Gemini daily).
 * - `rate-limit`: instantaneous rate cap from response headers.
 * - `context-window`: per-turn token capacity (mirrors ContextUsage; rare here).
 */
export type QuotaKind =
  | 'rolling-window'
  | 'calendar-period'
  | 'rate-limit'
  | 'context-window';

/**
 * Counting unit for a window.
 *
 * `percent` is for providers that only publish a utilization ratio (Cursor,
 * Grok): `used` is 0-100 and `limit` is 100. Do NOT reuse `usd` for those —
 * `usd` additionally means "this is a real-money bucket" to the loop throttle's
 * overage guard, and mislabelling a plain plan window as `usd` parks loops on
 * a phantom overage. See {@link ProviderQuotaWindow.overage}.
 */
export type QuotaUnit = 'requests' | 'messages' | 'tokens' | 'usd' | 'percent';

/**
 * A single quota window for a provider. A provider can publish multiple
 * windows in one snapshot (e.g. Claude Pro: 5-hour-messages + weekly-messages).
 */
export interface ProviderQuotaWindow {
  kind: QuotaKind;
  /**
   * Stable id for the window. Convention: `<provider>.<short-name>` so the
   * UI can keep a window's position stable across refreshes.
   * Examples: `claude.5h-messages`, `claude.weekly-messages`,
   * `copilot.monthly-premium`, `anthropic.per-minute-tokens`.
   */
  id: string;
  /** Human label for display in the UI. */
  label: string;
  unit: QuotaUnit;
  /** Used so far in this window. >= 0. */
  used: number;
  /** Cap for this window. 0 means "unknown" or "unlimited"; UI must handle. */
  limit: number;
  /**
   * Remaining capacity. Convenience field — equals `limit - used` when
   * `limit > 0`, NaN otherwise. Probes should compute this so the UI never
   * has to.
   */
  remaining: number;
  /**
   * Epoch ms when this window resets, or `null` if rolling/unknown.
   * UI uses this to render "resets at 4:18 PM" / "resets in 23 min".
   */
  resetsAt: number | null;
  /**
   * True when consuming this window spends real money beyond the plan
   * allowance (Claude extra-usage credits, Cursor/Grok on-demand spend).
   * The loop throttle's overage guard keys off this, and a probe must set it
   * explicitly rather than relying on `unit`: a window can be denominated in
   * percent and still be paid overage, and — the bug this field exists to
   * prevent — a plain plan window can be denominated in USD without being
   * overage at all. Omitted means "fall back to `unit === 'usd'`".
   */
  overage?: boolean;
}

/** How a snapshot was obtained — drives the freshness UI. */
export type QuotaSource =
  | 'header'         // Parsed from rate-limit headers in adapter response
  | 'slash-command'  // Active scrape via /usage or equivalent
  | 'cli-result'     // Pulled from the per-turn `result` payload
  | 'admin-api'      // Provider's billing/admin REST endpoint
  | 'inferred';      // Computed from observed activity, no first-party signal

/**
 * The latest known quota state for one provider. We keep one of these per
 * provider; older snapshots are discarded.
 */
export interface ProviderQuotaSnapshot {
  provider: ProviderId;
  /** Epoch ms when the snapshot was produced. */
  takenAt: number;
  source: QuotaSource;
  /**
   * Whether the probe ran successfully. False snapshots carry `error` so the
   * UI can show "stale: <reason>" without throwing the previous good data away.
   */
  ok: boolean;
  error?: string;
  /**
   * True when the failure (or stale data) is due to an authentication problem
   * the user can fix by signing in again — e.g. an expired Cursor session token
   * or a Gemini/Antigravity refresh token that no longer works. The UI surfaces
   * this as an actionable "reauth needed" affordance rather than a generic
   * error, and it survives even when last-known windows are still shown.
   */
  needsReauth?: boolean;
  /**
   * True when the provider's CLI is not installed on this machine. Quota for
   * such providers is deliberately not probed (credential files or a shared
   * usage-monitor snapshot could still produce numbers), and the UI hides the
   * provider from the quota strip/popover entirely.
   */
  cliNotInstalled?: boolean;
  /**
   * True when this provider's quota is not applicable under the current
   * configuration (e.g. OpenCode's MiMo Token Plan numbers only apply when
   * the configured model is a `xiaomi-token-plan-*` one). Unlike returning
   * `null` from a probe — which means "no fresh info, keep showing the last
   * snapshot" — `notApplicable` REPLACES any stored snapshot so a stale
   * allowance from a since-abandoned configuration cannot linger on screen.
   * The UI hides the provider entirely, the same as `cliNotInstalled`.
   */
  notApplicable?: true;
  /**
   * True on a pushed update when the account has left the pool and its figures are no longer held: a view that caches
   * snapshots drops its entry instead of storing this one.
   */
  accountRemoved?: true;
  /** May be empty if the probe ran but found no useful windows. */
  windows: ProviderQuotaWindow[];
  /**
   * The provider's own verdict on whether the account can run a turn, when it
   * publishes one (Codex; Claude from a full usage-endpoint reply). Window
   * percentages alone cannot answer that: an account whose plan window is at
   * 100% still runs on purchased credits.
   */
  usageAccess?: ProviderUsageAccess;
  /**
   * True when a Claude usage reply says no 5-hour limit is in force (`five_hour: null`, as Ultra plans report), so the
   * all-models week alone decides whether the account can run. Absent when the reply left the 5-hour figure out.
   */
  noFiveHourLimit?: true;
  /**
   * Account-pool profile this snapshot describes. Absent for the legacy
   * profile, whose snapshot is the provider-level one.
   */
  accountProfileId?: string;
  /**
   * Plan tier when the probe can determine it: 'pro' | 'max' | 'team' |
   * 'enterprise' | 'api' | 'free'. Free-form so probes can return
   * provider-specific labels (e.g. 'copilot-pro+').
   */
  plan?: string;
}

/** Provider-reported permission to use an account. Null fields are unknown. */
export interface ProviderUsageAccess {
  /** The plan's included usage is allowed right now. */
  ordinaryUsageAllowed: boolean | null;
  /**
   * Purchased credits (or an unlimited allowance) can pay for turns once the
   * included usage is spent. False when the balance is empty or a spend limit
   * has been reached.
   */
  creditsAvailable: boolean | null;
  /**
   * Epoch ms the verdict was observed, when older than the snapshot carrying
   * it (a live update that re-stamps windows but says nothing about access).
   * Absent means the snapshot's `takenAt`.
   */
  observedAt?: number;
}

/** Claude quota windows that limit every model on the account; the others are model-scoped. */
export const CLAUDE_ACCOUNT_WIDE_QUOTA_WINDOW_IDS: ReadonlySet<string> = new Set(['claude.5h', 'claude.weekly']);

/** Whether a Claude reading covers every account-wide limit its plan has: the week, and the 5 hours unless it has none. */
export function claudeReadingCoversAccount(windows: readonly Pick<ProviderQuotaWindow, 'id'>[], noFiveHourLimit = false): boolean {
  return [...CLAUDE_ACCOUNT_WIDE_QUOTA_WINDOW_IDS].every((id) =>
    (noFiveHourLimit && id === 'claude.5h') || windows.some((window) => window.id === id));
}

/** Aggregate state held in the renderer store and main-process service. */
export interface ProviderQuotaState {
  snapshots: Record<ProviderId, ProviderQuotaSnapshot | null>;
  /** Snapshots for non-legacy account-pool profiles (Claude/Codex), one per profile. */
  accountSnapshots?: ProviderQuotaSnapshot[];
}

/** Snapshot key: the provider for the legacy profile, else `provider:profileId`. */
export function providerQuotaKey(provider: ProviderId, accountProfileId?: string | null): string {
  return accountProfileId && accountProfileId !== 'legacy' ? `${provider}:${accountProfileId}` : provider;
}

/**
 * Threshold-crossing alert emitted when a window passes a percentage marker
 * (50/75/90/100). The same window won't re-fire the same threshold until the
 * underlying snapshot is replaced — same pattern as CostTracker budget alerts.
 */
export interface ProviderQuotaAlert {
  provider: ProviderId;
  window: ProviderQuotaWindow;
  /** Percentage threshold crossed (one of [50, 75, 90, 100]). */
  threshold: number;
  /** Epoch ms. */
  timestamp: number;
}

/**
 * Early-warning alert for a quota window that is being consumed faster than
 * the window is elapsing. Only windows with a known fixed duration can emit
 * this alert, so calendar/unknown windows never get a fabricated pace.
 */
export interface ProviderQuotaPacingAlert {
  provider: ProviderId;
  window: ProviderQuotaWindow;
  utilizationPercent: number;
  elapsedPercent: number;
  utilizationThresholdPercent: number;
  latestElapsedPercent: number;
  timestamp: number;
}
