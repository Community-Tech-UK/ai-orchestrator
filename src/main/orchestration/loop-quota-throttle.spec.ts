import { describe, it, expect } from 'vitest';
import { evaluateQuotaThrottle, isParkingDecision, quotaSnapshotEndsPark, quotaWindowLimitsModel, snapshotReportsAccountWindow } from './loop-quota-throttle';
import { deriveLoopLimitSnapshotResume } from './loop-copilot-limit';
import { parseCursorUsageSummaryPayload } from '../core/system/provider-quota/cursor-usage-summary-probe';
import { parseGrokBillingPayload } from '../core/system/provider-quota/grok-billing-probe';
import type {
  ProviderQuotaSnapshot,
  ProviderQuotaWindow,
} from '../../shared/types/provider-quota.types';

function w(overrides: Partial<ProviderQuotaWindow>): ProviderQuotaWindow {
  return {
    kind: 'rolling-window',
    id: 'claude.5h',
    label: '5-hour session',
    unit: 'messages',
    used: 0,
    limit: 100,
    remaining: 100,
    resetsAt: null,
    ...overrides,
  };
}

function snap(windows: ProviderQuotaWindow[], ok = true): ProviderQuotaSnapshot {
  return { provider: 'claude', takenAt: Date.now(), source: 'admin-api', ok, windows };
}

