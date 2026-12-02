/**
 * Route B for the repair loop: signs a Codex account in on one computer by a fresh device login, completed in an
 * already-signed-in browser. It only sequences the existing device-login controller, which keeps every control: the
 * worker's own policy, the exact expected identity, the standing approval (read at the moment it is used), the
 * shared-tab opt-in, the fixed OpenAI origin and the extension generation. This file adds none of them and removes none.
 *
 * The controller needs an owner. The loop has no session, so it holds a coordinator-only owner for the length of one
 * attempt (`acquireOwner`); releasing it cancels anything still running, so every way out of `run` cleans up.
 *
 * A refused fill stops its own operation by design, so each browser tab gets a fresh start. At most three tabs are tried.
 * The code never passes through here: the controller hands it from the worker to the extension.
 */

import type { CodexDeviceLoginOwner, CodexDeviceLoginView } from '../../remote-node/codex-device-login-rpc';
import type { BrowserDeviceLoginFillResult } from '../../browser-gateway/browser-device-login-operation';
import type { SignInRepairExecutor, SignInRepairResult, SignInRepairTarget } from './provider-sign-in-repair';

export const ROUTE_B_DEVICE_PAGE_URL = 'https://auth.openai.com/codex/device';
const MAX_TABS = 3;

export interface RouteBController {
  start(input: { nodeId: string; profileId: string }, owner: CodexDeviceLoginOwner): Promise<CodexDeviceLoginView>;
  read(handle: string, owner: CodexDeviceLoginOwner): Promise<CodexDeviceLoginView>;
  fill(input: { loginHandle: string; profileId: string; targetId: string }, owner: CodexDeviceLoginOwner): Promise<BrowserDeviceLoginFillResult>;
}

export interface RouteBBrowserTab { profileId: string; targetId: string }

export interface RouteBSignInDeps {
  /** The device-login controller, or undefined while the runtime is not running. */
  controller(): RouteBController | undefined;
  /** A coordinator-only owner for one attempt; null when the runtime is not running. */
  acquireOwner(attemptId: string): { owner: CodexDeviceLoginOwner; release(): void } | null;
  /** Connected and allowed by its own policy to take a device login for Codex. */
  nodeCanSignIn(nodeId: string): boolean;
  /** Current tabs on the OpenAI sign-in origin on connected computers, newest first. */
  listDeviceTabs(): RouteBBrowserTab[];
  /** Opens the device page in the browser on this computer, through Browser Gateway's own policy. */
  openDevicePage(nodeId: string): Promise<'opened' | 'needs-you' | 'failed'>;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  pollMs?: number;
  /** How long to wait for the worker's code, for a tab to appear after opening the page, and for the login to finish. */
  handoffWaitMs?: number;
  tabWaitMs?: number;
  loginWaitMs?: number;
}

const TERMINAL = new Set<CodexDeviceLoginView['state']>(['authenticated', 'failed', 'cancelled', 'expired']);

const failed = (reason: string): SignInRepairResult => ({ outcome: 'failed', reason });

type TabOutcome =
  | { kind: 'result'; result: SignInRepairResult }
  /** The tab was refused (wrong account, page not ready, shared-tab sign-in off); another tab may work. */
  | { kind: 'tab-refused' };

