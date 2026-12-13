import type { SqliteDriver } from '../db/sqlite-driver';
import type {
  Automation,
  AutomationRunStatus,
  AutomationSchedule,
} from '../../shared/types/automation.types';
import { estimateDailyRuns } from '../../shared/automations/automation-cadence';
import { AUTOMATION_FAILURE_GRACE_MS } from '../../shared/automations/automation-failure-grace';
import type { AutomationRow } from './automation-store-records';
import { isProviderLimitRunError } from '../../shared/copy/automation-failure-copy';
import { classifyAutomationRunFailure } from './automation-run-failure-class';
import { computeNextFireAt } from './automation-schedule';

const DAY_MS = 24 * 60 * 60 * 1000;

export interface RecordedRunOutcome {
  automation: Automation | null;
  autoDisabled: boolean;
  /** True only for the failure that started the job's grace period. */
  enteredGrace: boolean;
}

const NOT_RECORDED: RecordedRunOutcome = { automation: null, autoDisabled: false, enteredGrace: false };

export function recordRunOutcomeRecord(
  deps: {
    db: SqliteDriver;
    getAutomationRow: (automationId: string) => AutomationRow | undefined;
    mapAutomationSync: (row: AutomationRow) => Automation;
  },
  automationId: string,
  status: AutomationRunStatus,
  reason: string | undefined,
  maxConsecutiveFailures: number,
  now: number,
): RecordedRunOutcome {
  if (status !== 'succeeded' && status !== 'failed') {
    return NOT_RECORDED;
  }

  const tx = deps.db.transaction((): RecordedRunOutcome => {
    const row = deps.getAutomationRow(automationId);
    if (!row) {
      return NOT_RECORDED;
    }
    const wasInGrace = (row.failure_grace_started_at ?? null) !== null;

    if (status === 'succeeded') {
      deps.db.prepare(`
        UPDATE automations
        SET consecutive_failures = 0,
            last_failure_at = NULL,
            last_failure_reason = NULL,
            failure_grace_started_at = NULL,
            updated_at = ?
        WHERE id = ?
      `).run(now, automationId);
      if (wasInGrace) {
        // The retries were spaced out; the first success puts the job back on its own timing.
        setNextFireAtWhenScheduled(deps.db, automationId, computeNextFireAt(JSON.parse(row.schedule_json) as AutomationSchedule, now));
      }
    } else if (isProviderLimitRunError(reason) || classifyAutomationRunFailure(reason) === 'wait') {
      // A provider limit says nothing about the automation itself, so it records the
      // failure without growing the streak or tripping auto-disable.
      deps.db.prepare(`
        UPDATE automations
        SET last_failure_at = ?,
            last_failure_reason = ?,
            updated_at = ?
        WHERE id = ?
      `).run(now, reason ?? null, now, automationId);
    } else {
      const nextCount = (row.consecutive_failures ?? 0) + 1;
      const wasEnabled = row.enabled === 1;
      const limitReached = wasEnabled && maxConsecutiveFailures > 0 && nextCount >= maxConsecutiveFailures;
      const schedule = JSON.parse(row.schedule_json) as AutomationSchedule;
      // A repeating job gets a grace period at the limit; a one-time job has nothing to space out and stops at once.
      // Switching the job off also ends the grace, so the page stops saying it is still being tried.
      const graceStartedAt = row.failure_grace_started_at ?? null;
      const inGrace = limitReached && schedule.type === 'cron'
        && (graceStartedAt === null || now - graceStartedAt < AUTOMATION_FAILURE_GRACE_MS);
      const shouldDisable = limitReached && !inGrace;
      deps.db.prepare(`
        UPDATE automations
        SET consecutive_failures = ?,
            last_failure_at = ?,
            last_failure_reason = ?,
            enabled = ?,
            failure_grace_started_at = ?,
            updated_at = ?
        WHERE id = ?
      `).run(
        nextCount, now, reason ?? null, shouldDisable ? 0 : row.enabled,
        inGrace ? (graceStartedAt ?? now) : null, now, automationId,
      );
      if (inGrace) {
        // At most one try a day for a job that runs more often; a job that runs less often keeps its own slot.
        const ownSlot = computeNextFireAt(schedule, now);
        const spaced = estimateDailyRuns(schedule, new Date(now)) > 1 ? Math.max(ownSlot ?? 0, now + DAY_MS) : ownSlot;
        setNextFireAtWhenScheduled(deps.db, automationId, spaced);
      }
      const updated = deps.getAutomationRow(automationId);
      return {
        automation: updated ? deps.mapAutomationSync(updated) : null,
        autoDisabled: shouldDisable,
        enteredGrace: inGrace && graceStartedAt === null,
      };
    }

    const updated = deps.getAutomationRow(automationId);
    return { automation: updated ? deps.mapAutomationSync(updated) : null, autoDisabled: false, enteredGrace: false };
  });
  return tx();
}

/** Moves a scheduled job's next run, but only while it is switched on and its timer is live. */
function setNextFireAtWhenScheduled(db: SqliteDriver, automationId: string, nextFireAt: number | null): void {
  db.prepare('UPDATE automations SET next_fire_at = ? WHERE id = ? AND enabled = 1 AND active = 1 AND next_fire_at IS NOT NULL').run(nextFireAt, automationId);
}
