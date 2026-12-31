#!/usr/bin/env node
'use strict';
/**
 * A disposable worker that joins a live-test copy over a verified encrypted link, on the copy's own computer.
 *
 * The routes that sign an AI tool in on a worker (the Codex device login, the Claude token, a key hand-in) all refuse a
 * link that is not certificate-verified TLS, and a plain `ws://` copy never has one. This gives a copy one: a throwaway
 * certificate authority and server certificate for the loopback address, trusted by this one worker only (through
 * NODE_EXTRA_CA_CERTS in its own environment), never by the machine. It supplies no sign-in of its own: no login is copied,
 * and the worker's home is a fresh folder that `stop` removes with everything else made here.
 *
 *   node scripts/remote-checks/dev-app.js shell --port <p> 'node scripts/remote-checks/disposable-worker.js <action> ...'
 *
 *   prepare --port <p> --coordinator-port <n> [--tailnet-address <100.64.0.0/10 address>]
 *       Makes the certificates and saves the copy's remote-node settings (on, loopback, <n>, custom TLS). The copy reads
 *       them at start: stop it and start it again with the same --data, then run `npm run build:worker-agent` in it.
 *       With --tailnet-address (this computer's own Tailscale address) the server certificate also names that address and
 *       the copy listens on it instead of loopback, so a worker on another computer (the Windows PC, through
 *       `dev-app.js worker-start --tls`) can verify the link. Nothing else changes: no trust is given to this computer.
 *   start --port <p> --coordinator-port <n> [--codex-login-identity <email>] [--test-browser [--as-test-mac] [--sign-in-tab]]
 *       Proves the copy's server answers verified TLS, issues a pairing token in the copy, starts the worker, waits for
 *       it to be connected and prints a receipt. The token goes from the copy to the worker's environment and nowhere else.
 *       With --omit-capability <name> (repeatable; codexSpawnMetadata, codexHelperPolicy, codexThreadCredits or
 *       codexExecSkillsPolicy, nothing else) the worker leaves that Codex policy capability out of what it advertises, so the
 *       copy sees an older worker build and refuses a Codex spawn on it with an "update the worker" message before
 *       anything reaches the provider. codexHelperPolicy and codexThreadCredits refuse every Codex session, an ordinary
 *       chat included; codexSpawnMetadata only a persistent one (a top-level chat is, a child session is not);
 *       codexExecSkillsPolicy only a non-chat session (Plan Queue, loop, automation, child, review). start fails, and
 *       cleans up, if the copy still lists an omitted name (a copy built before the control existed). Written to this
 *       disposable worker's own config only.
 *       With --claude-stand-in (not on Windows) the worker gets a `claude` of its own (claude-limit-stand-in.js) that it
 *       reports as signed in and that works 60 seconds a turn without contacting anyone, and a switch for its internet:
 *       while the receipt's `offlineFile` exists, the worker's own internet check fails and each stand-in turn ends with
 *       Claude's report that it could not connect. The computer's network is not touched.
 *       With --test-browser, --as-test-mac registers the worker as `ct-test-mac`, so a live-test child given browser tools
 *       in this copy may drive that test browser; --sign-in-tab has the worker serve and share a sign-in page that holds
 *       no secret (its address shows in the copy's browser tab list).
 *   check-link --port <p> --coordinator-port <n> --tailnet-address <address>
 *       For a copy prepared with --tailnet-address: proves the copy's server answers TLS that the certificate authority
 *       verifies for that address and prints its public certificate (the receipt's `ca`), which is all a worker on
 *       another computer needs to trust. Refused for any address but the one prepare recorded.
 *   stop --port <p>
 *       Stops the worker (only after its command line names its own config) and its test browser (only after its command
 *       line names its own profile), revokes its node in the copy and removes the worker's folder (Chrome for Testing
 *       included) and the certificates.
 *
 * The copy's own data folder is read from AIO_DEV_USER_DATA_PATH, which `dev-app.js shell` sets for an owned copy.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const tls = require('tls');
const { execFileSync, spawn } = require('child_process');

const OWNED_DATA = /^\/tmp\/aio-lt-[A-Za-z0-9._-]{1,80}$/;
const PLAIN_EMAIL = /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,255}\.[A-Za-z]{2,24}$/;
const LOOPBACK = '127.0.0.1';
/** The range Tailscale gives its machines (the same pattern as dev-app.js): a worker on another computer is only ever pointed at one. */
const TAILNET_ADDRESS = /^100\.(?:6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])\.(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])$/;
const REGISTERED_LINE = 'Registration accepted';
const START_LIMIT_MS = 60_000;
const REVOKE_LIMIT_MS = 60_000;
const NODE_NAME = 'lt-disposable-tls-worker';
/** The name `--as-test-mac` registers under: one of the two a live-test child given browser tools may drive. */
const TEST_MAC_NAME = 'ct-test-mac';
const OWNER_FILE = 'owner.json';
const STAND_IN_SCRIPT = path.join(__dirname, 'claude-limit-stand-in.js');
const OFFLINE_PRELOAD = path.join(__dirname, 'worker-offline-preload.js');
const STAND_IN_SETTINGS = { mode: 'work', workSeconds: 60 };
/** The only capabilities a disposable worker may leave out: the Codex policy fences (src/worker-agent/omitted-capabilities.ts). */
const OMITTABLE_CAPABILITIES = ['codexSpawnMetadata', 'codexHelperPolicy', 'codexThreadCredits', 'codexExecSkillsPolicy'];
/** macOS allows 104 bytes in a socket path; the worker's relay socket is the longest path it makes. */
const MAX_SOCKET_PATH = 100;
const BROWSER_READY_LIMIT_MS = 120_000;

