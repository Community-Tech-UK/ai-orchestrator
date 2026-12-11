/**
 * Main Process Entry Point
 * Initializes the Electron application and all core services
 */

// Must be first — registers @contracts/@sdk/@shared path aliases for Node.js runtime
// eslint-disable-next-line @typescript-eslint/no-require-imports
require('./register-aliases');

import { app, BrowserWindow, dialog } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import { WindowManager } from './window-manager';
import { InstanceManager } from './instance/instance-manager';
import { getContextWorkerClient } from './instance/context-worker-client';
import { getLogger } from './logging/logger';
import {
  getSessionContinuityManagerIfInitialized,
} from './session/session-continuity';
import { getLoadBalancer } from './process/load-balancer';
import { getWorkerNodeRegistry } from './remote-node';
import { stopRemoteServices } from './app/stop-remote-services';
import { teardownAll } from './bootstrap';
import { BaseCliAdapter } from './cli/adapters/base-cli-adapter';
import { runCleanupFunctions } from './util/cleanup-registry';
import { providerAdapterRegistry } from './providers/provider-adapter-registry';
import { registerBuiltInProviders } from './providers/register-built-in-providers';
import { startBuildSkewWatcher } from './app/build-skew-watcher';
import { installShutdownSignalProbes } from './app/shutdown-forensics';
import { createInitializationSteps } from './app/initialization-steps';
import { createStatelessExecProviderPredicate } from './app/stateless-exec-provider';
import { isHarnessLiveTest, writeHarnessLiveTestReceipt } from './app/live-test-context';
import { getStartupSmokeDirectory, STARTUP_SMOKE_READY_MARKER } from './app/startup-smoke-markers';
import { shutdownTracer } from './observability/otel-setup';
import { shutdownMetrics } from './observability/otel-metrics';
import { flushLifecycleTraces } from './observability/lifecycle-trace';
import { getChatServiceIfInitialized } from './chats';
import { getKeepAwakeService } from './app/keep-awake-service';
import { getPlanQueueCoordinator } from './plan-queue/plan-queue-coordinator';
import { stopSpareUsageService } from './spare-usage/spare-usage-service-singleton';
import { shutdownCliSpawnWorkerGateway } from './cli/spawn-worker/cli-spawn-worker-gateway';
import {
  startGracefulQuitFlow,
  toShutdownPhaseAuditSummary,
} from './process/graceful-shutdown';
import {
  createHarnessShutdownOperations,
  type HarnessShutdownOperations,
} from './process/harness-shutdown-operations';
import { CLEANUP_TIMEOUT_MS } from './process/shutdown-timeouts';
import { abortContextEvidenceMaintenance, stopContextEvidenceMaintenance } from './context-evidence/evidence-maintenance-service';
import { createWindowAndStartEvidenceMaintenance } from './app/initialization-steps';
import { markDesktopUpdatesReady } from './updates/source-update-runtime';
import { getOutputStorageManager, wireOutputStorage } from './memory/output-storage';
import { getSettingsManager } from './core/config/settings-manager';

// Register built-in provider adapters once at startup so the instance
// manager (and future consumers) can look them up by ProviderName.
registerBuiltInProviders(providerAdapterRegistry);

// Give the dev build its own identity so it can run alongside the installed
// production app: separate macOS Mach port namespace, separate single-instance
// lock, and a separate userData directory (so the two don't fight over the
// same SQLite session/history files). Must run before requestSingleInstanceLock
// and before any path lookups.
//
// The rebranded product's durable on-disk identity is lowercase "harness".
// Existing AI Orchestrator data is migrated into that directory out-of-band;
// startup should then read the new canonical location directly.
// main-process-entry sets userData before these imports initialize any services.
if (isHarnessLiveTest()) app.setName('Harness (Live Test)');
if (!app.isPackaged) {
  app.setName('Harness (Dev)');
  // Dev helpers (aio-mcp, loop-control) are found under `dist/` relative to the working folder. `npm run dev` starts in
  // the checkout, but an app opened through macOS Launch Services (the test-Mac dev app) starts in `/`, which hid
  // `dist/aio-mcp-cli-sea` and left every scheduled job without its `automation_result` tool (LT-1118).
  process.chdir(app.getAppPath());
}
if (process.platform === 'win32') {
  app.setAppUserModelId('com.ai.orchestrator');
}

const logger = getLogger('App');

