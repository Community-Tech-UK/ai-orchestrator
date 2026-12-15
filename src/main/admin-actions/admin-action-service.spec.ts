import { EventEmitter } from 'node:events';
import type { spawn } from 'node:child_process';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const logged = vi.hoisted(() => ({ calls: [] as unknown[][] }));
vi.mock('../logging/logger', () => ({
  getLogger: () => ({
    info: (...args: unknown[]) => { logged.calls.push(args); },
    warn: (...args: unknown[]) => { logged.calls.push(args); },
    error: (...args: unknown[]) => { logged.calls.push(args); },
    debug: (...args: unknown[]) => { logged.calls.push(args); },
  }),
}));

import { ADMIN_ACTIONS_SETTING_OFF, runAdminAction, type AdminActionOperations } from './admin-action-service';
import { runAdminRoute } from './admin-action-routes';
import { READBACK_MARKER } from './macos-admin-command';
import { runMacosAdminScript } from './macos-admin-session';

const PASSWORD = 'placeholder-admin-pass';
const OFF = { node: 'ct-test-mac', action: 'macos-auto-updates-off' };
const SPOTLIGHT = { node: 'ct-test-mac', action: 'macos-spotlight-exclude-path', path: '/Users/suas/remote-checks' };

function operations(overrides: Partial<AdminActionOperations> = {}) {
  return {
    isEnabled: vi.fn(() => true),
    requestApproval: vi.fn(async () => true),
    run: vi.fn(async () => ({ ok: true as const })),
    ...overrides,
  };
}

const auditEvents = () => logged.calls.filter(call => call[0] === 'Administrator action').map(call => call[1] as Record<string, unknown>);

beforeEach(() => { logged.calls.length = 0; });

