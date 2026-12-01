import { TLSSocket } from 'node:tls';
import { Socket } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import type { WebSocket } from 'ws';
import { ClaudeSetupTokenService, type SetupTokenProcess } from '../main/providers/account-pool/claude-setup-token';
import { resolveClaudeOneYearToken, setClaudeTokenSource } from '../main/providers/account-pool/claude-token-source';
import { WorkerClaudeToken } from './worker-claude-token';

const TOKEN = 'sk-ant-oat01-placeholderplaceholderplaceholder';
const MINT = '11111111-1111-4111-8111-111111111111';
const URL_TEXT = 'https://claude.ai/oauth/authorize?code=true&state=placeholder';
const cleanups: (() => void)[] = [];
afterEach(() => { cleanups.splice(0).forEach((cleanup) => cleanup()); setClaudeTokenSource(null); });

function harness(over: { enabled?: boolean; now?: () => number } = {}) {
  const tls = new TLSSocket(new Socket());
  tls.authorized = true;
  const frames: Record<string, unknown>[] = [];
  const socket = { readyState: 1, _socket: tls, send: (raw: string, cb?: (error?: Error) => void) => { frames.push(JSON.parse(raw)); cb?.(); } } as unknown as WebSocket;
  const current: WebSocket | null = socket;
  let data: (text: string) => void = () => undefined;
  const child: SetupTokenProcess & { killed: number; written: string[] } = {
    killed: 0, written: [], onData: (listener) => { data = listener; }, onExit: () => undefined,
    write(text) { this.written.push(text); }, kill() { this.killed += 1; },
  };
  const worker = new WorkerClaudeToken({
    config: { claudeToken: over.enabled === false ? undefined : { enabled: true } },
    getSocket: () => current, getRegistered: () => true, getToken: () => 'PLACEHOLDER_TOKEN', ...(over.now ? { now: over.now } : {}),
    createService: (deps) => new ClaudeSetupTokenService({ ...deps, spawn: () => child }),
  });
  cleanups.push(() => { worker.shutdown(); tls.destroy(); });
  const call = async (method: string, params: unknown, scope = 'service', source: WebSocket = socket) => {
    worker.handleMessage({ jsonrpc: '2.0', id: frames.length + 1, method: `provider.claudeToken.${method}`, params, scope: scope as 'service' }, source);
    await new Promise((resolve) => setImmediate(resolve));
    return frames.at(-1)!;
  };
  return { worker, tls, socket, frames, child, call, print: (text: string) => data(text) };
}

