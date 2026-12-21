import { afterEach, describe, expect, it, vi } from 'vitest';
import { BrowserExtensionCommandStore, BROWSER_EXTENSION_RECEIPT_WINDOW_MS } from './browser-extension-command-store';
import { BROWSER_GIVEN_UP_GRACE_MS } from './browser-extension-delivery-health';
import { BrowserExtensionTabStore, INVENTORY_PRUNE_GRACE_MS } from './browser-extension-tab-store';
import { makeService } from './browser-gateway-service.test-helpers';
import { BrowserTargetRegistry } from './browser-target-registry';

afterEach(() => vi.useRealTimers());

describe('late replies during a burst of timeouts (LT-1360)', () => {
  const windows = 'node:windows-pc';
  const profile = 'profilea0001';

  async function miss(store: BrowserExtensionCommandStore, queueKey: string, extensionInstanceId: string) {
    const pending = store.sendCommand({ queueKey, command: 'snapshot', timeoutMs: 10 });
    const rejected = expect(pending).rejects.toThrow(/browser_extension_command_timeout/u);
    const command = await store.pollCommand(queueKey, { extensionInstanceId, timeoutMs: 1 });
    await vi.advanceTimersByTimeAsync(10);
    await rejected;
    return command!.id;
  }

  it.each([
    ['another computer', 'node:ct-test-mac', profile],
    ['another profile', windows, 'profileb0002'],
    ['the same profile', windows, profile],
  ])('honours the full grace period through 64 more misses on %s', async (_, queue, install) => {
    vi.useFakeTimers();
    const store = new BrowserExtensionCommandStore();
    const ids = [];
    for (let i = 0; i < 3; i++) ids.push(await miss(store, windows, profile));
    for (let i = 0; i < 64; i++) await miss(store, queue, install);

    const healthy = { commandsAnswered: true, consecutiveUnanswered: 0 };
    expect(store.describeDeliveryHealth(windows, profile)).toMatchObject(healthy);
    await vi.advanceTimersByTimeAsync(7_000 - 670);
    for (const commandId of ids) {
      store.resolveCommand({ queueKey: windows, commandId, ok: false, error: 'browser_dialog_open' });
    }
    // Only the first three deadlines have passed. Their replies must all count.
    await vi.advanceTimersByTimeAsync(BROWSER_GIVEN_UP_GRACE_MS + 30 - 7_000);
    expect(store.describeDeliveryHealth(windows, profile)).toMatchObject(healthy);
    await vi.advanceTimersByTimeAsync(640);
    expect(store.describeDeliveryHealth(queue, install)).toMatchObject({
      commandsAnswered: false, consecutiveUnanswered: 5,
    });
    if (queue !== windows || install !== profile) {
      expect(store.describeDeliveryHealth(windows, profile)).toMatchObject(healthy);
      expect(store.describeDeliveryHealth(windows).commandsAnswered).toBe(true);
    }
  });
});

function tabFixture() {
  const tabs = new BrowserExtensionTabStore({
    targetRegistry: new BrowserTargetRegistry(), reliabilityEvents: { record: vi.fn() },
  });
  const attach = (tabId: number) => tabs.attachTab({ tabId, windowId: 7, url: 'https://fixture.test/' });
  const target = ({ profileId, targetId }: ReturnType<typeof attach>) => ({
    profileId, targetId, instanceId: 'instance-1', provider: 'copilot' as const,
  });
  return { tabs, attach, target };
}

it('forgets the pop-up on a removed tab but remembers the refreshed open tab', async () => {
  vi.useFakeTimers();
  const { tabs, attach, target } = tabFixture();
  const closed = target(attach(1));
  const open = target(attach(2));
  const sendCommand = vi.fn()
    .mockRejectedValueOnce(new Error('browser_dialog_open'))
    .mockRejectedValueOnce(new Error('browser_dialog_open'))
    .mockRejectedValue(new Error('browser_extension_command_receipt_missing'));
  const { service } = makeService({ extensionTabStore: tabs, extensionCommandStore: { sendCommand } });
  for (const tab of [closed, open]) expect((await service.snapshot(tab)).reason).toBe('browser_dialog_open');

  vi.advanceTimersByTime(INVENTORY_PRUNE_GRACE_MS + 1);
  const listed = [{ tabId: 2, windowId: 7 }];
  await service.attachExistingTab({ ...listed[0]!, url: 'https://fixture.test/', inventory: { tabs: listed, attached: listed } });
  expect(tabs.getTab(closed.profileId, closed.targetId)).toBeNull();
  expect(target(attach(1))).toEqual(closed);
  expect((await service.snapshot(open)).reason).toMatch(/^browser_dialog_open/u);
  expect((await service.snapshot(closed)).reason).toMatch(/^browser_extension_command_receipt_missing/u);
});

it('keeps an in-flight pop-up report across refresh, then forgets it on detach', async () => {
  const { tabs, attach, target } = tabFixture();
  const tab = target(attach(1));
  const sendCommand = vi.fn().mockImplementationOnce(async () => {
    attach(1);
    throw new Error('browser_dialog_open');
  }).mockRejectedValue(new Error('browser_extension_command_receipt_missing'));
  const { service } = makeService({ extensionTabStore: tabs, extensionCommandStore: { sendCommand } });

  expect((await service.snapshot(tab)).reason).toBe('browser_dialog_open');
  expect((await service.snapshot(tab)).reason).toMatch(/^browser_dialog_open/u);
  tabs.detachTab(tab.profileId, tab.targetId);
  attach(1);
  expect((await service.snapshot(tab)).reason).toMatch(/^browser_extension_command_receipt_missing/u);
});

it('reports an uncertain close when the follow-up read is refused (LT-1366)', async () => {
  vi.useFakeTimers();
  const { tabs, attach, target } = tabFixture();
  const request = target(attach(1));
  attach(2);
  const commands = new BrowserExtensionCommandStore();
  const { service } = makeService({ extensionTabStore: tabs, extensionCommandStore: commands });
  // Teach the store that this channel supports receipts.
  const first = commands.sendCommand({ command: 'snapshot' });
  const initial = await commands.pollCommand();
  commands.markReceived('local', initial!.id);
  commands.resolveCommand({ commandId: initial!.id, ok: true });
  await first;

  const closing = service.closeTab(request);
  expect(await commands.pollCommand()).toMatchObject({ command: 'close_tab' });
  await vi.advanceTimersByTimeAsync(BROWSER_EXTENSION_RECEIPT_WINDOW_MS);
  const read = await commands.pollCommand();
  expect(read).toMatchObject({ command: 'snapshot', target: { targetId: request.targetId } });
  commands.resolveCommand({ commandId: read!.id, ok: false, error: 'browser_session_claims_unavailable' });
  const result = await closing;
  expect(result.outcome).toBe('failed');
  expect(result.reason).toMatch(/^browser_close_outcome_unknown: .*browser.list_targets/u);
  expect(result.reason).not.toContain('did not run');
  expect(tabs.getTab(request.profileId, request.targetId)).not.toBeNull();
});