class UsageError extends Error {}

function isPort(value) {
  return Number.isInteger(value) && value > 1023 && value < 65536 && value !== 4878;
}

/** The arguments of one action; throws a UsageError naming what is wrong. */
function parse(argv) {
  const [action, ...rest] = argv;
  if (!['prepare', 'start', 'stop', 'check-link'].includes(action)) throw new UsageError('the action is prepare, start, check-link or stop');
  const options = { action, port: 0, coordinatorPort: 0, identity: null, testBrowser: false, asTestMac: false, signInTab: false, chromePath: null, tailnetAddress: null, omitCapabilities: [], claudeStandIn: false };
  for (let index = 0; index < rest.length; index += 1) {
    const flag = rest[index];
    if (flag === '--test-browser' && action === 'start') {
      options.testBrowser = true;
      continue;
    }
    if (flag === '--claude-stand-in' && action === 'start') {
      options.claudeStandIn = true;
      continue;
    }
    if (flag === '--as-test-mac' && action === 'start') {
      options.asTestMac = true;
      continue;
    }
    if (flag === '--sign-in-tab' && action === 'start') {
      options.signInTab = true;
      continue;
    }
    const value = rest[index + 1];
    if (flag === '--port') options.port = Number(value);
    else if (flag === '--coordinator-port' && action !== 'stop') options.coordinatorPort = Number(value);
    else if (flag === '--tailnet-address' && (action === 'prepare' || action === 'check-link')) {
      if (!TAILNET_ADDRESS.test(value ?? '')) throw new UsageError('--tailnet-address takes one Tailscale address (100.64.0.0/10)');
      options.tailnetAddress = value;
    }
    else if (flag === '--codex-login-identity' && action === 'start') {
      if (!PLAIN_EMAIL.test(value ?? '')) throw new UsageError('--codex-login-identity takes one plain email address');
      options.identity = value;
    } else if (flag === '--omit-capability' && action === 'start') {
      if (!OMITTABLE_CAPABILITIES.includes(value)) throw new UsageError(`--omit-capability takes one of ${OMITTABLE_CAPABILITIES.join(', ')}`);
      if (!options.omitCapabilities.includes(value)) options.omitCapabilities.push(value);
    } else if (flag === '--chrome-path' && action === 'start') {
      if (typeof value !== 'string' || !path.isAbsolute(value) || value.includes('\0')) throw new UsageError('--chrome-path takes an absolute path');
      options.chromePath = value;
    } else throw new UsageError(`${flag} is not an option of ${action}`);
    index += 1;
  }
  if (!Number.isInteger(options.port) || options.port < 1024 || options.port > 65535) throw new UsageError('--port takes the copy\'s debugging port');
  if (action !== 'stop' && !isPort(options.coordinatorPort)) throw new UsageError('--coordinator-port takes a free port from 1024 up, not 4878 (the installed Harness\'s)');
  if (options.chromePath && !options.testBrowser) throw new UsageError('--chrome-path only goes with --test-browser');
  if ((options.asTestMac || options.signInTab) && !options.testBrowser) throw new UsageError('--as-test-mac and --sign-in-tab only go with --test-browser');
  if (action === 'check-link' && !options.tailnetAddress) throw new UsageError('check-link needs --tailnet-address');
  return options;
}

/** The folders this script owns, from the copy's data folder; refuses anything that is not an owned live-test copy's. */
function ownedPaths(data) {
  if (typeof data !== 'string' || !OWNED_DATA.test(data)) {
    throw new UsageError('AIO_DEV_USER_DATA_PATH must be an owned copy\'s data folder (/tmp/aio-lt-<name>); run this through dev-app.js shell');
  }
  const tlsDir = `${data}-tls`;
  const home = `${data}-worker`;
  return {
    data, tlsDir, home,
    ca: path.join(tlsDir, 'ca.pem'), cert: path.join(tlsDir, 'server.pem'), key: path.join(tlsDir, 'server.key'),
    // Present only for a copy prepared with --tailnet-address: the one address besides loopback the certificate names.
    listen: path.join(tlsDir, 'listen-address'),
    config: path.join(home, 'worker-node.json'), owner: path.join(home, OWNER_FILE),
    out: path.join(home, 'worker.out'), err: path.join(home, 'worker.err'),
    // The worker's own test browser: its folder, profile and owner record sit under the worker's home (src/worker-agent/worker-home.ts).
    chromeDir: path.join(home, 'cft'), browserOwner: path.join(home, 'test-browser', OWNER_FILE),
    browserProfile: path.join(home, 'test-browser', 'profile'), relaySocket: path.join(home, 'browser-gateway', 'extension-relay.sock'),
  };
}

