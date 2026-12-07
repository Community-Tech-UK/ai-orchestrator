/**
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
 * The session carries its mark, so this needs no look-up of the run and no dependency on the queue.
 */
import type { Instance } from '../../../shared/types/instance.types';
import { isLinearRunSession } from '../../../shared/utils/linear-run-session';

export const LINEAR_SESSION_PROVIDER_FIXED =
  'This session works on a Linear ticket, so its provider can\'t be changed while it runs. For a Plan Queue run, change the run\'s provider on the Plan Queue page; its next session uses it.';

/** Throws the fixed refusal when `instance` works on a Linear ticket; does nothing for any other session. */
export function assertLinearSessionKeepsProvider(instance: Pick<Instance, 'metadata'>): void {
  if (isLinearRunSession(instance.metadata)) throw new Error(LINEAR_SESSION_PROVIDER_FIXED);
}
