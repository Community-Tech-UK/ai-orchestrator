import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  WINDOWS_ADMIN_RESULT_FILE,
  WINDOWS_ADMIN_TASKS,
  WINDOWS_ADMIN_TASK_FOLDER,
  runWindowsAdminAction,
  type RunPcCommand,
} from './windows-admin-task';

const OLD = '2026-12-01T10:00:00.0000000Z|CreateHarnessMonitor|OK|HarnessMonitor created as a standard account.';
const NEW_CREATE = '2026-12-01T11:00:00.0000000Z|CreateHarnessMonitor|OK|HarnessMonitor created as a standard account.';
const NEW_REMOVE_FAILED = '2026-12-01T11:00:00.0000000Z|RemoveHarnessMonitor|FAILED|HarnessMonitor is an administrator, so it was left alone.';

/** A PC whose result file shows `reads` one after another (the last repeats), and whose task start answers `startCode`. */
function pc(reads: string[], startCode = 0) {
  let read = 0;
  const calls: string[] = [];
  const runOnPc: RunPcCommand = vi.fn(async (command: string) => {
    calls.push(command);
    if (command.startsWith('cat ')) return { code: 0, stdout: `${reads[Math.min(read++, reads.length - 1)] ?? ''}\r\n` };
    return { code: startCode, stdout: '' };
  });
  return { calls, deps: { runOnPc, sleep: async () => undefined, maxPolls: 3 } };
}

describe('the Windows administrator task trigger', () => {
  it('starts only the fixed task for the action, with no argument, then reports the new result line', async () => {
    const { calls, deps } = pc([OLD, OLD, NEW_CREATE]);
    await expect(runWindowsAdminAction('windows-create-harnessmonitor', deps)).resolves.toEqual({ ok: true, message: 'HarnessMonitor created as a standard account.' });
    const starts = calls.filter(call => call.includes('schtasks'));
    expect(starts).toEqual(['/mnt/c/Windows/System32/schtasks.exe /Run /TN \'\\HarnessAdmin\\CreateHarnessMonitor\'']);
  });

  it('starts the remove task for the remove action and reports a failure the script wrote', async () => {
    const { calls, deps } = pc([OLD, NEW_REMOVE_FAILED]);
    await expect(runWindowsAdminAction('windows-remove-harnessmonitor', deps)).resolves.toMatchObject({ ok: false, reason: 'failed', message: expect.stringContaining('was left alone') });
    expect(calls.some(call => call.endsWith('\\HarnessAdmin\\RemoveHarnessMonitor\''))).toBe(true);
  });

  it('does not take an old result for this run, or a result for the other action', async () => {
    const stale = pc([OLD]);
    await expect(runWindowsAdminAction('windows-create-harnessmonitor', stale.deps)).resolves.toMatchObject({ ok: false, reason: 'timeout' });
    const wrongAction = pc([OLD, NEW_REMOVE_FAILED]);
    await expect(runWindowsAdminAction('windows-create-harnessmonitor', wrongAction.deps)).resolves.toMatchObject({ ok: false, reason: 'timeout' });
  });

  it('says plainly when the task is not installed or the PC cannot be reached', async () => {
    const notInstalled = pc([OLD], 1);
    const outcome = await runWindowsAdminAction('windows-create-harnessmonitor', notInstalled.deps);
    expect(outcome).toMatchObject({ ok: false, reason: 'not_installed', message: expect.stringContaining('install-harness-admin-actions.ps1') });
    const unreachable: RunPcCommand = async () => ({ code: 255, stdout: '' });
    await expect(runWindowsAdminAction('windows-create-harnessmonitor', { runOnPc: unreachable })).resolves.toMatchObject({ ok: false, reason: 'unreachable' });
  });

  it('reads a result file with a byte order mark and ignores lines that are not results', async () => {
    const { deps } = pc([OLD, `\uFEFFgarbage|here`, NEW_CREATE]);
    await expect(runWindowsAdminAction('windows-create-harnessmonitor', deps)).resolves.toMatchObject({ ok: true });
  });
});

describe('the one-time Windows install script', () => {
  const installer = readFileSync(join(__dirname, '../../../scripts/windows-admin/install-harness-admin-actions.ps1'), 'utf8');

  it('registers exactly the tasks Harness starts, in the folder Harness names, as SYSTEM with no trigger', () => {
    expect(installer).toContain(`$folder = '${WINDOWS_ADMIN_TASK_FOLDER.replaceAll('\\', '')}'`);
    const taskActions = Object.values(WINDOWS_ADMIN_TASKS).map(task => task.scriptAction);
    expect(installer).toContain(`$taskActions = @(${taskActions.map(name => `'${name}'`).join(', ')})`);
    expect(Object.values(WINDOWS_ADMIN_TASKS).map(task => task.name)).toEqual(taskActions);
    expect(installer).toContain('New-ScheduledTaskPrincipal -UserId \'SYSTEM\'');
    expect(installer).not.toContain('New-ScheduledTaskTrigger');
    expect(installer).toContain('-File "{0}" -Action {1}');
  });

  it('lets the fixed script take only a validated action name', () => {
    const names = Object.values(WINDOWS_ADMIN_TASKS).map(task => `'${task.scriptAction}'`).join(', ');
    expect(installer).toContain(`[ValidateSet(${names})]`);
  });

  it('writes the result where Harness reads it, and keeps the account standard', () => {
    expect(installer).toContain(`$resultFile = Join-Path $env:ProgramData 'HarnessAdmin\\result.txt'`);
    expect(WINDOWS_ADMIN_RESULT_FILE).toBe('C:\\ProgramData\\HarnessAdmin\\result.txt');
    expect(installer).toContain('$account = \'HarnessMonitor\'');
    expect(installer).toContain('Add-LocalGroupMember -SID \'S-1-5-32-545\'');
    // Never adds to Administrators (S-1-5-32-544); that group is only read, to refuse touching an administrator.
    expect(installer).not.toMatch(/Add-LocalGroupMember -SID 'S-1-5-32-544'/);
    expect(installer).not.toMatch(/Add-LocalGroupMember[^\n]*Administrators/);
  });

  it('locks the folder so ordinary users cannot change the script, and limits who may start the tasks', () => {
    expect(installer).toContain('/inheritance:r');
    expect(installer).toContain('\'*S-1-5-32-545:(OI)(CI)RX\'');
    expect(installer).toContain('D:(A;;FA;;;SY)(A;;FA;;;BA)(A;;FRFX;;;$sid)');
    expect(installer).toContain('#Requires -RunAsAdministrator');
  });
});