function lstatOrNull(target) {
  try { return fs.lstatSync(target); } catch { return null; }
}

/** A folder this script made: there, a real folder (never a link), and ours by name. Anything else is left alone. */
function removeOwned(target) {
  const stat = lstatOrNull(target);
  if (!stat) return true;
  if (!stat.isDirectory() || stat.isSymbolicLink()) return false;
  fs.rmSync(target, { recursive: true, force: true });
  return !lstatOrNull(target);
}

/**
 * A throwaway authority and a server certificate for the loopback address (and `address`, this computer's own Tailscale
 * address, when one is given), one day long. The authority's key is deleted as soon as it has signed, so nothing can mint
 * another certificate under it. Plain openssl configuration files, which the LibreSSL on a Mac and OpenSSL on Linux both read.
 */
function writeCertificates(paths, openssl = 'openssl', address = null) {
  if (address !== null && !TAILNET_ADDRESS.test(address)) throw new UsageError('the certificate may only name a Tailscale address');
  if (lstatOrNull(paths.tlsDir)) throw new UsageError(`${paths.tlsDir} is already there: run stop first`);
  fs.mkdirSync(paths.tlsDir, { mode: 0o700 });
  const run = (args) => execFileSync(openssl, args, { cwd: paths.tlsDir, stdio: ['ignore', 'ignore', 'pipe'] });
  fs.writeFileSync(path.join(paths.tlsDir, 'ca.cnf'), [
    '[req]', 'distinguished_name = dn', 'prompt = no', 'x509_extensions = ext', '[dn]', 'CN = aio-lt-disposable-ca',
    '[ext]', 'basicConstraints = critical,CA:TRUE', 'keyUsage = critical,keyCertSign,cRLSign', '',
  ].join('\n'));
  fs.writeFileSync(path.join(paths.tlsDir, 'server.cnf'), [
    '[req]', 'distinguished_name = dn', 'prompt = no', '[dn]', 'CN = aio-lt-disposable-coordinator',
    '[ext]', 'basicConstraints = CA:FALSE', 'keyUsage = critical,digitalSignature,keyEncipherment', 'extendedKeyUsage = serverAuth',
    `subjectAltName = DNS:localhost,IP:${LOOPBACK}${address ? `,IP:${address}` : ''}`, '',
  ].join('\n'));
  try {
    run(['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'ca.key', '-out', 'ca.pem', '-days', '1', '-config', 'ca.cnf']);
    run(['req', '-new', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'server.key', '-out', 'server.csr', '-config', 'server.cnf']);
    run(['x509', '-req', '-in', 'server.csr', '-CA', 'ca.pem', '-CAkey', 'ca.key', '-CAcreateserial', '-out', 'server.pem', '-days', '1', '-extfile', 'server.cnf', '-extensions', 'ext']);
  } catch (error) {
    removeOwned(paths.tlsDir);
    throw new Error(`could not make the certificates: ${String(error.stderr ?? error.message).trim().slice(0, 300)}`);
  }
  for (const name of ['ca.key', 'ca.srl', 'ca.cnf', 'server.cnf', 'server.csr']) fs.rmSync(path.join(paths.tlsDir, name), { force: true });
  fs.chmodSync(paths.key, 0o600);
  if (address) fs.writeFileSync(paths.listen, `${address}\n`, { mode: 0o600 });
}

/** The address the copy's server listens on and the worker dials: the recorded Tailscale address, else loopback. */
function listenHost(paths) {
  let recorded = '';
  try { recorded = fs.readFileSync(paths.listen, 'utf8').trim(); } catch { /* prepared for loopback only */ }
  return TAILNET_ADDRESS.test(recorded) ? recorded : LOOPBACK;
}

/** Whether `port` on `host` answers TLS that `caFile` verifies for that address (the chain and the address in the certificate). */
function probeVerifiedTls(port, caFile, timeoutMs = 5_000, host = LOOPBACK) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (value) => { if (!settled) { settled = true; socket.destroy(); resolve(value); } };
    const socket = tls.connect({ host, port, ca: fs.readFileSync(caFile), rejectUnauthorized: false }, () => done(socket.authorized === true));
    socket.setTimeout(timeoutMs, () => done(false));
    socket.on('error', () => done(false));
  });
}

