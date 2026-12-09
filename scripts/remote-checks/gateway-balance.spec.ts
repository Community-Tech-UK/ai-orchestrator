import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const { main, parse, nonLoopbackAddress, browserVars, redact } = require('./gateway-balance.js');

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach(dir => rmSync(dir, { recursive: true, force: true })));

type Row = { id: string; name: string; connected: boolean; hasExtensionRelay: boolean; hasBrowserMcp: boolean; platform: string; extensionRelay?: { testBrowser?: { state: string; reason?: string } } };

/** A copy and its computer, in memory: the page's answers, the processes, and the workers as they connect. */
function world(options: { browserState?: (index: number) => string; alreadyRunning?: { port: number; host: string } | null; noBrowserAutomation?: boolean; platform?: string; stuck?: boolean } = {}) {
  const data = mkdtempSync('/tmp/aio-lt-gw-');
  dirs.push(data, `${data}-gw`);
  const w = {
    data, clock: 0, nodes: [] as Row[], computers: [] as unknown[], running: options.alreadyRunning !== null, settings: {} as Record<string, unknown>, settingsPort: (options.alreadyRunning ?? { port: 4999 }).port, settingsHost: (options.alreadyRunning ?? { host: '127.0.0.1' }).host, pairings: 0,
    commands: new Map<number, string>(), killed: [] as Array<[number, string]>, spawns: [] as Array<{ env: { HOME: string; AIO_WORKER_TOKEN: string }; config: string; stateHadWorker: boolean }>,
    environments: [] as Array<{ pid: number; vars: Record<string, string> }>, copyPids: [] as number[], sent: [] as Array<{ socket: string; request: Record<string, unknown> }>,
    out: '', nextPid: 4000, built: 0, chromeInstalls: 0, revoked: [] as string[],
  };
  const answer = (data: unknown) => ({ success: true, data });
  const deps = {
    env: { AIO_DEV_USER_DATA_PATH: data }, platform: options.platform ?? 'darwin', checkout: join(data, 'checkout'),
    now: () => w.clock, sleep: async (ms: number) => { w.clock += ms; },
    async evaluate(_port: number, expression: string) {
      if (expression.includes('remoteNodeGetServerStatus')) {
        // Like the real copy: the port and host are the settings', whatever is actually bound.
        return answer({ running: w.running, runningConfig: w.running ? { port: w.settingsPort, host: w.settingsHost, namespace: 'ns1' } : null });
      }

      if (expression.includes('remoteNodeIssuePairing')) { w.pairings += 1; return answer({ token: 'PAIRING-SECRET-VALUE', label: 'x' }); }
      if (expression.includes('remoteNodeList')) return answer(w.nodes);
      if (expression.includes('remoteNodeRevokeNode')) {
        const id = /"([0-9a-f-]{36})"/.exec(expression)![1];
        w.revoked.push(id);
        w.nodes = w.nodes.filter(row => row.id !== id);
        return answer({});
      }
      if (expression.includes('getSetting')) return answer(w.computers);
      const named = /setSetting\('(remoteNodes\w+)', (.*?)\); \}\)\(\)/.exec(expression);
      if (named) { w.settings[named[1]!] = JSON.parse(named[2]!.replace(/'/g, '"')); return answer({}); }
      if (expression.includes('setSetting')) {
        w.computers = JSON.parse(/'computers', (\[.*\])\)/.exec(expression)![1]);
        return answer({});
      }
      throw new Error(`unexpected page call: ${expression}`);
    },
    commandOf: (pid: number) => w.commands.get(pid) ?? null,
    kill(pid: number, signal: string) {
      w.killed.push([pid, signal]);
      if (!options.stuck) w.commands.delete(pid);
      return true;
    },
    environmentsOf: () => w.environments,
    runsCopyOf: (pid: number, folder: string) => folder === data && w.copyPids.includes(pid),
    realpath: (folder: string) => (folder.startsWith('/tmp/') ? `/private${folder}` : folder),
    spawnWorker(args: { entry: string; config: string; home: string; log: string; token: string }) {
      const config = JSON.parse(readFileSync(args.config, 'utf8'));
      const state = JSON.parse(readFileSync(join(`${data}-gw`, 'state.json'), 'utf8'));
      w.spawns.push({ env: { HOME: args.home, AIO_WORKER_TOKEN: args.token }, config: args.config, stateHadWorker: state.workers.some((row: { nodeId: string }) => row.nodeId === config.nodeId) });
      const pid = w.nextPid++;
      w.commands.set(pid, `node ${args.entry} --config ${args.config}`);
      const index = w.spawns.length;
      const browserState = options.browserState?.(index) ?? 'running';
      w.nodes.push({
        id: config.nodeId, name: config.name, connected: true, hasExtensionRelay: true, hasBrowserMcp: !options.noBrowserAutomation, platform: 'darwin',
        extensionRelay: { testBrowser: browserState === 'refused' ? { state: 'refused', reason: 'test_browser_must_not_be_stable_chrome' } : { state: browserState } },
      });
      return pid;
    },
    installChrome(folder: string) { w.chromeInstalls += 1; return join(folder, 'chrome-mac', 'Chrome for Testing.app', 'Contents', 'MacOS', 'Chrome for Testing'); },
    buildWorker() { w.built += 1; },
  };
  const write = (text: string) => { w.out += text; };
  const run = (argv: string[], extra: Record<string, unknown> = {}) => main(argv, { env: deps.env, write, deps, ...extra });
  return { w, deps, run };
}

