import type { AutomationRun, ClaimedAutomationRun } from '../../shared/types/automation.types';
import { EMAIL_START_REFUSED_PREFIX } from '../../shared/copy/automation-failure-copy';
import { getLogger } from '../logging/logger';
import { getActiveMailWatch } from '../mail-watch/mail-watch-host';
import type { MailJobDelivery } from '../mail-watch/mail-job-delivery';
import { buildMailJobNote } from '../mail-watch/mail-wait-prompts';
import { logPromptInjection } from '../logging/prompt-injection-log';
import { isMailRun, mailJobProblem } from './automation-mail-rules';
import { readAutomationModelDefaults, resolveAutomationSpawnTarget } from './automation-model-defaults';
import type { AutomationStore } from './automation-store';

const logger = getLogger('AutomationMailGate');

export interface AutomationMailGateHost {
  store: Pick<AutomationStore, 'terminalizeRun' | 'markSeen' | 'getRun'>;
  now(): number;
  handleTerminalRun(run: AutomationRun, options?: { retryable?: boolean }): void;
}

/** False when the run was ended here; otherwise what to add to the job's instructions, which may be nothing. */
export type AutomationMailGate = (claimed: ClaimedAutomationRun, host: AutomationMailGateHost) => Promise<false | string>;

/**
 * Runs just before a job's session is created. It confirms that an email-started run is still wanted, or collects
 * what a scheduled job's email rules found. Without a rule it changes nothing.
 */
export function createAutomationMailGate(delivery: () => Pick<MailJobDelivery, 'beginMailRun' | 'beginReview'> | undefined = () => getActiveMailWatch()?.jobDelivery): AutomationMailGate {
  return async (claimed, host) => {
    const { run, snapshot } = claimed;
    const skip = (reason: string, quiet = false): false => {
      const ended = host.store.terminalizeRun(run.id, 'skipped', quiet ? reason : `${EMAIL_START_REFUSED_PREFIX}${reason}`, undefined, host.now()) ?? run;
      // Nothing happened, so the unread badge must not move.
      if (quiet) host.store.markSeen({ runId: run.id });
      host.handleTerminalRun(quiet ? host.store.getRun(run.id) ?? ended : ended, { retryable: false });
      return false;
    };
    const active = delivery();

    if (isMailRun(run)) {
      const source = run.triggerSource!;
      const problem = snapshot.trigger.kind !== 'mail' ? 'This job no longer starts from an email.'
        : mailJobProblem(snapshot, resolveAutomationSpawnTarget(snapshot.action, readAutomationModelDefaults()).provider);
      if (problem) return skip(problem);
      if (!active) return skip('Email watching is not running.');
      try {
        const refused = await active.beginMailRun({ id: run.id, jobId: run.automationId, batchId: source.deliveryId ?? '', watchId: source.id ?? '', watchVersion: Number(source.metadata?.['watchVersion']) });
        return refused ? skip(refused) : note('matched', run);
      } catch (error) {
        logger.error('The email that started a job could not be checked', error instanceof Error ? error : undefined, { jobId: run.automationId, runId: run.id });
        return skip('Harness could not check the email that started this job.');
      }
    }
    // A retry or a queued run from before James gave the job an email rule.
    if (snapshot.trigger.kind === 'mail') return skip('This job starts when a matching email arrives now, so its earlier run was not repeated.');
    if (snapshot.trigger.kind !== 'schedule' || !active) return '';

    try {
      const review = await active.beginReview(run.automationId, run.id, run.trigger === 'scheduled' || run.trigger === 'catchUp');
      if (host.store.getRun(run.id)?.status !== 'running') return false;
      if (review.kind === 'no-email-review') return '';
      if (review.kind === 'ready') return note('review', run);
      const at = new Date(review.checkedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      return skip(`Checked at ${at}: no new email, so the AI was not started.`, true);
    } catch (error) {
      // The job's other work still has to run. Its session is told that the email part is unknown.
      logger.error('A job\'s emails could not be collected', error instanceof Error ? error : undefined, { jobId: run.automationId, runId: run.id });
      return note('unavailable', run);
    }
  };
}

function note(kind: Parameters<typeof buildMailJobNote>[0], run: AutomationRun): string {
  const text = buildMailJobNote(kind);
  logPromptInjection('mailJobNote', text, run.id);
  return `\n\n${text}`;
}

export const runAutomationMailGate = createAutomationMailGate();
