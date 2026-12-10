import { describe, expect, it } from 'vitest';
import type { MobileMemberProfile } from '../../shared/types/mobile-gateway.types';
import type { QuotaAccountProfile } from '../../shared/utils/provider-quota-account-sections';
import { buildMemberCreateConfig, memberSessionPolicy, MobileSessionRequestError } from './mobile-gateway-member-session';

// The default Claude and Codex accounts both have the id `legacy`.
const defaults = [
  { id: 'legacy', provider: 'claude', label: 'Existing Claude account', enabled: true },
  { id: 'legacy', provider: 'codex', label: 'Existing Codex account', enabled: true },
] as unknown as QuotaAccountProfile[];

const claudeOnly: MobileMemberProfile = {
  profileId: 'p1',
  name: 'Second person',
  createdAt: 1,
  session: {
    workerNodeId: 'her-worker',
    workingDirectory: '/home/member/work',
    allowedAccounts: [{ provider: 'claude', id: 'legacy' }],
  },
};

describe('member sessions with the default accounts', () => {
  it('lets Claude start and refuses Codex when only the default Claude account is allowed', () => {
    expect(buildMemberCreateConfig(claudeOnly, { provider: 'claude' }, defaults)).toMatchObject({
      provider: 'claude',
      allowedAccountProfileIds: ['legacy'],
    });
    expect(() => buildMemberCreateConfig(claudeOnly, { provider: 'codex' }, defaults))
      .toThrow(new MobileSessionRequestError(409, 'No Codex account is set up for you yet.'));
  });

  it('fences a restored or revived session to the accounts of its own provider only', () => {
    const both: MobileMemberProfile = {
      ...claudeOnly,
      session: {
        ...claudeOnly.session!,
        allowedAccounts: [{ provider: 'claude', id: 'legacy' }, { provider: 'codex', id: 'acct-codex' }],
      },
    };
    expect(memberSessionPolicy(both, 'claude').allowedAccountProfileIds).toEqual(['legacy']);
    expect(memberSessionPolicy(both, 'codex').allowedAccountProfileIds).toEqual(['acct-codex']);
  });

  it('gives a member session no other provider to fail over to', () => {
    expect(buildMemberCreateConfig(claudeOnly, { provider: 'claude' }, defaults).failoverProviders).toEqual([]);
    expect(memberSessionPolicy(claudeOnly, 'claude').failoverProviders).toEqual([]);
  });

  // Account routing reads an empty list as "any account", so this must never come back as an empty fence.
  it('refuses a restored or revived session for a provider the person is allowed no account of', () => {
    expect(() => memberSessionPolicy(claudeOnly, 'codex'))
      .toThrow(new MobileSessionRequestError(409, 'This person is not allowed an account for this session.'));
    expect(() => memberSessionPolicy(claudeOnly, undefined)).toThrow(MobileSessionRequestError);
  });
});
