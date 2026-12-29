/**
 * Live-test copy only: close a fixture tab inside a disposable worker's own test browser, or stop that browser's
 * extension service worker, so a check can prove what the gateway does when Chrome (not the gateway) closed a tab
 * and what survives a real service worker restart.
 *
 * Why not `browser.close_tab` or an extension reload: `close_tab` makes the gateway drop or mark the row itself, and a
 * reload clears `chrome.storage.session`. These two actions act on the browser, through the worker's private
 * DevTools pipe (see worker-test-browser.ts), and leave the gateway's rows to the extension's own reports.
 *
 * A third action, `stand-in-fill`, types one fixed non-secret string into a field of a loopback fixture tab through the
 * same origin-bound secure write a login password uses, so the origin becomes protected exactly as after a real fill
 * without a vault item or a standing credential authorisation (a live-test copy has neither). The value is a constant
 * here: the caller cannot choose it.
 *
 * Three more actions (`recovery-request`, `recovery-poll`, `sample-read`) let a check drive a browser access recovery
 * (browser.recover_secret_observation) of such a protected fixture tab without an agent making the tool call itself:
 * request one, poll it by its request id (also after the person pressed Stop), and try one fixed deep read (the page's
 * console messages, which the extension refuses on a protected site) to see whether the site is still refused. They call
 * the same gateway methods the tool does, as the session that holds the tab (the session named on the request, when
 * polling), so every ownership, approval and Stop rule applies unchanged. They act for a session only while its
 * browser claim on the tab is still current, as Harness last saw it (the claim may have run out) and as the extension
 * holds it (the review and the read are marked to run only for the tab's current holder, so an extension that lost its
 * claims, as on a reload, refuses them rather than claim the tab for the session afresh).
 * They never approve, deny, expire or cancel a request, and never start or retry an approved release (the person's
 * approval starts it), keep no state, and report only fixed states and codes: no address, page text, title or value.
 *
 * Bounds (checked here and, for the browser actions, again by the worker, which is the authority):
 *  - only a live-test copy of Harness (the caller registers this only then);
 *  - only a connected remote worker node whose own test browser is running (a test browser exists only on a
 *    disposable worker home, never on stable Chrome or a person's profile);
 *  - closing: only a shared tab on that node with a loopback http(s) address (a fixture server), never a real site;
 *  - filling: the same tab bounds, plus the page's LIVE origin (re-read just before typing) must still be loopback, and
 *    so must the origin of the frame that holds the field when that is another origin (a sign-in form embedded from a
 *    second loopback site); a frame on any other site is refused before anything is typed;
 *  - recovery: the same tab bounds, a running session (not cancelled or ended) that still holds the tab, and an
 *    extension review pinned to the fixture's loopback origin (the extension probes only that top document and the
 *    frames inside it, nothing once the tab has left it) that names a live loopback page origin (and, when protected,
 *    only loopback protected origins), checked by the gateway before any answer is given or a request is created or
 *    reused (a request); or a recovery request for that exact profile and
 *    tab whose reviewed origins are all loopback and whose computer is a test-owned node (a poll, which reads the
 *    request's state and sends nothing to the browser);
 *  - sample read: the same tab bounds, and the read pinned to that loopback origin, which the extension checks on the
 *    tab's live top document before any page code runs and re-checks on the exact document it reads (no snapshot or
 *    other page access first; its protection checks probe only that document and the frames inside it; an extension
 *    too old to honour the pin is never sent the read);
 *  - nothing else: no navigation, no other input, no other page, no other extension.
 */

import type {
  BrowserApprovalRequest,
  BrowserGatewayResult,
  BrowserSecretRecoveryOutcome,
  BrowserSecretRecoveryState,
} from '@contracts/types/browser';
import type { BrowserSecretRecoveryOptions } from './browser-secret-recovery-operations';
import type { TestBrowserControlParams, TestBrowserControlResult } from '../remote-node/test-browser-control-rpc';
import { TEST_BROWSER_CONTROL_TIMEOUT_MS, TestBrowserControlResultSchema } from '../remote-node/test-browser-control-rpc';
import type { WorkerNodeInfo } from '../../shared/types/worker-node.types';
import { COORDINATOR_TO_NODE } from '../remote-node/worker-node-rpc';

