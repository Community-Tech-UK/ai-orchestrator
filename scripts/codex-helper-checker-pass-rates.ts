/**
 * Checker pass rate per helper-trial arm (Oct-2 Phase A, T3 step 1): read-only, from the policy log and
 * `plan_queue_items`, `plan_queue_item_events` and `plan_queue_verdicts`. Run: npm run audit:codex-checker-pass-rates -- --since YYYY-MM-DD
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parsePolicyLog } from './codex-helper-trial-report.mjs';
/**
 * `verdict_json` is the item's verdict as of the reporting cutoff and `settled_at` is when it last entered a finished
 * state; `readCheckerOutcomes` computes both from the queue's own history.
 */
interface ItemOutcome { id: string; verdict_json: string | null; state?: string; settled_at?: number | null }
interface ArmCounts { passed: number; failed: number; unknown: number; passRate: number | null }
const empty = (): ArmCounts => ({ passed: 0, failed: 0, unknown: 0, passRate: null });
const FINISHED_STATES = new Set(['landed', 'parked', 'skipped']);
const FINISHED_SQL = `(${[...FINISHED_STATES].map(state => `'${state}'`).join(', ')})`;
/** An event that empties the item's verdict in the queue: a checking round starting, or a Resume of a finished item. */
const CLEARS_VERDICT = `e.from_state IS NOT e.to_state AND (e.to_state = 'verifying' OR (e.from_state IN ${FINISHED_SQL} AND e.to_state = 'queued'))`;
/**
 * Each item's outcome as the queue recorded it before the cutoff (`untilMs`, exclusive), the same window the trial
 * report's plan-queue section uses. Outcome times come from the queue's event and verdict history, never from the
 * item row's `updated_at`, which every later save moves (a discard, a resume, a re-check).
 *
 * The item is judged as it stood at the cutoff, so nothing that happens after it can change the answer.
 * - A job is in the report only when it was created before the cutoff and was in the queue during the window: created
 *   inside it, unfinished when it opened (its last state change before `sinceMs` did not finish it), or with a history
 *   row (event or verdict) inside it. A job that settled before the window and only had its row saved since (a discard
 *   saves a parked job without changing its state) is left out, as is one created at or after the cutoff. A job from
 *   before the queue kept history (4 November 2026) that was created before the window cannot be placed in it and is
 *   left out too.
 * - `verdict_json` is the latest verdict recorded inside the window (`sinceMs` to the cutoff) with no "clear" after it
 *   before the cutoff. A clear is what empties the row's verdict in the queue: a new checking round starting
 *   (the item entering `verifying`) or a Resume (a finished item going back to `queued`, which restarts the rounds).
 *   An older decision no longer stands, so a round that has issued no verdict yet is unknown. Any other move out of a
 *   finished state keeps the verdict, as the queue does: a merge retry (`parked` to `landing`) still lands on its PASS.
 *   History times are whole milliseconds, so a verdict can share one with the round that produced it. The round
 *   number breaks that tie: a round's verdict carries the round the item held on entering `verifying` plus one
 *   (`plan-queue-verification.ts` `record`), so a checking round that starts in the same millisecond comes after the
 *   verdict only when its round is not below the verdict's. A Resume in the same millisecond always comes after it,
 *   because a verdict is accepted only while the item is being checked.
 *   The row's own `verdict_json` is never read: a Resume after the cutoff empties it, and nothing dates it. Every
 *   checker verdict has had a history row since the queue began keeping one (4 November 2026), so an item without
 *   one was decided before that and is unknown here.
 * - `settled_at` is when the item last entered a finished state before the cutoff, if it was still finished at the
 *   cutoff (a retry after the cutoff does not move it). Whether it was is read from its last state change before the
 *   cutoff, ordered by time and then by the order the queue wrote them (`upsertItem` records each change as it saves
 *   it), so a merge retry that goes back to parked in the millisecond it started still leaves the item finished.
 *   An item that was not finished at the cutoff but entered a
 *   finished state afterwards gets that later time, so it is placed outside the window however it was saved since.
 *   An item with no such event has none, so a finished one cannot be placed.
 */
