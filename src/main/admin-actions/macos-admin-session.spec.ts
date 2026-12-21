import { EventEmitter } from 'node:events';
import type { spawn } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';
import { FILEVAULT_LOGIN_PROMPT, READBACK_MARKER } from './macos-admin-command';
import { runMacosAdminScript } from './macos-admin-session';

const PASSWORD = 'placeholder-admin-pass';
const REMOTE_COMMAND = '/usr/bin/su ctadmin -c \'/bin/echo hi\'';

class FakeSsh extends EventEmitter {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  written: string[] = [];
  stdin = Object.assign(new EventEmitter(), { write: (text: string) => { this.written.push(text); this.onWrite?.(text); return true; } });
  killed = false;
  onWrite?: (text: string) => void;
  kill(): boolean { this.killed = true; this.emit('close', null); return true; }
  say(text: string): void { this.stdout.emit('data', Buffer.from(text)); }
  exit(code: number): void { this.emit('close', code); }
}

function harness(script: (ssh: FakeSsh) => void) {
  const ssh = new FakeSsh();
  const spawnProcess = vi.fn(() => { queueMicrotask(() => script(ssh)); return ssh; });
  const run = (extra: { password?: string; timeoutMs?: number; fileVaultLogin?: { user: string; password: string }; restartsMac?: boolean } = {}) => runMacosAdminScript({
    sshTarget: ['ct-test-mac'], remoteCommand: REMOTE_COMMAND, password: extra.password ?? PASSWORD,
    ...(extra.timeoutMs === undefined ? {} : { timeoutMs: extra.timeoutMs }),
    ...(extra.fileVaultLogin ? { fileVaultLogin: extra.fileVaultLogin } : {}),
    ...(extra.restartsMac ? { restartsMac: true } : {}),
    spawnProcess: spawnProcess as unknown as typeof spawn,
  });
  return { ssh, spawnProcess, run };
}