/** The worker's own config: its own node id, one workspace in its folder, the encrypted address. */
function buildWorkerConfig(paths, coordinatorPort, identity, nodeId = crypto.randomUUID(), chromePath = null, host = LOOPBACK, omitCapabilities = [], { asTestMac = false, signInTab = false, claudeStandIn = false } = {}) {
  return {
    nodeId, name: asTestMac ? TEST_MAC_NAME : NODE_NAME, coordinatorUrl: `wss://${host}:${coordinatorPort}`, namespace: 'default',
    maxConcurrentInstances: 2, workingDirectories: [path.join(paths.home, 'work')],
    reconnectIntervalMs: 5000, heartbeatIntervalMs: 10000, fileTransfer: { enabled: false }, autoUpdate: { enabled: false },
    // Worker-local only; the coordinator cannot set it. It names the one account the worker's Codex login may end up on.
    ...(identity ? { codexDeviceLogin: { enabled: true, expectedIdentity: identity } } : {}),
    // Worker-local only: the worker leaves these Codex policy capabilities out of its report, so it reads as an older build.
    // The worker loads this only beside `isolatedProviderState` (the disposable fixture's marker that no installer writes), which
    // also keeps this worker's own sign-ins in its home, as its HOME already does.
    ...(omitCapabilities.length ? { omitCapabilities: [...omitCapabilities], isolatedProviderState: true } : {}),
    // The marker also makes the worker look in `<home>/bin` for `claude` before any installed one.
    ...(claudeStandIn ? { isolatedProviderState: true } : {}),
    // Worker-local only, like the sign-in policy. Browser automation makes the copy count this node as a browser computer; the
    // relay and `testBrowserPath` give it its own Chrome for Testing with the extension. The config sits in the worker's home but
    // not in `<HOME>/.orchestrator`, so the worker does not treat it as the default home and refuse the browser.
    ...(chromePath ? {
      browserAutomation: { enabled: true, headless: true, chromePath, profileDir: path.join(paths.home, 'automation-profile') },
      extensionRelay: { enabled: true, legacyNameRegistration: false, testBrowserPath: chromePath, ...(signInTab ? { testBrowserSharedTab: true } : {}) },
    } : {}),
  };
}

/** The environment of the worker: nothing from this shell but what it needs, and the trust for this copy's certificate. */
function workerEnvironment(paths, token, base = process.env) {
  return {
    HOME: paths.home, PATH: base.PATH ?? '/usr/bin:/bin', ...(base.TMPDIR ? { TMPDIR: base.TMPDIR } : {}),
    NODE_EXTRA_CA_CERTS: paths.ca, AIO_WORKER_TOKEN: token,
  };
}

/** Puts the stand-in `claude` in the folder an isolated worker searches first; returns the file that cuts its internet. */
function installClaudeStandIn(paths) {
  const bin = path.join(paths.home, 'bin');
  fs.mkdirSync(bin, { mode: 0o700 });
  fs.copyFileSync(STAND_IN_SCRIPT, path.join(bin, 'claude'));
  fs.chmodSync(path.join(bin, 'claude'), 0o700);
  fs.writeFileSync(path.join(bin, 'claude-stand-in.json'), `${JSON.stringify(STAND_IN_SETTINGS)}\n`);
  return path.join(bin, 'claude-stand-in.offline');
}

/** True only when the process's command line names this worker's own config file. */
function namesOwnConfig(commandLine, configPath) {
  return typeof commandLine === 'string' && commandLine.includes('worker-agent') && commandLine.split(/\s+/).includes(configPath);
}

/** One Runtime.evaluate in the copy's page; throws with a plain reason. */
async function evaluateInCopy(copy, port, expression, timeoutMs = 20_000) {
  return copy.cdpEvaluate(port, expression, timeoutMs);
}

async function saveCopySettings(copy, port, paths, coordinatorPort, host = LOOPBACK) {
  const settings = {
    remoteNodesServerPort: coordinatorPort, remoteNodesServerHost: host, remoteNodesTlsMode: 'custom',
    remoteNodesTlsCertPath: paths.cert, remoteNodesTlsKeyPath: paths.key, remoteNodesRequireTls: true, remoteNodesEnabled: true,
  };
  const failed = await evaluateInCopy(copy, port, `(async () => {
    const api = window.electronAPI;
    if (!api || !api.setSetting) return ['the copy has no settings control'];
    const failed = [];
    for (const [key, value] of Object.entries(${JSON.stringify(settings)})) {
      const saved = await api.setSetting(key, value);
      if (!saved || !saved.success) failed.push(key);
    }
    return failed;
  })()`);
  if (!Array.isArray(failed)) throw new Error('the copy did not confirm its settings');
  if (failed.length) throw new Error(`the copy refused to save ${failed.join(', ')}`);
}

