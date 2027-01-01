import { describe, expect, it, vi } from 'vitest';
import { runSessionCli } from './session-cli';
import { dispatchSessionCliRpc, isSessionCliRpcMethod } from './orchestrator-tools-rpc-session';

function extraOperations() {
  return { listOpened: vi.fn(), send: vi.fn(), setAutoApprove: vi.fn(), closeCheck: vi.fn() };
}

const METHOD = 'orchestrator_tools.session.set_provider';
const ACCOUNT_METHOD = 'orchestrator_tools.session.set_account';

describe('aio-mcp session', () => {
  it('validates follow-ups, cleanup and explicit Auto-approve states as the authenticated caller', async () => {
    const operations = { ...extraOperations(), rehide: vi.fn(), setAccount: vi.fn(), setProvider: vi.fn() };
    operations.send.mockResolvedValue({ sessionId: 'chat' });
    operations.closeCheck.mockResolvedValue({ sessionId: 'chat' });
    operations.setAutoApprove.mockResolvedValue({ sessionId: 'chat', enabled: true, waitsForTurn: true });
    const call = vi.fn((method: string, args: Record<string, unknown>) =>
      dispatchSessionCliRpc(method, 'caller', args, operations));
    const deps = { client: { call }, stdout: vi.fn() };
    operations.listOpened.mockResolvedValue([]);
    await runSessionCli(['list-opened'], deps);
    expect(operations.listOpened).toHaveBeenCalledWith('caller');
    await runSessionCli(['send', 'chat', 'follow up'], deps);
    expect(operations.send).toHaveBeenCalledWith('caller', { sessionId: 'chat', message: 'follow up' });
    await runSessionCli(['set-auto-approve', 'chat', 'on'], deps);
    expect(operations.setAutoApprove).toHaveBeenCalledWith('caller', { sessionId: 'chat', enabled: true });
    await runSessionCli(['close-check', 'chat'], deps);
    expect(operations.closeCheck).toHaveBeenCalledWith('caller', { sessionId: 'chat' });
    await expect(call('orchestrator_tools.session.set_auto_approve', { sessionId: 'chat', enabled: true, caller: 'other' })).rejects.toThrow();
    expect(operations.setAutoApprove).toHaveBeenCalledOnce();
  });

  it('restores the hidden setting through the authenticated session command', async () => {
    const rehide = vi.fn(async () => ({ sessionId: 'check', changed: true }));
    const operations = { ...extraOperations(), rehide, setAccount: vi.fn(), setProvider: vi.fn() };
    const call = vi.fn((method: string, args: Record<string, unknown>) =>
      dispatchSessionCliRpc(method, 'caller', args, operations));
    const stdout = vi.fn();
    await runSessionCli(['rehide', 'check', '--json'], { client: { call }, stdout });
    expect(call).toHaveBeenCalledWith('orchestrator_tools.session.rehide', { sessionId: 'check' });
    expect(rehide).toHaveBeenCalledWith('caller', { sessionId: 'check' });
    expect(JSON.parse(stdout.mock.calls[0]![0] as string)).toEqual({ sessionId: 'check', changed: true });
    await expect(call('orchestrator_tools.session.rehide', { sessionId: 'check', caller: 'other' })).rejects.toThrow();
    expect(rehide).toHaveBeenCalledOnce();
  });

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

  it('sends set-account to Harness and prints the account\'s name', async () => {
    const call = vi.fn(async () => ({ sessionId: 'chat', account: 'CodexSUAS', waits: false }));
    const stdout = vi.fn();
    await runSessionCli(['set-account', 'chat', 'codexsuas'], { client: { call }, stdout });
    expect(call).toHaveBeenCalledWith(ACCOUNT_METHOD, { sessionId: 'chat', account: 'codexsuas' });
    expect(stdout).toHaveBeenCalledWith('Session chat is now on CodexSUAS.\n');
    await runSessionCli(['set-account', 'chat', 'codexsuas', '--json'], { client: { call }, stdout });
    expect(JSON.parse(stdout.mock.calls[1]![0] as string)).toEqual({ sessionId: 'chat', account: 'CodexSUAS', waits: false });
    await runSessionCli(['set-account', 'chat', 'codexsuas'], {
      client: { call: vi.fn(async () => ({ sessionId: 'chat', account: 'CodexSUAS', waits: true })) }, stdout,
    });
    expect(stdout).toHaveBeenLastCalledWith('Session chat hasn\'t moved yet. It is set to move to CodexSUAS once it is free, or after it next wakes if it is asleep. '
      + 'If it can\'t start again on its current account first, the move is dropped.\n');
  });

  it('passes Harness\'s refusal on unchanged', async () => {
    const call = vi.fn(async () => { throw new Error('This session works on a Linear ticket, so its provider can\'t be changed while it runs.'); });
    await expect(runSessionCli(['set-provider', 'worker', 'codex'], { client: { call }, stdout: vi.fn() }))
      .rejects.toThrow('This session works on a Linear ticket');
  });

  it.each([
    [['unknown']],
    [['send', 'chat', ' ']],
    [['set-auto-approve', 'chat', 'yes']],
    [['close-check', 'chat', 'extra']],
    [['rehide']],
    [['rehide', '--all']],
    [['rehide', 'check', 'other']],
    [['set-provider', 'child']],
    [['set-provider', 'child', 'not-a-provider']],
    [['set-provider', 'child', 'codex', '--model']],
    [['set-provider', 'child', 'codex', '--force']],
    [['set-account', 'child']],
    [['set-account', 'child', 'Codex', 'SUAS']],
    [['set-account', 'child', 'CodexSUAS', '--force']],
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
    expect(stdout.mock.calls[0]![0]).toContain('reading or diagnosis');
    expect(stdout.mock.calls[1]![0]).toBe(stdout.mock.calls[0]![0]);
    expect(call).not.toHaveBeenCalled();
  });
});

