/** How `CliUpdateService` runs an update command. */
import { execFile } from 'child_process';
import { posix as pathPosix, win32 as pathWin32 } from 'path';
import { buildCliSpawnOptions } from './cli-environment';
import { runLiveTestUpdateProcess, type LiveTestUpdate } from './live-test-cli-updater';

function quoteWindowsShellCommand(command: string): string {
  return `"${command.replace(/"/g, '""')}"`;
}

export function defaultExecFileAsync(
  file: string,
  args: string[],
  timeoutMs: number,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  options: { liveTestUpdate?: LiveTestUpdate } = {},
): Promise<{ stdout: string; stderr: string }> {
  if (options.liveTestUpdate) return runLiveTestUpdateProcess(options.liveTestUpdate, file, args, timeoutMs, platform);
  return new Promise((resolve, reject) => {
    const spawnOptions = buildCliSpawnOptions(env, platform);
    // npm installs into the Node it runs on, and both npm and self-updaters
    // that call it find that Node through PATH. The shared PATH lists the
    // newest nvm Node first, so a CLI under an older one would be installed
    // again beside the newest and never updated itself. Windows npm shims
    // already prefer the Node next to them.
    if (platform !== 'win32' && pathPosix.isAbsolute(file)) {
      spawnOptions.env = {
        ...spawnOptions.env,
        PATH: `${pathPosix.dirname(file)}:${spawnOptions.env?.['PATH'] ?? ''}`,
      };
    }
    const fileForExec = platform === 'win32' && spawnOptions.shell && pathWin32.isAbsolute(file)
      ? quoteWindowsShellCommand(file)
      : file;
    execFile(fileForExec, args, {
      timeout: timeoutMs,
      maxBuffer: 10 * 1024 * 1024,
      ...spawnOptions,
    }, (error, stdout, stderr) => {
      if (error) {
        reject(Object.assign(error, { stdout, stderr }));
        return;
      }
      resolve({ stdout, stderr });
    });
  });
}
