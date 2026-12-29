#!/usr/bin/env node
/**
 * Which account-weeks can settle "Across one real reset"? (spare weekly usage, live check 9.)
 *
 * Read-only. Check 9 compares an account's unused share for a whole week with that account's own earlier weeks, and
 * says the paid-credits figure must not move across the reset. Both figures come from the usage monitor's log
 * (`~/.usage/history.jsonl`). Reading that log by hand is how a week used to be judged; this does it the same way each time
 * and says why a week does not count yet. It opens one file, makes no network call, writes nothing and calls no provider.
 *
 * A week is the readings of one account that name the same weekly reset (resets within 15 minutes are one week). Its unused
 * share is 100 minus the fullest weekly window of the last reading at or before the reset (spec rule 4); that reading must
 * be within 6 hours of every reset time the week names or the end of the week is unknown. Paid credits are the nearest
 * `credits` readings within 6 hours either side (measured the same way, from the exact reset times, never a rounded one;
 * a credits reading stamped at a reset time is on neither side, but when the readings either side agree and it says
 * otherwise, the credits are unknown),
 * and both need a paid amount in the same currency: a percentage alone, or amounts in two currencies, do not show whether
 * it moved. A credits reading whose percentage is not a number from 0 to 100, or on a line that is not a repeat (below)
 * but has no readable all-models weekly window whose reset is still ahead, has no paid amount, but it is still the nearest
 * reading on its side: a further one never stands in for it. A reading taken
 * between the earliest and latest reset times a week names is not known to be before or after the reset, so it stands
 * for none of those: not the end of the week, nor the credits before or after (though when both sides agree, a credits
 * reading there that says otherwise still leaves the credits unknown). The log cannot tell when the account's
 * switch went on, so the person who switched it on names the sign-in and gives that moment (`--account` with
 * `--enabled-from`; one moment is never applied to several sign-ins): the baseline is the mean unused share of the
 * account's completed weeks that ended at or before it (at least 2; a week ended at the latest reset time it names, so a
 * week whose reset times straddle the moment counts on neither side), and only a week that began at or after it can
 * qualify. A week began 7 days before its reset, or at the account's previous recorded reset if that is earlier and less
 * than two weeks before. Without the switch moment no week qualifies.
 *
 * A log line stamped after the moment the report runs has not happened yet, so it is skipped: it can never be the end of a
 * week or a credits reading either side of a reset.
 *
 * A line stamped at or after the weekly reset it names is the monitor repeating what it saw before that reset, so
 * neither its weekly figures nor its reset time count, and when every all-models weekly reset it names (readable
 * percentage or not) has passed, nor do its credits. A line whose fullest weekly window is not known (a
 * weekly percentage that is not a number from 0 to 100, a model's weekly window whose own reset has passed or is not
 * given, so its figure may be from before that reset, or one whose reset is more than 15 minutes before the all-models
 * reset the line names, so it starts again before the week ends) is never the end of a week. Any weekly reading stamped after a
 * week's last reading and before the latest reset time that week names (a line with no readable all-models window, or
 * one of this week stamped between its reset times, included) leaves that week's end unknown: until then the account
 * may not have reset, and the earlier reading may show the week emptier than it was. Readings stamped at the same
 * moment that disagree (the end of a week, or the nearest credits on one side) leave that moment unknown: which one the
 * log lists last proves nothing. Two credits windows on one line are two such readings. A reading that names another
 * week, stamped at the same moment as a week's last reading or after it, contradicts it when it is stamped before the
 * latest reset time that week names (until then it may not have reset) or names a reset more than 15 minutes short of a
 * week after that time (a weekly window lasts a week, so that window began before the week ended: the reset was moved,
 * not reached). That week's end is then unknown: one moment is never counted as the end of two weeks, and a moved reset
 * is one week, not two.
 *
 * It never says the check passed. Whether the switch stayed on all week with ready tickets is not in this log either.
 *
 * Usage:
 *   npm run audit:spare-week -- [--provider claude] [--account <name>] [--history <file>] [--json]
 *   npm run audit:spare-week -- --account <name> --enabled-from <ISO time>   (the unlabelled sign-in's name is "(original sign-in)";
 *   a log line whose account is that name, or is not a name at all, belongs to no sign-in and is skipped)
 */

import { readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

/** Readings that name resets this close together are the same week (the log's reset times jitter by fractions of a second). */
const WEEK_GROUP_SECONDS = 15 * 60;
/** How near the reset a reading must be to stand for the end of the week, or for the credits before and after it. */
const EDGE_SECONDS = 6 * 60 * 60;
const WEEK_SECONDS = 7 * 24 * 60 * 60;
export const MIN_BASELINE_WEEKS = 2;
/** The log leaves `account` out for the sign-in the monitor was first set up with. */
export const ORIGINAL_SIGN_IN = '(original sign-in)';
/** The widest time `Date` can show, in seconds; a reading claiming a time beyond it is not a reading. */
const LAST_TIME_SECONDS = 8.64e12;
const isTime = (value) => Number.isFinite(value) && Math.abs(value) <= LAST_TIME_SECONDS;
/** A share of an allowance: below 0% or above 100% is not a reading (it would make the unused share exceed 100%). */
const isPercent = (value) => Number.isFinite(value) && value >= 0 && value <= 100;
const isWeeklyLabel = (label) => label === 'weekly' || label.startsWith('weekly ');

/**
 * The sign-in a log line belongs to: its `account` text, or the original sign-in when the field is left out. Null when the
 * field is there but is not a name (a number, null, empty text) or is the original sign-in's own report name: whose
 * reading that is cannot be known, and counting it as the original sign-in's could settle that sign-in's week with
 * another account's readings.
 */
function accountOf(entry) {
  if (!Object.hasOwn(entry, 'account')) return ORIGINAL_SIGN_IN;
  const { account } = entry;
  return typeof account === 'string' && account && account !== ORIGINAL_SIGN_IN ? account : null;
}

/**
 * Lines of the log as `{ tool, account, at, windows, unreadable, repeat }`; a line that is not a reading, or whose account
 * is not known (see `accountOf`), is skipped. A window whose
 * percentage is not a number from 0 to 100 is left out of `windows` and kept in `unreadable`, so a row with an unreadable
 * weekly window never gives a partial fullest window: its figure is not known (see `weeklyReadings`), though its reset
 * time still shows whether the row is stale (see `weeklyEvidence`).
 * `repeat` says the line has an all-models weekly window and is stamped at or after every all-models weekly reset it
 * names, readable percentage or not: the monitor repeating what it saw before those resets (see `creditReadings`). A
 * line that also names one still ahead may carry a current reading, so it is not a repeat.
 */
export function parseHistory(text) {
  const rows = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (typeof entry?.tool !== 'string' || !isTime(entry.updated_at) || !Array.isArray(entry.windows)) continue;
    const account = accountOf(entry);
    if (account === null) continue;
    const labelled = entry.windows.filter((window) => window && typeof window.label === 'string');
    const allModels = labelled.filter((window) => window.label === 'weekly');
    rows.push({
      tool: entry.tool,
      account,
      at: entry.updated_at,
      windows: labelled.filter((window) => isPercent(window.used_percent)),
      unreadable: labelled.filter((window) => !isPercent(window.used_percent)),
      repeat: allModels.length > 0 && allModels.every((window) => isTime(window.reset_at) && window.reset_at <= entry.updated_at),
    });
  }
  return rows;
}

/**
 * The whole detail `£52.740/£1,058.54` as `{ currency: '£', used: '52.74', limit: '1058.54' }`. Null unless it is exactly
 * two amounts with the same currency in front of each, written as a currency sign (a Unicode currency symbol other than the
 * generic `¤`, which names no currency) or a
 * three-letter code the runtime knows as a currency, such as `USD` (`MAX` is a word, not a currency): other text, a
 * percent sign, a bare number pair or mixed currencies is not a paid amount this report can compare. An amount's commas must separate thousands (`1,010.00`); `1,,0` or `1,0` is not an amount.
 * Amounts stay exact decimal text, never a floating-point number, which would make `10.000000000000005` and
 * `10.000000000000006` (or two amounts in the thousands of trillions a penny apart) the same.
 */
