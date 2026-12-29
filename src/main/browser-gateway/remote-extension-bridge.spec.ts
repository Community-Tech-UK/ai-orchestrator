import { describe, expect, it, vi } from 'vitest';
import { RemoteBrowserExtensionBridge } from './remote-extension-bridge';
import { BrowserExtensionContactState } from './browser-extension-contact-state';
import type { WorkerNodeInfo } from '../../shared/types/worker-node.types';
import { BrowserExtensionCommandStore, type BrowserExtensionPollRequest } from './browser-extension-command-store';
import { workerAgentTooOldReason } from './browser-worker-agent-skew';
import { BrowserExtensionTabStore } from './browser-extension-tab-store';
import { BrowserTargetRegistry } from './browser-target-registry';
import { BrowserExtAttachTabParamsSchema, validateRpcParams } from '../remote-node/rpc-schemas';

function makeBridge(overrides: { tabStore?: BrowserExtensionTabStore } = {}) {
  let now = 1_000;
  const logger = {
    info: vi.fn(),
    warn: vi.fn(),
  };
  const service = {
    attachExistingTab: vi.fn(async (request: unknown) => ({
      decision: 'allowed' as const,
      outcome: 'succeeded' as const,
      auditId: 'audit-1',
      data: request,
    })),
    reconcileEmptyTabInventory: vi.fn(() => ({ pruned: 0 })),
  };
  const commandStore = {
    pollCommand: vi.fn(async (_queueKey: string, _request?: BrowserExtensionPollRequest) => null),
    validateCommandHandoff: vi.fn(() => true),
    confirmCommandHandoff: vi.fn(() => true),
    requeueUndeliveredCommand: vi.fn(() => true),
    resolveCommand: vi.fn(),
    rejectQueue: vi.fn(),
    markReceived: vi.fn(),
  };
  const tabStore = {
    suspendNode: vi.fn(() => 2),
    restoreNode: vi.fn(() => 0),
  };
  const bridgeTabStore = overrides.tabStore ?? tabStore;
  const reliabilityEvents = {
    record: vi.fn(),
  };
  const registry = {
    getNode: vi.fn(() => ({
      id: 'node-1',
      name: 'Windows PC',
      capabilities: {},
    }) as unknown as WorkerNodeInfo),
  };
  const contactState = new BrowserExtensionContactState({ now: () => now });
  const bridge = new RemoteBrowserExtensionBridge({
    service,
    commandStore,
    tabStore: bridgeTabStore,
    registry,
    contactState,
    reliabilityEvents,
    logger,
    now: () => now,
    maxRequestsPerWindow: 10,
  });
  return {
    bridge,
    service,
    commandStore,
    tabStore,
    registry,
    reliabilityEvents,
    logger,
    contactState,
    setNow: (value: number) => {
      now = value;
    },
  };
}

