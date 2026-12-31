/** How a stored queue job row reads back as a `PlanQueueItem`. Split out of the store, unchanged. */

import { getLogger } from '../logging/logger';
import { PlanQueueRoundActivitySchema } from '@contracts/schemas/plan-queue';
import type { PlanQueueItemState, PlanQueueParkReason, PlanQueueQuestion, PlanQueueSourceKind, PlanQueueVerdict, PlanQueueWorkerReport } from '@contracts/schemas/plan-queue';
import type { PlanQueueAutoState, PlanQueueItem, PlanQueueRemoteJob, PlanQueueUsageMove } from './plan-queue.types';

export interface ItemRow {
  section: number | null;
  close_it: number;
  usage_move_json?: string | null;
  auto_json?: string | null;
  planning_note: string | null;
  unpriced_tokens: number;
  round_activity_json: string | null;
  held_at: number | null;
  pending_instruction: string | null;
  tokens: number; cost_usd: number; exact_cost_usd: number;
  id: string;
  run_id: string;
  document_path: string;
  source_kind: string | null;
  sort_key: string | null;
  state: string;
  round: number;
  errored_rounds: number;
  landing_refusals: number;
  branch_name: string | null;
  worktree_path: string | null;
  base_commit: string | null;
  checkpoint_commit: string | null;
  verified_main_commit: string | null;
  landed_commit: string | null;
  worker_instance_id: string | null;
  verifier_instance_id: string | null;
  worker_provider: string | null;
  worker_model: string | null;
  stepped_up_at: number | null;
  worker_session_json: string | null;
  livetest_port: number | null;
  base_conflicts: number;
  landing_wait_since: number | null;
  landing_wait_paths: string | null;
  landing_automatic: number;
  land_anyway_json?: string | null;
  discarded_at: number | null;
  discarded_by: string | null;
  discard_ref_expires_at: number | null;
  worker_report_json: string | null;
  remote_json: string | null;
  question_json: string | null;
  answer: string | null;
  park_reason: string | null;
  detail: string | null;
  verdict_json: string | null;
  created_at: number;
  updated_at: number;
}

const invalidRemoteJobs = new Set<string>();
/** A damaged record reads as a job that runs here, which is where its last saved work is. */
function readRemoteJob(row: ItemRow): { remote?: PlanQueueRemoteJob } {
  if (!row.remote_json) return {};
  try {
    const parsed = JSON.parse(row.remote_json) as Partial<PlanQueueRemoteJob>;
    if (typeof parsed.nodeId === 'string' && typeof parsed.label === 'string' && typeof parsed.branch === 'string') {
      const leftOut = Array.isArray(parsed.leftOut) && parsed.leftOut.every(file => typeof file === 'string') ? parsed.leftOut : undefined;
      return { remote: { ...(leftOut ? { leftOut } : {}), ...(parsed.launchPending ? { launchPending: true } : {}), ...(parsed.returned === undefined ? {} : { returned: parsed.returned === true }), nodeId: parsed.nodeId, label: parsed.label, branch: parsed.branch, lastExchangedCommit: parsed.lastExchangedCommit ?? null,
        turnStartCommit: parsed.turnStartCommit ?? null, turnId: parsed.turnId ?? null, ...(parsed.instanceId ? { instanceId: parsed.instanceId } : {}), ...(typeof parsed.sessionId === 'string' ? { sessionId: parsed.sessionId } : {}), ...(parsed.awaySince ? { awaySince: parsed.awaySince } : {}) } };
    }
  } catch { /* handled below */ }
  if (!invalidRemoteJobs.has(row.id)) {
    invalidRemoteJobs.add(row.id);
    getLogger('PlanQueueStore').warn('Invalid remote job record', { itemId: row.id });
  }
  return {};
}

const invalidWorkerSessions = new Set<string>();
const invalidRoundActivity = new Set<string>();
const roundActivitySchema = PlanQueueRoundActivitySchema.array().max(100);
/** A damaged measurement must not break every queue read; it simply counts as no activity. */
function readRoundActivity(row: ItemRow): NonNullable<PlanQueueItem['roundActivity']> {
  if (!row.round_activity_json) return [];
  try { return roundActivitySchema.parse(JSON.parse(row.round_activity_json)); }
  catch {
    if (!invalidRoundActivity.has(row.id)) {
      invalidRoundActivity.add(row.id);
      getLogger('PlanQueueStore').warn('Invalid round activity record', { itemId: row.id });
    }
    return [];
  }
}