const AMOUNT = String.raw`(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)`;
const CURRENCY = String.raw`(\p{Sc}|[A-Z]{3})`;
const CURRENCY_CODES = new Set(Intl.supportedValuesOf('currency'));
/** `¤` is a currency symbol that names no currency (a stand-in when the real one is unknown), so two `¤` amounts may be in different currencies. */
const GENERIC_CURRENCY_SIGN = '\u00a4';
const CREDIT_DETAIL = new RegExp(String.raw`^\s*${CURRENCY}\s?${AMOUNT}\s*/\s*${CURRENCY}\s?${AMOUNT}\s*$`, 'u');
function creditAmounts(detail) {
  const match = typeof detail === 'string' ? CREDIT_DETAIL.exec(detail) : null;
  if (!match || match[1] !== match[3] || match[1] === GENERIC_CURRENCY_SIGN) return null;
  if (/^[A-Z]{3}$/.test(match[1]) && !CURRENCY_CODES.has(match[1])) return null;
  return { currency: match[1], used: exactAmount(match[2]), limit: exactAmount(match[4]) };
}

/**
 * One amount as its shortest exact decimal text: no commas, no leading zeros, no trailing zeros after the point. The zeros
 * are counted in one pass, so a long fraction takes time in proportion to its length (a `/0+$/` search starts again at every
 * zero and takes time in proportion to its square).
 */
function exactAmount(text) {
  const [whole, fraction = ''] = text.replaceAll(',', '').split('.');
  let start = 0;
  while (start < whole.length - 1 && whole[start] === '0') start += 1;
  let end = fraction.length;
  while (end > 0 && fraction[end - 1] === '0') end -= 1;
  const digits = whole.slice(start);
  return end ? `${digits}.${fraction.slice(0, end)}` : digits;
}

/**
 * A number from the log as the exact decimal its shortest text shows (`30.1` is 301 × 10^-1, never the binary fraction
 * nearest it), as `{ units, exponent }`. Sums and comparisons of these are exact, so a week that leaves exactly the
 * baseline's unused share is never called lower because floating-point adding left a stray last digit.
 */
function decimalOf(value) {
  const [coefficient, power = '0'] = String(value).split('e');
  const [whole, fraction = ''] = coefficient.split('.');
  return { units: BigInt(whole + fraction), exponent: Number(power) - fraction.length };
}
/** `value` counted in units of 10^`exponent` (an exponent at or below the value's own). */
const unitsAt = (value, exponent) => value.units * 10n ** BigInt(value.exponent - exponent);
const finestExponent = (values) => Math.min(0, ...values.map((value) => value.exponent));
const sameDecimal = (a, b) => unitsAt(a, finestExponent([a, b])) === unitsAt(b, finestExponent([a, b]));
/** 100 × `count` minus the sum of `used` shares, as the nearest number: the summed unused share of `count` weeks. */
function unusedTotal(used) {
  const exponent = finestExponent(used);
  const total = 100n * BigInt(used.length) * 10n ** BigInt(-exponent) - used.reduce((sum, value) => sum + unitsAt(value, exponent), 0n);
  return Number(`${total}e${exponent}`);
}

/**
 * One row's weekly view: the fullest weekly window, once for each reset its all-models windows name (a row listing two
 * resets claims two weeks at one moment, which the overlap rule in `accountWeeks` refuses, whichever it lists first).
 * Empty when it has no usable all-models reset, or when a reset it names is not still ahead of the row's own time: a row
 * stamped at or after the reset it names is the monitor repeating what it saw before the reset, so it is a reading of
 * neither week and its reset time is not evidence of when the week ended.
 *
 * `used` is null when the fullest weekly window at that week's reset is not known: a weekly window's percentage is
 * unreadable, a model's weekly window does not name a reset still ahead of the row (its figure may be from before its own
 * reset), or it names one more than 15 minutes before the all-models reset this row names (that window starts again
 * before the week ends, so by the end of the week its figure is no longer the one this row shows). The row still says which week the account was in,
 * so it is kept: if it is the week's last reading, the end of the week is unknown, rather than taken from an earlier
 * reading that may show the week emptier than it was.
 */
