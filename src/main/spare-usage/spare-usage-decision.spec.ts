import { describe, expect, it } from 'vitest';
import type { ProviderId, ProviderQuotaSnapshot, ProviderQuotaWindow } from '../../shared/types/provider-quota.types';
import {
  accountHasUsageToFallBackOn,
  decideSpareUsage,
  readSpareUsageWindows,
  type SpareUsageInput,
  type SpareUsageWindows,
} from './spare-usage-decision';
import {
  FRESH_READING_MS,
  OTHER_ACCOUNT_FRESH_READING_MS,
  OWN_USE_QUIET_MS,
  SPARE_USAGE_HOUR_MS,
} from './spare-usage-constants';

const NOW = 1_800_000_000_000;
const HOUR = SPARE_USAGE_HOUR_MS;
const MINUTE = 60_000;

function window(id: string, usedPercent: number, resetsAt: number | null = null): ProviderQuotaWindow {
  return { kind: 'rolling-window', id, label: id, unit: 'percent', used: usedPercent, limit: 100, remaining: 100 - usedPercent, resetsAt };
}

function snapshot(
  provider: ProviderId,
  windows: ProviderQuotaWindow[],
  overrides: Partial<ProviderQuotaSnapshot> = {},
): ProviderQuotaSnapshot {
  return { provider, takenAt: NOW, source: 'admin-api', ok: true, windows, ...overrides };
}

function windowsAt(hoursToReset: number, weeklyUsedPercent: number, fiveHourUsedPercent: number | null = null): SpareUsageWindows {
  return { weeklyUsedPercent, weeklyResetsAt: NOW + hoursToReset * HOUR, fiveHourUsedPercent };
}

/** An account that passes every rule: inside the window with plenty left. Overrides replace single facts. */
function input(overrides: Partial<SpareUsageInput> = {}): SpareUsageInput {
  return {
    switchedOn: true,
    allowedForAutomaticWork: true,
    paidCreditsAllowed: false,
    windows: windowsAt(20, 10),
    weeklyReadAt: NOW,
    lastUsedByUserAt: null,
    runningJobs: 0,
    otherAccountHasUsage: false,
    ...overrides,
  };
}

/** Decision for an account `hours` from its reset with `left` percent of the week left. */
function decideWithLeft(hours: number, left: number, otherAccountHasUsage: boolean) {
  return decideSpareUsage(input({ windows: windowsAt(hours, 100 - left), otherAccountHasUsage }), NOW);
}