describe('running an administrator action', () => {
  it('checks the allow-list, then the setting, then asks James, then runs, in that order', async () => {
    const ops = operations();
    const result = await runAdminAction('session-1', OFF, undefined, ops);
    expect(result).toEqual({ node: 'ct-test-mac', action: 'macos-auto-updates-off', summary: expect.stringContaining('now off on the test Mac') });
    expect(ops.requestApproval).toHaveBeenCalledWith('session-1', OFF, undefined);
    expect(ops.run).toHaveBeenCalledWith(OFF);
    const order = (fn: unknown) => vi.mocked(fn as () => unknown).mock.invocationCallOrder[0]!;
    expect(order(ops.isEnabled)).toBeLessThan(order(ops.requestApproval));
    expect(order(ops.requestApproval)).toBeLessThan(order(ops.run));
  });

  it('hands back what a read-only action found, and keeps it out of the log', async () => {
    const ops = operations({ run: vi.fn(async () => ({ ok: true as const, output: 'boot line 1\nboot line 2' })) });
    const result = await runAdminAction('session-1', { node: 'ct-test-mac', action: 'macos-restart-log' }, undefined, ops);
    expect(result).toEqual({ node: 'ct-test-mac', action: 'macos-restart-log', summary: expect.stringContaining('nothing was changed'), output: 'boot line 1\nboot line 2' });
    expect(JSON.stringify(logged.calls)).not.toContain('boot line');
  });

  it('asks before an authenticated restart and runs nothing without approval', async () => {
    const ops = operations({ requestApproval: vi.fn(async () => false) });
    await expect(runAdminAction('session-1', { node: 'ct-test-mac', action: 'macos-authrestart' }, undefined, ops)).rejects.toThrow('not approved');
    expect(ops.run).not.toHaveBeenCalled();
  });

  it.each([
    ['an unknown action', { node: 'ct-test-mac', action: 'macos-erase-disk' }],
    ['a free-form command', { node: 'ct-test-mac', action: 'id; whoami' }],
    ['the wrong computer for the action', { node: 'windows-pc', action: 'macos-auto-updates-off' }],
    ['a folder with shell characters', { ...SPOTLIGHT, path: '/Users/suas/work/a;id' }],
    ['a folder outside the allowed roots', { ...SPOTLIGHT, path: '/etc' }],
    ['no request at all', null],
  ])('refuses %s before asking anyone or touching a machine, and logs the refusal', async (_label, payload) => {
    const ops = operations();
    await expect(runAdminAction('session-1', payload, undefined, ops)).rejects.toThrow(/^Refused: /);
    expect(ops.isEnabled).not.toHaveBeenCalled();
    expect(ops.requestApproval).not.toHaveBeenCalled();
    expect(ops.run).not.toHaveBeenCalled();
    expect(auditEvents()).toEqual([expect.objectContaining({ event: 'refused', requestedBySession: 'session-1', reason: 'not_allow_listed' })]);
  });

  it('refuses while the Settings switch is off, without asking James or running anything', async () => {
    const ops = operations({ isEnabled: vi.fn(() => false) });
    await expect(runAdminAction('session-1', OFF, undefined, ops)).rejects.toThrow(ADMIN_ACTIONS_SETTING_OFF);
    expect(ops.requestApproval).not.toHaveBeenCalled();
    expect(ops.run).not.toHaveBeenCalled();
    expect(auditEvents()).toEqual([expect.objectContaining({ event: 'refused', reason: 'setting_off', action: 'macos-auto-updates-off' })]);
  });

  it('runs nothing without approval', async () => {
    const ops = operations({ requestApproval: vi.fn(async () => false) });
    await expect(runAdminAction('session-1', OFF, undefined, ops)).rejects.toThrow('not approved');
    expect(ops.run).not.toHaveBeenCalled();
    expect(auditEvents()).toEqual([expect.objectContaining({ event: 'not_approved', requestedBySession: 'session-1' })]);
  });

  it('runs nothing when the agent gives up while James is deciding', async () => {
    const controller = new AbortController();
    const ops = operations({ requestApproval: vi.fn(async () => { controller.abort(); return true; }) });
    await expect(runAdminAction('session-1', OFF, controller.signal, ops)).rejects.toThrow();
    expect(ops.run).not.toHaveBeenCalled();
  });

  it('logs who asked, when, which action and the outcome for a success and for a failure', async () => {
    await runAdminAction('session-1', SPOTLIGHT, undefined, operations());
    await expect(runAdminAction('session-2', OFF, undefined, operations({ run: vi.fn(async () => ({ ok: false as const, message: 'The test Mac did not finish within a minute.' })) })))
      .rejects.toThrow('did not finish within a minute');
    const events = auditEvents();
    expect(events.map(event => event['event'])).toEqual(['started', 'succeeded', 'started', 'failed']);
    expect(events[1]).toMatchObject({ requestedBySession: 'session-1', node: 'ct-test-mac', action: 'macos-spotlight-exclude-path', path: '/Users/suas/remote-checks', approvedBy: 'user' });
    expect(events[3]).toMatchObject({ requestedBySession: 'session-2', action: 'macos-auto-updates-off', outcome: 'The test Mac did not finish within a minute.' });
    for (const event of events) expect(event['at']).toEqual(expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/));
  });

  it('turns an unexpected error in the route into a logged failure', async () => {
    const ops = operations({ run: vi.fn(async () => { throw new Error('Bitwarden is locked in Harness.'); }) });
    await expect(runAdminAction('session-1', OFF, undefined, ops)).rejects.toThrow('Bitwarden is locked');
    expect(auditEvents().at(-1)).toMatchObject({ event: 'failed', outcome: 'Bitwarden is locked in Harness.' });
  });
});

