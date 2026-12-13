import { describe, expect, it, vi } from 'vitest';
import type { WorkerNodeInfo } from '../../shared/types/worker-node.types';
import {
  BrowserLiveTestPressInterruption,
  PRESS_INTERRUPTION_EXPIRY_MS,
  PressInterruptionRefused,
  type PressInterruptionDeps,
} from './browser-live-test-press-interruption';

const PROFILE = 'existing-tab:node-1:42';
const TARGET = 'existing-tab:node-1:42:target';

function node(testBrowser?: 'running' | 'stopped'): WorkerNodeInfo {
  return {
    id: 'node-1',
    name: 'disposable',
    capabilities: { extensionRelay: testBrowser ? { enabled: true, testBrowser: { state: testBrowser } } : { enabled: true } },
  } as unknown as WorkerNodeInfo;
}

function make(overrides: Partial<PressInterruptionDeps> = {}) {
  let clock = 1_000;
  const timers: { fn: () => void; ms: number; cleared: boolean }[] = [];
  const dropRelay = vi.fn(() => true);
  const deps: PressInterruptionDeps = {
    getTab: () => ({ nodeId: 'node-1', url: 'http://127.0.0.1:4567/fixture' }),
    getNode: () => node('running'),
    dropRelay,
    now: () => clock,
    setTimer: (fn, ms) => { const t = { fn, ms, cleared: false }; timers.push(t); return t; },
    clearTimer: (handle) => { (handle as { cleared: boolean }).cleared = true; },
    ...overrides,
  };
  return {
    control: new BrowserLiveTestPressInterruption(deps),
    dropRelay,
    timers,
    advance: (ms: number) => { clock += ms; },
  };
}

function refusal(fn: () => unknown): string | undefined {
  try { fn(); } catch (error) {
    if (error instanceof PressInterruptionRefused) return error.reason;
    throw error;
  }
  return undefined;
}

