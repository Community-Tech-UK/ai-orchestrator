import { execFileSync } from 'node:child_process';
import { X509Certificate, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:tls';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const worker = require('./disposable-worker.js') as {
  parse(argv: string[]): { action: string; port: number; coordinatorPort: number; identity: string | null; testBrowser: boolean; chromePath: string | null };
  ownedPaths(data: string): Paths;
  writeCertificates(paths: Paths): void;
  probeVerifiedTls(port: number, caFile: string, timeoutMs?: number): Promise<boolean>;
  buildWorkerConfig(paths: Paths, port: number, identity: string | null, nodeId?: string, chromePath?: string | null): Record<string, unknown>;
  workerEnvironment(paths: Paths, token: string, base?: Record<string, string>): Record<string, string>;
  namesOwnConfig(command: string, config: string): boolean;
  endWorker(owner: { pid: number }, paths: Paths, deps: Record<string, unknown>): Promise<{ processGone: boolean; reason?: string }>;
  endTestBrowser(paths: Paths, deps: Record<string, unknown>): Promise<{ browserGone: boolean; note?: string }>;
  removeOwned(target: string): boolean;
  stop(context: Record<string, unknown>): Promise<number>;
  start(context: Record<string, unknown>): Promise<number>;
};

interface Paths {
  data: string; tlsDir: string; home: string; ca: string; cert: string; key: string; config: string; owner: string; out: string; err: string;
  chromeDir: string; browserOwner: string; browserProfile: string; relaySocket: string;
}

const created: string[] = [];
const pids: number[] = [];
let openssl = true;
try { execFileSync('openssl', ['version'], { stdio: 'ignore' }); } catch { openssl = false; }

function freshData(): string {
  const data = `/tmp/aio-lt-spec-${randomBytes(5).toString('hex')}`;
  mkdirSync(data);
  created.push(data, `${data}-tls`, `${data}-worker`);
  return data;
}

afterEach(() => {
  for (const pid of pids.splice(0)) { try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ } }
  for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true });
});

interface FakeNode { status: string; capabilities: string[]; hasBrowserMcp: boolean; hasExtensionRelay: boolean; browserComputer: boolean; testBrowser: { state: string; reason?: string } | null }
const plainNode: FakeNode = { status: 'connected', capabilities: ['codexDeviceLogin'], hasBrowserMcp: false, hasExtensionRelay: false, browserComputer: false, testBrowser: null };
const browserNode: FakeNode = { status: 'connected', capabilities: ['codexDeviceLogin'], hasBrowserMcp: true, hasExtensionRelay: true, browserComputer: true, testBrowser: { state: 'running' } };

/** A stand-in for the copy's page: answers the calls the script makes, and records the revokes. */
function fakeCopy(options: { listedAfterRevoke?: boolean; token?: string | null; node?: FakeNode | FakeNode[] } = {}) {
  const calls: string[] = [];
  const nodes = [options.node ?? plainNode].flat();
  return {
    calls,
    cdpEvaluate: async (_port: number, expression: string) => {
      if (expression.includes('remoteNodeRevokeNode')) { calls.push('revoke'); return true; }
      if (expression.includes('remoteNodeIssuePairing')) { calls.push('issue'); return options.token === undefined ? 'test-token-not-real' : options.token; }
      if (expression.includes('row.status') || expression.includes('hasExtensionRelay')) { calls.push('connected'); return nodes.length > 1 ? nodes.shift() : nodes[0]; }
      if (expression.includes('remoteNodeList')) { calls.push('list'); return options.listedAfterRevoke === true; }
      return undefined;
    },
  };
}

