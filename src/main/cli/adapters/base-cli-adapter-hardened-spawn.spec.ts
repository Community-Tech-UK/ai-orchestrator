/**
 * WS13 — hardened (Seatbelt) spawn wrap at the BaseCliAdapter choke point.
 *
 * Uses the same intercepted-spawn harness as the cwd-guard spec so no child
 * process is ever created. The macOS-only wrap test is gated with runIf; the
 * fail-closed behavior is covered platform-independently in seatbelt.spec.ts.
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
  const mocked = {
    ...actual,
    spawn: (...args: unknown[]) => spawnMock(...args),
  };
  return { ...mocked, default: mocked };
});

import { BaseCliAdapter } from './base-cli-adapter';
import type {
  CliAdapterConfig,
  CliCapabilities,
  CliMessage,
  CliResponse,
  CliStatus,
} from './base-cli-adapter';
import { SANDBOX_EXEC_PATH } from '../../sandbox/seatbelt';
import { isSignalFenceAvailable, unwrapSignalFence } from '../../sandbox/signal-fence';
import { _setSignalFenceSettingForTesting } from '../../sandbox/signal-fence-setting';
import type { ChildProcess } from 'child_process';

function makeFakeProc(): ChildProcess {
  const proc = new EventEmitter() as EventEmitter & {
    stdout: PassThrough;
    stderr: PassThrough;
    stdin: PassThrough;
    pid: number;
  };
  proc.stdout = new PassThrough();
  proc.stderr = new PassThrough();
  proc.stdin = new PassThrough();
  proc.pid = 4242;
  return proc as unknown as ChildProcess;
}

class TestAdapter extends BaseCliAdapter {
  constructor(config: CliAdapterConfig) {
    super(config);
  }
  getName(): string { return 'test'; }
  getCapabilities(): CliCapabilities {
    return {
      streaming: false, toolUse: false, fileAccess: false, shellExecution: false,
      multiTurn: false, vision: false, codeExecution: false, contextWindow: 0, outputFormats: [],
    };
  }
  async checkStatus(): Promise<CliStatus> { return { available: true }; }
  async sendMessage(): Promise<CliResponse> { throw new Error('not used'); }
  sendMessageStream(): AsyncIterable<string> { throw new Error('not used'); }
  parseOutput(): CliResponse { throw new Error('not used'); }
  protected buildArgs(_message: CliMessage): string[] { return []; }
  protected async sendInputImpl(): Promise<void> { /* not used */ }

  spawnForTest(args: string[]): ChildProcess {
    return this.spawnProcess(args);
  }
}

/** Hands a login in, the way ClaudeCliAdapter does for a hardened session or an account on its one-year token. */
class HandOffAdapter extends TestAdapter {
  protected override handedInLoginEnv(): Record<string, string> {
    return { CLAUDE_CODE_OAUTH_TOKEN: 'handed-in-placeholder' };
  }
}

