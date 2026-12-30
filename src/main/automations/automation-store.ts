import { isDeepStrictEqual } from 'node:util';
import { readMonitorState, recordMonitorOutcome, dismissMonitorHint } from './automation-monitor';
import { noteRepeatedLimitHits, openNotes } from './automation-notes';
import { withFullModelEveryTenth } from './automation-model-move';
import { applyUpdateEffects, readActionJson } from './automation-update-effects';
import { interruptRunningJobs, RESTART_INTERRUPTION } from './automation-restart-retry';
import { withRunLimits } from './automation-run-policy';
import { EMAIL_START_REFUSED_PREFIX } from '../../shared/copy/automation-failure-copy';
import { assertMailTriggerKept, isMailRun, mailFireRefusal } from './automation-mail-rules';
import { readRunFacts, writeRunResult, markDeliveryStarted, addProcessedUsage, recordStopFailure } from './automation-run-facts';
import type { AutomationResult } from '@contracts/schemas/automation';
import type { SqliteDriver } from '../db/sqlite-driver';
import { AutomationPreCheckPolicySchema } from '@contracts/schemas/automation';
import { generateId } from '../../shared/utils/id-generator';
import { toWorkspaceId } from '../../shared/utils/workspace-key';
import type {
  Automation,
  AutomationDestination,
  AutomationNote,
  AutomationRun,
  AutomationRunStatus,
  AutomationTrigger,
  ClaimedAutomationRun,
  CreateAutomationInput,
  UpdateAutomationInput,
} from '../../shared/types/automation.types';
import { AutomationAttachmentService } from './automation-attachment-service';
import {
  mapAutomationRow,
  mapRunRow,
  normalizeConfiguredTrigger,
  normalizeDestination,
  stripAttachmentData,
  toSnapshot,
} from './automation-store-mappers';
import type {
  AutomationRow,
  AutomationRunRow,
  AutomationThreadDestinationRow,
  RunInsertExtras,
} from './automation-store-records';
import {
  clearPendingRetry as clearPendingRetryFields,
  insertPendingRetryRun as insertPendingRetryRunRecord,
  insertRetryRun as insertRetryRunRecord,
  listPendingRetries as listPendingRetryRecords,
  markPendingRetry as markPendingRetryFields,
  recordSkippedRun,
  type PendingRetryRecord,
} from './automation-store-retry-ops';
import { recordRunOutcomeRecord, type RecordedRunOutcome } from './automation-store-outcome-ops';
import { markThreadPromptAttemptRecord, markThreadPromptDeliveredRecord } from './automation-store-thread-delivery-ops';
import { cancelPendingRuns } from './automation-store-cancel-ops';
import type { AutomationRunDecisionOptions } from './automation-store-types';
import { listActiveAutomationRuns } from './automation-store-admission';
import { setAutomationRunPaused } from './automation-run-clock';
import { AUTOMATION_FAILURE_LIMIT } from '../../shared/automations/automation-failure-grace';
export type { PendingRetryRecord } from './automation-store-retry-ops';
export type { AutomationRunDecisionOptions } from './automation-store-types';

/**
 * Default number of consecutive failed runs after which an automation is
 * automatically disabled so it stops firing on every schedule tick. A
 * successful run (or re-enabling the automation) resets the counter.
 */
export const DEFAULT_MAX_CONSECUTIVE_FAILURES = AUTOMATION_FAILURE_LIMIT;

/** Every job column plus how many of its finished runs the user has not seen. */
const SELECT_WITH_UNREAD_COUNT = `SELECT a.*,
  (SELECT COUNT(*) FROM automation_runs r WHERE r.automation_id = a.id
    AND r.status IN ('succeeded', 'failed', 'skipped', 'cancelled', 'needs-attention') AND r.seen_at IS NULL) AS unread_run_count
  FROM automations a`;

type FireDecision =
  | { kind: 'missing'; reason: string }
  | { kind: 'skipped'; reason: string; run?: AutomationRun }
  | { kind: 'queued'; run: AutomationRun }
  | { kind: 'started'; run: AutomationRun };

export class AutomationStore {
  constructor(
    private readonly db: SqliteDriver,
    private readonly attachmentService = new AutomationAttachmentService(db),
    private readonly maxConsecutiveFailures = DEFAULT_MAX_CONSECUTIVE_FAILURES,
  ) {}

