import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
import { MobileRouteError, routeErrorStatus } from './mobile-gateway-http-utils';
import { MobileGatewayHomeBaseHandlers } from './mobile-gateway-home-base-handlers';
import { MobileDeviceRegistry, type MobileDevicePersistence } from './mobile-device-registry';
import { sendMobilePairingInvitationPush } from './mobile-gateway-push';
import { PhoneInvitations } from '../home-base/phone-invitations';
import type { MailHealthReport } from '../mail-watch/mail-watch-views';
import { MailLinkRefusal, type MailDeviceAccess } from '../mail-watch/mail-device-access';

function memoryPersistence(): MobileDevicePersistence {
  let devices: string | undefined;
  let profiles: string | undefined;
  return { load: () => devices, save: (json) => { devices = json; }, loadProfiles: () => profiles, saveProfiles: (json) => { profiles = json; } };
}

const ENDING = { id: 'it', label: 'ClaudeAdapt-IT', endsAt: 42, ends: 'ends between 14 and 17 January' };

describe('home base routes on the phone connection', () => {
  let server: Server;
  let base: string;
  let invitations: PhoneInvitations;
  let issuePhoneCode: ReturnType<typeof vi.fn<(operatorDeviceId: string) => { baseUrl: string; pairingToken: string; expiresAt: number }>>;
  let requestPhoneCode: ReturnType<typeof vi.fn>;
  let mailAccess: Pick<MailDeviceAccess, 'handle'> | null;
  let mailHealth: Promise<MailHealthReport> | null;
  const answerMail = vi.fn<MailDeviceAccess['handle']>();

  beforeEach(async () => {
    issuePhoneCode = vi.fn((_operatorDeviceId: string) => ({ baseUrl: 'http://100.64.0.9:4879', pairingToken: 'phone-code', expiresAt: 42 }));
    requestPhoneCode = vi.fn(async (homeBase: string) => ({ homeBase, baseUrl: 'http://home:4879', pairingToken: 'phone-code', expiresAt: 42 }));
    invitations = new PhoneInvitations({
      enabled: () => true,
      hasPairedPhone: () => true,
      hasHomeBase: () => true,
      requestPhoneCode: requestPhoneCode as never,
      notify: () => undefined,
      logger: { info: () => undefined },
    });
    const handlers = new MobileGatewayHomeBaseHandlers({ issuePhoneCode, getInvitations: () => invitations, getSignInsEnding: () => [ENDING], getMailAccess: () => mailAccess as MailDeviceAccess | null, getMailHealth: () => mailHealth });
    answerMail.mockReset().mockResolvedValue({ v: 1, folders: [] });
    mailAccess = { handle: answerMail };
    mailHealth = null;
    // The test says who is calling in a header; the real gateway takes it from the device token.
    server = createServer((req, res) => {
      const role = req.headers['x-role'] === 'operator' ? 'operator' as const : undefined;
      const segments = new URL(req.url ?? '/', 'http://x').pathname.split('/').filter(Boolean);
      handlers.handle(req, res, segments, req.method ?? 'GET', { deviceId: 'dev-1', role })
        .then((handled) => { if (!handled) { res.writeHead(404); res.end('{}'); } })
        .catch((error: unknown) => { res.writeHead(routeErrorStatus(error) ?? 500); res.end(JSON.stringify({ error: String(error instanceof Error ? error.message : error) })); });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => { await new Promise<void>((resolve) => server.close(() => resolve())); });

  const call = (path: string, method = 'GET', role?: string, body?: string) =>
    fetch(`${base}${path}`, { method, ...(role ? { headers: { 'x-role': role } } : {}), ...(body === undefined ? {} : { body }) });

  it('gives a phone pairing code only to a paired Harness, never to a phone', async () => {
    expect((await call('/api/pairing-codes', 'POST')).status).toBe(403);
    expect(issuePhoneCode).not.toHaveBeenCalled();
    const ok = await call('/api/pairing-codes', 'POST', 'operator');
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ pairingToken: 'phone-code' });
    expect(issuePhoneCode).toHaveBeenCalledWith('dev-1');
  });

  it('passes on a plain refusal from the home base side, such as the setting being off', async () => {
    issuePhoneCode.mockImplementationOnce(() => { throw new Error('Pairing another Harness is off.'); });
    const response = await call('/api/pairing-codes', 'POST', 'operator');
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'Pairing another Harness is off.' });
  });

  it('answers questions about email waits for a paired Harness only, under the id it signed in with', async () => {
    const ask = (operation: string, role?: string, body = '{"v":1}') => call(`/api/mail-watch/${operation}`, 'POST', role, body);
    expect((await ask('folders')).status).toBe(403);
    expect(answerMail).not.toHaveBeenCalled();
    const ok = await ask('folders', 'operator', '{"v":1,"deviceId":"someone-else"}');
    expect([ok.status, await ok.json()]).toEqual([200, { v: 1, folders: [] }]);
    expect(answerMail).toHaveBeenCalledWith('dev-1', 'folders', { v: 1, deviceId: 'someone-else' });
    for (const [path, method] of [['search', 'POST'], ['folders/extra', 'POST'], ['folders', 'GET']]) {
      expect((await call(`/api/mail-watch/${path}`, method, 'operator')).status).toBe(404);
    }
    answerMail.mockRejectedValueOnce(new MailLinkRefusal('This computer may not use that mailbox.', 404));
    const refused = await ask('register', 'operator');
    expect([refused.status, await refused.json()]).toEqual([404, { error: 'This computer may not use that mailbox.' }]);
    answerMail.mockClear();
    await expect(ask('register', 'operator', `{"v":1,"x":"${'a'.repeat(200_000)}"}`).then((response) => { if (!response.ok) throw new Error('refused'); })).rejects.toThrow();
    expect(answerMail).not.toHaveBeenCalled();
    mailAccess = null;
    expect((await ask('folders', 'operator')).status).toBe(503);
  });

  it('lists the sign-ins that are ending', async () => {
    const response = await call('/api/claude-sign-ins-ending');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([ENDING]);
    expect((await call('/api/claude-sign-ins-ending', 'POST')).status).toBe(404);
  });

  it('tells the checker what is wrong with email watching, and never answers for one that has not started', async () => {
    expect((await call('/api/mail-watch-health')).status).toBe(503);
    mailHealth = Promise.resolve({ problems: [{ id: 'reader-stopped', message: 'Harness has stopped checking email.', since: 42 }] });
    const response = await call('/api/mail-watch-health');
    expect(await response.json()).toEqual({ problems: [{ id: 'reader-stopped', message: 'Harness has stopped checking email.', since: 42 }] });
    expect((await call('/api/mail-watch-health', 'POST')).status).toBe(404);
  });

  it('lists invitations to a phone without any code, and refuses a paired Harness', async () => {
    const invitation = invitations.create('test-mac', 'session:1');
    const listed = await (await call('/api/pairing-invitations')).json();
    expect(listed).toEqual([{ id: invitation.id, homeBaseName: 'test-mac', createdAt: invitation.createdAt, expiresAt: invitation.expiresAt }]);
    expect(JSON.stringify(listed)).not.toContain('phone-code');
    expect((await call('/api/pairing-invitations', 'GET', 'operator')).status).toBe(403);
  });

  it('pairs the phone with the named home base when it accepts, once only', async () => {
    const invitation = invitations.create('test-mac', 'session:1');
    const accepted = await call(`/api/pairing-invitations/${invitation.id}/accept`, 'POST');
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toMatchObject({ homeBase: 'test-mac', baseUrl: 'http://home:4879', pairingToken: 'phone-code' });
    expect(requestPhoneCode).toHaveBeenCalledTimes(1);
    expect(requestPhoneCode.mock.calls[0]?.[0]).toBe('test-mac');
    expect((await call(`/api/pairing-invitations/${invitation.id}/accept`, 'POST')).status).toBe(404);
  });

  it('says an unknown or expired invitation is gone, and reports a home base that cannot answer', async () => {
    expect((await call('/api/pairing-invitations/nope/accept', 'POST')).status).toBe(404);
    const invitation = invitations.create('test-mac', 'session:1');
    requestPhoneCode.mockRejectedValueOnce(new MobileRouteError('Could not reach the home base', 502));
    expect((await call(`/api/pairing-invitations/${invitation.id}/accept`, 'POST')).status).toBe(409);
    expect((await call(`/api/pairing-invitations/${invitation.id}/decline`, 'POST')).status).toBe(200);
    expect((await call(`/api/pairing-invitations/${invitation.id}/decline`, 'POST')).status).toBe(404);
  });
});