describe('BaseCliAdapter hardened spawn wrap', () => {
  it('returns a defensive configured jail-root copy and distinguishes an empty configured jail', () => {
    const adapter = new TestAdapter({ command: 'fake-cli' });
    expect(adapter.isHardenedModeConfigured()).toBe(false);
    expect(adapter.getHardenedWritableRoots()).toBeUndefined();
    const configured = [tmpdir()];
    adapter.configureHardenedMode({ writableRoots: configured });
    configured.push('/not-granted');
    const copy = adapter.getHardenedWritableRoots() as string[];
    copy.push('/also-not-granted');
    expect(adapter.getHardenedWritableRoots()).toEqual([tmpdir()]);
    adapter.configureHardenedMode({ writableRoots: [] });
    expect(adapter.isHardenedModeConfigured()).toBe(true);
    expect(adapter.getHardenedWritableRoots()).toEqual([]);
  });
  afterEach(() => {
    spawnMock.mockReset();
    _setSignalFenceSettingForTesting(null);
  });

  it('spawns the raw command when this session has the fence turned off', () => {
    spawnMock.mockReturnValue(makeFakeProc());
    const adapter = new TestAdapter({ command: 'fake-cli', cwd: tmpdir() });
    expect(adapter.isSignalFenceWanted()).toBe(true);
    adapter.disableSessionSignalFence();
    expect(adapter.isSignalFenceWanted()).toBe(false);

    adapter.spawnForTest(['--print']);

    expect(spawnMock.mock.calls[0][0]).toBe('fake-cli');
    expect(spawnMock.mock.calls[0][1]).toEqual(['--print']);
  });

  it('spawns the raw command when the operator switch is off for every session', () => {
    _setSignalFenceSettingForTesting(false);
    spawnMock.mockReturnValue(makeFakeProc());
    const adapter = new TestAdapter({ command: 'fake-cli', cwd: tmpdir() });
    expect(adapter.isSignalFenceWanted()).toBe(false);

    adapter.spawnForTest(['--print']);

    expect(spawnMock.mock.calls[0][0]).toBe('fake-cli');
    expect(spawnMock.mock.calls[0][1]).toEqual(['--print']);
  });

  it.runIf(process.platform === 'darwin')(
    'keeps the hardened jail when the fence is turned off',
    () => {
      _setSignalFenceSettingForTesting(false);
      spawnMock.mockReturnValue(makeFakeProc());
      const adapter = new TestAdapter({ command: 'fake-cli', cwd: tmpdir() });
      adapter.disableSessionSignalFence();
      adapter.configureHardenedMode({ writableRoots: [tmpdir()] });

      adapter.spawnForTest(['--print']);

      expect(spawnMock.mock.calls[0][0]).toBe(SANDBOX_EXEC_PATH);
      const args = spawnMock.mock.calls[0][1] as string[];
      expect(args[args.indexOf('-p') + 1]).toContain('(deny default)');
    },
  );

  it('signal-fences a non-hardened spawn where the fence can start and leaves it raw elsewhere', () => {
    spawnMock.mockReturnValue(makeFakeProc());
    const adapter = new TestAdapter({ command: 'fake-cli', cwd: tmpdir() });

    adapter.spawnForTest(['--print']);

    expect(spawnMock).toHaveBeenCalledTimes(1);
    const command = spawnMock.mock.calls[0][0] as string;
    const args = spawnMock.mock.calls[0][1] as string[];
    if (isSignalFenceAvailable()) {
      expect(command).toBe(SANDBOX_EXEC_PATH);
      expect(unwrapSignalFence(command, args)).toEqual({ command: 'fake-cli', args: ['--print'] });
      const policy = args[args.indexOf('-p') + 1];
      expect(policy).toContain('(deny signal)');
      expect(policy).not.toContain('(deny default)');
    } else {
      expect(command).toBe('fake-cli');
      expect(args).toEqual(['--print']);
    }
  });

  it('rejects a hardened Claude spawn whose caller-supplied config dir is not granted', () => {
    spawnMock.mockReturnValue(makeFakeProc());
    const adapter = new TestAdapter({
      command: 'claude',
      cwd: tmpdir(),
      env: { CLAUDE_CONFIG_DIR: '/definitely/ungranted/claude-config' },
    });
    adapter.configureHardenedMode({ writableRoots: [tmpdir()] });

    expect(() => adapter.spawnForTest(['--print'])).toThrow(/CLAUDE_CONFIG_DIR.*outside.*writable roots/);
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it('rejects an ungranted CLAUDE_CONFIG_DIR inherited from the app environment', () => {
    spawnMock.mockReturnValue(makeFakeProc());
    const previous = process.env['CLAUDE_CONFIG_DIR'];
    process.env['CLAUDE_CONFIG_DIR'] = '/definitely/ungranted/ambient-config';
    try {
      const adapter = new TestAdapter({ command: 'claude', cwd: tmpdir() });
      adapter.configureHardenedMode({ writableRoots: [tmpdir()] });

      expect(() => adapter.spawnForTest(['--print'])).toThrow(/CLAUDE_CONFIG_DIR.*outside.*writable roots/);
      expect(spawnMock).not.toHaveBeenCalled();
    } finally {
      if (previous === undefined) delete process.env['CLAUDE_CONFIG_DIR'];
      else process.env['CLAUDE_CONFIG_DIR'] = previous;
    }
  });

  it.runIf(process.platform === 'darwin')(
    'wraps the spawn in sandbox-exec when hardened mode is configured',
    () => {
      spawnMock.mockReturnValue(makeFakeProc());
      const adapter = new TestAdapter({ command: 'fake-cli', cwd: tmpdir() });
      adapter.configureHardenedMode({ writableRoots: [tmpdir()] });

      adapter.spawnForTest(['--print']);

      expect(spawnMock).toHaveBeenCalledTimes(1);
      expect(spawnMock.mock.calls[0][0]).toBe(SANDBOX_EXEC_PATH);
      const args = spawnMock.mock.calls[0][1] as string[];
      // The real CLI rides after the `--` separator, untouched.
      expect(args.slice(args.indexOf('--') + 1)).toEqual(['fake-cli', '--print']);
      // Writable roots ride -D params, never the policy text — and they are
      // realpath'd (LT-027): on macOS `os.tmpdir()` is a symlink, and Seatbelt
      // matches `subpath` against the real path, so granting the unresolved
      // path granted nothing at all.
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const realTmp = (require('node:fs') as typeof import('node:fs')).realpathSync(tmpdir());
      expect(args).toContain(`WRITABLE_ROOT_0=${realTmp}`);
      const policy = args[args.indexOf('-p') + 1];
      expect(policy).toContain('(deny default)');
      // Assert BOTH forms: the realpath contains the unresolved path as a
      // substring, so checking only the resolved one would stop catching
      // interpolation of the unresolved form.
      expect(policy).not.toContain(realTmp);
      expect(policy).not.toContain(tmpdir());
    },
  );

  it.runIf(process.platform !== 'darwin')(
    'fails closed on non-macOS platforms when hardened mode is configured',
    () => {
      const adapter = new TestAdapter({ command: 'fake-cli', cwd: tmpdir() });
      adapter.configureHardenedMode({ writableRoots: [tmpdir()] });

      expect(() => adapter.spawnForTest(['--print'])).toThrow(/refusing to spawn unsandboxed/);
      expect(spawnMock).not.toHaveBeenCalled();
    },
  );

  it.runIf(process.platform === 'darwin')(
    'adds the host\'s login hand-off after the ambient auth strip, hardened or not, and nothing when none is handed in',
    () => {
      spawnMock.mockReturnValue(makeFakeProc());
      const config = { command: 'fake-cli', cwd: tmpdir(), envRemove: ['CLAUDE_CODE_OAUTH_TOKEN'] };
      const hardened = new HandOffAdapter(config);
      hardened.configureHardenedMode({ writableRoots: [tmpdir()] });
      const plain = new HandOffAdapter(config);
      const none = new TestAdapter(config);

      hardened.spawnForTest(['--print']);
      plain.spawnForTest(['--print']);
      none.spawnForTest(['--print']);

      const envOf = (call: number) => (spawnMock.mock.calls[call][2] as { env: NodeJS.ProcessEnv }).env;
      expect(envOf(0)['CLAUDE_CODE_OAUTH_TOKEN']).toBe('handed-in-placeholder');
      expect(envOf(1)['CLAUDE_CODE_OAUTH_TOKEN']).toBe('handed-in-placeholder');
      expect(envOf(2)['CLAUDE_CODE_OAUTH_TOKEN']).toBeUndefined();
    },
  );
});
