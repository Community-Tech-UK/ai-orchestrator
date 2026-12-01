/**
 * Mints one account's Claude one-year token on a worker, end to end, from the controller (Route A of the sign-in plan).
 *
 * The steps, each refused and recorded without a secret if it fails:
 * 1. The worker that holds the signed-in browser must have an encrypted connection to this controller (the same proof
 *    the Codex device login needs) and the local policy that allows minting.
 * 2. The worker starts `claude setup-token` for the account's own home and reports the approval page address.
 * 3. The browser approver opens that page in the signed-in browser on that computer, confirms the exact account and
 *    approves. If the page shows a code to be typed back, the approver reads it privately and it is typed into the waiting
 *    command (browser to command; the model never sees it).
 * 4. The command prints the token; the worker sends it back over the encrypted connection; it is stored in Bitwarden
 *    (Community Tech organisation) with the account and mint date, and its dates are recorded on the account.
 *
 * The token exists in this process only between its arrival and the vault write, in one local variable.
 */

import { randomUUID } from 'node:crypto';
import { COORDINATOR_TO_NODE } from '../../remote-node/worker-node-rpc';
import { ClaudeTokenMintViewSchema, type ClaudeTokenMintView } from '../../remote-node/claude-token-rpc';
import type { ClaudeTokenMintRegistry } from '../../remote-node/claude-token-mint-registry';
import type { ClaudeTokenStore } from './claude-token-store';
import { CLAUDE_SETUP_TOKEN_LIFETIME_MS } from './claude-setup-token';

/** What the controller needs from its worker connection. `WorkerNodeConnectionServer` is the real one. */
export interface ClaudeTokenNodePort {
  captureConfidentialConnection(nodeId: string): (() => boolean) | null;
  sendRpc(nodeId: string, method: string, params?: unknown, timeoutMs?: number, scope?: 'service'): Promise<unknown>;
}

export type ClaudeApproverResult =
  | { outcome: 'approved' }
  | { outcome: 'needs-you'; cause: string; message: string }
  | { outcome: 'failed'; reason: string };

export type ClaudeCodeResult =
  | { outcome: 'code'; code: string }
  | { outcome: 'needs-you'; cause: string; message: string }
  | { outcome: 'failed'; reason: string };

/** The browser half: Browser Gateway on the computer that holds the signed-in browser. */
export interface ClaudeTokenBrowserApprover {
  /** Open the approval page, confirm it is for `expectedIdentity` and approve it. */
  approve(input: { url: string; nodeId: string; computerName: string; expectedIdentity: string; signal: AbortSignal }): Promise<ClaudeApproverResult>;
  /** The code the approval page is showing, read privately, for a command that waits for one. */
  readCode(input: { nodeId: string; signal: AbortSignal }): Promise<ClaudeCodeResult>;
  /** Close whatever the approval left open on that computer. Called on every end of a mint. */
  release(nodeId: string): Promise<void>;
}

export type ClaudeMintResult =
  | { outcome: 'minted'; mintedAt: number; expiresAt: number }
  | { outcome: 'failed'; reason: string }
  | { outcome: 'needs-you'; cause: string; message: string };

