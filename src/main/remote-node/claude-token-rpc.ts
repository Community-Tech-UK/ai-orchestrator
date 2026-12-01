import { z } from 'zod/v4';
import { LEGACY_ACCOUNT_PROFILE_ID, PROVIDER_ACCOUNT_PROFILE_ID_PATTERN } from '../../shared/types/provider-account.types';

/**
 * Private worker RPC for Claude one-year tokens (Route A of the sign-in plan). Two jobs, both over a verified encrypted
 * connection only:
 *
 * - mint: the worker that holds the signed-in browser runs `claude setup-token` and sends the token it prints back to
 *   the controller, which stores it in Bitwarden. The token travels on one dedicated worker-to-controller request
 *   (`deliver`), never on a result, a notification or a terminal stream.
 * - hand-in: the controller gives a worker the account's token, held in the worker's memory only, so a session started
 *   there can read it from `CLAUDE_CODE_OAUTH_TOKEN`. Nothing is written to disk on the worker.
 *
 * Nothing in these schemas is ever formatted into an error, a log line or a tool result.
 */

const profileId = z.string().regex(PROVIDER_ACCOUNT_PROFILE_ID_PATTERN).refine((value) => value !== LEGACY_ACCOUNT_PROFILE_ID);
const mintId = z.uuid();
const token = z.string().regex(/^sk-ant-oat01-[A-Za-z0-9_-]{20,400}$/);

/** Explicit local worker policy, like the Codex one. The remote config.update RPC cannot switch it on. */
export const ClaudeTokenPolicySchema = z.object({ enabled: z.literal(true) }).strict();

/** Only these sites may be asked to approve a Claude token. */
export const CLAUDE_AUTHORIZE_ORIGINS: readonly string[] = ['https://claude.ai', 'https://claude.com', 'https://platform.claude.com'];

export const ClaudeTokenHandInParamsSchema = z.object({ profileId, token, expiresAt: z.number().int().positive() }).strict();
export const ClaudeTokenHandInAckSchema = z.object({ held: z.literal(true) }).strict();

/** Switching an account off: the worker forgets any token it holds for it. */
export const ClaudeTokenDropParamsSchema = z.object({ profileId }).strict();

export const ClaudeTokenMintStartParamsSchema = z.object({ mintId, profileId }).strict();
export const ClaudeTokenMintOwnedParamsSchema = z.object({ mintId }).strict();
/** The one-time code the approval page shows, to be typed into the waiting command (browser to command). */
export const ClaudeTokenMintCodeParamsSchema = z.object({ mintId, code: z.string().regex(/^[A-Za-z0-9_#.~-]{8,512}$/) }).strict();

export const ClaudeTokenMintViewSchema = z.object({
  mintId,
  state: z.enum(['starting', 'awaiting_approval', 'awaiting_code', 'delivering', 'done', 'failed', 'cancelled', 'expired']),
  /** The approval page address; present only while the command waits for approval. Never the token. */
  authorizeUrl: z.url().max(4000).optional(),
  error: z.enum(['unsupported_output', 'process_failed', 'output_limit', 'operation_expired', 'delivery_failed', 'executable_unavailable']).optional(),
}).strict();

/** Worker to controller: the token the command printed. Private socket route only. */
export const ClaudeTokenDeliverParamsSchema = z.object({ mintId, token }).strict();
export const ClaudeTokenDeliverAckSchema = z.object({ delivered: z.literal(true) }).strict();

export type ClaudeTokenHandInParams = z.infer<typeof ClaudeTokenHandInParamsSchema>;
export type ClaudeTokenMintView = z.infer<typeof ClaudeTokenMintViewSchema>;
export type ClaudeTokenDeliverParams = z.infer<typeof ClaudeTokenDeliverParamsSchema>;

/** The approval page address, if it is on one of the allowed Claude sites. */
export function allowedClaudeAuthorizeUrl(value: string): string | null {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && CLAUDE_AUTHORIZE_ORIGINS.includes(url.origin) ? url.toString() : null;
  } catch { return null; }
}
