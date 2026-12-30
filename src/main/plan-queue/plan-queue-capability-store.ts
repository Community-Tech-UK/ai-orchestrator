import { createHash, randomUUID } from 'node:crypto';
import * as path from 'node:path';
import type { SqliteDriver } from '../db/sqlite-driver';
import type { PlanQueueAccountRules, PlanQueueCapabilityGap, PlanQueueCapabilityProbe, PlanQueueCapabilityState, PlanQueueRunConfig } from '@contracts/schemas/plan-queue';
import type { PlanQueueItem } from './plan-queue.types';

export interface CapabilityRepair {
  id: string;
  identityKey: string;
  repository: string;
  sourceRunId: string;
  state: PlanQueueCapabilityState;
  planPath: string;
  repairRunId: string | null;
  repairItemId: string | null;
  generation: number;
  gap: PlanQueueCapabilityGap;
  config: PlanQueueRunConfig;
  accountRules: PlanQueueAccountRules;
  detail: string;
  probe?: PlanQueueCapabilityProbe;
  probeCheckedCommit?: string;
  probeReceipt?: string;
  autoPaused?: boolean;
  /** After landing, an original check's rerun failed or rechecking it threw. Resuming the original job releases it. */
  heldForOwner?: boolean;
  operatorPaused?: boolean;
  /** What the repair's own job reported it still needs. Kept until its owner resumes or discards that job. */
  furtherPrerequisite?: string;
  /** The whole report behind `furtherPrerequisite`, already checked for secrets. Absent on older records, which need investigating: their text is no instruction. */
  prerequisite?: { itemId: string; reportedAt: number; gap: PlanQueueCapabilityGap };
  /** Another repair's corrective run that builds this one's prerequisite too, so the same thing is not built twice. */
  sharedCorrectiveRunId?: string;
  /** Corrective runs that already had their one resume of this repair. */
  usedCorrectiveRuns?: string[];
  /** The repair is being resumed because this corrective run landed; `move` is its job's last move beforehand. */
  correctiveResume?: { runId: string; move: string | null };
  /** The repository's owner queued this repair's plan in their own run; the repair record follows that run but never controls it. */
  ownerRun?: boolean;
  /** Cancelled, and Sort out has since asked for it to be built: the next report of the same gap starts a fresh repair. */
  reopenOnReport?: boolean;
  createdAt: number;
  updatedAt: number;
}
export interface CapabilityOrigin {
  repairId: string;
  itemId: string;
  checkKey: string;
  check: string;
  /** `retrying`: run again on the merged repair. `rechecking`: run again because the job was resumed before its repair merged. */
  state: 'waiting' | 'rechecking' | 'retrying' | 'passed' | 'withdrawn';
  gap: PlanQueueCapabilityGap;
  verification?: { checkpoint: string; evidence: string };
  /** Durable handoff written before resuming the original item. */
  retryIntent?: boolean;
  reportedBy: { instanceId: string; role: 'triage' | 'worker' | 'verifier'; round: number; at: number };
}
/** False when the repair had been cancelled before then. The queue cancels it only after its own job is discarded or skipped. */
export const wasLiveAt = (repair: CapabilityRepair, at: number): boolean => repair.state !== 'cancelled' || repair.updatedAt >= at;
export const REPAIR_NEEDS_AUTHORITY = 'The owning session must explicitly authorise repairs in this repository. Cross-project work requires its owner’s handoff.';
export const FAILED_RERUN = 'The repaired control did not satisfy the original check.';
/** Held after landing until its owner resumes the original job (records saved before the flag carry only the wording). */
export const heldForOwner = (repair: CapabilityRepair): boolean =>
  repair.heldForOwner === true || (repair.state === 'waiting' && repair.detail.startsWith(FAILED_RERUN));
/** The owner's item for this repair already landed: pausing or cancelling the owner's run afterwards does not undo it. */
export const landedInOwnerRun = (repair: CapabilityRepair, repairItemState: string | undefined): boolean =>
  repair.ownerRun === true && repairItemState === 'landed';
/**
 * The job was set aside after its checker proved this check and passed it, so it no longer needs the repair. Its checkpoint
 * can be newer than the proof: landing merges the base branch in first.
 */
export const onlyMergeLeft = (origin: CapabilityOrigin, item: PlanQueueItem): boolean => !!origin.verification && item.state === 'parked' && item.verdict?.verdict === 'PASS'
  && (item.parkReason === 'land-blocked' || item.parkReason === 'merge-conflict' || item.parkReason === 'undoes-direct-change');
