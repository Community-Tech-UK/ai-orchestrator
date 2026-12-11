/**
 * Spare-usage decision: one pure function per question, no clock, no database,
 * no Electron, no Linear. The service (a later step) gathers the facts and asks
 * these functions; every rule is tested here with a table of cases.
 *
 * Rule numbers in comments are the spec's section 4
 * (2026-12-03-spare-weekly-usage_spec).
 */

import type { ProviderQuotaSnapshot, ProviderQuotaWindow } from '../../shared/types/provider-quota.types';
import {
  FIVE_HOUR_NO_START_PERCENT,
  FIVE_HOUR_STOP_PERCENT,
  FRESH_READING_MS,
  KEEP_BACK_POINTS_PER_HOUR_ALONE,
  KEEP_BACK_POINTS_PER_HOUR_WITH_OTHER,
  MAX_SPARE_JOBS_PER_ACCOUNT,
  MIN_TIME_BEFORE_RESET_MS,
  OTHER_ACCOUNT_FRESH_READING_MS,
  OTHER_ACCOUNT_MAX_FIVE_HOUR_PERCENT,
  OTHER_ACCOUNT_MIN_WEEK_LEFT_PERCENT,
  OWN_USE_QUIET_MS,
  SPARE_USAGE_HOUR_MS,
  SPARE_USAGE_WINDOW_HOURS,
  WEEK_STOP_PERCENT,
} from './spare-usage-constants';
import { weeklyWindowAppliesTo } from '../providers/account-pool/weekly-window-model';

/** What the decision reads from one account's usage reading. */
export interface SpareUsageWindows {
  /** Highest percent used of the weekly windows that count for the run's model: all-models, plus that model's own. */
  weeklyUsedPercent: number;
  /** Reset time of the main weekly window, epoch ms. */
  weeklyResetsAt: number;
  /** Percent used of the 5-hour window, or null when the reading has none. */
  fiveHourUsedPercent: number | null;
}

/** Why a new job may not start. One code, the first rule that fails. */
export type SpareUsageReason =
  | 'off'
  | 'account-not-allowed'
  | 'paid-credits-on'
  | 'no-reading'
  | 'stale-reading'
  | 'outside-window'
  | 'too-close-to-reset'
  | 'week-full'
  | 'five-hour-full'
  | 'in-use'
  | 'at-capacity'
  | 'kept-back';

/** Why running jobs must stop. */
export type SpareUsageStop = 'five-hour' | 'week' | 'paid-credits';

/** The facts about one account at one moment. */
export interface SpareUsageInput {
  /** The account's "Use what's left before the weekly reset" switch. */
  switchedOn: boolean;
  /** Enabled, "Automatic use" is "Allowed", and not on the never-use list. */
  allowedForAutomaticWork: boolean;
  /** Paid extra credits are allowed in settings (`sessionAllowProviderOverage`). */
  paidCreditsAllowed: boolean;
  /** From {@link readSpareUsageWindows}; null when there is no usable reading. */
  windows: SpareUsageWindows | null;
  /** `takenAt` of the last reading whose weekly figure was really read, not a header re-stamp. */
  weeklyReadAt: number | null;
  /** When James last used the account in one of his own sessions; "now" while one is busy. Null: never seen. */
  lastUsedByUserAt: number | null;
  /** Spare jobs running on this account now. */
  runningJobs: number;
  /** Another enabled account of the same provider has usage (see {@link accountHasUsageToFallBackOn}). */
  otherAccountHasUsage: boolean;
}

export interface SpareUsageDecision {
  /** A new job may start now. */
  mayStart: boolean;
  /** Set exactly when `mayStart` is false. */
  reason: SpareUsageReason | null;
  /** Percent of the week kept back now; null outside the 36-hour window or with no reading. */
  keptBackPercent: number | null;
  /** 100 minus the highest weekly percent used, within 0 to 100; null with no reading. */
  usageLeftPercent: number | null;
  /** When the 36-hour window opens, epoch ms; null with no reading. */
  windowOpensAt: number | null;
  /**
   * About when a job could start if nothing changes, epoch ms: `now` when one
   * may start. Null when no time alone fixes it (switch off, 5-hour or week
   * full, capacity, no reading, paid credits) or it would be too near the reset.
   */
  estimatedStartAt: number | null;
  /** Running jobs must stop, and why. Independent of the switch. */
  stop: SpareUsageStop | null;
}

