/**
 * Settling the spare jobs that are `running`: read each against its run, copy the run and session ids to the row as soon
 * as they exist, record how it ended, and hand its automation back for deletion. This runs at the start of every pass and
 * at startup, never inside an event listener: the runner still uses the automation after it announces a run's end.
 *
 * Run and ticket text never reach a log line here, and the reasons stored are the run's own plain sentences.
 */
import { getLogger } from '../logging/logger';
import type { AutomationRun } from '../../shared/types/automation.types';
import { TIED_JOB_NOT_STARTED_REASON } from '../automations/automation-account-tied';
import type { SpareTimeTicketStore, SpareTimeTicketSummary } from './spare-time-ticket-store';
import type { SpareUsageAutomations, SpareUsageInstances } from './spare-usage-service-types';

const logger = getLogger('SpareUsageSettle');

/** A run that still has no session this long after it started is waiting on the network or a held start. */
export const NO_SESSION_WAIT_MS = 5 * 60 * 1000;
/** The one fixed reason such a run is stopped with. A run that ends with it puts its ticket back, no attempt counted. */
export const NO_SESSION_REASON = 'Stopped: the job did not get a session in five minutes';
export const JOB_VANISHED_REASON = 'The job disappeared before it finished.';
export const NO_ANSWER_TEXT = 'The job finished but wrote no answer.';
const REASON_MAX_CHARS = 300;

export interface SettleContext {
  store: SpareTimeTicketStore;
  automations: Pick<SpareUsageAutomations, 'get' | 'getRun' | 'runsOf' | 'stopRun'>;
  instances: Pick<SpareUsageInstances, 'get' | 'stop'>;
  readAnswer(run: AutomationRun): Promise<string | null>;
  now(): number;
  /** Deletes the automation, remembering it for another try when the delete fails. */
  removeAutomation(automationId: string): Promise<void>;
  /** A ticket's row changed. */
  changed(): void;
}

/** The run a row belongs to: by the stored run id, or the automation's only (newest) run when no id is stored yet. */
export function findRunOf(
  automations: Pick<SpareUsageAutomations, 'getRun' | 'runsOf'>,
  row: Pick<SpareTimeTicketSummary, 'runId' | 'automationId'>,
): AutomationRun | null {
  if (row.runId) return automations.getRun(row.runId);
  if (!row.automationId) return null;
  return automations.runsOf(row.automationId).reduce<AutomationRun | null>((newest, run) => (!newest || run.createdAt > newest.createdAt ? run : newest), null);
}

function plainReason(run: AutomationRun): string {
  const text = (run.error ?? '').replace(/\s+/g, ' ').trim();
  return (text || `The job ended without an answer (${run.status}).`).slice(0, REASON_MAX_CHARS);
}

/** Settles every `running` row. One row failing is logged by its error name and leaves the others alone. */
export async function settleRunningRows(ctx: SettleContext): Promise<void> {
  for (const row of ctx.store.runningRows()) {
    try {
      await settleRow(ctx, row);
    } catch (error) {
      logger.warn('A spare time job could not be settled; it is tried again next pass', { errorName: error instanceof Error ? error.name : 'unknown' });
    }
  }
}

async function settleRow(ctx: SettleContext, row: SpareTimeTicketSummary): Promise<void> {
  const now = ctx.now();
  const automation = row.automationId ? await ctx.automations.get(row.automationId) : null;
  const run = automation ? findRunOf(ctx.automations, row) : null;
  // A stored run or session id is the proof the job had begun.
  const hadStarted = row.runId !== null || row.instanceId !== null;

  if (!automation || (!run && hadStarted)) {
    // The job disappeared (its automation or its run was deleted): its session must not go on with no limits.
    const instanceId = row.instanceId;
    if (hadStarted) {
      if (instanceId && ctx.instances.get(instanceId)) await ctx.instances.stop(instanceId).catch(() => undefined);
      ctx.store.recordStoppedAttempt(row.linearId, JOB_VANISHED_REASON, now);
    } else {
      ctx.store.putBack(row.linearId, now);
    }
    if (automation && row.automationId) await ctx.removeAutomation(row.automationId);
    ctx.changed();
    return;
  }
  if (!run) {
    // The automation never got a run: nothing started, so the ticket goes back and the rules are judged again.
    ctx.store.putBack(row.linearId, now);
    await ctx.removeAutomation(automation.id);
    ctx.changed();
    return;
  }

  if (run.id !== row.runId || (run.instanceId && run.instanceId !== row.instanceId)) {
    ctx.store.recordRun(row.linearId, { runId: run.id, ...(run.instanceId ? { instanceId: run.instanceId } : {}) }, now);
  }
  if (run.status === 'pending') return;
  if (run.status === 'running') {
    const since = run.startedAt ?? row.startedAt ?? now;
    if (!run.instanceId && now - since >= NO_SESSION_WAIT_MS) ctx.automations.stopRun(run.id, NO_SESSION_REASON);
    return;
  }

  if (run.status === 'succeeded') {
    const answer = (await ctx.readAnswer(run).catch(() => null)) ?? run.outputSummary;
    ctx.store.recordResult(row.linearId, answer && answer.trim() ? answer : NO_ANSWER_TEXT, now);
  } else if (run.error === NO_SESSION_REASON || run.error === TIED_JOB_NOT_STARTED_REASON) {
    ctx.store.putBack(row.linearId, now);
  } else {
    ctx.store.recordStoppedAttempt(row.linearId, plainReason(run), now);
  }
  await ctx.removeAutomation(automation.id);
  ctx.changed();
}