async function issueToken(copy, port, label) {
  const value = await evaluateInCopy(copy, port, `(async () => {
    const api = window.electronAPI;
    if (!api || !api.remoteNodeIssuePairing) return null;
    const issued = await api.remoteNodeIssuePairing({ label: ${JSON.stringify(label)}, ttlMs: 120000 });
    return issued && issued.success && issued.data && typeof issued.data.token === 'string' ? issued.data.token : null;
  })()`);
  if (typeof value !== 'string' || !value) throw new Error('the copy would not issue a pairing token (are remote nodes on? restart the copy after prepare)');
  return value;
}

/**
 * The copy's row for the node once it is connected, or null: the capability names and the browser facts only, never values.
 * `testBrowser` is the worker's own report of its test browser (`running`, `refused` or `failed` with a stable reason).
 */
async function connectedNode(copy, port, nodeId) {
  const row = await evaluateInCopy(copy, port, `(async () => {
    const listed = await window.electronAPI.remoteNodeList();
    const row = listed && Array.isArray(listed.data) ? listed.data.find(node => node.id === ${JSON.stringify(nodeId)}) : null;
    if (!row) return null;
    const browser = row.extensionRelay && row.extensionRelay.testBrowser;
    return {
      status: row.status, capabilities: Object.keys(row.capabilities ?? {}),
      hasBrowserMcp: row.hasBrowserMcp === true, hasExtensionRelay: row.hasExtensionRelay === true, browserComputer: row.browserComputer === true,
      testBrowser: browser ? {
        state: browser.state, ...(browser.reason ? { reason: String(browser.reason).slice(0, 120) } : {}),
        ...(browser.sharedTab ? { sharedTab: { state: browser.sharedTab.state, ...(browser.sharedTab.reason ? { reason: String(browser.sharedTab.reason).slice(0, 120) } : {}) } } : {}),
      } : null,
    };
  })()`);
  return row && row.status === 'connected' ? row : null;
}

async function revokeNode(copy, port, nodeId, wait = sleep, limitMs = REVOKE_LIMIT_MS) {
  try {
    const revoked = await evaluateInCopy(copy, port, `(async () => {
      const done = await window.electronAPI.remoteNodeRevokeNode(${JSON.stringify(nodeId)});
      return Boolean(done && done.success);
    })()`);
    if (!revoked) return { revoked: false, reason: 'the copy refused the revoke' };
    // A killed worker's connection is dropped by the copy only after its own wait of about 30 seconds.
    for (let waited = 0; waited <= limitMs; waited += 1000) {
      const listed = await evaluateInCopy(copy, port, `(async () => {
        const listed = await window.electronAPI.remoteNodeList();
        return Boolean(listed && Array.isArray(listed.data) && listed.data.some(node => node.id === ${JSON.stringify(nodeId)}));
      })()`);
      if (!listed) return { revoked: true };
      await wait(1000);
    }
    return { revoked: false, reason: 'the node is still listed' };
  } catch (error) {
    return { revoked: false, reason: `the copy on port ${port} did not answer, so its record of the node cannot be removed (${error.message})` };
  }
}

function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }

function processCommand(pid) {
  try { return execFileSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' }).trim(); } catch { return ''; }
}

function isAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
}

/**
 * Ends the process `pid`, which the caller has just proved is ours: a polite signal, then (only if its command line still says
 * it is ours) a forced one. Waits for the process to be gone, which a child not yet reaped is not. `{ gone }`.
 */
async function endProcess(pid, owns, deps) {
  const command = deps.command ?? processCommand;
  const alive = deps.alive ?? isAlive;
  const kill = deps.kill ?? ((target, signal) => process.kill(target, signal));
  const wait = deps.wait ?? sleep;
  kill(pid, 'SIGTERM');
  for (let tries = 0; tries < 50 && alive(pid); tries += 1) await wait(100);
  if (alive(pid) && owns(command(pid))) {
    kill(pid, 'SIGKILL');
    for (let tries = 0; tries < 30 && alive(pid); tries += 1) await wait(100);
  }
  return { gone: !alive(pid) };
}

/** Ends the worker this script started, only when the process is verifiably it. */
async function endWorker(owner, paths, deps = {}) {
  const command = deps.command ?? processCommand;
  const alive = deps.alive ?? isAlive;
  if (!Number.isInteger(owner?.pid) || !alive(owner.pid)) return { processGone: true, reason: 'the worker was not running' };
  if (!namesOwnConfig(command(owner.pid), paths.config)) return { processGone: false, reason: `process ${owner.pid} is not this worker (its command line does not name ${paths.config}); it was left alone` };
  const ended = await endProcess(owner.pid, line => namesOwnConfig(line, paths.config), deps);
  return { processGone: ended.gone };
}

