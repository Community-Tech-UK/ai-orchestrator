import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  buildReport,
  MIN_BASELINE_WEEKS,
  ORIGINAL_SIGN_IN,
  parseHistory,
  parseOptions,
  parseSwitchMoment,
  qualifyingWeeks,
  readHistoryFile,
} from '../spare-week-report.mjs';

const HOUR = 3600;
const DAY = 24 * HOUR;
/** Week resets, one a week apart (epoch seconds), oldest first. */
const R1 = 1_790_000_000;
const R = [R1, R1 + 7 * DAY, R1 + 14 * DAY, R1 + 21 * DAY, R1 + 28 * DAY];
const SCRIPT = path.resolve(__dirname, '..', 'spare-week-report.mjs');

interface Reading {
  at: number;
  reset: number;
  used: number;
  model?: number;
  /** The model window's own reset time; the weekly reset when left out. */
  modelReset?: number | null;
  credits?: { percent: number; detail?: string | null };
  account?: string;
  tool?: string;
}

function line(r: Reading): string {
  const windows: Record<string, unknown>[] = [
    { label: '5-hour', used_percent: 0, reset_at: null },
    { label: 'weekly', used_percent: r.used, reset_at: r.reset },
    { label: 'weekly Fable', used_percent: r.model ?? 0, reset_at: r.modelReset === undefined ? r.reset : r.modelReset },
  ];
  if (r.credits) windows.push({ label: 'credits', used_percent: r.credits.percent, reset_at: null, detail: r.credits.detail ?? null });
  const row: Record<string, unknown> = { status: 'allowed', primary: 1, windows, tool: r.tool ?? 'claude', updated_at: r.at };
  if (r.account) row['account'] = r.account;
  return JSON.stringify(row);
}

const log = (...readings: Reading[]) => readings.map(line).join('\n') + '\n';

/** A week that ends sampled 1 hour before its reset, with the given unused share, and no credits. */
const week = (reset: number, unused: number, extra: Partial<Reading> = {}): Reading[] => [
  { at: reset - 5 * DAY, reset, used: 10, ...extra },
  { at: reset - HOUR, reset, used: 100 - unused, ...extra },
];
const creditsAround = (reset: number, before: string, after: string, extra: Partial<Reading> = {}): Reading[] => [
  { at: reset - 2 * HOUR, reset, used: 50, credits: { percent: 90, detail: before }, ...extra },
  { at: reset + HOUR, reset: reset + 7 * DAY, used: 0, credits: { percent: 90, detail: after }, ...extra },
];

describe('parseHistory', () => {
  it('skips lines that are not readings and names the unlabelled sign-in', () => {
    const rows = parseHistory(`not json\n{"tool":"claude"}\n\n${line({ at: 5, reset: 9, used: 1 })}\n`);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ tool: 'claude', account: ORIGINAL_SIGN_IN, at: 5 });
  });

  it('skips a reading or window whose number is beyond any real time or percentage', () => {
    const rows = parseHistory(
      [
        '{"tool":"claude","updated_at":1e309,"windows":[]}',
        '{"tool":"claude","updated_at":5,"windows":[{"label":"weekly","used_percent":1e309,"reset_at":9},{"label":"5-hour","used_percent":3}]}',
      ].join('\n'),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].windows).toEqual([{ label: '5-hour', used_percent: 3 }]);
    expect(rows[0].unreadable).toEqual([{ label: 'weekly', used_percent: 1e309, reset_at: 9 }]);
  });

  it('lists a window whose percentage is below 0 or above 100 as unreadable', () => {
    const [row] = parseHistory(line({ at: 5, reset: 9, used: -20, model: 120, credits: { percent: 100.5 } }));
    expect(row.windows.map((window) => (window as { label: string }).label)).toEqual(['5-hour']);
    expect(row.unreadable.map((window) => (window as { label: string }).label)).toEqual(['weekly', 'weekly Fable', 'credits']);
  });

  it('marks a line stamped at or after an all-models weekly reset it names as a repeat, readable or not', () => {
    // A line that also names an all-models reset still ahead may carry a current reading, so it is not a repeat.
    const mixed = JSON.stringify({
      tool: 'claude',
      updated_at: 9,
      windows: [
        { label: 'weekly', used_percent: 5, reset_at: 10 },
        { label: 'weekly', used_percent: 150, reset_at: 8 },
      ],
    });
    const rows = parseHistory(`${log({ at: 9, reset: 9, used: 105 }, { at: 9, reset: 10, used: 5, modelReset: 8 }, { at: 9, reset: 8, used: 5 })}${mixed}\n`);
    expect(rows.map((row) => row.repeat)).toEqual([true, false, true, false]);
  });
});

describe('buildReport weeks', () => {
  const now = R[4] + DAY;

  it('groups readings whose reset times jitter by a fraction of a second into one week', () => {
    const text = log(
      { at: R[0] - 3 * DAY, reset: R[0] + 0.99, used: 20 },
      { at: R[0] - 2 * DAY, reset: R[0] + 0.01, used: 30 },
      { at: R[0] - HOUR, reset: R[0] + 0.5, used: 40 },
    );
    const [only] = buildReport(text, { now }).accounts;
    expect(only.weeks).toHaveLength(1);
    expect(only.weeks[0].unusedPercent).toBe(60);
  });

  it('counts the fullest weekly window, so a spent model window leaves nothing unused', () => {
    const text = log({ at: R[0] - HOUR, reset: R[0], used: 40, model: 100 });
    expect(buildReport(text, { now }).accounts[0].weeks[0].unusedPercent).toBe(0);
  });

  it('ignores a reading taken after the reset that still names the old reset', () => {
    const text = log({ at: R[0] - HOUR, reset: R[0], used: 70 }, { at: R[0] + 2 * HOUR, reset: R[0], used: 0 });
    expect(buildReport(text, { now }).accounts[0].weeks[0].unusedPercent).toBe(30);
  });

  it('ignores a reading taken after the reset it names, even when the week rounds to a later moment', () => {
    const text = log(
      { at: R[0] - 2 * HOUR, reset: R[0] + 0.6, used: 80 },
      { at: R[0] - HOUR, reset: R[0] + 0.6, used: 90 },
      { at: R[0] + 0.2, reset: R[0] + 0.1, used: 0 },
    );
    expect(buildReport(text, { now }).accounts[0].weeks[0].unusedPercent).toBe(10);
  });

  it('leaves the end of a week unknown when the last reading is more than 6 hours before the reset', () => {
    const text = log({ at: R[0] - 7 * HOUR, reset: R[0], used: 70 });
    const [first] = buildReport(text, { now }).accounts[0].weeks;
    expect(first.unusedPercent).toBeNull();
    expect(first.status).toBe('end-unknown');
  });

  it('keeps a week open until its reset and never reports its unused share', () => {
    const text = log({ at: R[0] - HOUR, reset: R[0], used: 70 });
    const [first] = buildReport(text, { now: R[0] - 1 }).accounts[0].weeks;
    expect(first).toMatchObject({ completed: false, status: 'open', unusedPercent: null });
  });

  it('keeps a week open until the latest reset time its readings name', () => {
    const text = log({ at: R[0] - HOUR, reset: R[0], used: 70 }, { at: R[0] - HOUR / 2, reset: R[0] + 600, used: 70 });
    expect(buildReport(text, { now: R[0] + 300 }).accounts[0].weeks[0]).toMatchObject({ completed: false, status: 'open' });
  });

  it('keeps each account and provider apart', () => {
    const text = log(...week(R[0], 40), ...week(R[0], 10, { account: 'pool-a' }), ...week(R[0], 99, { tool: 'codex' }));
    const report = buildReport(text, { now });
    expect(report.accounts.map(({ account }) => account)).toEqual([ORIGINAL_SIGN_IN, 'pool-a']);
    expect(report.accounts.map(({ weeks }) => weeks[0].unusedPercent)).toEqual([40, 10]);
    expect(buildReport(text, { now, account: 'pool-a' }).accounts).toHaveLength(1);
  });
});

