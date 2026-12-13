/**
 * The browser half of a connector sign-in that an agent started. The provider's sign-in page opens in a new tab on a
 * browser computer, never this Mac. The agent finishes the login there with the gateway's own tools (saved-login fill,
 * approvals for consent and two-factor).
 *
 * The provider then sends the tab to the callback on this Mac (`http://127.0.0.1:<port>/callback?code=…&state=…`),
 * which a browser computer cannot reach. Harness reads that address from the extension's record of the tab, as the
 * Claude token approver reads its code, and replays it to the waiting loopback listener here with a local request. The
 * listener's own checks decide (connector-oauth-loopback.ts): a wrong or replayed `state` is refused and the sign-in
 * keeps waiting. The address is held only in this function; the gateway hides it from sessions and the audit log
 * (`redactLoopbackCallbacks`), and the tab is closed as soon as the sign-in ends. While it is open, every click, key
 * press or form entry on it, and the session's on any website it shows, needs a fresh approval from James (`holdTab`).
 */

import type { BrowserGatewayResult } from '@contracts/types/browser';
import type { SignInTabHold } from '../browser-gateway/browser-sign-in-tabs';
import { getLogger } from '../logging/logger';
import { ConnectorSignInError } from './connector-sign-in-errors';

const logger = getLogger('ConnectorBrowserSignIn');

type GatewayOutcome<T> = Pick<BrowserGatewayResult<T>, 'decision' | 'outcome' | 'data'>;

export interface ConnectorSignInTab {
  /** The browser computer's name, as the Computers page shows it. */
  computer: string;
  nodeId: string;
  profileId: string;
  targetId: string;
}

/** The parts of Browser Gateway the sign-in uses. */
export interface ConnectorSignInGateway {
  /**
   * The browser computer this session's browser work goes to, chosen as for the agent's own `find_or_open`. Returns a
   * plain reason instead when none can take it, including when the only choice is this Mac.
   */
  chooseComputer(instanceId: string, url: string): { nodeId: string; computer: string } | { unavailable: string };
  findOrOpen(request: {
    instanceId: string;
    url: string;
    nodeId: string;
    computer: string;
    newTab: true;
  }): Promise<GatewayOutcome<{ profileId?: string; targetId?: string } | null>>;
  /** The tab's address as the extension last reported it (private; never returned to a session). */
  readTabUrl(where: { profileId: string; targetId: string }): string | null;
  /**
   * Makes every guarded action on the tab, and the session's actions on any website the tab shows, need a fresh
   * approval until the hold is released (browser-sign-in-tabs.ts).
   */
  holdTab(tab: { instanceId: string; profileId: string; targetId: string }, address: string): SignInTabHold;
  closeTab(where: { instanceId: string; profileId: string; targetId: string }): Promise<unknown>;
}

export interface RemoteSignInBrowserOptions {
  gateway: ConnectorSignInGateway;
  instanceId: string;
  connectorName: string;
  /** Aborted when the sign-in ends for any reason; the watch stops and the tab closes. */
  signal: AbortSignal;
  onOpened(tab: ConnectorSignInTab): void;
  /** Sends the callback address to the loopback listener and returns its HTTP status. */
  deliver?(callbackUrl: string, signal: AbortSignal): Promise<number>;
  pollMs?: number;
  sleep?(ms: number, signal: AbortSignal): Promise<void>;
}

/** The callback address the provider sent the tab to, when it is exactly the waiting listener's. */
export function matchesLoopbackCallback(address: string | null, redirectUrl: string): boolean {
  if (!address) return false;
  try {
    const seen = new URL(address);
    const expected = new URL(redirectUrl);
    return seen.origin === expected.origin && seen.pathname === expected.pathname && seen.search.length > 1;
  } catch {
    return false;
  }
}

async function deliverToLoopback(callbackUrl: string, signal: AbortSignal): Promise<number> {
  const response = await fetch(callbackUrl, { redirect: 'manual', signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]) });
  await response.body?.cancel();
  return response.status;
}

function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    }
    signal.addEventListener('abort', done, { once: true });
  });
}

/** An `openBrowser` for `ConnectorAuthService.signIn` that uses a browser computer. */
export function createRemoteSignInBrowser(options: RemoteSignInBrowserOptions) {
  const { gateway, instanceId, connectorName, signal } = options;
  const deliver = options.deliver ?? deliverToLoopback;
  const sleep = options.sleep ?? abortableSleep;
  const pollMs = options.pollMs ?? 1000;

  return async (authorizationUrl: string, redirectUrl: string): Promise<void> => {
    const chosen = gateway.chooseComputer(instanceId, authorizationUrl);
    if ('unavailable' in chosen) {
      throw new ConnectorSignInError(`No browser computer can open the ${connectorName} sign-in page: ${chosen.unavailable}`, 'needs-james');
    }
    const opened = await gateway.findOrOpen({ instanceId, url: authorizationUrl, nodeId: chosen.nodeId, computer: chosen.computer, newTab: true });
    if (opened.decision === 'requires_user') {
      throw new ConnectorSignInError(`Browser Gateway needs James to allow opening the ${connectorName} sign-in page on ${chosen.computer}.`, 'needs-james');
    }
    const target = opened.data;
    if (opened.decision !== 'allowed' || opened.outcome !== 'succeeded' || !target?.profileId || !target.targetId) {
      throw new ConnectorSignInError(`Could not open the ${connectorName} sign-in page on ${chosen.computer}.`, 'failed');
    }
    const where = { profileId: target.profileId, targetId: target.targetId };
    const hold = gateway.holdTab({ instanceId, ...where }, authorizationUrl);
    options.onOpened({ computer: chosen.computer, nodeId: chosen.nodeId, ...where });
    void watch(where, redirectUrl, hold).catch((error: unknown) => {
      logger.warn('Connector sign-in tab watch stopped', { connector: connectorName, error: String(error) });
    });
  };

  async function watch(where: { profileId: string; targetId: string }, redirectUrl: string, hold: SignInTabHold): Promise<void> {
    let refused: string | null = null;
    try {
      while (!signal.aborted) {
        const address = gateway.readTabUrl(where);
        if (address) hold.noteAddress(address);
        if (address !== refused && matchesLoopbackCallback(address, redirectUrl)) {
          // 200: accepted; 409: already accepted. A 400 (wrong state) leaves the sign-in waiting, so that address is
          // not sent again. A failed request (0) is retried on the next poll.
          const status = await deliver(address!, signal).catch(() => 0);
          if (status === 200 || status === 409) return;
          if (status !== 0) refused = address;
        }
        await sleep(pollMs, signal);
      }
    } finally {
      // The sign-in is over, so its hold ends now rather than after a slow close.
      hold.release();
      await gateway.closeTab({ instanceId, ...where }).catch(() => undefined);
    }
  }
}