/**
 * Ends the test browser a killed worker left behind. A worker that stops normally stops its own browser and deletes the record;
 * after a kill the record names the browser's pid, and it is ended only while its command line still names this worker's own
 * profile (a reused pid never does). `{ browserGone, note? }`.
 */
async function endTestBrowser(paths, deps = {}) {
  let record = null;
  try { record = JSON.parse(fs.readFileSync(paths.browserOwner, 'utf8')); } catch { /* no browser was recorded */ }
  const pid = Number(record?.pid);
  if (!Number.isInteger(pid) || pid <= 1) return { browserGone: true };
  const command = deps.command ?? processCommand;
  const alive = deps.alive ?? isAlive;
  if (!alive(pid)) return { browserGone: true };
  const owns = line => typeof line === 'string' && line.includes(paths.browserProfile);
  if (!owns(command(pid))) return { browserGone: true, note: `process ${pid} is not this worker's test browser (its command line does not name its profile); it was left alone` };
  return { browserGone: (await endProcess(pid, owns, deps)).gone };
}

function readOwner(paths) {
  try { return JSON.parse(fs.readFileSync(paths.owner, 'utf8')); } catch { return null; }
}

async function stop({ options, paths, copy, write, deps = {}, keepTls = false }) {
  const owner = readOwner(paths);
  if (!owner && !lstatOrNull(paths.home) && !lstatOrNull(paths.tlsDir)) {
    write('disposable-worker: there is no worker or certificate for this copy.\n');
    return 0;
  }
  const ended = owner ? await endWorker(owner, paths, deps) : { processGone: true, reason: 'no worker was recorded' };
  // The worker stops its own browser on a normal stop; this only matters after a kill, and only once the worker itself is gone.
  const browser = ended.processGone ? await endTestBrowser(paths, deps) : { browserGone: false };
  const revoke = owner?.nodeId ? await revokeNode(copy, options.port, owner.nodeId, deps.wait, deps.revokeLimitMs) : { revoked: false, reason: 'no node was recorded' };
  // A worker or browser that could not be proven ours or not stopped keeps its folder: removing the folder under it would hide it.
  const homeGone = ended.processGone && browser.browserGone ? removeOwned(paths.home) : false;
  const tlsGone = keepTls ? false : removeOwned(paths.tlsDir);
  const notes = [ended.reason, browser.note].filter(Boolean);
  const receipt = {
    action: 'stop', processGone: ended.processGone, browserGone: browser.browserGone, nodeRevoked: revoke.revoked, homeGone, tlsGone,
    ...(keepTls ? { tlsKept: true } : {}),
    ...(notes.length ? { note: notes.join('; ') } : {}), ...(revoke.reason && !revoke.revoked ? { revokeNote: revoke.reason } : {}),
  };
  write(`AIO_DISPOSABLE_WORKER_RECEIPT ${JSON.stringify(receipt)}\n`);
  const clean = ended.processGone && browser.browserGone && homeGone && (tlsGone || keepTls) && (revoke.revoked || !owner?.nodeId);
  const removed = keepTls ? 'its folder removed; the certificates are kept for a retry' : 'its folders removed';
  write(clean ? `disposable-worker: the worker is stopped, its node revoked and ${removed}.\n`
    : `disposable-worker: not everything was confirmed gone: ${JSON.stringify(receipt)}\n`);
  return clean ? 0 : 1;
}

/** Pinned Chrome for Testing in the check's own folder: the same install the other disposable-browser runner makes. */
function installChromeForTesting(folder) {
  return require('./gateway-balance').installChromeForTesting(folder);
}

/**
 * Waits until the node is connected and, for a worker with a test browser, until that browser runs under the extension relay
 * and the copy counts the node as a browser computer. A browser the worker refused or could not start ends the wait at once
 * with the worker's own stable reason. `{ node }` or throws.
 */
async function waitForNode({ copy, options, nodeId, child, deps }) {
  const wait = deps.wait ?? sleep;
  const limit = deps.readyLimitMs ?? (options.testBrowser ? BROWSER_READY_LIMIT_MS : START_LIMIT_MS);
  const deadline = Date.now() + limit;
  let node = null;
  let last = 'the copy does not list the worker as connected';
  while (Date.now() < deadline) {
    node = await connectedNode(copy, options.port, nodeId);
    if (node && !options.testBrowser) return node;
    if (node) {
      const browser = node.testBrowser;
      if (browser && (browser.state === 'refused' || browser.state === 'failed')) {
        throw new Error(`the worker's test browser is ${browser.state}: ${browser.reason ?? 'no reason given'}`);
      }
      if (options.signInTab && browser?.sharedTab?.state === 'failed') throw new Error(`the worker's sign-in tab could not be shared: ${browser.sharedTab.reason ?? 'no reason given'}`);
      const signInTabReady = !options.signInTab || browser?.sharedTab?.state === 'shared';
      if (node.hasBrowserMcp && node.hasExtensionRelay && browser?.state === 'running' && signInTabReady) return node;
      last = `the worker is connected but its test browser is ${browser?.state ?? 'not reported'} (browser automation ${node.hasBrowserMcp ? 'reported' : 'not reported'}, extension relay ${node.hasExtensionRelay ? 'on' : 'off'}${options.signInTab ? `, sign-in tab ${browser?.sharedTab?.state ?? 'not reported'}` : ''})`;
    }
    if (child && !(deps.alive ?? isAlive)(child.pid)) throw new Error('the worker process ended before it was ready (see worker.err in its folder)');
    await wait(500);
  }
  throw new Error(`${last} within ${Math.round(limit / 1000)} seconds`);
}

