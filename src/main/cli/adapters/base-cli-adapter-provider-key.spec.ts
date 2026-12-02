/**
 * Route A at the BaseCliAdapter choke point: a Copilot or Cursor spawn gets the account's key from the host's key source,
 * after the ambient-token strip, and a spawn with no key signs in the way it always did.
 */
import { EventEmitter } from 'events';
import { PassThrough } from 'stream';
import { tmpdir } from 'os';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../logging/logger', () => ({
  getLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() }),
}));

const spawnMock = vi.hoisted(() => vi.fn());
vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('child_process')>();
  const mocked = { ...actual, spawn: (...args: unknown[]) => spawnMock(...args) };
  return { ...mocked, default: mocked };
});

import { BaseCliAdapter } from './base-cli-adapter';
import type { CliAdapterConfig, CliCapabilities, CliMessage, CliResponse, CliStatus } from './base-cli-adapter';
import { setProviderKeySource } from '../../providers/account-pool/provider-key-source';
import { setProviderKeyMissingNotifier } from '../../providers/account-pool/provider-key-hand-in';
import { COPILOT_STRIPPED_AUTH_ENV_VARS } from './adapter-spawn-helpers';
import type { ChildProcess } from 'child_process';

const KEY = `github_pat_${'A'.repeat(40)}`;

function fakeProc(): ChildProcess {
  const proc = new EventEmitter() as EventEmitter & { stdout: PassThrough; stderr: PassThrough; stdin: PassThrough; pid: number };
  proc.stdout = new PassThrough(); proc.stderr = new PassThrough(); proc.stdin = new PassThrough(); proc.pid = 4242;
  return proc as unknown as ChildProcess;
}

class TestAdapter extends BaseCliAdapter {
  getName(): string { return 'test'; }
  getCapabilities(): CliCapabilities {
    return { streaming: false, toolUse: false, fileAccess: false, shellExecution: false, multiTurn: false, vision: false, codeExecution: false, contextWindow: 0, outputFormats: [] };
  }
  async checkStatus(): Promise<CliStatus> { return { available: true }; }
  async sendMessage(): Promise<CliResponse> { throw new Error('not used'); }
  sendMessageStream(): AsyncIterable<string> { throw new Error('not used'); }
  parseOutput(): CliResponse { throw new Error('not used'); }
  protected buildArgs(_message: CliMessage): string[] { return []; }
  protected async sendInputImpl(): Promise<void> { /* not used */ }
  async spawnWithKey(): Promise<void> {
    await this.prepareHandedInKey();
    this.spawnProcess([]);
  }
}

const envOfLastSpawn = () => (spawnMock.mock.calls.at(-1)![2] as { env: NodeJS.ProcessEnv }).env;
const config = (providerKey?: CliAdapterConfig['providerKey']): CliAdapterConfig => ({
  command: 'fake-cli', cwd: tmpdir(), envRemove: COPILOT_STRIPPED_AUTH_ENV_VARS, ...(providerKey ? { providerKey } : {}),
});

afterEach(() => { spawnMock.mockReset(); setProviderKeySource(null); setProviderKeyMissingNotifier(null); });

describe('a handed-in provider key at spawn', () => {
  it('sets the Copilot token variable after the strip, from the account\'s own key', async () => {
    spawnMock.mockReturnValue(fakeProc());
    const source = vi.fn(async () => KEY);
    setProviderKeySource(source);
    await new TestAdapter(config({ tool: 'copilot', accountId: 'work-1a2b' })).spawnWithKey();
    expect(source).toHaveBeenCalledExactlyOnceWith('copilot', 'work-1a2b');
    expect(envOfLastSpawn()['COPILOT_GITHUB_TOKEN']).toBe(KEY);
  });

  it('sets the Cursor key variable for a Cursor account', async () => {
    spawnMock.mockReturnValue(fakeProc());
    setProviderKeySource(async () => 'k'.repeat(30));
    await new TestAdapter(config({ tool: 'cursor', accountId: 'default' })).spawnWithKey();
    expect(envOfLastSpawn()['CURSOR_API_KEY']).toBe('k'.repeat(30));
  });

  it('sets nothing, and still starts, when there is no key, no source or a source that fails', async () => {
    spawnMock.mockReturnValue(fakeProc());
    for (const source of [null, async () => null, async () => { throw new Error(KEY); }]) {
      setProviderKeySource(source);
      await new TestAdapter(config({ tool: 'copilot', accountId: 'work-1a2b' })).spawnWithKey();
      expect(envOfLastSpawn()['COPILOT_GITHUB_TOKEN']).toBeUndefined();
    }
    expect(spawnMock).toHaveBeenCalledTimes(3);
  });

  it('asks nothing of the source for a tool that has no key route', async () => {
    spawnMock.mockReturnValue(fakeProc());
    const source = vi.fn(async () => KEY);
    setProviderKeySource(source);
    await new TestAdapter(config()).spawnWithKey();
    expect(source).not.toHaveBeenCalled();
  });

  it('reads the key afresh for each spawn, so a replaced key is used at once and a removed one is not', async () => {
    spawnMock.mockReturnValue(fakeProc());
    const adapter = new TestAdapter(config({ tool: 'copilot', accountId: 'work-1a2b' }));
    setProviderKeySource(async () => KEY);
    await adapter.spawnWithKey();
    expect(envOfLastSpawn()['COPILOT_GITHUB_TOKEN']).toBe(KEY);
    setProviderKeySource(async () => null);
    await adapter.spawnWithKey();
    expect(envOfLastSpawn()['COPILOT_GITHUB_TOKEN']).toBeUndefined();
  });

  it('raises the missing-key message for a session started here with no key, and not when a key is held', async () => {
    spawnMock.mockReturnValue(fakeProc());
    const noted = vi.fn();
    setProviderKeyMissingNotifier(noted);
    setProviderKeySource(async () => null);
    await new TestAdapter(config({ tool: 'cursor', accountId: 'default' })).spawnWithKey();
    expect(noted).toHaveBeenCalledExactlyOnceWith('cursor', 'default');
    noted.mockClear();
    setProviderKeySource(async () => KEY);
    await new TestAdapter(config({ tool: 'copilot', accountId: 'work-1a2b' })).spawnWithKey();
    expect(noted).not.toHaveBeenCalled();
  });
});
