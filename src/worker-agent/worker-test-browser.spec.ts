import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { spawn } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_WORKER_HOME, workerRelayHostName, workerTestBrowserNativeMessagingDir, workerTestBrowserProfileDir, workerTestBrowserRelayHostName, workerTestBrowserRoot } from './worker-home';
import { WorkerTestBrowser, testBrowserRefusal } from './worker-test-browser';
import type { TestBrowserCdpConnection } from './worker-test-browser-cdp';

class FakeChild extends EventEmitter {
  stdio = [null, null, null, new PassThrough(), new PassThrough()];
  constructor(public pid: number | undefined) { super(); }
}

const quiet = { info: () => undefined, warn: () => undefined };
let scratch: string;
let home: string;
let browser: string;
let extension: string;

beforeEach(() => {
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'test-browser-'));
  home = path.join(scratch, 'worker-home');
  fs.mkdirSync(home);
  browser = path.join(scratch, 'Chrome for Testing');
  fs.writeFileSync(browser, '');
  extension = path.join(scratch, 'extension');
  fs.mkdirSync(extension);
  fs.writeFileSync(path.join(extension, 'manifest.json'), JSON.stringify({ key: 'AAAA' }));
});
afterEach(() => fs.rmSync(scratch, { recursive: true, force: true }));

function harness(overrides: Partial<ConstructorParameters<typeof WorkerTestBrowser>[0]> = {}) {
  const spawned: { exe: string; args: string[]; stdio?: unknown }[] = [];
  const signals: { pid: number; signal: NodeJS.Signals | 0 }[] = [];
  const alive = new Set<number>();
  let child: FakeChild | undefined;
  const instance = new WorkerTestBrowser({
    home,
    executablePath: browser,
    extensionFolder: extension,
    platform: 'darwin',
    spawnProcess: ((exe: string, args: string[], spawnOptions?: { stdio?: unknown }) => {
      spawned.push({ exe, args, stdio: spawnOptions?.stdio });
      child = new FakeChild(4321);
      alive.add(4321);
      return child;
    }) as unknown as typeof spawn,
    commandLineOf: (pid) => (alive.has(pid) ? `${browser} --user-data-dir=${workerTestBrowserProfileDir(home)}` : undefined),
    signal: (pid, signal) => {
      signals.push({ pid, signal });
      const target = Math.abs(pid);
      if (signal === 0) {
        if (!alive.has(target)) throw new Error('ESRCH');
        return;
      }
      if (pid < 0 || signal === 'SIGKILL') alive.delete(target);
    },
    sleep: async () => undefined,
    logger: quiet,
    now: () => 1_000,
    ...overrides,
  });
  return { instance, spawned, signals, alive, child: () => child };
}

describe('testBrowserRefusal', () => {
  const base = () => ({ home, executablePath: browser, extensionFolder: extension });
  it('accepts a disposable home, a real Chrome for Testing path and an extension folder', () => {
    expect(testBrowserRefusal(base())).toBeUndefined();
  });
  it('refuses the default worker home', () => {
    expect(testBrowserRefusal({ ...base(), home: DEFAULT_WORKER_HOME })).toBe('test_browser_needs_disposable_home');
  });
  it('refuses a relative path, a missing file and a missing extension folder', () => {
    expect(testBrowserRefusal({ ...base(), executablePath: 'chrome' })).toBe('test_browser_path_not_absolute');
    expect(testBrowserRefusal({ ...base(), executablePath: path.join(scratch, 'absent') })).toBe('test_browser_executable_missing');
    expect(testBrowserRefusal({ ...base(), extensionFolder: '' })).toBe('test_browser_no_extension_folder');
  });
  it('refuses stable Google Chrome but not Chrome for Testing', () => {
    for (const exe of [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable',
    ]) {
      expect(testBrowserRefusal({ ...base(), executablePath: exe })).toBe('test_browser_must_not_be_stable_chrome');
    }
    for (const exe of ['/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary', '/opt/google/chrome/chrome', '/usr/bin/google-chrome-beta']) {
      expect(testBrowserRefusal({ ...base(), executablePath: exe })).toBe('test_browser_must_not_be_stable_chrome');
    }
    expect(testBrowserRefusal({ ...base(), executablePath: '/Applications/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing' }))
      .not.toBe('test_browser_must_not_be_stable_chrome');
  });
});