  async create(input: CreateAutomationInput, nextFireAt: number | null, now = Date.now()): Promise<Automation> {
    AutomationPreCheckPolicySchema.parse(input);
    const id = generateId();
    const prepared = await this.attachmentService.prepare(id, input.action.attachments, now);
    const schedule = input.schedule;
    const trigger = normalizeConfiguredTrigger(input.trigger);
    const missedRunPolicy = input.missedRunPolicy ?? 'runOnce';
    const concurrencyPolicy = input.concurrencyPolicy ?? 'skip';
    const destination = normalizeDestination(input.destination);
    assertMailTriggerKept({ trigger, action: input.action, destination, concurrencyPolicy });

    const insert = this.db.transaction(() => {
      this.db.prepare(`
        INSERT INTO automations
           (id, name, description, enabled, active, workspace_id, schedule_type, schedule_json, trigger_json,
           missed_run_policy, concurrency_policy, action_json, next_fire_at,
           last_fired_at, last_run_id, created_at, updated_at, hidden)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?)
      `).run(
        id,
        input.name,
        input.description ?? null,
        input.enabled === false ? 0 : 1,
        1,
        toWorkspaceId(input.action.workingDirectory),
        schedule.type,
        JSON.stringify(schedule),
        JSON.stringify(trigger),
        missedRunPolicy,
        concurrencyPolicy,
        JSON.stringify(stripAttachmentData(withRunLimits(input.action, schedule))),
        nextFireAt,
        now,
        now,
        input.hidden === true ? 1 : 0,
      );
      this.writeDestination(id, destination);
      this.attachmentService.replacePrepared(id, prepared);
    });
    insert();

    const automation = await this.get(id);
    if (!automation) {
      throw new Error(`Automation ${id} was not created`);
    }
    return automation;
  }

  async update(
    id: string,
    updates: UpdateAutomationInput & { dismissModelHint?: boolean; decisionNote?: string },
    nextFireAt: number | null | undefined,
    now = Date.now(),
  ): Promise<Automation> {
    const existing = await this.get(id);
    if (!existing) {
      throw new Error(`Automation ${id} not found`);
    }

    const mergedAction = updates.action ? { ...existing.action, ...updates.action } : existing.action;
    AutomationPreCheckPolicySchema.parse({ action: mergedAction, schedule: updates.schedule ?? existing.schedule });
    const hasAttachmentUpdate = updates.action && Object.prototype.hasOwnProperty.call(updates.action, 'attachments');
    const prepared = hasAttachmentUpdate
      ? await this.attachmentService.prepare(id, mergedAction.attachments, now)
      : undefined;

    const schedule = updates.schedule ?? existing.schedule;
    const trigger = normalizeConfiguredTrigger(updates.trigger ?? existing.trigger);
    const setNextFireAt = nextFireAt !== undefined ? nextFireAt : existing.nextFireAt;
    const destination = updates.destination ? normalizeDestination(updates.destination) : existing.destination;
    assertMailTriggerKept({ trigger, action: mergedAction, destination, concurrencyPolicy: updates.concurrencyPolicy ?? existing.concurrencyPolicy }, existing.trigger);

    const write = this.db.transaction(() => {
      const previousActionJson = readActionJson(this.db, id);
      this.db.prepare(`
        UPDATE automations
        SET name = ?,
            description = ?,
            enabled = ?,
            active = ?,
            workspace_id = ?,
            schedule_type = ?,
            schedule_json = ?,
            trigger_json = ?,
            missed_run_policy = ?,
            concurrency_policy = ?,
            action_json = ?,
            next_fire_at = ?,
            updated_at = ?,
            hidden = ?
        WHERE id = ?
      `).run(
        updates.name ?? existing.name,
        updates.description ?? existing.description ?? null,
        (updates.enabled ?? existing.enabled) ? 1 : 0,
        (updates.active ?? existing.active) ? 1 : 0,
        toWorkspaceId(mergedAction.workingDirectory),
        schedule.type,
        JSON.stringify(schedule),
        JSON.stringify(trigger),
        updates.missedRunPolicy ?? existing.missedRunPolicy,
        updates.concurrencyPolicy ?? existing.concurrencyPolicy,
        JSON.stringify(stripAttachmentData(mergedAction)),
        setNextFireAt,
        now,
        (updates.hidden ?? existing.hidden) ? 1 : 0,
        id,
      );
      this.writeDestination(id, destination);
      if (updates.dismissModelHint) dismissMonitorHint(this.db, id);
      if ((updates.schedule && !isDeepStrictEqual(updates.schedule, existing.schedule)) || (updates.action && updates.action.prompt !== existing.action.prompt)) {
        this.db.prepare('DELETE FROM automation_monitor_state WHERE automation_id = ?').run(id);
      }
      applyUpdateEffects(this.db, { existing, updates, mergedAction, previousActionJson, now });
      if (prepared) {
        this.attachmentService.replacePrepared(id, prepared);
      }
      // Re-enabling a previously-disabled automation clears its failure streak so
      // an auto-disabled automation gets a clean slate when the operator turns it
      // back on.
      if (updates.enabled === true && !existing.enabled) {
        this.db.prepare(`
          UPDATE automations
          SET consecutive_failures = 0,
              last_failure_at = NULL,
              last_failure_reason = NULL,
              failure_grace_started_at = NULL
          WHERE id = ?
        `).run(id);
      }
    });
    write();

    const automation = await this.get(id);
    if (!automation) {
      throw new Error(`Automation ${id} disappeared during update`);
    }
    return automation;
  }

