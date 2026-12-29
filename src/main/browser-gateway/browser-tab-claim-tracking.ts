import type { BrowserAgentTabLedger } from './browser-agent-tab-ledger';
import { sessionClaimOfFailedCommand } from './browser-extension-command-failures';
import type { BrowserExtensionCommandStore } from './browser-extension-command-store';
import { currentBrowserSessionInstanceId } from './browser-session-context';

type CommandSender = Pick<BrowserExtensionCommandStore, 'sendCommand'>
  & Partial<Pick<BrowserExtensionCommandStore, 'listRecentExtensionInstances'>>;

/**
 * The gateway's command sender, telling the agent-tab ledger which session Chrome holds each tab for. Before a command
 * to a tab runs, the extension's claim step (authorize() in browser-session-claims.js) gives the tab to the session
 * whose browser owner the command carries, and the command can still fail after that. Every route the gateway sends a
 * session's tab command by goes through here: a command that succeeded, or that the extension says it claimed the tab
 * for, moves the holder; one that failed with no answer on its claim (a timeout, a lost link, an older extension or
 * relay) leaves the holder unknown; one the extension did not claim for, or that never reached it, changes nothing.
 */
export function trackTabClaims(
  sender: CommandSender,
  ledger: Pick<BrowserAgentTabLedger, 'recordUsed' | 'recordClaimUnknown'>,
  now: () => number = Date.now,
): CommandSender {
  return {
    // Choosing a Chrome profile reads the connected installs from the same object.
    ...(sender.listRecentExtensionInstances
      ? { listRecentExtensionInstances: sender.listRecentExtensionInstances.bind(sender) }
      : {}),
    sendCommand: (request) => {
      // Read in the same context the command store stamps the session's browser owner from.
      const sessionId = currentBrowserSessionInstanceId();
      const targetId = request.target?.targetId;
      // The extension claims the tab after this moment, so the claim's lease is counted from here (never later).
      const sentAt = now();
      const sent = sender.sendCommand(request);
      // The claim step claims only a command's own tab (an open_tab result is recorded when the tab is listed).
      if (!sessionId || !targetId || request.target?.tabId === undefined) return sent;
      return sent.then((result) => {
        ledger.recordUsed(targetId, sessionId, sentAt);
        return result;
      }, (error: unknown) => {
        const claimed = sessionClaimOfFailedCommand(error, error instanceof Error ? error.message : String(error));
        if (claimed === true) ledger.recordUsed(targetId, sessionId, sentAt);
        if (claimed === undefined) ledger.recordClaimUnknown(targetId, sessionId);
        throw error;
      });
    },
  };
}
