import { isDeepStrictEqual } from 'node:util';
import type {
  Automation, AutomationAction, AutomationConfiguredTrigger, AutomationDestination, AutomationTrigger, AutomationTriggerSource,
} from '../../shared/types/automation.types';
import { MailRefusal } from '../mail-watch/mail-refusal';

/** The event a run started by an email carries. */
export const MAIL_MATCH_EVENT = 'mail.match';

export function isMailRun(run: { trigger: AutomationTrigger; triggerSource?: AutomationTriggerSource | null }): boolean {
  return run.trigger === 'orchestrationEvent' && run.triggerSource?.eventType === MAIL_MATCH_EVENT;
}

/**
 * Why this job may not start from an email, or null when it may. An email can come from anyone, so the job it starts
 * must be one Harness can hold to reading. Checked when the rule is set, on every edit, and again before each start.
 */
export function mailJobProblem(job: { action: AutomationAction; destination: AutomationDestination }, provider: string | undefined = job.action.provider): string | null {
  const { action } = job;
  if (job.destination.kind !== 'newInstance') return 'A job that starts from an email must start its own session.';
  if (action.forceNodeId) return 'A job that starts from an email must run on this computer.';
  if (action.loop || action.systemAction || action.preCheck) return 'A job that starts from an email can\'t use a loop, a check before it starts or a built-in action.';
  if (action.yoloMode) return 'Turn off auto-approve before this job can start from an email.';
  if (action.executionProfile === 'contained') return 'A contained job can\'t start from an email.';
  if (provider && provider !== 'auto' && provider !== 'claude') return 'Only Claude can be held to reading, so choose Claude for a job that starts from an email.';
  return null;
}

/**
 * Why a job's scheduled run can't collect emails, or null when it can. Harness collects just before it creates the job's
 * own session on this computer, so a job that never reaches that point would leave its emails waiting.
 */
export function mailReviewProblem({ trigger, action, destination }: Pick<Automation, 'trigger' | 'action' | 'destination'>): string | null {
  if (trigger.kind === 'mail') return 'It starts from an email, so it has no scheduled run to collect emails for.';
  if (trigger.kind !== 'schedule') return 'It doesn\'t run on a schedule.';
  if (destination.kind !== 'newInstance') return 'It carries on an existing session instead of starting its own.';
  if (action.forceNodeId) return 'It runs on another computer, which can\'t read the emails collected here.';
  if (action.loop) return 'It runs as a loop.';
  if (action.systemAction) return 'It is a built-in job.';
  if (action.preCheck) return 'It has a check that can end it before it reads any email.';
  return null;
}

const externallyOwned = (trigger: AutomationConfiguredTrigger) => trigger.kind === 'mail' || trigger.kind === 'unsupported';

/** Ordinary create and edit routes can't tell whether an email rule is real, so they may only leave one as it is. */
export function assertMailTriggerKept(next: Pick<Automation, 'trigger' | 'action' | 'destination' | 'concurrencyPolicy'>, existing?: AutomationConfiguredTrigger): void {
  const current = existing ?? { kind: 'schedule' };
  if (current.kind === 'unsupported') throw new MailRefusal('A newer version of Harness set how this job starts. Update Harness before changing it.');
  if ((externallyOwned(next.trigger) || externallyOwned(current)) && !isDeepStrictEqual(next.trigger, current)) {
    throw new MailRefusal('Use the email rules on the Automations page to change how email starts this job.');
  }
  if (next.trigger.kind !== 'mail') return;
  const problem = mailJobProblem(next) ?? (next.concurrencyPolicy === 'queue' ? null : 'A job that starts from an email must queue its runs, so that no email is dropped.');
  if (problem) throw new MailRefusal(problem);
}

/** Why this start is refused, or null. A job set to start from an email starts from nothing else, and only from its own rule. */
export function mailFireRefusal(current: AutomationConfiguredTrigger, trigger: AutomationTrigger, source: AutomationTriggerSource | undefined): string | null {
  const byMail = isMailRun({ trigger, triggerSource: source });
  if (current.kind === 'unsupported') return 'A newer version of Harness set how this job starts, so this version can\'t start it.';
  if (current.kind !== 'mail') return byMail ? 'This job no longer starts from an email.' : null;
  if (!byMail) return 'This job starts when a matching email arrives, so it can\'t be started another way.';
  return source?.id === current.watchId ? null : 'A different email rule starts this job now.';
}