async function start({ options, paths, copy, write, deps = {} }) {
  const entry = deps.entry ?? path.resolve('dist', 'worker-agent', 'index.js');
  if (!fs.existsSync(paths.cert) || !fs.existsSync(paths.ca)) throw new UsageError('run prepare first, then restart the copy with the same --data');
  if (!fs.existsSync(entry)) throw new UsageError(`${entry} is not built: run npm run build:worker-agent in the copy (a copy's start removes it)`);
  if (lstatOrNull(paths.home)) throw new UsageError(`${paths.home} is already there: run stop first`);
  if (options.claudeStandIn && (deps.platform ?? process.platform) === 'win32') throw new UsageError('--claude-stand-in is not for Windows: use dev-app.js worker-start --claude-stand-in there');
  if (options.testBrowser) {
    if ((deps.platform ?? process.platform) === 'win32') throw new UsageError('this runner starts its test-owned browser on a Mac or Linux computer only; a worker on the Windows PC gets one from dev-app.js worker-start --test-browser');
    if (paths.relaySocket.length > MAX_SOCKET_PATH) throw new UsageError(`the data folder name is too long: the worker's relay socket would be ${paths.relaySocket.length} bytes (limit ${MAX_SOCKET_PATH}). Use a shorter /tmp/aio-lt- name`);
  }
  const host = listenHost(paths);
  if (!await (deps.probe ?? probeVerifiedTls)(options.coordinatorPort, paths.ca, undefined, host)) {
    throw new Error(`nothing on ${host} port ${options.coordinatorPort} answers TLS that the disposable certificate verifies: stop and start the copy with the same --data after prepare`);
  }
  fs.mkdirSync(path.join(paths.home, 'work'), { recursive: true, mode: 0o700 });
  let owner = null;
  try {
    let chromePath = null;
    if (options.testBrowser) {
      chromePath = options.chromePath ?? (deps.installChrome ?? installChromeForTesting)(paths.chromeDir);
      if (typeof chromePath !== 'string' || !path.isAbsolute(chromePath)) throw new Error('no absolute path to a test browser was found');
    }
    const config = buildWorkerConfig(paths, options.coordinatorPort, options.identity, undefined, chromePath, host, options.omitCapabilities, options);
    const offlineFile = options.claudeStandIn ? installClaudeStandIn(paths) : null;
    fs.writeFileSync(paths.config, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
    const token = await issueToken(copy, options.port, config.name);
    const out = fs.openSync(paths.out, 'w', 0o600);
    const err = fs.openSync(paths.err, 'w', 0o600);
    const env = workerEnvironment(paths, token);
    // The worker lists a tool as present only when its PATH finds it, so the stand-in's folder goes first there too.
    if (offlineFile) Object.assign(env, { PATH: `${path.dirname(offlineFile)}${path.delimiter}${env.PATH}`, AIO_OFFLINE_FILE: offlineFile });
    const child = spawn(process.execPath, [...(offlineFile ? ['--require', OFFLINE_PRELOAD] : []), entry, '--config', paths.config], {
      cwd: paths.home, env, detached: true, stdio: ['ignore', out, err],
    });
    child.unref();
    fs.closeSync(out);
    fs.closeSync(err);
    // Recorded before anything else can fail, so a stop always finds the worker.
    owner = { pid: child.pid, nodeId: config.nodeId, startedAt: new Date().toISOString() };
    fs.writeFileSync(paths.owner, `${JSON.stringify(owner)}\n`, { mode: 0o600 });
    const deadline = Date.now() + START_LIMIT_MS;
    let registered = false;
    while (Date.now() < deadline && isAlive(child.pid)) {
      registered = fs.readFileSync(paths.out, 'utf8').includes(REGISTERED_LINE);
      if (registered) break;
      await sleep(500);
    }
    if (!registered) throw new Error('the worker did not register with the copy in time (see worker.err in its folder)');
    const node = await waitForNode({ copy, options, nodeId: config.nodeId, child, deps });
    const stillAdvertised = options.omitCapabilities.filter(name => node.capabilities.includes(name));
    if (stillAdvertised.length) throw new Error(`the copy lists ${stillAdvertised.join(', ')} for the worker although it was told to leave it out: the copy was built before this control existed (restart it and run npm run build:worker-agent)`);
    write(`AIO_DISPOSABLE_WORKER_RECEIPT ${JSON.stringify({
      action: 'start', nodeId: config.nodeId, name: config.name, pid: child.pid, home: paths.home, workspace: config.workingDirectories[0],
      coordinatorUrl: config.coordinatorUrl, verifiedTls: true, codexLoginPolicy: Boolean(options.identity), omittedCapabilities: options.omitCapabilities, capabilities: node.capabilities,
      ...(offlineFile ? { claudeStandIn: true, offlineFile } : {}),
      ...(options.testBrowser ? {
        browserComputer: node.browserComputer, hasBrowserMcp: node.hasBrowserMcp, hasExtensionRelay: node.hasExtensionRelay,
        testBrowser: node.testBrowser, signedIn: false,
      } : {}),
    })}\n`);
    write(`disposable-worker: the worker is connected to the copy over verified TLS${options.testBrowser ? ', with a running test browser that is not signed in to anything' : ''}. Stop it with: disposable-worker.js stop --port ${options.port}\n`);
    return 0;
  } catch (error) {
    write(`disposable-worker: the worker did not start: ${error.message}\n`);
    // Undo what this start made, by the same stop: it kills nothing it cannot prove is its own. The certificates stay for a retry.
    const code = await stop({ options, paths, copy, write, deps, keepTls: true });
    if (code !== 0) write('disposable-worker: clean-up was not confirmed; run stop.\n');
    return 1;
  }
}

async function prepare({ options, paths, copy, write }) {
  writeCertificates(paths, 'openssl', options.tailnetAddress);
  try {
    await saveCopySettings(copy, options.port, paths, options.coordinatorPort, options.tailnetAddress ?? LOOPBACK);
  } catch (error) {
    removeOwned(paths.tlsDir);
    throw error;
  }
  write(`AIO_DISPOSABLE_WORKER_RECEIPT ${JSON.stringify({
    action: 'prepare', tlsDir: paths.tlsDir, ca: paths.ca, coordinatorPort: options.coordinatorPort, ...(options.tailnetAddress ? { tailnetAddress: options.tailnetAddress } : {}),
  })}\n`);
  write('disposable-worker: certificates made and settings saved. Stop and start the copy with the same --data, then run npm run build:worker-agent in it, then start.\n');
  return 0;
}

/**
 * Proves the copy's server answers TLS that this copy's authority verifies for `--tailnet-address`, and prints the authority's
 * public certificate for a worker on another computer to trust. Reads nothing secret and starts nothing.
 */
async function checkLink({ options, paths, write, deps = {} }) {
  if (!fs.existsSync(paths.ca)) throw new UsageError('run prepare --tailnet-address first, then restart the copy with the same --data');
  if (listenHost(paths) !== options.tailnetAddress) {
    throw new UsageError(`the copy was not prepared for ${options.tailnetAddress} (run stop, then prepare --tailnet-address ${options.tailnetAddress})`);
  }
  if (!await (deps.probe ?? probeVerifiedTls)(options.coordinatorPort, paths.ca, undefined, options.tailnetAddress)) {
    write(`disposable-worker: nothing on ${options.tailnetAddress} port ${options.coordinatorPort} answers TLS that the disposable certificate verifies for that address: stop and start the copy with the same --data after prepare\n`);
    return 1;
  }
  write(`AIO_DISPOSABLE_WORKER_RECEIPT ${JSON.stringify({
    action: 'check-link', address: options.tailnetAddress, coordinatorPort: options.coordinatorPort, verifiedTls: true, ca: fs.readFileSync(paths.ca).toString('base64'),
  })}\n`);
  write(`disposable-worker: ${options.tailnetAddress} port ${options.coordinatorPort} answers verified TLS.\n`);
  return 0;
}

async function main(argv, env = process.env, write = text => process.stdout.write(text)) {
  try {
    const options = parse(argv);
    const paths = ownedPaths(env.AIO_DEV_USER_DATA_PATH);
    const copy = require('./dev-app');
    const context = { options, paths, copy, write };
    if (options.action === 'prepare') return await prepare(context);
    if (options.action === 'start') return await start(context);
    if (options.action === 'check-link') return await checkLink(context);
    return await stop(context);
  } catch (error) {
    write(`disposable-worker: ${error.message}\n`);
    return error instanceof UsageError ? 2 : 1;
  }
}

module.exports = {
  parse, ownedPaths, writeCertificates, listenHost, checkLink, probeVerifiedTls, buildWorkerConfig, workerEnvironment, namesOwnConfig, endWorker, endTestBrowser, removeOwned, stop, start, prepare, main,
};

if (require.main === module) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code; });
}
