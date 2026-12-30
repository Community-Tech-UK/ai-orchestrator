import { AutomationResultSchema } from '@contracts/schemas/automation';
import type {
  Automation,
  AutomationAction,
  AutomationConfigSnapshot,
  AutomationConfiguredTrigger,
  AutomationDestination,
  AutomationRun,
  AutomationSchedule,
  AutomationTriggerSource,
} from '../../shared/types/automation.types';
import { migrateRetiredProviderSelection } from '../../shared/utils/retired-gemini-provider';
import { toWorkspaceId } from '../../shared/utils/workspace-key';
import { getLogger } from '../logging/logger';
import type { AutomationRow, AutomationRunRow } from './automation-store-records';

const logger = getLogger('AutomationStore');
/** Automations already logged as moved off the removed Gemini CLI, so a row read many times logs once. */
const loggedRetiredProviderAutomations = new Set<string>();

/**
 * A saved action, on an automation or a run's snapshot: one saved with the removed Gemini CLI reads as Antigravity.
 * Finished runs read the same way, so their updates still pass the renderer check and a retry built from one runs on
 * Antigravity. The conversation a finished run started keeps its own Gemini record.
 */
function readSavedAction(automationId: string, action: AutomationAction): AutomationAction {
  const next = migrateRetiredProviderSelection(action);
  if (next !== action && !loggedRetiredProviderAutomations.has(automationId)) {
    loggedRetiredProviderAutomations.add(automationId);
    logger.info('Automation saved with the removed Gemini CLI now uses Antigravity', { automationId });
  }
  return next;
}

type PersistedAutomationConfigSnapshot = Omit<AutomationConfigSnapshot, 'destination'> & {
  destination?: AutomationDestination;
};

export function stripAttachmentData(action: AutomationAction): AutomationAction {
  const { attachments, ...rest } = action;
  void attachments;
  return rest;
}

export function toSnapshot(automation: Automation): AutomationConfigSnapshot {
  return {
    name: automation.name,
    schedule: automation.schedule,
    trigger: automation.trigger,
    missedRunPolicy: automation.missedRunPolicy,
    concurrencyPolicy: automation.concurrencyPolicy,
    destination: automation.destination,
    action: automation.action,
    hidden: automation.hidden === true ? true : undefined,
  };
}

export function normalizeDestination(destination?: AutomationDestination | null): AutomationDestination {
  if (!destination || destination.kind === 'newInstance') {
    return { kind: 'newInstance' };
  }

  const normalized: Extract<AutomationDestination, { kind: 'thread' }> = {
    kind: 'thread',
    instanceId: destination.instanceId,
    reviveIfArchived: destination.reviveIfArchived ?? true,
  };
  if (destination.sessionId !== undefined) {
    normalized.sessionId = destination.sessionId;
  }
  if (destination.historyEntryId !== undefined) {
    normalized.historyEntryId = destination.historyEntryId;
  }
  return normalized;
}

export function normalizeSnapshot(snapshot: PersistedAutomationConfigSnapshot): AutomationConfigSnapshot {
  const trigger = normalizeConfiguredTrigger(snapshot.trigger);
  return {
    ...snapshot,
    action: withMailLimit(snapshot.action, trigger),
    trigger,
    destination: normalizeDestination(snapshot.destination),
  };
}

export function normalizeConfiguredTrigger(
  trigger: AutomationConfiguredTrigger | undefined,
): AutomationConfiguredTrigger {
  if (!trigger) return { kind: 'schedule' };
  switch (trigger.kind) {
    case 'schedule': return { kind: 'schedule' };
    case 'webhook': return { kind: 'webhook', routeId: trigger.routeId, filters: trigger.filters ?? [] };
    case 'mail': return { kind: 'mail', watchId: trigger.watchId };
    // Reading an unknown trigger as any other kind could start the job from the wrong place.
    default: return { kind: 'unsupported' };
  }
}

/** The read-only limit follows the trigger, so nothing an edit sends can add or drop it. */
function withMailLimit(action: AutomationAction, trigger: AutomationConfiguredTrigger): AutomationAction {
  const { mailTriage, ...rest } = action;
  void mailTriage;
  return trigger.kind === 'mail' ? { ...rest, mailTriage: true } : rest;
}

export function mapAutomationRow(row: AutomationRow, destination: AutomationDestination): Automation {
  const trigger = normalizeConfiguredTrigger(JSON.parse(row.trigger_json) as AutomationConfiguredTrigger);
  const action = withMailLimit(readSavedAction(row.id, JSON.parse(row.action_json) as AutomationAction), trigger);
  return {
    id: row.id,
    name: row.name,
    description: row.description ?? undefined,
    enabled: row.enabled === 1,
    active: row.active === 1,
    // Fall back to deriving from the action for rows read before migration 034
    // backfilled the column (defensive — backfill makes this rare).
    workspaceId: row.workspace_id ?? toWorkspaceId(action.workingDirectory),
    schedule: JSON.parse(row.schedule_json) as AutomationSchedule,
    trigger,
    missedRunPolicy: row.missed_run_policy,
    concurrencyPolicy: row.concurrency_policy,
    destination,
    action,
    nextFireAt: row.next_fire_at,
    lastFiredAt: row.last_fired_at,
    lastRunId: row.last_run_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    unreadRunCount: row.unread_run_count ?? 0,
    consecutiveFailures: row.consecutive_failures ?? 0,
    lastFailureAt: row.last_failure_at ?? null,
    lastFailureReason: row.last_failure_reason ?? null,
    failureGraceStartedAt: row.failure_grace_started_at ?? null,
    // Rows read before migration 044 have no column and read as visible.
    hidden: row.hidden === 1,
  };
}

function readRunSnapshot(row: AutomationRunRow): AutomationConfigSnapshot | null {
  if (!row.config_snapshot_json) return null;
  const snapshot = normalizeSnapshot(JSON.parse(row.config_snapshot_json) as PersistedAutomationConfigSnapshot);
  return { ...snapshot, action: readSavedAction(row.automation_id, snapshot.action) };
}

export function mapRunRow(row: AutomationRunRow): AutomationRun {
  return {
    nextRetryAt: row.next_retry_at ?? null,
    id: row.id,
    automationId: row.automation_id,
    processedTokens: row.processed_tokens ?? 0,
    result: row.result_json ? AutomationResultSchema.parse(JSON.parse(row.result_json)) : null,
    status: row.status,
    outcome: row.outcome ?? null,
    trigger: row.trigger,
    scheduledAt: row.scheduled_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    instanceId: row.instance_id,
    threadPromptDelivered: row.thread_prompt_delivered == null ? null : row.thread_prompt_delivered === 1,
    loopRunId: row.loop_run_id,
    error: row.error,
    outputSummary: row.output_summary,
    outputFullRef: row.output_full_ref,
    idempotencyKey: row.idempotency_key,
    triggerSource: row.trigger_source_json
      ? JSON.parse(row.trigger_source_json) as AutomationTriggerSource
      : null,
    deliveryMode: row.delivery_mode ?? 'notify',
    seenAt: row.seen_at,
    configSnapshot: readRunSnapshot(row),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    attempt: row.attempt ?? 1,
    maxAttempts: row.max_attempts ?? 1,
  };
}
