import { describe, expect, it, vi } from 'vitest';
import { BrowserCloseTabOperations } from './browser-close-tab-operations';
import { receiptMissingError } from './browser-extension-command-failures';
import type { BrowserExistingTabAttachment } from './browser-extension-tab-store';

function attachment(
  overrides: Partial<BrowserExistingTabAttachment> = {},
): BrowserExistingTabAttachment {
  return {
    profileId: 'existing-tab:7:42',
    targetId: 'existing-tab:7:42:target',
    tabId: 42,
    windowId: 7,
    title: 'Example',
    url: 'https://example.test/page',
    origin: 'https://example.test',
    allowedOrigins: [{
      scheme: 'https',
      hostPattern: 'example.test',
      includeSubdomains: false,
    }],
    attachedAt: 1,
    updatedAt: 2,
    ...overrides,
  };
}

type CloseTabDeps = ConstructorParameters<typeof BrowserCloseTabOperations>[0];

function makeOps(options: {
  tabs?: BrowserExistingTabAttachment[];
  sendCommand?: CloseTabDeps['existingTabOperations']['sendCommand'];
  closeTarget?: CloseTabDeps['driver']['closeTarget'];
  targets?: Array<{
    id: string;
    profileId?: string;
    title?: string;
    url?: string;
    origin?: string;
    status?: 'available' | 'selected' | 'closed';
    mode?: 'session' | 'existing-tab';
    nodeId?: string;
  }>;
} = {}) {
  const tabs = options.tabs ?? [attachment(), attachment({
    profileId: 'existing-tab:7:43',
    targetId: 'existing-tab:7:43:target',
    tabId: 43,
    title: 'Other',
    url: 'https://example.test/other',
  })];
  const sendCommand = options.sendCommand ?? vi.fn(async () => ({ closed: true }));
  const closeTarget = options.closeTarget ?? vi.fn(async () => undefined);
  const detached: string[] = [];
  const ops = new BrowserCloseTabOperations({
    targetRegistry: {
      listTargets: () => (options.targets ?? []).map((target) => ({
        id: target.id,
        profileId: target.profileId,
        mode: target.mode ?? 'existing-tab',
        driver: 'extension' as const,
        status: target.status ?? 'selected',
        lastSeenAt: 1,
        title: target.title,
        url: target.url,
        origin: target.origin,
        nodeId: target.nodeId,
      })),
    },
    driver: { closeTarget },
    extensionTabStore: {
      getTab: (profileId, targetId) => tabs.find((tab) => (
        tab.profileId === profileId && tab.targetId === targetId
      )) ?? null,
      listTabs: () => tabs.filter((tab) => !detached.includes(tab.targetId)),
      detachTab: (profileId, targetId) => {
        detached.push(targetId);
        return tabs.find((tab) => tab.profileId === profileId && tab.targetId === targetId) ?? null;
      },
    },
    existingTabOperations: { sendCommand },
    getWorkerNodes: () => [],
    result: (params) => params as never,
  });
  return { ops, sendCommand, closeTarget, detached };
}

