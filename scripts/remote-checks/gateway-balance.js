#!/usr/bin/env node
'use strict';
/**
 * Two (or three) browser-ready disposable computers for a live-test copy, and a way to call its Browser Gateway as a chosen
 * session, so a check can see browser work shared between computers. Run it on the copy's own computer (a Mac or Linux
 * machine) through the runner's shell, which gives it the copy's data folder in AIO_DEV_USER_DATA_PATH:
 *
 *   node dev-app.js shell --port <p> 'node scripts/remote-checks/gateway-balance.js start --port <p> --coordinator-port <n>'
 *   ... status | pause --node <id> | resume --node <id> | call --session <id> --method browser.list_targets | stop
 *
 * What it owns sits under one folder next to the copy's data (`<data>-gw`): a pinned Chrome for Testing, and for each
 * worker a home, a config, a workspace and a log. `stop` removes it all. It never touches the installed Harness's worker,
 * its home, its browser or its coordinator, and it never reads or prints a token: the worker's pairing token goes to its
 * environment only, and a session's gateway capability is read from that session's own process and used, never shown.
 * Source of the browser it starts: src/worker-agent/worker-test-browser.ts. Steps: docs/plans/livetest-campaign-runbook.md.
 */

const { execFileSync, spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DATA_FOLDER, cdpEvaluate } = require('./dev-app');

/** The installed Harness's own coordinator port. A disposable worker never joins it. */
const INSTALLED_COORDINATOR_PORT = 4878;
const CHROME_VERSION = '159.0.8154.59';
const BROWSERS_PACKAGE = '@puppeteer/browsers@3.3.2';
const MAX_WORKERS = 3;
/** macOS allows 104 bytes in a socket path; the worker's relay socket is the longest path it makes. */
const MAX_SOCKET_PATH = 100;
const RECEIPT_PREFIX = 'AIO_GATEWAY_BALANCE_RECEIPT ';
const READY_WAIT_MS = 120_000;
const POLL_MS = 1_000;
const REVOKE_WAIT_MS = 45_000;
const SETTLE_MS = 5_000;
const INSTALL_LIMIT_MS = 10 * 60_000;
/** What `call` may ask of the gateway: finding, opening and reading loopback pages, and nothing that fills, uploads or signs in. */
const CALL_METHODS = new Set([
  'browser.health', 'browser.list_targets', 'browser.preflight_target', 'browser.find_or_open', 'browser.select_target',
  'browser.navigate', 'browser.snapshot', 'browser.close_tab',
]);
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);
const SESSION_ID = /^[A-Za-z0-9._-]{1,128}$/;
const NODE_ID = /^[0-9a-f-]{36}$/;
const REDACT = /AI_ORCHESTRATOR_BROWSER_CAPABILITY_TOKEN=\S+|AIO_WORKER_TOKEN=\S+|"(?:token|capabilityToken|authToken)"\s*:\s*"[^"]*"/g;

const USAGE = `gateway-balance: disposable browser computers for a live-test copy (run through dev-app.js shell).

  prepare --port <p> --coordinator-port <n>      (then stop and start the copy again with the same --data)
  start --port <p> --coordinator-port <n> [--count 2|3] [--chrome-path <absolute path>]
  status --port <p>
  pause --port <p> --node <id>        resume --port <p> --node <id>
  call --port <p> --session <instance id> --method <browser.method> [--payload '<json>']
  stop --port <p>`;

class UsageError extends Error {}

