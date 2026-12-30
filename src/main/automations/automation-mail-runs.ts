import type { AutomationTriggerSource } from '../../shared/types/automation.types';
import type { SqliteDriver } from '../db/sqlite-driver';
import type { MailJobBatch, MailRunState } from '../mail-watch/mail-job-store';
import type { MailJobPort } from '../mail-watch/mail-job-delivery';
import type { AutomationRunner } from './automation-runner';
import type { AutomationStore } from './automation-store';
import { MAIL_MATCH_EVENT, mailReviewProblem } from './automation-mail-rules';
import { createMailControlJobs, hasRunToCome } from './automation-mail-trigger';
import { addNote } from './automation-notes';

interface RunStateRow { id: string; status: string; next_retry_at: number | null }

/** Automations as email watching sees it: start a run for a batch, and ask later what became of it. */
export function createMailJobPort(deps: { db(): SqliteDriver; store(): AutomationStore; runner(): Pick<AutomationRunner, 'fire'> }): MailJobPort {
  const control = createMailControlJobs(deps);
  return {
    async job(jobId) {
      const job = await deps.store().get(jobId);
      return job && { enabled: job.enabled && job.active, watchId: job.trigger.kind === 'mail' ? job.trigger.watchId : null, collects: mailReviewProblem(job) === null && hasRunToCome(deps.db(), job) };
    },
    async fire(batch) {
      await deps.runner().fire(batch.jobId, { trigger: 'orchestrationEvent', idempotencyKey: `mail:${batch.batchId}`, triggerSource: sourceOf(batch) });
    },
    // A retry keeps its first run's trigger source but not its key, so the batch is found by the source.
    batchRunState: (jobId, batchId) => stateOf(deps.db().prepare(`SELECT id, status, next_retry_at FROM automation_runs
      WHERE automation_id = ? AND trigger = 'orchestrationEvent' AND json_extract(trigger_source_json, '$.deliveryId') = ? ORDER BY attempt DESC, created_at DESC`)
      .all<RunStateRow>(jobId, batchId)),
    runState(runId) {
      const row = deps.db().prepare('SELECT id, status, next_retry_at FROM automation_runs WHERE id = ?').get<RunStateRow>(runId);
      return row ? stateOf([row]) : { kind: 'ended' };
    },
    async ruleEnded(jobId) {
      deps.db().transaction(() => {
        control.stopStartingFromEmail(jobId);
        const { name } = deps.db().prepare('SELECT name FROM automations WHERE id = ?').get<{ name: string }>(jobId)!;
        addNote(deps.db(), jobId, 'email-rule-ended', `The email rule that started ${name} passed its last day, so the job is switched off. `
          + 'Switch it on to use its schedule, or add a new email rule first and then switch it on.', Date.now());
      })();
      await control.changed(jobId);
    },
  };
}

/** The rule and its version travel with the run, so an edit made while it waited is noticed before it starts. */
function sourceOf({ batchId, watchId, watchVersion }: MailJobBatch): AutomationTriggerSource {
  return { type: 'orchestrationEvent', id: watchId, eventType: MAIL_MATCH_EVENT, deliveryId: batchId, metadata: { watchVersion } };
}

/** Newest attempt first. */
function stateOf(runs: RunStateRow[]): MailRunState {
  if (runs.length === 0) return { kind: 'none' };
  if (runs.some((run) => run.status === 'pending' || run.status === 'running' || run.next_retry_at !== null)) return { kind: 'active' };
  const done = runs.find((run) => run.status === 'succeeded');
  if (done) return { kind: 'succeeded', runId: done.id };
  return { kind: runs[0].status === 'skipped' ? 'not-started' : 'ended' };
}
