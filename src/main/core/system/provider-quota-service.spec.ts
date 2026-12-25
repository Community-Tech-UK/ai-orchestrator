import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ProviderQuotaService, clearElapsedQuotaWindows, type ProviderQuotaProbe } from './provider-quota-service';
import { liveTestClaudeSnapshot } from './provider-quota/live-test-claude-snapshot';
import type {
  ProviderId,
  ProviderQuotaAlert,
  ProviderQuotaSnapshot,
} from '../../../shared/types/provider-quota.types';

/** Build a snapshot fragment shaped for `ingestFromAdapter`. */
function makeIngest(
  provider: ProviderId,
  used: number,
  limit: number,
  windowId = `${provider}.test-window`,
  windowOverrides: Partial<ProviderQuotaSnapshot['windows'][number]> = {},
): Omit<ProviderQuotaSnapshot, 'takenAt' | 'source'> {
  return {
    provider,
    ok: true,
    windows: [
      {
        kind: 'rolling-window',
        id: windowId,
        label: 'Test Window',
        unit: 'messages',
        used,
        limit,
        remaining: Math.max(0, limit - used),
        resetsAt: null,
        ...windowOverrides,
      },
    ],
  };
}

/** Build a complete snapshot for probe return values. */
function makeSnapshot(
  provider: ProviderId,
  used: number,
  limit: number,
): ProviderQuotaSnapshot {
  return {
    ...makeIngest(provider, used, limit),
    takenAt: Date.now(),
    source: 'slash-command',
  };
}

/** A probe answer the test releases later, so a refresh can be left waiting on it. */
function deferredSnapshot(): { promise: Promise<ProviderQuotaSnapshot>; resolve: (snapshot: ProviderQuotaSnapshot) => void } {
  let resolve!: (snapshot: ProviderQuotaSnapshot) => void;
  const promise = new Promise<ProviderQuotaSnapshot>((done) => { resolve = done; });
  return { promise, resolve };
}

class FakeProbe implements ProviderQuotaProbe {
  calls = 0;
  constructor(
    public readonly provider: ProviderId,
    private result: ProviderQuotaSnapshot | null,
    public readonly accountProfileId?: string,
  ) {}
  async probe(): Promise<ProviderQuotaSnapshot | null> {
    this.calls += 1;
    return this.result;
  }
}

