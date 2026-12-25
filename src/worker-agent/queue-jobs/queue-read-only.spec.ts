import { existsSync, readdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocalInstanceManager } from '../local-instance-manager';
import { WorkerRpcDispatcher } from '../worker-rpc-dispatcher';
import { RPC_ERROR_CODES } from '../../main/remote-node/worker-node-rpc';
import { resolveWindowsSpawn } from '../../main/cli/adapters/windows-cli-spawn';

const mocks = vi.hoisted(() => ({ login: vi.fn(), account: vi.fn(), exec: vi.fn() }));
vi.mock('../../main/cli/adapters/claude-hardened-login', () => ({ prepareHandedInClaudeLoginEnv: mocks.login }));
vi.mock('../worker-account-route', () => ({ materializeWorkerAccountRoute: mocks.account }));
vi.mock('../../main/cli/adapters/windows-cli-spawn', () => ({ resolveWindowsSpawn: vi.fn() }));
vi.mock('node:child_process', async importOriginal => ({ ...await importOriginal<object>(), execFile: mocks.exec }));
afterEach(() => vi.resetAllMocks());

function fixture() {
  const manager = new LocalInstanceManager([], 1);
  const sendResult = vi.fn();
  const sendError = vi.fn();
  const dispatcher = new WorkerRpcDispatcher({ config: { nodeId: 'node' }, instanceManager: manager, sendResult, sendError } as never);
  const params = { requestId: randomUUID(), version: 1, nodeId: 'node', input: 'read this', role: 'live', binding: 'round', profileId: 'legacy' };
  const request = { jsonrpc: '2.0' as const, method: 'queue.readOnly', params, id: 1, scope: 'service' as const };
  mocks.login.mockResolvedValue({});
  vi.mocked(resolveWindowsSpawn).mockImplementation((command, args) => ({ command, args, shell: false, detached: false }));
  mocks.account.mockResolvedValue({ provider: 'claude', profileId: 'legacy' });
  return { manager, sendResult, sendError, request, dispatcher };
}
describe('one isolated worker turn', () => {
  it('starts the resolved Windows command directly with empty tool and setting arguments', async () => {
    const { dispatcher, request, sendResult } = fixture();
    vi.mocked(resolveWindowsSpawn).mockImplementationOnce((_, args) => ({
      command: 'node.exe', args: ['cli.js', ...args], shell: false, detached: false,
    }));
    const end = vi.fn();
    mocks.exec.mockImplementation((_cmd, _args, _options, cb) => {
      cb(null, JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'answer' }));
      return { stdin: { end, on: vi.fn() }, kill: vi.fn() };
    });
    await dispatcher.handleRpcRequest(request);
    const [command, args, options] = mocks.exec.mock.calls[0];
    expect(command).toBe('node.exe');
    expect(args.slice(0, 7)).toEqual(['cli.js', '-p', '--tools', '', '--strict-mcp-config', '--setting-sources', '']);
    expect(options.shell).toBeFalsy();
    expect(end).toHaveBeenCalledWith(request.params.input);
    expect(sendResult).toHaveBeenCalledOnce();
  });
  it('does not use a shell when a Windows shim cannot be resolved', async () => {
    const { dispatcher, request, sendError } = fixture();
    vi.mocked(resolveWindowsSpawn).mockReturnValueOnce({ command: 'claude', args: [], shell: true, detached: false });
    await dispatcher.handleRpcRequest(request);
    expect(mocks.exec).not.toHaveBeenCalled();
    expect(sendError).toHaveBeenCalledOnce();
  });
  it('validates capability request, scope and destination before using a sign-in', async () => {
    const { dispatcher, request, sendError } = fixture();
    await dispatcher.handleRpcRequest({ ...request, scope: 'instance' });
    expect(sendError).toHaveBeenCalledWith(1, RPC_ERROR_CODES.UNAUTHORIZED, expect.any(String));
    for (const patch of [{ nodeId: 'different' }, { version: 2 }, { tools: ['all'] }, { model: '--help' },
      { role: 'author' }, { input: 'x'.repeat(128_001) }, { profileId: '../outside' }]) {
      await dispatcher.handleRpcRequest({ ...request, params: { ...request.params, ...patch } });
    }
    expect(sendError).toHaveBeenCalledTimes(8);
    expect(mocks.account).not.toHaveBeenCalled();
  });
  it('uses only stdin and one empty folder, enforces capacity and removes it before returning', async () => {
    const { dispatcher, request, sendError, sendResult, manager } = fixture();
    let done!: (error: unknown, output: string) => void;
    const end = vi.fn();
    mocks.exec.mockImplementation((_cmd, _args, _options, cb) => {
      done = cb;
      return { stdin: { end, on: vi.fn() }, kill: vi.fn() };
    });
    const pending = dispatcher.handleRpcRequest(request);
    await vi.waitFor(() => expect(mocks.exec).toHaveBeenCalledOnce());
    const [command, args, options] = mocks.exec.mock.calls[0];
    expect(command).toBe('claude');
    expect(args).toEqual(expect.arrayContaining(['--tools', '', '--strict-mcp-config', '--no-session-persistence']));
    expect(args).not.toContain(request.params.input);
    expect(end).toHaveBeenCalledWith(request.params.input);
    expect(readdirSync(options.cwd)).toEqual([]);
    expect(options.env.HOME).toBe(options.cwd);
    expect(options.env.AIO_BROWSER_URL).toBeUndefined();
    expect(options.env.CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG).toBe('1');
    expect(manager.getInstanceCount()).toBe(1);
    await dispatcher.handleRpcRequest({ ...request, id: 2 });
    expect(sendError).toHaveBeenCalledWith(2, RPC_ERROR_CODES.INTERNAL_ERROR, expect.stringContaining('capacity'));
    done(null, JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'answer' }));
    await pending;
    expect(manager.getInstanceCount()).toBe(0);
    expect(existsSync(options.cwd)).toBe(false);
    expect(sendResult).toHaveBeenCalledWith(1, expect.objectContaining({ requestId: request.params.requestId, output: 'answer' }));
    expect(sendResult.mock.calls[0][1]).not.toHaveProperty('input');
  });
  it('refuses missing sign-in before launching a command', async () => {
    const { dispatcher, request, sendError } = fixture();
    mocks.login.mockResolvedValue(null);
    await dispatcher.handleRpcRequest(request);
    expect(sendError).toHaveBeenCalledOnce();
    expect(mocks.exec).not.toHaveBeenCalled();
  });
});
