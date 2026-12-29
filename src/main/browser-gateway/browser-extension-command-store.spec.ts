import { afterEach, describe, expect, it, vi } from 'vitest';
import { BROWSER_EXTENSION_RECEIPT_WINDOW_MS, BrowserExtensionCommandStore } from './browser-extension-command-store';
import { BROWSER_GIVEN_UP_GRACE_MS } from './browser-extension-delivery-health';
import { sendCommandToEachExtensionInstance } from './browser-extension-instance-routing';

describe('BrowserExtensionCommandStore', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('delivers a queued tab command to the extension and resolves the caller result', async () => {
    const store = new BrowserExtensionCommandStore();
    const pending = store.sendCommand({
      command: 'click',
      target: {
        profileId: 'existing-tab:7:42',
        targetId: 'existing-tab:7:42:target',
        tabId: 42,
        windowId: 7,
      },
      payload: {
        selector: '#submit',
      },
      timeoutMs: 1_000,
    });

    const command = await store.pollCommand({ timeoutMs: 1 });

    expect(command).toMatchObject({
      command: 'click',
      target: {
        tabId: 42,
        windowId: 7,
      },
      payload: {
        selector: '#submit',
      },
    });

    store.resolveCommand({
      commandId: command!.id,
      ok: true,
      result: {
        clicked: true,
      },
    });

    await expect(pending).resolves.toEqual({
      clicked: true,
    });
  });

  it('hands the caller the extension\'s answer on its tab claim with a failure', async () => {
    const store = new BrowserExtensionCommandStore();
    const claimed = store.sendCommand({ command: 'console_messages', timeoutMs: 5_000 });
    const first = await store.pollCommand('local', { timeoutMs: 1 });
    store.resolveCommand({ commandId: first!.id, ok: false, error: 'refused', sessionClaimed: true });
    await expect(claimed).rejects.toMatchObject({ message: 'refused', sessionClaimed: true });

    const unknown = store.sendCommand({ command: 'console_messages', timeoutMs: 5_000 });
    const second = await store.pollCommand('local', { timeoutMs: 1 });
    store.resolveCommand({ commandId: second!.id, ok: false, error: 'refused' });
    await expect(unknown).rejects.not.toHaveProperty('sessionClaimed');
  });

  it('delivers an extension execution timeout separately from the caller wait budget', async () => {
    const store = new BrowserExtensionCommandStore();
    const pending = store.sendCommand({
      command: 'accessibility_snapshot',
      target: {
        profileId: 'existing-tab:7:42',
        targetId: 'existing-tab:7:42:target',
        tabId: 42,
        windowId: 7,
      },
      timeoutMs: 65_000,
      executionTimeoutMs: 60_000,
    } as never);

    const command = await store.pollCommand({ timeoutMs: 1 });

    expect(command).toMatchObject({
      command: 'accessibility_snapshot',
      timeoutMs: 60_000,
    });

    store.resolveCommand({
      commandId: command!.id,
      ok: true,
      result: { nodes: [] },
    });
    await expect(pending).resolves.toEqual({ nodes: [] });
  });

  it('LT-617: records a late report_inventory secretObservation after its own execution window already timed the command out', async () => {
    vi.useFakeTimers();
    const store = new BrowserExtensionCommandStore();
    // Mirrors refreshBrowserExtensionInventory's tight refresh budget: the
    // coordinator gives up on report_inventory well before a real multi-tab
    // extension can finish rebuilding its inventory and answering.
    const pending = store.sendCommand({
      queueKey: 'node:windows-pc',
      command: 'report_inventory',
      timeoutMs: 3_000,
      executionTimeoutMs: 2_500,
    });
    const rejected = expect(pending).rejects.toThrow();
    const command = await store.pollCommand('node:windows-pc', { timeoutMs: 1 });

    await vi.advanceTimersByTimeAsync(3_000);
    await rejected;

    // Health has nothing yet: the coordinator gave up before any answer.
    expect(store.describeSecretObservation('node:windows-pc')).toBeUndefined();

    // The extension's real, successful command_result for the SAME command
    // arrives late — after the coordinator already deleted the pending entry
    // and rejected the caller. This is the "round trips successfully" case
    // from LT-617: the channel is healthy and the extension really did
    // answer, just later than the refresh's own 2.5-3s budget allowed.
    store.resolveCommand({
      queueKey: 'node:windows-pc',
      commandId: command!.id,
      ok: true,
      result: {
        reported: true,
        secretObservation: { protectionEnabled: true, taintedOriginCount: 0, taintedTabCount: 0 },
      },
    });

    expect(store.describeSecretObservation('node:windows-pc')).toMatchObject({
      protectionEnabled: true,
      taintedOriginCount: 0,
      taintedTabCount: 0,
    });
  });

  it('never records a secretObservation key carried by a non-inventory result', async () => {
    const store = new BrowserExtensionCommandStore();
    const pending = store.sendCommand({ queueKey: 'node:windows-pc', command: 'evaluate', timeoutMs: 1_000 } as never);
    const command = await store.pollCommand('node:windows-pc', { timeoutMs: 1 });

    // An evaluate result is page-controlled; a page returning this shape must
    // not be able to forge the extension's protection report.
    store.resolveCommand({
      queueKey: 'node:windows-pc',
      commandId: command!.id,
      ok: true,
      result: { secretObservation: { protectionEnabled: false, taintedOriginCount: 0, taintedTabCount: 0 } },
    });
    await pending;

    expect(store.describeSecretObservation('node:windows-pc')).toBeUndefined();
  });

  it('removes an undelivered queued command when the caller wait budget expires', async () => {
    vi.useFakeTimers();
    const store = new BrowserExtensionCommandStore();
    const pending = store.sendCommand({
      command: 'accessibility_snapshot',
      target: {
        profileId: 'existing-tab:7:42',
        targetId: 'existing-tab:7:42:target',
        tabId: 42,
        windowId: 7,
      },
      timeoutMs: 10,
      executionTimeoutMs: 60_000,
    } as never);
    // Never handed to a poller ⇒ the command provably did not run, and the
    // rejection says so (distinct from a delivered-but-unanswered timeout).
    const rejected = expect(pending).rejects.toThrow('browser_extension_command_not_delivered');

    await vi.advanceTimersByTimeAsync(10);
    await rejected;

    const poll = store.pollCommand({ timeoutMs: 1 });
    await vi.advanceTimersByTimeAsync(1);
    await expect(poll).resolves.toBeNull();
  });

  it('waits out an extension channel gap when undeliveredWaitMs exceeds timeoutMs', async () => {
    vi.useFakeTimers();
    const store = new BrowserExtensionCommandStore();
    const pending = store.sendCommand({
      command: 'open_tab',
      payload: { url: 'https://example.com/' },
      timeoutMs: 30_000,
      undeliveredWaitMs: 90_000,
    });
    let settled = false;
    void pending.then(() => { settled = true; }, () => { settled = true; });

    // At 30s (the old failure point) the command is still queued and alive.
    await vi.advanceTimersByTimeAsync(30_000);
    expect(settled).toBe(false);

    // Channel recovers at 60s (one extension alarm cycle) and polls.
    await vi.advanceTimersByTimeAsync(30_000);
    const command = await store.pollCommand({ timeoutMs: 1 });
    expect(command).toMatchObject({ command: 'open_tab' });

    store.resolveCommand({ commandId: command!.id, ok: true, result: { tabId: 9 } });
    await expect(pending).resolves.toEqual({ tabId: 9 });
  });

  it('grants a late-delivered command its full execution window before timing out as delivered', async () => {
    vi.useFakeTimers();
    const store = new BrowserExtensionCommandStore();
    const pending = store.sendCommand({
      command: 'open_tab',
      payload: { url: 'https://example.com/' },
      timeoutMs: 30_000,
      undeliveredWaitMs: 90_000,
    });
    const rejected = expect(pending).rejects.toThrow('browser_extension_command_timeout');

    // Delivered at 89s — just inside the undelivered budget…
    await vi.advanceTimersByTimeAsync(89_000);
    const command = await store.pollCommand({ timeoutMs: 1 });
    expect(command).toMatchObject({ command: 'open_tab' });

    // …so the delivered-timeout clock restarts: still pending at 89s+29s…
    let settled = false;
    void pending.then(() => { settled = true; }, () => { settled = true; });
    await vi.advanceTimersByTimeAsync(29_000);
    expect(settled).toBe(false);

    // …and rejects as a DELIVERED timeout (maybe applied) at 89s+30s.
    await vi.advanceTimersByTimeAsync(1_000);
    await rejected;
  });

  it('classifies delivered timeouts as channel-down when contact is stale', async () => {
    vi.useFakeTimers();
    const store = new BrowserExtensionCommandStore();
    const pending = store.sendCommand({
      queueKey: 'node:windows-pc',
      command: 'snapshot',
      timeoutMs: 30_000,
      describeChannelState: () => ({
        active: false,
        summary: 'node windows-pc: extension last contacted 180s ago',
      }),
    });
    const rejected = expect(pending).rejects.toThrow(
      'browser_extension_channel_down (node windows-pc: extension last contacted 180s ago)',
    );

    await store.pollCommand('node:windows-pc', { timeoutMs: 1 });
    await vi.advanceTimersByTimeAsync(30_000);

    await rejected;
  });

  it('classifies delivered timeouts as active-but-unanswered when contact is fresh', async () => {
    vi.useFakeTimers();
    const store = new BrowserExtensionCommandStore();
    const pending = store.sendCommand({
      queueKey: 'node:windows-pc',
      command: 'snapshot',
      timeoutMs: 30_000,
      describeChannelState: () => ({
        active: true,
        summary: 'node windows-pc: extension last contacted 2s ago',
      }),
    });
    const rejected = expect(pending).rejects.toThrow(
      'browser_extension_command_timeout (channel active - command not answered; node windows-pc: extension last contacted 2s ago)',
    );

    await store.pollCommand('node:windows-pc', { timeoutMs: 1 });
    await vi.advanceTimersByTimeAsync(30_000);

    await rejected;
  });

  it('fails an undelivered command as not_delivered even when it is a mutation', async () => {
    vi.useFakeTimers();
    const store = new BrowserExtensionCommandStore();
    const pending = store.sendCommand({
      command: 'click',
      payload: { selector: '#submit' },
      timeoutMs: 10,
      undeliveredWaitMs: 20,
    });
    const rejected = expect(pending).rejects.toThrow('browser_extension_command_not_delivered');

    await vi.advanceTimersByTimeAsync(20);
    await rejected;
  });

  it('enforces receipt acks only on queues that have proven receipt support', async () => {
    vi.useFakeTimers();
    const store = new BrowserExtensionCommandStore();

    // First command: queue has never sent a receipt — no enforcement, the
    // delivered command gets the classic full execution window.
    const first = store.sendCommand({ queueKey: 'node:node-1', command: 'click', timeoutMs: 30_000 });
    const firstRejected = expect(first).rejects.toThrow('browser_extension_command_timeout');
    const firstCommand = await store.pollCommand('node:node-1', { timeoutMs: 1 });
    // The (old-build) extension answers without ever acking receipt…
    await vi.advanceTimersByTimeAsync(20_000);
    // …and at 20s the command is still alive: no receipt watchdog fired.
    store.resolveCommand({
      queueKey: 'node:node-1', commandId: firstCommand!.id, ok: false, error: 'browser_extension_command_timeout',
    });
    await firstRejected;

    // A receipt registers the queue as receipt-capable.
    const second = store.sendCommand({ queueKey: 'node:node-1', command: 'click', timeoutMs: 30_000 });
    const secondCommand = await store.pollCommand('node:node-1', { timeoutMs: 1 });
    store.markReceived('node:node-1', secondCommand!.id);
    store.resolveCommand({ queueKey: 'node:node-1', commandId: secondCommand!.id, ok: true, result: { ok: 1 } });
    await expect(second).resolves.toEqual({ ok: 1 });

    // From now on, a delivered command with no receipt fails fast as a lost
    // handoff instead of burning the full window as maybe-applied.
    const third = store.sendCommand({ queueKey: 'node:node-1', command: 'click', timeoutMs: 30_000 });
    const thirdRejected = expect(third).rejects.toThrow('browser_extension_command_receipt_missing');
    await store.pollCommand('node:node-1', { timeoutMs: 1 });
    await vi.advanceTimersByTimeAsync(15_000);
    await thirdRejected;
  });

  it('calls onReceived once, only when the extension acknowledges the command', async () => {
    const store = new BrowserExtensionCommandStore();
    const queueKey = 'node:node-1';
    const onReceived = vi.fn();
    const pending = store.sendCommand({ queueKey, command: 'press_key', timeoutMs: 5_000, onReceived });
    const command = await store.pollCommand(queueKey, { timeoutMs: 1 });
    expect(onReceived).not.toHaveBeenCalled();

    store.markReceived(queueKey, command!.id);
    store.markReceived(queueKey, command!.id);
    expect(onReceived).toHaveBeenCalledTimes(1);

    store.resolveCommand({ queueKey, commandId: command!.id, ok: true, result: { applied: true } });
    await expect(pending).resolves.toEqual({ applied: true });
  });

  it('ignores a receipt from another queue and never lets a throwing onReceived break the command', async () => {
    const store = new BrowserExtensionCommandStore();
    const queueKey = 'node:node-1';
    const onReceived = vi.fn(() => { throw new Error('hook failed'); });
    const pending = store.sendCommand({ queueKey, command: 'press_key', timeoutMs: 5_000, onReceived });
    const command = await store.pollCommand(queueKey, { timeoutMs: 1 });

    store.markReceived('node:node-2', command!.id);
    expect(onReceived).not.toHaveBeenCalled();

    expect(() => store.markReceived(queueKey, command!.id)).not.toThrow();
    expect(onReceived).toHaveBeenCalledTimes(1);
    store.resolveCommand({ queueKey, commandId: command!.id, ok: true, result: { applied: true } });
    await expect(pending).resolves.toEqual({ applied: true });
  });

  it('LT-371: requeues a poll result that provably never left the coordinator', async () => {
    vi.useFakeTimers();
    const store = new BrowserExtensionCommandStore();
    const queueKey = 'node:node-1';

    const warmup = store.sendCommand({ queueKey, command: 'snapshot', timeoutMs: 10_000 });
    const warmupCommand = await store.pollCommand(queueKey, { timeoutMs: 1 });
    store.markReceived(queueKey, warmupCommand!.id);
    store.resolveCommand({ queueKey, commandId: warmupCommand!.id, ok: true, result: {} });
    await warmup;

    const pending = store.sendCommand({
      queueKey,
      command: 'query_elements',
      timeoutMs: 30_000,
      undeliveredWaitMs: 90_000,
    });
    const firstDelivery = await store.pollCommand(queueKey, { timeoutMs: 1 });

    expect(store.requeueUndeliveredCommand(queueKey, firstDelivery!.id)).toBe(true);
    await vi.advanceTimersByTimeAsync(15_000);

    const secondDelivery = await store.pollCommand(queueKey, { timeoutMs: 1 });
    expect(secondDelivery!.id).toBe(firstDelivery!.id);
    store.markReceived(queueKey, secondDelivery!.id);
    store.resolveCommand({
      queueKey,
      commandId: secondDelivery!.id,
      ok: true,
      result: { matched: 2 },
    });

    await expect(pending).resolves.toEqual({ matched: 2 });
  });

  it('LT-371: a requeued command keeps its original absolute delivery deadline', async () => {
    vi.useFakeTimers();
    const store = new BrowserExtensionCommandStore();
    const queueKey = 'node:node-1';
    const pending = store.sendCommand({
      queueKey,
      command: 'snapshot',
      timeoutMs: 30_000,
      undeliveredWaitMs: 20_000,
    });
    const rejected = expect(pending).rejects.toThrow('browser_extension_command_not_delivered');

    await vi.advanceTimersByTimeAsync(15_000);
    const firstDelivery = await store.pollCommand(queueKey, { timeoutMs: 1 });
    expect(store.requeueUndeliveredCommand(queueKey, firstDelivery!.id)).toBe(true);

    await vi.advanceTimersByTimeAsync(4_999);
    expect(store.describeQueue(queueKey).queuedCount).toBe(1);
    await vi.advanceTimersByTimeAsync(1);

    await rejected;
    expect(store.describeQueue(queueKey).queuedCount).toBe(0);
  });

  it('LT-371: never requeues a command after the extension receipt makes execution ambiguous', async () => {
    const store = new BrowserExtensionCommandStore();
    const queueKey = 'node:node-1';
    const pending = store.sendCommand({ queueKey, command: 'click', timeoutMs: 30_000 });
    const command = await store.pollCommand(queueKey, { timeoutMs: 1 });

    store.markReceived(queueKey, command!.id);
    expect(store.requeueUndeliveredCommand(queueKey, command!.id)).toBe(false);

    store.resolveCommand({ queueKey, commandId: command!.id, ok: true, result: { clicked: true } });
    await expect(pending).resolves.toEqual({ clicked: true });
  });

  it('LT-371: preserves FIFO order across overlapping old and replacement-socket polls', async () => {
    const store = new BrowserExtensionCommandStore();
    const queueKey = 'node:node-1';
    const deferredPoll = { timeoutMs: 10_000, deferHandoffConfirmation: true } as never;
    const oldSocketPoll = store.pollCommand(queueKey, deferredPoll);
    const replacementSocketPoll = store.pollCommand(queueKey, deferredPoll);

    const firstPending = store.sendCommand({
      queueKey,
      command: 'navigate',
      timeoutMs: 30_000,
      undeliveredWaitMs: 90_000,
    });
    const firstDelivery = await oldSocketPoll;
    const secondPending = store.sendCommand({
      queueKey,
      command: 'click',
      timeoutMs: 30_000,
      undeliveredWaitMs: 90_000,
    });

    expect(store.requeueUndeliveredCommand(queueKey, firstDelivery!.id)).toBe(true);
    const recoveredFirst = await replacementSocketPoll;
    expect(recoveredFirst).toMatchObject({ id: firstDelivery!.id, command: 'navigate' });
    expect(store.confirmCommandHandoff(queueKey, recoveredFirst!.id)).toBe(true);
    store.resolveCommand({
      queueKey,
      commandId: recoveredFirst!.id,
      ok: true,
      result: { navigated: true },
    });

    const secondDelivery = await store.pollCommand(queueKey, deferredPoll);
    expect(secondDelivery).toMatchObject({ command: 'click' });
    expect(store.confirmCommandHandoff(queueKey, secondDelivery!.id)).toBe(true);
    store.resolveCommand({
      queueKey,
      commandId: secondDelivery!.id,
      ok: true,
      result: { clicked: true },
    });

    await expect(firstPending).resolves.toEqual({ navigated: true });
    await expect(secondPending).resolves.toEqual({ clicked: true });
  });

  it('LT-371: releases later work when an uncertain handoff has already exhausted its delivery budget', async () => {
    vi.useFakeTimers();
    const store = new BrowserExtensionCommandStore();
    const queueKey = 'node:node-1';
    const deferredPoll = { timeoutMs: 30_000, deferHandoffConfirmation: true } as never;
    const oldSocketPoll = store.pollCommand(queueKey, deferredPoll);
    const replacementSocketPoll = store.pollCommand(queueKey, deferredPoll);

    const expiredPending = store.sendCommand({
      queueKey,
      command: 'navigate',
      timeoutMs: 30_000,
      undeliveredWaitMs: 20_000,
    });
    const expiredRejection = expect(expiredPending).rejects.toThrow(
      'browser_extension_command_not_delivered',
    );
    const expiredDelivery = await oldSocketPoll;
    const laterPending = store.sendCommand({
      queueKey,
      command: 'click',
      timeoutMs: 30_000,
      undeliveredWaitMs: 90_000,
    });

    await vi.advanceTimersByTimeAsync(20_000);
    expect(store.requeueUndeliveredCommand(queueKey, expiredDelivery!.id)).toBe(false);
    await expiredRejection;

    const laterDelivery = await replacementSocketPoll;
    expect(laterDelivery).toMatchObject({ command: 'click' });
    expect(store.confirmCommandHandoff(queueKey, laterDelivery!.id)).toBe(true);
    store.resolveCommand({
      queueKey,
      commandId: laterDelivery!.id,
      ok: true,
      result: { clicked: true },
    });
    await expect(laterPending).resolves.toEqual({ clicked: true });
  });

  it('gives a receipt-acked command its full execution window', async () => {
    vi.useFakeTimers();
    const store = new BrowserExtensionCommandStore();
    // Prove receipt capability first.
    const warmup = store.sendCommand({ queueKey: 'node:node-1', command: 'snapshot', timeoutMs: 10_000 });
    const warmupCommand = await store.pollCommand('node:node-1', { timeoutMs: 1 });
    store.markReceived('node:node-1', warmupCommand!.id);
    store.resolveCommand({ queueKey: 'node:node-1', commandId: warmupCommand!.id, ok: true, result: {} });
    await warmup;

    const pending = store.sendCommand({ queueKey: 'node:node-1', command: 'snapshot', timeoutMs: 30_000 });
    const command = await store.pollCommand('node:node-1', { timeoutMs: 1 });
    // Receipt arrives at 14s — just inside the receipt window…
    await vi.advanceTimersByTimeAsync(14_000);
    store.markReceived('node:node-1', command!.id);
    // …and the command survives well past the receipt window, resolving at 40s.
    await vi.advanceTimersByTimeAsync(26_000);
    store.resolveCommand({ queueKey: 'node:node-1', commandId: command!.id, ok: true, result: { late: true } });
    await expect(pending).resolves.toEqual({ late: true });
  });

  it('never leaves a command timer-less when a receipt lands before delivery', async () => {
    // Today markDelivered always runs synchronously at handoff, so a receipt
    // cannot precede it — but if that ordering ever breaks, the delivered
    // command must still carry a live watchdog rather than hang forever.
    vi.useFakeTimers();
    const store = new BrowserExtensionCommandStore();
    // Prove receipt capability first.
    const warmup = store.sendCommand({ queueKey: 'node:node-1', command: 'snapshot', timeoutMs: 10_000 });
    const warmupCommand = await store.pollCommand('node:node-1', { timeoutMs: 1 });
    store.markReceived('node:node-1', warmupCommand!.id);
    store.resolveCommand({ queueKey: 'node:node-1', commandId: warmupCommand!.id, ok: true, result: {} });
    await warmup;

    // Command sits queued (no poller yet); the receipt arrives out-of-order.
    const pending = store.sendCommand({ queueKey: 'node:node-1', command: 'click', timeoutMs: 30_000 });
    const rejected = expect(pending).rejects.toThrow('browser_extension_command_timeout');
    const internals = store as unknown as {
      queues: Map<string, Array<{ id: string }>>;
    };
    const queuedId = internals.queues.get('node:node-1')![0]!.id;
    store.markReceived('node:node-1', queuedId);

    // Delivery happens after the receipt. The receipt window must be skipped
    // (the ack already proved arrival) and the execution watchdog re-armed.
    const command = await store.pollCommand('node:node-1', { timeoutMs: 1 });
    expect(command!.id).toBe(queuedId);
    // Past the 15s receipt window: no false receipt_missing, still pending.
    await vi.advanceTimersByTimeAsync(16_000);
    // At the full execution window the watchdog fires — proving a timer exists.
    await vi.advanceTimersByTimeAsync(14_000);
    await rejected;
  });

  it('re-proves receipt capability after a queue rejection (node reconnect)', async () => {
    vi.useFakeTimers();
    const store = new BrowserExtensionCommandStore();
    const warmup = store.sendCommand({ queueKey: 'node:node-1', command: 'snapshot', timeoutMs: 10_000 });
    const warmupCommand = await store.pollCommand('node:node-1', { timeoutMs: 1 });
    store.markReceived('node:node-1', warmupCommand!.id);
    store.resolveCommand({ queueKey: 'node:node-1', commandId: warmupCommand!.id, ok: true, result: {} });
    await warmup;

    store.rejectQueue('node:node-1', 'node_disconnected');

    // Post-reconnect the channel may run an older extension: no enforcement
    // until a fresh receipt proves support again.
    const pending = store.sendCommand({ queueKey: 'node:node-1', command: 'click', timeoutMs: 30_000 });
    const rejected = expect(pending).rejects.toThrow('browser_extension_command_timeout');
    await store.pollCommand('node:node-1', { timeoutMs: 1 });
    await vi.advanceTimersByTimeAsync(30_000);
    await rejected;
  });

  it('ignores a stale receipt from the pre-disconnect channel after rejectQueue', async () => {
    vi.useFakeTimers();
    const store = new BrowserExtensionCommandStore();
    const doomed = store.sendCommand({ queueKey: 'node:node-1', command: 'click', timeoutMs: 30_000 });
    const doomedRejected = expect(doomed).rejects.toThrow('node_disconnected');
    const doomedCommand = await store.pollCommand('node:node-1', { timeoutMs: 1 });

    // Node disconnects; capability reset. THEN the old channel's receipt
    // straggles in — it must not re-register receipt capability.
    store.rejectQueue('node:node-1', 'node_disconnected');
    await doomedRejected;
    store.markReceived('node:node-1', doomedCommand!.id);

    // The reconnected channel may run an old receipt-less extension build:
    // its next command must get the legacy full execution window, not a
    // false 15s receipt_missing.
    const pending = store.sendCommand({ queueKey: 'node:node-1', command: 'click', timeoutMs: 30_000 });
    const rejected = expect(pending).rejects.toThrow('browser_extension_command_timeout');
    await store.pollCommand('node:node-1', { timeoutMs: 1 });
    await vi.advanceTimersByTimeAsync(30_000);
    await rejected;
  });

  it('describes queue load for health pre-flight', async () => {
    const store = new BrowserExtensionCommandStore();
    expect(store.describeQueue('node:node-1')).toEqual({
      queueKey: 'node:node-1',
      queuedCount: 0,
      inFlightCount: 0,
      waitingPollerCount: 0,
    });

    const first = store.sendCommand({ queueKey: 'node:node-1', command: 'snapshot', timeoutMs: 10_000 });
    const second = store.sendCommand({ queueKey: 'node:node-1', command: 'snapshot', timeoutMs: 10_000 });
    expect(store.describeQueue('node:node-1')).toMatchObject({ queuedCount: 2, inFlightCount: 0 });

    const command = await store.pollCommand('node:node-1', { timeoutMs: 1 });
    expect(store.describeQueue('node:node-1')).toMatchObject({ queuedCount: 1, inFlightCount: 1 });

    store.rejectQueue('node:node-1', 'test_cleanup');
    await expect(first).rejects.toThrow('test_cleanup');
    await expect(second).rejects.toThrow('test_cleanup');
    void command;
  });

  it('returns null when the extension polls and no command arrives before the timeout', async () => {
    const store = new BrowserExtensionCommandStore();

    await expect(store.pollCommand({ timeoutMs: 1 })).resolves.toBeNull();
  });

  it('prefers a compatible sibling poller over an incompatible one on the same queue', async () => {
    const store = new BrowserExtensionCommandStore();
    const incompatible = store.pollCommand('node:node-1', {
      timeoutMs: 20,
      allowBrowserCommands: false,
      denyBrowserCommandsReason: 'browser_extension_runtime_incompatible',
    });
    const compatible = store.pollCommand('node:node-1', {
      timeoutMs: 20,
      allowBrowserCommands: true,
    });
    const pending = store.sendCommand({
      queueKey: 'node:node-1',
      command: 'snapshot',
      timeoutMs: 1_000,
    });

    const command = await compatible;
    expect(command).toMatchObject({ command: 'snapshot' });
    store.resolveCommand({
      queueKey: 'node:node-1',
      commandId: command!.id,
      ok: true,
      result: { ok: true },
    });
    await expect(pending).resolves.toEqual({ ok: true });
    await expect(incompatible).resolves.toBeNull();
  });

  it('rejects every queued command before an incompatible runtime can observe page data', async () => {
    const store = new BrowserExtensionCommandStore();
    const pending = store.sendCommand({
      command: 'snapshot',
      target: {
        profileId: 'existing-tab:7:42',
        targetId: 'existing-tab:7:42:target',
        tabId: 42,
        windowId: 7,
      },
      timeoutMs: 1_000,
    });
    const rejection = pending.catch((error: unknown) => error as Error);

    await expect(store.pollCommand({
      timeoutMs: 1,
      allowBrowserCommands: false,
      allowSecureCredentialCommands: false,
    })).resolves.toBeNull();

    const error = await rejection as Error;
    expect(error.message).toBe('browser_extension_runtime_incompatible');
    expect(error.message).not.toContain('MODEL_VISIBLE_TEST_MARKER');
    expect(store.describeQueue('local')).toMatchObject({ queuedCount: 0, inFlightCount: 0 });
    expect(store.describePreDeliveryCapability('local')).toEqual({
      commandsDeliverable: true,
    });
  });

  it('rejects queued commands with the caller-supplied deny reason and marks the queue incapable', async () => {
    const store = new BrowserExtensionCommandStore();
    const pending = [
      store.sendCommand({ command: 'snapshot', timeoutMs: 1_000 }),
      store.sendCommand({ command: 'snapshot', timeoutMs: 1_000 }),
      store.sendCommand({ command: 'snapshot', timeoutMs: 1_000 }),
    ];

    for (const _ of pending) {
      await expect(store.pollCommand({
        timeoutMs: 1,
        allowBrowserCommands: false,
        denyBrowserCommandsReason: 'browser_worker_agent_too_old: redeploy the worker agent to windows-pc',
      })).resolves.toBeNull();
    }

    await expect(pending[0]).rejects.toThrow('browser_worker_agent_too_old');
    expect(store.describePreDeliveryCapability('local')).toEqual({
      commandsDeliverable: false,
      reason: 'browser_worker_agent_too_old: redeploy the worker agent to windows-pc',
    });
  });

  it('rejects a queued secret write without returning it to an incompatible poller', async () => {
    const store = new BrowserExtensionCommandStore();
    const pending = store.sendCommand({
      command: 'type',
      payload: {
        selector: '#password',
        value: 'TEST_ONLY_SECRET_VALUE',
        credentialOrigin: 'https://www.instagram.com',
        credentialProtection: 'password',
      },
      timeoutMs: 1_000,
    });

    await expect(store.pollCommand({
      timeoutMs: 1,
      allowSecureCredentialCommands: false,
    })).resolves.toBeNull();
    await expect(pending).rejects.toThrow('shared_tab_secure_credential_fill_unavailable');
    expect(store.describeQueue('local')).toMatchObject({ queuedCount: 0, inFlightCount: 0 });
  });

  it('rejects a queued http_auth_navigate without returning it to a poller without the capability', async () => {
    const store = new BrowserExtensionCommandStore();
    const pending = store.sendCommand({
      command: 'http_auth_navigate',
      payload: {
        url: 'https://www.instagram.com/admin',
        credentialOrigin: 'https://www.instagram.com',
        username: 'test-only-user',
        password: 'TEST_ONLY_SECRET_VALUE',
        protection: 'password',
      },
      timeoutMs: 1_000,
    });

    await expect(store.pollCommand({
      timeoutMs: 1,
      allowSecureCredentialCommands: false,
    })).resolves.toBeNull();
    await expect(pending).rejects.toThrow('shared_tab_secure_credential_fill_unavailable');
    expect(store.describeQueue('local')).toMatchObject({ queuedCount: 0, inFlightCount: 0 });
  });

  it('delivers http_auth_navigate to a poller that has the secure credential capability', async () => {
    const store = new BrowserExtensionCommandStore();
    const pending = store.sendCommand({
      command: 'http_auth_navigate',
      payload: {
        url: 'https://www.instagram.com/admin',
        credentialOrigin: 'https://www.instagram.com',
        username: 'test-only-user',
        password: 'TEST_ONLY_SECRET_VALUE',
        protection: 'password',
      },
      timeoutMs: 1_000,
    });

    const command = await store.pollCommand({ timeoutMs: 1, allowSecureCredentialCommands: true });
    expect(command?.command).toBe('http_auth_navigate');
    store.resolveCommand({
      commandId: command!.id,
      ok: true,
      result: { completed: true, httpAuth: 'not_challenged' },
    });
    await expect(pending).resolves.toMatchObject({ httpAuth: 'not_challenged' });
  });

  it('rejects an origin-bound public credential write from an incompatible poller', async () => {
    const store = new BrowserExtensionCommandStore();
    const pending = store.sendCommand({
      command: 'type',
      payload: {
        selector: '#username',
        value: 'test-only-user',
        credentialOrigin: 'https://www.instagram.com',
        credentialProtection: 'public',
      },
      timeoutMs: 1_000,
    });
    const rejection = expect(pending).rejects.toThrow(
      'shared_tab_secure_credential_fill_unavailable',
    );

    await expect(store.pollCommand({
      timeoutMs: 1,
      allowSecureCredentialCommands: false,
    })).resolves.toBeNull();
    await rejection;
    expect(store.describeQueue('local')).toMatchObject({ queuedCount: 0, inFlightCount: 0 });
  });

  it('returns a queued secret write only to a compatible exact-runtime poller', async () => {
    const store = new BrowserExtensionCommandStore();
    const pending = store.sendCommand({
      command: 'type',
      payload: {
        selector: '#password',
        value: 'TEST_ONLY_SECRET_VALUE',
        credentialOrigin: 'https://www.instagram.com',
        credentialProtection: 'password',
      },
      timeoutMs: 1_000,
    });

    const command = await store.pollCommand({
      timeoutMs: 1,
      allowSecureCredentialCommands: true,
    });
    expect(command).toMatchObject({
      command: 'type',
      payload: { credentialProtection: 'password' },
    });
    store.resolveCommand({ commandId: command!.id, ok: true, result: { completed: true } });
    await expect(pending).resolves.toEqual({ completed: true });
  });

  it.each([undefined, 'unexpected']) (
    'fails closed for an origin-bound write with %s credential protection',
    async (credentialProtection) => {
      const store = new BrowserExtensionCommandStore();
      const pending = store.sendCommand({
        command: 'type',
        payload: {
          selector: '#password',
          value: 'NON_SECRET_TEST_PLACEHOLDER',
          credentialOrigin: 'https://www.instagram.com',
          ...(credentialProtection !== undefined ? { credentialProtection } : {}),
        },
        timeoutMs: 1_000,
      });
      const rejection = expect(pending).rejects.toThrow(
        'shared_tab_secure_credential_fill_unavailable',
      );

      await expect(store.pollCommand({ timeoutMs: 1 })).resolves.toBeNull();
      await rejection;
    },
  );

  it('isolates local and remote node command queues', async () => {
    const store = new BrowserExtensionCommandStore();
    const pending = store.sendCommand({
      command: 'snapshot',
      target: {
        profileId: 'existing-tab:n.node-1:7:42',
        targetId: 'existing-tab:n.node-1:7:42:target',
        tabId: 42,
        windowId: 7,
      },
      queueKey: 'node:node-1',
      timeoutMs: 1_000,
    } as never);

    await expect(store.pollCommand('local' as never, { timeoutMs: 1 })).resolves.toBeNull();
    const command = await store.pollCommand('node:node-1' as never, { timeoutMs: 1 });
    expect(command).toMatchObject({
      command: 'snapshot',
      target: {
        tabId: 42,
        windowId: 7,
      },
    });
    store.resolveCommand({
      commandId: command!.id,
      ok: true,
      result: { ok: true },
      queueKey: 'node:node-1',
    } as never);
    await expect(pending).resolves.toEqual({ ok: true });
  });

  it('rejects command results from a different queue', async () => {
    const store = new BrowserExtensionCommandStore();
    const pending = store.sendCommand({
      command: 'click',
      target: {
        profileId: 'existing-tab:n.node-1:7:42',
        targetId: 'existing-tab:n.node-1:7:42:target',
        tabId: 42,
        windowId: 7,
      },
      queueKey: 'node:node-1',
      timeoutMs: 1_000,
    } as never);
    const command = await store.pollCommand('node:node-1' as never, { timeoutMs: 1 });

    expect(() =>
      store.resolveCommand({
        commandId: command!.id,
        ok: true,
        result: { clicked: true },
        queueKey: 'node:node-2',
      } as never),
    ).toThrow(/browser_extension_command_queue_mismatch/);

    store.resolveCommand({
      commandId: command!.id,
      ok: true,
      result: { clicked: true },
      queueKey: 'node:node-1',
    } as never);
    await expect(pending).resolves.toEqual({ clicked: true });
  });

  it('rejects pending commands and releases pollers for a rejected queue', async () => {
    const store = new BrowserExtensionCommandStore();
    const pending = store.sendCommand({
      queueKey: 'node:node-1',
      command: 'snapshot',
      timeoutMs: 10_000,
    });
    await expect(store.pollCommand('node:node-1', { timeoutMs: 1 })).resolves.toMatchObject({
      command: 'snapshot',
    });
    const poll = store.pollCommand('node:node-1', { timeoutMs: 10_000 });

    store.rejectQueue('node:node-1', 'node_disconnected');

    await expect(pending).rejects.toThrow('node_disconnected');
    await expect(poll).resolves.toBeNull();
  });

  describe('delivery health (delivered but never answered)', () => {
    const QUEUE = 'node:node-1';

    /** Let the grace period pass in which a given-up command may still be answered. */
    const letGraceLapse = () => vi.advanceTimersByTimeAsync(BROWSER_GIVEN_UP_GRACE_MS + 1);

    /** Queue a command, hand it to a poller, let its execution window lapse, then the grace period. */
    async function timeOutOneCommand(store: BrowserExtensionCommandStore): Promise<void> {
      const pending = store.sendCommand({
        queueKey: QUEUE,
        command: 'snapshot',
        timeoutMs: 1_000,
      });
      pending.catch(() => undefined);
      await store.pollCommand(QUEUE, { timeoutMs: 1 });
      await vi.advanceTimersByTimeAsync(1_001);
      await expect(pending).rejects.toThrow(/browser_extension_command_timeout/u);
      await letGraceLapse();
    }

    it('reports healthy until enough delivered commands go unanswered in a row', async () => {
      vi.useFakeTimers();
      const store = new BrowserExtensionCommandStore();

      // An idle channel nobody has asked to do anything is not broken.
      expect(store.describeDeliveryHealth(QUEUE)).toMatchObject({
        commandsAnswered: true,
        consecutiveUnanswered: 0,
      });

      await timeOutOneCommand(store);
      await timeOutOneCommand(store);
      // Two is a bad patch; it must not condemn the channel on its own.
      expect(store.describeDeliveryHealth(QUEUE)).toMatchObject({
        commandsAnswered: true,
        consecutiveUnanswered: 2,
      });

      await timeOutOneCommand(store);
      expect(store.describeDeliveryHealth(QUEUE)).toMatchObject({
        commandsAnswered: false,
        consecutiveUnanswered: 3,
        lastReason: 'browser_extension_command_timeout',
      });
    });

    it('counts an error the extension returned as answered, not as a timeout', async () => {
      vi.useFakeTimers();
      const store = new BrowserExtensionCommandStore();
      await timeOutOneCommand(store);
      await timeOutOneCommand(store);
      await timeOutOneCommand(store);
      expect(store.describeDeliveryHealth(QUEUE).commandsAnswered).toBe(false);

      const pending = store.sendCommand({ queueKey: QUEUE, command: 'snapshot', timeoutMs: 1_000 });
      pending.catch(() => undefined);
      const command = await store.pollCommand(QUEUE, { timeoutMs: 1 });
      // A refusal still proves the execution path is alive.
      store.resolveCommand({
        commandId: command!.id,
        ok: false,
        error: 'no_such_element',
        queueKey: QUEUE,
      } as never);
      await expect(pending).rejects.toThrow('no_such_element');

      expect(store.describeDeliveryHealth(QUEUE)).toMatchObject({
        commandsAnswered: true,
        consecutiveUnanswered: 0,
      });
    });

    it('counts the extension\'s OWN watchdog timeout as unanswered, not as a reply', async () => {
      vi.useFakeTimers();
      const store = new BrowserExtensionCommandStore();

      // The extension's runCommandWithWatchdog rejects with a bare
      // browser_extension_command_timeout when a command blows its budget. That
      // arrives as a normal command RESULT, so resolveCommand runs and the
      // coordinator's own execution timeout never fires. Treating it as a reply
      // is what kept a 9h outage on windows-pc reading as healthy.
      for (const error of [
        'browser_extension_command_timeout',
        'browser_extension_cdp_timeout:DOM.enable',
        'browser_extension_channel_down (node down)',
      ]) {
        const pending = store.sendCommand({ queueKey: QUEUE, command: 'snapshot', timeoutMs: 1_000 });
        pending.catch(() => undefined);
        const command = await store.pollCommand(QUEUE, { timeoutMs: 1 });
        store.resolveCommand({
          commandId: command!.id,
          ok: false,
          error,
          queueKey: QUEUE,
        } as never);
        await expect(pending).rejects.toThrow(error.split(' ')[0]!);
      }

      expect(store.describeDeliveryHealth(QUEUE)).toMatchObject({
        commandsAnswered: false,
        consecutiveUnanswered: 3,
        lastReason: 'browser_extension_channel_down (node down)',
      });

      // And a command that genuinely runs clears the verdict again.
      const ok = store.sendCommand({ queueKey: QUEUE, command: 'snapshot', timeoutMs: 1_000 });
      const okCommand = await store.pollCommand(QUEUE, { timeoutMs: 1 });
      store.resolveCommand({
        commandId: okCommand!.id,
        ok: true,
        result: { done: true },
        queueKey: QUEUE,
      } as never);
      await expect(ok).resolves.toEqual({ done: true });
      expect(store.describeDeliveryHealth(QUEUE)).toMatchObject({
        commandsAnswered: true,
        consecutiveUnanswered: 0,
      });
    });

    /** Like timeOutOneCommand, but keeps the command id so a late reply can be sent for it. */
    async function giveUpOnOneCommand(store: BrowserExtensionCommandStore): Promise<string> {
      const pending = store.sendCommand({ queueKey: QUEUE, command: 'snapshot', timeoutMs: 1_000 });
      pending.catch(() => undefined);
      const command = await store.pollCommand(QUEUE, { timeoutMs: 1 });
      await vi.advanceTimersByTimeAsync(1_001);
      await expect(pending).rejects.toThrow(/browser_extension_command_timeout/u);
      return command!.id;
    }

    it('does not call the computer unanswered while the expired commands may still be answered (pop-up open, 13 Dec 2026)', async () => {
      vi.useFakeTimers();
      const store = new BrowserExtensionCommandStore();
      const ids = [
        await giveUpOnOneCommand(store),
        await giveUpOnOneCommand(store),
        await giveUpOnOneCommand(store),
      ];
      // Three windows have expired, but the extension's replies were seen 3 to 6 seconds after that.
      expect(store.describeDeliveryHealth(QUEUE)).toMatchObject({ commandsAnswered: true, consecutiveUnanswered: 0 });

      for (const id of ids) {
        store.resolveCommand({
          commandId: id, ok: false, error: 'browser_dialog_open: this tab is showing a pop-up', queueKey: QUEUE,
        } as never);
      }
      await letGraceLapse();

      expect(store.describeDeliveryHealth(QUEUE)).toMatchObject({ commandsAnswered: true, consecutiveUnanswered: 0 });
    });

    it('still reports a computer that never answers once the grace period has passed', async () => {
      vi.useFakeTimers();
      const store = new BrowserExtensionCommandStore();
      await giveUpOnOneCommand(store);
      await giveUpOnOneCommand(store);
      await giveUpOnOneCommand(store);
      await letGraceLapse();

      expect(store.describeDeliveryHealth(QUEUE)).toMatchObject({ commandsAnswered: false, consecutiveUnanswered: 3 });
    });

    it('keeps three expired misses on record while more commands are still inside their grace period', async () => {
      vi.useFakeTimers();
      const store = new BrowserExtensionCommandStore();
      for (let miss = 0; miss < 3; miss += 1) await giveUpOnOneCommand(store);
      await letGraceLapse();
      expect(store.describeDeliveryHealth(QUEUE)).toMatchObject({ commandsAnswered: false, consecutiveUnanswered: 3 });

      // Three more commands go unanswered and no reply has come yet: the verdict must not go green.
      for (let miss = 0; miss < 3; miss += 1) await giveUpOnOneCommand(store);
      expect(store.describeDeliveryHealth(QUEUE)).toMatchObject({ commandsAnswered: false, consecutiveUnanswered: 3 });

      await letGraceLapse();
      expect(store.describeDeliveryHealth(QUEUE)).toMatchObject({ commandsAnswered: false });
    });

    it('never lets a burst of unanswered commands push the expired misses out of the record', async () => {
      vi.useFakeTimers();
      const store = new BrowserExtensionCommandStore();
      for (let miss = 0; miss < 3; miss += 1) await giveUpOnOneCommand(store);
      await letGraceLapse();
      expect(store.describeDeliveryHealth(QUEUE)).toMatchObject({ commandsAnswered: false, consecutiveUnanswered: 3 });

      // Hand out more than the former cap of 64 commands together. None is answered.
      const burst = Array.from({ length: 65 }, () =>
        store.sendCommand({ queueKey: QUEUE, command: 'snapshot', timeoutMs: 1_000 }));
      for (const pending of burst) pending.catch(() => undefined);
      for (let index = 0; index < burst.length; index += 1) {
        expect(await store.pollCommand(QUEUE, { timeoutMs: 1 })).not.toBeNull();
      }
      await vi.advanceTimersByTimeAsync(1_001);
      await Promise.allSettled(burst);

      // Only the original three have expired. The burst fills the settled window after grace.
      expect(store.describeDeliveryHealth(QUEUE)).toMatchObject({ commandsAnswered: false, consecutiveUnanswered: 3 });
      await letGraceLapse();
      expect(store.describeDeliveryHealth(QUEUE)).toMatchObject({ commandsAnswered: false, consecutiveUnanswered: 5 });
    });

    it('does not let a steady stream of unanswered commands keep the computer reading as answering', async () => {
      vi.useFakeTimers();
      const store = new BrowserExtensionCommandStore();
      const answered = store.sendCommand({ queueKey: QUEUE, command: 'snapshot', timeoutMs: 1_000 });
      const answeredCommand = await store.pollCommand(QUEUE, { timeoutMs: 1 });
      store.resolveCommand({ commandId: answeredCommand!.id, ok: true, result: {}, queueKey: QUEUE } as never);
      await answered;

      // A timeout every 100 ms for a minute. The first three settle at 15.1, 15.2 and 15.3 seconds.
      const readings: Array<{ commandsAnswered: boolean }> = [];
      for (let miss = 1; miss <= 600; miss += 1) {
        const pending = store.sendCommand({ queueKey: QUEUE, command: 'snapshot', timeoutMs: 100 });
        pending.catch(() => undefined);
        expect(await store.pollCommand(QUEUE, { timeoutMs: 1 })).not.toBeNull();
        await vi.advanceTimersByTimeAsync(100);
        if (miss % 150 === 0) readings.push(store.describeDeliveryHealth(QUEUE));
        if (miss === 153) {
          expect(store.describeDeliveryHealth(QUEUE)).toMatchObject({ commandsAnswered: false, consecutiveUnanswered: 3 });
        }
      }

      expect(readings.map((reading) => reading.commandsAnswered)).toEqual([true, false, false, false]);
    });

    it('counts the extension\'s own timeout replies at once, without waiting for the grace period', async () => {
      vi.useFakeTimers();
      const store = new BrowserExtensionCommandStore();
      const ids = [
        await giveUpOnOneCommand(store),
        await giveUpOnOneCommand(store),
        await giveUpOnOneCommand(store),
      ];
      for (const id of ids) {
        store.resolveCommand({
          commandId: id, ok: false, error: 'browser_extension_command_timeout', queueKey: QUEUE,
        } as never);
      }

      expect(store.describeDeliveryHealth(QUEUE)).toMatchObject({ commandsAnswered: false, consecutiveUnanswered: 3 });
    });

    it('lets one late reply redeem only its own command, not newer ones still without an answer', async () => {
      vi.useFakeTimers();
      const store = new BrowserExtensionCommandStore();
      const ids = [
        await giveUpOnOneCommand(store),
        await giveUpOnOneCommand(store),
        await giveUpOnOneCommand(store),
        await giveUpOnOneCommand(store),
      ];
      await letGraceLapse();
      expect(store.describeDeliveryHealth(QUEUE)).toMatchObject({ commandsAnswered: false, consecutiveUnanswered: 4 });

      store.resolveCommand({ commandId: ids[0]!, ok: true, result: {}, queueKey: QUEUE } as never);

      expect(store.describeDeliveryHealth(QUEUE)).toMatchObject({ commandsAnswered: false, consecutiveUnanswered: 3 });
    });

    it('does not let a late reply to an older, longer command end the run of newer misses', async () => {
      vi.useFakeTimers();
      const store = new BrowserExtensionCommandStore();
      const long = store.sendCommand({ queueKey: QUEUE, command: 'snapshot', timeoutMs: 30_000 });
      long.catch(() => undefined);
      const longCommand = await store.pollCommand(QUEUE, { timeoutMs: 1 });
      for (let miss = 0; miss < 3; miss += 1) await giveUpOnOneCommand(store);
      await letGraceLapse();
      expect(store.describeDeliveryHealth(QUEUE)).toMatchObject({ commandsAnswered: false, consecutiveUnanswered: 3 });

      // The older command times out only now, after the three newer ones, and then its reply turns up.
      await vi.advanceTimersByTimeAsync(30_000);
      await expect(long).rejects.toThrow(/browser_extension_command_timeout/u);
      store.resolveCommand({ commandId: longCommand!.id, ok: true, result: {}, queueKey: QUEUE } as never);

      expect(store.describeDeliveryHealth(QUEUE)).toMatchObject({ commandsAnswered: false, consecutiveUnanswered: 3 });
    });

    it('keeps the computer unanswered when the late replies are the extension\'s own watchdog timeouts, or never come', async () => {
      vi.useFakeTimers();
      const store = new BrowserExtensionCommandStore();
      const ids = [
        await giveUpOnOneCommand(store),
        await giveUpOnOneCommand(store),
        await giveUpOnOneCommand(store),
      ];
      await letGraceLapse();

      store.resolveCommand({
        commandId: ids[0]!, ok: false, error: 'browser_extension_command_timeout', queueKey: QUEUE,
      } as never);
      // A reply for a command this store never gave up on proves nothing.
      store.resolveCommand({
        commandId: '00000000-0000-4000-8000-000000000000', ok: true, result: {}, queueKey: QUEUE,
      } as never);

      expect(store.describeDeliveryHealth(QUEUE)).toMatchObject({ commandsAnswered: false, consecutiveUnanswered: 3 });
    });

    it('ignores a late reply that arrives after a disconnect cleared the channel, or long after the command expired', async () => {
      vi.useFakeTimers();
      const store = new BrowserExtensionCommandStore();
      const stale = await giveUpOnOneCommand(store);
      store.clearDeliveryHealth(QUEUE);
      await giveUpOnOneCommand(store);
      await giveUpOnOneCommand(store);
      const old = await giveUpOnOneCommand(store);
      await vi.advanceTimersByTimeAsync(121_000);

      store.resolveCommand({ commandId: stale, ok: true, result: {}, queueKey: QUEUE } as never);
      store.resolveCommand({ commandId: old, ok: true, result: {}, queueKey: QUEUE } as never);

      expect(store.describeDeliveryHealth(QUEUE)).toMatchObject({ commandsAnswered: false, consecutiveUnanswered: 3 });
    });

    it('clears the history explicitly and when the queue is rejected', async () => {
      vi.useFakeTimers();
      const store = new BrowserExtensionCommandStore();
      await timeOutOneCommand(store);
      await timeOutOneCommand(store);
      await timeOutOneCommand(store);
      expect(store.describeDeliveryHealth(QUEUE).commandsAnswered).toBe(false);

      store.clearDeliveryHealth(QUEUE);
      expect(store.describeDeliveryHealth(QUEUE)).toMatchObject({
        commandsAnswered: true,
        consecutiveUnanswered: 0,
      });

      await timeOutOneCommand(store);
      await timeOutOneCommand(store);
      await timeOutOneCommand(store);
      expect(store.describeDeliveryHealth(QUEUE).commandsAnswered).toBe(false);

      // The channel that reconnects is a different one; it inherits no verdict.
      store.rejectQueue(QUEUE, 'node_disconnected');
      expect(store.describeDeliveryHealth(QUEUE)).toMatchObject({
        commandsAnswered: true,
        consecutiveUnanswered: 0,
      });
    });
  });
});

