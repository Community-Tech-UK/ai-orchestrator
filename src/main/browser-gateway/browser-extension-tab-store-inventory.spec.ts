import { describe, expect, it, vi } from 'vitest';
import { BrowserTargetRegistry } from './browser-target-registry';
import {
  BrowserExtensionTabStore,
  INVENTORY_PRUNE_GRACE_MS,
} from './browser-extension-tab-store';

const PROFILE_A = 'profilea0001';
const PROFILE_B = 'profileb0002';

function harness() {
  const targetRegistry = new BrowserTargetRegistry();
  const events = { record: vi.fn() };
  let now = 1_000_000;
  const store = new BrowserExtensionTabStore({ targetRegistry, reliabilityEvents: events, now: () => now });
  return {
    store,
    targetRegistry,
    events,
    advance: (ms: number) => { now += ms; },
    attach: (tabId: number, options: { nodeId?: string; extensionInstanceId?: string; protectedTab?: boolean; windowId?: number } = {}) =>
      store.attachTab({
        tabId,
        windowId: options.windowId ?? 1,
        // A protected tab reports only its site, never a page of it.
        url: options.protectedTab ? 'https://portal.example.test' : `https://portal.example.test/page-${tabId}`,
        title: options.protectedTab ? 'Secret-filled tab' : `Page ${tabId}`,
        ...(options.protectedTab ? { inspectionState: 'secret_tainted' as const } : {}),
      }, { nodeId: options.nodeId, extensionInstanceId: options.extensionInstanceId }),
  };
}

const listed = (...tabIds: number[]) => tabIds.map((tabId) => ({ windowId: 1, tabId }));

