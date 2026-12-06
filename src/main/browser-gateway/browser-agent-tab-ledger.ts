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

export interface AgentTabRecord {
  /** The session that opened the tab. */
  openedBy: string;
  /** The session that last used it: the one the extension holds the tab for. */
  lastUsedBy: string;
  lastUsedAt: number;
}

export class BrowserAgentTabLedger {
  private readonly tabs = new Map<string, AgentTabRecord>();

  constructor(private readonly now: () => number = Date.now) {}

  recordOpened(targetId: string, instanceId: string): void {
    this.tabs.delete(targetId);
    this.tabs.set(targetId, { openedBy: instanceId, lastUsedBy: instanceId, lastUsedAt: this.now() });
    // Oldest entries go first; a Map iterates in insertion order and every use re-inserts.
    for (const oldest of this.tabs.keys()) {
      if (this.tabs.size <= MAX_TRACKED_TABS) break;
      this.tabs.delete(oldest);
    }
  }

  /** Notes a session's use of a tab; tabs agents did not open are not tracked. */
  recordUsed(targetId: string, instanceId: string): void {
    const record = this.tabs.get(targetId);
    if (!record) return;
    this.tabs.delete(targetId);
    this.tabs.set(targetId, { ...record, lastUsedBy: instanceId, lastUsedAt: this.now() });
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
