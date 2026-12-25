import { existsSync, readdirSync } from 'node:fs';

/** Windows' own PowerShell, there only in the Windows PC's Linux space. */
export const REAL_POWERSHELL = '/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe';
const HOOKS = '/proc/sys/fs/binfmt_misc';

/** The command that starts it, spread into `spawn`. As in `run_windows` (remote-run.sh): /init when WSL's hook is gone. */
export function realPowerShell(...args: string[]): [string, string[]] {
  const hooked = existsSync(HOOKS) && readdirSync(HOOKS).some(name => name.startsWith('WSLInterop'));
  return hooked ? [REAL_POWERSHELL, args] : ['/init', [REAL_POWERSHELL, REAL_POWERSHELL, ...args]];
}
