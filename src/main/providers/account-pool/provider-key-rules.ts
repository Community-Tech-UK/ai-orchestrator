/**
 * What a Copilot or Cursor key has to look like, how a session receives it, and the plain words for each way it can be
 * refused. Pure functions: nothing here reads the vault or touches a process, and no message ever contains the key.
 */

import { providerName } from '../../../shared/display-names';
import { PROVIDER_KEY_GUIDES, type ProviderKeyProblem, type ProviderKeyTool } from '../../../shared/types/provider-key.types';

/** The environment variable each tool reads its key from (GitHub's Copilot CLI docs; the Cursor CLI docs). */
export const PROVIDER_KEY_ENV: Readonly<Record<ProviderKeyTool, string>> = {
  copilot: 'COPILOT_GITHUB_TOKEN',
  cursor: 'CURSOR_API_KEY',
};

/**
 * Token kinds the Copilot CLI accepts: fine-grained personal access tokens, OAuth tokens and GitHub App user tokens.
 * A classic `ghp_` token is silently ignored by the CLI, so it is refused here with a clear reason instead.
 */
const COPILOT_KEY_PATTERN = /^(?:github_pat_[A-Za-z0-9_]{20,255}|gh[ou]_[A-Za-z0-9]{20,255})$/;
const CLASSIC_GITHUB_TOKEN = /^ghp_/;
/** The Cursor user key format is not documented, so only its shape is checked: one run of printable characters. */
const CURSOR_KEY_PATTERN = /^[\x21-\x7e]{16,512}$/;

export type ProviderKeyCheck = { ok: true } | { ok: false; problem: ProviderKeyProblem };

/** Whether a pasted key is acceptable for this tool. Surrounding whitespace is the caller's to trim. */
export function checkProviderKey(tool: ProviderKeyTool, key: string): ProviderKeyCheck {
  if (key === '') return { ok: false, problem: 'empty' };
  if (tool === 'copilot') {
    if (CLASSIC_GITHUB_TOKEN.test(key)) return { ok: false, problem: 'classic_github_token' };
    if (!/^(?:github_pat_|gh[ou]_)/.test(key)) return { ok: false, problem: 'not_a_github_token' };
    return COPILOT_KEY_PATTERN.test(key) ? { ok: true } : { ok: false, problem: 'malformed' };
  }
  return CURSOR_KEY_PATTERN.test(key) ? { ok: true } : { ok: false, problem: 'malformed' };
}

/** The variable a session for this tool gets its key in. */
export function providerKeyEnv(tool: ProviderKeyTool, key: string): Record<string, string> {
  return { [PROVIDER_KEY_ENV[tool]]: key };
}

/** The reason a key was refused, in plain words. */
export function describeProviderKeyProblem(tool: ProviderKeyTool, problem: ProviderKeyProblem): string {
  const name = providerName(tool, { long: true });
  switch (problem) {
    case 'empty': return 'Paste the key first.';
    case 'classic_github_token': return `That is an older classic GitHub token, and ${name} ignores those. Create a fine-grained token with the "Copilot Requests" permission instead.`;
    case 'not_a_github_token': return 'That does not look like a GitHub token. A fine-grained token starts with github_pat_.';
    case 'malformed': return tool === 'copilot'
      ? 'That GitHub token is not in the shape GitHub uses. Copy the whole token again.'
      : `That does not look like a ${name} key. Copy the whole key again.`;
    case 'unknown_account': return 'Harness does not know that account.';
    case 'wrong_github_account': return 'That token belongs to a different GitHub account from the one this Copilot account uses.';
    case 'github_rejected_key': return 'GitHub did not accept that token. It may have expired, or been created for an organisation instead of your own account.';
    case 'github_unreachable': return 'Harness could not reach GitHub to check the token, so it was not saved. Try again in a moment.';
    case 'vault_locked': return 'The password vault is locked, so the key could not be saved. Unlock it and try again.';
    case 'vault_organization_not_configured': return 'No Community Tech vault location is set for saving keys.';
    case 'vault_organization_mismatch': return 'The vault did not save the key in the Community Tech organisation, so it was not kept.';
    case 'save_failed': return 'The key could not be saved.';
  }
}

/** One plain message naming exactly which key to create and where, for a session that needed it and had none. */
export function describeMissingProviderKey(tool: ProviderKeyTool, accountLabel: string): string {
  const guide = PROVIDER_KEY_GUIDES[tool];
  return `${providerName(tool, { long: true })} account ${accountLabel} started a session and Harness holds no key for it, so it can only sign in on a computer where someone has signed in by hand. `
    + `Create a ${guide.keyName} at ${guide.createAt} and paste it into the key box for this account in Settings. `
    + `Harness keeps it in the password vault and gives it to sessions on every computer.`;
}
