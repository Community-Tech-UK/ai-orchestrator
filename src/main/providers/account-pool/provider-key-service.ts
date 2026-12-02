/**
 * Keeps each Copilot and Cursor key: takes one when James pastes it in, hands it to sessions, and says so once when a
 * session needed a key that was never saved (Route A of the sign-in plan).
 *
 * Saving a Copilot key asks GitHub which account it belongs to, and refuses one for a different account from the one the
 * Copilot account uses, so a session can never run under someone else's seat. A Cursor key cannot be checked this way
 * (Cursor offers no call that names the account), so it is trusted as pasted and the settings page says so.
 *
 * The key is kept in Bitwarden only and read from it every time a session starts, so a key removed or replaced there
 * is never handed on from a stale copy in this process.
 */

import { providerName } from '../../../shared/display-names';
import { CURSOR_KEY_ACCOUNT_ID, type ProviderKeyProblem, type ProviderKeySaveResult, type ProviderKeyStatus, type ProviderKeyTool } from '../../../shared/types/provider-key.types';
import { getLogger } from '../../logging/logger';
import type { NotificationInput } from '../../notifications/notification-service';
import { redactAllSecrets } from '../../security/secret-redaction';
import { SIGN_IN_NEEDS_YOU_NOTIFICATION_KIND } from './provider-sign-in-repair';
import type { GithubLoginResult } from './provider-key-identity';
import { checkProviderKey, describeMissingProviderKey, describeProviderKeyProblem } from './provider-key-rules';
import type { ProviderKeyStore } from './provider-key-store';

const logger = getLogger('ProviderKeyService');
const PROBLEM_CODES = new Set<string>(['vault_locked', 'vault_organization_not_configured', 'vault_organization_mismatch']);

/** What the service needs to know about an account. Copilot accounts come from its own account list; Cursor has one. */
export interface ProviderKeyAccount {
  label: string;
  /** Copilot only: the GitHub login the account is expected to be, when it has been verified before. */
  expectedLogin: string | null;
  /** Copilot only. A key reaches github.com only; another host keeps its own login. */
  host: string;
}

export interface ProviderKeyServiceDependencies {
  store: Pick<ProviderKeyStore, 'save' | 'read'>;
  getAccount(tool: ProviderKeyTool, accountId: string): ProviderKeyAccount | null;
  probeGithubLogin(key: string): Promise<GithubLoginResult>;
  notify(input: NotificationInput): boolean;
  resolveNotice(resolveKey: string): void;
  now?: () => number;
}

function noticeKey(tool: ProviderKeyTool, accountId: string): string {
  return `${SIGN_IN_NEEDS_YOU_NOTIFICATION_KIND}:${tool}:${accountId}:key-missing`;
}

/** Only a short fixed code leaves a vault failure: its own message can carry text from the vault. */
function problemOf(error: unknown): ProviderKeyProblem {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && PROBLEM_CODES.has(code) ? code as ProviderKeyProblem : 'save_failed';
}

export class ProviderKeyService {
  /** Accounts James has been told about, until a key is saved for them. */
  private readonly told = new Set<string>();

  constructor(private readonly deps: ProviderKeyServiceDependencies) {}

  /** Check, verify and save a pasted key. The key is never returned, logged or put in an error. */
  async save(tool: ProviderKeyTool, accountId: string, pasted: string): Promise<ProviderKeySaveResult> {
    const refuse = (problem: ProviderKeyProblem): ProviderKeySaveResult => ({ ok: false, problem, message: describeProviderKeyProblem(tool, problem) });
    const account = this.deps.getAccount(tool, accountId);
    if (!account || (tool === 'copilot' && account.host !== 'github.com')) return refuse('unknown_account');
    const key = pasted.trim();
    const checked = checkProviderKey(tool, key);
    if (!checked.ok) return refuse(checked.problem);
    let login: string | undefined;
    if (tool === 'copilot') {
      const found = await this.deps.probeGithubLogin(key);
      if (found.outcome === 'rejected') return refuse('github_rejected_key');
      if (found.outcome === 'unreachable') return refuse('github_unreachable');
      if (account.expectedLogin !== null && found.login.toLowerCase() !== account.expectedLogin.toLowerCase()) return refuse('wrong_github_account');
      login = found.login;
    }
    const savedAt = this.now();
    try {
      await this.deps.store.save({ tool, accountId, account: account.label, key, savedAt, ...(login ? { login } : {}) });
    } catch (error) {
      logger.warn('A provider key was not saved', { tool, accountId, problem: problemOf(error) });
      return refuse(problemOf(error));
    }
    this.clearNotice(tool, accountId);
    return { ok: true, savedAt };
  }

  /** Whether a key is saved and when. A vault that cannot be read reports no key and why. */
  async status(tool: ProviderKeyTool, accountId: string): Promise<ProviderKeyStatus & { problem?: ProviderKeyProblem }> {
    try {
      const stored = await this.deps.store.read(tool, accountId);
      return stored ? { tool, accountId, present: true, savedAt: stored.savedAt } : { tool, accountId, present: false };
    } catch (error) {
      return { tool, accountId, present: false, problem: problemOf(error) };
    }
  }

  /** The key a session for this account should use, or null. Never throws. */
  async keyFor(tool: ProviderKeyTool, accountId: string): Promise<string | null> {
    try {
      return (await this.deps.store.read(tool, accountId))?.key ?? null;
    } catch {
      return null;
    }
  }

  /**
   * A session for this account started and Harness holds no key for it: say so once, naming the key to create and
   * where. Cleared when a key is saved. Never repeated for the same account, however many computers are affected.
   */
  noteMissing(tool: ProviderKeyTool, accountId: string): void {
    const slot = this.slot(tool, accountId);
    if (this.told.has(slot)) return;
    const account = this.deps.getAccount(tool, accountId);
    if (!account) return;
    const key = noticeKey(tool, accountId);
    const shown = this.deps.notify({
      kind: SIGN_IN_NEEDS_YOU_NOTIFICATION_KIND,
      title: `${providerName(tool, { long: true })} sign-in needs you`,
      body: redactAllSecrets(describeMissingProviderKey(tool, account.label)).slice(0, 500),
      urgency: 'normal',
      fingerprintFields: { tool, accountId, cause: 'key-missing' },
      resolveKey: key,
      cooldownKey: key,
    });
    if (shown) this.told.add(slot);
  }

  private clearNotice(tool: ProviderKeyTool, accountId: string): void {
    if (this.told.delete(this.slot(tool, accountId))) this.deps.resolveNotice(noticeKey(tool, accountId));
  }

  private slot(tool: ProviderKeyTool, accountId: string): string {
    return `${tool}/${accountId}`;
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }
}

/** The account a Cursor key belongs to: Cursor has no accounts in Harness, so there is one. */
export function cursorKeyAccount(): ProviderKeyAccount & { id: string } {
  return { id: CURSOR_KEY_ACCOUNT_ID, label: providerName('cursor'), expectedLogin: null, host: 'cursor.com' };
}
