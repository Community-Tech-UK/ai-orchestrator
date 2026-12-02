import { describe, expect, it, vi } from 'vitest';
import { dispatchHomeBaseCliRpc, isHomeBaseCliRpcMethod, type HomeBaseCliOperations } from './orchestrator-tools-rpc-home-base';
import { HOME_BASE_CLI_METHODS } from './home-base-cli';

function operations() {
  const service = {
    list: vi.fn(() => [{ name: 'test-mac', baseUrl: 'https://h:4879', deviceId: 'd1', pairedAt: 1 }]),
    pair: vi.fn(async () => ({ name: 'test-mac', baseUrl: 'https://h:4879', deviceId: 'd1', pairedAt: 1 })),
    startSession: vi.fn(async () => ({ instanceId: 's1', displayName: null, status: 'busy', workingDirectory: '/x', lastActivity: null })),
    status: vi.fn(async () => ({ homeBase: 'test-mac', sessions: [] })),
    revoke: vi.fn(async () => ({ homeBase: 'test-mac', revokedOnHomeBase: true })),
  };
  const invitations = { create: vi.fn(() => ({ id: 'inv', homeBase: 'test-mac', createdAt: 1, expiresAt: 2 })) };
  return { service, invitations, ops: { service, invitations } as unknown as HomeBaseCliOperations };
}

describe('home-base commands over the tools socket', () => {
  it('recognises only its own methods', () => {
    expect(isHomeBaseCliRpcMethod(HOME_BASE_CLI_METHODS.pair)).toBe(true);
    expect(isHomeBaseCliRpcMethod('orchestrator_tools.pause.hold')).toBe(false);
  });

  it('names the asking session for every action that changes something', async () => {
    const { ops, service, invitations } = operations();
    await dispatchHomeBaseCliRpc(HOME_BASE_CLI_METHODS.pair, 'inst-1', { name: 'test-mac', baseUrl: 'https://h:4879', code: 'c' }, ops);
    expect(service.pair).toHaveBeenCalledWith({ name: 'test-mac', baseUrl: 'https://h:4879', code: 'c', actor: 'session:inst-1' });
    await dispatchHomeBaseCliRpc(HOME_BASE_CLI_METHODS.start, 'inst-1', { name: 'test-mac', workingDirectory: '/x', initialPrompt: 'go' }, ops);
    expect(service.startSession).toHaveBeenCalledWith('test-mac', { workingDirectory: '/x', initialPrompt: 'go' }, 'session:inst-1');
    await dispatchHomeBaseCliRpc(HOME_BASE_CLI_METHODS.revoke, 'inst-1', { name: 'test-mac' }, ops);
    expect(service.revoke).toHaveBeenCalledWith('test-mac', 'session:inst-1');
    const invited = await dispatchHomeBaseCliRpc(HOME_BASE_CLI_METHODS.invitePhone, 'inst-1', { name: 'test-mac' }, ops);
    expect(invitations.create).toHaveBeenCalledWith('test-mac', 'session:inst-1');
    expect(invited).toEqual({ homeBase: 'test-mac', invitationId: 'inv', expiresAt: 2 });
  });

  it('lists and reads status without anything secret in the result', async () => {
    const { ops } = operations();
    expect(await dispatchHomeBaseCliRpc(HOME_BASE_CLI_METHODS.list, 'inst-1', {}, ops)).toEqual({
      homeBases: [{ name: 'test-mac', baseUrl: 'https://h:4879', deviceId: 'd1', pairedAt: 1 }],
    });
    expect(await dispatchHomeBaseCliRpc(HOME_BASE_CLI_METHODS.status, 'inst-1', { name: 'test-mac' }, ops)).toEqual({ homeBase: 'test-mac', sessions: [] });
  });

  it('refuses unexpected fields and unknown methods', async () => {
    const { ops } = operations();
    await expect(dispatchHomeBaseCliRpc(HOME_BASE_CLI_METHODS.revoke, 'inst-1', { name: 'x', extra: true }, ops)).rejects.toThrow();
    await expect(dispatchHomeBaseCliRpc('orchestrator_tools.home_base.nope', 'inst-1', {}, ops)).rejects.toThrow(/Unknown/);
  });
});