interface ShutdownAuditEntry {
  event: string;
  timestamp: number;
  pid: number;
  ppid: number;
  platform: NodeJS.Platform;
  isPackaged: boolean;
  details?: Record<string, unknown>;
}

let shutdownTrigger: Record<string, unknown> | null = null;

function writeShutdownAudit(event: string, details?: Record<string, unknown>): void {
  const entry: ShutdownAuditEntry = {
    event,
    timestamp: Date.now(),
    pid: process.pid,
    ppid: process.ppid,
    platform: process.platform,
    isPackaged: app.isPackaged,
    details,
  };

  try {
    const logsDir = path.join(app.getPath('userData'), 'logs');
    fs.mkdirSync(logsDir, { recursive: true });
    fs.appendFileSync(path.join(logsDir, 'shutdown.ndjson'), `${JSON.stringify(entry)}\n`, 'utf8');
  } catch {
    // Shutdown audit is best-effort; never block quit or startup on logging.
  }
}

// N7: nothing recorded an EXTERNAL kill. A SIGTERM from a supervisor, a Ctrl-C,
// and an OOM kill were indistinguishable after the fact — they left no line at
// all. Registered early so a signal during startup is still captured.
installShutdownSignalProbes({
  write: (record) => writeShutdownAudit('shutdown-signal', { ...record }),
});

function recordShutdownTrigger(source: string, details: Record<string, unknown> = {}): void {
  shutdownTrigger = {
    source,
    ...details,
    observedAt: Date.now(),
  };

  logger.warn('Shutdown trigger observed', shutdownTrigger);
  writeShutdownAudit('shutdown-trigger', shutdownTrigger);
}

class HarnessApp {
  private windowManager: WindowManager;
  private instanceManager: InstanceManager;
  private readonly contextWorkerClient = getContextWorkerClient();
  private shutdownOperations: HarnessShutdownOperations;
  private handlersRegistered = false;

  constructor() {
    this.windowManager = new WindowManager();
    // Explicitly share the context-worker client whose lifecycle HarnessApp
    // signals and shuts down. InstanceManager also defaults to the singleton
    // returned by getContextWorkerClient(); omitting this argument never creates
    // an in-process context owner. InstanceContextManager is the worker-side
    // implementation, not an Electron-main fallback.
    this.instanceManager = new InstanceManager(this.windowManager, this.contextWorkerClient);
    // The stored older messages of a session that still exists are part of the transcript it archives on close.
    wireOutputStorage(getOutputStorageManager(), getSettingsManager(), (instanceId) => this.instanceManager.hasRuntimeInstance(instanceId));
    this.shutdownOperations = createHarnessShutdownOperations({
      shutdownContinuitySync: () => getSessionContinuityManagerIfInitialized()?.shutdown(),
      killActiveProcessesSync: () => {
        this.instanceManager.prepareForShutdown();
        // Sync cleanup signals providers before the async terminate phase.
        try { getPlanQueueCoordinator().shutdown(); } catch { /* best effort */ }
        try { stopSpareUsageService(); } catch { /* best effort */ }
        BaseCliAdapter.killAllActiveProcesses();
      },
      stopRemoteServices,
      terminateInstances: () => {
        this.instanceManager.prepareForShutdown();
        try { getPlanQueueCoordinator().shutdown(); } catch { /* best effort */ }
        try { stopSpareUsageService(); } catch { /* best effort */ }
        return this.instanceManager.terminateAll();
      },
      flushChatTranscripts: async () => {
        await getChatServiceIfInitialized()?.flushTranscript();
      },
      teardownBootstrap: teardownAll,
      flushObservability: async () => {
        await flushLifecycleTraces();
        await shutdownTracer();
        await shutdownMetrics();
      },
      runCleanupRegistry: runCleanupFunctions,
      stopCliSpawnWorker: shutdownCliSpawnWorkerGateway,
      killOrphanedCliProcesses: () => BaseCliAdapter.killAllActiveProcessesGraceful(),
    });
  }

