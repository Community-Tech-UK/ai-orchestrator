import { execFileSync } from 'node:child_process';
import { X509Certificate, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:tls';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { LIVETEST_CHILD_BROWSER_COMPUTERS } from '../../src/main/mcp/livetest-child-tool-approval';

const require = createRequire(import.meta.url);
const worker = require('./disposable-worker.js') as {
  parse(argv: string[]): { action: string; port: number; coordinatorPort: number; identity: string | null; testBrowser: boolean; asTestMac: boolean; signInTab: boolean; chromePath: string | null; tailnetAddress: string | null; omitCapabilities: string[]; claudeStandIn: boolean };
  ownedPaths(data: string): Paths;
  writeCertificates(paths: Paths, openssl?: string, address?: string | null): void;
  listenHost(paths: Paths): string;
  probeVerifiedTls(port: number, caFile: string, timeoutMs?: number, host?: string): Promise<boolean>;
  buildWorkerConfig(paths: Paths, port: number, identity: string | null, nodeId?: string, chromePath?: string | null, host?: string, omitCapabilities?: string[], fixtures?: { asTestMac?: boolean; signInTab?: boolean; claudeStandIn?: boolean }): Record<string, unknown>;
  workerEnvironment(paths: Paths, token: string, base?: Record<string, string>): Record<string, string>;
  namesOwnConfig(command: string, config: string): boolean;
  endWorker(owner: { pid: number }, paths: Paths, deps: Record<string, unknown>): Promise<{ processGone: boolean; reason?: string }>;
  endTestBrowser(paths: Paths, deps: Record<string, unknown>): Promise<{ browserGone: boolean; note?: string }>;
  removeOwned(target: string): boolean;
  stop(context: Record<string, unknown>): Promise<number>;
  start(context: Record<string, unknown>): Promise<number>;
  prepare(context: Record<string, unknown>): Promise<number>;
  checkLink(context: Record<string, unknown>): Promise<number>;
};

interface Paths {
  data: string; tlsDir: string; home: string; ca: string; cert: string; key: string; listen: string; config: string; owner: string; out: string; err: string;
  chromeDir: string; browserOwner: string; browserProfile: string; relaySocket: string;
}

const created: string[] = [];
const pids: number[] = [];
let openssl = true;
try { execFileSync('openssl', ['version'], { stdio: 'ignore' }); } catch { openssl = false; }

/** The stand-ins run detached, so one whose test run was killed must end by itself: nothing else will stop it. */
const STAND_IN_LIFE_MS = 120_000;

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

  it('takes a Tailscale address on prepare and check-link only', () => {
    expect(worker.parse(['prepare', '--port', '9500', '--coordinator-port', '4979'])).toMatchObject({ tailnetAddress: null });
    expect(worker.parse(['prepare', '--port', '9500', '--coordinator-port', '4979', '--tailnet-address', '100.64.0.7'])).toMatchObject({ action: 'prepare', tailnetAddress: '100.64.0.7' });
    expect(worker.parse(['check-link', '--port', '9500', '--coordinator-port', '4979', '--tailnet-address', '100.127.255.254'])).toMatchObject({ action: 'check-link', coordinatorPort: 4979, tailnetAddress: '100.127.255.254' });
  });

  it.each([
    [['bogus']],
    [['check-link', '--port', '9500', '--coordinator-port', '4979']],
    [['check-link', '--port', '9500', '--tailnet-address', '100.64.0.7']],
    [['check-link', '--port', '9500', '--coordinator-port', '4878', '--tailnet-address', '100.64.0.7']],
    [['start', '--port', '9500', '--coordinator-port', '4979', '--tailnet-address', '100.64.0.7']],
    [['stop', '--port', '9500', '--tailnet-address', '100.64.0.7']],
    [['prepare', '--port', '9500', '--coordinator-port', '4979', '--tailnet-address']],
    ...['127.0.0.1', '0.0.0.0', '192.168.1.5', '100.63.255.255', '100.128.0.1', '100.64.0.256', '100.64.0.7;id', '100.064.0.7', 'localhost', ''].map(address => [['prepare', '--port', '9500', '--coordinator-port', '4979', '--tailnet-address', address]]),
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

describe('disposable-worker --omit-capability', () => {
  const base = ['start', '--port', '9500', '--coordinator-port', '4979'];

  it('takes each Codex policy capability, repeatable and de-duplicated, on start only', () => {
    expect(worker.parse(base)).toMatchObject({ omitCapabilities: [] });
    expect(worker.parse([...base, '--omit-capability', 'codexHelperPolicy'])).toMatchObject({ omitCapabilities: ['codexHelperPolicy'] });
    expect(worker.parse([...base, '--omit-capability', 'codexHelperPolicy', '--omit-capability', 'codexThreadCredits', '--omit-capability', 'codexHelperPolicy']))
      .toMatchObject({ omitCapabilities: ['codexHelperPolicy', 'codexThreadCredits'] });
    expect(() => worker.parse(['stop', '--port', '9500', '--omit-capability', 'codexHelperPolicy'])).toThrow(/not an option of stop/);
    expect(() => worker.parse(['prepare', '--port', '9500', '--coordinator-port', '4979', '--omit-capability', 'codexHelperPolicy'])).toThrow(/not an option of prepare/);
  });

  it('refuses any other capability, so nothing but the Codex policy fences can be hidden', () => {
    for (const name of ['claudeSpawnPolicy', 'queuePushGuard', 'codexDeviceLogin', 'supportedClis', '__proto__', '']) {
      expect(() => worker.parse([...base, '--omit-capability', name])).toThrow(/--omit-capability takes one of/);
    }
    expect(() => worker.parse([...base, '--omit-capability'])).toThrow(/--omit-capability takes one of/);
  });

  it('writes the names into the worker config only when some were asked for', () => {
    const paths = worker.ownedPaths('/tmp/aio-lt-queue-abc');
    expect(worker.buildWorkerConfig(paths, 4979, null)).not.toHaveProperty('omitCapabilities');
    expect(worker.buildWorkerConfig(paths, 4979, null)).not.toHaveProperty('isolatedProviderState');
    expect(worker.buildWorkerConfig(paths, 4979, null, undefined, null, undefined, [])).not.toHaveProperty('omitCapabilities');
    expect(worker.buildWorkerConfig(paths, 4979, null, undefined, null, undefined, ['codexHelperPolicy'])).toMatchObject({ omitCapabilities: ['codexHelperPolicy'], isolatedProviderState: true });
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

  it('dials the address the copy listens on: the Tailscale address when prepared for one, loopback otherwise', () => {
    const paths = worker.ownedPaths('/tmp/aio-lt-queue-abc');
    expect(worker.buildWorkerConfig(paths, 4979, null, undefined, null, '100.64.0.7')).toMatchObject({ coordinatorUrl: 'wss://100.64.0.7:4979' });
    expect(worker.buildWorkerConfig(paths, 4979, null)).toMatchObject({ coordinatorUrl: 'wss://127.0.0.1:4979' });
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

  it('registers as the test Mac and shares a sign-in page only when asked, so a live-test child may drive its browser', () => {
    const paths = worker.ownedPaths('/tmp/aio-lt-queue-abc');
    const chrome = '/tmp/aio-lt-queue-abc-worker/cft/chrome';
    const plain = worker.buildWorkerConfig(paths, 4979, null, undefined, chrome);
    expect(LIVETEST_CHILD_BROWSER_COMPUTERS).not.toContain(plain['name']);

    const config = worker.buildWorkerConfig(paths, 4979, null, undefined, chrome, '127.0.0.1', [], { asTestMac: true, signInTab: true });
    expect(LIVETEST_CHILD_BROWSER_COMPUTERS).toContain(config['name']);
    expect(config['name']).toBe('ct-test-mac');
    expect(config).toMatchObject({ extensionRelay: { testBrowserPath: chrome, testBrowserSharedTab: true } });

    const args = ['start', '--port', '9555', '--coordinator-port', '4979'];
    expect(worker.parse([...args, '--test-browser', '--as-test-mac', '--sign-in-tab'])).toMatchObject({ testBrowser: true, asTestMac: true, signInTab: true });
    expect(worker.parse([...args, '--test-browser'])).toMatchObject({ asTestMac: false, signInTab: false });
    for (const flag of ['--as-test-mac', '--sign-in-tab']) {
      expect(() => worker.parse([...args, flag]), flag).toThrow(/only go with --test-browser/);
    }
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

  it('names this computer\'s Tailscale address as well as loopback when one is given, records it, and still refuses other names', () => {
    const plain = worker.ownedPaths(freshData());
    worker.writeCertificates(plain);
    // What the missing control was: a certificate for loopback only cannot be verified by a worker that dials the Tailscale address.
    expect(new X509Certificate(readFileSync(plain.cert)).checkIP('100.64.0.7')).toBeUndefined();
    expect(existsSync(plain.listen)).toBe(false);
    expect(worker.listenHost(plain)).toBe('127.0.0.1');

    const paths = worker.ownedPaths(freshData());
    worker.writeCertificates(paths, 'openssl', '100.64.0.7');
    const ca = new X509Certificate(readFileSync(paths.ca));
    const leaf = new X509Certificate(readFileSync(paths.cert));
    expect(leaf.verify(ca.publicKey)).toBe(true);
    expect(leaf.checkIP('100.64.0.7')).toBe('100.64.0.7');
    expect(leaf.checkIP('127.0.0.1')).toBe('127.0.0.1');
    expect(leaf.checkIP('100.64.0.8')).toBeUndefined();
    expect(leaf.checkIP('192.168.1.5')).toBeUndefined();
    expect(readdirSync(paths.tlsDir).sort()).toEqual(['ca.pem', 'listen-address', 'server.key', 'server.pem']);
    expect(readFileSync(paths.listen, 'utf8')).toBe('100.64.0.7\n');
    expect(worker.listenHost(paths)).toBe('100.64.0.7');
  });

  it('will not sign a certificate for an address that is not a Tailscale address, and leaves nothing behind', () => {
    for (const address of ['192.168.1.5', '8.8.8.8', '0.0.0.0', 'example.org', '100.64.0.7,DNS:evil.example']) {
      const paths = worker.ownedPaths(freshData());
      expect(() => worker.writeCertificates(paths, 'openssl', address), address).toThrow(/Tailscale address/);
      expect(existsSync(paths.tlsDir), address).toBe(false);
    }
  });

  it('listens on loopback when the record is missing or is not a Tailscale address', () => {
    const paths = worker.ownedPaths(freshData());
    worker.writeCertificates(paths, 'openssl', '100.64.0.7');
    writeFileSync(paths.listen, '192.168.1.5\n');
    expect(worker.listenHost(paths)).toBe('127.0.0.1');
    writeFileSync(paths.listen, '100.64.0.7\nDNS:evil.example\n');
    expect(worker.listenHost(paths)).toBe('127.0.0.1');
  });

  it('is verified for the address it is dialled at: a certificate that does not name the address is refused though its chain verifies', async () => {
    const dir = `/tmp/aio-lt-spec-odd-${randomBytes(5).toString('hex')}`;
    created.push(dir);
    mkdirSync(dir);
    const run = (...args: string[]) => execFileSync('openssl', args, { cwd: dir, stdio: ['ignore', 'ignore', 'pipe'] });
    writeFileSync(join(dir, 'ca.cnf'), '[req]\ndistinguished_name = dn\nprompt = no\nx509_extensions = ext\n[dn]\nCN = spec-ca\n[ext]\nbasicConstraints = critical,CA:TRUE\nkeyUsage = critical,keyCertSign\n');
    writeFileSync(join(dir, 'leaf.cnf'), '[req]\ndistinguished_name = dn\nprompt = no\n[dn]\nCN = spec-leaf\n[ext]\nbasicConstraints = CA:FALSE\nextendedKeyUsage = serverAuth\nsubjectAltName = DNS:somewhere-else.example\n');
    run('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'ca.key', '-out', 'ca.pem', '-days', '1', '-config', 'ca.cnf');
    run('req', '-new', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'leaf.key', '-out', 'leaf.csr', '-config', 'leaf.cnf');
    run('x509', '-req', '-in', 'leaf.csr', '-CA', 'ca.pem', '-CAkey', 'ca.key', '-CAcreateserial', '-out', 'leaf.pem', '-days', '1', '-extfile', 'leaf.cnf', '-extensions', 'ext');
    const server = createServer({ cert: readFileSync(join(dir, 'leaf.pem')), key: readFileSync(join(dir, 'leaf.key')) }, socket => socket.end());
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    try {
      expect(await worker.probeVerifiedTls(port, join(dir, 'ca.pem'))).toBe(false);
      expect(await worker.probeVerifiedTls(port, join(dir, 'ca.pem'), 5000, '127.0.0.1')).toBe(false);
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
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

describe.skipIf(!openssl)('disposable-worker prepare and check-link', () => {
  /** A stand-in for the copy's page that accepts every setting and keeps what it was asked to save. */
  function savingCopy() {
    const saved: Record<string, unknown>[] = [];
    return {
      saved,
      cdpEvaluate: async (_port: number, expression: string) => {
        saved.push(JSON.parse(expression.match(/Object\.entries\((\{.*\})\)/)![1]));
        return [];
      },
    };
  }

  it('saves the Tailscale address as the copy\'s listen address with the address in its certificate, and says so in the receipt', async () => {
    const paths = worker.ownedPaths(freshData());
    const copy = savingCopy();
    const lines: string[] = [];
    expect(await worker.prepare({ options: { port: 9500, coordinatorPort: 4979, tailnetAddress: '100.64.0.7' }, paths, copy, write: (text: string) => lines.push(text) })).toBe(0);
    expect(copy.saved[0]).toMatchObject({
      remoteNodesServerPort: 4979, remoteNodesServerHost: '100.64.0.7', remoteNodesTlsMode: 'custom', remoteNodesTlsCertPath: paths.cert,
      remoteNodesTlsKeyPath: paths.key, remoteNodesRequireTls: true, remoteNodesEnabled: true,
    });
    expect(new X509Certificate(readFileSync(paths.cert)).checkIP('100.64.0.7')).toBe('100.64.0.7');
    expect(JSON.parse(lines.join('').match(/AIO_DISPOSABLE_WORKER_RECEIPT (.*)/)![1])).toMatchObject({ action: 'prepare', tailnetAddress: '100.64.0.7' });
  });

  it('without an address keeps the copy on loopback exactly as before', async () => {
    const paths = worker.ownedPaths(freshData());
    const copy = savingCopy();
    const lines: string[] = [];
    expect(await worker.prepare({ options: { port: 9500, coordinatorPort: 4979, tailnetAddress: null }, paths, copy, write: (text: string) => lines.push(text) })).toBe(0);
    expect(copy.saved[0]).toMatchObject({ remoteNodesServerHost: '127.0.0.1' });
    expect(existsSync(paths.listen)).toBe(false);
    expect(JSON.parse(lines.join('').match(/AIO_DISPOSABLE_WORKER_RECEIPT (.*)/)![1])).not.toHaveProperty('tailnetAddress');
  });

  it('removes the certificates again when the copy would not save its settings', async () => {
    const paths = worker.ownedPaths(freshData());
    const copy = { cdpEvaluate: async () => ['remoteNodesServerHost'] };
    await expect(worker.prepare({ options: { port: 9500, coordinatorPort: 4979, tailnetAddress: '100.64.0.7' }, paths, copy, write: () => undefined })).rejects.toThrow(/refused to save/);
    expect(existsSync(paths.tlsDir)).toBe(false);
  });

  it('proves verified TLS at the recorded address and hands over only the public certificate of the authority', async () => {
    const paths = worker.ownedPaths(freshData());
    worker.writeCertificates(paths, 'openssl', '100.64.0.7');
    const asked: unknown[][] = [];
    const lines: string[] = [];
    const deps = { probe: async (...args: unknown[]) => { asked.push(args); return true; } };
    expect(await worker.checkLink({ options: { coordinatorPort: 4979, tailnetAddress: '100.64.0.7' }, paths, write: (text: string) => lines.push(text), deps })).toBe(0);
    expect(asked).toEqual([[4979, paths.ca, undefined, '100.64.0.7']]);
    const receipt = JSON.parse(lines.join('').match(/AIO_DISPOSABLE_WORKER_RECEIPT (.*)/)![1]);
    expect(Object.keys(receipt).sort()).toEqual(['action', 'address', 'ca', 'coordinatorPort', 'verifiedTls']);
    expect(receipt).toMatchObject({ action: 'check-link', address: '100.64.0.7', coordinatorPort: 4979, verifiedTls: true });
    const pem = Buffer.from(receipt.ca, 'base64').toString('utf8');
    expect(pem).toBe(readFileSync(paths.ca, 'utf8'));
    expect(pem).not.toMatch(/PRIVATE KEY/);
    expect(new X509Certificate(pem).ca).toBe(true);
  });

  it('proves it against a real server that presents the copy\'s certificate (loopback stands in for the address)', async () => {
    const paths = worker.ownedPaths(freshData());
    worker.writeCertificates(paths, 'openssl', '100.64.0.7');
    const server = createServer({ cert: readFileSync(paths.cert), key: readFileSync(paths.key) }, socket => socket.end());
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    try {
      // The certificate names the Tailscale address, so a client dialling it verifies; one dialling a name it does not carry does not.
      expect(await worker.probeVerifiedTls(port, paths.ca, 5000, '127.0.0.1')).toBe(true);
      expect(new X509Certificate(readFileSync(paths.cert)).checkIP('100.64.0.8')).toBeUndefined();
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
  });

  it('refuses an address the copy was not prepared for, or no preparation at all, before it dials anything', async () => {
    const paths = worker.ownedPaths(freshData());
    const probe = async () => { throw new Error('must not dial'); };
    await expect(worker.checkLink({ options: { coordinatorPort: 4979, tailnetAddress: '100.64.0.7' }, paths, write: () => undefined, deps: { probe } })).rejects.toThrow(/run prepare/);
    worker.writeCertificates(paths, 'openssl', '100.64.0.7');
    await expect(worker.checkLink({ options: { coordinatorPort: 4979, tailnetAddress: '100.64.0.8' }, paths, write: () => undefined, deps: { probe } })).rejects.toThrow(/not prepared for 100\.64\.0\.8/);
    const plain = worker.ownedPaths(freshData());
    worker.writeCertificates(plain);
    await expect(worker.checkLink({ options: { coordinatorPort: 4979, tailnetAddress: '100.64.0.7' }, paths: plain, write: () => undefined, deps: { probe } })).rejects.toThrow(/not prepared for/);
  });

  it('prints no receipt and no certificate when the address does not answer verified TLS', async () => {
    const paths = worker.ownedPaths(freshData());
    worker.writeCertificates(paths, 'openssl', '100.64.0.7');
    const lines: string[] = [];
    expect(await worker.checkLink({ options: { coordinatorPort: 4979, tailnetAddress: '100.64.0.7' }, paths, write: (text: string) => lines.push(text), deps: { probe: async () => false } })).toBe(1);
    expect(lines.join('')).toMatch(/answers TLS that the disposable certificate verifies/);
    expect(lines.join('')).not.toContain('AIO_DISPOSABLE_WORKER_RECEIPT');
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
      setTimeout(() => process.exit(), ${STAND_IN_LIFE_MS});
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
      const options = { port: 9500, coordinatorPort: 4979, identity: 'probe@example.org', omitCapabilities: [] };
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

  it.skipIf(!openssl)('for a copy prepared for a Tailscale address: proves the link and dials that address, not loopback', async () => {
    const paths = worker.ownedPaths(freshData());
    worker.writeCertificates(paths, 'openssl', '100.64.0.7');
    const lines: string[] = [];
    const probed: unknown[][] = [];
    const deps = {
      entry: standInWorker(), probe: async (...args: unknown[]) => { probed.push(args); return true; }, wait: shortWait, revokeLimitMs: 1000,
    };
    const options = { port: 9500, coordinatorPort: 4979, identity: null, omitCapabilities: [] };
    expect(await worker.start({ options, paths, copy: fakeCopy(), write: (text: string) => lines.push(text), deps })).toBe(0);
    const receipt = JSON.parse(lines.join('').match(/AIO_DISPOSABLE_WORKER_RECEIPT (.*)/)![1]);
    pids.push(receipt.pid);
    expect(probed).toEqual([[4979, paths.ca, undefined, '100.64.0.7']]);
    expect(receipt).toMatchObject({ verifiedTls: true, coordinatorUrl: 'wss://100.64.0.7:4979' });
    expect(JSON.parse(readFileSync(paths.config, 'utf8')).coordinatorUrl).toBe('wss://100.64.0.7:4979');
    expect(await worker.stop({ options, paths, copy: fakeCopy(), write: () => undefined, deps })).toBe(0);
    expect(existsSync(paths.tlsDir)).toBe(false);
  });

  // A live check of a lost connection on another computer must not cut a shared computer's network.
  it.skipIf(!openssl || process.platform === 'win32')('with --claude-stand-in: gives the worker its own claude, and one file cuts that worker\'s internet check and nothing else', async () => {
    const paths = worker.ownedPaths(freshData());
    worker.writeCertificates(paths);
    const dir = `/tmp/aio-lt-spec-entry-${randomBytes(5).toString('hex')}`;
    created.push(dir);
    mkdirSync(join(dir, 'worker-agent'), { recursive: true });
    const entry = join(dir, 'worker-agent', 'index.js');
    // Looks a name up as the worker's internet check does, with and without the file, against a DNS server that is not there.
    writeFileSync(entry, `
      const fs = require('fs');
      const { Resolver } = require('node:dns/promises');
      const resolver = new Resolver({ timeout: 100, tries: 1 });
      resolver.setServers(['127.0.0.1:9']);
      const look = () => resolver.resolve('example.invalid').then(() => 'resolved', error => error.message);
      (async () => {
        const open = await look();
        fs.writeFileSync(process.env.AIO_OFFLINE_FILE, '');
        const cut = await look();
        fs.rmSync(process.env.AIO_OFFLINE_FILE);
        // The worker lists a tool only when this finds it, on a computer that may have none installed.
        const claude = require('child_process').execFileSync('which', ['claude'], { encoding: 'utf8' }).trim();
        fs.writeFileSync(process.env.HOME + '/seen.json', JSON.stringify({ open, cut, claude }));
        console.log('Registration accepted');
      })();
      setTimeout(() => process.exit(), ${STAND_IN_LIFE_MS});
    `);
    const lines: string[] = [];
    const options = { ...worker.parse(['start', '--port', '9500', '--coordinator-port', '4979', '--claude-stand-in']) };
    const deps = { entry, probe: async () => true, wait: shortWait, revokeLimitMs: 1000 };

    expect(await worker.start({ options, paths, copy: fakeCopy(), write: (text: string) => lines.push(text), deps })).toBe(0);
    const receipt = JSON.parse(lines.join('').match(/AIO_DISPOSABLE_WORKER_RECEIPT (.*)/)![1]);
    pids.push(receipt.pid);
    expect(receipt).toMatchObject({ claudeStandIn: true, offlineFile: join(paths.home, 'bin', 'claude-stand-in.offline') });
    const seen = JSON.parse(readFileSync(join(paths.home, 'seen.json'), 'utf8'));
    expect(seen.cut).toBe('cut for a live check');
    expect(seen.open).not.toBe(seen.cut);
    expect(seen.claude).toBe(join(paths.home, 'bin', 'claude'));
    expect(JSON.parse(readFileSync(paths.config, 'utf8'))).toMatchObject({ isolatedProviderState: true });
    expect(JSON.parse(readFileSync(join(paths.home, 'bin', 'claude-stand-in.json'), 'utf8'))).toEqual({ mode: 'work', workSeconds: 60 });
    expect(execFileSync(join(paths.home, 'bin', 'claude'), ['auth', 'status'], { encoding: 'utf8' })).toContain('"loggedIn":true');
    expect(await worker.stop({ options, paths, copy: fakeCopy(), write: () => undefined, deps })).toBe(0);
    expect(existsSync(paths.home)).toBe(false);
  });

  it.skipIf(!openssl)('with --omit-capability: writes it to the worker config, checks the copy no longer lists the name, and reports it in the receipt', async () => {
    const paths = worker.ownedPaths(freshData());
    worker.writeCertificates(paths);
    const lines: string[] = [];
    const options = { port: 9500, coordinatorPort: 4979, identity: null, omitCapabilities: ['codexHelperPolicy'] };
    const copy = fakeCopy({ node: { ...plainNode, capabilities: ['codexSpawnMetadata', 'codexThreadCredits'] } });
    const deps = { entry: standInWorker(), probe: async () => true, wait: shortWait, revokeLimitMs: 1000 };
    expect(await worker.start({ options, paths, copy, write: (text: string) => lines.push(text), deps })).toBe(0);
    const receipt = JSON.parse(lines.join('').match(/AIO_DISPOSABLE_WORKER_RECEIPT (.*)/)![1]);
    pids.push(receipt.pid);
    expect(receipt).toMatchObject({ omittedCapabilities: ['codexHelperPolicy'], capabilities: ['codexSpawnMetadata', 'codexThreadCredits'] });
    expect(JSON.parse(readFileSync(paths.config, 'utf8'))).toMatchObject({ omitCapabilities: ['codexHelperPolicy'], isolatedProviderState: true });
    expect(await worker.stop({ options, paths, copy: fakeCopy(), write: () => undefined, deps })).toBe(0);
    expect(existsSync(paths.home)).toBe(false);
  });

  it.skipIf(!openssl)('with --omit-capability: fails and removes the worker when the copy still lists the name (a build from before the control)', async () => {
    const paths = worker.ownedPaths(freshData());
    worker.writeCertificates(paths);
    const lines: string[] = [];
    const copy = fakeCopy({ node: { ...plainNode, capabilities: ['codexHelperPolicy', 'codexThreadCredits'] } });
    const code = await worker.start({
      options: { port: 9500, coordinatorPort: 4979, identity: null, omitCapabilities: ['codexHelperPolicy'] }, paths, copy, write: (text: string) => lines.push(text),
      deps: { entry: standInWorker(), probe: async () => true, wait: shortWait, revokeLimitMs: 1000 },
    });
    expect(code).toBe(1);
    expect(lines.join('')).toMatch(/lists codexHelperPolicy for the worker although it was told to leave it out/);
    expect(lines.join('')).not.toContain('AIO_DISPOSABLE_WORKER_RECEIPT {"action":"start"');
    expect(copy.calls).toContain('revoke');
    expect(existsSync(paths.home)).toBe(false);
    expect(existsSync(paths.ca)).toBe(true);
  });

  it.skipIf(!openssl)('undoes a start that fails, keeps the certificates for a retry and leaves no worker', async () => {
    const paths = worker.ownedPaths(freshData());
    worker.writeCertificates(paths);
    const lines: string[] = [];
    const code = await worker.start({
      options: { port: 9500, coordinatorPort: 4979, identity: null, omitCapabilities: [] }, paths, copy: fakeCopy({ token: null }), write: (text: string) => lines.push(text),
      deps: { entry: standInWorker(), probe: async () => true, wait: async () => undefined },
    });
    expect(code).toBe(1);
    expect(lines.join('')).toMatch(/would not issue a pairing token/);
    expect(existsSync(paths.home)).toBe(false);
    expect(existsSync(paths.ca)).toBe(true);
    // The clean-up says what it kept: it must not report the certificates as gone while they are still there.
    expect(JSON.parse(lines.join('').match(/AIO_DISPOSABLE_WORKER_RECEIPT (.*)/)![1])).toMatchObject({ action: 'stop', homeGone: true, tlsGone: false, tlsKept: true });
    expect(lines.join('')).toMatch(/certificates are kept for a retry/);
    expect(lines.join('')).not.toMatch(/clean-up was not confirmed/);
  });

  it.skipIf(!openssl)('refuses to start when the copy is not on verified TLS, before issuing a token', async () => {
    const paths = worker.ownedPaths(freshData());
    worker.writeCertificates(paths);
    const copy = fakeCopy();
    await expect(worker.start({
      options: { port: 9500, coordinatorPort: 4979, identity: null, omitCapabilities: [] }, paths, copy, write: () => undefined,
      deps: { entry: standInWorker(), probe: async () => false },
    })).rejects.toThrow(/verifies/);
    expect(copy.calls).not.toContain('issue');
    expect(existsSync(paths.home)).toBe(false);
  });

  it('refuses to start before the certificates are made or the worker is built', async () => {
    const paths = worker.ownedPaths(freshData());
    await expect(worker.start({ options: { port: 9500, coordinatorPort: 4979, identity: null, omitCapabilities: [] }, paths, copy: fakeCopy(), write: () => undefined, deps: { entry: '/nonexistent' } })).rejects.toThrow(/prepare first/);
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
    const options = { port: 9500, coordinatorPort: 4979, identity: null, omitCapabilities: [], testBrowser: true, chromePath: null };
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
    const options = { port: 9500, coordinatorPort: 4979, identity: null, omitCapabilities: [], testBrowser: true, chromePath: '/tmp/aio-lt-spec-given/chrome' };
    const deps = { entry: standInWorker(), probe: async () => true, wait: shortWait, revokeLimitMs: 1000, installChrome: () => { throw new Error('must not install'); } };
    expect(await worker.start({ options, paths, copy: fakeCopy({ node: browserNode }), write: (text: string) => lines.push(text), deps })).toBe(0);
    const receipt = JSON.parse(lines.join('').match(/AIO_DISPOSABLE_WORKER_RECEIPT (.*)/)![1]);
    pids.push(receipt.pid);
    expect(JSON.parse(readFileSync(paths.config, 'utf8')).extensionRelay.testBrowserPath).toBe('/tmp/aio-lt-spec-given/chrome');
    expect(await worker.stop({ options, paths, copy: fakeCopy(), write: () => undefined, deps })).toBe(0);
    expect(existsSync(paths.home)).toBe(false);
  });

  it.skipIf(!openssl)('with a sign-in tab: registers as the test Mac and is ready only once that tab is shared', async () => {
    const running = (state: string) => ({ ...browserNode, testBrowser: { state: 'running', sharedTab: { state } } });
    const paths = worker.ownedPaths(freshData());
    worker.writeCertificates(paths);
    const lines: string[] = [];
    const options = { port: 9500, coordinatorPort: 4979, identity: null, omitCapabilities: [], testBrowser: true, asTestMac: true, signInTab: true, chromePath: '/tmp/aio-lt-spec-given/chrome' };
    const deps = { entry: standInWorker(), probe: async () => true, wait: shortWait, revokeLimitMs: 1000, readyLimitMs: 2000 };
    expect(await worker.start({ options, paths, copy: fakeCopy({ node: [running('pending'), running('shared')] }), write: (text: string) => lines.push(text), deps })).toBe(0);
    const receipt = JSON.parse(lines.join('').match(/AIO_DISPOSABLE_WORKER_RECEIPT (.*)/)![1]);
    pids.push(receipt.pid);
    expect(receipt).toMatchObject({ name: 'ct-test-mac', testBrowser: { sharedTab: { state: 'shared' } } });
    expect(await worker.stop({ options, paths, copy: fakeCopy(), write: () => undefined, deps })).toBe(0);

    const failedPaths = worker.ownedPaths(freshData());
    worker.writeCertificates(failedPaths);
    lines.length = 0;
    expect(await worker.start({ options, paths: failedPaths, copy: fakeCopy({ node: running('failed') }), write: (text: string) => lines.push(text), deps: { ...deps, entry: standInWorker() } })).toBe(1);
    expect(lines.join('')).toMatch(/sign-in tab could not be shared/);
    expect(existsSync(failedPaths.home)).toBe(false);
  });

  it.skipIf(!openssl)('undoes a start whose browser the worker refused, naming the worker\'s reason', async () => {
    const paths = worker.ownedPaths(freshData());
    worker.writeCertificates(paths);
    const lines: string[] = [];
    const options = { port: 9500, coordinatorPort: 4979, identity: null, omitCapabilities: [], testBrowser: true, chromePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' };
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
    const options = { port: 9500, coordinatorPort: 4979, identity: null, omitCapabilities: [], testBrowser: true, chromePath: '/tmp/aio-lt-spec-given/chrome' };
    const noBrowser = { ...plainNode, hasExtensionRelay: true };
    const code = await worker.start({ options, paths, copy: fakeCopy({ node: noBrowser }), write: (text: string) => lines.push(text), deps: { entry: standInWorker(), probe: async () => true, wait: shortWait, revokeLimitMs: 1000, readyLimitMs: 100 } });
    expect(code).toBe(1);
    expect(lines.join('')).toMatch(/test browser is not reported \(browser automation not reported, extension relay on\)/);
    expect(lines.join('')).not.toContain('AIO_DISPOSABLE_WORKER_RECEIPT {"action":"start"');
    expect(existsSync(paths.home)).toBe(false);
  });

  it.skipIf(!openssl)('refuses a test browser on Windows (pointing at worker-start --test-browser), and a data folder whose relay socket path would be too long, before anything is made', async () => {
    const paths = worker.ownedPaths(freshData());
    worker.writeCertificates(paths);
    const options = { port: 9500, coordinatorPort: 4979, identity: null, omitCapabilities: [], testBrowser: true, chromePath: null };
    const copy = fakeCopy();
    const deps = { entry: standInWorker(), probe: async () => true };
    await expect(worker.start({ options, paths, copy, write: () => undefined, deps: { ...deps, platform: 'win32' } })).rejects.toThrow(/Mac or Linux computer only.*worker-start --test-browser/);
    const long = worker.ownedPaths(`/tmp/aio-lt-${'x'.repeat(70)}`);
    await expect(worker.start({ options, paths: { ...long, cert: paths.cert, ca: paths.ca }, copy, write: () => undefined, deps })).rejects.toThrow(/too long/);
    expect(copy.calls).not.toContain('issue');
    expect(existsSync(paths.home)).toBe(false);
  });
});
