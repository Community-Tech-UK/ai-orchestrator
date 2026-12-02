import { spawn } from 'node:child_process';
import type { AdminAction } from './admin-action-allow-list';

/**
 * The Windows PC route. An administrator runs `scripts/windows-admin/install-harness-admin-actions.ps1` there once
 * and approves the Windows prompt. That registers one scheduled task per action, each running as SYSTEM with its
 * action name written into the task itself and the fixed script locked against edits by ordinary users. All Harness
 * does is ask Windows to start the task for the action; no name, argument or command travels with the request.
 * The task writes one line saying how it went into a file anyone may read, and Harness reads it back.
 *
 * Harness reaches the PC the way test runs do: ssh into the Linux side (WSL), which can start Windows programs but
 * cannot raise Windows rights by itself.
 */

export const WINDOWS_ADMIN_TASK_FOLDER = '\\HarnessAdmin\\';
export const WINDOWS_ADMIN_TASKS = {
  'windows-create-harnessmonitor': { name: 'CreateHarnessMonitor', scriptAction: 'CreateHarnessMonitor' },
  'windows-remove-harnessmonitor': { name: 'RemoveHarnessMonitor', scriptAction: 'RemoveHarnessMonitor' },
} as const satisfies Partial<Record<AdminAction, { name: string; scriptAction: string }>>;
export type WindowsAdminAction = keyof typeof WINDOWS_ADMIN_TASKS;

/** Where the task writes its one-line answer, as Windows names it and as the PC's Linux side sees it. */
export const WINDOWS_ADMIN_RESULT_FILE = 'C:\\ProgramData\\HarnessAdmin\\result.txt';
const RESULT_FILE_IN_LINUX = '/mnt/c/ProgramData/HarnessAdmin/result.txt';
const SCHTASKS = '/mnt/c/Windows/System32/schtasks.exe';

export type WindowsAdminOutcome =
  | { ok: true; message: string }
  | { ok: false; reason: 'unreachable' | 'not_installed' | 'timeout' | 'failed'; message: string };

export interface SshResult { code: number | null; stdout: string }
/** Runs one fixed command on the PC's Linux side. */
export type RunPcCommand = (remoteCommand: string) => Promise<SshResult>;

export interface WindowsAdminTaskDeps {
  runOnPc: RunPcCommand;
  sleep?: (ms: number) => Promise<void>;
  pollEveryMs?: number;
  maxPolls?: number;
}

const SSH_FAILED = 255;
const RESULT_LINE = /^(\S+)\|(CreateHarnessMonitor|RemoveHarnessMonitor)\|(OK|FAILED)\|(.*)$/;

export function sshRunnerFor(sshTarget: readonly string[], spawnProcess: typeof spawn = spawn): RunPcCommand {
  return remoteCommand => new Promise<SshResult>((resolve) => {
    const child = spawnProcess('ssh', ['-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', ...sshTarget, remoteCommand], { stdio: ['ignore', 'pipe', 'ignore'] });
    const out: Buffer[] = [];
    const timer = setTimeout(() => child.kill('SIGKILL'), 30_000);
    child.stdout?.on('data', (chunk: Buffer) => out.push(chunk));
    child.on('error', () => { clearTimeout(timer); resolve({ code: SSH_FAILED, stdout: '' }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout: Buffer.concat(out).toString('utf8') }); });
  });
}

function parseResult(text: string): { line: string; action: string; ok: boolean; message: string } | null {
  const line = text.replace(/^\uFEFF/, '').split(/\r?\n/).map(part => part.trim()).filter(Boolean).at(-1) ?? '';
  const match = RESULT_LINE.exec(line);
  // eslint-disable-next-line no-control-regex
  return match ? { line, action: match[2]!, ok: match[3] === 'OK', message: match[4]!.replace(/[\u0000-\u001f]/g, ' ').slice(0, 200) } : null;
}

/** Starts the PC's task for `action`, then waits for its answer line to change and returns it. */
export async function runWindowsAdminAction(action: WindowsAdminAction, deps: WindowsAdminTaskDeps): Promise<WindowsAdminOutcome> {
  const task = WINDOWS_ADMIN_TASKS[action];
  const sleep = deps.sleep ?? (ms => new Promise<void>(resolve => setTimeout(resolve, ms)));
  const readResult = async (): Promise<SshResult> => deps.runOnPc(`cat ${RESULT_FILE_IN_LINUX} 2>/dev/null; true`);

  const before = await readResult();
  if (before.code === SSH_FAILED || before.code === null) {
    return { ok: false, reason: 'unreachable', message: 'Harness could not reach the Windows PC.' };
  }
  const previousLine = parseResult(before.stdout)?.line ?? '';

  const started = await deps.runOnPc(`${SCHTASKS} /Run /TN '${WINDOWS_ADMIN_TASK_FOLDER}${task.name}'`);
  if (started.code === SSH_FAILED || started.code === null) {
    return { ok: false, reason: 'unreachable', message: 'Harness could not reach the Windows PC.' };
  }
  if (started.code !== 0) {
    return {
      ok: false,
      reason: 'not_installed',
      message: 'Windows would not start the administrator task. It has not been installed on the PC yet, or this Windows login may not run it. '
        + 'An administrator installs it once with install-harness-admin-actions.ps1.',
    };
  }

  for (let poll = 0; poll < (deps.maxPolls ?? 20); poll += 1) {
    await sleep(deps.pollEveryMs ?? 3000);
    const result = parseResult((await readResult()).stdout);
    if (result && result.line !== previousLine && result.action === task.scriptAction) {
      return result.ok
        ? { ok: true, message: result.message }
        : { ok: false, reason: 'failed', message: `Windows reported: ${result.message}` };
    }
  }
  return { ok: false, reason: 'timeout', message: 'The Windows PC started the task but did not report back within a minute.' };
}
