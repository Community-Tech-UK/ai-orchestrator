import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, request as httpRequest, type IncomingMessage } from 'node:http';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);

interface Paths { data: string; overrides: string; dir: string; marker: string; owner: string; lock: string; bin: string; launcher: string; work: string }
interface Options { action: string; listenPort: number; holdMs: number; holdRequests: number; holdCompactionMs: number | null; requestTimeoutMs: number | null; dir: string | null; nonce: string | null }
interface Deps { platformKey?: string; integrity?: string; download?: (url: string, file: string) => Promise<string>; endWaitMs?: number; startLimitMs?: number; spawn?: typeof spawn }
const fixture = require('./opencode-fixture.js') as {
  parse(argv: string[]): Options;
  ownedPaths(data: string | undefined): Paths;
  namesOwnServer(command: string, dir: string, nonce: string): boolean;
  createModelServer(options?: { holdMs?: number; holdRequests?: number; holdCompactionMs?: number }): {
    server: ReturnType<typeof createServer>; counts(): Record<string, unknown>; close(): void;
  };
  serve(options: Options, deps?: { lifetimeMs?: number; recordCheckMs?: number }): Promise<number>;
  install(context: { paths: Paths; write: (text: string) => void; deps?: Deps }): Promise<number>;
  start(context: { options: Options; paths: Paths; write: (text: string) => void; deps?: Deps }): Promise<number>;
  status(context: { paths: Paths; write: (text: string) => void }): Promise<number>;
  stop(context: { paths: Paths; write: (text: string) => void; deps?: Deps }): Promise<number>;
  remove(context: { paths: Paths; write: (text: string) => void; deps?: Deps }): Promise<number>;
  main(argv: string[], env: Record<string, string | undefined>, write: (text: string) => void): Promise<number>;
  PACKAGES: Record<string, { name: string; integrity: string }>;
  VERSION: string;
  MARKER_TEXT: string;
};

const folders: string[] = [];
const pids: number[] = [];
const closers: Array<() => void> = [];
afterEach(() => {
  closers.splice(0).forEach(close => close());
  for (const pid of pids.splice(0)) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
  folders.splice(0).forEach(folder => rmSync(folder, { recursive: true, force: true }));
});

/** A copy's data folder, made as a running copy has it. */
function freshData(): string {
  const data = `/tmp/aio-lt-of-${randomBytes(5).toString('hex')}`;
  folders.push(data);
  mkdirSync(data, { mode: 0o700 });
  writeFileSync(join(data, '.aio-livetest-profile.json'), JSON.stringify({ schemaVersion: 1, mode: 'dev', dataPath: realpathSync(data) }), { mode: 0o600 });
  return data;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });
}

const optionsOf = (extra: string[] = []): Options => fixture.parse(['start', ...extra]);

/** A tiny package shaped like the pinned one: `package/bin/opencode` that reports the pinned version. */
function fakePackage(version = fixture.VERSION): { tarball: string; integrity: string } {
  const root = mkdtempSync('/tmp/aio-lt-of-pkg-');
  folders.push(root);
  mkdirSync(join(root, 'package', 'bin'), { recursive: true });
  writeFileSync(join(root, 'package', 'bin', 'opencode'), `#!/bin/sh\necho "opencode ${version}"\necho "XDG_DATA_HOME=$XDG_DATA_HOME"\n`, { mode: 0o755 });
  const tarball = join(root, 'pkg.tgz');
  execFileSync('tar', ['-czf', tarball, '-C', root, 'package']);
  return { tarball, integrity: `sha512-${createHash('sha512').update(readFileSync(tarball)).digest('base64')}` };
}

function depsFor(pkg: { tarball: string; integrity: string }, extra: Deps = {}): Deps {
  return {
    platformKey: 'darwin-arm64', integrity: pkg.integrity, ...extra,
    download: async (_url, file) => {
      writeFileSync(file, readFileSync(pkg.tarball), { flag: 'wx', mode: 0o600 });
      return `sha512-${createHash('sha512').update(readFileSync(file)).digest('base64')}`;
    },
  };
}

async function installed(data = freshData(), pkg = fakePackage()) {
  const paths = fixture.ownedPaths(data);
  const out: string[] = [];
  expect(await fixture.install({ paths, write: text => out.push(text), deps: depsFor(pkg) })).toBe(0);
  return { data, paths, out };
}

function post(port: number, body: unknown, onResponse?: (response: IncomingMessage) => void): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const request = httpRequest({ host: '127.0.0.1', port, method: 'POST', path: '/v1/chat/completions', headers: { 'content-type': 'application/json' } }, response => {
      onResponse?.(response);
      let text = '';
      response.on('data', chunk => { text += chunk; });
      response.on('end', () => resolve({ status: response.statusCode ?? 0, text }));
      response.on('error', reject);
    });
    request.on('error', reject);
    request.end(JSON.stringify(body));
  });
}

const withTools = (text: string) => ({ model: 'scripted', tools: [{ type: 'function' }], messages: [{ role: 'user', content: text }] });
/** The request OpenCode 2.5.1 sends for `/compact`: tools present, its summary instruction as the last user message. */
const COMPACTION_REQUEST = 'You MUST summarize the conversation above into a structured summary that will be given to another agent to resume the work.\n\nRules: ...';
const compactionRequest = () => ({
  model: 'scripted', tools: [{ type: 'function' }],
  messages: [{ role: 'user', content: 'hello' }, { role: 'assistant', content: 'OK.' }, { role: 'user', content: [{ type: 'text', text: COMPACTION_REQUEST }] }],
});
/** The template headings OpenCode refuses a summary without (it reports the compaction as failed). */
const SUMMARY_HEADINGS = ['## Objective', '## Requirements', '## Decisions', '## Work State', '### Completed', '### Active', '### Blocked', '## Next Move', '## Relevant Files', '## Important Context'];
const sseText = (stream: string): string => stream.split('\n').filter(line => line.startsWith('data: {')).map(line => (JSON.parse(line.slice(6)) as { choices: Array<{ delta: { content?: string } }> }).choices[0].delta.content ?? '').join('');