function parse(argv) {
  const [action, ...rest] = argv;
  if (!action || ['help', '--help', '-h'].includes(action)) return { action: 'help' };
  if (!['prepare', 'start', 'status', 'stop', 'pause', 'resume', 'call'].includes(action)) throw new UsageError(`there is no gateway-balance ${action}`);
  const options = { port: null, coordinatorPort: null, count: 2, chromePath: null, node: null, session: null, method: null, payload: {} };
  const takes = {
    prepare: ['--port', '--coordinator-port'], start: ['--port', '--coordinator-port', '--count', '--chrome-path'],
    status: ['--port'], stop: ['--port'], pause: ['--port', '--node'], resume: ['--port', '--node'],
    call: ['--port', '--session', '--method', '--payload'],
  }[action];
  for (let at = 0; at < rest.length; at += 2) {
    const flag = rest[at];
    const value = rest[at + 1];
    if (!takes.includes(flag)) throw new UsageError(`gateway-balance ${action} doesn't take ${flag}`);
    if (value === undefined) throw new UsageError(`${flag} needs a value`);
    if (flag === '--port') options.port = Number(value);
    else if (flag === '--coordinator-port') options.coordinatorPort = Number(value);
    else if (flag === '--count') options.count = Number(value);
    else if (flag === '--chrome-path') options.chromePath = value;
    else if (flag === '--node') options.node = value;
    else if (flag === '--session') options.session = value;
    else if (flag === '--method') options.method = value;
    else {
      try {
        options.payload = JSON.parse(value);
      } catch {
        throw new UsageError('--payload takes one JSON object');
      }
      if (!options.payload || typeof options.payload !== 'object' || Array.isArray(options.payload)) throw new UsageError('--payload takes one JSON object');
    }
  }
  if (!Number.isInteger(options.port) || options.port < 1024 || options.port > 65535) throw new UsageError('--port takes the copy\'s debugging port, a number from 1024 to 65535');
  if (action === 'start' || action === 'prepare') {
    const { coordinatorPort } = options;
    if (!Number.isInteger(coordinatorPort) || coordinatorPort < 1024 || coordinatorPort > 65535) throw new UsageError('--coordinator-port takes a number from 1024 to 65535');
    if (coordinatorPort === INSTALLED_COORDINATOR_PORT) throw new UsageError(`port ${INSTALLED_COORDINATOR_PORT} is the installed Harness's own`);
    if (action === 'start' && (!Number.isInteger(options.count) || options.count < 2 || options.count > MAX_WORKERS)) throw new UsageError(`--count takes 2 to ${MAX_WORKERS}`);
    if (options.chromePath && !path.isAbsolute(options.chromePath)) throw new UsageError('--chrome-path takes an absolute path');
  }
  if ((action === 'pause' || action === 'resume') && !NODE_ID.test(options.node ?? '')) throw new UsageError(`${action} needs --node <a node id this runner started>`);
  if (action === 'call') {
    if (!SESSION_ID.test(options.session ?? '')) throw new UsageError('call needs --session <the session\'s instance id>');
    if (!CALL_METHODS.has(options.method)) throw new UsageError(`call --method takes one of ${[...CALL_METHODS].join(', ')}`);
  }
  return { action, options };
}

/** The data folder the shell gave this command, or a UsageError: this runner only ever works beside a live-test copy. */
function dataFolder(env) {
  const data = env.AIO_DEV_USER_DATA_PATH;
  if (!data || !DATA_FOLDER.test(data) || data.includes('..')) {
    throw new UsageError('run it through dev-app.js shell, which gives it the copy\'s data folder (under /tmp/aio-lt-) in AIO_DEV_USER_DATA_PATH');
  }
  return data;
}