export interface ClaudeMintDependencies {
  node: ClaudeTokenNodePort;
  mints: Pick<ClaudeTokenMintRegistry, 'register'>;
  approver: ClaudeTokenBrowserApprover;
  store: Pick<ClaudeTokenStore, 'save' | 'read'>;
  /** Records the new token's dates on the account (never the token). */
  recordToken(profileId: string, token: { mintedAt: number; expiresAt: number }): void;
  now?: () => number;
  newMintId?: () => string;
  /** How often the worker is asked how the command is getting on. */
  pollMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

export interface ClaudeMintInput {
  profileId: string;
  /** The label James knows the account by; stored beside the token. */
  account: string;
  /** The email the browser must be signed in as. A mint without one is refused. */
  expectedIdentity: string | null;
  nodeId: string;
  computerName: string;
}

export const CLAUDE_MINT_POLL_MS = 1500;
const RPC_MS = 20_000;
const FIXED_CODE = /^[a-z0-9_:-]{1,60}$/;

/** Only a short fixed code leaves a failure: a message from the vault or the worker can carry text from either. */
function fixedCode(error: unknown): string {
  const named = (error as { code?: unknown } | null)?.code;
  const message = error instanceof Error ? error.message : '';
  return typeof named === 'string' && FIXED_CODE.test(named) ? named : FIXED_CODE.test(message) ? message : 'mint_failed';
}

export async function mintClaudeToken(deps: ClaudeMintDependencies, input: ClaudeMintInput): Promise<ClaudeMintResult> {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  if (!input.expectedIdentity) {
    return { outcome: 'needs-you', cause: 'account-identity-unknown',
      message: 'Harness does not know which email this account signs in with yet. Check the account in Settings, Accounts so its email is saved, then Harness can sign it in.' };
  }
  const lease = deps.node.captureConfidentialConnection(input.nodeId);
  if (!lease || !lease()) {
    return { outcome: 'needs-you', cause: 'encrypted-connection',
      message: `${input.computerName} is not connected to Harness over an encrypted link, so Harness will not send a sign-in token over it. Turn on the encrypted worker connection, then it can continue.` };
  }
  // A token printed with nowhere to keep it is lost, so the vault is checked (unlocked, organisation set) first.
  try { await deps.store.read(input.profileId); } catch (error) { return { outcome: 'failed', reason: fixedCode(error) }; }
  const mintId = (deps.newMintId ?? randomUUID)();
  const deadline = now() + CLAUDE_SETUP_TOKEN_LIFETIME_MS;
  const stop = new AbortController();
  let received: string | undefined;
  let unregister: () => void;
  try {
    unregister = deps.mints.register({
      nodeId: input.nodeId, mintId, expiresAt: deadline,
      accept: (token) => { received = token; },
      isCurrent: () => !stop.signal.aborted && lease() && now() < deadline,
    });
  } catch { return { outcome: 'failed', reason: 'mint_not_registered' }; }

  const call = async (method: string, params: unknown): Promise<ClaudeTokenMintView> => {
    // The proof is taken in the same step as the send: a reconnect in between cannot slip a plain socket in.
    if (!lease()) throw new Error('connection_not_encrypted');
    return ClaudeTokenMintViewSchema.parse(await deps.node.sendRpc(input.nodeId, method, params, RPC_MS, 'service'));
  };

  let started = false;
  let approved = false;
  let typedCode = false;
  try {
    let view = await call(COORDINATOR_TO_NODE.CLAUDE_TOKEN_MINT_START, { mintId, profileId: input.profileId });
    started = true;
    while (now() < deadline) {
      if (received !== undefined) break;
      if (view.state === 'failed' || view.state === 'cancelled' || view.state === 'expired') {
        return { outcome: 'failed', reason: `worker_${view.error ?? view.state}` };
      }
      if (view.state === 'awaiting_approval' && view.authorizeUrl && !approved) {
        approved = true;
        const result = await deps.approver.approve({ url: view.authorizeUrl, nodeId: input.nodeId, computerName: input.computerName,
          expectedIdentity: input.expectedIdentity, signal: stop.signal });
        if (result.outcome !== 'approved') return result.outcome === 'needs-you' ? result : { outcome: 'failed', reason: result.reason };
      } else if (view.state === 'awaiting_code' && !typedCode) {
        typedCode = true;
        const read = await deps.approver.readCode({ nodeId: input.nodeId, signal: stop.signal });
        if (read.outcome !== 'code') return read.outcome === 'needs-you' ? read : { outcome: 'failed', reason: read.reason };
        view = await call(COORDINATOR_TO_NODE.CLAUDE_TOKEN_MINT_CODE, { mintId, code: read.code });
        read.code = '';
        continue;
      }
      await sleep(deps.pollMs ?? CLAUDE_MINT_POLL_MS);
      if (received !== undefined) break;
      view = await call(COORDINATOR_TO_NODE.CLAUDE_TOKEN_MINT_READ, { mintId });
    }
    if (received === undefined) return { outcome: 'failed', reason: 'mint_timed_out' };
    const mintedAt = now();
    const token = received;
    received = undefined;
    const saved = await deps.store.save({ profileId: input.profileId, account: `${input.account} (${input.expectedIdentity})`, token, mintedAt });
    deps.recordToken(input.profileId, saved);
    return { outcome: 'minted', ...saved };
  } catch (error) {
    return { outcome: 'failed', reason: fixedCode(error) };
  } finally {
    received = undefined;
    stop.abort();
    unregister();
    await deps.approver.release(input.nodeId).catch(() => undefined);
    if (started) {
      // Best effort: the worker also stops the command by itself when it expires or the connection drops.
      void call(COORDINATOR_TO_NODE.CLAUDE_TOKEN_MINT_CANCEL, { mintId }).catch(() => undefined);
    }
  }
}
