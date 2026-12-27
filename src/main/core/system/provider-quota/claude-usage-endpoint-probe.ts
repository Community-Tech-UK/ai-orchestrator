/**
 * ClaudeUsageEndpointProbe
 *
 * The real Claude quota probe: reads the on-machine OAuth token (read-only,
 * see {@link ClaudeCredentialsReader}) and calls Anthropic's undocumented
 * `GET https://api.anthropic.com/api/oauth/usage` endpoint — the same data
 * that powers Claude Code's `/usage` slash command.
 *
 * The endpoint returns a utilization percentage (0–100) and an ISO-8601
 * `resets_at` for each rate-limit "bucket":
 *
 *   {
 *     "five_hour":        { "utilization": 35.0, "resets_at": "…" } | null,
 *     "seven_day":        { "utilization": 14.0, "resets_at": "…" } | null,
 *     "seven_day_sonnet": { "utilization": 39.0, "resets_at": "…" } | null,
 *     "seven_day_opus":   { … } | null,
 *     "limits":           [{ "kind": "weekly_scoped", "percent": 10.0,
 *                            "scope": { "model": { "display_name": "Fable" }}}],
 *     "extra_usage":      { "is_enabled": true, "monthly_limit": 100000,
 *                           "used_credits": 0.0, "utilization": 11.18,
 *                           "currency": "EUR" } | null,
 *     …
 *   }
 *
 * Each bucket becomes a `ProviderQuotaWindow` with `used` = utilization and
 * `limit` = 100 (so the existing 75/90/100 % threshold machinery just works).
 * `extra_usage` becomes a USD "credits" window — the real-money overage guard.
 *
 * A reply is also the account's included-usage verdict ({@link claudeUsageAccess}):
 * it is what lets a recorded limit lift before its recorded reset time when
 * Anthropic resets the account early.
 *
 * Best-effort by design: the endpoint is undocumented and may change or rate-
 * limit the poll. Any failure (no token after Claude Code was asked to refresh,
 * HTTP error, bad shape) resolves to an `ok: false` snapshot with a
 * human-readable `error`; we never throw and never hard-depend on it.
 */

import {
  CLAUDE_ACCOUNT_WIDE_QUOTA_WINDOW_IDS,
  claudeReadingCoversAccount,
  type ProviderQuotaSnapshot,
  type ProviderQuotaWindow,
  type ProviderUsageAccess,
} from '../../../../shared/types/provider-quota.types';
import {
  clampQuotaPercent,
  quotaRemaining,
} from '../../../../shared/util/provider-quota-format';
import type { ProviderQuotaProbe } from '../provider-quota-service';
import { weeklyWindowAppliesTo } from '../../../providers/account-pool/weekly-window-model';
import {
  ClaudeCredentialsReader,
  type CredentialFailureReason,
} from './claude-credentials-reader';
import { getLogger } from '../../../logging/logger';

import { parseRetryAfterMs, quotaCooldownMs } from './quota-refresh-policy';

const logger = getLogger('ClaudeUsageEndpointProbe');

const USAGE_URL = 'https://api.anthropic.com/api/oauth/usage';
const OAUTH_BETA = 'oauth-2025-04-20';
const ANTHROPIC_VERSION = '2023-06-01';
/** Sent so the undocumented endpoint doesn't aggressively rate-limit us. */
const USER_AGENT = 'claude-code/2.0.32';
const DEFAULT_TIMEOUT_MS = 10_000;

/** Pluggable HTTP fetch returning the raw `oauth/usage` body. Tests inject a fake. */
export type UsageFetch = (
  token: string,
  opts: { signal: AbortSignal; timeoutMs: number },
) => Promise<{ status: number; body: unknown; retryAfterMs?: number }>;

export interface ClaudeUsageEndpointProbeOptions {
  /** Injected credentials reader (tests). Defaults to a real keychain/file reader. */
  credentialsReader?: Pick<ClaudeCredentialsReader, 'read'>;
  /** Injected fetch (tests). Defaults to a global-`fetch` wrapper. */
  fetchUsage?: UsageFetch;
  /** Request timeout in ms. Defaults to 10s. */
  timeoutMs?: number;
  /** Account-pool profile this probe reads (decision D6). Absent for the legacy probe. */
  accountProfileId?: string;
}

