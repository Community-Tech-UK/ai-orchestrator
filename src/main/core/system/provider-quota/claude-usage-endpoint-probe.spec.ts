import { describe, it, expect, vi } from 'vitest';
import {
  ClaudeUsageEndpointProbe,
  claudeUsageAccess,
  parseUsagePayload,
  type UsageFetch,
} from './claude-usage-endpoint-probe';
const logs = vi.hoisted(() => ({ warn: vi.fn(), debug: vi.fn() }));
vi.mock('../../../logging/logger', () => ({ getLogger: () => logs }));

import type { CredentialResult } from './claude-credentials-reader';

function reader(result: CredentialResult): { read: () => Promise<CredentialResult> } {
  return { read: async () => result };
}

const VALID_CREDENTIAL: CredentialResult = {
  credential: { accessToken: 'TEST_OAUTH_PLACEHOLDER', expiresAt: Date.now() + 1_000_000, subscriptionType: 'max' },
};

/** A realistic oauth/usage payload (utilization is a 0–100 percentage). */
const USAGE_BODY = {
  five_hour: { utilization: 35.0, resets_at: '2026-06-05T15:00:00+00:00' },
  seven_day: { utilization: 14.0, resets_at: '2026-06-12T20:00:00+00:00' },
  seven_day_sonnet: { utilization: 39.0, resets_at: '2026-06-09T14:00:00+00:00' },
  seven_day_opus: null,
  seven_day_oauth_apps: null,
  limits: [
    { group: 'weekly', kind: 'weekly_all', percent: 14, resets_at: '2026-06-12T20:00:00+00:00', scope: null },
    {
      group: 'weekly',
      kind: 'weekly_scoped',
      percent: 10,
      resets_at: '2026-06-12T20:00:01+00:00',
      scope: { model: { display_name: 'Fable', id: null }, surface: null },
    },
  ],
  extra_usage: { is_enabled: true, monthly_limit: 1700, used_credits: 190.0, utilization: 11.18, currency: 'EUR' },
};

function fetchUsage(status: number, body: unknown): UsageFetch {
  return async () => ({ status, body });
}

const signal = () => new AbortController().signal;

