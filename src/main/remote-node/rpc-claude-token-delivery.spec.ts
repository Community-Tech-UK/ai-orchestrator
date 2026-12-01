import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ClaudeTokenMintRegistry } from './claude-token-mint-registry';
import { handleClaudeTokenDelivery } from './rpc-claude-token-delivery';
import type { RpcRequest } from './worker-node-rpc';

const validate = vi.hoisted(() => vi.fn(() => true));
vi.mock('../auth/remote-auth', () => ({ getRemoteAuthService: () => ({ validateSessionToken: validate }) }));

const TOKEN = 'sk-ant-oat01-placeholderplaceholderplaceholder';
const MINT = '11111111-1111-4111-8111-111111111111';
const REQUEST_ID = 'claude-token-private-11111111-1111-4111-8111-111111111111';

function request(over: Partial<RpcRequest> = {}): RpcRequest {
  return { jsonrpc: '2.0', id: REQUEST_ID, method: 'provider.claudeToken.deliver', scope: 'service', token: 'SESSION_PLACEHOLDER', params: { mintId: MINT, token: TOKEN }, ...over } as RpcRequest;
}

function setup(over: { confidential?: boolean } = {}) {
  const registry = new ClaudeTokenMintRegistry();
  const accept = vi.fn();
  registry.register({ nodeId: 'pc', mintId: MINT, expiresAt: Date.now() + 60_000, accept, isCurrent: () => true });
  const responses: unknown[] = [];
  const respond = (response: unknown) => { responses.push(response); };
  const connection = { captureConfidentialResponder: vi.fn(() => (over.confidential === false ? null : () => true)) };
  const run = (req: RpcRequest) => handleClaudeTokenDelivery('pc', req, respond as never, connection as never, registry);
  return { registry, accept, responses, run, connection };
}

beforeEach(() => validate.mockReturnValue(true));

describe('private Claude token delivery from a worker', () => {
  it('hands the token to the waiting mint and acknowledges, then erases the request', () => {
    const { run, accept, responses } = setup();
    const req = request();
    run(req);
    expect(accept).toHaveBeenCalledExactlyOnceWith(TOKEN);
    expect(responses).toEqual([expect.objectContaining({ id: REQUEST_ID, result: { delivered: true } })]);
    expect(req.params).toBeUndefined();
    expect(req.token).toBeUndefined();
  });

  it.each([
    ['not over an encrypted connection', { confidential: false }, request()],
    ['without the service scope', {}, request({ scope: 'instance' })],
    ['with a bad session token', {}, request()],
    ['with an extra field', {}, request({ params: { mintId: MINT, token: TOKEN, more: 1 } as never })],
    ['with something that is not a token', {}, request({ params: { mintId: MINT, token: 'nope' } as never })],
    ['for a different mint', {}, request({ params: { mintId: '22222222-2222-4222-8222-222222222222', token: TOKEN } as never })],
  ])('refuses a delivery %s with one fixed, content-free answer', (name, over, req) => {
    if (name === 'with a bad session token') validate.mockReturnValue(false);
    const { run, accept, responses } = setup(over);
    run(req);
    expect(accept).not.toHaveBeenCalled();
    const text = JSON.stringify(responses);
    expect(text).not.toContain(TOKEN);
    if (name !== 'not over an encrypted connection') expect(text).toContain('claude_token_delivery_refused');
    else expect(responses).toHaveLength(0);
  });

  it('ignores a request whose id is not in the private form', () => {
    const { run, accept, responses } = setup();
    run(request({ id: 'coord-1' }));
    expect(accept).not.toHaveBeenCalled();
    expect(responses).toHaveLength(0);
  });
});
