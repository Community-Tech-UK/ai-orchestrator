import type { BrowserGatewayResult } from '@contracts/types/browser';
import { getLogger } from '../logging/logger';
import { AGENT_TAB_IDLE_MS, type BrowserAgentTabLedger } from './browser-agent-tab-ledger';
import type { BrowserExistingTabAttachment, BrowserExtensionTabStore } from './browser-extension-tab-store';
import type { BrowserGatewayCloseTabRequest } from './browser-gateway-service-types';
import { withBrowserSessionOfInstance } from './browser-session-context';
import { deriveBrowserTargetInspectionState } from './browser-target-inspection';

const logger = getLogger('BrowserProtectedTabHygiene');

// The extension's own wording for a refused read (resources/browser-extension/background.js,
// assertSecretObservationAllowed). The spec reads that file, so rewording it there fails loudly.
const BLOCKED_READ = 'browser_secret_observation_blocked_for_tainted_origin: command not run.';
const SECRET_IN_PAGE = 'Secret protection is active because';
const RECOVERY_CLAUSE = 'If it stays, call browser.recover_secret_observation';

const MAX_NAMED_TABS = 5;

/**
 * What an agent should do about other tabs that keep a site's secret protection
 * on. Target ids only: never a page address, title or value. Asking the user
 * (browser.recover_secret_observation) is named by the caller, after this.
 */
export function describeLockHolders(targetIds: readonly string[]): string {
  const named = targetIds.slice(0, MAX_NAMED_TABS).join(', ');
  const more = targetIds.length > MAX_NAMED_TABS
    ? ` and ${targetIds.length - MAX_NAMED_TABS} more (browser.list_targets shows them)`
    : '';
  return `Other tabs that agents opened on this site hold the same lock: ${named}${more} `
    + '(for browser.close_tab, profileId is the target id without the ending ":target"). '
    + 'Close these with browser.close_tab, or navigate this tab to another page on the site, then read again.';
}

export interface BrowserProtectedTabHygieneDeps {
  tabs: Pick<BrowserExtensionTabStore, 'listTabs' | 'getTab'>;
  ledger: Pick<BrowserAgentTabLedger, 'get' | 'openedBy'>;
  isSessionLive: (instanceId: string) => boolean;
  closeTab: (request: BrowserGatewayCloseTabRequest) => Promise<BrowserGatewayResult<unknown>>;
  now?: () => number;
}

/**
 * Stale protected tabs keep a site's secret protection on (a written value still
 * sits in some open tab), so a fresh sign-in on that site cannot read its page.
 * Harness clears them, but only tabs an agent opened (BrowserAgentTabLedger):
 * a tab James opened is never closed.
 */
export class BrowserProtectedTabHygiene {
  constructor(private readonly deps: BrowserProtectedTabHygieneDeps) {}

  /**
   * The refused-read text with the other agent-opened protected tabs of the
   * site named ahead of the step that asks the user. Undefined when the message
   * is not that refusal or no such tab exists.
   */
  adviseOnBlockedRead(profileId: string, targetId: string, message: string): string | undefined {
    if (!message.startsWith(BLOCKED_READ) || !message.includes(SECRET_IN_PAGE)) return undefined;
    const advice = this.lockAdvice(profileId, targetId);
    if (!advice) return undefined;
    const at = message.indexOf(RECOVERY_CLAUSE);
    return at === -1 ? `${message} ${advice}` : `${message.slice(0, at)}${advice} ${message.slice(at)}`;
  }

  /** The advice for a tab's site, or undefined when no other agent-opened protected tab holds its lock. */
  lockAdvice(profileId: string, targetId: string): string | undefined {
    const tab = this.deps.tabs.getTab(profileId, targetId);
    const holders = tab ? this.lockHolders(tab) : [];
    return holders.length > 0 ? describeLockHolders(holders.map((holder) => holder.targetId)) : undefined;
  }

  /**
   * Before a saved login is written to a site: close the protected tabs agents
   * opened on that site that no live session has used for 15 minutes. Never the
   * tab being filled, never one a live session used since.
   */
  async closeIdleLockHolders(profileId: string, targetId: string): Promise<void> {
    const tab = this.deps.tabs.getTab(profileId, targetId);
    if (!tab) return;
    const now = (this.deps.now ?? Date.now)();
    for (const holder of this.lockHolders(tab)) {
      const record = this.deps.ledger.get(holder.targetId);
      if (!record) continue;
      const inUse = this.deps.isSessionLive(record.lastUsedBy) && now - record.lastUsedAt < AGENT_TAB_IDLE_MS;
      if (!inUse) await this.close(holder, record.lastUsedBy);
    }
  }

  /**
   * A session has ended: close the tabs it opened that are still protected,
   * unless another live session has taken one over since.
   */
  async closeEndedSessionTabs(instanceId: string): Promise<void> {
    for (const targetId of this.deps.ledger.openedBy(instanceId)) {
      const tab = this.deps.tabs.listTabs().find((candidate) => candidate.targetId === targetId);
      const record = this.deps.ledger.get(targetId);
      if (!tab || !record || !isProtected(tab)) continue;
      if (record.lastUsedBy !== instanceId && this.deps.isSessionLive(record.lastUsedBy)) continue;
      await this.close(tab, record.lastUsedBy);
    }
  }

  /** Other tabs of the same Chrome profile and site that agents opened and that keep the site protected. */
  private lockHolders(tab: BrowserExistingTabAttachment): BrowserExistingTabAttachment[] {
    return this.deps.tabs.listTabs().filter((other) =>
      other.targetId !== tab.targetId
      && other.suspendedAt === undefined
      && other.nodeId === tab.nodeId
      && other.extensionInstanceId === tab.extensionInstanceId
      && other.origin === tab.origin
      && isProtected(other)
      && this.deps.ledger.get(other.targetId) !== undefined);
  }

  /** Closes as the session the extension holds the tab for, which is how it accepts the command. */
  private async close(tab: BrowserExistingTabAttachment, asInstanceId: string): Promise<void> {
    try {
      const result = await withBrowserSessionOfInstance(asInstanceId, () => this.deps.closeTab({
        instanceId: asInstanceId, profileId: tab.profileId, targetId: tab.targetId,
      }));
      if (result.outcome !== 'succeeded') {
        logger.warn('Could not close a stale protected tab', {
          targetId: tab.targetId, outcome: result.outcome, reason: result.reason?.split(/[:\s]/)[0],
        });
      }
    } catch (error) {
      logger.warn('Could not close a stale protected tab', {
        targetId: tab.targetId, errorType: error instanceof Error ? error.name : typeof error,
      });
    }
  }
}

function isProtected(tab: BrowserExistingTabAttachment): boolean {
  return deriveBrowserTargetInspectionState(tab) === 'secret_tainted';
}
