import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { ISOLATED_WORKER_CLAUDE_CONFIG_DIR_ENV, ISOLATED_WORKER_CLI_DIR_ENV } from '../main/cli/cli-environment';

/** One checkout owns one worker. The installer writes an absolute path here. */
export const WORKER_HOME_MARKER = '.aio-worker-home';
export const DEFAULT_WORKER_HOME = path.join(os.homedir(), '.orchestrator');

export function resolveWorkerHome(checkoutRoot = path.resolve(__dirname, '..', '..')): string {
  const marker = path.join(checkoutRoot, WORKER_HOME_MARKER);
  if (!fs.existsSync(marker)) return DEFAULT_WORKER_HOME;
  const configured = fs.readFileSync(marker, 'utf-8').replace(/^\uFEFF/, '').trim();
  if (!configured || !path.isAbsolute(configured) || /[\r\n]/.test(configured)) {
    throw new Error('The worker home marker must contain one absolute folder path.');
  }
  return path.resolve(configured);
}

export function isDefaultWorkerHome(home: string): boolean {
  const resolved = path.resolve(home);
  return process.platform === 'win32'
    ? resolved.toLowerCase() === DEFAULT_WORKER_HOME.toLowerCase()
    : resolved === DEFAULT_WORKER_HOME;
}

/**
 * Provider accounts are deliberately shared by both workers for this OS user. A disposable worker that asks for isolated
 * state keeps its own, so it never reads or reports this computer's real sign-ins.
 */
export function workerProviderStateRoot(workerHome: string, serviceMode: boolean, isolated = false): string {
  return serviceMode || isolated ? workerHome : DEFAULT_WORKER_HOME;
}

/**
 * An isolated worker's own folders, inside its home: its default (no account profile) Claude and Codex sign-ins, and
 * the commands it finds before any installed on this computer (the disposable fixture puts its stand-in `claude` there).
 */
export function isolatedWorkerFolders(workerHome: string): { claudeConfigDir: string; codexHome: string; cliDir: string } {
  return {
    claudeConfigDir: path.join(workerHome, 'claude-default'),
    codexHome: path.join(workerHome, 'codex-default'),
    cliDir: path.join(workerHome, 'bin'),
  };
}

/**
 * Points this worker process at its provider state: the shared root, or (isolated) folders of its own. A worker that is
 * not isolated clears any inherited command folder or default Claude folder, so only the config file can redirect which
 * `claude` it runs or which sign-in its default account checks and uses.
 */
export function applyWorkerProviderStateEnv(workerHome: string, serviceMode: boolean, isolated: boolean): void {
  process.env['AI_ORCHESTRATOR_STATE_ROOT'] = workerProviderStateRoot(workerHome, serviceMode, isolated);
  if (!isolated) {
    delete process.env[ISOLATED_WORKER_CLI_DIR_ENV];
    delete process.env[ISOLATED_WORKER_CLAUDE_CONFIG_DIR_ENV];
    return;
  }
  const folders = isolatedWorkerFolders(workerHome);
  process.env['CLAUDE_CONFIG_DIR'] = folders.claudeConfigDir;
  process.env[ISOLATED_WORKER_CLAUDE_CONFIG_DIR_ENV] = folders.claudeConfigDir;
  process.env['CODEX_HOME'] = folders.codexHome;
  process.env[ISOLATED_WORKER_CLI_DIR_ENV] = folders.cliDir;
}

export function workerRelayHostName(home: string): string {
  return isDefaultWorkerHome(home)
    ? 'com.ai_orchestrator.browser_gateway_relay'
    : 'com.ai_orchestrator.browser_gateway_relay_home_base';
}

export function workerRelaySocketPath(home: string, platform: NodeJS.Platform = process.platform): string {
  if (platform !== 'win32') return path.join(home, 'browser-gateway', 'extension-relay.sock');
  const suffix = isDefaultWorkerHome(home) ? '' : `-${createHash('sha256').update(path.resolve(home).toLowerCase()).digest('hex').slice(0, 12)}`;
  return `\\\\.\\pipe\\ai-orchestrator-browser-gateway${suffix}`;
}

/** Everything a disposable worker's test-owned browser owns lives under this one folder, so removing it removes the browser. */
export function workerTestBrowserRoot(home: string): string {
  return path.join(home, 'test-browser');
}

export function workerTestBrowserProfileDir(home: string): string {
  return path.join(workerTestBrowserRoot(home), 'profile');
}

/**
 * Where a disposable worker writes its relay native-host manifest for its test-owned browser. On macOS and Linux Chrome
 * reads this folder only for a browser whose user-data-dir is the profile above, so no other worker's manifest is
 * touched. On Windows Chrome finds a host only through the registry, so the folder just keeps the manifest inside the
 * worker's own home, where removing the home removes it; the registry key is the test host's own name (below). Undefined
 * for the default home.
 */
export function workerTestBrowserNativeMessagingDir(home: string): string | undefined {
  if (isDefaultWorkerHome(home)) return undefined;
  return path.join(workerTestBrowserProfileDir(home), 'NativeMessagingHosts');
}

/**
 * The relay host name of a Windows disposable worker's test browser. Windows keeps one registry key per host name for the
 * whole user, and the real workers hold `..._relay` and `..._relay_home_base`, so a test browser gets a third name of its
 * own, derived from its home. The private extension copy it loads is rewritten to connect to this name only.
 */
export function workerTestBrowserRelayHostName(home: string): string {
  const digest = createHash('sha256').update(path.resolve(home).toLowerCase()).digest('hex').slice(0, 12);
  return `com.ai_orchestrator.browser_gateway_relay_test_${digest}`;
}
