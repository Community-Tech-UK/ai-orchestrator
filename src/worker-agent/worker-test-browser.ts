import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Readable, Writable } from 'node:stream';
import type { WorkerNodeExtensionRelaySummary, WorkerNodeTestBrowserSummary } from '../shared/types/worker-node.types';
import {
  TestBrowserControlRefusal,
  type TestBrowserControlParams,
  type TestBrowserControlResult,
} from '../main/remote-node/test-browser-control-rpc';
import { removeBrowserExtensionNativeHostRuntime } from '../main/browser-gateway/browser-extension-native-runtime';
import { workerBrowserExtensionFolder } from './browser-extension-folder';
import { copyExtensionWithRelayHostName } from './worker-test-browser-extension';
import { TestBrowserCdp, type TestBrowserCdpConnection } from './worker-test-browser-cdp';
import { runTestBrowserControl } from './worker-test-browser-control';
import { WorkerTestSharedTab, type WorkerTestSharedTabOptions } from './worker-test-browser-shared-tab';
import {
  TestBrowserProbeRefusal,
  type TestBrowserProbeParams,
  type TestBrowserProbeResult,
} from '../main/remote-node/test-browser-probe-rpc';
import { probeUnsharedTab } from './worker-test-browser-probe';
import {
  isDefaultWorkerHome,
  workerTestBrowserNativeMessagingDir,
  workerTestBrowserProfileDir,
  workerTestBrowserRelayHostName,
  workerTestBrowserRoot,
} from './worker-home';

const OWNER_FILE = 'owner.json';
/** The private extension copy a Windows test browser loads (its relay host name is rewritten). */
const EXTENSION_COPY_DIR = 'extension';
const STOP_GRACE_MS = 3_000;
const STOP_POLL_MS = 100;
/** A browser that dies this soon after launch never loaded the extension; report it instead of "running". */
const EARLY_EXIT_WATCH_MS = 1_500;

/** Stable Google Chrome 137+ ignores --load-extension, and it is the operator's own browser. */
const STABLE_CHROME_PATH = /(?:Google Chrome(?: Beta| Dev| Canary)?\.app|[\\/]Google[\\/]Chrome(?: Beta| Dev| SxS)?[\\/]Application[\\/]chrome\.exe|[\\/]opt[\\/]google[\\/]chrome|[\\/]google-chrome(?:-stable|-beta|-unstable)?$)/i;

export interface WorkerTestBrowserOptions {
  /** The worker's home folder (the folder holding its config file). */
  home: string;
  /** From the worker config; undefined means this worker has no test-owned browser. */
  executablePath: string | undefined;
  /** Share a local sign-in page as a tab once the browser is up; ignored unless a browser is configured. */
  sharedTab?: boolean;
  /** Overrides for the shared-tab step; tests only. */
  sharedTabOptions?: Partial<WorkerTestSharedTabOptions>;
  /** The checkout's unpacked extension; defaults to this worker's own, and an empty string means there is none. */
  extensionFolder?: string;
  platform?: NodeJS.Platform;
  spawnProcess?: typeof spawn;
  /** Command line of a process, or undefined when it is gone. */
  commandLineOf?: (pid: number) => string | undefined;
  /** Ends a process and everything it started (Windows has no process groups to signal). */
  killTree?: (pid: number) => void;
  /** Deletes the Windows test host's registry key, manifest and wrapper; replaced in tests. */
  removeRelayHost?: (hostName: string, nativeMessagingDir: string | undefined) => void;
  /** Signals a whole process group (a negative pid) or one process. */
  signal?: (pid: number, signal: NodeJS.Signals | 0) => void;
  sleep?: (ms: number) => Promise<void>;
  earlyExitWatchMs?: number;
  logger?: Pick<Console, 'info' | 'warn'>;
  now?: () => number;
  /** Builds the DevTools connection over the browser's pipe; replaced in tests. */
  openCdp?: (child: ChildProcess) => TestBrowserCdpConnection | undefined;
}

interface OwnerRecord {
  pid: number;
  profile: string;
  startedAt: number;
}

