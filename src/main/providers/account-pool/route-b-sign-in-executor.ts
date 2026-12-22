/**
 * Route B for the repair loop: signs a Codex or GitHub Copilot account in on one computer by a fresh device login,
 * completed in an already-signed-in browser. It only sequences the existing device-login controller, which keeps every control: the
 * worker's own policy, the exact expected identity, the standing approval (read at the moment it is used), the
 * shared-tab opt-in, the tool's fixed sign-in origin and the extension generation. This file adds none of them and
 * removes none. What differs between the two tools (the page, the origin, the worker's capability, the wording) is the
 * `ROUTE_B_TOOLS` table; the sequence is the same.
 *
 * The controller needs an owner. The loop has no session, so it holds a coordinator-only owner for the length of one
 * attempt (`acquireOwner`); releasing it cancels anything still running, so every way out of `run` cleans up.
 *
 * A refused fill stops its own operation by design, so each browser tab gets a fresh start. At most three tabs are tried.
 * A sign-in needs two permissions of James's: the account's standing approval and sign-in on shared tabs (every sign-in
 * tab is one). The controller refuses the fill without them. They are read at every step until the controller reports the
 * code delivered, so a missing one stops the attempt there (no further page, login or wait) and is what James is asked
 * for. A step can wait minutes on another computer, so until that report a permission withdrawn mid-step ends the attempt
 * at once, without the step's answer: the owner is released, which cancels the login and refuses whatever the step would
 * have done next. From that report on the login is left to finish. Opening the page itself needs no permission in Browser
 * Gateway.
 * The code never passes through here: the controller hands it from the worker to the extension.
 */

import type { CodexDeviceLoginOwner, CodexDeviceLoginView } from '../../remote-node/codex-device-login-rpc';
import type { BrowserDeviceLoginFillResult } from '../../browser-gateway/browser-device-login-operation';
import type { SignInRepairExecutor, SignInRepairResult, SignInRepairTarget } from './provider-sign-in-repair';
import { providerName } from '../../../shared/display-names';
import { NATIVE_LOGIN_FLOWS, nativeLoginOrigin, type NativeLoginProvider } from './native-login-flows';

export type RouteBTool = NativeLoginProvider;

interface RouteBToolWords {
  /** The tool's sign-in website, as the message names it. */
  site: string;
  /** What the person turns on or does when no standing approval is in force. */
  approval: (computerName: string) => string;
}

const ROUTE_B_WORDS: Readonly<Record<RouteBTool, RouteBToolWords>> = {
  codex: {
    site: 'OpenAI',
    approval: (computer) => `The standing sign-in approval for this account was not in force when Harness was ready to sign in on ${computer}. In Settings, Accounts, turn on "Sign this account in automatically" for it, and Harness will try again.`,
  },
  copilot: {
    site: 'GitHub',
    approval: (computer) => `The standing sign-in approval for this ${providerName('copilot')} account was not in force when Harness was ready to sign in on ${computer}. In Settings, ${providerName('copilot')} accounts, turn on "Sign this account in automatically" for it, and Harness will try again.`,
  },
};

export const isRouteBTool = (tool: string): tool is RouteBTool => tool === 'codex' || tool === 'copilot';
/** The page where the tool's code is entered, and the website it is on. */
export const routeBDevicePageUrl = (tool: RouteBTool): string => NATIVE_LOGIN_FLOWS[tool].browserUrl;
export const routeBOrigin = (tool: RouteBTool): string => nativeLoginOrigin(tool);
const MAX_TABS = 3;
/** The notice for sign-in on shared tabs being off. Turning the setting on releases the repairs held for it. */
export const SHARED_TAB_CAUSE = 'route-b-shared-tab';

export interface RouteBController {
  start(input: { provider: RouteBTool; nodeId: string; profileId: string }, owner: CodexDeviceLoginOwner): Promise<CodexDeviceLoginView>;
  read(handle: string, owner: CodexDeviceLoginOwner): Promise<CodexDeviceLoginView>;
  fill(input: { loginHandle: string; profileId: string; targetId: string }, owner: CodexDeviceLoginOwner): Promise<BrowserDeviceLoginFillResult>;
}

