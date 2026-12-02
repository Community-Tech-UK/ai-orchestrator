import { TLSSocket } from 'node:tls';
import { Socket } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import type { WebSocket } from 'ws';
import { resolveProviderKey, setProviderKeySource } from '../main/providers/account-pool/provider-key-source';
import { WorkerProviderKey } from './worker-provider-key';

const KEY = `github_pat_${'A'.repeat(40)}`;
const cleanups: (() => void)[] = [];
afterEach(() => { cleanups.splice(0).forEach((cleanup) => cleanup()); setProviderKeySource(null); });

function harness(over: { enabled?: boolean; now?: () => number } = {}) {
  const tls = new TLSSocket(new Socket());
  tls.authorized = true;
  const frames: Record<string, unknown>[] = [];
  const socket = { readyState: 1, _socket: tls, send: (raw: string) => { frames.push(JSON.parse(raw)); } } as unknown as WebSocket;
  const worker = new WorkerProviderKey({
    config: { providerKey: over.enabled === false ? undefined : { enabled: true } },
    getSocket: () => socket, getRegistered: () => true, ...(over.now ? { now: over.now } : {}),
  });
  cleanups.push(() => { worker.shutdown(); tls.destroy(); });
  const call = (method: string, params: unknown, scope = 'service', source: WebSocket = socket) => {
    worker.handleMessage({ jsonrpc: '2.0', id: frames.length + 1, method: `provider.key.${method}`, params, scope: scope as 'service' }, source);
    return frames.at(-1)!;
  };
  return { worker, tls, socket, frames, call };
}

describe('worker provider key handling', () => {
  it('advertises itself only with the explicit local policy', () => {
    expect(harness().worker.enabled()).toBe(true);
    expect(harness({ enabled: false }).worker.enabled()).toBe(false);
  });

  it('holds a handed-in key in memory for sessions on this computer, per tool and account, and forgets it on drop', async () => {
    const h = harness();
    expect(h.call('handIn', { tool: 'copilot', accountId: 'work-1a2b', key: KEY })['result']).toEqual({ held: true });
    expect(await resolveProviderKey('copilot', 'work-1a2b')).toBe(KEY);
    expect(await resolveProviderKey('copilot', 'other-1a2b')).toBeNull();
    expect(await resolveProviderKey('cursor', 'work-1a2b')).toBeNull();
    expect(h.call('drop', { tool: 'copilot', accountId: 'work-1a2b' })['result']).toEqual({ held: true });
    expect(await resolveProviderKey('copilot', 'work-1a2b')).toBeNull();
    expect(JSON.stringify(h.frames)).not.toContain(KEY);
  });

  it('does not keep a key past a day', async () => {
    let now = 1_000_000;
    const h = harness({ now: () => now });
    h.call('handIn', { tool: 'copilot', accountId: 'work-1a2b', key: KEY });
    now += 23 * 3_600_000;
    expect(await resolveProviderKey('copilot', 'work-1a2b')).toBe(KEY);
    now += 2 * 3_600_000;
    expect(await resolveProviderKey('copilot', 'work-1a2b')).toBeNull();
  });

  it.each(['disabled', 'unverified', 'plain', 'scope', 'classic', 'extra'])('refuses a hand-in when %s, with a fixed message', async (kind) => {
    const h = harness({ enabled: kind !== 'disabled' });
    if (kind === 'unverified') h.tls.authorized = false;
    if (kind === 'plain') Object.assign(h.socket, { _socket: {} });
    const key = kind === 'classic' ? `ghp_${'D'.repeat(36)}` : KEY;
    const reply = h.call('handIn', { tool: 'copilot', accountId: 'work-1a2b', key, ...(kind === 'extra' ? { more: 1 } : {}) }, kind === 'scope' ? 'instance' : 'service');
    expect(reply['error']).toEqual(expect.objectContaining({ message: 'provider_key_request_refused' }));
    expect(await resolveProviderKey('copilot', 'work-1a2b')).toBeNull();
    expect(JSON.stringify(h.frames)).not.toContain(KEY);
  });

  it('ignores messages that are not its own, and gives unknown methods no execution', () => {
    const h = harness();
    expect(h.worker.handleMessage({ jsonrpc: '2.0', id: 1, method: 'instance.spawn' }, h.socket)).toBe(false);
    expect(h.worker.handleMessage({ jsonrpc: '2.0', method: 'provider.key.handIn', params: {} }, h.socket)).toBe(true);
    expect(h.worker.handleMessage({ jsonrpc: '2.0', id: 'x', method: 'provider.key.nope', scope: 'service' }, h.socket)).toBe(true);
    expect(h.frames.at(-1)!['error']).toBeDefined();
  });

  it('forgets every key on shutdown', async () => {
    const h = harness();
    h.call('handIn', { tool: 'cursor', accountId: 'default', key: 'k'.repeat(30) });
    h.worker.shutdown();
    expect(await resolveProviderKey('cursor', 'default')).toBeNull();
  });
});
