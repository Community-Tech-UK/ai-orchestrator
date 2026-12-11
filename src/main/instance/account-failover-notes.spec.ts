import { describe, expect, it } from 'vitest';
import { accountFailoverNote } from './account-failover-notes';

describe('accountFailoverNote', () => {
  it('says nothing for a switch or a duplicate report of a re-sent turn', () => {
    expect(accountFailoverNote({ outcome: 'switched', toProfileId: 'max-b', continuity: 'replay' }, false)).toBeNull();
    expect(accountFailoverNote({ outcome: 'already-moved', toProfileId: 'max-b', turnNotSent: false }, false)).toBeNull();
  });

  it('asks the user to resend a turn caught by a concurrent switch', () => {
    expect(accountFailoverNote({ outcome: 'already-moved', toProfileId: 'max-b', turnNotSent: true }, false)?.metadata)
      .toEqual({ accountFailover: true, accountFailoverOutcome: 'turn-not-sent' });
  });

  it('distinguishes a park from a failed or impossible switch', () => {
    const notSwitched = { outcome: 'not-switched' as const, reason: 'no-candidate' as const, considered: [] };
    expect(accountFailoverNote(notSwitched, true)?.content).toMatch(/parked/);
    expect(accountFailoverNote(notSwitched, false)?.content).toMatch(/no other account/);
    expect(accountFailoverNote({ ...notSwitched, reason: 'apply-failed' }, false)?.content).toMatch(/could not be moved/);
    expect(accountFailoverNote({ ...notSwitched, reason: 'busy' }, true)?.content).not.toMatch(/No other account/);
  });

  it('names the accounts the user can still pick when none can take over automatically', () => {
    const noneLeft = { outcome: 'not-switched' as const, reason: 'no-candidate' as const, considered: [], byHand: ['ClaudeSUAS'] };
    expect(accountFailoverNote(noneLeft, true)?.content).toBe('No other account can take over automatically, so this session is parked '
      + 'and will resume when the limit lifts. To carry on now, switch this session to ClaudeSUAS with the account button next to the model; '
      + 'Harness uses ClaudeSUAS only when you pick it.');
    expect(accountFailoverNote(noneLeft, false)?.content).toMatch(/only when you pick it\. Then send your message again\.$/);
    expect(accountFailoverNote({ ...noneLeft, byHand: [] }, false)?.content)
      .toBe('Usage limit reached, and no other account can take over automatically right now.');
  });

  it('points to the account button next to the model, never the session header', () => {
    for (const note of [
      accountFailoverNote({ outcome: 'offered', toProfileId: 'max-b' }, true),
      accountFailoverNote({ outcome: 'offered', toProfileId: 'max-b' }, false),
      accountFailoverNote({ outcome: 'not-switched', reason: 'sign-in-unchecked', considered: [] }, true),
    ]) {
      expect(note?.content).toContain('account button next to the model');
      expect(note?.content).not.toContain('session header');
    }
  });

  it('blames a busy computer, not a lack of accounts, when sign-in checks ran out of time', () => {
    const unchecked = { outcome: 'not-switched' as const, reason: 'sign-in-unchecked' as const, considered: [] };
    const parked = accountFailoverNote(unchecked, true);
    expect(parked?.content).toMatch(/didn't finish in time/);
    expect(parked?.content).toMatch(/parked and will resume when the limit lifts/);
    expect(parked?.content).not.toMatch(/No other account/);
    expect(parked?.metadata).toEqual({ providerLimitParked: true, accountFailover: true, accountFailoverOutcome: 'sign-in-unchecked' });
    expect(accountFailoverNote(unchecked, false)?.content).toMatch(/Switch accounts with the account button next to the model in a moment/);
  });

  it('never leaves an offer that arrived mid-switch without a note', () => {
    const offered = { outcome: 'offered' as const, toProfileId: 'max-b' };
    expect(accountFailoverNote(offered, true)?.content).toMatch(/resumes when the limit lifts/);
    expect(accountFailoverNote(offered, false)?.content).toMatch(/send your message again/);
  });
});
