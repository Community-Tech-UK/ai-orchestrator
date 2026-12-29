/**
 * Types for the spare-week report (consumed by its spec; the script itself is plain ESM JavaScript).
 */

export type SpareWeekStatus = 'open' | 'end-unknown' | 'no-credit-readings' | 'no-credit-amounts' | 'credit-currency-changed' | 'credit-readings-conflict' | 'baseline-week' | 'partial-week' | 'enabled-from-not-given' | 'too-few-baseline-weeks' | 'qualifies';

export interface SpareWeekCreditReading {
  at: number;
  /** Null when the window's percentage is not a number from 0 to 100; such a reading never has `amounts`. */
  usedPercent: number | null;
  /**
   * Null unless the detail is two amounts with the same currency sign (not the generic `¤`) or three-letter code, such as
   * `£1.00/£58.00`, the percentage is readable, and the line has a readable all-models weekly window whose reset is still
   * ahead of it (its figures are current). `used` and `limit` are exact decimal text without commas or redundant zeros (`'1010.5'`), never a
   * rounded number.
   */
  amounts: { currency: string; used: string; limit: string } | null;
}

export interface SpareWeek {
  /** Epoch seconds of the weekly reset (the middle of the reset times its readings name). */
  resetAt: number;
  /** The latest reset time its readings name: the week is over, and ended before the switch, only once this has passed. */
  latestReset: number;
  /** Epoch seconds (unrounded) the week is taken to have begun: 7 days before its earliest reset, or the previous recorded reset if earlier and under two weeks back. */
  beganAt: number;
  completed: boolean;
  /** 100 minus the fullest weekly window at the end of the week; null while open, when the end was not sampled, when the last reading's fullest weekly window is not known (a percentage outside 0 to 100, or a model window whose own reset has passed, is not given, or is more than 15 minutes before the all-models reset the same line names), when any other weekly reading is stamped after that end and before the latest reset time the week names, or when a reading naming another week (or no readable week) is stamped at that end, or later naming a reset more than 15 minutes short of a week after that time. */
  unusedPercent: number | null;
  /** The credits readings either side of the reset (null when either is missing, a same-moment reading on either side disagrees, including a second credits window on the same line, or the two sides agree and a reading stamped between the week's earliest and latest reset times says otherwise); `moved` is null without both amounts in one currency. */
  credits: { before: SpareWeekCreditReading; after: SpareWeekCreditReading; moved: boolean | null } | null;
  /** Set only on a qualifying week: the account's weeks that ended at or before `enabledFrom`, and their mean unused share. */
  baselineWeeks: number;
  baselinePercent: number | null;
  /** Set only on a qualifying week: whether its unused share is below that mean, compared exactly (never through rounded sums). */
  lowerThanBaseline: boolean | null;
  status: SpareWeekStatus;
}

export interface SpareWeekReport {
  provider: string;
  accounts: Array<{ account: string; weeks: SpareWeek[] }>;
}

export interface QualifyingSpareWeek {
  account: string;
  resetAt: number;
  unusedPercent: number;
  baselinePercent: number;
  lowerThanBaseline: boolean;
  creditsMoved: boolean;
}

export declare const MIN_BASELINE_WEEKS: number;
export declare const ORIGINAL_SIGN_IN: string;
/** `unreadable` lists the windows whose percentage is not a number from 0 to 100 (left out of `windows`). A line whose `account` is present but not a non-empty name, or is `ORIGINAL_SIGN_IN` itself, is skipped; a line without one is `ORIGINAL_SIGN_IN`'s. `repeat` is true when the line has an all-models weekly window and is stamped at or after every all-models weekly reset it names, readable percentage or not. */
export declare function parseHistory(text: string): Array<{ tool: string; account: string; at: number; windows: unknown[]; unreadable: unknown[]; repeat: boolean }>;
/** `now` is epoch seconds (default the current time): a week whose reset is after it is open, and a reading stamped after it is skipped. */
export declare function buildReport(
  text: string,
  options?: { provider?: string; account?: string | null; now?: number; enabledFrom?: number | null },
): SpareWeekReport;
export declare function qualifyingWeeks(report: SpareWeekReport): QualifyingSpareWeek[];
export declare function readHistoryFile(path: string): string;
/** Epoch seconds of an ISO date and time with its zone; throws on a day or time that does not exist, a missing zone, or a fraction of a second finer than the number can hold. */
export declare function parseSwitchMoment(text: string): number;
/** Throws on an unknown option, a stray word, an option given twice or one without a value. */
export declare function parseOptions(argv: string[]): {
  json: boolean;
  history: string | null;
  provider: string | null;
  account: string | null;
  'enabled-from': string | null;
};
