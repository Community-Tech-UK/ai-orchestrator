import type { ChildProcess } from 'child_process';

export function requireProcessGroups(): void {
  if (process.platform === 'win32') {
    throw new Error('Run benchmark agents and tests on macOS or Linux. Windows model servers remain supported.');
  }
}

/** Only for children spawned with detached:true, which creates their own POSIX group. */
export function manageProcessGroup(child: ChildProcess, forceFinish: () => void): {
  terminate: () => void;
  killNow: () => void;
  finish: () => string | undefined;
} {
  let escalationTimer: ReturnType<typeof setTimeout> | undefined;
  let cleanupError: string | undefined;
  let hardStopped = false;
  const signal = (kind: NodeJS.Signals): void => {
    if (hardStopped) return;
    const pid = child.pid;
    if (pid === undefined) return; // A failed spawn owns no process group.
    if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid) {
      cleanupError = 'Cannot stop benchmark subprocesses: invalid owned process group.';
      return;
    }
    try {
      process.kill(-pid, kind);
      if (kind === 'SIGKILL') hardStopped = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ESRCH') {
        hardStopped = true;
      } else {
        cleanupError = `Cannot stop benchmark subprocesses: ${(error as Error).message}`;
      }
    }
  };
  // A leader can exit while descendants ignore TERM or hold inherited pipes.
  // Stop the owned group on exit, before waiting for those pipes to close.
  const onExit = (): void => signal('SIGKILL');
  child.once('exit', onExit);
  return {
    killNow: () => signal('SIGKILL'),
    terminate: () => {
      if (escalationTimer !== undefined || hardStopped) return;
      signal('SIGTERM');
      escalationTimer = setTimeout(() => {
        signal('SIGKILL');
        child.stdin?.destroy();
        child.stdout?.destroy();
        child.stderr?.destroy();
        forceFinish();
      }, 5_000);
    },
    finish: () => {
      if (escalationTimer !== undefined) clearTimeout(escalationTimer);
      signal('SIGKILL');
      child.removeListener('exit', onExit);
      return cleanupError;
    },
  };
}