describe('ClaudeUsageEndpointProbe', () => {
  describe('happy path', () => {
    it('produces windows for each present bucket', async () => {
      const probe = new ClaudeUsageEndpointProbe({
        credentialsReader: reader(VALID_CREDENTIAL),
        fetchUsage: fetchUsage(200, USAGE_BODY),
      });
      const snap = await probe.probe({ signal: signal() });
      expect(snap!.ok).toBe(true);
      expect(snap!.provider).toBe('claude');
      expect(snap!.source).toBe('admin-api');
      expect(snap!.plan).toBe('max');

      const byId = Object.fromEntries(snap!.windows.map((w) => [w.id, w]));
      expect(byId['claude.5h'].used).toBe(35);
      expect(byId['claude.5h'].limit).toBe(100);
      expect(byId['claude.5h'].remaining).toBe(65);
      expect(byId['claude.5h'].resetsAt).toBe(Date.parse('2026-06-05T15:00:00+00:00'));
      expect(byId['claude.weekly'].used).toBe(14);
      expect(byId['claude.weekly-sonnet'].used).toBe(39);
      expect(byId['claude.weekly-fable'].used).toBe(10);
      expect(byId['claude.weekly-fable'].label).toBe('Weekly (Fable)');
      expect(byId['claude.weekly-fable'].resetsAt).toBe(Date.parse('2026-06-12T20:00:01+00:00'));
      // opus is null → no window
      expect(byId['claude.weekly-opus']).toBeUndefined();
      // extra_usage enabled → credits window
      expect(byId['claude.credits'].unit).toBe('usd');
      expect(byId['claude.credits'].used).toBe(190);
      expect(byId['claude.credits'].limit).toBe(1700);
      // Genuinely paid spend, so the loop overage guard must fire on it. Stated
      // explicitly rather than inferred from `unit`, which is what let Cursor's
      // and Grok's percent-valued plan windows masquerade as overage.
      expect(byId['claude.credits'].overage).toBe(true);
      expect(byId['claude.5h'].overage).toBeUndefined();
    });

    it('omits the credits window when extra usage is disabled', () => {
      const windows = parseUsagePayload({
        five_hour: { utilization: 5, resets_at: null },
        extra_usage: { is_enabled: false, monthly_limit: null, used_credits: null, utilization: null },
      });
      expect(windows.find((w) => w.id === 'claude.credits')).toBeUndefined();
      expect(windows).toHaveLength(1);
    });

    it('clamps out-of-range utilization', () => {
      const windows = parseUsagePayload({
        five_hour: { utilization: 130, resets_at: null },
        seven_day: { utilization: -5, resets_at: null },
      });
      expect(windows[0].used).toBe(100);
      expect(windows[1].used).toBe(0);
    });
  });

  describe('included-usage verdict', () => {
    it('reports usage allowed when both account-wide windows are present and no plan window is full', async () => {
      const probe = new ClaudeUsageEndpointProbe({
        credentialsReader: reader(VALID_CREDENTIAL),
        fetchUsage: fetchUsage(200, USAGE_BODY),
      });
      const snap = await probe.probe({ signal: signal() });
      expect(snap!.usageAccess).toEqual({ ordinaryUsageAllowed: true, creditsAvailable: null });
    });

    it('reports usage not allowed when an account-wide window is full', () => {
      expect(claudeUsageAccess(parseUsagePayload({ ...USAGE_BODY, five_hour: { utilization: 100, resets_at: null } })))
        .toEqual({ ordinaryUsageAllowed: false, creditsAvailable: null });
      expect(claudeUsageAccess(parseUsagePayload({ seven_day: { utilization: 100, resets_at: null } })))
        .toEqual({ ordinaryUsageAllowed: false, creditsAvailable: null });
    });

    it('gives no verdict for a partial reply, and an unknown one when only a model-scoped window is full', () => {
      const unknown = { ordinaryUsageAllowed: null, creditsAvailable: null };
      expect(claudeUsageAccess(parseUsagePayload({ five_hour: { utilization: 2, resets_at: null } }))).toBeNull();
      expect(claudeUsageAccess(parseUsagePayload({ ...USAGE_BODY, seven_day_opus: { utilization: 100, resets_at: null } })))
        .toEqual(unknown);
      const fableFull = USAGE_BODY.limits.map((limit) => (limit.kind === 'weekly_scoped' ? { ...limit, percent: 100 } : limit));
      expect(claudeUsageAccess(parseUsagePayload({ ...USAGE_BODY, limits: fableFull }))).toEqual(unknown);
    });

    it('judges a named model only by the windows that apply to it', () => {
      const fableFull = parseUsagePayload({
        ...USAGE_BODY,
        limits: USAGE_BODY.limits.map((limit) => (limit.kind === 'weekly_scoped' ? { ...limit, percent: 100 } : limit)),
      });
      expect(claudeUsageAccess(fableFull, 'opus')).toEqual({ ordinaryUsageAllowed: true, creditsAvailable: null });
      expect(claudeUsageAccess(fableFull, 'claude-fable-5-2')).toEqual({ ordinaryUsageAllowed: null, creditsAvailable: null });
      const allSpent = parseUsagePayload({ ...USAGE_BODY, seven_day: { utilization: 100, resets_at: null } });
      expect(claudeUsageAccess(allSpent, 'opus')).toEqual({ ordinaryUsageAllowed: false, creditsAvailable: null });
    });

    it('needs only the week on a plan whose reply says there is no 5-hour limit', async () => {
      const probeWith = (body: unknown) => new ClaudeUsageEndpointProbe({
        credentialsReader: reader(VALID_CREDENTIAL), fetchUsage: fetchUsage(200, body),
      }).probe({ signal: signal() });

      const ultra = await probeWith({ ...USAGE_BODY, five_hour: null });
      expect(ultra).toMatchObject({ noFiveHourLimit: true, usageAccess: { ordinaryUsageAllowed: true } });
      expect(ultra!.windows.some((w) => w.id === 'claude.5h')).toBe(false);

      const spentWeek = await probeWith({ ...USAGE_BODY, five_hour: null, seven_day: { utilization: 100, resets_at: null } });
      expect(spentWeek!.usageAccess).toMatchObject({ ordinaryUsageAllowed: false });

      const leftOut = await probeWith({ ...USAGE_BODY, five_hour: undefined });
      expect(leftOut!.usageAccess).toBeUndefined();
      expect(leftOut!.noFiveHourLimit).toBeUndefined();
    });

    it('ignores the extra-usage credits window', () => {
      const creditsSpent = { ...USAGE_BODY, extra_usage: { ...USAGE_BODY.extra_usage, used_credits: 1700 } };
      expect(claudeUsageAccess(parseUsagePayload(creditsSpent))).toEqual({ ordinaryUsageAllowed: true, creditsAvailable: null });
    });
  });

  describe('credential failures', () => {
    it('reports signed-out when no token is found', async () => {
      const probe = new ClaudeUsageEndpointProbe({
        credentialsReader: reader({ credential: null, reason: 'not-found' }),
        fetchUsage: fetchUsage(200, USAGE_BODY),
      });
      const snap = await probe.probe({ signal: signal() });
      expect(snap!.ok).toBe(false);
      expect(snap!.error).toMatch(/not signed in/i);
    });

    it('reports expired token without attempting a fetch', async () => {
      let fetched = false;
      const probe = new ClaudeUsageEndpointProbe({
        credentialsReader: reader({ credential: null, reason: 'expired' }),
        fetchUsage: async () => {
          fetched = true;
          return { status: 200, body: USAGE_BODY };
        },
      });
      const snap = await probe.probe({ signal: signal() });
      expect(fetched).toBe(false);
      expect(snap!.error).toMatch(/expired/i);
      expect(snap!.needsReauth).toBeFalsy();
    });
  });

  describe('HTTP failures', () => {
    it('maps 401 to a re-login message', async () => {
      const probe = new ClaudeUsageEndpointProbe({
        credentialsReader: reader(VALID_CREDENTIAL),
        fetchUsage: fetchUsage(401, null),
      });
      const snap = await probe.probe({ signal: signal() });
      expect(snap!.ok).toBe(false);
      expect(snap!.error).toMatch(/rejected|refresh/i);
      expect(snap!.needsReauth).toBe(true);
    });

    it('maps 429 to a rate-limit message', async () => {
      const probe = new ClaudeUsageEndpointProbe({
        credentialsReader: reader(VALID_CREDENTIAL),
        fetchUsage: fetchUsage(429, null),
      });
      const snap = await probe.probe({ signal: signal() });
      expect(snap!.error).toMatch(/rate-limit/i);
    });

    it('maps a thrown fetch error to ok=false', async () => {
      const probe = new ClaudeUsageEndpointProbe({
        credentialsReader: reader(VALID_CREDENTIAL),
        fetchUsage: async () => {
          throw Object.assign(new Error('aborted'), { name: 'AbortError' });
        },
      });
      const snap = await probe.probe({ signal: signal() });
      expect(snap!.ok).toBe(false);
      expect(snap!.error).toMatch(/abort|timed out/i);
    });

    it('handles a 2xx with a non-object body', async () => {
      const probe = new ClaudeUsageEndpointProbe({
        credentialsReader: reader(VALID_CREDENTIAL),
        fetchUsage: fetchUsage(200, 'not json'),
      });
      const snap = await probe.probe({ signal: signal() });
      expect(snap!.ok).toBe(false);
      expect(snap!.error).toMatch(/unexpected body/i);
    });
  });
});


