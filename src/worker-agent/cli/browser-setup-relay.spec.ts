import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const LEGACY_HOST = 'com.ai_orchestrator.browser_gateway';

const mocks = vi.hoisted(() => ({
  prepared: [] as string[],
  asserted: [] as Array<{ manifestPath: string; force: boolean }>,
}));

// A computer where another install (the Harness app) already owns the legacy host manifest.
vi.mock('../../main/browser-gateway/browser-extension-native-runtime', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../main/browser-gateway/browser-extension-native-runtime')>();
  return {
    ...actual,
    assertBrowserExtensionNativeHostManifestWritable: (input: { manifestPath: string; force: boolean }) => {
      mocks.asserted.push({ manifestPath: input.manifestPath, force: input.force });
      if (!input.force && path.basename(input.manifestPath) === `${LEGACY_HOST}.json`) {
        throw new Error(`Refusing to overwrite existing Chrome native host manifest at ${input.manifestPath}`);
      }
    },
    prepareBrowserExtensionNativeHostRuntime: (input: { hostName: string }) => {
      mocks.prepared.push(input.hostName);
      return { manifestPath: `/tmp/${input.hostName}.json` };
    },
  };
});

// The temp folder stands in for the default worker home, where the legacy name is on by default.
vi.mock('../worker-home', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../worker-home')>();
  return { ...actual, isDefaultWorkerHome: () => true };
});

import { installExtensionRelay, setUpBrowserFeatures } from './browser-setup';

describe('installExtensionRelay when another install owns the legacy Chrome link', () => {
  let tempDir: string;
  let configPath: string;

  beforeEach(() => {
    mocks.prepared.length = 0;
    mocks.asserted.length = 0;
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aio-browser-relay-'));
    configPath = path.join(tempDir, 'worker-node.json');
    fs.writeFileSync(configPath, JSON.stringify({ nodeId: 'node-1', name: 'ct-test-mac' }));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  function relayConfig(): { enabled?: boolean; legacyNameRegistration?: boolean } {
    const config = JSON.parse(fs.readFileSync(configPath, 'utf-8')) as {
      extensionRelay: { enabled?: boolean; legacyNameRegistration?: boolean };
    };
    return config.extensionRelay;
  }

  it('turns the relay on under its own host name and leaves the other install alone', () => {
    const result = installExtensionRelay(configPath, false);

    expect(relayConfig()).toMatchObject({ enabled: true, legacyNameRegistration: false });
    expect(mocks.prepared).toHaveLength(1);
    expect(mocks.prepared).not.toContain(LEGACY_HOST);
    expect(result.note).toContain('left alone');
  });

  it('takes over the legacy link when forced', () => {
    const result = installExtensionRelay(configPath, true);

    expect(relayConfig()).toMatchObject({ enabled: true, legacyNameRegistration: true });
    expect(mocks.prepared).toContain(LEGACY_HOST);
    expect(result.note).toBeUndefined();
  });

  it('setup ends with a working relay, the note and the extension folder line, not a refusal', () => {
    const lines = setUpBrowserFeatures(configPath, {
      resolveChromePath: () => '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    });
    const text = lines.join('\n');

    expect(relayConfig()).toMatchObject({ enabled: true, legacyNameRegistration: false });
    expect(text).toContain('left alone');
    expect(text).toMatch(/Load the Chrome extension|resources\/browser-extension/);
    expect(text).not.toContain('was not set up');
  });
});
