import type { ChildProcess } from 'child_process';
import { EventEmitter } from 'events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { manageProcessGroup, requireProcessGroups } from './process-group';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function fakeChild(pid?: number): ChildProcess {
  return Object.assign(new EventEmitter(), { pid }) as ChildProcess;
}

describe('owned process-group safety', () => {
  it.each([0, 1, process.pid])('never signals unsafe group ID %s', (pid) => {
    const kill = vi.spyOn(process, 'kill').mockReturnValue(true);
    const group = manageProcessGroup(fakeChild(pid), vi.fn());
    expect(group.finish()).toContain('invalid owned process group');
    expect(kill).not.toHaveBeenCalled();
  });

  it('does not signal anything after a failed spawn without a PID', () => {
    const kill = vi.spyOn(process, 'kill').mockReturnValue(true);
    const group = manageProcessGroup(fakeChild(), vi.fn());
    expect(group.finish()).toBeUndefined();
    expect(kill).not.toHaveBeenCalled();
  });

  it('surfaces unexpected group-kill failures without a single-PID fallback', () => {
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => {
      throw Object.assign(new Error('fixture permission failure'), { code: 'EPERM' });
    });
    const group = manageProcessGroup(fakeChild(12345), vi.fn());
    expect(group.finish()).toContain('fixture permission failure');
    expect(kill.mock.calls).toEqual([[-12345, 'SIGKILL']]);
  });

  it('does not signal a group again after its leader exits and cleanup succeeds', () => {
    const kill = vi.spyOn(process, 'kill').mockReturnValue(true);
    const child = fakeChild(12345);
    const group = manageProcessGroup(child, vi.fn());
    child.emit('exit', 0);
    expect(group.finish()).toBeUndefined();
    expect(kill.mock.calls).toEqual([[-12345, 'SIGKILL']]);
  });

  it('does not re-arm a grace timer when cancellation arrives after group cleanup', () => {
    vi.spyOn(process, 'kill').mockReturnValue(true);
    const timer = vi.spyOn(globalThis, 'setTimeout');
    const group = manageProcessGroup(fakeChild(12345), vi.fn());
    try {
      group.finish();
      group.terminate();
      expect(timer).not.toHaveBeenCalled();
    } finally {
      group.finish();
    }
  });

  it('fails clearly on a Windows execution host', () => {
    vi.stubGlobal('process', { ...process, platform: 'win32' });
    expect(() => requireProcessGroups()).toThrow('Run benchmark agents and tests on macOS or Linux. Windows model servers remain supported.');
  });
});