describe('disposable-worker arguments', () => {
  it('accepts each action with its own options', () => {
    expect(worker.parse(['prepare', '--port', '9500', '--coordinator-port', '4979'])).toMatchObject({ action: 'prepare', port: 9500, coordinatorPort: 4979 });
    expect(worker.parse(['start', '--port', '9500', '--coordinator-port', '4979', '--codex-login-identity', 'probe@example.org'])).toMatchObject({ identity: 'probe@example.org' });
    expect(worker.parse(['stop', '--port', '9500'])).toMatchObject({ action: 'stop', coordinatorPort: 0 });
  });

  it('takes a test browser as a flag, with an optional absolute browser path, on start only', () => {
    expect(worker.parse(['start', '--port', '9500', '--coordinator-port', '4979'])).toMatchObject({ testBrowser: false, chromePath: null });
    expect(worker.parse(['start', '--port', '9500', '--test-browser', '--coordinator-port', '4979'])).toMatchObject({ testBrowser: true, chromePath: null });
    expect(worker.parse(['start', '--port', '9500', '--coordinator-port', '4979', '--test-browser', '--chrome-path', '/tmp/aio-lt-x/chrome'])).toMatchObject({ testBrowser: true, chromePath: '/tmp/aio-lt-x/chrome' });
  });

  it.each([
    [['bogus']],
    [['stop']],
    [['start', '--port', '9500']],
    [['start', '--port', '9500', '--coordinator-port', '4878']],
    [['start', '--port', '9500', '--coordinator-port', '80']],
    [['start', '--port', '9500', '--coordinator-port', '4979', '--codex-login-identity', 'a@example.org;id']],
    [['prepare', '--port', '9500', '--coordinator-port', '4979', '--codex-login-identity', 'a@example.org']],
    [['stop', '--port', '9500', '--coordinator-port', '4979']],
    [['stop', '--port', '9500', '--unknown', 'x']],
    [['stop', '--port', '9500', '--test-browser']],
    [['prepare', '--port', '9500', '--coordinator-port', '4979', '--test-browser']],
    [['start', '--port', '9500', '--coordinator-port', '4979', '--chrome-path', '/tmp/aio-lt-x/chrome']],
    [['start', '--port', '9500', '--coordinator-port', '4979', '--test-browser', '--chrome-path', 'chrome']],
    [['start', '--port', '9500', '--coordinator-port', '4979', '--test-browser', '--chrome-path']],
  ])('refuses %j', (argv) => {
    expect(() => worker.parse(argv)).toThrow();
  });
});

describe('disposable-worker ownership', () => {
  it('derives its folders from an owned copy data folder only', () => {
    const paths = worker.ownedPaths('/tmp/aio-lt-queue-abc');
    expect(paths.tlsDir).toBe('/tmp/aio-lt-queue-abc-tls');
    expect(paths.home).toBe('/tmp/aio-lt-queue-abc-worker');
    for (const bad of ['', undefined, '/Users/someone/Library/Application Support/x', '/tmp/aio-lt-x/../y', '/tmp/aio-lt-', '/tmp/other', '/tmp/aio-lt-a/b', '/tmp/aio-lt-a b']) {
      expect(() => worker.ownedPaths(bad as string)).toThrow(/owned copy/);
    }
  });

  it('removes a real folder it made but never follows a link or removes a file', () => {
    const data = freshData();
    const target = `${data}-worker`;
    const elsewhere = `${data}-elsewhere`;
    created.push(elsewhere);
    mkdirSync(elsewhere);
    writeFileSync(join(elsewhere, 'keep'), 'x');
    symlinkSync(elsewhere, target);
    expect(worker.removeOwned(target)).toBe(false);
    expect(existsSync(join(elsewhere, 'keep'))).toBe(true);
    rmSync(target);
    writeFileSync(target, 'a file');
    expect(worker.removeOwned(target)).toBe(false);
    rmSync(target);
    mkdirSync(target);
    expect(worker.removeOwned(target)).toBe(true);
    expect(worker.removeOwned(target)).toBe(true);
  });

  it('only treats a process as the worker when its command line names the worker config', () => {
    const paths = worker.ownedPaths('/tmp/aio-lt-queue-abc');
    expect(worker.namesOwnConfig(`node /x/dist/worker-agent/index.js --config ${paths.config}`, paths.config)).toBe(true);
    expect(worker.namesOwnConfig(`node /x/dist/worker-agent/index.js --config ${paths.config}-other`, paths.config)).toBe(false);
    expect(worker.namesOwnConfig(`node /x/dist/worker-agent/index.js --config /Users/x/.orchestrator/worker-node.json`, paths.config)).toBe(false);
    expect(worker.namesOwnConfig(`node other.js ${paths.config}`, paths.config)).toBe(false);
    expect(worker.namesOwnConfig('', paths.config)).toBe(false);
  });
});

