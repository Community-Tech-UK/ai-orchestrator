/**
 * Sessions that stay on the provider they started on.
 *
 * A session working on a Linear ticket stays on the provider it started on.
 *
 * James allows each team's ticket text to go only to chosen providers, and the queue checks that at every session it
 * creates (`plan-queue-linear-providers.ts`). A live session that was moved to another provider (the composer's
 * provider picker or `aio-mcp session set-provider`, through the runtime reconciler) would carry the same ticket text
 * to a provider nobody checked, and possibly to one Harness cannot take Linear's tools away from. So the move is
 * refused for every Linear run session: the queue's own sessions and every session one of them started
 * (`linear-run-session.ts`). Failover is already off for queue sessions (`routeQueueSpawn` gives them no fallback
 * providers), and an account switch stays inside one provider.
 *
 * A phone-app member's session stays put too: the owner ticks their accounts per provider, and the session's account
 * fence names ids of the provider it started on (the default Claude and Codex accounts share one).
 *
 * A session an email started stays on Claude, the only provider Harness can hold to reading.
 *
 * The session carries its marks, so this needs no look-up of the run or the person and no dependency on the queue.
 */
import type { Instance } from '../../../shared/types/instance.types';
import { isLinearRunSession } from '../../../shared/utils/linear-run-session';
import { memberProfileIdOf } from '../../../shared/utils/mobile-profile-stamp';
import { isMailTriageSession, MAIL_SESSION_NO_AUTO_APPROVE, MAIL_SESSION_PROVIDER_FIXED } from '../../mail-watch/mail-triage-tools';

export const LINEAR_SESSION_PROVIDER_FIXED =
  'This session works on a Linear ticket, so its provider can\'t be changed while it runs. For a Plan Queue run, change the run\'s provider on the Plan Queue page; its next session uses it.';

export const MEMBER_SESSION_PROVIDER_FIXED =
  'This session belongs to another person on your phone app, so its provider can\'t be changed. They can start a new session with the other provider.';

/** Throws the fixed refusal for a session that must keep its provider; does nothing for any other. */
export function assertSessionKeepsProvider(instance: Pick<Instance, 'metadata'>): void {
  if (isLinearRunSession(instance.metadata)) throw new Error(LINEAR_SESSION_PROVIDER_FIXED);
  if (memberProfileIdOf(instance.metadata)) throw new Error(MEMBER_SESSION_PROVIDER_FIXED);
  if (isMailTriageSession(instance.metadata)) throw new Error(MAIL_SESSION_PROVIDER_FIXED);
}

/** A session an email started is held to reading, so showing Auto-approve as on would be untrue. */
export function assertSessionMayAutoApprove(instance: Pick<Instance, 'metadata'>): void {
  if (isMailTriageSession(instance.metadata)) throw new Error(MAIL_SESSION_NO_AUTO_APPROVE);
}
