import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { connect, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const script = join(__dirname, 'windows-copy.js');
const { isPrivateAddress, relay, requirePort } = require('./windows-copy.js') as {
  isPrivateAddress(host: string): boolean; relay(...args: string[]): void; requirePort(value: string): number;
};

const temps: string[] = [];
const children: ReturnType<typeof spawn>[] = [];
const realHome = process.env['HOME'];
afterEach(() => {
  process.env['HOME'] = realHome;
  for (const child of children.splice(0)) child.kill('SIGKILL');
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const tempDir = () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'windows-copy-')));
  temps.push(dir);
  return dir;
};
const helper = (...args: string[]) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });

describe('windows-copy relay safety', () => {
  it('joins loopback and private-network addresses only, never a wildcard or a public address', () => {
    for (const host of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.5']) expect(isPrivateAddress(host)).toBe(true);
    for (const host of ['0.0.0.0', '::', '::1', '8.8.8.8', '172.32.0.1', 'localhost', '']) expect(isPrivateAddress(host)).toBe(false);
    expect(() => relay('0.0.0.0', '9600', '127.0.0.1', '9600')).toThrow(/never a wildcard/);
    expect(() => relay('127.0.0.1', '9600', '203.0.113.9', '9600')).toThrow(/never a wildcard/);
    expect(helper('relay', '0.0.0.0', '9600', '127.0.0.1', '9600').status).toBe(2);
  });

  it('takes a debugging port from 1024 to 65535 only', () => {
    expect(requirePort('9531')).toBe(9531);
    for (const bad of ['80', '70000', 'abc', '']) expect(() => requirePort(bad)).toThrow(/1024 to 65535/);
  });

  it('forwards one port to another', async () => {
    const target = createServer(socket => socket.end('from the copy'));
    await new Promise<void>(resolve => target.listen(0, '127.0.0.1', resolve));
    const targetPort = (target.address() as { port: number }).port;
    const free = createServer();
    await new Promise<void>(resolve => free.listen(0, '127.0.0.1', resolve));
    const listenPort = (free.address() as { port: number }).port;
    await new Promise<void>(resolve => free.close(() => resolve()));
    const child = spawn(process.execPath, [script, 'relay', '127.0.0.1', String(listenPort), '127.0.0.1', String(targetPort)], { stdio: 'ignore' });
    children.push(child);
    const answer = await new Promise<string>((resolve, reject) => {
      const attempt = (left: number) => {
        const socket = connect(listenPort, '127.0.0.1');
        let body = '';
        socket.setEncoding('utf8');
        socket.on('data', chunk => { body += chunk; });
        socket.on('end', () => resolve(body));
        socket.on('error', () => (left > 0 ? setTimeout(() => attempt(left - 1), 100) : reject(new Error('relay never listened'))));
      };
      attempt(50);
    });
    target.close();
    expect(answer).toBe('from the copy');
  });
});

describe('windows-copy live-test ownership', () => {
  it('refuses to start a copy whose data is outside the owned folder, launching nothing', () => {
    const copy = tempDir();
    mkdirSync(join(copy, 'repo', 'scripts', 'remote-checks'), { recursive: true });
    for (const name of ['live-test-copy.js']) {
      writeFileSync(join(copy, 'repo', 'scripts', 'remote-checks', name), readFileSync(join(__dirname, name)));
    }
    writeFileSync(join(copy, 'repo', 'scripts', 'localbuild.js'), readFileSync(join(__dirname, '..', 'localbuild.js')));
    const result = helper('start', copy, join(tempDir(), 'harness-data'), '9531', 'a'.repeat(40));
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/aio-lt-/);
    expect(existsSync(join(copy, 'windows-copy.json'))).toBe(false);
    expect(existsSync(join(copy, 'livetest-owner.json'))).toBe(false);
  });

  it('is not ready on an open window alone: Harness must have reported itself as the owned copy', async () => {
    const copy = tempDir();
    mkdirSync(join(copy, 'repo', 'scripts', 'remote-checks'), { recursive: true });
    writeFileSync(join(copy, 'repo', 'scripts', 'remote-checks', 'live-test-copy.js'), readFileSync(join(__dirname, 'live-test-copy.js')));
    writeFileSync(join(copy, 'repo', 'scripts', 'localbuild.js'), readFileSync(join(__dirname, '..', 'localbuild.js')));
    const server = createServer(socket => {
      socket.end('HTTP/1.1 200 OK\r\ncontent-type: application/json\r\nconnection: close\r\n\r\n[{"type": "page"}]');
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = String((server.address() as { port: number }).port);
    const asked = await new Promise<{ status: number | null; stderr: string }>((resolve) => {
      const child = spawn(process.execPath, [script, 'ready', port, copy], { stdio: ['ignore', 'ignore', 'pipe'] });
      let stderr = '';
      child.stderr.on('data', chunk => { stderr += chunk; });
      child.on('close', status => resolve({ status, stderr }));
    });
    server.close();
    expect(asked.status).toBe(1);
    expect(asked.stderr).toMatch(/not reported itself ready as the owned copy/);
  });
});

describe('windows-copy screen reader commands', () => {
  /** A folder shaped as remote-run.sh makes a copy's, holding a checkout that has the helper (or not). */
  function copyFolder({ helper = true, port = '9531' } = {}) {
    const home = tempDir();
    process.env['HOME'] = home; // the account's profile folder, which the helper (a child of this process) reads as os.homedir()
    const copy = join(home, '.aio-devapps', 'apps', port);
    mkdirSync(join(copy, 'repo', 'scripts', 'remote-checks'), { recursive: true });
    if (helper) writeFileSync(join(copy, 'repo', 'scripts', 'remote-checks', 'screen-reader.js'), readFileSync(join(__dirname, 'screen-reader.js')));
    return { home, copy };
  }
  const answerOf = (stdout: string) => JSON.parse(stdout.trim().slice('AIO_REMOTE_RESULT '.length)) as { status: string; reason?: string };

  it.each(['sr-start', 'sr-focus', 'sr-log', 'sr-stop'])('refuses a folder with no screen-reader helper in its checkout: %s', (command) => {
    const { copy } = copyFolder({ helper: false });
    const result = helper(command, copy);
    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(/no screen-reader helper/);
    expect(result.stdout).toBe('');
  });

  it.each(['sr-start', 'sr-focus', 'sr-log', 'sr-stop'])('refuses a folder that is not <home>/.aio-devapps/apps/<port>, saying so in its result line: %s', (command) => {
    const outside = tempDir();
    mkdirSync(join(outside, 'repo', 'scripts', 'remote-checks'), { recursive: true });
    writeFileSync(join(outside, 'repo', 'scripts', 'remote-checks', 'screen-reader.js'), readFileSync(join(__dirname, 'screen-reader.js')));
    writeFileSync(join(outside, 'precious.txt'), 'keep');
    const result = helper(command, outside);
    expect(result.status).toBe(0);
    expect(answerOf(result.stdout)).toMatchObject({ status: 'refused', reason: expect.stringMatching(/not a live-test copy folder/) });
    expect(readFileSync(join(outside, 'precious.txt'), 'utf8')).toBe('keep');
  });

  it('answers a stop for a copy with no screen reader that there was nothing to stop, and a log that none was started', () => {
    const { copy } = copyFolder();
    expect(answerOf(helper('sr-stop', copy).stdout)).toMatchObject({ status: 'none', processGone: true, folderGone: true });
    expect(answerOf(helper('sr-log', copy, '4').stdout)).toMatchObject({ status: 'none' });
  });

  it('stops the copy and removes it without touching the PC when it has no screen reader', () => {
    const { copy } = copyFolder();
    expect(helper('stop', copy).status).toBe(0);
    expect(helper('remove', copy).status).toBe(0);
    expect(existsSync(copy)).toBe(false);
  });
});

describe('windows-copy stop, pids and remove', () => {
  it('says nothing and stops nothing for a folder with no record', () => {
    const copy = tempDir();
    expect(helper('pids', copy)).toMatchObject({ status: 0, stdout: '' });
    expect(helper('stop', copy).status).toBe(0);
  });

  it('reports the recorded Harness process only while it is running', () => {
    const copy = tempDir();
    writeFileSync(join(copy, 'windows-copy.json'), JSON.stringify({ electron: process.pid }));
    expect(helper('pids', copy).stdout).toBe(`${process.pid}\n`);
    writeFileSync(join(copy, 'windows-copy.json'), JSON.stringify({ electron: 2_000_000_000 }));
    expect(helper('pids', copy).stdout).toBe('');
  });

  it('never stops a recorded process whose command line does not name this copy', async () => {
    const copy = tempDir();
    const stranger = spawn('sleep', ['30'], { stdio: 'ignore' });
    children.push(stranger);
    writeFileSync(join(copy, 'windows-copy.json'), JSON.stringify({ electron: stranger.pid, server: stranger.pid, relay: stranger.pid }));
    expect(helper('stop', copy).status).toBe(0);
    expect(stranger.exitCode).toBeNull();
    expect(() => process.kill(stranger.pid!, 0)).not.toThrow();
  });

  it('unlinks the shared packages before deleting a copy, leaving the install they point to', () => {
    const base = tempDir();
    const install = join(base, 'install', 'node_modules');
    const copy = join(base, 'copy');
    mkdirSync(install, { recursive: true });
    writeFileSync(join(install, 'kept.txt'), 'shared');
    mkdirSync(join(copy, 'repo'), { recursive: true });
    writeFileSync(join(copy, 'repo', 'own.txt'), 'own');
    symlinkSync(install, join(copy, 'repo', 'node_modules'), 'junction');
    expect(helper('remove', copy).status).toBe(0);
    expect(existsSync(copy)).toBe(false);
    expect(readFileSync(join(install, 'kept.txt'), 'utf8')).toBe('shared');
  });

  it('deletes everything it can when a program still holds a file, keeps its helper to retry, and finishes once it lets go', () => {
    const copy = join(tempDir(), 'copy');
    mkdirSync(join(copy, 'repo', 'src'), { recursive: true });
    mkdirSync(join(copy, 'held'), { recursive: true });
    writeFileSync(join(copy, 'windows-copy.js'), 'helper');
    writeFileSync(join(copy, 'repo', 'src', 'a.txt'), 'a');
    writeFileSync(join(copy, 'held', 'proxy.dll'), 'proxy');
    // A read-only folder stands in for a file another program has open: nothing in it can be deleted.
    chmodSync(join(copy, 'held'), 0o555);
    try {
      const first = helper('remove', copy);
      expect(first.status).toBe(1);
      expect(first.stderr).toMatch(/1 file could not be deleted because a program still has it open/);
      expect(existsSync(join(copy, 'repo'))).toBe(false);
      expect(existsSync(join(copy, 'windows-copy.js'))).toBe(true);
      expect(existsSync(join(copy, 'held', 'proxy.dll'))).toBe(true);
    } finally {
      chmodSync(join(copy, 'held'), 0o755);
    }
    expect(helper('remove', copy).status).toBe(0);
    expect(existsSync(copy)).toBe(false);
  });

  it('refuses a command it does not know', () => {
    expect(helper('format-disk')).toMatchObject({ status: 2 });
  });
});