export type ChromeControlRefusal =
  | 'target_not_found'
  | 'target_not_on_remote_node'
  | 'node_not_found'
  | 'node_not_connected'
  | 'browser_not_test_owned'
  | 'tab_not_loopback_fixture'
  | 'fill_unavailable'
  | 'fill_failed'
  | 'no_session_holder'
  | 'session_holder_unknown'
  | 'session_claim_expired'
  | 'session_claim_not_held'
  | 'session_not_live'
  | 'session_not_holder'
  | 'request_not_found'
  | 'request_not_recovery_for_tab'
  | 'request_origin_not_loopback_fixture'
  | 'recovery_unavailable'
  | 'read_unavailable'
  | 'worker_refused'
  | 'worker_rpc_failed';

export class ChromeControlRefused extends Error {
  constructor(readonly reason: ChromeControlRefusal, readonly detail?: string) {
    super(`chrome_control_refused:${reason}${detail ? `:${detail}` : ''}`);
    this.name = 'ChromeControlRefused';
  }
}

export interface ChromeControlDeps {
  getTab: (profileId: string, targetId: string) => { nodeId?: string; url: string } | undefined;
  getNode: (nodeId: string) => WorkerNodeInfo | undefined;
  sendRpc: (nodeId: string, method: string, params: unknown, timeoutMs: number) => Promise<unknown>;
  recovery: ChromeControlRecoveryDeps;
  /**
   * Type `value` into `selector` of the shared tab as a protected (password) write. It re-reads the live origins (the
   * page's and, for a field in another origin's frame, that frame's) and calls `assertOrigin` with each before typing;
   * the gateway service owns the secure write.
   */
  fillStandIn: (
    profileId: string,
    targetId: string,
    selector: string,
    value: string,
    assertOrigin: (origin: string) => void,
  ) => Promise<void>;
}

/** The session the extension last claimed an agent-opened tab for. */
export interface ChromeControlSessionHolder {
  instanceId: string;
  /** The session has a CLI now: not removed, ended (cancelled, failed and so on), hibernated, waking or restarting. */
  live: boolean;
  /** Another session's command may have claimed the tab since, without the extension saying (a timeout, say). */
  uncertain: boolean;
  /** The extension's claim for this session may have run out (30 minutes after its last command). */
  claimMayHaveExpired: boolean;
}

export interface ChromeControlRecoveryDeps {
  sessionHolder: (targetId: string) => ChromeControlSessionHolder | undefined;
  /** Whether the tab's extension honours a review pinned to one origin, probing no other page, for its holder only (0.2.77+). */
  reviewHonoursPin: (profileId: string, targetId: string) => boolean;
  /** The recovery request record of any session, or null. */
  getRecoveryRequest: (requestId: string) => BrowserApprovalRequest | null;
  /** The normal gateway recovery call, run as `instanceId`'s browser owner. */
  recover: (
    instanceId: string,
    request: { profileId: string; targetId: string; reason?: string; requestId?: string },
    options?: BrowserSecretRecoveryOptions,
  ) => Promise<BrowserGatewayResult<BrowserSecretRecoveryOutcome | null>>;
  /**
   * One deep read (console messages: refused on a protected tab, where a masked snapshot still works) of the tab as
   * `instanceId`, pinned to the stored address's origin after `assertOrigin` accepts it. Nothing else is sent first:
   * the extension compares the pin with the tab's live top document before any page code runs, and an extension too
   * old to honour the pin is never sent the read. The control keeps only its outcome and reason code.
   */
  sampleRead: (
    instanceId: string,
    profileId: string,
    targetId: string,
    assertOrigin: (origin: string) => void,
  ) => Promise<{ outcome: string; reason?: string }>;
}

/** What the control reports. Never carries a URL, page text or a secret. */
export type ChromeControlOutcome =
  | { action: 'close-tab'; nodeId: string; closed: true }
  | { action: 'stop-service-worker'; nodeId: string; stopped: true; runningStatus: string }
  | { action: 'stand-in-fill'; nodeId: string; filled: true }
  | {
    action: 'recovery-request' | 'recovery-poll';
    nodeId: string;
    state: BrowserSecretRecoveryState;
    reasonCode: string;
    loginVerified: boolean | null;
    requestId?: string;
    receiptId?: string;
  }
  | { action: 'sample-read'; nodeId: string; readable: boolean; reasonCode: string };

