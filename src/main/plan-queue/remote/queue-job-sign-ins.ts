import { providerName } from '../../../shared/display-names';
import type { InstanceCreateConfig } from '../../../shared/types/instance.types';
import { isUsableSignIn, nodeSignInState, type NodeSignInState } from '../../remote-node/node-eligibility';
import type { PlanQueueRemoteJob } from '../plan-queue.types';
import type { QueueJobNodeView } from './plan-queue-remote-placement';
import { isRemoteJobTool, type QueueJobAccount } from './plan-queue-remote-account';

/** Apply the same account choice during placement, preparation and final launch. */
export function accountsOn(nodes: QueueJobNodeView, nodeId: string, accounts: QueueJobAccount[]): QueueJobAccount[] {
  const account = accounts[0];
  if (accounts.length !== 1 || !account?.chooseSignedIn || !account.profileId || !isRemoteJobTool(account.provider)) return accounts;
  const caps = nodes.capabilities(nodeId);
  if (!caps?.signIns || isUsableSignIn(nodeSignInState(caps, account.provider, account.profileId))) return accounts;
  const ids = caps.signIns.filter(entry => entry.provider === account.provider && isUsableSignIn(entry.state)).map(entry => entry.profileId);
  const profileId = account.chooseSignedIn(ids);
  return profileId ? [{ provider: account.provider, profileId, pooled: true }] : accounts;
}

/** The route may have changed while usage was checked. Only pin a currently
 * usable profile inside the final route. A missing report cannot authorise it. */
export function confirmAccount(nodes: QueueJobNodeView, nodeId: string, accounts: QueueJobAccount[], route: InstanceCreateConfig): boolean {
  const caps = nodes.capabilities(nodeId);
  if (!caps || !route.provider || !isRemoteJobTool(route.provider)) return false;
  const selected = accountsOn(nodes, nodeId, accounts).find(a => a.provider === route.provider && a.profileId
    && (!route.accountProfileId || route.accountProfileId === a.profileId)
    && (!route.allowedAccountProfileIds?.length || route.allowedAccountProfileIds.includes(a.profileId))
    && !route.accountPreferences?.avoid.includes(a.profileId));
  if (!selected?.profileId || !isUsableSignIn(nodeSignInState(caps, route.provider, selected.profileId))) return false;
  if (selected.pooled) route.accountProfileId = selected.profileId;
  return true;
}

/**
 * The computers as this job sees them: only the sign-ins of the accounts it could run on count, and one that is missing
 * rules the computer out. A computer signed in to another account of the same tool refuses the worker's session.
 */
export function nodesFor(nodes: QueueJobNodeView, accounts: QueueJobAccount[]): QueueJobNodeView {
  if (!accounts.length) return nodes;
  return {
    isConnected: nodeId => nodes.isConnected(nodeId),
    capabilities: nodeId => {
      const capabilities = nodes.capabilities(nodeId);
      if (!capabilities) return undefined;
      const signIns: NonNullable<typeof capabilities.signIns> = [];
      for (const { provider, profileId } of accountsOn(nodes, nodeId, accounts)) {
        if (!isRemoteJobTool(provider)) continue;
        const state: NodeSignInState = profileId === null ? 'signed-out' : nodeSignInState(capabilities, provider, profileId);
        if (state === 'unreported') return { ...capabilities, signIns: undefined };
        signIns.push({ provider, profileId: profileId ?? '', state });
      }
      const missing = signIns.filter(entry => !isUsableSignIn(entry.state));
      return { ...capabilities, signIns: missing.length ? missing : signIns };
    },
  };
}

/**
 * Why the job's computer would refuse the worker about to start, or null. Asked as the session starts, because the
 * account or tool can have changed since the job was placed (a limit, a usage move, a stronger worker). A computer
 * that can't say, or an account that can't run anywhere now, is left to the start itself.
 */
export function refusedThere(nodes: QueueJobNodeView, remote: PlanQueueRemoteJob, accounts: readonly QueueJobAccount[]): string | null {
  const capabilities = nodes.capabilities(remote.nodeId);
  for (const { provider, profileId } of accounts) {
    if (!isRemoteJobTool(provider)) return `it only runs Claude and Codex jobs, and this one uses ${providerName(provider)}`;
    const state = capabilities && profileId ? nodeSignInState(capabilities, provider, profileId) : 'unknown';
    if (state === 'signed-out' || state === 'expired') return `it isn't signed in to the ${providerName(provider)} account this job would use`;
  }
  return null;
}
