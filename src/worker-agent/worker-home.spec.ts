import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ensureExtensionRelayDefaults, loadWorkerConfig } from './worker-config';
import { buildCliPath, ISOLATED_WORKER_CLAUDE_CONFIG_DIR_ENV, ISOLATED_WORKER_CLI_DIR_ENV } from '../main/cli/cli-environment';
import { legacyClaudeConfigDir } from '../main/cli/adapters/adapter-spawn-helpers';
import { ConfigUpdateParamsSchema, WorkerNodeExtensionRelaySummarySchema } from '../main/remote-node/rpc-schemas';
import { WorkerBrowserManager } from './worker-browser-manager';
import { applyWorkerProviderStateEnv, isolatedWorkerFolders, resolveWorkerHome, workerProviderStateRoot, workerRelayHostName, workerRelaySocketPath } from './worker-home';

const folders: string[] = [];
afterEach(() => folders.splice(0).forEach(folder => fs.rmSync(folder, { recursive: true, force: true })));
function checkout(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'worker-home-'));
  folders.push(dir);
  return dir;
}
describe('worker home', () => {
  it('keeps existing installs in the user home', () => {
    expect(resolveWorkerHome(checkout())).toBe(path.join(os.homedir(), '.orchestrator'));
  });
  it('reads the checkout marker independent of the current directory', () => {
    const dir = checkout();
    const home = path.join(dir, 'separate worker');
    fs.writeFileSync(path.join(dir, '.aio-worker-home'), home + '\n');
    expect(resolveWorkerHome(dir)).toBe(home);
  });
  it('refuses an empty or relative installed path', () => {
    const dir = checkout();
    for (const value of ['', 'relative-home']) {
      fs.writeFileSync(path.join(dir, '.aio-worker-home'), value);
      expect(() => resolveWorkerHome(dir)).toThrow(/absolute/);
    }
  });
  it('keeps legacy relay registration enabled for the default installation', () => {
    expect(ensureExtensionRelayDefaults({ enabled: true }, () => 'placeholder-socket')?.legacyNameRegistration).toBe(true);
  });
  it('derives config-owned transfer, relay and managed-browser paths from the worker home', () => {
    const home = checkout();
    const configPath = path.join(home, 'worker-node.json');
    fs.writeFileSync(configPath, JSON.stringify({ extensionRelay: { enabled: true } }));
    const config = loadWorkerConfig(configPath);
    expect(config.extensionRelay?.socketPath).toBe(workerRelaySocketPath(home));
    expect(config.fileTransfer?.roots?.find(root => root.id === 'scratch')?.path).toBe(path.join(home, '_scratch', 'aio-transfers'));
    const browser = new WorkerBrowserManager({ config: { enabled: false }, homeDir: home });
    expect(browser.getSummary().profileDir).toBe(path.join(home, 'browser-automation-profile'));
  });
  it('separates browser relay names and Windows pipes while sharing provider sign-ins', () => {
    const first = path.join(os.homedir(), '.orchestrator');
    const second = path.join(os.homedir(), '.orchestrator-home-base');
    expect(workerRelayHostName(first)).toBe('com.ai_orchestrator.browser_gateway_relay');
    expect(workerRelayHostName(second)).toBe('com.ai_orchestrator.browser_gateway_relay_home_base');
    expect(workerRelaySocketPath(first, 'win32')).not.toBe(workerRelaySocketPath(second, 'win32'));
    expect(workerProviderStateRoot(second, false)).toBe(first);
    expect(workerProviderStateRoot('/service', true)).toBe('/service');
  });
  it('keeps an isolated disposable worker\'s provider sign-ins in its own home, and only the config file can ask for that', () => {
    const home = checkout();
    expect(workerProviderStateRoot(home, false, true)).toBe(home);
    expect(workerProviderStateRoot(home, false)).toBe(path.join(os.homedir(), '.orchestrator'));
    const folders = isolatedWorkerFolders(home);
    expect(folders.claudeConfigDir.startsWith(home)).toBe(true);
    expect(folders.codexHome.startsWith(home)).toBe(true);
    expect(folders.cliDir.startsWith(home)).toBe(true);
    const saved = { ...process.env };
    try {
      applyWorkerProviderStateEnv(home, false, true);
      expect(process.env['AI_ORCHESTRATOR_STATE_ROOT']).toBe(home);
      expect(process.env['CLAUDE_CONFIG_DIR']).toBe(folders.claudeConfigDir);
      // Legacy-route checks and spawns strip CLAUDE_CONFIG_DIR, so the default folder is also named where they read it.
      expect(legacyClaudeConfigDir()).toBe(folders.claudeConfigDir);
      expect(process.env['CODEX_HOME']).toBe(folders.codexHome);
      // Its own command folder comes before every installed CLI, whatever env a caller builds for the child.
      expect(buildCliPath({ PATH: '/usr/bin' }, 'linux').split(':')[0]).toBe(folders.cliDir);
      expect(buildCliPath({ PATH: 'C:\\Windows' }, 'win32').split(';')[0]).toBe(folders.cliDir);
      delete process.env['CODEX_HOME'];
      // A worker that is not isolated drops a command folder it inherited, so only its config file can ask for one.
      applyWorkerProviderStateEnv(home, false, false);
      expect(process.env['AI_ORCHESTRATOR_STATE_ROOT']).toBe(path.join(os.homedir(), '.orchestrator'));
      expect(process.env['CODEX_HOME']).toBeUndefined();
      expect(process.env[ISOLATED_WORKER_CLI_DIR_ENV]).toBeUndefined();
      expect(legacyClaudeConfigDir()).toBeUndefined();
      expect(buildCliPath({ PATH: '/usr/bin' }, 'linux').split(':')).not.toContain(folders.cliDir);
    } finally {
      for (const key of ['AI_ORCHESTRATOR_STATE_ROOT', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', ISOLATED_WORKER_CLI_DIR_ENV, ISOLATED_WORKER_CLAUDE_CONFIG_DIR_ENV]) {
        if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key];
      }
    }
    const configPath = path.join(home, 'worker-node.json');
    fs.writeFileSync(configPath, JSON.stringify({ isolatedProviderState: true }));
    expect(loadWorkerConfig(configPath).isolatedProviderState).toBe(true);
    fs.writeFileSync(configPath, JSON.stringify({ isolatedProviderState: 'yes' }));
    expect(loadWorkerConfig(configPath)).not.toHaveProperty('isolatedProviderState');
    expect(ConfigUpdateParamsSchema.parse({ isolatedProviderState: true })).not.toHaveProperty('isolatedProviderState');
  });
  it('accepts the test-owned browser summary in a worker report and rejects an unknown state', () => {
    const base = { enabled: true, running: true };
    expect(WorkerNodeExtensionRelaySummarySchema.safeParse({ ...base, testBrowser: { state: 'running' } }).success).toBe(true);
    expect(WorkerNodeExtensionRelaySummarySchema.safeParse({ ...base, testBrowser: { state: 'weird' } }).success).toBe(false);
  });
  it('reads a test-owned browser path from the config file only, and the coordinator\'s config update cannot carry one', () => {
    const home = checkout();
    const configPath = path.join(home, 'worker-node.json');
    fs.writeFileSync(configPath, JSON.stringify({ extensionRelay: { enabled: true, testBrowserPath: '/opt/chrome-for-testing/chrome' } }));
    expect(loadWorkerConfig(configPath).extensionRelay?.testBrowserPath).toBe('/opt/chrome-for-testing/chrome');
    fs.writeFileSync(configPath, JSON.stringify({ extensionRelay: { enabled: true, testBrowserPath: '  ' } }));
    expect(loadWorkerConfig(configPath).extensionRelay).not.toHaveProperty('testBrowserPath');
    const update = ConfigUpdateParamsSchema.parse({ extensionRelay: { enabled: true, testBrowserPath: '/tmp/anything' } });
    expect(update.extensionRelay).toEqual({ enabled: true });
  });
  it('reads the shared sign-in tab switch from the config file only, and only when it is exactly true', () => {
    const home = checkout();
    const configPath = path.join(home, 'worker-node.json');
    fs.writeFileSync(configPath, JSON.stringify({ extensionRelay: { enabled: true, testBrowserPath: '/opt/cft/chrome', testBrowserSharedTab: true } }));
    expect(loadWorkerConfig(configPath).extensionRelay?.testBrowserSharedTab).toBe(true);
    for (const value of ['true', 1, false]) {
      fs.writeFileSync(configPath, JSON.stringify({ extensionRelay: { enabled: true, testBrowserSharedTab: value } }));
      expect(loadWorkerConfig(configPath).extensionRelay).not.toHaveProperty('testBrowserSharedTab');
    }
    expect(ConfigUpdateParamsSchema.parse({ extensionRelay: { enabled: true, testBrowserSharedTab: true } }).extensionRelay).toEqual({ enabled: true });
    expect(WorkerNodeExtensionRelaySummarySchema.safeParse({ enabled: true, running: true, testBrowser: { state: 'running', sharedTab: { state: 'shared' } } }).success).toBe(true);
    expect(WorkerNodeExtensionRelaySummarySchema.safeParse({ enabled: true, running: true, testBrowser: { state: 'running', sharedTab: { state: 'odd' } } }).success).toBe(false);
  });
});
