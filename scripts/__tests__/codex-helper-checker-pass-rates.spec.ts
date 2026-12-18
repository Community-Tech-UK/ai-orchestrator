import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { readCheckerOutcomes, summarizeCheckerPassRates } from '../codex-helper-checker-pass-rates';
const key = (id: string) => createHash('sha256').update(id).digest('hex');
const policy = (id: string, level = 'off') => ({ provider: 'codex', sessionKind: 'plan-queue', applied: true, arm: level === 'off' ? 'candidate' : 'control', armKey: key(id), level });
it('joins hashed current keys and raw future keys without counting resumes twice', () => {
  const rows = summarizeCheckerPassRates([
    { id: 'passed', verdict_json: '{"verdict":"PASS"}' }, { id: 'failed', verdict_json: '{"verdict":"FAIL"}' },
    { id: 'unknown', verdict_json: null }, { id: 'full', verdict_json: '{"verdict":"PASS"}' },
  ], [policy('passed'), policy('passed'), policy('failed'), policy('unknown'), { ...policy('full', 'full'), armKey: 'full' }]);
  expect(rows.arms.off).toEqual({ passed: 1, failed: 1, unknown: 1, passRate: 0.5 });
  expect(rows.arms.full).toEqual({ passed: 1, failed: 0, unknown: 0, passRate: 1 });
});
it('excludes mixed or unapplied exposures and never treats a missing verdict as a pass', () => {
  const rows = summarizeCheckerPassRates([{ id: 'mixed', verdict_json: '{"verdict":"PASS"}' }, { id: 'bad', verdict_json: 'invalid' }, { id: 'unapplied', verdict_json: '{"verdict":"PASS"}' }],
    [policy('mixed'), policy('mixed', 'full'), policy('bad'), { ...policy('unapplied'), applied: false }]);
  expect(rows.excludedMixed).toBe(1); expect(rows.unassigned).toBe(1);
  expect(rows.arms.off).toEqual({ passed: 0, failed: 0, unknown: 1, passRate: null });
});
it('counts helper exposure when only an unrelated tuning key was rejected', () => {
  const rows = summarizeCheckerPassRates([{ id: 'cap-rejected', verdict_json: '{"verdict":"PASS"}' }],
    [{ ...policy('cap-rejected'), applied: false, helperPolicyApplied: true, rejectedKeys: ['model_context_window'] }]);
  expect(rows.unassigned).toBe(0);
  expect(rows.arms.off.passed).toBe(1);
});

/** Phase-1 integration contract (24 Oct): fixtures mirror the rows the trial
 * report (`scripts/codex-helper-trial-report.mjs`) actually emits and reads — `parsePolicyLog` keeps `atMs`/
 * `legacyFormat` and never rewrites arms, `plan_queue_items` rows carry the
 * `verdict_json` blob `plan-queue-store.ts` writes, and the helper-trial rebuild
 * flipped which hash parity gets which arm name while the applied level stayed
 * the ground truth (live rows pair candidate↔off and control↔full). Bucketing
 * must therefore survive both writer eras through `level`, so the Phase B
 * wiring is one call on report-shaped rows. */