describe('the invitation push', () => {
  it('goes only to the owner\'s paired phones, carries no code, and names the home base', async () => {
    const registry = new MobileDeviceRegistry(memoryPersistence());
    const phone = registry.pair({ pairingToken: registry.issuePairing().pairingToken, label: 'iPhone' });
    const member = registry.addMember('Someone else');
    const memberPhone = registry.pair({ pairingToken: registry.issuePairing({ profileId: member.profileId }).pairingToken, label: 'Their phone' });
    if (phone.status !== 'paired' || memberPhone.status !== 'paired') throw new Error('expected pairing');
    registry.setApnsToken(phone.device.deviceId, 'owner-phone-token');
    registry.setApnsToken(memberPhone.device.deviceId, 'member-phone-token');
    const send = vi.fn(async () => []);
    sendMobilePairingInvitationPush({
      apnsSender: { isConfigured: () => true, send } as never,
      registry,
      instanceManager: null,
      profileOfInstance: () => 'owner',
      logger: { debug: () => undefined } as never,
    }, { id: 'inv-1', homeBase: 'test-mac' });
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    const [tokens, alert] = send.mock.calls[0] as unknown as [string[], { title: string; body: string; data: Record<string, unknown> }];
    expect(tokens).toEqual(['owner-phone-token']);
    expect(alert.title).toContain('test-mac');
    expect(alert.data).toMatchObject({ kind: 'pairing_invitation', invitationId: 'inv-1' });
    expect(JSON.stringify(alert)).not.toContain('pairingToken');
  });

  describe('what a paired Harness may do on the home base', () => {
    const handlers = new MobileGatewayHomeBaseHandlers({ issuePhoneCode: () => ({ baseUrl: 'x', pairingToken: 'y', expiresAt: 1 }), getInvitations: () => { throw new Error('not used by permits'); }, getSignInsEnding: () => [], getMailAccess: () => null, getMailHealth: () => null });
    const split = (path: string): string[] => path.split('/').filter(Boolean);

    it.each([
      ['GET', '/api/instances'],
      ['POST', '/api/instances'],
      ['POST', '/api/pairing-codes'],
      ['DELETE', '/api/devices/me'],
      ...['folders', 'register', 'status', 'cancel', 'pull', 'confirm', 'acknowledge', 'read-match'].map((operation) => ['POST', `/api/mail-watch/${operation}`]),
    ])('allows %s %s', (method, path) => {
      expect(handlers.permits({ role: 'operator' }, method, split(path))).toBe(true);
    });

    it.each([
      ['POST', '/api/pause'],
      ['POST', '/api/instances/abc/input'],
      ['POST', '/api/instances/abc/permissions/p1'],
      ['POST', '/api/browser-approvals/r1/respond'],
      ['GET', '/api/history'],
      ['POST', '/api/automations'],
      ['GET', '/api/pairing-invitations'],
      ['DELETE', '/api/devices/other'],
      ['GET', '/api/mail-watch/pull'],
      ['POST', '/api/mail-watch/search'],
      ['POST', '/api/mail-watch/pull/extra'],
    ])('refuses %s %s for a paired Harness, so a stolen operator token cannot approve or answer anything', (method, path) => {
      expect(handlers.permits({ role: 'operator' }, method, split(path))).toBe(false);
    });

    it('leaves phones alone', () => {
      expect(handlers.permits({ role: undefined }, 'POST', split('/api/pause'))).toBe(true);
      expect(handlers.permits({ role: 'phone' }, 'POST', split('/api/instances/abc/input'))).toBe(true);
    });
  });
});