export function createRouteBSignInExecutor(deps: RouteBSignInDeps): SignInRepairExecutor {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const pollMs = deps.pollMs ?? 2000;

  /** Reads until `done` holds or the wait ends. A refused read ends the operation, so it is the caller's failure. */
  async function waitFor(
    controller: RouteBController, owner: CodexDeviceLoginOwner, first: CodexDeviceLoginView, waitMs: number,
    done: (view: CodexDeviceLoginView) => boolean,
  ): Promise<{ view: CodexDeviceLoginView } | { timedOut: true } | { refused: true }> {
    let view = first;
    const deadline = now() + waitMs;
    while (!done(view) && !TERMINAL.has(view.state)) {
      if (now() >= deadline) return { timedOut: true };
      await sleep(pollMs);
      try { view = await controller.read(view.handle, owner); } catch { return { refused: true }; }
    }
    return { view };
  }

  async function signInWithTab(
    controller: RouteBController, owner: CodexDeviceLoginOwner, target: SignInRepairTarget, tab: RouteBBrowserTab,
  ): Promise<TabOutcome> {
    let view: CodexDeviceLoginView;
    try { view = await controller.start({ nodeId: target.nodeId, profileId: target.profileId }, owner); }
    catch { return { kind: 'result', result: failed('device_login_start_refused') }; }

    const ready = await waitFor(controller, owner, view, deps.handoffWaitMs ?? 60_000, (v) => v.state === 'awaiting_handoff');
    if ('refused' in ready) return { kind: 'result', result: failed('device_login_read_refused') };
    if ('timedOut' in ready) return { kind: 'result', result: failed('handoff_timeout') };
    if (ready.view.state !== 'awaiting_handoff') return { kind: 'result', result: failed(`login_${ready.view.state}`) };

    let filled: BrowserDeviceLoginFillResult;
    try { filled = await controller.fill({ loginHandle: ready.view.handle, profileId: tab.profileId, targetId: tab.targetId }, owner); }
    catch { return { kind: 'tab-refused' }; }
    if (filled.status === 'requires_approval') {
      return { kind: 'result', result: { outcome: 'needs-you', cause: 'route-b-approval',
        message: `The standing sign-in approval for this account was not in force when Harness was ready to sign in on ${target.computerName}. In Settings, Accounts, turn on "Sign this account in automatically" for it, and Harness will try again.` } };
    }

    const finished = await waitFor(controller, owner, filled.operation, deps.loginWaitMs ?? 120_000, (v) => v.state === 'authenticated');
    if ('refused' in finished) return { kind: 'result', result: failed('device_login_read_refused') };
    if ('timedOut' in finished) return { kind: 'result', result: failed('login_timeout') };
    return { kind: 'result', result: finished.view.state === 'authenticated' ? { outcome: 'succeeded' } : failed(`login_${finished.view.state}`) };
  }

  async function attempt(controller: RouteBController, owner: CodexDeviceLoginOwner, target: SignInRepairTarget): Promise<SignInRepairResult> {
    let tabs = deps.listDeviceTabs();
    if (tabs.length === 0) {
      const opened = await deps.openDevicePage(target.nodeId);
      if (opened === 'needs-you') {
        return { outcome: 'needs-you', cause: 'route-b-browser-approval',
          message: `Browser Gateway needs you to allow Harness to open the OpenAI sign-in page in the browser on ${target.computerName}. Allow it once and Harness will carry on.` };
      }
      if (opened === 'failed') return failed('browser_unavailable');
      const deadline = now() + (deps.tabWaitMs ?? 10_000);
      while (tabs.length === 0 && now() < deadline) {
        await sleep(pollMs);
        tabs = deps.listDeviceTabs();
      }
    }
    for (const tab of tabs.slice(0, MAX_TABS)) {
      const outcome = await signInWithTab(controller, owner, target, tab);
      if (outcome.kind === 'result') return outcome.result;
    }
    return { outcome: 'needs-you', cause: 'route-b-browser-tab',
      message: `Harness could not finish the Codex sign-in on ${target.computerName}: no browser tab showing the OpenAI sign-in page was accepted. In a browser with the Harness extension that is signed in to this Codex account, open ${ROUTE_B_DEVICE_PAGE_URL}, make sure shared-tab sign-in is allowed in Settings, and Harness will try again.` };
  }

  return {
    async run(target: SignInRepairTarget): Promise<SignInRepairResult> {
      if (target.tool !== 'codex') return failed('route_b_unsupported_tool');
      const controller = deps.controller();
      if (!controller) return failed('device_login_unavailable');
      if (!deps.nodeCanSignIn(target.nodeId)) return failed('worker_cannot_sign_in');
      const held = deps.acquireOwner(target.attemptId);
      if (!held) return failed('device_login_unavailable');
      try { return await attempt(controller, held.owner, target); }
      finally { held.release(); }
    },
  };
}