describe('Phase-1 trial-report contract', () => {
  const legacyRow = (id: string, arm: 'control' | 'candidate', level: 'full' | 'off') => ({
    at: 1792706366780, atMs: 1792706366780, legacyFormat: true, provider: 'codex', threadId: `legacy-${id}`,
    sessionKind: 'plan-queue', level, arm, armKey: key(id), outputLimit: 4000, postTurnCompactPercent: 60, applied: true,
  });
  const futureRow = (id: string, arm: 'off' | 'full', level: 'off' | 'full') => ({
    at: '2026-10-24T12:00:00.000Z', atMs: 1792852800000, legacyFormat: false, provider: 'codex', threadId: `future-${id}`,
    sessionKind: 'plan-queue', level, arm, armKey: id, armSource: 'item', outputLimit: 4000, postTurnCompactPercent: 60, applied: true,
  });
  const item = (id: string, verdict: 'PASS' | 'FAIL' | null, documentComplete = true) => ({
    id, state: 'landed', round: 1, created_at: 1792700000000, updated_at: 1792706366780,
    verdict_json: verdict ? JSON.stringify({ verdict, findings: [], gatesRun: [], documentComplete, needJames: [] }) : null,
  });

  it('takes parsePolicyLog and plan_queue_items rows verbatim from both writer eras', () => {
    const rows = summarizeCheckerPassRates(
      [item('legacy-off-item', 'PASS'), item('future-full-item', 'FAIL'), item('no-verdict-item', null)],
      [legacyRow('legacy-off-item', 'candidate', 'off'), legacyRow('legacy-off-item', 'candidate', 'off'),
        futureRow('future-full-item', 'full', 'full'), futureRow('no-verdict-item', 'off', 'off')]);
    expect(rows.arms.off).toEqual({ passed: 1, failed: 0, unknown: 1, passRate: 1 });
    expect(rows.arms.full).toEqual({ passed: 0, failed: 1, unknown: 0, passRate: 0 });
    expect(rows.excludedMixed).toBe(0);
    expect(rows.unassigned).toBe(0);
  });

  it('never maps legacy arm names onto current arms: the parity flip lands in level and marks the item mixed', () => {
    const rows = summarizeCheckerPassRates([item('cross-era', 'PASS')],
      [legacyRow('cross-era', 'control', 'full'), futureRow('cross-era', 'off', 'off')]);
    expect(rows.excludedMixed).toBe(1);
    expect(rows.arms.off.passed).toBe(0);
    expect(rows.arms.full.passed).toBe(0);
    expect(rows.unassigned).toBe(0);
  });

  it('counts the verifier verdict alone: a code-integration PASS with documentComplete false is a pass', () => {
    const rows = summarizeCheckerPassRates([item('partial-pass', 'PASS', false)], [futureRow('partial-pass', 'off', 'off')]);
    expect(rows.arms.off).toEqual({ passed: 1, failed: 0, unknown: 0, passRate: 1 });
  });

  it('ignores the non-policy record rows the report reads from the same log', () => {
    const rows = summarizeCheckerPassRates([item('records-item', 'PASS')],
      [futureRow('records-item', 'full', 'full'),
        { provider: 'codex', recordType: 'helper-count', threadId: 'future-records-item', helperThreads: 2 },
        { provider: 'codex', recordType: 'child-outcome', threadId: 'future-records-item', instanceId: 'i1', parentId: 'p1', success: true, exitCode: 0 },
        { provider: 'codex', recordType: 'review-outcome', threadId: 'future-records-item', instanceId: 'i1', verdict: 'APPROVED' }]);
    expect(rows.arms.full.passed).toBe(1);
    expect(rows.excludedMixed).toBe(0);
  });
});

describe('checker pass-rate summary edges', () => {
  it('counts a verdict that is neither PASS nor FAIL as unknown and never as a pass', () => {
    const rows = summarizeCheckerPassRates([
      { id: 'notes', verdict_json: '{"verdict":"PASS_WITH_NOTES"}' }, { id: 'empty', verdict_json: '{}' },
      { id: 'lowercase', verdict_json: '{"verdict":"pass"}' }, { id: 'null-json', verdict_json: 'null' },
    ], [policy('notes'), policy('empty'), policy('lowercase'), policy('null-json')]);
    expect(rows.arms.off).toEqual({ passed: 0, failed: 0, unknown: 4, passRate: null });
  });

  it('leaves an item with no exposure, an unapplied one or a non-queue one out of both arms', () => {
    const rows = summarizeCheckerPassRates([{ id: 'ghost', verdict_json: '{"verdict":"PASS"}' }, { id: 'chat', verdict_json: '{"verdict":"PASS"}' }],
      [{ ...policy('chat'), sessionKind: 'chat' }]);
    expect(rows.unassigned).toBe(2);
    expect(rows.arms.off.passed + rows.arms.full.passed).toBe(0);
  });

  it('reports a rate only from decided items, one per side', () => {
    const rows = summarizeCheckerPassRates([
      { id: 'a', verdict_json: '{"verdict":"PASS"}' }, { id: 'b', verdict_json: '{"verdict":"PASS"}' },
      { id: 'c', verdict_json: '{"verdict":"FAIL"}' }, { id: 'd', verdict_json: null },
    ], [policy('a', 'full'), policy('b', 'full'), policy('c', 'full'), policy('d', 'full')]);
    expect(rows.arms.full).toEqual({ passed: 2, failed: 1, unknown: 1, passRate: 2 / 3 });
    expect(rows.arms.off.passRate).toBeNull();
  });
});