const START = ['start', '--port', '9877', '--coordinator-port', '4999'];
const stateOf = (data: string) => JSON.parse(readFileSync(join(`${data}-gw`, 'state.json'), 'utf8'));

describe('gateway-balance arguments', () => {
  it('refuses the installed coordinator port, a bad count, a relative browser and unknown flags', () => {
    expect(() => parse(['start', '--port', '9877', '--coordinator-port', '4878'])).toThrow(/installed Harness/);
    expect(() => parse([...START, '--count', '1'])).toThrow(/2 to 3/);
    expect(() => parse([...START, '--count', '4'])).toThrow(/2 to 3/);
    expect(() => parse([...START, '--chrome-path', 'chrome'])).toThrow(/absolute/);
    expect(() => parse([...START, '--node', 'x'])).toThrow(/doesn't take/);
    expect(() => parse(['stop'])).toThrow(/debugging port/);
    expect(() => parse(['nothing', '--port', '9877'])).toThrow(/no gateway-balance/);
  });

  it('limits call to a short list of methods and a session id, and pause to a node id', () => {
    const call = ['call', '--port', '9877', '--session', 'abc-1'];
    expect(parse([...call, '--method', 'browser.list_targets']).options.session).toBe('abc-1');
    for (const method of ['browser.fill_credential', 'browser.fill_secret', 'browser.fill_http_auth', 'browser.request_credential_access', 'browser.start_device_login', 'browser.upload_file', 'browser.evaluate']) {
      expect(() => parse([...call, '--method', method])).toThrow(/call --method takes/);
    }
    expect(() => parse(['call', '--port', '9877', '--session', '../x', '--method', 'browser.health'])).toThrow(/instance id/);
    expect(() => parse(['pause', '--port', '9877', '--node', 'windows-pc'])).toThrow(/node id/);
  });

  it('only runs beside a live-test copy', async () => {
    const { run, w } = world();
    expect(await run(['stop', '--port', '9877'], { env: {} })).toBe(2);
    expect(await run(['stop', '--port', '9877'], { env: { AIO_DEV_USER_DATA_PATH: '/Users/someone/Library/Application Support/Harness' } })).toBe(2);
    expect(await run(['stop', '--port', '9877'], { env: { AIO_DEV_USER_DATA_PATH: '/tmp/aio-lt-x/../../etc' } })).toBe(2);
    expect(w.out).toContain('dev-app.js shell');
  });
});

describe('gateway-balance prepare', () => {
  it('saves what the copy needs at launch and says to restart it', async () => {
    const { run, w } = world({ alreadyRunning: null });
    expect(await run(['prepare', '--port', '9877', '--coordinator-port', '4999'])).toBe(0);
    expect(w.settings).toEqual({ remoteNodesServerHost: '127.0.0.1', remoteNodesServerPort: 4999, remoteNodesAutoOffloadBrowser: true, remoteNodesEnabled: true });
    expect(w.out).toMatch(/stop and start the copy again with the same --data/);
  });

  it('refuses the installed coordinator port', async () => {
    const { run, w } = world({ alreadyRunning: null });
    expect(await run(['prepare', '--port', '9877', '--coordinator-port', '4878'])).toBe(2);
    expect(w.settings).toEqual({});
  });
});

describe('gateway-balance start', () => {
  it('starts two workers, each with its own home, a config outside the default home, and the token in the environment only', async () => {
    const { run, w } = world();
    expect(await run(START)).toBe(0);
    expect(w.spawns).toHaveLength(2);
    expect(w.pairings).toBe(2);
    expect(w.chromeInstalls).toBe(1);
    const homes = w.spawns.map(spawn => spawn.env.HOME);
    expect(new Set(homes).size).toBe(2);
    for (const spawn of w.spawns) {
      expect(spawn.env.AIO_WORKER_TOKEN).toBe('PAIRING-SECRET-VALUE');
      expect(spawn.config.startsWith(`${spawn.env.HOME}/cfg/`)).toBe(true);
      expect(spawn.config).not.toContain('/.orchestrator');
      const config = JSON.parse(readFileSync(spawn.config, 'utf8'));
      expect(config).toMatchObject({ coordinatorUrl: 'ws://127.0.0.1:4999', namespace: 'ns1', maxConcurrentInstances: 1, autoUpdate: { enabled: false } });
      expect(config.extensionRelay).toMatchObject({ enabled: true, legacyNameRegistration: false });
      expect(config.extensionRelay.testBrowserPath).toBe(`${w.data}-gw/cft/chrome-mac/Chrome for Testing.app/Contents/MacOS/Chrome for Testing`);
      expect(readFileSync(spawn.config, 'utf8')).not.toContain('PAIRING-SECRET');
    }
    expect(w.out).not.toContain('PAIRING-SECRET');
    expect(JSON.stringify(stateOf(w.data))).not.toContain('PAIRING-SECRET');
    const receipt = JSON.parse(w.out.split('\n').find(line => line.startsWith('AIO_GATEWAY_BALANCE_RECEIPT '))!.slice('AIO_GATEWAY_BALANCE_RECEIPT '.length));
    expect(receipt.workers).toHaveLength(2);
    expect(receipt.workers.every((row: { testBrowser: string }) => row.testBrowser === 'running')).toBe(true);
  });

  it('records each worker in the state file before its process exists', async () => {
    const { run, w } = world();
    await run(START);
    expect(w.spawns.every(spawn => spawn.stateHadWorker)).toBe(true);
    expect(stateOf(w.data).workers.every((row: { pid: number }) => Number.isInteger(row.pid))).toBe(true);
  });

  it('uses a browser it is given and installs none', async () => {
    const { run, w } = world();
    expect(await run([...START, '--chrome-path', '/tmp/aio-chrome/chrome'])).toBe(0);
    expect(w.chromeInstalls).toBe(0);
    expect(JSON.parse(readFileSync(w.spawns[0].config, 'utf8')).extensionRelay.testBrowserPath).toBe('/tmp/aio-chrome/chrome');
  });

  it('builds the worker only when the copy has none', async () => {
    const { run, w } = world();
    await run(START);
    expect(w.built).toBe(1);
  });

  it('refuses Windows and leaves nothing behind', async () => {
    const { run, w } = world({ platform: 'win32' });
    expect(await run(START)).toBe(2);
    expect(w.out).toMatch(/Windows/);
    expect(w.spawns).toHaveLength(0);
    expect(existsSync(`${w.data}-gw`)).toBe(false);
  });

  it('refuses a data folder whose relay socket would be too long', async () => {
    const { run, w } = world();
    const long = `/tmp/aio-lt-${'x'.repeat(60)}`;
    expect(await run(START, { env: { AIO_DEV_USER_DATA_PATH: long } })).toBe(2);
    expect(w.out).toMatch(/too long/);
  });

  it('stops and removes everything when a worker\'s test browser is refused (stable Chrome)', async () => {
    const { run, w } = world({ browserState: index => (index === 2 ? 'refused' : 'running') });
    expect(await run(START)).toBe(1);
    expect(w.out).toContain('test_browser_must_not_be_stable_chrome');
    expect(w.commands.size).toBe(0);
    expect(w.revoked).toHaveLength(2);
    expect(w.nodes).toHaveLength(0);
    expect(existsSync(`${w.data}-gw`)).toBe(false);
  });

  it('gives up after two minutes when a browser never reaches running, and cleans up', async () => {
    const { run, w } = world({ browserState: () => 'starting' });
    expect(await run(START)).toBe(1);
    expect(w.out).toMatch(/within 120 seconds/);
    expect(existsSync(`${w.data}-gw`)).toBe(false);
    expect(w.commands.size).toBe(0);
  });

  it('refuses a copy that is not accepting workers, and says to prepare and restart it', async () => {
    const { run, w } = world({ alreadyRunning: null });
    expect(await run(START)).toBe(1);
    expect(w.out).toMatch(/prepare --port 9877 --coordinator-port 4999/);
    expect(w.spawns).toHaveLength(0);
    expect(existsSync(`${w.data}-gw`)).toBe(false);
  });

  it('refuses a copy whose coordinator runs on another port, and starts nothing', async () => {
    const { run, w } = world({ alreadyRunning: { port: 5123, host: '127.0.0.1' } });
    expect(await run(START)).toBe(1);
    expect(w.out).toMatch(/not 4999/);
    expect(w.spawns).toHaveLength(0);
    expect(existsSync(`${w.data}-gw`)).toBe(false);
  });

  it('joins a coordinator bound to all addresses on the asked port', async () => {
    const { run } = world({ alreadyRunning: { port: 4999, host: '0.0.0.0' } });
    expect(await run(START)).toBe(0);
  });

  it('refuses a worker that connects without reporting browser automation, and cleans up', async () => {
    const { run, w } = world({ noBrowserAutomation: true });
    expect(await run(START)).toBe(1);
    expect(w.out).toMatch(/does not report browser automation/);
    expect(existsSync(`${w.data}-gw`)).toBe(false);
  });

  it('turns browser automation on in each worker config, with its own headless Chrome for Testing and profile', async () => {
    const { run, w } = world();
    await run(START);
    for (const spawn of w.spawns) {
      const config = JSON.parse(readFileSync(spawn.config, 'utf8'));
      expect(config.browserAutomation).toMatchObject({ enabled: true, headless: true, chromePath: config.extensionRelay.testBrowserPath });
      expect(config.browserAutomation.profileDir.startsWith(`${w.data}-gw/`)).toBe(true);
    }
  });

  it('keeps agent sessions off its workers while they exist, and removes its choices (not others\') at stop', async () => {
    const { run, w } = world();
    w.computers = [{ id: 'someone-else', paused: true, sessions: true }];
    await run(START);
    const ours = w.nodes.map(node => node.id);
    expect(w.computers).toEqual([
      { id: 'someone-else', paused: true, sessions: true },
      ...ours.map(id => ({ id, paused: false, sessions: false })),
    ]);
    await run(['stop', '--port', '9877']);
    expect(w.computers).toEqual([{ id: 'someone-else', paused: true, sessions: true }]);
  });

  it('does not start over a runner that is already there, and leaves its state alone', async () => {
    const { run, w } = world();
    await run(START);
    const before = readFileSync(join(`${w.data}-gw`, 'state.json'), 'utf8');
    expect(await run(START)).toBe(2);
    expect(readFileSync(join(`${w.data}-gw`, 'state.json'), 'utf8')).toBe(before);
    expect(w.spawns).toHaveLength(2);
    expect(w.commands.size).toBe(2);
  });
});

describe('gateway-balance stop', () => {
  it('stops its workers, revokes their nodes and deletes the folder, Chrome for Testing included', async () => {
    const { run, w } = world();
    await run(START);
    w.out = '';
    expect(await run(['stop', '--port', '9877'])).toBe(0);
    expect(w.commands.size).toBe(0);
    expect(w.nodes).toHaveLength(0);
    expect(existsSync(`${w.data}-gw`)).toBe(false);
    expect(w.out).toContain('"folderGone":true');
  });

  it('never signals a process whose command line does not name its own config (a reused pid)', async () => {
    const { run, w } = world();
    await run(START);
    const [pid] = [...w.commands.keys()];
    w.commands.set(pid, '/usr/bin/some-other-program --serve');
    expect(await run(['stop', '--port', '9877'])).toBe(0);
    expect(w.killed.find(([killed]) => killed === pid)).toBeUndefined();
    expect(existsSync(`${w.data}-gw`)).toBe(false);
  });

  it('keeps the folder and says so when a worker will not stop', async () => {
    const { run, w } = world({ stuck: true });
    await run(START);
    w.out = '';
    expect(await run(['stop', '--port', '9877'])).toBe(1);
    expect(w.out).toMatch(/could not be confirmed stopped/);
    expect(existsSync(`${w.data}-gw`)).toBe(true);
  });

  it('can be run again after a start that was cut off at any point (state only, nothing running)', async () => {
    const { run, w } = world();
    await run(START);
    for (const pid of [...w.commands.keys()]) w.commands.delete(pid);
    expect(await run(['stop', '--port', '9877'])).toBe(0);
    expect(existsSync(`${w.data}-gw`)).toBe(false);
  });

  it('says there is nothing to stop when there is nothing', async () => {
    const { run, w } = world();
    expect(await run(['stop', '--port', '9877'])).toBe(0);
    expect(w.out).toMatch(/nothing of this runner/);
  });
});

describe('gateway-balance pause and resume', () => {
  it('pauses a node it started, keeps other choices, and resumes it', async () => {
    const { run, w } = world();
    await run(START);
    const [first] = w.nodes;
    w.computers = [{ id: 'someone-else', paused: false, sessions: false }];
    expect(await run(['pause', '--port', '9877', '--node', first.id])).toBe(0);
    expect(w.computers).toEqual([{ id: 'someone-else', paused: false, sessions: false }, { id: first.id, paused: true, sessions: false }]);
    expect(await run(['resume', '--port', '9877', '--node', first.id])).toBe(0);
    expect(w.computers).toEqual([{ id: 'someone-else', paused: false, sessions: false }, { id: first.id, paused: false, sessions: false }]);
  });

  it('leaves a computer it did not start alone', async () => {
    const { run, w } = world();
    await run(START);
    w.computers = [];
    expect(await run(['pause', '--port', '9877', '--node', '11111111-2222-3333-4444-555555555555'])).toBe(1);
    expect(w.computers).toEqual([]);
    expect(w.out).toMatch(/not a node this runner started/);
  });
});

describe('gateway-balance call', () => {
  const socket = (data: string) => `${data}/bg-abc123.sock`;
  const session = (id: string, sock: string, token = 'CAPABILITY-SECRET') => ({
    pid: 7001, vars: { AI_ORCHESTRATOR_BROWSER_GATEWAY_SOCKET: sock, AI_ORCHESTRATOR_BROWSER_INSTANCE_ID: id, AI_ORCHESTRATOR_BROWSER_CAPABILITY_TOKEN: token },
  });
  const CALL = ['call', '--port', '9877', '--session', 'sess-a', '--method', 'browser.find_or_open'];

  it('speaks the gateway as the named session and never shows its capability', async () => {
    const { run, w } = world();
    w.environments = [session('sess-b', socket(w.data), 'OTHER-SECRET'), session('sess-a', socket(w.data))];
    const send = async (sock: string, request: Record<string, unknown>) => {
      w.sent.push({ socket: sock, request });
      return { result: { decision: 'allowed', echoedToken: 'CAPABILITY-SECRET', data: { token: 'abc' } } };
    };
    expect(await run([...CALL, '--payload', '{"url":"http://127.0.0.1:8080/a"}'], { send })).toBe(0);
    expect(w.sent).toHaveLength(1);
    expect(w.sent[0].socket).toBe(socket(w.data));
    expect(w.sent[0].request).toMatchObject({ method: 'browser.find_or_open', params: { instanceId: 'sess-a', capabilityToken: 'CAPABILITY-SECRET', payload: { url: 'http://127.0.0.1:8080/a' } } });
    expect(w.out).toContain('"decision":"allowed"');
    expect(w.out).not.toContain('CAPABILITY-SECRET');
    expect(w.out).not.toContain('"token":"abc"');
  });

  it('matches the instance id exactly, not as a prefix', async () => {
    const { run, w } = world();
    w.environments = [session('sess-a-and-more', socket(w.data))];
    expect(await run(CALL, { send: async () => { throw new Error('must not be called'); } })).toBe(1);
    expect(w.out).toMatch(/no running session/);
  });

  it('refuses a gateway socket that is not this copy\'s own', async () => {
    const { run, w } = world();
    w.environments = [session('sess-a', '/Users/someone/Library/Application Support/Harness/bg-1.sock')];
    expect(await run(CALL, { send: async () => { throw new Error('must not be called'); } })).toBe(1);
    expect(w.out).toMatch(/no running session/);
  });

  it('accepts the real path of the data folder (/private/tmp on a Mac), and refuses a path that climbs out of it', async () => {
    const { run, w } = world();
    w.environments = [session('sess-a', `/private${socket(w.data)}`)];
    expect(await run(CALL, { send: async () => ({ result: { ok: true } }) })).toBe(0);
    w.environments = [session('sess-a', `${w.data}/../other/bg.sock`)];
    expect(await run(CALL, { send: async () => { throw new Error('must not be called'); } })).toBe(1);
  });

  it('accepts the gateway\'s temp-folder socket only when its process id is this copy\'s own process', async () => {
    const { run, w } = world();
    const send = async () => ({ result: { ok: true } });
    w.copyPids = [123];
    w.environments = [session('sess-a', '/tmp/aio-bg-123-abcdef012345/bg.sock')];
    expect(await run(CALL, { send })).toBe(0);
    // Another session's or another copy's process id, or a folder name that is not the gateway's, is refused.
    for (const other of ['/tmp/aio-bg-999-abcdef012345/bg.sock', '/tmp/aio-bg-123-abcdef/bg.sock', '/tmp/aio-bg-123-abcdef012345/other.sock', '/tmp/aio-bg-abc-abcdef012345/bg.sock']) {
      w.environments = [session('sess-a', other)];
      expect(await run(CALL, { send: async () => { throw new Error('must not be called'); } })).toBe(1);
    }
  });

  it('refuses a page that is not on this computer\'s loopback, however it is nested', async () => {
    const { run, w } = world();
    w.environments = [session('sess-a', socket(w.data))];
    const send = async () => { throw new Error('must not be called'); };
    expect(await run([...CALL, '--payload', '{"url":"https://accounts.example.com/login"}'], { send })).toBe(1);
    expect(await run([...CALL, '--payload', '{"steps":[{"url":"https://evil.test"}]}'], { send })).toBe(1);
    expect(await run([...CALL, '--payload', '{"url":"http://127.0.0.1.evil.test/"}'], { send })).toBe(1);
    expect(await run([...CALL, '--payload', '{"url":"file:///etc/passwd"}'], { send })).toBe(1);
    expect(w.out).toMatch(/only opens loopback pages/);
  });
});

describe('gateway-balance helpers', () => {
  it('knows loopback addresses and nothing else', () => {
    expect(nonLoopbackAddress({ url: 'http://localhost:3000/x', title: 'not an address' })).toBeNull();
    expect(nonLoopbackAddress({ a: ['http://[::1]:1/'] })).toBeNull();
    expect(nonLoopbackAddress({ url: 'http://example.com' })).toBe('http://example.com');
  });

  it('reads the three gateway values out of a process listing line', () => {
    const line = '4242 /usr/bin/aio-mcp browser PATH=/usr/bin AI_ORCHESTRATOR_BROWSER_GATEWAY_SOCKET=/tmp/aio-lt-x/bg-1.sock AI_ORCHESTRATOR_BROWSER_INSTANCE_ID=abc AI_ORCHESTRATOR_BROWSER_CAPABILITY_TOKEN=tok HOME=/Users/x';
    expect(browserVars(line)).toEqual({
      AI_ORCHESTRATOR_BROWSER_GATEWAY_SOCKET: '/tmp/aio-lt-x/bg-1.sock', AI_ORCHESTRATOR_BROWSER_INSTANCE_ID: 'abc', AI_ORCHESTRATOR_BROWSER_CAPABILITY_TOKEN: 'tok',
    });
  });

  it('redacts tokens wherever they appear in text', () => {
    expect(redact('AI_ORCHESTRATOR_BROWSER_CAPABILITY_TOKEN=abc AIO_WORKER_TOKEN=def {"capabilityToken":"ghi","ok":1}')).not.toMatch(/abc|def|ghi/);
  });
});
