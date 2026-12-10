/**
 * LT-707 cost history restoration as the running app performs it: the Costs
 * page card (through IPC) and `aio-mcp cost-history` (through the
 * orchestrator-tools RPC) both call these, so the two can never drift.
 */

import type {
  CostRestoreInspection,
  CostRestoreRollbackSummary,
  CostRestoreSummary,
} from '../../../shared/types/cost-history-restore.types';
import {
  inspectStoredCostEntriesA0Restore,
  restoreStoredCostEntriesA0Backup,
  rollbackCostEntriesA0Restore,
} from './cost-entries-a0-restore';
import { getCostTracker } from './cost-tracker';
import { getRLMDatabase } from '../../persistence/rlm-database';

export function inspectCostHistoryRestore(): CostRestoreInspection {
  return inspectStoredCostEntriesA0Restore(getRLMDatabase().getRawDb());
}

export function applyCostHistoryRestore(): CostRestoreSummary {
  const data = restoreStoredCostEntriesA0Backup(getRLMDatabase().getRawDb());
  // The restore rewrote stored rows directly: reload the tracker's cached
  // window (read-only — setDatabase would flush the stale cache over the
  // repair) so summaries, history and budgets serve the repaired values
  // immediately instead of after the next restart. Runs synchronously
  // after the restore so nothing can interleave between the two.
  getCostTracker().reloadFromDatabase();
  return data;
}

export function undoCostHistoryRestore(): CostRestoreRollbackSummary {
  const data = rollbackCostEntriesA0Restore(getRLMDatabase().getRawDb());
  getCostTracker().reloadFromDatabase();
  return data;
}
