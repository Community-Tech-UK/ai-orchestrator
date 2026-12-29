import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, request as httpRequest, type Server } from 'node:http';
import { createRequire } from 'node:module';
import { connect, Server as NetServer, type AddressInfo } from 'node:net';
import { networkInterfaces } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OllamaCliAdapter } from '../../src/main/cli/adapters/ollama-cli-adapter';
import { classifyContextOverflow } from '../../src/main/context/ptl-retry';
import { isContextOverflowPhrase } from '../../src/main/context/context-overflow-phrases';
import { freePort } from './free-port.testing';

const require = createRequire(import.meta.url);

interface Paths { data: string; lockPort: number }
interface Folder { dir: string; owner: string; marker: string; out: string; err: string }
interface Options { action: string; overflowOn: number[]; listenPort: number; model: string; dir: string | null; nonce: string | null }
const standIn = require('./fake-ollama.js') as {
  parse(argv: string[]): Options;
  ownedPaths(data: string | undefined): Paths;
  createFakeOllama(options?: { model?: string; overflowOn?: number[]; nonce?: string | null }): { server: Server; counts(): Record<string, number> };
  namesOwnServer(command: string, dir: string, nonce: string): boolean;
  everyAddressTaken(port: number, run?: (args: string[]) => Promise<{ code: number; stdout: string; stderr: string }>): Promise<boolean>;
  serve(options: Options, deps?: { lifetimeMs?: number; recordWaitMs?: number; recordCheckMs?: number }): Promise<number>;
  start(context: { options: Options; paths: Paths; write: (text: string) => void; deps?: Record<string, unknown> }): Promise<number>;
  stop(context: { paths: Paths; write: (text: string) => void; deps?: Record<string, unknown> }): Promise<number>;
  status(context: { paths: Paths; write: (text: string) => void; deps?: Record<string, unknown> }): Promise<number>;
  main(argv: string[], env: Record<string, string | undefined>, write: (text: string) => void): Promise<number>;
};

const SCRIPT = join(__dirname, 'fake-ollama.js');
const servers: Server[] = [];
const folders: string[] = [];
const pids: number[] = [];

afterEach(() => {
  for (const server of servers.splice(0)) server.close();
  for (const pid of pids.splice(0)) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

const MARKER_TEXT = 'fake-ollama live-test folder v1\n';

/** A launch's folder and the files the script keeps in it. */
function folderOf(dir: string): Folder {
  return { dir, owner: join(dir, 'owner.json'), marker: join(dir, '.fake-ollama-folder'), out: join(dir, 'server.out'), err: join(dir, 'server.err') };
}

/** Everything in a copy's data folder named like a launch's folder (`fake-ollama-XXXXXX`), sorted. */
function named(data: string): string[] {
  if (!existsSync(data)) return [];
  return readdirSync(data).filter(name => /^fake-ollama-[A-Za-z0-9]{6}$/.test(name)).sort().map(name => join(data, name));
}

/** The folders named like a launch's that hold an owner record. */
function recorded(data: string): Folder[] {
  return named(data).map(folderOf).filter(folder => existsSync(folder.owner));
}

function ownerOf(folder: Folder): { pid: number; port: number; nonce: string } {
  return JSON.parse(readFileSync(folder.owner, 'utf8')) as { pid: number; port: number; nonce: string };
}

/** The one launch there is now in the copy's data folder. */
function launch(paths: Paths): Folder {
  const launches = recorded(paths.data);
  expect(launches.map(folder => folder.dir)).toHaveLength(1);
  return launches[0];
}

/** Marks a folder as a live-test copy's profile, as `prepareOwner` in live-test-copy.js does (`mode: null` leaves the mode out). */
function markProfile(data: string, dataPath = realpathSync(data), mode: string | null = 'dev'): void {
  const profile = { schemaVersion: 1, ...(mode === null ? {} : { mode }), dataPath };
  writeFileSync(join(data, '.aio-livetest-profile.json'), JSON.stringify(profile), { mode: 0o600 });
}

/** A copy's data folder, made as a running copy has it. */
function freshData(): string {
  const data = `/tmp/aio-lt-fo-${randomBytes(5).toString('hex')}`;
  folders.push(data);
  mkdirSync(data);
  markProfile(data);
  return data;
}

async function listening(options: Parameters<typeof standIn.createFakeOllama>[0] = {}): Promise<{ port: number; counts(): Record<string, number> }> {
  const fake = standIn.createFakeOllama(options);
  servers.push(fake.server);
  await new Promise<void>(resolve => fake.server.listen(0, '127.0.0.1', resolve));
  return { port: (fake.server.address() as AddressInfo).port, counts: fake.counts };
}

function call(port: number, method: string, path: string, body?: string): Promise<{ status: number; text: string; type: string }> {
  return new Promise((resolve, reject) => {
    const request = httpRequest({ host: '127.0.0.1', port, method, path }, (response) => {
      let text = '';
      response.on('data', (chunk) => { text += chunk; });
      response.on('end', () => resolve({ status: response.statusCode ?? 0, text, type: String(response.headers['content-type'] ?? '') }));
    });
    request.on('error', reject);
    request.end(body);
  });
}

/** Holds a copy's lock the way a start or stop does: by listening on its lock port. Resolves with the release. */
async function holdLock(paths: Paths): Promise<() => Promise<void>> {
  const holder = createServer();
  await new Promise<void>((resolve, reject) => { holder.once('error', reject); holder.listen(paths.lockPort, '127.0.0.1', resolve); });
  return () => new Promise<void>(resolve => holder.close(() => resolve()));
}

/** True while nothing holds the copy's lock port. */
async function lockIsFree(paths: Paths): Promise<boolean> {
  try { await (await holdLock(paths))(); return true; } catch { return false; }
}

/** Sends one raw HTTP request line, for targets an HTTP client refuses to send. */
function rawRequest(port: number, requestLine: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: '127.0.0.1', port }, () => { socket.write(`${requestLine}\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n`); });
    let text = '';
    socket.on('data', (chunk) => { text += chunk; });
    socket.on('end', () => resolve(text));
    socket.on('error', reject);
  });
}

const chat = (port: number, body: unknown = { model: 'livetest-local', messages: [{ role: 'user', content: 'hi' }], stream: true }) => call(port, 'POST', '/api/chat', JSON.stringify(body));

let psWorks = true;
try { execFileSync('ps', ['-ww', '-o', 'command=', '-p', String(process.pid)], { stdio: 'ignore' }); } catch { psWorks = false; }

describe('fake-ollama arguments', () => {
  it('reads the actions and options, sorts and de-duplicates the overflow turns', () => {
    expect(standIn.parse(['start'])).toMatchObject({ action: 'start', overflowOn: [], listenPort: 11434, model: 'livetest-local' });
    expect(standIn.parse(['start', '--overflow-on', '4,2,4', '--listen-port', '45000', '--model', 'tiny-1'])).toMatchObject({ overflowOn: [2, 4], listenPort: 45000, model: 'tiny-1' });
    expect(standIn.parse(['status']).action).toBe('status');
    expect(standIn.parse(['stop']).action).toBe('stop');
  });

  it('refuses anything outside the bounded interface', () => {
    for (const argv of [
      [], ['explode'], ['status', '--listen-port', '45000'], ['stop', '--overflow-on', '2'], ['start', '--env', 'X=1'],
      ['start', '--overflow-on', ''], ['start', '--overflow-on', '0'], ['start', '--overflow-on', '1001'], ['start', '--overflow-on', '2,x'],
      ['start', '--overflow-on', '1,2,3,4,5,6,7,8,9,10,11'], ['start', '--listen-port', '80'], ['start', '--listen-port', '70000'],
      ['start', '--listen-port', '4500.5'], ['start', '--model', 'Bad Name'], ['start', '--model', '../x'], ['start', '--overflow-on'],
      ['start', '--dir', '/tmp/x'], ['serve'], ['serve', '--dir', '/tmp/aio-lt-x-ollama'],
    ]) {
      expect(() => standIn.parse(argv), JSON.stringify(argv)).toThrow();
    }
  });

  it('only works on an owned copy\'s data folder', () => {
    const paths = standIn.ownedPaths('/tmp/aio-lt-abc');
    expect(paths.data).toBe('/tmp/aio-lt-abc');
    expect(paths.lockPort).toBeGreaterThanOrEqual(20_000);
    expect(paths.lockPort).toBeLessThan(30_000);
    for (const data of [undefined, '', '/Users/someone', '/tmp/aio-lt-', '/tmp/aio-lt-a/../b', '/tmp/aio-lt-a b']) {
      expect(() => standIn.ownedPaths(data), String(data)).toThrow(/owned copy/);
    }
  });
});