describe('readSpareUsageWindows', () => {
  it('reads the weekly, reset and 5-hour figures of a Claude reading', () => {
    const reset = NOW + 10 * HOUR;
    const result = readSpareUsageWindows(
      snapshot('claude', [window('claude.5h', 12), window('claude.weekly', 40, reset), window('claude.credits', 99)]),
      'opus',
    );
    expect(result).toEqual({ weeklyUsedPercent: 40, weeklyResetsAt: reset, fiveHourUsedPercent: 12 });
  });

  it('reads a Codex reading by its own ids', () => {
    const reset = NOW + 5 * HOUR;
    const result = readSpareUsageWindows(snapshot('codex', [window('codex.5h', 3), window('codex.weekly', 55, reset)]), undefined);
    expect(result).toEqual({ weeklyUsedPercent: 55, weeklyResetsAt: reset, fiveHourUsedPercent: 3 });
  });

  it('weekly 40 used and the run model\'s own weekly window 95 used gives 5 left', () => {
    const reading = readSpareUsageWindows(
      snapshot('claude', [window('claude.weekly', 40, NOW + 6 * HOUR), window('claude.weekly-opus', 95, NOW + 6 * HOUR)]),
      'opus',
    );
    expect(reading?.weeklyUsedPercent).toBe(95);
    const decision = decideSpareUsage(input({ windows: reading }), NOW);
    expect(decision.usageLeftPercent).toBe(5);
  });

  it('does not count another model\'s weekly window: a spent Fable allowance leaves an Opus run its week', () => {
    const reading = readSpareUsageWindows(
      snapshot('claude', [window('claude.weekly', 80, NOW + 13 * HOUR), window('claude.weekly-fable', 100, NOW + 13 * HOUR)]),
      'claude-opus-5-5',
    );
    expect(reading?.weeklyUsedPercent).toBe(80);
  });

  it('counts a model\'s weekly window when the run works on that model', () => {
    const reading = readSpareUsageWindows(
      snapshot('claude', [window('claude.weekly', 80, NOW + 13 * HOUR), window('claude.weekly-fable', 100, NOW + 13 * HOUR)]),
      'claude-fable-5-2',
    );
    expect(reading?.weeklyUsedPercent).toBe(100);
  });

  it('with no model known, judges by the all-models window alone', () => {
    const reading = readSpareUsageWindows(
      snapshot('claude', [window('claude.weekly', 30, NOW + 13 * HOUR), window('claude.weekly-sonnet', 90, NOW + 13 * HOUR)]),
      undefined,
    );
    expect(reading?.weeklyUsedPercent).toBe(30);
  });

  it('takes the reset time from the main weekly window, not a model-specific one', () => {
    const reading = readSpareUsageWindows(
      snapshot('claude', [window('claude.weekly-sonnet', 90, NOW + 1 * HOUR), window('claude.weekly', 20, NOW + 9 * HOUR)]),
      'sonnet',
    );
    expect(reading?.weeklyResetsAt).toBe(NOW + 9 * HOUR);
  });

  it('does not count the other provider\'s weekly ids or the credits window', () => {
    const reading = readSpareUsageWindows(
      snapshot('claude', [window('claude.weekly', 10, NOW + HOUR), window('codex.weekly', 99), window('claude.credits', 100)]),
      'opus',
    );
    expect(reading?.weeklyUsedPercent).toBe(10);
  });

  it('gives a null 5-hour figure when the reading has no 5-hour window', () => {
    const reading = readSpareUsageWindows(snapshot('claude', [window('claude.weekly', 10, NOW + HOUR)]), 'opus');
    expect(reading?.fiveHourUsedPercent).toBeNull();
  });

  it('computes percent used from used and limit', () => {
    const weekly: ProviderQuotaWindow = { ...window('claude.weekly', 0, NOW + HOUR), used: 30, limit: 200 };
    expect(readSpareUsageWindows(snapshot('claude', [weekly]), 'opus')?.weeklyUsedPercent).toBe(15);
  });

  it('is not moved across a line by floating-point noise', () => {
    // 7 / 100 * 100 is 7.000000000000001 in floating point.
    const weekly: ProviderQuotaWindow = { ...window('claude.weekly', 0, NOW + HOUR), used: 7, limit: 100 };
    expect(readSpareUsageWindows(snapshot('claude', [weekly]), 'opus')?.weeklyUsedPercent).toBe(7);
  });

  it('returns null when the reading is not ok', () => {
    expect(readSpareUsageWindows(snapshot('claude', [window('claude.weekly', 10, NOW + HOUR)], { ok: false }), 'opus')).toBeNull();
  });

  it('returns null for no reading at all', () => {
    expect(readSpareUsageWindows(null, 'opus')).toBeNull();
  });

  it('returns null when there is no main weekly window', () => {
    expect(readSpareUsageWindows(snapshot('claude', [window('claude.5h', 10), window('claude.weekly-opus', 10, NOW + HOUR)]), 'opus')).toBeNull();
  });

  it('returns null when the main weekly window has no reset time', () => {
    expect(readSpareUsageWindows(snapshot('claude', [window('claude.weekly', 10, null)]), 'opus')).toBeNull();
  });

  it('returns null when the main weekly window has no limit to read a percent from', () => {
    const weekly: ProviderQuotaWindow = { ...window('claude.weekly', 0, NOW + HOUR), limit: 0 };
    expect(readSpareUsageWindows(snapshot('claude', [weekly]), 'opus')).toBeNull();
  });
});