describe('BrowserExtensionTabStore.reconcileInventory', () => {
  it('removes a protected tab Chrome has closed on the next inventory', () => {
    const h = harness();
    const open = h.attach(1, { nodeId: 'node-1', extensionInstanceId: PROFILE_A });
    const closed = h.attach(2, { nodeId: 'node-1', extensionInstanceId: PROFILE_A, protectedTab: true });
    h.advance(30_000);

    // The next inventory lists only the tab that is still open.
    h.attach(1, { nodeId: 'node-1', extensionInstanceId: PROFILE_A });
    const pruned = h.store.reconcileInventory({ nodeId: 'node-1', extensionInstanceId: PROFILE_A, tabs: listed(1), attached: listed(1) });

    expect(pruned).toBe(1);
    expect(h.store.listTabs().map((tab) => tab.targetId)).toEqual([open.targetId]);
    expect(h.store.getTab(closed.profileId, closed.targetId)).toBeNull();
    expect(h.targetRegistry.listTargets(closed.profileId)[0]).toMatchObject({ status: 'closed' });
    expect(h.events.record).toHaveBeenCalledWith('attachment_superseded', expect.objectContaining({
      nodeId: 'node-1', detail: { count: 1, via: 'inventory' },
    }));
  });

  it('removes an ordinary closed tab the same way', () => {
    const h = harness();
    h.attach(1);
    const closed = h.attach(2);
    h.advance(30_000);

    h.attach(1);
    h.store.reconcileInventory({ tabs: listed(1), attached: listed(1) });

    expect(h.store.getTab(closed.profileId, closed.targetId)).toBeNull();
  });

  it('removes a tab that stayed in the store while suspended and is not in the inventory', () => {
    const h = harness();
    h.attach(1, { nodeId: 'node-1' });
    const gone = h.attach(2, { nodeId: 'node-1' });
    h.advance(10_000);
    h.store.suspendNode('node-1');
    h.advance(30_000);

    // The channel is back and attaches tab 1 again; tab 2 was closed meanwhile.
    h.attach(1, { nodeId: 'node-1' });
    h.store.reconcileInventory({ nodeId: 'node-1', tabs: listed(1), attached: listed(1) });

    expect(h.store.getTab(gone.profileId, gone.targetId)).toBeNull();
  });

  it('never touches another Chrome profile or another computer', () => {
    const h = harness();
    h.attach(1, { nodeId: 'node-1', extensionInstanceId: PROFILE_A });
    const otherProfile = h.attach(3, { nodeId: 'node-1', extensionInstanceId: PROFILE_B, protectedTab: true });
    const otherNode = h.attach(4, { nodeId: 'node-2', extensionInstanceId: PROFILE_A });
    const localTab = h.attach(5);
    h.advance(60_000);

    h.attach(1, { nodeId: 'node-1', extensionInstanceId: PROFILE_A });
    h.store.reconcileInventory({ nodeId: 'node-1', extensionInstanceId: PROFILE_A, tabs: listed(1), attached: listed(1) });

    const remaining = h.store.listTabs().map((tab) => tab.targetId);
    expect(remaining).toEqual(expect.arrayContaining([otherProfile.targetId, otherNode.targetId, localTab.targetId]));
    expect(remaining).toHaveLength(4);
  });

  it('keeps a tab the fresh list names even though this inventory did not re-attach it', () => {
    const h = harness();
    h.attach(1);
    // Opened while a slow inventory was still building its tab payloads: not
    // re-attached by it, but on the fresh list read afterwards.
    const openedMeanwhile = h.attach(2);
    const closed = h.attach(3);
    h.advance(60_000);
    h.attach(1);

    expect(h.store.reconcileInventory({ tabs: listed(1, 2), attached: listed(1) })).toBe(1);
    expect(h.store.getTab(openedMeanwhile.profileId, openedMeanwhile.targetId)).not.toBeNull();
    expect(h.store.getTab(closed.profileId, closed.targetId)).toBeNull();
  });

  it('removes every tab, protected or not, when Chrome has no web tab left', () => {
    const h = harness();
    const plain = h.attach(1, { nodeId: 'node-1', extensionInstanceId: PROFILE_A });
    const lastProtected = h.attach(2, { nodeId: 'node-1', extensionInstanceId: PROFILE_A, protectedTab: true });
    const otherProfile = h.attach(3, { nodeId: 'node-1', extensionInstanceId: PROFILE_B });
    h.advance(60_000);

    expect(h.store.reconcileInventory({
      nodeId: 'node-1', extensionInstanceId: PROFILE_A, tabs: [], attached: [],
    })).toBe(2);
    expect(h.store.getTab(plain.profileId, plain.targetId)).toBeNull();
    expect(h.store.getTab(lastProtected.profileId, lastProtected.targetId)).toBeNull();
    expect(h.targetRegistry.listTargets(lastProtected.profileId)[0]).toMatchObject({ status: 'closed' });
    // Another Chrome profile's tabs are never touched.
    expect(h.store.getTab(otherProfile.profileId, otherProfile.targetId)).not.toBeNull();
  });

  it('keeps a tab attached within the grace window when the inventory is empty', () => {
    const h = harness();
    const justOpened = h.attach(1);
    h.advance(INVENTORY_PRUNE_GRACE_MS - 1_000);

    expect(h.store.reconcileInventory({ tabs: [], attached: [] })).toBe(0);
    expect(h.store.getTab(justOpened.profileId, justOpened.targetId)).not.toBeNull();
  });

  it('keeps a tab attached just before the inventory began, which the inventory may predate', () => {
    const h = harness();
    h.attach(1);
    h.advance(60_000);
    // The gateway opened this tab while the extension was still building the inventory.
    const justOpened = h.attach(2);
    h.advance(INVENTORY_PRUNE_GRACE_MS - 1_000);
    h.attach(1);

    expect(h.store.reconcileInventory({ tabs: listed(1), attached: listed(1) })).toBe(0);
    expect(h.store.getTab(justOpened.profileId, justOpened.targetId)).not.toBeNull();

    // The next inventory, with the tab genuinely closed, removes it.
    h.advance(30_000);
    h.attach(1);
    expect(h.store.reconcileInventory({ tabs: listed(1), attached: listed(1) })).toBe(1);
    expect(h.store.getTab(justOpened.profileId, justOpened.targetId)).toBeNull();
  });

  it('keeps tabs listed by window and tab id even when their page changed', () => {
    const h = harness();
    const first = h.attach(1, { windowId: 4 });
    h.advance(30_000);
    h.attach(1, { windowId: 4 });

    expect(h.store.reconcileInventory({ tabs: [{ windowId: 4, tabId: 1 }], attached: [{ windowId: 4, tabId: 1 }] })).toBe(0);
    expect(h.store.getTab(first.profileId, first.targetId)).not.toBeNull();
  });
});
