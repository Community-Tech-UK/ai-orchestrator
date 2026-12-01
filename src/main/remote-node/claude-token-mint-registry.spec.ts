import { afterEach, describe, expect, it, vi } from 'vitest';
import { ClaudeTokenMintRegistry } from './claude-token-mint-registry';

const MINT = '11111111-1111-4111-8111-111111111111';
const TOKEN = 'sk-ant-oat01-placeholderplaceholderplaceholder';

function register(registry: ClaudeTokenMintRegistry, over: { isCurrent?: () => boolean; expiresAt?: number } = {}) {
  const accept = vi.fn();
  registry.register({ nodeId: 'pc', mintId: MINT, expiresAt: over.expiresAt ?? Date.now() + 60_000, accept, isCurrent: over.isCurrent ?? (() => true) });
  return accept;
}

afterEach(() => vi.useRealTimers());

describe('ClaudeTokenMintRegistry', () => {
  it('accepts the token once, from the right computer, over a current encrypted connection', () => {
    const registry = new ClaudeTokenMintRegistry();
    const accept = register(registry);
    expect(registry.receive('pc', { mintId: MINT, token: TOKEN }, () => true)).toEqual({ delivered: true });
    expect(accept).toHaveBeenCalledExactlyOnceWith(TOKEN);
    expect(() => registry.receive('pc', { mintId: MINT, token: TOKEN }, () => true)).toThrow('claude_token_delivery_refused');
    expect(accept).toHaveBeenCalledOnce();
  });

  it('refuses a different computer, an unknown mint, and a connection that is not encrypted', () => {
    const registry = new ClaudeTokenMintRegistry();
    const accept = register(registry);
    expect(() => registry.receive('mac', { mintId: MINT, token: TOKEN }, () => true)).toThrow();
    expect(() => registry.receive('pc', { mintId: '22222222-2222-4222-8222-222222222222', token: TOKEN }, () => true)).toThrow();
    expect(() => registry.receive('pc', { mintId: MINT, token: TOKEN }, null)).toThrow();
    expect(accept).not.toHaveBeenCalled();
  });

  it('burns the mint on a refused delivery: a later good one cannot be used', () => {
    const registry = new ClaudeTokenMintRegistry();
    register(registry, { isCurrent: () => false });
    expect(() => registry.receive('pc', { mintId: MINT, token: TOKEN }, () => true)).toThrow();
    expect(() => registry.receive('pc', { mintId: MINT, token: TOKEN }, () => true)).toThrow();
  });

  it('forgets a mint on expiry, on node loss and on shutdown', () => {
    vi.useFakeTimers();
    const registry = new ClaudeTokenMintRegistry();
    register(registry, { expiresAt: Date.now() + 1000 });
    vi.advanceTimersByTime(1500);
    expect(() => registry.receive('pc', { mintId: MINT, token: TOKEN }, () => true)).toThrow();

    register(registry);
    registry.invalidateNode('pc');
    expect(() => registry.receive('pc', { mintId: MINT, token: TOKEN }, () => true)).toThrow();

    register(registry);
    registry.shutdown();
    expect(() => registry.receive('pc', { mintId: MINT, token: TOKEN }, () => true)).toThrow();
  });

  it('refuses to register a mint that is already over or too far off', () => {
    const registry = new ClaudeTokenMintRegistry();
    expect(() => register(registry, { expiresAt: Date.now() - 1 })).toThrow();
    expect(() => register(registry, { expiresAt: Date.now() + 3_600_000 })).toThrow();
  });
});