describe('Claude quota cooldown', () => {
  it('waits after 429, expires at the deadline, and force bypasses it', async () => {
    const fetch = vi.fn(async () => ({ status: 429, body: null, retryAfterMs: 120_000 }));
    vi.useFakeTimers();
    try {
      const probe = new ClaudeUsageEndpointProbe({ credentialsReader: reader(VALID_CREDENTIAL), fetchUsage: fetch });
      expect((await probe.probe({ signal: signal() }))?.ok).toBe(false);
      expect(await probe.probe({ signal: signal() })).toBeNull();
      expect(fetch).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(120_000);
      await probe.probe({ signal: signal() });
      expect(fetch).toHaveBeenCalledTimes(2);
      await probe.probe({ signal: signal(), force: true });
      expect(fetch).toHaveBeenCalledTimes(3);
    } finally { vi.useRealTimers(); }
  });
  it.each([[undefined, 300_000], [10_000, 60_000], [7_200_000, 3_600_000]])('clamps a delay of %s to %s', async (retryAfterMs, delay) => {
    const fetch = vi.fn(async () => ({ status: 429, body: null, retryAfterMs }));
    vi.useFakeTimers();
    try {
      const probe = new ClaudeUsageEndpointProbe({ credentialsReader: reader(VALID_CREDENTIAL), fetchUsage: fetch });
      await probe.probe({ signal: signal() });
      vi.advanceTimersByTime(delay - 1);
      expect(await probe.probe({ signal: signal() })).toBeNull();
      vi.advanceTimersByTime(1);
      await probe.probe({ signal: signal() });
      expect(fetch).toHaveBeenCalledTimes(2);
    } finally { vi.useRealTimers(); }
  });
});


describe('production quota Retry-After header', () => {
  it('reads the HTTP-date header through the real fetch wrapper and logs the 429 cooldown', async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-10-10T12:00:00Z'));
    const fetch = vi.fn(async () => new Response('', { status: 429, headers: { 'Retry-After': 'Sat, 10 Oct 2026 12:02:00 GMT' } }));
    vi.stubGlobal('fetch', fetch);
    try {
      const probe = new ClaudeUsageEndpointProbe({ credentialsReader: reader(VALID_CREDENTIAL) });
      expect((await probe.probe({ signal: signal() }))?.ok).toBe(false);
      expect(await probe.probe({ signal: signal() })).toBeNull();
      vi.advanceTimersByTime(120_000);
      await probe.probe({ signal: signal() });
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(logs.warn).toHaveBeenCalledWith('Claude usage endpoint rate-limited', { retryAfterMs: 120_000, cooldownUntil: Date.parse('2026-10-10T12:02:00Z') });
    } finally { vi.unstubAllGlobals(); vi.useRealTimers(); }
  });
});