describe('accountHasUsageToFallBackOn', () => {
  const fresh = NOW - 5 * MINUTE;

  it('is true with 20% or more left, a 5-hour window under 70% and a fresh reading', () => {
    expect(accountHasUsageToFallBackOn(windowsAt(40, 80, 69.9), fresh, NOW)).toBe(true);
  });

  it('is false just under 20% left and true at exactly 20%', () => {
    expect(accountHasUsageToFallBackOn(windowsAt(40, 80.1), fresh, NOW)).toBe(false);
    expect(accountHasUsageToFallBackOn(windowsAt(40, 80), fresh, NOW)).toBe(true);
  });

  it('is false with the 5-hour window at 70% and true just under', () => {
    expect(accountHasUsageToFallBackOn(windowsAt(40, 10, 70), fresh, NOW)).toBe(false);
    expect(accountHasUsageToFallBackOn(windowsAt(40, 10, 69.9), fresh, NOW)).toBe(true);
  });

  it('treats a missing 5-hour window as fine', () => {
    expect(accountHasUsageToFallBackOn(windowsAt(40, 10, null), fresh, NOW)).toBe(true);
  });

  it('judges the fullest weekly window that counts for the run\'s model, as "usage left" does', () => {
    const reading = readSpareUsageWindows(
      snapshot('claude', [window('claude.weekly', 10, NOW + 40 * HOUR), window('claude.weekly-opus', 90, NOW + 40 * HOUR)]),
      'opus',
    );
    expect(accountHasUsageToFallBackOn(reading, fresh, NOW)).toBe(false);
  });

  it('allows a weekly reading up to 30 minutes old and no older', () => {
    expect(accountHasUsageToFallBackOn(windowsAt(40, 10), NOW - OTHER_ACCOUNT_FRESH_READING_MS, NOW)).toBe(true);
    expect(accountHasUsageToFallBackOn(windowsAt(40, 10), NOW - OTHER_ACCOUNT_FRESH_READING_MS - 1, NOW)).toBe(false);
  });

  it('is false with no reading or no read time', () => {
    expect(accountHasUsageToFallBackOn(null, fresh, NOW)).toBe(false);
    expect(accountHasUsageToFallBackOn(windowsAt(40, 10), null, NOW)).toBe(false);
  });
});

describe('decideSpareUsage: the start rule (spec rule 4 table)', () => {
  // [hours to reset, left needed with no other account, left needed with another account]
  const TABLE: readonly (readonly [number, number, number])[] = [
    [36, 72, 36],
    [24, 48, 24],
    [12, 24, 12],
    [6, 12, 6],
    [1, 2, 1],
  ];

  describe.each(TABLE)('%d hours to reset', (hours, aloneNeeds, otherNeeds) => {
    it(`no other account: starts above ${aloneNeeds}% left, not at it or below`, () => {
      const above = decideWithLeft(hours, aloneNeeds + 0.1, false);
      expect(above.mayStart).toBe(true);
      expect(above.reason).toBeNull();
      expect(above.keptBackPercent).toBe(aloneNeeds);

      for (const left of [aloneNeeds, aloneNeeds - 0.1]) {
        expect(decideWithLeft(hours, left, false).mayStart).toBe(false);
      }
    });

    it(`another account has usage: starts above ${otherNeeds}% left, not at it or below`, () => {
      const isLastRow = hours === 1;
      // At 1 hour the table's 1% sits under the 98%-used stop line (rule 7), which then decides.
      const left = isLastRow ? 2.1 : otherNeeds + 0.1;
      const above = decideWithLeft(hours, left, true);
      expect(above.mayStart).toBe(true);
      expect(above.keptBackPercent).toBe(otherNeeds);

      const at = decideWithLeft(hours, otherNeeds, true);
      expect(at.mayStart).toBe(false);
      expect(at.reason).toBe(isLastRow ? 'week-full' : 'kept-back');
      expect(decideWithLeft(hours, otherNeeds - 0.1, true).mayStart).toBe(false);
    });
  });

  it('keeps back exactly what is left: start when left equals kept back is refused', () => {
    const decision = decideWithLeft(24, 48, false);
    expect(decision.mayStart).toBe(false);
    expect(decision.reason).toBe('kept-back');
    expect(decision.keptBackPercent).toBe(48);
    expect(decision.usageLeftPercent).toBe(48);
  });

  it('keeps back less as the reset nears: the same leftover starts later but not sooner', () => {
    expect(decideWithLeft(30, 50, false).reason).toBe('kept-back');
    expect(decideWithLeft(24, 50, false).mayStart).toBe(true);
  });

  it('scales continuously between whole hours', () => {
    expect(decideWithLeft(17.5, 35.1, false).mayStart).toBe(true);
    expect(decideWithLeft(17.5, 34.9, false).mayStart).toBe(false);
  });

  it('starts at exactly 36 hours and not a moment before the window opens', () => {
    expect(decideSpareUsage(input({ windows: windowsAt(36, 0) }), NOW).mayStart).toBe(true);
    const early = decideSpareUsage(input({ windows: { ...windowsAt(36, 0), weeklyResetsAt: NOW + 36 * HOUR + 1 } }), NOW);
    expect(early.mayStart).toBe(false);
    expect(early.reason).toBe('outside-window');
  });
});

