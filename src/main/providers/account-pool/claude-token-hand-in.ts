/**
 * Gives a worker the account's Claude one-year token just before a session starts there, over the encrypted connection
 * only. The worker holds it in memory for that account (see `worker-claude-token.ts`); nothing is written to its disk.
 *
 * A session on a worker that cannot be handed the token (not switched over, no policy, no encrypted link, vault locked)
 * is not blocked here: it meets the worker's own sign-in check as it always did, and that says plainly if the account is
 * not signed in there. The refusal is reported as a fixed word and logged without any content.
 */

import { getLogger } from '../../logging/logger';
import { COORDINATOR_TO_NODE } from '../../remote-node/worker-node-rpc';
import { ClaudeTokenHandInAckSchema } from '../../remote-node/claude-token-rpc';
import type { ProviderAccountProfile } from '../../../shared/types/provider-account.types';
import type { WorkerNodeCapabilities } from '../../../shared/types/worker-node.types';
import { claudeTokenExpired } from './claude-one-year-token';
import type { ClaudeTokenNodePort } from './claude-token-mint';
import type { ClaudeTokenStore } from './claude-token-store';

const logger = getLogger('ClaudeTokenHandIn');

export type ClaudeHandInOutcome = 'held' | 'not_switched_over' | 'unsupported' | 'not_encrypted' | 'failed';

export interface ClaudeHandInDependencies {
  node: ClaudeTokenNodePort;
  getNode(nodeId: string): { capabilities: Pick<WorkerNodeCapabilities, 'claudeToken'> } | undefined;
  getProfile(profileId: string): Pick<ProviderAccountProfile, 'claudeToken'> | null;
  store: Pick<ClaudeTokenStore, 'read'>;
  now?: () => number;
}

export function createClaudeTokenHandIn(deps: ClaudeHandInDependencies): (nodeId: string, profileId: string) => Promise<ClaudeHandInOutcome> {
  return async (nodeId, profileId) => {
    try {
      const record = deps.getProfile(profileId)?.claudeToken;
      if (deps.getNode(nodeId)?.capabilities.claudeToken !== 1) return 'unsupported';
      if (!record?.switchedOver || claudeTokenExpired(record, (deps.now ?? Date.now)())) {
        // Switched off (or ended): the worker must not keep using a token it was handed before.
        const lease = deps.node.captureConfidentialConnection(nodeId);
        if (lease?.()) await deps.node.sendRpc(nodeId, COORDINATOR_TO_NODE.CLAUDE_TOKEN_DROP, { profileId }, 15_000, 'service').catch(() => undefined);
        return 'not_switched_over';
      }
      const stored = await deps.store.read(profileId);
      if (!stored || claudeTokenExpired(stored, (deps.now ?? Date.now)())) return 'failed';
      // The proof is taken and used in the same step, after the only await: a link that changed meanwhile is refused.
      const lease = deps.node.captureConfidentialConnection(nodeId);
      if (!lease || !lease()) return 'not_encrypted';
      const ack = await deps.node.sendRpc(nodeId, COORDINATOR_TO_NODE.CLAUDE_TOKEN_HAND_IN,
        { profileId, token: stored.token, expiresAt: stored.expiresAt }, 15_000, 'service');
      return ClaudeTokenHandInAckSchema.safeParse(ack).success ? 'held' : 'failed';
    } catch {
      return 'failed';
    }
  };
}

type HandIn = (nodeId: string, profileId: string) => Promise<ClaudeHandInOutcome>;
let handIn: HandIn | null = null;

export function setClaudeTokenHandIn(next: HandIn | null): void {
  handIn = next;
}

/** Before a Claude session starts on a worker, for a named account. Never throws and never blocks the session on a refusal. */
export async function handInClaudeTokenBeforeSpawn(nodeId: string, route: { provider: string; profileId: string } | undefined): Promise<void> {
  if (!handIn || route?.provider !== 'claude') return;
  const profileId = route.profileId;
  const outcome = await handIn(nodeId, profileId).catch((): ClaudeHandInOutcome => 'failed');
  if (outcome !== 'held' && outcome !== 'not_switched_over') {
    logger.warn('The Claude one-year token was not handed to the worker', { nodeId, profileId, outcome });
  }
}
