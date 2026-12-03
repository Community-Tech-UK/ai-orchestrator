/**
 * Two kinds of session keep the route they started on.
 *
 * A Linear run's Plan Queue session stays on the provider it started on. James allows each team's ticket text to go
 * only to chosen providers, and the queue checks that at every session it creates (`plan-queue-linear-providers.ts`).
 * A live session that was moved to another provider (the composer's provider picker, through the runtime reconciler)
 * would carry the same ticket text to a provider nobody checked, so the move is refused for a Plan Queue session of a
 * `tickets` run. Failover is already off for queue sessions (`routeQueueSpawn` gives them no fallback providers), and
 * an account switch stays inside one provider, so a queue session's account switch is allowed.
 *
 * A session of an account-tied job (`Instance.accountTied`, the Spare time list) stays on its provider AND its account:
 * the job exists to spend one account's spare weekly usage, so moving it to another account is refused as well.
 *
 * The queue marks its session when it creates it (`planQueueRunKind` in `spawnQueueInstance`) and the automation runner
 * marks a tied one (`accountTied`), so this needs no look-up of the run and no dependency on either.
 */
import type { Instance } from '../../../shared/types/instance.types';
import type { RuntimeChangeFlags } from '../../../shared/utils/runtime-change-cost';

export const LINEAR_SESSION_PROVIDER_FIXED =
  'This session works on Linear tickets, so its provider cannot be changed while it runs. Change the provider for the run on the Plan Queue page; the next session uses it.';

export const ACCOUNT_TIED_SESSION_FIXED =
  'This session is a job Harness runs on one account, so its provider and account cannot be changed while it runs.';

/** Throws the fixed refusal when the change is one `instance` may not make; does nothing for any other change or session. */
export function assertSessionKeepsRoute(
  instance: Pick<Instance, 'metadata' | 'accountTied'>,
  change: Pick<RuntimeChangeFlags, 'providerChanged' | 'accountProfileChanged'>,
): void {
  if (instance.accountTied && (change.providerChanged || change.accountProfileChanged)) throw new Error(ACCOUNT_TIED_SESSION_FIXED);
  const { metadata } = instance;
  if (change.providerChanged && typeof metadata?.['planQueueRole'] === 'string' && metadata['planQueueRunKind'] === 'tickets') throw new Error(LINEAR_SESSION_PROVIDER_FIXED);
}
