import * as fs from 'node:fs';
import {
  BROWSER_EXTENSION_NATIVE_HOST_NAME,
  BROWSER_EXTENSION_RELAY_NATIVE_HOST_NAME,
  assertBrowserExtensionNativeHostManifestWritable,
  browserExtensionNativeHostManifestPath,
  browserExtensionNativeHostPaths,
  inspectForeignBrowserExtensionNativeHost,
  isBrowserExtensionNativeHostManifestOwned,
  prepareBrowserExtensionNativeHostRuntime,
  type BrowserExtensionNativeRuntimeConfig,
  type BrowserExtensionNativeHostCommand,
} from '../main/browser-gateway/browser-extension-native-runtime';
import {
  createWindowsNativeMessagingRegistry,
  type WindowsNativeMessagingRegistration,
  type WindowsNativeMessagingRegistry,
} from '../main/browser-gateway/windows-native-messaging-registry';
import type { WorkerExtensionRelayConfig } from './worker-config';
import type { WorkerNodeExtensionRelaySummary } from '../shared/types/worker-node.types';

const REPAIR_FLAP_WINDOW_MS = 10 * 60_000;
const CONTESTED_REPAIR_THRESHOLD = 3;

type RegistrationSummary = Pick<
  WorkerNodeExtensionRelaySummary,
  'registration' | 'lastRegistrationCheckAt' | 'manifestPath' | 'registrationError'
>;

export interface ExtensionRelayNativeRegistrationOptions {
  userDataPath: string;
  hostName?: string;
  hostCommand: BrowserExtensionNativeHostCommand;
  chromeNativeMessagingDir?: string;
  registry?: WindowsNativeMessagingRegistry;
  /** A disposable worker's own test host, which lives in the temp folder and is removed with the worker. */
  allowTemporaryWindowsRegistration?: boolean;
  logger?: Pick<Console, 'info' | 'warn'>;
  now?: () => number;
}

export interface LegacyExtensionRelayNativeHostOptions {
  userDataPath: string;
  socketPath: string;
  extensionToken: string;
  hostCommand: BrowserExtensionNativeHostCommand;
  /** Test seam; production omits it (default Chrome dir + OS registration). */
  chromeNativeMessagingDir?: string;
  logger?: Pick<Console, 'info' | 'warn'>;
  /**
   * Caller-owned dedupe state. The worker retries registration every cycle;
   * without this, an unresolvable refusal (live foreign owner) logs the same
   * WARN once a minute forever — the windows-pc log spam. Same failure key
   * warns once; a new failure mode or a successful install resets it.
   */
  warnedFailures?: Set<string>;
}

export class ExtensionRelayNativeRegistration {
  private readonly userDataPath: string;
  private readonly hostName: string;
  private readonly hostCommand: BrowserExtensionNativeHostCommand;
  private readonly chromeNativeMessagingDir?: string;
  private readonly registry: WindowsNativeMessagingRegistry;
  private readonly allowTemporaryWindowsRegistration: boolean;
  private readonly logger: Pick<Console, 'info' | 'warn'>;
  private readonly now: () => number;
  private repairTimestamps: number[] = [];
  private warnedContested = false;
  private lastSummary: RegistrationSummary | undefined;

  constructor(options: ExtensionRelayNativeRegistrationOptions) {
    this.userDataPath = options.userDataPath;
    this.hostName = options.hostName ?? BROWSER_EXTENSION_RELAY_NATIVE_HOST_NAME;
    this.hostCommand = options.hostCommand;
    this.chromeNativeMessagingDir = options.chromeNativeMessagingDir;
    this.registry = options.registry ?? createWindowsNativeMessagingRegistry();
    this.allowTemporaryWindowsRegistration = options.allowTemporaryWindowsRegistration === true;
    this.logger = options.logger ?? console;
    this.now = options.now ?? Date.now;
  }

  getLastSummary(): RegistrationSummary | undefined {
    return this.lastSummary;
  }