describe('fake-ollama server', () => {
  it('answers what the Ollama adapter and model discovery ask for', async () => {
    const { port } = await listening({ model: 'livetest-local' });
    expect(JSON.parse((await call(port, 'GET', '/api/version')).text)).toEqual({ version: '0.0.0-livetest' });
    const tags = JSON.parse((await call(port, 'GET', '/api/tags')).text) as { models: { name: string }[] };
    expect(tags.models.map(model => model.name)).toEqual(['livetest-local:latest']);
    expect(JSON.parse((await call(port, 'GET', '/api/ps')).text)).toEqual({ models: [] });
  });

  it('streams a fixed reply, or returns it whole when asked not to stream', async () => {
    const { port, counts } = await listening();
    const streamed = await chat(port);
    expect(streamed.status).toBe(200);
    expect(streamed.type).toContain('ndjson');
    const lines = streamed.text.trim().split('\n').map(line => JSON.parse(line) as { done: boolean; message: { content: string } });
    expect(lines.map(line => line.done)).toEqual([false, true]);
    expect(lines[0].message.content).toContain('Stand-in reply');
    const whole = JSON.parse((await chat(port, { model: 'x', messages: [], stream: false })).text) as { done: boolean; message: { content: string } };
    expect(whole).toMatchObject({ done: true, message: { content: expect.stringContaining('Stand-in reply') } });
    expect(counts()).toMatchObject({ chatRequests: 2, overflowsSent: 0 });
  });

  it('answers HTTP 400 with an overflow Harness recognises on exactly the chosen chat requests', async () => {
    const { port, counts } = await listening({ overflowOn: [2, 4] });
    const statuses: number[] = [];
    let overflowText = '';
    for (let turn = 1; turn <= 5; turn += 1) {
      const reply = await chat(port);
      statuses.push(reply.status);
      if (reply.status === 400) overflowText = reply.text;
    }
    expect(statuses).toEqual([200, 400, 200, 400, 200]);
    expect(isContextOverflowPhrase(overflowText)).toBe(true);
    expect(counts()).toMatchObject({ chatRequests: 5, overflowsSent: 2 });
  });

  it('is what Harness\'s own Ollama adapter turns into a context overflow, and then lets the retry through', async () => {
    const { port, counts } = await listening({ model: 'livetest-local', overflowOn: [1] });
    const adapter = new OllamaCliAdapter({ model: 'livetest-local', host: '127.0.0.1', port });
    await adapter.spawn();
    const failure = await adapter.sendMessage({ role: 'user', content: 'a long conversation' }).then(() => null, (error: Error) => error);
    expect(failure?.message).toMatch(/^Ollama API error 400/);
    expect(classifyContextOverflow({ errorText: failure!.message }).matched).toBe(true);
    const retried = await adapter.sendMessage({ role: 'user', content: 'a long conversation' });
    expect(retried.content).toContain('Stand-in reply');
    expect(counts()).toMatchObject({ chatRequests: 2, overflowsSent: 1 });
  });

  it('makes the local helper unavailable: generate is always a 500, and other paths are 404', async () => {
    const { port, counts } = await listening();
    for (let index = 0; index < 2; index += 1) expect((await call(port, 'POST', '/api/generate', '{"model":"x","prompt":"p"}')).status).toBe(500);
    expect((await call(port, 'GET', '/api/embeddings')).status).toBe(404);
    expect((await call(port, 'POST', '/v1/chat/completions', '{}')).status).toBe(404);
    expect(counts()).toMatchObject({ generateRefused: 2, otherRequests: 2, chatRequests: 0 });
  });

  it('answers a request target that is not a valid URL with a 400 and keeps answering', async () => {
    const { port, counts } = await listening();
    expect(await rawRequest(port, 'GET http://[ HTTP/1.1')).toMatch(/^HTTP\/1\.1 400 [\s\S]*not a valid URL/);
    expect((await call(port, 'GET', '/api/version')).status).toBe(200);
    expect(counts()).toMatchObject({ otherRequests: 1, chatRequests: 0 });
  });

  it('does not count a chat request whose body is not a JSON object, and keeps no content', async () => {
    const { port, counts } = await listening({ overflowOn: [1] });
    expect((await call(port, 'POST', '/api/chat', 'not json')).status).toBe(400);
    expect((await call(port, 'POST', '/api/chat', '[1]')).status).toBe(400);
    expect(counts()['chatRequests']).toBe(0);
    await chat(port, { model: 'x', messages: [{ role: 'user', content: 'SECRET-LOOKING-PLACEHOLDER-TEXT' }], stream: true });
    const status = (await call(port, 'GET', '/livetest/status')).text;
    expect(status).not.toContain('SECRET-LOOKING-PLACEHOLDER-TEXT');
    expect(Object.values(JSON.parse(status) as Record<string, unknown>).every(value => typeof value !== 'string' || value.length < 40)).toBe(true);
  });
});

