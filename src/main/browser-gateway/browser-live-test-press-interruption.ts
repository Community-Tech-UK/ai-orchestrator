/**
 * Live-test copy only: cut a test-owned worker relay while a `browser.press_key`
 * is in flight, so a check can prove what a press reports when its result never
 * comes back (the key may already have gone to the page).
 *
 * Why the relay and not the tab: the extension runs commands one at a time, so
 * a `close_tab` sent while a press runs queues behind it and cannot interrupt it.
 * The coordinator can, however, close the worker's connection after the extension
 * acknowledges the press. The press result is then lost, the pending command is
 * rejected by the node-disconnect path, and the worker reconnects by itself.
 *
 * Bounds (all checked when arming, never later widened):
 *  - only a live-test copy of Harness (the caller registers this only then);
 *  - only a shared tab on a remote worker node whose own test browser is running
 *    (a test browser exists only on a disposable worker home);
 *  - only a loopback page (a fixture server), never a real site;
 *  - one plan at a time, used by the next press on exactly that tab, expiring
 *    after a minute, then gone. Nothing here closes a tab or touches a user's browser.
 */

import type { WorkerNodeInfo } from '../../shared/types/worker-node.types';

export const PRESS_INTERRUPTION_EXPIRY_MS = 60_000;
export const PRESS_INTERRUPTION_MAX_DELAY_MS = 2_000;

export type PressInterruptionRefusal =
  | 'target_not_found'
  | 'target_not_on_remote_node'
  | 'node_not_found'
  | 'relay_not_test_owned'
  | 'tab_not_loopback_fixture'
  | 'already_armed'
  | 'press_in_flight'
  | 'delay_out_of_range';

export class PressInterruptionRefused extends Error {
  constructor(readonly reason: PressInterruptionRefusal) {
    super(`press_interruption_refused:${reason}`);
    this.name = 'PressInterruptionRefused';
  }
}

export interface PressInterruptionRequest {
  profileId: string;
  targetId: string;
  /** Wait after the extension acknowledges the press before cutting the relay. */
  delayMs?: number;
}

export type PressInterruptionState =
  | 'armed'
  | 'claimed'
  | 'dropped'
  | 'finished'
  | 'expired'
  | 'disarmed';

export type PressInterruptionPressOutcome = 'applied' | 'not_applied' | 'failed';

/** Everything the control reports. Never carries a URL, page text or a key value. */
export interface PressInterruptionStatus {
  state: PressInterruptionState;
  profileId: string;
  targetId: string;
  nodeId: string;
  delayMs: number;
  armedAt: number;
  /** Set once the extension acknowledged the claimed press. */
  receivedAt?: number;
  /** Set when the relay was closed. */
  droppedAt?: number;
  /** False with a reason when the relay could not be closed (for example already disconnected). */
  relayDropped?: boolean;
  dropNote?: string;
  /** When the press call came back to the gateway, and how. */
  pressSettledAt?: number;
  pressOutcome?: PressInterruptionPressOutcome;
}

/** What the press path holds while one press is being interrupted. */
export interface PressInterruptionClaim {
  /** Call when the extension acknowledges the press command. */
  onReceived(): void;
  /** Call once the press call has produced its result or failure. */
  settled(outcome: PressInterruptionPressOutcome): void;
  /**
   * Resolves once the relay was actually closed; never resolves otherwise. The press path
   * races its command against this and fails the press when it wins, because closing the
   * socket does not reject a pending command (a worker that reconnects inside the grace
   * window still delivers the extension's result), so the lost result has to be enforced here.
   */
  readonly relayDropped: Promise<void>;
}

export interface PressInterruptionDeps {
  getTab: (profileId: string, targetId: string) => { nodeId?: string; url: string } | undefined;
  getNode: (nodeId: string) => WorkerNodeInfo | undefined;
  /** Closes the node's connection without revoking it. False when no open connection exists. */
  dropRelay: (nodeId: string, reason: string) => boolean;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

function isLoopbackFixture(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && LOOPBACK_HOSTS.has(parsed.hostname);
  } catch {
    return false;
  }
}

export class BrowserLiveTestPressInterruption {
  private current: PressInterruptionStatus | null = null;
  private resolveRelayDropped: (() => void) | null = null;
  private timer: unknown = null;
  private readonly now: () => number;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (handle: unknown) => void;

  constructor(private readonly deps: PressInterruptionDeps) {
    this.now = deps.now ?? Date.now;
    this.setTimer = deps.setTimer ?? ((fn, ms) => {
      const handle = setTimeout(fn, ms);
      handle.unref?.();
      return handle;
    });
    this.clearTimer = deps.clearTimer ?? ((handle) => clearTimeout(handle as NodeJS.Timeout));
  }

