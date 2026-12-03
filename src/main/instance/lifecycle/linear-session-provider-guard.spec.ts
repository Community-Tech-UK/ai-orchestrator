import { describe, expect, it } from 'vitest';
import { ACCOUNT_TIED_SESSION_FIXED, assertSessionKeepsRoute, LINEAR_SESSION_PROVIDER_FIXED } from './linear-session-provider-guard';

const PROVIDER = { providerChanged: true, accountProfileChanged: false };
const ACCOUNT = { providerChanged: false, accountProfileChanged: true };
const BOTH = { providerChanged: true, accountProfileChanged: true };
const NEITHER = { providerChanged: false, accountProfileChanged: false };
const TICKETS = { planQueueRunId: 'run', planQueueRole: 'verifier', planQueueRunKind: 'tickets' };

describe('assertSessionKeepsRoute', () => {
  it('refuses, in fixed words, a provider change on a queue session that the queue marked as belonging to a Linear run', () => {
    expect(() => assertSessionKeepsRoute({ metadata: TICKETS }, PROVIDER)).toThrow(LINEAR_SESSION_PROVIDER_FIXED);
    expect(LINEAR_SESSION_PROVIDER_FIXED).not.toMatch(/[A-Z]{2,5}-\d/);
  });

  it('still allows an account switch on a Plan Queue ticket session', () => {
    expect(() => assertSessionKeepsRoute({ metadata: TICKETS }, ACCOUNT)).not.toThrow();
    expect(() => assertSessionKeepsRoute({ metadata: TICKETS }, NEITHER)).not.toThrow();
  });

  it('leaves every other session alone, whatever changes', () => {
    for (const change of [PROVIDER, ACCOUNT, BOTH, NEITHER]) {
      expect(() => assertSessionKeepsRoute({ metadata: { planQueueRunId: 'run', planQueueRole: 'worker' } }, change)).not.toThrow();
      expect(() => assertSessionKeepsRoute({ metadata: { planQueueRunKind: 'tickets' } }, change)).not.toThrow();
      expect(() => assertSessionKeepsRoute({ metadata: { planQueueRole: 'worker', planQueueRunKind: 'plans' } }, change)).not.toThrow();
      expect(() => assertSessionKeepsRoute({ metadata: undefined }, change)).not.toThrow();
    }
  });

  it('refuses a provider change and an account change on a session marked as an account-tied job', () => {
    for (const change of [PROVIDER, ACCOUNT, BOTH]) {
      expect(() => assertSessionKeepsRoute({ metadata: undefined, accountTied: true }, change)).toThrow(ACCOUNT_TIED_SESSION_FIXED);
    }
    expect(() => assertSessionKeepsRoute({ metadata: undefined, accountTied: true }, NEITHER)).not.toThrow();
  });
});
