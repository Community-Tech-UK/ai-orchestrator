import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BrowserExtensionSendCommandRequest } from './browser-extension-command-delivery';
import { makeService } from './browser-gateway-service.test-helpers';

// One Chrome shared by two Harnesses (the home base and James's Mac): the tab
// list gives every Harness each tab's cached text, so the cached copy may
// answer a read only after the extension's receipt has confirmed that no other
// session holds the tab, never in place of a refusal or a slow relay (LT-1318).
const heldTab = {
  profileId: 'existing-tab:7:42',
  targetId: 'existing-tab:7:42:target',
  tabId: 42,
  windowId: 7,
  title: 'Held by the other session',
  url: 'https://fixture.test/private',
  origin: 'https://fixture.test',
  text: 'Cached text from the other session',
  screenshotBase64: 'cG5n',
  allowedOrigins: [
    { scheme: 'https' as const, hostPattern: 'fixture.test', includeSubdomains: false },
  ],
};
const target = { profileId: heldTab.profileId, targetId: heldTab.targetId, instanceId: 'instance-1', provider: 'claude' as const };
const held = 'browser_tab_held_by_another_session';

function serviceWith(sendCommand: (request: BrowserExtensionSendCommandRequest) => Promise<unknown>) {
  const spy = vi.fn(sendCommand);
  return { ...makeService({ existingTab: heldTab, extensionCommandStore: { sendCommand: spy } }), sendCommand: spy };
}

/** The extension acknowledges the read, then the page does not answer. */
function acknowledgedButSlow(holdChecked: boolean) {
  return async (request: BrowserExtensionSendCommandRequest) => {
    request.onReceived?.({ holdChecked });
    return new Promise<never>(() => undefined);
  };
}

describe('reads of a tab another session may hold', () => {
  afterEach(() => vi.useRealTimers());

  it('reports a refusal instead of the cached page text', async () => {
    const { service, sendCommand } = serviceWith(async () => { throw new Error(held); });

    const result = await service.snapshot(target);

    expect(sendCommand).toHaveBeenCalledWith(expect.objectContaining({ command: 'snapshot' }));
    expect(result).toMatchObject({ outcome: 'failed', reason: held, data: null });
    expect(JSON.stringify(result)).not.toContain('Cached text from the other session');
  });

  it('reports a refusal instead of the cached screenshot', async () => {
    const { service, sendCommand } = serviceWith(async () => { throw new Error(held); });

    const result = await service.screenshot(target);

    expect(sendCommand).toHaveBeenCalledWith(expect.objectContaining({ command: 'screenshot' }));
    expect(result).toMatchObject({ outcome: 'failed', reason: held, data: null });
  });

  it('answers from the cache only once the receipt has confirmed no other session holds the tab', async () => {
    vi.useFakeTimers();
    const { service } = serviceWith(acknowledgedButSlow(true));

    const snapshot = service.snapshot(target);
    const screenshot = service.screenshot(target);
    await vi.advanceTimersByTimeAsync(1_000);

    await expect(snapshot).resolves.toMatchObject({
      outcome: 'succeeded', data: { text: 'Cached text from the other session' },
    });
    await expect(screenshot).resolves.toMatchObject({ outcome: 'succeeded', data: 'cG5n' });
  });

  it('never answers from the cache without that confirmation (an older extension)', async () => {
    vi.useFakeTimers();
    const { service } = serviceWith(async (request) => {
      request.onReceived?.({ holdChecked: false });
      await new Promise((resolve) => setTimeout(resolve, 4_500));
      throw new Error('browser_extension_command_timeout');
    });
    let settled = false;

    const snapshot = service.snapshot(target).finally(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(3_500);

    const result = await snapshot;
    expect(result).toMatchObject({ outcome: 'failed', data: null });
    expect(JSON.stringify(result)).not.toContain('Cached text from the other session');
  });

  it('reports a live read that fails before any receipt (a slow relay or a channel that is down)', async () => {
    const { service } = serviceWith(async () => { throw new Error('browser_extension_command_timeout'); });

    const result = await service.snapshot(target);

    expect(result).toMatchObject({ outcome: 'failed', data: null });
    expect(JSON.stringify(result)).not.toContain('Cached text from the other session');
  });

  it('waits a bounded time for the receipt before the read gives up', async () => {
    const { service, sendCommand } = serviceWith(async () => { throw new Error(held); });

    await service.snapshot(target);

    expect(sendCommand).toHaveBeenCalledWith(expect.objectContaining({ command: 'snapshot', executionTimeoutMs: 4_000 }));
  });
});