describe('the session RPC method', () => {
  it('runs as the authenticated caller with a checked payload', async () => {
    expect(isSessionCliRpcMethod(METHOD)).toBe(true);
    const setProvider = vi.fn(async () => ({ sessionId: 'child', provider: 'codex', waitsForTurn: false }));
    await expect(dispatchSessionCliRpc(METHOD, 'caller', { sessionId: 'child', provider: 'codex' }, { ...extraOperations(), setProvider, setAccount: vi.fn(), rehide: vi.fn() }))
      .resolves.toEqual({ sessionId: 'child', provider: 'codex', waitsForTurn: false });
    expect(setProvider).toHaveBeenCalledWith('caller', { sessionId: 'child', provider: 'codex' });
  });

  it('runs set-account as the authenticated caller with a checked payload', async () => {
    expect(isSessionCliRpcMethod(ACCOUNT_METHOD)).toBe(true);
    const setAccount = vi.fn(async () => ({ sessionId: 'chat', account: 'CodexSUAS', waits: false }));
    const operations = { ...extraOperations(), setProvider: vi.fn(), setAccount, rehide: vi.fn() };
    await expect(dispatchSessionCliRpc(ACCOUNT_METHOD, 'caller', { sessionId: 'chat', account: 'CodexSUAS' }, operations))
      .resolves.toEqual({ sessionId: 'chat', account: 'CodexSUAS', waits: false });
    expect(setAccount).toHaveBeenCalledWith('caller', { sessionId: 'chat', account: 'CodexSUAS' });
    await expect(dispatchSessionCliRpc(ACCOUNT_METHOD, 'caller', { sessionId: 'chat', account: 'CodexSUAS', named: true }, operations)).rejects.toThrow();
    expect(setAccount).toHaveBeenCalledTimes(1);
    expect(operations.setProvider).not.toHaveBeenCalled();
  });

  it('refuses extra fields, an unknown provider and a missing app side', async () => {
    const setProvider = vi.fn();
    await expect(dispatchSessionCliRpc(METHOD, 'caller', { sessionId: 'child', provider: 'codex', parentId: 'x' }, { ...extraOperations(), setProvider, setAccount: vi.fn(), rehide: vi.fn() })).rejects.toThrow();
    await expect(dispatchSessionCliRpc(METHOD, 'caller', { sessionId: 'child', provider: 'nope' }, { ...extraOperations(), setProvider, setAccount: vi.fn(), rehide: vi.fn() })).rejects.toThrow();
    await expect(dispatchSessionCliRpc(METHOD, 'caller', { sessionId: 'child', provider: 'codex' }, null)).rejects.toThrow('Session commands are unavailable');
    expect(setProvider).not.toHaveBeenCalled();
  });
});