function weeklyReadings(row) {
  const weekly = row.windows.filter((window) => isWeeklyLabel(window.label));
  const resets = weekly.filter((window) => window.label === 'weekly').map((window) => window.reset_at);
  if (!resets.length || resets.some((reset) => !isTime(reset) || reset <= row.at)) return [];
  const readable = !row.unreadable.some((window) => isWeeklyLabel(window.label));
  const fullest = Math.max(...weekly.map((window) => window.used_percent));
  return [...new Set(resets)].map((reset) => {
    const runsToReset = (window) => isTime(window.reset_at) && window.reset_at > row.at && window.reset_at >= reset - WEEK_GROUP_SECONDS;
    return { at: row.at, reset, used: readable && weekly.every(runsToReset) ? fullest : null };
  });
}

/**
 * Whether a row says anything about the account's weekly use: it has a weekly window (all-models or a model's), readable
 * or not, and is not wholly stale (it has an all-models weekly window, and every weekly window, readable or not, names a
 * reset at or before the row's own time: the monitor repeating what it saw before those resets, a reading of no week, so
 * an unreadable percentage on it says nothing either).
 */
function weeklyEvidence(row) {
  const weekly = [...row.windows, ...row.unreadable].filter((window) => isWeeklyLabel(window.label));
  const stale = weekly.some((window) => window.label === 'weekly') && weekly.every((window) => isTime(window.reset_at) && window.reset_at <= row.at);
  return weekly.length > 0 && !stale;
}

/**
 * One row's credits view, once for each credits window: two that say different things are two readings at one moment,
 * which `agreedAt` refuses, so the window the log lists first never decides it. A repeat row (see `parseHistory`) carries
 * none: it is the monitor repeating what it saw before those resets, so its credits are from before them and are not the
 * reading after them.
 *
 * Any other credits window is a reading at the row's time, so a further one never stands in for it. Its paid amount counts
 * only when its percentage is a number from 0 to 100 and the row has a readable all-models weekly window whose reset is still ahead (see
 * `weeklyReadings`), which shows the figures are current; otherwise it has no amount, and a week whose nearest credits
 * reading on a side is that one cannot say whether paid credits moved.
 */
function creditReadings(row) {
  if (row.repeat) return [];
  const current = weeklyReadings(row).length > 0;
  const readable = row.windows
    .filter((window) => window.label === 'credits')
    .map((credits) => ({ at: row.at, usedPercent: credits.used_percent, amounts: current ? creditAmounts(credits.detail) : null }));
  const unreadable = row.unreadable.filter((window) => window.label === 'credits').map(() => ({ at: row.at, usedPercent: null, amounts: null }));
  return [...readable, ...unreadable];
}

/** What a credits reading says about the paid amount; two readings that say the same thing have the same key. */
const creditKey = (reading) => (reading.amounts ? `${reading.amounts.currency} ${reading.amounts.used}` : 'no amount');

/**
 * `sorted[index]` when every reading stamped at the same moment says the same thing (`keyOf`); null when they disagree, or
 * there is no reading at `index`. Which of two same-moment readings is "the" reading is decided only by the order of the log's
 * lines, so when they differ neither can stand for that moment.
 */
function agreedAt(sorted, index, keyOf) {
  const reading = sorted[index];
  if (!reading) return null;
  const key = keyOf(reading);
  for (let other = index - 1; other >= 0 && sorted[other].at === reading.at; other -= 1) if (keyOf(sorted[other]) !== key) return null;
  for (let other = index + 1; other < sorted.length && sorted[other].at === reading.at; other += 1) if (keyOf(sorted[other]) !== key) return null;
  return reading;
}

/** Groups readings by the weekly reset they name, oldest week first. */
function groupWeeks(readings) {
  const sorted = [...readings].sort((a, b) => a.reset - b.reset);
  const groups = [];
  for (const reading of sorted) {
    const last = groups[groups.length - 1];
    if (last && reading.reset - last.firstReset <= WEEK_GROUP_SECONDS) last.readings.push(reading);
    else groups.push({ firstReset: reading.reset, readings: [reading] });
  }
  return groups.map((group) => {
    const resets = group.readings.map((reading) => reading.reset).sort((a, b) => a - b);
    return {
      resetAt: resets[Math.floor(resets.length / 2)],
      earliestReset: resets[0],
      latestReset: resets[resets.length - 1],
      readings: group.readings.sort((a, b) => a.at - b.at),
    };
  });
}