describe('BrowserExtensionCommandStore with several Chrome profiles on one queue', () => {
  const PROFILE_A = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';
  const PROFILE_B = 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb';
  const QUEUE = 'node:windows-pc';

  afterEach(() => {
    vi.useRealTimers();
  });

  function tabTarget(tabId: number, extensionInstanceId?: string) {
    return {
      profileId: `existing-tab:n.windows-pc:${tabId}`,
      targetId: `existing-tab:n.windows-pc:${tabId}:target`,
      tabId,
      windowId: 7,
      ...(extensionInstanceId ? { extensionInstanceId } : {}),
    };
  }

  it('hands a command for one profile\'s tab only to that profile\'s poll', async () => {
    // Regression: the queue used to give any command to whichever profile
    // polled first, so profile B ran (and failed) clicks meant for profile A.
    const store = new BrowserExtensionCommandStore();
    const pollB = store.pollCommand(QUEUE, { timeoutMs: 50, extensionInstanceId: PROFILE_B });
    const sent = store.sendCommand({
      queueKey: QUEUE,
      command: 'click',
      target: tabTarget(11, PROFILE_A),
      timeoutMs: 1_000,
    });

    expect(await pollB).toBeNull();
    const commandForA = await store.pollCommand(QUEUE, { timeoutMs: 50, extensionInstanceId: PROFILE_A });
    expect(commandForA?.target).toMatchObject({ tabId: 11, extensionInstanceId: PROFILE_A });

    store.resolveCommand({ queueKey: QUEUE, commandId: commandForA!.id, ok: true, result: 'clicked' });
    await expect(sent).resolves.toBe('clicked');
  });

  it('does not let a command waiting for one profile hold up the other profile\'s commands', async () => {
    const store = new BrowserExtensionCommandStore();
    const forA = store.sendCommand({ queueKey: QUEUE, command: 'click', target: tabTarget(11, PROFILE_A), timeoutMs: 1_000 });
    const forB = store.sendCommand({ queueKey: QUEUE, command: 'click', target: tabTarget(22, PROFILE_B), timeoutMs: 1_000 });

    const commandForB = await store.pollCommand(QUEUE, { timeoutMs: 50, extensionInstanceId: PROFILE_B });
    expect(commandForB?.target?.tabId).toBe(22);
    expect(store.describeQueue(QUEUE).queuedCount).toBe(1);

    const commandForA = await store.pollCommand(QUEUE, { timeoutMs: 50, extensionInstanceId: PROFILE_A });
    expect(commandForA?.target?.tabId).toBe(11);
    store.resolveCommand({ queueKey: QUEUE, commandId: commandForA!.id, ok: true });
    store.resolveCommand({ queueKey: QUEUE, commandId: commandForB!.id, ok: true });
    await Promise.all([forA, forB]);
  });

  it('refuses a command through its own profile\'s incompatible poll, never another profile\'s', async () => {
    const store = new BrowserExtensionCommandStore();
    // Profile B runs an extension too old for browser commands.
    const pollB = store.pollCommand(QUEUE, {
      timeoutMs: 50,
      extensionInstanceId: PROFILE_B,
      allowBrowserCommands: false,
      denyBrowserCommandsReason: 'browser_extension_runtime_incompatible',
    });
    const forA = store.sendCommand({ queueKey: QUEUE, command: 'click', target: tabTarget(11, PROFILE_A), timeoutMs: 1_000 });
    const forB = store.sendCommand({ queueKey: QUEUE, command: 'click', target: tabTarget(22, PROFILE_B), timeoutMs: 1_000 });

    await expect(forB).rejects.toThrow('browser_extension_runtime_incompatible');
    expect(await pollB).toBeNull();
    const commandForA = await store.pollCommand(QUEUE, { timeoutMs: 50, extensionInstanceId: PROFILE_A });
    expect(commandForA?.target?.tabId).toBe(11);
    store.resolveCommand({ queueKey: QUEUE, commandId: commandForA!.id, ok: true });
    await forA;
  });

  it('holds an unbound command for a working profile rather than refusing it through an outdated one', async () => {
    const store = new BrowserExtensionCommandStore();
    // Profile A polled moments ago and could take commands; it is between polls now.
    await store.pollCommand(QUEUE, { timeoutMs: 0, extensionInstanceId: PROFILE_A });
    const pollB = store.pollCommand(QUEUE, {
      timeoutMs: 50,
      extensionInstanceId: PROFILE_B,
      allowBrowserCommands: false,
      denyBrowserCommandsReason: 'browser_extension_runtime_incompatible',
    });
    const opened = store.sendCommand({
      queueKey: QUEUE,
      command: 'open_tab',
      payload: { url: 'https://example.test/' },
      timeoutMs: 1_000,
    });

    expect(await pollB).toBeNull();
    const command = await store.pollCommand(QUEUE, { timeoutMs: 50, extensionInstanceId: PROFILE_A });
    expect(command?.command).toBe('open_tab');
    store.resolveCommand({ queueKey: QUEUE, commandId: command!.id, ok: true, result: 'opened' });
    await expect(opened).resolves.toBe('opened');
  });

  it('still refuses an unbound command when no profile on the machine can take it', async () => {
    const store = new BrowserExtensionCommandStore();
    void store.pollCommand(QUEUE, {
      timeoutMs: 50,
      extensionInstanceId: PROFILE_B,
      allowBrowserCommands: false,
      denyBrowserCommandsReason: 'browser_extension_runtime_incompatible',
    });

    await expect(store.sendCommand({
      queueKey: QUEUE,
      command: 'open_tab',
      payload: { url: 'https://example.test/' },
      timeoutMs: 1_000,
    })).rejects.toThrow('browser_extension_runtime_incompatible');
  });

  it('serialises remote hand-offs across profiles without losing either command', async () => {
    const store = new BrowserExtensionCommandStore();
    const pollA = store.pollCommand(QUEUE, { timeoutMs: 50, extensionInstanceId: PROFILE_A, deferHandoffConfirmation: true });
    const pollB = store.pollCommand(QUEUE, { timeoutMs: 1_000, extensionInstanceId: PROFILE_B, deferHandoffConfirmation: true });
    const forA = store.sendCommand({ queueKey: QUEUE, command: 'click', target: tabTarget(11, PROFILE_A), timeoutMs: 1_000 });
    const forB = store.sendCommand({ queueKey: QUEUE, command: 'click', target: tabTarget(22, PROFILE_B), timeoutMs: 1_000 });

    const commandForA = await pollA;
    expect(commandForA?.target?.tabId).toBe(11);
    // B's command waits while A's hand-off is unconfirmed, then goes to B.
    expect(store.describeQueue(QUEUE).queuedCount).toBe(1);
    expect(store.confirmCommandHandoff(QUEUE, commandForA!.id)).toBe(true);
    const commandForB = await pollB;
    expect(commandForB?.target?.tabId).toBe(22);

    store.resolveCommand({ queueKey: QUEUE, commandId: commandForA!.id, ok: true });
    store.confirmCommandHandoff(QUEUE, commandForB!.id);
    store.resolveCommand({ queueKey: QUEUE, commandId: commandForB!.id, ok: true });
    await Promise.all([forA, forB]);
  });

  it('never hands a credential write for one profile to another profile\'s trusted poll', async () => {
    const store = new BrowserExtensionCommandStore();
    const pollTrustedB = store.pollCommand(QUEUE, {
      timeoutMs: 50,
      extensionInstanceId: PROFILE_B,
      allowSecureCredentialCommands: true,
    });
    const pollOutdatedA = store.pollCommand(QUEUE, {
      timeoutMs: 50,
      extensionInstanceId: PROFILE_A,
      allowSecureCredentialCommands: false,
    });
    const write = store.sendCommand({
      queueKey: QUEUE,
      command: 'type',
      target: tabTarget(11, PROFILE_A),
      payload: { selector: '#password', credentialOrigin: 'https://example.test', credentialProtection: 'password' },
      timeoutMs: 1_000,
    });

    await expect(write).rejects.toThrow('shared_tab_secure_credential_fill_unavailable');
    expect(await pollOutdatedA).toBeNull();
    expect(await pollTrustedB).toBeNull();
  });

  it('keeps a requeued command bound to its profile', async () => {
    const store = new BrowserExtensionCommandStore();
    const forA = store.sendCommand({ queueKey: QUEUE, command: 'click', target: tabTarget(11, PROFILE_A), timeoutMs: 1_000 });
    const first = await store.pollCommand(QUEUE, { timeoutMs: 50, extensionInstanceId: PROFILE_A, deferHandoffConfirmation: true });
    // The poll reply never reached the extension: safe to hand out again.
    expect(store.requeueUndeliveredCommand(QUEUE, first!.id)).toBe(true);

    expect(await store.pollCommand(QUEUE, { timeoutMs: 50, extensionInstanceId: PROFILE_B })).toBeNull();
    const again = await store.pollCommand(QUEUE, { timeoutMs: 50, extensionInstanceId: PROFILE_A });
    expect(again?.id).toBe(first!.id);
    store.resolveCommand({ queueKey: QUEUE, commandId: again!.id, ok: true });
    await forA;
  });

  it('keeps unanswered-command history per profile', async () => {
    const store = new BrowserExtensionCommandStore();
    // Profile B's service worker polls but only ever times out.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const sent = store.sendCommand({ queueKey: QUEUE, command: 'click', target: tabTarget(22, PROFILE_B), timeoutMs: 1_000 });
      const command = await store.pollCommand(QUEUE, { timeoutMs: 50, extensionInstanceId: PROFILE_B });
      store.resolveCommand({ queueKey: QUEUE, commandId: command!.id, ok: false, error: 'browser_extension_command_timeout' });
      await expect(sent).rejects.toThrow();
    }

    expect(store.describeDeliveryHealth(QUEUE, PROFILE_B).commandsAnswered).toBe(false);
    expect(store.describeDeliveryHealth(QUEUE, PROFILE_A).commandsAnswered).toBe(true);
    // Only B has history, so the machine as a whole reads unanswered...
    expect(store.describeDeliveryHealth(QUEUE).commandsAnswered).toBe(false);

    const sent = store.sendCommand({ queueKey: QUEUE, command: 'click', target: tabTarget(11, PROFILE_A), timeoutMs: 1_000 });
    const command = await store.pollCommand(QUEUE, { timeoutMs: 50, extensionInstanceId: PROFILE_A });
    store.resolveCommand({ queueKey: QUEUE, commandId: command!.id, ok: true });
    await sent;
    // ...until a profile answers.
    expect(store.describeDeliveryHealth(QUEUE).commandsAnswered).toBe(true);
  });

  it('charges a wedged profile\'s own execution timeouts to that profile only', async () => {
    vi.useFakeTimers();
    const store = new BrowserExtensionCommandStore();
    // Profile B polls but never replies, so the coordinator's own timer fires.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const sent = store.sendCommand({ queueKey: QUEUE, command: 'click', target: tabTarget(22, PROFILE_B), timeoutMs: 1_000 });
      sent.catch(() => undefined);
      await store.pollCommand(QUEUE, { timeoutMs: 1, extensionInstanceId: PROFILE_B });
      await vi.advanceTimersByTimeAsync(1_001);
      await expect(sent).rejects.toThrow(/browser_extension_command_timeout/u);
    }
    await vi.advanceTimersByTimeAsync(BROWSER_GIVEN_UP_GRACE_MS + 1);

    expect(store.describeDeliveryHealth(QUEUE, PROFILE_B).commandsAnswered).toBe(false);
    expect(store.describeDeliveryHealth(QUEUE, PROFILE_A).commandsAnswered).toBe(true);
  });

  it('charges a profile\'s missing receipts to that profile only', async () => {
    vi.useFakeTimers();
    const store = new BrowserExtensionCommandStore();
    // One acknowledged command makes the queue receipt-enforcing.
    const first = store.sendCommand({ queueKey: QUEUE, command: 'click', target: tabTarget(22, PROFILE_B), timeoutMs: 30_000 });
    const firstCommand = await store.pollCommand(QUEUE, { timeoutMs: 1, extensionInstanceId: PROFILE_B });
    store.markReceived(QUEUE, firstCommand!.id);
    store.resolveCommand({ queueKey: QUEUE, commandId: firstCommand!.id, ok: true });
    await first;

    for (let attempt = 0; attempt < 3; attempt += 1) {
      const sent = store.sendCommand({ queueKey: QUEUE, command: 'click', target: tabTarget(22, PROFILE_B), timeoutMs: 30_000 });
      sent.catch(() => undefined);
      await store.pollCommand(QUEUE, { timeoutMs: 1, extensionInstanceId: PROFILE_B });
      await vi.advanceTimersByTimeAsync(BROWSER_EXTENSION_RECEIPT_WINDOW_MS + 1);
      await expect(sent).rejects.toThrow('browser_extension_command_receipt_missing');
    }
    await vi.advanceTimersByTimeAsync(BROWSER_GIVEN_UP_GRACE_MS + 1);

    expect(store.describeDeliveryHealth(QUEUE, PROFILE_B).commandsAnswered).toBe(false);
    expect(store.describeDeliveryHealth(QUEUE, PROFILE_A).commandsAnswered).toBe(true);
  });

  it('gives an unbound command to any profile and reports which one took it', async () => {
    const store = new BrowserExtensionCommandStore();
    const onDelivered = vi.fn();
    const opened = store.sendCommand({
      queueKey: QUEUE,
      command: 'open_tab',
      payload: { url: 'https://example.test/' },
      timeoutMs: 1_000,
      onDelivered,
    });

    const command = await store.pollCommand(QUEUE, { timeoutMs: 50, extensionInstanceId: PROFILE_B });
    expect(command?.command).toBe('open_tab');
    expect(onDelivered).toHaveBeenCalledWith({ extensionInstanceId: PROFILE_B });
    store.resolveCommand({ queueKey: QUEUE, commandId: command!.id, ok: true });
    await opened;
  });

  it('a bound command waits for its own profile and then fails as not delivered', async () => {
    vi.useFakeTimers();
    const store = new BrowserExtensionCommandStore();
    void store.pollCommand(QUEUE, { timeoutMs: 25_000, extensionInstanceId: PROFILE_B });
    const forA = store.sendCommand({ queueKey: QUEUE, command: 'click', target: tabTarget(11, PROFILE_A), timeoutMs: 1_000 });
    const assertion = expect(forA).rejects.toThrow('browser_extension_command_not_delivered');

    await vi.advanceTimersByTimeAsync(1_001);
    await assertion;
    expect(store.describeQueue(QUEUE)).toMatchObject({ queuedCount: 0, waitingPollerCount: 1 });
  });

  it('lists the profiles that polled recently and forgets them on queue rejection', async () => {
    vi.useFakeTimers();
    const store = new BrowserExtensionCommandStore();
    // A poll is recorded when it arrives; whether it ends empty does not matter.
    void store.pollCommand(QUEUE, { timeoutMs: 0, extensionInstanceId: PROFILE_A });
    await vi.advanceTimersByTimeAsync(20_000);
    void store.pollCommand(QUEUE, { timeoutMs: 0, extensionInstanceId: PROFILE_B });
    void store.pollCommand(QUEUE, { timeoutMs: 0 });

    expect(store.listRecentExtensionInstances(QUEUE).sort()).toEqual([PROFILE_A, PROFILE_B]);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(store.listRecentExtensionInstances(QUEUE)).toEqual([PROFILE_B]);

    store.rejectQueue(QUEUE, 'node disconnected');
    expect(store.listRecentExtensionInstances(QUEUE)).toEqual([]);
  });

  it('lists only profiles able to take a browser command when asked for command-ready ones', async () => {
    const store = new BrowserExtensionCommandStore();
    void store.pollCommand(QUEUE, { timeoutMs: 0, extensionInstanceId: PROFILE_A, allowBrowserCommands: false });
    void store.pollCommand(QUEUE, { timeoutMs: 0, extensionInstanceId: PROFILE_B });

    expect(store.listRecentExtensionInstances(QUEUE).sort()).toEqual([PROFILE_A, PROFILE_B]);
    expect(store.listRecentExtensionInstances(QUEUE, true)).toEqual([PROFILE_B]);
  });

  it('counts a profile running a command as command-ready, though it does not poll meanwhile', async () => {
    vi.useFakeTimers();
    const store = new BrowserExtensionCommandStore();
    const running = store.sendCommand({
      queueKey: QUEUE,
      command: 'wait_for',
      target: tabTarget(11, PROFILE_A),
      timeoutMs: 120_000,
    });
    const command = await store.pollCommand(QUEUE, { timeoutMs: 0, extensionInstanceId: PROFILE_A });
    await vi.advanceTimersByTimeAsync(45_000);

    expect(store.listRecentExtensionInstances(QUEUE, true)).toEqual([PROFILE_A]);
    // Profile-wide fan-outs (inventory refresh) still go only to profiles polling now.
    expect(store.listRecentExtensionInstances(QUEUE)).toEqual([]);

    store.resolveCommand({ queueKey: QUEUE, commandId: command!.id, ok: true, result: {} });
    await running;
    expect(store.listRecentExtensionInstances(QUEUE, true)).toEqual([]);
  });

  it('sends a profile-wide command once per recent profile', async () => {
    const store = new BrowserExtensionCommandStore();
    await store.pollCommand(QUEUE, { timeoutMs: 0, extensionInstanceId: PROFILE_A });
    await store.pollCommand(QUEUE, { timeoutMs: 0, extensionInstanceId: PROFILE_B });

    const fanOut = sendCommandToEachExtensionInstance(store, {
      queueKey: QUEUE,
      command: 'report_inventory',
      timeoutMs: 1_000,
    });
    const first = await store.pollCommand(QUEUE, { timeoutMs: 50, extensionInstanceId: PROFILE_A });
    const second = await store.pollCommand(QUEUE, { timeoutMs: 50, extensionInstanceId: PROFILE_B });
    expect(first?.target?.extensionInstanceId).toBe(PROFILE_A);
    expect(second?.target?.extensionInstanceId).toBe(PROFILE_B);
    store.resolveCommand({ queueKey: QUEUE, commandId: first!.id, ok: true });
    store.resolveCommand({ queueKey: QUEUE, commandId: second!.id, ok: true });

    const settled = await fanOut;
    expect(settled.map((outcome) => outcome.status)).toEqual(['fulfilled', 'fulfilled']);
  });

  it('sends a profile-wide command once, unbound, when only one profile is known', async () => {
    const send = vi.fn(async () => 'ok');
    const settled = await sendCommandToEachExtensionInstance(
      { sendCommand: send, listRecentExtensionInstances: () => [PROFILE_A] },
      { queueKey: QUEUE, command: 'report_inventory', timeoutMs: 1_000 },
    );

    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith({ queueKey: QUEUE, command: 'report_inventory', timeoutMs: 1_000 });
    expect(settled).toEqual([{ status: 'fulfilled', value: 'ok' }]);
  });
});
