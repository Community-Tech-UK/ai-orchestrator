/**
 * The worker's native sign-in handles a second tool, Copilot, through the same private dispatcher: its own policy, its own
 * service (so its profile, flow and identity are never mixed with Codex's), and a `provider` on every message.
 */
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { TLSSocket } from 'node:tls';
import { Socket } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CodexDeviceLoginService } from '../main/providers/account-pool/codex-device-login';
import { WorkerCodexDeviceLogin } from './worker-codex-device-login';
import type { WorkerConfig } from './worker-config';
import type { WebSocket } from 'ws';

const owner = { sessionId: 'test-session', generation: 'test-generation' };
const login = 'octo-account';
const email = 'account@example.test';
const binding = { browserNodeId: 'browser', profileId: 'browser-profile', targetId: 'tab', origin: 'https://github.com',
  documentId: 'document', extensionInstanceId: 'installation', extensionGeneration: 'generation', approvalId: 'approval', expectedIdentity: login };
const prompt = 'To authenticate, visit https://github.com/login/device and enter code TEST-1234.\n';
const cleanups: (() => void)[] = [];
afterEach(() => { cleanups.splice(0).forEach(f => f()); });

function harness(config: Pick<WorkerConfig, 'codexDeviceLogin' | 'copilotDeviceLogin'>) {
  const tls = new TLSSocket(new Socket());
  tls.authorized = true;
  const frames: Record<string, unknown>[] = [];
  const socket = { readyState: 1, _socket: tls, send: (raw: string) => frames.push(JSON.parse(raw)) } as unknown as WebSocket;
  const children: ReturnType<typeof makeChild>[] = [];
  const created: string[] = [];
  const worker = new WorkerCodexDeviceLogin({
    config: { nodeId: 'native', ...config },
    getSocket: () => socket, getRegistered: () => true, getToken: () => 'PLACEHOLDER_TOKEN',
    createService: deps => {
      created.push(deps.flow.provider);
      return new CodexDeviceLoginService({ ...deps, prepareHome: () => '/test-owned-home',
        spawn: () => { const child = makeChild(); children.push(child); return child; }, probeIdentity: async () => deps.expectedIdentity });
    },
  });
  cleanups.push(() => { worker.shutdown(); tls.destroy(); });
  const call = async (method: string, params: unknown) => {
    worker.handleMessage({ jsonrpc: '2.0', id: frames.length + 1, method: `provider.codexDevice.${method}`, params, scope: 'service' }, socket);
    await new Promise(resolve => setImmediate(resolve));
    return frames.at(-1)!;
  };
  return { worker, frames, children, created, call };
}
function makeChild() {
  return Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn(() => true) });
}

describe('worker native sign-in for Copilot', () => {
  it('reports each tool only when its own policy is present', () => {
    expect(harness({ codexDeviceLogin: { enabled: true, expectedIdentity: email } }).worker.enabledFor('copilot')).toBe(false);
    const both = harness({ codexDeviceLogin: { enabled: true, expectedIdentity: email }, copilotDeviceLogin: { enabled: true, expectedIdentity: login } }).worker;
    expect(both.enabledFor('codex')).toBe(true);
    expect(both.enabledFor('copilot')).toBe(true);
    expect(harness({}).worker.enabled()).toBe(false);
  });

  it('refuses a Copilot message when only Codex is allowed here, and starts nothing', async () => {
    const h = harness({ codexDeviceLogin: { enabled: true, expectedIdentity: email } });
    expect((await h.call('start', { provider: 'copilot', profileId: 'work-1a2b', owner }))['error']).toBeDefined();
    expect(h.created).toEqual([]);
  });

  it('starts Copilot with the GitHub login from its own policy and reads its prompt from the Copilot flow', async () => {
    const h = harness({ codexDeviceLogin: { enabled: true, expectedIdentity: email }, copilotDeviceLogin: { enabled: true, expectedIdentity: login } });
    const reply = await h.call('start', { provider: 'copilot', profileId: 'work-1a2b', owner });
    expect(reply['result']).toMatchObject({ provider: 'copilot', expectedIdentity: login, profileId: 'work-1a2b', state: 'starting' });
    const handle = (reply['result'] as { handle: string }).handle;
    h.children[0]!.stdout.write(prompt);
    expect((await h.call('read', { provider: 'copilot', handle, owner }))['result']).toMatchObject({ state: 'awaiting_handoff' });
    expect(h.created).toEqual(['copilot']);
  });

  it('refuses the legacy Copilot profile and an uppercase one before starting anything', async () => {
    const h = harness({ copilotDeviceLogin: { enabled: true, expectedIdentity: login } });
    for (const profileId of ['legacy', 'UPPER', '../escape']) {
      expect((await h.call('start', { provider: 'copilot', profileId, owner }))['error']).toBeDefined();
    }
    expect(h.created).toEqual([]);
  });

  it('refuses a handoff whose destination is the other tool\'s website, and never sends it a code', async () => {
    const h = harness({ copilotDeviceLogin: { enabled: true, expectedIdentity: login } });
    const reply = await h.call('start', { provider: 'copilot', profileId: 'work-1a2b', owner });
    const handle = (reply['result'] as { handle: string }).handle;
    h.children[0]!.stdout.write(prompt);
    const wrong = { ...binding, origin: 'https://auth.openai.com' };
    expect((await h.call('handoff', { provider: 'copilot', handle, owner, binding: wrong, transferId: '11111111-1111-4111-8111-111111111111' }))['error']).toBeDefined();
    expect(h.frames.some(frame => frame['method'] === 'provider.codexDevice.deliver')).toBe(false);
  });

  it('delivers a Copilot code to the exact approved destination, naming the tool on the private message', async () => {
    const h = harness({ copilotDeviceLogin: { enabled: true, expectedIdentity: login } });
    const reply = await h.call('start', { provider: 'copilot', profileId: 'work-1a2b', owner });
    const handle = (reply['result'] as { handle: string }).handle;
    h.children[0]!.stdout.write(prompt);
    await h.call('handoff', { provider: 'copilot', handle, owner, binding, transferId: '11111111-1111-4111-8111-111111111111' });
    const transfer = h.frames.find(frame => frame['method'] === 'provider.codexDevice.deliver')!;
    expect(transfer['params']).toMatchObject({ provider: 'copilot', code: 'TEST-1234', binding });
    expect(JSON.stringify(h.frames.filter(frame => !frame['method']))).not.toContain('TEST-1234');
  });

  it('keeps the two tools\' operations apart: one handle is not readable as the other tool', async () => {
    const h = harness({ codexDeviceLogin: { enabled: true, expectedIdentity: email }, copilotDeviceLogin: { enabled: true, expectedIdentity: login } });
    const reply = await h.call('start', { provider: 'copilot', profileId: 'work-1a2b', owner });
    const handle = (reply['result'] as { handle: string }).handle;
    expect((await h.call('read', { provider: 'codex', handle, owner }))['error']).toBeDefined();
    expect((await h.call('read', { handle, owner }))['error']).toBeDefined(); // no provider means Codex
    expect(h.worker.activeCount()).toBe(1);
  });
});