describe('RemoteBrowserExtensionBridge', () => {
  it.each(['0.2.60', '0.2.61'])('requires the exact poll to advertise device-capable version %s', async (extensionVersion) => {
    const { bridge, commandStore } = makeBridge();
    await bridge.pollCommand('node-1', {
      extensionVersion, extensionStartedAt: 1_000,
      extensionInstanceId: 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa',
    }, () => true);
    expect(commandStore.pollCommand).toHaveBeenCalledWith('node:node-1', expect.objectContaining({
      ...(extensionVersion === '0.2.61' ? { allowDeviceLoginCommands: true } : {}),
    }));
    if (extensionVersion === '0.2.60') {
      expect(commandStore.pollCommand.mock.calls[0]?.[1]).not.toHaveProperty('allowDeviceLoginCommands', true);
    }
  });

  it('passes the trusted poll connection proof separately from peer parameters', async () => {
    const { bridge, commandStore } = makeBridge();
    let connected = true;
    const transport = () => connected;
    await bridge.pollCommand('node-1', {
      timeoutMs: 500, extensionVersion: '0.2.61', extensionStartedAt: 1_000,
    }, transport);
    expect(commandStore.pollCommand).toHaveBeenCalledWith('node:node-1', expect.objectContaining({
      confidentialTransport: transport,
    }));
    connected = false;
    expect(transport()).toBe(false);
  });

  it('attaches a remote tab with node metadata and strips remote allowed origins', async () => {
    const { bridge, service } = makeBridge();

    const result = await bridge.attachTab('node-1', {
      extensionVersion: '0.2.18',
      extensionStartedAt: 1_000,
      extensionOrigin: 'chrome-extension://remote/',
      payload: {
        tabId: 42,
        windowId: 7,
        url: 'https://example.com/page',
        title: 'Example',
        allowedOrigins: [{
          scheme: 'https',
          hostPattern: '*.example.com',
          includeSubdomains: true,
        }],
        extensionOrigin: 'chrome-extension://payload/',
      },
    });

    expect(result).toMatchObject({ decision: 'allowed' });
    expect(service.attachExistingTab).toHaveBeenCalledWith({
      tabId: 42,
      windowId: 7,
      url: 'https://example.com/page',
      title: 'Example',
      extensionOrigin: 'chrome-extension://remote/',
      provider: 'orchestrator',
      nodeId: 'node-1',
      nodeName: 'Windows PC',
    });
  });

  it('passes the full tab list of an inventory on to the gateway with the node and Chrome profile', async () => {
    const { bridge, service } = makeBridge();
    const inventory = {
      tabs: [{ windowId: 7, tabId: 41 }, { windowId: 7, tabId: 42 }, { windowId: 7, tabId: 43 }],
      attached: [{ windowId: 7, tabId: 41 }, { windowId: 7, tabId: 42 }],
    };

    await bridge.attachTab('node-1', {
      extensionVersion: '0.2.18',
      extensionStartedAt: 1_000,
      extensionInstanceId: 'profilea0001',
      payload: { tabId: 42, windowId: 7, url: 'https://example.com/page', inventory },
    });

    expect(service.attachExistingTab).toHaveBeenCalledWith(expect.objectContaining({
      tabId: 42, nodeId: 'node-1', extensionInstanceId: 'profilea0001', inventory,
    }));
  });

  it('drops the node and Chrome profile tabs when the relay reports an empty inventory', async () => {
    const { bridge, service } = makeBridge();

    await bridge.attachTab('node-1', {
      extensionVersion: '0.2.63',
      extensionStartedAt: 1_000,
      extensionInstanceId: 'profilea0001',
      payload: { emptyInventory: true },
    });

    expect(service.reconcileEmptyTabInventory).toHaveBeenCalledWith({ nodeId: 'node-1', extensionInstanceId: 'profilea0001' });
    expect(service.attachExistingTab).not.toHaveBeenCalled();
  });

  it('routes command polling and results through the node queue key', async () => {
    const { bridge, commandStore } = makeBridge();

    await bridge.pollCommand('node-1', {
      timeoutMs: 500,
      extensionVersion: '0.2.18',
      extensionStartedAt: 1_000,
    }, null);
    bridge.commandResult('node-1', {
      commandId: 'cmd-1',
      ok: true,
      result: { value: 1 },
      extensionVersion: '0.2.18',
      extensionStartedAt: 1_000,
    });

    expect(commandStore.pollCommand).toHaveBeenCalledWith('node:node-1', {
      timeoutMs: 500,
      deferHandoffConfirmation: true,
      allowBrowserCommands: true,
      allowSecureCredentialCommands: true,
    });
    expect(commandStore.resolveCommand).toHaveBeenCalledWith({
      queueKey: 'node:node-1',
      commandId: 'cmd-1',
      ok: true,
      result: { value: 1 },
    });
  });

  it('passes the extension\'s answer on its tab claim to the command store with a failed result', async () => {
    const { bridge, commandStore } = makeBridge();
    await bridge.pollCommand('node-1', { timeoutMs: 500, extensionVersion: '0.2.18', extensionStartedAt: 1_000 }, null);
    bridge.commandResult('node-1', {
      commandId: 'cmd-1', ok: false, error: 'refused', sessionClaimed: true,
      extensionVersion: '0.2.18', extensionStartedAt: 1_000,
    });
    expect(commandStore.resolveCommand).toHaveBeenCalledWith({
      queueKey: 'node:node-1', commandId: 'cmd-1', ok: false, error: 'refused', sessionClaimed: true,
    });
  });

  it('returns no queued credential value to a downgraded exact remote poll', async () => {
    const { service, tabStore, registry, contactState } = makeBridge();
    const commandStore = new BrowserExtensionCommandStore();
    const bridge = new RemoteBrowserExtensionBridge({
      service,
      commandStore,
      tabStore,
      registry,
      contactState,
      now: () => 2_000,
    });
    const pending = commandStore.sendCommand({
      queueKey: 'node:node-1',
      command: 'type',
      payload: {
        selector: '#password',
        value: 'NON_SECRET_TEST_PLACEHOLDER',
        credentialOrigin: 'https://www.instagram.com',
        credentialProtection: 'password',
      },
      timeoutMs: 1_000,
    });
    const rejection = expect(pending).rejects.toThrow('browser_extension_runtime_incompatible');

    await expect(bridge.pollCommand('node-1', {
      timeoutMs: 500,
      extensionVersion: '0.2.2',
      extensionStartedAt: 2_000,
    }, null)).resolves.toBeNull();
    await rejection;
  });

  it('rejects incompatible remote inventory before page-controlled metadata reaches the service', async () => {
    const { bridge, service } = makeBridge();

    await expect(bridge.attachTab('node-1', {
      extensionVersion: '0.2.2',
      extensionStartedAt: 2_000,
      payload: {
        tabId: 42,
        windowId: 7,
        url: 'https://example.test/MODEL_VISIBLE_TEST_MARKER',
        title: 'MODEL_VISIBLE_TEST_MARKER',
        text: 'MODEL_VISIBLE_TEST_MARKER',
      },
    })).rejects.toThrow('browser_extension_runtime_incompatible');
    expect(service.attachExistingTab).not.toHaveBeenCalled();
  });

  it('discards a downgraded remote command result instead of resolving page data', async () => {
    const { bridge, commandStore } = makeBridge();

    await bridge.pollCommand('node-1', {
      timeoutMs: 500,
      extensionVersion: '0.2.18',
      extensionStartedAt: 1_000,
    }, null);
    bridge.commandResult('node-1', {
      commandId: 'cmd-1',
      ok: true,
      extensionVersion: '0.2.2',
      extensionStartedAt: 2_000,
      result: { text: 'MODEL_VISIBLE_TEST_MARKER' },
    });

    expect(commandStore.resolveCommand).toHaveBeenCalledWith({
      queueKey: 'node:node-1',
      commandId: 'cmd-1',
      ok: false,
      error: 'browser_extension_runtime_incompatible',
    });
    expect(JSON.stringify(commandStore.resolveCommand.mock.calls)).not.toContain(
      'MODEL_VISIBLE_TEST_MARKER',
    );
  });

  it('LT-371: requeues an unsent poll result through the node queue key', () => {
    const { bridge, commandStore } = makeBridge();

    expect(bridge.requeueUndeliveredCommand('node-1', 'cmd-1')).toBe(true);
    expect(commandStore.requeueUndeliveredCommand).toHaveBeenCalledWith(
      'node:node-1',
      'cmd-1',
    );
  });

  it('LT-371: confirms a sent poll result through the node queue key', () => {
    const { bridge, commandStore } = makeBridge();

    expect(bridge.confirmCommandHandoff('node-1', 'cmd-1')).toBe(true);
    expect(commandStore.confirmCommandHandoff).toHaveBeenCalledWith(
      'node:node-1',
      'cmd-1',
    );
  });

  it('records remote extension contact on polls and classifies stale nodes', async () => {
    const { bridge, setNow } = makeBridge();

    await bridge.pollCommand('node-1', {
      timeoutMs: 500,
      extensionVersion: '0.2.18',
      extensionStartedAt: 1_000,
    }, null);

    expect(bridge.getLastExtensionContactAt('node-1')).toBe(1_000);
    expect(bridge.isExtensionContactFresh('node-1')).toBe(true);

    setNow(91_001);

    expect(bridge.isExtensionContactFresh('node-1')).toBe(false);
    expect(bridge.describeExtensionContact('node-1')).toMatchObject({
      nodeId: 'node-1',
      lastContactAt: 1_000,
      silent: true,
      staleForMs: 1,
    });
  });

  it('records contact and runtime evidence atomically for the exact remote node', async () => {
    const { bridge, commandStore, contactState } = makeBridge();

    await bridge.pollCommand('node-1', {
      timeoutMs: 500,
      extensionVersion: '0.2.18',
      extensionStartedAt: 1_000,
    }, null);
    expect(commandStore.pollCommand).toHaveBeenLastCalledWith('node:node-1', {
      timeoutMs: 500,
      deferHandoffConfirmation: true,
      allowBrowserCommands: true,
      allowSecureCredentialCommands: true,
    });
    expect(contactState.getExtensionRuntime('node-1')).toEqual({
      extensionVersion: '0.2.18',
      extensionStartedAt: 1_000,
    });

    await bridge.pollCommand('node-1', {
      timeoutMs: 500,
      extensionStartedAt: 2_000,
    }, null);
    expect(contactState.getExtensionRuntime('node-1')).toEqual({ extensionStartedAt: 2_000 });
  });

  it('logs remote extension poll lost and resumed transitions once per state change', async () => {
    const { bridge, logger, setNow } = makeBridge();

    await bridge.pollCommand('node-1', {
      timeoutMs: 500,
      extensionVersion: '0.2.18',
      extensionStartedAt: 92_000,
    }, null);
    setNow(91_001);

    expect(bridge.isExtensionContactFresh('node-1')).toBe(false);
    expect(bridge.isExtensionContactFresh('node-1')).toBe(false);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(
      'Remote browser extension poll lost',
      expect.objectContaining({
        nodeId: 'node-1',
        lastContactAt: 1_000,
        staleForMs: 1,
      }),
    );

    setNow(92_000);
    await bridge.pollCommand('node-1', {
      timeoutMs: 500,
      extensionVersion: '0.2.18',
      extensionStartedAt: 1_000,
    }, null);

    expect(logger.info).toHaveBeenCalledWith(
      'Remote browser extension poll resumed',
      expect.objectContaining({
        nodeId: 'node-1',
        lastContactAt: 92_000,
      }),
    );
  });

  it('suspends node tabs and rejects pending node commands on disconnect', () => {
    const { bridge, commandStore, tabStore, reliabilityEvents } = makeBridge();

    bridge.expireNode('node-1');

    expect(tabStore.suspendNode).toHaveBeenCalledWith('node-1');
    expect(commandStore.rejectQueue).toHaveBeenCalledWith(
      'node:node-1',
      'Remote browser extension node disconnected: node-1',
    );
    expect(reliabilityEvents.record).toHaveBeenCalledWith(
      'node_disconnect',
      expect.objectContaining({
        nodeId: 'node-1',
        detail: { suspendedAttachments: 2 },
      }),
    );
  });

  it('restores a reconnectable tombstone when the same generation polls complete evidence', async () => {
    const { bridge, commandStore, contactState } = makeBridge();
    await bridge.pollCommand('node-1', {
      timeoutMs: 500,
      extensionVersion: '0.2.18',
      extensionStartedAt: 2_000,
    }, null);

    bridge.expireNode('node-1');
    expect(contactState.getExtensionRuntime('node-1')).toEqual({ extensionStartedAt: 2_000 });

    await bridge.pollCommand('node-1', {
      timeoutMs: 500,
      extensionVersion: '0.2.18',
      extensionStartedAt: 2_000,
    }, null);

    expect(contactState.getExtensionRuntime('node-1')).toEqual({
      extensionVersion: '0.2.18',
      extensionStartedAt: 2_000,
    });
    expect(commandStore.pollCommand).toHaveBeenLastCalledWith('node:node-1', {
      timeoutMs: 500,
      deferHandoffConfirmation: true,
      allowBrowserCommands: true,
      allowSecureCredentialCommands: true,
    });
  });

  it('does not let a native-host EOF permanently block the sibling poller', async () => {
    const { bridge, commandStore, contactState } = makeBridge();
    await bridge.pollCommand('node-1', {
      timeoutMs: 500,
      extensionVersion: '0.2.20',
      extensionStartedAt: 2_000,
    }, null);

    bridge.extensionDisconnected('node-1', { reason: 'native_host_stdin_eof' });
    expect(contactState.getExtensionRuntime('node-1')).toEqual({ extensionStartedAt: 2_000 });

    await bridge.pollCommand('node-1', {
      timeoutMs: 500,
      extensionVersion: '0.2.20',
      extensionStartedAt: 2_000,
    }, null);

    expect(contactState.getExtensionRuntime('node-1')).toEqual({
      extensionVersion: '0.2.20',
      extensionStartedAt: 2_000,
    });
    expect(commandStore.pollCommand).toHaveBeenLastCalledWith('node:node-1', {
      timeoutMs: 500,
      deferHandoffConfirmation: true,
      allowBrowserCommands: true,
      allowSecureCredentialCommands: true,
    });
  });

  it('does not let an unstamped sibling poll tombstone a proven generation', async () => {
    const { bridge, commandStore, contactState } = makeBridge();
    await bridge.pollCommand('node-1', {
      timeoutMs: 500,
      extensionVersion: '0.2.20',
      extensionStartedAt: 2_000,
    }, null);

    await bridge.pollCommand('node-1', { timeoutMs: 500 }, null);
    expect(contactState.getExtensionRuntime('node-1')).toEqual({
      extensionVersion: '0.2.20',
      extensionStartedAt: 2_000,
    });
    expect(commandStore.pollCommand).toHaveBeenLastCalledWith('node:node-1', {
      timeoutMs: 500,
      deferHandoffConfirmation: true,
      allowBrowserCommands: false,
      allowSecureCredentialCommands: false,
      denyBrowserCommandsReason: 'browser_extension_runtime_incompatible',
    });

    await bridge.pollCommand('node-1', {
      timeoutMs: 500,
      extensionVersion: '0.2.20',
      extensionStartedAt: 2_000,
    }, null);
    expect(commandStore.pollCommand).toHaveBeenLastCalledWith('node:node-1', {
      timeoutMs: 500,
      deferHandoffConfirmation: true,
      allowBrowserCommands: true,
      allowSecureCredentialCommands: true,
    });
  });

  it('restores suspended tabs and records a reconnect when the poll resumes', async () => {
    const { bridge, tabStore, reliabilityEvents, setNow } = makeBridge();
    tabStore.restoreNode.mockReturnValue(2);

    await bridge.pollCommand('node-1', {
      timeoutMs: 500,
      extensionVersion: '0.2.18',
      extensionStartedAt: 92_000,
    }, null);
    setNow(91_001);
    expect(bridge.isExtensionContactFresh('node-1')).toBe(false);
    setNow(92_000);
    await bridge.pollCommand('node-1', { timeoutMs: 500 }, null);

    // An id-less poll restores only id-less attachments.
    expect(tabStore.restoreNode).toHaveBeenCalledWith('node-1', null);
    expect(reliabilityEvents.record).toHaveBeenCalledWith(
      'node_reconnect',
      expect.objectContaining({
        nodeId: 'node-1',
        detail: { restoredAttachments: 2 },
      }),
    );
  });

  it('names an old worker that reports a live extension version but carries no evidence', async () => {
    const { bridge, service, registry, logger, commandStore } = makeBridge();
    registry.getNode.mockReturnValue({
      id: 'node-1',
      name: 'windows-pc',
      capabilities: {
        hasExtensionRelay: true,
        extensionRelay: {
          enabled: true,
          running: true,
          extensionVersion: '0.2.19',
        },
      },
    } as unknown as WorkerNodeInfo);

    await expect(bridge.attachTab('node-1', {
      payload: {
        tabId: 42,
        windowId: 7,
        url: 'https://example.test/page',
        title: 'Example',
      },
    })).rejects.toThrow(workerAgentTooOldReason('windows-pc'));
    expect(service.attachExistingTab).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(
      'Remote browser extension commands blocked',
      expect.objectContaining({
        nodeId: 'node-1',
        reason: workerAgentTooOldReason('windows-pc'),
      }),
    );

    await expect(bridge.attachTab('node-1', {
      payload: {
        tabId: 43,
        windowId: 7,
        url: 'https://example.test/other',
        title: 'Other',
      },
    })).rejects.toThrow(workerAgentTooOldReason('windows-pc'));
    expect(logger.warn).toHaveBeenCalledTimes(1);

    await bridge.pollCommand('node-1', { timeoutMs: 500 }, null);
    expect(commandStore.pollCommand).toHaveBeenCalledWith('node:node-1', {
      timeoutMs: 500,
      deferHandoffConfirmation: true,
      allowBrowserCommands: false,
      allowSecureCredentialCommands: false,
      denyBrowserCommandsReason: workerAgentTooOldReason('windows-pc'),
    });
  });

  it('keeps a new-worker payload with a too-old extension as runtime incompatible', async () => {
    const { bridge, service, registry } = makeBridge();
    registry.getNode.mockReturnValue({
      id: 'node-1',
      name: 'windows-pc',
      capabilities: {
        hasExtensionRelay: true,
        extensionRelay: {
          enabled: true,
          running: true,
          forwardsRuntimeEvidence: true,
          extensionVersion: '0.2.2',
        },
      },
    } as unknown as WorkerNodeInfo);

    await expect(bridge.attachTab('node-1', {
      extensionVersion: '0.2.2',
      extensionStartedAt: 2_000,
      payload: {
        tabId: 42,
        windowId: 7,
        url: 'https://example.test/MODEL_VISIBLE_TEST_MARKER',
        title: 'MODEL_VISIBLE_TEST_MARKER',
      },
    })).rejects.toThrow('browser_extension_runtime_incompatible');
    expect(service.attachExistingTab).not.toHaveBeenCalled();
  });

  it('does not invent worker-skew warnings for a node with no relay', async () => {
    const { bridge, logger } = makeBridge();

    await expect(bridge.attachTab('node-1', {
      payload: {
        tabId: 42,
        windowId: 7,
        url: 'https://example.test/page',
        title: 'Example',
      },
    })).rejects.toThrow('browser_extension_runtime_incompatible');
    expect(logger.warn).toHaveBeenCalledWith(
      'Remote browser extension commands blocked',
      expect.objectContaining({
        nodeId: 'node-1',
        reason: 'browser_extension_runtime_incompatible',
      }),
    );
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('browser_worker_agent_too_old');
  });

  it('rate limits excessive requests per node', async () => {
    const { service, commandStore, tabStore, registry } = makeBridge();
    const bridge = new RemoteBrowserExtensionBridge({
      service,
      commandStore,
      tabStore,
      registry,
      now: () => 2_000,
      maxRequestsPerWindow: 1,
      rateLimitWindowMs: 1_000,
    });

    await bridge.pollCommand('node-1', {}, null);

    expect(() => bridge.commandResult('node-1', {
      commandId: 'cmd-1',
      ok: false,
      error: 'failed',
    })).toThrow('browser_extension_relay_rate_limited:node-1');
  });

  // Regression: windows-pc 2026-09-25 20:01. One tab-inventory burst produced
  // 234 attachTab + 2 pollCommand rejections in 14s. The shared budget meant
  // bulk tab chatter silenced the command path, so queued commands timed out
  // while the channel still reported "polling 2s ago". Dropping a poll is
  // indistinguishable from "the queue is empty", which is why the two classes
  // must not share a bucket.
  it('keeps tab-report floods from starving the command path', async () => {
    const { service, commandStore, tabStore, registry, contactState, logger, setNow } = makeBridge();
    // One clock for the bridge and its contact state: runtime evidence is
    // judged against the contact clock, so two different clocks make a
    // freshly-started extension look incompatible.
    setNow(3_000);
    const bridge = new RemoteBrowserExtensionBridge({
      service,
      commandStore,
      tabStore,
      registry,
      contactState,
      logger,
      reliabilityEvents: { record: vi.fn() },
      now: () => 3_000,
      maxRequestsPerWindow: 2,
      rateLimitWindowMs: 1_000,
    });
    const runtime = { extensionVersion: '0.2.18', extensionStartedAt: 3_000 };

    // Saturate the BULK budget: the first two attaches are accepted, the third
    // is rejected. This is the tab-inventory flood.
    await bridge.attachTab('node-1', {
      ...runtime,
      payload: { tabId: 1, windowId: 1, url: 'https://example.test/a', title: 'A' },
    });
    await bridge.attachTab('node-1', {
      ...runtime,
      payload: { tabId: 2, windowId: 1, url: 'https://example.test/b', title: 'B' },
    });
    await expect(bridge.attachTab('node-1', {
      ...runtime,
      payload: { tabId: 3, windowId: 1, url: 'https://example.test/c', title: 'C' },
    })).rejects.toThrow('browser_extension_relay_rate_limited:node-1:bulk');

    // The CONTROL budget is untouched by that flood: both the poll that
    // delivers a command and the result that answers it get through.
    await expect(bridge.pollCommand('node-1', { ...runtime }, null)).resolves.toBeNull();
    expect(() => bridge.commandResult('node-1', {
      ...runtime,
      commandId: 'cmd-1',
      ok: true,
      result: { done: true },
    })).not.toThrow();
    expect(commandStore.resolveCommand).toHaveBeenCalledWith(
      expect.objectContaining({ commandId: 'cmd-1', ok: true }),
    );

    // Control is still independently bounded, so this partitions the budget
    // rather than simply removing the runaway safety net.
    expect(() => bridge.commandReceived('node-1', {
      ...runtime,
      commandId: 'cmd-1',
    })).toThrow('browser_extension_relay_rate_limited:node-1:control');
  });

  it('names the throttled traffic class in the rate-limit error', async () => {
    const { service, commandStore, tabStore, registry, contactState, logger, setNow } = makeBridge();
    setNow(4_000);
    const bridge = new RemoteBrowserExtensionBridge({
      service,
      commandStore,
      tabStore,
      registry,
      contactState,
      logger,
      reliabilityEvents: { record: vi.fn() },
      now: () => 4_000,
      maxRequestsPerWindow: 1,
      rateLimitWindowMs: 1_000,
    });

    const runtime = { extensionVersion: '0.2.18', extensionStartedAt: 4_000 };
    await bridge.pollCommand('node-1', { ...runtime }, null);
    expect(() => bridge.commandReceived('node-1', {
      ...runtime,
      commandId: 'cmd-1',
    })).toThrow('browser_extension_relay_rate_limited:node-1:control');
  });

  describe('with several Chrome profiles on the node', () => {
    const PROFILE_A = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';
    const PROFILE_B = 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb';
    const runtimeA = { extensionVersion: '0.2.42', extensionStartedAt: 1_000, extensionInstanceId: PROFILE_A };
    const runtimeB = { extensionVersion: '0.2.42', extensionStartedAt: 2_000, extensionInstanceId: PROFILE_B };

    it('attaches and polls under the reporting profile', async () => {
      const { bridge, service, commandStore } = makeBridge();

      await bridge.attachTab('node-1', {
        ...runtimeA,
        payload: { tabId: 42, windowId: 7, url: 'https://example.com/page', title: 'Example' },
      });
      await bridge.pollCommand('node-1', { ...runtimeA, timeoutMs: 1_000 }, null);

      expect(service.attachExistingTab).toHaveBeenCalledWith(expect.objectContaining({
        nodeId: 'node-1',
        tabId: 42,
        extensionInstanceId: PROFILE_A,
      }));
      expect(commandStore.pollCommand).toHaveBeenCalledWith('node:node-1', expect.objectContaining({
        extensionInstanceId: PROFILE_A,
        allowBrowserCommands: true,
      }));
    });

    it('keeps one profile working after the other profile\'s native host disconnects', async () => {
      const { bridge, commandStore, contactState } = makeBridge();
      await bridge.pollCommand('node-1', { ...runtimeA, timeoutMs: 1_000 }, null);
      await bridge.pollCommand('node-1', { ...runtimeB, timeoutMs: 1_000 }, null);

      bridge.extensionDisconnected('node-1', { reason: 'native_host_stdin_eof', extensionInstanceId: PROFILE_B });
      commandStore.pollCommand.mockClear();
      await bridge.pollCommand('node-1', { ...runtimeA, timeoutMs: 1_000 }, null);

      expect(commandStore.pollCommand).toHaveBeenCalledWith('node:node-1', expect.objectContaining({
        extensionInstanceId: PROFILE_A,
        allowBrowserCommands: true,
        allowSecureCredentialCommands: true,
      }));
      expect(contactState.getLastDisconnect('node-1')?.reason).toBe('native_host_stdin_eof');
    });

    it('keeps a node on pre-id behaviour while a new native host runs behind an old relay', async () => {
      const { bridge, service } = makeBridge();
      // An old relay forwards the id inside the tab payload and not beside it.
      const params = {
        extensionVersion: '0.2.42',
        extensionStartedAt: 1_000,
        payload: { tabId: 42, windowId: 7, url: 'https://example.com/page', extensionInstanceId: PROFILE_A },
      };

      expect(() => validateRpcParams(BrowserExtAttachTabParamsSchema, params)).not.toThrow();
      await bridge.attachTab('node-1', params as never);

      const request = service.attachExistingTab.mock.calls[0]![0] as Record<string, unknown>;
      expect(request).not.toHaveProperty('extensionInstanceId');
      expect(request).toMatchObject({ tabId: 42, nodeId: 'node-1' });
    });

    it('does not let an old id-less profile suspend a current profile\'s tabs', async () => {
      const tabStore = new BrowserExtensionTabStore({
        targetRegistry: new BrowserTargetRegistry(),
        reliabilityEvents: { record: vi.fn() },
      });
      const current = tabStore.attachTab(
        { tabId: 42, windowId: 7, url: 'https://example.com/current' },
        { nodeId: 'node-1', extensionInstanceId: PROFILE_A },
      );
      const legacy = tabStore.attachTab({ tabId: 9, windowId: 3, url: 'https://example.com/legacy' }, { nodeId: 'node-1' });
      const { bridge } = makeBridge({ tabStore });

      // A profile still on an extension too old to report a profile id (or be trusted).
      await bridge.pollCommand('node-1', { extensionVersion: '0.2.17', extensionStartedAt: 5_000, timeoutMs: 1_000 }, null);

      const suspended = (targetId: string) =>
        tabStore.listTabs().find((attachment) => attachment.targetId === targetId)?.suspendedAt;
      expect(suspended(current.targetId)).toBeUndefined();
      expect(suspended(legacy.targetId)).toBeDefined();
    });

    it('after a node drop, each profile\'s own poll restores only its own tabs', async () => {
      const tabStore = new BrowserExtensionTabStore({
        targetRegistry: new BrowserTargetRegistry(),
        reliabilityEvents: { record: vi.fn() },
      });
      const tabA = tabStore.attachTab({ tabId: 1, windowId: 7, url: 'https://example.com/a' }, { nodeId: 'node-1', extensionInstanceId: PROFILE_A });
      const tabB = tabStore.attachTab({ tabId: 2, windowId: 7, url: 'https://example.com/b' }, { nodeId: 'node-1', extensionInstanceId: PROFILE_B });
      const legacy = tabStore.attachTab({ tabId: 3, windowId: 7, url: 'https://example.com/legacy' }, { nodeId: 'node-1' });
      const { bridge } = makeBridge({ tabStore });
      const suspended = (targetId: string) =>
        tabStore.listTabs().find((attachment) => attachment.targetId === targetId)?.suspendedAt !== undefined;

      bridge.expireNode('node-1');
      expect([suspended(tabA.targetId), suspended(tabB.targetId), suspended(legacy.targetId)]).toEqual([true, true, true]);

      await bridge.pollCommand('node-1', { ...runtimeA, extensionStartedAt: 3_000, timeoutMs: 1_000 }, null);
      expect([suspended(tabA.targetId), suspended(tabB.targetId), suspended(legacy.targetId)]).toEqual([false, true, true]);

      // A compatible id-less (pre-0.2.42) poll restores only id-less tabs.
      await bridge.pollCommand('node-1', { extensionVersion: '0.2.41', extensionStartedAt: 4_000, timeoutMs: 1_000 }, null);
      expect([suspended(tabB.targetId), suspended(legacy.targetId)]).toEqual([true, false]);

      await bridge.pollCommand('node-1', { ...runtimeB, extensionStartedAt: 5_000, timeoutMs: 1_000 }, null);
      expect(suspended(tabB.targetId)).toBe(false);
    });

    it('suspends only the profile running an incompatible extension', async () => {
      const { bridge, tabStore } = makeBridge();

      await bridge.pollCommand('node-1', { ...runtimeB, extensionVersion: '0.2.17', timeoutMs: 1_000 }, null);
      await bridge.pollCommand('node-1', { ...runtimeA, timeoutMs: 1_000 }, null);

      expect(tabStore.suspendNode).toHaveBeenCalledWith('node-1', PROFILE_B);
      expect(tabStore.suspendNode).not.toHaveBeenCalledWith('node-1', PROFILE_A);
      expect(tabStore.restoreNode).toHaveBeenCalledWith('node-1', PROFILE_A);
    });
  });
});