describe('decideSpareUsage: the six leftovers in spec section 1', () => {
  // Percent of the week unused when each account-week ended.
  const LEFTOVERS = [34, 37, 42, 49, 67, 69];

  /** Hours before the reset at which a job first qualifies, from the estimate made when the window opens. */
  function firstQualifyingHour(left: number, otherAccountHasUsage: boolean): number {
    const resetsAt = NOW + 36 * HOUR;
    const decision = decideSpareUsage(
      input({ windows: { weeklyUsedPercent: 100 - left, weeklyResetsAt: resetsAt, fiveHourUsedPercent: null }, otherAccountHasUsage }),
      NOW,
    );
    if (decision.mayStart) return 36;
    expect(decision.estimatedStartAt).not.toBeNull();
    return (resetsAt - (decision.estimatedStartAt as number)) / HOUR;
  }

  it.each(LEFTOVERS)('%d%% left, no other account: first qualifies when hours to reset fall below left / 2', (left) => {
    const hour = firstQualifyingHour(left, false);
    expect(hour).toBeCloseTo(Math.min(36, left / 2), 6);
    // Just before that hour the reading is refused; just after, a job may start.
    if (hour < 36) {
      expect(decideWithLeft(hour + 0.01, left, false).mayStart).toBe(false);
      expect(decideWithLeft(hour - 0.01, left, false).mayStart).toBe(true);
    }
  });

  it.each(LEFTOVERS)('%d%% left, another account has usage: first qualifies when hours to reset fall below left', (left) => {
    const hour = firstQualifyingHour(left, true);
    expect(hour).toBeCloseTo(Math.min(36, left), 6);
    if (hour < 36) {
      expect(decideWithLeft(hour + 0.01, left, true).mayStart).toBe(false);
      expect(decideWithLeft(hour - 0.01, left, true).mayStart).toBe(true);
    }
  });

  it('gives the hours the section 1 figures imply', () => {
    expect(LEFTOVERS.map((left) => firstQualifyingHour(left, false))).toEqual([17, 18.5, 21, 24.5, 33.5, 34.5]);
    expect(LEFTOVERS.map((left) => firstQualifyingHour(left, true))).toEqual([34, 36, 36, 36, 36, 36]);
  });
});