interface AttachInput {
  repository: string;
  sourceRunId: string;
  itemId: string;
  gap: PlanQueueCapabilityGap;
  config: PlanQueueRunConfig;
  accountRules: PlanQueueAccountRules;
  planDirectory: string;
  reportedBy: CapabilityOrigin['reportedBy'];
}
const digest = (text: string): string => createHash('sha256').update(text).digest('hex');
const read = (row: { record_json: string } | undefined): CapabilityRepair | undefined => row ? JSON.parse(row.record_json) as CapabilityRepair : undefined;
const authority = (config: PlanQueueRunConfig, rules: PlanQueueAccountRules): string => JSON.stringify([
  config.routing, config.startingSessionRoute, config.keepOnThisMac, rules,
  config.baseBranch, config.maxRounds, config.verifierGates, config.postMergeGate,
  config.capabilityRepairExcludedProviders,
]);

export class PlanQueueCapabilityStore {
  /** Told of every repair whose state, or whose checks' state, was written. */
  onChanged?: (repairId: string) => void;

  constructor(private readonly db: SqliteDriver, private readonly now: () => number = Date.now) {}

  get(id: string): CapabilityRepair | undefined {
    return read(this.db.prepare('SELECT record_json FROM plan_queue_capability_repairs WHERE id = ?').get<{ record_json: string }>(id));
  }

  forRepairItem(itemId: string): CapabilityRepair | undefined {
    return read(this.db.prepare('SELECT record_json FROM plan_queue_capability_repairs WHERE repair_item_id = ?').get<{ record_json: string }>(itemId));
  }

  list(): CapabilityRepair[] {
    return this.db.prepare("SELECT record_json FROM plan_queue_capability_repairs WHERE state NOT IN ('resolved', 'cancelled') ORDER BY created_at, id")
      .all<{ record_json: string }>().map(row => read(row)!);
  }

  forOrigin(itemId: string): CapabilityRepair[] {
    return this.db.prepare(`SELECT r.record_json FROM plan_queue_capability_repairs r
      WHERE EXISTS (SELECT 1 FROM plan_queue_capability_origins o WHERE o.repair_id = r.id AND o.item_id = ?)`)
      .all<{ record_json: string }>(itemId).map(row => read(row)!);
  }

  origins(repairId: string): CapabilityOrigin[] { return this.originsOf([repairId]); }

  private originsOf(repairIds: readonly string[]): CapabilityOrigin[] {
    return this.db.prepare(`SELECT repair_id AS repairId, item_id AS itemId, check_key AS checkKey,
      check_name AS "check", state, evidence_json FROM plan_queue_capability_origins WHERE repair_id IN (SELECT value FROM json_each(?))
      ORDER BY created_at, item_id, check_key`)
      .all<Omit<CapabilityOrigin, 'gap'> & { evidence_json: string }>(JSON.stringify(repairIds))
      .map(({ evidence_json, ...row }) => ({ ...row, ...JSON.parse(evidence_json) as Pick<CapabilityOrigin, 'gap' | 'verification' | 'reportedBy' | 'retryIntent'> }));
  }

  /** Every repair these jobs wait on or once waited on, and every repair one of them is the job of, oldest first, in two reads. */
  linkedTo(itemIds: readonly string[]): { repair: CapabilityRepair; origins: CapabilityOrigin[] }[] {
    const wanted = JSON.stringify(itemIds);
    const repairs = this.db.prepare(`SELECT record_json FROM plan_queue_capability_repairs WHERE repair_item_id IN (SELECT value FROM json_each(?))
      OR id IN (SELECT repair_id FROM plan_queue_capability_origins WHERE item_id IN (SELECT value FROM json_each(?))) ORDER BY created_at, id`)
      .all<{ record_json: string }>(wanted, wanted).map(row => read(row)!);
    const origins = this.originsOf(repairs.map(repair => repair.id));
    return repairs.map(repair => ({ repair, origins: origins.filter(origin => origin.repairId === repair.id) }));
  }

  /** Every job these repairs concern: those that wait on them, and the repairs' own. */
  jobsOf(repairIds: readonly string[]): string[] {
    const wanted = JSON.stringify(repairIds);
    return repairIds.length ? this.db.prepare(`SELECT item_id AS id FROM plan_queue_capability_origins WHERE repair_id IN (SELECT value FROM json_each(?))
      UNION SELECT repair_item_id FROM plan_queue_capability_repairs WHERE repair_item_id IS NOT NULL AND id IN (SELECT value FROM json_each(?))`)
      .all<{ id: string }>(wanted, wanted).map(row => row.id) : [];
  }

