import { describe, expect, it, vi } from 'vitest';
import { COORDINATOR_TO_NODE } from '../../remote-node/worker-node-rpc';
import { createClaudeTokenHandIn, handInClaudeTokenBeforeSpawn, setClaudeTokenHandIn } from './claude-token-hand-in';

const TOKEN = 'sk-ant-oat01-placeholderplaceholderplaceholder';
const NOW = 1_800_000_000_000;
const DAY = 86_400_000;

function setup(over: { switchedOver?: boolean; expiresAt?: number; capable?: boolean; encrypted?: boolean; stored?: boolean; ack?: unknown } = {}) {
  const sendRpc = vi.fn(async () => over.ack ?? { held: true });
  const lease = vi.fn(() => true);
  const handIn = createClaudeTokenHandIn({
    node: { captureConfidentialConnection: () => (over.encrypted === false ? null : lease), sendRpc },
    getNode: () => ({ capabilities: over.capable === false ? {} : { claudeToken: 1 } }),
    getProfile: () => ({ claudeToken: { mintedAt: NOW - DAY, expiresAt: over.expiresAt ?? NOW + 300 * DAY, switchedOver: over.switchedOver ?? true } }),
    store: { read: async () => (over.stored === false ? null : { token: TOKEN, mintedAt: NOW - DAY, expiresAt: over.expiresAt ?? NOW + 300 * DAY }) },
    now: () => NOW,
  });
  return { handIn, sendRpc };
}

describe('Claude token hand-in to a worker', () => {
  it('sends the token over the encrypted connection and nothing else', async () => {
    const { handIn, sendRpc } = setup();
    expect(await handIn('pc', 'max-a-1a2b')).toBe('held');
    expect(sendRpc).toHaveBeenCalledExactlyOnceWith('pc', COORDINATOR_TO_NODE.CLAUDE_TOKEN_HAND_IN,
      { profileId: 'max-a-1a2b', token: TOKEN, expiresAt: NOW + 300 * DAY }, 15_000, 'service');
  });

  it('never sends the token without an encrypted connection (not over plain WebSocket)', async () => {
    const { handIn, sendRpc } = setup({ encrypted: false });
    expect(await handIn('pc', 'max-a-1a2b')).toBe('not_encrypted');
    expect(sendRpc).not.toHaveBeenCalled();
  });

  it('tells a worker to forget the token when the account is switched off, and sends none', async () => {
    const { handIn, sendRpc } = setup({ switchedOver: false });
    expect(await handIn('pc', 'max-a-1a2b')).toBe('not_switched_over');
    expect(sendRpc).toHaveBeenCalledExactlyOnceWith('pc', COORDINATOR_TO_NODE.CLAUDE_TOKEN_DROP, { profileId: 'max-a-1a2b' }, 15_000, 'service');
  });

  it('does nothing for a worker without the token policy, and for an ended token', async () => {
    expect(await setup({ capable: false }).handIn('pc', 'max-a-1a2b')).toBe('unsupported');
    const ended = setup({ expiresAt: NOW - 1 });
    expect(await ended.handIn('pc', 'max-a-1a2b')).toBe('not_switched_over');
    expect(JSON.stringify(ended.sendRpc.mock.calls)).not.toContain(TOKEN);
  });

  it('reports a missing vault item or a bad acknowledgement as failed', async () => {
    expect(await setup({ stored: false }).handIn('pc', 'max-a-1a2b')).toBe('failed');
    expect(await setup({ ack: { held: false } }).handIn('pc', 'max-a-1a2b')).toBe('failed');
  });

  it('never blocks a session start, whatever the hook does', async () => {
    setClaudeTokenHandIn(async () => { throw new Error('boom'); });
    const route = { provider: 'claude', profileId: 'max-a-1a2b' };
    await expect(handInClaudeTokenBeforeSpawn('pc', route)).resolves.toBeUndefined();
    setClaudeTokenHandIn(null);
    await expect(handInClaudeTokenBeforeSpawn('pc', route)).resolves.toBeUndefined();
  });

  it('asks for a hand-in only for a Claude account', async () => {
    const hook = vi.fn(async () => 'held' as const);
    setClaudeTokenHandIn(hook);
    await handInClaudeTokenBeforeSpawn('pc', { provider: 'codex', profileId: 'pro-a-1a2b' });
    await handInClaudeTokenBeforeSpawn('pc', undefined);
    expect(hook).not.toHaveBeenCalled();
    await handInClaudeTokenBeforeSpawn('pc', { provider: 'claude', profileId: 'max-a-1a2b' });
    expect(hook).toHaveBeenCalledExactlyOnceWith('pc', 'max-a-1a2b');
    setClaudeTokenHandIn(null);
  });
});