describe('buildReport qualification', () => {
  const now = R[4] + DAY;
  const enabledFrom = R[1] + DAY;
  /** Two baseline weeks (40% and 20% unused), then a week that began after the switch went on. */
  const base = [...week(R[0], 40), ...week(R[1], 20)];
  const qualifying = (unusedLast: number, before = '£10.00/£58.00', after = '£10.00/£58.00') => [
    ...base,
    ...week(R[2], 50),
    ...week(R[3], unusedLast),
    ...creditsAround(R[3], before, after),
  ];
  const ofOriginal = { account: ORIGINAL_SIGN_IN, enabledFrom };
  const statusOf = (text: string, reset: number, options: { account?: string; enabledFrom?: number | null } = ofOriginal) =>
    buildReport(text, { now, ...options }).accounts[0].weeks.find((candidate) => Math.abs(candidate.resetAt - reset) < 5)?.status;

  it('qualifies a week with both credit readings and enough baseline weeks, lower than baseline and credits unchanged', () => {
    const report = buildReport(log(...qualifying(10)), { now, ...ofOriginal });
    expect(qualifyingWeeks(report)).toEqual([
      { account: ORIGINAL_SIGN_IN, resetAt: R[3], unusedPercent: 10, baselinePercent: 30, lowerThanBaseline: true, creditsMoved: false },
    ]);
  });

  it('never takes a credits reading from after the report ran', () => {
    // The week reset a minute before the report; the only credits reading after it is stamped an hour after the report.
    const text = log(...base, ...week(R[2], 50), ...week(R[3], 10), ...creditsAround(R[3], '£10.00/£58.00', '£10.00/£58.00'));
    const report = buildReport(text, { now: R[3] + 60, ...ofOriginal });
    expect(report.accounts[0].weeks.find((candidate) => candidate.resetAt === R[3])).toMatchObject({ status: 'no-credit-readings', credits: null });
    expect(qualifyingWeeks(report)).toEqual([]);
    // Once the report runs after that reading, it counts.
    expect(qualifyingWeeks(buildReport(text, { now: R[3] + HOUR, ...ofOriginal }))).toHaveLength(1);
  });

  it('says a week is not lower than baseline and that paid credits moved when they did', () => {
    const [week3] = qualifyingWeeks(buildReport(log(...qualifying(55, '£10.00/£58.00', '£12.50/£58.00')), { now, ...ofOriginal }));
    expect(week3).toMatchObject({ unusedPercent: 55, lowerThanBaseline: false, creditsMoved: true });
  });

  it('never takes a model window whose own reset has passed, or is not given, as the fullest weekly window', () => {
    // Baseline 30% unused. The last reading has 40% used overall and a Fable window at 95% that may already have reset.
    const ending = (modelReset: number | null) =>
      log(
        ...base,
        ...week(R[2], 50),
        { at: R[3] - 5 * DAY, reset: R[3], used: 10 },
        { at: R[3] - HOUR, reset: R[3], used: 40, model: 95, modelReset },
        ...creditsAround(R[3], '£10.00/£58.00', '£10.00/£58.00'),
      );
    const report = (modelReset: number | null) => buildReport(ending(modelReset), { now, ...ofOriginal });
    // A current Fable window counts: it is the fullest.
    expect(qualifyingWeeks(report(R[3]))).toEqual([expect.objectContaining({ unusedPercent: 5, lowerThanBaseline: true })]);
    // One that reset an hour before the reading, or names no reset, is not known to be current, so the fullest weekly
    // window at the last reading is not known; the reading before it (50% used) may show the week emptier than it was.
    for (const modelReset of [R[3] - 2 * HOUR, null]) {
      expect(report(modelReset).accounts[0].weeks.find((candidate) => candidate.resetAt === R[3])).toMatchObject({ status: 'end-unknown', unusedPercent: null });
      expect(qualifyingWeeks(report(modelReset))).toEqual([]);
    }
  });

  it('never takes a model window that starts again before the week ends as the fullest at the end of the week', () => {
    // Baseline 30% unused. 90 minutes before the reset: 20% used overall, and a Fable window at 90% that resets an hour
    // before the account does. By the end of the week that Fable window has started again, so 90% is not the week's end.
    const ending = (modelReset: number, ...later: Reading[]) =>
      log(
        ...base,
        ...week(R[2], 50),
        { at: R[3] - 5 * DAY, reset: R[3], used: 10 },
        { at: R[3] - 1.5 * HOUR, reset: R[3], used: 20, model: 90, modelReset },
        ...later,
        ...creditsAround(R[3], '£10.00/£58.00', '£10.00/£58.00'),
      );
    const week3 = (text: string) => buildReport(text, { now, ...ofOriginal }).accounts[0].weeks.find((candidate) => candidate.resetAt === R[3]);
    expect(week3(ending(R[3] - HOUR))).toMatchObject({ status: 'end-unknown', unusedPercent: null, lowerThanBaseline: null });
    expect(qualifyingWeeks(buildReport(ending(R[3] - HOUR), { now, ...ofOriginal }))).toEqual([]);
    // A reading after the Fable reset shows the window it started (5% used), so the end of the week is known again.
    const after = { at: R[3] - HOUR / 2, reset: R[3], used: 20, model: 5, modelReset: R[3] - HOUR + 7 * DAY };
    expect(week3(ending(R[3] - HOUR, after))).toMatchObject({ status: 'qualifies', unusedPercent: 80, lowerThanBaseline: false });
    // A Fable reset within the log's 15 minutes of jitter is the same reset as the account's, so its figure counts.
    expect(week3(ending(R[3] - 10 * 60))).toMatchObject({ status: 'qualifies', unusedPercent: 10, lowerThanBaseline: true });
    expect(week3(ending(R[3] - 15 * 60))).toMatchObject({ status: 'qualifies', unusedPercent: 10 });
    expect(week3(ending(R[3] - 15 * 60 - 1))).toMatchObject({ status: 'end-unknown', unusedPercent: null });
  });

  it('never ends a baseline week at a reading earlier than one whose fullest weekly window is not known', () => {
    // The last reading has 90% used overall, still before its reset, and a Fable window that reset 2 hours before it. The
    // reading 5 hours before the reset (40% used) would make the week look 60% unused and the baseline emptier than it was.
    const ending = [
      { at: R[1] - 5 * DAY, reset: R[1], used: 10 },
      { at: R[1] - 5 * HOUR, reset: R[1], used: 40 },
      { at: R[1] - HOUR, reset: R[1], used: 90, model: 95, modelReset: R[1] - 3 * HOUR },
    ];
    const text = log(...week(R[0], 70), ...ending, ...week(R[2], 50), ...week(R[3], 40), ...creditsAround(R[3], '£1.00/£58.00', '£1.00/£58.00'));
    const report = buildReport(text, { now, ...ofOriginal });
    expect(report.accounts[0].weeks.find((candidate) => candidate.resetAt === R[1])).toMatchObject({ status: 'baseline-week', unusedPercent: null });
    expect(statusOf(text, R[3])).toBe('too-few-baseline-weeks');
    // That line's credits are current: its all-models reset is still ahead.
    expect(report.accounts[0].weeks.find((candidate) => candidate.resetAt === R[3])?.credits).not.toBeNull();
  });

  it.each([
    ['has only a model\'s weekly window', [{ label: 'weekly Fable', used_percent: 95, reset_at: R[1] }]],
    ['has one all-models window still ahead and one already passed', [
      { label: 'weekly', used_percent: 90, reset_at: R[1] },
      { label: 'weekly', used_percent: 90, reset_at: R[1] - 2 * HOUR },
    ]],
    ['names a reset 10 minutes after the week\'s, stamped between the two', [{ label: 'weekly', used_percent: 90, reset_at: R[1] + 600 }], R[1] + 300],
    ['has an all-models window already passed and a model\'s window still ahead', [
      { label: 'weekly', used_percent: 90, reset_at: R[0] },
      { label: 'weekly Fable', used_percent: 95, reset_at: R[1] },
    ]],
  ])('never ends a baseline week at a reading earlier than a line that %s', (_case, windows, at = R[1] - HOUR) => {
    // Without that line the week ends 5 hours before its reset at 60% unused, which makes the baseline emptier than it was
    // and the target week (40% unused) look lower than it.
    const text = (extra: string) =>
      log(...week(R[0], 30), { at: R[1] - 5 * DAY, reset: R[1], used: 10 }, { at: R[1] - 5 * HOUR, reset: R[1], used: 40 }, ...week(R[2], 50), ...week(R[3], 40), ...creditsAround(R[3], '£1.00/£58.00', '£1.00/£58.00')) + extra;
    const options = { now, ...ofOriginal, enabledFrom: R[2] };
    expect(qualifyingWeeks(buildReport(text(''), options))).toEqual([expect.objectContaining({ resetAt: R[3], lowerThanBaseline: true })]);
    const report = buildReport(text(JSON.stringify({ tool: 'claude', updated_at: at, windows }) + '\n'), options);
    expect(report.accounts[0].weeks.find((candidate) => candidate.resetAt === R[1])).toMatchObject({ unusedPercent: null });
    // The baseline is the other two weeks (30% and 50% unused), so the target week leaves exactly the baseline's share.
    expect(qualifyingWeeks(report)).toEqual([expect.objectContaining({ resetAt: R[3], baselinePercent: 40, lowerThanBaseline: false })]);
  });

  it('compares the unused share with the baseline exactly, so an equal share is never lower', () => {
    // 30.1 + 30.3 added as floating-point numbers leaves a stray last digit (a mean unused share of 69.80000000000001).
    const ending = (reset: number, used: number): Reading[] => [{ at: reset - 5 * DAY, reset, used: 10 }, { at: reset - HOUR, reset, used }];
    const shares = (lastUsed: number) =>
      log(...ending(R[0], 30.1), ...ending(R[1], 30.3), ...week(R[2], 50), ...ending(R[3], lastUsed), ...creditsAround(R[3], '£1.00/£58.00', '£1.00/£58.00'));
    const [equal] = qualifyingWeeks(buildReport(shares(30.2), { now, ...ofOriginal }));
    expect(equal).toMatchObject({ unusedPercent: 69.8, baselinePercent: 69.8, lowerThanBaseline: false });
    const [fuller] = qualifyingWeeks(buildReport(shares(30.200000000001), { now, ...ofOriginal }));
    expect(fuller).toMatchObject({ lowerThanBaseline: true });
  });

  it.each([
    ['before', undefined, '£10.00/£58.00', 90],
    ['after', '£10.00/£58.00', undefined, 90],
    ['either', undefined, undefined, 91],
  ])('does not call credits moved or unchanged without an amount on %s side', (_side, before, after, percentAfter) => {
    const text = log(
      ...base,
      ...week(R[3], 10),
      { at: R[3] - 2 * HOUR, reset: R[3], used: 50, credits: { percent: 90, detail: before } },
      { at: R[3] + HOUR, reset: R[4], used: 0, credits: { percent: percentAfter, detail: after } },
    );
    const report = buildReport(text, { now, ...ofOriginal });
    expect(report.accounts[0].weeks.find((candidate) => candidate.resetAt === R[3])).toMatchObject({ status: 'no-credit-amounts', credits: { moved: null } });
    expect(qualifyingWeeks(report)).toEqual([]);
  });

  it.each([
    ['two currencies', '£10.00/£50.00', '$10.00/$50.00', 'credit-currency-changed'],
    ['mixed marks on one side', '£10.00/$50.00', '£10.00/£50.00', 'no-credit-amounts'],
    ['bare numbers', '10.00/50.00', '10.00/50.00', 'no-credit-amounts'],
    ['a pair inside other text', 'used 10.00/£50.00 today', 'used 10.00/£50.00 today', 'no-credit-amounts'],
    ['percent signs', '%10/%58', '%10/%58', 'no-credit-amounts'],
    ['a word that is not a currency code', 'used 10.00/used 50.00', 'used 10.00/used 50.00', 'no-credit-amounts'],
    ['three capitals that are not a currency', 'MAX 10.00/MAX 58.00', 'MAX 10.00/MAX 58.00', 'no-credit-amounts'],
    ['the generic currency sign, which names no currency', '¤1.00/¤58.00', '¤1.00/¤58.00', 'no-credit-amounts'],
    ['commas that do not separate thousands', '£1,,0/£58.00', '£10.00/£58.00', 'no-credit-amounts'],
    ['a comma inside a small amount', '£1,0.00/£58.00', '£10.00/£58.00', 'no-credit-amounts'],
    ['a comma after the decimal point', '£10.0,0/£58.00', '£10.00/£58.00', 'no-credit-amounts'],
  ])('does not call paid credits unchanged from %s', (_case, before, after, status) => {
    const report = buildReport(log(...qualifying(10, before, after)), { now, ...ofOriginal });
    expect(report.accounts[0].weeks.find((candidate) => candidate.resetAt === R[3])).toMatchObject({ status, credits: { moved: null } });
    expect(qualifyingWeeks(report)).toEqual([]);
  });

  it.each([
    ['a weekly share below 0%', { used: -20 }],
    ['a weekly share above 100%', { used: 120 }],
    ['a per-model weekly share above 100%', { used: 60, model: 130 }],
  ])('never takes the end of a baseline week from %s', (_case, end) => {
    const impossible = [...week(R[0], 40), { at: R[1] - 5 * DAY, reset: R[1], used: 10 }, { at: R[1] - HOUR, reset: R[1], ...end }];
    const text = log(...impossible, ...week(R[2], 50), ...week(R[3], 40), ...creditsAround(R[3], '£1.00/£58.00', '£1.00/£58.00'));
    const report = buildReport(text, { now, ...ofOriginal });
    expect(report.accounts[0].weeks.find((candidate) => candidate.resetAt === R[1])).toMatchObject({ status: 'baseline-week', unusedPercent: null });
    expect(statusOf(text, R[3])).toBe('too-few-baseline-weeks');
    // A valid reading after it, nearer the reset than six hours, still ends the week; one before it does not, since the
    // week may have been fuller by the later reading.
    const withValid = (at: number) =>
      log(...impossible, { at, reset: R[1], used: 80 }, ...week(R[2], 50), ...week(R[3], 40), ...creditsAround(R[3], '£1.00/£58.00', '£1.00/£58.00'));
    expect(qualifyingWeeks(buildReport(withValid(R[1] - HOUR / 2), { now, ...ofOriginal }))).toEqual([
      { account: ORIGINAL_SIGN_IN, resetAt: R[3], unusedPercent: 40, baselinePercent: 30, lowerThanBaseline: false, creditsMoved: false },
    ]);
    expect(statusOf(withValid(R[1] - 2 * HOUR), R[3])).toBe('too-few-baseline-weeks');
  });

  describe('a nearest credits reading with no usable amount', () => {
    const credit = (at: number, percent: number, detail: string): Reading => ({ at, reset: at < R[3] ? R[3] : R[4], used: at < R[3] ? 50 : 0, credits: { percent, detail } });
    const around = (...credits: Reading[]) => log(...base, ...week(R[2], 50), ...week(R[3], 10), ...credits);

    it('is never skipped for a later one, which could hide a paid amount that moved', () => {
      // £1 before; just after, £21 at 105% used (over its limit, so unreadable); then £1 again at 5%.
      const text = around(credit(R[3] - 2 * HOUR, 5, '£1.00/£20.00'), credit(R[3] + HOUR, 105, '£21.00/£20.00'), credit(R[3] + 2 * HOUR, 5, '£1.00/£20.00'));
      const report = buildReport(text, { now, ...ofOriginal });
      expect(report.accounts[0].weeks.find((candidate) => candidate.resetAt === R[3])).toMatchObject({
        status: 'no-credit-amounts',
        credits: { after: { at: R[3] + HOUR, usedPercent: null, amounts: null }, moved: null },
      });
      expect(qualifyingWeeks(report)).toEqual([]);
    });

    it('is never skipped for an earlier one before the reset either', () => {
      const text = around(credit(R[3] - 3 * HOUR, 5, '£1.00/£20.00'), credit(R[3] - 2 * HOUR, 140, '£28.00/£20.00'), credit(R[3] + HOUR, 5, '£1.00/£20.00'));
      expect(statusOf(text, R[3])).toBe('no-credit-amounts');
    });

    it('comes from a line whose all-models weekly reset is not a time, so its figures are not shown to be current', () => {
      const unproven = JSON.stringify({
        tool: 'claude',
        updated_at: R[3] + HOUR,
        windows: [
          { label: 'weekly', used_percent: 0, reset_at: null },
          { label: 'credits', used_percent: 90, reset_at: null, detail: '£21.00/£58.00' },
        ],
      });
      const text = [around(credit(R[3] - 2 * HOUR, 5, '£1.00/£58.00'), credit(R[3] + 2 * HOUR, 5, '£1.00/£58.00')).trimEnd(), unproven].join('\n');
      expect(statusOf(text, R[3])).toBe('no-credit-amounts');
      // A line with a credits window and no weekly window at all is no more current.
      const creditsOnly = JSON.stringify({ tool: 'claude', updated_at: R[3] + HOUR, windows: [{ label: 'credits', used_percent: 90, reset_at: null, detail: '£21.00/£58.00' }] });
      expect(statusOf([around(credit(R[3] - 2 * HOUR, 5, '£1.00/£58.00'), credit(R[3] + 2 * HOUR, 5, '£1.00/£58.00')).trimEnd(), creditsOnly].join('\n'), R[3])).toBe('no-credit-amounts');
      // Without that line the later reading is the nearest after the reset, and the week qualifies with credits unchanged.
      expect(statusOf(around(credit(R[3] - 2 * HOUR, 5, '£1.00/£58.00'), credit(R[3] + 2 * HOUR, 5, '£1.00/£58.00')), R[3])).toBe('qualifies');
    });
  });

  it('calls paid credits moved when they changed in the last digit an amount shows', () => {
    const [week3] = qualifyingWeeks(buildReport(log(...qualifying(10, 'KWD 10.000/KWD 58.000', 'KWD 10.004/KWD 58.000')), { now, ...ofOriginal }));
    expect(week3).toMatchObject({ creditsMoved: true });
    const [same] = qualifyingWeeks(buildReport(log(...qualifying(10, '£10.0/£58.00', '£10.00/£58.00')), { now, ...ofOriginal }));
    expect(same).toMatchObject({ creditsMoved: false });
  });

  it.each([
    ['digits beyond what a floating-point number keeps', 'USD 10.000000000000005/USD 58.00', 'USD 10.000000000000006/USD 58.00'],
    ['a penny on an amount in the thousands of trillions', 'USD 1,000,000,000,000,000.00/USD 2,000,000,000,000,000.00', 'USD 1,000,000,000,000,000.01/USD 2,000,000,000,000,000.00'],
  ])('calls paid credits moved for %s', (_case, before, after) => {
    const [week3] = qualifyingWeeks(buildReport(log(...qualifying(10, before, after)), { now, ...ofOriginal }));
    expect(week3).toMatchObject({ creditsMoved: true });
  });

  it('keeps paid amounts as exact decimal text, ignoring only commas and redundant zeros', () => {
    const report = buildReport(log(...qualifying(10, 'USD 0,010.50/USD 1,000,000,000,000,000.10', 'USD 10.5/USD 1000000000000000.1')), { now, ...ofOriginal });
    const week3 = report.accounts[0].weeks.find((candidate) => candidate.resetAt === R[3]);
    expect(week3?.credits?.before.amounts).toEqual({ currency: 'USD', used: '10.5', limit: '1000000000000000.1' });
    expect(week3?.credits?.moved).toBe(false);
  });

  it('reads amounts with long runs of zeros in time proportional to their length', () => {
    // Stripping trailing zeros with a search that restarts at every zero took over a second for an 8,000-digit fraction.
    const zeros = '0'.repeat(100_000);
    const started = performance.now();
    const report = buildReport(log(...qualifying(10, `£${zeros}1.${zeros}1${zeros}/£58`, `£1.${zeros}1/£58`)), { now, ...ofOriginal });
    expect(performance.now() - started).toBeLessThan(5_000);
    const week3 = report.accounts[0].weeks.find((candidate) => candidate.resetAt === R[3]);
    expect(week3?.credits?.before.amounts?.used).toBe(`1.${zeros}1`);
    expect(week3?.credits?.moved).toBe(false);
  });

  it('reads a currency code or a thousands separator as a paid amount', () => {
    const [week3] = qualifyingWeeks(buildReport(log(...qualifying(10, 'USD 1,010.00/USD 2,000.00', 'USD 1,010.00/USD 2,000.00')), { now, ...ofOriginal }));
    expect(week3).toMatchObject({ creditsMoved: false });
  });

  it('keeps a week whose reset times straddle the switch moment out of the baseline', () => {
    const switchedOn = R[1] + 300;
    const text = log(
      ...week(R[0], 40),
      ...week(R[1], 20),
      { at: R[1] - HOUR / 2, reset: R[1] + 600, used: 80 },
      ...week(R[2], 50),
      ...week(R[3], 10),
      ...creditsAround(R[3], '£1.00/£58.00', '£1.00/£58.00'),
    );
    const options = { account: ORIGINAL_SIGN_IN, enabledFrom: switchedOn };
    expect(statusOf(text, R[1], options)).toBe('partial-week');
    expect(statusOf(text, R[3], options)).toBe('too-few-baseline-weeks');
    expect(statusOf(text, R[3], { ...options, enabledFrom: R[1] + 600 })).toBe('qualifies');
  });

  it.each([
    ['before', HOUR],
    ['after', -1.5 * HOUR],
  ])('does not count a credits reading taken between the reset times one week names as the one %s', (_side, otherAt) => {
    // The week names reset times R3+0.1 and R3+0.6; the middle credits reading is current (it names the next reset). That
    // reading names another week before the week may have reset, so the week's end is unknown as well.
    const credits = { percent: 90, detail: '£1.00/£58.00' };
    const text = log(
      ...base,
      { at: R[3] - 2 * HOUR, reset: R[3] + 0.1, used: 90 },
      { at: R[3] - HOUR, reset: R[3] + 0.6, used: 90 },
      { at: R[3] + 0.3, reset: R[4], used: 0, credits },
      { at: R[3] + otherAt, reset: otherAt < 0 ? R[3] + 0.6 : R[4], used: otherAt < 0 ? 90 : 0, credits },
    );
    const target = buildReport(text, { now, ...ofOriginal }).accounts[0].weeks.find((candidate) => candidate.resetAt === R[3] + 0.6);
    expect(target).toMatchObject({ status: 'end-unknown', credits: null });
  });

  describe('a line stamped after the reset it still names', () => {
    const credits = (detail: string) => ({ percent: 90, detail });
    /** A week ending a minute before its reset, £1 paid before it and `after` paid 30 s after it. */
    const tightWeek = (after: string, ...extra: Reading[]) =>
      log(
        ...base,
        ...week(R[2], 50),
        { at: R[3] - 5 * DAY, reset: R[3], used: 10 },
        { at: R[3] - 60, reset: R[3], used: 90 },
        { at: R[3] - 2 * HOUR, reset: R[3], used: 50, credits: credits('£1.00/£58.00') },
        { at: R[3] + 30, reset: R[4], used: 0, credits: credits(after) },
        ...extra,
      );

    it('never widens the week\'s reset times, so the end of the week stays known', () => {
      const stale = { at: R[3] + 5, reset: R[3] - 120, used: 0 };
      const week3 = buildReport(tightWeek('£1.00/£58.00', stale), { now, ...ofOriginal }).accounts[0].weeks.find((candidate) => candidate.resetAt === R[3]);
      expect(week3).toMatchObject({ status: 'qualifies', unusedPercent: 10, latestReset: R[3] });
    });

    it('never takes its credits as the reading after the reset, which could hide a paid amount that moved', () => {
      const stale = { at: R[3] + 5, reset: R[3], used: 90, credits: credits('£1.00/£58.00') };
      expect(qualifyingWeeks(buildReport(tightWeek('£2.00/£58.00', stale), { now, ...ofOriginal }))).toEqual([
        expect.objectContaining({ resetAt: R[3], creditsMoved: true }),
      ]);
      // Alone, its credits are no reading after the reset at all.
      const onlyStale = log(...base, ...week(R[3], 10), { at: R[3] - 2 * HOUR, reset: R[3], used: 50, credits: credits('£1.00/£58.00') }, stale);
      expect(statusOf(onlyStale, R[3])).toBe('no-credit-readings');
    });

    it('skips its credits even when a weekly window on it names a reset still ahead, or is unreadable', () => {
      for (const windows of [{ model: 20, modelReset: R[3] + 2 * DAY }, { model: 105 }, { used: 105 }]) {
        const repeat = { at: R[3] + 5, reset: R[3], used: 90, ...windows, credits: credits('£21.00/£58.00') };
        expect(qualifyingWeeks(buildReport(tightWeek('£1.00/£58.00', repeat), { now, ...ofOriginal }))).toEqual([
          expect.objectContaining({ resetAt: R[3], creditsMoved: false }),
        ]);
      }
    });

    it('ignores it as weekly evidence even when its percentages are unreadable', () => {
      // The week names reset times R3 and R3+600; the repeat is stamped between them, naming the passed reset R3. Read, it
      // would contradict the end of the week; as a repeat it is a reading of no week, readable or not.
      const spread = (...extra: Reading[]) =>
        log(
          ...base,
          ...week(R[2], 50),
          { at: R[3] - 5 * DAY, reset: R[3], used: 10 },
          { at: R[3] - 60, reset: R[3] + 600, used: 90 },
          { at: R[3] - 2 * HOUR, reset: R[3], used: 50, credits: credits('£1.00/£58.00') },
          { at: R[3] + 700, reset: R[4], used: 0, credits: credits('£1.00/£58.00') },
          ...extra,
        );
      for (const windows of [{ used: 90 }, { used: 105 }, { used: 90, model: 105 }, { used: 105, model: 120 }]) {
        const repeat = { at: R[3] + 60, reset: R[3], ...windows };
        const week3 = buildReport(spread(repeat), { now, ...ofOriginal }).accounts[0].weeks.find((candidate) => candidate.latestReset === R[3] + 600);
        expect(week3).toMatchObject({ status: 'qualifies', unusedPercent: 10 });
      }
      // An unreadable model window whose own reset is still ahead is a current reading, so it still leaves the end unknown.
      const current = { at: R[3] + 60, reset: R[3], used: 90, model: 105, modelReset: R[3] + 2 * DAY };
      const week3 = buildReport(spread(current), { now, ...ofOriginal }).accounts[0].weeks.find((candidate) => candidate.latestReset === R[3] + 600);
      expect(week3).toMatchObject({ status: 'end-unknown' });
    });

    it('also skips a line stamped exactly at the reset it names', () => {
      const atReset = { at: R[3], reset: R[3], used: 0, credits: credits('£1.00/£58.00') };
      const text = log(...base, ...week(R[3], 10), { at: R[3] - 2 * HOUR, reset: R[3], used: 50, credits: credits('£1.00/£58.00') }, atReset);
      expect(statusOf(text, R[3])).toBe('no-credit-readings');
    });
  });

  describe('readings stamped at the same moment', () => {
    const credits = (detail: string) => ({ percent: 90, detail });
    const after = (detail: string): Reading => ({ at: R[3] + 30, reset: R[4], used: 0, credits: credits(detail) });
    const withAfter = (...afters: Reading[]) =>
      log(...base, ...week(R[2], 50), ...week(R[3], 10), { at: R[3] - 2 * HOUR, reset: R[3], used: 50, credits: credits('£1.00/£58.00') }, ...afters);

    it('leaves the credits on that side unknown when they disagree, whichever the log lists first', () => {
      for (const text of [withAfter(after('£1.00/£58.00'), after('£2.00/£58.00')), withAfter(after('£2.00/£58.00'), after('£1.00/£58.00'))]) {
        const report = buildReport(text, { now, ...ofOriginal });
        expect(report.accounts[0].weeks.find((candidate) => candidate.resetAt === R[3])).toMatchObject({ status: 'credit-readings-conflict', credits: null });
        expect(qualifyingWeeks(report)).toEqual([]);
      }
      // An amount on one and none on the other disagree too.
      expect(statusOf(withAfter(after('£1.00/£58.00'), after('90%')), R[3])).toBe('credit-readings-conflict');
    });

    it('counts them when they agree', () => {
      expect(qualifyingWeeks(buildReport(withAfter(after('£1.00/£58.00'), after('£1.0/£58.00')), { now, ...ofOriginal }))).toEqual([
        expect.objectContaining({ resetAt: R[3], creditsMoved: false }),
      ]);
    });

    it('leaves the end of the week unknown when the last readings disagree, whichever the log lists first', () => {
      const ends = [
        { at: R[3] - HOUR, reset: R[3], used: 90 },
        { at: R[3] - HOUR, reset: R[3], used: 40 },
      ];
      const rest = [...base, ...week(R[2], 50), { at: R[3] - 5 * DAY, reset: R[3], used: 10 }, ...creditsAround(R[3], '£1.00/£58.00', '£1.00/£58.00')];
      expect(statusOf(log(...rest, ends[0], ends[1]), R[3])).toBe('end-unknown');
      expect(statusOf(log(...rest, ends[1], ends[0]), R[3])).toBe('end-unknown');
      expect(statusOf(log(...rest, ends[0], { ...ends[0] }), R[3])).toBe('qualifies');
    });

    /** `reading` as one line with a second window labelled `label` added after the first one. */
    const withSecondWindow = (reading: Reading, label: string, window: Record<string, unknown>) => {
      const row = JSON.parse(line(reading)) as { windows: Record<string, unknown>[] };
      row.windows.push({ label, ...window });
      return JSON.stringify(row);
    };

    it('leaves the credits on that side unknown when one line lists two amounts that disagree, whichever comes first', () => {
      const twoCredits = (first: string, second: string) =>
        withAfter() + withSecondWindow(after(first), 'credits', { used_percent: 90, reset_at: null, detail: second }) + '\n';
      for (const text of [twoCredits('USD1/USD58', 'USD2/USD58'), twoCredits('USD2/USD58', 'USD1/USD58')]) {
        const report = buildReport(text, { now, ...ofOriginal });
        expect(report.accounts[0].weeks.find((candidate) => candidate.resetAt === R[3])).toMatchObject({ status: 'credit-readings-conflict', credits: null });
        expect(qualifyingWeeks(report)).toEqual([]);
      }
      expect(statusOf(twoCredits('£1.00/£58.00', '£1.0/£58.00'), R[3])).toBe('qualifies');
    });

    describe('naming different weeks', () => {
      /** One week whose end is unknown, one known baseline week, then a target week that began after the switch went on. */
      const rest = [
        { at: R[0] - 8 * HOUR, reset: R[0], used: 50 },
        ...week(R[1], 20),
        ...week(R[2], 50),
        ...week(R[3], 10),
        ...creditsAround(R[3], '£1.00/£58.00', '£1.00/£58.00'),
      ];
      const weekAt = (text: string, reset: number) => buildReport(text, { now, ...ofOriginal }).accounts[0].weeks.find((candidate) => candidate.resetAt === reset);
      const MOVE = 20 * 60;
      const twentyMinutesLater = R[1] + MOVE;
      /** The weeks after R[1] once its reset has moved 20 minutes later: each resets a week after the one before. */
      const movedRest = [...week(R[2] + MOVE, 50), ...week(R[3] + MOVE, 10), ...creditsAround(R[3] + MOVE, '£1.00/£58.00', '£1.00/£58.00')];

      it('never counts one moment as the end of two weeks, whichever the log lists first', () => {
        expect(statusOf(log(...rest), R[3])).toBe('too-few-baseline-weeks');
        const other = { at: R[1] - HOUR, reset: twentyMinutesLater, used: 60 };
        const oneLine = withSecondWindow({ at: R[1] - HOUR, reset: R[1], used: 80 }, 'weekly', { used_percent: 80, reset_at: twentyMinutesLater });
        for (const text of [log(...rest, other), log(other, ...rest), log(...rest) + oneLine + '\n']) {
          expect(weekAt(text, R[1])?.unusedPercent).toBeNull();
          expect(weekAt(text, twentyMinutesLater)?.unusedPercent).toBeNull();
          expect(statusOf(text, R[3])).toBe('too-few-baseline-weeks');
        }
        // Reset times a fraction of a second apart name the same week, so the end stays known.
        expect(weekAt(log(...rest, { at: R[1] - HOUR, reset: R[1] + 0.3, used: 80 }), R[1])?.unusedPercent).toBe(20);
      });

      it('counts a week once when a later reading names a reset 20 minutes after it', () => {
        const moved = { at: R[1] - 30 * 60, reset: twentyMinutesLater, used: 85 };
        const text = log(...week(R[0], 40), ...week(R[1], 20), ...movedRest, moved);
        expect(weekAt(text, R[1])?.unusedPercent).toBeNull();
        expect(weekAt(text, twentyMinutesLater)?.unusedPercent).toBe(15);
        expect(qualifyingWeeks(buildReport(text, { now, ...ofOriginal }))).toEqual([
          expect.objectContaining({ resetAt: R[3] + MOVE, baselinePercent: 27.5 }),
        ]);
      });

      it('counts a week once when a reading between its earliest and latest reset times names another week', () => {
        // The week names R[1] and 10 minutes after it, so it may not have reset until then; a reading 5 minutes after R[1]
        // naming a reset 20 minutes after R[1] contradicts its end, whichever the log lists first.
        const jittered = { at: R[1] - 30 * 60, reset: R[1] + 600, used: 80 };
        const competing = { at: R[1] + 300, reset: twentyMinutesLater, used: 85 };
        const movedLog = [rest[0], ...week(R[1], 20), ...movedRest];
        for (const text of [log(...movedLog, jittered, competing), log(competing, jittered, ...movedLog)]) {
          expect(weekAt(text, R[1])?.unusedPercent).toBeNull();
          expect(weekAt(text, twentyMinutesLater)?.unusedPercent).toBe(15);
          expect(statusOf(text, R[3] + MOVE)).toBe('too-few-baseline-weeks');
          expect(qualifyingWeeks(buildReport(text, { now, ...ofOriginal }))).toEqual([]);
        }
        // Without the competing reading, the jittered week's end is known.
        expect(weekAt(log(...rest, jittered), R[1])?.unusedPercent).toBe(20);
      });

      it('counts a week once when a reading after its reset still names a reset less than a week later', () => {
        // The week's only end reading names R[1]; 5 minutes after R[1] a reading names a reset 20 minutes after R[1], so the
        // account had not reset at R[1]: that reset was moved, and the two are one week, whichever the log lists first.
        const first = { at: R[1] - HOUR, reset: R[1], used: 80 };
        const revised = { at: R[1] + 300, reset: twentyMinutesLater, used: 85 };
        for (const text of [log(rest[0], first, revised, ...movedRest), log(revised, ...movedRest, rest[0], first)]) {
          expect(weekAt(text, R[1])?.unusedPercent).toBeNull();
          expect(weekAt(text, twentyMinutesLater)?.unusedPercent).toBe(15);
          expect(statusOf(text, R[3] + MOVE)).toBe('too-few-baseline-weeks');
          expect(qualifyingWeeks(buildReport(text, { now, ...ofOriginal }))).toEqual([]);
        }
        // A reading after the reset that names the next week, a week later, leaves the end known.
        const next = { at: R[1] + 300, reset: R[2], used: 0 };
        expect(weekAt(log(rest[0], first, next, ...rest.slice(3)), R[1])?.unusedPercent).toBe(20);
      });
    });
  });

  it('never qualifies a week without the moment the switch went on', () => {
    expect(statusOf(log(...qualifying(10)), R[3], { enabledFrom: null })).toBe('enabled-from-not-given');
  });

  it('refuses one switch time for every sign-in, which could qualify a sign-in that was never switched on', () => {
    const text = log(...qualifying(10), ...qualifying(10).map((reading) => ({ ...reading, account: 'pool-a' })));
    expect(() => buildReport(text, { now, enabledFrom })).toThrow('--account');
    const report = buildReport(text, { now, account: 'pool-a', enabledFrom });
    expect(qualifyingWeeks(report).map(({ account }) => account)).toEqual(['pool-a']);
  });

  it('counts a week as begun at the previous recorded reset when that is earlier than 7 days before its own', () => {
    // Each earlier week resets a week after the one before; the last of them 7 days and 1 hour before R[3].
    const previous = R[2] - HOUR;
    const text = log(...week(R[0] - HOUR, 40), ...week(R[1] - HOUR, 20), ...week(previous, 50), ...week(R[3], 10), ...creditsAround(R[3], '£1.00/£58.00', '£1.00/£58.00'));
    expect(statusOf(text, R[3], { ...ofOriginal, enabledFrom: previous + HOUR / 2 })).toBe('partial-week');
    expect(statusOf(text, R[3], { ...ofOriginal, enabledFrom: previous - HOUR })).toBe('qualifies');
  });

  it('compares the exact start of a week with the switch moment, never a rounded one', () => {
    const reset = R[3] + 0.6;
    const credits = { percent: 90, detail: '£1.00/£58.00' };
    const text = log(
      ...base,
      ...week(reset, 10),
      { at: R[3] - 2 * HOUR, reset, used: 50, credits },
      { at: R[3] + HOUR, reset: R[4], used: 0, credits },
    );
    expect(statusOf(text, reset, { ...ofOriginal, enabledFrom: R[2] + 0.9 })).toBe('partial-week');
    expect(statusOf(text, reset, { ...ofOriginal, enabledFrom: R[2] + 0.6 })).toBe('qualifies');
  });

  describe('measures the six hours from the exact reset, never a rounded one', () => {
    const EDGE = 6 * HOUR;
    const credits = { percent: 90, detail: '£1.00/£58.00' };
    /** One week with a single reset time a fraction of a second off the whole second; the before-credits row can be the final one. */
    const exactWeek = (reset: number, finalAt: number, beforeAt: number, afterAt: number) =>
      log(
        ...base,
        { at: reset - 5 * DAY, reset, used: 10 },
        { at: finalAt, reset, used: 90 },
        { at: beforeAt, reset, used: 90, credits },
        { at: afterAt, reset: R[4], used: 0, credits },
      );

    it.each([
      ['the final reading', R[3] + 0.4, (reset: number) => [reset - EDGE - 0.2, reset - EDGE - 0.2, reset + HOUR], 'end-unknown'],
      ['the reading before', R[3] + 0.4, (reset: number) => [reset - HOUR, reset - EDGE - 0.2, reset + HOUR], 'no-credit-readings'],
      ['the reading after', R[3] + 0.6, (reset: number) => [reset - HOUR, reset - HOUR, reset + EDGE + 0.2], 'no-credit-readings'],
    ])('does not count %s taken 200 ms outside the six hours', (_case, reset, times, status) => {
      const [finalAt, beforeAt, afterAt] = times(reset);
      expect(statusOf(exactWeek(reset, finalAt, beforeAt, afterAt), reset)).toBe(status);
    });

    it('counts readings 200 ms inside the six hours', () => {
      const reset = R[3] + 0.4;
      expect(statusOf(exactWeek(reset, reset - EDGE + 0.2, reset - EDGE + 0.2, reset + EDGE - 0.2), reset)).toBe('qualifies');
    });

    it('measures the end of a week to the latest reset time it names', () => {
      // Reset times R3, R3+300 and R3+600: the final reading is under 6 hours before the middle one but over 6 before the latest.
      const text = log(
        ...base,
        { at: R[3] - EDGE + 100, reset: R[3], used: 90 },
        { at: R[3] - EDGE + 200, reset: R[3] + 600, used: 90 },
        { at: R[3] - EDGE + 400, reset: R[3] + 300, used: 90 },
      );
      expect(statusOf(text, R[3] + 300)).toBe('end-unknown');
    });
  });

  it('counts a week as begun at a recorded reset just short of two weeks before its own', () => {
    const previous = R[3] - 14 * DAY + 10 * 60;
    const text = log(...week(R[0] - 7 * DAY, 40), ...week(R[0] - 14 * DAY, 20), ...week(previous, 50), ...week(R[3], 10), ...creditsAround(R[3], '£1.00/£58.00', '£1.00/£58.00'));
    expect(statusOf(text, R[3], { ...ofOriginal, enabledFrom: previous + 10 * 60 })).toBe('partial-week');
  });

  it('does not take a reset from before an unlogged week as the start of a week', () => {
    const text = log(...base, ...week(R[3], 10), ...creditsAround(R[3], '£1.00/£58.00', '£1.00/£58.00'));
    expect(statusOf(text, R[3])).toBe('qualifies');
  });

  it('keeps weeks that ended before the switch out of the target and a week it began inside out of both', () => {
    const text = log(...qualifying(10));
    expect(statusOf(text, R[0])).toBe('baseline-week');
    expect(statusOf(text, R[1])).toBe('baseline-week');
    expect(statusOf(text, R[2])).toBe('partial-week');
  });

  it('needs credits readings on both sides of the reset', () => {
    const noAfter = log(...base, ...week(R[3], 10), { at: R[3] - 2 * HOUR, reset: R[3], used: 50, credits: { percent: 90, detail: '£1.00/£58.00' } });
    const lateAfter = log(...base, ...week(R[3], 10), ...creditsAround(R[3], '£1.00/£58.00', '£1.00/£58.00').map((reading, index) => (index ? { ...reading, at: R[3] + 7 * HOUR } : reading)));
    expect(statusOf(noAfter, R[3])).toBe('no-credit-readings');
    expect(statusOf(lateAfter, R[3])).toBe('no-credit-readings');
    expect(statusOf(log(...base, ...week(R[3], 10)), R[3])).toBe('no-credit-readings');
  });

  it('never takes a credits reading stamped at the reset as the one before it', () => {
    const credit = (at: number, reset = R[3] + 7 * DAY) => ({ at, reset, used: 0, credits: { percent: 90, detail: '£1.00/£58.00' } });
    const atReset = log(...base, ...week(R[3], 10), credit(R[3]), credit(R[3] + HOUR));
    expect(statusOf(atReset, R[3])).toBe('no-credit-readings');
    // A second before the reset the line still names this week's reset (one naming the next week's would contradict the end).
    const secondBefore = { ...credit(R[3] - 1, R[3]), used: 90 };
    expect(statusOf(log(...base, ...week(R[3], 10), secondBefore, credit(R[3] + HOUR)), R[3])).toBe('qualifies');
    // Between readings either side that agree, one at the reset that agrees changes nothing; one that differs means the
    // amount changed on one side of the reset or the other, whichever side it is from.
    const between = (detail: string) => log(...base, ...week(R[3], 10), secondBefore, { ...credit(R[3]), credits: { percent: 90, detail } }, credit(R[3] + HOUR));
    expect(statusOf(between('£1.00/£58.00'), R[3])).toBe('qualifies');
    expect(statusOf(between('£21.00/£58.00'), R[3])).toBe('credit-readings-conflict');
    expect(statusOf(between('90%'), R[3])).toBe('credit-readings-conflict');
    // When the two sides already differ, the amount moved whichever side the reading at the reset is from.
    const movedAround = (detail: string) =>
      log(...base, ...week(R[3], 10), secondBefore, { ...credit(R[3]), credits: { percent: 90, detail } }, { ...credit(R[3] + HOUR), credits: { percent: 90, detail: '£2.00/£58.00' } });
    for (const detail of ['£1.00/£58.00', '£2.00/£58.00', '£9.00/£58.00', '90%']) {
      expect(qualifyingWeeks(buildReport(movedAround(detail), { now, ...ofOriginal }))).toEqual([expect.objectContaining({ resetAt: R[3], creditsMoved: true })]);
    }
  });

  it('needs credits of the same account, not another sign-in', () => {
    const text = log(...base, ...week(R[3], 10), ...creditsAround(R[3], '£1.00/£58.00', '£1.00/£58.00', { account: 'pool-a' }));
    expect(statusOf(text, R[3], {})).toBe('no-credit-readings');
  });

  it('never counts a reading labelled with the original sign-in\'s name, or a malformed account, as the original sign-in', () => {
    const credits = creditsAround(R[3], '£1.00/£58.00', '£1.00/£58.00');
    const labelled = log(...base, ...week(R[3], 10), ...credits.map((reading) => ({ ...reading, account: ORIGINAL_SIGN_IN })));
    expect(statusOf(labelled, R[3])).toBe('no-credit-readings');
    for (const account of [123, null, '', ['x']]) {
      const malformed = [log(...base, ...week(R[3], 10)), ...credits.map((reading) => line(reading).replace('"tool":', `"account":${JSON.stringify(account)},"tool":`))].join('\n');
      expect(statusOf(malformed, R[3])).toBe('no-credit-readings');
    }
    expect(buildReport(labelled, { now }).accounts.map((entry) => entry.account)).toEqual([ORIGINAL_SIGN_IN]);
  });

  it(`needs ${MIN_BASELINE_WEEKS} baseline weeks with a known end`, () => {
    const oneKnown = log({ at: R[0] - 8 * HOUR, reset: R[0], used: 50 }, ...week(R[1], 20), ...week(R[3], 10), ...creditsAround(R[3], '£1.00/£58.00', '£1.00/£58.00'));
    expect(statusOf(oneKnown, R[3])).toBe('too-few-baseline-weeks');
  });
});

