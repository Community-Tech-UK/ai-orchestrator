import { describe, expect, it, vi } from 'vitest';
import { readTestMacAdminPassword } from './test-mac-admin-password';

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
    await expect(readTestMacAdminPassword(d)).resolves.toBe(PASSWORD);
    expect(run.mock.calls.map(call => call[0])).toEqual([
      ['get', 'username', 'CT testing Mac (cts-macbook-pro)'],
      ['get', 'password', 'CT testing Mac (cts-macbook-pro)'],
    ]);
    expect(run.mock.calls[0]![1]).toEqual({ session: 'bw-session-placeholder' });
  });

  it('unlocks the vault once when it is locked, and tells James what to do when it stays locked', async () => {
    const unlocking = deps({ session: undefined, unlockedSession: 'fresh-session-placeholder' });
    await expect(readTestMacAdminPassword(unlocking.deps)).resolves.toBe(PASSWORD);
    expect(unlocking.unlock).toHaveBeenCalledTimes(1);
    const stuck = deps({ session: undefined });
    await expect(readTestMacAdminPassword(stuck.deps)).rejects.toThrow('Bitwarden is locked in Harness');
    expect(stuck.run).not.toHaveBeenCalled();
  });

  it('refuses an item that is not the ctadmin login, before reading its password', async () => {
    const { run, deps: d } = deps({ reply: () => ({ stdout: 'someone-else\n', stderr: '', code: 0 }) });
    await expect(readTestMacAdminPassword(d)).rejects.toThrow('is not the ctadmin login');
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('fails with a plain message, and no command output, when Harness\'s copy of the vault lacks the item', async () => {
    const { deps: d } = deps({ reply: () => ({ stdout: '', stderr: `Not found. secret detail ${PASSWORD}`, code: 1 }) });
    const failure = await readTestMacAdminPassword(d).catch((error: Error) => error);
    expect((failure as Error).message).toContain('could not read the item');
    expect((failure as Error).message).not.toContain('secret detail');
    expect((failure as Error).message).not.toContain(PASSWORD);
  });
});
