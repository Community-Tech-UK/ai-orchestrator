/**
 * The one-year Claude tokens, kept in Bitwarden (Route A of the sign-in plan).
 *
 * One login item per account, named `aio/claude-token/<profile id>`, in the Community Tech organisation and its
 * collection (the vault refuses to save anywhere else). Beside the token it records the account and when the token was
 * minted and ends, in plain fields. The profile record keeps the same two dates so placement and the re-mint check
 * never need the vault unlocked; Bitwarden stays the source of truth if they ever disagree.
 *
 * Nothing here logs, returns in a result or throws a token: the only method that returns one is `read`, for the code
 * that hands it to a session.
 */

import { PROVIDER_ACCOUNT_PROFILE_ID_PATTERN } from '../../../shared/types/provider-account.types';
import { claudeTokenExpiresAt, isClaudeOneYearToken } from './claude-one-year-token';

/** The part of the vault this store needs. `CredentialVault.providerSecrets` is the real one. */
export interface ClaudeTokenVaultPort {
  save(name: string, username: string, secret: string, fields: Readonly<Record<string, string>>): Promise<void>;
  read(name: string): Promise<{ secret: string; fields: Readonly<Record<string, string>> } | null>;
}

export interface StoredClaudeToken {
  token: string;
  mintedAt: number;
  expiresAt: number;
}

export function claudeTokenItemName(profileId: string): string {
  if (!PROVIDER_ACCOUNT_PROFILE_ID_PATTERN.test(profileId)) throw new Error('invalid_profile_id');
  return `aio/claude-token/${profileId}`;
}

export class ClaudeTokenStore {
  constructor(private readonly vault: () => ClaudeTokenVaultPort) {}

  /** Save a freshly minted token. `account` is the label James knows the account by, plus its email when known. */
  async save(input: { profileId: string; account: string; token: string; mintedAt: number }): Promise<{ mintedAt: number; expiresAt: number }> {
    if (!isClaudeOneYearToken(input.token)) throw new Error('claude_token_malformed');
    const expiresAt = claudeTokenExpiresAt(input.mintedAt);
    await this.vault().save(claudeTokenItemName(input.profileId), input.profileId, input.token, {
      account: input.account.slice(0, 200),
      minted: new Date(input.mintedAt).toISOString(),
      expires: new Date(expiresAt).toISOString(),
      mintedAt: String(input.mintedAt),
      expiresAt: String(expiresAt),
    });
    return { mintedAt: input.mintedAt, expiresAt };
  }

  /** The stored token for an account, or null when there is none (or what is stored is not a token). */
  async read(profileId: string): Promise<StoredClaudeToken | null> {
    const item = await this.vault().read(claudeTokenItemName(profileId));
    if (!item || !isClaudeOneYearToken(item.secret)) return null;
    const mintedAt = Number(item.fields['mintedAt']);
    if (!Number.isSafeInteger(mintedAt) || mintedAt <= 0) return null;
    const stated = Number(item.fields['expiresAt']);
    return { token: item.secret, mintedAt, expiresAt: Number.isSafeInteger(stated) && stated > mintedAt ? stated : claudeTokenExpiresAt(mintedAt) };
  }
}