/** Why this worker may not run a test-owned browser, or undefined when it may. Pure so the rules are testable alone. */
export function testBrowserRefusal(options: {
  home: string;
  executablePath: string;
  extensionFolder: string | undefined;
}): string | undefined {
  if (isDefaultWorkerHome(options.home)) return 'test_browser_needs_disposable_home';
  if (!path.isAbsolute(options.executablePath)) return 'test_browser_path_not_absolute';
  if (STABLE_CHROME_PATH.test(options.executablePath)) return 'test_browser_must_not_be_stable_chrome';
  if (!fs.existsSync(options.executablePath)) return 'test_browser_executable_missing';
  // A symlink such as /usr/local/bin/chrome is judged by where it leads.
  if (STABLE_CHROME_PATH.test(fs.realpathSync(options.executablePath))) return 'test_browser_must_not_be_stable_chrome';
  if (!options.extensionFolder) return 'test_browser_no_extension_folder';
  return undefined;
}

/** The real pipe connection, or none when the child has no pipe (a stand-in child in tests). */
function defaultOpenCdp(child: ChildProcess): TestBrowserCdpConnection | undefined {
  const toBrowser = child.stdio?.[3];
  const fromBrowser = child.stdio?.[4];
  return toBrowser && fromBrowser ? new TestBrowserCdp(fromBrowser as Readable, toBrowser as Writable) : undefined;
}

function defaultCommandLineOf(pid: number): string | undefined {
  try {
    if (process.platform === 'win32') {
      const command = `(Get-CimInstance Win32_Process -Filter 'ProcessId=${Math.trunc(pid)}').CommandLine`;
      const output = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).trim();
      return output || undefined;
    }
    const output = execFileSync('ps', ['-ww', '-p', String(pid), '-o', 'command='], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return output || undefined;
  } catch {
    return undefined;
  }
}

