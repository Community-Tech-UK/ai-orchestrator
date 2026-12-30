import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { ModuleKind, transpileModule } from 'typescript';
import { describe, expect, it, vi } from 'vitest';

// Execute the real entrypoint while isolating Electron and unrelated services.
// No native window, worker, provider or real user-data directory is opened.
async function start(failure: unknown, critical = true, smokeDirectory: string | null = null, pageFailure?: Error) {
  const events = new Map<string, (...args: unknown[]) => unknown>();
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const showErrorBox = vi.fn();
  const quit = vi.fn();
  // A real start opens the window through openMainWindow (page-load failures go to window recovery); the
  // self-quitting smoke run uses createMainWindow, so a page that does not load fails it.
  const openMainWindow = vi.fn().mockResolvedValue(undefined);
  const createMainWindow = pageFailure ? vi.fn().mockRejectedValue(pageFailure) : vi.fn().mockResolvedValue(undefined);
  const markDesktopUpdatesReady = vi.fn().mockResolvedValue(undefined);
  const step = vi.fn(() => { if (failure) throw failure; });
  const chdir = vi.fn();
  // Each then or catch creates a new promise. Await the end of the entrypoint's chain.
  const chain: Promise<unknown>[] = [];
  class StartupPromise extends Promise<unknown> {
    constructor(executor: ConstructorParameters<typeof Promise>[0]) {
      super(executor);
      chain.push(this);
    }
  }
  const app = {
    isPackaged: false,
    getPath: () => '/unused-startup-fixture',
    setPath: vi.fn(), setName: vi.fn(), getAppPath: () => '/unused-startup-fixture', getVersion: () => '0.0.0-fixture',
    commandLine: { appendSwitch: vi.fn() },
    requestSingleInstanceLock: () => true,
    on: (event: string, fn: (...args: unknown[]) => unknown) => events.set(event, fn),
    whenReady: () => new StartupPromise(resolve => resolve(undefined)),
    quit,
  };
  const modules: Record<string, unknown> = {
    electron: { app, BrowserWindow: { getAllWindows: () => [] }, dialog: { showErrorBox } },
    fs: { mkdirSync: vi.fn(), appendFileSync: vi.fn(), writeFileSync: vi.fn() },
    path: createRequire(import.meta.url)('node:path'),
    './register-aliases': {},
    './window-manager': { WindowManager: class { createMainWindow = createMainWindow; openMainWindow = openMainWindow; } },
    './instance/instance-manager': { InstanceManager: class {} },
    './instance/context-worker-client': { getContextWorkerClient: () => ({ signalAppReady: vi.fn() }) },
    './memory/output-storage': {
      getOutputStorageManager: () => ({ configure: vi.fn() }),
      wireOutputStorage: vi.fn(),
    },
    './core/config/settings-manager': {
      getSettingsManager: () => ({ get: () => 500, on: vi.fn() }),
    },
    './logging/logger': { getLogger: () => logger },
    './providers/provider-adapter-registry': { providerAdapterRegistry: {} },
    './providers/register-built-in-providers': { registerBuiltInProviders: vi.fn() },
    './app/shutdown-forensics': { installShutdownSignalProbes: vi.fn() },
    './app/user-data-path': { resolveHarnessUserDataPath: () => '/unused-startup-fixture' },
    './app/live-test-context': { isHarnessLiveTest: () => false, writeHarnessLiveTestReceipt: vi.fn() },
    './process/harness-shutdown-operations': { createHarnessShutdownOperations: () => ({}) },
    './app/stateless-exec-provider': { createStatelessExecProviderPredicate: vi.fn() },
    './app/initialization-steps': {
      createInitializationSteps: () => [{ name: 'Work controls', critical, fn: step }],
      createWindowAndStartEvidenceMaintenance: async (create: () => Promise<void>, ready: () => void) => {
        await create(); ready();
      },
    },
    './app/startup-smoke-markers': { getStartupSmokeDirectory: () => smokeDirectory },
    './app/build-skew-watcher': { startBuildSkewWatcher: vi.fn() },
    './updates/source-update-runtime': { markDesktopUpdatesReady },
  };
  const source = readFileSync(join(process.cwd(), 'src/main/index.ts'), 'utf8');
  const compiled = transpileModule(source, { compilerOptions: { module: ModuleKind.CommonJS } }).outputText;
  runInNewContext(compiled, {
    require: (name: string) => {
      // Other imports only supply callbacks for shutdown or unused runtime paths.
      if (!(name in modules)) return {};
      return modules[name];
    },
    exports: {}, __dirname: '/unused-startup-fixture',
    process: { platform: 'linux', env: {}, argv: [], on: vi.fn(), chdir },
    setImmediate, Error,
  });
  // Attaching immediately also captures the old unhandled startup rejection.
  let rejected: unknown;
  await chain.at(-1)!.catch((error: unknown) => { rejected = error; });
  await Promise.resolve();
  return { events, logger, showErrorBox, quit, openMainWindow, createMainWindow, markDesktopUpdatesReady, step, rejected, chdir };
}

