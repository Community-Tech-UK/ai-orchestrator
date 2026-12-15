import type { SqliteDriver } from '../db/sqlite-driver';

export interface LocalAiFallbackSpend {
  knownCostUsd: number;
  estimatedCostUsd: number;
  unknownReservations: number;
}

export interface LocalAiFallbackSpendQuery {
  since: number;
  until: number;
  targetId?: string;
  incidentId?: string;
  reservationsOnly?: boolean;
  excludeEventId?: string;
}

/**
 * A reservation that never completed counts only within 24 hours of its
 * creation, whatever cost it carries. Older ones are bookkeeping for calls that
 * were never sent or never reported back, and no paid call is still waiting to
 * be charged a day later. Step 7 (A0-H) bounded only the ones with no cost at
 * five cents each (13,124 on one real machine, $656 against a $2 limit). The
 * ones that carry an estimate piled up the same way: a title or compression
 * call is reserved and then answered another way, so 17,431 of them (about
 * $2.00 from September to 14 December 2026) reached the $2 limit on their own
 * and refused every paid helper call, session names included, every day after.
 * Completed rows are never age-bounded, and an unknown cost inside the bound
 * still counts at the unknown-cost rate rather than as zero.
 */
const OPEN_RESERVATION_FRESH_MS = 24 * 60 * 60 * 1000;

export function getLocalAiFallbackSpend(
  db: SqliteDriver,
  query: LocalAiFallbackSpendQuery,
): LocalAiFallbackSpend {
  const openSince = query.until - OPEN_RESERVATION_FRESH_MS;
  const conditions = [
    "disposition IN ('allowed', 'pending-confirmation')",
  ];
  const params: unknown[] = [];
  if (query.reservationsOnly) {
    conditions.push('completed_at IS NULL', 'created_at >= ?', 'created_at <= ?');
    params.push(openSince, query.until);
  } else {
    conditions.push(`(
      (completed_at IS NOT NULL AND completed_at >= ? AND completed_at <= ?)
      OR (completed_at IS NULL AND created_at >= ? AND created_at <= ?)
    )`);
    params.push(query.since, query.until, openSince, query.until);
  }
  if (query.targetId) {
    conditions.push('target_id = ?');
    params.push(query.targetId);
  }
  if (query.incidentId) {
    conditions.push('incident_id = ?');
    params.push(query.incidentId);
  }
  if (query.excludeEventId) {
    conditions.push('id <> ?');
    params.push(query.excludeEventId);
  }
  const row = db.prepareCached(`
    SELECT
      COALESCE(SUM(known_cost_usd), 0) AS known_cost_usd,
      COALESCE(SUM(CASE WHEN known_cost_usd IS NULL THEN estimated_cost_usd ELSE 0 END), 0)
        AS estimated_cost_usd,
      COALESCE(SUM(CASE
        WHEN known_cost_usd IS NULL AND estimated_cost_usd IS NULL THEN 1 ELSE 0
      END), 0) AS unknown_reservations
    FROM local_ai_routing_events
    WHERE ${conditions.join(' AND ')}
  `).get<{
    known_cost_usd: number;
    estimated_cost_usd: number;
    unknown_reservations: number;
  }>(...params);
  return {
    knownCostUsd: row?.known_cost_usd ?? 0,
    estimatedCostUsd: row?.estimated_cost_usd ?? 0,
    unknownReservations: row?.unknown_reservations ?? 0,
  };
}