const layout = (data) => {
  const root = `${data}-gw`;
  return {
    root, state: path.join(root, 'state.json'), chrome: path.join(root, 'cft'),
    worker: index => ({
      home: path.join(root, `n${index}`), configDir: path.join(root, `n${index}`, 'cfg'),
      config: path.join(root, `n${index}`, 'cfg', 'worker-node.json'), work: path.join(root, `n${index}`, 'work'),
      log: path.join(root, `n${index}`, 'out.log'),
    }),
  };
};

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Installs the pinned Chrome for Testing into `folder` (the check's own) and returns its executable's absolute path. */
function installChromeForTesting(folder) {
  const out = execFileSync('npx', ['--yes', BROWSERS_PACKAGE, 'install', `chrome@${CHROME_VERSION}`, '--path', folder], {
    encoding: 'utf8', timeout: INSTALL_LIMIT_MS, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const line = out.split('\n').reverse().find(row => row.startsWith(`chrome@${CHROME_VERSION} `));
  if (!line) throw new Error('the Chrome for Testing install did not name its executable');
  return line.slice(`chrome@${CHROME_VERSION} `.length).trim();
}

/** The real world: files, processes, the copy's page. Tests replace the lot. */
function realDeps(env) {
  return {
    env, platform: process.platform, now: () => Date.now(), sleep, evaluate: cdpEvaluate,
    commandOf(pid) {
      try {
        return execFileSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
      } catch {
        return null;
      }
    },
    kill(pid, signal) {
      try { process.kill(pid, signal); return true; } catch { return false; }
    },
    environmentsOf: () => processEnvironments(),
    runsCopyOf: (pid, data) => processRunsCopyOf(pid, data),
    realpath(folder) {
      try { return fs.realpathSync(folder); } catch { return folder; }
    },
    spawnWorker({ entry, config, home, log, token }) {
      const out = fs.openSync(log, 'a');
      // The environment is built here and holds only what a worker needs: nothing of the copy's own, and the token once.
      const child = spawn(process.execPath, [entry, '--config', config], {
        detached: true, stdio: ['ignore', out, out],
        env: { PATH: process.env.PATH, HOME: home, TMPDIR: os.tmpdir(), AIO_WORKER_TOKEN: token },
      });
      fs.closeSync(out);
      child.unref();
      return child.pid;
    },
    installChrome: installChromeForTesting,
    buildWorker(checkout) {
      execFileSync('npm', ['run', 'build:worker-agent'], { cwd: checkout, stdio: 'ignore', timeout: INSTALL_LIMIT_MS });
    },
    checkout: path.resolve(__dirname, '..', '..'),
  };
}

/**
 * Every process of this user whose environment holds `AI_ORCHESTRATOR_BROWSER_*` values, as `[{ pid, vars }]`. macOS prints
 * a process's environment after its command with `ps eww`; Linux has it in /proc. A process we may not read is skipped.
 */
function processEnvironments() {
  const found = [];
  if (process.platform === 'linux') {
    for (const entry of fs.readdirSync('/proc')) {
      if (!/^\d+$/.test(entry)) continue;
      try {
        const text = fs.readFileSync(`/proc/${entry}/environ`, 'utf8');
        found.push({ pid: Number(entry), vars: browserVars(text.split('\0').join(' ')) });
      } catch { /* not ours, or gone */ }
    }
    return found.filter(row => row.vars.AI_ORCHESTRATOR_BROWSER_INSTANCE_ID);
  }
  const listing = execFileSync('ps', ['eww', '-U', String(process.getuid()), '-o', 'pid=,command='], {
    encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'],
  });
  for (const line of listing.split('\n')) {
    const pid = Number(/^\s*(\d+)\s/.exec(line)?.[1]);
    if (Number.isInteger(pid) && line.includes('AI_ORCHESTRATOR_BROWSER_INSTANCE_ID=')) found.push({ pid, vars: browserVars(line) });
  }
  return found;
}

/**
 * Whether process `pid` was started with `AIO_DEV_USER_DATA_PATH=<data>`: a live-test copy's own main process. The macOS read
 * is the same `ps eww` listing the session lookup uses, so it sees exactly what that sees.
 */
function processRunsCopyOf(pid, data) {
  const wanted = `AIO_DEV_USER_DATA_PATH=${data}`;
  const has = text => text.split(/[\s\0]+/).includes(wanted);
  try {
    if (process.platform === 'linux') return has(fs.readFileSync(`/proc/${pid}/environ`, 'utf8'));
    const listing = execFileSync('ps', ['eww', '-U', String(process.getuid()), '-o', 'pid=,command='], {
      encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'],
    });
    return listing.split('\n').some(line => Number(/^\s*(\d+)\s/.exec(line)?.[1]) === pid && has(line));
  } catch {
    return false;
  }
}

function browserVars(text) {
  const vars = {};
  for (const name of ['GATEWAY_SOCKET', 'INSTANCE_ID', 'CAPABILITY_TOKEN']) {
    const value = new RegExp(`AI_ORCHESTRATOR_BROWSER_${name}=(\\S+)`).exec(text)?.[1];
    if (value) vars[`AI_ORCHESTRATOR_BROWSER_${name}`] = value;
  }
  return vars;
}

const redact = text => String(text).replace(REDACT, match => `${match.split(/[=:]/)[0]}=[redacted]`);

function readState(files) {
  try {
    return JSON.parse(fs.readFileSync(files.state, 'utf8'));
  } catch {
    return null;
  }
}

/** Written before anything it names exists, and replaced whole, so a start cut off at any point leaves a state `stop` can use. */
function writeState(files, state) {
  fs.mkdirSync(files.root, { recursive: true, mode: 0o700 });
  const tmp = `${files.state}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, files.state);
}

/** `evaluate` as an object: the copy's `{ success, data }` answer for an expression that returns one, or a thrown reason. */
async function ask(deps, port, expression) {
  const answer = await deps.evaluate(port, expression);
  if (!answer || answer.success !== true) throw new Error(answer?.error?.message ?? 'the copy refused it');
  return answer.data;
}

const api = (call) => `(async () => { const a = window.electronAPI; if (!a) return { success: false, error: { message: 'the page has no electronAPI' } }; return await ${call}; })()`;

async function serverStatus(deps, port) {
  return ask(deps, port, api('a.remoteNodeGetServerStatus()'));
}

/**
 * The copy's coordinator must already be listening at `coordinatorPort` for workers on this computer, started with the copy:
 * the copy only routes browser work to connected computers when it was launched with remote nodes on, and it reports the
 * port and host it was launched with. `prepare` saves those settings; the copy then needs a restart. `{ namespace }`.
 */
async function ensureCoordinator(deps, port, coordinatorPort) {
  const status = await serverStatus(deps, port);
  const running = status.running ? status.runningConfig : null;
  if (!running) {
    throw new Error(`the copy is not accepting workers. Run prepare --port ${port} --coordinator-port ${coordinatorPort}, then stop and start the copy again with the same --data`);
  }
  if (running.port !== coordinatorPort || !['127.0.0.1', 'localhost', '0.0.0.0'].includes(running.host)) {
    throw new Error(`the copy's coordinator runs on port ${running.port} at ${running.host}, not ${coordinatorPort} on this computer: run prepare with that port and restart the copy, or pass the port it has`);
  }
  return { namespace: running.namespace || 'default' };
}

/** Saves what the copy needs at launch: remote nodes on, loopback only, browser work offloaded to connected computers. */
async function prepare({ options, deps, write }) {
  for (const [key, value] of [
    ['remoteNodesServerHost', "'127.0.0.1'"], ['remoteNodesServerPort', options.coordinatorPort],
    ['remoteNodesAutoOffloadBrowser', 'true'], ['remoteNodesEnabled', 'true'],
  ]) await ask(deps, options.port, api(`a.setSetting('${key}', ${value})`));
  write(`gateway-balance: saved. Now stop and start the copy again with the same --data (dev-app.js stop, then start), then run start --port ${options.port} --coordinator-port ${options.coordinatorPort}.\n`);
  return 0;
}

const listNodes = async (deps, port) => ask(deps, port, api('a.remoteNodeList()'));

/** Stops what the state names, checking each process's command line first. `{ processesGone, browsersGone }`. */
async function stopProcesses(deps, state) {
  let processesGone = true;
  let browsersGone = true;
  for (const worker of state.workers ?? []) {
    if (worker.pid && deps.commandOf(worker.pid)?.includes(worker.config)) {
      deps.kill(worker.pid, 'SIGTERM');
      for (let tries = 0; tries < 10 && deps.commandOf(worker.pid)?.includes(worker.config); tries += 1) await deps.sleep(500);
      if (deps.commandOf(worker.pid)?.includes(worker.config)) {
        deps.kill(worker.pid, 'SIGKILL');
        await deps.sleep(500);
        if (deps.commandOf(worker.pid)?.includes(worker.config)) processesGone = false;
      }
    }
    // The worker stops its own browser. After a kill it may remain, and is ours only while its command line names our profile.
    const profile = path.join(worker.home, 'cfg', 'test-browser', 'profile');
    let owner = null;
    try {
      owner = JSON.parse(fs.readFileSync(path.join(worker.home, 'cfg', 'test-browser', 'owner.json'), 'utf8'));
    } catch { /* no browser was recorded */ }
    const pid = Number(owner?.pid);
    if (Number.isInteger(pid) && pid > 1 && deps.commandOf(pid)?.includes(profile)) {
      deps.kill(pid, 'SIGTERM');
      await deps.sleep(1_000);
      if (deps.commandOf(pid)?.includes(profile)) {
        deps.kill(pid, 'SIGKILL');
        await deps.sleep(500);
        if (deps.commandOf(pid)?.includes(profile)) browsersGone = false;
      }
    }
  }
  return { processesGone, browsersGone };
}

/** Revokes each started node in the copy and waits for it to leave the list. Returns the node ids still listed. */
async function revokeNodes(deps, port, nodeIds) {
  if (!nodeIds.length) return [];
  const ids = JSON.stringify(nodeIds);
  try {
    for (const id of nodeIds) await ask(deps, port, api(`a.remoteNodeRevokeNode(${JSON.stringify(id)})`));
    const until = deps.now() + REVOKE_WAIT_MS;
    for (;;) {
      const listed = await listNodes(deps, port);
      const left = nodeIds.filter(id => listed.some(row => row.id === id));
      if (!left.length || deps.now() >= until) return left;
      await deps.sleep(POLL_MS);
    }
  } catch {
    return JSON.parse(ids);
  }
}

/** The whole undo: processes, nodes, then the folder. Says plainly what could not be confirmed. */
async function teardown(deps, port, files, write) {
  const state = readState(files);
  if (!state && !fs.existsSync(files.root)) {
    write('gateway-balance: nothing of this runner is on this computer for that copy.\n');
    return { clean: true, none: true };
  }
  const gone = state ? await stopProcesses(deps, state) : { processesGone: true, browsersGone: true };
  const nodeIds = (state?.workers ?? []).map(worker => worker.nodeId).filter(Boolean);
  const stillListed = await revokeNodes(deps, port, nodeIds);
  // The Computers choices this runner wrote for its nodes go with them; anyone else's stay.
  if (nodeIds.length) {
    await ask(deps, port, api("a.getSetting('computers')")).then(choices => ask(deps, port, api(
      `a.setSetting('computers', ${JSON.stringify((Array.isArray(choices) ? choices : []).filter(choice => !nodeIds.includes(choice.id)))})`,
    ))).catch(() => write('gateway-balance: the copy\'s Computers choices could not be tidied.\n'));
  }
  const folderSafe = gone.processesGone && gone.browsersGone;
  // A folder under a running browser or worker is left, so nothing keeps writing into a deleted home.
  if (folderSafe) fs.rmSync(files.root, { recursive: true, force: true });
  const folderGone = !fs.existsSync(files.root);
  const clean = folderSafe && folderGone && !stillListed.length;
  if (!gone.processesGone) write('gateway-balance: a worker could not be confirmed stopped; its folder was left.\n');
  if (!gone.browsersGone) write('gateway-balance: a test browser could not be confirmed stopped; its folder was left.\n');
  if (stillListed.length) write(`gateway-balance: ${stillListed.length} node(s) are still listed in the copy; revoke them with electronAPI.remoteNodeRevokeNode.\n`);
  write(`${RECEIPT_PREFIX}${JSON.stringify({ action: 'stop', port, ...gone, nodesRevoked: !stillListed.length, folderGone })}\n`);
  return { clean };
}

async function start({ options, files, deps, write }) {
  if (deps.platform === 'win32') throw new UsageError('this runner starts its test-owned browser on a Mac or Linux computer only; a worker on the Windows PC gets one from dev-app.js worker-start --test-browser');
  const { port, coordinatorPort, count } = options;
  const socketPath = path.join(files.worker(count).configDir, 'browser-gateway', 'extension-relay.sock');
  if (socketPath.length > MAX_SOCKET_PATH) throw new UsageError(`the data folder name is too long: the worker's relay socket would be ${socketPath.length} bytes (limit ${MAX_SOCKET_PATH}). Use a shorter /tmp/aio-lt- name`);
  if (readState(files) || fs.existsSync(files.root)) throw new UsageError('this copy already has disposable browser computers: run stop first');
  const checkoutEntry = path.join(deps.checkout, 'dist', 'worker-agent', 'index.js');
  const state = { version: 1, port, coordinatorPort, startedAt: new Date(deps.now()).toISOString(), chromePath: null, workers: [] };
  writeState(files, state);
  const undo = async (why) => {
    write(`gateway-balance: ${why}\n`);
    await teardown(deps, port, files, write);
    return 1;
  };
  try {
    const { namespace } = await ensureCoordinator(deps, port, coordinatorPort);
    if (!fs.existsSync(checkoutEntry)) {
      write('gateway-balance: building the worker from this copy\'s files\n');
      deps.buildWorker(deps.checkout);
    }
    let chrome = options.chromePath;
    if (!chrome) {
      write(`gateway-balance: fetching Chrome for Testing ${CHROME_VERSION} into the check's own folder\n`);
      chrome = deps.installChrome(files.chrome);
    }
    state.chromePath = chrome;
    writeState(files, state);
    for (let index = 1; index <= count; index += 1) {
      const dirs = files.worker(index);
      fs.mkdirSync(dirs.configDir, { recursive: true, mode: 0o700 });
      fs.mkdirSync(dirs.work, { recursive: true, mode: 0o700 });
      const nodeId = crypto.randomUUID();
      const name = `gw-balance-${path.basename(files.root).slice(-12).replace(/[^A-Za-z0-9]/g, '')}-${index}`;
      fs.writeFileSync(dirs.config, `${JSON.stringify({
        nodeId, name, coordinatorUrl: `ws://127.0.0.1:${coordinatorPort}`, namespace, discoveryEnabled: false,
        maxConcurrentInstances: 1, workingDirectories: [dirs.work], reconnectIntervalMs: 5000, heartbeatIntervalMs: 10000,
        autoUpdate: { enabled: false }, fileTransfer: { enabled: false },
        // Browser automation is what makes the copy count this worker as a browser computer. Its own Chrome is only launched
        // when a session runs on the worker, which none does here, and it would be this Chrome for Testing, headless.
        browserAutomation: { enabled: true, headless: true, chromePath: chrome, profileDir: path.join(dirs.configDir, 'automation-profile') },
        extensionRelay: { enabled: true, legacyNameRegistration: false, testBrowserPath: chrome },
      }, null, 2)}\n`, { mode: 0o600 });
      const worker = { index, home: dirs.home, config: dirs.config, nodeId, name, pid: null };
      state.workers.push(worker);
      writeState(files, state);
      const token = (await ask(deps, port, api(`a.remoteNodeIssuePairing({ label: ${JSON.stringify(name)}, ttlMs: 300000 })`))).token;
      if (typeof token !== 'string' || !token) throw new Error('the copy gave no pairing token');
      worker.pid = deps.spawnWorker({ entry: checkoutEntry, config: dirs.config, home: dirs.home, log: dirs.log, token });
      writeState(files, state);
    }
    const ready = await waitUntilReady(deps, port, state.workers);
    if (ready.failed) return await undo(`${ready.failed}`);
    // No agent session may be placed on these workers: they have no tools or sign-ins, only a browser.
    const choices = await ask(deps, port, api("a.getSetting('computers')"));
    const others = (Array.isArray(choices) ? choices : []).filter(choice => !state.workers.some(worker => worker.nodeId === choice.id));
    await ask(deps, port, api(`a.setSetting('computers', ${JSON.stringify([...others, ...state.workers.map(worker => ({ id: worker.nodeId, paused: false, sessions: false }))])})`));
    write(`gateway-balance: ${count} browser-ready workers are connected to the copy on port ${port}.\n`);
    write(`${RECEIPT_PREFIX}${JSON.stringify({
      action: 'start', port, coordinatorPort, chromeVersion: CHROME_VERSION, startedAt: state.startedAt,
      workers: ready.rows.map(row => ({ nodeId: row.id, name: row.name, platform: row.platform ?? null, testBrowser: row.testBrowser })),
    })}\n`);
    return 0;
  } catch (error) {
    if (error instanceof UsageError) {
      await teardown(deps, port, files, () => {});
      throw error;
    }
    return undo(`could not start: ${redact(error.message)}`);
  }
}

/** Waits until every worker's node shows a running test browser; `{ rows }` or `{ failed }` naming the worker and its reason. */
async function waitUntilReady(deps, port, workers) {
  const until = deps.now() + READY_WAIT_MS;
  let last = 'no node has connected yet';
  for (;;) {
    const listed = await listNodes(deps, port).catch(() => []);
    const rows = [];
    last = null;
    for (const worker of workers) {
      const row = listed.find(entry => entry.id === worker.nodeId);
      const browser = row?.extensionRelay?.testBrowser;
      if (browser?.state === 'refused' || browser?.state === 'failed') return { failed: `${worker.name}'s test browser is ${browser.state}: ${browser.reason ?? 'no reason given'}` };
      if (!row?.connected) last = `${worker.name} has not connected`;
      else if (row.hasBrowserMcp !== true) return { failed: `${worker.name} connected but does not report browser automation (the worker needs a Chrome it can find on this computer to count as a browser computer)` };
      else if (!row.hasExtensionRelay || browser?.state !== 'running') last = `${worker.name} connected but its test browser is ${browser?.state ?? 'not reported'}`;
      else rows.push({ ...row, testBrowser: browser.state });
    }
    if (!last) return { rows };
    if (deps.now() >= until) return { failed: `${last} within ${READY_WAIT_MS / 1000} seconds` };
    await deps.sleep(POLL_MS);
  }
}