  async initialize(): Promise<void> {
    logger.info('Initializing Harness');

    // Only register once — handlers persist across window recreation
    if (!this.handlersRegistered) {
      const steps = createInitializationSteps({
        instanceManager: this.instanceManager,
        windowManager: this.windowManager,
        isStatelessExecProvider: createStatelessExecProviderPredicate(
          (instanceId) => this.instanceManager.getAdapter(instanceId),
        ),
        getNodeLatencyForInstance: (instanceId) => this.getNodeLatencyForInstance(instanceId),
        syncRemoteNodeMetricsToLoadBalancer: (nodeId) => this.syncRemoteNodeMetricsToLoadBalancer(nodeId),
      });

      for (const step of steps) {
        try {
          logger.info(`Initializing: ${step.name}`);
          await step.fn();
          logger.info(`Initialized: ${step.name}`);
        } catch (error) {
          logger.error(`Failed to initialize: ${step.name}`, error instanceof Error ? error : undefined);
          if (step.critical) {
            throw error;
          }
        }
      }

      this.handlersRegistered = true;
    }

    // Create main window (this loads the renderer which may call IPC)
    const startupSmokeDirectory = getStartupSmokeDirectory({ isPackaged: app.isPackaged, env: process.env });
    await createWindowAndStartEvidenceMaintenance(
      // The self-quitting smoke run must fail when the page does not load; a real start hands that to window recovery.
      () => startupSmokeDirectory ? this.windowManager.createMainWindow() : this.windowManager.openMainWindow(),
      () => {
        this.contextWorkerClient.signalAppReady();
        logger.info('Harness initialized');
        writeHarnessLiveTestReceipt({ pid: process.pid, isPackaged: app.isPackaged, version: app.getVersion(), ready: true });
      },
      Boolean(startupSmokeDirectory),
    );

    await markDesktopUpdatesReady();

    if (startupSmokeDirectory) {
      fs.writeFileSync(
        path.join(startupSmokeDirectory, STARTUP_SMOKE_READY_MARKER),
        'Harness initialized\n',
        'utf8',
      );
      logger.info('Packaged startup smoke completed');
      setImmediate(() => app.quit());
    }
  }

  private getNodeLatencyForInstance(instanceId: string): number | undefined {
    const instance = this.instanceManager.getInstance(instanceId);
    if (!instance || instance.executionLocation.type !== 'remote') {
      return undefined;
    }

    return getWorkerNodeRegistry().getNode(instance.executionLocation.nodeId)?.latencyMs;
  }

  private syncRemoteNodeMetricsToLoadBalancer(nodeId: string): void {
    const loadBalancer = getLoadBalancer();
    const nodeLatencyMs = getWorkerNodeRegistry().getNode(nodeId)?.latencyMs;

    for (const instance of this.instanceManager.getInstancesByNode(nodeId)) {
      loadBalancer.updateMetrics(instance.id, {
        activeTasks: 0,
        contextUsagePercent: instance.contextUsage?.percentage ?? 0,
        memoryPressure: 'normal',
        status: instance.status,
        nodeLatencyMs,
      });
    }
  }

  /**
   * Synchronous best-effort shutdown — guarantees state is saved and processes
   * are signaled even if the async cleanup phase hangs or times out.
   *
   * Inspired by Claude Code's writeSync()-first pattern in gracefulShutdown.ts.
   */
  cleanupSync(): void {
    abortContextEvidenceMaintenance();
    this.contextWorkerClient.beginShutdown();
    this.shutdownOperations.cleanupSync();
  }

  async cleanup(): Promise<void> {
    await stopContextEvidenceMaintenance();
    this.contextWorkerClient.beginShutdown();
    logger.info('Cleaning up');

    const report = await this.shutdownOperations.cleanup();

    const incomplete = report.phases.filter((phase) => phase.status !== 'completed');
    if (incomplete.length > 0) {
      logger.warn('Cleanup completed with incomplete shutdown phases', {
        phases: incomplete.map(toShutdownPhaseAuditSummary),
      });
    }
    await this.contextWorkerClient.shutdown();
    logger.info('Cleanup complete', {
      phaseCount: report.phases.length,
      incompletePhaseCount: incomplete.length,
    });
  }
}

// Prevent macOS Keychain popup for Chromium's encrypted storage.
// Without this, Electron triggers "Harness wants to use your
// confidential information stored in 'Harness Safe Storage'" on launch.
// `use-mock-keychain` is the macOS-specific switch; `password-store=basic` is Linux-only.
if (process.platform === 'darwin') {
  app.commandLine.appendSwitch('use-mock-keychain');
} else if (process.platform === 'linux') {
  app.commandLine.appendSwitch('password-store', 'basic');
}

// Application instance
let orchestratorApp: HarnessApp | null = null;