describe('readHistoryFile and the command', () => {
  let root: string;
  beforeEach(() => { root = mkdtempSync(path.join(tmpdir(), 'spare-week-report-')); });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('refuses a missing path and a folder instead of reporting an empty log', () => {
    expect(() => readHistoryFile(path.join(root, 'nope.jsonl'))).toThrow('does not exist');
    mkdirSync(path.join(root, 'folder'));
    expect(() => readHistoryFile(path.join(root, 'folder'))).toThrow('not a file');
  });

  it('prints a qualifying week as JSON, never says the check passed, and writes nothing', () => {
    const file = path.join(root, 'history.jsonl');
    const text = log(...week(R[0], 40), ...week(R[1], 20), ...week(R[3], 10), ...creditsAround(R[3], '£1.00/£58.00', '£1.00/£58.00'));
    writeFileSync(file, text);
    const enabled = new Date((R[1] + DAY) * 1000).toISOString();
    const run = (...args: string[]) => spawnSync(process.execPath, [SCRIPT, ...(args.includes('--history') ? [] : ['--history', file]), ...args], { encoding: 'utf8' });
    const json = run('--account', ORIGINAL_SIGN_IN, '--enabled-from', enabled, '--json');
    expect(json.status).toBe(0);
    expect(JSON.parse(json.stdout).qualifying).toHaveLength(1);
    const plain = run('--account', ORIGINAL_SIGN_IN, '--enabled-from', enabled);
    expect(plain.stdout).toContain('Weeks with every measurement: 1');
    expect(plain.stdout).toContain('never marks the check passed');
    const unnamed = run('--enabled-from', enabled);
    expect(unnamed).toMatchObject({ status: 1, stdout: '' });
    expect(unnamed.stderr).toContain('--account');
    expect(run('--enabled-from', 'not a date').status).toBe(1);
    const impossibleDay = run('--account', ORIGINAL_SIGN_IN, '--enabled-from', '2026-02-30T09:00:00Z', '--json');
    expect(impossibleDay).toMatchObject({ status: 1, stdout: '' });
    expect(impossibleDay.stderr).toContain('real date and time');
    expect(run('--history', root).status).toBe(1);
  });

  it.each([
    ['--history with no value', ['--json', '--history']],
    ['--history followed by another option', ['--history', '--json']],
    ['an empty --history', ['--history=', '--json']],
    ['--history given twice', ['--history', 'a.jsonl', '--history', 'b.jsonl']],
    ['--json given twice', ['--json', '--json']],
    ['an unknown option', ['--histroy', 'a.jsonl']],
    ['a stray word', ['a.jsonl']],
  ])('refuses %s instead of reading the default log', (_case, argv) => {
    expect(() => parseOptions(argv)).toThrow();
    // A HOME whose default log exists, so a fallback to it would succeed and print its sign-ins.
    const usage = path.join(root, '.usage');
    mkdirSync(usage);
    writeFileSync(path.join(usage, 'history.jsonl'), log(...week(R[0], 40)));
    const run = spawnSync(process.execPath, [SCRIPT, ...argv], { encoding: 'utf8', env: { ...process.env, HOME: root, USERPROFILE: root } });
    expect(run).toMatchObject({ status: 1, stdout: '' });
    expect(run.stderr).not.toBe('');
  });

  it('reads the options it was given', () => {
    expect(parseOptions(['--history', 'a.jsonl', '--account', 'pool-a', '--enabled-from', '2026-12-20T09:00:00Z', '--json'])).toEqual({
      json: true,
      history: 'a.jsonl',
      provider: null,
      account: 'pool-a',
      'enabled-from': '2026-12-20T09:00:00Z',
    });
    expect(parseOptions([])).toEqual({ json: false, history: null, provider: null, account: null, 'enabled-from': null });
  });

  it.each([
    ['2026-12-20T09:00:00Z', Date.UTC(2026, 11, 20, 9) / 1000],
    ['2026-12-20T09:00:00.250Z', Date.UTC(2026, 11, 20, 9) / 1000 + 0.25],
    ['2026-12-20T09:00Z', Date.UTC(2026, 11, 20, 9) / 1000],
    ['2026-12-20T10:30:00+01:30', Date.UTC(2026, 11, 20, 9) / 1000],
    ['2026-12-20T04:00:00-05:00', Date.UTC(2026, 11, 20, 9) / 1000],
    ['2024-02-29T09:00:00Z', Date.UTC(2024, 1, 29, 9) / 1000],
  ])('reads the switch moment %s', (text, seconds) => {
    expect(parseSwitchMoment(text)).toBe(seconds);
  });

  it.each([
    ['a day that does not exist', '2026-02-30T09:00:00Z'],
    ['29 February in a year without it', '2026-02-29T09:00:00Z'],
    ['an hour past 23', '2026-12-20T24:00:00Z'],
    ['a minute past 59', '2026-12-20T09:60:00Z'],
    ['a second past 59', '2026-12-20T09:00:60Z'],
    ['a zone past 23 hours', '2026-12-20T09:00:00+24:00'],
    ['no time zone', '2026-12-20T09:00:00'],
    ['a date without a time', '2026-12-20'],
    ['words', 'next Tuesday'],
  ])('refuses a switch moment with %s', (_case, text) => {
    expect(() => parseSwitchMoment(text)).toThrow('real date and time');
  });

  it('refuses a fraction of a second finer than the time can hold, and keeps microseconds', () => {
    const midnight = Date.UTC(2026, 11, 13) / 1000;
    expect(() => parseSwitchMoment('2026-12-13T00:00:00.000000001Z')).toThrow('more precise');
    expect(() => parseSwitchMoment('2026-12-13T00:00:00.123456789Z')).toThrow('more precise');
    expect(parseSwitchMoment('2026-12-13T00:00:00.000001Z')).toBe(Number(`${midnight}.000001`));
    expect(parseSwitchMoment('2026-12-13T00:00:00.000001Z')).toBeGreaterThan(midnight);
    expect(parseSwitchMoment('1969-12-31T23:59:59.250Z')).toBe(-0.75);
    // A week that began at midnight is partial when the switch went on a microsecond later.
    const reset = midnight + 7 * DAY;
    const previous = reset - 14 * DAY;
    const credits = { percent: 90, detail: '£1.00/£58.00' };
    const text = log(
      ...week(previous - 7 * DAY, 40),
      ...week(previous, 20),
      ...week(reset, 10),
      { at: reset - 2 * HOUR, reset, used: 50, credits },
      { at: reset + HOUR, reset: reset + 7 * DAY, used: 0, credits },
    );
    const statusAt = (moment: string) =>
      buildReport(text, { now: reset + DAY, account: ORIGINAL_SIGN_IN, enabledFrom: parseSwitchMoment(moment) }).accounts[0].weeks.find((candidate) => candidate.resetAt === reset)?.status;
    expect(statusAt('2026-12-13T00:00:00.000001Z')).toBe('partial-week');
    expect(statusAt('2026-12-13T00:00:00Z')).toBe('qualifies');
  });

  it('ignores a reading whose reset is beyond any real time instead of failing', () => {
    const file = path.join(root, 'history.jsonl');
    writeFileSync(file, `{"tool":"claude","updated_at":${R[0]},"windows":[{"label":"weekly","used_percent":50,"reset_at":1e309}]}\n${line({ at: R[0] - HOUR, reset: R[0], used: 60 })}\n`);
    for (const args of [[], ['--json']]) {
      const run = spawnSync(process.execPath, [SCRIPT, '--history', file, ...args], { encoding: 'utf8' });
      expect(run.status).toBe(0);
      expect(run.stderr).toBe('');
    }
    expect(buildReport(readHistoryFile(file), { now: R[1] }).accounts[0].weeks).toHaveLength(1);
  });
});