export interface RouteBBrowserTab { profileId: string; targetId: string }

export interface RouteBSignInDeps {
  /** The device-login controller, or undefined while the runtime is not running. */
  controller(): RouteBController | undefined;
  /** A coordinator-only owner for one attempt; null when the runtime is not running. */
  acquireOwner(attemptId: string): { owner: CodexDeviceLoginOwner; release(): void } | null;
  /** Connected and allowed by its own policy to take a device login for the tool. */
  nodeCanSignIn(nodeId: string, tool: RouteBTool): boolean;
  /** James allows Harness to sign in on his shared browser tabs. */
  sharedTabSignInAllowed(): boolean;
  /** The account's standing sign-in approval is in force now. */
  hasStandingApproval(tool: RouteBTool, profileId: string): boolean;
  /** Calls back after any change that may have withdrawn either permission. Returns the function that stops it. */
  onPermissionChange(listener: () => void): () => void;
  /** Current tabs on the tool's sign-in origin on connected computers, newest first. */
  listDeviceTabs(tool: RouteBTool): RouteBBrowserTab[];
  /** Opens the tool's device page in the browser on this computer, through Browser Gateway's own policy. */
  openDevicePage(nodeId: string, tool: RouteBTool): Promise<'opened' | 'needs-you' | 'failed'>;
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
  /** The tab was refused (wrong account, page not ready); another tab may work. */
  | { kind: 'tab-refused' };

export function createRouteBSignInExecutor(deps: RouteBSignInDeps): SignInRepairExecutor {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const pollMs = deps.pollMs ?? 2000;

  const approvalNeeded = (tool: RouteBTool, computerName: string): SignInRepairResult =>
    ({ outcome: 'needs-you', cause: 'route-b-approval', message: ROUTE_B_WORDS[tool].approval(computerName) });

  /** What to ask James for when one of his two permissions is not in force; null when both are. */
  function missingPermission(target: SignInRepairTarget, tool: RouteBTool): SignInRepairResult | null {
    if (!deps.sharedTabSignInAllowed()) {
      return { outcome: 'needs-you', cause: SHARED_TAB_CAUSE,
        message: `Harness did not finish the ${providerName(tool)} sign-in on ${target.computerName}, because "Allow autonomous sign-in on your shared browser tabs" is off. Turn it on in Settings, Advanced, under "Shared browser tab credentials", and Harness will try again.` };
    }
    return deps.hasStandingApproval(tool, target.profileId) ? null : approvalNeeded(tool, target.computerName);
  }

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
    controller: RouteBController, owner: CodexDeviceLoginOwner, target: SignInRepairTarget, tool: RouteBTool, tab: RouteBBrowserTab,
    onDelivered: () => void,
  ): Promise<TabOutcome> {
    const withdrawn = missingPermission(target, tool);
    if (withdrawn) return { kind: 'result', result: withdrawn };
    let view: CodexDeviceLoginView;
    try { view = await controller.start({ provider: tool, nodeId: target.nodeId, profileId: target.profileId }, owner); }
    catch { return { kind: 'result', result: missingPermission(target, tool) ?? failed('device_login_start_refused') }; }

    const ready = await waitFor(controller, owner, view, deps.handoffWaitMs ?? 60_000,
      (v) => v.state === 'awaiting_handoff' || missingPermission(target, tool) !== null);
    // However the wait ended, a permission withdrawn during it is the reason to give.
    const missing = missingPermission(target, tool);
    if (missing) return { kind: 'result', result: missing };
    if ('refused' in ready) return { kind: 'result', result: failed('device_login_read_refused') };
    if ('timedOut' in ready) return { kind: 'result', result: failed('handoff_timeout') };
    if (ready.view.state !== 'awaiting_handoff') return { kind: 'result', result: failed(`login_${ready.view.state}`) };

    let filled: BrowserDeviceLoginFillResult;
    try { filled = await controller.fill({ loginHandle: ready.view.handle, profileId: tab.profileId, targetId: tab.targetId }, owner); }
    catch {
      // A permission withdrawn mid-way is refused the same way as a bad tab; ask for it instead of trying more tabs.
      const missing = missingPermission(target, tool);
      return missing ? { kind: 'result', result: missing } : { kind: 'tab-refused' };
    }
    if (filled.status === 'requires_approval') return { kind: 'result', result: approvalNeeded(tool, target.computerName) };
    onDelivered();

    const finished = await waitFor(controller, owner, filled.operation, deps.loginWaitMs ?? 120_000, (v) => v.state === 'authenticated');
    if ('refused' in finished) return { kind: 'result', result: failed('device_login_read_refused') };
    if ('timedOut' in finished) return { kind: 'result', result: failed('login_timeout') };
    return { kind: 'result', result: finished.view.state === 'authenticated' ? { outcome: 'succeeded' } : failed(`login_${finished.view.state}`) };
  }