/** The server's own status answer, read over HTTP (the `status` action finds the server with `ps`, which a sandbox may refuse). */
function readStatus(port: number): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    httpRequest({ host: '127.0.0.1', port, path: '/livetest/status' }, response => {
      let text = '';
      response.on('data', chunk => { text += chunk; });
      response.on('end', () => resolve(JSON.parse(text) as Record<string, unknown>));
    }).on('error', reject).end();
  });
}

function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

describe('opencode-fixture.js arguments', () => {
  it('takes bounded numbers and refuses anything else', () => {
    expect(optionsOf()).toMatchObject({ listenPort: 18795, holdMs: 330_000, holdRequests: 1, holdCompactionMs: null, requestTimeoutMs: null });
    expect(optionsOf(['--hold-compaction-ms', '60000'])).toMatchObject({ holdCompactionMs: 60_000 });
    expect(optionsOf(['--hold-ms', '5000', '--request-timeout-ms', '20000', '--hold-requests', '2', '--listen-port', '20000']))
      .toMatchObject({ holdMs: 5000, requestTimeoutMs: 20_000, holdRequests: 2, listenPort: 20_000 });
    for (const bad of [['--hold-ms', '10'], ['--hold-ms', '99999999'], ['--listen-port', '80'], ['--hold-requests', '0'], ['--request-timeout-ms', '1'], ['--hold-ms', '1e3'], ['--hold-ms'], ['--hold-compaction-ms', '999'], ['--hold-compaction-ms', '900001'], ['--hold-compaction-ms', '1e4'], ['--hold-compaction-ms']]) {
      expect(() => optionsOf(bad), bad.join(' ')).toThrow();
    }
    expect(() => fixture.parse(['bogus'])).toThrow(/install, start, status, stop or remove/);
    expect(() => fixture.parse(['stop', '--hold-ms', '5000'])).toThrow(/not an option/);
    expect(() => fixture.parse(['status', '--hold-compaction-ms', '5000'])).toThrow(/not an option/);
    expect(() => fixture.parse(['install', '--hold-ms', '5000'])).toThrow(/not an option/);
    expect(() => fixture.parse(['serve'])).toThrow(/internal/);
    expect(() => fixture.parse(['serve', '--dir', '/x', '--nonce', 'zz'])).toThrow(/32 hexadecimal/);
  });

  it('pins a platform package and a checksum for each platform it supports', () => {
    expect(Object.keys(fixture.PACKAGES).sort()).toEqual(['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64']);
    for (const pinned of Object.values(fixture.PACKAGES)) expect(pinned.integrity).toMatch(/^sha512-[A-Za-z0-9+/]{86}==$/);
  });
});