  attach(input: AttachInput): CapabilityRepair {
    const identityKey = digest(JSON.stringify([input.repository, input.gap.capabilityKey, input.gap.platform, input.gap.provider, input.gap.repairRepository ?? input.repository]));
    return this.db.transaction(() => {
      // A cancelled request stays cancelled; a repeated tool report is not an explicit resume. Sort out is one: it marks
      // the cancelled repair, and the gap reported again starts a fresh repair. A job reporting again to a repair still
      // under way waits on it again, though its check was withdrawn when its run was cancelled.
      const latest = read(this.db.prepare(`SELECT record_json FROM plan_queue_capability_repairs
        WHERE identity_key = ? ORDER BY created_at DESC, rowid DESC LIMIT 1`).get<{ record_json: string }>(identityKey));
      const open = latest && latest.state !== 'resolved' && !(latest.state === 'cancelled' && latest.reopenOnReport) ? latest : undefined;
      if (open && authority(open.config, open.accountRules) !== authority(input.config, input.accountRules)) {
        throw new Error('This capability already has a repair with different account or computer restrictions. Its owner must arrange the handoff; this run was not attached.');
      }
      if (open && open.gap.classification !== input.gap.classification) throw new Error('The existing repair has a different boundary classification. Its owner must resolve that evidence conflict.');
      const count = this.db.prepare('SELECT COUNT(*) AS count FROM plan_queue_capability_origins WHERE item_id = ?').get<{ count: number }>(input.itemId)!.count;
      const existing = open && this.origins(open.id).some(origin => origin.itemId === input.itemId && origin.checkKey === digest(input.gap.check.trim().toLowerCase()));
      if (count >= 32 && !existing) throw new Error('This item has reached its capability report limit (32).');
      let repair = open;
      if (!repair) {
        const id = randomUUID();
        repair = { id, identityKey, repository: input.repository, sourceRunId: input.sourceRunId,
          state: 'investigating', planPath: path.join(input.repository, input.planDirectory, `capability-${id}_plan.md`),
          repairRunId: null, repairItemId: null, generation: (latest?.generation ?? 0) + 1,
          gap: structuredClone(input.gap), config: structuredClone(input.config), accountRules: structuredClone(input.accountRules),
          detail: 'Investigating the missing test control.', createdAt: this.now(), updatedAt: this.now() };
        this.save(repair);
      }
      this.db.prepare(`INSERT INTO plan_queue_capability_origins
        (repair_id, item_id, check_key, check_name, state, evidence_json, created_at, updated_at)
        VALUES (?, ?, ?, ?, 'waiting', ?, ?, ?)
        ON CONFLICT(repair_id, item_id, check_key) DO UPDATE SET evidence_json = excluded.evidence_json, updated_at = excluded.updated_at,
          state = CASE WHEN plan_queue_capability_origins.state = 'withdrawn' AND ? = 1 THEN 'waiting' ELSE plan_queue_capability_origins.state END`)
        .run(repair.id, input.itemId, digest(input.gap.check.trim().toLowerCase()), input.gap.check,
          JSON.stringify({ gap: input.gap, reportedBy: input.reportedBy }), this.now(), this.now(), open && open.state !== 'cancelled' ? 1 : 0);
      return repair;
    })();
  }

  save(repair: CapabilityRepair): void {
    const saved = { ...repair, updatedAt: this.now() };
    this.db.prepare(`INSERT INTO plan_queue_capability_repairs
      (id, identity_key, repository, source_run_id, state, plan_path, repair_run_id, repair_item_id, record_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET state = excluded.state, repair_run_id = excluded.repair_run_id,
      repair_item_id = excluded.repair_item_id, record_json = excluded.record_json, updated_at = excluded.updated_at`)
      .run(saved.id, saved.identityKey, saved.repository, saved.sourceRunId, saved.state, saved.planPath,
        saved.repairRunId, saved.repairItemId, JSON.stringify(saved), saved.createdAt, saved.updatedAt);
    this.onChanged?.(saved.id);
  }

  setOriginState(origin: CapabilityOrigin, state: CapabilityOrigin['state']): void {
    this.db.prepare(`UPDATE plan_queue_capability_origins SET state = ?, updated_at = ?
      WHERE repair_id = ? AND item_id = ? AND check_key = ?`).run(state, this.now(), origin.repairId, origin.itemId, origin.checkKey);
    this.onChanged?.(origin.repairId);
  }

  recordRetryIntent(origin: CapabilityOrigin): void {
    this.db.prepare('UPDATE plan_queue_capability_origins SET evidence_json = ?, updated_at = ? WHERE repair_id = ? AND item_id = ? AND check_key = ?')
      .run(JSON.stringify({ gap: origin.gap, reportedBy: origin.reportedBy, verification: origin.verification, retryIntent: true }),
        this.now(), origin.repairId, origin.itemId, origin.checkKey);
  }

  recordCheck(origin: CapabilityOrigin, verification: NonNullable<CapabilityOrigin['verification']>): void {
    this.db.prepare('UPDATE plan_queue_capability_origins SET evidence_json = ?, updated_at = ? WHERE repair_id = ? AND item_id = ? AND check_key = ?')
      .run(JSON.stringify({ gap: origin.gap, reportedBy: origin.reportedBy, verification }), this.now(), origin.repairId, origin.itemId, origin.checkKey);
  }

  atomic<T>(work: () => T): T { return this.db.transaction(work)(); }
}