describe('worker Claude token handling', () => {
  it('advertises itself only with the explicit local policy', () => {
    expect(harness().worker.enabled()).toBe(true);
    expect(harness({ enabled: false }).worker.enabled()).toBe(false);
  });

  it('holds a handed-in token in memory for sessions on this computer, and forgets it on drop', async () => {
    const h = harness();
    expect((await h.call('handIn', { profileId: 'max-a-1a2b', token: TOKEN, expiresAt: Date.now() + 3_600_000 }))['result']).toEqual({ held: true });
    expect(await resolveClaudeOneYearToken('max-a-1a2b')).toBe(TOKEN);
    expect(await resolveClaudeOneYearToken('max-b-1a2b')).toBeNull();
    expect((await h.call('drop', { profileId: 'max-a-1a2b' }))['result']).toEqual({ held: true });
    expect(await resolveClaudeOneYearToken('max-a-1a2b')).toBeNull();
    expect(JSON.stringify(h.frames)).not.toContain(TOKEN);
  });

  it('does not hold a token past its end, or one the controller sent without a verified encrypted connection', async () => {
    let now = 1_000_000;
    const h = harness({ now: () => now });
    await h.call('handIn', { profileId: 'max-a-1a2b', token: TOKEN, expiresAt: now + 1000 });
    now += 2000;
    expect(await resolveClaudeOneYearToken('max-a-1a2b')).toBeNull();

    const plain = harness();
    Object.assign(plain.socket, { _socket: {} });
    expect((await plain.call('handIn', { profileId: 'max-a-1a2b', token: TOKEN, expiresAt: Date.now() + 3_600_000 }))['error']).toBeDefined();
    expect(await resolveClaudeOneYearToken('max-a-1a2b')).toBeNull();
  });

  it.each(['disabled', 'unverified', 'scope', 'badtoken', 'legacy', 'extra'])('refuses a hand-in when %s, with a fixed message', async (kind) => {
    const h = harness({ enabled: kind !== 'disabled' });
    if (kind === 'unverified') h.tls.authorized = false;
    const params = kind === 'badtoken' ? { profileId: 'max-a-1a2b', token: 'not-a-token', expiresAt: Date.now() + 9e5 }
      : kind === 'legacy' ? { profileId: 'legacy', token: TOKEN, expiresAt: Date.now() + 9e5 }
      : { profileId: 'max-a-1a2b', token: TOKEN, expiresAt: Date.now() + 9e5, ...(kind === 'extra' ? { more: 1 } : {}) };
    const reply = await h.call('handIn', params, kind === 'scope' ? 'instance' : 'service');
    expect(reply['error']).toEqual(expect.objectContaining({ message: 'claude_token_request_refused' }));
    expect(await resolveClaudeOneYearToken('max-a-1a2b')).toBeNull();
    expect(JSON.stringify(h.frames)).not.toContain(TOKEN);
  });

  it('mints: reports the approval address, then sends the token to the controller on its own request and waits for its acknowledgement', async () => {
    const h = harness();
    expect((await h.call('mintStart', { mintId: MINT, profileId: 'max-a-1a2b' }))['result']).toMatchObject({ mintId: MINT, state: 'starting' });
    h.print(`${URL_TEXT}\n`);
    expect((await h.call('mintRead', { mintId: MINT }))['result']).toEqual({ mintId: MINT, state: 'awaiting_approval', authorizeUrl: URL_TEXT });

    h.print(`${TOKEN}\n`);
    await new Promise((resolve) => setImmediate(resolve));
    const deliver = h.frames.find((frame) => frame['method'] === 'provider.claudeToken.deliver')!;
    expect(deliver).toMatchObject({ scope: 'service', params: { mintId: MINT, token: TOKEN } });
    // Nothing else carries the token.
    expect(JSON.stringify(h.frames.filter((frame) => frame !== deliver))).not.toContain(TOKEN);
    expect((await h.call('mintRead', { mintId: MINT }))['result']).toMatchObject({ state: 'delivering' });

    // The controller's acknowledgement on the same connection finishes it and stops the command.
    h.worker.handleMessage({ jsonrpc: '2.0', id: deliver['id'] as string, result: { delivered: true } }, h.socket);
    await new Promise((resolve) => setImmediate(resolve));
    expect((await h.call('mintRead', { mintId: MINT }))['result']).toEqual({ mintId: MINT, state: 'done' });
    expect(h.child.killed).toBe(1);
  });

  it('fails the mint when the controller refuses the token, and an ack from another connection counts for nothing', async () => {
    const h = harness();
    await h.call('mintStart', { mintId: MINT, profileId: 'max-a-1a2b' });
    h.print(`${URL_TEXT}\n${TOKEN}\n`);
    await new Promise((resolve) => setImmediate(resolve));
    const deliver = h.frames.find((frame) => frame['method'] === 'provider.claudeToken.deliver')!;
    h.worker.handleMessage({ jsonrpc: '2.0', id: deliver['id'] as string, result: { delivered: true } }, {} as WebSocket);
    expect((await h.call('mintRead', { mintId: MINT }))['result']).toMatchObject({ state: 'delivering' });
    h.worker.handleMessage({ jsonrpc: '2.0', id: deliver['id'] as string, error: { code: 1, message: 'no' } }, h.socket);
    await new Promise((resolve) => setImmediate(resolve));
    expect((await h.call('mintRead', { mintId: MINT }))['result']).toEqual({ mintId: MINT, state: 'failed', error: 'delivery_failed' });
  });

  it('refuses to send the token when the connection stopped being encrypted after the mint began', async () => {
    const h = harness();
    await h.call('mintStart', { mintId: MINT, profileId: 'max-a-1a2b' });
    h.tls.authorized = false;
    h.print(`${URL_TEXT}\n${TOKEN}\n`);
    await new Promise((resolve) => setImmediate(resolve));
    expect(h.frames.some((frame) => frame['method'] === 'provider.claudeToken.deliver')).toBe(false);
  });

  it('types the browser code into the waiting command once', async () => {
    const h = harness();
    await h.call('mintStart', { mintId: MINT, profileId: 'max-a-1a2b' });
    h.print(`${URL_TEXT}\nPaste code here if prompted > `);
    await h.call('mintCode', { mintId: MINT, code: 'abcdefgh1234' });
    expect(h.child.written).toEqual(['abcdefgh1234\r']);
    expect((await h.call('mintCode', { mintId: MINT, code: 'abcdefgh1234' }))['error']).toBeDefined();
    expect(h.child.written).toHaveLength(1);
  });

  it('cancels, and stops every command on shutdown', async () => {
    const h = harness();
    await h.call('mintStart', { mintId: MINT, profileId: 'max-a-1a2b' });
    expect(h.worker.activeCount()).toBe(1);
    expect((await h.call('mintCancel', { mintId: MINT }))['result']).toMatchObject({ state: 'cancelled' });
    h.worker.shutdown();
    expect(h.child.killed).toBe(1);
  });

  it('ignores messages that are not its own, and unknown methods get no execution', () => {
    const h = harness();
    expect(h.worker.handleMessage({ jsonrpc: '2.0', id: 1, method: 'instance.spawn' }, h.socket)).toBe(false);
    expect(h.worker.handleMessage({ jsonrpc: '2.0', method: 'provider.claudeToken.handIn', params: {} }, h.socket)).toBe(true);
    expect(h.worker.handleMessage({ jsonrpc: '2.0', id: 'x', method: 'provider.claudeToken.nope', scope: 'service' }, h.socket)).toBe(true);
    expect(h.frames.at(-1)!['error']).toBeDefined();
  });
});