  arm(request: PressInterruptionRequest): PressInterruptionStatus {
    this.expireIfStale();
    const delayMs = request.delayMs ?? 0;
    if (!Number.isInteger(delayMs) || delayMs < 0 || delayMs > PRESS_INTERRUPTION_MAX_DELAY_MS) {
      throw new PressInterruptionRefused('delay_out_of_range');
    }
    const state = this.current?.state;
    if (state === 'armed') throw new PressInterruptionRefused('already_armed');
    if (state === 'claimed' || state === 'dropped') throw new PressInterruptionRefused('press_in_flight');

    const tab = this.deps.getTab(request.profileId, request.targetId);
    if (!tab) throw new PressInterruptionRefused('target_not_found');
    if (!tab.nodeId) throw new PressInterruptionRefused('target_not_on_remote_node');
    const node = this.deps.getNode(tab.nodeId);
    if (!node) throw new PressInterruptionRefused('node_not_found');
    if (node.capabilities.extensionRelay?.testBrowser?.state !== 'running') {
      throw new PressInterruptionRefused('relay_not_test_owned');
    }
    if (!isLoopbackFixture(tab.url)) throw new PressInterruptionRefused('tab_not_loopback_fixture');

    this.current = {
      state: 'armed',
      profileId: request.profileId,
      targetId: request.targetId,
      nodeId: tab.nodeId,
      delayMs,
      armedAt: this.now(),
    };
    return { ...this.current };
  }

  /**
   * Called by the press path for every press on a shared tab. Returns a claim only
   * for the armed tab, once; any other press is untouched and leaves the plan armed.
   */
  claim(profileId: string, targetId: string): PressInterruptionClaim | undefined {
    this.expireIfStale();
    const plan = this.current;
    if (!plan || plan.state !== 'armed' || plan.profileId !== profileId || plan.targetId !== targetId) {
      return undefined;
    }
    plan.state = 'claimed';
    const relayDropped = new Promise<void>((resolve) => { this.resolveRelayDropped = resolve; });
    return {
      onReceived: () => this.onReceived(plan),
      settled: (outcome) => this.onSettled(plan, outcome),
      relayDropped,
    };
  }

  /** Cancels an armed plan, or a delayed drop that has not yet fired. Safe to call at any time. */
  disarm(): PressInterruptionStatus | null {
    this.cancelTimer();
    const plan = this.current;
    if (plan && (plan.state === 'armed' || plan.state === 'claimed')) {
      plan.state = 'disarmed';
    }
    return plan ? { ...plan } : null;
  }

  status(): PressInterruptionStatus | null {
    this.expireIfStale();
    return this.current ? { ...this.current } : null;
  }

  private onReceived(plan: PressInterruptionStatus): void {
    if (this.current !== plan || plan.state !== 'claimed' || plan.receivedAt !== undefined) return;
    plan.receivedAt = this.now();
    const drop = (): void => {
      this.timer = null;
      if (this.current !== plan || plan.state !== 'claimed') return;
      plan.droppedAt = this.now();
      plan.state = 'dropped';
      let dropped = false;
      try {
        dropped = this.deps.dropRelay(plan.nodeId, 'Live-test press interruption');
        if (!dropped) plan.dropNote = 'node_not_connected';
      } catch (error) {
        plan.dropNote = error instanceof Error ? error.message.slice(0, 120) : 'drop_failed';
      }
      plan.relayDropped = dropped;
      if (dropped) this.resolveRelayDropped?.();
    };
    if (plan.delayMs === 0) drop();
    else this.timer = this.setTimer(drop, plan.delayMs);
  }

  private onSettled(plan: PressInterruptionStatus, outcome: PressInterruptionPressOutcome): void {
    if (this.current !== plan || plan.pressSettledAt !== undefined) return;
    // The press is over: a drop still waiting on its delay would now hit nothing in flight.
    this.cancelTimer();
    plan.pressSettledAt = this.now();
    plan.pressOutcome = outcome;
    if (plan.state === 'claimed') {
      plan.relayDropped = false;
      plan.dropNote = plan.receivedAt === undefined ? 'press_finished_without_receipt' : 'press_finished_before_drop';
      plan.state = 'finished';
    } else if (plan.state === 'dropped') {
      plan.state = 'finished';
    }
  }

  private cancelTimer(): void {
    if (this.timer !== null) this.clearTimer(this.timer);
    this.timer = null;
  }

  private expireIfStale(): void {
    const plan = this.current;
    if (plan?.state === 'armed' && this.now() - plan.armedAt > PRESS_INTERRUPTION_EXPIRY_MS) {
      plan.state = 'expired';
    }
  }
}