async function status({ options, files, deps, write }) {
  const state = readState(files);
  if (!state) {
    write('gateway-balance: no disposable browser computers for that copy.\n');
    return 1;
  }
  const listed = await listNodes(deps, options.port).catch(() => []);
  for (const worker of state.workers) {
    const row = listed.find(entry => entry.id === worker.nodeId);
    const alive = Boolean(worker.pid && deps.commandOf(worker.pid)?.includes(worker.config));
    write(`${worker.name} node ${worker.nodeId}: process ${alive ? 'running' : 'gone'}, ${row?.connected ? 'connected' : 'not connected'}, test browser ${row?.extensionRelay?.testBrowser?.state ?? 'not reported'}\n`);
  }
  return 0;
}

/** Pause or resume a node this runner started, the way the Computers page does: the copy's `computers` setting. */
async function setPaused({ options, files, deps, write }, paused) {
  const state = readState(files);
  if (!state?.workers.some(worker => worker.nodeId === options.node)) {
    write(`gateway-balance: ${options.node} is not a node this runner started for that copy, so it was left alone.\n`);
    return 1;
  }
  const read = await ask(deps, options.port, api("a.getSetting('computers')"));
  const current = Array.isArray(read) ? read : [];
  const next = [...current.filter(choice => choice.id !== options.node), { id: options.node, paused, sessions: current.find(choice => choice.id === options.node)?.sessions ?? false }];
  await ask(deps, options.port, api(`a.setSetting('computers', ${JSON.stringify(next)})`));
  write(`gateway-balance: ${options.node} is ${paused ? 'paused' : 'taking new sessions again'}.\n`);
  return 0;
}