export const CHECKER_OUTCOMES_SQL = (sinceMs: number, untilMs: number): string => `
SELECT i.id, i.state,
  (SELECT json_object('verdict', v.verdict) FROM plan_queue_verdicts v WHERE v.item_id = i.id
    AND v.at >= ${sinceMs} AND v.at < ${untilMs}
    AND NOT EXISTS (SELECT 1 FROM plan_queue_item_events e WHERE e.item_id = i.id AND e.at < ${untilMs} AND ${CLEARS_VERDICT}
      AND (e.at > v.at OR (e.at = v.at AND (e.to_state = 'queued' OR e.round >= v.round))))
    ORDER BY v.rowid DESC LIMIT 1) AS verdict_json,
  COALESCE((SELECT CASE WHEN e.to_state IN ${FINISHED_SQL} THEN e.at END FROM plan_queue_item_events e
      WHERE e.item_id = i.id AND e.at < ${untilMs} AND e.from_state IS NOT e.to_state ORDER BY e.at DESC, e.rowid DESC LIMIT 1),
    (SELECT MIN(e.at) FROM plan_queue_item_events e WHERE e.item_id = i.id AND e.at >= ${untilMs}
      AND e.to_state IN ${FINISHED_SQL} AND e.from_state IS NOT e.to_state)) AS settled_at
FROM plan_queue_items i WHERE i.created_at < ${untilMs} AND (i.created_at >= ${sinceMs}
  OR EXISTS (SELECT 1 FROM plan_queue_item_events e WHERE e.item_id = i.id AND e.at >= ${sinceMs} AND e.at < ${untilMs})
  OR EXISTS (SELECT 1 FROM plan_queue_verdicts v WHERE v.item_id = i.id AND v.at >= ${sinceMs} AND v.at < ${untilMs})
  OR (SELECT e.to_state FROM plan_queue_item_events e WHERE e.item_id = i.id AND e.at < ${sinceMs} AND e.from_state IS NOT e.to_state
    ORDER BY e.at DESC, e.rowid DESC LIMIT 1) NOT IN ${FINISHED_SQL})`;
