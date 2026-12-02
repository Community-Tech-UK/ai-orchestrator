import type { BwRunner } from '../browser-gateway/browser-credential-vault';
import { TEST_MAC_ADMIN_USER, TEST_MAC_ADMIN_VAULT_ITEM } from './admin-action-allow-list';

/**
 * Reads the test Mac administrator's password from Bitwarden, inside Harness, using the vault session the Browser
 * Gateway already keeps in memory. The password is returned to the secure runner and nowhere else. Errors say what
 * to do and never carry command output.
 */

export interface TestMacAdminPasswordDeps {
  runner: BwRunner;
  /** The unlocked vault session, or undefined while the vault is locked. */
  getSession: () => string | undefined;
  /** Unlocks the vault the way the Browser screen does (needs James's hands-free unlock set up). */
  unlock: () => Promise<{ unlocked: boolean }>;
}

const LOCKED = 'Bitwarden is locked in Harness, so the test Mac administrator login cannot be read. Unlock the vault on the Browser screen, then try again.';
const MISSING = `Harness's copy of Bitwarden could not read the item "${TEST_MAC_ADMIN_VAULT_ITEM}". Sync the vault in Harness, then try again.`;

export async function readTestMacAdminPassword(deps: TestMacAdminPasswordDeps): Promise<string> {
  let session = deps.getSession();
  if (!session) {
    await deps.unlock();
    session = deps.getSession();
  }
  if (!session) throw new Error(LOCKED);

  const read = async (field: 'username' | 'password'): Promise<string> => {
    const result = await deps.runner.run(['get', field, TEST_MAC_ADMIN_VAULT_ITEM], { session });
    const value = result.stdout.replace(/\r?\n$/, '');
    if (result.code !== 0 || !value) throw new Error(MISSING);
    return value;
  };
  // Refuse to type a password that belongs to some other login.
  if ((await read('username')).trim() !== TEST_MAC_ADMIN_USER) {
    throw new Error(`The Bitwarden item "${TEST_MAC_ADMIN_VAULT_ITEM}" is not the ${TEST_MAC_ADMIN_USER} login.`);
  }
  return read('password');
}

/** The real Bitwarden pieces, loaded only when an administrator action actually needs them. */
export async function defaultTestMacAdminPassword(): Promise<string> {
  const [{ createBwRunner }, { getBrowserCredentialSession }, { unlockBrowserCredentialVault }] = await Promise.all([
    import('../browser-gateway/browser-bw-runner'),
    import('../browser-gateway/browser-credential-session'),
    import('../browser-gateway/browser-unattended-services'),
  ]);
  return readTestMacAdminPassword({
    runner: createBwRunner(),
    getSession: () => getBrowserCredentialSession().getToken(),
    unlock: unlockBrowserCredentialVault,
  });
}
