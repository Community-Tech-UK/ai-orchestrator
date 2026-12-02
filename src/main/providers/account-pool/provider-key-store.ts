/**
 * The Copilot and Cursor keys, kept in Bitwarden (Route A of the sign-in plan).
 *
 * One login item per tool and account, named `aio/provider-key/<tool>/<account id>`, in the Community Tech organisation
 * and its collection (the vault refuses to save anywhere else). Beside the key it records the account, when it was
 * saved and, for Copilot, the GitHub login the key was checked against. Bitwarden is the only place a key lives.
 *
 * Nothing here logs, returns in a result or throws a key: the only method that returns one is `read`, for the code that
 * hands it to a session.
 */

import { PROVIDER_ACCOUNT_PROFILE_ID_PATTERN } from '../../../shared/types/provider-account.types';
import type { ProviderKeyTool } from '../../../shared/types/provider-key.types';
import { checkProviderKey } from './provider-key-rules';

/** The part of the vault this store needs. `CredentialVault.providerSecrets` is the real one. */
export interface ProviderKeyVaultPort {
  save(name: string, username: string, secret: string, fields: Readonly<Record<string, string>>): Promise<void>;
  read(name: string): Promise<{ secret: string; fields: Readonly<Record<string, string>> } | null>;
}

export interface StoredProviderKey {
  key: string;
  savedAt: number;
  /** Copilot: the GitHub login the key was checked against when it was saved. */
  login?: string;
}

export function providerKeyItemName(tool: ProviderKeyTool, accountId: string): string {
  if (!PROVIDER_ACCOUNT_PROFILE_ID_PATTERN.test(accountId)) throw new Error('invalid_account_id');
  return `aio/provider-key/${tool}/${accountId}`;
}

export class ProviderKeyStore {
  constructor(private readonly vault: () => ProviderKeyVaultPort) {}

  /** Save a key, replacing any earlier one for the same tool and account. `account` is the label James knows it by. */
  async save(input: { tool: ProviderKeyTool; accountId: string; account: string; key: string; savedAt: number; login?: string }): Promise<void> {
    if (!checkProviderKey(input.tool, input.key).ok) throw new Error('provider_key_malformed');
    await this.vault().save(providerKeyItemName(input.tool, input.accountId), input.accountId, input.key, {
      account: input.account.slice(0, 200),
      saved: new Date(input.savedAt).toISOString(),
      savedAt: String(input.savedAt),
      ...(input.login ? { login: input.login.slice(0, 64) } : {}),
    });
  }

  /** The stored key for an account, or null when there is none (or what is stored is not a key this tool accepts). */
  async read(tool: ProviderKeyTool, accountId: string): Promise<StoredProviderKey | null> {
    const item = await this.vault().read(providerKeyItemName(tool, accountId));
    if (!item || !checkProviderKey(tool, item.secret).ok) return null;
    const savedAt = Number(item.fields['savedAt']);
    if (!Number.isSafeInteger(savedAt) || savedAt <= 0) return null;
    const login = item.fields['login'];
    return { key: item.secret, savedAt, ...(login ? { login } : {}) };
  }
}