describe('BrowserLiveTestPressInterruption', () => {
  describe('arming is bounded to a test-owned fixture', () => {
    it('refuses a tab the gateway does not know', () => {
      const { control } = make({ getTab: () => undefined });
      expect(refusal(() => control.arm({ profileId: PROFILE, targetId: TARGET }))).toBe('target_not_found');
    });

    it('refuses a tab that is not on a remote worker node (a local user browser)', () => {
      const { control } = make({ getTab: () => ({ url: 'http://127.0.0.1:4567/' }) });
      expect(refusal(() => control.arm({ profileId: PROFILE, targetId: TARGET }))).toBe('target_not_on_remote_node');
    });

    it('refuses a node the registry no longer lists', () => {
      const { control } = make({ getNode: () => undefined });
      expect(refusal(() => control.arm({ profileId: PROFILE, targetId: TARGET }))).toBe('node_not_found');
    });

    it.each([undefined, 'stopped' as const])('refuses a node whose own test browser is %s (a real worker)', (state) => {
      const { control } = make({ getNode: () => node(state) });
      expect(refusal(() => control.arm({ profileId: PROFILE, targetId: TARGET }))).toBe('relay_not_test_owned');
    });

    it.each([
      'https://www.example.com/',
      'http://127.0.0.1.evil.example/',
      'file:///etc/hosts',
      'not a url',
    ])('refuses a page that is not a loopback fixture: %s', (url) => {
      const { control } = make({ getTab: () => ({ nodeId: 'node-1', url }) });
      expect(refusal(() => control.arm({ profileId: PROFILE, targetId: TARGET }))).toBe('tab_not_loopback_fixture');
    });

    it.each(['http://localhost:3000/x', 'https://127.0.0.1/', 'http://[::1]:8080/'])('accepts loopback %s', (url) => {
      const { control } = make({ getTab: () => ({ nodeId: 'node-1', url }) });
      expect(control.arm({ profileId: PROFILE, targetId: TARGET }).state).toBe('armed');
    });

    it.each([-1, 2001, 1.5])('refuses a delay of %s ms', (delayMs) => {
      const { control } = make();
      expect(refusal(() => control.arm({ profileId: PROFILE, targetId: TARGET, delayMs }))).toBe('delay_out_of_range');
    });

    it('keeps one plan at a time', () => {
      const { control } = make();
      control.arm({ profileId: PROFILE, targetId: TARGET });
      expect(refusal(() => control.arm({ profileId: PROFILE, targetId: TARGET }))).toBe('already_armed');
    });

    it('reports no URL, page text or key value in its status', () => {
      const { control } = make();
      const status = control.arm({ profileId: PROFILE, targetId: TARGET, delayMs: 5 });
      expect(JSON.stringify(status)).not.toMatch(/127\.0\.0\.1|fixture/);
      expect(Object.keys(status).sort()).toEqual(['armedAt', 'delayMs', 'nodeId', 'profileId', 'state', 'targetId']);
    });
  });

  describe('claiming', () => {
    it('leaves the plan armed when a press is for another tab', () => {
      const { control } = make();
      control.arm({ profileId: PROFILE, targetId: TARGET });
      expect(control.claim(PROFILE, 'some-other-target')).toBeUndefined();
      expect(control.claim('other-profile', TARGET)).toBeUndefined();
      expect(control.status()?.state).toBe('armed');
    });

    it('is one-shot: a second press on the same tab is not interrupted', () => {
      const { control } = make();
      control.arm({ profileId: PROFILE, targetId: TARGET });
      expect(control.claim(PROFILE, TARGET)).toBeDefined();
      expect(control.claim(PROFILE, TARGET)).toBeUndefined();
    });

    it('expires an unused plan after a minute, and an expired plan is never claimed', () => {
      const { control, advance } = make();
      control.arm({ profileId: PROFILE, targetId: TARGET });
      advance(PRESS_INTERRUPTION_EXPIRY_MS + 1);
      expect(control.claim(PROFILE, TARGET)).toBeUndefined();
      expect(control.status()?.state).toBe('expired');
      expect(control.arm({ profileId: PROFILE, targetId: TARGET }).state).toBe('armed');
    });

    it('does not let a new plan replace one whose press is still in flight', () => {
      const { control } = make();
      control.arm({ profileId: PROFILE, targetId: TARGET });
      control.claim(PROFILE, TARGET)!.onReceived();
      expect(refusal(() => control.arm({ profileId: PROFILE, targetId: TARGET }))).toBe('press_in_flight');
    });
  });

  describe('interrupting a press', () => {
    it('does nothing until the extension acknowledges the press', () => {
      const { control, dropRelay } = make();
      control.arm({ profileId: PROFILE, targetId: TARGET });
      control.claim(PROFILE, TARGET);
      expect(dropRelay).not.toHaveBeenCalled();
      expect(control.status()).toMatchObject({ state: 'claimed' });
    });

    it('drops only the armed node relay on acknowledgement, then records the press outcome', () => {
      const { control, dropRelay, advance } = make();
      control.arm({ profileId: PROFILE, targetId: TARGET });
      const claim = control.claim(PROFILE, TARGET)!;
      claim.onReceived();
      expect(dropRelay).toHaveBeenCalledTimes(1);
      expect(dropRelay).toHaveBeenCalledWith('node-1', expect.any(String));
      expect(control.status()).toMatchObject({ state: 'dropped', relayDropped: true, receivedAt: 1_000, droppedAt: 1_000 });
      advance(40);
      claim.settled('failed');
      expect(control.status()).toMatchObject({ state: 'finished', relayDropped: true, pressOutcome: 'failed', pressSettledAt: 1_040 });
    });

    it('waits the requested delay before dropping', () => {
      const { control, dropRelay, timers } = make();
      control.arm({ profileId: PROFILE, targetId: TARGET, delayMs: 150 });
      control.claim(PROFILE, TARGET)!.onReceived();
      expect(dropRelay).not.toHaveBeenCalled();
      expect(timers).toHaveLength(1);
      expect(timers[0].ms).toBe(150);
      timers[0].fn();
      expect(dropRelay).toHaveBeenCalledTimes(1);
      expect(control.status()?.state).toBe('dropped');
    });

    it('cancels a delayed drop when the press finishes first, and says so', () => {
      const { control, dropRelay, timers } = make();
      control.arm({ profileId: PROFILE, targetId: TARGET, delayMs: 500 });
      const claim = control.claim(PROFILE, TARGET)!;
      claim.onReceived();
      claim.settled('applied');
      expect(timers[0].cleared).toBe(true);
      expect(dropRelay).not.toHaveBeenCalled();
      expect(control.status()).toMatchObject({
        state: 'finished', relayDropped: false, dropNote: 'press_finished_before_drop', pressOutcome: 'applied',
      });
    });

    it('reports a press that ended with no acknowledgement (an extension without receipts)', () => {
      const { control, dropRelay } = make();
      control.arm({ profileId: PROFILE, targetId: TARGET });
      control.claim(PROFILE, TARGET)!.settled('failed');
      expect(dropRelay).not.toHaveBeenCalled();
      expect(control.status()).toMatchObject({ state: 'finished', relayDropped: false, dropNote: 'press_finished_without_receipt' });
    });

    it('reports a relay that was already down instead of claiming it was cut', () => {
      const { control } = make({ dropRelay: vi.fn(() => false) });
      control.arm({ profileId: PROFILE, targetId: TARGET });
      control.claim(PROFILE, TARGET)!.onReceived();
      expect(control.status()).toMatchObject({ relayDropped: false, dropNote: 'node_not_connected' });
    });

    it('resolves relayDropped only when the relay was really closed', async () => {
      const closed = make();
      closed.control.arm({ profileId: PROFILE, targetId: TARGET });
      const claim = closed.control.claim(PROFILE, TARGET)!;
      const settledEarly = vi.fn();
      void claim.relayDropped.then(settledEarly);
      await Promise.resolve();
      expect(settledEarly).not.toHaveBeenCalled();
      claim.onReceived();
      await claim.relayDropped;

      const down = make({ dropRelay: vi.fn(() => false) });
      down.control.arm({ profileId: PROFILE, targetId: TARGET });
      const downClaim = down.control.claim(PROFILE, TARGET)!;
      const downSettled = vi.fn();
      void downClaim.relayDropped.then(downSettled);
      downClaim.onReceived();
      await Promise.resolve();
      expect(downSettled).not.toHaveBeenCalled();
    });

    it('survives a throwing connection server and still lets the press settle', () => {
      const { control } = make({ dropRelay: vi.fn(() => { throw new Error('socket exploded'); }) });
      control.arm({ profileId: PROFILE, targetId: TARGET });
      const claim = control.claim(PROFILE, TARGET)!;
      expect(() => claim.onReceived()).not.toThrow();
      claim.settled('failed');
      expect(control.status()).toMatchObject({ state: 'finished', relayDropped: false, dropNote: 'socket exploded' });
    });

    it('acts on the first acknowledgement only', () => {
      const { control, dropRelay } = make();
      control.arm({ profileId: PROFILE, targetId: TARGET });
      const claim = control.claim(PROFILE, TARGET)!;
      claim.onReceived();
      claim.onReceived();
      expect(dropRelay).toHaveBeenCalledTimes(1);
    });
  });

  describe('cancellation and recovery', () => {
    it('disarm cancels an armed plan so no press is claimed', () => {
      const { control } = make();
      control.arm({ profileId: PROFILE, targetId: TARGET });
      expect(control.disarm()?.state).toBe('disarmed');
      expect(control.claim(PROFILE, TARGET)).toBeUndefined();
      expect(control.arm({ profileId: PROFILE, targetId: TARGET }).state).toBe('armed');
    });

    it('disarm cancels a pending delayed drop and an acknowledgement after it does nothing', () => {
      const { control, dropRelay, timers } = make();
      control.arm({ profileId: PROFILE, targetId: TARGET, delayMs: 300 });
      const claim = control.claim(PROFILE, TARGET)!;
      claim.onReceived();
      control.disarm();
      expect(timers[0].cleared).toBe(true);
      timers[0].fn();
      claim.onReceived();
      expect(dropRelay).not.toHaveBeenCalled();
      expect(control.status()?.state).toBe('disarmed');
    });

    it('disarm with nothing armed is harmless', () => {
      expect(make().control.disarm()).toBeNull();
    });
  });
});