/** Shown to the person on the approval card. */
const RECOVERY_REASON = 'Live test: checking that Stop ends this request and that reads stay refused.';
const TAB_HELD = 'browser_tab_held_by_another_session';
/** The extension holds no claim on the tab for the session (its claims were cleared, by a reload say): nothing ran. */
const CLAIM_NOT_HELD = 'browser_session_claim_not_held';
/** The extension refused the pinned read because the page was not, or stopped being, the pinned one: nothing was read. */
const READ_PIN_REFUSED = /browser_read_(?:origin_changed_before_dispatch|document_changed)/;
const READ_BLOCKED = 'browser_secret_observation_blocked_for_tainted_origin';
const FIXED_CODE = /^[a-z][a-z0-9_]{0,120}$/;

/** The fixed stand-in written by `stand-in-fill`. Not a secret: it is in the source. */
export const LIVE_TEST_STAND_IN_VALUE = 'stand-in-not-a-secret-live-test-fixture';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);
const WORKER_REFUSAL = /test_browser_control_refused:([a-z_]+)/;

/** A fixed snake_case code passes through; any other text is dropped. */
function fixedCode(code: string | undefined): string | undefined {
  return code && FIXED_CODE.test(code) ? code : undefined;
}

function isLoopbackFixture(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && LOOPBACK_HOSTS.has(parsed.hostname);
  } catch {
    return false;
  }
}

function assertLoopbackOrigins(origins: string[]): void {
  if (origins.length === 0 || !origins.every(isLoopbackFixture)) throw new ChromeControlRefused('request_origin_not_loopback_fixture');
}

/**
 * Every review the extension answers: the tab must still be on a loopback page, whatever the answer, and a protected
 * one must cover loopback sites only.
 */
function assertLoopbackReview(review: { state: string; origins: string[]; pageOrigin?: string }): void {
  if (!review.pageOrigin || !isLoopbackFixture(review.pageOrigin)) throw new ChromeControlRefused('tab_not_loopback_fixture', 'live_origin');
  if (review.state === 'protected') assertLoopbackOrigins(review.origins);
}

export class BrowserLiveTestChromeControl {
  constructor(private readonly deps: ChromeControlDeps) {}

  async closeTab(request: { profileId: string; targetId: string }): Promise<ChromeControlOutcome> {
    const { node, tab } = this.fixtureTab(request);
    await this.call(node.id, { action: 'close_tab', url: tab.url });
    return { action: 'close-tab', nodeId: node.id, closed: true };
  }

  async stopServiceWorker(request: { nodeId: string }): Promise<ChromeControlOutcome> {
    const node = this.testOwnedNode(request.nodeId);
    const result = await this.call(node.id, { action: 'stop_service_worker' });
    if (result.action !== 'stop_service_worker') throw new ChromeControlRefused('worker_rpc_failed', 'unexpected_result');
    return { action: 'stop-service-worker', nodeId: node.id, stopped: true, runningStatus: result.runningStatus };
  }

  async standInFill(request: { profileId: string; targetId: string; selector: string }): Promise<ChromeControlOutcome> {
    const { node } = this.fixtureTab(request);
    try {
      await this.deps.fillStandIn(request.profileId, request.targetId, request.selector, LIVE_TEST_STAND_IN_VALUE, (origin) => {
        if (!isLoopbackFixture(origin)) throw new ChromeControlRefused('tab_not_loopback_fixture', 'live_origin');
      });
    } catch (error) {
      if (error instanceof ChromeControlRefused) throw error;
      // Only the extension's fixed snake_case codes pass through; any other text is dropped.
      const message = error instanceof Error ? error.message : '';
      if (message === 'shared_tab_secure_credential_fill_unavailable') throw new ChromeControlRefused('fill_unavailable');
      if (message === 'session_holder_unknown') throw new ChromeControlRefused('session_holder_unknown');
      if (message === 'session_claim_expired') throw new ChromeControlRefused('session_claim_expired');
      throw new ChromeControlRefused('fill_failed', /^[a-z][a-z0-9_]{0,80}$/.test(message) ? message : undefined);
    }
    return { action: 'stand-in-fill', nodeId: node.id, filled: true };
  }

