import { describe, expect, it, vi } from 'vitest';
import { runAdminRoute, type AdminRouteDeps } from './admin-action-routes';

const PASSWORD = 'placeholder-admin-pass';
const FOLDER = '/Users/suas/remote-checks';

function deps(overrides: Partial<AdminRouteDeps> = {}): AdminRouteDeps & {
  getTestMacAdminPassword: ReturnType<typeof vi.fn>; runMacosScript: ReturnType<typeof vi.fn>; runWindowsAction: ReturnType<typeof vi.fn>;
} {
  return {
    sshTargetFor: vi.fn(() => ['some-host']),
    getTestMacAdminPassword: vi.fn(async () => PASSWORD),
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
    ['timeout', 'did not finish within a minute'],
    ['command_failed', 'did not finish cleanly'],
  ] as const)('turns a %s failure into a fixed plain message', async (reason, words) => {
    const d = deps({ runMacosScript: vi.fn(async () => ({ ok: false as const, reason })) });
    const outcome = await runAdminRoute({ node: 'ct-test-mac', action: 'macos-spotlight-exclude-path', path: FOLDER }, d);
    expect(outcome).toMatchObject({ ok: false, message: expect.stringContaining(words) });
  });

  it('does not read the password when the command cannot be built', async () => {
    const d = deps();
    await expect(runAdminRoute({ node: 'ct-test-mac', action: 'macos-spotlight-exclude-path', path: '/etc/passwd' }, d)).rejects.toThrow();
    expect(d.getTestMacAdminPassword).not.toHaveBeenCalled();
    expect(d.runMacosScript).not.toHaveBeenCalled();
  });

  it('never reads the administrator password for a Windows action, and passes no text to the PC', async () => {
    const d = deps();
    await expect(runAdminRoute({ node: 'windows-pc', action: 'windows-create-harnessmonitor' }, d)).resolves.toEqual({ ok: true });
    expect(d.runWindowsAction).toHaveBeenCalledWith('windows-create-harnessmonitor', ['some-host']);
    expect(d.getTestMacAdminPassword).not.toHaveBeenCalled();
    expect(d.runMacosScript).not.toHaveBeenCalled();
  });

  it('reports a Windows failure with the PC\'s own plain message', async () => {
    const d = deps({ runWindowsAction: vi.fn(async () => ({ ok: false as const, reason: 'not_installed' as const, message: 'Not installed.' })) });
    await expect(runAdminRoute({ node: 'windows-pc', action: 'windows-remove-harnessmonitor' }, d)).resolves.toEqual({ ok: false, message: 'Not installed.' });
  });

  it('says so when the computer is not set up, without reading any password', async () => {
    const d = deps({ sshTargetFor: vi.fn(() => null) });
    await expect(runAdminRoute({ node: 'ct-test-mac', action: 'macos-auto-updates-on' }, d)).resolves.toMatchObject({ ok: false, message: expect.stringContaining('test Mac is not set up') });
    expect(d.getTestMacAdminPassword).not.toHaveBeenCalled();
  });

  it('refuses a wrong-node pairing even if one reached it', async () => {
    const d = deps();
    await expect(runAdminRoute({ node: 'windows-pc', action: 'macos-auto-updates-off' }, d)).resolves.toMatchObject({ ok: false });
    await expect(runAdminRoute({ node: 'ct-test-mac', action: 'windows-create-harnessmonitor' }, d)).rejects.toThrow();
    expect(d.runMacosScript).not.toHaveBeenCalled();
    expect(d.runWindowsAction).not.toHaveBeenCalled();
  });
});