/**
 * Whether the paid amount changed at all, to the last digit either reading shows (`10.000` and `10.004` differ; `10.0` and
 * `10.00` do not), compared as exact decimal text; null when either reading lacks it (the same percentage can be a
 * different amount) or the two are in different currencies (the numbers cannot be compared).
 */
function creditsMoved(before, after) {
  if (!before.amounts || !after.amounts || before.amounts.currency !== after.amounts.currency) return null;
  return after.amounts.used !== before.amounts.used;
}

/** In readings sorted by time, the index of the first one for which `isLater(at)` holds (the length when there is none). */
function firstWhere(sorted, isLater) {
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (isLater(sorted[middle].at)) high = middle;
    else low = middle + 1;
  }
  return low;
}

function creditStatus(credits) {
  if (!credits) return 'no-credit-readings';
  if (!credits.before.amounts || !credits.after.amounts) return 'no-credit-amounts';
  return credits.moved === null ? 'credit-currency-changed' : null;
}

/** The weeks of one account, each with its status; `now` is epoch seconds. */
function accountWeeks(rows, now, enabledFrom) {
  const credits = rows.flatMap(creditReadings).sort((a, b) => a.at - b.at);
  const perRow = rows.map((row) => ({ row, readings: weeklyReadings(row) }));
  const groups = groupWeeks(perRow.flatMap(({ readings }) => readings));
  const weekOf = new Map(groups.flatMap((group, week) => group.readings.map((reading) => [reading, week])));
  /**
   * Every row with weekly evidence (see `weeklyEvidence`), oldest first: once for each week it names, with that reset, or
   * once as week -1 when it names no usable week (no readable all-models window, a reset that is not a time, or one
   * all-models reset already passed beside another still ahead).
   */
  const timeline = perRow
    .flatMap(({ row, readings }) => {
      if (readings.length) return readings.map((reading) => ({ at: reading.at, reset: reading.reset, week: weekOf.get(reading) }));
      return weeklyEvidence(row) ? [{ at: row.at, reset: Infinity, week: -1 }] : [];
    })
    .sort((a, b) => a.at - b.at);
  /**
   * Whether weekly evidence stamped at `from` (the week's last reading at or before its earliest reset) or later says
   * `from` may not be the end of `week`, whose latest reset time is `latestReset`:
   * - anything else stamped after `from` and before `latestReset`, of this week or not: until then the account may not
   *   have reset, so that later reading may show the week fuller than `from` does (same-moment readings of this week are
   *   left to `agreedAt`);
   * - a reading of another week (or of no known week) at `from`, which contradicts it;
   * - a reading of another week naming a reset more than 15 minutes short of a week after `latestReset`: a weekly window
   *   lasts a week, so that window began before this week ended, and the reset this week names was moved, not reached.
   * A reading cannot name a reset at or before its own time (see `weeklyReadings`), so no reading stamped from
   * `nextWeekFrom` on can name such a reset.
   */
  const endContradicted = (week, from, latestReset) => {
    const nextWeekFrom = latestReset + WEEK_SECONDS - WEEK_GROUP_SECONDS;
    for (let index = firstWhere(timeline, (at) => at >= from); index < timeline.length && timeline[index].at < nextWeekFrom; index += 1) {
      const { at, reset, week: named } = timeline[index];
      if (named === week ? at > from && at < latestReset : at < latestReset || reset < nextWeekFrom) return true;
    }
    return false;
  };
  /** Each week with a known end: its fullest weekly window then, as an exact decimal. */
  const endUsed = new Map();
  /**
   * Weeks whose nearest credits reading on a side has a same-moment reading that says otherwise, or whose two sides agree
   * while a reading stamped between its reset times says otherwise.
   */
  const conflictingCredits = new Set();
  const weeks = groups.map(({ resetAt, earliestReset, latestReset, readings }, index) => {
    // The previous recorded reset began this week if it is less than two weeks back, wherever in its own range of times it
    // fell (an earlier start can only make a week partial); two weeks or more back, it closed a week before an unlogged one.
    const previous = groups[index - 1];
    const previousStart = previous && earliestReset - previous.latestReset < 2 * WEEK_SECONDS ? previous.earliestReset : Infinity;
    const beganAt = Math.min(earliestReset - WEEK_SECONDS, previousStart);
    // The reset happened somewhere between the earliest and latest time the week names, so only after the latest is it
    // known to be over, and only a week whose latest reset is at or before the switch moment ended before the switch.
    // A reading stands for the end of the week, or the credits either side, only if it is within 6 hours of the reset
    // wherever in that range the reset fell: one before is measured to the latest time, one after from the earliest.
    const completed = latestReset <= now;
    // Same-moment readings that disagree leave that moment unknown (see `agreedAt`), and an earlier reading is not the end;
    // nor is one whose fullest weekly window is not known, or one that later weekly evidence contradicts (see
    // `endContradicted`).
    const final = agreedAt(readings, readings.findLastIndex((reading) => reading.at <= earliestReset), (reading) => reading.used);
    const endKnown = completed && final !== null && final.used !== null && latestReset - final.at <= EDGE_SECONDS && !endContradicted(index, final.at, latestReset);
    // The nearest credits reading on each side; when it is too far from the reset, every other one is further. Each side
    // excludes the reset times themselves: a reading stamped at the reset is not known to be from before it or after it.
    // Such a reading is on neither side, but it is still a reading: when the two sides agree and it says otherwise, the
    // amount changed on one side of the reset or the other, so the credits are not known to be unchanged. (When the two
    // sides differ, the amount moved whichever side it is from.)
    const beforeIndex = firstWhere(credits, (at) => at >= earliestReset) - 1;
    const afterIndex = firstWhere(credits, (at) => at > latestReset);
    const nearestBefore = credits[beforeIndex];
    const nearestAfter = credits[afterIndex];
    const before = nearestBefore && latestReset - nearestBefore.at <= EDGE_SECONDS ? nearestBefore : null;
    const after = nearestAfter && nearestAfter.at - earliestReset <= EDGE_SECONDS ? nearestAfter : null;
    const atReset = credits.slice(beforeIndex + 1, afterIndex);
    const creditsAgree =
      before !== null &&
      after !== null &&
      agreedAt(credits, beforeIndex, creditKey) !== null &&
      agreedAt(credits, afterIndex, creditKey) !== null &&
      (creditKey(before) !== creditKey(after) || atReset.every((reading) => creditKey(reading) === creditKey(before)));
    const week = {
      resetAt,
      latestReset,
      beganAt,
      completed,
      unusedPercent: endKnown ? unusedTotal([decimalOf(final.used)]) : null,
      credits: creditsAgree ? { before, after, moved: creditsMoved(before, after) } : null,
      baselineWeeks: 0,
      baselinePercent: null,
      lowerThanBaseline: null,
      status: 'open',
    };
    if (endKnown) endUsed.set(week, decimalOf(final.used));
    if (before !== null && after !== null && !creditsAgree) conflictingCredits.add(week);
    return week;
  });
  const endedBeforeSwitch = (week) => enabledFrom !== null && week.latestReset <= enabledFrom;
  const baselineEra = weeks.filter((week) => week.completed && endedBeforeSwitch(week) && week.unusedPercent !== null);
  const baselineUsed = baselineEra.map((week) => endUsed.get(week));
  const baselinePercent = baselineEra.length ? unusedTotal(baselineUsed) / baselineEra.length : null;
  // The baseline weeks' summed used share as one exact decimal, worked out once and rescaled for each qualifying week.
  const baselineExponent = finestExponent(baselineUsed);
  const baselineSum = {
    units: baselineUsed.reduce((sum, value) => sum + unitsAt(value, baselineExponent), 0n),
    exponent: baselineExponent,
  };
  for (const week of weeks) {
    const creditProblem = conflictingCredits.has(week) ? 'credit-readings-conflict' : creditStatus(week.credits);
    if (!week.completed) week.status = 'open';
    else if (endedBeforeSwitch(week)) week.status = 'baseline-week';
    else if (enabledFrom !== null && week.beganAt < enabledFrom) week.status = 'partial-week';
    else if (week.unusedPercent === null) week.status = 'end-unknown';
    else if (creditProblem) week.status = creditProblem;
    else if (enabledFrom === null) week.status = 'enabled-from-not-given';
    else if (baselineEra.length < MIN_BASELINE_WEEKS) week.status = 'too-few-baseline-weeks';
    else {
      week.status = 'qualifies';
      week.baselineWeeks = baselineEra.length;
      week.baselinePercent = baselinePercent;
      // Lower unused share means a fuller week: n × this week's used share above the baseline weeks' summed used share.
      const used = endUsed.get(week);
      const exponent = finestExponent([used, baselineSum]);
      week.lowerThanBaseline = BigInt(baselineUsed.length) * unitsAt(used, exponent) > unitsAt(baselineSum, exponent);
    }
  }
  return weeks;
}