describe('opencode-fixture.js ownership', () => {
  it('refuses anything that is not an owned live-test copy\'s profile, touching nothing', () => {
    expect(() => fixture.ownedPaths(undefined)).toThrow(/owned copy/);
    expect(() => fixture.ownedPaths('/tmp/other')).toThrow(/owned copy/);
    expect(() => fixture.ownedPaths('/tmp/aio-lt-../etc')).toThrow(/owned copy/);
    expect(() => fixture.ownedPaths(`/tmp/aio-lt-of-missing-${randomBytes(4).toString('hex')}`)).toThrow(/not a folder of this user/);
    const noMarker = `/tmp/aio-lt-of-${randomBytes(5).toString('hex')}`;
    folders.push(noMarker);
    mkdirSync(noMarker);
    expect(() => fixture.ownedPaths(noMarker)).toThrow(/not a live-test copy's profile/);
    const real = freshData();
    const link = `/tmp/aio-lt-of-${randomBytes(5).toString('hex')}`;
    folders.push(link);
    symlinkSync(real, link);
    expect(() => fixture.ownedPaths(link)).toThrow(/not a folder of this user/);
    const wrongName = freshData();
    writeFileSync(join(wrongName, '.aio-livetest-profile.json'), JSON.stringify({ schemaVersion: 1, mode: 'dev', dataPath: '/tmp/aio-lt-elsewhere' }));
    expect(() => fixture.ownedPaths(wrongName)).toThrow(/not a live-test copy's profile/);
    expect(existsSync(join(real, 'live-test-overrides'))).toBe(false);
  });

  it('knows its own server only by script, folder and launch nonce', () => {
    const nonce = 'a'.repeat(32);
    const dir = '/tmp/aio-lt-x/live-test-overrides/opencode-fixture';
    const script = join(__dirname, 'opencode-fixture.js');
    const own = `/usr/bin/node ${script} serve --dir ${dir} --nonce ${nonce} --listen-port 18795`;
    expect(fixture.namesOwnServer(own, dir, nonce)).toBe(true);
    expect(fixture.namesOwnServer(own, dir, 'b'.repeat(32))).toBe(false);
    expect(fixture.namesOwnServer(own, '/tmp/aio-lt-y/live-test-overrides/opencode-fixture', nonce)).toBe(false);
    expect(fixture.namesOwnServer(`/usr/bin/node /elsewhere/other.js serve --dir ${dir} --nonce ${nonce}`, dir, nonce)).toBe(false);
    expect(fixture.namesOwnServer('/usr/sbin/sshd', dir, nonce)).toBe(false);
  });
});

describe('opencode-fixture.js install', () => {
  it('unpacks the one executable, writes a launcher on the fixture\'s own folders, and reads the version back through it', async () => {
    const { paths, out } = await installed();
    expect(JSON.parse(out.at(-1)!)).toMatchObject({ installed: true, version: '2.5.1', platform: 'darwin-arm64', launcher: paths.launcher });
    expect(readFileSync(paths.marker, 'utf8')).toBe(fixture.MARKER_TEXT);
    for (const file of [paths.bin, paths.launcher]) expect(lstatSync(file).mode & 0o777).toBe(0o700);
    expect(existsSync(join(paths.dir, 'download.tgz'))).toBe(false);
    expect(existsSync(join(paths.dir, 'extract'))).toBe(false);
    const launcher = readFileSync(paths.launcher, 'utf8');
    expect(launcher).toContain('XDG_CONFIG_HOME="$d/home/config"');
    expect(launcher).toContain('XDG_DATA_HOME="$d/home/data"');
    expect(execFileSync(paths.launcher, [], { encoding: 'utf8' })).toContain(`XDG_DATA_HOME=${realpathSync(paths.dir)}/home/data`);
  });

  it('refuses a download whose checksum is not the pinned one, and leaves nothing behind', async () => {
    const pkg = fakePackage();
    const paths = fixture.ownedPaths(freshData());
    await expect(fixture.install({ paths, write: () => {}, deps: { ...depsFor(pkg), integrity: `sha512-${'A'.repeat(86)}==` } })).rejects.toThrow(/not the pinned one/);
    expect(existsSync(paths.dir)).toBe(false);
  });

  it('refuses a package that reports another version, a platform it does not pin, and a second install', async () => {
    const paths = fixture.ownedPaths(freshData());
    await expect(fixture.install({ paths, write: () => {}, deps: depsFor(fakePackage('1.19.6')) })).rejects.toThrow(/reported 1\.19\.6, not 2\.5\.1/);
    expect(existsSync(paths.dir)).toBe(false);
    await expect(fixture.install({ paths, write: () => {}, deps: { ...depsFor(fakePackage()), platformKey: 'win32-x64' } })).rejects.toThrow(/no pinned OpenCode/);
    const { paths: again } = await installed();
    await expect(fixture.install({ paths: again, write: () => {}, deps: depsFor(fakePackage()) })).rejects.toThrow(/already there/);
  });

  it('holds the fixture while it downloads, so a remove, start, stop or second install is refused and changes nothing', async () => {
    const pkg = fakePackage();
    const paths = fixture.ownedPaths(freshData());
    let release!: () => void;
    const downloading = new Promise<void>(resolve => { release = resolve; });
    let arrived!: () => void;
    const started = new Promise<void>(resolve => { arrived = resolve; });
    const base = depsFor(pkg);
    const pending = fixture.install({
      paths, write: () => {},
      deps: { ...base, integrity: `sha512-${'A'.repeat(86)}==`, download: async (url, file) => { arrived(); await downloading; return base.download!(url, file); } },
    });
    await started;
    expect(readFileSync(paths.marker, 'utf8')).toBe(fixture.MARKER_TEXT);
    await expect(fixture.remove({ paths, write: () => {} })).rejects.toThrow(/another install, start, stop or remove/);
    await expect(fixture.install({ paths, write: () => {}, deps: depsFor(pkg) })).rejects.toThrow(/already there/);
    await expect(fixture.start({ options: optionsOf(['--listen-port', String(await freePort())]), paths, write: () => {} })).rejects.toThrow(/not installed/);
    await expect(fixture.stop({ paths, write: () => {} })).rejects.toThrow(/not installed/);
    expect(existsSync(paths.dir)).toBe(true);
    release();
    await expect(pending).rejects.toThrow(/not the pinned one/);
    expect(existsSync(paths.dir)).toBe(false);
    expect(readdirSync(paths.overrides)).toEqual([]);
    await installed(paths.data, pkg);
  });

  it('on a failure deletes only its own folder, never one that another install has put in its place', async () => {
    const pkg = fakePackage();
    const paths = fixture.ownedPaths(freshData());
    const base = depsFor(pkg);
    const replaced = join(paths.overrides, 'replaced-away');
    await expect(fixture.install({
      paths, write: () => {},
      deps: {
        ...base, integrity: `sha512-${'A'.repeat(86)}==`,
        download: async (url, file) => {
          const got = await base.download!(url, file);
          // Another installation takes the name while this one downloads: its own marker and lock.
          renameSync(paths.dir, replaced);
          mkdirSync(paths.dir, { mode: 0o700 });
          writeFileSync(paths.marker, fixture.MARKER_TEXT);
          writeFileSync(paths.lock, JSON.stringify({ pid: process.pid, token: 'another install' }));
          return got;
        },
      },
    })).rejects.toThrow(/not the pinned one/);
    expect(readFileSync(paths.marker, 'utf8')).toBe(fixture.MARKER_TEXT);
    expect(JSON.parse(readFileSync(paths.lock, 'utf8'))).toEqual({ pid: process.pid, token: 'another install' });
  });
});

describe('scripted model', () => {
  async function listening(options: { holdMs?: number; holdRequests?: number; holdCompactionMs?: number }) {
    const model = fixture.createModelServer(options);
    closers.push(() => model.close());
    await new Promise<void>(resolve => model.server.listen(0, '127.0.0.1', resolve));
    return { model, port: (model.server.address() as { port: number }).port };
  }

  it('answers a title request and an ordinary turn at once', async () => {
    const { model, port } = await listening({});
    const title = await post(port, { model: 'scripted', messages: [{ role: 'user', content: 'name this' }] });
    expect(title.status).toBe(200);
    expect(title.text).toContain('Live check');
    const turn = await post(port, withTools('hello'));
    expect(turn.text).toContain('OK.');
    expect(turn.text).toContain('[DONE]');
    expect(model.counts()).toMatchObject({ requests: 2, withTools: 1, held: 0, completed: 2 });
  });

  it('sends headers and then nothing for a message with LT:silent, records the client closing it, then answers the retry', async () => {
    const { model, port } = await listening({ holdMs: 30_000 });
    let headersAt = 0;
    const request = httpRequest({ host: '127.0.0.1', port, method: 'POST', path: '/v1/chat/completions' });
    const sawHeaders = new Promise<IncomingMessage>(resolve => request.on('response', response => { headersAt = Date.now(); resolve(response); }));
    request.on('error', () => {});
    request.end(JSON.stringify(withTools('please LT:silent now')));
    const response = await sawHeaders;
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toBe('text/event-stream');
    let bytes = 0;
    response.on('data', chunk => { bytes += chunk.length; });
    response.on('error', () => {});
    await new Promise(resolve => setTimeout(resolve, 300));
    expect(bytes).toBe(0);
    expect(model.counts()).toMatchObject({ held: 1, heldClosedByClient: 0 });
    request.destroy();
    await new Promise(resolve => setTimeout(resolve, 200));
    const counts = model.counts() as { heldClosedByClient: number; heldForMs: number[] };
    expect(counts.heldClosedByClient).toBe(1);
    expect(counts.heldForMs[0]).toBeGreaterThanOrEqual(250);
    expect(counts.heldForMs[0]).toBeLessThan(Date.now() - headersAt + 500);
    const retry = await post(port, withTools('please LT:silent now'));
    expect(retry.text).toContain('OK.');
    expect(model.counts()).toMatchObject({ held: 1, completed: 1 });
  });

  it('ends a held stream itself after the hold, and holds only a tool-carrying request', async () => {
    const { model, port } = await listening({ holdMs: 1000 });
    const title = await post(port, { model: 'scripted', messages: [{ role: 'user', content: 'LT:silent' }] });
    expect(title.text).toContain('Live check');
    const started = Date.now();
    const held = await post(port, withTools('LT:silent'));
    expect(held.text).toBe('');
    expect(Date.now() - started).toBeGreaterThanOrEqual(900);
    expect(model.counts()).toMatchObject({ held: 1, heldEndedByServer: 1, heldClosedByClient: 0 });
  });

  it('answers a compaction request at once with a summary in every heading of OpenCode\'s template, and counts it', async () => {
    const { model, port } = await listening({});
    const reply = await post(port, compactionRequest());
    expect(reply.status).toBe(200);
    const summary = sseText(reply.text);
    for (const heading of SUMMARY_HEADINGS) expect(summary, heading).toContain(heading);
    expect(reply.text).toContain('[DONE]');
    expect(model.counts()).toMatchObject({ requests: 1, compactions: 1, compactionHeld: 0, held: 0, completed: 1 });
  });

  it('takes only a request that starts with the summary instruction for a compaction', async () => {
    const { model, port } = await listening({ holdCompactionMs: 30_000 });
    const mentioned = await post(port, withTools(`please remember: ${COMPACTION_REQUEST}`));
    expect(sseText(mentioned.text)).toBe('OK.');
    expect((await post(port, { model: 'scripted', messages: [{ role: 'user', content: 'name this' }] })).text).toContain('Live check');
    expect(model.counts()).toMatchObject({ requests: 2, compactions: 0, compactionHeld: 0, completed: 2 });
  });

  it('holds the first compaction after its headers, records the client cancelling it, and answers the next one at once', async () => {
    const { model, port } = await listening({ holdCompactionMs: 30_000, holdMs: 30_000 });
    const request = httpRequest({ host: '127.0.0.1', port, method: 'POST', path: '/v1/chat/completions' });
    const sawHeaders = new Promise<IncomingMessage>(resolve => request.on('response', resolve));
    request.on('error', () => {});
    request.end(JSON.stringify(compactionRequest()));
    const response = await sawHeaders;
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toBe('text/event-stream');
    let bytes = 0;
    response.on('data', chunk => { bytes += chunk.length; });
    response.on('error', () => {});
    await new Promise(resolve => setTimeout(resolve, 300));
    expect(bytes).toBe(0);
    expect(model.counts()).toMatchObject({ compactions: 1, compactionHeld: 1, compactionHeldClosedByClient: 0, completed: 0 });
    request.destroy();
    await new Promise(resolve => setTimeout(resolve, 200));
    const counts = model.counts() as { compactionHeldClosedByClient: number; compactionHeldForMs: number[]; held: number; heldForMs: number[] };
    expect(counts.compactionHeldClosedByClient).toBe(1);
    expect(counts.compactionHeldForMs[0]).toBeGreaterThanOrEqual(250);
    // The silent-stream hold is a different count and was never touched.
    expect(counts).toMatchObject({ held: 0, heldForMs: [] });
    const again = await post(port, compactionRequest());
    expect(sseText(again.text)).toContain('## Objective');
    expect(model.counts()).toMatchObject({ compactions: 2, compactionHeld: 1, completed: 1 });
  });

  it('ends a held compaction itself after the hold, leaves ordinary turns alone, and keeps LT:silent holding its own requests', async () => {
    const { model, port } = await listening({ holdCompactionMs: 1000, holdMs: 1000 });
    expect(sseText((await post(port, withTools('hello'))).text)).toBe('OK.');
    const started = Date.now();
    const held = await post(port, compactionRequest());
    expect(held.text).toBe('');
    expect(Date.now() - started).toBeGreaterThanOrEqual(900);
    expect(model.counts()).toMatchObject({ compactionHeld: 1, compactionHeldEndedByServer: 1, compactionHeldClosedByClient: 0, held: 0 });
    expect((await post(port, withTools('LT:silent'))).text).toBe('');
    expect(model.counts()).toMatchObject({ held: 1, heldEndedByServer: 1, compactionHeld: 1 });
  });

  it('keeps counts only: a status read shows no message text', async () => {
    const { port } = await listening({});
    await post(port, withTools('a secret-looking sentence'));
    await post(port, compactionRequest());
    const body = await new Promise<string>(resolve => {
      httpRequest({ host: '127.0.0.1', port, path: '/livetest/status' }, response => {
        let text = '';
        response.on('data', chunk => { text += chunk; });
        response.on('end', () => resolve(text));
      }).end();
    });
    expect(body).not.toContain('secret');
    expect(body).not.toContain('summarize');
    expect(body).not.toContain('Objective');
    expect(JSON.parse(body)).toMatchObject({ requests: 2, compactions: 1 });
  });
});

describe('opencode-fixture.js start, status and remove', () => {
  it('runs a real loopback server for the installed fixture, writes the project config, and removes everything', async () => {
    const { data, paths } = await installed();
    const port = await freePort();
    const out: string[] = [];
    expect(await fixture.start({ options: optionsOf(['--listen-port', String(port), '--hold-ms', '2000', '--request-timeout-ms', '20000']), paths, write: text => out.push(text) })).toBe(0);
    const receipt = JSON.parse(out.at(-1)!) as { running: boolean; port: number; model: string; workingDirectory: string };
    expect(receipt).toMatchObject({ running: true, port, model: 'ltlocal/scripted', workingDirectory: paths.work });
    const owner = JSON.parse(readFileSync(paths.owner, 'utf8')) as { pid: number };
    pids.push(owner.pid);
    const config = JSON.parse(readFileSync(join(paths.work, 'opencode.json'), 'utf8')) as { enabled_providers: string[]; model: string; provider: { ltlocal: { options: Record<string, unknown> } } };
    expect(config.enabled_providers).toEqual(['ltlocal']);
    expect(config.model).toBe('ltlocal/scripted');
    expect(config.provider.ltlocal.options).toMatchObject({ baseURL: `http://127.0.0.1:${port}/v1`, timeout: 20_000 });
    // The only address a provider could call is the loopback one ($schema is a label the file names, never fetched).
    expect(JSON.stringify(config.provider)).not.toMatch(/https?:\/\/(?!127\.0\.0\.1)/);

    expect((await post(port, withTools('hello'))).text).toContain('OK.');
    const statusOut: string[] = [];
    expect(await fixture.status({ paths, write: text => statusOut.push(text) })).toBe(0);
    expect(JSON.parse(statusOut.at(-1)!)).toMatchObject({ running: true, port, requests: 1, completed: 1 });
    await expect(fixture.start({ options: optionsOf(['--listen-port', String(port)]), paths, write: () => {} })).rejects.toThrow(/already runs/);

    const removed: string[] = [];
    expect(await fixture.remove({ paths, write: text => removed.push(text) })).toBe(0);
    expect(JSON.parse(removed.at(-1)!)).toEqual({ removed: true, serverEnded: true });
    expect(pidAlive(owner.pid)).toBe(false);
    expect(existsSync(paths.dir)).toBe(false);
    expect(existsSync(data)).toBe(true);
    expect(await fixture.status({ paths, write: () => {} })).toBe(1);
    await expect(post(port, withTools('again'))).rejects.toThrow();
  }, 60_000);

  it('passes --hold-compaction-ms to the server it starts, so a compaction is held there and shows in its status', async () => {
    const { paths } = await installed();
    const port = await freePort();
    const out: string[] = [];
    expect(await fixture.start({ options: optionsOf(['--listen-port', String(port), '--hold-compaction-ms', '20000']), paths, write: text => out.push(text) })).toBe(0);
    expect(JSON.parse(out.at(-1)!)).toMatchObject({ running: true, holdCompactionMs: 20_000 });
    pids.push((JSON.parse(readFileSync(paths.owner, 'utf8')) as { pid: number }).pid);
    const request = httpRequest({ host: '127.0.0.1', port, method: 'POST', path: '/v1/chat/completions' });
    const sawHeaders = new Promise<IncomingMessage>(resolve => request.on('response', resolve));
    request.on('error', () => {});
    request.end(JSON.stringify(compactionRequest()));
    expect((await sawHeaders).statusCode).toBe(200);
    expect(await readStatus(port)).toMatchObject({ compactions: 1, compactionHeld: 1, compactionHeldClosedByClient: 0 });
    request.destroy();
    await new Promise(resolve => setTimeout(resolve, 300));
    expect(await readStatus(port)).toMatchObject({ compactionHeld: 1, compactionHeldClosedByClient: 1 });
    expect(await fixture.remove({ paths, write: () => {} })).toBe(0);
  }, 60_000);

  it('starts without a compaction hold unless it is asked for', async () => {
    const { paths } = await installed();
    const port = await freePort();
    const out: string[] = [];
    expect(await fixture.start({ options: optionsOf(['--listen-port', String(port)]), paths, write: text => out.push(text) })).toBe(0);
    expect(JSON.parse(out.at(-1)!)).toMatchObject({ running: true, holdCompactionMs: null });
    pids.push((JSON.parse(readFileSync(paths.owner, 'utf8')) as { pid: number }).pid);
    expect(sseText((await post(port, compactionRequest())).text)).toContain('## Objective');
    expect(await fixture.remove({ paths, write: () => {} })).toBe(0);
  }, 60_000);

  it('lets only one start, stop or remove run at a time, so an overlapping one changes nothing', async () => {
    const { paths } = await installed();
    const first = await freePort();
    const second = await freePort();
    const out: string[] = [];
    const winner = fixture.start({ options: optionsOf(['--listen-port', String(first), '--request-timeout-ms', '8000']), paths, write: text => out.push(text) });
    await expect(fixture.start({ options: optionsOf(['--listen-port', String(second), '--request-timeout-ms', '20000']), paths, write: () => {} })).rejects.toThrow(/another install, start, stop or remove/);
    await expect(fixture.stop({ paths, write: () => {} })).rejects.toThrow(/another install, start, stop or remove/);
    await expect(fixture.remove({ paths, write: () => {} })).rejects.toThrow(/another install, start, stop or remove/);
    expect(await winner).toBe(0);
    const owner = JSON.parse(readFileSync(paths.owner, 'utf8')) as { pid: number; port: number };
    pids.push(owner.pid);
    expect(owner.port).toBe(first);
    expect(JSON.parse(out.at(-1)!)).toMatchObject({ running: true, port: first, requestTimeoutMs: 8000 });
    const config = JSON.parse(readFileSync(join(paths.work, 'opencode.json'), 'utf8')) as { provider: { ltlocal: { options: Record<string, unknown> } } };
    expect(config.provider.ltlocal.options).toMatchObject({ baseURL: `http://127.0.0.1:${first}/v1`, timeout: 8000 });
    expect(existsSync(paths.lock)).toBe(false);
    expect(await fixture.remove({ paths, write: () => {} })).toBe(0);
    expect(pidAlive(owner.pid)).toBe(false);
  }, 60_000);

  it('stop ends the server and keeps the install, so start runs again with other options', async () => {
    const { paths } = await installed();
    const port = await freePort();
    expect(await fixture.start({ options: optionsOf(['--listen-port', String(port), '--request-timeout-ms', '8000']), paths, write: () => {} })).toBe(0);
    const first = JSON.parse(readFileSync(paths.owner, 'utf8')) as { pid: number };
    pids.push(first.pid);
    const out: string[] = [];
    expect(await fixture.stop({ paths, write: text => out.push(text) })).toBe(0);
    expect(JSON.parse(out.at(-1)!)).toEqual({ stopped: true, serverEnded: true, installed: true });
    expect(pidAlive(first.pid)).toBe(false);
    expect(existsSync(paths.launcher)).toBe(true);
    expect(await fixture.status({ paths, write: () => {} })).toBe(1);

    expect(await fixture.start({ options: optionsOf(['--listen-port', String(port)]), paths, write: () => {} })).toBe(0);
    const second = JSON.parse(readFileSync(paths.owner, 'utf8')) as { pid: number };
    pids.push(second.pid);
    expect(second.pid).not.toBe(first.pid);
    const config = JSON.parse(readFileSync(join(paths.work, 'opencode.json'), 'utf8')) as { provider: { ltlocal: { options: Record<string, unknown> } } };
    expect(config.provider.ltlocal.options).not.toHaveProperty('timeout');
    expect(await fixture.status({ paths, write: () => {} })).toBe(0);
    expect(await fixture.stop({ paths, write: () => {} })).toBe(0);
    out.length = 0;
    expect(await fixture.stop({ paths, write: text => out.push(text) })).toBe(0);
    expect(JSON.parse(out.at(-1)!)).toEqual({ stopped: true, serverEnded: false, installed: true });
    expect(existsSync(paths.lock)).toBe(false);
  }, 60_000);

  it('takes over a lock whose process has gone, and refuses one a live run of this script holds', async () => {
    const { paths } = await installed();
    const gone = spawnSync(process.execPath, ['-e', '']).pid;
    writeFileSync(paths.lock, JSON.stringify({ pid: gone, token: 'gone' }));
    expect(await fixture.stop({ paths, write: () => {} })).toBe(0);
    expect(existsSync(paths.lock)).toBe(false);

    const holder = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)', join(__dirname, 'opencode-fixture.js')], { stdio: 'ignore' });
    pids.push(holder.pid!);
    writeFileSync(paths.lock, JSON.stringify({ pid: holder.pid, token: 'live' }));
    await expect(fixture.stop({ paths, write: () => {} })).rejects.toThrow(/another install, start, stop or remove/);
    await expect(fixture.start({ options: optionsOf(['--listen-port', String(await freePort())]), paths, write: () => {} })).rejects.toThrow(/another install, start, stop or remove/);
    await expect(fixture.remove({ paths, write: () => {} })).rejects.toThrow(/another install, start, stop or remove/);
    expect(existsSync(paths.launcher)).toBe(true);
    expect(existsSync(paths.work)).toBe(false);
    expect(JSON.parse(readFileSync(paths.lock, 'utf8'))).toEqual({ pid: holder.pid, token: 'live' });
  }, 30_000);

  it('takes over a lock left empty or cut short by a run that died, and leaves no lock behind', async () => {
    const { paths } = await installed();
    for (const left of ['', '{"pid":', 'not a lock']) {
      writeFileSync(paths.lock, left);
      expect(await fixture.stop({ paths, write: () => {} })).toBe(0);
      expect(existsSync(paths.lock)).toBe(false);
    }
    writeFileSync(paths.lock, '');
    expect(await fixture.remove({ paths, write: () => {} })).toBe(0);
    expect(existsSync(paths.dir)).toBe(false);
  });

  it('publishes its lock whole and leaves no temporary lock file behind', async () => {
    const { paths } = await installed();
    const seen: string[] = [];
    expect(await fixture.start({
      options: optionsOf(['--listen-port', String(await freePort())]), paths, write: () => {},
      deps: { spawn: ((...args: Parameters<typeof spawn>) => { seen.push(readFileSync(paths.lock, 'utf8')); return spawn(...args); }) as typeof spawn },
    })).toBe(0);
    pids.push((JSON.parse(readFileSync(paths.owner, 'utf8')) as { pid: number }).pid);
    expect(JSON.parse(seen[0])).toMatchObject({ pid: process.pid });
    expect(readdirSync(paths.dir).filter(name => name.startsWith('action.lock'))).toEqual([]);
    expect(await fixture.remove({ paths, write: () => {} })).toBe(0);
  }, 30_000);

  it('changes nothing when its folder is swapped for a link while it looks for a running server', async () => {
    const { paths } = await installed();
    const outside = mkdtempSync('/tmp/aio-lt-of-out-');
    folders.push(outside);
    const outsideFixture = join(outside, 'opencode-fixture');
    mkdirSync(join(outsideFixture, 'work'), { recursive: true });
    writeFileSync(join(outsideFixture, 'work', 'keep'), 'keep');
    writeFileSync(join(outsideFixture, '.opencode-fixture-folder'), fixture.MARKER_TEXT);
    writeFileSync(join(outsideFixture, 'opencode'), '#!/bin/sh\n', { mode: 0o700 });
    const swap = () => { renameSync(paths.overrides, `${paths.overrides}.real`); symlinkSync(outside, paths.overrides); };
    const unswap = () => { rmSync(paths.overrides); renameSync(`${paths.overrides}.real`, paths.overrides); };
    const leftAloneOutside = () => {
      expect(readdirSync(outsideFixture).sort()).toEqual(['.opencode-fixture-folder', 'opencode', 'work']);
      expect(readFileSync(join(outsideFixture, 'work', 'keep'), 'utf8')).toBe('keep');
    };

    const port = await freePort();
    const starting = fixture.start({ options: optionsOf(['--listen-port', String(port)]), paths, write: () => {} });
    swap(); // start is now waiting on its lookup, past its first checks
    await expect(starting).rejects.toThrow(/changed while this ran/);
    leftAloneOutside();
    unswap();
    expect(existsSync(paths.work)).toBe(false);

    rmSync(paths.lock, { force: true });
    const removing = fixture.remove({ paths, write: () => {} });
    swap();
    await expect(removing).rejects.toThrow(/not a real folder/);
    leftAloneOutside();
    unswap();
    expect(existsSync(paths.launcher)).toBe(true);
  }, 30_000);

  it('refuses to start before an install, and says what to do', async () => {
    const paths = fixture.ownedPaths(freshData());
    await expect(fixture.start({ options: optionsOf(), paths, write: () => {} })).rejects.toThrow(/run install first/);
    expect(existsSync(paths.dir)).toBe(false);
  });

  it('reports a port something else holds, and leaves no server behind', async () => {
    const { paths } = await installed();
    const holder = createServer();
    closers.push(() => holder.close());
    await new Promise<void>(resolve => holder.listen(0, '127.0.0.1', resolve));
    const port = (holder.address() as { port: number }).port;
    await expect(fixture.start({ options: optionsOf(['--listen-port', String(port)]), paths, write: () => {}, deps: { startLimitMs: 8000 } })).rejects.toThrow(/did not start/);
    expect(existsSync(paths.owner)).toBe(false);
  }, 30_000);

  it('treats a record naming a process that is not its own server as stale, and never signals that process', async () => {
    const { paths } = await installed();
    mkdirSync(paths.work, { recursive: true });
    writeFileSync(paths.owner, JSON.stringify({ pid: process.pid, port: 1234, nonce: 'c'.repeat(32), startedAt: Date.now() }));
    expect(await fixture.status({ paths, write: () => {} })).toBe(1);
    const port = await freePort();
    expect(await fixture.start({ options: optionsOf(['--listen-port', String(port)]), paths, write: () => {} })).toBe(0);
    const owner = JSON.parse(readFileSync(paths.owner, 'utf8')) as { pid: number };
    pids.push(owner.pid);
    expect(owner.pid).not.toBe(process.pid);
    writeFileSync(paths.owner, JSON.stringify({ pid: process.pid, port: 1234, nonce: 'c'.repeat(32), startedAt: Date.now() }));
    const removed: string[] = [];
    expect(await fixture.remove({ paths, write: text => removed.push(text), deps: { endWaitMs: 500 } })).toBe(0);
    expect(JSON.parse(removed.at(-1)!)).toEqual({ removed: true, serverEnded: false });
    expect(pidAlive(process.pid)).toBe(true);
    expect(existsSync(paths.dir)).toBe(false);
  }, 60_000);

  it('removes a half-made folder and does nothing when there is none, but leaves a folder that lacks its marker alone', async () => {
    const data = freshData();
    const paths = fixture.ownedPaths(data);
    const none: string[] = [];
    expect(await fixture.remove({ paths, write: text => none.push(text) })).toBe(0);
    expect(JSON.parse(none.at(-1)!)).toMatchObject({ removed: false });
    mkdirSync(paths.dir, { recursive: true });
    writeFileSync(join(paths.dir, 'someone-elses-file'), 'keep');
    await expect(fixture.remove({ paths, write: () => {} })).rejects.toThrow(/marker is missing/);
    expect(existsSync(join(paths.dir, 'someone-elses-file'))).toBe(true);
    writeFileSync(paths.marker, fixture.MARKER_TEXT);
    expect(await fixture.remove({ paths, write: () => {} })).toBe(0);
    expect(existsSync(paths.dir)).toBe(false);
  });

  it('refuses a link in place of the fixture folder and deletes nothing behind it', async () => {
    const data = freshData();
    const paths = fixture.ownedPaths(data);
    const outside = mkdtempSync('/tmp/aio-lt-of-out-');
    folders.push(outside);
    writeFileSync(join(outside, 'keep'), 'keep');
    writeFileSync(join(outside, '.opencode-fixture-folder'), fixture.MARKER_TEXT);
    mkdirSync(paths.data + '/live-test-overrides', { recursive: true });
    symlinkSync(outside, paths.dir);
    await expect(fixture.remove({ paths, write: () => {} })).rejects.toThrow(/not a real folder/);
    expect(existsSync(join(outside, 'keep'))).toBe(true);
  });
});

describe('opencode-fixture.js linked parent folder', () => {
  /** A copy whose live-test-overrides folder is a link to a folder outside it, holding a marked fixture folder. */
  function withLinkedOverrides() {
    const data = freshData();
    const outside = mkdtempSync('/tmp/aio-lt-of-out-');
    folders.push(outside);
    mkdirSync(join(outside, 'opencode-fixture'));
    writeFileSync(join(outside, 'keep'), 'keep');
    writeFileSync(join(outside, 'opencode-fixture', '.opencode-fixture-folder'), fixture.MARKER_TEXT);
    writeFileSync(join(outside, 'opencode-fixture', 'opencode'), '#!/bin/sh\n', { mode: 0o700 });
    symlinkSync(outside, join(data, 'live-test-overrides'));
    return { data, outside };
  }
  const leftAlone = (outside: string) => {
    expect(readdirSync(outside).sort()).toEqual(['keep', 'opencode-fixture']);
    expect(readdirSync(join(outside, 'opencode-fixture')).sort()).toEqual(['.opencode-fixture-folder', 'opencode']);
  };

  it('is refused at the boundary by every action, and writes nothing through the link', async () => {
    const { data, outside } = withLinkedOverrides();
    expect(() => fixture.ownedPaths(data)).toThrow(/not a real folder of this user's/);
    for (const action of ['install', 'start', 'status', 'remove']) {
      const out: string[] = [];
      expect(await fixture.main([action], { AIO_DEV_USER_DATA_PATH: data }, text => out.push(text)), action).toBe(2);
      expect(out.join('')).toMatch(/not a real folder/);
    }
    leftAlone(outside);
  });

  it('is refused by install, start, status, remove and serve even when the link appears after the paths were made', async () => {
    const data = freshData();
    const paths = fixture.ownedPaths(data);
    const outside = mkdtempSync('/tmp/aio-lt-of-out-');
    folders.push(outside);
    mkdirSync(join(outside, 'opencode-fixture'));
    writeFileSync(join(outside, 'keep'), 'keep');
    writeFileSync(join(outside, 'opencode-fixture', '.opencode-fixture-folder'), fixture.MARKER_TEXT);
    writeFileSync(join(outside, 'opencode-fixture', 'opencode'), '#!/bin/sh\n', { mode: 0o700 });
    symlinkSync(outside, paths.overrides);
    let downloads = 0;
    const deps = { ...depsFor(fakePackage()), download: async () => { downloads += 1; return ''; } };
    await expect(fixture.install({ paths, write: () => {}, deps })).rejects.toThrow(/not a real folder/);
    expect(downloads).toBe(0);
    await expect(fixture.start({ options: optionsOf(), paths, write: () => {} })).rejects.toThrow(/not installed/);
    expect(await fixture.status({ paths, write: () => {} })).toBe(1);
    await expect(fixture.remove({ paths, write: () => {} })).rejects.toThrow(/not a real folder/);
    expect(await fixture.serve(fixture.parse(['serve', '--dir', paths.dir, '--nonce', 'a'.repeat(32), '--listen-port', String(await freePort())]))).toBe(2);
    leftAlone(outside);
    expect(existsSync(join(outside, 'opencode-fixture', 'owner.json'))).toBe(false);
  });

  it('refuses serve for a path that is not exactly an installed fixture folder of an owned copy', async () => {
    const { paths } = await installed();
    const port = String(await freePort());
    for (const dir of [`${paths.dir}/`, `${paths.dir}/../opencode-fixture`, join(paths.dir, 'bin'), paths.data]) {
      expect(await fixture.serve(fixture.parse(['serve', '--dir', dir, '--nonce', 'b'.repeat(32), '--listen-port', port])), dir).toBe(2);
    }
    expect(existsSync(paths.owner)).toBe(false);
  });
});

describe('opencode-fixture.js serve', () => {
  it('refuses a folder that is not a marked fixture folder of an owned copy, writing no record', async () => {
    const elsewhere = mkdtempSync('/tmp/aio-lt-of-else-');
    folders.push(elsewhere);
    writeFileSync(join(elsewhere, '.opencode-fixture-folder'), fixture.MARKER_TEXT);
    const options = { ...fixture.parse(['serve', '--dir', elsewhere, '--nonce', 'd'.repeat(32), '--listen-port', String(await freePort())]) };
    expect(await fixture.serve(options)).toBe(2);
    expect(existsSync(join(elsewhere, 'owner.json'))).toBe(false);
  });

  it('refuses a linked server folder, a linked log and a hard-linked log, writing nothing through any of them', async () => {
    const { paths } = await installed();
    const serverDir = join(paths.dir, 'server');
    const log = join(serverDir, 'server.out');
    const outside = mkdtempSync('/tmp/aio-lt-of-out-');
    folders.push(outside);
    const target = join(outside, 'target.log');
    writeFileSync(target, 'keep\n');
    const serveOnce = async () => fixture.serve(fixture.parse(['serve', '--dir', paths.dir, '--nonce', 'a'.repeat(32), '--listen-port', String(await freePort())]));

    symlinkSync(outside, serverDir);
    expect(await serveOnce(), 'linked server folder').toBe(2);
    expect(readdirSync(outside)).toEqual(['target.log']);

    rmSync(serverDir);
    mkdirSync(serverDir);
    symlinkSync(target, log);
    expect(await serveOnce(), 'linked log').toBe(2);

    rmSync(log);
    linkSync(target, log);
    expect(await serveOnce(), 'hard-linked log').toBe(2);

    expect(readFileSync(target, 'utf8')).toBe('keep\n');
    expect(readdirSync(outside)).toEqual(['target.log']);
    expect(existsSync(paths.owner)).toBe(false);
  });

  it('writes its record as a fresh file, removing a link at the temporary name without writing through it', async () => {
    const { paths } = await installed();
    const serverDir = join(paths.dir, 'server');
    mkdirSync(serverDir);
    const outside = mkdtempSync('/tmp/aio-lt-of-out-');
    folders.push(outside);
    const target = join(outside, 'target.json');
    writeFileSync(target, 'keep\n');
    symlinkSync(target, `${paths.owner}.tmp`);
    const nonce = '9'.repeat(32);
    const ended = fixture.serve(fixture.parse(['serve', '--dir', paths.dir, '--nonce', nonce, '--listen-port', String(await freePort())]), { recordCheckMs: 50 });
    for (let waited = 0; !existsSync(paths.owner) && waited < 50; waited += 1) await new Promise(resolve => setTimeout(resolve, 100));
    expect(lstatSync(paths.owner).isFile()).toBe(true);
    expect(JSON.parse(readFileSync(paths.owner, 'utf8'))).toMatchObject({ pid: process.pid, nonce });
    expect(existsSync(`${paths.owner}.tmp`)).toBe(false);
    expect(readFileSync(target, 'utf8')).toBe('keep\n');
    rmSync(paths.owner);
    expect(await ended).toBe(0);
    const events = readFileSync(join(serverDir, 'server.out'), 'utf8').trim().split('\n').map(line => (JSON.parse(line) as { event: string }).event);
    expect(events).toEqual(['listening', 'ended']);
  });

  it('ends by itself once its record no longer names it', async () => {
    const { paths } = await installed();
    mkdirSync(join(paths.dir, 'server'), { recursive: true });
    const port = await freePort();
    const nonce = 'e'.repeat(32);
    const ended = fixture.serve(fixture.parse(['serve', '--dir', paths.dir, '--nonce', nonce, '--listen-port', String(port)]), { recordCheckMs: 50 });
    for (let waited = 0; !existsSync(paths.owner) && waited < 50; waited += 1) await new Promise(resolve => setTimeout(resolve, 100));
    expect(JSON.parse(readFileSync(paths.owner, 'utf8'))).toMatchObject({ pid: process.pid, port, nonce });
    rmSync(paths.owner);
    expect(await ended).toBe(0);
  });

  it('exits with a failure when its port is taken', async () => {
    const { paths } = await installed();
    mkdirSync(join(paths.dir, 'server'), { recursive: true });
    const holder = createServer();
    closers.push(() => holder.close());
    await new Promise<void>(resolve => holder.listen(0, '127.0.0.1', resolve));
    const port = (holder.address() as { port: number }).port;
    expect(await fixture.serve(fixture.parse(['serve', '--dir', paths.dir, '--nonce', 'f'.repeat(32), '--listen-port', String(port)]))).toBe(1);
  });
});

describe('opencode-fixture.js main', () => {
  it('says what is wrong and exits 2 for a usage error, with no data folder named', async () => {
    const out: string[] = [];
    expect(await fixture.main(['status'], {}, text => out.push(text))).toBe(2);
    expect(out.join('')).toContain('owned copy');
    out.length = 0;
    expect(await fixture.main(['nope'], {}, text => out.push(text))).toBe(2);
  });
});