  async get(id: string): Promise<Automation | null> {
    const row = this.db.prepare(`${SELECT_WITH_UNREAD_COUNT} WHERE a.id = ?`).get<AutomationRow>(id);
    return row ? this.mapAutomation(row) : null;
  }

  async list(options: { limit?: number } = {}): Promise<Automation[]> {
    const limit = options.limit;
    if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 0)) {
      throw new RangeError('Automation list limit must be a non-negative integer');
    }
    const rows = this.db.prepare(`${SELECT_WITH_UNREAD_COUNT}
      ORDER BY active DESC, enabled DESC, next_fire_at IS NULL ASC, next_fire_at ASC, updated_at DESC
      ${limit === undefined ? '' : 'LIMIT ?'}
    `).all<AutomationRow>(...(limit === undefined ? [] : [limit]));

    const automations: Automation[] = [];
    for (const row of rows) {
      automations.push(await this.mapAutomation(row));
    }
    return automations;
  }

  listSchedulable(): Automation[] {
    const rows = this.db.prepare(`
      SELECT *
      FROM automations
      WHERE active = 1
        AND enabled = 1
        AND next_fire_at IS NOT NULL
        AND json_extract(trigger_json, '$.kind') = 'schedule'
    `).all<AutomationRow>();

    return rows.map((row) => this.mapAutomationSync(row));
  }

  async delete(id: string): Promise<{ runningInstanceIds: string[] }> {
    const runningRows = this.db.prepare(`
      SELECT instance_id
      FROM automation_runs
      WHERE automation_id = ?
        AND status = 'running'
        AND instance_id IS NOT NULL
    `).all<{ instance_id: string }>(id);
    this.db.prepare(`DELETE FROM automations WHERE id = ?`).run(id);
    return { runningInstanceIds: runningRows.map((row) => row.instance_id) };
  }

  decideAndInsertRun(
    automation: Automation | null,
    trigger: AutomationTrigger,
    fireTime: number,
    now = Date.now(),
    options: AutomationRunDecisionOptions = {},
  ): FireDecision {
    if (!automation) {
      return { kind: 'missing', reason: 'Automation no longer exists' };
    }

    const tx = this.db.transaction((): FireDecision => {
      const latest = this.getAutomationRow(automation.id);
      if (!latest) {
        return { kind: 'missing', reason: 'Automation no longer exists' };
      }
      const current = this.mapAutomationSync(latest);
      current.action = {
        ...current.action,
        attachments: automation.action.attachments,
        ...(options.promptOverride === undefined ? {} : { prompt: options.promptOverride }),
      };

      const refusal = mailFireRefusal(current.trigger, trigger, options.triggerSource);
      if (refusal && !isMailRun({ trigger, triggerSource: options.triggerSource })) return { kind: 'skipped', reason: refusal };
      if (!current.enabled || !current.active) {
        const run = this.insertRun(current, 'skipped', trigger, fireTime, now, {
          finishedAt: now,
          error: current.active ? 'Automation is disabled' : 'Automation is inactive',
          ...options,
        });
        this.advanceScheduleBaselineIfNeeded(current.id, run.id, trigger, fireTime);
        return { kind: 'skipped', reason: run.error ?? 'Automation skipped', run };
      }

      if (options.idempotencyKey) {
        const existing = this.findIdempotentRun(current.id, trigger, options.idempotencyKey);
        if (existing) {
          return { kind: 'skipped', reason: 'Automation trigger idempotency key already processed', run: this.mapRun(existing) };
        }
      }

      const skipReason = refusal ? `${EMAIL_START_REFUSED_PREFIX}${refusal}` : options.preflightSkipReason;
      if (skipReason) {
        const run = this.insertRun(current, 'skipped', trigger, fireTime, now, {
          finishedAt: now,
          error: skipReason,
          ...options,
        });
        this.advanceScheduleBaselineIfNeeded(current.id, run.id, trigger, fireTime);
        return { kind: 'skipped', reason: skipReason, run };
      }

      if (this.isScheduleTrigger(trigger) && current.lastFiredAt !== null && fireTime <= current.lastFiredAt) {
        return { kind: 'skipped', reason: 'Scheduled fire time was already processed' };
      }

      if (this.isScheduleTrigger(trigger) && this.findDedupeRun(current.id, fireTime)) {
        this.advanceScheduleBaselineIfNeeded(current.id, current.lastRunId, trigger, fireTime);
        return { kind: 'skipped', reason: 'Scheduled fire time already has a run' };
      }

      if (options.admissionHeld) {
        const run = this.insertRun(current, 'pending', trigger, fireTime, now, options);
        this.advanceScheduleBaselineIfNeeded(current.id, run.id, trigger, fireTime);
        return { kind: 'queued', run };
      }

      const running = this.db.prepare(`
        SELECT id
        FROM automation_runs
        WHERE automation_id = ?
          AND status IN ('running', 'pending')
        LIMIT 1
      `).get<{ id: string }>(current.id);

      if (running && current.concurrencyPolicy === 'skip') {
        const run = this.insertRun(current, 'skipped', trigger, fireTime, now, {
          finishedAt: now,
          error: 'Previous automation run is still active',
          ...options,
        });
        this.advanceScheduleBaselineIfNeeded(current.id, run.id, trigger, fireTime);
        return { kind: 'skipped', reason: run.error ?? 'Automation skipped', run };
      }

      if (running && current.concurrencyPolicy === 'queue') {
        const run = this.insertRun(current, 'pending', trigger, fireTime, now, options);
        this.advanceScheduleBaselineIfNeeded(current.id, run.id, trigger, fireTime);
        return { kind: 'queued', run };
      }

      const run = this.insertRun(current, 'running', trigger, fireTime, now, { startedAt: now, ...options });
      this.advanceScheduleBaselineIfNeeded(current.id, run.id, trigger, fireTime);
      return { kind: 'started', run };
    });

    return tx();
  }

  attachInstance(runId: string, instanceId: string | null, now = Date.now()): AutomationRun | null {
    this.db.prepare(`
      UPDATE automation_runs
      SET instance_id = ?, updated_at = ?
      WHERE id = ? AND status = 'running'
    `).run(instanceId, now, runId);
    return this.getRun(runId);
  }

  /** An attempted send is unknown until acknowledgement; never erase a confirmed delivery. */
  markThreadPromptAttempt(runId: string, instanceId: string, notDelivered = false, now = Date.now()): AutomationRun | null {
    return markThreadPromptAttemptRecord(this.db, runId, instanceId, notDelivered, now) ? this.getRun(runId) : null;
  }

  /** Preserve actual thread delivery even when redelivery follows a terminal skipped run. */
  markThreadPromptDelivered(runId: string, instanceId: string, now = Date.now()): AutomationRun | null {
    return markThreadPromptDeliveredRecord(this.db, runId, instanceId, now) ? this.getRun(runId) : null;
  }

  /** WS5: link the loop run a loop-action automation run spawned. */
  attachLoopRun(runId: string, loopRunId: string, now = Date.now()): AutomationRun | null {
    this.db.prepare(`
      UPDATE automation_runs
      SET loop_run_id = ?, updated_at = ?
      WHERE id = ? AND status = 'running'
    `).run(loopRunId, now, runId);
    return this.getRun(runId);
  }

  terminalizeRun(
    runId: string,
    status: Exclude<AutomationRunStatus, 'pending' | 'running'>,
    error?: string,
    outputSummary?: string,
    nowOrOptions: number | { now?: number; outputFullRef?: string; quietReply?: boolean; partial?: boolean } = Date.now(),
  ): AutomationRun | null {
    const now = typeof nowOrOptions === 'number' ? nowOrOptions : nowOrOptions.now ?? Date.now();
    const outputFullRef = typeof nowOrOptions === 'number' ? undefined : nowOrOptions.outputFullRef;
    const tx = this.db.transaction(() => {
      const row = this.getRunRow(runId);
      if (!row || !['pending', 'running'].includes(row.status)) {
        return row ? this.mapRun(row) : null;
      }

      this.db.prepare(`
        UPDATE automation_runs
        SET status = ?,
            finished_at = ?,
            error = ?,
            output_summary = ?,
            output_full_ref = COALESCE(?, output_full_ref),
            updated_at = ?
        WHERE id = ?
      `).run(status, now, error ?? null, outputSummary ?? null, outputFullRef ?? null, now, runId);

      const automation = this.getAutomationRow(row.automation_id);
      if (automation?.schedule_type === 'oneTime') {
        const active = status === 'succeeded' ? 0 : automation.active;
        this.db.prepare(`
          UPDATE automations
          SET active = ?, next_fire_at = NULL, updated_at = ?
          WHERE id = ?
        `).run(active, now, row.automation_id);
      }

      const terminal = this.getRun(runId);
      if (terminal) {
        const options = typeof nowOrOptions === 'number' ? {} : nowOrOptions;
        recordMonitorOutcome(this.db, terminal, now, { quietReply: options.quietReply === true, partial: options.partial === true });
      }
      return terminal;
    });
    return tx();
  }

  /**
   * Records the terminal execution outcome of an automation run for resilience
   * tracking.
   *
   * - `succeeded` → resets the consecutive-failure counter and clears the
   *   last-failure summary.
   * - `failed` → increments the consecutive-failure counter and records the
   *   failure summary; when the counter reaches `maxConsecutiveFailures` (and the
   *   automation is still enabled), a one-time automation is auto-disabled so it stops
   *   firing on every schedule tick. A repeating one enters a 14-day grace period
   *   instead (tried at most daily) and is auto-disabled when that ends.
   *
   * Non-execution statuses (skipped/cancelled/pending/running) are ignored so a
   * skipped concurrency collision never breaks the failure streak.
   */
  recordRunOutcome(
    automationId: string,
    status: AutomationRunStatus,
    reason: string | undefined,
    now = Date.now(),
  ): RecordedRunOutcome {
    return recordRunOutcomeRecord(
      {
        db: this.db,
        getAutomationRow: (id) => this.getAutomationRow(id),
        mapAutomationSync: (row) => this.mapAutomationSync(row),
      },
      automationId,
      status,
      reason,
      this.maxConsecutiveFailures,
      now,
    );
  }

  /** Stop or restart the run's time-limit clock; repeated calls are harmless. */
  setRunPaused(runId: string, paused: boolean, now = Date.now()): void { setAutomationRunPaused(this.db, runId, paused, now); }

  insertRetryRun(
    originalRun: AutomationRun,
    nextAttempt: number,
    maxAttempts: number,
    retryAt: number,
    now = Date.now(),
  ): AutomationRun | null {
    return insertRetryRunRecord(
      {
        db: this.db,
        getAutomationRow: (automationId) => this.getAutomationRow(automationId),
        mapAutomationSync: (row) => this.mapAutomationSync(row),
        insertRun: (automation, status, trigger, scheduledAt, runNow, extras) =>
          this.insertRun(automation, status, trigger, scheduledAt, runNow, extras),
      },
      originalRun,
      nextAttempt,
      maxAttempts,
      retryAt,
      now,
    );
  }

  claimNextPending(automationId?: string, now = Date.now(), admitted?: (run: AutomationRun) => boolean): ClaimedAutomationRun | null {
    const tx = this.db.transaction((): ClaimedAutomationRun | null => {
      const rows = this.db.prepare(`
        SELECT *
        FROM automation_runs
        WHERE status = 'pending'
          AND NOT EXISTS (SELECT 1 FROM automation_runs active_run WHERE active_run.automation_id = automation_runs.automation_id AND active_run.status = 'running')
          ${automationId ? 'AND automation_id = ?' : ''}
        ORDER BY scheduled_at ASC, created_at ASC
      `).all<AutomationRunRow>(...(automationId ? [automationId] : []));
      const row = rows.find(candidate => !admitted || admitted(this.mapRun(candidate)));
      if (!row) {
        return null;
      }

      const automationRow = this.getAutomationRow(row.automation_id);
      if (!automationRow) {
        return null;
      }

      this.db.prepare(`
        UPDATE automation_runs
        SET status = 'running',
            started_at = ?,
            output_summary = NULL,
            updated_at = ?
        WHERE id = ? AND status = 'pending'
      `).run(now, now, row.id);

      const claimed = this.getRun(row.id);
      if (!claimed?.configSnapshot) {
        return null;
      }

      return {
        run: claimed,
        automation: this.mapAutomationSync(automationRow),
        snapshot: claimed.configSnapshot,
      };
    });
    return tx();
  }

  /**
   * Why a pending run has not started yet (shown as its note), or null once nothing holds it. Only a pending run
   * has one: starting it clears the note. Returns the run when the note changed, otherwise null.
   */
  setPendingNote(runId: string, note: string | null, now = Date.now()): AutomationRun | null {
    const changed = this.db.prepare(`
      UPDATE automation_runs
      SET output_summary = ?, updated_at = ?
      WHERE id = ? AND status = 'pending' AND output_summary IS NOT ?
    `).run(note, now, runId, note).changes;
    return changed ? this.getRun(runId) : null;
  }

  /** Pending runs in the order `claimNextPending` considers them. */
  listPendingRuns(automationId?: string): AutomationRun[] {
    const rows = this.db.prepare(`
      SELECT * FROM automation_runs
      WHERE status = 'pending' ${automationId ? 'AND automation_id = ?' : ''}
      ORDER BY scheduled_at ASC, created_at ASC
    `).all<AutomationRunRow>(...(automationId ? [automationId] : []));
    return rows.map(row => this.mapRun(row));
  }

  cancelPending(automationId: string, now = Date.now()): AutomationRun[] {
    return cancelPendingRuns(this.db, automationId, now);
  }

  recordSkipped(
    automation: Automation,
    trigger: AutomationTrigger,
    fireTime: number,
    reason: string,
    now = Date.now(),
  ): AutomationRun {
    return recordSkippedRun(
      {
        db: this.db,
        isScheduleTrigger: (currentTrigger) => this.isScheduleTrigger(currentTrigger),
        findDedupeRun: (automationId, scheduledAt) => this.findDedupeRun(automationId, scheduledAt),
        advanceScheduleBaselineIfNeeded: (automationId, runId, currentTrigger, currentFireTime) =>
          this.advanceScheduleBaselineIfNeeded(automationId, runId, currentTrigger, currentFireTime),
        insertRun: (currentAutomation, status, currentTrigger, scheduledAt, runNow, extras) =>
          this.insertRun(currentAutomation, status, currentTrigger, scheduledAt, runNow, extras),
        mapRun: (row) => this.mapRun(row),
      },
      automation,
      trigger,
      fireTime,
      reason,
      now,
    );
  }

  listRuns(options: { automationId?: string; limit?: number } = {}): AutomationRun[] {
    const limit = options.limit ?? 100;
    const rows = options.automationId
      ? this.db.prepare(`
          SELECT r.*, f.result_json, f.processed_tokens FROM automation_runs r LEFT JOIN automation_run_facts f ON f.run_id = r.id
          WHERE r.automation_id = ?
          ORDER BY r.scheduled_at DESC, r.created_at DESC
          LIMIT ?
        `).all<AutomationRunRow>(options.automationId, limit)
      : this.db.prepare(`
          SELECT r.*, f.result_json, f.processed_tokens FROM automation_runs r LEFT JOIN automation_run_facts f ON f.run_id = r.id
          ORDER BY r.scheduled_at DESC, r.created_at DESC
          LIMIT ?
        `).all<AutomationRunRow>(limit);

    return rows.map((row) => this.mapRun(row));
  }

  listActiveRuns(): AutomationRun[] { return listActiveAutomationRuns(this.db); }

  /** One bounded result per requested automation, without per-item history queries. */
  listLatestRuns(automationIds: readonly string[]): Map<string, AutomationRun> {
    const ids = [...new Set(automationIds)];
    if (ids.length === 0) return new Map();
    const rows = this.db.prepare(`
      SELECT * FROM (
        SELECT r.*, f.result_json, f.processed_tokens, ROW_NUMBER() OVER (
          PARTITION BY automation_id
          ORDER BY scheduled_at DESC, created_at DESC, id DESC
        ) AS latest_rank
        FROM automation_runs r LEFT JOIN automation_run_facts f ON f.run_id = r.id
        WHERE automation_id IN (${ids.map(() => '?').join(', ')})
      ) WHERE latest_rank = 1
    `).all<AutomationRunRow>(...ids);
    return new Map(rows.map(row => [row.automation_id, this.mapRun(row)]));
  }

  addProcessedUsage(runId: string, instanceId: string, source: 'provider' | 'attributed', tokens: number): number { return addProcessedUsage(this.db, runId, instanceId, source, tokens); }
  recordStopFailure(runId: string): void { recordStopFailure(this.db, runId); }
  dismissModelHint(id: string): void { dismissMonitorHint(this.db, id); }
  /** Adds the "reached its token limit three times in a row" note when the job's newest runs call for it. */
  noteRepeatedLimitHits(automationId: string, limit: number, now = Date.now()): AutomationNote | null {
    return noteRepeatedLimitHits(this.db, automationId, limit, now);
  }
  recordResult(runId: string, result: AutomationResult): void { writeRunResult(this.db, runId, result); }
  getRunFacts(runId: string) { return readRunFacts(this.db, runId); }
  markDeliveryStarted(runId: string, now = Date.now()): boolean { return markDeliveryStarted(this.db, runId, now); }

  getRun(runId: string): AutomationRun | null {
    const row = this.getRunRow(runId);
    return row ? this.mapRun(row) : null;
  }

  getRunByInstance(instanceId: string): AutomationRun | null {
    const row = this.db.prepare(`
      SELECT *
      FROM automation_runs
      WHERE instance_id = ? AND status = 'running'
      ORDER BY started_at DESC
      LIMIT 1
    `).get<AutomationRunRow>(instanceId);
    return row ? this.mapRun(row) : null;
  }

  markSeen(params: { automationId?: string; runId?: string; all?: true }, now = Date.now()): void {
    if (params.all) {
      // Only terminal runs contribute to the unread badge. Leave pending/running
      // rows unseen so they can still notify when they finish.
      this.db.prepare(`
        UPDATE automation_runs
        SET seen_at = ?, updated_at = ?
        WHERE seen_at IS NULL
          AND status IN ('succeeded', 'failed', 'skipped', 'cancelled', 'needs-attention')
      `).run(now, now);
      return;
    }
    if (params.runId) {
      this.db.prepare(`UPDATE automation_runs SET seen_at = ?, updated_at = ? WHERE id = ?`)
        .run(now, now, params.runId);
      return;
    }
    if (params.automationId) {
      this.db.prepare(`
        UPDATE automation_runs
        SET seen_at = ?, updated_at = ?
        WHERE automation_id = ? AND seen_at IS NULL
      `).run(now, now, params.automationId);
    }
  }

  clearNextFireAt(automationId: string, now = Date.now()): void {
    this.db.prepare(`
      UPDATE automations
      SET next_fire_at = NULL, updated_at = ?
      WHERE id = ?
    `).run(now, automationId);
  }

  completeOneTime(automationId: string, now = Date.now()): void {
    this.db.prepare(`
      UPDATE automations
      SET active = 0,
          next_fire_at = NULL,
          updated_at = ?
      WHERE id = ?
        AND schedule_type = 'oneTime'
    `).run(now, automationId);
  }

  setNextFireAt(automationId: string, nextFireAt: number | null, now = Date.now()): void {
    this.db.prepare(`
      UPDATE automations
      SET next_fire_at = ?, updated_at = ?
      WHERE id = ?
    `).run(nextFireAt, now, automationId);
  }

  /**
   * WS5: running runs that spawned a LOOP survive an app restart — the loop
   * engine recovers its own runs, so the runner re-tracks these instead of
   * failing them. Everything else running at boot is genuinely orphaned.
   */
  listRunningLoopLinkedRuns(): AutomationRun[] {
    return this.db.prepare(`
      SELECT *
      FROM automation_runs
      WHERE status = 'running' AND loop_run_id IS NOT NULL
    `).all<AutomationRunRow>().map((row) => this.mapRun(row));
  }

  failRunningRuns(reason: string, now = Date.now(), excludeRunIds: readonly string[] = []): AutomationRun[] {
    return interruptRunningJobs({ db: this.db, mapRun: row => this.mapRun(row), mapAutomation: row => this.mapAutomationSync(row) },
      reason, now, excludeRunIds, reason === RESTART_INTERRUPTION);
  }

  markPendingRetry(
    runId: string,
    nextRetryAt: number,
    nextAttempt: number,
    maxAttempts: number,
  ): void {
    markPendingRetryFields(this.db, runId, nextRetryAt, nextAttempt, maxAttempts);
  }

  clearPendingRetry(runId: string): void {
    clearPendingRetryFields(this.db, runId);
  }

  listPendingRetries(): PendingRetryRecord[] {
    return listPendingRetryRecords(this.db);
  }

  insertPendingRetryRun(
    originalRun: AutomationRun,
    nextAttempt: number,
    maxAttempts: number,
    retryAt: number,
    now = Date.now(),
  ): AutomationRun | null {
    return insertPendingRetryRunRecord(
      {
        db: this.db,
        getAutomationRow: (automationId) => this.getAutomationRow(automationId),
        mapAutomationSync: (row) => this.mapAutomationSync(row),
        insertRun: (automation, status, trigger, scheduledAt, runNow, extras) =>
          this.insertRun(automation, status, trigger, scheduledAt, runNow, extras),
      },
      originalRun,
      nextAttempt,
      maxAttempts,
      retryAt,
      now,
    );
  }

  private insertRun(
    automation: Automation,
    status: AutomationRunStatus,
    trigger: AutomationTrigger,
    scheduledAt: number,
    now: number,
    extras: RunInsertExtras = {},
  ): AutomationRun {
    const id = generateId();
    const snapshot = withFullModelEveryTenth(this.db, toSnapshot(automation), automation.id,
      { trigger, status, attempt: extras.attempt ?? 1 });
    this.db.prepare(`
      INSERT INTO automation_runs
        (id, automation_id, status, trigger, scheduled_at, started_at, finished_at,
         instance_id, error, output_summary, output_full_ref, idempotency_key,
         trigger_source_json, delivery_mode, seen_at, config_snapshot_json,
         attempt, max_attempts, created_at, updated_at, thread_prompt_delivered)
      VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, NULL, NULL, ?, ?, ?, NULL, ?, ?, ?, ?, ?, NULL)
    `).run(
      id,
      automation.id,
      status,
      trigger,
      scheduledAt,
      extras.startedAt ?? null,
      extras.finishedAt ?? null,
      extras.error ?? null,
      extras.idempotencyKey ?? null,
      extras.triggerSource ? JSON.stringify(extras.triggerSource) : null,
      extras.deliveryMode ?? 'notify',
      JSON.stringify(snapshot),
      extras.attempt ?? 1,
      extras.maxAttempts ?? 1,
      now,
      now,
    );

    const run = this.getRun(id);
    if (!run) {
      throw new Error(`Automation run ${id} was not inserted`);
    }
    return run;
  }

  private advanceScheduleBaselineIfNeeded(
    automationId: string,
    runId: string | null | undefined,
    trigger: AutomationTrigger,
    fireTime: number,
  ): void {
    if (!this.isScheduleTrigger(trigger)) {
      if (runId) {
        this.db.prepare(`UPDATE automations SET last_run_id = ? WHERE id = ?`).run(runId, automationId);
      }
      return;
    }
    this.db.prepare(`
      UPDATE automations
      SET last_fired_at = CASE
            WHEN last_fired_at IS NULL OR last_fired_at < ? THEN ?
            ELSE last_fired_at
          END,
          last_run_id = COALESCE(?, last_run_id)
      WHERE id = ?
    `).run(fireTime, fireTime, runId ?? null, automationId);
  }

  private findDedupeRun(automationId: string, scheduledAt: number): AutomationRunRow | undefined {
    return this.db.prepare(`
      SELECT *
      FROM automation_runs
      WHERE automation_id = ? AND scheduled_at = ? AND trigger IN ('scheduled', 'catchUp')
      LIMIT 1
    `).get<AutomationRunRow>(automationId, scheduledAt);
  }

  private findIdempotentRun(automationId: string, trigger: AutomationTrigger, idempotencyKey: string): AutomationRunRow | undefined {
    return this.db.prepare(`
      SELECT *
      FROM automation_runs
      WHERE automation_id = ? AND trigger = ? AND idempotency_key = ?
      LIMIT 1
    `).get<AutomationRunRow>(automationId, trigger, idempotencyKey);
  }

  private isScheduleTrigger(trigger: AutomationTrigger): boolean {
    return trigger === 'scheduled' || trigger === 'catchUp';
  }

  private getAutomationRow(id: string): AutomationRow | undefined {
    return this.db.prepare(`SELECT * FROM automations WHERE id = ?`).get<AutomationRow>(id);
  }

  private getRunRow(id: string): AutomationRunRow | undefined {
    return this.db.prepare(`SELECT r.*, f.result_json, f.processed_tokens FROM automation_runs r LEFT JOIN automation_run_facts f ON f.run_id = r.id WHERE r.id = ?`).get<AutomationRunRow>(id);
  }

  private getDestination(automationId: string): AutomationDestination {
    const row = this.db.prepare(`
      SELECT *
      FROM automation_thread_destinations
      WHERE automation_id = ?
    `).get<AutomationThreadDestinationRow>(automationId);
    if (!row) {
      return { kind: 'newInstance' };
    }

    const destination: Extract<AutomationDestination, { kind: 'thread' }> = {
      kind: 'thread',
      instanceId: row.instance_id,
      reviveIfArchived: row.revive_if_archived === 1,
    };
    if (row.session_id) {
      destination.sessionId = row.session_id;
    }
    if (row.history_entry_id) {
      destination.historyEntryId = row.history_entry_id;
    }
    return destination;
  }

  private writeDestination(automationId: string, destination: AutomationDestination): void {
    const normalized = normalizeDestination(destination);
    if (normalized.kind === 'newInstance') {
      this.db.prepare(`
        DELETE FROM automation_thread_destinations
        WHERE automation_id = ?
      `).run(automationId);
      return;
    }

    this.db.prepare(`
      INSERT INTO automation_thread_destinations
        (automation_id, instance_id, session_id, history_entry_id, revive_if_archived)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(automation_id) DO UPDATE SET
        instance_id = excluded.instance_id,
        session_id = excluded.session_id,
        history_entry_id = excluded.history_entry_id,
        revive_if_archived = excluded.revive_if_archived
    `).run(
      automationId,
      normalized.instanceId,
      normalized.sessionId ?? null,
      normalized.historyEntryId ?? null,
      normalized.reviveIfArchived ? 1 : 0,
    );
  }

  private async mapAutomation(row: AutomationRow): Promise<Automation> {
    const automation = this.mapAutomationSync(row);
    automation.action = {
      ...automation.action,
      attachments: await this.attachmentService.listForAutomation(row.id),
    };
    return automation;
  }

  private mapAutomationSync(row: AutomationRow): Automation {
    const automation = { ...mapAutomationRow(row, this.getDestination(row.id)), monitorState: readMonitorState(this.db, row.id),
      notes: openNotes(this.db, row.id) };
    return automation;
  }

  private mapRun(row: AutomationRunRow): AutomationRun {
    return mapRunRow(row);
  }
}
