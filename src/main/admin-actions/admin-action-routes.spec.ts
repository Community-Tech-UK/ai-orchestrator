import { describe, expect, it, vi } from 'vitest';
import { runAdminRoute, type AdminRouteDeps } from './admin-action-routes';

const PASSWORD = 'placeholder-admin-pass';
const USER_PASSWORD = 'placeholder-user-pass';
const FOLDER = '/Users/suas/remote-checks';

function deps(overrides: Partial<AdminRouteDeps> = {}): AdminRouteDeps & {
  getTestMacPassword: ReturnType<typeof vi.fn>; runMacosScript: ReturnType<typeof vi.fn>; runWindowsAction: ReturnType<typeof vi.fn>;
} {
  return {
    sshTargetFor: vi.fn(() => ['some-host']),
    getTestMacPassword: vi.fn(async (login: { user: string }) => (login.user === 'suas' ? USER_PASSWORD : PASSWORD)),
    runMacosScript: vi.fn(async () => ({ ok: true as const, readback: ['0', '0'] })),
    runWindowsAction: vi.fn(async () => ({ ok: true as const, message: 'done' })),
    ...overrides,
  } as never;
}

describe('administrator routes', () => {
  it('sends a test Mac action through su and checks the read-back', async () => {
    const d = deps();
    await expect(runAdminRoute({ node: 'ct-test-mac', action: 'macos-auto-updates-off' }, d)).resolves.toEqual({ ok: true });
    const call = d.runMacosScript.mock.calls[0]![0] as { sshTarget: string[]; remoteCommand: string; password: string };
    expect(call.sshTarget).toEqual(['some-host']);
    expect(call.remoteCommand).toMatch(/^\/usr\/bin\/su ctadmin -c '.*AutomaticallyInstallMacOSUpdates -bool false.*'$/);
    expect(call.remoteCommand).not.toContain(PASSWORD);
    expect(call.password).toBe(PASSWORD);
  });

  it('fails when the Mac\'s read-back does not show the change', async () => {
    const d = deps({ runMacosScript: vi.fn(async () => ({ ok: true as const, readback: ['1', '1'] })) });
    const outcome = await runAdminRoute({ node: 'ct-test-mac', action: 'macos-auto-updates-off' }, d);
    expect(outcome).toMatchObject({ ok: false, message: expect.stringContaining('reading the setting back did not show the change') });
  });

  it.each([
    ['unreachable', 'could not reach the test Mac'],
    ['wrong_password', 'refused the administrator login'],
    ['timeout', 'did not finish in time'],
    ['command_failed', 'did not finish cleanly'],
  ] as const)('turns a %s failure into a fixed plain message', async (reason, words) => {
    const d = deps({ runMacosScript: vi.fn(async () => ({ ok: false as const, reason })) });
    const outcome = await runAdminRoute({ node: 'ct-test-mac', action: 'macos-spotlight-exclude-path', path: FOLDER }, d);
    expect(outcome).toMatchObject({ ok: false, message: expect.stringContaining(words) });
  });

  it('returns the restart log text as the result, and passes a longer time limit', async () => {
    const d = deps({ runMacosScript: vi.fn(async () => ({ ok: true as const, readback: ['Boot times', 'a line', 'AIO-RESTART-LOG-END'] })) });
    await expect(runAdminRoute({ node: 'ct-test-mac', action: 'macos-restart-log' }, d)).resolves.toEqual({ ok: true, output: 'Boot times\na line' });
    expect(d.runMacosScript.mock.calls[0]![0]).toMatchObject({ timeoutMs: 180_000 });
    expect(d.runMacosScript.mock.calls[0]![0]).not.toHaveProperty('fileVaultLogin');
    expect(d.getTestMacPassword.mock.calls.map(c => (c[0] as { user: string }).user)).toEqual(['ctadmin']);
  });

  it('fails the restart log when the script did not reach its end', async () => {
    const d = deps({ runMacosScript: vi.fn(async () => ({ ok: true as const, readback: ['Boot times'] })) });
    await expect(runAdminRoute({ node: 'ct-test-mac', action: 'macos-restart-log' }, d)).resolves.toMatchObject({ ok: false });
  });

  it('asks the session to supply the FileVault login for an authenticated restart, and reports success without output', async () => {
    const d = deps({ runMacosScript: vi.fn(async () => ({ ok: true as const, readback: ['AIO-RESTART-REQUESTED'] })) });
    await expect(runAdminRoute({ node: 'ct-test-mac', action: 'macos-authrestart' }, d)).resolves.toEqual({ ok: true });
    const call = d.runMacosScript.mock.calls[0]![0] as Record<string, unknown>;
    // The administrator's login runs the script; the restart unlocks for suas, who Harness runs as.
    expect(call).toMatchObject({ fileVaultLogin: { user: 'suas', password: USER_PASSWORD }, restartsMac: true, password: PASSWORD });
    expect(d.getTestMacPassword.mock.calls.map(c => (c[0] as { user: string }).user)).toEqual(['ctadmin', 'suas']);
    expect(String(call['remoteCommand'])).not.toContain(PASSWORD);
    expect(String(call['remoteCommand'])).not.toContain(USER_PASSWORD);
    expect(JSON.stringify({ ...call, password: undefined, fileVaultLogin: undefined })).not.toMatch(/placeholder-(admin|user)-pass/);
  });

  it.each([
    ['AIO-REFUSED-NOT-SUPPORTED', 'cannot do an authenticated restart'],
    ['AIO-REFUSED-NOT-FILEVAULT-USER', 'list of FileVault users'],
    ['AIO-RESTART-REFUSED', 'refused the authenticated restart'],
  ])('refuses the authenticated restart with a plain reason when the Mac says %s', async (line, words) => {
    const d = deps({ runMacosScript: vi.fn(async () => ({ ok: true as const, readback: [line] })) });
    const outcome = await runAdminRoute({ node: 'ct-test-mac', action: 'macos-authrestart' }, d);
    expect(outcome).toMatchObject({ ok: false, message: expect.stringContaining(words) });
    expect((outcome as { message: string }).message).toContain('not restarted');
  });

  it('stops before connecting when the suas login cannot be read for an authenticated restart', async () => {
    const d = deps({ getTestMacPassword: vi.fn(async (login: { user: string }) => {
      if (login.user === 'suas') throw new Error('Harness\'s copy of Bitwarden could not read the item.');
      return PASSWORD;
    }) });
    await expect(runAdminRoute({ node: 'ct-test-mac', action: 'macos-authrestart' }, d)).rejects.toThrow('could not read the item');
    expect(d.runMacosScript).not.toHaveBeenCalled();
  });

  it('does not read the password when the command cannot be built', async () => {
    const d = deps();
    await expect(runAdminRoute({ node: 'ct-test-mac', action: 'macos-spotlight-exclude-path', path: '/etc/passwd' }, d)).rejects.toThrow();
    expect(d.getTestMacPassword).not.toHaveBeenCalled();
    expect(d.runMacosScript).not.toHaveBeenCalled();
  });

  it('never reads the administrator password for a Windows action, and passes no text to the PC', async () => {
    const d = deps();
    await expect(runAdminRoute({ node: 'windows-pc', action: 'windows-create-harnessmonitor' }, d)).resolves.toEqual({ ok: true });
    expect(d.runWindowsAction).toHaveBeenCalledWith('windows-create-harnessmonitor', ['some-host']);
    expect(d.getTestMacPassword).not.toHaveBeenCalled();
    expect(d.runMacosScript).not.toHaveBeenCalled();
  });

  it('reports a Windows failure with the PC\'s own plain message', async () => {
    const d = deps({ runWindowsAction: vi.fn(async () => ({ ok: false as const, reason: 'not_installed' as const, message: 'Not installed.' })) });
    await expect(runAdminRoute({ node: 'windows-pc', action: 'windows-remove-harnessmonitor' }, d)).resolves.toEqual({ ok: false, message: 'Not installed.' });
  });

  it('says so when the computer is not set up, without reading any password', async () => {
    const d = deps({ sshTargetFor: vi.fn(() => null) });
    await expect(runAdminRoute({ node: 'ct-test-mac', action: 'macos-auto-updates-on' }, d)).resolves.toMatchObject({ ok: false, message: expect.stringContaining('test Mac is not set up') });
    expect(d.getTestMacPassword).not.toHaveBeenCalled();
  });

  it('refuses a wrong-node pairing even if one reached it', async () => {
    const d = deps();
    await expect(runAdminRoute({ node: 'windows-pc', action: 'macos-auto-updates-off' }, d)).resolves.toMatchObject({ ok: false });
    await expect(runAdminRoute({ node: 'ct-test-mac', action: 'windows-create-harnessmonitor' }, d)).rejects.toThrow();
    expect(d.runMacosScript).not.toHaveBeenCalled();
    expect(d.runWindowsAction).not.toHaveBeenCalled();
  });
});
