import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PHONE_INVITATION_TTL_MS, PhoneInvitations, type PhoneInvitationDeps } from './phone-invitations';

describe('PhoneInvitations', () => {
  let now: number;
  let phonePaired: boolean;
  let enabled: boolean;
  let homeBases: Set<string>;
  let notified: string[];
  let logLines: string[];
  let requestPhoneCode: ReturnType<typeof vi.fn>;
  let invitations: PhoneInvitations;

  beforeEach(() => {
    now = 1_000_000;
    phonePaired = true;
    enabled = true;
    homeBases = new Set(['test-mac', 'studio']);
    notified = [];
    logLines = [];
    requestPhoneCode = vi.fn(async (homeBase: string) => ({
      homeBase, baseUrl: `https://${homeBase}.example:4879`, pairingToken: `code-for-${homeBase}`, expiresAt: now + 600_000,
    }));
    const deps: PhoneInvitationDeps = {
      enabled: () => enabled,
      hasPairedPhone: () => phonePaired,
      hasHomeBase: (name) => homeBases.has(name.trim()),
      requestPhoneCode: requestPhoneCode as PhoneInvitationDeps['requestPhoneCode'],
      notify: (invitation) => { notified.push(invitation.id); },
      logger: { info: (message, data) => { logLines.push(JSON.stringify({ message, data })); } },
      now: () => now,
    };
    invitations = new PhoneInvitations(deps);
  });

  it('is only sent when a phone is already paired with this Harness', () => {
    phonePaired = false;
    expect(() => invitations.create('test-mac', 'session:1')).toThrow(/No phone is paired/);
    expect(notified).toEqual([]);
    expect(invitations.list()).toEqual([]);
  });

  it('is only sent for a home base this Harness is paired with, and only while the setting is on', () => {
    expect(() => invitations.create('unknown', 'session:1')).toThrow(/No home base called unknown/);
    enabled = false;
    expect(() => invitations.create('test-mac', 'session:1')).toThrow(/off/);
    expect(notified).toEqual([]);
  });

  it('is announced to the phone, listed for it, and logged without any code', () => {
    const invitation = invitations.create('test-mac', 'session:1');
    expect(notified).toEqual([invitation.id]);
    expect(invitations.list()).toEqual([invitation]);
    expect(JSON.stringify(invitations.list())).not.toContain('code-for');
    expect(requestPhoneCode).not.toHaveBeenCalled();
    expect(logLines.join('\n')).toContain('session:1');
  });

  it('expires', async () => {
    const invitation = invitations.create('test-mac', 'session:1');
    now += PHONE_INVITATION_TTL_MS;
    expect(invitations.list()).toEqual([]);
    await expect(invitations.accept(invitation.id)).resolves.toBeUndefined();
    expect(requestPhoneCode).not.toHaveBeenCalled();
  });

  it('pairs the phone with the named Harness only, and only once', async () => {
    invitations.create('studio', 'session:1');
    const invitation = invitations.create('test-mac', 'session:1');
    const code = await invitations.accept(invitation.id);
    expect(code).toMatchObject({ homeBase: 'test-mac', baseUrl: 'https://test-mac.example:4879', pairingToken: 'code-for-test-mac' });
    expect(requestPhoneCode).toHaveBeenCalledTimes(1);
    expect(requestPhoneCode.mock.calls[0]?.[0]).toBe('test-mac');
    await expect(invitations.accept(invitation.id)).resolves.toBeUndefined();
    expect(invitations.list().map((entry) => entry.homeBase)).toEqual(['studio']);
    expect(logLines.join('\n')).not.toContain('code-for');
  });

  it('stays open for a retry when the home base cannot give a code', async () => {
    const invitation = invitations.create('test-mac', 'session:1');
    requestPhoneCode.mockRejectedValueOnce(new Error('Could not reach the home base'));
    await expect(invitations.accept(invitation.id)).rejects.toThrow(/Could not reach/);
    expect(invitations.list()).toHaveLength(1);
    await expect(invitations.accept(invitation.id)).resolves.toMatchObject({ homeBase: 'test-mac' });
  });

  it('can be declined', () => {
    const invitation = invitations.create('test-mac', 'session:1');
    expect(invitations.decline(invitation.id)).toBe(true);
    expect(invitations.decline(invitation.id)).toBe(false);
    expect(invitations.list()).toEqual([]);
  });

  it('asks the home base for one code only, however many times the phone taps accept at once', async () => {
    const invitation = invitations.create('test-mac', 'session:1');
    const [first, second] = await Promise.all([invitations.accept(invitation.id), invitations.accept(invitation.id)]);
    expect([first, second].filter(Boolean)).toHaveLength(1);
    expect(requestPhoneCode).toHaveBeenCalledTimes(1);
  });
});
