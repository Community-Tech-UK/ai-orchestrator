import { z } from 'zod/v4';
import { PROVIDER_ACCOUNT_PROFILE_ID_PATTERN } from '../../shared/types/provider-account.types';
import { checkProviderKey } from '../providers/account-pool/provider-key-rules';

/**
 * Private worker RPC for Copilot and Cursor keys (Route A of the sign-in plan). The controller gives a worker the key for
 * an account over a verified encrypted connection only. The worker holds it in memory so a session started there can
 * read it from its environment variable; nothing is written to disk on the worker.
 *
 * Nothing in these schemas is ever formatted into an error, a log line or a tool result.
 */

const tool = z.enum(['copilot', 'cursor']);
const accountId = z.string().regex(PROVIDER_ACCOUNT_PROFILE_ID_PATTERN);

/** Explicit local worker policy, like the Codex and Claude ones. The remote config.update RPC cannot switch it on. */
export const ProviderKeyPolicySchema = z.object({ enabled: z.literal(true) }).strict();

export const ProviderKeyHandInParamsSchema = z.object({ tool, accountId, key: z.string().max(600) }).strict()
  .refine((params) => checkProviderKey(params.tool, params.key).ok);
export const ProviderKeyHandInAckSchema = z.object({ held: z.literal(true) }).strict();

/** An account that no longer has a key: the worker forgets any it holds. */
export const ProviderKeyDropParamsSchema = z.object({ tool, accountId }).strict();

export type ProviderKeyHandInParams = z.infer<typeof ProviderKeyHandInParamsSchema>;
