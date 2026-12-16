import { afterEach, describe, expect, it, vi } from 'vitest';
import { DIALOG_ACCEPT_REASON, classifyHandleDialogAction } from './browser-action-classifier';
import { DIALOG_UNSUPPORTED_MANAGED_REASON } from './browser-dialog-operations';
import { makeGrant, makeService } from './browser-gateway-service.test-helpers';
import { withBrowserSession } from './browser-session-context';

const fixtureTab = {
  profileId: 'existing-tab:7:42',
  targetId: 'existing-tab:7:42:target',
  tabId: 42,
  windowId: 7,
  title: 'Draft post',
  url: 'https://fixture.test/editor',
  origin: 'https://fixture.test',
  allowedOrigins: [
    { scheme: 'https' as const, hostPattern: 'fixture.test', includeSubdomains: false },
  ],
};

function grantFor(actionClass: string, autonomous = false) {
  return makeGrant({
    profileId: fixtureTab.profileId,
    targetId: fixtureTab.targetId,
    allowedOrigins: fixtureTab.allowedOrigins,
    allowedActionClasses: [actionClass as 'input'],
    autonomous,
  });
}

const context = { instanceId: 'instance-1', provider: 'copilot' as const };

describe('browser.handle_dialog', () => {
  it('dismisses a pop-up under an input grant through the extension', async () => {
    const sendCommand = vi.fn(async () => ({ handled: true, accepted: false, dialogType: 'beforeunload' }));
    const { service } = makeService({
      existingTab: fixtureTab,
      extensionCommandStore: { sendCommand },
      grants: [grantFor('input')],
    });

    const result = await service.handleDialog({
      ...context, profileId: fixtureTab.profileId, targetId: fixtureTab.targetId, accept: false,
    });

    expect(result).toMatchObject({
      decision: 'allowed',
      outcome: 'succeeded',
      data: { handled: true, accepted: false, dialogType: 'beforeunload' },
    });
    expect(sendCommand).toHaveBeenCalledWith(expect.objectContaining({
      command: 'handle_dialog',
      payload: { accept: false },
    }));
  });

  it('classifies accepting from the hint, and holds an unexplained accept for the user', () => {
    expect(classifyHandleDialogAction({ accept: false })).toEqual({ actionClass: 'input', hardStop: false });
    expect(classifyHandleDialogAction({ accept: true, actionHint: 'delete the post' }))
      .toMatchObject({ actionClass: 'destructive' });
    for (const actionHint of [undefined, 'leave the page']) {
      expect(classifyHandleDialogAction({ accept: true, ...(actionHint ? { actionHint } : {}) })).toEqual({
        actionClass: 'unknown',
        hardStop: true,
        reason: DIALOG_ACCEPT_REASON,
      });
    }
  });

  it.each([
    ['no hint', undefined],
    ['a destructive hint', 'confirm deleting the post'],
  ])('does not accept a pop-up on an input grant with %s', async (_name, actionHint) => {
    const sendCommand = vi.fn();
    const { service } = makeService({
      existingTab: fixtureTab,
      extensionCommandStore: { sendCommand },
      grants: [grantFor('input')],
    });

    const result = await service.handleDialog({
      ...context, profileId: fixtureTab.profileId, targetId: fixtureTab.targetId,
      accept: true, ...(actionHint ? { actionHint } : {}),
    });

    expect(result.decision).not.toBe('allowed');
    expect(sendCommand).not.toHaveBeenCalled();
  });

  it('accepts under a grant for the class the hint classifies to', async () => {
    const actionHint = 'delete the abandoned draft';
    const sendCommand = vi.fn(async () => ({ handled: true, accepted: true, dialogType: 'confirm' }));
    const { service } = makeService({
      existingTab: fixtureTab,
      extensionCommandStore: { sendCommand },
      // Destructive actions need an autonomous grant, as for a click.
      grants: [grantFor('destructive', true)],
    });

    const result = await service.handleDialog({
      ...context, profileId: fixtureTab.profileId, targetId: fixtureTab.targetId, accept: true, actionHint,
    });

    expect(result).toMatchObject({
      outcome: 'succeeded',
      data: { handled: true, accepted: true, dialogType: 'confirm' },
    });
    expect(sendCommand).toHaveBeenCalledWith(expect.objectContaining({
      command: 'handle_dialog',
      payload: { accept: true },
    }));
  });

  it('reports a secret-filled tab\'s withheld answer as handled without details', async () => {
    const sendCommand = vi.fn(async () => ({
      completed: true,
      observationBlocked: 'browser_secret_observation_blocked_for_tainted_origin',
    }));
    const { service } = makeService({
      existingTab: fixtureTab,
      extensionCommandStore: { sendCommand },
      grants: [grantFor('input')],
    });

    const result = await service.handleDialog({
      ...context, profileId: fixtureTab.profileId, targetId: fixtureTab.targetId, accept: false,
    });

    expect(result).toMatchObject({ outcome: 'succeeded', data: { handled: true, accepted: false } });
    expect(result.data).not.toHaveProperty('dialogType');
  });

  // LT-1371: extension 0.2.70 keeps Chrome's own pop-up type on that marker.
  it('keeps the pop-up type from a withheld answer, and nothing else from it', async () => {
    const sendCommand = vi.fn(async () => ({
      completed: true,
      observationBlocked: 'browser_secret_observation_blocked_for_tainted_origin',
      dialogType: 'confirm',
    }));
    const { service } = makeService({
      existingTab: fixtureTab,
      extensionCommandStore: { sendCommand },
      grants: [grantFor('input')],
    });

    const result = await service.handleDialog({
      ...context, profileId: fixtureTab.profileId, targetId: fixtureTab.targetId, accept: false,
    });

    expect(result).toMatchObject({ outcome: 'succeeded' });
    expect(result.data).toEqual({ handled: true, accepted: false, dialogType: 'confirm' });
  });

  it('fails when the extension answers for a different choice', async () => {
    const sendCommand = vi.fn(async () => ({ handled: true, accepted: true, dialogType: 'confirm' }));
    const { service } = makeService({
      existingTab: fixtureTab,
      extensionCommandStore: { sendCommand },
      grants: [grantFor('input')],
    });

    const result = await service.handleDialog({
      ...context, profileId: fixtureTab.profileId, targetId: fixtureTab.targetId, accept: false,
    });

    expect(result).toMatchObject({
      outcome: 'failed',
      reason: 'browser_extension_handle_dialog_result_invalid',
    });
  });

  it('passes the extension\'s explanation through when no pop-up was seen', async () => {
    const sendCommand = vi.fn(async () => {
      throw new Error('browser_no_dialog_seen: no pop-up seen by the Browser Gateway is waiting on this tab.');
    });
    const { service } = makeService({
      existingTab: fixtureTab,
      extensionCommandStore: { sendCommand },
      grants: [grantFor('input')],
    });

    const result = await service.handleDialog({
      ...context, profileId: fixtureTab.profileId, targetId: fixtureTab.targetId, accept: false,
    });

    expect(result).toMatchObject({ outcome: 'failed' });
    expect(result.reason).toMatch(/^browser_no_dialog_seen:/);
  });

  it('refuses managed profiles clearly', async () => {
    const sendCommand = vi.fn();
    const { service } = makeService({ extensionCommandStore: { sendCommand } });

    const result = await service.handleDialog({
      ...context, profileId: 'profile-1', targetId: 'target-1', accept: true,
    });

    expect(result).toMatchObject({
      decision: 'denied',
      outcome: 'not_run',
      reason: DIALOG_UNSUPPORTED_MANAGED_REASON,
    });
    expect(sendCommand).not.toHaveBeenCalled();
  });

  it('does not hide a waiting pop-up behind the cached snapshot', async () => {
    const dialogError = 'browser_dialog_open: this tab is showing Chrome\'s "Leave site?" pop-up '
      + '(the page has unsaved changes), so the command was not run.';
    const sendCommand = vi.fn(async () => {
      throw new Error(dialogError);
    });
    const { service } = makeService({
      existingTab: { ...fixtureTab, text: 'Cached draft text' },
      extensionCommandStore: { sendCommand },
    });

    const result = await service.snapshot({
      ...context, profileId: fixtureTab.profileId, targetId: fixtureTab.targetId,
    });

    expect(result).toMatchObject({ outcome: 'failed', reason: dialogError, data: null });
  });

  describe('a tab already found held by a pop-up (LT-1355)', () => {
    afterEach(() => vi.useRealTimers());

    const dialogError = 'browser_dialog_open: this tab is showing Chrome\'s "Leave site?" pop-up '
      + '(the page has unsaved changes), so the command was not run.';
    const target = { ...context, profileId: fixtureTab.profileId, targetId: fixtureTab.targetId };

    it('gives a snapshot a short live window and reports a delivery failure as the pop-up', async () => {
      // 14 Dec 2026, extension 0.2.68: the third of five snapshots failed with browser_extension_command_receipt_missing.
      const sendCommand = vi.fn()
        .mockRejectedValueOnce(new Error(dialogError))
        .mockRejectedValueOnce(new Error('browser_extension_command_receipt_missing (node x: fresh)'));
      const { service } = makeService({
        existingTab: { ...fixtureTab, text: 'Cached draft text' },
        extensionCommandStore: { sendCommand },
      });

      await service.snapshot(target);
      const second = await service.snapshot(target);

      expect(second).toMatchObject({ outcome: 'failed', data: null });
      expect(second.reason).toMatch(/^browser_dialog_open: .*browser_extension_command_receipt_missing/u);
      // Bounded, so a lost receipt is reported after seconds, not after the 15-second receipt window.
      expect(sendCommand).toHaveBeenLastCalledWith(expect.objectContaining({ executionTimeoutMs: 4_000 }));
    });

    it('does the same for a screenshot', async () => {
      const sendCommand = vi.fn()
        .mockRejectedValueOnce(new Error(dialogError))
        .mockRejectedValueOnce(new Error('browser_extension_command_receipt_missing (node x: fresh)'));
      const { service } = makeService({
        existingTab: { ...fixtureTab, screenshotBase64: 'Y2FjaGVk' },
        extensionCommandStore: { sendCommand },
      });

      await service.screenshot(target);
      const second = await service.screenshot(target);

      expect(second).toMatchObject({ outcome: 'failed', data: null });
      expect(second.reason).toMatch(/^browser_dialog_open: .*browser_extension_command_receipt_missing/u);
      // Bounded, so a lost receipt is reported after seconds, not after the 15-second receipt window.
      expect(sendCommand).toHaveBeenLastCalledWith(expect.objectContaining({ executionTimeoutMs: 4_000 }));
    });

    it('reports a read never picked up, or lost with the channel, as the pop-up too', async () => {
      // The store gives up on a read no poll took (not_delivered); a delivered read on a dropped channel times out as channel_down.
      for (const noAnswer of [
        'browser_extension_command_not_delivered',
        'browser_extension_channel_down (node x: stale)',
      ]) {
        const sendCommand = vi.fn()
          .mockRejectedValueOnce(new Error(dialogError))
          .mockRejectedValueOnce(new Error(noAnswer))
          .mockRejectedValueOnce(new Error(noAnswer));
        const { service } = makeService({
          existingTab: { ...fixtureTab, text: 'Cached draft text', screenshotBase64: 'Y2FjaGVk' },
          extensionCommandStore: { sendCommand },
        });

        await service.snapshot(target);
        const snapshot = await service.snapshot(target);
        const screenshot = await service.screenshot(target);

        expect(snapshot).toMatchObject({ outcome: 'failed', data: null });
        expect(snapshot.reason).toMatch(/^browser_dialog_open: /u);
        expect(screenshot).toMatchObject({ outcome: 'failed', data: null });
        expect(screenshot.reason).toMatch(/^browser_dialog_open: /u);
      }
    });

    it('keeps the extension\'s own browser_dialog_open reason untouched', async () => {
      const sendCommand = vi.fn(async () => { throw new Error(dialogError); });
      const { service } = makeService({
        existingTab: { ...fixtureTab, text: 'Cached draft text' },
        extensionCommandStore: { sendCommand },
      });

      await service.snapshot(target);
      const second = await service.snapshot(target);

      expect(second).toMatchObject({ outcome: 'failed', reason: dialogError });
    });

    it('reports another session\'s hold on the tab as it is, not as the remembered pop-up', async () => {
      const heldByOther = 'browser_tab_held_by_another_session';
      const sendCommand = vi.fn()
        .mockRejectedValueOnce(new Error(dialogError))
        .mockRejectedValue(new Error(heldByOther));
      const { service } = makeService({
        existingTab: { ...fixtureTab, text: 'Cached draft text', screenshotBase64: 'Y2FjaGVk' },
        extensionCommandStore: { sendCommand },
      });

      await service.snapshot(target);
      const snapshot = await service.snapshot(target);
      const screenshot = await service.screenshot(target);

      expect(snapshot).toMatchObject({ outcome: 'failed', reason: heldByOther });
      expect(screenshot).toMatchObject({ outcome: 'failed', reason: heldByOther });
    });

    it('does not tell another session about a pop-up it never saw when its read gets no answer', async () => {
      const sendCommand = vi.fn()
        .mockRejectedValueOnce(new Error(dialogError))
        // The extension's refusal for a tab another session holds arrived after the receipt deadline.
        .mockRejectedValue(new Error('browser_extension_command_receipt_missing (node x: fresh)'));
      const { service } = makeService({
        existingTab: { ...fixtureTab, text: 'Cached draft text', screenshotBase64: 'Y2FjaGVk' },
        extensionCommandStore: { sendCommand },
      });

      await withBrowserSession('/tmp/aio-dialog-test', 'session-a', () => service.snapshot(target));
      const snapshot = await withBrowserSession('/tmp/aio-dialog-test', 'session-b', () => service.snapshot(target));
      const screenshot = await withBrowserSession('/tmp/aio-dialog-test', 'session-b', () => service.screenshot(target));
      const owner = await withBrowserSession('/tmp/aio-dialog-test', 'session-a', () => service.snapshot(target));

      expect(snapshot.reason).toMatch(/^browser_extension_command_receipt_missing/u);
      expect(screenshot.reason).toMatch(/^browser_extension_command_receipt_missing/u);
      // The session that saw the pop-up is still told about it.
      expect(owner.reason).toMatch(/^browser_dialog_open: /u);
    });

    it('answers from the cached snapshot again once the pop-up has been answered', async () => {
      vi.useFakeTimers();
      const sendCommand = vi.fn()
        .mockRejectedValueOnce(new Error(dialogError))
        .mockResolvedValueOnce({ handled: true, accepted: false })
        // The extension confirms no other session holds the tab, then the page is slow: the cached copy answers.
        .mockImplementationOnce(async (request: { onReceived?: (receipt: { holdChecked: boolean }) => void }) => {
          request.onReceived?.({ holdChecked: true });
          return new Promise<never>(() => undefined);
        });
      const { service } = makeService({
        existingTab: { ...fixtureTab, text: 'Cached draft text' },
        extensionCommandStore: { sendCommand },
        grants: [grantFor('input')],
      });

      await service.snapshot(target);
      await service.handleDialog({ ...target, accept: false });
      const pending = service.snapshot(target);
      await vi.advanceTimersByTimeAsync(1_000);

      await expect(pending).resolves.toMatchObject({ outcome: 'succeeded', data: { text: 'Cached draft text' } });
    });

    it('forgets the pop-up when the extension says none is waiting', async () => {
      vi.useFakeTimers();
      const sendCommand = vi.fn()
        .mockRejectedValueOnce(new Error(dialogError))
        .mockRejectedValueOnce(new Error('browser_no_dialog_seen: no pop-up seen by the Browser Gateway is waiting on this tab.'))
        .mockImplementationOnce(async (request: { onReceived?: (receipt: { holdChecked: boolean }) => void }) => {
          request.onReceived?.({ holdChecked: true });
          return new Promise<never>(() => undefined);
        });
      const { service } = makeService({
        existingTab: { ...fixtureTab, text: 'Cached draft text' },
        extensionCommandStore: { sendCommand },
        grants: [grantFor('input')],
      });

      await service.snapshot(target);
      await service.handleDialog({ ...target, accept: false });
      const pending = service.snapshot(target);
      await vi.advanceTimersByTimeAsync(1_000);

      await expect(pending).resolves.toMatchObject({ outcome: 'succeeded' });
    });
  });
});
