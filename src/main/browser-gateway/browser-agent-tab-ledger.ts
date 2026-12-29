/**
 * Which Chrome tabs agents opened, and which session last used each. Chrome
 * and the extension cannot tell a tab James opened from one an agent opened
 * through browser.find_or_open, so Harness keeps its own record: only a tab
 * listed here may be closed on an agent's behalf (see browser-protected-tab-hygiene).
 *
 * In memory only. After a Harness restart no tab is known to have been opened
 * by an agent, so none is closed automatically; nothing is ever closed on a guess.
 */

/** A tab a live session used within this long is still in use. */
export const AGENT_TAB_IDLE_MS = 15 * 60_000;

const MAX_TRACKED_TABS = 1_000;

/** How long the extension keeps a session's claim on a tab after its last command (leaseMs in browser-session-claims.js). */
export const BROWSER_TAB_CLAIM_LEASE_MS = 30 * 60_000;

/**
 * Taken off the lease before Harness trusts a claim is still held: the time a reply takes to come back from a remote
 * computer, and the time the caller's own next command takes to reach the extension (a review answers within 15 s).
 */
const CLAIM_EXPIRY_MARGIN_MS = 2 * 60_000;

export interface AgentTabRecord {
  /** The session that opened the tab. */
  openedBy: string;
  /**
   * The session the extension last claimed the tab for: it opened it, or the extension ran a command it sent (a
   * find_or_open reservation included) or said it claimed the tab for one that then failed (see trackTabClaims). A
   * Harness result that never reached Chrome does not count.
   */
  lastUsedBy: string;
  /**
   * When the extension made or renewed that claim, as Harness sees it: when the claiming command was sent, which is no
   * later (recordUsed), or when the opened tab was listed, one reply's trip later (recordOpened; the expiry margin covers
   * that trip). The claim ends BROWSER_TAB_CLAIM_LEASE_MS after the extension's own moment.
   */
  claimedAt: number;
  /**
   * Set when another session's command may have claimed the tab without saying so (it failed with no answer on the
   * claim, a timeout say): Chrome may hold the tab for that session instead. Cleared by the next known claim.
   */
  holderUncertain?: true;
  /** The last time any agent call for the tab reached Harness, claimed or not (the idle check in browser-protected-tab-hygiene). */
  lastUsedAt: number;
}

export class BrowserAgentTabLedger {
  private readonly tabs = new Map<string, AgentTabRecord>();

  constructor(private readonly now: () => number = Date.now) {}

  recordOpened(targetId: string, instanceId: string): void {
    this.tabs.delete(targetId);
    const now = this.now();
    this.tabs.set(targetId, { openedBy: instanceId, lastUsedBy: instanceId, claimedAt: now, lastUsedAt: now });
    // Oldest entries go first; a Map iterates in insertion order and every use re-inserts.
    for (const oldest of this.tabs.keys()) {
      if (this.tabs.size <= MAX_TRACKED_TABS) break;
      this.tabs.delete(oldest);
    }
  }

  /**
   * Notes that the extension claimed the tab for a session, for a command sent at `sentAt` (the extension claims after
   * that); tabs agents did not open are not tracked.
   */
  recordUsed(targetId: string, instanceId: string, sentAt: number): void {
    const record = this.tabs.get(targetId);
    if (!record) return;
    this.tabs.delete(targetId);
    this.tabs.set(targetId, { openedBy: record.openedBy, lastUsedBy: instanceId, claimedAt: sentAt, lastUsedAt: this.now() });
  }

  /** Notes that a command from this session may have claimed the tab: unless it already holds it, the holder is unknown. */
  recordClaimUnknown(targetId: string, instanceId: string): void {
    const record = this.tabs.get(targetId);
    if (!record || record.lastUsedBy === instanceId) return;
    this.tabs.set(targetId, { ...record, holderUncertain: true });
  }

  /** Notes an agent call for the tab that may not have reached Chrome: the tab is in use, its holder unchanged. */
  recordActivity(targetId: string): void {
    const record = this.tabs.get(targetId);
    if (!record) return;
    this.tabs.delete(targetId);
    this.tabs.set(targetId, { ...record, lastUsedAt: this.now() });
  }

  /**
   * The session Chrome last claimed the tab for, whether another session's command may have claimed it since, and
   * whether that claim may have run out. A command sent as that session after the claim ran out would claim the tab
   * for it afresh, so a caller acting on the session's behalf (not as the session itself) must not send one.
   */
  holder(targetId: string): { instanceId: string; uncertain: boolean; claimMayHaveExpired: boolean } | undefined {
    const record = this.tabs.get(targetId);
    return record && {
      instanceId: record.lastUsedBy,
      uncertain: record.holderUncertain === true,
      claimMayHaveExpired: this.now() >= record.claimedAt + BROWSER_TAB_CLAIM_LEASE_MS - CLAIM_EXPIRY_MARGIN_MS,
    };
  }

  get(targetId: string): Readonly<AgentTabRecord> | undefined {
    return this.tabs.get(targetId);
  }

  openedBy(instanceId: string): string[] {
    return [...this.tabs.entries()]
      .filter(([, record]) => record.openedBy === instanceId)
      .map(([targetId]) => targetId);
  }
}