/**
 * The gateway socket, instance id and capability of the session `id`: exact id only, and a socket of this copy's own. That is
 * one inside its data folder (under its real path too: /tmp is /private/tmp on a Mac), or, when the data path is too long for
 * a socket, the gateway's `aio-bg-<pid>-<id>/bg.sock` temp folder, whose pid must be a process started with this copy's data
 * folder, so another copy's or another session's temp socket is never taken.
 */
function sessionCredentials(deps, id, data) {
  const folders = [...new Set([data, deps.realpath(data)])].map(folder => `${folder}/`);
  const temps = [...new Set([os.tmpdir(), '/tmp', '/private/tmp'])].map(folder => `${folder}/aio-bg-`);
  const inCopy = socket => folders.some(prefix => socket.startsWith(prefix));
  const inCopyTemp = (socket) => {
    const prefix = temps.find(folder => socket.startsWith(folder));
    const match = prefix && /^(\d+)-[0-9a-f]{12}\/bg\.sock$/.exec(socket.slice(prefix.length));
    return Boolean(match) && deps.runsCopyOf(Number(match[1]), data);
  };
  const own = deps.environmentsOf().filter(row => row.vars.AI_ORCHESTRATOR_BROWSER_INSTANCE_ID === id).find(row => {
    const socket = row.vars.AI_ORCHESTRATOR_BROWSER_GATEWAY_SOCKET;
    return socket && !socket.includes('..') && row.vars.AI_ORCHESTRATOR_BROWSER_CAPABILITY_TOKEN && (inCopy(socket) || inCopyTemp(socket));
  });
  return own ? own.vars : null;
}