describe('fake-ollama start, status and stop', () => {
  const lines = () => { const out: string[] = []; return { out, write: (text: string) => { out.push(text); } }; };
  // The command line a real ps shows for the process a launch folder's record names (that folder, the record's own nonce);
  // nothing for a process no record names.
  const ours = (paths: Paths) => (pid: number) => {
    const folder = recorded(paths.data).find(entry => ownerOf(entry).pid === pid);
    return folder ? `node ${SCRIPT} serve --dir ${folder.dir} --nonce ${ownerOf(folder).nonce} --listen-port 1` : '';
  };
  const NONCE = 'ab'.repeat(16);
  const OTHER_NONCE = 'cd'.repeat(16);
  /** A launch's folder as start leaves it: the marker and a record naming `pid`. */
  const record = (paths: Paths, pid: number, nonce = NONCE, name = 'Rec001'): Folder => {
    const folder = folderOf(join(paths.data, `fake-ollama-${name}`));
    mkdirSync(folder.dir, { recursive: true });
    writeFileSync(folder.marker, MARKER_TEXT);
    writeFileSync(folder.owner, `${JSON.stringify({ pid, port: 1, nonce })}\n`);
    return folder;
  };

  it('names a process as its own only by its exact serve launch: this folder and this launch\'s nonce', () => {
    const dir = '/tmp/aio-lt-a/fake-ollama-Abc123';
    expect(standIn.namesOwnServer(`node /x/fake-ollama.js serve --dir ${dir} --nonce ${NONCE} --listen-port 1`, dir, NONCE)).toBe(true);
    expect(standIn.namesOwnServer(`node /x/fake-ollama.js serve --dir /tmp/aio-lt-a/fake-ollama-Abc124 --nonce ${NONCE}`, dir, NONCE)).toBe(false);
    expect(standIn.namesOwnServer(`node /x/fake-ollama.js serve --dir ${dir} --nonce ${OTHER_NONCE}`, dir, NONCE)).toBe(false);
    expect(standIn.namesOwnServer(`sleep 60 ${dir}`, dir, NONCE)).toBe(false);
    // Mentions the script and the folder as arguments, which is not the stand-in's launch.
    expect(standIn.namesOwnServer(`indexer --include fake-ollama.js --directory ${dir}`, dir, NONCE)).toBe(false);
    expect(standIn.namesOwnServer(`indexer --include fake-ollama.js --directory ${dir} --nonce ${NONCE}`, dir, NONCE)).toBe(false);
    expect(standIn.namesOwnServer(`node /x/other.js serve --dir ${dir} --nonce ${NONCE}`, dir, NONCE)).toBe(false);
    expect(standIn.namesOwnServer('', dir, NONCE)).toBe(false);
    expect(standIn.namesOwnServer(`node /x/fake-ollama.js serve --dir ${dir} --nonce 00`, dir, '00')).toBe(false);
  });

  it('starts a real server, counts what it is asked, and stop ends only it and removes its folder', async () => {
    const paths = standIn.ownedPaths(freshData());
    const port = await freePort();
    const options = standIn.parse(['start', '--listen-port', String(port), '--overflow-on', '2']);
    const { out, write } = lines();
    // ps is not readable in every sandbox, so the command line a real ps would show is supplied.
    const deps = { command: ours(paths) };
    expect(await standIn.start({ options, paths, write, deps })).toBe(0);
    const folder = launch(paths);
    pids.push(ownerOf(folder).pid);
    expect(out.join('')).toContain(`"folder":${JSON.stringify(folder.dir)}`);
    expect((await chat(port)).status).toBe(200);
    expect((await chat(port)).status).toBe(400);
    const status = lines();
    expect(await standIn.status({ paths, write: status.write, deps })).toBe(0);
    expect(status.out.join('')).toContain('"chatRequests":2');
    expect(status.out.join('')).toContain('"overflowsSent":1');
    expect(await standIn.start({ options, paths, write, deps }).catch((error: Error) => error.message)).toMatch(/already running/);
    expect(await standIn.stop({ paths, write, deps })).toBe(0);
    expect(named(paths.data)).toEqual([]);
    await expect(call(port, 'GET', '/api/version')).rejects.toThrow();
  }, 30_000);

  it.runIf(psWorks)('works end to end through main() with the real process list', async () => {
    const data = freshData();
    const port = await freePort();
    const env = { AIO_DEV_USER_DATA_PATH: data };
    const { out, write } = lines();
    expect(await standIn.main(['start', '--listen-port', String(port)], env, write)).toBe(0);
    pids.push(ownerOf(launch(standIn.ownedPaths(data))).pid);
    expect(await standIn.main(['status'], env, write)).toBe(0);
    expect(await standIn.main(['stop'], env, write)).toBe(0);
    expect(named(data)).toEqual([]);
    expect(out.join('')).toContain('stopped and its folder removed');
  }, 30_000);

  it('listens on loopback only', async () => {
    const paths = standIn.ownedPaths(freshData());
    const port = await freePort();
    const options = standIn.parse(['start', '--listen-port', String(port)]);
    await standIn.start({ options, paths, write: () => {}, deps: { command: ours(paths) } });
    pids.push(ownerOf(launch(paths)).pid);
    const outside = Object.values(networkInterfaces()).flat().find(entry => entry && entry.family === 'IPv4' && !entry.internal);
    if (outside) {
      const reached = await new Promise<boolean>((resolve) => {
        const socket = connect({ host: outside.address, port, timeout: 2_000 }, () => { socket.destroy(); resolve(true); });
        socket.on('error', () => resolve(false));
        socket.on('timeout', () => { socket.destroy(); resolve(false); });
      });
      expect(reached).toBe(false);
    }
    expect((await call(port, 'GET', '/api/version')).status).toBe(200);
    await standIn.stop({ paths, write: () => {}, deps: { command: ours(paths) } });
  }, 30_000);

  // Before, macOS's check for another program on every address claimed 0.0.0.0 itself for a moment, after the probe above has
  // nothing left to see. Every listener start and stop open in this process (the lock, any check) is on loopback.
  it('never listens beyond loopback while it starts and stops, not even for a moment', async () => {
    const paths = standIn.ownedPaths(freshData());
    const port = await freePort();
    const hosts: unknown[] = [];
    const original = NetServer.prototype.listen;
    const spy = vi.spyOn(NetServer.prototype, 'listen').mockImplementation(function (this: NetServer, ...args: unknown[]) {
      hosts.push(typeof args[0] === 'object' && args[0] !== null ? (args[0] as { host?: unknown }).host : args[1]);
      return (original as (...rest: unknown[]) => NetServer).apply(this, args);
    });
    try {
      const deps = { command: ours(paths) };
      expect(await standIn.start({ options: standIn.parse(['start', '--listen-port', String(port)]), paths, write: () => {}, deps })).toBe(0);
      pids.push(ownerOf(launch(paths)).pid);
      expect(await standIn.stop({ paths, write: () => {}, deps })).toBe(0);
    } finally { spy.mockRestore(); }
    expect(hosts.length).toBeGreaterThan(0);
    expect(new Set(hosts)).toEqual(new Set(['127.0.0.1']));
  }, 30_000);

  it('reads the system\'s listening sockets to find another program on every address, and says when it cannot', async () => {
    const asked: string[][] = [];
    const lsof = (reply: { code: number; stdout?: string; stderr?: string }) => async (args: string[]) => {
      asked.push(args);
      return { stdout: '', stderr: '', ...reply };
    };
    expect(await standIn.everyAddressTaken(4000, lsof({ code: 1 }))).toBe(false);
    expect(asked[0]).toEqual(expect.arrayContaining(['-iTCP:4000', '-sTCP:LISTEN', '-a']));
    expect(await standIn.everyAddressTaken(4000, lsof({ code: 0, stdout: 'p11\nf3\nn127.0.0.1:4000\n' }))).toBe(false);
    expect(await standIn.everyAddressTaken(4000, lsof({ code: 0, stdout: 'p11\nf3\nn*:40000\n' }))).toBe(false);
    expect(await standIn.everyAddressTaken(4000, lsof({ code: 0, stdout: 'p11\nf3\nn127.0.0.1:4000\np12\nf5\nn*:4000\n' }))).toBe(true);
    await expect(standIn.everyAddressTaken(4000, lsof({ code: 1, stderr: 'lsof: something went wrong\nmore' }))).rejects.toThrow(/lsof exited 1: lsof: something went wrong$/);
    await expect(standIn.everyAddressTaken(4000, async () => { throw Object.assign(new Error('spawn /usr/sbin/lsof ENOENT'), { code: 'ENOENT' }); })).rejects.toThrow(/ENOENT/);
  });

  it.runIf(process.platform === 'darwin')('tells, with the real lsof, a listener on every address from one on loopback', async () => {
    for (const [host, taken] of [['127.0.0.1', false], ['0.0.0.0', true]] as const) {
      const other = createServer();
      servers.push(other);
      await new Promise<void>((resolve, reject) => { other.once('error', reject); other.listen(0, host, resolve); });
      expect(await standIn.everyAddressTaken((other.address() as AddressInfo).port), host).toBe(taken);
    }
  });

  // A real Ollama on every address (OLLAMA_HOST=0.0.0.0) too: on macOS a loopback-only bind would sit in front of it.
  it.each(['127.0.0.1', '0.0.0.0'])('leaves a port something else already answers on (%s) alone, and makes nothing', async (host) => {
    const paths = standIn.ownedPaths(freshData());
    const real = createServer((_request, response) => { response.writeHead(404); response.end('404 page not found'); });
    servers.push(real);
    await new Promise<void>(resolve => real.listen(0, host, resolve));
    const port = (real.address() as AddressInfo).port;
    const options = standIn.parse(['start', '--listen-port', String(port)]);
    await expect(standIn.start({ options, paths, write: () => {}, deps: { command: ours(paths) } })).rejects.toThrow(/already answers .* left alone/);
    expect(named(paths.data)).toEqual([]);
    expect((await call(port, 'GET', '/api/version')).status).toBe(404);
  }, 30_000);

  // The race the availability check alone cannot close: another service begins listening on every address after the port
  // was found free and before the stand-in binds. macOS would let the stand-in's loopback bind sit in front of it.
  it('stops itself and leaves the other service reachable when one starts on every address while the port is being claimed', async () => {
    const paths = standIn.ownedPaths(freshData());
    const port = await freePort();
    const other = createServer((_request, response) => { response.writeHead(404); response.end('404 page not found'); });
    servers.push(other);
    const portAnswers = async () => {
      await new Promise<void>((resolve, reject) => { other.once('error', reject); other.listen(port, '0.0.0.0', resolve); });
      return false;
    };
    const options = standIn.parse(['start', '--listen-port', String(port)]);
    const started = standIn.start({ options, paths, write: () => {}, deps: { command: ours(paths), portAnswers } });
    // macOS lets the loopback bind succeed, so the check after it refuses; Linux refuses the bind itself.
    const why = process.platform === 'darwin' ? /began listening on every address/ : /did not start .*EADDRINUSE/;
    const message = await started.then(() => 'started', (error: Error) => error.message);
    if (message === 'started') pids.push(ownerOf(launch(paths)).pid);
    expect(message).toMatch(why);
    expect(message).toMatch(/stand-in was stopped, and anything else answering there was left alone/);
    expect(named(paths.data)).toEqual([]);
    expect(await call(port, 'GET', '/api/version')).toMatchObject({ status: 404, text: '404 page not found' });
    expect(await lockIsFree(paths)).toBe(true);
  }, 30_000);

  it('cleans up after a server that could not be launched at all', async () => {
    const paths = standIn.ownedPaths(freshData());
    const options = standIn.parse(['start', '--listen-port', String(await freePort())]);
    await expect(standIn.start({ options, paths, write: () => {}, deps: { execPath: '/nonexistent/aio-livetest-node' } })).rejects.toThrow(/did not start .*ENOENT/);
    expect(named(paths.data)).toEqual([]);
  }, 30_000);

  // The server is launched before its record can name it; a record that cannot be saved must not leave it answering unseen.
  it('ends the server it launched when the owner record cannot be saved, so nothing answers and stop claims nothing false', async () => {
    const paths = standIn.ownedPaths(freshData());
    const port = await freePort();
    let launched = 0;
    const writeOwner = (_folder: Folder, owner: { pid: number }) => {
      launched = owner.pid;
      pids.push(owner.pid);
      throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
    };
    const options = standIn.parse(['start', '--listen-port', String(port)]);
    await expect(standIn.start({ options, paths, write: () => {}, deps: { command: ours(paths), writeOwner } }))
      .rejects.toThrow(/owner record could not be saved \(ENOSPC\); the stand-in it had launched was ended and its folder removed/);
    expect(launched).toBeGreaterThan(1);
    expect(() => process.kill(launched, 0)).toThrow();
    expect(named(paths.data)).toEqual([]);
    await expect(call(port, 'GET', '/api/version')).rejects.toThrow();
    const { out, write } = lines();
    expect(await standIn.stop({ paths, write })).toBe(0);
    expect(out.join('')).toContain('no stand-in');
    expect(await lockIsFree(paths)).toBe(true);
  }, 30_000);

  // A start that gives up must end what it launched even when the process list cannot prove the process is ours: it holds the
  // launch's own handle. Before, it asked stop, which leaves an unproven process (and its folder) alone yet said "stopped".
  it('ends its own launch when it gives up, even when the launch\'s command line cannot be read', async () => {
    const paths = standIn.ownedPaths(freshData());
    const port = await freePort();
    let launched = 0;
    const writeOwner = (target: Folder, owner: { pid: number }) => {
      launched = owner.pid;
      pids.push(owner.pid);
      writeFileSync(target.owner, `${JSON.stringify(owner)}\n`, { flag: 'wx' });
    };
    const options = standIn.parse(['start', '--listen-port', String(port)]);
    await expect(standIn.start({ options, paths, write: () => {}, deps: { command: () => '', startLimitMs: 0, writeOwner } }))
      .rejects.toThrow(/did not start .*; the stand-in was stopped, and anything else answering there was left alone/);
    expect(launched).toBeGreaterThan(1);
    expect(() => process.kill(launched, 0)).toThrow();
    expect(named(paths.data)).toEqual([]);
    // Long enough for a server that had found its record to be listening.
    await new Promise(resolve => setTimeout(resolve, 300));
    await expect(call(port, 'GET', '/api/version')).rejects.toThrow();
    const { out, write } = lines();
    expect(await standIn.stop({ paths, write })).toBe(0);
    expect(out.join('')).toContain('no stand-in');
    expect(await lockIsFree(paths)).toBe(true);
  }, 30_000);

  // The socket's idle timeout never fires while bytes keep coming, so a listener that answers in a trickle held start (and its
  // lock) past its own limit, for as long as it kept sending.
  it('gives up at its limit even when whatever took the port keeps sending a reply a little at a time', async () => {
    const paths = standIn.ownedPaths(freshData());
    const port = await freePort();
    const trickles: NodeJS.Timeout[] = [];
    const other = createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      trickles.push(setInterval(() => response.write(' '), 100));
    });
    servers.push(other);
    await new Promise<void>((resolve, reject) => { other.once('error', reject); other.listen(port, '127.0.0.1', resolve); });
    try {
      const options = standIn.parse(['start', '--listen-port', String(port)]);
      const began = Date.now();
      const message = await standIn.start({
        options, paths, write: () => {}, deps: { command: ours(paths), portAnswers: async () => false, startLimitMs: 1_000 },
      }).then(() => 'started', (error: Error) => error.message);
      expect(Date.now() - began).toBeLessThan(4_000);
      expect(message).toMatch(/did not start .*; the stand-in was stopped, and anything else answering there was left alone/);
      expect(named(paths.data)).toEqual([]);
      expect(await lockIsFree(paths)).toBe(true);
    } finally {
      for (const trickle of trickles) clearInterval(trickle);
      other.closeAllConnections();
    }
  }, 30_000);

  // A start cancelled between the launch and the record leaves a server no stop can find: it must never listen.
  it('never listens without an owner record that names its own launch, and ends by itself', async () => {
    const paths = standIn.ownedPaths(freshData());
    const port = await freePort();
    const folder = folderOf(join(paths.data, 'fake-ollama-Srv001'));
    const options = { ...standIn.parse(['start', '--listen-port', String(port)]), action: 'serve', dir: folder.dir, nonce: NONCE };
    const served = standIn.serve(options, { lifetimeMs: 60_000, recordWaitMs: 300 });
    await new Promise(resolve => setTimeout(resolve, 100));
    await expect(call(port, 'GET', '/api/version')).rejects.toThrow();
    // A record for another launch of this folder is not this one's.
    mkdirSync(folder.dir);
    writeFileSync(folder.marker, MARKER_TEXT);
    writeFileSync(folder.owner, `${JSON.stringify({ pid: process.pid, port, nonce: OTHER_NONCE })}\n`);
    expect(await served).toBe(1);
    await expect(call(port, 'GET', '/api/version')).rejects.toThrow();
  });

  it('serves only from one of a copy\'s own launch folders', async () => {
    const data = freshData();
    const base = standIn.parse(['start', '--listen-port', String(await freePort())]);
    for (const dir of [join(data, 'fake-ollama'), join(data, 'fake-ollama-ab'), join(data, 'other-Abc123'), `${data}/./fake-ollama-Abc123`, '/var/tmp/aio-lt-x/fake-ollama-Abc123']) {
      await expect(standIn.serve({ ...base, action: 'serve', dir, nonce: NONCE }, { recordWaitMs: 0 }), dir).rejects.toThrow(/fake-ollama-XXXXXX|owned copy/);
    }
  });

  // The serving path is reached straight from the command line, so it proves ownership itself, as start, status and stop do,
  // even with a whole launch folder and a record naming this very launch in place.
  it('never listens in a data folder that is not a live-test copy\'s profile, nor from a folder it did not provably make', async () => {
    const port = await freePort();
    const launchIn = (data: string): { options: Options; folder: Folder } => {
      const folder = folderOf(join(data, 'fake-ollama-Srv003'));
      mkdirSync(folder.dir);
      writeFileSync(folder.marker, MARKER_TEXT);
      writeFileSync(folder.owner, `${JSON.stringify({ pid: process.pid, port, nonce: NONCE })}\n`);
      return { options: { ...standIn.parse(['start', '--listen-port', String(port)]), action: 'serve', dir: folder.dir, nonce: NONCE }, folder };
    };

    const unmarked = mkdtempSync('/tmp/aio-lt-');
    folders.push(unmarked);
    const plain = launchIn(unmarked);
    await expect(standIn.serve(plain.options, { lifetimeMs: 60_000, recordWaitMs: 0 })).rejects.toThrow(/is not a live-test copy's profile/);
    markProfile(unmarked, realpathSync(unmarked), 'other');
    await expect(standIn.serve(plain.options, { lifetimeMs: 60_000, recordWaitMs: 0 })).rejects.toThrow(/is not a live-test copy's profile/);
    expect(readdirSync(plain.folder.dir).sort()).toEqual(['.fake-ollama-folder', 'owner.json']);

    // A copy's own profile, but a folder holding a file this script never writes is not provably its own.
    const extra = launchIn(freshData());
    writeFileSync(join(extra.folder.dir, 'other.txt'), 'keep');
    expect(await standIn.serve(extra.options, { lifetimeMs: 60_000, recordWaitMs: 0 })).toBe(1);
    expect(existsSync(join(extra.folder.dir, 'other.txt'))).toBe(true);
    await expect(call(port, 'GET', '/api/version')).rejects.toThrow();
  });

  describe('stop and recovery', () => {
    it('says so when there is nothing to stop', async () => {
      const paths = standIn.ownedPaths(freshData());
      const { out, write } = lines();
      expect(await standIn.stop({ paths, write })).toBe(0);
      expect(out.join('')).toContain('no stand-in');
    });

    it('clears a stale record whose process has gone', async () => {
      const paths = standIn.ownedPaths(freshData());
      const folder = record(paths, 4_000_000);
      expect(await standIn.stop({ paths, write: () => {}, deps: { alive: () => false } })).toBe(0);
      expect(existsSync(folder.dir)).toBe(false);
    });

    it('clears a stale record whose process id now belongs to another program, and leaves that program running', async () => {
      const paths = standIn.ownedPaths(freshData());
      const folder = record(paths, 4_000_001);
      const signals: string[] = [];
      const { out, write } = lines();
      const deps = { alive: () => true, command: () => 'sleep 60', kill: (_pid: number, signal: string) => { signals.push(signal); } };
      expect(await standIn.stop({ paths, write, deps })).toBe(0);
      expect(signals).toEqual([]);
      expect(out.join('')).toContain('is not this stand-in');
      expect(existsSync(folder.dir)).toBe(false);
    });

    it('does not assume anything about a live process whose command line cannot be read: it stays, and so does the folder', async () => {
      const paths = standIn.ownedPaths(freshData());
      const folder = record(paths, 4_000_002);
      const signals: string[] = [];
      const deps = { alive: () => true, command: () => '', kill: (_pid: number, signal: string) => { signals.push(signal); } };
      expect(await standIn.stop({ paths, write: () => {}, deps })).toBe(1);
      expect(signals).toEqual([]);
      expect(existsSync(folder.owner)).toBe(true);
      await expect(standIn.start({ options: standIn.parse(['start']), paths, write: () => {}, deps })).rejects.toThrow(/could not be read/);
      expect(named(paths.data)).toEqual([folder.dir]);
    });

    it('asks politely first, forces it only while it is still ours, and keeps the folder if it will not die', async () => {
      const paths = standIn.ownedPaths(freshData());
      const folder = record(paths, 4_000_003);
      const signals: string[] = [];
      let alive = true;
      const deps = {
        alive: () => alive, command: ours(paths), wait: async () => {},
        kill: (_pid: number, signal: string) => { signals.push(signal); if (signal === 'SIGKILL') alive = false; },
      };
      expect(await standIn.stop({ paths, write: () => {}, deps })).toBe(0);
      expect(signals).toEqual(['SIGTERM', 'SIGKILL']);
      expect(existsSync(folder.dir)).toBe(false);

      record(paths, 4_000_004);
      const stuck = { alive: () => true, command: ours(paths), wait: async () => {}, kill: () => {} };
      expect(await standIn.stop({ paths, write: () => {}, deps: stuck })).toBe(1);
      expect(existsSync(folder.owner)).toBe(true);
    });

    it('treats a process that ended just before its signal as stopped', async () => {
      const paths = standIn.ownedPaths(freshData());
      const folder = record(paths, 4_000_018);
      let alive = true;
      const kill = () => { alive = false; throw Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' }); };
      expect(await standIn.stop({ paths, write: () => {}, deps: { alive: () => alive, command: ours(paths), kill } })).toBe(0);
      expect(existsSync(folder.dir)).toBe(false);
    });

    it('does not force a process that stopped being ours after the polite signal', async () => {
      const paths = standIn.ownedPaths(freshData());
      record(paths, 4_000_005);
      const signals: string[] = [];
      let asked = false;
      const deps = {
        alive: () => true, wait: async () => {}, command: (pid: number) => (asked ? 'some other program' : ours(paths)(pid)),
        kill: (_pid: number, signal: string) => { signals.push(signal); asked = true; },
      };
      await standIn.stop({ paths, write: () => {}, deps });
      expect(signals).toEqual(['SIGTERM']);
    });

    it('stops every launch it finds, and still removes the others when one will not go', async () => {
      const paths = standIn.ownedPaths(freshData());
      const stuck = record(paths, 4_000_007, NONCE, 'Rec001');
      const stale = record(paths, 4_000_008, OTHER_NONCE, 'Rec002');
      const deps = { alive: (pid: number) => pid === 4_000_007, command: ours(paths), wait: async () => {}, kill: () => {} };
      const { out, write } = lines();
      expect(await standIn.stop({ paths, write, deps })).toBe(1);
      expect(out.join('')).toContain('"processGone":false');
      expect(existsSync(stuck.owner)).toBe(true);
      expect(existsSync(stale.dir)).toBe(false);
    });

    // The finding this design answers: a folder put in place by moving another onto its name replaced an empty folder that
    // something else had just made there. Each start now makes a folder only under a name the system gives it alone.
    it('never takes the place of a folder something else makes while it starts, and leaves that folder as it found it', async () => {
      for (const fails of [false, true]) {
        const data = freshData();
        const paths = standIn.ownedPaths(data);
        // An empty folder under the name an older version moved its folder onto, and one named like a launch's folder.
        const others = [join(data, 'fake-ollama'), join(data, 'fake-ollama-Other1')];
        const made: Record<string, number> = {};
        const writeMarker = (fd: number) => {
          writeFileSync(fd, MARKER_TEXT);
          for (const other of others) { mkdirSync(other); made[other] = statSync(other).ino; }
          if (fails) throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
        };
        const port = await freePort();
        const deps = { command: ours(paths), writeMarker };
        const started = standIn.start({ options: standIn.parse(['start', '--listen-port', String(port)]), paths, write: () => {}, deps });
        if (fails) {
          await expect(started).rejects.toThrow(/folder could not be set up \(ENOSPC\); the folder it had made was removed/);
        } else {
          expect(await started).toBe(0);
          const folder = launch(paths);
          pids.push(ownerOf(folder).pid);
          expect(others).not.toContain(folder.dir);
          const { out, write } = lines();
          expect(await standIn.stop({ paths, write, deps })).toBe(0);
          expect(out.join('')).toContain(`"leftAlone":${JSON.stringify([others[1]])}`);
        }
        for (const other of others) {
          expect(statSync(other).ino, other).toBe(made[other]);
          expect(readdirSync(other), other).toEqual([]);
        }
        expect(named(data), String(fails)).toEqual([others[1]]);
      }
    }, 30_000);

    it('never follows or touches a link named like its folder, and is not stopped by one', async () => {
      const data = freshData();
      const paths = standIn.ownedPaths(data);
      const target = `${data}-elsewhere`;
      folders.push(target);
      mkdirSync(target);
      writeFileSync(join(target, '.fake-ollama-folder'), MARKER_TEXT);
      writeFileSync(join(target, 'keep.txt'), 'keep');
      const link = join(data, 'fake-ollama-Link01');
      symlinkSync(target, link);
      const port = await freePort();
      const deps = { command: ours(paths) };
      expect(await standIn.start({ options: standIn.parse(['start', '--listen-port', String(port)]), paths, write: () => {}, deps })).toBe(0);
      pids.push(ownerOf(launch(paths)).pid);
      const { out, write } = lines();
      expect(await standIn.stop({ paths, write, deps })).toBe(0);
      expect(out.join('')).toContain(`Left alone, as not provably this script's: ${link}`);
      expect(readFileSync(join(target, 'keep.txt'), 'utf8')).toBe('keep');
      expect(readdirSync(target).sort()).toEqual(['.fake-ollama-folder', 'keep.txt']);
      expect(named(data)).toEqual([link]);
    }, 30_000);

    it('never deletes a folder it did not make: stop and start leave an ordinary directory, with or without an owner file, alone', async () => {
      const data = freshData();
      const paths = standIn.ownedPaths(data);
      const plain = join(data, 'fake-ollama-Keep01');
      const withOwner = join(data, 'fake-ollama-Keep02');
      for (const dir of [plain, withOwner]) { mkdirSync(dir); writeFileSync(join(dir, 'keep.txt'), 'keep'); }
      writeFileSync(join(withOwner, 'owner.json'), `${JSON.stringify({ pid: 4_000_010, port: 1, nonce: NONCE })}\n`);
      const signals: string[] = [];
      const { out, write } = lines();
      expect(await standIn.stop({ paths, write, deps: { alive: () => true, command: () => `node ${SCRIPT} serve --dir ${withOwner} --nonce ${NONCE}`, kill: (_pid: number, signal: string) => { signals.push(signal); } } })).toBe(0);
      expect(signals).toEqual([]);
      expect(out.join('')).toContain(`Left alone, as not provably this script's: ${plain}, ${withOwner}`);
      const port = await freePort();
      const deps = { command: ours(paths) };
      expect(await standIn.start({ options: standIn.parse(['start', '--listen-port', String(port)]), paths, write: () => {}, deps })).toBe(0);
      const folder = recorded(data).find(entry => entry.dir !== withOwner)!;
      pids.push(ownerOf(folder).pid);
      expect(await standIn.stop({ paths, write: () => {}, deps })).toBe(0);
      for (const dir of [plain, withOwner]) expect(readFileSync(join(dir, 'keep.txt'), 'utf8')).toBe('keep');
      expect(existsSync(join(withOwner, 'owner.json'))).toBe(true);
      expect(named(data)).toEqual([plain, withOwner]);
    }, 30_000);

    // A named pipe with no writer blocks an ordinary read for ever, and start and stop hold the copy's lock while they read.
    it('never waits on a named pipe in an unmarked folder: start, stop and status pass it by at once and free the lock', async () => {
      const paths = standIn.ownedPaths(freshData());
      const folder = folderOf(join(paths.data, 'fake-ollama-Fifo01'));
      mkdirSync(folder.dir);
      execFileSync('mkfifo', [folder.owner]);
      const deps = { alive: () => true, command: ours(paths), portAnswers: async () => true };
      await expect(standIn.start({ options: standIn.parse(['start']), paths, write: () => {}, deps })).rejects.toThrow(/already answers/);
      const { out, write } = lines();
      expect(await standIn.stop({ paths, write, deps })).toBe(0);
      expect(await standIn.status({ paths, write, deps })).toBe(1);
      expect(out.join('')).toContain(`Left alone, as not provably this script's: ${folder.dir}`);
      expect(await lockIsFree(paths)).toBe(true);
      expect(existsSync(folder.owner)).toBe(true);
    }, 5_000);

    it('treats a named pipe in place of its own record or marker as no record of its own, without waiting on it', async () => {
      const paths = standIn.ownedPaths(freshData());
      const folder = folderOf(join(paths.data, 'fake-ollama-Fifo02'));
      mkdirSync(folder.dir);
      writeFileSync(folder.marker, MARKER_TEXT);
      execFileSync('mkfifo', [folder.owner]);
      const signals: string[] = [];
      const deps = { alive: () => true, kill: (_pid: number, signal: string) => { signals.push(signal); } };
      expect(await standIn.status({ paths, write: () => {}, deps })).toBe(1);
      expect(await standIn.stop({ paths, write: () => {}, deps })).toBe(0);
      expect(signals).toEqual([]);
      expect(existsSync(folder.dir)).toBe(false);

      mkdirSync(folder.dir);
      execFileSync('mkfifo', [folder.marker]);
      const { out, write } = lines();
      expect(await standIn.stop({ paths, write, deps })).toBe(0);
      expect(out.join('')).toContain(`Left alone, as not provably this script's: ${folder.dir}`);
      expect(existsSync(folder.marker)).toBe(true);
    }, 5_000);

    it('leaves a marked folder alone when it also holds files this script did not write, and says its stand-in may still answer', async () => {
      const paths = standIn.ownedPaths(freshData());
      const folder = record(paths, 4_000_011);
      writeFileSync(join(folder.dir, 'keep.txt'), 'keep');
      const { out, write } = lines();
      expect(await standIn.stop({ paths, write, deps: { alive: () => false } })).toBe(1);
      expect(out.join('')).toContain('may still answer');
      expect(readFileSync(join(folder.dir, 'keep.txt'), 'utf8')).toBe('keep');
      expect(existsSync(folder.owner)).toBe(true);
    });

    it('does not signal a program that only mentions the script and the folder in its arguments', async () => {
      const paths = standIn.ownedPaths(freshData());
      const folder = record(paths, 4_000_012);
      const signals: string[] = [];
      const command = () => `indexer --include fake-ollama.js --directory ${folder.dir}`;
      const deps = { alive: () => true, command, kill: (_pid: number, signal: string) => { signals.push(signal); } };
      expect(await standIn.stop({ paths, write: () => {}, deps })).toBe(0);
      expect(signals).toEqual([]);
      expect(existsSync(folder.dir)).toBe(false);
    });

    it('does not signal this folder\'s serve launch when the record names another launch', async () => {
      const paths = standIn.ownedPaths(freshData());
      const folder = record(paths, 4_000_013);
      const signals: string[] = [];
      const command = () => `node ${SCRIPT} serve --dir ${folder.dir} --nonce ${OTHER_NONCE} --listen-port 1`;
      await standIn.stop({ paths, write: () => {}, deps: { alive: () => true, command, kill: (_pid: number, signal: string) => { signals.push(signal); } } });
      expect(signals).toEqual([]);
    });

    it('runs one start or stop at a time: a second waits for the first, and gives up when the first never finishes', async () => {
      const paths = standIn.ownedPaths(freshData());
      record(paths, 4_000_016);
      const order: string[] = [];
      let release = () => {};
      const gate = new Promise<void>((resolve) => { release = resolve; });
      const first = standIn.stop({ paths, write: () => {}, deps: { alive: () => true, command: ours(paths), kill: () => {}, wait: async () => { order.push('first waits'); await gate; } } });
      await new Promise(resolve => setTimeout(resolve, 20));
      const second = standIn.stop({ paths, write: () => { order.push('second runs'); }, deps: { alive: () => false } });
      await new Promise(resolve => setTimeout(resolve, 250));
      expect(order).toEqual(['first waits']);
      release();
      expect(await first).toBe(1);
      expect(await second).toBe(0);
      expect(await lockIsFree(paths)).toBe(true);

      const releaseHeld = await holdLock(paths);
      await expect(standIn.stop({ paths, write: () => {}, deps: { lockWaitMs: 150 } })).rejects.toThrow(/still running/);
      await releaseHeld();
    });

    it('lets exactly one of two calls made at the same moment in: there is no moment when the lock is taken but not yet held', async () => {
      const paths = standIn.ownedPaths(freshData());
      record(paths, 4_000_017);
      const signalled: string[] = [];
      let release = () => {};
      const gate = new Promise<void>((resolve) => { release = resolve; });
      const stopAs = (name: string) => standIn.stop({
        paths, write: () => {}, deps: { alive: () => true, command: ours(paths), kill: () => { signalled.push(name); }, wait: () => gate },
      });
      const both = [stopAs('first'), stopAs('second')];
      await new Promise(resolve => setTimeout(resolve, 250));
      expect(signalled).toHaveLength(1);
      release();
      await Promise.all(both);
      // Each stop sends its polite and its forced signal; the second in sends nothing until the first has finished.
      const [inFirst, inSecond] = [signalled[0], signalled[2]];
      expect(new Set([inFirst, inSecond])).toEqual(new Set(['first', 'second']));
      expect(signalled).toEqual([inFirst, inFirst, inSecond, inSecond]);
      expect(await lockIsFree(paths)).toBe(true);
    });

    it('takes the lock again after a holder is killed without releasing it, and deletes nothing to do so', async () => {
      const paths = standIn.ownedPaths(freshData());
      // A file where an earlier version kept its lock is not this script's to delete, whatever it holds.
      const oldLockPath = join(paths.data, 'fake-ollama.lock');
      writeFileSync(oldLockPath, 'not a lock\n');
      const holder = spawn(process.execPath, ['-e', `require('net').createServer().listen(${paths.lockPort}, '127.0.0.1', () => process.stdout.write('held\\n'))`], { stdio: ['ignore', 'pipe', 'inherit'] });
      pids.push(holder.pid!);
      await new Promise<void>((resolve, reject) => { holder.stdout!.once('data', () => resolve()); holder.once('exit', () => reject(new Error('the holder ended early'))); });
      await expect(standIn.stop({ paths, write: () => {}, deps: { lockWaitMs: 150 } })).rejects.toThrow(/still running/);
      const ended = new Promise(resolve => holder.once('exit', resolve));
      holder.kill('SIGKILL');
      await ended;
      expect(await standIn.stop({ paths, write: () => {} })).toBe(0);
      expect(readFileSync(oldLockPath, 'utf8')).toBe('not a lock\n');
    }, 30_000);

    it('refuses to listen on the copy\'s own lock port, and makes nothing', async () => {
      const paths = standIn.ownedPaths(freshData());
      const options = standIn.parse(['start', '--listen-port', String(paths.lockPort)]);
      await expect(standIn.start({ options, paths, write: () => {} })).rejects.toThrow(/lock port/);
      expect(named(paths.data)).toEqual([]);
      expect(await lockIsFree(paths)).toBe(true);
    });

    it('removes the folder it made when its marker cannot be written, so the next start and stop work', async () => {
      const paths = standIn.ownedPaths(freshData());
      const options = standIn.parse(['start', '--listen-port', String(await freePort())]);
      const writeMarker = (fd: number) => {
        writeFileSync(fd, 'fake-ollama');
        throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
      };
      await expect(standIn.start({ options, paths, write: () => {}, deps: { writeMarker } }))
        .rejects.toThrow(/folder could not be set up \(ENOSPC\); the folder it had made was removed/);
      expect(named(paths.data)).toEqual([]);
      expect(await lockIsFree(paths)).toBe(true);
      const { out, write } = lines();
      expect(await standIn.stop({ paths, write })).toBe(0);
      expect(out.join('')).toContain('no stand-in');
      expect(await standIn.start({ options, paths, write: () => {} })).toBe(0);
      pids.push(ownerOf(launch(paths)).pid);
      expect((await call(options.listenPort, 'GET', '/api/version')).status).toBe(200);
      expect(await standIn.stop({ paths, write: () => {}, deps: { command: ours(paths) } })).toBe(0);
      expect(named(paths.data)).toEqual([]);
    }, 30_000);

    // The way a process is killed part way: a separate node runs the real script, with one fs call wrapped so that the process
    // is SIGKILLed the moment that call has returned. The predicate picks the call from its arguments.
    const killedAt = (action: string, data: string, port: number, fn: string, predicate: string) => new Promise<NodeJS.Signals | null>((resolve, reject) => {
      const source = `
        const fs = require('fs');
        const original = fs[${JSON.stringify(fn)}];
        const hit = ${predicate};
        fs[${JSON.stringify(fn)}] = function (...args) { const result = original.apply(this, args); if (hit(args.map(String))) process.kill(process.pid, 'SIGKILL'); return result; };
        require(${JSON.stringify(SCRIPT)}).main(${JSON.stringify(action === 'start' ? ['start', '--listen-port', String(port)] : ['stop'])}, { AIO_DEV_USER_DATA_PATH: ${JSON.stringify(data)} }, () => {});
      `;
      const child = spawn(process.execPath, ['-e', source], { stdio: 'ignore' });
      child.once('error', reject);
      child.once('exit', (_code, signal) => {
        // A child that was not killed where expected may have started a real server: it is ended after the test.
        for (const folder of recorded(data)) { try { pids.push(ownerOf(folder).pid); } catch { /* no whole record */ } }
        resolve(signal);
      });
    });

    // A folder killed before its marker was whole (or after it was removed) proves nothing: it is named, never deleted, and it
    // never stands in the way.
    it('recovers through start and stop alone from a start or stop killed at any step of making or removing its folder', async () => {
      const marker = '.fake-ollama-folder';
      const opened = (name: string) => `(a) => a[0].endsWith('/${name}') && a[1] === 'wx'`;
      const removed = (name: string) => `(a) => a[0].endsWith('/${name}')`;
      const cases = [
        { action: 'start', fn: 'mkdtempSync', predicate: '(a) => a[0].includes(\'/fake-ollama-\')', left: 'an empty folder', proven: false },
        { action: 'start', fn: 'openSync', predicate: opened(marker), left: 'a folder with an empty marker', proven: false },
        { action: 'start', fn: 'writeFileSync', predicate: '(a) => a[1].startsWith(\'fake-ollama live-test folder\')', left: 'a folder holding only its marker', proven: true },
        { action: 'start', fn: 'openSync', predicate: opened('server.out'), left: 'a marked folder with an empty server.out', proven: true },
        { action: 'start', fn: 'openSync', predicate: opened('server.err'), left: 'a marked folder with both empty output files', proven: true },
        { action: 'start', fn: 'openSync', predicate: opened('owner.json'), left: 'a launched server and an empty record', proven: true },
        { action: 'stop', fn: 'rmSync', predicate: removed('owner.json'), left: 'a marked folder without its record', proven: true },
        { action: 'stop', fn: 'rmSync', predicate: removed('server.err'), left: 'a folder holding only its marker', proven: true },
        { action: 'stop', fn: 'rmSync', predicate: removed(marker), left: 'an empty folder', proven: false },
      ];
      for (const { action, fn, predicate, left, proven } of cases) {
        const data = freshData();
        const paths = standIn.ownedPaths(data);
        const port = await freePort();
        if (action === 'stop') record(paths, 4_000_030);
        expect(await killedAt(action, data, port, fn, predicate), `${action} killed after ${fn}`).toBe('SIGKILL');
        // What the kill left is exactly what this case is about, so the recovery below is from that state.
        expect(named(data), left).toHaveLength(1);
        expect(await lockIsFree(paths)).toBe(true);
        const unproven = proven ? [] : named(data);

        const deps = { command: ours(paths) };
        expect(await standIn.start({ options: standIn.parse(['start', '--listen-port', String(port)]), paths, write: () => {}, deps }), left).toBe(0);
        pids.push(ownerOf(launch(paths)).pid);
        expect((await call(port, 'GET', '/api/version')).status).toBe(200);
        const { out, write } = lines();
        expect(await standIn.stop({ paths, write, deps }), left).toBe(0);
        expect(named(data), left).toEqual(unproven);
        if (!proven) expect(out.join(''), left).toContain(`"leftAlone":${JSON.stringify(unproven)}`);
      }
    }, 60_000);

    it('stop alone clears what an interrupted start left once marked, and only names what it left before that', async () => {
      const cases = [
        ['mkdtempSync', '() => true', false],
        ['openSync', '(a) => a[0].endsWith(\'/.fake-ollama-folder\') && a[1] === \'wx\'', false],
        ['writeFileSync', '(a) => a[1].startsWith(\'fake-ollama live-test folder\')', true],
      ] as const;
      for (const [fn, predicate, proven] of cases) {
        const data = freshData();
        const paths = standIn.ownedPaths(data);
        expect(await killedAt('start', data, await freePort(), fn, predicate)).toBe('SIGKILL');
        const left = named(data);
        expect(left, fn).toHaveLength(1);
        const { out, write } = lines();
        expect(await standIn.stop({ paths, write }), fn).toBe(0);
        if (proven) {
          // A folder of its own with no record: no process to end, and the folder goes.
          expect(out.join(''), fn).toContain('"processGone":true,"folderGone":true');
          expect(out.join(''), fn).not.toContain('Left alone');
          expect(named(data), fn).toEqual([]);
        } else {
          expect(out.join(''), fn).toContain('no stand-in');
          expect(out.join(''), fn).toContain(`Left alone, as not provably this script's: ${left[0]}`);
          expect(named(data), fn).toEqual(left);
        }
      }
    }, 30_000);

    it('leaves alone anything named like its folders that is not provably its own, and still starts', async () => {
      const data = freshData();
      const paths = standIn.ownedPaths(data);
      const withFile = join(data, 'fake-ollama-Keep01');
      const badMarker = join(data, 'fake-ollama-Keep02');
      const link = join(data, 'fake-ollama-Keep03');
      // An empty marker beside output this script never writes before its marker is whole.
      const written = join(data, 'fake-ollama-Keep04');
      // Output files with no marker at all: a removal takes the marker last, and a setup makes it first.
      const unmarked = join(data, 'fake-ollama-Keep05');
      // An empty folder: its name alone proves nothing.
      const empty = join(data, 'fake-ollama-AbC123');
      const target = `${data}-elsewhere`;
      folders.push(target);
      mkdirSync(withFile);
      writeFileSync(join(withFile, 'keep.txt'), 'keep');
      mkdirSync(badMarker);
      writeFileSync(join(badMarker, '.fake-ollama-folder'), 'not the marker');
      mkdirSync(written);
      writeFileSync(join(written, '.fake-ollama-folder'), '');
      writeFileSync(join(written, 'server.out'), 'keep');
      mkdirSync(unmarked);
      writeFileSync(join(unmarked, 'server.out'), '');
      mkdirSync(empty);
      mkdirSync(target);
      symlinkSync(target, link);
      const { out, write } = lines();
      expect(await standIn.stop({ paths, write })).toBe(0);
      expect(out.join('')).toContain('Left alone');
      const deps = { command: ours(paths) };
      const port = await freePort();
      expect(await standIn.start({ options: standIn.parse(['start', '--listen-port', String(port)]), paths, write: () => {}, deps })).toBe(0);
      pids.push(ownerOf(launch(paths)).pid);
      expect(await standIn.stop({ paths, write: () => {}, deps })).toBe(0);
      expect(readFileSync(join(withFile, 'keep.txt'), 'utf8')).toBe('keep');
      expect(readFileSync(join(badMarker, '.fake-ollama-folder'), 'utf8')).toBe('not the marker');
      expect(readFileSync(join(written, 'server.out'), 'utf8')).toBe('keep');
      expect(existsSync(join(unmarked, 'server.out'))).toBe(true);
      expect(existsSync(empty)).toBe(true);
      expect(existsSync(target)).toBe(true);
      expect(named(data)).toEqual([withFile, badMarker, link, written, unmarked, empty].sort());
    }, 30_000);

    // Its folders live only in the copy's own data folder: nothing in a shared folder such as /tmp is looked at, let alone
    // removed, whatever it is called; nor is anything in the data folder that is not named like a launch's folder.
    it('never touches anything outside the copy\'s data folder, even an empty folder named like its own', async () => {
      const data = freshData();
      const paths = standIn.ownedPaths(data);
      // Every run of this test shares /tmp, so the folder there takes a name of its own (mkdtemp ends it in six random
      // characters, as a launch's folder has): with one fixed name, one run's cleanup removed another's folder.
      const shared = mkdtempSync(join(dirname(data), 'fake-ollama-'));
      folders.push(shared);
      const beside = [`${data}-ollama.tmp-Other1`, `${data}-ollama`, join(data, 'fake-ollama'), join(data, 'fake-ollama.tmp-Other3')];
      for (const folder of beside) { folders.push(folder); mkdirSync(folder, { mode: 0o755 }); }
      const outside = [shared, ...beside];
      const deps = { command: ours(paths) };
      const port = await freePort();
      const { out, write } = lines();
      expect(await standIn.stop({ paths, write })).toBe(0);
      expect(await standIn.start({ options: standIn.parse(['start', '--listen-port', String(port)]), paths, write, deps })).toBe(0);
      pids.push(ownerOf(launch(paths)).pid);
      expect(await standIn.stop({ paths, write, deps })).toBe(0);
      for (const folder of outside) expect(existsSync(folder), folder).toBe(true);
      expect(out.join('')).not.toContain('Left alone');
    }, 30_000);

    it('works only in a data folder that is a real folder of this user\'s, and needs it to be there to start', async () => {
      const data = `/tmp/aio-lt-fo-${randomBytes(5).toString('hex')}`;
      const paths = standIn.ownedPaths(data);
      const start = () => standIn.start({ options: standIn.parse(['start']), paths, write: () => {} });
      await expect(start()).rejects.toThrow(/data folder .* is not there: start the copy first/);
      const { out, write } = lines();
      expect(await standIn.stop({ paths, write })).toBe(0);
      expect(out.join('')).toContain('no stand-in');
      expect(await standIn.status({ paths, write })).toBe(1);
      expect(existsSync(data)).toBe(false);

      const target = `${data}-elsewhere`;
      folders.push(target, data);
      mkdirSync(target);
      mkdirSync(join(target, 'fake-ollama-Insid1'));
      symlinkSync(target, data);
      await expect(start()).rejects.toThrow(/not a folder of this user's/);
      await expect(standIn.stop({ paths, write: () => {} })).rejects.toThrow(/not a folder of this user's/);
      await expect(standIn.status({ paths, write: () => {} })).rejects.toThrow(/not a folder of this user's/);
      expect(named(target)).toEqual([join(target, 'fake-ollama-Insid1')]);
      expect(await lockIsFree(paths)).toBe(true);
    }, 30_000);

    // A same-user /tmp/aio-lt-* folder that dev-app did not make (live-test-copy.js refuses it too) is not touched at all,
    // not even an empty folder named like the stand-in's.
    it('refuses, through its command line, a data folder that is not a live-test copy\'s profile', () => {
      const data = mkdtempSync('/tmp/aio-lt-');
      folders.push(data);
      const leftover = join(data, 'fake-ollama-Abc123');
      mkdirSync(leftover);
      const other = `${data}-other`;
      folders.push(other);
      mkdirSync(other);
      // serve takes its folder from its arguments rather than the environment; it is refused before it waits for any record.
      const argsOf = (action: string) => (action === 'serve' ? ['serve', '--dir', leftover, '--nonce', NONCE] : [action]);
      const run = (action: string) => {
        try {
          return { code: 0, text: execFileSync(process.execPath, [SCRIPT, ...argsOf(action)], { env: { ...process.env, AIO_DEV_USER_DATA_PATH: data }, encoding: 'utf8', timeout: 5_000 }) };
        } catch (error) {
          const failed = error as { status: number; stdout: string };
          return { code: failed.status, text: failed.stdout };
        }
      };
      const marker = join(data, '.aio-livetest-profile.json');
      // No marker; then one with no mode (dev-app refuses to reuse that profile); then one with a mode dev-app never writes;
      // then a marker that names another folder; then a link to a marker that would name this one.
      const markers = [
        () => {},
        () => markProfile(data, realpathSync(data), null),
        () => markProfile(data, realpathSync(data), 'other'),
        () => markProfile(data, realpathSync(other)),
        () => {
          markProfile(other, realpathSync(data));
          rmSync(marker);
          symlinkSync(join(other, '.aio-livetest-profile.json'), marker);
        },
      ];
      for (const mark of markers) {
        mark();
        for (const action of ['stop', 'start', 'status', 'serve']) {
          const { code, text } = run(action);
          expect(code, `${action}: ${text}`).toBe(2);
          expect(text).toContain('is not a live-test copy\'s profile');
        }
        expect(named(data)).toEqual([leftover]);
      }

      // Marked as dev-app marks it (for either kind of copy), the same folder is the copy's. The empty folder named like the
      // stand-in's is still not provably its own, so stop names it and leaves it.
      for (const mode of ['dev', 'packaged']) {
        rmSync(marker);
        markProfile(data, realpathSync(data), mode);
        const { code, text } = run('stop');
        expect(code, `${mode}: ${text}`).toBe(0);
        expect(text).toContain(`Left alone, as not provably this script's: ${leftover}`);
        expect(existsSync(leftover)).toBe(true);
      }
    }, 30_000);

    it('a start after a crash clears the old record and runs again', async () => {
      const paths = standIn.ownedPaths(freshData());
      const old = record(paths, 4_000_006);
      writeFileSync(old.err, 'left over');
      const port = await freePort();
      const deps = { command: ours(paths), alive: (pid: number) => (pid === 4_000_006 ? false : (() => { try { process.kill(pid, 0); return true; } catch { return false; } })()) };
      expect(await standIn.start({ options: standIn.parse(['start', '--listen-port', String(port)]), paths, write: () => {}, deps })).toBe(0);
      expect(existsSync(old.dir)).toBe(false);
      pids.push(ownerOf(launch(paths)).pid);
      expect((await call(port, 'GET', '/api/version')).status).toBe(200);
      expect(await standIn.stop({ paths, write: () => {}, deps })).toBe(0);
    }, 30_000);
  });

  it('ends by itself at its lifetime and removes its own folder, only while the record names it', async () => {
    const data = freshData();
    const paths = standIn.ownedPaths(data);
    const port = await freePort();
    const nonce = randomBytes(16).toString('hex');
    const folder = folderOf(join(data, 'fake-ollama-Srv001'));
    const options = { ...standIn.parse(['start', '--listen-port', String(port)]), action: 'serve', dir: folder.dir, nonce };
    const writeRecord = (pid: number, owner: string) => {
      mkdirSync(folder.dir, { recursive: true });
      writeFileSync(folder.marker, MARKER_TEXT);
      writeFileSync(folder.owner, `${JSON.stringify({ pid, port: 1, nonce: owner })}\n`);
    };
    writeRecord(process.pid, nonce);
    expect(await standIn.serve(options, { lifetimeMs: 50 })).toBe(0);
    expect(existsSync(folder.dir)).toBe(false);

    // A record replaced while it served (another process's, or a newer launch's by this very process id) is left alone.
    for (const [pid, owner] of [[process.pid + 1, nonce], [process.pid, OTHER_NONCE]] as const) {
      writeRecord(process.pid, nonce);
      const served = standIn.serve(options, { lifetimeMs: 2_000 });
      await expect.poll(() => call(port, 'GET', '/api/version').then(reply => reply.status, () => 0)).toBe(200);
      writeRecord(pid, owner);
      expect(await served).toBe(0);
      expect(existsSync(folder.dir)).toBe(true);
    }

    // While a start or stop holds the lock it leaves the folder to that one.
    writeRecord(process.pid, nonce);
    const release = await holdLock(paths);
    expect(await standIn.serve(options, { lifetimeMs: 50 })).toBe(0);
    expect(existsSync(folder.dir)).toBe(true);
    await release();
  });

  // With its record gone no stop could find it, and it would hold the port for hours: it ends at once instead.
  it('ends within moments, touching nothing, once its record no longer names it (the copy\'s data folder deleted)', async () => {
    const data = freshData();
    const port = await freePort();
    const nonce = randomBytes(16).toString('hex');
    const folder = folderOf(join(data, 'fake-ollama-Srv002'));
    const options = { ...standIn.parse(['start', '--listen-port', String(port)]), action: 'serve', dir: folder.dir, nonce };
    mkdirSync(folder.dir);
    writeFileSync(folder.marker, MARKER_TEXT);
    writeFileSync(folder.owner, `${JSON.stringify({ pid: process.pid, port, nonce })}\n`);
    const served = standIn.serve(options, { lifetimeMs: 60_000, recordCheckMs: 50 });
    await expect.poll(() => call(port, 'GET', '/api/version').then(reply => reply.status, () => 0)).toBe(200);
    rmSync(data, { recursive: true });
    const began = Date.now();
    expect(await served).toBe(0);
    expect(Date.now() - began).toBeLessThan(2_000);
    await expect(call(port, 'GET', '/api/version')).rejects.toThrow();
    expect(existsSync(data)).toBe(false);
  });
});
