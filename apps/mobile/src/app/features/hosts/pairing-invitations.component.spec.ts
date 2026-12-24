import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GatewayClient } from '../../core/gateway-client.service';
import { HostStore } from '../../core/host-store';
import type { MobilePairingInvitationDto, PairedHost } from '../../core/models';
import { invitationPairingDetails, PairingInvitationsComponent } from './pairing-invitations.component';

const MAIN: PairedHost = { id: 'main', name: 'Main Mac', host: 'main.example.test', port: 4879, token: 'PLACEHOLDER_MAIN', addedAt: 0 };
const INVITATION: MobilePairingInvitationDto = { id: 'inv-1', homeBaseName: 'test-mac', createdAt: 1, expiresAt: 2 };
const CODE = { homeBase: 'test-mac', baseUrl: 'http://100.64.0.9:4879', pairingToken: 'PLACEHOLDER_ONE_TIME', expiresAt: 9 };

function setup(listed: MobilePairingInvitationDto[] = [INVITATION]) {
  const pairingInvitations = vi.fn(async () => listed);
  const acceptPairingInvitation = vi.fn(async () => CODE);
  const declinePairingInvitation = vi.fn(async () => ({ ok: true as const }));
  const addHost = vi.fn(async () => undefined);
  TestBed.configureTestingModule({ providers: [
    { provide: HostStore, useValue: { activeHost: signal(MAIN), addHost } },
    { provide: GatewayClient, useValue: { pairingInvitations, acceptPairingInvitation, declinePairingInvitation } },
  ] });
  const fixture = TestBed.createComponent(PairingInvitationsComponent);
  fixture.detectChanges();
  return { fixture, addHost, acceptPairingInvitation, declinePairingInvitation, pairingInvitations };
}

const settle = async (fixture: { whenStable(): Promise<unknown>; detectChanges(): void }) => {
  await fixture.whenStable();
  fixture.detectChanges();
};

afterEach(() => vi.unstubAllGlobals());

describe('invitationPairingDetails', () => {
  it('reads the address and one-time code the host handed back', () => {
    expect(invitationPairingDetails(CODE)).toEqual({ v: 1, host: '100.64.0.9', port: 4879, pairingToken: 'PLACEHOLDER_ONE_TIME', secure: false });
    expect(invitationPairingDetails({ ...CODE, baseUrl: 'https://home.tail.ts.net:4879' })).toMatchObject({ host: 'home.tail.ts.net', secure: true });
  });

  it('refuses an address it cannot use', () => {
    expect(() => invitationPairingDetails({ ...CODE, baseUrl: 'not a url' })).toThrow('cannot use');
    expect(() => invitationPairingDetails({ ...CODE, baseUrl: 'http://100.64.0.9' })).toThrow('cannot use');
  });
});

describe('PairingInvitationsComponent', () => {
  it('shows nothing when the host has no invitations', async () => {
    const { fixture } = setup([]);
    await settle(fixture);
    expect(fixture.nativeElement.textContent.trim()).toBe('');
  });

  it('names the home base and offers one tap to pair', async () => {
    const { fixture } = setup();
    await settle(fixture);
    expect(fixture.nativeElement.textContent).toContain('test-mac');
    expect(fixture.nativeElement.querySelector('.accept')?.textContent).toContain('Pair');
    expect(fixture.nativeElement.textContent).not.toContain('PLACEHOLDER_ONE_TIME');
  });

  it('accepting pairs the phone with that home base only and keeps the selected host', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ deviceId: 'dev-home', token: 'PLACEHOLDER_DEVICE', hostName: 'Test Mac', expiresAt: 5 }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const { fixture, addHost, acceptPairingInvitation } = setup();
    await settle(fixture);
    fixture.nativeElement.querySelector('.accept').click();
    await settle(fixture);
    expect(acceptPairingInvitation).toHaveBeenCalledWith('inv-1');
    expect(fetchMock).toHaveBeenCalledWith('http://100.64.0.9:4879/pair', expect.objectContaining({ method: 'POST' }));
    expect(addHost).toHaveBeenCalledWith(expect.objectContaining({ id: 'dev-home', name: 'Test Mac', host: '100.64.0.9', port: 4879, token: 'PLACEHOLDER_DEVICE' }));
    expect(fixture.nativeElement.querySelector('.invitations')).toBeNull();
  });

  it('says so when the home base cannot be reached, and keeps the invitation to try again', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
    const { fixture, addHost } = setup();
    await settle(fixture);
    fixture.nativeElement.querySelector('.accept').click();
    await settle(fixture);
    expect(addHost).not.toHaveBeenCalled();
    expect(fixture.nativeElement.querySelector('[role="alert"]')?.textContent).toContain('Tailscale');
    expect(fixture.nativeElement.querySelector('.invitations')).not.toBeNull();
  });

  it('says in plain words when the phone cannot save the pairing', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ deviceId: 'dev-home', token: 'PLACEHOLDER_DEVICE', hostName: 'Test Mac', expiresAt: 5 }), { status: 200 })));
    const { fixture, addHost } = setup();
    addHost.mockRejectedValueOnce(new Error('Keychain write failed'));
    await settle(fixture);
    fixture.nativeElement.querySelector('.accept').click();
    await settle(fixture);
    expect(fixture.nativeElement.querySelector('[role="alert"]')?.textContent).toContain('new invitation');
  });

  it('declining tells the host and removes the card', async () => {
    const { fixture, declinePairingInvitation } = setup();
    await settle(fixture);
    fixture.nativeElement.querySelector('.decline').click();
    await settle(fixture);
    expect(declinePairingInvitation).toHaveBeenCalledWith('inv-1');
    expect(fixture.nativeElement.querySelector('.invitations')).toBeNull();
  });
});
