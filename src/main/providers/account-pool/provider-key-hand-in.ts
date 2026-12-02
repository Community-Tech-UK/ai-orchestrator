/**
 * Gives a worker the account's Copilot or Cursor key just before a session starts there, over the encrypted connection
 * only. The worker holds it in memory for that account (see `worker-provider-key.ts`); nothing is written to its disk.
 *
 * A session on a worker that cannot be handed the key (no key saved, no policy on the worker, no encrypted link, vault
 * locked) is not blocked here: it meets the worker's own sign-in check as it always did, and that says plainly if the
 * account is not signed in there. The outcome is a fixed word and is logged without any content.
 */

import { getLogger } from '../../logging/logger';
import { COORDINATOR_TO_NODE } from '../../remote-node/worker-node-rpc';
import { ProviderKeyHandInAckSchema } from '../../remote-node/provider-key-rpc';
import type { WorkerNodeCapabilities } from '../../../shared/types/worker-node.types';
import { CURSOR_KEY_ACCOUNT_ID, isProviderKeyTool, type ProviderKeyTool } from '../../../shared/types/provider-key.types';

const logger = getLogger('ProviderKeyHandIn');

export type ProviderKeyHandInOutcome = 'held' | 'no_key' | 'unsupported' | 'not_encrypted' | 'failed';

/** What the controller needs from its worker connection. `WorkerNodeConnectionServer` is the real one. */
export interface ProviderKeyNodePort {
  captureConfidentialConnection(nodeId: string): (() => boolean) | null;
  sendRpc(nodeId: string, method: string, params?: unknown, timeoutMs?: number, scope?: 'service'): Promise<unknown>;
}

export interface ProviderKeyHandInDependencies {
  node: ProviderKeyNodePort;
  getNode(nodeId: string): { capabilities: Pick<WorkerNodeCapabilities, 'providerKey'> } | undefined;
  keyFor(tool: ProviderKeyTool, accountId: string): Promise<string | null>;
}

export function createProviderKeyHandIn(deps: ProviderKeyHandInDependencies): (nodeId: string, tool: ProviderKeyTool, accountId: string) => Promise<ProviderKeyHandInOutcome> {
  return async (nodeId, tool, accountId) => {
    try {
      const key = await deps.keyFor(tool, accountId);
      if (!key) {
        // No key (or an earlier one withdrawn): the worker must not keep using a key it was handed before.
        if (deps.getNode(nodeId)?.capabilities.providerKey === 1 && deps.node.captureConfidentialConnection(nodeId)?.()) {
          await deps.node.sendRpc(nodeId, COORDINATOR_TO_NODE.PROVIDER_KEY_DROP, { tool, accountId }, 15_000, 'service').catch(() => undefined);
        }
        return 'no_key';
      }
      if (deps.getNode(nodeId)?.capabilities.providerKey !== 1) return 'unsupported';
      // The proof is taken and used in the same step, after the only await: a link that changed meanwhile is refused.
      const lease = deps.node.captureConfidentialConnection(nodeId);
      if (!lease || !lease()) return 'not_encrypted';
      const ack = await deps.node.sendRpc(nodeId, COORDINATOR_TO_NODE.PROVIDER_KEY_HAND_IN, { tool, accountId, key }, 15_000, 'service');
      return ProviderKeyHandInAckSchema.safeParse(ack).success ? 'held' : 'failed';
    } catch {
      return 'failed';
    }
  };
}

type HandIn = (nodeId: string, tool: ProviderKeyTool, accountId: string) => Promise<ProviderKeyHandInOutcome>;
let handIn: HandIn | null = null;
let noteMissing: ((tool: ProviderKeyTool, accountId: string) => void) | null = null;

/** The controller installs how it tells James, once, that a session needed a key it did not have. */
export function setProviderKeyMissingNotifier(next: ((tool: ProviderKeyTool, accountId: string) => void) | null): void {
  noteMissing = next;
}

export function setProviderKeyHandIn(next: HandIn | null): void {
  handIn = next;
}

/**
 * Before a Copilot or Cursor session starts on a worker. Never throws and never blocks the session on a refusal.
 * `no_key` is returned so the caller can see that no key was saved.
 */
export async function handInProviderKeyBeforeSpawn(nodeId: string, tool: ProviderKeyTool, accountId: string): Promise<ProviderKeyHandInOutcome> {
  if (!handIn) return 'unsupported';
  const outcome = await handIn(nodeId, tool, accountId).catch((): ProviderKeyHandInOutcome => 'failed');
  if (outcome !== 'held' && outcome !== 'no_key') logger.warn('A provider key was not handed to the worker', { nodeId, tool, accountId, outcome });
  return outcome;
}

/** Tells James, once, that a Copilot or Cursor session started with no key saved for its account. Never throws. */
export function noteProviderKeyMissing(tool: ProviderKeyTool, accountId: string): void {
  try { noteMissing?.(tool, accountId); } catch (error) { logger.warn('The missing-key message could not be raised', { tool, accountId, error: error instanceof Error ? error.name : 'unknown' }); }
}

/**
 * The remote adapter's one call before a spawn on a worker. Hands the key in for a Copilot or Cursor session; with no key
 * saved it raises the one message naming the key to create. Any other tool does nothing. Never throws.
 */
export async function prepareProviderKeyForSpawn(nodeId: string, cliType: string, copilotProfileId: string | undefined): Promise<void> {
  const accountId = providerKeyAccountFor(cliType, copilotProfileId);
  if (!accountId || !isProviderKeyTool(cliType)) return;
  const outcome = await handInProviderKeyBeforeSpawn(nodeId, cliType, accountId);
  if (outcome === 'no_key') noteProviderKeyMissing(cliType, accountId);
}

/**
 * The account whose key a session needs, or null when it needs none (another tool, or a Copilot session with no account).
 * Synchronous so a spawn that needs no key does not wait a turn for nothing.
 */
export function providerKeyAccountFor(cliType: string, copilotProfileId: string | undefined): string | null {
  if (!isProviderKeyTool(cliType)) return null;
  return cliType === 'cursor' ? CURSOR_KEY_ACCOUNT_ID : copilotProfileId ?? null;
}