// Enforce a single running instance.  Without this, macOS Launch Services
// will cheerfully spawn a second full app (each ~4 GB of RAM) when the user
// double-clicks the dock icon while the app is still starting up — you
// end up with two entries in Force Quit and two sets of processes fighting
// over the same session/SQLite files.  If we lose the lock, a prior
// instance is already running — focus its window via 'second-instance' and
// exit this process.
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  recordShutdownTrigger('single-instance-lock-failed', {
    argv: process.argv,
  });
  app.quit();
} else {
  app.on('second-instance', (_event, argv, workingDirectory) => {
    logger.info('Second app instance requested focus', {
      argv,
      workingDirectory,
    });

    const windows = BrowserWindow.getAllWindows();
    const mainWindow = windows[0];
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

// App ready handler
function handleStartupFailure(error: unknown): void {
  logger.error('Harness startup failed', error instanceof Error ? error : undefined);
  recordShutdownTrigger('startup-failed');
  try {
    dialog.showErrorBox(
      'Harness could not start',
      'Harness could not finish starting and will close. Try opening Harness again. ' +
      'If it still will not open, check the application logs for details.',
    );
  } finally {
    // Use the normal shutdown path to stop workers and release database handles.
    app.quit();
  }
}

app.whenReady().then(async () => {
  // Set dock icon on macOS (only in development mode - packaged app uses icon from Info.plist)
  if (process.platform === 'darwin' && app.dock && !app.isPackaged) {
    try {
      const iconPath = path.join(__dirname, '../../build/icon.png');
      app.dock.setIcon(iconPath);
    } catch {
      // Icon not found, ignore - packaged app uses Info.plist icon
    }
  }

  orchestratorApp = new HarnessApp();
  await orchestratorApp.initialize();

  // N6: warn when the running main process is older than `dist/main` on disk.
  // LT-012 shipped three days of stale build with every typecheck green.
  startBuildSkewWatcher();

  // macOS: Re-create window when dock icon is clicked
  app.on('activate', async () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      try {
        await orchestratorApp?.initialize();
      } catch (error) {
        // Harness is already running with its sessions: a window that cannot be reopened must not quit it.
        logger.error('Could not reopen the window from the Dock', error instanceof Error ? error : new Error(String(error)));
      }
    }
  });
}).catch(handleStartupFailure);

// Quit when all windows are closed (except on macOS)
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    recordShutdownTrigger('window-all-closed', {
      windowCount: BrowserWindow.getAllWindows().length,
    });
    app.quit();
  }
});

// Clean up before quit — must await async cleanup before the process exits,
// otherwise in-flight history archiving is silently dropped.
let cleanupDone = false;

app.on('before-quit', (event) => {
  getKeepAwakeService().shutdown();
  if (cleanupDone || !orchestratorApp) return;

  if (!shutdownTrigger) {
    recordShutdownTrigger('electron-before-quit', {
      windowCount: BrowserWindow.getAllWindows().length,
      argv: process.argv,
    });
  }

  writeShutdownAudit('before-quit', {
    cleanupDone,
    shutdownTrigger,
    windowCount: BrowserWindow.getAllWindows().length,
  });

  cleanupDone = true;
  startGracefulQuitFlow({
    cleanupSync: () => orchestratorApp!.cleanupSync(),
    cleanup: () => orchestratorApp!.cleanup(),
    preventDefault: () => event.preventDefault(),
    quit: () => app.quit(),
    exit: (code) => app.exit(code),
    timeoutMs: CLEANUP_TIMEOUT_MS,
    onTimeout: () => {
      logger.warn('Cleanup timed out — forcing quit');
      writeShutdownAudit('cleanup-timeout', { shutdownTrigger });
    },
    onFailure: (error) => {
      logger.error('Cleanup failed', error instanceof Error ? error : undefined);
    },
    onFinished: () => {
      writeShutdownAudit('cleanup-finished', { shutdownTrigger });
    },
  });
});

app.on('will-quit', () => {
  writeShutdownAudit('will-quit', { shutdownTrigger });
});

app.on('quit', (_event, exitCode) => {
  writeShutdownAudit('quit', { exitCode, shutdownTrigger });
});

process.on('exit', (code) => {
  writeShutdownAudit('process-exit', { code, shutdownTrigger });
});

// Handle uncaught exceptions
process.on('uncaughtException', (error) => {
  logger.error('Uncaught exception', error instanceof Error ? error : undefined);
});

process.on('unhandledRejection', (reason) => {
  logger.error('Unhandled rejection', reason instanceof Error ? reason : undefined, { reason: String(reason) });
});