describe('WorkerTestBrowser summary and manifest folder', () => {
  const relay = { enabled: true, running: true };
  it('adds its state to the relay summary only once it has one', async () => {
    const off = harness({ executablePath: undefined });
    expect(off.instance.addTo(relay)).toEqual(relay);
    expect(off.instance.nativeMessagingDir()).toBeUndefined();
    const refused = harness({ home: DEFAULT_WORKER_HOME });
    await refused.instance.start();
    expect(refused.instance.addTo(relay)).toEqual({ ...relay, testBrowser: { state: 'refused', reason: 'test_browser_needs_disposable_home' } });
    expect(refused.instance.addTo(undefined)).toBeUndefined();
    expect(refused.instance.nativeMessagingDir()).toBeUndefined();
  });
  it('points the relay manifest at the test browser\'s own profile when one is configured', () => {
    expect(harness().instance.nativeMessagingDir()).toBe(path.join(workerTestBrowserProfileDir(home), 'NativeMessagingHosts'));
  });
});

describe('testBrowserRefusal with a symlink', () => {
  it('judges a link by where it leads', () => {
    const stable = path.join(scratch, 'Google Chrome.app', 'Contents', 'MacOS', 'Google Chrome');
    fs.mkdirSync(path.dirname(stable), { recursive: true });
    fs.writeFileSync(stable, '');
    const link = path.join(scratch, 'chrome');
    fs.symlinkSync(stable, link);
    expect(testBrowserRefusal({ home, executablePath: link, extensionFolder: extension })).toBe('test_browser_must_not_be_stable_chrome');
  });
});

describe('workerTestBrowserNativeMessagingDir', () => {
  it('is inside the disposable worker\'s own profile, and absent for the default home', () => {
    expect(workerTestBrowserNativeMessagingDir(home)).toBe(path.join(workerTestBrowserProfileDir(home), 'NativeMessagingHosts'));
    expect(workerTestBrowserNativeMessagingDir(DEFAULT_WORKER_HOME)).toBeUndefined();
  });
});

