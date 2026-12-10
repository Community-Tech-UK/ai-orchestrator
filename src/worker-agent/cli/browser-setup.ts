import * as path from 'node:path';
import { isDefaultWorkerHome, resolveWorkerHome, workerRelayHostName } from '../worker-home';
import {
  defaultExtensionRelaySocketPath,
  ensureExtensionRelayDefaults,
  loadWorkerConfig,
  persistConfig,
} from '../worker-config';
import {
  BROWSER_EXTENSION_NATIVE_HOST_NAME,
  assertBrowserExtensionNativeHostManifestWritable,
  browserExtensionNativeHostPaths,
  browserExtensionNativeHostManifestPath,
  prepareBrowserExtensionNativeHostRuntime,
} from '../../main/browser-gateway/browser-extension-native-runtime';
import { resolveChromeExecutablePath } from '../capability-reporter';
import { workerBrowserExtensionFolder } from '../browser-extension-folder';

export interface InstalledExtensionRelay {
  manifestPath: string;
  /** Set when the older shared host name was left alone because another install owns it. */
  note?: string;
}

const LEGACY_HOST_LEFT_ALONE_NOTE =
  'Another Harness install on this computer already owns the older Chrome link, so it was left alone. '
  + 'This worker uses its own Chrome link (use --force to take over the older one).';

/**
 * Turn on the extension relay in the config and register the Chrome native
 * host for it. The relay always has its own host name. The older shared host
 * name is registered too only while nothing else owns it: when another install
 * (typically the Harness app) owns it and `force` was not given, it is left
 * untouched and `note` says so, so setup still ends with a working relay.
 * Throws when the relay's own host name belongs to another program and `force`
 * was not given.
 */
export function installExtensionRelay(configPath: string, force: boolean): InstalledExtensionRelay {
  const config = loadWorkerConfig(configPath);
  const extensionRelay = ensureExtensionRelayDefaults(
    { ...config.extensionRelay, enabled: true, ...(!isDefaultWorkerHome(path.dirname(configPath)) ? { legacyNameRegistration: false } : {}) },
    () => defaultExtensionRelaySocketPath(path.dirname(configPath)),
  );
  if (!extensionRelay?.extensionToken || !extensionRelay.socketPath) {
    throw new Error('Failed to prepare extension relay config');
  }
  const userDataPath = path.dirname(configPath);
  let note: string | undefined;
  if (extensionRelay.legacyNameRegistration !== false) {
    try {
      assertBrowserExtensionNativeHostManifestWritable({
        manifestPath: browserExtensionNativeHostManifestPath(undefined, BROWSER_EXTENSION_NATIVE_HOST_NAME),
        nativeDir: browserExtensionNativeHostPaths({
          userDataPath,
          hostName: BROWSER_EXTENSION_NATIVE_HOST_NAME,
        }).nativeDir,
        force,
      });
    } catch {
      extensionRelay.legacyNameRegistration = false;
      note = LEGACY_HOST_LEFT_ALONE_NOTE;
    }
  }
  const relayHostName = workerRelayHostName(userDataPath);
  assertBrowserExtensionNativeHostManifestWritable({
    manifestPath: browserExtensionNativeHostManifestPath(undefined, relayHostName),
    nativeDir: browserExtensionNativeHostPaths({ userDataPath, hostName: relayHostName }).nativeDir,
    force,
  });
  config.extensionRelay = extensionRelay;
  persistConfig(configPath, config);
  const hostNames = extensionRelay.legacyNameRegistration !== false
    ? [relayHostName, BROWSER_EXTENSION_NATIVE_HOST_NAME]
    : [relayHostName];
  const [result] = hostNames.map((hostName) => prepareBrowserExtensionNativeHostRuntime({
    userDataPath,
    socketPath: extensionRelay.socketPath as string,
    extensionToken: extensionRelay.extensionToken as string,
    hostCommand: currentWorkerNativeHostCommand(),
    hostName,
  }));
  return { manifestPath: result.manifestPath, ...(note ? { note } : {}) };
}

/** How to load the unpacked extension on this computer. */
export function loadExtensionInstruction(workerHome = resolveWorkerHome()): string {
  if (!isDefaultWorkerHome(workerHome)) {
    return 'Keep the Chrome extension already loaded from the first worker checkout. Both workers use that copy.';
  }
  const folder = workerBrowserExtensionFolder();
  return folder
    ? `Load the Chrome extension on this computer: chrome://extensions, turn on Developer mode, Load unpacked, choose ${folder}`
    : 'Load the Chrome extension on this computer from the resources/browser-extension folder of a Harness checkout (chrome://extensions, Developer mode, Load unpacked).';
}

export interface BrowserSetupDeps {
  resolveChromePath?: () => string | null;
  installRelay?: (configPath: string) => InstalledExtensionRelay;
}

/**
 * At pairing and install: when Chrome is installed, turn on browser automation
 * (a visible Chrome with Harness's own profile) and the extension relay, and
 * register the native host, so a new computer offers browser work without
 * anyone editing `worker-node.json`. Returns the lines to print. `--no-browser`
 * callers skip this.
 */
export function setUpBrowserFeatures(configPath: string, deps: BrowserSetupDeps = {}): string[] {
  const chromePath = (deps.resolveChromePath ?? resolveChromeExecutablePath)();
  if (!chromePath) {
    return ['Chrome is not installed here, so browser features stay off.'];
  }
  const config = loadWorkerConfig(configPath);
  config.browserAutomation = { ...config.browserAutomation, enabled: true, headless: false };
  persistConfig(configPath, config);

  const lines = ['Browser features turned on (Chrome found). Use --no-browser to leave them off.'];
  try {
    const installed = (deps.installRelay ?? ((p) => installExtensionRelay(p, false)))(configPath);
    if (installed.note) {
      lines.push(installed.note);
    }
  } catch (error) {
    lines.push(
      `The Chrome extension link was not set up: ${error instanceof Error ? error.message : String(error)}`,
      'Run aio-worker install-browser-extension --force to set it up.',
    );
    return lines;
  }
  lines.push(loadExtensionInstruction(path.dirname(configPath)));
  return lines;
}

function currentWorkerNativeHostCommand(): { exe: string; args: string[] } {
  const entrypoint = process.argv[1];
  if (entrypoint && path.resolve(entrypoint) !== path.resolve(process.execPath)) {
    return {
      exe: process.execPath,
      args: [entrypoint, 'native-host'],
    };
  }
  return {
    exe: process.execPath,
    args: ['native-host'],
  };
}