/** Shape of one time-based bucket in the `oauth/usage` payload. */
interface UsageBucket {
  utilization?: number | null;
  resets_at?: string | null;
}

/** Shape of the `extra_usage` (credits/overage) bucket. */
interface ExtraUsageBucket {
  is_enabled?: boolean;
  monthly_limit?: number | null;
  used_credits?: number | null;
  utilization?: number | null;
  currency?: string;
}

interface UsageLimit {
  kind?: string | null;
  percent?: number | null;
  resets_at?: string | null;
  scope?: {
    model?: {
      display_name?: string | null;
      id?: string | null;
    } | null;
  } | null;
}

interface UsagePayload {
  five_hour?: UsageBucket | null;
  seven_day?: UsageBucket | null;
  seven_day_sonnet?: UsageBucket | null;
  seven_day_opus?: UsageBucket | null;
  limits?: UsageLimit[] | null;
  extra_usage?: ExtraUsageBucket | null;
}

/** Buckets we render, in display order, with stable ids + labels. */
const TIME_BUCKETS: readonly {
  key: keyof UsagePayload;
  id: string;
  label: string;
}[] = [
  { key: 'five_hour', id: 'claude.5h', label: '5-hour session' },
  { key: 'seven_day', id: 'claude.weekly', label: 'Weekly (all models)' },
  { key: 'seven_day_sonnet', id: 'claude.weekly-sonnet', label: 'Weekly (Sonnet)' },
  { key: 'seven_day_opus', id: 'claude.weekly-opus', label: 'Weekly (Opus)' },
];

const CREDITS_WINDOW_ID = 'claude.credits';

export class ClaudeUsageEndpointProbe implements ProviderQuotaProbe {
  readonly provider = 'claude' as const;
  readonly accountProfileId?: string;

  private readonly credentialsReader: Pick<ClaudeCredentialsReader, 'read'>;
  private readonly fetchUsage: UsageFetch;
  private readonly timeoutMs: number;
  private cooldownUntil = 0;

  constructor(opts: ClaudeUsageEndpointProbeOptions = {}) {
    this.credentialsReader = opts.credentialsReader ?? new ClaudeCredentialsReader();
    this.fetchUsage = opts.fetchUsage ?? defaultFetchUsage;
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    if (opts.accountProfileId) this.accountProfileId = opts.accountProfileId;
  }

  async probe({ signal, force }: { signal: AbortSignal; force?: boolean }): Promise<ProviderQuotaSnapshot | null> {
    const takenAt = Date.now();
    if (!force && takenAt < this.cooldownUntil) return null;

    const { credential, reason } = await this.credentialsReader.read();
    if (!credential) {
      // An expired access token is a transient skip, not a sign-in problem.
      // The reader does not launch a refresh: a rejected one erases the login.
      // Last-known bars stay until a Claude Code session renews the token.
      return failedSnapshot(takenAt, describeCredentialFailure(reason), {
        needsReauth: reason === 'denied' || reason === 'not-found' || reason === 'malformed',
      });
    }

    let status: number;
    let body: unknown;
    let retryAfterMs: number | undefined;
    try {
      ({ status, body, retryAfterMs } = await this.fetchUsage(credential.accessToken, {
        signal,
        timeoutMs: this.timeoutMs,
      }));
    } catch (err) {
      return failedSnapshot(takenAt, classifyFetchError(err));
    }

    if (status === 401 || status === 403) {
      return failedSnapshot(
        takenAt,
        'Claude OAuth token rejected (401/403) — use this account in Claude Code to refresh',
        { needsReauth: true },
      );
    }
    if (status === 429) {
      this.cooldownUntil = Math.max(this.cooldownUntil, Date.now() + quotaCooldownMs(retryAfterMs));
      logger.warn('Claude usage endpoint rate-limited', { retryAfterMs, cooldownUntil: this.cooldownUntil });
      return failedSnapshot(takenAt, 'Claude usage endpoint rate-limited (429)');
    }
    if (status < 200 || status >= 300) {
      return failedSnapshot(takenAt, `Claude usage endpoint returned HTTP ${status}`);
    }

    if (body === null || typeof body !== 'object') {
      return failedSnapshot(takenAt, 'Claude usage endpoint returned an unexpected body');
    }

    const windows = parseUsagePayload(body as UsagePayload);
    const noFiveHourLimit = (body as UsagePayload).five_hour === null;
    const usageAccess = claudeUsageAccess(windows, null, noFiveHourLimit);
    return {
      provider: 'claude',
      takenAt,
      source: 'admin-api',
      ok: true,
      plan: credential.subscriptionType?.toLowerCase(),
      windows,
      ...(usageAccess ? { usageAccess } : {}),
      ...(noFiveHourLimit ? { noFiveHourLimit } : {}),
    };
  }
}