function readWorkerSession(row: ItemRow): PlanQueueItem['workerSession'] {
  if (!row.worker_session_json) return undefined;
  try {
    const value = JSON.parse(row.worker_session_json) as Record<string, unknown> | null;
    if (!value || typeof value['provider'] !== 'string' || typeof value['providerSessionId'] !== 'string'
      || typeof value['workingDirectory'] !== 'string' || typeof value['recordedAt'] !== 'number'
      || !(value['model'] === null || typeof value['model'] === 'string')
      || !(value['accountProfileId'] === null || typeof value['accountProfileId'] === 'string')) throw new Error('Invalid worker session shape');
    return value as unknown as PlanQueueItem['workerSession'];
  }
  catch {
    if (!invalidWorkerSessions.has(row.id)) {
      invalidWorkerSessions.add(row.id);
      getLogger('PlanQueueStore').warn('Invalid worker session record', { itemId: row.id });
    }
    return undefined;
  }
}

export function rowToItem(row: ItemRow): PlanQueueItem {
  return {
    ...(row.section === null || row.section === undefined ? {} : { section: row.section }),
    ...(row.planning_note ? { planningNote: row.planning_note } : {}),
    ...(row.close_it ? { closeIt: true } : {}),
    ...(row.usage_move_json ? { usageMove: JSON.parse(row.usage_move_json) as PlanQueueUsageMove } : {}),
    ...(row.auto_json ? { autoRetries: JSON.parse(row.auto_json) as PlanQueueAutoState } : {}),
    roundActivity: readRoundActivity(row),
    ...(row.tokens || row.cost_usd || row.exact_cost_usd ? { spend: { tokens: row.tokens, costUsd: row.cost_usd, exactUsd: row.exact_cost_usd, ...(row.unpriced_tokens ? { unpricedTokens: row.unpriced_tokens } : {}) } } : {}),
    workerSession: readWorkerSession(row),
    ...(row.livetest_port === null || row.livetest_port === undefined ? {} : { livetestPort: row.livetest_port }),
    id: row.id,
    runId: row.run_id,
    sourceRef: row.document_path,
    sourceKind: (row.source_kind ?? 'markdown') as PlanQueueSourceKind,
    sortKey: row.sort_key ?? '',
    heldAt: row.held_at ?? null,
    pendingInstruction: row.pending_instruction ?? null,
    state: row.state as PlanQueueItemState,
    round: row.round,
    erroredRounds: row.errored_rounds,
    landingRefusals: row.landing_refusals,
    baseConflicts: row.base_conflicts ?? 0,
    ...(row.landing_wait_since === null || row.landing_wait_since === undefined ? {} : { landingWaitSince: row.landing_wait_since }),
    ...(row.landing_wait_paths ? { landingWaitPaths: JSON.parse(row.landing_wait_paths) as string[] } : {}),
    ...(row.landing_automatic ? { landingAutomatic: true } : {}),
    ...(row.land_anyway_json ? { landAnyway: JSON.parse(row.land_anyway_json) as PlanQueueItem['landAnyway'] } : {}),
    ...(row.discarded_at ? { discardedAt: row.discarded_at, discardedBy: row.discarded_by } : {}),
    ...(row.discard_ref_expires_at ? { discardRefExpiresAt: row.discard_ref_expires_at } : {}),
    branchName: row.branch_name,
    worktreePath: row.worktree_path,
    baseCommit: row.base_commit,
    checkpointCommit: row.checkpoint_commit,
    verifiedMainCommit: row.verified_main_commit,
    landedCommit: row.landed_commit,
    workerInstanceId: row.worker_instance_id,
    verifierInstanceId: row.verifier_instance_id,
    ...(row.worker_provider ? { workerProvider: row.worker_provider } : {}),
    ...(row.worker_model ? { workerModel: row.worker_model } : {}),
    ...(row.stepped_up_at !== null && row.stepped_up_at !== undefined ? { steppedUpAt: row.stepped_up_at } : {}),
    question: row.question_json ? (JSON.parse(row.question_json) as PlanQueueQuestion) : null,
    answer: row.answer,
    parkReason: row.park_reason as PlanQueueParkReason | null,
    detail: row.detail,
    verdict: row.verdict_json ? (JSON.parse(row.verdict_json) as PlanQueueVerdict) : null,
    ...(row.worker_report_json ? { workerReport: JSON.parse(row.worker_report_json) as PlanQueueWorkerReport } : {}),
    ...readRemoteJob(row),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