describe('disposable-worker configuration', () => {
  it('points the worker at the encrypted address with its own identity and a workspace in its own folder', () => {
    const paths = worker.ownedPaths('/tmp/aio-lt-queue-abc');
    const config = worker.buildWorkerConfig(paths, 4979, null, '11111111-1111-4111-8111-111111111111');
    expect(config).toMatchObject({ nodeId: '11111111-1111-4111-8111-111111111111', coordinatorUrl: 'wss://127.0.0.1:4979', workingDirectories: [`${paths.home}/work`] });
    expect(config).not.toHaveProperty('codexDeviceLogin');
    expect(worker.buildWorkerConfig(paths, 4979, 'probe@example.org')).toMatchObject({ codexDeviceLogin: { enabled: true, expectedIdentity: 'probe@example.org' } });
    expect(config).not.toHaveProperty('extensionRelay');
    expect(config).not.toHaveProperty('browserAutomation');
  });

  it('gives a test browser its own relay and automation settings, with the config outside the default worker home', () => {
    const paths = worker.ownedPaths('/tmp/aio-lt-queue-abc');
    const config = worker.buildWorkerConfig(paths, 4979, null, undefined, '/tmp/aio-lt-queue-abc-worker/cft/chrome');
    expect(config).toMatchObject({
      browserAutomation: { enabled: true, headless: true, chromePath: '/tmp/aio-lt-queue-abc-worker/cft/chrome' },
      extensionRelay: { enabled: true, legacyNameRegistration: false, testBrowserPath: '/tmp/aio-lt-queue-abc-worker/cft/chrome' },
    });
    expect(config).not.toHaveProperty('testBrowserSharedTab');
    // The worker refuses a browser when its config folder is `<HOME>/.orchestrator`: the config must not sit there.
    expect(paths.config).toBe('/tmp/aio-lt-queue-abc-worker/worker-node.json');
    expect(paths.config).not.toContain('/.orchestrator/');
    expect(paths.browserProfile).toBe('/tmp/aio-lt-queue-abc-worker/test-browser/profile');
    expect(paths.browserOwner).toBe('/tmp/aio-lt-queue-abc-worker/test-browser/owner.json');
  });

  it('gives the worker only its own home, the trust for this certificate and the token, nothing else from the shell', () => {
    const paths = worker.ownedPaths('/tmp/aio-lt-queue-abc');
    const env = worker.workerEnvironment(paths, 'tok', { PATH: '/bin', TMPDIR: '/t', OPENAI_API_KEY: 'x', CODEX_HOME: '/real', HOME: '/Users/real', ANTHROPIC_API_KEY: 'y' });
    expect(env).toEqual({ HOME: paths.home, PATH: '/bin', TMPDIR: '/t', NODE_EXTRA_CA_CERTS: paths.ca, AIO_WORKER_TOKEN: 'tok' });
  });
});