describe('decideSpareUsage: reason codes, each alone', () => {
  it('starts when every rule passes', () => {
    const decision = decideSpareUsage(input(), NOW);
    expect(decision).toMatchObject({ mayStart: true, reason: null, stop: null, estimatedStartAt: NOW });
  });

  it('off: the switch is not on', () => {
    const decision = decideSpareUsage(input({ switchedOn: false }), NOW);
    expect(decision.mayStart).toBe(false);
    expect(decision.reason).toBe('off');
  });

  it('off whatever the readings say', () => {
    expect(decideSpareUsage(input({ switchedOn: false, windows: windowsAt(1, 0) }), NOW).mayStart).toBe(false);
  });

  it('account-not-allowed: the account is not allowed for automatic work', () => {
    expect(decideSpareUsage(input({ allowedForAutomaticWork: false }), NOW).reason).toBe('account-not-allowed');
  });

  it('paid-credits-on: paid extra credits are allowed in settings', () => {
    expect(decideSpareUsage(input({ paidCreditsAllowed: true }), NOW).reason).toBe('paid-credits-on');
  });

  it('no-reading: there are no usable windows', () => {
    const decision = decideSpareUsage(input({ windows: null, weeklyReadAt: null }), NOW);
    expect(decision.reason).toBe('no-reading');
    expect(decision.usageLeftPercent).toBeNull();
    expect(decision.windowOpensAt).toBeNull();
    expect(decision.keptBackPercent).toBeNull();
  });

  it('stale-reading: a weekly figure read 16 minutes ago', () => {
    const decision = decideSpareUsage(input({ weeklyReadAt: NOW - 16 * MINUTE }), NOW);
    expect(decision.reason).toBe('stale-reading');
  });

  it('a weekly figure read exactly 15 minutes ago is still fresh, one millisecond more is not', () => {
    expect(decideSpareUsage(input({ weeklyReadAt: NOW - FRESH_READING_MS }), NOW).mayStart).toBe(true);
    expect(decideSpareUsage(input({ weeklyReadAt: NOW - FRESH_READING_MS - 1 }), NOW).reason).toBe('stale-reading');
  });

  it('stale-reading: the weekly figure was never really read', () => {
    expect(decideSpareUsage(input({ weeklyReadAt: null }), NOW).reason).toBe('stale-reading');
  });

  it('outside-window: more than 36 hours to the reset, with a time estimate', () => {
    const decision = decideSpareUsage(input({ windows: windowsAt(50, 0) }), NOW);
    expect(decision.reason).toBe('outside-window');
    expect(decision.windowOpensAt).toBe(NOW + 14 * HOUR);
    expect(decision.keptBackPercent).toBeNull();
    expect(decision.estimatedStartAt).toBe(NOW + 14 * HOUR);
  });

  it('after the reset (resetsAt 167 hours away) is outside-window', () => {
    const decision = decideSpareUsage(input({ windows: windowsAt(167, 5) }), NOW);
    expect(decision.mayStart).toBe(false);
    expect(decision.reason).toBe('outside-window');
  });

  it('too-close-to-reset: under 30 minutes to the reset, not at exactly 30', () => {
    expect(decideSpareUsage(input({ windows: windowsAt(0.5, 0) }), NOW).mayStart).toBe(true);
    const closer = decideSpareUsage(input({ windows: { ...windowsAt(0.5, 0), weeklyResetsAt: NOW + 30 * MINUTE - 1 } }), NOW);
    expect(closer.reason).toBe('too-close-to-reset');
    expect(closer.estimatedStartAt).toBeNull();
  });

  it('too-close-to-reset: a reset time that has already passed', () => {
    expect(decideSpareUsage(input({ windows: windowsAt(-1, 0) }), NOW).reason).toBe('too-close-to-reset');
  });

  it('week-full: the week is 98% used, not at 97.9', () => {
    expect(decideSpareUsage(input({ windows: windowsAt(1, 97.9) }), NOW).mayStart).toBe(true);
    expect(decideSpareUsage(input({ windows: windowsAt(1, 98) }), NOW).reason).toBe('week-full');
  });

  it('five-hour-full: the 5-hour window is 70% used, not at 69.9', () => {
    expect(decideSpareUsage(input({ windows: windowsAt(20, 10, 69.9) }), NOW).mayStart).toBe(true);
    const decision = decideSpareUsage(input({ windows: windowsAt(20, 10, 70) }), NOW);
    expect(decision.reason).toBe('five-hour-full');
    expect(decision.estimatedStartAt).toBeNull();
  });

  it('a missing 5-hour window is not a refusal', () => {
    const decision = decideSpareUsage(input({ windows: windowsAt(20, 10, null) }), NOW);
    expect(decision.mayStart).toBe(true);
  });

  it('in-use: James used the account 29 minutes ago, not 30', () => {
    const recent = decideSpareUsage(input({ lastUsedByUserAt: NOW - 29 * MINUTE }), NOW);
    expect(recent.reason).toBe('in-use');
    expect(recent.estimatedStartAt).toBe(NOW - 29 * MINUTE + OWN_USE_QUIET_MS);
    expect(decideSpareUsage(input({ lastUsedByUserAt: NOW - OWN_USE_QUIET_MS }), NOW).mayStart).toBe(true);
  });

  it('in-use: a session of his that is busy right now counts as "now"', () => {
    expect(decideSpareUsage(input({ lastUsedByUserAt: NOW }), NOW).reason).toBe('in-use');
  });

  it('at-capacity: one run already going on the account (a build is heavy), none is room', () => {
    expect(decideSpareUsage(input({ runningJobs: 0 }), NOW).mayStart).toBe(true);
    const full = decideSpareUsage(input({ runningJobs: 1 }), NOW);
    expect(full.reason).toBe('at-capacity');
    expect(full.estimatedStartAt).toBeNull();
  });

  it('kept-back: not enough is left, with a time estimate', () => {
    const decision = decideSpareUsage(input({ windows: windowsAt(30, 50) }), NOW);
    expect(decision.reason).toBe('kept-back');
    expect(decision.keptBackPercent).toBe(60);
    // 50% left, kept back 2 a hour: the amounts meet 25 hours before the reset, 5 hours from now.
    expect(decision.estimatedStartAt).toBe(NOW + 5 * HOUR);
  });

  it('the time estimate waits for James\'s quiet time as well as for the amount kept back', () => {
    const decision = decideSpareUsage(input({ windows: windowsAt(30, 50), lastUsedByUserAt: NOW - 10 * MINUTE }), NOW);
    expect(decision.reason).toBe('in-use');
    expect(decision.estimatedStartAt).toBe(NOW + 5 * HOUR);
    const soon = decideSpareUsage(input({ windows: windowsAt(20, 50), lastUsedByUserAt: NOW - 10 * MINUTE }), NOW);
    expect(soon.estimatedStartAt).toBe(NOW + 20 * MINUTE);
  });

  it('gives no estimate when the quiet time would run past the last moment a job may start', () => {
    // 40 minutes to the reset; James's quiet time ends 30 minutes from now, 10 minutes before the reset.
    // The last start is 30 minutes before the reset, so there is no start before it.
    const decision = decideSpareUsage(input({ windows: windowsAt(40 / 60, 0), lastUsedByUserAt: NOW }), NOW);
    expect(decision.reason).toBe('in-use');
    expect(decision.estimatedStartAt).toBeNull();
  });

  it('gives no estimate for a leftover that week-full already rules out', () => {
    const decision = decideSpareUsage(input({ windows: windowsAt(10, 99.4) }), NOW);
    expect(decision.reason).toBe('week-full');
    expect(decision.estimatedStartAt).toBeNull();
  });

  it('reports the usage left clamped between 0 and 100', () => {
    expect(decideSpareUsage(input({ windows: windowsAt(20, 130) }), NOW).usageLeftPercent).toBe(0);
    expect(decideSpareUsage(input({ windows: windowsAt(20, 0) }), NOW).usageLeftPercent).toBe(100);
  });

  it('reports the first rule that fails when several do', () => {
    expect(decideSpareUsage(input({ switchedOn: false, paidCreditsAllowed: true, runningJobs: 2 }), NOW).reason).toBe('off');
    expect(decideSpareUsage(input({ paidCreditsAllowed: true, windows: null }), NOW).reason).toBe('paid-credits-on');
    expect(decideSpareUsage(input({ windows: windowsAt(20, 99), runningJobs: 2 }), NOW).reason).toBe('week-full');
  });
});