/** Floating-point noise (0.07 * 100) must not move a figure across a line. */
function roundPercent(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}

function usedPercent(window: ProviderQuotaWindow): number | null {
  // `limit` 0 means unknown or unlimited, so there is no percent to read.
  if (!(window.limit > 0)) return null;
  const percent = (window.used / window.limit) * 100;
  return Number.isFinite(percent) ? roundPercent(percent) : null;
}

/**
 * Reduces a usage reading to the three figures the decision needs, for a run whose worker starts on `model`.
 * A model-specific weekly window counts only when it is that model's own (`weeklyWindowAppliesTo`): a spent Fable
 * allowance does not hold back a run that works on Opus.
 * Returns null when the reading is not `ok`, has no `<provider>.weekly`
 * window with a limit, or that window has no reset time.
 */
export function readSpareUsageWindows(snapshot: ProviderQuotaSnapshot | null, model: string | null | undefined): SpareUsageWindows | null {
  if (!snapshot?.ok) return null;
  const weeklyId = `${snapshot.provider}.weekly`;
  const modelWeeklyPrefix = `${weeklyId}-`;
  const fiveHourId = `${snapshot.provider}.5h`;

  let mainResetsAt: number | null = null;
  let mainSeen = false;
  let highestWeekly: number | null = null;
  let fiveHour: number | null = null;

  for (const window of snapshot.windows) {
    const percent = usedPercent(window);
    if (percent === null) continue;
    if (window.id === weeklyId) {
      if (!mainSeen) {
        mainSeen = true;
        mainResetsAt = window.resetsAt;
      }
      highestWeekly = Math.max(highestWeekly ?? 0, percent);
    } else if (window.id.startsWith(modelWeeklyPrefix)) {
      if (!weeklyWindowAppliesTo(window, model)) continue;
      highestWeekly = Math.max(highestWeekly ?? 0, percent);
    } else if (window.id === fiveHourId && fiveHour === null) {
      fiveHour = percent;
    }
  }

  if (!mainSeen || highestWeekly === null || mainResetsAt === null || !Number.isFinite(mainResetsAt)) return null;
  return { weeklyUsedPercent: highestWeekly, weeklyResetsAt: mainResetsAt, fiveHourUsedPercent: fiveHour };
}

/**
 * Whether another account of the same provider has usage to fall back on
 * (rule 4): its weekly figure was read in the last 30 minutes, at least 20% of
 * its week is left, and its 5-hour window is under 70% used or absent.
 */
export function accountHasUsageToFallBackOn(
  windows: SpareUsageWindows | null,
  weeklyReadAt: number | null,
  now: number,
): boolean {
  if (!windows || weeklyReadAt === null) return false;
  if (now - weeklyReadAt > OTHER_ACCOUNT_FRESH_READING_MS) return false;
  if (100 - windows.weeklyUsedPercent < OTHER_ACCOUNT_MIN_WEEK_LEFT_PERCENT) return false;
  return windows.fiveHourUsedPercent === null || windows.fiveHourUsedPercent < OTHER_ACCOUNT_MAX_FIVE_HOUR_PERCENT;
}

function stopDecision(input: SpareUsageInput, now: number): SpareUsageStop | null {
  if (input.paidCreditsAllowed) return 'paid-credits';
  const windows = input.windows;
  if (!windows) return null;
  // A weekly figure whose reset has passed describes last week, not this one.
  // A stale figure can only stop a job early, never let one start.
  if (windows.weeklyResetsAt > now && windows.weeklyUsedPercent >= WEEK_STOP_PERCENT) return 'week';
  if (windows.fiveHourUsedPercent !== null && windows.fiveHourUsedPercent >= FIVE_HOUR_STOP_PERCENT) {
    return 'five-hour';
  }
  return null;
}

