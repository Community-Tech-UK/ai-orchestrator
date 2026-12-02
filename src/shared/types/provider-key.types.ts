/**
 * Long-lived keys for tools that take one (Route A of the sign-in plan): GitHub Copilot and Cursor.
 *
 * A key never renews, so it can be handed to a session on any computer without two computers revoking each other. It
 * lives in Bitwarden (Community Tech organisation, never the personal vault) and reaches a session as an environment
 * variable. These types carry no key: only the name of the tool, the account it belongs to and when it was saved.
 */

export type ProviderKeyTool = 'copilot' | 'cursor';

export const PROVIDER_KEY_TOOLS: readonly ProviderKeyTool[] = ['copilot', 'cursor'];

export function isProviderKeyTool(value: unknown): value is ProviderKeyTool {
  return value === 'copilot' || value === 'cursor';
}

/** Cursor has no accounts in Harness, so its one key is stored under this name. Copilot uses its account profile id. */
export const CURSOR_KEY_ACCOUNT_ID = 'default';

/** What a saved key looks like to the rest of the app: that it exists, and when it was saved. Never the key. */
export interface ProviderKeyStatus {
  tool: ProviderKeyTool;
  accountId: string;
  present: boolean;
  /** Epoch ms. Present only when a key is saved. */
  savedAt?: number;
}

/** Why a key was not saved. Each has plain wording in `describeProviderKeyProblem`. */
export type ProviderKeyProblem =
  | 'empty'
  | 'classic_github_token'
  | 'not_a_github_token'
  | 'malformed'
  | 'unknown_account'
  | 'wrong_github_account'
  | 'github_rejected_key'
  | 'github_unreachable'
  | 'vault_locked'
  | 'vault_organization_not_configured'
  | 'vault_organization_mismatch'
  | 'save_failed';

export type ProviderKeySaveResult =
  | { ok: true; savedAt: number }
  | { ok: false; problem: ProviderKeyProblem; message: string };

/** Where to create each tool's key, in the words James is told. Shown beside the key box and in the one message. */
export interface ProviderKeyGuide {
  /** What the key is called, such as "fine-grained personal access token". */
  keyName: string;
  /** The page to create it on, as a plain address. */
  createAt: string;
  /** The steps, short and in order. */
  steps: readonly string[];
}

export const PROVIDER_KEY_GUIDES: Readonly<Record<ProviderKeyTool, ProviderKeyGuide>> = {
  copilot: {
    keyName: 'fine-grained personal access token',
    createAt: 'https://github.com/settings/personal-access-tokens/new',
    steps: [
      'Sign in to GitHub as the account this Copilot account uses.',
      'Create a fine-grained personal access token with your own account as the owner.',
      'Under account permissions, allow "Copilot Requests".',
      'Copy the token (it starts with github_pat_) and paste it into the key box in Settings.',
      'An older classic token (it starts with ghp_) does not work, so do not use one.',
    ],
  },
  cursor: {
    keyName: 'user API key',
    createAt: 'https://cursor.com/dashboard',
    steps: [
      'Sign in to Cursor with the account Harness should use.',
      'In the dashboard, open the API keys (or integrations) section and create a user API key (an admin key does not work).',
      'Copy the key and paste it into the key box in Settings.',
    ],
  },
};
