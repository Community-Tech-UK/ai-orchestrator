import { describe, expect, it } from 'vitest';
import { BrowserAgentTabLedger } from './browser-agent-tab-ledger';

describe('BrowserAgentTabLedger', () => {
  it('records the session that opened a tab and the one that last used it', () => {
    let now = 100;
    const ledger = new BrowserAgentTabLedger(() => now);
    ledger.recordOpened('tab-1', 'session-a');
    now = 500;
    ledger.recordUsed('tab-1', 'session-b');

    expect(ledger.get('tab-1')).toEqual({ openedBy: 'session-a', lastUsedBy: 'session-b', lastUsedAt: 500 });
    expect(ledger.openedBy('session-a')).toEqual(['tab-1']);
    expect(ledger.openedBy('session-b')).toEqual([]);
  });

  it('does not track a tab an agent did not open, however often it is used', () => {
    const ledger = new BrowserAgentTabLedger();
    ledger.recordUsed('tab-opened-by-james', 'session-a');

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
