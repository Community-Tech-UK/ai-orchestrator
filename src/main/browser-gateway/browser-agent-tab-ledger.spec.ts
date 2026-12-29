import { describe, expect, it } from 'vitest';
import { BROWSER_TAB_CLAIM_LEASE_MS, BrowserAgentTabLedger } from './browser-agent-tab-ledger';

describe('BrowserAgentTabLedger', () => {
  it('records the session that opened a tab and the one that last used it', () => {
    let now = 100;
    const ledger = new BrowserAgentTabLedger(() => now);
    ledger.recordOpened('tab-1', 'session-a');
    now = 500;
    ledger.recordUsed('tab-1', 'session-b', 450);

    expect(ledger.get('tab-1')).toEqual({ openedBy: 'session-a', lastUsedBy: 'session-b', claimedAt: 450, lastUsedAt: 500 });
    expect(ledger.openedBy('session-a')).toEqual(['tab-1']);
    expect(ledger.openedBy('session-b')).toEqual([]);
  });

  it('counts any agent call as use of the tab without changing who holds it', () => {
    let now = 100;
    const ledger = new BrowserAgentTabLedger(() => now);
    ledger.recordOpened('tab-1', 'session-a');
    now = 900;
    ledger.recordActivity('tab-1');
    ledger.recordActivity('tab-opened-by-james');

    expect(ledger.get('tab-1')).toEqual({ openedBy: 'session-a', lastUsedBy: 'session-a', claimedAt: 100, lastUsedAt: 900 });
    expect(ledger.get('tab-opened-by-james')).toBeUndefined();
  });

  it('marks the holder unknown when another session may have claimed the tab, until a known claim', () => {
    let now = 100;
    const ledger = new BrowserAgentTabLedger(() => now);
    ledger.recordOpened('tab-1', 'session-a');
    // The holder's own unanswered command cannot have moved the tab.
    ledger.recordClaimUnknown('tab-1', 'session-a');
    expect(ledger.get('tab-1')?.holderUncertain).toBeUndefined();
    ledger.recordClaimUnknown('tab-1', 'session-b');
    ledger.recordClaimUnknown('tab-opened-by-james', 'session-b');
    expect(ledger.get('tab-1')).toEqual({ openedBy: 'session-a', lastUsedBy: 'session-a', claimedAt: 100, lastUsedAt: 100, holderUncertain: true });
    expect(ledger.get('tab-opened-by-james')).toBeUndefined();
    now = 300;
    ledger.recordUsed('tab-1', 'session-b', 250);
    expect(ledger.get('tab-1')).toEqual({ openedBy: 'session-a', lastUsedBy: 'session-b', claimedAt: 250, lastUsedAt: 300 });
  });

  it('says the holder\'s claim may have run out before the extension\'s 30-minute lease ends, counted from the claim, not later activity', () => {
    let now = 1_000;
    const ledger = new BrowserAgentTabLedger(() => now);
    ledger.recordOpened('tab-1', 'session-a');
    expect(ledger.holder('tab-1')).toEqual({ instanceId: 'session-a', uncertain: false, claimMayHaveExpired: false });
    // A call that never reached Chrome does not renew the claim.
    now = 1_000 + 20 * 60_000;
    ledger.recordActivity('tab-1');
    now = 1_000 + BROWSER_TAB_CLAIM_LEASE_MS - 3 * 60_000;
    expect(ledger.holder('tab-1')?.claimMayHaveExpired).toBe(false);
    // Within the margin before the lease ends, and after it.
    now = 1_000 + BROWSER_TAB_CLAIM_LEASE_MS - 60_000;
    expect(ledger.holder('tab-1')?.claimMayHaveExpired).toBe(true);
    now = 1_000 + BROWSER_TAB_CLAIM_LEASE_MS + 1;
    expect(ledger.holder('tab-1')?.claimMayHaveExpired).toBe(true);
    // A claimed command renews it from the moment it was sent.
    const sentAt = now - 5_000;
    ledger.recordUsed('tab-1', 'session-a', sentAt);
    expect(ledger.holder('tab-1')?.claimMayHaveExpired).toBe(false);
    now = sentAt + BROWSER_TAB_CLAIM_LEASE_MS - 60_000;
    expect(ledger.holder('tab-1')?.claimMayHaveExpired).toBe(true);
  });

  it('does not track a tab an agent did not open, however often it is used', () => {
    const ledger = new BrowserAgentTabLedger();
    ledger.recordUsed('tab-opened-by-james', 'session-a', 0);

    expect(ledger.get('tab-opened-by-james')).toBeUndefined();
    expect(ledger.openedBy('session-a')).toEqual([]);
  });

  it('forgets the least recently used tabs once it holds too many', () => {
    const ledger = new BrowserAgentTabLedger();
    for (let index = 0; index < 1_001; index += 1) ledger.recordOpened(`tab-${index}`, 'session-a');

    expect(ledger.get('tab-0')).toBeUndefined();
    expect(ledger.get('tab-1')).toBeDefined();
    expect(ledger.get('tab-1000')).toBeDefined();
  });
});
