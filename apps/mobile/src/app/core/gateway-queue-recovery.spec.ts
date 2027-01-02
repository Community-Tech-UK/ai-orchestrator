import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GatewayClient } from './gateway-client.service';
import { HostStore } from './host-store';
import type { MobileServerEvent, MobileSnapshot, PairedHost } from './models';

const HOST: PairedHost = {
  id: 'host-one', name: 'Example host', host: 'example.invalid', port: 8899,
  token: 'TEST_ONLY_PLACEHOLDER', addedAt: 0,
};
const SNAPSHOT: MobileSnapshot = {
  hostName: 'Example host', serverTime: 0, projects: [], prompts: [],
  pause: { isPaused: false, reasons: [], pausedAt: null, lastChange: 0 },
  instances: [{
    id: 'session', displayName: 'Example session', provider: 'codex', status: 'busy',
    workingDirectory: '/example', projectName: 'Example', createdAt: 0, lastActivity: 0,
    pendingApprovalCount: 0, hasUnreadCompletion: false,
    queuedMessages: [
      { id: 'q1', message: 'First', hasAttachments: true, enqueuedAt: 0, attempts: 0 },
      { id: 'q2', message: 'Second', hasAttachments: false, enqueuedAt: 1, attempts: 0 },
    ],
  }],
};

function setup() {
  const activeHost = signal(HOST);
  const fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  TestBed.configureTestingModule({ providers: [
    { provide: HostStore, useValue: { hosts: signal([HOST]), activeHost } },
  ] });
  const client = TestBed.inject(GatewayClient);
  const receive = (event: MobileServerEvent) =>
    (client as unknown as { handleEvent(event: MobileServerEvent): void }).handleEvent(event);
  receive({ type: 'snapshot', data: SNAPSHOT });
  return { client, activeHost, fetchMock, receive };
}

afterEach(() => vi.unstubAllGlobals());

describe('GatewayClient queue recovery boundary', () => {
  it('finds a queued send after both the reply and live update were lost', async () => {
    const { client, fetchMock } = setup();
    fetchMock.mockImplementation(async (url, init) => {
      if (init.method === 'POST') throw new TypeError('Disconnected');
      if (!url.endsWith('/snapshot')) return new Response('[]');
      const id = JSON.parse(fetchMock.mock.calls[0][1].body).idempotencyKey;
      return new Response(JSON.stringify({ ...SNAPSHOT, instances: [{ ...SNAPSHOT.instances[0],
        queuedMessages: [{ id, message: 'Second', hasAttachments: false, enqueuedAt: 2, attempts: 0 }] }] }));
    });
    await expect(client.sendInput('session', 'Second')).resolves.toEqual({ queued: true });
    expect(client.snapshot()?.instances[0].queuedMessages?.[0].id).toMatch(/^mobile-/);
    expect(client.messagesFor('session')).toEqual([]);
    expect(fetchMock.mock.calls.filter(([,init]) => init.method === 'POST')).toHaveLength(1);
  });

  it('honours an accepted Send now even when its reply is lost', async () => {
    const { client, fetchMock, receive } = setup();
    fetchMock.mockRejectedValueOnce(new TypeError('Disconnected'));
    const pending = client.sendQueuedNow('session', 'q2');
    receive({ type: 'instance-output', data: { instanceId: 'session', seq: 1, message: {
      id: 'q2', type: 'user', content: 'Second', timestamp: 2, metadata: { deliveryState: 'accepted' },
    } } });
    await pending;
    expect(client.snapshot()?.instances[0].queuedMessages?.map(item => item.id)).toEqual(['q1']);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('sends by id and refreshes the conversation only after confirmation', async () => {
    const { client, fetchMock } = setup();
    const load = vi.spyOn(client, 'loadMessages').mockResolvedValue(undefined);
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: 'Already sending' }), { status: 409 }));
    await expect(client.sendQueuedNow('session', 'q2')).rejects.toThrow('Already sending');
    expect(client.snapshot()?.instances[0].queuedMessages).toHaveLength(2);
    expect(load).not.toHaveBeenCalled();
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ ok: true })));
    await client.sendQueuedNow('session', 'q2');
    expect(fetchMock).toHaveBeenLastCalledWith('http://example.invalid:8899/api/instances/session/queue/q2/send-now',
      expect.objectContaining({ method: 'POST', body: undefined }));
    expect(client.snapshot()?.instances[0].queuedMessages?.map(item => item.id)).toEqual(['q1']);
    expect(load).toHaveBeenCalledExactlyOnceWith('session');
  });

  it('removes only the confirmed item from the visible queue', async () => {
    const { client, fetchMock } = setup();
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ message: 'First' })));
    await expect(client.cancelQueued('session', 'q1')).resolves.toEqual({ message: 'First' });
    expect(client.snapshot()?.instances[0].queuedMessages?.map((item) => item.id)).toEqual(['q2']);
  });

  it('keeps the queue and refuses draft recovery when delivery already started', async () => {
    const { client, fetchMock } = setup();
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({
      error: 'Delivery has already started. Check the conversation before sending it again.',
    }), { status: 409 }));
    await expect(client.cancelQueued('session', 'q1')).rejects.toThrow('Delivery has already started');
    expect(client.snapshot()?.instances[0].queuedMessages).toHaveLength(2);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('returns a cancelled draft after host navigation without modifying the new host snapshot', async () => {
    const { client, activeHost, fetchMock, receive } = setup();
    const attachments = [{ name: 'photo.png', type: 'image/png', size: 4, data: 'data:image/png;base64,AAAA' }];
    let release!: (response: Response) => void;
    fetchMock.mockReturnValueOnce(new Promise<Response>((resolve) => { release = resolve; }));
    const pending = client.cancelQueued('session', 'q1');
    activeHost.set({ ...HOST, id: 'host-two' });
    const otherSnapshot = { ...SNAPSHOT, hostName: 'Other host' };
    receive({ type: 'snapshot', data: otherSnapshot });
    release(new Response(JSON.stringify({ message: 'First', attachments })));
    await expect(pending).resolves.toEqual({ message: 'First', attachments });
    expect(client.snapshot()).toBe(otherSnapshot);
    expect(client.snapshot()?.instances[0].queuedMessages).toHaveLength(2);
  });
});