  checkAndRepair(config: WorkerExtensionRelayConfig): RegistrationSummary {
    const checkedAt = this.now();
    const paths = browserExtensionNativeHostPaths({
      userDataPath: this.userDataPath,
      chromeNativeMessagingDir: this.chromeNativeMessagingDir,
      hostName: this.hostName,
    });
    const base = {
      lastRegistrationCheckAt: checkedAt,
      manifestPath: paths.manifestPath,
    };

    if (!config.enabled || !config.socketPath || !config.extensionToken) {
      this.lastSummary = {
        ...base,
        registration: 'error',
        registrationError: 'extension_relay_not_configured',
      };
      return this.lastSummary;
    }

    try {
      const registered = this.readRegistration();
      if (this.allowTemporaryWindowsRegistration && registered.state === 'unreadable') {
        // Whose entry this is cannot be told, so a disposable test host does not write it; the next check reads again.
        this.lastSummary = {
          ...base,
          registration: 'error',
          registrationError: 'registry_unreadable',
        };
        return this.lastSummary;
      }
      if (
        this.allowTemporaryWindowsRegistration
        && (registered.state === 'other'
          || (registered.state === 'path' && registered.path !== paths.manifestPath))
      ) {
        // A disposable test host's name is unique to its worker home, so a value under that name that is not exactly this
        // worker's own manifest path (case and spacing included) was not written by this worker. Leave it alone rather than
        // registering over it.
        this.warnContested(paths.manifestPath);
        this.lastSummary = {
          ...base,
          registration: 'contested',
          registrationError: 'foreign_registry_key',
        };
        return this.lastSummary;
      }
      const validationError = this.validate(paths, config, registered);
      if (!validationError) {
        this.lastSummary = { ...base, registration: 'ok' };
        return this.lastSummary;
      }
      if (this.foreignManifestOwnerPath(paths)) {
        this.warnContested(paths.manifestPath);
        this.lastSummary = {
          ...base,
          registration: 'contested',
          registrationError: 'foreign_relay_manifest',
        };
        return this.lastSummary;
      }

      prepareBrowserExtensionNativeHostRuntime({
        userDataPath: this.userDataPath,
        socketPath: config.socketPath,
        extensionToken: config.extensionToken,
        hostCommand: this.hostCommand,
        hostName: this.hostName,
        chromeNativeMessagingDir: this.chromeNativeMessagingDir,
        windowsRegistry: this.registry,
        registerInOS: true,
        allowTemporaryWindowsRegistration: this.allowTemporaryWindowsRegistration,
      });

      const registration = this.recordRepair(checkedAt);
      if (registration === 'contested') {
        this.warnContested(paths.manifestPath);
      } else {
        this.logger.info('[WorkerExtensionRelay] Repaired native-host registration', {
          hostName: this.hostName,
          reason: validationError,
          manifestPath: paths.manifestPath,
        });
      }
      this.lastSummary = { ...base, registration };
      return this.lastSummary;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn('[WorkerExtensionRelay] Native-host registration check failed', {
        hostName: this.hostName,
        error: message,
      });
      this.lastSummary = {
        ...base,
        registration: 'error',
        registrationError: message,
      };
      return this.lastSummary;
    }
  }

  private validate(paths: {
    runtimeConfigPath: string;
    wrapperPath: string;
    manifestPath: string;
    nativeDir: string;
  }, config: WorkerExtensionRelayConfig, registered: WindowsNativeMessagingRegistration): string | undefined {
    if (
      process.platform === 'win32'
      && (registered.state !== 'path' || registered.path !== paths.manifestPath)
    ) {
      return 'registry_mismatch';
    }
    if (!fs.existsSync(paths.manifestPath)) {
      return 'manifest_missing';
    }
    let manifest: { name?: unknown; path?: unknown };
    try {
      manifest = JSON.parse(fs.readFileSync(paths.manifestPath, 'utf-8')) as {
        name?: unknown;
        path?: unknown;
      };
    } catch {
      return 'manifest_invalid';
    }
    if (manifest.name !== this.hostName) {
      return 'manifest_name_mismatch';
    }
    if (manifest.path !== paths.wrapperPath) {
      return 'manifest_path_mismatch';
    }
    if (!fs.existsSync(paths.runtimeConfigPath)) {
      return 'runtime_config_missing';
    }
    const runtimeConfigError = this.validateRuntimeConfig(paths.runtimeConfigPath, config);
    if (runtimeConfigError) {
      return runtimeConfigError;
    }
    if (!fs.existsSync(paths.wrapperPath)) {
      return 'wrapper_missing';
    }
    if (!this.wrapperLaunchesCurrentHost(paths.wrapperPath)) {
      return 'wrapper_host_mismatch';
    }
    return undefined;
  }