  async recoveryRequest(request: { profileId: string; targetId: string }): Promise<ChromeControlOutcome> {
    const { node, tab } = this.fixtureTab(request);
    const holder = this.knownHolder(request.targetId);
    if (!holder.live) throw new ChromeControlRefused('session_not_live');
    // An older extension ignores the pin and probes the frames of whatever page the tab is on before Harness sees it,
    // or claims the tab for the session afresh when its claims were cleared.
    if (!this.deps.recovery.reviewHonoursPin(request.profileId, request.targetId)) {
      throw new ChromeControlRefused('recovery_unavailable', 'extension_older_than_0_2_77');
    }
    // The stored tab URL can be stale. The review is pinned to its loopback origin, so the extension probes nothing
    // once the tab has left that page; and in its answer, the page the tab is on (and every origin a request would
    // cover) must be loopback fixtures before any answer is given or any request is created or reused.
    let reviewedLoopback = false;
    const result = await this.deps.recovery.recover(holder.instanceId, {
      profileId: request.profileId, targetId: request.targetId, reason: RECOVERY_REASON,
    }, {
      reviewPinnedTo: new URL(tab.url).origin,
      assertReview: (review) => {
        assertLoopbackReview(review);
        // The review took time: the session may have been force-cancelled, or the tab claimed by another, meanwhile.
        // Nothing is awaited between this check and a request being created or reused.
        const holderNow = this.knownHolder(request.targetId);
        if (holderNow.instanceId !== holder.instanceId) throw new ChromeControlRefused('session_not_holder');
        if (!holderNow.live) throw new ChromeControlRefused('session_not_live');
        reviewedLoopback = true;
      },
      // A reused request that was approved is reported, never released from here.
      reportOnly: true,
    });
    // No review confirmed the page (an extension too old to review, or a review that failed): the page the tab is on
    // is unknown, so the answer is a refusal, never a recovery outcome.
    if (!reviewedLoopback) {
      const code = result.data?.reasonCode ?? result.reason;
      if (code === CLAIM_NOT_HELD) throw new ChromeControlRefused('session_claim_not_held');
      throw new ChromeControlRefused('recovery_unavailable', fixedCode(code));
    }
    return this.recoveryOutcome('recovery-request', node.id, result);
  }

  async recoveryPoll(request: { profileId: string; targetId: string; requestId: string }): Promise<ChromeControlOutcome> {
    const approval = this.deps.recovery.getRecoveryRequest(request.requestId);
    const recovery = approval?.secretRecovery;
    if (!approval) throw new ChromeControlRefused('request_not_found');
    if (!recovery || approval.profileId !== request.profileId || approval.targetId !== request.targetId
      || recovery.targetId !== request.targetId) {
      throw new ChromeControlRefused('request_not_recovery_for_tab');
    }
    // The request names the computer and origins it was reviewed on: the tab itself may be gone by now (a restart).
    const node = this.testOwnedNode(recovery.nodeId);
    assertLoopbackOrigins(recovery.origins);
    // Report only: an approved release that failed earlier is not retried, since the tab may have left the fixture.
    return this.recoveryOutcome('recovery-poll', node.id, await this.deps.recovery.recover(approval.instanceId, {
      profileId: request.profileId, targetId: request.targetId, requestId: request.requestId,
    }, { reportOnly: true }));
  }