describe('reporting cutoff (check 5.4 window rules)', () => {
  const until = 1_800_000_000_000;
  const row = (id: string, state: string, settled_at: number | null, verdict: 'PASS' | 'FAIL' | null = 'PASS') =>
    ({ id, state, settled_at, verdict_json: verdict ? JSON.stringify({ verdict }) : null });
  const run = (items: ReturnType<typeof row>[]) => summarizeCheckerPassRates(items, items.map(i => policy(i.id)), until);

  it('counts an item that settled before the cutoff by its verdict', () => {
    const rows = run([row('p', 'landed', until - 1), row('f', 'parked', until - 5, 'FAIL')]);
    expect(rows.arms.off).toEqual({ passed: 1, failed: 1, unknown: 0, passRate: 0.5 });
    expect(rows.settledAfterWindow).toBe(0);
  });

  it('leaves an item that settled at or after the cutoff outside the window, counted nowhere', () => {
    const rows = run([row('late', 'landed', until + 1), row('exact', 'parked', until, 'FAIL'), row('skip', 'skipped', until + 9)]);
    expect(rows.arms.off).toEqual({ passed: 0, failed: 0, unknown: 0, passRate: null });
    expect(rows.settledAfterWindow).toBe(3);
  });

  it('places a late settlement outside the window before sorting by arm, so a mixed or unassigned item that settled late is counted there alone', () => {
    const items = [row('mixed-late', 'landed', until + 1), row('ghost-late', 'parked', until + 2), row('mixed-early', 'landed', until - 1)];
    const rows = summarizeCheckerPassRates(items, [policy('mixed-late'), policy('mixed-late', 'full'), policy('mixed-early'), policy('mixed-early', 'full')], until);
    expect(rows.settledAfterWindow).toBe(2);
    expect(rows.excludedMixed).toBe(1);
    expect(rows.unassigned).toBe(0);
  });

  it('counts a still-active item by the verdict it held before the cutoff, and a missing one as unknown', () => {
    const rows = run([row('quiet', 'fixing', null, 'FAIL'), row('no-verdict-yet', 'running', null, null)]);
    expect(rows.arms.off).toEqual({ passed: 0, failed: 1, unknown: 1, passRate: 0 });
    expect(rows.settledAfterWindow).toBe(0);
  });

  it('treats a finished item with no usable settle time as unknown when a cutoff applies', () => {
    const rows = run([row('done-no-time', 'landed', null)]);
    expect(rows.arms.off).toEqual({ passed: 0, failed: 0, unknown: 1, passRate: null });
  });

  it('counts a finished item without a cutoff whatever its settle time', () => {
    const rows = summarizeCheckerPassRates([row('p', 'landed', until + 1)], [policy('p')]);
    expect(rows.arms.off.passed).toBe(1);
    expect(rows.settledAfterWindow).toBe(0);
  });
});

/**
 * The window rules read the queue's own history, not the item row's last-save time: every later save (a discard, a
 * resume, a re-check) moves `updated_at`, which used to turn an in-window decision into an unknown or an
 * out-of-window one. These run the real read against a disposable database made with the sqlite3 command-line tool.
 */
