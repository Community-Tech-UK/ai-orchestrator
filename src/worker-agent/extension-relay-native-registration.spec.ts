import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BROWSER_EXTENSION_NATIVE_HOST_NAME,
  BROWSER_EXTENSION_RELAY_NATIVE_HOST_NAME,
  browserExtensionNativeHostManifestPath,
  browserExtensionNativeHostPaths,
} from '../main/browser-gateway/browser-extension-native-runtime';
import {
  createWindowsNativeMessagingRegistry,
  type WindowsNativeMessagingRegistration,
} from '../main/browser-gateway/windows-native-messaging-registry';
import {
  ExtensionRelayNativeRegistration,
  prepareLegacyExtensionRelayNativeHostRuntime,
} from './extension-relay-native-registration';

const AIO_MCP = '/Applications/Harness.app/Contents/Resources/aio-mcp-cli/aio-mcp';
const originalPlatform = process.platform;

describe('ExtensionRelayNativeRegistration', () => {
  let scratchRoot: string;
  let now: number;

  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
    scratchRoot = fs.mkdtempSync(path.join(process.cwd(), '_scratch', 'relay-registration-'));
    now = 1_000;
  });

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true });
    fs.rmSync(scratchRoot, { recursive: true, force: true });
  });

  it('repairs only the relay native-host registration and reports it in the summary', () => {
    const registry = makeRegistry();
    const logger = makeLogger();
    const manager = new ExtensionRelayNativeRegistration({
      userDataPath: path.join(scratchRoot, 'worker'),
      chromeNativeMessagingDir: path.join(scratchRoot, 'Chrome', 'NativeMessagingHosts'),
      hostCommand: { exe: AIO_MCP, args: ['native-host'] },
      registry,
      logger,
      now: () => now,
    });

    const summary = manager.checkAndRepair({
      enabled: true,
      socketPath: path.join(scratchRoot, 'relay.sock'),
      extensionToken: 'extension-token',
      legacyNameRegistration: true,
    });

    expect(summary).toMatchObject({
      registration: 'repaired',
      lastRegistrationCheckAt: now,
    });
    expect(registry.registerHost).toHaveBeenCalledWith(
      BROWSER_EXTENSION_RELAY_NATIVE_HOST_NAME,
      browserExtensionNativeHostManifestPath(
        path.join(scratchRoot, 'Chrome', 'NativeMessagingHosts'),
        BROWSER_EXTENSION_RELAY_NATIVE_HOST_NAME,
      ),
    );
    expect(registry.registerHost).not.toHaveBeenCalledWith(
      BROWSER_EXTENSION_NATIVE_HOST_NAME,
      expect.any(String),
    );
    expect(fs.existsSync(browserExtensionNativeHostManifestPath(
      path.join(scratchRoot, 'Chrome', 'NativeMessagingHosts'),
      BROWSER_EXTENSION_RELAY_NATIVE_HOST_NAME,
    ))).toBe(true);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('registers a disposable test host that lives in the temp folder only when told it is one', () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-test-host-'));
    try {
      const hostName = 'com.ai_orchestrator.browser_gateway_relay_test_0123456789ab';
      const config = { enabled: true, socketPath: path.join(tempRoot, 'relay.sock'), extensionToken: 'extension-token', legacyNameRegistration: false };
      const make = (allow: boolean, registry = makeRegistry()) => ({
        registry,
        manager: new ExtensionRelayNativeRegistration({
          userDataPath: path.join(tempRoot, 'worker'),
          hostName,
          chromeNativeMessagingDir: path.join(tempRoot, 'worker', 'NativeMessagingHosts'),
          hostCommand: { exe: AIO_MCP, args: ['native-host'] },
          registry,
          allowTemporaryWindowsRegistration: allow,
          logger: makeLogger(),
          now: () => now,
        }),
      });

      const refused = make(false);
      expect(refused.manager.checkAndRepair(config)).toMatchObject({ registration: 'error', registrationError: expect.stringContaining('Refusing to touch Windows native host registration under temp directory') });
      expect(refused.registry.registerHost).not.toHaveBeenCalled();

      const allowed = make(true);
      expect(allowed.manager.checkAndRepair(config)).toMatchObject({ registration: 'repaired' });
      expect(allowed.registry.registerHost).toHaveBeenCalledTimes(1);
      expect(allowed.registry.registerHost).toHaveBeenCalledWith(hostName, expect.stringContaining(`${hostName}.json`));
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('leaves a disposable test host key alone when it names a manifest this worker did not write', () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-test-host-'));
    try {
      const hostName = 'com.ai_orchestrator.browser_gateway_relay_test_0123456789ab';
      const foreignManifestPath = path.join(scratchRoot, 'foreign-owner', `${hostName}.json`);
      fs.mkdirSync(path.dirname(foreignManifestPath), { recursive: true });
      fs.writeFileSync(foreignManifestPath, '{"name":"foreign"}\n', 'utf-8');
      const registry = makeRegistry();
      registry.readManifestPath.mockReturnValue({ state: 'path', path: foreignManifestPath });
      const logger = makeLogger();
      const chromeNativeMessagingDir = path.join(tempRoot, 'worker', 'NativeMessagingHosts');
      const manager = new ExtensionRelayNativeRegistration({
        userDataPath: path.join(tempRoot, 'worker'),
        hostName,
        chromeNativeMessagingDir,
        hostCommand: { exe: AIO_MCP, args: ['native-host'] },
        registry,
        allowTemporaryWindowsRegistration: true,
        logger,
        now: () => now,
      });

      const summary = manager.checkAndRepair({ enabled: true, socketPath: path.join(tempRoot, 'relay.sock'), extensionToken: 'extension-token', legacyNameRegistration: false });

      expect(summary).toMatchObject({ registration: 'contested', registrationError: 'foreign_registry_key' });
      expect(registry.registerHost).not.toHaveBeenCalled();
      expect(fs.existsSync(browserExtensionNativeHostManifestPath(chromeNativeMessagingDir, hostName))).toBe(false);
      expect(fs.readFileSync(foreignManifestPath, 'utf-8')).toBe('{"name":"foreign"}\n');
      expect(logger.warn).toHaveBeenCalledTimes(1);

      // A value of another type (an expandable string naming who knows what) is not this worker's either.
      registry.readManifestPath.mockReturnValue({ state: 'other' });
      expect(manager.checkAndRepair({ enabled: true, socketPath: path.join(tempRoot, 'relay.sock'), extensionToken: 'extension-token', legacyNameRegistration: false })).toMatchObject({ registration: 'contested', registrationError: 'foreign_registry_key' });
      expect(registry.registerHost).not.toHaveBeenCalled();

      // A read that failed says nothing about whose entry it is, so nothing is written until a later read succeeds.
      registry.readManifestPath.mockReturnValue({ state: 'unreadable' });
      expect(manager.checkAndRepair({ enabled: true, socketPath: path.join(tempRoot, 'relay.sock'), extensionToken: 'extension-token', legacyNameRegistration: false })).toMatchObject({ registration: 'error', registrationError: 'registry_unreadable' });
      expect(registry.registerHost).not.toHaveBeenCalled();
      expect(fs.existsSync(browserExtensionNativeHostManifestPath(chromeNativeMessagingDir, hostName))).toBe(false);

      // Only its own manifest path exactly as it writes it is its own: one differing only in letter case or spacing is another
      // entry, as the PC's fixture stop also takes it, so nothing is written over it.
      const own = browserExtensionNativeHostManifestPath(chromeNativeMessagingDir, hostName);
      for (const near of [own.toUpperCase(), `${own} `]) {
        registry.readManifestPath.mockReturnValue({ state: 'path', path: near });
        expect(manager.checkAndRepair({ enabled: true, socketPath: path.join(tempRoot, 'relay.sock'), extensionToken: 'extension-token', legacyNameRegistration: false })).toMatchObject({ registration: 'contested', registrationError: 'foreign_registry_key' });
      }
      expect(registry.registerHost).not.toHaveBeenCalled();
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('with the real registry reader, writes no disposable test host key over an expandable value or a failed read', () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-test-host-'));
    try {
      const hostName = 'com.ai_orchestrator.browser_gateway_relay_test_0123456789ab';
      const chromeNativeMessagingDir = path.join(tempRoot, 'worker', 'NativeMessagingHosts');
      const config = { enabled: true, socketPath: path.join(tempRoot, 'relay.sock'), extensionToken: 'extension-token', legacyNameRegistration: false };
      const check = (query: () => Buffer) => {
        const execFileSync = vi.fn((_command: string, args: string[]) => (args[0] === 'QUERY' ? query() : Buffer.from('')));
        const summary = new ExtensionRelayNativeRegistration({
          userDataPath: path.join(tempRoot, 'worker'),
          hostName,
          chromeNativeMessagingDir,
          hostCommand: { exe: AIO_MCP, args: ['native-host'] },
          registry: createWindowsNativeMessagingRegistry({ execFileSync: execFileSync as never }),
          allowTemporaryWindowsRegistration: true,
          logger: makeLogger(),
          now: () => now,
        }).checkAndRepair(config);
        return { summary, verbs: execFileSync.mock.calls.map((call) => call[1][0]) };
      };
      const failed = (stderr: string) => () => { throw Object.assign(new Error('Command failed'), { status: 1, stderr: Buffer.from(stderr) }); };

      // The verifier's two cases: a present REG_EXPAND_SZ naming an outside manifest, and a query that failed.
      const expandable = check(() => Buffer.from(`\r\n    (Default)    REG_EXPAND_SZ    C:\\Outside\\${hostName}.json\r\n`));
      expect(expandable.summary).toMatchObject({ registration: 'contested', registrationError: 'foreign_registry_key' });
      expect(expandable.verbs).toEqual(['QUERY']);
      const unreadable = check(failed('ERROR: Access is denied.\r\n'));
      expect(unreadable.summary).toMatchObject({ registration: 'error', registrationError: 'registry_unreadable' });
      expect(unreadable.verbs).toEqual(['QUERY']);
      expect(fs.existsSync(browserExtensionNativeHostManifestPath(chromeNativeMessagingDir, hostName))).toBe(false);
      // Its own manifest path with a trailing space, or in other letter case, as Windows stores it: another entry.
      const own = browserExtensionNativeHostManifestPath(chromeNativeMessagingDir, hostName);
      for (const near of [`${own} `, own.toUpperCase()]) {
        const spaced = check(() => Buffer.from(`\r\n    (Default)    REG_SZ    ${near}\r\n`));
        expect(spaced.summary).toMatchObject({ registration: 'contested', registrationError: 'foreign_registry_key' });
        expect(spaced.verbs).toEqual(['QUERY']);
      }

      // Only Windows's own "not there" answer lets the test host register.
      const absent = check(failed('ERROR: The system was unable to find the specified registry key or value.\r\n'));
      expect(absent.summary).toMatchObject({ registration: 'repaired' });
      expect(absent.verbs).toEqual(['QUERY', 'ADD']);
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('returns ok without rewriting when registry, manifest, and wrapper already match', () => {
    const registry = makeRegistry();
    const logger = makeLogger();
    const chromeNativeMessagingDir = path.join(scratchRoot, 'Chrome', 'NativeMessagingHosts');
    const manager = new ExtensionRelayNativeRegistration({
      userDataPath: path.join(scratchRoot, 'worker'),
      chromeNativeMessagingDir,
      hostCommand: { exe: AIO_MCP, args: ['native-host'] },
      registry,
      logger,
      now: () => now,
    });
    const config = {
      enabled: true,
      socketPath: path.join(scratchRoot, 'relay.sock'),
      extensionToken: 'extension-token',
      legacyNameRegistration: true,
    };

    const first = manager.checkAndRepair(config);
    registry.registerHost.mockClear();
    registry.readManifestPath.mockReturnValue({ state: 'path', path: first.manifestPath! });
    now += 1_000;

    const second = manager.checkAndRepair(config);

    expect(second.registration).toBe('ok');
    expect(second.lastRegistrationCheckAt).toBe(now);
    expect(registry.registerHost).not.toHaveBeenCalled();
  });

  it('repairs a wrapper that still launches a host from an older, moved copy', () => {
    const registry = makeRegistry();
    const userDataPath = path.join(scratchRoot, 'worker');
    const chromeNativeMessagingDir = path.join(scratchRoot, 'Chrome', 'NativeMessagingHosts');
    const config = {
      enabled: true,
      socketPath: path.join(scratchRoot, 'relay.sock'),
      extensionToken: 'extension-token',
      legacyNameRegistration: true,
    };
    const oldHost = 'C:\\Users\\x\\AppData\\Local\\Harness\\worker\\versions\\aaa\\aio-worker.exe';
    const newHost = 'C:\\Users\\x\\AppData\\Local\\Harness\\worker\\versions\\bbb\\aio-worker.exe';
    const before = new ExtensionRelayNativeRegistration({
      userDataPath,
      chromeNativeMessagingDir,
      hostCommand: { exe: oldHost, args: ['native-host'] },
      registry,
      logger: makeLogger(),
      now: () => now,
    });
    const first = before.checkAndRepair(config);
    registry.readManifestPath.mockReturnValue({ state: 'path', path: first.manifestPath! });
    registry.registerHost.mockClear();

    const after = new ExtensionRelayNativeRegistration({
      userDataPath,
      chromeNativeMessagingDir,
      hostCommand: { exe: newHost, args: ['native-host'] },
      registry,
      logger: makeLogger(),
      now: () => now,
    });
    const second = after.checkAndRepair(config);
    const { wrapperPath } = browserExtensionNativeHostPaths({
      userDataPath,
      chromeNativeMessagingDir,
      hostName: BROWSER_EXTENSION_RELAY_NATIVE_HOST_NAME,
    });

    expect(second.registration).toBe('repaired');
    expect(fs.readFileSync(wrapperPath, 'utf-8')).toContain(newHost);
    expect(fs.readFileSync(wrapperPath, 'utf-8')).not.toContain(oldHost);
  });

  it('accepts its own POSIX wrapper even when the host path has an apostrophe', () => {
    Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
    const registry = makeRegistry();
    const manager = new ExtensionRelayNativeRegistration({
      userDataPath: path.join(scratchRoot, 'worker'),
      chromeNativeMessagingDir: path.join(scratchRoot, 'Chrome', 'NativeMessagingHosts'),
      hostCommand: { exe: "/opt/O'Brien/aio-worker", args: ['native-host'] },
      registry,
      logger: makeLogger(),
      now: () => now,
    });
    const config = {
      enabled: true,
      socketPath: path.join(scratchRoot, 'relay.sock'),
      extensionToken: 'extension-token',
      legacyNameRegistration: true,
    };

    manager.checkAndRepair(config);
    now += 1_000;

    expect(manager.checkAndRepair(config).registration).toBe('ok');
  });

  it('repairs stale runtime config when the relay socket or token changes', () => {
    const registry = makeRegistry();
    const logger = makeLogger();
    const userDataPath = path.join(scratchRoot, 'worker');
    const chromeNativeMessagingDir = path.join(scratchRoot, 'Chrome', 'NativeMessagingHosts');
    const manager = new ExtensionRelayNativeRegistration({
      userDataPath,
      chromeNativeMessagingDir,
      hostCommand: { exe: AIO_MCP, args: ['native-host'] },
      registry,
      logger,
      now: () => now,
    });
    const originalConfig = {
      enabled: true,
      socketPath: path.join(scratchRoot, 'old-relay.sock'),
      extensionToken: 'old-extension-token',
      legacyNameRegistration: true,
    };
    const updatedConfig = {
      enabled: true,
      socketPath: path.join(scratchRoot, 'new-relay.sock'),
      extensionToken: 'new-extension-token',
      legacyNameRegistration: true,
    };

    const first = manager.checkAndRepair(originalConfig);
    registry.registerHost.mockClear();
    registry.readManifestPath.mockReturnValue({ state: 'path', path: first.manifestPath! });
    now += 1_000;

    const second = manager.checkAndRepair(updatedConfig);
    const runtimeConfigPath = browserExtensionNativeHostPaths({
      userDataPath,
      chromeNativeMessagingDir,
      hostName: BROWSER_EXTENSION_RELAY_NATIVE_HOST_NAME,
    }).runtimeConfigPath;

    expect(second.registration).toBe('repaired');
    expect(registry.registerHost).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fs.readFileSync(runtimeConfigPath, 'utf-8'))).toMatchObject({
      socketPath: updatedConfig.socketPath,
      extensionToken: updatedConfig.extensionToken,
    });
  });

  it('repairs a corrupt relay manifest instead of staying in error state', () => {
    const registry = makeRegistry();
    const chromeNativeMessagingDir = path.join(scratchRoot, 'Chrome', 'NativeMessagingHosts');
    const manifestPath = browserExtensionNativeHostManifestPath(
      chromeNativeMessagingDir,
      BROWSER_EXTENSION_RELAY_NATIVE_HOST_NAME,
    );
    fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
    fs.writeFileSync(manifestPath, '{not-json', 'utf-8');
    registry.readManifestPath.mockReturnValue({ state: 'path', path: manifestPath });
    const manager = new ExtensionRelayNativeRegistration({
      userDataPath: path.join(scratchRoot, 'worker'),
      chromeNativeMessagingDir,
      hostCommand: { exe: AIO_MCP, args: ['native-host'] },
      registry,
      logger: makeLogger(),
      now: () => now,
    });

    const summary = manager.checkAndRepair({
      enabled: true,
      socketPath: path.join(scratchRoot, 'relay.sock'),
      extensionToken: 'extension-token',
      legacyNameRegistration: true,
    });

    expect(summary.registration).toBe('repaired');
    expect(JSON.parse(fs.readFileSync(manifestPath, 'utf-8'))).toMatchObject({
      name: BROWSER_EXTENSION_RELAY_NATIVE_HOST_NAME,
    });
  });

  it('does not overwrite a relay manifest owned outside the worker native directory', () => {
    const registry = makeRegistry();
    const logger = makeLogger();
    const chromeNativeMessagingDir = path.join(scratchRoot, 'Chrome', 'NativeMessagingHosts');
    const manifestPath = browserExtensionNativeHostManifestPath(
      chromeNativeMessagingDir,
      BROWSER_EXTENSION_RELAY_NATIVE_HOST_NAME,
    );
    const foreignWrapperPath = path.join(scratchRoot, 'foreign-owner', 'host.cmd');
    fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
    fs.mkdirSync(path.dirname(foreignWrapperPath), { recursive: true });
    fs.writeFileSync(foreignWrapperPath, '@echo off\n', 'utf-8');
    const foreignManifest = {
      name: BROWSER_EXTENSION_RELAY_NATIVE_HOST_NAME,
      description: 'Foreign relay owner',
      path: foreignWrapperPath,
      type: 'stdio',
      allowed_origins: [],
    };
    fs.writeFileSync(manifestPath, `${JSON.stringify(foreignManifest, null, 2)}\n`, 'utf-8');
    registry.readManifestPath.mockReturnValue({ state: 'path', path: manifestPath });
    const manager = new ExtensionRelayNativeRegistration({
      userDataPath: path.join(scratchRoot, 'worker'),
      chromeNativeMessagingDir,
      hostCommand: { exe: AIO_MCP, args: ['native-host'] },
      registry,
      logger,
      now: () => now,
    });

    const summary = manager.checkAndRepair({
      enabled: true,
      socketPath: path.join(scratchRoot, 'relay.sock'),
      extensionToken: 'extension-token',
      legacyNameRegistration: true,
    });

    expect(summary).toMatchObject({
      registration: 'contested',
      registrationError: 'foreign_relay_manifest',
    });
    expect(registry.registerHost).not.toHaveBeenCalled();
    expect(JSON.parse(fs.readFileSync(manifestPath, 'utf-8'))).toEqual(foreignManifest);
    expect(logger.warn).toHaveBeenCalledWith(
      '[WorkerExtensionRelay] Native-host registration contested',
      expect.objectContaining({
        hostName: BROWSER_EXTENSION_RELAY_NATIVE_HOST_NAME,
        manifestPath,
      }),
    );
  });

  it('repairs a registry-targeted foreign relay manifest without modifying that foreign file', () => {
    const registry = makeRegistry();
    const logger = makeLogger();
    const chromeNativeMessagingDir = path.join(scratchRoot, 'Chrome', 'NativeMessagingHosts');
    const expectedManifestPath = browserExtensionNativeHostManifestPath(
      chromeNativeMessagingDir,
      BROWSER_EXTENSION_RELAY_NATIVE_HOST_NAME,
    );
    const foreignManifestPath = path.join(scratchRoot, 'foreign-owner', 'relay-manifest.json');
    const foreignWrapperPath = path.join(scratchRoot, 'foreign-owner', 'host.cmd');
    fs.mkdirSync(path.dirname(foreignManifestPath), { recursive: true });
    fs.writeFileSync(foreignWrapperPath, '@echo off\n', 'utf-8');
    fs.writeFileSync(foreignManifestPath, `${JSON.stringify({
      name: BROWSER_EXTENSION_RELAY_NATIVE_HOST_NAME,
      description: 'Foreign relay owner',
      path: foreignWrapperPath,
      type: 'stdio',
      allowed_origins: [],
    }, null, 2)}\n`, 'utf-8');
    registry.readManifestPath.mockReturnValue({ state: 'path', path: foreignManifestPath });
    const manager = new ExtensionRelayNativeRegistration({
      userDataPath: path.join(scratchRoot, 'worker'),
      chromeNativeMessagingDir,
      hostCommand: { exe: AIO_MCP, args: ['native-host'] },
      registry,
      logger,
      now: () => now,
    });

    const summary = manager.checkAndRepair({
      enabled: true,
      socketPath: path.join(scratchRoot, 'relay.sock'),
      extensionToken: 'extension-token',
      legacyNameRegistration: true,
    });

    expect(summary).toMatchObject({
      registration: 'repaired',
    });
    expect(registry.registerHost).toHaveBeenCalledWith(
      BROWSER_EXTENSION_RELAY_NATIVE_HOST_NAME,
      expectedManifestPath,
    );
    expect(JSON.parse(fs.readFileSync(expectedManifestPath, 'utf-8'))).toMatchObject({
      name: BROWSER_EXTENSION_RELAY_NATIVE_HOST_NAME,
    });
    expect(JSON.parse(fs.readFileSync(foreignManifestPath, 'utf-8'))).toMatchObject({
      path: foreignWrapperPath,
    });
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('reports registration errors when the Windows registry write fails', () => {
    const registry = makeRegistry();
    registry.registerHost.mockReturnValue(false);
    const logger = makeLogger();
    const manager = new ExtensionRelayNativeRegistration({
      userDataPath: path.join(scratchRoot, 'worker'),
      chromeNativeMessagingDir: path.join(scratchRoot, 'Chrome', 'NativeMessagingHosts'),
      hostCommand: { exe: AIO_MCP, args: ['native-host'] },
      registry,
      logger,
      now: () => now,
    });

    const summary = manager.checkAndRepair({
      enabled: true,
      socketPath: path.join(scratchRoot, 'relay.sock'),
      extensionToken: 'extension-token',
      legacyNameRegistration: true,
    });

    expect(summary).toMatchObject({
      registration: 'error',
      registrationError: `windows_native_messaging_registration_failed:${BROWSER_EXTENSION_RELAY_NATIVE_HOST_NAME}`,
    });
    expect(logger.warn).toHaveBeenCalledWith(
      '[WorkerExtensionRelay] Native-host registration check failed',
      expect.objectContaining({
        hostName: BROWSER_EXTENSION_RELAY_NATIVE_HOST_NAME,
        error: `windows_native_messaging_registration_failed:${BROWSER_EXTENSION_RELAY_NATIVE_HOST_NAME}`,
      }),
    );
  });

  it('marks registry flapping to a foreign manifest contested after repeated repairs without log spam', () => {
    const registry = makeRegistry();
    const logger = makeLogger();
    const chromeNativeMessagingDir = path.join(scratchRoot, 'Chrome', 'NativeMessagingHosts');
    const expectedManifestPath = browserExtensionNativeHostManifestPath(
      chromeNativeMessagingDir,
      BROWSER_EXTENSION_RELAY_NATIVE_HOST_NAME,
    );
    const foreignManifestPath = path.join(scratchRoot, 'foreign-owner', 'relay-manifest.json');
    const foreignWrapperPath = path.join(scratchRoot, 'foreign-owner', 'host.cmd');
    fs.mkdirSync(path.dirname(foreignManifestPath), { recursive: true });
    fs.writeFileSync(foreignWrapperPath, '@echo off\n', 'utf-8');
    fs.writeFileSync(foreignManifestPath, `${JSON.stringify({
      name: BROWSER_EXTENSION_RELAY_NATIVE_HOST_NAME,
      description: 'Foreign relay owner',
      path: foreignWrapperPath,
      type: 'stdio',
      allowed_origins: [],
    }, null, 2)}\n`, 'utf-8');
    registry.readManifestPath.mockReturnValue({ state: 'path', path: foreignManifestPath });
    const manager = new ExtensionRelayNativeRegistration({
      userDataPath: path.join(scratchRoot, 'worker'),
      chromeNativeMessagingDir,
      hostCommand: { exe: AIO_MCP, args: ['native-host'] },
      registry,
      logger,
      now: () => now,
    });
    const config = {
      enabled: true,
      socketPath: path.join(scratchRoot, 'relay.sock'),
      extensionToken: 'extension-token',
      legacyNameRegistration: true,
    };

    expect(manager.checkAndRepair(config).registration).toBe('repaired');
    now += 60_000;
    expect(manager.checkAndRepair(config).registration).toBe('repaired');
    now += 60_000;
    expect(manager.checkAndRepair(config).registration).toBe('repaired');
    now += 60_000;
    expect(manager.checkAndRepair(config).registration).toBe('contested');
    now += 60_000;
    expect(manager.checkAndRepair(config).registration).toBe('contested');

    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn.mock.calls[0][0]).toContain('contested');
    expect(registry.registerHost).toHaveBeenCalledTimes(5);
    expect(registry.registerHost).toHaveBeenCalledWith(
      BROWSER_EXTENSION_RELAY_NATIVE_HOST_NAME,
      expectedManifestPath,
    );
    expect(registry.registerHost).not.toHaveBeenCalledWith(
      BROWSER_EXTENSION_NATIVE_HOST_NAME,
      expect.any(String),
    );
    expect(JSON.parse(fs.readFileSync(foreignManifestPath, 'utf-8'))).toMatchObject({
      path: foreignWrapperPath,
    });
  });

  describe('prepareLegacyExtensionRelayNativeHostRuntime', () => {
    it('takes over a DEAD foreign manifest whose wrapper is gone', () => {
      const chromeDir = path.join(scratchRoot, 'Chrome', 'NativeMessagingHosts');
      const manifestPath = browserExtensionNativeHostManifestPath(
        chromeDir,
        BROWSER_EXTENSION_NATIVE_HOST_NAME,
      );
      fs.mkdirSync(chromeDir, { recursive: true });
      fs.writeFileSync(manifestPath, JSON.stringify({
        name: BROWSER_EXTENSION_NATIVE_HOST_NAME,
        path: path.join(scratchRoot, 'harness-app', 'gone.cmd'),
        type: 'stdio',
      }));
      const logger = makeLogger();

      prepareLegacyExtensionRelayNativeHostRuntime({
        userDataPath: path.join(scratchRoot, 'worker'),
        socketPath: path.join(scratchRoot, 'relay.sock'),
        extensionToken: 'extension-token',
        hostCommand: { exe: AIO_MCP, args: ['native-host'] },
        chromeNativeMessagingDir: chromeDir,
        logger,
      });

      const rewritten = JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as { path: string };
      expect(rewritten.path).toContain(path.join('worker', 'browser-gateway', 'native-host'));
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('Taking over DEAD foreign'),
        expect.objectContaining({ reason: 'wrapper_missing' }),
      );
    });

    it('takes over a foreign manifest whose runtime targets a dead socket (windows-pc incident)', () => {
      const chromeDir = path.join(scratchRoot, 'Chrome', 'NativeMessagingHosts');
      const manifestPath = browserExtensionNativeHostManifestPath(
        chromeDir,
        BROWSER_EXTENSION_NATIVE_HOST_NAME,
      );
      const foreignDir = path.join(scratchRoot, 'harness-app');
      const foreignWrapper = path.join(foreignDir, 'ai-orchestrator-browser-host.cmd');
      const foreignRuntime = path.join(foreignDir, 'runtime.json');
      fs.mkdirSync(foreignDir, { recursive: true });
      fs.writeFileSync(foreignWrapper, [
        '@echo off',
        `set AI_ORCHESTRATOR_BROWSER_NATIVE_CONFIG=${foreignRuntime}`,
        '"node" "host.js" %*',
        '',
      ].join('\r\n'));
      fs.writeFileSync(foreignRuntime, JSON.stringify({
        socketPath: path.join(scratchRoot, 'no-longer-listening.pipe'),
        extensionToken: 'stale-token',
        updatedAt: 1,
      }));
      fs.mkdirSync(chromeDir, { recursive: true });
      fs.writeFileSync(manifestPath, JSON.stringify({
        name: BROWSER_EXTENSION_NATIVE_HOST_NAME,
        path: foreignWrapper,
        type: 'stdio',
      }));
      const logger = makeLogger();

      prepareLegacyExtensionRelayNativeHostRuntime({
        userDataPath: path.join(scratchRoot, 'worker'),
        socketPath: path.join(scratchRoot, 'relay.sock'),
        extensionToken: 'extension-token',
        hostCommand: { exe: AIO_MCP, args: ['native-host'] },
        chromeNativeMessagingDir: chromeDir,
        logger,
      });

      const rewritten = JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as { path: string };
      expect(rewritten.path).toContain(path.join('worker', 'browser-gateway', 'native-host'));
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('Taking over DEAD foreign'),
        expect.objectContaining({ reason: 'socket_missing', ownerPath: foreignWrapper }),
      );
    });

    it('leaves a LIVE foreign manifest alone and warns only once across cycles', () => {
      const chromeDir = path.join(scratchRoot, 'Chrome', 'NativeMessagingHosts');
      const manifestPath = browserExtensionNativeHostManifestPath(
        chromeDir,
        BROWSER_EXTENSION_NATIVE_HOST_NAME,
      );
      const foreignDir = path.join(scratchRoot, 'harness-app');
      const foreignWrapper = path.join(foreignDir, 'ai-orchestrator-browser-host.cmd');
      const foreignRuntime = path.join(foreignDir, 'runtime.json');
      const liveSocket = path.join(foreignDir, 'live.sock');
      fs.mkdirSync(foreignDir, { recursive: true });
      fs.writeFileSync(foreignWrapper, [
        '@echo off',
        `set AI_ORCHESTRATOR_BROWSER_NATIVE_CONFIG=${foreignRuntime}`,
        '"node" "host.js" %*',
        '',
      ].join('\r\n'));
      fs.writeFileSync(foreignRuntime, JSON.stringify({
        socketPath: liveSocket,
        extensionToken: 'live-token',
        updatedAt: 1,
      }));
      fs.writeFileSync(liveSocket, ''); // stands in for a listening socket
      fs.mkdirSync(chromeDir, { recursive: true });
      const foreignManifest = JSON.stringify({
        name: BROWSER_EXTENSION_NATIVE_HOST_NAME,
        path: foreignWrapper,
        type: 'stdio',
      });
      fs.writeFileSync(manifestPath, foreignManifest);
      const logger = makeLogger();
      const warnedFailures = new Set<string>();

      for (let cycle = 0; cycle < 3; cycle += 1) {
        prepareLegacyExtensionRelayNativeHostRuntime({
          userDataPath: path.join(scratchRoot, 'worker'),
          socketPath: path.join(scratchRoot, 'relay.sock'),
          extensionToken: 'extension-token',
          hostCommand: { exe: AIO_MCP, args: ['native-host'] },
          chromeNativeMessagingDir: chromeDir,
          logger,
          warnedFailures,
        });
      }

      expect(fs.readFileSync(manifestPath, 'utf-8')).toBe(foreignManifest);
      expect(logger.warn).toHaveBeenCalledTimes(1);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('Leaving live foreign'),
        expect.objectContaining({ reason: 'socket_present' }),
      );
    });

    it('treats an unrecognized foreign wrapper as alive (never takes over what it cannot judge)', () => {
      const chromeDir = path.join(scratchRoot, 'Chrome', 'NativeMessagingHosts');
      const manifestPath = browserExtensionNativeHostManifestPath(
        chromeDir,
        BROWSER_EXTENSION_NATIVE_HOST_NAME,
      );
      const foreignWrapper = path.join(scratchRoot, 'other-vendor', 'host.sh');
      fs.mkdirSync(path.dirname(foreignWrapper), { recursive: true });
      fs.writeFileSync(foreignWrapper, '#!/bin/sh\nexec /usr/bin/other-host "$@"\n');
      fs.mkdirSync(chromeDir, { recursive: true });
      const foreignManifest = JSON.stringify({
        name: BROWSER_EXTENSION_NATIVE_HOST_NAME,
        path: foreignWrapper,
        type: 'stdio',
      });
      fs.writeFileSync(manifestPath, foreignManifest);
      const logger = makeLogger();

      prepareLegacyExtensionRelayNativeHostRuntime({
        userDataPath: path.join(scratchRoot, 'worker'),
        socketPath: path.join(scratchRoot, 'relay.sock'),
        extensionToken: 'extension-token',
        hostCommand: { exe: AIO_MCP, args: ['native-host'] },
        chromeNativeMessagingDir: chromeDir,
        logger,
      });

      expect(fs.readFileSync(manifestPath, 'utf-8')).toBe(foreignManifest);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('Leaving live foreign'),
        expect.objectContaining({ reason: 'wrapper_unrecognized' }),
      );
    });
  });

  function makeRegistry() {
    return {
      readManifestPath: vi.fn((): WindowsNativeMessagingRegistration => ({ state: 'absent' })),
      registerHost: vi.fn(() => true),
      unregisterHost: vi.fn(() => true),
    };
  }

  function makeLogger() {
    return {
      info: vi.fn(),
      warn: vi.fn(),
    };
  }
});
