import { describe, expect, it, vi } from 'vitest';
import { makeService } from './browser-gateway-service.test-helpers';

vi.mock('../logging/logger', () => ({
  getLogger: () => ({ debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() }),
}));

const SITE = 'https://portal.example.test';
const BLOCKED_READ = 'browser_secret_observation_blocked_for_tainted_origin: command not run. '
  + 'Secret protection is active because a saved secret was entered on this site and is still in the page. '
  + 'If it stays, call browser.recover_secret_observation for this tab to ask the user in Harness to restore access.';

function tab(tabId: number, protectedTab = true) {
  const profileId = `existing-tab:8:${tabId}`;
  // A tab that is not protected is James's own, on an unrelated site.
  const origin = protectedTab ? SITE : 'https://james.example.test';
  return {
    profileId, targetId: `${profileId}:target`, tabId, windowId: 8,
    url: origin, origin,
    title: protectedTab ? 'Secret-filled tab' : 'Home',
    ...(protectedTab ? { inspectionState: 'secret_tainted' as const } : {}),
    allowedOrigins: [{ scheme: 'https' as const, hostPattern: new URL(origin).hostname, includeSubdomains: false }],
    attachedAt: 1, updatedAt: 1,
  };
}

/** A gateway whose Chrome opens the tabs it is asked to, and whose tab store lists what the test says is open. */
function gateway() {
  const open: ReturnType<typeof tab>[] = [];
  let nextTabId = 40;
  const sendCommand = vi.fn(async (request: { command: string; payload?: { url?: string } }) => {
    if (request.command === 'open_tab') {
      nextTabId += 1;
      return { tab: { tabId: nextTabId, windowId: 8, title: 'Sign in', url: request.payload?.url ?? SITE } };
    }
    if (request.command === 'snapshot') throw new Error(BLOCKED_READ);
    return { closed: true };
  });
  const made = makeService({ profile: null, profiles: [], extensionCommandStore: { sendCommand } });
  made.extensionTabStore.listTabs.mockImplementation(() => open as never);
  made.extensionTabStore.getTab.mockImplementation(((profileId: string, targetId: string) =>
    open.find((candidate) => candidate.profileId === profileId && candidate.targetId === targetId) ?? null) as never);
  const openAs = async (instanceId: string) => {
    const opened = await made.service.findOrOpen({ instanceId, provider: 'copilot', url: `${SITE}/` });
    // Chrome has since reported the tab as protected.
    open.push(tab(nextTabId));
    return opened.data!.id;
  };
  open.push(tab(99, false)); // a tab James opened keeps the window from being down to its last tab
  return { ...made, sendCommand, open, openAs };
}

describe('attaching a tab inventory', () => {
  it('drops the tabs Chrome has closed once the last tab of the inventory is attached, even if that attach is refused', async () => {
    const { service, extensionTabStore } = makeService({});
    const inventory = { tabs: [{ windowId: 1, tabId: 9 }], attached: [{ windowId: 1, tabId: 9 }] };

    await service.attachExistingTab({
      tabId: 9, windowId: 1, url: 'https://portal.example.test/', nodeId: 'node-1', extensionInstanceId: 'profilea0001', inventory,
    });
    extensionTabStore.attachTab.mockImplementationOnce(() => { throw new Error('existing_tab_origin_not_allowed:test'); });
    const refused = await service.attachExistingTab({
      tabId: 9, windowId: 1, url: 'https://portal.example.test/', nodeId: 'node-1', extensionInstanceId: 'profilea0001', inventory,
    });

    expect(refused).toMatchObject({ decision: 'denied' });
    expect(extensionTabStore.reconcileInventory).toHaveBeenCalledTimes(2);
    expect(extensionTabStore.reconcileInventory).toHaveBeenCalledWith({
      nodeId: 'node-1', extensionInstanceId: 'profilea0001', tabs: inventory.tabs, attached: inventory.attached,
    });
    // The tab store is never handed the list as if it were part of the tab.
    expect(JSON.stringify(extensionTabStore.attachTab.mock.calls)).not.toContain('inventory');
  });

  it('drops every tab of the Chrome profile when the extension reports that no web tab is open', () => {
    const { service, extensionTabStore } = makeService({});
    extensionTabStore.reconcileInventory.mockReturnValueOnce(1);

    expect(service.reconcileEmptyTabInventory({ nodeId: 'node-1', extensionInstanceId: 'profilea0001' })).toEqual({ pruned: 1 });
    expect(extensionTabStore.reconcileInventory).toHaveBeenCalledWith({
      nodeId: 'node-1', extensionInstanceId: 'profilea0001', tabs: [], attached: [],
    });
  });

  it('does nothing about closed tabs for a single tab report', async () => {
    const { service, extensionTabStore } = makeService({});

    await service.attachExistingTab({ tabId: 9, windowId: 1, url: 'https://portal.example.test/' });

    expect(extensionTabStore.reconcileInventory).not.toHaveBeenCalled();
  });
});

describe('stale protected tabs through the gateway', () => {
  it('closes the protected tabs a session opened when that session ends, and no other session\'s', async () => {
    const g = gateway();
    const mine = await g.openAs('session-a');
    const theirs = await g.openAs('session-b');

    await g.service.closeEndedSessionTabs('session-a');

    const closes = g.sendCommand.mock.calls.filter(([request]) => request.command === 'close_tab');
    expect(closes).toHaveLength(1);
    expect(closes[0][0]).toMatchObject({ target: { targetId: mine } });
    expect(JSON.stringify(closes)).not.toContain(theirs);
  });

  it('closes nothing for a session that opened no tab, however many protected tabs are open', async () => {
    const g = gateway();
    await g.openAs('session-a');
    g.open.push(tab(98)); // protected, but James opened it

    await g.service.closeEndedSessionTabs('session-without-tabs');

    expect(g.sendCommand.mock.calls.filter(([request]) => request.command === 'close_tab')).toHaveLength(0);
  });

  it('names the other agent-opened protected tabs of the site in a refused read, ahead of asking the user', async () => {
    const g = gateway();
    const stale = await g.openAs('session-old');
    const reading = await g.openAs('session-a');

    const result = await g.service.snapshot({
      instanceId: 'session-a', provider: 'copilot', profileId: reading.replace(':target', ''), targetId: reading, requireLive: true,
    });

    expect(result.outcome).toBe('failed');
    expect(result.reason).toContain(stale);
    expect(result.reason).not.toContain(`${reading},`);
    expect(result.reason!.indexOf('Close these with browser.close_tab')).toBeLessThan(result.reason!.indexOf('browser.recover_secret_observation'));
  });

  it('leaves the refused read as the extension worded it when no other agent-opened tab holds the lock', async () => {
    const g = gateway();
    g.open.push(tab(98)); // protected, but James opened it
    const reading = await g.openAs('session-a');

    const result = await g.service.snapshot({
      instanceId: 'session-a', provider: 'copilot', profileId: reading.replace(':target', ''), targetId: reading, requireLive: true,
    });

    expect(result.reason).toContain('If it stays, call browser.recover_secret_observation');
    expect(result.reason).not.toContain('Close these with browser.close_tab');
  });
});