function firstFailedRule(
  input: SpareUsageInput,
  windows: SpareUsageWindows | null,
  facts: { usageLeft: number; hoursToReset: number; keptBack: number } | null,
  now: number,
): SpareUsageReason | null {
  if (!input.switchedOn) return 'off';
  if (!input.allowedForAutomaticWork) return 'account-not-allowed';
  if (input.paidCreditsAllowed) return 'paid-credits-on';
  if (!windows || !facts) return 'no-reading';
  if (input.weeklyReadAt === null || now - input.weeklyReadAt > FRESH_READING_MS) return 'stale-reading';
  if (facts.hoursToReset > SPARE_USAGE_WINDOW_HOURS) return 'outside-window';
  if (windows.weeklyResetsAt - now < MIN_TIME_BEFORE_RESET_MS) return 'too-close-to-reset';
  if (windows.weeklyUsedPercent >= WEEK_STOP_PERCENT) return 'week-full';
  if (windows.fiveHourUsedPercent !== null && windows.fiveHourUsedPercent >= FIVE_HOUR_NO_START_PERCENT) {
    return 'five-hour-full';
  }
  if (input.lastUsedByUserAt !== null && now - input.lastUsedByUserAt < OWN_USE_QUIET_MS) return 'in-use';
  if (input.runningJobs >= MAX_SPARE_JOBS_PER_ACCOUNT) return 'at-capacity';
  // Start only while more is left than is kept back; equal does not start.
  if (!(facts.usageLeft > facts.keptBack)) return 'kept-back';
  return null;
}

function estimateStartAt(
  input: SpareUsageInput,
  windows: SpareUsageWindows,
  usageLeft: number,
  ratePerHour: number,
  windowOpensAt: number,
  now: number,
): number | null {
  // The instant the amount kept back has shrunk to what is left.
  const keptBackShrinksTo = windows.weeklyResetsAt - (usageLeft / ratePerHour) * SPARE_USAGE_HOUR_MS;
  let at = Math.max(now, windowOpensAt, keptBackShrinksTo);
  if (input.lastUsedByUserAt !== null) at = Math.max(at, input.lastUsedByUserAt + OWN_USE_QUIET_MS);
  return at > windows.weeklyResetsAt - MIN_TIME_BEFORE_RESET_MS ? null : at;
}

/** Reasons a clock alone will clear, so an estimate means something. */
const TIME_ONLY_REASONS: ReadonlySet<SpareUsageReason> = new Set(['outside-window', 'in-use', 'kept-back']);

/**
 * Decides, for one account, whether a new spare job may start and whether
 * running ones must stop (spec rules 1 and 3 to 8, 16 and 17). Nothing here
 * reads Linear or a ticket.
 */
export function decideSpareUsage(input: SpareUsageInput, now: number): SpareUsageDecision {
  const stop = stopDecision(input, now);
  const windows = input.windows;
  const ratePerHour = input.otherAccountHasUsage
    ? KEEP_BACK_POINTS_PER_HOUR_WITH_OTHER
    : KEEP_BACK_POINTS_PER_HOUR_ALONE;

  let usageLeft: number | null = null;
  let windowOpensAt: number | null = null;
  let keptBack: number | null = null;
  let facts: { usageLeft: number; hoursToReset: number; keptBack: number } | null = null;
  if (windows) {
    usageLeft = Math.min(100, Math.max(0, roundPercent(100 - windows.weeklyUsedPercent)));
    windowOpensAt = windows.weeklyResetsAt - SPARE_USAGE_WINDOW_HOURS * SPARE_USAGE_HOUR_MS;
    const hoursToReset = (windows.weeklyResetsAt - now) / SPARE_USAGE_HOUR_MS;
    const keptBackNow = Math.max(0, hoursToReset) * ratePerHour;
    facts = { usageLeft, hoursToReset, keptBack: keptBackNow };
    keptBack = hoursToReset <= SPARE_USAGE_WINDOW_HOURS ? keptBackNow : null;
  }

  const reason = firstFailedRule(input, windows, facts, now);
  let estimatedStartAt: number | null = null;
  if (reason === null) {
    estimatedStartAt = now;
  } else if (TIME_ONLY_REASONS.has(reason) && windows && usageLeft !== null && windowOpensAt !== null) {
    estimatedStartAt = estimateStartAt(input, windows, usageLeft, ratePerHour, windowOpensAt, now);
  }

  return {
    mayStart: reason === null,
    reason,
    keptBackPercent: keptBack,
    usageLeftPercent: usageLeft,
    windowOpensAt,
    estimatedStartAt,
    stop,
  };
}