function defaultKillTree(pid: number): void {
  try {
    execFileSync('taskkill.exe', ['/PID', String(Math.trunc(pid)), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  } catch {
    // Already gone, or taskkill could not end it: the caller checks whether anything is left.
  }
}

/**
 * A disposable worker's own headless Chrome for Testing carrying the Harness extension, so the worker's browser relay
 * has an extension to talk to without touching any real browser or any real worker's native-host registration.
 *
 * On Windows the registry is machine-wide, so the browser instead loads a private copy of the extension that connects to
 * a host name of this worker's own (`relayHostName`), registered under that name only and removed when the worker stops.
 *
 * Ownership: everything lives in `<home>/test-browser`, with `owner.json` naming the browser's pid and profile. The
 * worker stops the browser and deletes that folder when it shuts down. A worker that was killed leaves a record; the
 * next start signals that pid only when its command line still names this profile (a reused pid never matches), then
 * deletes the folder.
 */
export class WorkerTestBrowser {
  private child: ChildProcess | null = null;
  private cdp: TestBrowserCdpConnection | undefined;
  private controlBusy = false;
  private summary: WorkerNodeTestBrowserSummary | undefined;
  private sharedTab: WorkerTestSharedTab | undefined;
  private stopping = false;
  private probing = false;
  private readonly platform: NodeJS.Platform;
  private readonly spawnProcess: typeof spawn;
  private readonly commandLineOf: (pid: number) => string | undefined;
  private readonly signal: (pid: number, signal: NodeJS.Signals | 0) => void;
  private readonly killTree: (pid: number) => void;
  private readonly removeRelayHost: (hostName: string, nativeMessagingDir: string | undefined) => void;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly earlyExitWatchMs: number;
  private readonly logger: Pick<Console, 'info' | 'warn'>;
  private readonly now: () => number;
  private readonly openCdp: (child: ChildProcess) => TestBrowserCdpConnection | undefined;

  constructor(private readonly options: WorkerTestBrowserOptions) {
    this.platform = options.platform ?? process.platform;
    this.spawnProcess = options.spawnProcess ?? spawn;
    this.commandLineOf = options.commandLineOf ?? defaultCommandLineOf;
    this.signal = options.signal ?? ((pid, signal) => { process.kill(pid, signal); });
    this.killTree = options.killTree ?? defaultKillTree;
    this.removeRelayHost = options.removeRelayHost ?? ((hostName, nativeMessagingDir) => {
      removeBrowserExtensionNativeHostRuntime({
        userDataPath: this.options.home,
        hostName,
        chromeNativeMessagingDir: nativeMessagingDir,
        registerInOS: true,
        allowTemporaryWindowsRegistration: true,
      });
    });
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.earlyExitWatchMs = options.earlyExitWatchMs ?? EARLY_EXIT_WATCH_MS;
    this.logger = options.logger ?? console;
    this.now = options.now ?? Date.now;
    this.openCdp = options.openCdp ?? defaultOpenCdp;
  }

  /** True when the config asks for a test-owned browser at all. */
  isConfigured(): boolean {
    return Boolean(this.options.executablePath);
  }

  getSummary(): WorkerNodeTestBrowserSummary | undefined {
    return this.summary && this.sharedTab ? { ...this.summary, sharedTab: this.sharedTab.getState() } : this.summary;
  }

  /** The relay summary with this browser's state added; unchanged when no test-owned browser is configured. */
  addTo(relay: WorkerNodeExtensionRelaySummary | undefined): WorkerNodeExtensionRelaySummary | undefined {
    const testBrowser = this.getSummary();
    return relay && testBrowser ? { ...relay, testBrowser } : relay;
  }

  /**
   * True when a test-owned browser is asked for in the default (installed) home. That request is refused, and the
   * worker must then leave the relay and every native-host registration of the installed worker alone.
   */
  refusesDefaultHome(): boolean {
    return this.isConfigured() && isDefaultWorkerHome(this.options.home);
  }

  /** Where the relay manifest goes for this browser; undefined (the usual folder) when none is configured. */
  nativeMessagingDir(): string | undefined {
    return this.isConfigured() ? workerTestBrowserNativeMessagingDir(this.options.home) : undefined;
  }

  /**
   * The relay host name this browser's worker must register, on Windows only: there the usual name belongs to the whole
   * computer, so the test browser has one of its own. Undefined elsewhere and for the default home.
   */
  relayHostName(): string | undefined {
    return this.isConfigured() && this.platform === 'win32' && !isDefaultWorkerHome(this.options.home)
      ? workerTestBrowserRelayHostName(this.options.home)
      : undefined;
  }

  async start(): Promise<void> {
    const executablePath = this.options.executablePath;
    if (!executablePath || this.child) return;
    this.stopping = false;
    const sourceExtensionFolder = this.options.extensionFolder ?? workerBrowserExtensionFolder();
    const refusal = testBrowserRefusal({
      home: this.options.home,
      executablePath,
      extensionFolder: sourceExtensionFolder,
    });
    if (refusal) {
      this.logger.warn('[WorkerTestBrowser] Refusing to start a test-owned browser', { reason: refusal });
      this.summary = { state: 'refused', reason: refusal };
      return;
    }
    const root = workerTestBrowserRoot(this.options.home);
    const profile = workerTestBrowserProfileDir(this.options.home);
    try {
      await this.removeLeftover(root);
      if (this.stopping) return;
      // The profile's NativeMessagingHosts folder is written by the relay registration before this runs; keep it.
      fs.mkdirSync(profile, { recursive: true });
      let extensionFolder = sourceExtensionFolder;
      const hostName = this.relayHostName();
      if (hostName && sourceExtensionFolder) {
        extensionFolder = path.join(root, EXTENSION_COPY_DIR);
        const copyRefusal = copyExtensionWithRelayHostName(sourceExtensionFolder, extensionFolder, hostName);
        if (copyRefusal) {
          this.logger.warn('[WorkerTestBrowser] Refusing to start a test-owned browser', { reason: copyRefusal });
          this.summary = { state: 'refused', reason: copyRefusal };
          return;
        }
      }
      const child = this.spawnProcess(executablePath, [
        `--user-data-dir=${profile}`,
        `--load-extension=${extensionFolder}`,
        `--disable-extensions-except=${extensionFolder}`,
        '--headless=new',
        '--no-first-run',
        '--no-default-browser-check',
        '--use-mock-keychain',
        '--password-store=basic',
        // A private DevTools pipe (fds 3 and 4), never a port: only this worker can drive the browser. The control
        // action, the unshared-tab probe and the shared-tab step all use it.
        '--remote-debugging-pipe',
        'about:blank',
      ], { detached: true, windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
      this.child = child;
      this.cdp = this.openCdp(child);
      child.once('error', (error) => this.onGone(child, `test_browser_spawn_failed:${(error as NodeJS.ErrnoException).code ?? 'error'}`));
      child.once('exit', (code, signal) => this.onGone(child, `test_browser_exited:${signal ?? code}`));
      if (typeof child.pid !== 'number') {
        // `error` fires next and records the reason; nothing to own yet.
        return;
      }
      const owner: OwnerRecord = { pid: child.pid, profile, startedAt: this.now() };
      fs.writeFileSync(path.join(root, OWNER_FILE), `${JSON.stringify(owner)}\n`);
      this.summary = { state: 'running' };
      this.logger.info('[WorkerTestBrowser] Test-owned browser started');
      await this.sleep(this.earlyExitWatchMs);
      this.startSharedTab(child, extensionFolder);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? 'error';
      this.logger.warn('[WorkerTestBrowser] Could not start the test-owned browser', { error: error instanceof Error ? error.message : String(error) });
      this.summary = { state: 'failed', reason: `test_browser_start_failed:${code}` };
      await this.stop();
    }
  }

  /**
   * Opens `params.url` in a NEW tab of this browser, which no Browser Gateway session shares, and reports what Chrome
   * and the extension recorded about it. One probe at a time; the tab is always closed.
   */
  async probeUnsharedTab(params: TestBrowserProbeParams): Promise<TestBrowserProbeResult> {
    if (!this.child || this.summary?.state !== 'running') {
      throw new TestBrowserProbeRefusal('test_browser_not_running', 'This worker has no running test-owned browser');
    }
    const cdp = this.cdp;
    if (!cdp || cdp.isClosed) {
      throw new TestBrowserProbeRefusal('test_browser_devtools_unavailable', 'The test-owned browser has no open DevTools pipe');
    }
    if (this.probing) throw new TestBrowserProbeRefusal('test_browser_probe_busy', 'A probe is already running on this worker');
    this.probing = true;
    try {
      return await probeUnsharedTab(params, { cdp, sleep: this.sleep, now: this.now });
    } finally {
      this.probing = false;
    }
  }

  /**
   * Closes a page or stops the extension's service worker in this worker's own browser, for a live-test copy's
   * capability probes. Refused unless this worker started the browser and its private DevTools pipe is still open.
   */
  async control(params: TestBrowserControlParams): Promise<TestBrowserControlResult> {
    if (this.summary?.state !== 'running' || !this.child) throw new TestBrowserControlRefusal('test_browser_not_running');
    const cdp = this.cdp;
    if (!cdp || cdp.isClosed) throw new TestBrowserControlRefusal('test_browser_control_unavailable');
    if (this.controlBusy) throw new TestBrowserControlRefusal('test_browser_control_busy');
    this.controlBusy = true;
    try {
      return await runTestBrowserControl(cdp, params);
    } catch (error) {
      if (error instanceof TestBrowserControlRefusal) throw error;
      const message = error instanceof Error ? error.message : String(error);
      throw new TestBrowserControlRefusal(message.startsWith('test_browser_command_timeout')
        ? 'test_browser_control_timeout'
        : 'test_browser_control_unavailable');
    } finally {
      this.controlBusy = false;
    }
  }

  private closeCdp(): void {
    this.cdp?.close();
    this.cdp = undefined;
  }

  /** Stops the browser this worker started and deletes everything it owned. Safe to call at any time, more than once. */
  async stop(): Promise<void> {
    this.stopping = true;
    const child = this.child;
    this.child = null;
    await this.sharedTab?.stop();
    this.closeCdp();
    if (child?.pid !== undefined) await this.terminate(child.pid);
    // The Windows test host's registry key is written whenever the relay registers, even when the browser was refused.
    this.removeOwnRelayHost();
    // Without a summary nothing was started or refused here, and a refusal wrote nothing: touch no files (a worker on
    // the default home, or with no test browser configured, must never delete anything).
    if (!this.summary || this.summary.state === 'refused') return;
    fs.rmSync(workerTestBrowserRoot(this.options.home), { recursive: true, force: true });
    if (this.summary.state === 'running') this.summary = { state: 'stopped' };
  }

  private removeOwnRelayHost(): void {
    const hostName = this.relayHostName();
    if (!hostName) return;
    try {
      this.removeRelayHost(hostName, this.nativeMessagingDir());
    } catch (error) {
      this.logger.warn('[WorkerTestBrowser] Could not remove the test browser relay registration', { error: error instanceof Error ? error.message : String(error) });
    }
  }

  /** Starts sharing the local sign-in tab in the background; its outcome is reported in the summary, never thrown. */
  private startSharedTab(child: ChildProcess, extensionFolder: string | undefined): void {
    const toBrowser = child.stdio?.[3];
    const fromBrowser = child.stdio?.[4];
    if (!this.options.sharedTab || !extensionFolder || this.child !== child || !toBrowser || !fromBrowser) return;
    const sharedTab = new WorkerTestSharedTab({ extensionFolder, logger: this.logger, ...this.options.sharedTabOptions });
    this.sharedTab = sharedTab;
    void sharedTab.run(toBrowser as Writable, fromBrowser as Readable);
  }

  private onGone(child: ChildProcess, reason: string): void {
    if (this.child !== child) return;
    this.child = null;
    this.closeCdp();
    if (this.stopping) return;
    this.logger.warn('[WorkerTestBrowser] The test-owned browser is gone', { reason });
    this.summary = { state: 'failed', reason };
    // Nothing is left to share to, so release the loopback sign-in server now rather than when the worker stops.
    void this.sharedTab?.stop();
  }

  /** Removes what a worker that was killed left behind. Never signals a process this profile does not own. */
  private async removeLeftover(root: string): Promise<void> {
    const profile = workerTestBrowserProfileDir(this.options.home);
    let owner: OwnerRecord | undefined;
    try {
      owner = JSON.parse(fs.readFileSync(path.join(root, OWNER_FILE), 'utf8')) as OwnerRecord;
    } catch {
      owner = undefined;
    }
    if (owner && Number.isInteger(owner.pid) && owner.pid > 1 && owner.profile === profile) {
      const command = this.commandLineOf(owner.pid);
      const wanted = `--user-data-dir=${profile}`;
      if (this.platform === 'win32' ? command?.toLowerCase().includes(wanted.toLowerCase()) : command?.includes(wanted)) {
        this.logger.warn('[WorkerTestBrowser] Stopping a test-owned browser left by an earlier worker run');
        await this.terminate(owner.pid);
      }
    }
    // Keep the native-host folder: the relay registration just wrote this run's manifest into it.
    const nativeHosts = path.join(profile, 'NativeMessagingHosts');
    for (const entry of fs.existsSync(root) ? fs.readdirSync(root) : []) {
      const target = path.join(root, entry);
      if (target === profile) {
        for (const inner of fs.readdirSync(profile)) {
          const innerPath = path.join(profile, inner);
          if (innerPath !== nativeHosts) fs.rmSync(innerPath, { recursive: true, force: true });
        }
      } else {
        fs.rmSync(target, { recursive: true, force: true });
      }
    }
  }

  /** Asks the browser's process group to end, then forces it after a short grace. Never touches another pid. */
  private async terminate(pid: number): Promise<void> {
    if (this.platform === 'win32') {
      // No process groups here: end the browser and everything it started, then wait briefly for it to go.
      this.killTree(pid);
      for (let waited = 0; waited < STOP_GRACE_MS && this.isAlive(pid); waited += STOP_POLL_MS) await this.sleep(STOP_POLL_MS);
      return;
    }
    const send = (signal: NodeJS.Signals): boolean => {
      try {
        this.signal(-pid, signal);
        return true;
      } catch {
        try {
          this.signal(pid, signal);
          return true;
        } catch {
          return false;
        }
      }
    };
    if (!send('SIGTERM')) return;
    for (let waited = 0; waited < STOP_GRACE_MS; waited += STOP_POLL_MS) {
      await this.sleep(STOP_POLL_MS);
      if (!this.isAlive(pid)) return;
    }
    send('SIGKILL');
  }

  /** Whether the browser or anything left in its process group is still there. */
  private isAlive(pid: number): boolean {
    for (const target of [-pid, pid]) {
      try {
        this.signal(target, 0);
        return true;
      } catch {
        // Try the next form.
      }
    }
    return false;
  }
}
