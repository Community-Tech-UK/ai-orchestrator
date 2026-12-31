import type { Automation, AutomationSchedule } from '../../shared/types/automation.types';
import type { SqliteDriver } from '../db/sqlite-driver';
import { MailRefusal } from '../mail-watch/mail-refusal';
import type { MailControlJobs } from '../mail-watch/mail-watch-control';
import { getAutomationEvents } from './automation-events';
import { mailJobProblem, mailReviewProblem } from './automation-mail-rules';
import { endMonitoring } from './automation-monitor';
import { readAutomationModelDefaults, resolveAutomationSpawnTarget } from './automation-model-defaults';
import { resolveOpenNotesOfKind } from './automation-notes';
import type { AutomationStore } from './automation-store';

/** A job always stores a schedule. This one is never used while an email starts the job. */
const UNUSED_SCHEDULE: AutomationSchedule = { type: 'cron', expression: '0 9 * * *', timezone: 'UTC' };

/** The columns that say when and how often a job runs. */
const TIMING = 'schedule_type, schedule_json, concurrency_policy, missed_run_policy';

/** A one-time job whose run was skipped or failed stays on without another run, so nothing would collect its emails. */
export function hasRunToCome(db: SqliteDriver, job: Pick<Automation, 'id' | 'nextFireAt'>): boolean {
  return job.nextFireAt !== null || db.prepare(`SELECT 1 AS found FROM automation_runs
    WHERE automation_id = ? AND (status IN ('pending', 'running') OR next_retry_at IS NOT NULL) LIMIT 1`).get(job.id) !== undefined;
}

/** The only way a job starts, or stops, being started by an email. Reached through `MailWatchControl` and nowhere else. */
export function createMailControlJobs(deps: { db(): SqliteDriver; store(): AutomationStore }): MailControlJobs {
  const write = (jobId: string, sql: string, ...params: unknown[]): void => {
    if (deps.db().prepare(`UPDATE automations SET ${sql}, next_fire_at = NULL, updated_at = ? WHERE id = ?`).run(...params as string[], Date.now(), jobId).changes === 0) {
      throw new MailRefusal('That job no longer exists.');
    }
  };
  return {
    async list() {
      return (await deps.store().list({ limit: 1_000 })).map((job) => ({
        id: job.id, name: job.name, enabled: job.enabled && job.active, watchId: job.trigger.kind === 'mail' ? job.trigger.watchId : null,
        problem: job.trigger.kind === 'webhook' ? 'This job starts from a webhook. Set it to run on a schedule before giving it an email rule.'
          : job.trigger.kind === 'unsupported' ? 'A newer version of Harness set how this job starts.'
            : mailJobProblem(job, resolveAutomationSpawnTarget(job.action, readAutomationModelDefaults()).provider),
        reviewProblem: mailReviewProblem(job), hasRunToCome: hasRunToCome(deps.db(), job),
      }));
    },
    startFromEmail(jobId, watchId) {
      deps.db().transaction(() => {
        // Moving to another rule keeps the settings saved before the first one.
        deps.db().prepare(`INSERT INTO mail_started_jobs (job_id, ${TIMING}) SELECT id, ${TIMING} FROM automations WHERE id = ? ON CONFLICT(job_id) DO NOTHING`).run(jobId);
        // A one-time or ending schedule would switch the job off by itself. Nothing about a schedule it doesn't use can be
        // missed, and an older Harness, which doesn't know how an email starts a job, would otherwise run it to catch up.
        write(jobId, `trigger_json = ?, schedule_type = 'cron', schedule_json = ?, concurrency_policy = 'queue', missed_run_policy = 'skip'`,
          JSON.stringify({ kind: 'mail', watchId }), JSON.stringify(UNUSED_SCHEDULE));
        endMonitoring(deps.db(), jobId, Date.now());
        resolveOpenNotesOfKind(deps.db(), jobId, 'email-rule-ended', Date.now());
      })();
    },
    stopStartingFromEmail(jobId) {
      deps.db().transaction(() => {
        // Going straight back to a schedule James last saw long ago would be a surprise, so he switches it on himself.
        write(jobId, `(${TIMING}) = (SELECT ${TIMING} FROM mail_started_jobs WHERE job_id = automations.id), trigger_json = ?, enabled = 0`, JSON.stringify({ kind: 'schedule' }));
        deps.db().prepare('DELETE FROM mail_started_jobs WHERE job_id = ?').run(jobId);
      })();
    },
    async changed(jobId) {
      const automation = await deps.store().get(jobId);
      if (automation) getAutomationEvents().emitChanged({ automation, automationId: jobId, type: 'updated' });
    },
  };
}
