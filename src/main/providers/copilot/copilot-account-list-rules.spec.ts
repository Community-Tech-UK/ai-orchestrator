import { describe, expect, it } from 'vitest';
import type { CopilotAccountProfile, CopilotAccountRoutingRule } from '../../../shared/types/copilot-account.types';
import { copilotListRefusals, copilotRulesAfterAccountsWrite } from './copilot-account-list-rules';

const profile = (id: string, isDefault = false): CopilotAccountProfile => ({
  id, label: id, expectedLogin: null, host: 'github.com', accountKind: 'personal',
  scopePolicy: 'default-eligible', automationPolicy: 'allow-routed', isDefault, createdAt: 1, updatedAt: 1,
});
const rule = (id: string, profileId: string): CopilotAccountRoutingRule => ({
  id, profileId, matcher: { type: 'owner', host: 'github.com', owner: 'acme' }, isProtected: false, createdAt: 1, updatedAt: 1,
});

describe('copilotListRefusals', () => {
  const work = profile('work', true);
  const home = profile('home');
  const current = { profiles: [work, home], rules: [rule('r1', 'home')] };

  it('allows a change the Copilot accounts page would allow', () => {
    expect(copilotListRefusals({ current, profiles: [work, { ...home, label: 'Home seat' }], inUse: ['home'] })).toEqual([]);
    expect(copilotListRefusals({ current, rules: [], inUse: ['home'] })).toEqual([]);
    expect(copilotListRefusals({ current: { profiles: [work, home], rules: [] }, profiles: [work], inUse: [] })).toEqual([]);
  });

  it('refuses removing an account a running session uses, in the page\'s words', () => {
    expect(copilotListRefusals({ current: { profiles: [work, home], rules: [] }, profiles: [work], inUse: ['home'] }))
      .toEqual(['That Copilot account is in use by a running session. End or switch that session first.']);
  });

  it('refuses a rule that names an account that is not there, once per rule', () => {
    expect(copilotListRefusals({ current, profiles: [work], inUse: [] }))
      .toEqual(['Routing rule r1 references unknown profile home']);
    expect(copilotListRefusals({ current, rules: [rule('r2', 'ghost'), rule('r3', 'ghost')], inUse: [] }))
      .toEqual(['Routing rule r2 references unknown profile ghost', 'Routing rule r3 references unknown profile ghost']);
  });
});

describe('copilotRulesAfterAccountsWrite', () => {
  const work = profile('work', true);
  const home = profile('home');
  const workRule = rule('r1', 'work');
  const homeRule = rule('r2', 'home');

  it('drops the rules of an account the write removes, as the page\'s Remove does', () => {
    expect(copilotRulesAfterAccountsWrite({ profiles: [work, home], rules: [workRule, homeRule] }, [work]))
      .toEqual([workRule]);
    expect(copilotRulesAfterAccountsWrite({ profiles: [work, home], rules: [workRule, homeRule] }, []))
      .toEqual([]);
  });

  it('keeps every rule when no account is removed, and keeps a rule that already named a missing account', () => {
    expect(copilotRulesAfterAccountsWrite({ profiles: [work, home], rules: [workRule, homeRule] }, [work, { ...home, label: 'x' }]))
      .toEqual([workRule, homeRule]);
    const orphan = rule('r3', 'ghost');
    expect(copilotRulesAfterAccountsWrite({ profiles: [work, home], rules: [orphan, homeRule] }, [work]))
      .toEqual([orphan]);
  });
});
