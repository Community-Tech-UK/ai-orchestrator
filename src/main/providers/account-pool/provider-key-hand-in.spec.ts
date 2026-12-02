import { describe, expect, it, vi } from 'vitest';
import { COORDINATOR_TO_NODE } from '../../remote-node/worker-node-rpc';
import { createProviderKeyHandIn, handInProviderKeyBeforeSpawn, noteProviderKeyMissing, prepareProviderKeyForSpawn, setProviderKeyHandIn, setProviderKeyMissingNotifier } from './provider-key-hand-in';

const KEY = `github_pat_${'A'.repeat(40)}`;

function setup(over: { capable?: boolean; encrypted?: boolean; key?: string | null; ack?: unknown } = {}) {
  const sendRpc = vi.fn(async () => over.ack ?? { held: true });
  const handIn = createProviderKeyHandIn({
    node: { captureConfidentialConnection: () => (over.encrypted === false ? null : () => true), sendRpc },
    getNode: () => ({ capabilities: over.capable === false ? {} : { providerKey: 1 } }),
    keyFor: async () => (over.key === undefined ? KEY : over.key),
  });
  return { handIn, sendRpc };
}

describe('provider key hand-in to a worker', () => {
  it('sends the key over the encrypted connection, to the service scope, and nothing else', async () => {
    const { handIn, sendRpc } = setup();
    expect(await handIn('pc', 'copilot', 'work-1a2b')).toBe('held');
    expect(sendRpc).toHaveBeenCalledExactlyOnceWith('pc', COORDINATOR_TO_NODE.PROVIDER_KEY_HAND_IN, { tool: 'copilot', accountId: 'work-1a2b', key: KEY }, 15_000, 'service');
  });

  it('never sends the key without an encrypted connection, or to a worker without the policy', async () => {
    const plain = setup({ encrypted: false });
    expect(await plain.handIn('pc', 'copilot', 'work-1a2b')).toBe('not_encrypted');
    expect(plain.sendRpc).not.toHaveBeenCalled();
    const unsupported = setup({ capable: false });
    expect(await unsupported.handIn('pc', 'cursor', 'default')).toBe('unsupported');
    expect(unsupported.sendRpc).not.toHaveBeenCalled();
  });

  it('tells a worker to forget the key when there is none to send, and sends none', async () => {
    const { handIn, sendRpc } = setup({ key: null });
    expect(await handIn('pc', 'cursor', 'default')).toBe('no_key');
    expect(sendRpc).toHaveBeenCalledExactlyOnceWith('pc', COORDINATOR_TO_NODE.PROVIDER_KEY_DROP, { tool: 'cursor', accountId: 'default' }, 15_000, 'service');
  });

  it('reports a bad acknowledgement or a thrown error as failed, never with the key', async () => {
    expect(await setup({ ack: { held: false } }).handIn('pc', 'copilot', 'work-1a2b')).toBe('failed');
    const throwing = createProviderKeyHandIn({
      node: { captureConfidentialConnection: () => () => true, sendRpc: async () => { throw new Error(KEY); } },
      getNode: () => ({ capabilities: { providerKey: 1 } }), keyFor: async () => KEY,
    });
    expect(await throwing('pc', 'copilot', 'work-1a2b')).toBe('failed');
  });
});

describe('the remote adapter\'s call before a spawn', () => {
  it('does nothing for a tool that has no key route, and never throws when no hand-in is installed', async () => {
    setProviderKeyHandIn(null);
    const hook = vi.fn(async () => 'held' as const);
    expect(await handInProviderKeyBeforeSpawn('pc', 'copilot', 'work-1a2b')).toBe('unsupported');
    setProviderKeyHandIn(hook);
    await await prepareProviderKeyForSpawn('pc', 'claude', 'work-1a2b');
    await await prepareProviderKeyForSpawn('pc', 'copilot', undefined);
    expect(hook).not.toHaveBeenCalled();
    setProviderKeyHandIn(null);
  });

  it('uses the Copilot account for Copilot and the one Cursor account for Cursor', async () => {
    const hook = vi.fn(async () => 'held' as const);
    setProviderKeyHandIn(hook);
    await prepareProviderKeyForSpawn('pc', 'copilot', 'work-1a2b');
    await prepareProviderKeyForSpawn('pc', 'cursor', undefined);
    expect(hook).toHaveBeenNthCalledWith(1, 'pc', 'copilot', 'work-1a2b');
    expect(hook).toHaveBeenNthCalledWith(2, 'pc', 'cursor', 'default');
    setProviderKeyHandIn(null);
  });

  it('says a key is missing when a session starts with none saved, and not when one was handed in', async () => {
    const noted = vi.fn();
    setProviderKeyMissingNotifier(noted);
    setProviderKeyHandIn(async () => 'no_key');
    await prepareProviderKeyForSpawn('pc', 'copilot', 'work-1a2b');
    expect(noted).toHaveBeenCalledExactlyOnceWith('copilot', 'work-1a2b');
    noted.mockClear();
    setProviderKeyHandIn(async () => 'held');
    await prepareProviderKeyForSpawn('pc', 'copilot', 'work-1a2b');
    expect(noted).not.toHaveBeenCalled();
    noteProviderKeyMissing('cursor', 'default');
    expect(noted).toHaveBeenCalledExactlyOnceWith('cursor', 'default');
    setProviderKeyHandIn(null);
    setProviderKeyMissingNotifier(null);
  });
});
