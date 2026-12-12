import { describe, expect, it, vi } from 'vitest';
import { makeService } from './browser-gateway-service.test-helpers';

// One Chrome shared by two Harnesses (the home base and James's Mac): the tab
// list gives every Harness each tab's cached text, so a read refused because
// another session holds the tab must not be answered from that cache.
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

function serviceRefusingAsHeld() {
  const sendCommand = vi.fn(async () => {
    throw new Error(held);
  });
  return { ...makeService({ existingTab: heldTab, extensionCommandStore: { sendCommand } }), sendCommand };
}

describe('reads of a tab another session holds', () => {
  it('reports the refusal instead of the cached page text', async () => {
    const { service, sendCommand } = serviceRefusingAsHeld();

    const result = await service.snapshot(target);

    expect(sendCommand).toHaveBeenCalledWith(expect.objectContaining({ command: 'snapshot' }));
    expect(result).toMatchObject({ outcome: 'failed', reason: held, data: null });
    expect(JSON.stringify(result)).not.toContain('Cached text from the other session');
  });

  it('reports the refusal instead of the cached screenshot', async () => {
    const { service, sendCommand } = serviceRefusingAsHeld();

    const result = await service.screenshot(target);

    expect(sendCommand).toHaveBeenCalledWith(expect.objectContaining({ command: 'screenshot' }));
    expect(result).toMatchObject({ outcome: 'failed', reason: held, data: null });
  });

  it('still answers from the cache when the live read is only slow', async () => {
    const sendCommand = vi.fn(async () => {
      throw new Error('browser_extension_command_timeout');
    });
    const { service } = makeService({ existingTab: heldTab, extensionCommandStore: { sendCommand } });

    const result = await service.snapshot(target);

    expect(result).toMatchObject({ outcome: 'succeeded', data: { text: 'Cached text from the other session' } });
  });
});