/**
 * Whether the plan's included usage can run a turn, from one `oauth/usage`
 * reply. Allowed only when the reply covers both account-wide windows (only
 * the week when `noFiveHourLimit`: the plan has no 5-hour limit) and no
 * plan window that counts is full (without a model, every model's own window
 * counts). Not allowed when an
 * account-wide window is full. A partial reply gives no verdict (null). A
 * complete reply where only one model's own window is full gives an unknown
 * verdict: the account-wide answer depends on the model, and the bridge keeps
 * this reply's time on it so a later per-model reading is dated correctly
 * (`usageAccessForModel`). Given a model, only the windows that apply to it
 * count (`weeklyWindowAppliesTo`), so a spent Fable allowance still leaves an
 * Opus session's verdict "allowed". Extra-usage credits are left unknown; the
 * credits window is not a plan window.
 */
export function claudeUsageAccess(
  windows: readonly ProviderQuotaWindow[],
  model?: string | null,
  noFiveHourLimit = false,
): ProviderUsageAccess | null {
  const planWindows = windows.filter((w) => w.id !== CREDITS_WINDOW_ID);
  const accountWide = planWindows.filter((w) => CLAUDE_ACCOUNT_WIDE_QUOTA_WINDOW_IDS.has(w.id));
  if (accountWide.some((w) => w.used >= w.limit)) return { ordinaryUsageAllowed: false, creditsAvailable: null };
  if (!claudeReadingCoversAccount(accountWide, noFiveHourLimit)) return null;
  const counted = model ? planWindows.filter((w) => weeklyWindowAppliesTo(w, model)) : planWindows;
  if (counted.some((w) => w.used >= w.limit)) return { ordinaryUsageAllowed: null, creditsAvailable: null };
  return { ordinaryUsageAllowed: true, creditsAvailable: null };
}

// ─── parsing ─────────────────────────────────────────────────────────────

/** Convert the raw `oauth/usage` payload into quota windows. Exported for tests. */
export function parseUsagePayload(payload: UsagePayload): ProviderQuotaWindow[] {
  const windows: ProviderQuotaWindow[] = [];

  for (const bucket of TIME_BUCKETS) {
    const raw = payload[bucket.key] as UsageBucket | null | undefined;
    if (!raw || typeof raw.utilization !== 'number') continue;
    const used = clampQuotaPercent(raw.utilization);
    windows.push({
      kind: 'rolling-window',
      id: bucket.id,
      label: bucket.label,
      unit: 'messages',
      used,
      limit: 100,
      remaining: quotaRemaining(100, used),
      resetsAt: parseResetsAt(raw.resets_at),
    });
  }

  appendScopedLimitWindows(windows, payload.limits);

  const extra = payload.extra_usage;
  if (extra && extra.is_enabled) {
    // Credits are reported in cents; keep raw values (the used/limit ratio is
    // scale-invariant for thresholds, and the UI divides by 100 for display).
    const used = numberOr(extra.used_credits, 0);
    const limit = numberOr(extra.monthly_limit, 0);
    windows.push({
      kind: 'calendar-period',
      id: CREDITS_WINDOW_ID,
      label: 'Extra usage credits',
      unit: 'usd',
      used,
      limit,
      remaining: limit > 0 ? quotaRemaining(limit, used) : Number.NaN,
      resetsAt: null,
      // Genuinely real money beyond the plan allowance — the loop overage guard
      // should fire on this one.
      overage: true,
    });
  }

  return windows;
}