  async function attempt(
    controller: RouteBController, owner: CodexDeviceLoginOwner, target: SignInRepairTarget, tool: RouteBTool, onDelivered: () => void,
  ): Promise<SignInRepairResult> {
    const words = ROUTE_B_WORDS[tool];
    let tabs = deps.listDeviceTabs(tool);
    if (tabs.length === 0) {
      const opened = await deps.openDevicePage(target.nodeId, tool);
      if (opened !== 'opened') {
        return missingPermission(target, tool) ?? (opened === 'failed' ? failed('browser_unavailable')
          : { outcome: 'needs-you', cause: 'route-b-browser-approval',
            message: `Browser Gateway needs you to allow Harness to open the ${words.site} sign-in page in the browser on ${target.computerName}. Allow it once and Harness will carry on.` });
      }
      const deadline = now() + (deps.tabWaitMs ?? 10_000);
      while (tabs.length === 0 && now() < deadline && !missingPermission(target, tool)) {
        await sleep(pollMs);
        tabs = deps.listDeviceTabs(tool);
      }
    }
    for (const tab of tabs.slice(0, MAX_TABS)) {
      const outcome = await signInWithTab(controller, owner, target, tool, tab, onDelivered);
      if (outcome.kind === 'result') return outcome.result;
    }
    return missingPermission(target, tool) ?? { outcome: 'needs-you', cause: 'route-b-browser-tab',
      message: `Harness could not finish the ${providerName(tool)} sign-in on ${target.computerName}: no browser tab showing the ${words.site} sign-in page was accepted. In a browser with the Harness extension that is signed in to this ${providerName(tool)} account, open ${routeBDevicePageUrl(tool)}, make sure shared-tab sign-in is allowed in Settings, and Harness will try again.` };
  }

  return {
    async run(target: SignInRepairTarget): Promise<SignInRepairResult> {
      const { tool } = target;
      if (!isRouteBTool(tool)) return failed('route_b_unsupported_tool');
      const controller = deps.controller();
      if (!controller) return failed('device_login_unavailable');
      if (!deps.nodeCanSignIn(target.nodeId, tool)) return failed('worker_cannot_sign_in');
      const missing = missingPermission(target, tool);
      if (missing) return missing;
      const held = deps.acquireOwner(target.attemptId);
      if (!held) return failed('device_login_unavailable');
      let delivered = false;
      let stopWatching: (() => void) | undefined;
      const withdrawn = new Promise<SignInRepairResult>((resolve) => {
        stopWatching = deps.onPermissionChange(() => {
          const nowMissing = delivered ? null : missingPermission(target, tool);
          if (nowMissing) resolve(nowMissing);
        });
      });
      try { return await Promise.race([withdrawn, attempt(controller, held.owner, target, tool, () => { delivered = true; })]); }
      finally { stopWatching?.(); held.release(); }
    },
  };
}
