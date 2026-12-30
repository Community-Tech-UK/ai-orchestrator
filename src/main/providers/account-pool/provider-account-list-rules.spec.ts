import { describe, expect, it } from 'vitest';
import type { ProviderAccountProfile } from '../../../shared/types/provider-account.types';
import { accountListRefusals, accountProfilesInUse, type AccountListChange } from './provider-account-list-rules';

function account(id: string, overrides: Partial<ProviderAccountProfile> = {}): ProviderAccountProfile {
  return {
    id, provider: 'claude', label: id, expectedIdentity: null, expectedAccountKey: null, planLabel: null, priority: 0,
    enabled: true, automationPolicy: 'allow-routed', isLegacy: false, createdAt: 1, updatedAt: 1, ...overrides,
  };
}

const confirmed = { claude: { acknowledgedOwnershipAt: 5 } } as unknown as AccountListChange['current']['pools'];
const unconfirmed = {} as AccountListChange['current']['pools'];
const token = { mintedAt: 10, expiresAt: 20, switchedOver: false };

function refusals(
  before: ProviderAccountProfile[],
  after: ProviderAccountProfile[],
  { pools = confirmed, inUse = [] as string[] } = {},
): string[] {
  return accountListRefusals({ current: { profiles: before, pools }, profiles: after, inUse: () => inUse });
}

describe('the account rules for a whole-list write', () => {
  it('allows a change the Accounts page allows: one account switched to use its spare usage', () => {
    const before = [account('work'), account('home', { priority: 1 })];
    expect(refusals(before, [before[0], { ...before[1], useSpareUsage: true }])).toEqual([]);
  });

  it('refuses turning off the last enabled account', () => {
    const before = [account('work'), account('home', { priority: 1, enabled: false })];
    expect(refusals(before, [{ ...before[0], enabled: false }, before[1]]))
      .toEqual(['At least one Claude account must stay enabled.']);
  });

  it('does not count a live-test fixture as the account that stays on, and lets the fixture go', () => {
    const real = account('cx', { provider: 'codex' });
    const fixture = account('lt', { provider: 'codex', priority: 1, liveTestFixture: true });
    expect(refusals([real, fixture], [{ ...real, enabled: false }, fixture])).toEqual(['At least one Codex account must stay enabled.']);
    expect(refusals([real, fixture], [real])).toEqual([]);
  });

  it('refuses removing the last enabled account, and removing every account', () => {
    const before = [account('work'), account('home', { priority: 1, enabled: false })];
    expect(refusals(before, [before[1]])).toEqual(['At least one Claude account must stay enabled.']);
    expect(refusals(before, [])).toEqual(['At least one Claude account must stay enabled.']);
  });

  it('refuses enabling a second account before ownership is confirmed, and allows it after', () => {
    const before = [account('work'), account('home', { priority: 1, enabled: false })];
    const after = [before[0], { ...before[1], enabled: true }];
    expect(refusals(before, after, { pools: unconfirmed }))
      .toEqual(['Confirm that every Claude account in this pool is one you personally pay for before enabling a second account.']);
    expect(refusals(before, [...after, account('extra', { priority: 2 })], { pools: unconfirmed })).toHaveLength(1);
    expect(refusals(before, after, { pools: confirmed })).toEqual([]);
  });

  it('refuses swapping which account is on, or replacing it with a new one, before ownership is confirmed', () => {
    const ownership = 'Confirm that every Claude account in this pool is one you personally pay for before enabling a second account.';
    const before = [account('work'), account('home', { priority: 1, enabled: false })];
    expect(refusals(before, [{ ...before[0], enabled: false }, { ...before[1], enabled: true }], { pools: unconfirmed }))
      .toEqual([ownership]);
    expect(refusals(before, [before[1], account('new', { priority: 2 })], { pools: unconfirmed })).toEqual([ownership]);
    expect(refusals([], [account('a'), account('b', { priority: 1 })], { pools: unconfirmed })).toEqual([ownership]);
    expect(refusals([], [account('first')], { pools: unconfirmed })).toEqual([]);
  });

  it('leaves two accounts that were already enabled alone in a pool that has not been confirmed', () => {
    const before = [account('work'), account('home', { priority: 1 })];
    expect(refusals(before, [before[0], { ...before[1], label: 'Home' }], { pools: unconfirmed })).toEqual([]);
  });

  it('refuses removing an account a running session is using', () => {
    const before = [account('work'), account('home', { priority: 1 })];
    expect(refusals(before, [before[0]], { inUse: ['home'] }))
      .toEqual(['The Claude account "home" is in use by a running session. End or switch that session first.']);
    expect(refusals(before, [before[0]], { inUse: ['work'] })).toEqual([]);
  });

  it('refuses inventing a one-year token or changing its dates, and allows flipping its switch', () => {
    const before = [account('work', { claudeToken: token }), account('home', { priority: 1 })];
    expect(refusals(before, [{ ...before[0], claudeToken: { ...token, switchedOver: true } }, before[1]])).toEqual([]);
    expect(refusals(before, [before[0], { ...before[1], claudeToken: { ...token, switchedOver: true } }]))
      .toEqual(['"home" has no one-year token yet. Harness mints one when the account is signed in automatically.']);
    expect(refusals(before, [{ ...before[0], claudeToken: { ...token, expiresAt: 99 } }, before[1]]))
      .toEqual(['Harness records "work"\'s one-year token when it mints one; only its switch can be changed.']);
    expect(refusals(before, [{ ...before[0], claudeToken: undefined }, before[1]])).toHaveLength(1);
  });

  it('refuses a pool write that confirms or withdraws ownership, and allows other pool changes', () => {
    const current = { profiles: [account('work')], pools: unconfirmed };
    const write = (pools: unknown) => accountListRefusals({ current, pools: pools as never, inUse: () => [] });
    expect(write({ claude: { acknowledgedOwnershipAt: 7 } }))
      .toEqual(['Confirming that every Claude account is one you personally pay for is done on the Accounts page, not by this command.']);
    expect(write({ claude: { acknowledgedOwnershipAt: null, failoverMode: 'off' } })).toEqual([]);
    expect(accountListRefusals({ current: { ...current, pools: confirmed }, pools: {}, inUse: () => [] })).toHaveLength(1);
  });

  it('judges each provider on its own', () => {
    const before = [account('work'), account('cx', { provider: 'codex' })];
    expect(refusals(before, [before[0], { ...before[1], enabled: false }]))
      .toEqual(['At least one Codex account must stay enabled.']);
  });
});

describe('accountProfilesInUse', () => {
  it('lists the accounts of live sessions, counting a session with no account as the existing sign-in', () => {
    const instances = [
      { provider: 'claude', accountProfileId: 'work', status: 'idle', currentModel: undefined },
      { provider: 'claude', accountProfileId: undefined, status: 'busy', currentModel: undefined },
      { provider: 'claude', accountProfileId: 'gone', status: 'terminated', currentModel: undefined },
      { provider: 'codex', accountProfileId: 'cx', status: 'idle', currentModel: undefined },
    ] as unknown as Parameters<typeof accountProfilesInUse>[0];
    expect(accountProfilesInUse(instances, 'claude')).toEqual(['work', 'legacy']);
  });
});
