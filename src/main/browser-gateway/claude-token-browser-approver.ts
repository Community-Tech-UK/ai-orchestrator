/**
 * The browser half of minting a Claude one-year token: opens the approval page `claude setup-token` printed in the
 * signed-in browser on the worker's computer, confirms the page is for the exact account, and approves it, all through
 * Browser Gateway so its origin checks, approvals and audit log apply as for any other browser action.
 *
 * It refuses, with a plain message for James, when the browser is signed out of Claude, the page does not show the
 * expected account, or the gateway asks for a decision it cannot make for itself. It never reads page content beyond
 * "is this text on the page", and never types anything.
 *
 * When the approval page shows a code to be typed back into the command (instead of sending the browser back to it), the
 * code is also in the page's address after approval. `readCode` reads it from the controller's own record of the tab, in
 * memory, and returns it to the mint; it is never a tool result, a log line or something the model sees. The tab stays
 * open until `release`, because the address is the only place the code is read from.
 */

import type { BrowserElementCandidate, BrowserGatewayResult } from '@contracts/types/browser';
import { CLAUDE_AUTHORIZE_ORIGINS } from '../remote-node/claude-token-rpc';
import type { ClaudeApproverResult, ClaudeCodeResult, ClaudeTokenBrowserApprover } from '../providers/account-pool/claude-token-mint';

type GatewayOutcome<T> = Pick<BrowserGatewayResult<T>, 'decision' | 'outcome' | 'data'>;

/** The part of the Browser Gateway service the approver uses. `BrowserGatewayService` has all of these. */
export interface ClaudeApproverGateway {
  findOrOpen(request: { url: string; nodeId: string }): Promise<GatewayOutcome<{ profileId?: string; targetId?: string } | null>>;
  queryElements(request: { profileId: string; targetId: string; query: string; limit: number }): Promise<GatewayOutcome<BrowserElementCandidate[] | null>>;
  click(request: { profileId: string; targetId: string; selector: string; reason: string }): Promise<GatewayOutcome<unknown>>;
  closeTab(request: { profileId: string; targetId: string }): Promise<GatewayOutcome<unknown>>;
  /** The tab's current address as the controller records it (private; never returned to a model). Null when unknown. */
  readTabUrl(request: { profileId: string; targetId: string }): string | null;
}

export interface ClaudeApproverOptions {
  gateway: ClaudeApproverGateway;
  /** How long to wait for the approval page to show its button. */
  waitMs?: number;
  pollMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

const SIGNED_OUT_WORDS = ['Log in', 'Sign in', 'Continue with Google', 'Continue with email'];

function shows(candidates: BrowserElementCandidate[] | null | undefined, wanted: string): boolean {
  const needle = wanted.toLowerCase();
  return (candidates ?? []).some((candidate) =>
    `${candidate.text ?? ''} ${candidate.accessibleName ?? ''}`.toLowerCase().includes(needle));
}

function needsYou(cause: string, message: string): ClaudeApproverResult {
  return { outcome: 'needs-you', cause, message };
}

/** The one page that shows a code: the callback of the approval, on a Claude site. */
const CODE_PATH = /\/oauth\/code\/callback\/?$/;
const CODE_SHAPE = /^[A-Za-z0-9_#.~-]{8,512}$/;

/** `code#state`, as the command asks for it, from the callback address; null when it is not that page. */
export function claudeCodeFromCallbackAddress(address: string | null): string | null {
  try {
    const url = new URL(address ?? '');
    if (url.protocol !== 'https:' || !CLAUDE_AUTHORIZE_ORIGINS.includes(url.origin) || !CODE_PATH.test(url.pathname)) return null;
    const code = url.searchParams.get('code');
    const state = url.searchParams.get('state');
    const typed = code && state ? `${code}#${state}` : code;
    return typed && CODE_SHAPE.test(typed) ? typed : null;
  } catch { return null; }
}

export function createClaudeTokenBrowserApprover(options: ClaudeApproverOptions): ClaudeTokenBrowserApprover {
  const { gateway } = options;
  /** The approval tab per computer, kept open after the click until `release`. */
  const open = new Map<string, { profileId: string; targetId: string }>();
  const release = async (nodeId: string): Promise<void> => {
    const where = open.get(nodeId);
    open.delete(nodeId);
    if (where) await gateway.closeTab(where).catch(() => undefined);
  };
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  return {
    async approve({ url, nodeId, computerName, expectedIdentity, signal }): Promise<ClaudeApproverResult> {
      const opened = await gateway.findOrOpen({ url, nodeId });
      if (opened.decision === 'requires_user') {
        return needsYou('claude-browser-approval', `Browser Gateway needs you to allow Harness to open Claude in the browser on ${computerName}. Allow it once and Harness will carry on.`);
      }
      const target = opened.data;
      if (opened.decision !== 'allowed' || opened.outcome !== 'succeeded' || !target?.profileId || !target.targetId) return { outcome: 'failed', reason: 'browser_unavailable' };
      const where = { profileId: target.profileId, targetId: target.targetId };
      open.set(nodeId, where);
      let approved = false;
      const query = async (text: string) => (await gateway.queryElements({ ...where, query: text, limit: 10 })).data;
      try {
        const deadline = now() + (options.waitMs ?? 30_000);
        while (now() < deadline && !signal.aborted) {
          const buttons = await query('Authorize');
          const button = (buttons ?? []).find((candidate) => !candidate.disabled
            && (candidate.role === 'button' || candidate.tagName.toLowerCase() === 'button') && /^authori[sz]e\b/i.test((candidate.accessibleName ?? candidate.text ?? '').trim()));
          if (button) {
            // The exact account, from the page itself, before anything is approved.
            if (!shows(await query(expectedIdentity), expectedIdentity)) {
              return needsYou('claude-account-not-confirmed', `The Claude page on ${computerName} did not show ${expectedIdentity}, so Harness did not approve it. Sign the browser in to that account on ${computerName}, then Harness will try again.`);
            }
            const clicked = await gateway.click({ ...where, selector: button.selector, reason: 'Approve the one-year Claude token Harness asked for' });
            if (clicked.decision === 'requires_user') {
              return needsYou('claude-browser-approval', `Browser Gateway needs you to allow the Claude approval click on ${computerName}. Allow it once and Harness will carry on.`);
            }
            approved = clicked.decision === 'allowed' && clicked.outcome === 'succeeded';
            return approved ? { outcome: 'approved' } : { outcome: 'failed', reason: 'approve_click_refused' };
          }
          await sleep(options.pollMs ?? 1000);
        }
        for (const word of SIGNED_OUT_WORDS) {
          if (shows(await query(word), word)) {
            return needsYou('claude-browser-signed-out', `The browser on ${computerName} is signed out of Claude. Sign in to ${expectedIdentity} there once, then Harness can mint the token.`);
          }
        }
        return { outcome: 'failed', reason: 'approve_button_not_found' };
      } finally {
        // Kept open after an approval, because a code the page shows is read from its address; closed on any other end.
        if (!approved) await release(nodeId);
      }
    },
    async readCode({ nodeId, signal }): Promise<ClaudeCodeResult> {
      const where = open.get(nodeId);
      if (!where) return { outcome: 'failed', reason: 'browser_unavailable' };
      const deadline = now() + (options.waitMs ?? 30_000);
      while (now() < deadline && !signal.aborted) {
        const code = claudeCodeFromCallbackAddress(gateway.readTabUrl(where));
        if (code) return { outcome: 'code', code };
        await sleep(options.pollMs ?? 1000);
      }
      return { outcome: 'failed', reason: 'code_not_shown' };
    },
    release,
  };
}
