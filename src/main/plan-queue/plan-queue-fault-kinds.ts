/**
 * Kinds of fault: what Reviewers most often fail work for in one repository. The worker's advice, the Reviewer's
 * labels and the retirement rules all read these numbers, so they are worked out here only.
 *
 * Counted from the stored verdicts each time, never stored themselves. A finding counts when it is in a FAIL of a plan
 * or ticket run (live-check runs neither count nor receive advice), is a code finding rated critical or high, carries
 * a `fault`, was not already there before the change and is not a failed Harness check.
 */
import type { PlanQueueFinding } from '@contracts/schemas/plan-queue';
import type { SqliteDriver } from '../db/sqlite-driver';
import { normalizeProjectMemoryKey } from '../memory/project-memory-key';
import { planQueueFindingId } from './plan-queue-progress';

export const FAULT_WINDOW_DAYS = 30;
const DAY_MS = 24 * 60 * 60_000;
const CACHE_MS = 10 * 60_000;
const EXAMPLE_MAX_CHARS = 100;
/** How `PlanQueueVerification` words a failed Harness check, which no Reviewer found. */
const GATE_FAILURE_PREFIX = 'Harness\'s own gate run failed';

export interface FaultKind { fault: string; findings: number; jobs: number; example: string; lastSeenAt: number }
export interface FindingRow { itemId: string; round: number; at: number; verdict: string; findings: string; workspaceCwd: string }
export type FirstReview = 'passed' | 'failed';

type StoredFinding = PlanQueueFinding & { preExisting?: boolean };

// One cache for each database, so a count is only ever answered from the database that was asked.
let caches = new WeakMap<SqliteDriver, Map<string, { at: number; kinds: readonly FaultKind[] }>>();

/** One label for the ways a Reviewer may write it: its first three words, lower case, without punctuation. */
export function normalizeFault(raw: string | undefined): string | null {
  const words = raw?.toLowerCase().replace(/[^\p{L}\p{N} ]/gu, ' ').split(' ').filter(Boolean) ?? [];
  const fault = words.slice(0, 3).join(' ');
  return [...fault].length < 3 ? null : fault;
}

/** Matches a finding between rounds: its kind of fault and file, or its stored id when it names no kind. */
export function faultMatchKey(finding: Pick<PlanQueueFinding, 'fault' | 'summary' | 'file'>): string {
  const fault = normalizeFault(finding.fault);
  return fault ? `${fault}|${finding.file?.replace(/:\d+(?::\d+)?$/, '') || '-'}` : planQueueFindingId(finding);
}

/** Verdicts of plan and ticket runs since a time, in the order they were stored. */
export function readFindingRows(db: SqliteDriver, since: number): FindingRow[] {
  return db.prepare(`SELECT v.item_id AS itemId, v.round, v.at, v.verdict, v.findings_json AS findings, r.workspace_cwd AS workspaceCwd
    FROM plan_queue_verdicts v JOIN plan_queue_runs r ON r.id = v.run_id
    WHERE v.at >= ? AND r.kind IN ('plans', 'tickets') ORDER BY v.rowid`).all<FindingRow>(since);
}

/** The repository's kinds of fault in the window, most findings first, then newest. Kept for ten minutes. */
export function readFaultKinds(db: SqliteDriver, repoKey: string, now: number, days = FAULT_WINDOW_DAYS): readonly FaultKind[] {
  const cacheKey = `${days}|${repoKey}`;
  const cache = caches.get(db) ?? new Map<string, { at: number; kinds: readonly FaultKind[] }>();
  caches.set(db, cache);
  const cached = cache.get(cacheKey);
  if (cached && now >= cached.at && now - cached.at < CACHE_MS) return cached.kinds;
  const kinds = countFaultKinds(inRepository(readFindingRows(db, now - days * DAY_MS), repoKey));
  cache.set(cacheKey, { at: now, kinds });
  return kinds;
}

/**
 * Whether each job's first review passed, for jobs first reviewed since a time. The first review is the first stored
 * verdict, never the lowest round: rounds start again.
 */
export function readFirstReviews(db: SqliteDriver, repoKey: string, since: number): Map<string, FirstReview> {
  const rows = db.prepare(`SELECT v.item_id AS itemId, v.verdict, r.workspace_cwd AS workspaceCwd
    FROM plan_queue_verdicts v JOIN plan_queue_runs r ON r.id = v.run_id
    WHERE v.rowid IN (SELECT MIN(rowid) FROM plan_queue_verdicts GROUP BY item_id)
      AND v.at >= ? AND r.kind IN ('plans', 'tickets')`).all<Pick<FindingRow, 'itemId' | 'verdict' | 'workspaceCwd'>>(since);
  return new Map(inRepository(rows, repoKey).map(row => [row.itemId, row.verdict === 'PASS' ? 'passed' : 'failed']));
}

export function _resetFaultKindsForTesting(): void { caches = new WeakMap(); }

function inRepository<Row extends { workspaceCwd: string }>(rows: readonly Row[], repoKey: string): Row[] {
  // The key asks the filesystem, so each folder is looked up once.
  const keys = new Map<string, string>();
  return rows.filter(row => {
    const key = keys.get(row.workspaceCwd) ?? normalizeProjectMemoryKey(row.workspaceCwd);
    keys.set(row.workspaceCwd, key);
    return key === repoKey;
  });
}

function countedFault(finding: StoredFinding): string | null {
  const serious = finding.severity === 'critical' || finding.severity === 'high';
  if (!serious || (finding.kind ?? 'code') !== 'code' || finding.preExisting || finding.summary.startsWith(GATE_FAILURE_PREFIX)) return null;
  return normalizeFault(finding.fault);
}

/** `rows` are in stored order, so of two findings saved at the same time the later one is the example. */
function countFaultKinds(rows: readonly FindingRow[]): FaultKind[] {
  const kinds = new Map<string, { findings: number; jobs: Set<string>; example: string; lastSeenAt: number }>();
  for (const row of rows) {
    if (row.verdict !== 'FAIL') continue;
    for (const finding of JSON.parse(row.findings) as StoredFinding[]) {
      const fault = countedFault(finding);
      if (!fault) continue;
      const kind = kinds.get(fault) ?? { findings: 0, jobs: new Set<string>(), example: '', lastSeenAt: 0 };
      kinds.set(fault, kind);
      kind.findings += 1;
      kind.jobs.add(row.itemId);
      if (row.at >= kind.lastSeenAt) {
        // Cut by character: `slice` on the string can leave half of an emoji behind.
        kind.example = [...finding.summary].slice(0, EXAMPLE_MAX_CHARS).join('');
        kind.lastSeenAt = row.at;
      }
    }
  }
  return [...kinds].map(([fault, kind]) => ({ fault, findings: kind.findings, jobs: kind.jobs.size, example: kind.example, lastSeenAt: kind.lastSeenAt }))
    .sort((a, b) => b.findings - a.findings || b.lastSeenAt - a.lastSeenAt);
}