/** Every string in `value` that is a web address must be a loopback one: `call` is for the check's own fixture pages. */
function nonLoopbackAddress(value) {
  for (const item of Array.isArray(value) ? value : value && typeof value === 'object' ? Object.values(value) : [value]) {
    if (typeof item === 'string' && /^[a-z][a-z0-9+.-]*:\/\//i.test(item)) {
      try {
        const url = new URL(item);
        if (!['http:', 'https:'].includes(url.protocol) || !LOOPBACK_HOSTS.has(url.hostname)) return item;
      } catch {
        return item;
      }
    } else if (item && typeof item === 'object') {
      const found = nonLoopbackAddress(item);
      if (found) return found;
    }
  }
  return null;
}

async function call({ options, deps, write, data, send }) {
  const refused = nonLoopbackAddress(options.payload);
  if (refused) {
    write('gateway-balance: call only opens loopback pages (127.0.0.1 or localhost); that address was refused.\n');
    return 1;
  }
  const vars = sessionCredentials(deps, options.session, data);
  if (!vars) {
    write('gateway-balance: no running session of this copy has that instance id with a gateway socket of its own '
      + '(it must be this computer\'s, started by the copy, and its browser tools on).\n');
    return 1;
  }
  const result = await send(vars.AI_ORCHESTRATOR_BROWSER_GATEWAY_SOCKET, {
    jsonrpc: '2.0', id: 1, method: options.method,
    params: {
      instanceId: options.session, capabilityToken: vars.AI_ORCHESTRATOR_BROWSER_CAPABILITY_TOKEN,
      contract: { protocolVersion: 2 }, payload: options.payload,
    },
  });
  // The capability is also blanked wherever it appears as a value: the gateway may echo it under any key.
  write(`${redact(JSON.stringify(result)).split(vars.AI_ORCHESTRATOR_BROWSER_CAPABILITY_TOKEN).join('[redacted]')}\n`);
  return result?.error ? 1 : 0;
}