describe('decideSpareUsage: the stop decision', () => {
  it('stops for the 5-hour window at 90, not at 89.9', () => {
    expect(decideSpareUsage(input({ windows: windowsAt(20, 10, 89.9) }), NOW).stop).toBeNull();
    expect(decideSpareUsage(input({ windows: windowsAt(20, 10, 90) }), NOW).stop).toBe('five-hour');
  });

  it('stops for the week at 98, not at 97.9', () => {
    expect(decideSpareUsage(input({ windows: windowsAt(20, 97.9) }), NOW).stop).toBeNull();
    expect(decideSpareUsage(input({ windows: windowsAt(20, 98) }), NOW).stop).toBe('week');
  });

  it('names the week when both lines are crossed', () => {
    expect(decideSpareUsage(input({ windows: windowsAt(20, 99, 95) }), NOW).stop).toBe('week');
  });

  it('stops for a model-specific weekly window at 98', () => {
    const reading = readSpareUsageWindows(
      snapshot('claude', [window('claude.weekly', 40, NOW + 6 * HOUR), window('claude.weekly-opus', 98, NOW + 6 * HOUR)]),
      'opus',
    );
    expect(decideSpareUsage(input({ windows: reading }), NOW).stop).toBe('week');
  });

  it('does not stop for a week figure whose reset has passed', () => {
    expect(decideSpareUsage(input({ windows: windowsAt(-1, 99) }), NOW).stop).toBeNull();
  });

  it('does not stop with no reading', () => {
    expect(decideSpareUsage(input({ windows: null }), NOW).stop).toBeNull();
  });

  it('stops whether or not the switch is on, and on a stale reading', () => {
    const off = input({ switchedOn: false, windows: windowsAt(20, 10, 95), weeklyReadAt: NOW - HOUR });
    expect(decideSpareUsage(off, NOW).stop).toBe('five-hour');
  });
});

describe('decideSpareUsage: paid extra credits', () => {
  it('refuses to start whatever the readings say, and running jobs must stop', () => {
    const generous = input({ paidCreditsAllowed: true, windows: windowsAt(1, 0), otherAccountHasUsage: true });
    const decision = decideSpareUsage(generous, NOW);
    expect(decision.mayStart).toBe(false);
    expect(decision.reason).toBe('paid-credits-on');
    expect(decision.stop).toBe('paid-credits');
  });

  it('stops running jobs even when there is no reading', () => {
    expect(decideSpareUsage(input({ paidCreditsAllowed: true, windows: null }), NOW).stop).toBe('paid-credits');
  });

  it('is not stopped, and may start, with paid extra credits not allowed', () => {
    const decision = decideSpareUsage(input({ paidCreditsAllowed: false }), NOW);
    expect(decision.mayStart).toBe(true);
    expect(decision.stop).toBeNull();
  });
});