/**
 * The report for one provider's log rows. `account` limits it to one sign-in. `now` and `enabledFrom` are epoch seconds (a
 * week whose reset is after `now` is still open, and a reading stamped after `now` is skipped; `enabledFrom` is when that
 * sign-in's switch went on, or null if not given).
 * `enabledFrom` without `account` is refused: it would qualify weeks of sign-ins that were never switched on.
 */
export function buildReport(text, { provider = 'claude', account = null, now = Date.now() / 1000, enabledFrom = null } = {}) {
  if (enabledFrom !== null && account === null) {
    throw new Error('--enabled-from is when one sign-in was switched on; name that sign-in with --account.');
  }
  const byAccount = new Map();
  for (const row of parseHistory(text)) {
    // A reading stamped after `now` has not been taken yet (a wrong clock or a hand-made line): it stands for nothing.
    if (row.tool !== provider || row.at > now || (account !== null && row.account !== account)) continue;
    const rows = byAccount.get(row.account);
    if (rows) rows.push(row);
    else byAccount.set(row.account, [row]);
  }
  const accounts = [...byAccount.entries()].map(([name, rows]) => ({ account: name, weeks: accountWeeks(rows, now, enabledFrom) }));
  return { provider, accounts: accounts.sort((a, b) => a.account.localeCompare(b.account)) };
}

