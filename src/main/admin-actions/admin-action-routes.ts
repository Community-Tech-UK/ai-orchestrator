import { TEST_MAC_ADMIN, TEST_MAC_USER, type AdminActionRequest, type TestMacLogin } from './admin-action-allow-list';
import type { AdminRouteOutcome } from './admin-action-service';
import { buildMacosAdminCommand, suCommand } from './macos-admin-command';
import { runMacosAdminScript, type MacosAdminFailure, type MacosAdminOutcome } from './macos-admin-session';
import { runWindowsAdminAction, sshRunnerFor, type WindowsAdminOutcome, type WindowsAdminTaskDeps } from './windows-admin-task';

export interface AdminRouteDeps {
  sshTargetFor(node: AdminActionRequest['node']): readonly string[] | null;
  getTestMacPassword(login: TestMacLogin): Promise<string>;
  runMacosScript(input: {
    sshTarget: readonly string[]; remoteCommand: string; password: string;
    timeoutMs?: number; fileVaultLogin?: { user: string; password: string }; restartsMac?: boolean;
  }): Promise<MacosAdminOutcome>;
  runWindowsAction(action: Parameters<typeof runWindowsAdminAction>[0], sshTarget: readonly string[]): Promise<WindowsAdminOutcome>;
}

const MAC_FAILURES: Record<MacosAdminFailure, string> = {
  unreachable: 'Harness could not reach the test Mac over ssh.',
  wrong_password: 'The test Mac refused the administrator login from Bitwarden. Check the Bitwarden item matches the Mac, then try again.',
  timeout: 'The test Mac did not finish in time. Check it before trying again.',
  command_failed: 'The test Mac ran the command but it did not finish cleanly. Check its settings before trying again.',
};

const NOT_SET_UP: Record<AdminActionRequest['node'], string> = {
  'ct-test-mac': 'The test Mac is not set up as a remote-checks computer on this Mac, so Harness cannot reach it.',
  'windows-pc': 'The Windows PC is not set up as a remote-checks computer on this Mac, so Harness cannot reach it.',
};

async function defaults(): Promise<AdminRouteDeps> {
  const [{ findTestMachineSshTarget }, { defaultTestMacPassword }] = await Promise.all([
    import('../computers/test-machine-file'),
    import('./test-mac-admin-password'),
  ]);
  return {
    sshTargetFor: node => findTestMachineSshTarget(node),
    getTestMacPassword: defaultTestMacPassword,
    runMacosScript: runMacosAdminScript,
    runWindowsAction: (action, sshTarget) => runWindowsAdminAction(action, { runOnPc: sshRunnerFor(sshTarget) } satisfies WindowsAdminTaskDeps),
  };
}

/** Runs a request that has already been allow-listed, enabled and approved on the machine it names. */
export async function runAdminRoute(request: AdminActionRequest, injected?: AdminRouteDeps): Promise<AdminRouteOutcome> {
  const deps = injected ?? await defaults();
  const sshTarget = deps.sshTargetFor(request.node);
  if (!sshTarget) return { ok: false, message: NOT_SET_UP[request.node] };

  if (request.node === 'windows-pc') {
    if (request.action !== 'windows-create-harnessmonitor' && request.action !== 'windows-remove-harnessmonitor') {
      return { ok: false, message: `${request.action} does not run on the Windows PC.` };
    }
    const outcome = await deps.runWindowsAction(request.action, sshTarget);
    return outcome.ok ? { ok: true } : { ok: false, message: outcome.message };
  }

  // Build the command first so a bad value is refused before the password is read.
  const command = buildMacosAdminCommand(request);
  const password = await deps.getTestMacPassword(TEST_MAC_ADMIN);
  const fileVaultLogin = command.needsFileVaultLogin
    ? { user: TEST_MAC_USER.user, password: await deps.getTestMacPassword(TEST_MAC_USER) }
    : undefined;
  const outcome = await deps.runMacosScript({
    sshTarget,
    remoteCommand: suCommand(command.script),
    password,
    ...(command.timeoutMs === undefined ? {} : { timeoutMs: command.timeoutMs }),
    ...(fileVaultLogin ? { fileVaultLogin } : {}),
    ...(command.restartsMac ? { restartsMac: true } : {}),
  });
  if (!outcome.ok) return { ok: false, message: MAC_FAILURES[outcome.reason] };
  const refusal = command.refusal?.(outcome.readback);
  if (refusal) return { ok: false, message: refusal };
  return command.readbackConfirms(outcome.readback)
    ? { ok: true, ...(command.output ? { output: command.output(outcome.readback) } : {}) }
    : { ok: false, message: 'The test Mac ran the command, but reading the setting back did not show the change. Check it before trying again.' };
}