/** Read-only; trusts only integers for the bounds. */
export function readCheckerOutcomes(dbPath: string, sinceMs: number, untilMs: number): ItemOutcome[] {
  if (!Number.isSafeInteger(sinceMs) || !Number.isSafeInteger(untilMs)) throw new Error('Cutoffs must be whole milliseconds');
  const raw = execFileSync('sqlite3', ['-readonly', '-json', dbPath, CHECKER_OUTCOMES_SQL(sinceMs, untilMs)], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  return JSON.parse(raw || '[]') as ItemOutcome[];
}
/**
 * One latest verdict per item, not all checker rounds. Unknown is never a pass.
 *
 * An item whose settle time (landed, parked, skipped; see `CHECKER_OUTCOMES_SQL`) is at or after `untilMs` is outside
 * the window and counted nowhere but `settledAfterWindow`, whatever arms it saw and even if it has been resumed since;
 * one that is finished now with no usable settle time cannot be placed, so it is unknown. A verdict recorded at or after `untilMs`, or one
 * recorded before the item's latest Resume or new checking round, never reaches this function (`readCheckerOutcomes`
 * leaves it out), so an item with no such verdict is an unknown outcome. Without a cutoff (the default) every stored
 * verdict counts.
 */
export function summarizeCheckerPassRates(items: ItemOutcome[], policies: Record<string, unknown>[], untilMs: number = Number.MAX_SAFE_INTEGER): { arms: { off: ArmCounts; full: ArmCounts }; excludedMixed: number; unassigned: number; settledAfterWindow: number } {
  const exposures = new Map<string, Set<'off' | 'full'>>();
  for (const policy of policies) {
    if (policy['provider'] !== 'codex' || policy['sessionKind'] !== 'plan-queue' || (policy['helperPolicyApplied'] ?? policy['applied']) !== true || policy['arm'] === 'unassigned'
      || typeof policy['armKey'] !== 'string' || !['off', 'full'].includes(String(policy['level']))) continue;
    const key = policy['armKey']; const levels = exposures.get(key) ?? new Set<'off' | 'full'>();
    levels.add(policy['level'] as 'off' | 'full'); exposures.set(key, levels);
  }
  const result = { arms: { off: empty(), full: empty() }, excludedMixed: 0, unassigned: 0, settledAfterWindow: 0 };
  const bounded = untilMs < Number.MAX_SAFE_INTEGER;
  for (const item of items) {
    const settledAt = typeof item.settled_at === 'number' && Number.isFinite(item.settled_at) ? item.settled_at : null;
    if (bounded && settledAt !== null && settledAt >= untilMs) { result.settledAfterWindow++; continue; }
    const hashed = createHash('sha256').update(item.id).digest('hex');
    const levels = new Set([...(exposures.get(item.id) ?? []), ...(exposures.get(hashed) ?? [])]);
    if (levels.size > 1) { result.excludedMixed++; continue; }
    const [level] = levels; if (!level) { result.unassigned++; continue; }
    const arm = result.arms[level];
    if (bounded && settledAt === null && FINISHED_STATES.has(item.state ?? '')) { arm.unknown++; continue; }
    let verdict: unknown;
    try { verdict = item.verdict_json ? (JSON.parse(item.verdict_json) as { verdict?: unknown })?.verdict : null; } catch { verdict = null; }
    if (verdict === 'PASS') arm.passed++;
    else if (verdict === 'FAIL') arm.failed++;
    else arm.unknown++;
  }
  for (const arm of Object.values(result.arms)) if (arm.passed + arm.failed > 0) arm.passRate = arm.passed / (arm.passed + arm.failed);
  return result;
}
function main(): void {
  const arg = (name: string, fallback: string) => { const index = process.argv.indexOf(`--${name}`); return index >= 0 ? process.argv[index + 1] ?? fallback : fallback; };
  const since = Date.parse(arg('since', '2026-10-17')); const until = Date.parse(arg('until', new Date().toISOString()));
  if (!Number.isFinite(since) || !Number.isFinite(until) || until <= since) throw new Error('Provide an increasing --since/--until date range');
  const userData = arg('userdata', join(homedir(), 'Library', 'Application Support', 'harness'));
  const policyDir = arg('policy-dir', join(userData, 'session-policy'));
  const { entries, unparsableLines } = parsePolicyLog(policyDir, since, until);
  if (unparsableLines > 0) throw new Error('Incomplete policy evidence');
  const policies = entries.filter(row => row.atMs >= since);
  const db = arg('loop-db', join(userData, 'loop-mode', 'loop-mode.db'));
  const items = readCheckerOutcomes(db, since, until);
  process.stdout.write(JSON.stringify({ since: new Date(since).toISOString(), until: new Date(until).toISOString(), measure: 'Latest checker verdict per item; pass / (pass + fail), with missing verdicts reported separately',
    limitations: ['No per-round history exists yet; this is not an all-round checker pass rate.', 'A week of comparable evidence and a settings migration are required before changing the trial default.',
      'An item with no checker verdict recorded in the window counts as unknown, including one decided before the queue kept verdict history (4 November 2026).',
      'A job from before the queue kept history (4 November 2026) is counted only when it was created inside the window.'],
    ...summarizeCheckerPassRates(items, policies, until) }, null, 2) + '\n');
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { main(); } catch { process.stderr.write('Read-only checker report unavailable; no trial conclusion can be drawn\n'); process.exitCode = 1; }
}