describe('evaluateQuotaThrottle', () => {
  it('continues when there is headroom', () => {
    const d = evaluateQuotaThrottle(snap([w({ used: 40 })]));
    expect(d.action).toBe('continue');
    expect(isParkingDecision(d)).toBe(false);
  });

  it('counts a window that reset after the reading at 0%, so a second spent window still binds (LT-1361)', () => {
    const opusResets = Date.now() + 600_000;
    const read = (windows: ProviderQuotaWindow[]) => ({ ...snap(windows), takenAt: Date.now() - 60_000 });
    const fiveHourGone = w({ used: 100, resetsAt: Date.now() - 1_000 });
    const d = evaluateQuotaThrottle(read([fiveHourGone, w({ id: 'claude.weekly-opus', label: 'Weekly (Opus)', used: 100, resetsAt: opusResets })]),
      { model: 'claude-opus-5-5' });
    expect(d).toMatchObject({ action: 'park-exhausted', window: { id: 'claude.weekly-opus' }, resumeAt: opusResets });
    expect(evaluateQuotaThrottle(read([fiveHourGone])).action).toBe('continue');
    // The window started over, so monthly paid credits are not the only signal left.
    const credits = w({ id: 'claude.credits', label: 'Credits', unit: 'usd', used: 10, limit: 100, remaining: 90 });
    expect(evaluateQuotaThrottle(read([fiveHourGone, credits])).action).toBe('continue');
  });

  it('a full window whose reset passed before the reading does not hide a spent window still in force (LT-1361)', () => {
    const opusResets = Date.now() + 600_000;
    const staleFull = w({ used: 100, resetsAt: Date.now() - 1_000 });
    const d = evaluateQuotaThrottle(snap([staleFull, w({ id: 'claude.weekly-opus', label: 'Weekly (Opus)', used: 100, resetsAt: opusResets })]),
      { model: 'claude-opus-5-5' });
    expect(d).toMatchObject({ action: 'park-exhausted', window: { id: 'claude.weekly-opus' }, resumeAt: opusResets });
    // A lower window still in force binds too: 95% downshifts or throttles instead of the stale decision being dropped.
    expect(evaluateQuotaThrottle(snap([staleFull, w({ id: 'claude.weekly', label: 'Weekly', used: 95, resetsAt: opusResets })])))
      .toMatchObject({ action: 'throttle', window: { id: 'claude.weekly' } });
  });

  it('only a plan window every model draws on can show an account-wide limit lifted (LT-1361)', () => {
    const fable = w({ id: 'claude.weekly-fable-5-2', label: 'Weekly (Fable 5.2)', used: 10 });
    const credits = w({ id: 'claude.credits', label: 'Credits', unit: 'usd', used: 10, limit: 100, remaining: 90 });
    expect(snapshotReportsAccountWindow(snap([fable, credits]))).toBe(false);
    // A Claude account has two such windows; a reply needs both, as a saved limit does not say which one set it.
    const fiveHour = w({ id: 'claude.5h', label: '5h', used: 5 });
    const weekly = w({ id: 'claude.weekly', label: 'Weekly', used: 20 });
    expect(snapshotReportsAccountWindow(snap([fable, fiveHour]))).toBe(false);
    expect(snapshotReportsAccountWindow(snap([fable, weekly]))).toBe(false);
    expect(snapshotReportsAccountWindow(snap([fable, fiveHour, weekly]))).toBe(true);
    // A plan with no 5-hour limit has only the week.
    expect(snapshotReportsAccountWindow({ ...snap([fable, weekly]), noFiveHourLimit: true })).toBe(true);
    expect(snapshotReportsAccountWindow({ ...snap([fable]), noFiveHourLimit: true })).toBe(false);
  });

  it('holds a park on the all-models week until a reply shows that week (LT-1361)', () => {
    const park = { model: 'claude-sonnet-5-5', allowOverage: false, parkWindowId: 'claude.weekly' };
    expect(quotaSnapshotEndsPark(snap([w({ used: 5 })]), park)).toBe(false);
    expect(quotaSnapshotEndsPark(snap([w({ used: 5 }), w({ id: 'claude.weekly', label: 'Weekly', used: 20 })]), park)).toBe(true);
  });

  it('continues on a null / failed / empty snapshot', () => {
    expect(evaluateQuotaThrottle(null).action).toBe('continue');
    expect(evaluateQuotaThrottle(snap([], false)).action).toBe('continue');
    expect(evaluateQuotaThrottle(snap([])).action).toBe('continue');
  });

  it('throttles at >= 90%', () => {
    const resetsAt = Date.now() + 3_600_000;
    const d = evaluateQuotaThrottle(snap([w({ used: 92, resetsAt })]));
    expect(d.action).toBe('throttle');
    expect(d.window!.id).toBe('claude.5h');
    expect(d.resumeAt).toBe(resetsAt);
    expect(isParkingDecision(d)).toBe(true);
  });

  it('downshifts when the all-model weekly bucket is constrained but sonnet has room', () => {
    const d = evaluateQuotaThrottle(
      snap([
        w({ id: 'claude.weekly', label: 'Weekly (all models)', used: 95 }),
        w({ id: 'claude.weekly-sonnet', label: 'Weekly (Sonnet)', used: 7 }),
      ]),
    );

    expect(d.action).toBe('downshift');
    expect(d.window!.id).toBe('claude.weekly');
    expect(d.downshift).toEqual({
      windowId: 'claude.weekly-sonnet',
      model: 'sonnet',
      reason: 'Weekly (Sonnet) has 93% remaining',
    });
    expect(isParkingDecision(d)).toBe(false);
  });

  it('uses a custom throttle threshold', () => {
    expect(evaluateQuotaThrottle(snap([w({ used: 80 })]), { throttlePct: 75 }).action).toBe('throttle');
    expect(evaluateQuotaThrottle(snap([w({ used: 80 })]), { throttlePct: 95 }).action).toBe('continue');
  });

  it('parks as exhausted at >= 100%', () => {
    const d = evaluateQuotaThrottle(snap([w({ used: 100 })]));
    expect(d.action).toBe('park-exhausted');
  });

  it('picks the most-utilized non-overage window as binding', () => {
    const d = evaluateQuotaThrottle(
      snap([
        w({ id: 'claude.5h', used: 10 }),
        w({ id: 'claude.weekly', label: 'Weekly', used: 95 }),
      ]),
    );
    expect(d.action).toBe('throttle');
    expect(d.window!.id).toBe('claude.weekly');
  });

  describe('model-scoped windows (LT-1244)', () => {
    const resetsAt = Date.now() + 3_600_000;
    const account = snap([
      w({ id: 'claude.weekly', label: 'Weekly (all models)', used: 66 }),
      w({ id: 'claude.weekly-fable', label: 'Weekly (Fable)', used: 100, resetsAt }),
      w({ id: 'claude.credits', label: 'Extra usage credits', unit: 'usd', used: 475, limit: 5854, remaining: 5379, overage: true }),
    ]);

    it('lets a Sonnet loop run when only the Fable window is full', () => {
      expect(evaluateQuotaThrottle(account, { model: 'sonnet' }).action).toBe('continue');
      expect(evaluateQuotaThrottle(account, { model: 'claude-sonnet-5-5' }).action).toBe('continue');
    });

    it('still parks a Fable loop on that window', () => {
      const d = evaluateQuotaThrottle(account, { model: 'claude-fable-5-2' });
      expect(d.action).toBe('overage-guard');
      expect(isParkingDecision(d)).toBe(true);
      expect(evaluateQuotaThrottle(account, { model: 'fable', allowOverage: true }).action).toBe('park-exhausted');
    });

    it('counts every window when the model is unknown', () => {
      expect(evaluateQuotaThrottle(account).action).toBe('overage-guard');
    });

    it('matches the model family, including a versioned window id', () => {
      expect(quotaWindowLimitsModel({ id: 'claude.weekly-opus' }, 'claude-opus-5-5')).toBe(true);
      expect(quotaWindowLimitsModel({ id: 'claude.weekly-opus' }, 'sonnet')).toBe(false);
      // The account pool's rule: a model name that contains the family counts (opusplan plans on Opus).
      expect(quotaWindowLimitsModel({ id: 'claude.weekly-opus' }, 'opusplan')).toBe(true);
      expect(quotaWindowLimitsModel({ id: 'claude.weekly-fable-5-2' }, 'fable')).toBe(true);
      expect(quotaWindowLimitsModel({ id: 'claude.weekly-fable-5-2' }, 'claude-fable-5-2')).toBe(true);
      expect(quotaWindowLimitsModel({ id: 'claude.weekly-fable-5-2' }, 'claude-sonnet-5-5')).toBe(false);
      expect(quotaWindowLimitsModel({ id: 'claude.weekly' }, 'sonnet')).toBe(true);
      expect(quotaWindowLimitsModel({ id: 'claude.5h' }, 'sonnet')).toBe(true);
    });

    it('parks a Fable loop on the window the usage endpoint names "Fable 5.2"', () => {
      const versioned = snap([
        w({ id: 'claude.weekly', label: 'Weekly (all models)', used: 68 }),
        w({ id: 'claude.weekly-fable-5-2', label: 'Weekly (Fable 5.2)', used: 100, resetsAt }),
      ]);
      expect(evaluateQuotaThrottle(versioned, { model: 'fable' }).action).toBe('park-exhausted');
      expect(evaluateQuotaThrottle(versioned, { model: 'claude-fable-5-2' }).action).toBe('park-exhausted');
      expect(evaluateQuotaThrottle(versioned, { model: 'sonnet' }).action).toBe('continue');
    });

    it('takes a resume time only from a window that limits the model', () => {
      expect(deriveLoopLimitSnapshotResume(account, 'sonnet')).toEqual({ resumeAt: null });
      expect(deriveLoopLimitSnapshotResume(account, 'fable')).toEqual({ resumeAt: resetsAt, windowId: 'claude.weekly-fable' });
    });
  });

  describe('overage guard', () => {
    const credits = w({ id: 'claude.credits', label: 'Credits', unit: 'usd', used: 5, limit: 100, remaining: 95 });

    it('does not fire on cumulative paid credits when the normal window has headroom', () => {
      const d = evaluateQuotaThrottle(snap([w({ used: 50 }), credits]));
      expect(d.action).toBe('continue');
    });

    it('fires when paid credits are the only usable quota signal', () => {
      const d = evaluateQuotaThrottle(snap([credits]));
      expect(d.action).toBe('overage-guard');
      expect(d.window!.id).toBe('claude.credits');
    });

    it('explains the stop in plain words with no setting name (LT-1311)', () => {
      const onlyCredits = evaluateQuotaThrottle(snap([credits]));
      const exhausted = evaluateQuotaThrottle(snap([w({ used: 100 }), credits]));
      for (const d of [onlyCredits, exhausted]) {
        expect(d.action).toBe('overage-guard');
        expect(d.reason).not.toMatch(/allowOverage/i);
        expect(d.reason).toMatch(/paid overage is (switched )?off/i);
      }
    });

    it('is skipped when allowOverage is true', () => {
      const d = evaluateQuotaThrottle(snap([w({ used: 50 }), credits]), { allowOverage: true });
      expect(d.action).toBe('continue');
    });

    it('does not treat an unused credits window as overage', () => {
      const unused = w({ id: 'claude.credits', unit: 'usd', used: 0, limit: 100, remaining: 100 });
      const d = evaluateQuotaThrottle(snap([w({ used: 50 }), unused]));
      expect(d.action).toBe('continue');
    });

    it('ignores the overage window when choosing the binding window', () => {
      // credits at 50% should not count as the binding throttle window
      const d = evaluateQuotaThrottle(snap([w({ used: 10 }), w({ id: 'claude.credits', unit: 'usd', used: 50, limit: 100, remaining: 50 })]), { allowOverage: true });
      expect(d.action).toBe('continue');
    });

    it('honours an explicit overage:false on a usd-denominated window', () => {
      const planInUsd = w({ id: 'plan', unit: 'usd', used: 30, limit: 100, remaining: 70, overage: false });
      const d = evaluateQuotaThrottle(snap([planInUsd]));
      expect(d.action).toBe('continue');
    });

    it('honours an explicit overage:true on a percent-denominated window', () => {
      const paidPercent = w({ id: 'cursor.on-demand', unit: 'percent', used: 12, limit: 100, remaining: 88, overage: true });
      const d = evaluateQuotaThrottle(snap([paidPercent]));
      expect(d.action).toBe('overage-guard');
      expect(d.window!.id).toBe('cursor.on-demand');
    });
  });

  // Regression: Cursor/Grok publish only utilization ratios. While those plan
  // windows were emitted as `usd`, every window looked like paid overage, so
  // `binding` was always null and the guard fired at any usage above 0% —
  // parking those loops before their first iteration, for the whole billing
  // cycle, at $0.00 spent.
  describe('percent-only providers (Cursor / Grok shape)', () => {
    const included = (used: number) =>
      w({ id: 'cursor.included', label: 'Included usage', unit: 'percent', used, limit: 100, remaining: 100 - used, overage: false });
    const onDemand = (used: number) =>
      w({ id: 'cursor.on-demand', label: 'On-demand spend', unit: 'percent', used, limit: 100, remaining: 100 - used, overage: true });

    it('runs normally at moderate included usage', () => {
      const d = evaluateQuotaThrottle(snap([included(42), onDemand(0)]));
      expect(d.action).toBe('continue');
      expect(isParkingDecision(d)).toBe(false);
    });

    it('still throttles the included window at >= 90%', () => {
      const resetsAt = Date.now() + 3_600_000;
      const d = evaluateQuotaThrottle(snap([w({ ...included(94), resetsAt }), onDemand(0)]));
      expect(d.action).toBe('throttle');
      expect(d.window!.id).toBe('cursor.included');
      expect(d.resumeAt).toBe(resetsAt);
    });

    it('still parks when the included window is exhausted', () => {
      const d = evaluateQuotaThrottle(snap([included(100), onDemand(0)]));
      expect(d.action).toBe('park-exhausted');
      expect(d.window!.id).toBe('cursor.included');
    });

    it('guards real on-demand spend once the plan window is gone', () => {
      const d = evaluateQuotaThrottle(snap([onDemand(8)]));
      expect(d.action).toBe('overage-guard');
      expect(d.window!.id).toBe('cursor.on-demand');
    });
  });

  /**
   * End-to-end over the seam that actually broke: real probe output fed to the
   * real throttle. The unit tests either side of this seam both passed while
   * every Cursor and Grok loop parked before its first iteration, because
   * neither of them asserted the window unit.
   */
  describe('live probe output', () => {
    it('lets a Cursor loop run at ordinary usage', () => {
      const windows = parseCursorUsageSummaryPayload({
        membershipType: 'pro',
        billingCycleEnd: '2026-07-01T00:00:00Z',
        individualUsage: {
          plan: { enabled: true, used: 4200, limit: 10000, totalPercentUsed: 42 },
          onDemand: { enabled: true, used: 0, limit: 10000 },
        },
      });

      const d = evaluateQuotaThrottle(snap(windows));
      expect(d.action).toBe('continue');
      expect(isParkingDecision(d)).toBe(false);
    });

    it('lets a Grok loop run at ordinary usage', () => {
      const windows = parseGrokBillingPayload({
        config: {
          monthlyLimit: { val: 100 },
          used: { val: 25 },
          onDemandCap: { val: 100 },
          history: [{ onDemandUsed: { val: 0 } }],
          billingPeriodEnd: '2026-08-01T00:00:00Z',
        },
      });

      const d = evaluateQuotaThrottle(snap(windows));
      expect(d.action).toBe('continue');
      expect(isParkingDecision(d)).toBe(false);
    });

    it('still parks a Cursor loop once the included plan window is spent', () => {
      const windows = parseCursorUsageSummaryPayload({
        billingCycleEnd: '2026-07-01T00:00:00Z',
        individualUsage: {
          plan: { enabled: true, used: 10000, limit: 10000, totalPercentUsed: 100 },
        },
      });

      const d = evaluateQuotaThrottle(snap(windows));
      expect(d.action).toBe('park-exhausted');
      expect(d.resumeAt).toBe(Date.parse('2026-07-01T00:00:00Z'));
    });
  });
});
