import type { BwRunner } from '../browser-gateway/browser-credential-vault';
import type { TestMacLogin } from './admin-action-allow-list';

/**
 * Reads a test Mac login's password from Bitwarden, inside Harness, using the vault session the Browser
 * Gateway already keeps in memory. The password is returned to the secure runner and nowhere else. Errors say what
 * to do and never carry command output.
 */

export interface TestMacPasswordDeps {
  runner: BwRunner;
  /** The unlocked vault session, or undefined while the vault is locked. */
  getSession: () => string | undefined;
  /** Unlocks the vault the way the Browser screen does (needs James's hands-free unlock set up). */
  unlock: () => Promise<{ unlocked: boolean }>;
}

const LOCKED = 'Bitwarden is locked in Harness, so the test Mac login cannot be read. Unlock the vault on the Browser screen, then try again.';
const missing = (login: TestMacLogin): string => `Harness's copy of Bitwarden could not read the item "${login.vaultItem}". Sync the vault in Harness, then try again.`;

export async function readTestMacPassword(deps: TestMacPasswordDeps, login: TestMacLogin): Promise<string> {
  let session = deps.getSession();
  if (!session) {
    await deps.unlock();
    session = deps.getSession();
  }
  if (!session) throw new Error(LOCKED);

  const read = async (field: 'username' | 'password'): Promise<string> => {
    const result = await deps.runner.run(['get', field, login.vaultItem], { session });
    const value = result.stdout.replace(/\r?\n$/, '');
    if (result.code !== 0 || !value) throw new Error(missing(login));
    return value;
  };
  // Refuse to type a password that belongs to some other login.
  if ((await read('username')).trim() !== login.user) {
    throw new Error(`The Bitwarden item "${login.vaultItem}" is not the ${login.user} login.`);
  }
  return read('password');
}

/** The real Bitwarden pieces, loaded only when an administrator action actually needs them. */
export async function defaultTestMacPassword(login: TestMacLogin): Promise<string> {
  const [{ createBwRunner }, { getBrowserCredentialSession }, { unlockBrowserCredentialVault }] = await Promise.all([
    import('../browser-gateway/browser-bw-runner'),
    import('../browser-gateway/browser-credential-session'),
    import('../browser-gateway/browser-unattended-services'),
  ]);
  return readTestMacPassword({
    runner: createBwRunner(),
    getSession: () => getBrowserCredentialSession().getToken(),
    unlock: unlockBrowserCredentialVault,
  }, login);
}
