import type { AutomationRun, AutomationRunStatus } from '../types/automation.types';
import type { UserMessage } from './user-message';

/** Stored run error for a run whose session moved account but could not send its turn on there. */
export const ACCOUNT_RESEND_FAILED = 'The job moved to another AI account but could not continue there';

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
  [ACCOUNT_RESEND_FAILED]: { text: 'The job moved to another AI account, but it could not carry on there.', next: 'Open the session to see what was done.' },
} satisfies Record<string, Omit<UserMessage, 'detail'>>;

/** Opens the stored error of a run the account rules refused; what follows is the routing service's own plain sentence. */
export const ACCOUNT_RULES_REFUSED_PREFIX = 'Account rules refused the run: ';

/** Opens the stored error of a run a provider usage limit stopped when no other account took it over. */
export const PROVIDER_LIMIT_ERROR_PREFIX = 'provider_limit:';

export function isProviderLimitRunError(error: string | null | undefined): boolean {
  return typeof error === 'string' && error.startsWith(PROVIDER_LIMIT_ERROR_PREFIX);
}

const PROVIDER_LIMIT_COPY = {
  text: 'The AI account reached its usage limit and no other account took over, so this run stopped.',
  next: 'A repeating job runs again at its next scheduled time.',
};

export function presentAutomationFailure(raw: string): UserMessage {
  if (raw.startsWith(ACCOUNT_RULES_REFUSED_PREFIX)) return { text: raw.slice(ACCOUNT_RULES_REFUSED_PREFIX.length), detail: raw };
  if (isProviderLimitRunError(raw)) return { ...PROVIDER_LIMIT_COPY, detail: raw };
  const copy = Object.hasOwn(FAILURE_COPY, raw) ? FAILURE_COPY[raw as keyof typeof FAILURE_COPY] : undefined;
  return { ...(copy ?? { text: 'Something went wrong.' }), detail: raw };
}

const RUN_STATUS_COPY: Record<AutomationRunStatus, string> = {
  running: 'Running', pending: 'Waiting', failed: 'Failed', succeeded: 'Ran', skipped: 'Skipped', cancelled: 'Cancelled',
  'needs-attention': 'Paused, needs you',
};

/** A run stopped by a usage limit is named for that, not as a failure: nothing about it needs a person. */
export function automationRunLabel(run: Pick<AutomationRun, 'status' | 'error'>): string {
  return run.status === 'failed' && isProviderLimitRunError(run.error) ? 'Stopped at the usage limit' : RUN_STATUS_COPY[run.status];
}