describe('application initialization failure', () => {
  it('explains critical startup failure before quitting, keeping diagnosis in the log', async () => {
    const failure = Object.assign(new Error('database is locked'), { code: 'SQLITE_BUSY' });
    const result = await start(failure);
    expect(result.showErrorBox).toHaveBeenCalledOnce();
    expect(result.showErrorBox).toHaveBeenCalledWith('Harness could not start', expect.stringContaining('Try opening Harness again'));
    expect(result.showErrorBox.mock.calls.flat().join(' ')).not.toMatch(/SQLITE|database is locked/);
    expect(result.logger.error).toHaveBeenCalledWith('Harness startup failed', failure);
    expect(result.quit).toHaveBeenCalledOnce();
    expect(result.showErrorBox.mock.invocationCallOrder[0]).toBeLessThan(result.quit.mock.invocationCallOrder[0]!);
    expect(result.openMainWindow).not.toHaveBeenCalled();
    expect(result.markDesktopUpdatesReady).not.toHaveBeenCalled();
    expect(result.rejected).toBeUndefined();
  });

  it('continues after a noncritical failure without displaying a fatal error', async () => {
    const result = await start(new Error('optional service failed'), false);
    expect(result.openMainWindow).toHaveBeenCalledOnce();
    expect(result.createMainWindow).not.toHaveBeenCalled();
    expect(result.markDesktopUpdatesReady).toHaveBeenCalledOnce();
    expect(result.openMainWindow.mock.invocationCallOrder[0]).toBeLessThan(result.markDesktopUpdatesReady.mock.invocationCallOrder[0]!);
    expect(result.showErrorBox).not.toHaveBeenCalled();
    expect(result.quit).not.toHaveBeenCalled();
    expect(result.rejected).toBeUndefined();
  });

  it('starts an unpackaged app in its app folder, so dist/ helpers resolve when it is opened from /', async () => {
    const result = await start(undefined);
    expect(result.chdir).toHaveBeenCalledExactlyOnceWith('/unused-startup-fixture');
  });

  it('keeps Harness running when the window cannot be reopened from the Dock', async () => {
    const result = await start(undefined);
    const failure = new Error('window could not be made');
    result.openMainWindow.mockRejectedValueOnce(failure);
    await result.events.get('activate')!();
    expect(result.logger.error).toHaveBeenCalledWith('Could not reopen the window from the Dock', failure);
    expect(result.showErrorBox).not.toHaveBeenCalled();
    expect(result.quit).not.toHaveBeenCalled();
  });

  it('fails the self-quitting smoke run when the page does not load', async () => {
    const failure = new Error('ERR_FILE_NOT_FOUND');
    const result = await start(undefined, true, '/unused-smoke-folder', failure);
    expect(result.createMainWindow).toHaveBeenCalledOnce();
    expect(result.openMainWindow).not.toHaveBeenCalled();
    expect(result.logger.error).toHaveBeenCalledWith('Harness startup failed', failure);
    expect(result.showErrorBox).toHaveBeenCalledOnce();
    expect(result.quit).toHaveBeenCalledOnce();
    expect(result.markDesktopUpdatesReady).not.toHaveBeenCalled();
  });
});
