import type { AutomationRun, AutomationRunStatus } from '../types/automation.types';
import type { UserMessage } from './user-message';

/** Stored run error for a run whose session moved account but could not send its turn on there. */
export const ACCOUNT_RESEND_FAILED = 'The job moved to another AI account but could not continue there';

/** Stored run error for a run whose time limit passed while it was still waiting for the network, so it never started. */
export const MISSED_WHILE_OFFLINE = 'Automation run was missed while this computer was asleep or offline';

/** Stored run error for a run whose last reply only reported that its call to the AI service failed. */
export const AI_SERVICE_FAILED = 'The AI service failed or could not be reached';

/** Stored errors are classifier inputs. Translate them without rewriting the record. */
const FAILURE_COPY = {
  'Instance entered error': { text: 'The session failed.', next: 'Open the session to see what happened, then try again.' },
  'Instance entered failed': { text: 'The session failed.', next: 'Open the session to see what happened, then try again.' },
  'Instance entered terminated': { text: 'The session closed before the run finished.', next: 'Run the automation again when you are ready.' },
  'Instance entered cancelled': { text: 'The session stopped before the run finished.', next: 'Run the automation again when you are ready.' },
  'Instance entered superseded': { text: 'The session was replaced before the run finished.', next: 'Check the replacement session before running the automation again.' },
  'Automation requires unattended permission approval': { text: 'The automation stopped because it needs your approval.', next: 'Open the session to review the request.' },
  'Automation requires unattended user input': { text: 'The automation stopped because it needs your answer.', next: 'Open the session to answer the question.' },
  'Automation could not report its result': { text: 'The automation finished, but its report to Harness was refused.', next: 'Open the session to see what it found and why the report was refused.' },
  'Automation instance was removed': { text: 'The session was removed before the run finished.', next: 'Run the automation again when you are ready.' },
  'App restarted before automation run completed': { text: 'Harness restarted before the run finished.', next: 'Check the work already done before running the automation again.' },
  'Interrupted by an app restart': { text: 'Harness restarted before the run finished.', next: 'Check the work already done before running the automation again.' },
  'Stopped: token cap': { text: 'The run used more AI than its limit allows, so Harness stopped it.', next: 'Raise the limit on the Automations page, or give the job less to do.' },
  [AI_SERVICE_FAILED]: { text: 'The AI service failed or could not be reached, so the run did not finish.', next: 'Check the work already done before running the automation again.' },
  'Previous automation run is still active': { text: 'The previous run was still going, so this one was skipped.' },
  'Pending automation run cancelled': { text: 'This run was cancelled before it started.' },
  'That conversation was busy, so nothing was sent. The next scheduled run will try again.': { text: 'That conversation was busy, so nothing was sent. The next scheduled run will try again.' },
  'Automation run was missed while the app was unavailable': { text: 'Harness was not running at the scheduled time, so this run was missed.' },
  [MISSED_WHILE_OFFLINE]: { text: 'The computer running Harness was asleep or offline, so this run was missed.' },
  'Automation run was skipped by missed-run policy': { text: 'The scheduled time was missed, and this job is set to skip missed runs.' },
  'The check could not run, so this run stopped.': { text: 'The check this job makes first could not run, so the run stopped.', next: 'Fix the check on the Automations page.' },
  [ACCOUNT_RESEND_FAILED]: { text: 'The job moved to another AI account, but it could not carry on there.', next: 'Open the session to see what was done.' },
} satisfies Record<string, Omit<UserMessage, 'detail'>>;

/** Opens the stored error of a run the account rules refused; what follows is the routing service's own plain sentence. */
export const ACCOUNT_RULES_REFUSED_PREFIX = 'Account rules refused the run: ';

/** Opens the stored error of a run that an email would have started; what follows is Harness's own plain sentence, never the email's. */
export const EMAIL_START_REFUSED_PREFIX = 'Email start refused: ';

/** A scheduled check found nothing to do, so no AI was started. Nothing went wrong. */
export function foundNothingToDo(run: Pick<AutomationRun, 'status' | 'error'>): boolean {
  return run.status === 'skipped' && /^Checked at [^\n]{1,20}: (?:nothing changed|no new email), so the AI was not started\.$/.test(run.error ?? '');
}

/** Opens the stored error of a run a provider usage limit stopped when no other account took it over. */
export const PROVIDER_LIMIT_ERROR_PREFIX = 'provider_limit:';

export function isProviderLimitRunError(error: string | null | undefined): boolean {
  return typeof error === 'string' && error.startsWith(PROVIDER_LIMIT_ERROR_PREFIX);
}

const PROVIDER_LIMIT_COPY = {
  text: 'The AI account reached its usage limit and no other account took over, so this run stopped.',
  next: 'A repeating job runs again at its next scheduled time.',
};

/** Plain words for a stored error Harness recognises, otherwise null: the raw text can hold private content. */
export function knownAutomationFailure(raw: string): Omit<UserMessage, 'detail'> | null {
  if (raw.startsWith(ACCOUNT_RULES_REFUSED_PREFIX)) return { text: raw.slice(ACCOUNT_RULES_REFUSED_PREFIX.length) };
  if (raw.startsWith(EMAIL_START_REFUSED_PREFIX)) return { text: raw.slice(EMAIL_START_REFUSED_PREFIX.length) };
  if (isProviderLimitRunError(raw)) return PROVIDER_LIMIT_COPY;
  const minutes = /^Stopped after (\d+) minutes$/.exec(raw)?.[1];
  if (minutes) return { text: `The run reached its ${minutes}-minute limit, so Harness stopped it.` };
  if (foundNothingToDo({ status: 'skipped', error: raw })) return { text: raw };
  if (/^Instance exited with (?:code|signal) \w+$/.test(raw)) return { text: 'The AI tool closed unexpectedly before the run finished.' };
  return Object.hasOwn(FAILURE_COPY, raw) ? FAILURE_COPY[raw as keyof typeof FAILURE_COPY] : null;
}

export function presentAutomationFailure(raw: string): UserMessage {
  return { ...(knownAutomationFailure(raw) ?? { text: 'Something went wrong.' }), detail: raw };
}

const RUN_STATUS_COPY: Record<AutomationRunStatus, string> = {
  running: 'Running', pending: 'Waiting', failed: 'Failed', succeeded: 'Ran', skipped: 'Skipped', cancelled: 'Cancelled',
  'needs-attention': 'Paused, needs you',
};

/** A run stopped by a usage limit is named for that, not as a failure: nothing about it needs a person. */
export function automationRunLabel(run: Pick<AutomationRun, 'status' | 'error'>): string {
  return run.status === 'failed' && isProviderLimitRunError(run.error) ? 'Stopped at the usage limit' : RUN_STATUS_COPY[run.status];
}
