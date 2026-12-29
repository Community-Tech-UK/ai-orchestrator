import * as fs from 'node:fs';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { BrowserAgentTabLedger } from './browser-agent-tab-ledger';
import { withBrowserSession } from './browser-session-context';
import { trackTabClaims } from './browser-tab-claim-tracking';

const USER_DATA = '/tmp/aio-tab-claim-tracking-user-data';
const TARGET = 'existing-tab:7:42:target';
const target = { profileId: 'existing-tab:7:42', targetId: TARGET, tabId: 42, windowId: 7 };

function setup(answer: () => Promise<unknown>) {
  const ledger = new BrowserAgentTabLedger();
  ledger.recordOpened(TARGET, 'holder');
  const sender = { sendCommand: vi.fn(answer), listRecentExtensionInstances: vi.fn(() => []) };
  const tracked = trackTabClaims(sender, ledger);
  const send = (instanceId: string | undefined, request: Parameters<typeof tracked.sendCommand>[0] = { command: 'console_messages', target }) => {
    const work = () => tracked.sendCommand(request);
    return (instanceId ? withBrowserSession(USER_DATA, instanceId, work) : work()).catch(() => undefined);
  };
  return { ledger, sender, tracked, send, holder: () => ledger.holder(TARGET) };
}
const refused = (sessionClaimed?: boolean) => async () => {
  throw Object.assign(new Error('refused'), sessionClaimed === undefined ? {} : { sessionClaimed });
};

describe('trackTabClaims', () => {
  afterAll(() => fs.rmSync(USER_DATA, { recursive: true, force: true }));

  it('moves the holder to a session whose command the extension ran', async () => {
    const { send, holder } = setup(async () => ({ ok: true }));
    await send('new-holder');
    expect(holder()).toEqual({ instanceId: 'new-holder', uncertain: false, claimMayHaveExpired: false });
  });

  it('counts the claim from when the command was sent, not from when its slow answer came back', async () => {
    let now = 1_000;
    const ledger = new BrowserAgentTabLedger(() => now);
    ledger.recordOpened(TARGET, 'holder');
    const tracked = trackTabClaims({
      sendCommand: async () => {
        now += 10 * 60_000;
        return { ok: true };
      },
    }, ledger, () => now);
    await withBrowserSession(USER_DATA, 'new-holder', () => tracked.sendCommand({ command: 'wait_for', target }));
    expect(ledger.get(TARGET)).toMatchObject({ lastUsedBy: 'new-holder', claimedAt: 1_000, lastUsedAt: 1_000 + 10 * 60_000 });
  });

  it('moves the holder when the extension says it claimed the tab for a command that then failed', async () => {
    const { send, holder } = setup(refused(true));
    await send('new-holder');
    expect(holder()).toEqual({ instanceId: 'new-holder', uncertain: false, claimMayHaveExpired: false });
  });

  it('leaves the holder when the extension says it did not claim the tab, or the command never reached it', async () => {
    const declined = setup(refused(false));
    await declined.send('intruder');
    expect(declined.holder()).toEqual({ instanceId: 'holder', uncertain: false, claimMayHaveExpired: false });
    const undelivered = setup(async () => { throw new Error('browser_extension_command_not_delivered'); });
    await undelivered.send('intruder');
    expect(undelivered.holder()).toEqual({ instanceId: 'holder', uncertain: false, claimMayHaveExpired: false });
  });

  it('marks the holder unknown when a failure says nothing about the claim (a timeout, an older extension)', async () => {
    const { send, holder } = setup(refused());
    await send('intruder');
    expect(holder()).toEqual({ instanceId: 'holder', uncertain: true, claimMayHaveExpired: false });
  });

  it('records nothing for a command with no session, or with no tab of its own', async () => {
    const { send, holder, sender } = setup(async () => ({ ok: true }));
    await send(undefined);
    await send('intruder', { command: 'open_tab', target: { profileId: 'existing-tab:7:42' } });
    await send('intruder', { command: 'report_inventory' });
    expect(sender.sendCommand).toHaveBeenCalledTimes(3);
    expect(holder()).toEqual({ instanceId: 'holder', uncertain: false, claimMayHaveExpired: false });
  });

  it('passes the failure on unchanged and keeps the connected-install lookup', async () => {
    const { tracked, sender } = setup(refused(true));
    await expect(withBrowserSession(USER_DATA, 'intruder', () => tracked.sendCommand({ command: 'click', target })))
      .rejects.toMatchObject({ message: 'refused', sessionClaimed: true });
    tracked.listRecentExtensionInstances?.('local');
    expect(sender.listRecentExtensionInstances).toHaveBeenCalledWith('local');
  });
});