/** The weeks that carry every measurement the check needs, with whether each is lower than its baseline. */
export function qualifyingWeeks(report) {
  return report.accounts.flatMap(({ account, weeks }) =>
    weeks
      .filter((week) => week.status === 'qualifies')
      .map((week) => ({
        account,
        resetAt: week.resetAt,
        unusedPercent: week.unusedPercent,
        baselinePercent: week.baselinePercent,
        lowerThanBaseline: week.lowerThanBaseline,
        creditsMoved: week.credits.moved,
      })),
  );
}

/** The history file's text; a missing path, a folder or an unreadable file is an error, never an empty report. */
export function readHistoryFile(path) {
  let stat;
  try {
    stat = statSync(path);
  } catch {
    throw new Error('The usage history file does not exist or cannot be read.');
  }
  if (!stat.isFile()) throw new Error('The usage history path is not a file.');
  return readFileSync(path, 'utf8');
}

const iso = (seconds) => new Date(seconds * 1000).toISOString().slice(0, 16) + 'Z';
const percent = (value) => (value === null ? 'unknown' : `${Math.round(value * 10) / 10}%`);

function weekLine(week) {
  const parts = [`${iso(week.resetAt)} ${week.status}`];
  if (week.completed) parts.push(`unused ${percent(week.unusedPercent)}`);
  if (week.status === 'qualifies') parts.push(`baseline ${percent(week.baselinePercent)} over ${week.baselineWeeks}`);
  if (week.credits && week.credits.moved !== null) parts.push(`credits ${week.credits.moved ? 'moved' : 'unchanged'}`);
  return `  ${parts.join(', ')}`;
}

const VALUE_OPTIONS = ['history', 'provider', 'account', 'enabled-from'];

/**
 * The command's options. An unknown option, a stray word, an option given twice or one with no value (`--history` last,
 * `--history --json`, `--history=`) is an error: falling back to the default would read, and print, a different file or
 * sign-in than the one asked for.
 */