  async sampleRead(request: { profileId: string; targetId: string }): Promise<ChromeControlOutcome> {
    const { node } = this.fixtureTab(request);
    // Whoever last held the tab, live or not: a read refused for its protection must not be mistaken for a refused owner.
    const holder = this.knownHolder(request.targetId);
    let read: { outcome: string; reason?: string };
    try {
      read = await this.deps.recovery.sampleRead(holder.instanceId, request.profileId, request.targetId, (origin) => {
        if (!isLoopbackFixture(origin)) throw new ChromeControlRefused('tab_not_loopback_fixture', 'live_origin');
      });
    } catch (error) {
      if (error instanceof ChromeControlRefused) throw error;
      // The read could not be sent (for example an extension too old to honour the pin): nothing was read.
      const message = error instanceof Error ? error.message : '';
      throw new ChromeControlRefused('read_unavailable', fixedCode(message));
    }
    if (read.outcome === 'succeeded') return { action: 'sample-read', nodeId: node.id, readable: true, reasonCode: 'read_allowed' };
    // The extension turned the named session away: it is not the holder, so this read says nothing about protection.
    if (read.reason?.includes(TAB_HELD)) throw new ChromeControlRefused('session_not_holder');
    if (read.reason?.includes(CLAIM_NOT_HELD)) throw new ChromeControlRefused('session_claim_not_held');
    if (read.reason && READ_PIN_REFUSED.test(read.reason)) throw new ChromeControlRefused('tab_not_loopback_fixture', 'live_origin');
    return {
      action: 'sample-read',
      nodeId: node.id,
      readable: false,
      reasonCode: read.reason?.includes(READ_BLOCKED) ? 'blocked_protected_origin' : 'read_failed',
    };
  }

  /**
   * The session Chrome holds the tab for, as far as Harness knows for certain; refuses when it does not know, or when
   * that claim may have run out (a command sent as the session would then claim the tab for it afresh).
   */
  private knownHolder(targetId: string): ChromeControlSessionHolder {
    const holder = this.deps.recovery.sessionHolder(targetId);
    if (!holder) throw new ChromeControlRefused('no_session_holder');
    if (holder.uncertain) throw new ChromeControlRefused('session_holder_unknown');
    if (holder.claimMayHaveExpired) throw new ChromeControlRefused('session_claim_expired');
    return holder;
  }

  /** A shared loopback fixture tab and the test-owned node it is on; refuses anything else. */
  private fixtureTab(request: { profileId: string; targetId: string }): { node: WorkerNodeInfo; tab: { url: string } } {
    const tab = this.deps.getTab(request.profileId, request.targetId);
    if (!tab) throw new ChromeControlRefused('target_not_found');
    if (!tab.nodeId) throw new ChromeControlRefused('target_not_on_remote_node');
    const node = this.testOwnedNode(tab.nodeId);
    if (!isLoopbackFixture(tab.url)) throw new ChromeControlRefused('tab_not_loopback_fixture');
    return { node, tab };
  }

  private recoveryOutcome(
    action: 'recovery-request' | 'recovery-poll',
    nodeId: string,
    result: BrowserGatewayResult<BrowserSecretRecoveryOutcome | null>,
  ): ChromeControlOutcome {
    const data = result.data;
    if (!data) {
      // The tool refused before any request existed (its own fixed code, for example a tab that is not a shared one).
      throw new ChromeControlRefused('recovery_unavailable', fixedCode(result.reason));
    }
    return {
      action,
      nodeId,
      state: data.state,
      reasonCode: FIXED_CODE.test(data.reasonCode) ? data.reasonCode : 'unrecognised',
      loginVerified: data.loginVerified,
      ...(data.requestId ? { requestId: data.requestId } : {}),
      ...(data.receiptId ? { receiptId: data.receiptId } : {}),
    };
  }

  private testOwnedNode(nodeId: string): WorkerNodeInfo {
    const node = this.deps.getNode(nodeId);
    if (!node) throw new ChromeControlRefused('node_not_found');
    if (node.status !== 'connected') throw new ChromeControlRefused('node_not_connected');
    if (node.capabilities.extensionRelay?.testBrowser?.state !== 'running') throw new ChromeControlRefused('browser_not_test_owned');
    return node;
  }

  private async call(nodeId: string, params: TestBrowserControlParams): Promise<TestBrowserControlResult> {
    let raw: unknown;
    try {
      raw = await this.deps.sendRpc(nodeId, COORDINATOR_TO_NODE.BROWSER_TEST_BROWSER_CONTROL, params, TEST_BROWSER_CONTROL_TIMEOUT_MS);
    } catch (error) {
      const refusal = WORKER_REFUSAL.exec(error instanceof Error ? error.message : String(error));
      if (refusal) throw new ChromeControlRefused('worker_refused', refusal[1]);
      throw new ChromeControlRefused('worker_rpc_failed');
    }
    const parsed = TestBrowserControlResultSchema.safeParse(raw);
    if (!parsed.success) throw new ChromeControlRefused('worker_rpc_failed', 'unexpected_result');
    return parsed.data;
  }
}
