import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, constants, copyFileSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from 'node:http';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { freePort } from './free-port.testing';

const require = createRequire(import.meta.url);

interface Paths { data: string; overrides: string; dir: string; marker: string; owner: string; lock: string; bin: string; launcher: string; work: string; serviceRecord: string; binDir: string; home: string; configHome: string; config: string }
interface Options { action: string; opencodeVersion: string; listenPort: number; holdMs: number; holdRequests: number; holdCompactionMs: number | null; requestTimeoutMs: number | null; dir: string | null; nonce: string | null; held: unknown }
interface Deps { turnMs?: number; platformKey?: string; integrity?: string; download?: (url: string, fd: number) => Promise<string>; endWaitMs?: number; startLimitMs?: number; folderWatchMs?: number; spawn?: typeof spawn }
const fixture = require('./opencode-fixture.js') as {
  parse(argv: string[]): Options;
  ownedPaths(data: string | undefined): Paths;
  namesOwnServer(command: string, dir: string, nonce: string): boolean;
  createModelServer(options?: { holdMs?: number; holdRequests?: number; holdCompactionMs?: number }): {
    server: ReturnType<typeof createServer>; counts(): Record<string, unknown>; close(): void;
  };
  serve(options: Options, deps?: { lifetimeMs?: number; recordCheckMs?: number }): Promise<number>;
  install(context: { options: Options; paths: Paths; write: (text: string) => void; deps?: Deps }): Promise<number>;
  start(context: { options: Options; paths: Paths; write: (text: string) => void; deps?: Deps }): Promise<number>;
  status(context: { paths: Paths; write: (text: string) => void }): Promise<number>;
  stop(context: { paths: Paths; write: (text: string) => void; deps?: Deps }): Promise<number>;
  acpCheck(context: { paths: Paths; write: (text: string) => void; deps?: Deps }): Promise<number>;
  remove(context: { paths: Paths; write: (text: string) => void; deps?: Deps }): Promise<number>;
  main(argv: string[], env: Record<string, string | undefined>, write: (text: string) => void): Promise<number>;
  PACKAGES: Record<string, Record<string, string>>;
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

const optionsOf = (extra: string[] = []): Options => fixture.parse(['start', ...extra]);
const installOf = (extra: string[] = []): Options => fixture.parse(['install', ...extra]);

/** A tiny package shaped like the pinned one: `package/bin/opencode` that reports the pinned version. */
function fakePackage(version = fixture.VERSION): { tarball: string; integrity: string } {
  const root = mkdtempSync('/tmp/aio-lt-of-pkg-');
  folders.push(root);
  mkdirSync(join(root, 'package', 'bin'), { recursive: true });
  writeFileSync(join(root, 'package', 'bin', 'opencode'), `#!/bin/sh\necho "opencode ${version}"\necho "XDG_DATA_HOME=$XDG_DATA_HOME"\necho "HOME=$HOME"\n`, { mode: 0o755 });
  const tarball = join(root, 'pkg.tgz');
  execFileSync('tar', ['-czf', tarball, '-C', root, 'package']);
  return { tarball, integrity: `sha512-${createHash('sha512').update(readFileSync(tarball)).digest('base64')}` };
}

function depsFor(pkg: { tarball: string; integrity: string }, extra: Deps = {}): Deps {
  return {
    platformKey: 'darwin-arm64', integrity: pkg.integrity, ...extra,
    download: async (_url, fd) => {
      const bytes = readFileSync(pkg.tarball);
      writeFileSync(fd, bytes);
      return `sha512-${createHash('sha512').update(bytes).digest('base64')}`;
    },
  };
}

async function installed(data = freshData(), pkg = fakePackage()) {
  const paths = fixture.ownedPaths(data);
  const out: string[] = [];
  expect(await fixture.install({ options: installOf(), paths, write: text => out.push(text), deps: depsFor(pkg) })).toBe(0);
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

/** The `--held` that `start` hands serve: the fixture folder and the lock file in it (one is put there when there is none). */
function heldOf(paths: Paths): string {
  if (!existsSync(paths.lock)) writeFileSync(paths.lock, '{}');
  const dir = lstatSync(paths.dir);
  const lock = lstatSync(paths.lock);
  return [dir.dev, dir.ino, lock.dev, lock.ino].join(':');
}
/** A `--held` for a serve that is refused before it is read. */
const NO_HELD = '1:1:1:1';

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
    expect(() => fixture.parse(['bogus'])).toThrow(/install, start, status, stop, acp-check or remove/);
    expect(() => fixture.parse(['stop', '--hold-ms', '5000'])).toThrow(/not an option/);
    expect(() => fixture.parse(['status', '--hold-compaction-ms', '5000'])).toThrow(/not an option/);
    expect(() => fixture.parse(['install', '--hold-ms', '5000'])).toThrow(/not an option/);
    expect(() => fixture.parse(['start', '--opencode-version', '2.0.18'])).toThrow(/not an option/);
    expect(installOf()).toMatchObject({ opencodeVersion: '2.5.1' });
    expect(installOf(['--opencode-version', '2.0.18'])).toMatchObject({ opencodeVersion: '2.0.18' });
    for (const bad of [['--opencode-version', '2.0.19'], ['--opencode-version', '1.19.6'], ['--opencode-version', '__proto__'], ['--opencode-version', ''], ['--opencode-version']]) {
      expect(() => installOf(bad), bad.join(' ')).toThrow(/--opencode-version/);
    }
    expect(() => fixture.parse(['serve'])).toThrow(/internal/);
    expect(() => fixture.parse(['serve', '--dir', '/x', '--nonce', 'zz'])).toThrow(/32 hexadecimal/);
    expect(() => fixture.parse(['serve', '--dir', '/x', '--nonce', 'a'.repeat(32)])).toThrow(/needs --dir, --nonce and --held/);
    for (const held of ['1:2:3', '1:2:3:x', '-1:2:3:4', '1:2:3:4:5']) expect(() => fixture.parse(['serve', '--held', held]), held).toThrow(/four whole numbers/);
    expect(fixture.parse(['serve', '--dir', '/x', '--nonce', 'a'.repeat(32), '--held', '1:2:3:4']).held).toEqual({ dir: { dev: 1, ino: 2 }, lock: { dev: 3, ino: 4 } });
  });

  it('pins a platform package and a checksum for each platform it supports, in each version it can install', () => {
    expect(Object.keys(fixture.PACKAGES).sort()).toEqual(['2.0.18', '2.5.1']);
    expect(fixture.VERSION).toBe('2.5.1');
    for (const pinned of Object.values(fixture.PACKAGES)) {
      expect(Object.keys(pinned).sort()).toEqual(['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64']);
      for (const integrity of Object.values(pinned)) expect(integrity).toMatch(/^sha512-[A-Za-z0-9+/]{86}==$/);
    }
    // A checksum is never shared between two packages: a copy-paste slip would make one version install the other.
    const all = Object.values(fixture.PACKAGES).flatMap(pinned => Object.values(pinned));
    expect(new Set(all).size).toBe(all.length);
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
    expect(launcher).toContain('HOME="$d/home/user"');
    // An empty model catalogue replaces the built-in one, so the client has no model but the config's to offer.
    expect(launcher).toContain('OPENCODE_MODELS_PATH="$d/models.json"');
    expect(JSON.parse(readFileSync(join(paths.dir, 'models.json'), 'utf8'))).toEqual({});
    const run = execFileSync(paths.launcher, [], { encoding: 'utf8', env: { ...process.env, HOME: '/Users/someone-else' } });
    expect(run).toContain(`XDG_DATA_HOME=${realpathSync(paths.dir)}/home/data`);
    // OpenCode gets a home folder of its own, whatever the caller's HOME is, and that folder exists.
    expect(run).toContain(`HOME=${realpathSync(paths.dir)}/home/user`);
    expect(run).not.toContain('someone-else');
    expect(lstatSync(join(paths.dir, 'home', 'user')).isDirectory()).toBe(true);
  });

  it('installs the other pinned version when it is named, from that version\'s own package, and refuses a package that reports the default instead', async () => {
    const data = freshData();
    const paths = fixture.ownedPaths(data);
    const urls: string[] = [];
    const out: string[] = [];
    const pkg = fakePackage('2.0.18');
    const base = depsFor(pkg);
    expect(await fixture.install({ options: installOf(['--opencode-version', '2.0.18']), paths, write: text => out.push(text), deps: { ...base, download: async (url, fd) => { urls.push(url); return base.download!(url, fd); } } })).toBe(0);
    expect(urls).toEqual(['https://registry.npmjs.org/@opencode/cli-darwin-arm64/-/cli-darwin-arm64-2.0.18.tgz']);
    expect(JSON.parse(out.at(-1)!)).toMatchObject({ installed: true, version: '2.0.18', platform: 'darwin-arm64' });
    // The checksum it is held to is the 2.0.18 one, not the default version's.
    const other = fixture.ownedPaths(freshData());
    await expect(fixture.install({ options: installOf(['--opencode-version', '2.0.18']), paths: other, write: () => {}, deps: { ...base, integrity: undefined, download: async (_url, fd) => { writeFileSync(fd, 'x'); return fixture.PACKAGES['2.5.1']['darwin-arm64']; } } })).rejects.toThrow(/not the pinned one/);
    expect(existsSync(other.dir)).toBe(false);
    // A package that reports the default version while 2.0.18 was asked for is refused, and nothing is left behind.
    const wrong = fixture.ownedPaths(freshData());
    await expect(fixture.install({ options: installOf(['--opencode-version', '2.0.18']), paths: wrong, write: () => {}, deps: depsFor(fakePackage('2.5.1')) })).rejects.toThrow(/reported 2\.5\.1, not 2\.0\.18/);
    expect(existsSync(wrong.dir)).toBe(false);
  });

  it('refuses a download whose checksum is not the pinned one, and leaves nothing behind', async () => {
    const pkg = fakePackage();
    const paths = fixture.ownedPaths(freshData());
    await expect(fixture.install({ options: installOf(), paths, write: () => {}, deps: { ...depsFor(pkg), integrity: `sha512-${'A'.repeat(86)}==` } })).rejects.toThrow(/not the pinned one/);
    expect(existsSync(paths.dir)).toBe(false);
  });

  it('refuses a package that reports another version, a platform it does not pin, and a second install', async () => {
    const paths = fixture.ownedPaths(freshData());
    await expect(fixture.install({ options: installOf(), paths, write: () => {}, deps: depsFor(fakePackage('1.19.6')) })).rejects.toThrow(/reported 1\.19\.6, not 2\.5\.1/);
    expect(existsSync(paths.dir)).toBe(false);
    await expect(fixture.install({ options: installOf(), paths, write: () => {}, deps: { ...depsFor(fakePackage()), platformKey: 'win32-x64' } })).rejects.toThrow(/no pinned OpenCode/);
    const { paths: again } = await installed();
    await expect(fixture.install({ options: installOf(), paths: again, write: () => {}, deps: depsFor(fakePackage()) })).rejects.toThrow(/already there/);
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
      options: installOf(),
      paths, write: () => {},
      deps: { ...base, integrity: `sha512-${'A'.repeat(86)}==`, download: async (url, fd) => { arrived(); await downloading; return base.download!(url, fd); } },
    });
    await started;
    expect(readFileSync(paths.marker, 'utf8')).toBe(fixture.MARKER_TEXT);
    await expect(fixture.remove({ paths, write: () => {} })).rejects.toThrow(/another install, start, stop, acp-check or remove/);
    await expect(fixture.install({ options: installOf(), paths, write: () => {}, deps: depsFor(pkg) })).rejects.toThrow(/already there/);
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
      options: installOf(),
      paths, write: () => {},
      deps: {
        ...base, integrity: `sha512-${'A'.repeat(86)}==`,
        download: async (url, fd) => {
          const got = await base.download!(url, fd);
          // A real folder takes the name while this one downloads, with the marker and even this install's lock text.
          renameSync(paths.dir, replaced);
          mkdirSync(paths.dir, { mode: 0o700 });
          writeFileSync(paths.marker, fixture.MARKER_TEXT);
          writeFileSync(paths.lock, readFileSync(join(replaced, 'action.lock')));
          return got;
        },
      },
    })).rejects.toThrow(/not the pinned one/);
    expect(readFileSync(paths.marker, 'utf8')).toBe(fixture.MARKER_TEXT);
    expect(readFileSync(paths.lock, 'utf8')).toBe(readFileSync(join(replaced, 'action.lock'), 'utf8'));
  });

  /** Moves the fixture folder aside and puts a real copy of it in its place (marker, lock text and all), with a file to keep. */
  function replaceWithCopy(paths: Paths): { aside: string; untouched: () => void } {
    const aside = `${paths.dir}.locked`;
    renameSync(paths.dir, aside);
    execFileSync('cp', ['-R', aside, paths.dir]);
    writeFileSync(join(paths.dir, 'keep'), 'keep');
    const before = readdirSync(paths.dir).sort();
    return {
      aside,
      untouched: () => {
        expect(readdirSync(paths.dir).sort()).toEqual(before);
        expect(readFileSync(paths.lock, 'utf8')).toBe(readFileSync(join(aside, 'action.lock'), 'utf8'));
      },
    };
  }

  it('writes nothing into a real copy put in its place during a download that passes its checksum, and does not report it installed', async () => {
    const pkg = fakePackage();
    const paths = fixture.ownedPaths(freshData());
    const base = depsFor(pkg);
    let swapped: ReturnType<typeof replaceWithCopy> | null = null;
    const out: string[] = [];
    await expect(fixture.install({
      options: installOf(), paths, write: text => out.push(text),
      deps: { ...base, download: async (url, fd) => { swapped = replaceWithCopy(paths); return base.download!(url, fd); } },
    })).rejects.toThrow(/changed while this ran/);
    swapped!.untouched();
    expect(readdirSync(paths.dir).sort()).toEqual(['.opencode-fixture-folder', 'action.lock', 'bin', 'download.tgz', 'keep']);
    expect(lstatSync(join(paths.dir, 'bin', 'opencode')).size).toBe(0);
    expect(out.join('')).not.toContain('"installed":true');
  });

  it('writes nothing into a real copy put in its place while it unpacks', async () => {
    const paths = fixture.ownedPaths(freshData());
    const deps = depsFor(fakePackage()); // packed before the stand-in `tar` is first on the PATH
    const realTar = execFileSync('/bin/sh', ['-c', 'command -v tar'], { encoding: 'utf8' }).trim();
    const shims = mkdtempSync('/tmp/aio-lt-of-shim-');
    folders.push(shims);
    // `tar` reads and writes only what it was handed, so it runs on after the swap, as a slow unpacking would.
    writeFileSync(join(shims, 'tar'), `#!/bin/sh
mv "${paths.dir}" "${paths.dir}.locked"; cp -R "${paths.dir}.locked" "${paths.dir}"; : > "${paths.dir}/keep"
exec "${realTar}" "$@"
`, { mode: 0o700 });
    const savedPath = process.env['PATH'];
    process.env['PATH'] = `${shims}:${savedPath}`;
    try {
      await expect(fixture.install({ options: installOf(), paths, write: () => {}, deps })).rejects.toThrow(/changed while this ran/);
    } finally {
      process.env['PATH'] = savedPath;
    }
    expect(readdirSync(paths.dir).sort()).toEqual(['.opencode-fixture-folder', 'action.lock', 'bin', 'download.tgz', 'keep']);
    expect(lstatSync(join(paths.dir, 'bin', 'opencode')).size).toBe(0);
    // The executable went into the folder this install locked, through the file it had open.
    expect(readFileSync(join(`${paths.dir}.locked`, 'bin', 'opencode'), 'utf8')).toContain(`opencode ${fixture.VERSION}`);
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

  it('reports prompt tokens that follow the size of the request, so a client\'s context reading can rise and fall', async () => {
    const { port } = await listening({});
    const promptTokens = async (text: string): Promise<number> => {
      const reply = await post(port, withTools(text));
      return Number(/"prompt_tokens":(\d+)/.exec(reply.text)?.[1]);
    };
    const short = await promptTokens('hello');
    const long = await promptTokens(`hello ${'word '.repeat(4000)}`);
    expect(short).toBeGreaterThan(0);
    expect(long - short).toBeGreaterThanOrEqual(5000);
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

  it('counts a turn as carrying the summary only when its request holds the text this model wrote for the compaction', async () => {
    const { model, port } = await listening({});
    const summary = sseText((await post(port, compactionRequest())).text);
    const carried = [{ role: 'user', content: [{ type: 'text', text: `<conversation-checkpoint>\n${summary}` }] }, { role: 'user', content: 'go on' }];
    await post(port, withTools('hello'));
    // A title request has no tools, and a second compaction is not the turn that shows the first one was applied.
    await post(port, { model: 'scripted', messages: carried });
    await post(port, { model: 'scripted', tools: [{ type: 'function' }], messages: [...carried, ...compactionRequest().messages] });
    expect(model.counts()).toMatchObject({ summaryCarried: 0 });
    await post(port, { model: 'scripted', tools: [{ type: 'function' }], messages: carried });
    expect(model.counts()).toMatchObject({ summaryCarried: 1, compactions: 2 });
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
  it('runs a real loopback server for the installed fixture, writes the global config and leaves the working folder empty, and removes everything', async () => {
    const { data, paths } = await installed();
    const port = await freePort();
    const out: string[] = [];
    expect(await fixture.start({ options: optionsOf(['--listen-port', String(port), '--hold-ms', '2000', '--request-timeout-ms', '20000']), paths, write: text => out.push(text) })).toBe(0);
    const receipt = JSON.parse(out.at(-1)!) as { running: boolean; port: number; model: string; workingDirectory: string };
    expect(receipt).toMatchObject({ running: true, port, model: 'ltlocal/scripted', models: ['ltlocal/scripted', 'ltlocal/scripted-b'], workingDirectory: paths.work });
    const owner = JSON.parse(readFileSync(paths.owner, 'utf8')) as { pid: number };
    pids.push(owner.pid);
    // The provider is in the fixture's global config folder; nothing is written into the working folder.
    expect(paths.config).toBe(join(paths.dir, 'home', 'config', 'opencode', 'opencode.json'));
    expect(readdirSync(paths.work)).toEqual([]);
    const config = JSON.parse(readFileSync(paths.config, 'utf8')) as { enabled_providers: string[]; model: string; provider: { ltlocal: { options: Record<string, unknown>; models: Record<string, { tool_call: boolean }> } } };
    expect(config.enabled_providers).toEqual(['ltlocal']);
    expect(config.model).toBe('ltlocal/scripted');
    // Two models, so a check can switch models inside one session; both carry tools like the first.
    expect(Object.keys(config.provider.ltlocal.models)).toEqual(['scripted', 'scripted-b']);
    expect(Object.values(config.provider.ltlocal.models).every(model => model.tool_call)).toBe(true);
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
    expect(JSON.parse(removed.at(-1)!)).toEqual({ removed: true, serverEnded: true, serviceEnded: false });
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
    await expect(fixture.start({ options: optionsOf(['--listen-port', String(second), '--request-timeout-ms', '20000']), paths, write: () => {} })).rejects.toThrow(/another install, start, stop, acp-check or remove/);
    await expect(fixture.stop({ paths, write: () => {} })).rejects.toThrow(/another install, start, stop, acp-check or remove/);
    await expect(fixture.remove({ paths, write: () => {} })).rejects.toThrow(/another install, start, stop, acp-check or remove/);
    expect(await winner).toBe(0);
    const owner = JSON.parse(readFileSync(paths.owner, 'utf8')) as { pid: number; port: number };
    pids.push(owner.pid);
    expect(owner.port).toBe(first);
    expect(JSON.parse(out.at(-1)!)).toMatchObject({ running: true, port: first, requestTimeoutMs: 8000 });
    const config = JSON.parse(readFileSync(paths.config, 'utf8')) as { provider: { ltlocal: { options: Record<string, unknown> } } };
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
    expect(JSON.parse(out.at(-1)!)).toEqual({ stopped: true, serverEnded: true, serviceEnded: false, installed: true });
    expect(pidAlive(first.pid)).toBe(false);
    expect(existsSync(paths.launcher)).toBe(true);
    expect(await fixture.status({ paths, write: () => {} })).toBe(1);

    expect(await fixture.start({ options: optionsOf(['--listen-port', String(port)]), paths, write: () => {} })).toBe(0);
    const second = JSON.parse(readFileSync(paths.owner, 'utf8')) as { pid: number };
    pids.push(second.pid);
    expect(second.pid).not.toBe(first.pid);
    const config = JSON.parse(readFileSync(paths.config, 'utf8')) as { provider: { ltlocal: { options: Record<string, unknown> } } };
    expect(config.provider.ltlocal.options).not.toHaveProperty('timeout');
    expect(await fixture.status({ paths, write: () => {} })).toBe(0);
    expect(await fixture.stop({ paths, write: () => {} })).toBe(0);
    out.length = 0;
    expect(await fixture.stop({ paths, write: text => out.push(text) })).toBe(0);
    expect(JSON.parse(out.at(-1)!)).toEqual({ stopped: true, serverEnded: false, serviceEnded: false, installed: true });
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
    await expect(fixture.stop({ paths, write: () => {} })).rejects.toThrow(/another install, start, stop, acp-check or remove/);
    await expect(fixture.start({ options: optionsOf(['--listen-port', String(await freePort())]), paths, write: () => {} })).rejects.toThrow(/another install, start, stop, acp-check or remove/);
    await expect(fixture.remove({ paths, write: () => {} })).rejects.toThrow(/another install, start, stop, acp-check or remove/);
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
    await expect(removing).rejects.toThrow(/changed while this ran/);
    leftAloneOutside();
    unswap();
    expect(existsSync(paths.launcher)).toBe(true);
  }, 30_000);

  it('ends the scripted model it started, and takes no record, when a real copy is put in place of its folder while it starts', async () => {
    const { paths } = await installed();
    const aside = `${paths.dir}.locked`;
    let child: ReturnType<typeof spawn> | null = null;
    await expect(fixture.start({
      options: optionsOf(['--listen-port', String(await freePort())]), paths, write: () => {},
      deps: {
        spawn: ((...args: Parameters<typeof spawn>) => {
          child = spawn(...args);
          pids.push(child.pid!);
          renameSync(paths.dir, aside);
          execFileSync('cp', ['-R', aside, paths.dir]);
          return child;
        }) as typeof spawn,
      },
    })).rejects.toThrow(/changed while this ran/);
    // The server refuses the copy (it is not the folder it was handed), so it records itself nowhere and ends.
    for (let waited = 0; pidAlive(child!.pid!) && waited < 50; waited += 1) await new Promise(resolve => setTimeout(resolve, 100));
    expect(pidAlive(child!.pid!)).toBe(false);
    expect(existsSync(paths.owner)).toBe(false);
    expect(existsSync(join(aside, 'owner.json'))).toBe(false);
    // The copy still carries the lock's text: it was not unlocked either.
    expect(readFileSync(paths.lock, 'utf8')).toBe(readFileSync(join(aside, 'action.lock'), 'utf8'));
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
    expect(JSON.parse(removed.at(-1)!)).toEqual({ removed: true, serverEnded: false, serviceEnded: false });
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

describe('opencode-fixture.js linked home folder', () => {
  /** Puts a link to a folder outside the copy in place of one of the folders OpenCode is handed, with a file in it to keep. */
  function linkOutside(paths: Paths, name: string): { keep: string } {
    const outside = mkdtempSync('/tmp/aio-lt-of-out-');
    folders.push(outside);
    const target = join(paths.dir, name);
    const moved = join(outside, 'moved');
    if (existsSync(target)) renameSync(target, moved);
    else mkdirSync(moved);
    // Where OpenCode's global config would be for this link, holding someone's own file.
    const config = join(moved, ...['config', 'opencode'].slice(name === 'home' ? 0 : name.split('/').length - 1));
    mkdirSync(config, { recursive: true });
    const keep = join(config, 'keep');
    writeFileSync(keep, 'keep');
    symlinkSync(moved, target);
    return { keep };
  }
  const LINKED = ['home', 'home/user', 'home/config', 'home/config/opencode', 'home/data', 'home/data/opencode', 'home/state', 'home/cache'];

  it.each(LINKED)('start refuses a link at %s, and leaves what it names alone', async name => {
    const { paths } = await installed();
    const { keep } = linkOutside(paths, name);
    await expect(fixture.start({ options: optionsOf(['--listen-port', String(await freePort())]), paths, write: () => {} })).rejects.toThrow(/is not a real folder of this user's/);
    expect(readFileSync(keep, 'utf8')).toBe('keep');
    expect(existsSync(join(keep, '..', 'opencode.json'))).toBe(false);
    expect(existsSync(paths.owner)).toBe(false);
    expect(await fixture.remove({ paths, write: () => {} })).toBe(0);
    expect(readFileSync(keep, 'utf8')).toBe('keep');
  }, 60_000);

  it.each(['home/data', 'work'])('acp-check refuses a link that appeared at %s after start, and does not run OpenCode', async name => {
    const { paths } = await installed();
    expect(await fixture.start({ options: optionsOf(['--listen-port', String(await freePort())]), paths, write: () => {} })).toBe(0);
    pids.push((JSON.parse(readFileSync(paths.owner, 'utf8')) as { pid: number }).pid);
    const ran = join(paths.dir, 'ran');
    writeFileSync(paths.launcher, `#!/bin/sh\ntouch "${ran}"\n`, { mode: 0o700 });
    const { keep } = linkOutside(paths, name);
    await expect(fixture.acpCheck({ paths, write: () => {} })).rejects.toThrow(/is not a real folder of this user's/);
    expect(existsSync(ran)).toBe(false);
    expect(readFileSync(keep, 'utf8')).toBe('keep');
    expect(await fixture.remove({ paths, write: () => {} })).toBe(0);
  }, 60_000);
});

describe('opencode-fixture.js linked executable', () => {
  /** A script outside the copy that records being run. */
  function outsideScript(file: string, ran: string): void {
    writeFileSync(file, `#!/bin/sh\ntouch "${ran}"\n`, { mode: 0o700 });
  }

  it.each([
    ['bin', 'a link'],
    ['bin/opencode', 'a link'],
    ['bin/opencode', 'a second name of a file elsewhere'],
    ['opencode', 'a second name of a file elsewhere'],
  ] as const)('acp-check refuses %s being %s, and runs nothing', async (name, how) => {
    const { paths } = await installed();
    expect(await fixture.start({ options: optionsOf(['--listen-port', String(await freePort())]), paths, write: () => {} })).toBe(0);
    pids.push((JSON.parse(readFileSync(paths.owner, 'utf8')) as { pid: number }).pid);
    const outside = mkdtempSync('/tmp/aio-lt-of-out-');
    folders.push(outside);
    const ran = join(outside, 'ran');
    const target = join(paths.dir, name);
    const elsewhere = join(outside, 'opencode');
    rmSync(target, { recursive: true });
    if (name === 'bin') {
      mkdirSync(join(outside, 'bin'));
      outsideScript(join(outside, 'bin', 'opencode'), ran);
      symlinkSync(join(outside, 'bin'), target);
    } else {
      outsideScript(elsewhere, ran);
      if (how === 'a link') symlinkSync(elsewhere, target);
      else linkSync(elsewhere, target);
    }
    // Unrefused, the outside script would run: as the launcher, or as what the installed launcher execs.
    await expect(fixture.acpCheck({ paths, write: () => {} })).rejects.toThrow(/is not this fixture's own/);
    expect(existsSync(ran)).toBe(false);
    expect(existsSync(paths.lock)).toBe(false);
    expect(await fixture.remove({ paths, write: () => {} })).toBe(0);
    expect(existsSync(name === 'bin' ? join(outside, 'bin', 'opencode') : elsewhere)).toBe(true);
  }, 60_000);
});

describe('opencode-fixture.js background service', () => {
  /**
   * Makes the fixture's installed executable a real program of its own (a copy of Node), so the system reports that file as
   * what a process running it runs, as it does for OpenCode's.
   */
  function installNativeExecutable(paths: Paths): void {
    copyFileSync(process.execPath, paths.bin, constants.COPYFILE_FICLONE);
    chmodSync(paths.bin, 0o700);
    // Homebrew's Node loads its library from beside itself, so that goes with the copy.
    const lib = join(dirname(process.execPath), '..', 'lib');
    for (const name of existsSync(lib) ? readdirSync(lib).filter(entry => entry.startsWith('libnode')) : []) {
      copyFileSync(join(lib, name), join(paths.binDir, name), constants.COPYFILE_FICLONE);
    }
  }

  type Stand = 'service' | 'client' | 'impostor' | 'argument' | 'foreign';
  /**
   * A process that sleeps, recorded where OpenCode 2.0.18 records its background service, inside the fixture. 'service' is the
   * fixture's executable shown as the real service is (`<fixture>/bin/opencode serve --service`). 'client' is that executable
   * doing something else. 'impostor' shows the service's command line but runs another program. 'argument' only carries the
   * fixture's path as an argument, and 'foreign' names nothing of the fixture's.
   */
  function startService(paths: Paths, stand: Stand, { ignoreTerm = false } = {}): number {
    installNativeExecutable(paths);
    const cwd = mkdtempSync('/tmp/aio-lt-of-svc-');
    folders.push(cwd);
    // Node takes its first argument as the script to run, so these files make `serve --service` and `acp` sleep.
    for (const name of ['serve', 'acp']) writeFileSync(join(cwd, name), `${ignoreTerm ? "process.on('SIGTERM', () => {});" : ''}setInterval(() => {}, 1000);\n`);
    const options = { cwd, detached: true, stdio: 'ignore' as const };
    const child = stand === 'service' ? spawn(paths.bin, ['serve', '--service'], options)
      : stand === 'client' ? spawn(paths.bin, ['acp'], options)
        : stand === 'impostor' ? spawn(process.execPath, ['serve', '--service'], { ...options, argv0: paths.bin })
          : spawn('/bin/sh', ['-c', 'sleep 300; true', ...(stand === 'argument' ? [paths.bin] : [])], options);
    child.unref();
    pids.push(child.pid!);
    const state = join(paths.dir, 'home', 'state', 'opencode');
    mkdirSync(state, { recursive: true });
    writeFileSync(join(state, 'service.json'), JSON.stringify({ id: 'x', version: '2.0.18', url: 'http://127.0.0.1:1', pid: child.pid, password: 'placeholder' }));
    return child.pid!;
  }
  /** A launcher that logs what it was asked and ends whatever the record names when asked `service stop`, so a test shows it was never asked. */
  function stoppingLauncher(paths: Paths): string {
    const calls = join(paths.dir, 'launcher.calls');
    writeFileSync(paths.launcher, `#!/bin/sh\necho "$@" >> "${calls}"\nif [ "$1 $2" = "service stop" ]; then kill $(sed 's/.*"pid":\\([0-9]*\\).*/\\1/' "${join(paths.dir, 'home', 'state', 'opencode', 'service.json')}"); fi\n`, { mode: 0o700 });
    return calls;
  }
  const stopped = async (paths: Paths, deps: Deps = { endWaitMs: 300 }) => {
    const out: string[] = [];
    expect(await fixture.stop({ paths, write: text => out.push(text), deps })).toBe(0);
    return JSON.parse(out.at(-1)!) as { stopped: boolean; serverEnded: boolean; serviceEnded: boolean };
  };

  it('stop ends it itself, never through the launcher, and says so', async () => {
    const { paths } = await installed();
    const calls = stoppingLauncher(paths);
    const pid = startService(paths, 'service');
    expect(pidAlive(pid)).toBe(true);
    expect(await stopped(paths, { endWaitMs: 5000 })).toMatchObject({ stopped: true, serverEnded: false, serviceEnded: true });
    expect(pidAlive(pid)).toBe(false);
    // OpenCode's `service stop` reads the record again, so the process it ended would not be the one checked.
    expect(existsSync(calls)).toBe(false);
    expect(existsSync(paths.launcher)).toBe(true);
  }, 30_000);

  it('start ends a service an earlier run left, before it recreates the folders', async () => {
    const { paths } = await installed();
    const calls = stoppingLauncher(paths);
    const pid = startService(paths, 'service');
    const out: string[] = [];
    expect(await fixture.start({ options: optionsOf(['--listen-port', String(await freePort())]), paths, write: text => out.push(text), deps: { endWaitMs: 5000 } })).toBe(0);
    pids.push((JSON.parse(readFileSync(paths.owner, 'utf8')) as { pid: number }).pid);
    expect(pidAlive(pid)).toBe(false);
    expect(existsSync(calls)).toBe(false);
    expect(JSON.parse(out.at(-1)!)).toMatchObject({ running: true });
    expect(await fixture.remove({ paths, write: () => {} })).toBe(0);
  }, 30_000);

  it('start leaves a record naming a foreign process alone', async () => {
    const { paths } = await installed();
    const calls = stoppingLauncher(paths);
    const foreign = startService(paths, 'foreign');
    expect(await fixture.start({ options: optionsOf(['--listen-port', String(await freePort())]), paths, write: () => {} })).toBe(0);
    pids.push((JSON.parse(readFileSync(paths.owner, 'utf8')) as { pid: number }).pid);
    expect(pidAlive(foreign)).toBe(true);
    expect(existsSync(calls)).toBe(false);
    expect(await fixture.remove({ paths, write: () => {} })).toBe(0);
  }, 30_000);

  it('remove ends it before deleting the folder, so no process is left running out of a deleted install', async () => {
    const { paths, data } = await installed();
    stoppingLauncher(paths);
    const pid = startService(paths, 'service');
    const out: string[] = [];
    expect(await fixture.remove({ paths, write: text => out.push(text), deps: { endWaitMs: 5000 } })).toBe(0);
    expect(JSON.parse(out.at(-1)!)).toEqual({ removed: true, serverEnded: false, serviceEnded: true });
    expect(pidAlive(pid)).toBe(false);
    expect(existsSync(paths.dir)).toBe(false);
    expect(existsSync(data)).toBe(true);
  }, 30_000);

  it('kills one that ignores the first signal, after checking again that it is still the fixture\'s', async () => {
    const { paths } = await installed();
    const pid = startService(paths, 'service', { ignoreTerm: true });
    expect(await stopped(paths)).toMatchObject({ serviceEnded: true });
    expect(pidAlive(pid)).toBe(false);
  }, 30_000);

  it('never signals a process its record names that is not the fixture\'s, and says nothing was ended', async () => {
    const { paths } = await installed();
    const foreign = startService(paths, 'foreign');
    expect(await stopped(paths)).toMatchObject({ stopped: true, serviceEnded: false });
    expect(pidAlive(foreign)).toBe(true);
    // This process is the strongest foreign one there is.
    writeFileSync(paths.serviceRecord, JSON.stringify({ pid: process.pid }));
    expect(await stopped(paths)).toMatchObject({ serviceEnded: false });
    expect(pidAlive(process.pid)).toBe(true);
    expect(existsSync(paths.dir)).toBe(true);
  }, 30_000);

  it.each(['impostor', 'client', 'argument', 'foreign'] as const)('asks and signals nothing of a recorded process that is not the service (%s)', async stand => {
    const { paths } = await installed();
    const calls = stoppingLauncher(paths);
    const pid = startService(paths, stand);
    expect(await stopped(paths)).toMatchObject({ stopped: true, serviceEnded: false });
    expect(pidAlive(pid)).toBe(true);
    // The launcher was never run, so nothing could be stopped through it either.
    expect(existsSync(calls)).toBe(false);
  }, 30_000);

  it('touches nothing, and keeps the folder, when the installed executable is no longer a file it can be compared with', async () => {
    const { paths } = await installed();
    const calls = stoppingLauncher(paths);
    const pid = startService(paths, 'service');
    // A link at the executable's name would otherwise make whatever it names the fixture's own program.
    rmSync(paths.bin);
    symlinkSync(process.execPath, paths.bin);
    await expect(fixture.stop({ paths, write: () => {}, deps: { endWaitMs: 300 } })).rejects.toThrow(/could not be checked/);
    await expect(fixture.remove({ paths, write: () => {}, deps: { endWaitMs: 300 } })).rejects.toThrow(/could not be checked/);
    expect(pidAlive(pid)).toBe(true);
    expect(existsSync(calls)).toBe(false);
    expect(existsSync(paths.dir)).toBe(true);
  }, 30_000);

  it.each(['home', 'home/state', 'home/state/opencode'])('reads no record through a link at %s, so nothing outside the fixture is read, asked or signalled', async name => {
    const { paths } = await installed();
    const calls = stoppingLauncher(paths);
    const pid = startService(paths, 'service');
    const outside = mkdtempSync('/tmp/aio-lt-of-out-');
    folders.push(outside);
    const moved = join(outside, 'moved');
    renameSync(join(paths.dir, name), moved);
    symlinkSync(moved, join(paths.dir, name));
    expect(await stopped(paths)).toMatchObject({ stopped: true, serviceEnded: false });
    expect(pidAlive(pid)).toBe(true);
    expect(existsSync(calls)).toBe(false);
    expect(await fixture.remove({ paths, write: () => {} })).toBe(0);
    expect(pidAlive(pid)).toBe(true);
    expect(readdirSync(outside)).toEqual(['moved']);
  }, 30_000);

  it.each(['a link to a file outside', 'a second name of a file outside', 'a pipe'] as const)('reads no record that is %s, and never waits on it', async how => {
    const { paths } = await installed();
    const calls = stoppingLauncher(paths);
    const pid = startService(paths, 'service');
    const outside = mkdtempSync('/tmp/aio-lt-of-out-');
    folders.push(outside);
    const elsewhere = join(outside, 'service.json');
    renameSync(paths.serviceRecord, elsewhere);
    if (how === 'a link to a file outside') symlinkSync(elsewhere, paths.serviceRecord);
    else if (how === 'a second name of a file outside') linkSync(elsewhere, paths.serviceRecord);
    else execFileSync('mkfifo', [paths.serviceRecord]);
    // A pipe with no writer would block an ordinary read for good; the test's own time limit catches that.
    expect(await stopped(paths)).toMatchObject({ stopped: true, serviceEnded: false });
    expect(pidAlive(pid)).toBe(true);
    expect(existsSync(calls)).toBe(false);
    expect(await fixture.remove({ paths, write: () => {} })).toBe(0);
    expect(existsSync(elsewhere)).toBe(true);
  }, 30_000);

  it.each(['stop', 'start', 'remove'] as const)('%s runs no launcher and signals nothing when the fixture is moved out and linked back while it identifies the service', async action => {
    const { paths } = await installed();
    const calls = stoppingLauncher(paths);
    const pid = startService(paths, 'service');
    const outside = mkdtempSync('/tmp/aio-lt-of-out-');
    folders.push(outside);
    const moved = join(outside, 'moved');
    // The first `ps` (identifying the recorded service, a wait) moves the copy's fixture folder out and links it back, so
    // every file inside is the same one, only reached through a link outside the copy.
    const realPs = execFileSync('/bin/sh', ['-c', 'command -v ps'], { encoding: 'utf8' }).trim();
    const shims = mkdtempSync('/tmp/aio-lt-of-shim-');
    folders.push(shims);
    const flag = join(shims, 'swapped');
    writeFileSync(join(shims, 'ps'), `#!/bin/sh\nif [ ! -e "${flag}" ]; then : > "${flag}"; mv "${paths.overrides}" "${moved}"; ln -s "${moved}" "${paths.overrides}"; fi\nexec "${realPs}" "$@"\n`, { mode: 0o700 });
    const savedPath = process.env['PATH'];
    process.env['PATH'] = `${shims}:${savedPath}`;
    try {
      const deps = { endWaitMs: 300 };
      const running = action === 'stop' ? fixture.stop({ paths, write: () => {}, deps })
        : action === 'start' ? fixture.start({ options: optionsOf(['--listen-port', String(await freePort())]), paths, write: () => {}, deps })
          : fixture.remove({ paths, write: () => {}, deps });
      await expect(running).rejects.toThrow(/changed while this ran/);
    } finally {
      process.env['PATH'] = savedPath;
    }
    expect(existsSync(flag)).toBe(true);
    expect(existsSync(calls)).toBe(false);
    expect(pidAlive(pid)).toBe(true);
    expect(existsSync(join(moved, 'opencode-fixture', 'opencode'))).toBe(true);
    rmSync(paths.overrides);
    renameSync(moved, paths.overrides);
    rmSync(paths.lock, { force: true });
    expect(existsSync(paths.owner)).toBe(false);
    expect(await fixture.remove({ paths, write: () => {}, deps: { endWaitMs: 5000 } })).toBe(0);
    expect(pidAlive(pid)).toBe(false);
  }, 30_000);

  /** Puts a `ps` first on the PATH that runs `once` (a shell line) on its first call only, then the real `ps`. */
  async function withPsShim<T>(once: string, body: () => Promise<T>): Promise<{ result: PromiseSettledResult<T>; flag: string }> {
    const realPs = execFileSync('/bin/sh', ['-c', 'command -v ps'], { encoding: 'utf8' }).trim();
    const shims = mkdtempSync('/tmp/aio-lt-of-shim-');
    folders.push(shims);
    const flag = join(shims, 'ran');
    writeFileSync(join(shims, 'ps'), `#!/bin/sh\nif [ ! -e "${flag}" ]; then : > "${flag}"; ${once}; fi\nexec "${realPs}" "$@"\n`, { mode: 0o700 });
    const savedPath = process.env['PATH'];
    process.env['PATH'] = `${shims}:${savedPath}`;
    try {
      const [result] = await Promise.allSettled([body()]);
      return { result, flag };
    } finally {
      process.env['PATH'] = savedPath;
    }
  }

  it.each(['stop', 'start', 'remove'] as const)('%s ends the very service it identified, even when the record is rewritten to name another process meanwhile', async action => {
    const { paths } = await installed();
    const calls = stoppingLauncher(paths);
    const pid = startService(paths, 'service');
    const bystander = spawn('/bin/sh', ['-c', 'sleep 300; true'], { detached: true, stdio: 'ignore' });
    bystander.unref();
    pids.push(bystander.pid!);
    // While the recorded service is being identified, its record is rewritten in place to name an unrelated process. A
    // launcher's `service stop` reads the record again, so it would end that process instead.
    const deps = { endWaitMs: 300 };
    const { result, flag } = await withPsShim(`printf '{"pid":${bystander.pid}}' > "${paths.serviceRecord}"`, async () => (
      action === 'stop' ? fixture.stop({ paths, write: () => {}, deps })
        : action === 'start' ? fixture.start({ options: optionsOf(['--listen-port', String(await freePort())]), paths, write: () => {}, deps })
          : fixture.remove({ paths, write: () => {}, deps })
    ));
    expect(result).toMatchObject({ status: 'fulfilled', value: 0 });
    if (action === 'start') pids.push((JSON.parse(readFileSync(paths.owner, 'utf8')) as { pid: number }).pid);
    expect(existsSync(flag)).toBe(true);
    expect(pidAlive(bystander.pid!)).toBe(true);
    expect(pidAlive(pid)).toBe(false);
    if (action !== 'remove') {
      expect(existsSync(calls)).toBe(false);
      expect(await fixture.remove({ paths, write: () => {} })).toBe(0);
    }
    expect(pidAlive(bystander.pid!)).toBe(true);
  }, 30_000);

  it.each(['stop', 'start', 'remove'] as const)('%s changes, deletes and unlocks nothing when the fixture is replaced by a real marked copy while it identifies the service', async action => {
    const { paths } = await installed();
    const pid = startService(paths, 'service');
    const aside = `${paths.dir}.locked`;
    // The copy carries the marker, the launcher, the executable and even the lock's text, as real files and folders of this
    // user's; only the folder the action locked is gone from the name.
    const swap = `mv "${paths.dir}" "${aside}"; cp -R "${aside}" "${paths.dir}"; : > "${paths.dir}/keep"`;
    const deps = { endWaitMs: 300 };
    const { result, flag } = await withPsShim(swap, async () => (
      action === 'stop' ? fixture.stop({ paths, write: () => {}, deps })
        : action === 'start' ? fixture.start({ options: optionsOf(['--listen-port', String(await freePort())]), paths, write: () => {}, deps })
          : fixture.remove({ paths, write: () => {}, deps })
    ));
    expect(existsSync(flag)).toBe(true);
    expect(result.status).toBe('rejected');
    expect(String((result as PromiseRejectedResult).reason)).toMatch(/changed while this ran/);
    expect(pidAlive(pid)).toBe(true);
    // The replacement is exactly as it was put there: nothing made, deleted or unlocked in it.
    expect(readdirSync(paths.dir).sort()).toEqual(readdirSync(aside).concat('keep').sort());
    expect(readFileSync(paths.lock, 'utf8')).toBe(readFileSync(join(aside, 'action.lock'), 'utf8'));
    expect(existsSync(paths.work)).toBe(false);
    expect(existsSync(paths.owner)).toBe(false);
    rmSync(paths.dir, { recursive: true });
    renameSync(aside, paths.dir);
    rmSync(paths.lock, { force: true });
    expect(await fixture.remove({ paths, write: () => {}, deps: { endWaitMs: 5000 } })).toBe(0);
    expect(pidAlive(pid)).toBe(false);
  }, 30_000);

  it('takes over no lock in a real copy put in place of its folder while it looks up the process a stale lock names', async () => {
    const { paths } = await installed();
    // A live process that is not this script: its lock is stale, but finding that out takes a `ps`, a wait.
    const other = spawn('/bin/sh', ['-c', 'sleep 300; true'], { detached: true, stdio: 'ignore' });
    other.unref();
    pids.push(other.pid!);
    writeFileSync(paths.lock, JSON.stringify({ pid: other.pid, token: 'stale' }));
    const aside = `${paths.dir}.locked`;
    const { result, flag } = await withPsShim(`mv "${paths.dir}" "${aside}"; cp -R "${aside}" "${paths.dir}"`, () => fixture.remove({ paths, write: () => {} }));
    expect(existsSync(flag)).toBe(true);
    expect(result.status).toBe('rejected');
    expect(String((result as PromiseRejectedResult).reason)).toMatch(/changed while this ran/);
    expect(readdirSync(paths.dir).sort()).toEqual(readdirSync(aside).sort());
    expect(JSON.parse(readFileSync(paths.lock, 'utf8'))).toEqual({ pid: other.pid, token: 'stale' });
  }, 30_000);

  it('ignores a record that is missing, unreadable, without a usable process id, or of a process that has gone', async () => {
    const { paths } = await installed();
    expect(await stopped(paths)).toMatchObject({ serviceEnded: false });
    mkdirSync(join(paths.dir, 'home', 'state', 'opencode'), { recursive: true });
    for (const text of ['', '{', 'null', '{"pid":"12"}', '{"pid":-5}', '{"pid":0}', '{"pid":1}', '{"pid":1.5}']) {
      writeFileSync(paths.serviceRecord, text);
      expect(await stopped(paths), text).toMatchObject({ serviceEnded: false });
    }
    const gone = startService(paths, 'service');
    process.kill(gone, 'SIGKILL');
    await new Promise(resolve => setTimeout(resolve, 300));
    expect(await stopped(paths)).toMatchObject({ serviceEnded: false });
  }, 30_000);
});

describe('opencode-fixture.js acp-check', () => {
  type Mode = 'good' | 'marked' | 'silentfail' | 'failed' | 'contradicted' | 'chatty' | 'emptychunk' | 'thought' | 'retry' | 'nocompact' | 'missing' | 'hang' | 'noswitch' | 'liar';
  interface TurnReceipt { stopReason: string; updateKinds: string[]; answerChars: number; compactionStatuses: string[]; otherUpdates: number; model?: string; modelRequests?: number | null; compactionRequests?: number | null; summaryCarried?: number | null }
  interface Receipt { ok: boolean; version: string | null; modelsOffered: string[]; turns: TurnReceipt[]; compact: TurnReceipt | null; afterCompact: TurnReceipt | null; modelServer: { requests: number; completed: number; compactions: number; summaryCarried: number } | null; error: string | null }

  /**
   * A stand-in for `opencode acp` that speaks just enough of the protocol; like the real one it sends a compaction request to
   * the model server and, when the compaction works, carries the reply's summary in later requests. 'silentfail' is how
   * 2.0.18 shows a failed compaction: `end_turn`, no update, and the history unchanged. 'marked' and 'failed' send 2.5.1's
   * markers.
   */
  function fakeAcpLauncher(paths: Paths, port: number, mode: Mode): string {
    const pidFile = join(paths.dir, 'fake-acp.pid');
    const compaction = JSON.stringify(compactionRequest());
    writeFileSync(paths.launcher, `#!${process.execPath}
const http = require('http');
const readline = require('readline');
require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
const mode = ${JSON.stringify(mode)};
let current = 'ltlocal/scripted';
const models = mode === 'missing' ? ['opencode/big-pickle'] : ['opencode/big-pickle', 'ltlocal/scripted', 'ltlocal/scripted-b'];
let summary = null;
const send = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n');
const update = body => send({ method: 'session/update', params: { sessionId: 's1', update: body } });
const chunk = text => update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });
const marker = status => update({ sessionUpdate: 'session_info_update', _meta: { 'opencode/compaction': { status } } });
const post = body => new Promise(resolve => { const request = http.request({ host: '127.0.0.1', port: ${port}, method: 'POST', path: '/v1/chat/completions', headers: { 'content-type': 'application/json' } }, response => { let text = ''; response.on('data', piece => { text += piece; }); response.on('end', () => resolve(text.split('\\n').filter(line => line.startsWith('data: {')).map(line => JSON.parse(line.slice(6)).choices[0].delta.content || '').join(''))); }); request.on('error', resolve); request.end(JSON.stringify(body)); });
readline.createInterface({ input: process.stdin }).on('line', async line => {
  const message = JSON.parse(line);
  // A line that parses but is no message comes first: the client under test has to pass over it.
  if (message.method === 'initialize') { process.stdout.write('null\\n'); send({ id: message.id, result: { protocolVersion: 1, agentInfo: { name: 'OpenCode', version: '2.0.18' } } }); }
  else if (message.method === 'session/new') send({ id: message.id, result: { sessionId: 's1', configOptions: [{ id: 'model', type: 'select', currentValue: models[0], options: models.map(value => ({ value, name: value })) }] } });
  else if (message.method === 'session/set_config_option') {
    // 'noswitch' ignores the selection and says nothing about it; 'liar' says it switched but keeps the old model.
    if (mode !== 'noswitch' && mode !== 'liar') current = message.params.value;
    send({ id: message.id, result: mode === 'noswitch' ? {} : { configOptions: [{ id: 'model', type: 'select', currentValue: message.params.value, options: [] }] } });
  }
  else if (message.method === 'session/prompt') {
    const text = message.params.prompt.map(block => block.text).join('');
    if (text === '/compact') {
      if (mode === 'hang') return;
      if (mode === 'marked' || mode === 'failed' || mode === 'contradicted') marker('started');
      if (mode !== 'nocompact') {
        const reply = await post(${compaction});
        if (mode !== 'silentfail' && mode !== 'failed') summary = reply;
      }
      if (mode === 'marked') marker('completed');
      if (mode === 'failed' || mode === 'contradicted') marker('failed');
      if (mode === 'chatty') chunk('Here is a summary of the conversation');
      if (mode === 'emptychunk') chunk('');
      if (mode === 'thought') update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '' } });
      // The same kind of update a compaction marker comes in, carrying something else.
      if (mode === 'retry') update({ sessionUpdate: 'session_info_update', _meta: { 'opencode/retry': { attempt: 1 } } });
    } else {
      // An ordinary turn reaches the model server under the model in effect, as OpenCode's does.
      const history = summary === null ? [] : [{ role: 'user', content: '<conversation-checkpoint> ' + summary }];
      await post({ model: current.split('/')[1], tools: [{ type: 'function' }], messages: [...history, { role: 'user', content: text }] });
      chunk('OK.');
    }
    send({ id: message.id, result: { stopReason: 'end_turn' } });
  } else send({ id: message.id, error: { code: -32601, message: 'unknown' } });
}).on('close', () => process.exit(0));
`, { mode: 0o700 });
    return pidFile;
  }
  async function started() {
    const { paths } = await installed();
    const port = await freePort();
    expect(await fixture.start({ options: optionsOf(['--listen-port', String(port)]), paths, write: () => {} })).toBe(0);
    pids.push((JSON.parse(readFileSync(paths.owner, 'utf8')) as { pid: number }).pid);
    return { paths, port };
  }
  async function check(paths: Paths, deps: Deps = {}): Promise<{ code: number; receipt: Receipt }> {
    const out: string[] = [];
    const code = await fixture.acpCheck({ paths, write: text => out.push(text), deps });
    return { code, receipt: JSON.parse(out.at(-1)!) as Receipt };
  }

  it('offers both models, runs a turn on each, compacts with no update, and answers after it', async () => {
    const { paths, port } = await started();
    fakeAcpLauncher(paths, port, 'good');
    const { code, receipt } = await check(paths);
    expect(code).toBe(0);
    expect(receipt).toMatchObject({ ok: true, version: '2.0.18', error: null, modelServer: { compactions: 1, summaryCarried: 1 } });
    expect(receipt.modelsOffered).toEqual(['opencode/big-pickle', 'ltlocal/scripted', 'ltlocal/scripted-b']);
    expect(receipt.turns).toEqual([
      { model: 'ltlocal/scripted', stopReason: 'end_turn', updateKinds: ['agent_message_chunk'], answerChars: 3, compactionStatuses: [], otherUpdates: 1, modelRequests: 1 },
      { model: 'ltlocal/scripted-b', stopReason: 'end_turn', updateKinds: ['agent_message_chunk'], answerChars: 3, compactionStatuses: [], otherUpdates: 1, modelRequests: 1 },
    ]);
    expect(receipt.compact).toEqual({ stopReason: 'end_turn', updateKinds: [], answerChars: 0, compactionStatuses: [], otherUpdates: 0, compactionRequests: 1 });
    expect(receipt.afterCompact).toMatchObject({ stopReason: 'end_turn', answerChars: 3, summaryCarried: 1 });
    expect(existsSync(paths.lock)).toBe(false);
  }, 60_000);

  it('reports only the counts of its own run, so a second run cannot pass on the first one\'s compaction', async () => {
    const { paths, port } = await started();
    fakeAcpLauncher(paths, port, 'good');
    expect((await check(paths)).receipt.modelServer).toMatchObject({ compactions: 1 });
    expect((await check(paths)).receipt.modelServer).toMatchObject({ compactions: 1 });
    fakeAcpLauncher(paths, port, 'nocompact');
    const { code, receipt } = await check(paths);
    expect(code).toBe(1);
    expect(receipt).toMatchObject({ ok: false, modelServer: { compactions: 0 } });
  }, 60_000);

  it('passes a compaction whose markers say it completed', async () => {
    const { paths, port } = await started();
    fakeAcpLauncher(paths, port, 'marked');
    const { code, receipt } = await check(paths);
    expect(code).toBe(0);
    expect(receipt.compact).toMatchObject({ compactionStatuses: ['started', 'completed'], updateKinds: ['session_info_update'], otherUpdates: 0 });
  }, 60_000);

  it.each([
    // [how the client shows it, the statuses on /compact, whether the next turn carries the summary]
    ['silentfail', [], 0],
    ['failed', ['started', 'failed'], 0],
    ['contradicted', ['started', 'failed'], 1],
  ] as const)('fails a compaction that did not work although `/compact` ended end_turn with no text (%s)', async (mode, statuses, carried) => {
    const { paths, port } = await started();
    fakeAcpLauncher(paths, port, mode);
    const { code, receipt } = await check(paths);
    expect(code).toBe(1);
    expect(receipt).toMatchObject({ ok: false, error: null, modelServer: { compactions: 1 } });
    expect(receipt.compact).toMatchObject({ stopReason: 'end_turn', answerChars: 0, compactionRequests: 1, compactionStatuses: statuses });
    expect(receipt.afterCompact).toMatchObject({ stopReason: 'end_turn', answerChars: 3, summaryCarried: carried });
  }, 60_000);

  it('fails when `/compact` is answered with text, as an ordinary chat turn would be', async () => {
    const { paths, port } = await started();
    fakeAcpLauncher(paths, port, 'chatty');
    const { code, receipt } = await check(paths);
    expect(code).toBe(1);
    expect(receipt.ok).toBe(false);
    expect(receipt.compact).toMatchObject({ stopReason: 'end_turn', answerChars: 37, updateKinds: ['agent_message_chunk'] });
    expect(receipt.afterCompact).toMatchObject({ summaryCarried: 1 });
  }, 60_000);

  it.each([
    ['an empty answer chunk', 'emptychunk', 'agent_message_chunk'],
    ['a thought chunk', 'thought', 'agent_thought_chunk'],
    ['an update that is not a compaction marker', 'retry', 'session_info_update'],
  ] as const)('fails when `/compact` sends %s, although the compaction itself worked', async (_name, mode, kind) => {
    const { paths, port } = await started();
    fakeAcpLauncher(paths, port, mode);
    const { code, receipt } = await check(paths);
    expect(code).toBe(1);
    expect(receipt).toMatchObject({ ok: false, error: null });
    expect(receipt.compact).toMatchObject({ stopReason: 'end_turn', answerChars: 0, updateKinds: [kind], otherUpdates: 1, compactionRequests: 1 });
    expect(receipt.afterCompact).toMatchObject({ summaryCarried: 1 });
  }, 60_000);

  it('fails when OpenCode ignores the model selection, even though every turn answers', async () => {
    const { paths, port } = await started();
    fakeAcpLauncher(paths, port, 'noswitch');
    const { code, receipt } = await check(paths);
    expect(code).toBe(1);
    // Both turns answered and `/compact` was fine; only the second turn never reached `scripted-b` at the model server.
    expect(receipt).toMatchObject({ ok: false, error: null });
    expect(receipt.turns.map(turn => turn.modelRequests)).toEqual([1, 0]);
    expect(receipt.afterCompact).toMatchObject({ stopReason: 'end_turn', answerChars: 3 });
  }, 60_000);

  it('fails when OpenCode reports a different model than the one it was asked for, or says it switched but uses the old one', async () => {
    const { paths, port } = await started();
    fakeAcpLauncher(paths, port, 'liar');
    const { code, receipt } = await check(paths);
    expect(code).toBe(1);
    expect(receipt.ok).toBe(false);
    expect(receipt.turns.map(turn => turn.modelRequests)).toEqual([1, 0]);
  }, 60_000);

  it('reports a client that cannot be started, ends cleanly and releases the lock', async () => {
    const { paths, port } = await started();
    fakeAcpLauncher(paths, port, 'good');
    chmodSync(paths.launcher, 0o600); // present, but not executable
    const { code, receipt } = await check(paths);
    expect(code).toBe(1);
    expect(receipt).toMatchObject({ ok: false, turns: [] });
    expect(receipt.error).toMatch(/OpenCode could not be started: EACCES/);
    expect(existsSync(paths.lock)).toBe(false);
  }, 60_000);

  it('reports a client whose working folder has gone, and releases the lock', async () => {
    const { paths, port } = await started();
    fakeAcpLauncher(paths, port, 'good');
    rmSync(paths.work, { recursive: true, force: true });
    const { code, receipt } = await check(paths);
    expect(code).toBe(1);
    expect(receipt.error).toMatch(/OpenCode could not be started: ENOENT/);
    expect(existsSync(paths.lock)).toBe(false);
  }, 60_000);

  it('fails, naming why and running no turn, when the client does not list both fixture models', async () => {
    const { paths, port } = await started();
    fakeAcpLauncher(paths, port, 'missing');
    const { code, receipt } = await check(paths);
    expect(code).toBe(1);
    expect(receipt).toMatchObject({ ok: false, turns: [], compact: null, modelsOffered: ['opencode/big-pickle'] });
    expect(receipt.error).toMatch(/did not list both ltlocal\/scripted and ltlocal\/scripted-b \(it listed 1 models\)/);
  }, 60_000);

  it('gives up on a turn that never ends, says so, and ends the client it started', async () => {
    const { paths, port } = await started();
    const pidFile = fakeAcpLauncher(paths, port, 'hang');
    const { code, receipt } = await check(paths, { turnMs: 700 });
    expect(code).toBe(1);
    expect(receipt.ok).toBe(false);
    expect(receipt.error).toMatch(/session\/prompt did not answer within 700 ms/);
    expect(receipt.turns).toHaveLength(2);
    const pid = Number(readFileSync(pidFile, 'utf8'));
    pids.push(pid);
    await new Promise(resolve => setTimeout(resolve, 300));
    expect(pidAlive(pid)).toBe(false);
  }, 60_000);

  it('ends OpenCode and reports nothing when a real copy is put in place of its folder while a turn runs', async () => {
    const { paths, port } = await started();
    const pidFile = fakeAcpLauncher(paths, port, 'hang');
    const out: string[] = [];
    const checking = fixture.acpCheck({ paths, write: text => out.push(text), deps: { turnMs: 30_000 } });
    for (let waited = 0; !existsSync(pidFile) && waited < 100; waited += 1) await new Promise(resolve => setTimeout(resolve, 50));
    const pid = Number(readFileSync(pidFile, 'utf8'));
    pids.push(pid);
    const aside = `${paths.dir}.locked`;
    renameSync(paths.dir, aside);
    execFileSync('cp', ['-R', aside, paths.dir]);
    const startedAt = Date.now();
    await expect(checking).rejects.toThrow(/changed while this ran/);
    // Ended at the next look, not when the 30-second turn limit ran out.
    expect(Date.now() - startedAt).toBeLessThan(10_000);
    expect(out.filter(line => line.startsWith('{'))).toEqual([]);
    await new Promise(resolve => setTimeout(resolve, 300));
    expect(pidAlive(pid)).toBe(false);
    expect(readFileSync(paths.lock, 'utf8')).toBe(readFileSync(join(aside, 'action.lock'), 'utf8'));
    rmSync(paths.dir, { recursive: true });
    renameSync(aside, paths.dir);
    rmSync(paths.lock, { force: true });
    expect(await fixture.remove({ paths, write: () => {} })).toBe(0);
  }, 60_000);

  /**
   * Stands in front of the scripted model's status answer and hands read number `at` to `handle` with a way to answer it
   * truly. The check reads once before its client opens, then before and after each of its four turns, then once at the end.
   * The owner record names the stand-in's port; the server it names is the real one.
   */
  async function interceptStatusRead(paths: Paths, port: number, at: number, handle: (response: ServerResponse, answer: () => void) => void): Promise<void> {
    let reads = 0;
    const front = createServer((_request, response) => {
      reads += 1;
      const answer = () => { void readStatus(port).then(counts => response.writeHead(200).end(JSON.stringify(counts))); };
      if (reads === at) handle(response, answer);
      else answer();
    });
    await new Promise<void>(resolve => front.listen(0, '127.0.0.1', resolve));
    closers.push(() => { front.closeAllConnections(); front.close(); });
    const record = JSON.parse(readFileSync(paths.owner, 'utf8')) as Record<string, unknown>;
    writeFileSync(paths.owner, JSON.stringify({ ...record, port: (front.address() as { port: number }).port }));
  }

  /** Breaks the read after the first turn. */
  const breakOneStatusRead = (paths: Paths, port: number, broken: (response: ServerResponse) => void) => interceptStatusRead(paths, port, 3, broken);

  it('reports nothing when a real copy is put in place of its folder during the last turn, between two looks of the watch', async () => {
    const { paths, port } = await started();
    const pidFile = fakeAcpLauncher(paths, port, 'good');
    const aside = `${paths.dir}.locked`;
    // Read 9 is the one after the last turn's answer: the swap happens there and the check finishes before the watch looks again.
    await interceptStatusRead(paths, port, 9, (_response, answer) => {
      renameSync(paths.dir, aside);
      execFileSync('cp', ['-R', aside, paths.dir]);
      answer();
    });
    const out: string[] = [];
    await expect(fixture.acpCheck({ paths, write: text => out.push(text), deps: { folderWatchMs: 600_000 } })).rejects.toThrow(/changed while this ran/);
    expect(out).toEqual([]);
    expect(pidAlive(Number(readFileSync(pidFile, 'utf8')))).toBe(false);
    // The copy keeps the lock text it was copied with; the folder that was locked lets go of nothing it no longer holds.
    expect(readFileSync(paths.lock, 'utf8')).toBe(readFileSync(join(aside, 'action.lock'), 'utf8'));
    rmSync(paths.dir, { recursive: true });
    renameSync(aside, paths.dir);
    rmSync(paths.lock, { force: true });
    expect(await fixture.remove({ paths, write: () => {} })).toBe(0);
  }, 60_000);

  const partial = (response: ServerResponse) => { response.writeHead(200); response.write('{"requests":'); };
  it.each([
    ['is cut off', (response: ServerResponse) => { partial(response); setTimeout(() => response.socket?.destroy(), 100); }],
    ['stalls', partial],
    ['trickles without ending', (response: ServerResponse) => {
      partial(response);
      const drip = setInterval(() => response.write(' '), 500);
      response.on('close', () => clearInterval(drip));
    }],
  ])('still prints its receipt, ends its client and lets go of the lock when a status answer %s', async (_name, broken) => {
    const { paths, port } = await started();
    const pidFile = fakeAcpLauncher(paths, port, 'good');
    await breakOneStatusRead(paths, port, broken);
    const { code, receipt } = await check(paths);
    expect(code).toBe(1);
    // The turn whose count could not be read is the only thing missing.
    expect(receipt).toMatchObject({ ok: false, error: null });
    expect(receipt.turns.map(turn => turn.modelRequests)).toEqual([null, 1]);
    expect(receipt.afterCompact).toMatchObject({ summaryCarried: 1 });
    expect(existsSync(paths.lock)).toBe(false);
    expect(pidAlive(Number(readFileSync(pidFile, 'utf8')))).toBe(false);
  }, 30_000);

  it('needs the fixture installed and the scripted model running, and prints no message text', async () => {
    const { paths } = await installed();
    await expect(fixture.acpCheck({ paths, write: () => {} })).rejects.toThrow(/run start first/);
    await expect(fixture.acpCheck({ paths: fixture.ownedPaths(freshData()), write: () => {} })).rejects.toThrow(/not installed/);
    const { paths: running, port } = await started();
    fakeAcpLauncher(running, port, 'chatty');
    const out: string[] = [];
    await fixture.acpCheck({ paths: running, write: text => out.push(text) });
    expect(out.join('')).not.toContain('summary of the conversation');
  }, 60_000);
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
    await expect(fixture.install({ options: installOf(), paths, write: () => {}, deps })).rejects.toThrow(/not a real folder/);
    expect(downloads).toBe(0);
    await expect(fixture.start({ options: optionsOf(), paths, write: () => {} })).rejects.toThrow(/not installed/);
    expect(await fixture.status({ paths, write: () => {} })).toBe(1);
    await expect(fixture.remove({ paths, write: () => {} })).rejects.toThrow(/not a real folder/);
    expect(await fixture.serve(fixture.parse(['serve', '--dir', paths.dir, '--held', NO_HELD, '--nonce', 'a'.repeat(32), '--listen-port', String(await freePort())]))).toBe(2);
    leftAlone(outside);
    expect(existsSync(join(outside, 'opencode-fixture', 'owner.json'))).toBe(false);
  });

  it('refuses serve for a path that is not exactly an installed fixture folder of an owned copy', async () => {
    const { paths } = await installed();
    const port = String(await freePort());
    for (const dir of [`${paths.dir}/`, `${paths.dir}/../opencode-fixture`, join(paths.dir, 'bin'), paths.data]) {
      expect(await fixture.serve(fixture.parse(['serve', '--dir', dir, '--held', NO_HELD, '--nonce', 'b'.repeat(32), '--listen-port', port])), dir).toBe(2);
    }
    mkdirSync(join(paths.dir, 'server'));
    // The fixture folder itself, but not the one `start` locked (another folder, or the right one without that lock file).
    const held = heldOf(paths);
    // Made while the first still exists, so it cannot be given the same inode.
    writeFileSync(`${paths.lock}.other`, '{}');
    renameSync(`${paths.lock}.other`, paths.lock);
    for (const other of [NO_HELD, held]) {
      expect(await fixture.serve(fixture.parse(['serve', '--dir', paths.dir, '--held', other, '--nonce', 'b'.repeat(32), '--listen-port', port])), other).toBe(2);
    }
    expect(existsSync(paths.owner)).toBe(false);
  });
});

describe('opencode-fixture.js serve', () => {
  it('refuses a folder that is not a marked fixture folder of an owned copy, writing no record', async () => {
    const elsewhere = mkdtempSync('/tmp/aio-lt-of-else-');
    folders.push(elsewhere);
    writeFileSync(join(elsewhere, '.opencode-fixture-folder'), fixture.MARKER_TEXT);
    const options = { ...fixture.parse(['serve', '--dir', elsewhere, '--held', NO_HELD, '--nonce', 'd'.repeat(32), '--listen-port', String(await freePort())]) };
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
    const serveOnce = async () => fixture.serve(fixture.parse(['serve', '--dir', paths.dir, '--held', heldOf(paths), '--nonce', 'a'.repeat(32), '--listen-port', String(await freePort())]));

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
    const ended = fixture.serve(fixture.parse(['serve', '--dir', paths.dir, '--held', heldOf(paths), '--nonce', nonce, '--listen-port', String(await freePort())]), { recordCheckMs: 50 });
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
    const ended = fixture.serve(fixture.parse(['serve', '--dir', paths.dir, '--held', heldOf(paths), '--nonce', nonce, '--listen-port', String(port)]), { recordCheckMs: 50 });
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
    expect(await fixture.serve(fixture.parse(['serve', '--dir', paths.dir, '--held', heldOf(paths), '--nonce', 'f'.repeat(32), '--listen-port', String(port)]))).toBe(1);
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