export function parseOptions(argv) {
  const options = { json: { type: 'boolean', multiple: true } };
  for (const name of VALUE_OPTIONS) options[name] = { type: 'string', multiple: true };
  const { values } = parseArgs({ args: argv, options, strict: true, allowPositionals: false });
  if (values.json && values.json.length > 1) throw new Error('Give --json once.');
  const parsed = { json: values.json !== undefined };
  for (const name of VALUE_OPTIONS) {
    const given = values[name];
    if (!given) {
      parsed[name] = null;
      continue;
    }
    if (given.length > 1) throw new Error(`Give --${name} once.`);
    if (!given[0]) throw new Error(`--${name} needs a value.`);
    parsed[name] = given[0];
  }
  return parsed;
}

const MOMENT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(\.\d{1,9})?)?(Z|([+-])(\d{2}):(\d{2}))$/;

/**
 * The switch moment `2026-12-20T09:00:00Z` (or `+01:00`, seconds optional) as epoch seconds. Refuses anything else,
 * including a day or time that does not exist (`2026-02-30`, `25:00`), which `Date.parse` would quietly move to another
 * day, and a time without its zone, which would depend on the computer's clock setting. Also refuses a fraction of a
 * second finer than a number can hold at that date (`2026-12-13T00:00:00.000000001Z` would become the same number as
 * midnight, and a week beginning at midnight would wrongly count as begun after the switch). The log's times are numbers
 * too, so a moment a number holds exactly is compared exactly; to the microsecond is always held from 1834 to 2106.
 */
export function parseSwitchMoment(text) {
  const match = MOMENT.exec(text);
  const refuse = () => new Error('--enabled-from must be a real date and time with its time zone, such as 2026-12-20T09:00:00Z.');
  if (!match) throw refuse();
  const [year, month, day, hour, minute, second = 0] = match.slice(1, 7).map((part) => (part === undefined ? undefined : Number(part)));
  const utc = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  const exists =
    utc.getUTCFullYear() === year && utc.getUTCMonth() === month - 1 && utc.getUTCDate() === day &&
    utc.getUTCHours() === hour && utc.getUTCMinutes() === minute && utc.getUTCSeconds() === second;
  const offsetHours = match[10] === undefined ? 0 : Number(match[10]);
  const offsetMinutes = match[11] === undefined ? 0 : Number(match[11]);
  if (!exists || offsetHours > 23 || offsetMinutes > 59) throw refuse();
  const offset = (match[9] === '-' ? -1 : 1) * (offsetHours * 3600 + offsetMinutes * 60);
  const fraction = (match[7] ?? '.').slice(1);
  const exact = { units: BigInt(utc.getTime() / 1000 - offset) * 10n ** BigInt(fraction.length) + BigInt(fraction || 0), exponent: -fraction.length };
  const seconds = Number(`${exact.units}e${exact.exponent}`);
  if (!sameDecimal(decimalOf(seconds), exact)) {
    throw new Error('--enabled-from is more precise than the usage log\'s times can be compared at; give fewer digits after the seconds.');
  }
  return seconds;
}

function main(argv) {
  let args;
  let report;
  try {
    args = parseOptions(argv);
    const enabledFrom = args['enabled-from'] === null ? null : parseSwitchMoment(args['enabled-from']);
    const text = readHistoryFile(args.history ?? join(homedir(), '.usage', 'history.jsonl'));
    report = buildReport(text, { provider: args.provider ?? 'claude', account: args.account, enabledFrom });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
    return;
  }
  const qualifying = qualifyingWeeks(report);
  if (args.json) {
    console.log(JSON.stringify({ ...report, qualifying }, null, 2));
    return;
  }
  for (const { account, weeks } of report.accounts) {
    console.log(`${account}: ${weeks.filter((week) => week.completed).length} completed weeks`);
    for (const week of weeks) console.log(weekLine(week));
  }
  console.log(`Weeks with every measurement: ${qualifying.length}`);
  for (const week of qualifying) {
    const direction = week.lowerThanBaseline ? 'lower than' : 'not lower than';
    console.log(`  ${week.account} ${iso(week.resetAt)}: unused ${percent(week.unusedPercent)}, ${direction} baseline ${percent(week.baselinePercent)}; paid credits ${week.creditsMoved ? 'moved' : 'unchanged'}`);
  }
  console.log('Not in this log: whether the account\'s spare-time switch was on all week with ready tickets. This report never marks the check passed.');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2));
}