describe.skipIf(!openssl)('disposable-worker certificates', () => {
  it('makes a verifiable server certificate for the loopback address and keeps no authority key', () => {
    const paths = worker.ownedPaths(freshData());
    worker.writeCertificates(paths);
    expect(readdirSync(paths.tlsDir).sort()).toEqual(['ca.pem', 'server.key', 'server.pem']);
    expect(statSync(paths.key).mode & 0o777).toBe(0o600);
    expect(statSync(paths.tlsDir).mode & 0o777).toBe(0o700);
    const ca = new X509Certificate(readFileSync(paths.ca));
    const leaf = new X509Certificate(readFileSync(paths.cert));
    expect(leaf.verify(ca.publicKey)).toBe(true);
    expect(leaf.checkIssued(ca)).toBe(true);
    expect(leaf.checkIP('127.0.0.1')).toBe('127.0.0.1');
    expect(leaf.checkHost('localhost')).toBe('localhost');
    expect(leaf.checkHost('example.org')).toBeUndefined();
    expect(ca.ca).toBe(true);
    expect(leaf.ca).toBe(false);
  });

  it('refuses to overwrite certificates that are already there', () => {
    const paths = worker.ownedPaths(freshData());
    worker.writeCertificates(paths);
    expect(() => worker.writeCertificates(paths)).toThrow(/already there/);
  });

  it('is verified only by the matching authority: another authority, or none, is refused', async () => {
    const mine = worker.ownedPaths(freshData());
    const other = worker.ownedPaths(freshData());
    worker.writeCertificates(mine);
    worker.writeCertificates(other);
    const server = createServer({ cert: readFileSync(mine.cert), key: readFileSync(mine.key) }, socket => socket.end());
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    try {
      expect(await worker.probeVerifiedTls(port, mine.ca)).toBe(true);
      expect(await worker.probeVerifiedTls(port, other.ca)).toBe(false);
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
    expect(await worker.probeVerifiedTls(port, mine.ca, 500)).toBe(false);
  });
});

describe('disposable-worker stop', () => {
  it('leaves a process alone when its command line is not this worker', async () => {
    const paths = worker.ownedPaths('/tmp/aio-lt-queue-abc');
    const killed: unknown[] = [];
    const ended = await worker.endWorker({ pid: 4242 }, paths, { alive: () => true, command: () => 'node /Users/x/real/worker-agent/index.js --config /Users/x/.orchestrator/worker-node.json', kill: (...args: unknown[]) => killed.push(args), wait: async () => undefined });
    expect(ended.processGone).toBe(false);
    expect(ended.reason).toMatch(/not this worker/);
    expect(killed).toEqual([]);
  });

  it('asks the worker to end, then forces it when it will not', async () => {
    const paths = worker.ownedPaths('/tmp/aio-lt-queue-abc');
    let alive = true;
    const signals: string[] = [];
    const ended = await worker.endWorker({ pid: 4242 }, paths, {
      alive: () => alive, command: () => `node /x/worker-agent/index.js --config ${paths.config}`, wait: async () => undefined,
      kill: (_pid: number, signal: string) => { signals.push(signal); if (signal === 'SIGKILL') alive = false; },
    });
    expect(signals).toEqual(['SIGTERM', 'SIGKILL']);
    expect(ended.processGone).toBe(true);
  });

  it('keeps the worker folder and reports failure when it could not prove the process is its own', async () => {
    const paths = worker.ownedPaths(freshData());
    mkdirSync(paths.home);
    writeFileSync(paths.owner, JSON.stringify({ pid: 4242, nodeId: 'n1' }));
    const copy = fakeCopy();
    const lines: string[] = [];
    const code = await worker.stop({
      options: { port: 9500 }, paths, copy, write: (text: string) => lines.push(text),
      deps: { alive: () => true, command: () => 'something else', kill: () => { throw new Error('must not kill'); }, wait: async () => undefined },
    });
    expect(code).toBe(1);
    expect(existsSync(paths.home)).toBe(true);
    expect(lines.join('')).toContain('"processGone":false');
  });

  it('says plainly there is nothing to stop when nothing was made', async () => {
    const paths = worker.ownedPaths(freshData());
    const lines: string[] = [];
    expect(await worker.stop({ options: { port: 9500 }, paths, copy: fakeCopy(), write: (text: string) => lines.push(text) })).toBe(0);
    expect(lines.join('')).toMatch(/no worker or certificate/);
  });
});

describe('disposable-worker test browser ownership', () => {
  function withBrowserRecord(pid: number) {
    const paths = worker.ownedPaths(freshData());
    mkdirSync(join(paths.home, 'test-browser'), { recursive: true });
    writeFileSync(paths.browserOwner, JSON.stringify({ pid, profile: paths.browserProfile, startedAt: 1 }));
    return paths;
  }

  it('finds nothing to do when no browser was recorded or its process is gone', async () => {
    const paths = worker.ownedPaths(freshData());
    expect(await worker.endTestBrowser(paths, {})).toEqual({ browserGone: true });
    const recorded = withBrowserRecord(4242);
    expect(await worker.endTestBrowser(recorded, { alive: () => false, kill: () => { throw new Error('must not kill'); } })).toEqual({ browserGone: true });
  });

  it('leaves a process alone when its command line does not name this worker\'s browser profile (a reused pid)', async () => {
    const paths = withBrowserRecord(4242);
    const killed: unknown[] = [];
    const ended = await worker.endTestBrowser(paths, {
      alive: () => true, command: () => '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --user-data-dir=/Users/x/Library/Application Support/Google/Chrome',
      kill: (...args: unknown[]) => killed.push(args), wait: async () => undefined,
    });
    expect(ended.browserGone).toBe(true);
    expect(ended.note).toMatch(/not this worker's test browser/);
    expect(killed).toEqual([]);
  });

  it('ends a browser left behind by a killed worker, asking first and forcing when it will not go', async () => {
    const paths = withBrowserRecord(4242);
    let alive = true;
    const signals: string[] = [];
    const ended = await worker.endTestBrowser(paths, {
      alive: () => alive, command: () => `chrome --user-data-dir=${paths.browserProfile} --headless`, wait: async () => undefined,
      kill: (_pid: number, signal: string) => { signals.push(signal); if (signal === 'SIGKILL') alive = false; },
    });
    expect(signals).toEqual(['SIGTERM', 'SIGKILL']);
    expect(ended.browserGone).toBe(true);
  });

  it('keeps the worker folder and reports failure when a browser it owns would not stop', async () => {
    const paths = withBrowserRecord(4242);
    const copy = fakeCopy();
    const lines: string[] = [];
    const code = await worker.stop({
      options: { port: 9500 }, paths, copy, write: (text: string) => lines.push(text),
      deps: { alive: () => true, command: () => `chrome --user-data-dir=${paths.browserProfile}`, kill: () => undefined, wait: async () => undefined },
    });
    expect(code).toBe(1);
    expect(existsSync(paths.home)).toBe(true);
    expect(lines.join('')).toContain('"browserGone":false');
  });
});

describe('disposable-worker start and stop together', () => {
  // Short real waits: the stand-in is this test's child, so the system needs a moment to reap it once it is killed.
  const shortWait = (ms: number) => new Promise(resolve => setTimeout(resolve, Math.min(ms, 20)));

  /** A stand-in worker: says it registered, records what it was given, and stays up until it is killed. */
  function standInWorker(): string {
    const dir = `/tmp/aio-lt-spec-entry-${randomBytes(5).toString('hex')}`;
    created.push(dir);
    mkdirSync(join(dir, 'worker-agent'), { recursive: true });
    const entry = join(dir, 'worker-agent', 'index.js');
    writeFileSync(entry, `
      const fs = require('fs');
      fs.writeFileSync(process.env.HOME + '/seen.json', JSON.stringify({ ca: process.env.NODE_EXTRA_CA_CERTS, hasToken: Boolean(process.env.AIO_WORKER_TOKEN), leaked: process.env.SPEC_SECRET ?? null, home: process.env.HOME }));
      console.log('Registration accepted');
      setInterval(() => undefined, 1000);
    `);
    chmodSync(entry, 0o600);
    return entry;
  }

  it.skipIf(!openssl)('runs a worker in its own home with its own trust, then removes the worker, the node record and the certificates', async () => {
    process.env['SPEC_SECRET'] = 'must-not-reach-the-worker';
    try {
      const paths = worker.ownedPaths(freshData());
      worker.writeCertificates(paths);
      const copy = fakeCopy();
      const lines: string[] = [];
      const write = (text: string) => lines.push(text);
      const options = { port: 9500, coordinatorPort: 4979, identity: 'probe@example.org' };
      // Short real waits: the stand-in is this test's child, so the system needs a moment to reap it once it is killed.
      const deps = { entry: standInWorker(), probe: async () => true, wait: (ms: number) => new Promise(resolve => setTimeout(resolve, Math.min(ms, 20))), revokeLimitMs: 1000 };

      expect(await worker.start({ options, paths, copy, write, deps })).toBe(0);
      const receipt = JSON.parse(lines.join('').match(/AIO_DISPOSABLE_WORKER_RECEIPT (.*)/)![1]);
      pids.push(receipt.pid);
      expect(receipt).toMatchObject({ action: 'start', verifiedTls: true, codexLoginPolicy: true, coordinatorUrl: 'wss://127.0.0.1:4979', capabilities: ['codexDeviceLogin'] });
      expect(receipt).not.toHaveProperty('testBrowser');
      expect(JSON.parse(readFileSync(paths.config, 'utf8'))).not.toHaveProperty('extensionRelay');
      expect(lines.join('')).not.toContain('test-token-not-real');
      expect(JSON.parse(readFileSync(join(paths.home, 'seen.json'), 'utf8'))).toEqual({ ca: paths.ca, hasToken: true, leaked: null, home: paths.home });
      expect(JSON.parse(readFileSync(paths.config, 'utf8')).codexDeviceLogin).toEqual({ enabled: true, expectedIdentity: 'probe@example.org' });
      expect(statSync(paths.config).mode & 0o777).toBe(0o600);

      // A second start while one is there is refused and leaves the first alone.
      await expect(worker.start({ options, paths, copy, write, deps })).rejects.toThrow(/already there/);
      expect(existsSync(paths.owner)).toBe(true);
      expect(() => process.kill(receipt.pid, 0)).not.toThrow();

      lines.length = 0;
      expect(await worker.stop({ options, paths, copy, write, deps })).toBe(0);
      expect(() => process.kill(receipt.pid, 0)).toThrow();
      expect(existsSync(paths.home)).toBe(false);
      expect(existsSync(paths.tlsDir)).toBe(false);
      expect(copy.calls).toContain('revoke');
      expect(JSON.parse(lines.join('').match(/AIO_DISPOSABLE_WORKER_RECEIPT (.*)/)![1])).toMatchObject({ processGone: true, nodeRevoked: true, homeGone: true, tlsGone: true });
    } finally {
      delete process.env['SPEC_SECRET'];
    }
  });

  it.skipIf(!openssl)('undoes a start that fails, keeps the certificates for a retry and leaves no worker', async () => {
    const paths = worker.ownedPaths(freshData());
    worker.writeCertificates(paths);
    const lines: string[] = [];
    const code = await worker.start({
      options: { port: 9500, coordinatorPort: 4979, identity: null }, paths, copy: fakeCopy({ token: null }), write: (text: string) => lines.push(text),
      deps: { entry: standInWorker(), probe: async () => true, wait: async () => undefined },
    });
    expect(code).toBe(1);
    expect(lines.join('')).toMatch(/would not issue a pairing token/);
    expect(existsSync(paths.home)).toBe(false);
    expect(existsSync(paths.ca)).toBe(true);
  });

  it.skipIf(!openssl)('refuses to start when the copy is not on verified TLS, before issuing a token', async () => {
    const paths = worker.ownedPaths(freshData());
    worker.writeCertificates(paths);
    const copy = fakeCopy();
    await expect(worker.start({
      options: { port: 9500, coordinatorPort: 4979, identity: null }, paths, copy, write: () => undefined,
      deps: { entry: standInWorker(), probe: async () => false },
    })).rejects.toThrow(/verifies/);
    expect(copy.calls).not.toContain('issue');
    expect(existsSync(paths.home)).toBe(false);
  });

  it('refuses to start before the certificates are made or the worker is built', async () => {
    const paths = worker.ownedPaths(freshData());
    await expect(worker.start({ options: { port: 9500, coordinatorPort: 4979, identity: null }, paths, copy: fakeCopy(), write: () => undefined, deps: { entry: '/nonexistent' } })).rejects.toThrow(/prepare first/);
  });

  it.skipIf(!openssl)('with a test browser: installs the pinned browser into the worker\'s own folder, waits until it runs and reports it signed out', async () => {
    const paths = worker.ownedPaths(freshData());
    worker.writeCertificates(paths);
    const copy = fakeCopy({ node: [plainNode, { ...plainNode, hasBrowserMcp: true, hasExtensionRelay: true, testBrowser: { state: 'pending' } }, browserNode] });
    const lines: string[] = [];
    const installed: string[] = [];
    const chrome = `${paths.chromeDir}/chrome-mac/chrome`;
    const deps = {
      entry: standInWorker(), probe: async () => true, wait: shortWait, revokeLimitMs: 1000,
      installChrome: (folder: string) => { installed.push(folder); return chrome; },
    };
    const options = { port: 9500, coordinatorPort: 4979, identity: null, testBrowser: true, chromePath: null };
    expect(await worker.start({ options, paths, copy, write: (text: string) => lines.push(text), deps })).toBe(0);
    const receipt = JSON.parse(lines.join('').match(/AIO_DISPOSABLE_WORKER_RECEIPT (.*)/)![1]);
    pids.push(receipt.pid);
    expect(installed).toEqual([paths.chromeDir]);
    expect(receipt).toMatchObject({ verifiedTls: true, browserComputer: true, hasBrowserMcp: true, hasExtensionRelay: true, testBrowser: { state: 'running' }, signedIn: false });
    expect(JSON.parse(readFileSync(paths.config, 'utf8'))).toMatchObject({
      coordinatorUrl: 'wss://127.0.0.1:4979',
      browserAutomation: { enabled: true, chromePath: chrome }, extensionRelay: { enabled: true, testBrowserPath: chrome },
    });
    expect(lines.join('')).toContain('not signed in');
    lines.length = 0;
    expect(await worker.stop({ options, paths, copy, write: (text: string) => lines.push(text), deps })).toBe(0);
    expect(existsSync(paths.home)).toBe(false);
    expect(JSON.parse(lines.join('').match(/AIO_DISPOSABLE_WORKER_RECEIPT (.*)/)![1])).toMatchObject({ processGone: true, browserGone: true, homeGone: true, tlsGone: true });
  });

  it.skipIf(!openssl)('with a test browser and a path given: uses that path and installs nothing', async () => {
    const paths = worker.ownedPaths(freshData());
    worker.writeCertificates(paths);
    const lines: string[] = [];
    const options = { port: 9500, coordinatorPort: 4979, identity: null, testBrowser: true, chromePath: '/tmp/aio-lt-spec-given/chrome' };
    const deps = { entry: standInWorker(), probe: async () => true, wait: shortWait, revokeLimitMs: 1000, installChrome: () => { throw new Error('must not install'); } };
    expect(await worker.start({ options, paths, copy: fakeCopy({ node: browserNode }), write: (text: string) => lines.push(text), deps })).toBe(0);
    const receipt = JSON.parse(lines.join('').match(/AIO_DISPOSABLE_WORKER_RECEIPT (.*)/)![1]);
    pids.push(receipt.pid);
    expect(JSON.parse(readFileSync(paths.config, 'utf8')).extensionRelay.testBrowserPath).toBe('/tmp/aio-lt-spec-given/chrome');
    expect(await worker.stop({ options, paths, copy: fakeCopy(), write: () => undefined, deps })).toBe(0);
    expect(existsSync(paths.home)).toBe(false);
  });

  it.skipIf(!openssl)('undoes a start whose browser the worker refused, naming the worker\'s reason', async () => {
    const paths = worker.ownedPaths(freshData());
    worker.writeCertificates(paths);
    const lines: string[] = [];
    const options = { port: 9500, coordinatorPort: 4979, identity: null, testBrowser: true, chromePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' };
    const refused = { ...plainNode, hasExtensionRelay: true, testBrowser: { state: 'refused', reason: 'test_browser_must_not_be_stable_chrome' } };
    const code = await worker.start({ options, paths, copy: fakeCopy({ node: refused }), write: (text: string) => lines.push(text), deps: { entry: standInWorker(), probe: async () => true, wait: shortWait, revokeLimitMs: 1000 } });
    expect(code).toBe(1);
    expect(lines.join('')).toMatch(/test browser is refused: test_browser_must_not_be_stable_chrome/);
    expect(existsSync(paths.home)).toBe(false);
    expect(existsSync(paths.ca)).toBe(true);
  });

  it.skipIf(!openssl)('undoes a start whose browser never runs, saying what it saw instead of reporting the node ready', async () => {
    const paths = worker.ownedPaths(freshData());
    worker.writeCertificates(paths);
    const lines: string[] = [];
    const options = { port: 9500, coordinatorPort: 4979, identity: null, testBrowser: true, chromePath: '/tmp/aio-lt-spec-given/chrome' };
    const noBrowser = { ...plainNode, hasExtensionRelay: true };
    const code = await worker.start({ options, paths, copy: fakeCopy({ node: noBrowser }), write: (text: string) => lines.push(text), deps: { entry: standInWorker(), probe: async () => true, wait: shortWait, revokeLimitMs: 1000, readyLimitMs: 100 } });
    expect(code).toBe(1);
    expect(lines.join('')).toMatch(/test browser is not reported \(browser automation not reported, extension relay on\)/);
    expect(lines.join('')).not.toContain('AIO_DISPOSABLE_WORKER_RECEIPT {"action":"start"');
    expect(existsSync(paths.home)).toBe(false);
  });

  it.skipIf(!openssl)('refuses a test browser on Windows, and a data folder whose relay socket path would be too long, before anything is made', async () => {
    const paths = worker.ownedPaths(freshData());
    worker.writeCertificates(paths);
    const options = { port: 9500, coordinatorPort: 4979, identity: null, testBrowser: true, chromePath: null };
    const copy = fakeCopy();
    const deps = { entry: standInWorker(), probe: async () => true };
    await expect(worker.start({ options, paths, copy, write: () => undefined, deps: { ...deps, platform: 'win32' } })).rejects.toThrow(/refused on Windows/);
    const long = worker.ownedPaths(`/tmp/aio-lt-${'x'.repeat(70)}`);
    await expect(worker.start({ options, paths: { ...long, cert: paths.cert, ca: paths.ca }, copy, write: () => undefined, deps })).rejects.toThrow(/too long/);
    expect(copy.calls).not.toContain('issue');
    expect(existsSync(paths.home)).toBe(false);
  });
});