describe('the administrator password through the whole route', () => {
  /** An ssh that behaves like the Mac, and even echoes the password back, to prove nothing carries it out. */
  function fakeMac(spawnCalls: unknown[][]) {
    return vi.fn((...args: unknown[]) => {
      spawnCalls.push(args);
      const ssh = Object.assign(new EventEmitter(), {
        stdout: new EventEmitter(),
        stderr: new EventEmitter(),
        stdin: Object.assign(new EventEmitter(), {
          write: (text: string) => {
            queueMicrotask(() => {
              ssh.stdout.emit('data', Buffer.from(`${text.trim()}\r\n${READBACK_MARKER}\r\n0\r\n0\r\n`));
              ssh.emit('close', 0);
            });
            return true;
          },
        }),
        kill: () => true,
      });
      queueMicrotask(() => ssh.stdout.emit('data', Buffer.from('Password:')));
      return ssh;
    });
  }

  it('keeps the login out of every output when the restart script is refused or succeeds, including a terminal echo of the plist', async () => {
    for (const reply of [`${READBACK_MARKER}\r\nAIO-REFUSED-NOT-SUPPORTED\r\n`, `${READBACK_MARKER}\r\n${PASSWORD}\r\nAIO-RESTART-REQUESTED\r\n`]) {
      logged.calls.length = 0;
      const spawnCalls: unknown[][] = [];
      const fake = vi.fn((...args: unknown[]) => {
        spawnCalls.push(args);
        const ssh = Object.assign(new EventEmitter(), {
          stdout: new EventEmitter(), stderr: new EventEmitter(),
          stdin: Object.assign(new EventEmitter(), { write: () => true }),
          kill: () => true,
        });
        queueMicrotask(() => { ssh.stdout.emit('data', Buffer.from(reply)); ssh.emit('close', 0); });
        return ssh;
      });
      const ops = operations({
        run: request => runAdminRoute(request as never, {
          sshTargetFor: () => ['ct-test-mac'],
          getTestMacAdminPassword: async () => PASSWORD,
          runMacosScript: input => runMacosAdminScript({ ...input, spawnProcess: fake as unknown as typeof spawn }),
          runWindowsAction: vi.fn() as never,
        }),
      });
      const outcome = await runAdminAction('session-1', { node: 'ct-test-mac', action: 'macos-authrestart' }, undefined, ops).catch((error: Error) => error);
      expect(JSON.stringify(spawnCalls)).not.toContain(PASSWORD);
      expect(JSON.stringify(outcome instanceof Error ? outcome.message : outcome)).not.toContain(PASSWORD);
      expect(JSON.stringify(logged.calls)).not.toContain(PASSWORD);
    }
  });

  it('never reaches a log line, an error, a result, the ssh arguments or the environment', async () => {
    const spawnCalls: unknown[][] = [];
    const fake = fakeMac(spawnCalls);
    const ops = operations({
      run: request => runAdminRoute(request as never, {
        sshTargetFor: () => ['ct-test-mac'],
        getTestMacAdminPassword: async () => PASSWORD,
        runMacosScript: input => runMacosAdminScript({ ...input, spawnProcess: fake as unknown as typeof spawn }),
        runWindowsAction: vi.fn() as never,
      }),
    });
    const result = await runAdminAction('session-1', OFF, undefined, ops);
    expect(spawnCalls).toHaveLength(1);
    expect(JSON.stringify(spawnCalls)).not.toContain(PASSWORD);
    expect(JSON.stringify(result)).not.toContain(PASSWORD);
    expect(JSON.stringify(logged.calls)).not.toContain(PASSWORD);

    // The same, when the change is refused by the Mac and the failure message is built.
    const failing = operations({
      run: request => runAdminRoute(request as never, {
        sshTargetFor: () => ['ct-test-mac'],
        getTestMacAdminPassword: async () => PASSWORD,
        runMacosScript: async () => ({ ok: false, reason: 'wrong_password' }),
        runWindowsAction: vi.fn() as never,
      }),
    });
    const failure = await runAdminAction('session-1', OFF, undefined, failing).catch((error: Error) => error);
    expect((failure as Error).message).not.toContain(PASSWORD);
    expect(JSON.stringify(logged.calls)).not.toContain(PASSWORD);
  });
});