function appendScopedLimitWindows(windows: ProviderQuotaWindow[], limits: UsageLimit[] | null | undefined): void {
  if (!Array.isArray(limits)) return;

  const seenIds = new Set(windows.map((w) => w.id));
  for (const limit of limits) {
    if (limit.kind !== 'weekly_scoped' || typeof limit.percent !== 'number') continue;
    const modelName = limit.scope?.model?.display_name?.trim();
    if (!modelName) continue;

    const id = `claude.weekly-${slug(modelName)}`;
    if (seenIds.has(id)) continue;

    const used = clampQuotaPercent(limit.percent);
    windows.push({
      kind: 'rolling-window',
      id,
      label: `Weekly (${modelName})`,
      unit: 'messages',
      used,
      limit: 100,
      remaining: quotaRemaining(100, used),
      resetsAt: parseResetsAt(limit.resets_at),
    });
    seenIds.add(id);
  }
}

function numberOr(n: number | null | undefined, fallback: number): number {
  return typeof n === 'number' && Number.isFinite(n) ? n : fallback;
}

/** ISO-8601 → epoch ms, or null when absent/unparseable. */
function parseResetsAt(value: string | null | undefined): number | null {
  if (typeof value !== 'string' || value.length === 0) return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : ms;
}

function slug(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'model';
}

// ─── helpers ───────────────────────────────────────────────────────────────

function failedSnapshot(
  takenAt: number,
  error: string,
  extra?: { needsReauth?: boolean },
): ProviderQuotaSnapshot {
  return {
    provider: 'claude',
    takenAt,
    source: 'admin-api',
    ok: false,
    error,
    windows: [],
    needsReauth: extra?.needsReauth,
  };
}

function describeCredentialFailure(reason: CredentialFailureReason | undefined): string {
  switch (reason) {
    case 'expired':
      return 'Claude OAuth access token expired (left unchanged until Claude Code renews it)';
    case 'denied':
      return 'Keychain access denied reading the Claude OAuth token';
    case 'malformed':
      return 'Stored Claude OAuth credential is malformed';
    case 'unsupported':
      return 'No known Claude credential location on this platform';
    case 'not-found':
    default:
      return 'Claude Code is not signed in (no OAuth token found)';
  }
}

function classifyFetchError(err: unknown): string {
  if (typeof err === 'object' && err !== null && 'name' in err) {
    const name = (err as { name?: unknown }).name;
    if (name === 'AbortError') return 'Claude usage request aborted/timed out';
  }
  return err instanceof Error
    ? `Claude usage request failed: ${err.message}`
    : 'Claude usage request failed';
}

/** Production fetch wrapper around the global `fetch` with a timeout. */
const defaultFetchUsage: UsageFetch = async (token, { signal, timeoutMs }) => {
  const timeoutController = new AbortController();
  const timer = setTimeout(() => timeoutController.abort(), timeoutMs);
  // Abort if either the caller's signal or our timeout fires.
  const onCallerAbort = () => timeoutController.abort();
  if (signal.aborted) timeoutController.abort();
  else signal.addEventListener('abort', onCallerAbort, { once: true });

  try {
    const response = await fetch(USAGE_URL, {
      method: 'GET',
      signal: timeoutController.signal,
      headers: {
        Accept: 'application/json, text/plain, */*',
        'Content-Type': 'application/json',
        'User-Agent': USER_AGENT,
        Authorization: `Bearer ${token}`,
        'anthropic-beta': OAUTH_BETA,
        'anthropic-version': ANTHROPIC_VERSION,
      },
    });
    let body: unknown = null;
    try {
      body = await response.json();
    } catch {
      // Non-JSON body (e.g. an HTML error page). Leave body null; the caller
      // maps non-2xx to an error and a 2xx-with-bad-body to its own message.
      logger.debug('Claude usage endpoint returned a non-JSON body');
    }
    return { status: response.status, body, retryAfterMs: parseRetryAfterMs(response.headers.get('Retry-After'), Date.now()) };
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onCallerAbort);
  }
};