  /**
   * The wrapper embeds the host executable's absolute path. A worker that
   * moved — Harness's Windows sign-in worker runs from a per-build copy and
   * prunes the previous build's folder after an update — left the wrapper
   * launching a deleted exe, and nothing else here would notice.
   */
  private wrapperLaunchesCurrentHost(wrapperPath: string): boolean {
    let content: string;
    try {
      content = fs.readFileSync(wrapperPath, 'utf-8');
    } catch {
      return false;
    }
    const exe = this.hostCommand.exe;
    if (process.platform === 'win32') {
      return content.toLowerCase().includes(exe.toLowerCase());
    }
    // The sh wrapper single-quotes the path (an apostrophe becomes '\'').
    return content.includes(`'${exe.replace(/'/g, `'\\''`)}'`);
  }

  private validateRuntimeConfig(
    runtimeConfigPath: string,
    config: WorkerExtensionRelayConfig,
  ): string | undefined {
    let runtimeConfig: BrowserExtensionNativeRuntimeConfig;
    try {
      runtimeConfig = JSON.parse(fs.readFileSync(runtimeConfigPath, 'utf-8')) as BrowserExtensionNativeRuntimeConfig;
    } catch {
      return 'runtime_config_invalid';
    }
    if (
      runtimeConfig.socketPath !== config.socketPath
      || runtimeConfig.extensionToken !== config.extensionToken
    ) {
      return 'runtime_config_mismatch';
    }
    return undefined;
  }

  private readRegistration(): WindowsNativeMessagingRegistration {
    if (process.platform !== 'win32') {
      return { state: 'absent' };
    }
    return this.registry.readManifestPath(this.hostName);
  }

  private foreignManifestOwnerPath(paths: {
    manifestPath: string;
    nativeDir: string;
  }): string | undefined {
    if (!fs.existsSync(paths.manifestPath)) {
      return undefined;
    }
    try {
      const manifest = JSON.parse(fs.readFileSync(paths.manifestPath, 'utf-8')) as { path?: unknown };
      const ownerPath = typeof manifest.path === 'string' && manifest.path ? manifest.path : undefined;
      if (
        ownerPath
        && !isBrowserExtensionNativeHostManifestOwned({
          manifestPath: paths.manifestPath,
          nativeDir: paths.nativeDir,
        })
      ) {
        return ownerPath;
      }
    } catch {
      return undefined;
    }
    return undefined;
  }

  private recordRepair(now: number): 'repaired' | 'contested' {
    this.repairTimestamps = this.repairTimestamps
      .filter((timestamp) => now - timestamp <= REPAIR_FLAP_WINDOW_MS);
    this.repairTimestamps.push(now);
    return this.repairTimestamps.length > CONTESTED_REPAIR_THRESHOLD
      ? 'contested'
      : 'repaired';
  }

  private warnContested(manifestPath: string): void {
    if (this.warnedContested) {
      return;
    }
    this.warnedContested = true;
    this.logger.warn('[WorkerExtensionRelay] Native-host registration contested', {
      hostName: this.hostName,
      manifestPath,
      repairs: this.repairTimestamps.length,
      windowMs: REPAIR_FLAP_WINDOW_MS,
    });
  }
}

export function prepareLegacyExtensionRelayNativeHostRuntime(
  options: LegacyExtensionRelayNativeHostOptions,
): void {
  const logger = options.logger ?? console;
  const manifestPath = browserExtensionNativeHostManifestPath(
    options.chromeNativeMessagingDir,
    BROWSER_EXTENSION_NATIVE_HOST_NAME,
  );
  try {
    const nativeDir = browserExtensionNativeHostPaths({
      userDataPath: options.userDataPath,
      chromeNativeMessagingDir: options.chromeNativeMessagingDir,
      hostName: BROWSER_EXTENSION_NATIVE_HOST_NAME,
    }).nativeDir;
    let force = false;
    if (
      fs.existsSync(manifestPath)
      && !isBrowserExtensionNativeHostManifestOwned({ manifestPath, nativeDir })
    ) {
      // The manifest belongs to another install (e.g. a Harness desktop app
      // on the same machine). If that install is provably dead — its wrapper
      // or runtime config is gone, or the socket it targets has no listener —
      // every extension command routed through it dies at the first hop while
      // the extension looks "connected". Seen live on windows-pc: Chrome's
      // manifest pointed at a runtime whose named pipe no longer existed, and
      // the worker refused to repair it for days. Take over dead installs;
      // keep refusing live ones (a running local gateway wins).
      const liveness = inspectForeignBrowserExtensionNativeHost(manifestPath);
      if (liveness.alive) {
        warnOnce(logger, options.warnedFailures, `foreign_alive:${liveness.ownerPath ?? ''}`,
          '[WorkerExtensionRelay] Leaving live foreign browser extension native host manifest in place',
          {
            manifestPath,
            ownerPath: liveness.ownerPath,
            reason: liveness.reason,
            hint: 'set extensionRelay.legacyNameRegistration=false or run with --force to decide explicitly',
          });
        return;
      }
      force = true;
      logger.warn('[WorkerExtensionRelay] Taking over DEAD foreign browser extension native host manifest', {
        manifestPath,
        ownerPath: liveness.ownerPath,
        reason: liveness.reason,
      });
    }
    assertBrowserExtensionNativeHostManifestWritable({
      manifestPath,
      nativeDir,
      force,
    });
    prepareBrowserExtensionNativeHostRuntime({
      userDataPath: options.userDataPath,
      socketPath: options.socketPath,
      extensionToken: options.extensionToken,
      hostCommand: options.hostCommand,
      hostName: BROWSER_EXTENSION_NATIVE_HOST_NAME,
      chromeNativeMessagingDir: options.chromeNativeMessagingDir,
    });
    options.warnedFailures?.clear();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    warnOnce(logger, options.warnedFailures, `install_failed:${message}`,
      '[WorkerExtensionRelay] Failed to install transitional legacy browser extension native host runtime',
      message);
  }
}

function warnOnce(
  logger: Pick<Console, 'warn'>,
  warnedFailures: Set<string> | undefined,
  key: string,
  message: string,
  detail: unknown,
): void {
  if (warnedFailures) {
    if (warnedFailures.has(key)) {
      return;
    }
    warnedFailures.add(key);
  }
  logger.warn(message, detail);
}
