import { describe, expect, it, vi } from 'vitest';
import { TEST_MAC_ADMIN, TEST_MAC_USER } from './admin-action-allow-list';
import { readTestMacPassword } from './test-mac-admin-password';

const PASSWORD = 'placeholder-admin-pass';

function deps(overrides: { session?: string | undefined; unlockedSession?: string; reply?: (args: string[]) => { stdout: string; stderr: string; code: number } } = {}) {
  let session = 'session' in overrides ? overrides.session : 'bw-session-placeholder';
  const run = vi.fn(async (args: string[], _options?: { session?: string }) => (overrides.reply ?? ((a: string[]) => (
    a[1] === 'username' ? { stdout: 'ctadmin\n', stderr: '', code: 0 } : { stdout: `${PASSWORD}\n`, stderr: '', code: 0 }
  )))(args));
  const unlock = vi.fn(async () => { session = overrides.unlockedSession; return { unlocked: session !== undefined }; });
  return { run, unlock, deps: { runner: { run }, getSession: () => session, unlock } };
}

describe('reading the test Mac administrator password', () => {
  it('checks the item belongs to ctadmin, then returns the password', async () => {
    const { run, deps: d } = deps();
    await expect(readTestMacPassword(d, TEST_MAC_ADMIN)).resolves.toBe(PASSWORD);
    expect(run.mock.calls.map(call => call[0])).toEqual([
      ['get', 'username', 'CT testing Mac (cts-macbook-pro)'],
      ['get', 'password', 'CT testing Mac (cts-macbook-pro)'],
    ]);
    expect(run.mock.calls[0]![1]).toEqual({ session: 'bw-session-placeholder' });
  });

  it('unlocks the vault once when it is locked, and tells James what to do when it stays locked', async () => {
    const unlocking = deps({ session: undefined, unlockedSession: 'fresh-session-placeholder' });
    await expect(readTestMacPassword(unlocking.deps, TEST_MAC_ADMIN)).resolves.toBe(PASSWORD);
    expect(unlocking.unlock).toHaveBeenCalledTimes(1);
    const stuck = deps({ session: undefined });
    await expect(readTestMacPassword(stuck.deps, TEST_MAC_ADMIN)).rejects.toThrow('Bitwarden is locked in Harness');
    expect(stuck.run).not.toHaveBeenCalled();
  });

  it('reads the suas login from its own item, and refuses the item if it is not suas', async () => {
    const { run, deps: d } = deps({ reply: (a) => (a[1] === 'username' ? { stdout: 'suas\n', stderr: '', code: 0 } : { stdout: `${PASSWORD}\n`, stderr: '', code: 0 }) });
    await expect(readTestMacPassword(d, TEST_MAC_USER)).resolves.toBe(PASSWORD);
    expect(run.mock.calls.map(call => call[0])).toEqual([
      ['get', 'username', 'CT testing Mac - suas login and keychain (cts-macbook-pro)'],
      ['get', 'password', 'CT testing Mac - suas login and keychain (cts-macbook-pro)'],
    ]);
    const wrong = deps();
    await expect(readTestMacPassword(wrong.deps, TEST_MAC_USER)).rejects.toThrow('is not the suas login');
  });

  it('refuses an item that is not the ctadmin login, before reading its password', async () => {
    const { run, deps: d } = deps({ reply: () => ({ stdout: 'someone-else\n', stderr: '', code: 0 }) });
    await expect(readTestMacPassword(d, TEST_MAC_ADMIN)).rejects.toThrow('is not the ctadmin login');
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('fails with a plain message, and no command output, when Harness\'s copy of the vault lacks the item', async () => {
    const { deps: d } = deps({ reply: () => ({ stdout: '', stderr: `Not found. secret detail ${PASSWORD}`, code: 1 }) });
    const failure = await readTestMacPassword(d, TEST_MAC_ADMIN).catch((error: Error) => error);
    expect((failure as Error).message).toContain('could not read the item');
    expect((failure as Error).message).not.toContain('secret detail');
    expect((failure as Error).message).not.toContain(PASSWORD);
  });
});
