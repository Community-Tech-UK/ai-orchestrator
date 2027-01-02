import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MobileDeviceRegistry } from './mobile-device-registry';
import { MobileGatewayServer, type GatewayInstanceSource } from './mobile-gateway-server';
import type { Instance } from '../../shared/types/instance.types';

describe('Mobile steering HTTP boundary', () => {
  let server: MobileGatewayServer;
  let base: string;
  let token: string;
  let source: GatewayInstanceSource;
  const attachment = { name: 'photo.png', type: 'image/png', size: 4, data: 'data:image/png;base64,AAAA' };

  beforeEach(async () => {
    const instance = { id: 'a', displayName: 'Agent', status: 'busy', provider: 'claude',
      workingDirectory: '/project', createdAt: 1, lastActivity: 1, parentId: null,
      outputBuffer: [], contextUsage: { used: 0, total: 0, percentage: 0 } } as unknown as Instance;
    source = Object.assign(new EventEmitter(), {
      getAllInstances: () => [instance], getInstance: (id: string) => id === 'a' ? instance : undefined,
      sendInput: vi.fn().mockResolvedValue(undefined), steerInput: vi.fn().mockResolvedValue(undefined),
      interruptInstance: vi.fn(), terminateInstance: vi.fn(), resumeAfterDeferredPermission: vi.fn(),
      recordInputRequiredPermissionDecision: vi.fn(), clearPendingInputRequiredPermission: vi.fn(),
      renameInstance: vi.fn(), changeModel: vi.fn(), createInstance: vi.fn(),
      getOrchestrationHandler: () => Object.assign(new EventEmitter(), { respondToUserAction: vi.fn() }),
      restoreFromHistory: vi.fn(async (entryId: string) => ({
        instanceId: 'restored', sessionId: 'session', historyThreadId: entryId, restoreMode: 'native-resume' as const,
      })),
      wakeInstance: vi.fn(async () => undefined),
    });
    const registry = new MobileDeviceRegistry({
      load: () => undefined, save: () => undefined, loadProfiles: () => undefined, saveProfiles: () => undefined,
    });
    const pause = Object.assign(new EventEmitter(), {
      toPayload: () => ({ isPaused: false, reasons: [], pausedAt: null, lastChange: 0 }), addReason: vi.fn(), removeReason: vi.fn(),
    });
    server = new MobileGatewayServer();
    server.initialize({ instanceManager: source, registry, pauseCoordinator: pause,
      loopCoordinator: Object.assign(new EventEmitter(), { getActiveLoops: () => [] }) });
    const status = await server.start({ port: 0, bindInterface: 'all' });
    base = `http://127.0.0.1:${status.port}`;
    const pairing = registry.issuePairing();
    const response = await fetch(`${base}/pair`, { method: 'POST', body: JSON.stringify({ pairingToken: pairing.pairingToken }) });
    token = (await response.json()).token;
  });
  afterEach(async () => { await server.stop(); });

  const invalidBodies = [null, [], 'text', {}, { message: '   ' }, { message: 1 },
    { message: 'x'.repeat(500_001) }, { message: 'x', attachments: {} },
    { message: 'x', attachments: [null] }, { message: 'x', attachments: [[]] },
    { attachments: [{ ...attachment, name: 'x'.repeat(501) }] },
    { attachments: [{ ...attachment, type: 'x'.repeat(101) }] },
    { attachments: [{ ...attachment, size: 50 * 1024 * 1024 + 1 }] },
    { attachments: [{ ...attachment, size: -1 }] }, { attachments: [{ ...attachment, size: '4' }] },
    { attachments: [{ ...attachment, data: 4 }] }, { attachments: Array(11).fill(attachment) }];
  function post(action: string, body: unknown, id = 'a', auth = true) {
    return fetch(`${base}/api/instances/${id}/${action}`, { method: 'POST',
      headers: { 'content-type': 'application/json', ...(auth ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body) });
  }

  it('requires authentication before steering', async () => {
    expect((await post('steer', { message: 'change course' }, 'a', false)).status).toBe(401);
    expect(source.steerInput).not.toHaveBeenCalled();
  });
  it('releases Send, Steer and Send now at provider acceptance while their replies are still running', async () => {
    const instance = source.getInstance('a')!;
    instance.status = 'idle';
    const first = 'mobile-' + crypto.randomUUID();
    const second = 'mobile-' + crypto.randomUUID();
    const third = 'mobile-' + crypto.randomUUID();
    let fail!: (error: Error) => void;
    const turn = new Promise<void>((_, reject) => { fail = reject; });
    const accepted: string[] = [];
    const take = (options?: { userMessageId?: string; onProviderInputDelivered?: () => void }) => {
      instance.status = 'busy';
      if (options?.userMessageId) accepted.push(options.userMessageId);
      options?.onProviderInputDelivered?.();
      return turn;
    };
    vi.mocked(source.sendInput).mockImplementation((_id, _text, _files, options) => take(options));
    vi.mocked(source.steerInput).mockImplementation((_id, _text, _files, _origin, options) => take(options));
    const send = post('input', { message: 'first', idempotencyKey: first });
    try {
      await vi.waitFor(() => expect(source.sendInput).toHaveBeenCalledTimes(1));
      const steer = post('steer', { message: 'change', idempotencyKey: second });
      await vi.waitFor(() => expect(source.steerInput).toHaveBeenCalledTimes(1));
      expect((await send).status).toBe(200);
      expect((await steer).status).toBe(200);
      expect(await (await post('steer', { message: 'change', idempotencyKey: second })).json()).toMatchObject({ duplicate: true });
      const queued = await post('input', { message: 'change', idempotencyKey: third });
      expect(await queued.json()).toMatchObject({ queued: true, queueId: third });
      expect((await post(`queue/${third}/send-now`, undefined)).status).toBe(200);
      expect((await post(`queue/${third}/send-now`, undefined)).status).toBe(404);
      expect(accepted).toEqual([first, second, third]);
    } finally {
      fail(new Error('turn interrupted after acceptance'));
      await send;
    }
  });
  it('rejects a missing session', async () => {
    expect((await post('steer', { message: 'change course' }, 'missing')).status).toBe(404);
    expect(source.steerInput).not.toHaveBeenCalled();
  });
  it('calls steerInput once with text and attachments, with no queue or normal send', async () => {
    const response = await post('steer', { message: 'change course', attachments: [attachment] });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(source.steerInput).toHaveBeenCalledExactlyOnceWith('a', 'change course', [attachment], { kind: 'person', typedAt: expect.any(Number) },
      { userMessageId: undefined, onProviderInputDelivered: expect.any(Function) });
    expect(source.sendInput).not.toHaveBeenCalled();
    expect(source.interruptInstance).not.toHaveBeenCalled();
    const snapshot = await fetch(`${base}/api/snapshot`, { headers: { authorization: `Bearer ${token}` } }).then(r => r.json());
    expect(snapshot.instances[0].queuedMessages).toBeUndefined();
  });
  it.each([['steer', 'busy'], ['input', 'idle']] as const)(
    '%s from the phone reveals a hidden automation session to the desktop rail',
    async (action, status) => {
      const instance = source.getInstance('a')!;
      Object.assign(instance, { status, metadata: { automationId: 'a1', automationHidden: true } });
      const queueInstanceUpdate = vi.fn();
      Object.assign(source, { queueInstanceUpdate });

      expect((await post(action, { message: 'carry on' })).status).toBe(200);

      expect(instance.metadata).toEqual(expect.objectContaining({ automationRevealed: true }));
      expect(queueInstanceUpdate).toHaveBeenCalledWith('a', {});
    },
  );
  it('marks both a normal Send and a steer from the phone as typed by a person', async () => {
    source.getInstance('a')!.status = 'idle';
    expect((await post('input', { message: 'land it anyway' })).status).toBe(200);
    expect(source.sendInput).toHaveBeenCalledExactlyOnceWith('a', 'land it anyway', undefined, {
      origin: { kind: 'person', typedAt: expect.any(Number) }, onProviderInputDelivered: expect.any(Function),
    });
    expect((await post('steer', { message: 'change course' })).status).toBe(200);
    expect(source.steerInput).toHaveBeenLastCalledWith('a', 'change course', undefined, { kind: 'person', typedAt: expect.any(Number) },
      { userMessageId: undefined, onProviderInputDelivered: expect.any(Function) });
  });
  it('keeps normal Send queued during an active turn', async () => {
    expect(await (await post('input', { message: 'later' })).json()).toMatchObject({ ok: true, queued: true });
    expect(source.steerInput).not.toHaveBeenCalled();
    expect(source.sendInput).not.toHaveBeenCalled();
  });
  it('sends only the selected queued item with its stored attachments and original typed time', async () => {
    const snapshot = async () => (await fetch(`${base}/api/snapshot`, {
      headers: { authorization: `Bearer ${token}` },
    }).then(r => r.json())).instances[0].queuedMessages;
    await post('input', { message: 'later' });
    const { queueId } = await (await post('input', { message: 'first', attachments: [attachment] })).json();
    const queued = await snapshot();
    const action = `queue/${queueId}/send-now`;
    expect((await post(action, undefined, 'a', false)).status).toBe(401);
    expect((await post(action, undefined, 'missing')).status).toBe(404);
    vi.mocked(source.steerInput).mockRejectedValueOnce(new Error('Refused'));
    expect((await post(action, undefined)).status).toBe(500);
    expect(await snapshot()).toEqual(queued);
    expect((await post(action, undefined)).status).toBe(200);
    expect(source.steerInput).toHaveBeenLastCalledWith('a', 'first', [attachment],
      { kind: 'person', typedAt: queued[1].enqueuedAt }, { userMessageId: queueId, onProviderInputDelivered: expect.any(Function) });
    expect(await snapshot()).toEqual([queued[0]]);
    expect((await post(action, undefined)).status).toBe(404);
    expect(source.steerInput).toHaveBeenCalledTimes(2);
    expect(source.sendInput).not.toHaveBeenCalled();
  });

  it('holds automatic delivery, competing sends and cancellation during Send now', async () => {
    const { queueId } = await (await post('input', { attachments: [attachment] })).json();
    const action = `queue/${queueId}/send-now`;
    let release!: () => void;
    vi.mocked(source.steerInput).mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve; }));
    const pending = post(action, undefined);
    try {
      await vi.waitFor(() => expect(source.steerInput).toHaveBeenCalledTimes(1));
      source.getInstance('a')!.status = 'idle';
      expect((await post(action, undefined)).status).toBe(409);
      expect((await post('steer', { message: 'another' })).status).toBe(409);
      const cancelled = await fetch(`${base}/api/instances/a/queue/${queueId}`, {
        method: 'DELETE', headers: { authorization: `Bearer ${token}` },
      });
      expect(cancelled.status).toBe(409);
      expect(await (await post('input', { message: 'later' })).json()).toMatchObject({ queued: true });
      expect(source.sendInput).not.toHaveBeenCalled();
    } finally {
      release?.();
      await pending;
    }
    expect((await pending).status).toBe(200);
    expect(source.steerInput).toHaveBeenCalledExactlyOnceWith('a', '', [attachment],
      { kind: 'person', typedAt: expect.any(Number) },
      { userMessageId: queueId, onProviderInputDelivered: expect.any(Function) });
  });
  it('returns manager rejection without attempting normal delivery', async () => {
    vi.mocked(source.steerInput).mockRejectedValueOnce(new Error('Steer refused'));
    const response = await post('steer', { message: 'change course' });
    expect(response.status).toBe(500);
    expect(source.sendInput).not.toHaveBeenCalled();
  });
  it('allows attachment-only steering at the declared size boundary', async () => {
    const attachments = [{ ...attachment, size: 50 * 1024 * 1024 }];
    expect((await post('steer', { message: '', attachments })).status).toBe(200);
    expect(source.steerInput).toHaveBeenCalledWith('a', '', attachments, { kind: 'person', typedAt: expect.any(Number) },
      { userMessageId: undefined, onProviderInputDelivered: expect.any(Function) });
  });
  for (const action of ['input', 'steer']) {
    it('retains the 8 MiB transfer cap on ' + action, async () => {
      await expect(post(action, { attachments: [{ ...attachment, data: 'x'.repeat(8 * 1024 * 1024) }] })).rejects.toThrow('fetch failed');
      expect(source.steerInput).not.toHaveBeenCalled();
      expect(source.sendInput).not.toHaveBeenCalled();
    });
    it('accepts exact text and attachment metadata limits on ' + action, async () => {
      const attachments = Array.from({ length: 10 }, () => ({ ...attachment, name: 'n'.repeat(500), type: 't'.repeat(100), size: 50 * 1024 * 1024 }));
      expect((await post(action, { message: 'x'.repeat(500_000), attachments })).status).toBe(200);
    });
    it('rejects malformed JSON on ' + action, async () => {
      const response = await fetch(`${base}/api/instances/a/${action}`, { method: 'POST',
        headers: { authorization: `Bearer ${token}` }, body: '{' });
      expect(response.status).toBe(400);
      expect(source.steerInput).not.toHaveBeenCalled();
      expect(source.sendInput).not.toHaveBeenCalled();
    });
    it.each(invalidBodies.map((body, index) => ({ body, index })))('rejects invalid body $index on ' + action, async ({ body }) => {
      expect((await post(action, body)).status).toBe(400);
      expect(source.steerInput).not.toHaveBeenCalled();
      expect(source.sendInput).not.toHaveBeenCalled();
    });
  }
});