describe('WorkerTestBrowser', () => {
  it('does nothing and reports nothing when no browser is configured', async () => {
    const { instance, spawned } = harness({ executablePath: undefined });
    await instance.start();
    expect(spawned).toEqual([]);
    expect(instance.getSummary()).toBeUndefined();
  });

  it('touches no files when stopped without ever being started or after a refusal', async () => {
    const root = workerTestBrowserRoot(home);
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(path.join(root, 'keep.txt'), 'x');
    const off = harness({ executablePath: undefined });
    await off.instance.stop();
    const refused = harness({ home: DEFAULT_WORKER_HOME });
    await refused.instance.start();
    await refused.instance.stop();
    expect(fs.existsSync(path.join(root, 'keep.txt'))).toBe(true);
  });

  it('reports a refusal and starts nothing', async () => {
    const { instance, spawned } = harness({ home: DEFAULT_WORKER_HOME });
    await instance.start();
    expect(spawned).toEqual([]);
    expect(instance.getSummary()).toEqual({ state: 'refused', reason: 'test_browser_needs_disposable_home' });
  });

  it('launches headless on its own profile with the extension, and records its owner', async () => {
    const { instance, spawned } = harness();
    await instance.start();
    const profile = workerTestBrowserProfileDir(home);
    expect(spawned).toHaveLength(1);
    expect(spawned[0]!.exe).toBe(browser);
    expect(spawned[0]!.args).toEqual(expect.arrayContaining([
      `--user-data-dir=${profile}`,
      `--load-extension=${extension}`,
      `--disable-extensions-except=${extension}`,
      '--headless=new',
      '--use-mock-keychain',
    ]));
    expect(JSON.parse(fs.readFileSync(path.join(workerTestBrowserRoot(home), 'owner.json'), 'utf8')))
      .toEqual({ pid: 4321, profile, startedAt: 1_000 });
    expect(instance.getSummary()).toEqual({ state: 'running' });
  });

  it('does not start a second browser while one is running', async () => {
    const { instance, spawned } = harness();
    await instance.start();
    await instance.start();
    expect(spawned).toHaveLength(1);
  });

  it('stops the browser\'s process group and deletes everything it owned', async () => {
    const { instance, signals, alive } = harness();
    await instance.start();
    await instance.stop();
    expect(signals[0]).toEqual({ pid: -4321, signal: 'SIGTERM' });
    expect(alive.has(4321)).toBe(false);
    expect(fs.existsSync(workerTestBrowserRoot(home))).toBe(false);
    expect(instance.getSummary()).toEqual({ state: 'stopped' });
    await expect(instance.stop()).resolves.toBeUndefined();
  });

  it('forces a browser that ignores the polite stop', async () => {
    const sent: (NodeJS.Signals | 0)[] = [];
    let dead = false;
    const { instance } = harness({
      signal: (pid, signal) => {
        sent.push(signal);
        if (signal === 'SIGKILL') { dead = true; return; }
        if (dead && signal === 0) throw new Error('ESRCH');
      },
    });
    await instance.start();
    await instance.stop();
    expect(sent[0]).toBe('SIGTERM');
    expect(sent.at(-1)).toBe('SIGKILL');
    expect(dead).toBe(true);
  });

  it('reports a browser that dies right after launch instead of running', async () => {
    const h = harness();
    const starting = h.instance.start();
    await new Promise((resolve) => setImmediate(resolve));
    h.child()!.emit('exit', 1, null);
    await starting;
    expect(h.instance.getSummary()).toEqual({ state: 'failed', reason: 'test_browser_exited:1' });
    await h.instance.stop();
    expect(fs.existsSync(workerTestBrowserRoot(home))).toBe(false);
  });

  it('does not call an ordered stop a failure', async () => {
    const h = harness();
    await h.instance.start();
    const child = h.child()!;
    await h.instance.stop();
    child.emit('exit', 0, 'SIGTERM');
    expect(h.instance.getSummary()).toEqual({ state: 'stopped' });
  });

  it('reports a launch that could not spawn', async () => {
    const h = harness({
      spawnProcess: (() => { const child = new FakeChild(undefined); queueMicrotask(() => child.emit('error', Object.assign(new Error('spawn denied'), { code: 'EACCES' }))); return child; }) as unknown as typeof spawn,
    });
    await h.instance.start();
    await new Promise((resolve) => setImmediate(resolve));
    expect(h.instance.getSummary()).toEqual({ state: 'failed', reason: 'test_browser_spawn_failed:EACCES' });
  });

  describe('a leftover from a worker that was killed', () => {
    function leaveOwner(pid: number, profile = workerTestBrowserProfileDir(home)): void {
      fs.mkdirSync(path.join(profile, 'Default'), { recursive: true });
      fs.mkdirSync(workerTestBrowserRoot(home), { recursive: true });
      fs.writeFileSync(path.join(profile, 'Default', 'Preferences'), '{}');
      fs.writeFileSync(path.join(workerTestBrowserRoot(home), 'owner.json'), JSON.stringify({ pid, profile, startedAt: 1 }));
    }

    it('stops the old browser when its command line still names this profile, and clears its files', async () => {
      const h = harness();
      leaveOwner(999);
      h.alive.add(999);
      await h.instance.start();
      expect(h.signals.some(entry => entry.pid === -999 && entry.signal === 'SIGTERM')).toBe(true);
      expect(h.alive.has(999)).toBe(false);
      expect(fs.existsSync(path.join(workerTestBrowserProfileDir(home), 'Default'))).toBe(false);
      expect(h.instance.getSummary()).toEqual({ state: 'running' });
    });

    it('never signals a reused pid whose command line is something else', async () => {
      const h = harness({ commandLineOf: () => '/usr/bin/some-other-program' });
      leaveOwner(999);
      h.alive.add(999);
      await h.instance.start();
      expect(h.signals.filter(entry => Math.abs(entry.pid) === 999)).toEqual([]);
      expect(h.alive.has(999)).toBe(true);
    });

    it('never signals a pid recorded for a different profile', async () => {
      const h = harness();
      leaveOwner(999, path.join(scratch, 'someone-elses-profile'));
      h.alive.add(999);
      await h.instance.start();
      expect(h.signals.filter(entry => Math.abs(entry.pid) === 999)).toEqual([]);
    });

    it('keeps the native-host folder the relay registration just wrote', async () => {
      const h = harness();
      const manifest = path.join(workerTestBrowserProfileDir(home), 'NativeMessagingHosts', 'host.json');
      fs.mkdirSync(path.dirname(manifest), { recursive: true });
      fs.writeFileSync(manifest, '{}');
      await h.instance.start();
      expect(fs.existsSync(manifest)).toBe(true);
    });
  });

  describe('the shared sign-in tab', () => {
    const waitForState = async (instance: WorkerTestBrowser, state: string) => {
      for (let i = 0; i < 200 && instance.getSummary()?.sharedTab?.state !== state; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
      expect(instance.getSummary()?.sharedTab?.state).toBe(state);
    };

    it('adds no shared-tab summary field unless the config asks for it', async () => {
      const { instance } = harness();
      await instance.start();
      expect(instance.getSummary()).toEqual({ state: 'running' });
    });

    it('launches with debugging pipes (never a port), shares in the background, and reports it in the summary', async () => {
      const h = harness({ sharedTab: true, sharedTabOptions: { sleep: async () => undefined, shareRetryMs: 0, shareDeadlineMs: 0, requestTimeoutMs: 50 } });
      await h.instance.start();
      expect(h.spawned[0]!.args).toContain('--remote-debugging-pipe');
      expect(h.spawned[0]!.args.some((arg) => arg.startsWith('--remote-debugging-port'))).toBe(false);
      expect(h.spawned[0]!.stdio).toEqual(['ignore', 'ignore', 'ignore', 'pipe', 'pipe']);
      // start() does not wait for the share; the fake browser never answers, so it ends in a stable timeout reason.
      expect(h.instance.getSummary()).toEqual({ state: 'running', sharedTab: { state: 'pending' } });
      await waitForState(h.instance, 'failed');
      expect(h.instance.getSummary()?.sharedTab?.reason).toBe('cdp_timeout:Target.createTarget');
      expect(h.instance.addTo({ enabled: true, running: true })?.testBrowser?.sharedTab?.state).toBe('failed');
      await h.instance.stop();
    });

    it('stops the shared-tab step before the browser, and reports it stopped', async () => {
      const h = harness({ sharedTab: true, sharedTabOptions: { sleep: async () => undefined, requestTimeoutMs: 5_000 } });
      await h.instance.start();
      await h.instance.stop();
      expect(h.instance.getSummary()).toEqual({ state: 'stopped', sharedTab: { state: 'stopped' } });
      expect(fs.existsSync(workerTestBrowserRoot(home))).toBe(false);
    });

    it('closes the sign-in server as soon as the browser exits on its own', async () => {
      const h = harness({ sharedTab: true, sharedTabOptions: { sleep: async () => undefined, requestTimeoutMs: 5_000 } });
      await h.instance.start();
      const serverOf = () => (h.instance as unknown as { sharedTab?: { server?: { listening: boolean } } }).sharedTab?.server;
      for (let i = 0; i < 200 && !serverOf()?.listening; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
      const server = serverOf();
      expect(server?.listening).toBe(true);
      h.child()!.emit('exit', 1, null);
      for (let i = 0; i < 200 && server?.listening; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
      expect(server?.listening).toBe(false);
      expect(h.instance.getSummary()?.state).toBe('failed');
      await h.instance.stop();
    });

    it('starts no shared-tab step for a refused browser', async () => {
      const h = harness({ sharedTab: true, home: DEFAULT_WORKER_HOME });
      await h.instance.start();
      expect(h.spawned).toEqual([]);
      expect(h.instance.getSummary()).toEqual({ state: 'refused', reason: 'test_browser_needs_disposable_home' });
    });
  });
});

describe('WorkerTestBrowser control', () => {
  function fakeConnection(send: TestBrowserCdpConnection['send'] = async () => ({ targetInfos: [], success: true }) as never) {
    const connection = { isClosed: false, closed: 0, sent: [] as string[] } as { isClosed: boolean; closed: number; sent: string[] } & TestBrowserCdpConnection;
    connection.send = (async (method: string, ...rest: never[]) => { connection.sent.push(method); return (send as (...a: unknown[]) => unknown)(method, ...rest); }) as TestBrowserCdpConnection['send'];
    connection.onEvent = () => () => undefined;
    connection.close = () => { connection.closed += 1; connection.isClosed = true; };
    return connection;
  }
  const closeTab = { action: 'close_tab' as const, url: 'http://127.0.0.1:9/a' };

  it('opens a private DevTools pipe, and no port, when it launches the browser', async () => {
    const opened: unknown[] = [];
    const spawnOptions: unknown[] = [];
    const { instance, spawned } = harness({
      openCdp: (child) => { opened.push(child); return fakeConnection(); },
      spawnProcess: ((exe: string, args: string[], options: unknown) => {
        spawned.push({ exe, args });
        spawnOptions.push(options);
        return new FakeChild(4321);
      }) as unknown as typeof spawn,
    });
    await instance.start();
    expect(spawned[0]!.args).toContain('--remote-debugging-pipe');
    expect(spawned[0]!.args.some((arg) => arg.startsWith('--remote-debugging-port'))).toBe(false);
    expect(spawnOptions[0]).toMatchObject({ detached: true, stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
    expect(opened).toHaveLength(1);
  });

  it('refuses when no browser was started, and when a refused or stopped one is asked', async () => {
    const off = harness({ executablePath: undefined });
    await expect(off.instance.control(closeTab)).rejects.toMatchObject({ code: 'test_browser_not_running' });
    const refused = harness({ home: DEFAULT_WORKER_HOME });
    await refused.instance.start();
    await expect(refused.instance.control(closeTab)).rejects.toMatchObject({ code: 'test_browser_not_running' });
    const stopped = harness({ openCdp: () => fakeConnection() });
    await stopped.instance.start();
    await stopped.instance.stop();
    await expect(stopped.instance.control(closeTab)).rejects.toMatchObject({ code: 'test_browser_not_running' });
  });

  it('refuses when the browser has no usable pipe', async () => {
    const noPipe = harness({ openCdp: () => undefined });
    await noPipe.instance.start();
    await expect(noPipe.instance.control(closeTab)).rejects.toMatchObject({ code: 'test_browser_control_unavailable' });
    const closedPipe = fakeConnection();
    closedPipe.isClosed = true;
    const dead = harness({ openCdp: () => closedPipe });
    await dead.instance.start();
    await expect(dead.instance.control(closeTab)).rejects.toMatchObject({ code: 'test_browser_control_unavailable' });
  });

  it('runs the action over the pipe, one at a time', async () => {
    let release: (() => void) | undefined;
    const connection = fakeConnection((async (method: string) => {
      if (method === 'Target.getTargets') {
        await new Promise<void>((resolve) => { release = resolve; });
        return { targetInfos: [{ targetId: 't', type: 'page', url: closeTab.url }] };
      }
      return { success: true };
    }) as never);
    const { instance } = harness({ openCdp: () => connection });
    await instance.start();
    const first = instance.control(closeTab);
    await expect(instance.control(closeTab)).rejects.toMatchObject({ code: 'test_browser_control_busy' });
    release?.();
    await expect(first).resolves.toEqual({ action: 'close_tab', closed: true });
    expect(connection.sent).toEqual(['Target.getTargets', 'Target.closeTarget']);
  });

  it('names a timeout or a lost pipe as a refusal, never a raw error', async () => {
    const timeout = harness({ openCdp: () => fakeConnection(async () => { throw new Error('test_browser_command_timeout:Target.getTargets'); }) });
    await timeout.instance.start();
    await expect(timeout.instance.control(closeTab)).rejects.toMatchObject({ code: 'test_browser_control_timeout' });
    const lost = harness({ openCdp: () => fakeConnection(async () => { throw new Error('test_browser_pipe_closed'); }) });
    await lost.instance.start();
    await expect(lost.instance.control(closeTab)).rejects.toMatchObject({ code: 'test_browser_control_unavailable' });
    // A failed action does not leave the control stuck busy.
    await expect(lost.instance.control(closeTab)).rejects.toMatchObject({ code: 'test_browser_control_unavailable' });
  });

  it('closes the pipe when the browser is stopped or exits by itself', async () => {
    const stoppedConnection = fakeConnection();
    const stopped = harness({ openCdp: () => stoppedConnection });
    await stopped.instance.start();
    await stopped.instance.stop();
    expect(stoppedConnection.closed).toBe(1);

    const exitedConnection = fakeConnection();
    const exited = harness({ openCdp: () => exitedConnection });
    await exited.instance.start();
    exited.child()!.emit('exit', 1, null);
    expect(exitedConnection.closed).toBe(1);
    expect(exited.instance.getSummary()).toMatchObject({ state: 'failed' });
  });
});

describe('WorkerTestBrowser on Windows', () => {
  const HOME_BASE = 'com.ai_orchestrator.browser_gateway_relay_home_base';
  const background = (name = HOME_BASE) => `importScripts('a.js');\n\nconst HOME_BASE_RELAY_HOST_NAME = '${name}';\nconst BRIDGE_DEFINITIONS = [\n  { hostName: 'a.local', kind: 'local' },\n  { hostName: HOME_BASE_RELAY_HOST_NAME, kind: 'relay' },\n];\nconst x = 1;\n`;
  const windowsHarness = (overrides: Partial<ConstructorParameters<typeof WorkerTestBrowser>[0]> = {}) => {
    const removed: { hostName: string; dir: string | undefined }[] = [];
    const killed: number[] = [];
    const h = harness({
      platform: 'win32',
      removeRelayHost: (hostName, dir) => { removed.push({ hostName, dir }); },
      killTree: (pid) => { killed.push(pid); h.alive.delete(pid); },
      ...overrides,
    });
    return { ...h, removed, killed };
  };
  beforeEach(() => fs.writeFileSync(path.join(extension, 'background.js'), background()));

  it('has its own relay host name, never one of the real workers\' and different for each home', () => {
    const name = windowsHarness().instance.relayHostName();
    expect(name).toBe(workerTestBrowserRelayHostName(home));
    expect(name).toMatch(/^com\.ai_orchestrator\.browser_gateway_relay_test_[0-9a-f]{12}$/);
    expect(name).not.toBe(workerRelayHostName(home));
    expect(name).not.toBe(workerRelayHostName(DEFAULT_WORKER_HOME));
    expect(workerTestBrowserRelayHostName(path.join(scratch, 'other-home'))).not.toBe(name);
  });

  it('has none off Windows, on the default home or with no browser configured', () => {
    expect(harness().instance.relayHostName()).toBeUndefined();
    expect(windowsHarness({ home: DEFAULT_WORKER_HOME }).instance.relayHostName()).toBeUndefined();
    expect(windowsHarness({ executablePath: undefined }).instance.relayHostName()).toBeUndefined();
  });

  it('loads a private extension copy whose third bridge is the test host, and leaves the source alone', async () => {
    const { instance, spawned } = windowsHarness();
    await instance.start();
    const copy = path.join(workerTestBrowserRoot(home), 'extension');
    expect(instance.getSummary()).toEqual({ state: 'running' });
    expect(spawned[0]!.args).toEqual(expect.arrayContaining([`--load-extension=${copy}`, `--disable-extensions-except=${copy}`]));
    expect(fs.readFileSync(path.join(copy, 'background.js'), 'utf8')).toContain(`const HOME_BASE_RELAY_HOST_NAME = '${workerTestBrowserRelayHostName(home)}';`);
    expect(fs.readFileSync(path.join(copy, 'background.js'), 'utf8')).not.toContain('a.local');
    expect(fs.readFileSync(path.join(copy, 'background.js'), 'utf8')).not.toContain(HOME_BASE);
    expect(fs.readFileSync(path.join(copy, 'manifest.json'), 'utf8')).toBe(fs.readFileSync(path.join(extension, 'manifest.json'), 'utf8'));
    expect(fs.readFileSync(path.join(extension, 'background.js'), 'utf8')).toBe(background());
    await instance.stop();
  });

  it('refuses an extension that has no such bridge, starts nothing, and still removes its own host on stop', async () => {
    fs.writeFileSync(path.join(extension, 'background.js'), 'const OTHER = 1;\n');
    const { instance, spawned, removed } = windowsHarness();
    await instance.start();
    expect(spawned).toEqual([]);
    expect(instance.getSummary()).toEqual({ state: 'refused', reason: 'test_browser_extension_has_no_test_bridge' });
    expect(fs.existsSync(path.join(workerTestBrowserRoot(home), 'extension'))).toBe(false);
    await instance.stop();
    expect(removed).toEqual([{ hostName: workerTestBrowserRelayHostName(home), dir: workerTestBrowserNativeMessagingDir(home) }]);
  });

  it('ends the browser with its whole process tree and removes the host and its folder on stop', async () => {
    const { instance, removed, killed, signals } = windowsHarness();
    await instance.start();
    await instance.stop();
    expect(killed).toEqual([4321]);
    expect(signals.filter((entry) => entry.signal === 'SIGTERM' || entry.signal === 'SIGKILL')).toEqual([]);
    expect(removed).toEqual([{ hostName: workerTestBrowserRelayHostName(home), dir: workerTestBrowserNativeMessagingDir(home) }]);
    expect(fs.existsSync(workerTestBrowserRoot(home))).toBe(false);
    expect(instance.getSummary()).toEqual({ state: 'stopped' });
  });

  it('removes nothing from the registry on the default home or off Windows', async () => {
    const onDefault = windowsHarness({ home: DEFAULT_WORKER_HOME });
    await onDefault.instance.start();
    await onDefault.instance.stop();
    expect(onDefault.removed).toEqual([]);
    const removed: string[] = [];
    const mac = harness({ removeRelayHost: (hostName) => { removed.push(hostName); } });
    await mac.instance.start();
    await mac.instance.stop();
    expect(removed).toEqual([]);
  });

  it('stops an earlier run\'s browser by its own profile, matching the Windows command line without regard to case', async () => {
    const root = workerTestBrowserRoot(home);
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(path.join(root, 'owner.json'), JSON.stringify({ pid: 777, profile: workerTestBrowserProfileDir(home), startedAt: 1 }));
    const { instance, killed, alive } = windowsHarness({
      commandLineOf: (pid) => (alive2.has(pid) ? `"${browser}" --user-data-dir=${workerTestBrowserProfileDir(home).toUpperCase()}` : undefined),
    });
    const alive2 = new Set([777]);
    alive.add(777);
    await instance.start();
    expect(killed).toContain(777);
    await instance.stop();
  });
});