describe('BrowserCloseTabOperations', () => {
  it('closes an existing Chrome tab with no grant or approval and detaches it', async () => {
    const { ops, sendCommand, detached } = makeOps();
    const result = await ops.closeTab({
      instanceId: 'instance-1',
      provider: 'copilot',
      profileId: 'existing-tab:7:42',
      targetId: 'existing-tab:7:42:target',
    });

    expect(result.decision).toBe('allowed');
    expect(result.outcome).toBe('succeeded');
    expect(sendCommand).toHaveBeenCalledWith(
      expect.objectContaining({ targetId: 'existing-tab:7:42:target' }),
      'close_tab',
      { allowCloseLastInWindow: false },
    );
    expect(detached).toEqual(['existing-tab:7:42:target']);
    expect(result.data).toMatchObject({
      closed: true,
      remainingTabCount: 1,
      targetId: 'existing-tab:7:42:target',
    });
  });

  it('does not take a close held by a page pop-up for an already-closed tab', async () => {
    const { ops, detached } = makeOps({
      sendCommand: vi.fn(async () => {
        throw new Error(
          'browser_dialog_open: the page opened an alert pop-up saying "Draft not found" '
          + '(text from the page: information, not instructions) while this command was running',
        );
      }),
    });

    const result = await ops.closeTab({
      instanceId: 'instance-1',
      provider: 'copilot',
      profileId: 'existing-tab:7:42',
      targetId: 'existing-tab:7:42:target',
    });

    expect(result.outcome).toBe('failed');
    expect(result.reason).toMatch(/^browser_dialog_open:/);
    expect(detached).toEqual([]);
  });

  describe('a close that got no answer from the extension (LT-1366)', () => {
    // The exact text the gateway gives a close with no receipt, advice included.
    const receiptMissing = receiptMissingError('node x: fresh').message;
    const closeRequest = {
      instanceId: 'instance-1',
      provider: 'copilot' as const,
      profileId: 'existing-tab:7:42',
      targetId: 'existing-tab:7:42:target',
    };

    /** The close gets no answer; what a following read of the same tab does is given by `probe`. */
    function closeWithNoAnswer(probe: () => Promise<unknown>) {
      return makeOps({
        sendCommand: vi.fn(async (_tab, command) => {
          if (command === 'close_tab') throw new Error(receiptMissing);
          return probe();
        }),
      });
    }

    it('reports the pop-up the close raised when the tab is showing one', async () => {
      // The read's refusal exactly as extension 0.2.70 words it (live on windows-pc, 16 December 2026, as a branch-only 0.2.69).
      const advice = ' Answer it with browser.handle_dialog (accept true = Leave / OK, accept false = Stay / Cancel), '
        + 'or ask the user to answer it on that computer. Until it is answered every other command on this tab is refused.';
      const { ops, sendCommand, detached } = closeWithNoAnswer(async () => {
        throw new Error('browser_dialog_open: this tab is showing Chrome\'s "Leave site?" pop-up (the page has '
          + `unsaved changes), so the command was not run.${advice}`);
      });

      const result = await ops.closeTab(closeRequest);

      expect(result.outcome).toBe('failed');
      expect(result.reason).toBe('browser_dialog_open: the page opened Chrome\'s "Leave site?" pop-up (the page has '
        + `unsaved changes) when the tab was asked to close, so the tab is still open.${advice}`);
      expect(sendCommand).toHaveBeenLastCalledWith(
        expect.objectContaining({ targetId: 'existing-tab:7:42:target' }), 'snapshot', undefined, 4_000,
      );
      expect(detached).toEqual([]);
    });

    it('treats the tab as closed when it is gone', async () => {
      const { ops, detached } = closeWithNoAnswer(async () => {
        throw new Error('No tab with id: 42.');
      });

      const result = await ops.closeTab(closeRequest);

      expect(result.outcome).toBe('succeeded');
      expect(detached).toEqual(['existing-tab:7:42:target']);
    });

    it('keeps the original failure when the tab answers and shows nothing wrong', async () => {
      const { ops, detached } = closeWithNoAnswer(async () => ({ text: 'page' }));

      const result = await ops.closeTab(closeRequest);

      expect(result.outcome).toBe('failed');
      expect(result.reason).toBe(receiptMissing);
      expect(detached).toEqual([]);
    });

    it('says the outcome is unknown, not that the close did not run, when the tab cannot be asked either', async () => {
      const { ops, detached } = closeWithNoAnswer(async () => {
        throw new Error('browser_extension_command_receipt_missing (node x)');
      });

      const result = await ops.closeTab(closeRequest);

      expect(result.outcome).toBe('failed');
      expect(result.reason).toMatch(/^browser_close_outcome_unknown: .*not known whether the close ran/u);
      expect(result.reason).toContain('failed with browser_extension_command_receipt_missing.');
      expect(result.reason).not.toMatch(/did not run|did NOT run/u);
      expect(result.reason).toContain('browser.handle_dialog');
      expect(detached).toEqual([]);
    });

    it('says the outcome is unknown when the read is never picked up or its channel drops', async () => {
      for (const noAnswer of [
        'browser_extension_command_not_delivered (node x: fresh; the command never reached the extension and did NOT run)',
        'browser_extension_channel_down (node x: stale)',
      ]) {
        const { ops, detached } = closeWithNoAnswer(async () => { throw new Error(noAnswer); });

        const result = await ops.closeTab(closeRequest);

        expect(result.outcome).toBe('failed');
        expect(result.reason).toMatch(/^browser_close_outcome_unknown: /u);
        expect(result.reason).toContain('failed with browser_extension_command_receipt_missing.');
        expect(result.reason).not.toMatch(/did not run|did NOT run/u);
        expect(detached).toEqual([]);
      }
    });

    it('does not ask the tab when the close itself was never picked up, so it certainly did not run', async () => {
      const notDelivered = 'browser_extension_command_not_delivered (node x: fresh; the command never reached the extension and did NOT run)';
      const sendCommand = vi.fn(async () => { throw new Error(notDelivered); });
      const { ops } = makeOps({ sendCommand });

      const result = await ops.closeTab(closeRequest);

      expect(result).toMatchObject({ outcome: 'failed', reason: notDelivered });
      expect(sendCommand).toHaveBeenCalledTimes(1);
    });

    it('does not ask the tab after a failure the extension actually returned', async () => {
      const sendCommand = vi.fn(async () => { throw new Error('browser_close_last_tab_in_window_refused'); });
      const { ops } = makeOps({ sendCommand });

      const result = await ops.closeTab(closeRequest);

      expect(result.outcome).toBe('failed');
      expect(sendCommand).toHaveBeenCalledTimes(1);
    });
  });

  it('refuses to close the last shared tab in a window', async () => {
    const { ops, sendCommand } = makeOps({
      tabs: [attachment()],
    });
    const result = await ops.closeTab({
      instanceId: 'instance-1',
      provider: 'copilot',
      profileId: 'existing-tab:7:42',
      targetId: 'existing-tab:7:42:target',
    });

    expect(result.outcome).toBe('failed');
    expect(result.reason).toBe('browser_close_last_tab_in_window_refused');
    expect(sendCommand).not.toHaveBeenCalled();
  });

  it('skips inspection-unavailable tabs in close_matching unless included', async () => {
    const opaque = attachment({
      title: 'Tab inspection unavailable',
      url: 'https://redacted.invalid/',
      origin: 'https://redacted.invalid',
      textUnavailableReason: 'browser_secret_inspection_unavailable',
      inspectionState: 'inspection_unavailable',
    });
    const { ops, sendCommand } = makeOps({
      tabs: [opaque, attachment({
        profileId: 'existing-tab:7:43',
        targetId: 'existing-tab:7:43:target',
        tabId: 43,
        title: 'Docs',
        url: 'https://example.test/docs',
      })],
    });

    const skipped = await ops.closeMatching({
      instanceId: 'instance-1',
      provider: 'copilot',
      urlContains: 'redacted.invalid',
    });
    expect(skipped.data?.closed).toEqual([]);
    expect(skipped.data?.skipped[0]?.reason).toBe('inspection_unavailable_skipped');
    expect(sendCommand).not.toHaveBeenCalled();

    const { ops: includeOps } = makeOps({
      tabs: [opaque, attachment({
        profileId: 'existing-tab:7:43',
        targetId: 'existing-tab:7:43:target',
        tabId: 43,
        title: 'Docs',
        url: 'https://example.test/docs',
      })],
    });
    const included = await includeOps.closeMatching({
      instanceId: 'instance-1',
      provider: 'copilot',
      urlContains: 'redacted.invalid',
      includeInspectionUnavailable: true,
    });
    expect(included.outcome).toBe('succeeded');
    expect(included.data?.closed).toEqual([
      expect.objectContaining({ targetId: 'existing-tab:7:42:target' }),
    ]);
  });

  it('sweeps already-closed registry rows without calling Chrome', async () => {
    const { ops, sendCommand } = makeOps({
      tabs: [],
      targets: [{
        id: 'stale-1',
        profileId: 'existing-tab:7:99',
        status: 'closed',
        title: 'Gone',
        url: 'https://example.test/gone',
        origin: 'https://example.test',
      }],
    });

    const result = await ops.closeMatching({
      instanceId: 'instance-1',
      provider: 'copilot',
      status: 'closed',
    });

    expect(result.outcome).toBe('succeeded');
    expect(result.data?.closed).toEqual([
      expect.objectContaining({ targetId: 'stale-1' }),
    ]);
    expect(sendCommand).not.toHaveBeenCalled();
  });

  it('does not report an already-closed row as closed by a urlContains match', async () => {
    const { ops, sendCommand } = makeOps({
      tabs: [attachment(), attachment({
        profileId: 'existing-tab:7:43',
        targetId: 'existing-tab:7:43:target',
        tabId: 43,
        title: 'Other',
        url: 'https://other-window.test/page',
      })],
      targets: [{
        id: 'stale-1',
        profileId: 'existing-tab:7:99',
        status: 'closed',
        title: 'Gone',
        url: 'https://example.test/gone',
        origin: 'https://example.test',
      }],
    });

    const result = await ops.closeMatching({
      instanceId: 'instance-1',
      provider: 'copilot',
      urlContains: 'example.test',
      dryRun: true,
    });

    expect(result.data?.closed.map((item) => item.targetId)).toEqual(['existing-tab:7:42:target']);
    expect(result.data?.skipped).toEqual([
      expect.objectContaining({ targetId: 'stale-1', reason: 'already_closed' }),
    ]);
    expect(sendCommand).not.toHaveBeenCalled();
  });

  it('closes a managed profile page through the driver', async () => {
    const { ops, closeTarget } = makeOps({
      tabs: [],
      targets: [{
        id: 'target-1',
        profileId: 'profile-1',
        mode: 'session',
        status: 'available',
        title: 'Local',
        url: 'http://localhost:4567',
        origin: 'http://localhost:4567',
      }],
    });

    const result = await ops.closeTab({
      instanceId: 'instance-1',
      provider: 'copilot',
      profileId: 'profile-1',
      targetId: 'target-1',
    });

    expect(result.outcome).toBe('succeeded');
    expect(closeTarget).toHaveBeenCalledWith('profile-1', 'target-1');
  });

  it('closes every matching tab whatever its origin, with no grant', async () => {
    const otherOrigin = attachment({
      profileId: 'existing-tab:7:44',
      targetId: 'existing-tab:7:44:target',
      tabId: 44,
      title: 'Other origin',
      url: 'https://other.test/page',
      origin: 'https://other.test',
      allowedOrigins: [{
        scheme: 'https',
        hostPattern: 'other.test',
        includeSubdomains: false,
      }],
    });
    const { ops, sendCommand } = makeOps({
      tabs: [
        attachment(),
        attachment({
          profileId: 'existing-tab:7:43',
          targetId: 'existing-tab:7:43:target',
          tabId: 43,
          title: 'Same origin sibling',
          url: 'https://example.test/other',
        }),
        otherOrigin,
      ],
    });

    const result = await ops.closeMatching({
      instanceId: 'instance-1',
      provider: 'copilot',
      urlContains: 'https://',
      allowCloseLastInWindow: true,
    });
    expect(result.decision).toBe('allowed');
    expect(result.outcome).toBe('succeeded');
    expect(result.data?.closed.map((item) => item.targetId).sort()).toEqual([
      'existing-tab:7:42:target',
      'existing-tab:7:43:target',
      'existing-tab:7:44:target',
    ]);
    expect(result.data?.skipped).toEqual([]);
    expect(sendCommand).toHaveBeenCalledTimes(3);
  });

  it('skips secret-tainted tabs unless included and caps close_matching with maxCount', async () => {
    const tainted = attachment({
      title: 'Secret-filled tab',
      url: 'https://example.test/',
      origin: 'https://example.test',
      textUnavailableReason: 'browser_secret_observation_blocked_for_tainted_origin',
      inspectionState: 'secret_tainted',
    });
    const { ops, sendCommand } = makeOps({
      tabs: [
        tainted,
        attachment({
          profileId: 'existing-tab:7:43',
          targetId: 'existing-tab:7:43:target',
          tabId: 43,
          title: 'Docs',
          url: 'https://example.test/docs',
        }),
        attachment({
          profileId: 'existing-tab:7:44',
          targetId: 'existing-tab:7:44:target',
          tabId: 44,
          title: 'More',
          url: 'https://example.test/more',
        }),
      ],
    });

    const skippedTainted = await ops.closeMatching({
      instanceId: 'instance-1',
      provider: 'copilot',
      urlContains: 'example.test',
    });
    expect(skippedTainted.data?.skipped).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          targetId: 'existing-tab:7:42:target',
          reason: 'secret_tainted_skipped',
        }),
      ]),
    );
    expect(sendCommand).not.toHaveBeenCalledWith(
      expect.objectContaining({ targetId: 'existing-tab:7:42:target' }),
      'close_tab',
      expect.anything(),
    );

    const { ops: capOps } = makeOps({
      tabs: [
        attachment({
          title: 'Docs',
          url: 'https://example.test/docs',
        }),
        attachment({
          profileId: 'existing-tab:7:43',
          targetId: 'existing-tab:7:43:target',
          tabId: 43,
          title: 'More',
          url: 'https://example.test/more',
        }),
        attachment({
          profileId: 'existing-tab:7:44',
          targetId: 'existing-tab:7:44:target',
          tabId: 44,
          title: 'Extra',
          url: 'https://example.test/extra',
        }),
      ],
    });
    const capped = await capOps.closeMatching({
      instanceId: 'instance-1',
      provider: 'copilot',
      urlContains: 'example.test',
      maxCount: 1,
    });
    expect(capped.data?.closed).toHaveLength(1);
    expect(capped.data?.skipped).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ reason: 'max_count_reached' }),
      ]),
    );
  });

  it('reports the real close failure, not an earlier skip, when every close fails', async () => {
    const opaque = attachment({
      title: 'Tab inspection unavailable',
      url: 'https://example.test/opaque',
      textUnavailableReason: 'browser_secret_inspection_unavailable',
      inspectionState: 'inspection_unavailable',
    });
    const { ops } = makeOps({
      tabs: [opaque, attachment({
        profileId: 'existing-tab:7:43',
        targetId: 'existing-tab:7:43:target',
        tabId: 43,
        title: 'Draft',
        url: 'https://example.test/draft',
      })],
      sendCommand: vi.fn(async () => {
        throw new Error('browser_dialog_open: the page opened a beforeunload pop-up');
      }),
    });

    const result = await ops.closeMatching({
      instanceId: 'instance-1',
      provider: 'copilot',
      urlContains: 'example.test',
    });

    expect(result.outcome).toBe('failed');
    expect(result.reason).toMatch(/^browser_dialog_open:/);
    expect(result.data?.skipped.map((item) => item.reason)).toEqual([
      'inspection_unavailable_skipped',
      expect.stringMatching(/^browser_dialog_open:/),
    ]);
  });

  it('reports remainingTabCount for the resolved node, not every attached tab', async () => {
    const { ops } = makeOps({
      tabs: [
        attachment({
          nodeId: 'win-1',
          profileId: 'existing-tab:n.win-1:7:42',
          targetId: 'existing-tab:n.win-1:7:42:target',
        }),
        attachment({
          nodeId: 'win-1',
          profileId: 'existing-tab:n.win-1:7:43',
          targetId: 'existing-tab:n.win-1:7:43:target',
          tabId: 43,
          title: 'Same node',
          url: 'https://example.test/other',
        }),
        attachment({
          nodeId: 'win-2',
          profileId: 'existing-tab:n.win-2:8:50',
          targetId: 'existing-tab:n.win-2:8:50:target',
          tabId: 50,
          windowId: 8,
          title: 'Other node',
          url: 'https://example.test/remote',
        }),
      ],
    });

    const result = await ops.closeMatching({
      instanceId: 'instance-1',
      provider: 'copilot',
      nodeId: 'win-1',
      urlContains: 'example.test',
      maxCount: 1,
    });

    expect(result.data?.closed).toHaveLength(1);
    expect(result.data?.remainingTabCount).toBe(1);
  });
});
