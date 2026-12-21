/**
 * Teaches a scheduled run's AI how to say that James has nothing to do.
 *
 * A scheduled or catch-up run that starts a fresh session is taught, once, to end its final reply with one of the
 * closing lines in `src/shared/automations/run-reply-ending.ts`. A quiet run is filed as quiet and does not raise the
 * unread badge. After either line the desktop closes the session into the closed list
 * (`finished-automation-session-closer.service.ts`); a reply with neither line leaves it open. The contract is
 * appended after the job's own prompt so his prompt's prefix is unchanged.
 */

import { NOTHING_TO_DO_SENTINEL, QUIET_RUN_SENTINEL } from '../../shared/automations/run-reply-ending';
import type { AutomationTrigger } from '../../shared/types/automation.types';

// "Harness closes this session" stops the model using the second line after a question it has asked James.
const RUN_REPLY_CONTRACT = `<harness_run_contract>
Harness started this session on a schedule. When your work is finished, make the last line of your final reply exactly one of:
- ${QUIET_RUN_SENTINEL} when there is nothing to tell James.
- ${NOTHING_TO_DO_SENTINEL} when you have told James something but he has nothing to answer, decide or do.
Use neither line when James needs to answer a question, make a choice or take an action, and never quote either line elsewhere. After either line Harness keeps your full reply with the run and closes this session.
Example final reply for a run with nothing new:
The leads panel returned 200 and the newest lead arrived at 08:40, so there is nothing to tell James.
${QUIET_RUN_SENTINEL}
</harness_run_contract>`;

/**
 * Append the reply contract for scheduled/catch-up runs that start a fresh session. Thread wake-ups and loops are
 * untouched (the runner only calls this where it creates the job's own session), and manual/webhook runs are
 * never taught it.
 */
export function appendRunReplyContract(prompt: string, trigger: AutomationTrigger): string {
  return trigger === 'scheduled' || trigger === 'catchUp' ? `${prompt}\n\n${RUN_REPLY_CONTRACT}` : prompt;
}