describe('ProviderQuotaService', () => {
  let svc: ProviderQuotaService;

  beforeEach(() => {
    svc = new ProviderQuotaService();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    svc._resetForTesting();
  });

  describe('initial state', () => {
    it('returns null for every provider', () => {
      const all = svc.getAll();
      expect(all.snapshots.claude).toBeNull();
      expect(all.snapshots.codex).toBeNull();
      expect(all.snapshots.antigravity).toBeNull();
      expect(all.snapshots.copilot).toBeNull();
      expect(all.snapshots.cursor).toBeNull();
    });

    it('getSnapshot returns null when no snapshot stored', () => {
      expect(svc.getSnapshot('claude')).toBeNull();
    });
  });

  describe('ingestFromAdapter', () => {
    it('stores the snapshot with takenAt and default source=header', () => {
      svc.ingestFromAdapter('claude', makeIngest('claude', 10, 100));
      const snap = svc.getSnapshot('claude');
      expect(snap).not.toBeNull();
      expect(snap!.takenAt).toBeGreaterThan(0);
      expect(snap!.source).toBe('header');
      expect(snap!.windows[0].used).toBe(10);
    });

    it('honours an explicit source override', () => {
      svc.ingestFromAdapter('claude', makeIngest('claude', 10, 100), 'cli-result');
      expect(svc.getSnapshot('claude')!.source).toBe('cli-result');
    });

    it('emits quota-updated', () => {
      const handler = vi.fn();
      svc.on('quota-updated', handler);
      svc.ingestFromAdapter('claude', makeIngest('claude', 10, 100));
      expect(handler).toHaveBeenCalledTimes(1);
      expect(handler.mock.calls[0][0].provider).toBe('claude');
    });
  });

  describe('getAll()', () => {
    it('surfaces a stored opencode snapshot (the renderer hydrates from getAll)', async () => {
      svc.registerProbe(new FakeProbe('opencode', makeSnapshot('opencode', 20, 100)));
      await svc.refresh('opencode');
      const all = svc.getAll();
      expect(all.snapshots.opencode).not.toBeNull();
      expect(all.snapshots.opencode!.windows[0].used).toBe(20);
    });

    it('surfaces a stored antigravity snapshot', () => {
      svc.ingestFromAdapter('antigravity', makeIngest('antigravity', 5, 100));
      const all = svc.getAll();
      expect(all.snapshots.antigravity).not.toBeNull();
      expect(all.snapshots.antigravity!.windows[0].used).toBe(5);
    });
  });

  describe('quota pacing', () => {
    it('emits an early pacing warning when a five-hour window is 90% used before 72% elapsed', () => {
      const warnings: unknown[] = [];
      svc.on('quota-pacing-warning', (warning) => warnings.push(warning));
      const now = 1_700_000_000_000;
      vi.spyOn(Date, 'now').mockReturnValue(now);

      svc.ingestFromAdapter(
        'claude',
        makeIngest('claude', 90, 100, 'claude.5h', {
          label: '5-hour messages',
          resetsAt: now + 90 * 60_000,
        }),
      );

      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toMatchObject({
        provider: 'claude',
        utilizationPercent: 90,
        elapsedPercent: 70,
      });
    });
  });

  describe('refresh()', () => {
    it('returns null when no probe is registered', async () => {
      expect(await svc.refresh('codex')).toBeNull();
    });

    it('stores the snapshot returned by the probe', async () => {
      const probe = new FakeProbe('claude', makeSnapshot('claude', 50, 100));
      svc.registerProbe(probe);
      const out = await svc.refresh('claude');
      expect(out).not.toBeNull();
      expect(svc.getSnapshot('claude')).not.toBeNull();
      expect(probe.calls).toBe(1);
    });

    it('retries a transient probe failure through the shared backoff policy', async () => {
      let calls = 0;
      const probe: ProviderQuotaProbe = {
        provider: 'claude',
        async probe() {
          calls += 1;
          if (calls === 1) throw new Error('network timeout');
          return makeSnapshot('claude', 50, 100);
        },
      };
      svc.registerProbe(probe);

      const out = await svc.refresh('claude');

      expect(calls).toBe(2);
      expect(out).toMatchObject({ provider: 'claude', ok: true });
    });

    it('passes force through to the probe only when asked', async () => {
      const seen: Array<boolean | undefined> = [];
      svc.registerProbe({
        provider: 'codex',
        async probe(opts) {
          seen.push(opts.force);
          return null;
        },
      });
      await svc.refresh('codex');
      await svc.refresh('codex', null, { force: true });
      expect(seen).toEqual([undefined, true]);
    });

    it('returns null without storing when probe returns null', async () => {
      const probe = new FakeProbe('claude', null);
      svc.registerProbe(probe);
      const out = await svc.refresh('claude');
      expect(out).toBeNull();
      expect(svc.getSnapshot('claude')).toBeNull();
    });

    it('stores an error snapshot when probe throws', async () => {
      const probe: ProviderQuotaProbe = {
        provider: 'claude',
        async probe() {
          throw new Error('boom');
        },
      };
      svc.registerProbe(probe);
      const out = await svc.refresh('claude');
      expect(out).not.toBeNull();
      expect(out!.ok).toBe(false);
      expect(out!.error).toContain('boom');
      expect(out!.windows).toEqual([]);
      expect(svc.getSnapshot('claude')).not.toBeNull();
    });

    it('treats last-known account bars as reset once their reset time has passed', async () => {
      // The token-usage-monitor fallback while a login is briefly unusable:
      // a reading from three hours ago whose weekly window reset an hour ago.
      const now = Date.now();
      const stale: ProviderQuotaSnapshot = {
        provider: 'claude',
        takenAt: now - 3 * 3_600_000,
        source: 'inferred',
        ok: true,
        windows: [
          { kind: 'rolling-window', id: 'claude.weekly', label: 'weekly', unit: 'percent', used: 100, limit: 100, remaining: 0, resetsAt: now - 3_600_000 },
          { kind: 'rolling-window', id: 'claude.5h', label: '5-hour', unit: 'percent', used: 40, limit: 100, remaining: 60, resetsAt: now + 3_600_000 },
        ],
      };
      svc.registerProbe(new FakeProbe('claude', stale, 'claudecomtech-7e12'));

      await svc.refresh('claude', 'claudecomtech-7e12');

      const stored = svc.getSnapshot('claude', 'claudecomtech-7e12')!;
      expect(stored.takenAt).toBe(stale.takenAt);
      expect(stored.windows[0]).toMatchObject({ id: 'claude.weekly', used: 0, remaining: 100, resetsAt: null });
      expect(stored.windows[1]).toEqual(stale.windows[1]);
    });

    it('keeps a window the provider reported with an already-past reset time', async () => {
      const now = Date.now();
      const snapshot: ProviderQuotaSnapshot = {
        ...makeSnapshot('codex', 100, 100),
        takenAt: now,
      };
      snapshot.windows[0] = { ...snapshot.windows[0], resetsAt: now - 1_000 };
      svc.registerProbe(new FakeProbe('codex', snapshot));

      await svc.refresh('codex');

      expect(svc.getSnapshot('codex')!.windows[0]).toMatchObject({ used: 100, resetsAt: now - 1_000 });
    });

    it('clears an elapsed window kept from an earlier reading when a later probe fails', async () => {
      vi.useFakeTimers();
      try {
        const start = Date.now();
        let next = makeSnapshot('claude', 100, 100);
        next.windows[0] = { ...next.windows[0], resetsAt: start + 60_000 };
        svc.registerProbe({ provider: 'claude', probe: async () => next });
        await svc.refresh('claude');
        expect(svc.getSnapshot('claude')!.windows[0].used).toBe(100);

        vi.setSystemTime(start + 120_000);
        next = {
          provider: 'claude', takenAt: Date.now(), source: 'admin-api', ok: false,
          error: 'Claude OAuth access token expired', windows: [],
        };
        await svc.refresh('claude');

        expect(svc.getSnapshot('claude')!.windows[0]).toMatchObject({ used: 0, resetsAt: null });
      } finally {
        vi.useRealTimers();
      }
    });

    it('makes an elapsed reading\'s "not allowed" verdict unknown but keeps its credits verdict', () => {
      const now = 10_000_000;
      const base: ProviderQuotaSnapshot = {
        ...makeSnapshot('codex', 100, 100),
        takenAt: now - 5_000,
        usageAccess: { ordinaryUsageAllowed: false, creditsAvailable: true },
      };
      base.windows[0] = { ...base.windows[0], resetsAt: now - 1_000 };

      expect(clearElapsedQuotaWindows(base, now).usageAccess).toEqual({ ordinaryUsageAllowed: null, creditsAvailable: true });
      const noCredits = clearElapsedQuotaWindows({ ...base, usageAccess: { ordinaryUsageAllowed: false, creditsAvailable: null } }, now);
      expect(noCredits).not.toHaveProperty('usageAccess');
      const allowed = { ordinaryUsageAllowed: true, creditsAvailable: null };
      expect(clearElapsedQuotaWindows({ ...base, usageAccess: allowed }, now).usageAccess).toEqual(allowed);
    });

    it('clears only windows that reset after the reading and by now', () => {
      const now = 10_000_000;
      const takenAt = now - 5_000;
      const window = makeSnapshot('cursor', 7, 0).windows[0];
      const snapshot: ProviderQuotaSnapshot = {
        ...makeSnapshot('cursor', 7, 0),
        takenAt,
        windows: [
          { ...window, id: 'at-reading', resetsAt: takenAt },
          { ...window, id: 'at-now', resetsAt: now },
          { ...window, id: 'future', resetsAt: now + 1 },
        ],
      };

      const out = clearElapsedQuotaWindows(snapshot, now);

      expect(out.windows.map((w) => [w.id, w.used])).toEqual([['at-reading', 7], ['at-now', 0], ['future', 7]]);
      expect(out.windows[1].remaining).toBeNaN();
      expect(clearElapsedQuotaWindows(out, now)).toBe(out);
    });

    it('keeps the probe takenAt so last-known monitor data does not look fresh', async () => {
      const takenAt = 1_700_000_000_000;
      svc.registerProbe(new FakeProbe('claude', { ...makeSnapshot('claude', 10, 100), takenAt }));
      const out = await svc.refresh('claude');
      expect(out!.takenAt).toBe(takenAt);
    });

    it('keeps last-known windows on a reauth-only failure, with the alarm carried onto them', async () => {
      svc.registerProbe(new FakeProbe('claude', makeSnapshot('claude', 20, 100)));
      await svc.refresh('claude');
      const takenAt = svc.getSnapshot('claude')!.takenAt;
      svc.registerProbe({
        provider: 'claude',
        async probe() {
          return {
            provider: 'claude',
            takenAt: Date.now(),
            source: 'admin-api',
            ok: false,
            needsReauth: true,
            error: 'expired',
            windows: [],
          };
        },
      });
      const out = await svc.refresh('claude');
      // Bars survive (last-known), but the expired login is not hidden behind
      // them: the chip marks the numbers "⚠" and shows the instruction.
      expect(out).toMatchObject({
        ok: true,
        needsReauth: true,
        error: 'expired',
        takenAt,
      });
      expect(out!.windows[0].used).toBe(20);
    });

    it.each([undefined, 'secondary'])('LT-782: keeps an expired-login warning through cooldown failures for account %s', async (accountProfileId) => {
      const fresh = { ...makeSnapshot('opencode', 20, 100), takenAt: Date.now() - 120_000 };
      let next = fresh;
      svc.registerProbe({ provider: 'opencode', accountProfileId, probe: async () => next });
      await svc.refresh('opencode', accountProfileId);
      next = { ...fresh, ok: false, windows: [], needsReauth: true, error: 'Sign in again' };
      await svc.refresh('opencode', accountProfileId);

      next = { ...fresh, ok: false, windows: [], error: 'Refresh temporarily unavailable' };
      const retained = await svc.refresh('opencode', accountProfileId);
      expect(retained).toMatchObject({ needsReauth: true, error: 'Sign in again', takenAt: fresh.takenAt });
      expect(retained!.windows).toEqual(fresh.windows);

      next = { ...fresh, takenAt: Date.now(), windows: [{ ...fresh.windows[0], used: 25, remaining: 75 }] };
      const recovered = await svc.refresh('opencode', accountProfileId);
      expect(recovered!.needsReauth).toBeUndefined();
      expect(recovered!.error).toBeUndefined();
      expect(recovered!.takenAt).toBeGreaterThan(fresh.takenAt);
      expect(recovered!.windows[0]).toMatchObject({ used: 25, remaining: 75 });
    });

    it('LT-782: honours an explicit cleared authentication verdict on a windowless failure', async () => {
      svc.ingestFromAdapter('opencode', { ...makeIngest('opencode', 20, 100), needsReauth: true, error: 'Sign in again' });
      svc.registerProbe({
        provider: 'opencode',
        probe: async () => ({ ...makeSnapshot('opencode', 0, 100), ok: false, windows: [], needsReauth: false, error: 'Network timeout' }),
      });
      const result = await svc.refresh('opencode');
      expect(result!.needsReauth).toBe(false);
      expect(result!.error).toBeUndefined();
      expect(result!.windows[0].used).toBe(20);
    });

    it('LT-782: does not carry another account\'s expiry onto healthy cached bars', async () => {
      svc.ingestFromAdapter('opencode', { ...makeIngest('opencode', 20, 100), needsReauth: true, error: 'Sign in again' });
      svc.ingestFromAdapter('opencode', makeIngest('opencode', 30, 100), 'admin-api', 'secondary');
      svc.registerProbe({
        provider: 'opencode', accountProfileId: 'secondary',
        probe: async () => ({ ...makeSnapshot('opencode', 0, 100), ok: false, windows: [], error: 'Network timeout' }),
      });
      const result = await svc.refresh('opencode', 'secondary');
      expect(result!.needsReauth).toBe(false);
      expect(result!.error).toBeUndefined();
      expect(result!.windows[0].used).toBe(30);
      expect(svc.getSnapshot('opencode')!.needsReauth).toBe(true);
    });

    it('keeps last-known windows quietly when the failure is not a login problem', async () => {
      svc.registerProbe(new FakeProbe('claude', makeSnapshot('claude', 20, 100)));
      await svc.refresh('claude');
      svc.registerProbe({
        provider: 'claude',
        async probe() {
          return {
            provider: 'claude',
            takenAt: Date.now(),
            source: 'admin-api',
            ok: false,
            error: 'network down',
            windows: [],
          };
        },
      });
      const out = await svc.refresh('claude');
      expect(out).toMatchObject({ ok: true, needsReauth: false });
      expect(out!.error).toBeUndefined();
      expect(out!.windows[0].used).toBe(20);
    });

    it('LT-650: a notApplicable refresh replaces a prior snapshot and emits quota-updated without the old windows', async () => {
      svc.registerProbe(new FakeProbe('opencode', makeSnapshot('opencode', 20, 100)));
      await svc.refresh('opencode');
      expect(svc.getSnapshot('opencode')!.windows).toHaveLength(1);

      const updates: ProviderQuotaSnapshot[] = [];
      svc.on('quota-updated', (snap: ProviderQuotaSnapshot) => updates.push(snap));

      svc.registerProbe({
        provider: 'opencode',
        async probe() {
          return {
            provider: 'opencode',
            takenAt: Date.now(),
            source: 'admin-api',
            ok: false,
            notApplicable: true,
            windows: [],
          };
        },
      });
      const out = await svc.refresh('opencode');

      expect(out).not.toBeNull();
      expect(out!.notApplicable).toBe(true);
      expect(out!.windows).toEqual([]);
      expect(svc.getSnapshot('opencode')!.windows).toEqual([]);
      expect(svc.getSnapshot('opencode')!.notApplicable).toBe(true);
      expect(updates).toHaveLength(1);
      expect(updates[0]).toMatchObject({ provider: 'opencode', notApplicable: true, windows: [] });
    });
  });

  describe('CLI-installed gating', () => {
    it('skips the probe and stores a cliNotInstalled snapshot when the CLI is missing', async () => {
      const probe = new FakeProbe('cursor', makeSnapshot('cursor', 50, 100));
      svc.registerProbe(probe);
      svc.setCliInstalledCheck(async () => false);

      const handler = vi.fn();
      svc.on('quota-updated', handler);

      const out = await svc.refresh('cursor');
      expect(probe.calls).toBe(0);
      expect(out).not.toBeNull();
      expect(out!.ok).toBe(false);
      expect(out!.cliNotInstalled).toBe(true);
      expect(out!.windows).toEqual([]);
      expect(svc.getSnapshot('cursor')!.cliNotInstalled).toBe(true);
      // The marker snapshot is pushed so the renderer replaces stale data.
      expect(handler).toHaveBeenCalledTimes(1);
    });

    it('replaces a previously stored snapshot when the CLI disappears', async () => {
      const probe = new FakeProbe('cursor', makeSnapshot('cursor', 50, 100));
      svc.registerProbe(probe);
      svc.ingestFromAdapter('cursor', makeIngest('cursor', 50, 100));
      expect(svc.getSnapshot('cursor')!.ok).toBe(true);

      svc.setCliInstalledCheck(async () => false);
      await svc.refresh('cursor');
      expect(svc.getSnapshot('cursor')!.cliNotInstalled).toBe(true);
    });

    it('probes normally when the CLI is installed', async () => {
      const probe = new FakeProbe('claude', makeSnapshot('claude', 50, 100));
      svc.registerProbe(probe);
      svc.setCliInstalledCheck(async () => true);
      const out = await svc.refresh('claude');
      expect(probe.calls).toBe(1);
      expect(out!.ok).toBe(true);
      expect(out!.cliNotInstalled).toBeUndefined();
    });

    it('fails open (probes anyway) when the check throws', async () => {
      const probe = new FakeProbe('claude', makeSnapshot('claude', 50, 100));
      svc.registerProbe(probe);
      svc.setCliInstalledCheck(async () => {
        throw new Error('detection exploded');
      });
      const out = await svc.refresh('claude');
      expect(probe.calls).toBe(1);
      expect(out!.ok).toBe(true);
    });

    it('gates per provider on refreshAll()', async () => {
      const claudeProbe = new FakeProbe('claude', makeSnapshot('claude', 1, 100));
      const cursorProbe = new FakeProbe('cursor', makeSnapshot('cursor', 2, 100));
      svc.registerProbe(claudeProbe);
      svc.registerProbe(cursorProbe);
      svc.setCliInstalledCheck(async (provider) => provider === 'claude');

      const out = await svc.refreshAll();
      expect(claudeProbe.calls).toBe(1);
      expect(cursorProbe.calls).toBe(0);
      expect(out.find((s) => s.provider === 'claude')!.ok).toBe(true);
      expect(out.find((s) => s.provider === 'cursor')!.cliNotInstalled).toBe(true);
    });
  });

  describe('refreshAll()', () => {
    it('returns [] when no probes registered', async () => {
      const out = await svc.refreshAll();
      expect(out).toEqual([]);
    });

    it('calls every registered probe', async () => {
      const claudeProbe = new FakeProbe('claude', makeSnapshot('claude', 1, 100));
      const codexProbe = new FakeProbe('codex', makeSnapshot('codex', 2, 100));
      svc.registerProbe(claudeProbe);
      svc.registerProbe(codexProbe);
      const out = await svc.refreshAll();
      expect(out).toHaveLength(2);
      expect(claudeProbe.calls).toBe(1);
      expect(codexProbe.calls).toBe(1);
    });
  });

  describe('refreshProviderFamily()', () => {
    it('refreshes the provider probe and every pool-account probe for that provider only', async () => {
      const legacy = new FakeProbe('claude', makeSnapshot('claude', 10, 100));
      const maxB = new FakeProbe('claude', makeSnapshot('claude', 95, 100), 'max-b');
      const codex = new FakeProbe('codex', makeSnapshot('codex', 4, 100));
      svc.registerProbe(legacy);
      svc.registerProbe(maxB);
      svc.registerProbe(codex);

      const out = await svc.refreshProviderFamily('claude');
      expect(legacy.calls).toBe(1);
      expect(maxB.calls).toBe(1);
      expect(codex.calls).toBe(0);
      expect(out?.ok).toBe(true);
      expect(svc.getSnapshot('claude', 'max-b')?.windows[0]?.used).toBe(95);
    });

    it('bypasses probe throttles with force so the Refresh button always answers', async () => {
      const seen: Array<boolean | undefined> = [];
      svc.registerProbe({
        provider: 'opencode',
        async probe(opts) {
          seen.push(opts.force);
          return makeSnapshot('opencode', 20, 100);
        },
      });

      await svc.refreshProviderFamily('opencode');

      expect(seen).toEqual([true]);
    });
  });

  describe('alert thresholds', () => {
    it('emits quota-warning at 50% crossing', () => {
      const warnings: ProviderQuotaAlert[] = [];
      svc.on('quota-warning', (a: ProviderQuotaAlert) => warnings.push(a));
      svc.ingestFromAdapter('claude', makeIngest('claude', 60, 100));
      expect(warnings.some((w) => w.threshold === 50)).toBe(true);
    });

    it('emits all crossed warning thresholds in one snapshot', () => {
      const warnings: ProviderQuotaAlert[] = [];
      svc.on('quota-warning', (a: ProviderQuotaAlert) => warnings.push(a));
      svc.ingestFromAdapter('claude', makeIngest('claude', 91, 100));
      const thresholds = warnings.map((w) => w.threshold).sort((a, b) => a - b);
      expect(thresholds).toEqual([50, 75, 90]);
    });

    it('emits quota-exhausted (not quota-warning) at 100%', () => {
      const warnings: ProviderQuotaAlert[] = [];
      const exhausted: ProviderQuotaAlert[] = [];
      svc.on('quota-warning', (a: ProviderQuotaAlert) => warnings.push(a));
      svc.on('quota-exhausted', (a: ProviderQuotaAlert) => exhausted.push(a));
      svc.ingestFromAdapter('claude', makeIngest('claude', 100, 100));
      expect(exhausted).toHaveLength(1);
      expect(warnings.find((w) => w.threshold === 100)).toBeUndefined();
    });

    it('does not re-emit a threshold for repeated snapshots above it', () => {
      const warnings: ProviderQuotaAlert[] = [];
      svc.on('quota-warning', (a: ProviderQuotaAlert) => warnings.push(a));
      svc.ingestFromAdapter('claude', makeIngest('claude', 60, 100));
      svc.ingestFromAdapter('claude', makeIngest('claude', 65, 100));
      expect(warnings.filter((w) => w.threshold === 50)).toHaveLength(1);
    });

    it('re-emits thresholds after a window reset (used drops)', () => {
      const warnings: ProviderQuotaAlert[] = [];
      svc.on('quota-warning', (a: ProviderQuotaAlert) => warnings.push(a));
      svc.ingestFromAdapter('claude', makeIngest('claude', 60, 100));
      svc.ingestFromAdapter('claude', makeIngest('claude', 5, 100));   // window reset
      svc.ingestFromAdapter('claude', makeIngest('claude', 60, 100));  // re-cross 50%
      expect(warnings.filter((w) => w.threshold === 50)).toHaveLength(2);
    });

    it('stores but does not alert on snapshots from a probe that silences alerts', async () => {
      const alerts: unknown[] = [];
      svc.on('quota-warning', (a) => alerts.push(a));
      svc.on('quota-exhausted', (a) => alerts.push(a));
      svc.on('quota-pacing-warning', (a) => alerts.push(a));
      const silenced: ProviderQuotaProbe = {
        provider: 'claude',
        accountProfileId: 'disabled-b',
        silenceAlerts: true,
        probe: async () => makeSnapshot('claude', 100, 100),
      };
      svc.registerProbe(silenced);
      await svc.refresh('claude', 'disabled-b');
      svc.ingestFromAdapter('claude', makeIngest('claude', 100, 100), 'header', 'disabled-b');
      expect(svc.getSnapshot('claude', 'disabled-b')?.windows[0]?.used).toBe(100);
      expect(alerts).toHaveLength(0);

      svc.registerProbe(new FakeProbe('claude', makeSnapshot('claude', 100, 100), 'enabled-c'));
      await svc.refresh('claude', 'enabled-c');
      expect(alerts.length).toBeGreaterThan(0);
    });

    it('does not emit alerts when limit is 0 (unknown/unlimited)', () => {
      const warnings: ProviderQuotaAlert[] = [];
      svc.on('quota-warning', (a: ProviderQuotaAlert) => warnings.push(a));
      svc.ingestFromAdapter('claude', makeIngest('claude', 100, 0));
      expect(warnings).toHaveLength(0);
    });

    it('does not emit alerts on a failed snapshot', async () => {
      const warnings: ProviderQuotaAlert[] = [];
      svc.on('quota-warning', (a: ProviderQuotaAlert) => warnings.push(a));
      const probe: ProviderQuotaProbe = {
        provider: 'claude',
        async probe() {
          throw new Error('boom');
        },
      };
      svc.registerProbe(probe);
      await svc.refresh('claude');
      expect(warnings).toHaveLength(0);
    });
  });

  describe('polling', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('fires an immediate refresh and then on the configured interval', async () => {
      const probe = new FakeProbe('claude', makeSnapshot('claude', 50, 100));
      svc.registerProbe(probe);
      svc.startPolling('claude', 1000);
      // Drain microtasks so the immediate refresh resolves, but DO NOT
      // advance fake-timer time yet — the 1000ms interval tick must remain
      // pending so we can observe it on the next step.
      await Promise.resolve();
      await Promise.resolve();
      expect(probe.calls).toBe(1);
      await vi.advanceTimersByTimeAsync(1000);
      expect(probe.calls).toBe(2);
      await vi.advanceTimersByTimeAsync(1000);
      expect(probe.calls).toBe(3);
    });

    it('stopPolling cancels future refreshes', async () => {
      const probe = new FakeProbe('claude', makeSnapshot('claude', 50, 100));
      svc.registerProbe(probe);
      svc.startPolling('claude', 1000);
      await vi.runOnlyPendingTimersAsync();
      const before = probe.calls;
      svc.stopPolling('claude');
      await vi.advanceTimersByTimeAsync(5000);
      expect(probe.calls).toBe(before);
    });

    it('startPolling with intervalMs=0 does not schedule', async () => {
      const probe = new FakeProbe('claude', makeSnapshot('claude', 50, 100));
      svc.registerProbe(probe);
      svc.startPolling('claude', 0);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(probe.calls).toBe(0);
    });

    it('calling startPolling twice replaces the prior timer', async () => {
      const probe = new FakeProbe('claude', makeSnapshot('claude', 50, 100));
      svc.registerProbe(probe);
      svc.startPolling('claude', 1000);
      await vi.runOnlyPendingTimersAsync();
      svc.startPolling('claude', 5000); // replace
      await vi.runOnlyPendingTimersAsync();
      const after = probe.calls; // 1 (first start) + 1 (re-start immediate)
      await vi.advanceTimersByTimeAsync(1000);
      expect(probe.calls).toBe(after); // would be > if old 1s timer still alive
      await vi.advanceTimersByTimeAsync(4000);
      expect(probe.calls).toBe(after + 1); // exactly one tick of the 5s timer
    });
  });

  describe('idle refresh', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('does NOT fire immediately but refreshes every interval', async () => {
      const probe = new FakeProbe('claude', makeSnapshot('claude', 50, 100));
      svc.registerProbe(probe);
      svc.startIdleRefresh(1000);
      await Promise.resolve();
      await Promise.resolve();
      expect(probe.calls).toBe(0); // no immediate burst on idle poll
      await vi.advanceTimersByTimeAsync(1000);
      expect(probe.calls).toBe(1);
      await vi.advanceTimersByTimeAsync(1000);
      expect(probe.calls).toBe(2);
    });

    it('refreshes every registered probe on a tick', async () => {
      const claude = new FakeProbe('claude', makeSnapshot('claude', 50, 100));
      const codex = new FakeProbe('codex', makeSnapshot('codex', 10, 100));
      svc.registerProbe(claude);
      svc.registerProbe(codex);
      svc.startIdleRefresh(1000);
      await vi.advanceTimersByTimeAsync(1000);
      expect(claude.calls).toBe(1);
      expect(codex.calls).toBe(1);
    });

    it('stopIdleRefresh cancels future ticks', async () => {
      const probe = new FakeProbe('claude', makeSnapshot('claude', 50, 100));
      svc.registerProbe(probe);
      svc.startIdleRefresh(1000);
      await vi.advanceTimersByTimeAsync(1000);
      const before = probe.calls;
      svc.stopIdleRefresh();
      await vi.advanceTimersByTimeAsync(5000);
      expect(probe.calls).toBe(before);
    });

    it('intervalMs=0 disables the idle poll', async () => {
      const probe = new FakeProbe('claude', makeSnapshot('claude', 50, 100));
      svc.registerProbe(probe);
      svc.startIdleRefresh(0);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(probe.calls).toBe(0);
    });
  });
  describe('live-test pinned snapshot', () => {
    it('holds the pinned figures against a probe, adapter telemetry and a cli-not-installed marker', async () => {
      const probe = new FakeProbe('claude', makeSnapshot('claude', 5, 100));
      svc.registerProbe(probe);
      svc.setCliInstalledCheck(async () => false);
      svc.pinLiveTestSnapshot('claude', makeSnapshot('claude', 77, 100));
      expect(svc.isLiveTestPinned('claude')).toBe(true);

      const answer = await svc.refresh('claude', null, { force: true });
      svc.ingestFromAdapter('claude', makeIngest('claude', 1, 100));

      expect(answer?.windows[0].used).toBe(77);
      expect(svc.getSnapshot('claude')?.windows[0].used).toBe(77);
      expect(probe.calls).toBe(0);
    });

    it('a refresh already waiting on CLI detection answers with a pin set meanwhile, installed or not', async () => {
      for (const installed of [false, true]) {
        svc._resetForTesting();
        const probe = new FakeProbe('claude', makeSnapshot('claude', 5, 100));
        svc.registerProbe(probe);
        let resolveInstalled: ((installed: boolean) => void) | undefined;
        svc.setCliInstalledCheck(() => new Promise<boolean>((resolve) => { resolveInstalled = resolve; }));

        const pending = svc.refreshProviderFamily('claude');
        await vi.waitFor(() => expect(resolveInstalled).toBeTypeOf('function'));
        svc.pinLiveTestSnapshot('claude', makeSnapshot('claude', 68, 100));
        resolveInstalled!(installed);
        const answer = await pending;

        expect(answer?.cliNotInstalled, `installed: ${installed}`).toBeUndefined();
        expect(answer?.windows[0].used, `installed: ${installed}`).toBe(68);
        expect(svc.getSnapshot('claude')?.windows[0].used, `installed: ${installed}`).toBe(68);
        // Detection finishing after the pin must not start a real probe.
        expect(probe.calls, `installed: ${installed}`).toBe(0);
      }
    });

    it('a probe already in flight answers with a pin set meanwhile, whether it succeeds, fails or has no reading', async () => {
      for (const outcome of ['succeeds', 'fails', 'no reading'] as const) {
        svc._resetForTesting();
        let settle!: () => void;
        const gate = new Promise<void>((resolve) => { settle = resolve; });
        svc.registerProbe({
          provider: 'claude',
          probe: async () => {
            await gate;
            if (outcome === 'fails') throw new Error('usage endpoint said no');
            return outcome === 'no reading' ? null : makeSnapshot('claude', 5, 100);
          },
        });

        const pending = svc.refresh('claude', null, { force: true });
        svc.pinLiveTestSnapshot('claude', makeSnapshot('claude', 68, 100));
        settle();
        const answer = await pending;

        expect(answer?.windows[0].used, outcome).toBe(68);
        expect(svc.getSnapshot('claude')?.windows[0].used, outcome).toBe(68);
      }
    });

    it('a transient probe failure after a pin is set meanwhile does not retry the real probe', async () => {
      let settle!: () => void;
      const gate = new Promise<void>((resolve) => { settle = resolve; });
      let calls = 0;
      svc.registerProbe({
        provider: 'claude',
        probe: async () => {
          calls++;
          await gate;
          throw Object.assign(new Error('Service unavailable'), { status: 503 });
        },
      });

      const pending = svc.refresh('claude', null, { force: true });
      await vi.waitFor(() => expect(calls).toBe(1));
      svc.pinLiveTestSnapshot('claude', makeSnapshot('claude', 68, 100));
      settle();
      const answer = await pending;

      expect(calls).toBe(1);
      expect(answer?.windows[0].used).toBe(68);
      expect(svc.getSnapshot('claude')?.windows[0].used).toBe(68);
    });

    it('a pin set meanwhile wins over a Claude probe re-registered during detection or the probe', async () => {
      for (const waitOn of ['detection', 'probe'] as const) {
        svc._resetForTesting();
        let settleProbe!: () => void;
        const probeGate = new Promise<void>((resolve) => { settleProbe = resolve; });
        let probeStarted = false;
        svc.registerProbe({
          provider: 'claude',
          probe: async () => {
            probeStarted = true;
            await probeGate;
            return makeSnapshot('claude', 5, 100);
          },
        });
        let resolveInstalled: ((installed: boolean) => void) | undefined;
        svc.setCliInstalledCheck(() => waitOn === 'detection'
          ? new Promise<boolean>((resolve) => { resolveInstalled = resolve; })
          : Promise.resolve(true));

        const pending = svc.refreshProviderFamily('claude');
        if (waitOn === 'detection') await vi.waitFor(() => expect(resolveInstalled).toBeTypeOf('function'));
        else await vi.waitFor(() => expect(probeStarted).toBe(true));
        svc.pinLiveTestSnapshot('claude', makeSnapshot('claude', 68, 100));
        const replacement = new FakeProbe('claude', makeSnapshot('claude', 9, 100));
        svc.registerProbe(replacement);
        resolveInstalled?.(true);
        settleProbe();
        const answer = await pending;

        expect(answer?.windows[0].used, waitOn).toBe(68);
        expect(svc.getSnapshot('claude')?.windows[0].used, waitOn).toBe(68);
        expect(replacement.calls, waitOn).toBe(0);
      }
    });

    it('leaves other providers and pool-account snapshots free to change', () => {
      svc.pinLiveTestSnapshot('claude', makeSnapshot('claude', 77, 100));
      svc.ingestFromAdapter('codex', makeIngest('codex', 20, 100));
      svc.ingestFromAdapter('claude', makeIngest('claude', 33, 100), 'header', 'acct-1');
      expect(svc.getSnapshot('codex')?.windows[0].used).toBe(20);
      expect(svc.getSnapshot('claude', 'acct-1')?.windows[0].used).toBe(33);
      expect(svc.getSnapshot('claude')?.windows[0].used).toBe(77);
    });

    it('a second pin replaces the first and tells the renderer', () => {
      const updated = vi.fn();
      svc.pinLiveTestSnapshot('claude', makeSnapshot('claude', 77, 100));
      svc.on('quota-updated', updated);
      svc.pinLiveTestSnapshot('claude', makeSnapshot('claude', 10, 100));
      expect(svc.getSnapshot('claude')?.windows[0].used).toBe(10);
      expect(updated).toHaveBeenCalledTimes(1);
    });

    it('release drops the injected figures, asks the real probe, and lets writes through again', async () => {
      const probe = new FakeProbe('claude', makeSnapshot('claude', 5, 100));
      svc.registerProbe(probe);
      svc.pinLiveTestSnapshot('claude', makeSnapshot('claude', 77, 100));

      expect(svc.releaseLiveTestSnapshot('claude')).toBe(true);
      // The injected windows are gone at once; the probe's answer follows.
      expect(svc.getSnapshot('claude')?.windows).toEqual([]);
      await vi.waitFor(() => expect(svc.getSnapshot('claude')?.windows[0]?.used).toBe(5));
      expect(svc.isLiveTestPinned('claude')).toBe(false);

      svc.ingestFromAdapter('claude', makeIngest('claude', 42, 100));
      expect(svc.getSnapshot('claude')?.windows[0].used).toBe(42);
    });

    it('pinned figures raise no alert and leave real readings after release alerting as if never pinned', () => {
      const hour = 60 * 60 * 1000;
      const fixture = liveTestClaudeSnapshot({
        seven_day: { utilization: 68, resets_at: new Date(Date.now() + 30 * hour).toISOString() },
        limits: [{
          kind: 'weekly_scoped', percent: 100, resets_at: new Date(Date.now() + 50 * hour).toISOString(),
          scope: { model: { display_name: 'Fable' } },
        }],
      });
      const alerts: string[] = [];
      for (const event of ['quota-warning', 'quota-exhausted', 'quota-pacing-warning'] as const) {
        svc.on(event, (alert: ProviderQuotaAlert) => alerts.push(`${event}:${alert.window.id}`));
      }

      svc.pinLiveTestSnapshot('claude', fixture);
      expect(svc.getSnapshot('claude')?.windows.map(w => [w.id, w.used])).toEqual([
        ['claude.weekly', 68], ['claude.weekly-fable', 100],
      ]);
      expect(alerts).toEqual([]);

      svc.releaseLiveTestSnapshot('claude');
      const { takenAt: _takenAt, source: _source, ...sameFigures } = fixture;
      svc.ingestFromAdapter('claude', sameFigures);
      expect(alerts).toEqual(expect.arrayContaining([
        'quota-warning:claude.weekly', 'quota-exhausted:claude.weekly-fable', 'quota-pacing-warning:claude.weekly-fable',
      ]));
    });

    it('release with nothing pinned changes nothing', () => {
      svc.ingestFromAdapter('claude', makeIngest('claude', 12, 100));
      expect(svc.releaseLiveTestSnapshot('claude')).toBe(false);
      expect(svc.getSnapshot('claude')?.windows[0].used).toBe(12);
    });

    it('_resetForTesting forgets the pin', () => {
      svc.pinLiveTestSnapshot('claude', makeSnapshot('claude', 77, 100));
      svc._resetForTesting();
      expect(svc.isLiveTestPinned('claude')).toBe(false);
      svc.ingestFromAdapter('claude', makeIngest('claude', 3, 100));
      expect(svc.getSnapshot('claude')?.windows[0].used).toBe(3);
    });

    describe('a pooled account pin', () => {
      it('holds one account against refresh, adapter telemetry and probe re-registration, leaving the provider and other accounts alone', async () => {
        const probe = new FakeProbe('claude', makeSnapshot('claude', 5, 100), 'pool-a');
        const otherProbe = new FakeProbe('claude', makeSnapshot('claude', 9, 100), 'pool-b');
        svc.registerProbe(probe);
        svc.registerProbe(otherProbe);
        svc.pinLiveTestSnapshot('claude', makeSnapshot('claude', 77, 100), 'pool-a');

        expect(svc.isLiveTestPinned('claude', 'pool-a')).toBe(true);
        expect(svc.isLiveTestPinned('claude')).toBe(false);
        expect(svc.isLiveTestPinned('claude', 'pool-b')).toBe(false);

        const answer = await svc.refresh('claude', 'pool-a', { force: true });
        svc.ingestFromAdapter('claude', makeIngest('claude', 1, 100), 'header', 'pool-a');
        // A pool rebuild re-registers every probe and must not undo or probe the held account.
        svc.replaceAccountProbes('claude', [probe, otherProbe]);
        await svc.refresh('claude', 'pool-a', { force: true });
        svc.replaceAccountProbes('claude', []);

        expect(answer?.windows[0].used).toBe(77);
        expect(svc.getSnapshot('claude', 'pool-a')?.windows[0].used).toBe(77);
        expect(svc.getSnapshot('claude', 'pool-a')?.accountProfileId).toBe('pool-a');
        expect(probe.calls).toBe(0);

        // The provider-level snapshot and another account still take ordinary writes.
        svc.ingestFromAdapter('claude', makeIngest('claude', 12, 100));
        svc.ingestFromAdapter('claude', makeIngest('claude', 14, 100), 'header', 'pool-b');
        expect(svc.getSnapshot('claude')?.windows[0].used).toBe(12);
        expect(svc.getSnapshot('claude', 'pool-b')?.windows[0].used).toBe(14);
      });

      it('a provider pin and an account pin are independent, and each release restores only its own writes', () => {
        svc.pinLiveTestSnapshot('claude', makeSnapshot('claude', 68, 100));
        svc.pinLiveTestSnapshot('claude', makeSnapshot('claude', 77, 100), 'pool-a');

        expect(svc.releaseLiveTestSnapshot('claude', 'pool-a')).toBe(true);
        svc.ingestFromAdapter('claude', makeIngest('claude', 3, 100), 'header', 'pool-a');
        svc.ingestFromAdapter('claude', makeIngest('claude', 4, 100));
        expect(svc.getSnapshot('claude', 'pool-a')?.windows[0].used).toBe(3);
        expect(svc.getSnapshot('claude')?.windows[0].used).toBe(68);
        expect(svc.isLiveTestPinned('claude')).toBe(true);
      });

      it('release with nothing pinned for that account changes nothing', () => {
        svc.pinLiveTestSnapshot('claude', makeSnapshot('claude', 68, 100));
        expect(svc.releaseLiveTestSnapshot('claude', 'pool-a')).toBe(false);
        expect(svc.isLiveTestPinned('claude')).toBe(true);
      });

      it('forgetting an account drops its pin and snapshot without touching the provider pin', () => {
        svc.pinLiveTestSnapshot('claude', makeSnapshot('claude', 68, 100));
        svc.pinLiveTestSnapshot('claude', makeSnapshot('claude', 77, 100), 'pool-a');
        svc.forgetLiveTestAccount('claude', 'pool-a');
        expect(svc.isLiveTestPinned('claude', 'pool-a')).toBe(false);
        expect(svc.getSnapshot('claude', 'pool-a')).toBeNull();
        expect(svc.isLiveTestPinned('claude')).toBe(true);
        // The provider key is never "forgotten" this way.
        svc.forgetLiveTestAccount('claude', null as unknown as string);
        expect(svc.getSnapshot('claude')?.windows[0].used).toBe(68);
      });

      it.each([
        ['refreshAll', (s: ProviderQuotaService) => s.refreshAll()],
        ['refreshProviderFamily', (s: ProviderQuotaService) => s.refreshProviderFamily('claude')],
      ] as const)('%s started before an account is forgotten does not answer with that account', async (_name, run) => {
        const slow = deferredSnapshot();
        svc.registerProbe({ provider: 'claude', probe: () => slow.promise });
        svc.registerProbe(new FakeProbe('claude', makeSnapshot('claude', 5, 100), 'pool-a'));
        svc.registerProbe(new FakeProbe('claude', makeSnapshot('claude', 9, 100), 'pool-b'));
        svc.pinLiveTestSnapshot('claude', makeSnapshot('claude', 77, 100), 'pool-a');

        const pending = run(svc);
        svc.forgetLiveTestAccount('claude', 'pool-a');
        slow.resolve(makeSnapshot('claude', 12, 100));
        const answer = await pending;

        const answered = [answer].flat().filter((snap) => snap !== null);
        expect(answered.length).toBeGreaterThan(0);
        expect(answered.some((snap) => snap?.accountProfileId === 'pool-a')).toBe(false);
        if (Array.isArray(answer)) expect(answer.some((snap) => snap.accountProfileId === 'pool-b')).toBe(true);
        expect(svc.getSnapshot('claude', 'pool-a')).toBeNull();
      });

      it.each([
        ['refreshAll', (s: ProviderQuotaService) => s.refreshAll()],
        ['refreshProviderFamily', (s: ProviderQuotaService) => s.refreshProviderFamily('claude')],
      ] as const)('%s started before a pin is replaced answers with the replacement, not the earlier figure', async (name, run) => {
        const slow = deferredSnapshot();
        svc.registerProbe({ provider: 'claude', accountProfileId: 'pool-b', probe: () => slow.promise });
        svc.registerProbe(new FakeProbe('claude', makeSnapshot('claude', 5, 100), 'pool-a'));
        svc.registerProbe(new FakeProbe('claude', makeSnapshot('claude', 6, 100)));
        svc.pinLiveTestSnapshot('claude', makeSnapshot('claude', 10, 100), 'pool-a');
        svc.pinLiveTestSnapshot('claude', makeSnapshot('claude', 20, 100));

        const pending = run(svc);
        svc.pinLiveTestSnapshot('claude', makeSnapshot('claude', 75, 100), 'pool-a');
        svc.pinLiveTestSnapshot('claude', makeSnapshot('claude', 80, 100));
        slow.resolve(makeSnapshot('claude', 9, 100));
        const answered = [await pending].flat().filter((snap) => snap !== null);

        const used = (account: string | undefined) =>
          answered.find((snap) => snap?.accountProfileId === account)?.windows[0].used;
        if (name === 'refreshAll') expect(used('pool-a')).toBe(75);
        expect(used(undefined)).toBe(80);
        expect(answered.some((snap) => snap?.windows[0].used === 10 || snap?.windows[0].used === 20)).toBe(false);
        expect(svc.getSnapshot('claude', 'pool-a')?.windows[0].used).toBe(75);
      });

      it('refreshProviderFamily answers with a remaining account once the provider probe and another are gone', async () => {
        svc.registerProbe(new FakeProbe('claude', makeSnapshot('claude', 5, 100), 'pool-a'));
        const slowB = deferredSnapshot();
        svc.registerProbe({ provider: 'claude', accountProfileId: 'pool-b', probe: () => slowB.promise });
        svc.pinLiveTestSnapshot('claude', makeSnapshot('claude', 77, 100), 'pool-a');

        const pending = svc.refreshProviderFamily('claude');
        svc.forgetLiveTestAccount('claude', 'pool-a');
        slowB.resolve(makeSnapshot('claude', 9, 100));

        expect((await pending)?.accountProfileId).toBe('pool-b');
      });
    });
  });
});
