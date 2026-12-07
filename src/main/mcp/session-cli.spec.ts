import { describe, expect, it, vi } from 'vitest';
import { runSessionCli } from './session-cli';
import { dispatchSessionCliRpc, isSessionCliRpcMethod } from './orchestrator-tools-rpc-session';

const METHOD = 'orchestrator_tools.session.set_provider';

describe('aio-mcp session', () => {
  it('sends set-provider to Harness and prints the plain answer', async () => {
    const call = vi.fn(async () => ({ sessionId: 'child', provider: 'codex', waitsForTurn: false }));
    const stdout = vi.fn();
    await runSessionCli(['set-provider', 'child', 'codex', '--model', 'gpt-5'], { client: { call }, stdout });
    expect(call).toHaveBeenCalledWith(METHOD, { sessionId: 'child', provider: 'codex', model: 'gpt-5' });
    expect(stdout).toHaveBeenCalledWith('Session child now runs on codex.\n');
  });

  it('says when a busy session will move, and prints JSON on request', async () => {
    const call = vi.fn(async () => ({ sessionId: 'child', provider: 'codex', waitsForTurn: true }));
    const stdout = vi.fn();
    await runSessionCli(['set-provider', 'child', 'codex'], { client: { call }, stdout });
    expect(stdout).toHaveBeenCalledWith('Session child is busy; it moves to codex when its turn ends.\n');
    await runSessionCli(['set-provider', 'child', 'codex', '--json'], { client: { call }, stdout });
    expect(JSON.parse(stdout.mock.calls[1]![0] as string)).toEqual({ sessionId: 'child', provider: 'codex', waitsForTurn: true });
  });

  it('passes Harness\'s refusal on unchanged', async () => {
    const call = vi.fn(async () => { throw new Error('This session works on a Linear ticket, so its provider can\'t be changed while it runs.'); });
    await expect(runSessionCli(['set-provider', 'worker', 'codex'], { client: { call }, stdout: vi.fn() }))
      .rejects.toThrow('This session works on a Linear ticket');
  });

  it.each([
    [['unknown']],
    [['set-provider', 'child']],
    [['set-provider', 'child', 'not-a-provider']],
    [['set-provider', 'child', 'codex', '--model']],
    [['set-provider', 'child', 'codex', '--force']],
  ])('refuses %j before asking Harness', async (argv) => {
    const call = vi.fn();
    await expect(runSessionCli(argv, { client: { call }, stdout: vi.fn() })).rejects.toThrow();
    expect(call).not.toHaveBeenCalled();
  });

  it('prints help without asking Harness', async () => {
    const call = vi.fn();
    const stdout = vi.fn();
    await runSessionCli(['--help'], { client: { call }, stdout });
    await runSessionCli(['set-provider', '--help'], { client: { call }, stdout });
    expect(stdout.mock.calls[0]![0]).toContain('aio-mcp session set-provider <session-id> <provider>');
    expect(stdout.mock.calls[1]![0]).toBe(stdout.mock.calls[0]![0]);
    expect(call).not.toHaveBeenCalled();
  });
});

describe('the session RPC method', () => {
  it('runs as the authenticated caller with a checked payload', async () => {
    expect(isSessionCliRpcMethod(METHOD)).toBe(true);
    const setProvider = vi.fn(async () => ({ sessionId: 'child', provider: 'codex', waitsForTurn: false }));
    await expect(dispatchSessionCliRpc(METHOD, 'caller', { sessionId: 'child', provider: 'codex' }, { setProvider }))
      .resolves.toEqual({ sessionId: 'child', provider: 'codex', waitsForTurn: false });
    expect(setProvider).toHaveBeenCalledWith('caller', { sessionId: 'child', provider: 'codex' });
  });

  it('refuses extra fields, an unknown provider and a missing app side', async () => {
    const setProvider = vi.fn();
    await expect(dispatchSessionCliRpc(METHOD, 'caller', { sessionId: 'child', provider: 'codex', parentId: 'x' }, { setProvider })).rejects.toThrow();
    await expect(dispatchSessionCliRpc(METHOD, 'caller', { sessionId: 'child', provider: 'nope' }, { setProvider })).rejects.toThrow();
    await expect(dispatchSessionCliRpc(METHOD, 'caller', { sessionId: 'child', provider: 'codex' }, null)).rejects.toThrow('Session commands are unavailable');
    expect(setProvider).not.toHaveBeenCalled();
  });
});