describe('the test Mac administrator session', () => {
  it('asks ssh for a terminal and keeps the password out of the command line and the environment', async () => {
    const { spawnProcess, run } = harness((ssh) => { ssh.say(`${READBACK_MARKER}\r\n0\r\n`); ssh.exit(0); });
    await run();
    const [file, args, options] = spawnProcess.mock.calls[0] as unknown as [string, string[], Record<string, unknown>];
    expect(file).toBe('ssh');
    expect(args).toEqual(expect.arrayContaining(['-tt', 'BatchMode=yes', 'ct-test-mac', REMOTE_COMMAND]));
    expect(JSON.stringify([file, args, options])).not.toContain(PASSWORD);
    expect(options['env']).toBeUndefined();
  });

  it('types the password only at the su and sudo prompts, and returns just the read-back lines', async () => {
    const { ssh, run } = harness((fake) => {
      fake.onWrite = (text) => {
        if (fake.written.length === 1) { expect(text).toBe(`${PASSWORD}\n`); fake.say('\r\nAIOSUDOPROMPT:'); }
        else { fake.say(`\r\n${READBACK_MARKER}\r\n0\r\n0\r\n`); fake.exit(0); }
      };
      fake.say('Password:');
    });
    await expect(run()).resolves.toEqual({ ok: true, readback: ['0', '0'] });
    expect(ssh.written).toEqual([`${PASSWORD}\n`, `${PASSWORD}\n`]);
  });

  it('never answers anything that is not a password prompt', async () => {
    const { ssh, run } = harness((fake) => { fake.say(`Last login: today\r\nPassword reset notice\r\n${READBACK_MARKER}\r\nok\r\n`); fake.exit(0); });
    await run();
    expect(ssh.written).toEqual([]);
  });

  it('never answers a prompt, or reads a refused login, in what the Mac prints after the read-back marker', async () => {
    // The restart log is the Mac's own log text: a line that looks like a prompt or a failed login is only data.
    const { ssh, run } = harness((fake) => {
      fake.say(`${READBACK_MARKER}\r\nloginwindow: Authentication failure for user\r\nSorry, try again\r\nPassword:`);
      fake.say(`\r\nAIOSUDOPROMPT:`);
      fake.exit(0);
    });
    await expect(run()).resolves.toEqual({
      ok: true, readback: ['loginwindow: Authentication failure for user', 'Sorry, try again', 'Password:', 'AIOSUDOPROMPT:'],
    });
    expect(ssh.written).toEqual([]);
  });

  it('removes the password from what comes back even if the terminal echoes it', async () => {
    const { run } = harness((fake) => { fake.say(`${PASSWORD}\r\n${READBACK_MARKER}\r\n${PASSWORD}\r\nsafe\r\n`); fake.exit(0); });
    const outcome = await run();
    expect(outcome).toEqual({ ok: true, readback: ['[hidden]', 'safe'] });
    expect(JSON.stringify(outcome)).not.toContain(PASSWORD);
  });

  it('stops at once and does not try again when the administrator login is refused', async () => {
    const { ssh, run } = harness((fake) => {
      fake.onWrite = () => { fake.say('\r\nsu: Sorry\r\n'); };
      fake.say('Password:');
    });
    await expect(run()).resolves.toEqual({ ok: false, reason: 'wrong_password' });
    expect(ssh.written).toHaveLength(1);
    expect(ssh.killed).toBe(true);
  });

  it('gives up after a few prompts instead of typing the password forever', async () => {
    const { ssh, run } = harness((fake) => {
      fake.onWrite = () => { fake.say('\r\nAIOSUDOPROMPT:'); };
      fake.say('Password:');
    });
    await expect(run()).resolves.toEqual({ ok: false, reason: 'command_failed' });
    expect(ssh.written).toHaveLength(4);
  });

  it('reports each failure with a fixed reason and no output', async () => {
    const unreachable = harness((fake) => { fake.say('ssh: connect to host failed'); fake.exit(255); });
    await expect(unreachable.run()).resolves.toEqual({ ok: false, reason: 'unreachable' });
    const failed = harness((fake) => { fake.say('something went wrong'); fake.exit(1); });
    await expect(failed.run()).resolves.toEqual({ ok: false, reason: 'command_failed' });
    const noReadback = harness((fake) => { fake.say('finished'); fake.exit(0); });
    await expect(noReadback.run()).resolves.toEqual({ ok: false, reason: 'command_failed' });
    const noSsh = harness((fake) => { fake.emit('error', new Error('spawn ssh ENOENT')); });
    await expect(noSsh.run()).resolves.toEqual({ ok: false, reason: 'unreachable' });
  });

  it('times out and kills ssh', async () => {
    const { ssh, run } = harness(() => undefined);
    await expect(run({ timeoutMs: 10 })).resolves.toEqual({ ok: false, reason: 'timeout' });
    expect(ssh.killed).toBe(true);
  });

  it('refuses a password that could not be typed at a prompt, without starting ssh', async () => {
    const { spawnProcess, run } = harness(() => undefined);
    await expect(run({ password: '' })).resolves.toEqual({ ok: false, reason: 'wrong_password' });
    await expect(run({ password: 'two\nlines' })).resolves.toEqual({ ok: false, reason: 'wrong_password' });
    expect(spawnProcess).not.toHaveBeenCalled();
  });

  describe('the FileVault login for an authenticated restart', () => {
    const PLIST_PASSWORD = 'pa<ss>&word';

    it('types a one-line plist with the login only after the ready line, and only once', async () => {
      const { ssh, spawnProcess, run } = harness((fake) => {
        fake.say(`stuff\r\n${FILEVAULT_LOGIN_PROMPT}\r\n`);
        fake.say(`more ${FILEVAULT_LOGIN_PROMPT}\r\n`);
        fake.exit(0);
      });
      ssh.onWrite = undefined;
      await run({ fileVaultLogin: { user: 'suas', password: PLIST_PASSWORD } });
      expect(ssh.written).toHaveLength(1);
      const sent = ssh.written[0]!;
      expect(sent.endsWith('</plist>\n')).toBe(true);
      expect(sent.trimEnd().split('\n')).toHaveLength(1);
      expect(sent).toContain('<key>Username</key><string>suas</string>');
      expect(sent).toContain('<key>Password</key><string>pa&lt;ss&gt;&amp;word</string>');
      expect(JSON.stringify(spawnProcess.mock.calls)).not.toContain('pa<ss>');
    });

    it('does not send the login when the script was not asked for it, or never reaches the ready line', async () => {
      const off = harness((fake) => { fake.say(`${FILEVAULT_LOGIN_PROMPT}\r\n${READBACK_MARKER}\r\nx\r\n`); fake.exit(0); });
      await off.run();
      expect(off.ssh.written).toEqual([]);
      const refused = harness((fake) => { fake.say(`${READBACK_MARKER}\r\nAIO-REFUSED-NOT-SUPPORTED\r\n`); fake.exit(0); });
      await expect(refused.run({ fileVaultLogin: { user: 'suas', password: PLIST_PASSWORD } })).resolves.toEqual({ ok: true, readback: ['AIO-REFUSED-NOT-SUPPORTED'] });
      expect(refused.ssh.written).toEqual([]);
    });

    it('removes the login, even in its plist form, from anything that comes back', async () => {
      const { run } = harness((fake) => {
        fake.say(`${READBACK_MARKER}\r\n<string>pa&lt;ss&gt;&amp;word</string>\r\npa<ss>&word\r\n`);
        fake.exit(0);
      });
      const outcome = await run({ fileVaultLogin: { user: 'suas', password: PLIST_PASSWORD } });
      expect(JSON.stringify(outcome)).not.toContain('pa<ss>');
      expect(JSON.stringify(outcome)).not.toContain('pa&lt;ss');
    });

    it('hides both logins, the administrator\'s and the FileVault user\'s, from anything that comes back', async () => {
      const { run } = harness((fake) => {
        fake.say(`${READBACK_MARKER}\r\n${PASSWORD} and ${PLIST_PASSWORD} and pa&lt;ss&gt;&amp;word\r\n`);
        fake.exit(0);
      });
      const outcome = await run({ fileVaultLogin: { user: 'suas', password: PLIST_PASSWORD } });
      expect(JSON.stringify(outcome)).not.toContain(PASSWORD);
      expect(JSON.stringify(outcome)).not.toContain('pa<ss>');
      expect(JSON.stringify(outcome)).not.toContain('pa&lt;ss');
    });

    it('refuses an empty FileVault password without starting ssh', async () => {
      const { spawnProcess, run } = harness(() => undefined);
      await expect(run({ fileVaultLogin: { user: 'suas', password: '' } })).resolves.toEqual({ ok: false, reason: 'wrong_password' });
      expect(spawnProcess).not.toHaveBeenCalled();
    });

    it('refuses a password that a terminal line could not carry, without starting ssh', async () => {
      const { spawnProcess, run } = harness(() => undefined);
      await expect(run({ fileVaultLogin: { user: 'suas', password: 'tab\there' } })).resolves.toEqual({ ok: false, reason: 'wrong_password' });
      await expect(run({ fileVaultLogin: { user: 'suas', password: 'a'.repeat(1000) } })).resolves.toEqual({ ok: false, reason: 'wrong_password' });
      expect(spawnProcess).not.toHaveBeenCalled();
    });

    it('counts ssh dropping after the read-back as success only when the script restarts the Mac', async () => {
      const script = (fake: FakeSsh) => { fake.say(`${READBACK_MARKER}\r\nAIO-RESTART-REQUESTED\r\n`); fake.exit(255); };
      await expect(harness(script).run({ restartsMac: true })).resolves.toEqual({ ok: true, readback: ['AIO-RESTART-REQUESTED'] });
      await expect(harness(script).run()).resolves.toEqual({ ok: false, reason: 'unreachable' });
      const early = harness((fake) => { fake.say('ssh: connect failed'); fake.exit(255); });
      await expect(early.run({ restartsMac: true })).resolves.toEqual({ ok: false, reason: 'unreachable' });
    });
  });
});