/** One newline-ended JSON request to the gateway's socket and its one reply line. */
function sendRpc(socketPath, request, timeoutMs = 120_000) {
  const net = require('net');
  return new Promise((resolve, reject) => {
    const socket = net.connect(socketPath);
    let buffer = '';
    const timer = setTimeout(() => { socket.destroy(); reject(new Error('the gateway did not answer in time')); }, timeoutMs);
    socket.on('connect', () => socket.write(`${JSON.stringify(request)}\n`));
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      const end = buffer.indexOf('\n');
      if (end < 0) return;
      clearTimeout(timer);
      socket.end();
      try { resolve(JSON.parse(buffer.slice(0, end))); } catch { reject(new Error('the gateway gave an unreadable answer')); }
    });
    socket.on('error', (error) => { clearTimeout(timer); reject(error); });
  });
}

async function main(argv, {
  env = process.env, write = text => process.stdout.write(text), deps = realDeps(env), send = sendRpc,
} = {}) {
  try {
    const { action, options } = parse(argv);
    if (action === 'help') {
      write(`${USAGE}\n`);
      return 0;
    }
    const data = dataFolder(env);
    const files = layout(data);
    const context = { options, files, deps, write, data, send };
    if (action === 'prepare') return await prepare(context);
    if (action === 'start') return await start(context);
    if (action === 'status') return await status(context);
    if (action === 'pause') return await setPaused(context, true);
    if (action === 'resume') return await setPaused(context, false);
    if (action === 'call') return await call(context);
    return (await teardown(deps, options.port, files, write)).clean ? 0 : 1;
  } catch (error) {
    if (error instanceof UsageError) {
      write(`gateway-balance: ${error.message}\n`);
      return 2;
    }
    write(`gateway-balance: ${redact(error.message)}\n`);
    return 1;
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).then(
    (code) => { process.exitCode = code; },
    (error) => { process.stderr.write(`gateway-balance: ${redact(error.stack || error.message)}\n`); process.exitCode = 1; },
  );
}

module.exports = { main, parse, nonLoopbackAddress, browserVars, redact, CALL_METHODS, processRunsCopyOf, installChromeForTesting };