const hasSqlite = (() => { try { execFileSync('sqlite3', ['-version']); return true; } catch { return false; } })();
describe.skipIf(!hasSqlite)('checker outcomes read from a database', () => {
  const since = 1_000; const until = 10_000;
  const dirs: string[] = [];
  afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
  /** Rounds default to the queue's own numbering: a checking round entered at round 0 issues a verdict for round 1. */
  interface Seed { id: string; state: string; savedAt: number; createdAt?: number; verdicts?: [number, string, number?][]; events?: [number, string | null, string, number?][]; storedVerdict?: string }
  const outcomes = (seeds: Seed[], policies = seeds.map(seed => policy(seed.id))) => {
    const dir = mkdtempSync(join(tmpdir(), 'checker-outcomes-')); dirs.push(dir);
    const db = join(dir, 'loop-mode.db');
    const q = (text: string) => `'${text}'`;
    const sql = [
      'CREATE TABLE plan_queue_items (id TEXT PRIMARY KEY, state TEXT NOT NULL, verdict_json TEXT, created_at INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL);',
      'CREATE TABLE plan_queue_item_events (id TEXT PRIMARY KEY, item_id TEXT NOT NULL, at INTEGER NOT NULL, from_state TEXT, to_state TEXT NOT NULL, round INTEGER NOT NULL DEFAULT 0);',
      'CREATE TABLE plan_queue_verdicts (id TEXT PRIMARY KEY, item_id TEXT NOT NULL, at INTEGER NOT NULL, verdict TEXT NOT NULL, round INTEGER NOT NULL DEFAULT 1);',
      ...seeds.flatMap((seed, n) => [
        `INSERT INTO plan_queue_items (id, state, verdict_json, created_at, updated_at) VALUES (${q(seed.id)}, ${q(seed.state)}, ${seed.storedVerdict ? q(seed.storedVerdict) : 'NULL'}, ${seed.createdAt ?? 0}, ${seed.savedAt});`,
        ...(seed.verdicts ?? []).map(([at, verdict, round = 1], k) => `INSERT INTO plan_queue_verdicts VALUES ('v${n}-${k}', ${q(seed.id)}, ${at}, ${q(verdict)}, ${round});`),
        ...(seed.events ?? []).map(([at, from, to, round = 0], k) => `INSERT INTO plan_queue_item_events VALUES ('e${n}-${k}', ${q(seed.id)}, ${at}, ${from ? q(from) : 'NULL'}, ${q(to)}, ${round});`),
      ]),
    ].join('\n');
    execFileSync('sqlite3', [db, sql]);
    const items = readCheckerOutcomes(db, since, until);
    return summarizeCheckerPassRates(items, policies, until);
  };

  it('keeps a decision made before the cutoff even when the row was saved again after it', () => {
    const rows = outcomes([
      { id: 'parked-then-saved', state: 'parked', savedAt: until + 1_000, verdicts: [[until - 1_000, 'FAIL']], events: [[until - 500, 'verifying', 'parked']] },
      { id: 'active-then-saved', state: 'fixing', savedAt: until + 1_000, verdicts: [[until - 1_000, 'FAIL']], events: [[until - 2_000, 'working', 'fixing']] },
    ]);
    expect(rows.arms.off).toEqual({ passed: 0, failed: 2, unknown: 0, passRate: 0 });
    expect(rows.settledAfterWindow).toBe(0);
  });

  it('treats a verdict recorded after the cutoff on an active item as unknown, and a landing after it as outside', () => {
    const rows = outcomes([
      { id: 'late-fail', state: 'fixing', savedAt: until + 1_000, verdicts: [[until + 500, 'FAIL']], events: [[until - 2_000, 'working', 'fixing']] },
      { id: 'late-landing', state: 'landed', savedAt: until + 1_000, verdicts: [[until - 1_000, 'PASS']], events: [[until + 500, 'verifying', 'landed']] },
    ]);
    expect(rows.arms.off).toEqual({ passed: 0, failed: 0, unknown: 1, passRate: null });
    expect(rows.settledAfterWindow).toBe(1);
  });

  it('uses the earlier verdict when a later round came after the cutoff, and the latest saved verdict among those before it', () => {
    const rows = outcomes([
      { id: 'two-rounds', state: 'fixing', savedAt: until + 1_000, verdicts: [[until - 3_000, 'FAIL'], [until + 100, 'PASS']] },
      { id: 'fail-then-pass', state: 'landed', savedAt: until - 100, verdicts: [[until - 3_000, 'FAIL'], [until - 2_000, 'PASS']], events: [[until - 1_000, 'verifying', 'landed']] },
    ]);
    expect(rows.arms.off).toEqual({ passed: 1, failed: 1, unknown: 0, passRate: 0.5 });
  });

  it('settles by the latest entry into the finished state, not by state-keeping events', () => {
    const rows = outcomes([
      { id: 'noted', state: 'parked', savedAt: until + 1_000, verdicts: [[until - 3_000, 'PASS']],
        events: [[until - 2_000, 'verifying', 'parked'], [until + 400, 'parked', 'parked']] },
    ]);
    expect(rows.arms.off).toEqual({ passed: 1, failed: 0, unknown: 0, passRate: 1 });
  });

  it('makes a resumed item with no decision since the Resume unknown, whatever it held before', () => {
    const rows = outcomes([
      { id: 'resumed-quiet', state: 'queued', savedAt: until - 100, verdicts: [[until - 5_000, 'PASS']],
        events: [[until - 4_000, 'verifying', 'landed'], [until - 3_000, 'landed', 'queued']] },
      { id: 'resumed-then-late-fail', state: 'fixing', savedAt: until + 1_000, verdicts: [[until - 5_000, 'PASS'], [until + 500, 'FAIL']],
        events: [[until - 4_000, 'verifying', 'parked'], [until - 3_000, 'parked', 'queued']] },
    ]);
    expect(rows.arms.off).toEqual({ passed: 0, failed: 0, unknown: 2, passRate: null });
    expect(rows.settledAfterWindow).toBe(0);
  });

  it('counts a resumed item by the decision made after its Resume', () => {
    const rows = outcomes([
      { id: 'redecided', state: 'fixing', savedAt: until - 100, verdicts: [[until - 5_000, 'FAIL'], [until - 1_000, 'PASS']],
        events: [[until - 4_000, 'verifying', 'parked'], [until - 3_000, 'parked', 'queued']] },
    ]);
    expect(rows.arms.off).toEqual({ passed: 1, failed: 0, unknown: 0, passRate: 1 });
  });

  it('keeps a settlement after the cutoff outside the window even when the item was resumed afterwards', () => {
    const rows = outcomes([
      { id: 'late-park-then-resume', state: 'queued', savedAt: until + 3_000, verdicts: [[until - 1_000, 'FAIL']],
        events: [[until + 1_000, 'verifying', 'parked'], [until + 2_000, 'parked', 'queued']] },
    ]);
    expect(rows.arms.off).toEqual({ passed: 0, failed: 0, unknown: 0, passRate: null });
    expect(rows.settledAfterWindow).toBe(1);
  });

  it('keeps a decision made in the window when the item is resumed only after the cutoff', () => {
    const rows = outcomes([
      { id: 'resumed-late', state: 'queued', savedAt: until + 3_000, verdicts: [[until - 2_000, 'PASS']],
        events: [[until - 1_000, 'verifying', 'landed'], [until + 2_000, 'landed', 'queued']] },
    ]);
    expect(rows.arms.off).toEqual({ passed: 1, failed: 0, unknown: 0, passRate: 1 });
    expect(rows.settledAfterWindow).toBe(0);
  });

  it('keeps an item that settled before the cutoff in the window when a later retry settles it again after the cutoff', () => {
    const rows = outcomes([
      { id: 'park-resume-land', state: 'landed', savedAt: until + 4_000, verdicts: [[until - 1_000, 'FAIL'], [until + 2_900, 'PASS']],
        events: [[until - 500, 'verifying', 'parked'], [until + 1_000, 'parked', 'queued'], [until + 3_000, 'verifying', 'landed']] },
    ]);
    expect(rows.arms.off).toEqual({ passed: 0, failed: 1, unknown: 0, passRate: 0 });
    expect(rows.settledAfterWindow).toBe(0);
  });

  it('keeps an item that was resumed before the cutoff and settled again after it outside the window', () => {
    const rows = outcomes([
      { id: 'resumed-then-late-land', state: 'landed', savedAt: until + 4_000, verdicts: [[until - 5_000, 'FAIL'], [until + 2_900, 'PASS']],
        events: [[until - 4_000, 'verifying', 'parked'], [until - 3_000, 'parked', 'queued'], [until + 3_000, 'verifying', 'landed']] },
    ]);
    expect(rows.arms.off).toEqual({ passed: 0, failed: 0, unknown: 0, passRate: null });
    expect(rows.settledAfterWindow).toBe(1);
  });

  it('makes an item unknown when a new checking round started after its last verdict and has issued none', () => {
    const rows = outcomes([
      { id: 'new-round-in-window', state: 'verifying', savedAt: until - 100, verdicts: [[2_000, 'FAIL']],
        events: [[2_500, 'verifying', 'fixing'], [3_000, 'awaiting-slot', 'verifying']] },
      { id: 'new-round-old-verdict', state: 'verifying', savedAt: until - 100, verdicts: [[500, 'FAIL']],
        events: [[3_000, 'awaiting-slot', 'verifying']] },
      { id: 'fixing-old-verdict', state: 'fixing', savedAt: until - 100, verdicts: [[500, 'FAIL']], events: [[600, 'verifying', 'fixing']] },
      { id: 'fixing-all-window', state: 'fixing', savedAt: since - 100, verdicts: [[500, 'FAIL']], events: [[600, 'verifying', 'fixing']] },
    ]);
    expect(rows.arms.off).toEqual({ passed: 0, failed: 0, unknown: 4, passRate: null });
  });

  it('keeps the PASS of an item whose merge was retried in the window without another check', () => {
    const rows = outcomes([
      { id: 'merge-retried', state: 'landed', savedAt: until - 100, verdicts: [[3_000, 'PASS']],
        events: [[2_500, 'awaiting-slot', 'verifying'], [3_500, 'verifying', 'landing'], [4_000, 'landing', 'parked'],
          [6_000, 'parked', 'landing'], [7_000, 'landing', 'landed']] },
      { id: 'merge-retry-late', state: 'landed', savedAt: until + 2_000, verdicts: [[3_000, 'PASS']],
        events: [[2_500, 'awaiting-slot', 'verifying'], [4_000, 'landing', 'parked'], [until + 1_000, 'parked', 'landing'], [until + 1_500, 'landing', 'landed']] },
    ]);
    expect(rows.arms.off).toEqual({ passed: 2, failed: 0, unknown: 0, passRate: 1 });
    expect(rows.settledAfterWindow).toBe(0);
  });

  it('keeps the PASS of an item whose merge retry went back to parked in the same millisecond, by the order the queue recorded them', () => {
    const retried = [[2_500, 'awaiting-slot', 'verifying'], [3_500, 'verifying', 'landing'], [4_000, 'landing', 'parked'],
      [6_000, 'parked', 'landing'], [6_000, 'landing', 'parked']] as [number, string | null, string][];
    const rows = outcomes([
      { id: 'same-ms-retry', state: 'parked', savedAt: until - 100, verdicts: [[3_000, 'PASS']], events: retried },
      { id: 'same-ms-retry-then-late-land', state: 'landed', savedAt: until + 2_000, verdicts: [[3_000, 'PASS']],
        events: [...retried, [until + 1_000, 'parked', 'landing'], [until + 1_500, 'landing', 'landed']] },
    ]);
    expect(rows.arms.off).toEqual({ passed: 2, failed: 0, unknown: 0, passRate: 1 });
    expect(rows.settledAfterWindow).toBe(0);
    // The other order in the same millisecond leaves the item landing at the cutoff, so it settles only after it.
    const landingAtCutoff = outcomes([{ id: 'same-ms-back-to-landing', state: 'landed', savedAt: until + 2_000, verdicts: [[3_000, 'PASS']],
      events: [[2_500, 'awaiting-slot', 'verifying'], [3_500, 'verifying', 'landing'], [6_000, 'landing', 'parked'], [6_000, 'parked', 'landing'], [until + 1_500, 'landing', 'landed']] }]);
    expect(landingAtCutoff.settledAfterWindow).toBe(1);
  });

  it('counts the verdict a new checking round issued', () => {
    const rows = outcomes([
      { id: 'round-two-decided', state: 'fixing', savedAt: until - 100, verdicts: [[2_000, 'FAIL'], [5_000, 'PASS']],
        events: [[3_000, 'awaiting-slot', 'verifying']] },
    ]);
    expect(rows.arms.off).toEqual({ passed: 1, failed: 0, unknown: 0, passRate: 1 });
  });

  it('leaves out an item the history never recorded that was created before the window, however it was saved since, and counts one created inside it as unknown', () => {
    const rows = outcomes([
      { id: 'old-landed', state: 'landed', savedAt: until - 1, storedVerdict: '{"verdict":"PASS"}' },
      { id: 'old-late', state: 'landed', savedAt: until + 1, storedVerdict: '{"verdict":"PASS"}' },
      { id: 'old-active-late', state: 'fixing', savedAt: until + 1, storedVerdict: '{"verdict":"FAIL"}' },
      { id: 'unrecorded-in-window', state: 'landed', createdAt: since + 1, savedAt: until + 1, storedVerdict: '{"verdict":"PASS"}' },
    ]);
    expect(rows.arms.off).toEqual({ passed: 0, failed: 0, unknown: 1, passRate: null });
    expect(rows.unassigned).toBe(0);
    expect(rows.settledAfterWindow).toBe(0);
  });

  it('never reads the stored verdict of an item with no verdict history, even one the history shows parked before the cutoff', () => {
    const rows = outcomes([
      { id: 'parked-unrecorded', state: 'parked', savedAt: until + 1_000, storedVerdict: '{"verdict":"PASS"}', events: [[until - 500, 'preparing', 'parked']] },
      { id: 'retried-unrecorded', state: 'landed', savedAt: until + 2_000, storedVerdict: '{"verdict":"PASS"}',
        events: [[until - 500, 'landing', 'parked'], [until + 1_000, 'parked', 'landing'], [until + 1_500, 'landing', 'landed']] },
      { id: 'fixing-unrecorded', state: 'fixing', savedAt: until - 1, storedVerdict: '{"verdict":"FAIL"}', events: [[until - 500, 'verifying', 'fixing']] },
    ]);
    expect(rows.arms.off).toEqual({ passed: 0, failed: 0, unknown: 3, passRate: null });
    expect(rows.settledAfterWindow).toBe(0);
  });

  it('withholds the stored verdict of an item with no verdict history when it was being checked at the cutoff or its verdict was emptied since', () => {
    const rows = outcomes([
      { id: 'checking-at-cutoff', state: 'fixing', savedAt: until + 1_000, storedVerdict: '{"verdict":"FAIL"}',
        events: [[until - 500, 'awaiting-slot', 'verifying'], [until + 500, 'verifying', 'fixing']] },
      { id: 'resumed-after-cutoff', state: 'fixing', savedAt: until + 3_000, storedVerdict: '{"verdict":"FAIL"}',
        events: [[until - 500, 'verifying', 'fixing'], [until + 1_000, 'fixing', 'verifying'], [until + 2_000, 'verifying', 'fixing']] },
    ]);
    expect(rows.arms.off).toEqual({ passed: 0, failed: 0, unknown: 2, passRate: null });
  });

  it('gives a closed window the same answer for an item with no verdict history before and after a Resume past the cutoff', () => {
    const parked = { id: 'parked-unrecorded', savedAt: until + 1_000, events: [[until - 500, 'preparing', 'parked']] as [number, string | null, string][] };
    const before = outcomes([{ ...parked, state: 'parked', storedVerdict: '{"verdict":"PASS"}' }]);
    // The Resume empties the row's verdict (`plan-queue-item-flow.ts` `resume`), so the row no longer says what it held.
    const after = outcomes([{ ...parked, state: 'queued', savedAt: until + 3_000, events: [...parked.events, [until + 2_000, 'parked', 'queued']] }]);
    expect(after).toEqual(before);
    expect(before.arms.off).toEqual({ passed: 0, failed: 0, unknown: 1, passRate: null });
  });

  it('leaves out a job that settled before the window, however its row was saved since, so a closed window keeps its totals', () => {
    const nothing = { arms: { off: { passed: 0, failed: 0, unknown: 0, passRate: null }, full: { passed: 0, failed: 0, unknown: 0, passRate: null } }, excludedMixed: 0, unassigned: 0, settledAfterWindow: 0 };
    const parked = { id: 'settled-before-since', state: 'parked', storedVerdict: '{"verdict":"PASS"}', verdicts: [[since - 800, 'PASS']] as [number, string][], events: [[since - 500, 'verifying', 'parked']] as [number, string | null, string][] };
    // A discard saves a parked job again without changing its state (`plan-queue-discard.ts` `discardParkedItem`).
    for (const savedAt of [since - 400, since + 1_000, until + 3_000]) expect(outcomes([{ ...parked, savedAt }])).toEqual(nothing);
    // With no trial exposure the job would count as unassigned if it were in the report at all.
    for (const savedAt of [since - 400, until + 3_000]) expect(outcomes([{ ...parked, savedAt }], []).unassigned).toBe(0);
  });

  it('counts a job that settled before the window and was resumed inside it by what happened inside it', () => {
    const rows = outcomes([
      { id: 'resumed-in-window', state: 'fixing', savedAt: until + 1_000, verdicts: [[since - 800, 'PASS']],
        events: [[since - 500, 'verifying', 'parked'], [since + 500, 'parked', 'queued']] },
    ]);
    expect(rows.arms.off).toEqual({ passed: 0, failed: 0, unknown: 1, passRate: null });
  });

  it('counts a verdict that shares its millisecond with the start of the checking round that issued it', () => {
    const rows = outcomes([
      { id: 'same-ms-pass', state: 'landed', savedAt: until - 100, verdicts: [[5_000, 'PASS', 1]],
        events: [[5_000, 'awaiting-slot', 'verifying', 0], [5_500, 'landing', 'landed', 1]] },
    ]);
    expect(rows.arms.off).toEqual({ passed: 1, failed: 0, unknown: 0, passRate: 1 });
  });

  it('drops a verdict when the next checking round, or a Resume, starts in the same millisecond', () => {
    const rows = outcomes([
      { id: 'next-round-same-ms', state: 'verifying', savedAt: until - 100, verdicts: [[5_000, 'FAIL', 1]],
        events: [[4_000, 'awaiting-slot', 'verifying', 0], [5_000, 'awaiting-slot', 'verifying', 1]] },
      { id: 'resume-same-ms', state: 'queued', savedAt: until - 100, verdicts: [[5_000, 'PASS', 1]],
        events: [[4_000, 'awaiting-slot', 'verifying', 0], [4_500, 'landing', 'landed', 1], [5_000, 'landed', 'queued', 0]] },
    ]);
    expect(rows.arms.off).toEqual({ passed: 0, failed: 0, unknown: 2, passRate: null });
  });

  it('leaves out a job created at or after the cutoff, before and after it lands, so a closed window keeps its totals', () => {
    const nothing = { arms: { off: { passed: 0, failed: 0, unknown: 0, passRate: null }, full: { passed: 0, failed: 0, unknown: 0, passRate: null } }, excludedMixed: 0, unassigned: 0, settledAfterWindow: 0 };
    const created = { id: 'created-late', createdAt: until, savedAt: until + 100 };
    expect(summarizeCheckerPassRates([], [], until)).toEqual(nothing);
    expect(outcomes([{ ...created, state: 'queued' }])).toEqual(nothing);
    expect(outcomes([{ ...created, state: 'landed', savedAt: until + 2_000, verdicts: [[until + 1_000, 'PASS']], events: [[until + 1_500, 'landing', 'landed']] }])).toEqual(nothing);
    expect(outcomes([{ ...created, id: 'created-just-before', createdAt: until - 1, state: 'queued' }]).arms.off.unknown).toBe(1);
  });

  it('places an item that saw both arms and settled only after the cutoff outside the window, not with the mixed items', () => {
    const dir = mkdtempSync(join(tmpdir(), 'checker-outcomes-')); dirs.push(dir);
    const db = join(dir, 'loop-mode.db');
    execFileSync('sqlite3', [db, [
      'CREATE TABLE plan_queue_items (id TEXT PRIMARY KEY, state TEXT NOT NULL, verdict_json TEXT, created_at INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL);',
      'CREATE TABLE plan_queue_item_events (id TEXT PRIMARY KEY, item_id TEXT NOT NULL, at INTEGER NOT NULL, from_state TEXT, to_state TEXT NOT NULL, round INTEGER NOT NULL DEFAULT 0);',
      'CREATE TABLE plan_queue_verdicts (id TEXT PRIMARY KEY, item_id TEXT NOT NULL, at INTEGER NOT NULL, verdict TEXT NOT NULL, round INTEGER NOT NULL DEFAULT 1);',
      `INSERT INTO plan_queue_items (id, state, verdict_json, updated_at) VALUES ('mixed-late', 'landed', NULL, ${until + 1_000});`,
      `INSERT INTO plan_queue_verdicts VALUES ('v', 'mixed-late', ${until - 1_000}, 'PASS', 1);`,
      `INSERT INTO plan_queue_item_events VALUES ('e', 'mixed-late', ${until + 500}, 'landing', 'landed', 1);`,
    ].join('\n')]);
    const rows = summarizeCheckerPassRates(readCheckerOutcomes(db, since, until), [policy('mixed-late'), policy('mixed-late', 'full')], until);
    expect(rows.settledAfterWindow).toBe(1);
    expect(rows.excludedMixed).toBe(0);
  });
});
