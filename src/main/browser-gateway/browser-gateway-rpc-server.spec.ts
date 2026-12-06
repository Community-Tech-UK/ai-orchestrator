import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BrowserGatewayRpcServer } from './browser-gateway-rpc-server';
import type { BrowserGatewayAttachExistingTabRequest, BrowserGatewayNavigateRequest } from './browser-gateway-service-types';
import type { BrowserGatewayResult } from '@contracts/types/browser';
import { createBrowserMcpTools } from './browser-mcp-tools';
import { BrowserReliabilityEvents, getBrowserReliabilityEvents } from './browser-reliability-events';
import {
  BROWSER_GATEWAY_RPC_PROTOCOL_VERSION,
  computeBrowserToolSurfaceHash,
} from './browser-rpc-contract';
import { BrowserToolRevealStore } from './browser-tool-reveal-store';
import { BrowserExtensionCommandStore } from './browser-extension-command-store';
import { BrowserExtensionContactState } from './browser-extension-contact-state';

describe('BrowserGatewayRpcServer', () => {
  it('rejects unknown instance ids before reaching the gateway', async () => {
    const navigate = vi.fn();
    const server = new BrowserGatewayRpcServer({
      service: { navigate },
      userDataPath: '/tmp',
      isKnownLocalInstance: () => false,
      registerCleanup: vi.fn(),
    });

    await expect(
      server.handleRequest({
        jsonrpc: '2.0',
        id: 1,
        method: 'browser.navigate',
        params: {
          instanceId: 'unknown',
          payload: {
            profileId: 'profile-1',
            targetId: 'target-1',
            url: 'http://localhost:4567',
          },
        },
      }),
    ).rejects.toThrow(/unknown browser gateway instance/);
    expect(navigate).not.toHaveBeenCalled();
  });

  it('rejects instance ids by default unless the app supplies a known-instance validator', async () => {
    const navigate = vi.fn();
    const server = new BrowserGatewayRpcServer({
      service: { navigate },
      userDataPath: '/tmp',
      registerCleanup: vi.fn(),
    });

    await expect(
      server.handleRequest({
        jsonrpc: '2.0',
        id: 1,
        method: 'browser.navigate',
        params: {
          instanceId: 'instance-1',
          provider: 'copilot',
          payload: {
            profileId: 'profile-1',
            targetId: 'target-1',
            url: 'http://localhost:4567',
          },
        },
      }),
    ).rejects.toThrow(/unknown browser gateway instance/);
    expect(navigate).not.toHaveBeenCalled();
  });

  it('rejects oversized payloads', async () => {
    const server = new BrowserGatewayRpcServer({
      service: { navigate: vi.fn() },
      userDataPath: '/tmp',
      isKnownLocalInstance: () => true,
      registerCleanup: vi.fn(),
      maxPayloadBytes: 10,
    });

    await expect(
      server.handleRequest({
        jsonrpc: '2.0',
        id: 1,
        method: 'browser.navigate',
        params: {
          instanceId: 'instance-1',
          provider: 'copilot',
          payload: {
            profileId: 'profile-1',
            targetId: 'target-1',
            url: 'http://localhost:4567/too-large',
          },
        },
      }),
    ).rejects.toThrow(/payload too large/);
  });

  it('limits cumulative payload bytes per instance within the rate window', async () => {
    const navigate = vi.fn(async () => ({ decision: 'allowed', outcome: 'ok' })) as unknown as (
      request: BrowserGatewayNavigateRequest,
    ) => Promise<BrowserGatewayResult<null>>;
    const server = new BrowserGatewayRpcServer({
      service: { navigate },
      userDataPath: '/tmp',
      isKnownLocalInstance: () => true,
      registerCleanup: vi.fn(),
      maxPayloadBytes: 512,
      rateLimit: { maxRequests: 10, maxBytes: 300, windowMs: 10_000 },
    });
    const request = {
      jsonrpc: '2.0' as const,
      method: 'browser.navigate',
      params: {
        instanceId: 'instance-1',
        provider: 'copilot',
        payload: {
          profileId: 'profile-1',
          targetId: 'target-1',
          url: `https://example.com/${'x'.repeat(80)}`,
        },
      },
    };

    await server.handleRequest({ ...request, id: 1 });
    await expect(server.handleRequest({ ...request, id: 2 })).rejects.toThrow(
      'Browser Gateway RPC byte rate limit exceeded',
    );
    expect(navigate).toHaveBeenCalledTimes(1);
  });

  it('rejects invalid schemas and forwards valid calls', async () => {
    const navigate = vi.fn().mockResolvedValue({ decision: 'allowed' });
    const server = new BrowserGatewayRpcServer({
      service: { navigate },
      userDataPath: '/tmp',
      isKnownLocalInstance: () => true,
      registerCleanup: vi.fn(),
    });

    await expect(
      server.handleRequest({
        jsonrpc: '2.0',
        id: 1,
        method: 'browser.navigate',
        params: {
          instanceId: 'instance-1',
          payload: {
            profileId: 'profile-1',
          },
        },
      }),
    ).rejects.toThrow(/Invalid browser gateway RPC payload/);

    await expect(
      server.handleRequest({
        jsonrpc: '2.0',
        id: 2,
        method: 'browser.navigate',
        params: {
          instanceId: 'instance-1',
          provider: 'copilot',
          payload: {
            profileId: 'profile-1',
            targetId: 'target-1',
            url: 'http://localhost:4567',
          },
        },
      }),
    ).resolves.toEqual({ decision: 'allowed' });
    expect(navigate).toHaveBeenCalledWith({
      instanceId: 'instance-1',
      provider: 'copilot',
      profileId: 'profile-1',
      targetId: 'target-1',
      url: 'http://localhost:4567',
    });
  });

  it('returns the compact tab listing to agents on browser.list_targets', async () => {
    const fullTarget = {
      id: 'target-1',
      targetId: 'target-1',
      profileId: 'profile-1',
      pageId: 'page-1',
      driver: 'extension',
      windowId: 7,
      tabIndex: 2,
      pinned: false,
      lastSeenAt: 1_700_000_000_000,
      lastConfirmedAt: 1_700_000_000_001,
      title: 'x'.repeat(200),
      url: 'https://example.com/',
      status: 'selected',
    };
    const listTargets = vi.fn().mockResolvedValue({ decision: 'allowed', outcome: 'succeeded', data: [fullTarget] });
    const server = new BrowserGatewayRpcServer({
      service: { listTargets },
      userDataPath: '/tmp',
      isKnownLocalInstance: () => true,
      registerCleanup: vi.fn(),
    });

    const result = (await server.handleRequest({
      jsonrpc: '2.0',
      id: 1,
      method: 'browser.list_targets',
      params: { instanceId: 'instance-1', payload: {} },
    })) as BrowserGatewayResult<Array<Record<string, unknown>>>;

    expect(listTargets).toHaveBeenCalledOnce();
    expect(result.decision).toBe('allowed');
    const [target] = result.data ?? [];
    expect(target).toMatchObject({
      targetId: 'target-1',
      profileId: 'profile-1',
      url: 'https://example.com/',
      status: 'selected',
    });
    expect((target['title'] as string).length).toBeLessThan(fullTarget.title.length);
    for (const dropped of ['id', 'pageId', 'driver', 'windowId', 'tabIndex', 'pinned', 'lastSeenAt', 'lastConfirmedAt']) {
      expect(target).not.toHaveProperty(dropped);
    }
  });

  it('handles durable browser workflow checkpoint save and resume RPC calls', async () => {
    const checkpointStore = {
      saveStep: vi.fn(async (input: {
        ownerId: string;
        workflowId: string;
        stepId: string;
        pageFingerprint: string;
        resultSummary?: string;
        completedAt?: number;
      }) => ({
        ownerId: input.ownerId,
        workflowId: input.workflowId,
        updatedAt: input.completedAt ?? 123,
        steps: [{
          stepId: input.stepId,
          completedAt: input.completedAt ?? 123,
          pageFingerprint: input.pageFingerprint,
          resultSummary: input.resultSummary,
        }],
      })),
      get: vi.fn(async (ownerId: string, workflowId: string) => ({
        ownerId,
        workflowId,
        updatedAt: 123,
        steps: [{
          stepId: 'create-app',
          completedAt: 123,
          pageFingerprint: 'url:/console/app|saved:true',
        }],
      })),
    };
    const server = new BrowserGatewayRpcServer({
      service: {},
      userDataPath: '/tmp',
      isKnownLocalInstance: () => true,
      registerCleanup: vi.fn(),
      checkpointStore,
    });

    await expect(server.handleRequest({
      jsonrpc: '2.0',
      id: 1,
      method: 'browser.checkpoint_save',
      params: {
        instanceId: 'instance-1',
        payload: {
          workflowId: 'new-app/com.example.app',
          stepId: 'create-app',
          pageFingerprint: 'url:/console/app|saved:true',
          resultSummary: 'App record saved',
          completedAt: 123,
        },
      },
    })).resolves.toMatchObject({
      workflowId: 'new-app/com.example.app',
      steps: [{ stepId: 'create-app' }],
    });
    await expect(server.handleRequest({
      jsonrpc: '2.0',
      id: 2,
      method: 'browser.checkpoint_resume',
      params: {
        instanceId: 'instance-1',
        payload: {
          workflowId: 'new-app/com.example.app',
        },
      },
    })).resolves.toMatchObject({
      workflowId: 'new-app/com.example.app',
      steps: [{ pageFingerprint: 'url:/console/app|saved:true' }],
    });
    expect(checkpointStore.saveStep).toHaveBeenCalledWith({
      ownerId: 'instance-1',
      workflowId: 'new-app/com.example.app',
      stepId: 'create-app',
      pageFingerprint: 'url:/console/app|saved:true',
      resultSummary: 'App record saved',
      completedAt: 123,
    });
    expect(checkpointStore.get).toHaveBeenCalledWith(
      'instance-1',
      'new-app/com.example.app',
    );
  });

  it('rejects arbitrary checkpoint result objects that could persist secrets', async () => {
    const server = new BrowserGatewayRpcServer({
      service: {},
      userDataPath: '/tmp',
      isKnownLocalInstance: () => true,
      registerCleanup: vi.fn(),
      checkpointStore: {
        saveStep: vi.fn(),
        get: vi.fn(),
      },
    });

    await expect(server.handleRequest({
      jsonrpc: '2.0',
      id: 1,
      method: 'browser.checkpoint_save',
      params: {
        instanceId: 'instance-1',
        payload: {
          workflowId: 'new-app/com.example.app',
          stepId: 'create-app',
          pageFingerprint: 'saved',
          result: { password: 'must-not-persist' },
        },
      },
    })).rejects.toThrow('Invalid browser gateway RPC payload');
  });

  it('validates and forwards managed profile creation calls', async () => {
    const createProfile = vi.fn().mockResolvedValue({ decision: 'allowed' });
    const server = new BrowserGatewayRpcServer({
      service: { createProfile },
      userDataPath: '/tmp',
      isKnownLocalInstance: () => true,
      registerCleanup: vi.fn(),
    });

    await expect(
      server.handleRequest({
        jsonrpc: '2.0',
        id: 1,
        method: 'browser.create_profile',
        params: {
          instanceId: 'instance-1',
          provider: 'claude',
          payload: {
            label: 'Google Play',
            mode: 'session',
            browser: 'chrome',
            allowedOrigins: [
              {
                scheme: 'https',
                hostPattern: 'play.google.com',
                includeSubdomains: true,
              },
            ],
            defaultUrl: 'https://play.google.com/console',
          },
        },
      }),
    ).resolves.toEqual({ decision: 'allowed' });
    expect(createProfile).toHaveBeenCalledWith({
      instanceId: 'instance-1',
      provider: 'claude',
      label: 'Google Play',
      mode: 'session',
      browser: 'chrome',
      allowedOrigins: [
        {
          scheme: 'https',
          hostPattern: 'play.google.com',
          includeSubdomains: true,
        },
      ],
      defaultUrl: 'https://play.google.com/console',
    });
  });

  it('validates and forwards find-or-open calls for provider browser tasks', async () => {
    const findOrOpen = vi.fn().mockResolvedValue({ decision: 'allowed' });
    const server = new BrowserGatewayRpcServer({
      service: { findOrOpen },
      userDataPath: '/tmp',
      isKnownLocalInstance: () => true,
      registerCleanup: vi.fn(),
    });

    await expect(
      server.handleRequest({
        jsonrpc: '2.0',
        id: 1,
        method: 'browser.find_or_open',
        params: {
          instanceId: 'instance-1',
          provider: 'claude',
          payload: {
            url: 'https://play.google.com/console',
            titleHint: 'Google Play Console',
            computer: 'Windows PC',
          },
        },
      }),
    ).resolves.toEqual({ decision: 'allowed' });
    expect(findOrOpen).toHaveBeenCalledWith({
      instanceId: 'instance-1',
      provider: 'claude',
      url: 'https://play.google.com/console',
      titleHint: 'Google Play Console',
      computer: 'Windows PC',
    });

    await expect(
      server.handleRequest({
        jsonrpc: '2.0',
        id: 2,
        method: 'browser.find_or_open',
        params: {
          instanceId: 'instance-1',
          payload: {
            url: 'file:///etc/passwd',
          },
        },
      }),
    ).rejects.toThrow(/Invalid browser gateway RPC payload/);
  });

  it('routes authenticated browser payloads before validation and dispatch', async () => {
    const findOrOpen = vi.fn().mockResolvedValue({ decision: 'allowed' });
    const routeBrowserRequest = vi.fn((_method: string, payload: Record<string, unknown>) => ({
      ...payload,
      computer: 'windows-pc',
      nodeId: 'windows-node',
    }));
    const server = new BrowserGatewayRpcServer({
      service: { findOrOpen },
      userDataPath: '/tmp',
      isKnownLocalInstance: () => true,
      registerCleanup: vi.fn(),
      routeBrowserRequest,
    });

    await server.handleRequest({
      jsonrpc: '2.0',
      id: 1,
      method: 'browser.find_or_open',
      params: {
        instanceId: 'instance-1',
        provider: 'codex',
        payload: { url: 'https://example.test', computer: 'local' },
      },
    });

    expect(routeBrowserRequest).toHaveBeenCalledWith(
      'browser.find_or_open',
      { url: 'https://example.test', computer: 'local' },
      'instance-1',
    );
    expect(findOrOpen).toHaveBeenCalledWith({
      instanceId: 'instance-1',
      provider: 'codex',
      url: 'https://example.test',
      computer: 'windows-pc',
      nodeId: 'windows-node',
    });
  });

  it('applies routing before unattended check-session dispatch', async () => {
    const routeBrowserRequest = vi.fn(() => {
      throw new Error('browser_local_target_blocked_by_remote_auto_offload');
    });
    const snapshot = vi.fn();
    const server = new BrowserGatewayRpcServer({
      service: { snapshot },
      userDataPath: '/tmp',
      isKnownLocalInstance: () => true,
      registerCleanup: vi.fn(),
      routeBrowserRequest,
    });

    await expect(server.handleRequest({
      jsonrpc: '2.0',
      id: 1,
      method: 'browser.check_session',
      params: {
        instanceId: 'instance-1',
        payload: { profileId: 'local-profile', targetId: 'local-target' },
      },
    })).rejects.toThrow('browser_local_target_blocked_by_remote_auto_offload');
    expect(routeBrowserRequest).toHaveBeenCalledWith(
      'browser.check_session',
      { profileId: 'local-profile', targetId: 'local-target' },
      'instance-1',
    );
    expect(snapshot).not.toHaveBeenCalled();
  });

  it('validates native-host token and forwards existing-tab attachment calls without a provider instance id', async () => {
    const attachExistingTab = vi.fn().mockResolvedValue({ decision: 'allowed' });
    const server = new BrowserGatewayRpcServer({
      service: { attachExistingTab },
      userDataPath: '/tmp',
      extensionToken: 'native-token',
      registerCleanup: vi.fn(),
    });

    await expect(
      server.handleRequest({
        jsonrpc: '2.0',
        id: 1,
        method: 'browser.extension_attach_tab',
        params: {
          extensionToken: 'native-token',
          extensionOrigin: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/',
          payload: {
            tabId: 42,
            windowId: 7,
            url: 'https://play.google.com/console',
            title: 'Google Play Console',
            text: 'Release dashboard',
            screenshotBase64: 'cG5n',
            capturedAt: 1000,
            extensionVersion: '0.2.18',
            extensionStartedAt: 1_700_000_000_000,
          },
        },
      }),
    ).resolves.toEqual({ decision: 'allowed' });
    expect(attachExistingTab).toHaveBeenCalledWith({
      provider: 'orchestrator',
      extensionOrigin: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/',
      tabId: 42,
      windowId: 7,
      url: 'https://play.google.com/console',
      title: 'Google Play Console',
      text: 'Release dashboard',
      screenshotBase64: 'cG5n',
      capturedAt: 1000,
    });
  });

  it('routes an empty tab inventory to the gateway reconcile with the reporting Chrome profile', async () => {
    const reconcileEmptyTabInventory = vi.fn().mockReturnValue({ pruned: 1 });
    const attachExistingTab = vi.fn();
    const server = new BrowserGatewayRpcServer({
      service: { attachExistingTab, reconcileEmptyTabInventory },
      userDataPath: '/tmp',
      extensionToken: 'native-token',
      registerCleanup: vi.fn(),
    });

    await expect(server.handleRequest({
      jsonrpc: '2.0',
      id: 1,
      method: 'browser.extension_attach_tab',
      params: {
        extensionToken: 'native-token',
        payload: {
          emptyInventory: true,
          extensionVersion: '0.2.63',
          extensionStartedAt: 1_700_000_000_000,
          extensionInstanceId: 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa',
        },
      },
    })).resolves.toEqual({ pruned: 1 });
    expect(reconcileEmptyTabInventory).toHaveBeenCalledWith({ extensionInstanceId: 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa' });
    expect(attachExistingTab).not.toHaveBeenCalled();
  });

  it('lets an authorized extension native host poll queued commands and report results', async () => {
    const extensionCommandStore = {
      pollCommand: vi.fn().mockResolvedValue({
        id: 'command-1',
        command: 'click',
        target: {
          tabId: 42,
          windowId: 7,
          profileId: 'existing-profile-42',
          targetId: 'existing-tab-42',
        },
        payload: { selector: '#continue' },
        createdAt: 1234,
      }),
      resolveCommand: vi.fn(),
    };
    const server = new BrowserGatewayRpcServer({
      service: {},
      userDataPath: '/tmp',
      extensionToken: 'native-token',
      extensionCommandStore,
      registerCleanup: vi.fn(),
    } as unknown as ConstructorParameters<typeof BrowserGatewayRpcServer>[0] & {
      extensionCommandStore: typeof extensionCommandStore;
    });

    await expect(
      server.handleRequest({
        jsonrpc: '2.0',
        id: 1,
        method: 'browser.extension_poll_command',
        params: {
          extensionToken: 'native-token',
          payload: {
            timeoutMs: 25,
            extensionVersion: '0.2.18',
            extensionStartedAt: 1_700_000_000_000,
          },
        },
      }),
    ).resolves.toMatchObject({
      id: 'command-1',
      command: 'click',
      target: {
        tabId: 42,
        windowId: 7,
      },
      payload: { selector: '#continue' },
    });
    expect(extensionCommandStore.pollCommand).toHaveBeenCalledWith({
      timeoutMs: 25,
      allowBrowserCommands: true,
      allowSecureCredentialCommands: true,
    });

    await expect(
      server.handleRequest({
        jsonrpc: '2.0',
        id: 2,
        method: 'browser.extension_command_result',
        params: {
          extensionToken: 'native-token',
          payload: {
            commandId: 'command-1',
            ok: true,
            extensionVersion: '0.2.18',
            extensionStartedAt: 1_700_000_000_000,
            result: {
              text: 'Continue',
            },
          },
        },
      }),
    ).resolves.toEqual({ ok: true });
    expect(extensionCommandStore.resolveCommand).toHaveBeenCalledWith({
      commandId: 'command-1',
      ok: true,
      result: {
        text: 'Continue',
      },
    });
  });

  it('returns no queued credential value to an incompatible authenticated local poll', async () => {
    const extensionCommandStore = new BrowserExtensionCommandStore();
    const pending = extensionCommandStore.sendCommand({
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
    const server = new BrowserGatewayRpcServer({
      service: {},
      userDataPath: '/tmp',
      extensionToken: 'native-token',
      extensionCommandStore,
      registerCleanup: vi.fn(),
    });

    await expect(server.handleRequest({
      jsonrpc: '2.0',
      id: 1,
      method: 'browser.extension_poll_command',
      params: {
        extensionToken: 'native-token',
        payload: {
          timeoutMs: 25,
          extensionVersion: '0.2.2',
          extensionStartedAt: 2_000,
        },
      },
    })).resolves.toBeNull();
    await rejection;
  });

  it('rejects incompatible local inventory before page-controlled metadata reaches the service', async () => {
    const attachExistingTab = vi.fn();
    const server = new BrowserGatewayRpcServer({
      service: { attachExistingTab },
      userDataPath: '/tmp',
      extensionToken: 'native-token',
      registerCleanup: vi.fn(),
    });

    await expect(server.handleRequest({
      jsonrpc: '2.0',
      id: 1,
      method: 'browser.extension_attach_tab',
      params: {
        extensionToken: 'native-token',
        payload: {
          tabId: 42,
          windowId: 7,
          url: 'https://example.test/MODEL_VISIBLE_TEST_MARKER',
          title: 'MODEL_VISIBLE_TEST_MARKER',
          text: 'MODEL_VISIBLE_TEST_MARKER',
          extensionVersion: '0.2.2',
          extensionStartedAt: 2_000,
        },
      },
    })).rejects.toThrow('browser_extension_runtime_incompatible');
    expect(attachExistingTab).not.toHaveBeenCalled();
  });

  it('discards a downgraded local command result instead of resolving page data', async () => {
    const extensionCommandStore = {
      pollCommand: vi.fn().mockResolvedValue(null),
      resolveCommand: vi.fn(),
      markReceived: vi.fn(),
    };
    const server = new BrowserGatewayRpcServer({
      service: {},
      userDataPath: '/tmp',
      extensionToken: 'native-token',
      extensionCommandStore,
      registerCleanup: vi.fn(),
    } as unknown as ConstructorParameters<typeof BrowserGatewayRpcServer>[0]);

    await server.handleRequest({
      jsonrpc: '2.0',
      id: 1,
      method: 'browser.extension_poll_command',
      params: {
        extensionToken: 'native-token',
        payload: {
          timeoutMs: 25,
          extensionVersion: '0.2.18',
          extensionStartedAt: 1_000,
        },
      },
    });
    await server.handleRequest({
      jsonrpc: '2.0',
      id: 2,
      method: 'browser.extension_command_result',
      params: {
        extensionToken: 'native-token',
        payload: {
          commandId: 'command-1',
          ok: true,
          extensionVersion: '0.2.2',
          extensionStartedAt: 2_000,
          result: { text: 'MODEL_VISIBLE_TEST_MARKER' },
        },
      },
    });

    expect(extensionCommandStore.resolveCommand).toHaveBeenCalledWith({
      commandId: 'command-1',
      ok: false,
      error: 'browser_extension_runtime_incompatible',
    });
    expect(JSON.stringify(extensionCommandStore.resolveCommand.mock.calls)).not.toContain(
      'MODEL_VISIBLE_TEST_MARKER',
    );
  });

  it('restores a reconnectable local tombstone when the same generation polls complete evidence', async () => {
    const extensionCommandStore = {
      pollCommand: vi.fn().mockResolvedValue(null),
      resolveCommand: vi.fn(),
      markReceived: vi.fn(),
    };
    const contactState = new BrowserExtensionContactState({ now: () => 1_000 });
    const server = new BrowserGatewayRpcServer({
      service: {},
      userDataPath: '/tmp',
      extensionToken: 'native-token',
      extensionCommandStore,
      extensionContactState: contactState,
      registerCleanup: vi.fn(),
    } as unknown as ConstructorParameters<typeof BrowserGatewayRpcServer>[0]);
    const poll = (payload: Record<string, unknown> = {
      timeoutMs: 25,
      extensionVersion: '0.2.18',
      extensionStartedAt: 2_000,
    }) => server.handleRequest({
      jsonrpc: '2.0',
      method: 'browser.extension_poll_command',
      params: {
        extensionToken: 'native-token',
        payload,
      },
    });

    await poll();
    await server.handleRequest({
      jsonrpc: '2.0',
      method: 'browser.extension_disconnected',
      params: {
        extensionToken: 'native-token',
        payload: { reason: 'native_host_stdin_eof' },
      },
    });
    expect(contactState.getExtensionRuntime('local')).toEqual({ extensionStartedAt: 2_000 });

    await poll({ timeoutMs: 25, extensionStartedAt: 2_000 });
    expect(contactState.getExtensionRuntime('local')).toEqual({ extensionStartedAt: 2_000 });
    expect(extensionCommandStore.pollCommand).toHaveBeenLastCalledWith({
      timeoutMs: 25,
      allowBrowserCommands: false,
      allowSecureCredentialCommands: false,
    });

    await poll();
    expect(contactState.getExtensionRuntime('local')).toEqual({
      extensionVersion: '0.2.18',
      extensionStartedAt: 2_000,
    });
    expect(extensionCommandStore.pollCommand).toHaveBeenLastCalledWith({
      timeoutMs: 25,
      allowBrowserCommands: true,
      allowSecureCredentialCommands: true,
    });
  });

  it('marks local commands received and records local extension disconnects', async () => {
    const extensionCommandStore = {
      pollCommand: vi.fn(async () => null),
      validateCommandHandoff: vi.fn(() => true),
      resolveCommand: vi.fn(),
      markReceived: vi.fn(),
    };
    const onExtensionDisconnected = vi.fn();
    const server = new BrowserGatewayRpcServer({
      service: {},
      userDataPath: '/tmp',
      extensionToken: 'native-token',
      extensionCommandStore,
      onExtensionDisconnected,
      registerCleanup: vi.fn(),
    });

    await expect(
      server.handleRequest({
        jsonrpc: '2.0',
        id: 1,
        method: 'browser.extension_command_received',
        params: {
          extensionToken: 'native-token',
          payload: {
            commandId: 'command-1',
            extensionVersion: '0.2.18',
            extensionStartedAt: 1_000,
          },
        },
      }),
    ).resolves.toEqual({ ok: true });
    expect(extensionCommandStore.markReceived).toHaveBeenCalledWith('local', 'command-1');

    await expect(
      server.handleRequest({
        jsonrpc: '2.0',
        id: 2,
        method: 'browser.extension_command_received',
        params: {
          extensionToken: 'native-token',
          payload: {},
        },
      }),
    ).rejects.toThrow(/Invalid browser gateway RPC payload/);

    await expect(
      server.handleRequest({
        jsonrpc: '2.0',
        id: 3,
        method: 'browser.extension_disconnected',
        params: {
          extensionToken: 'native-token',
          payload: { reason: 'native_host_stdin_eof' },
        },
      }),
    ).resolves.toEqual({ ok: true });
    expect(onExtensionDisconnected).toHaveBeenCalledWith('native_host_stdin_eof');
  });

  it('routes local polls, tab reports and disconnects by Chrome profile', async () => {
    const PROFILE_A = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';
    const PROFILE_B = 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb';
    const extensionCommandStore = {
      pollCommand: vi.fn(async () => null),
      validateCommandHandoff: vi.fn(() => true),
      resolveCommand: vi.fn(),
      markReceived: vi.fn(),
    };
    const attachExistingTab = vi.fn(async (_request: BrowserGatewayAttachExistingTabRequest) => ({ ok: true }) as never);
    const extensionContactState = new BrowserExtensionContactState();
    const server = new BrowserGatewayRpcServer({
      service: { attachExistingTab },
      userDataPath: '/tmp',
      extensionToken: 'native-token',
      extensionCommandStore,
      extensionContactState,
      registerCleanup: vi.fn(),
    });
    const evidence = (extensionInstanceId: string, extensionStartedAt: number) => ({
      extensionVersion: '0.2.42',
      extensionStartedAt,
      extensionInstanceId,
    });
    const call = (method: string, payload: Record<string, unknown>) => server.handleRequest({
      jsonrpc: '2.0',
      id: 1,
      method,
      params: { extensionToken: 'native-token', payload },
    });

    await call('browser.extension_poll_command', { timeoutMs: 1, ...evidence(PROFILE_A, 100) });
    await call('browser.extension_poll_command', { timeoutMs: 1, ...evidence(PROFILE_B, 200) });
    await call('browser.extension_attach_tab', {
      tabId: 42,
      windowId: 7,
      url: 'https://example.com/',
      ...evidence(PROFILE_A, 100),
    });
    await call('browser.extension_disconnected', {
      reason: 'native_host_stdin_eof',
      extensionInstanceId: PROFILE_B,
    });
    await call('browser.extension_poll_command', { timeoutMs: 1, ...evidence(PROFILE_A, 100) });

    expect(extensionCommandStore.pollCommand).toHaveBeenNthCalledWith(1, expect.objectContaining({
      extensionInstanceId: PROFILE_A,
      allowBrowserCommands: true,
    }));
    expect(extensionCommandStore.pollCommand).toHaveBeenNthCalledWith(2, expect.objectContaining({
      extensionInstanceId: PROFILE_B,
    }));
    // Profile B closing does not cost profile A its trust.
    expect(extensionCommandStore.pollCommand).toHaveBeenNthCalledWith(3, expect.objectContaining({
      extensionInstanceId: PROFILE_A,
      allowBrowserCommands: true,
    }));
    expect(attachExistingTab).toHaveBeenCalledWith(expect.objectContaining({
      tabId: 42,
      extensionInstanceId: PROFILE_A,
    }));
    expect(attachExistingTab.mock.calls[0]![0]).not.toHaveProperty('extensionStartedAt');
  });

  it('keeps the command channel open while Chrome profiles report many tabs', async () => {
    const PROFILE_A = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';
    const PROFILE_B = 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb';
    const extensionCommandStore = {
      pollCommand: vi.fn(async () => null),
      validateCommandHandoff: vi.fn(() => true),
      resolveCommand: vi.fn(),
      markReceived: vi.fn(),
    };
    const attachExistingTab = vi.fn(async (_request: BrowserGatewayAttachExistingTabRequest) => ({ ok: true }) as never);
    const server = new BrowserGatewayRpcServer({
      service: { attachExistingTab },
      userDataPath: '/tmp',
      extensionToken: 'native-token',
      extensionCommandStore,
      extensionContactState: new BrowserExtensionContactState(),
      registerCleanup: vi.fn(),
    });
    const call = (method: string, payload: Record<string, unknown>) => server.handleRequest({
      jsonrpc: '2.0',
      id: 1,
      method,
      params: { extensionToken: 'native-token', extensionOrigin: 'chrome-extension://harness/', payload },
    });
    const evidence = (extensionInstanceId: string) => ({
      extensionVersion: '0.2.42',
      extensionStartedAt: 100,
      extensionInstanceId,
    });

    // The extension reports up to 40 tabs per inventory, one RPC per tab.
    for (const profile of [PROFILE_A, PROFILE_B]) {
      for (let tabId = 1; tabId <= 40; tabId += 1) {
        await call('browser.extension_attach_tab', {
          tabId,
          windowId: 7,
          url: `https://example.test/${tabId}`,
          ...evidence(profile),
        });
      }
    }

    // Polls and results must still get through in the same window.
    await expect(call('browser.extension_poll_command', { timeoutMs: 1, ...evidence(PROFILE_A) })).resolves.toBeNull();
    await expect(call('browser.extension_poll_command', { timeoutMs: 1, ...evidence(PROFILE_B) })).resolves.toBeNull();
    expect(attachExistingTab).toHaveBeenCalledTimes(80);

    // Still a limit: a runaway profile is stopped, and only that profile.
    for (let poll = 1; poll < 30; poll += 1) {
      await call('browser.extension_poll_command', { timeoutMs: 1, ...evidence(PROFILE_A) });
    }
    await expect(call('browser.extension_poll_command', { timeoutMs: 1, ...evidence(PROFILE_A) }))
      .rejects.toThrow('Browser Gateway RPC rate limit exceeded');
    await expect(call('browser.extension_poll_command', { timeoutMs: 1, ...evidence(PROFILE_B) })).resolves.toBeNull();
  });

  it('still bounds tab reports per profile and the number of rate buckets', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(1_000_000);
      const extensionCommandStore = {
        pollCommand: vi.fn(async () => null),
        validateCommandHandoff: vi.fn(() => true),
        resolveCommand: vi.fn(),
        markReceived: vi.fn(),
      };
      const server = new BrowserGatewayRpcServer({
        service: { attachExistingTab: vi.fn(async () => ({ ok: true }) as never) },
        userDataPath: '/tmp',
        extensionToken: 'native-token',
        extensionCommandStore,
        extensionContactState: new BrowserExtensionContactState(),
        registerCleanup: vi.fn(),
      });
      const call = (method: string, payload: Record<string, unknown>) => server.handleRequest({
        jsonrpc: '2.0',
        id: 1,
        method,
        params: { extensionToken: 'native-token', extensionOrigin: 'chrome-extension://harness/', payload },
      });
      const evidence = (extensionInstanceId: string) => ({
        extensionVersion: '0.2.42',
        extensionStartedAt: 100,
        extensionInstanceId,
      });
      const attach = (profile: string, tabId: number) => call('browser.extension_attach_tab', {
        tabId,
        windowId: 7,
        url: `https://example.test/${tabId}`,
        ...evidence(profile),
      });

      for (let tabId = 1; tabId <= 120; tabId += 1) {
        await attach('aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa', tabId);
      }
      await expect(attach('aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa', 121))
        .rejects.toThrow('Browser Gateway RPC rate limit exceeded');

      // A caller minting a fresh profile id per request cannot grow the map without bound.
      const minted = (index: number) => `minted-profile-${String(index).padStart(6, '0')}`;
      let refusedAt: number | undefined;
      for (let index = 0; index < 400 && refusedAt === undefined; index += 1) {
        try {
          await call('browser.extension_poll_command', { timeoutMs: 1, ...evidence(minted(index)) });
        } catch (error) {
          expect(String(error)).toContain('rate limit exceeded');
          refusedAt = index;
        }
      }
      expect(refusedAt).toBeDefined();
      expect(refusedAt!).toBeLessThan(300);

      // Once the window passes, idle buckets are swept and new callers get through.
      vi.setSystemTime(1_000_000 + 11_000);
      await expect(call('browser.extension_poll_command', { timeoutMs: 1, ...evidence(minted(999)) }))
        .resolves.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('passes the full tab list of an inventory on to the gateway and refuses a malformed one', async () => {
    const attachExistingTab = vi.fn().mockReturnValue({ ok: true });
    const server = new BrowserGatewayRpcServer({
      service: { attachExistingTab },
      userDataPath: '/tmp',
      extensionToken: 'native-token',
      extensionCommandStore: { pollCommand: vi.fn(), resolveCommand: vi.fn(), markReceived: vi.fn(), validateCommandHandoff: vi.fn() },
      registerCleanup: vi.fn(),
    });
    const attach = (inventory: unknown) => server.handleRequest({
      jsonrpc: '2.0',
      id: 1,
      method: 'browser.extension_attach_tab',
      params: {
        extensionToken: 'native-token',
        payload: {
          tabId: 42, windowId: 7, url: 'https://example.com/', inventory,
          extensionVersion: '0.2.42', extensionStartedAt: 100, extensionInstanceId: 'profilea0001',
        },
      },
    });

    const inventory = {
      tabs: [{ windowId: 7, tabId: 41 }, { windowId: 7, tabId: 42 }, { windowId: 7, tabId: 43 }],
      attached: [{ windowId: 7, tabId: 41 }, { windowId: 7, tabId: 42 }],
    };
    await attach(inventory);
    expect(attachExistingTab).toHaveBeenCalledWith(expect.objectContaining({
      extensionInstanceId: 'profilea0001',
      inventory,
    }));

    await expect(attach({ ...inventory, tabs: [{ windowId: 7, tabId: -1 }] })).rejects.toThrow('Invalid browser gateway RPC payload');
    await expect(attach({ tabs: inventory.tabs })).rejects.toThrow('Invalid browser gateway RPC payload');
    expect(attachExistingTab).toHaveBeenCalledTimes(1);
  });

  it('records local extension contact and build evidence on every authenticated message', async () => {
    const extensionCommandStore = {
      pollCommand: vi.fn().mockResolvedValue(null),
      resolveCommand: vi.fn(),
      markReceived: vi.fn(),
    };
    const attachExistingTab = vi.fn().mockReturnValue({ ok: true });
    const onExtensionContact = vi.fn();
    const onExtensionDisconnected = vi.fn();
    const server = new BrowserGatewayRpcServer({
      service: { attachExistingTab },
      userDataPath: '/tmp',
      extensionToken: 'native-token',
      extensionCommandStore,
      onExtensionContact,
      onExtensionDisconnected,
      registerCleanup: vi.fn(),
    } as unknown as ConstructorParameters<typeof BrowserGatewayRpcServer>[0] & {
      extensionCommandStore: typeof extensionCommandStore;
    });

    await server.handleRequest({
      jsonrpc: '2.0',
      id: 1,
      method: 'browser.extension_poll_command',
      params: {
        extensionToken: 'native-token',
        payload: { timeoutMs: 25, extensionVersion: '0.2.1', extensionStartedAt: 1234 },
      },
    });
    expect(onExtensionContact).toHaveBeenNthCalledWith(1, {
      extensionVersion: '0.2.1',
      extensionStartedAt: 1234,
    });

    await server.handleRequest({
      jsonrpc: '2.0',
      id: 2,
      method: 'browser.extension_command_received',
      params: {
        extensionToken: 'native-token',
        payload: { commandId: 'command-1', extensionVersion: '0.2.1' },
      },
    });
    await server.handleRequest({
      jsonrpc: '2.0',
      id: 3,
      method: 'browser.extension_command_result',
      params: {
        extensionToken: 'native-token',
        payload: { commandId: 'command-1', ok: true },
      },
    });
    await expect(server.handleRequest({
      jsonrpc: '2.0',
      id: 4,
      method: 'browser.extension_attach_tab',
      params: {
        extensionToken: 'native-token',
        payload: { tabId: 42, windowId: 7, url: 'https://example.test/', title: 'Example' },
      },
    })).rejects.toThrow('browser_extension_runtime_incompatible');

    expect(onExtensionContact).toHaveBeenCalledTimes(4);
    // A result message without build evidence must still count as contact.
    expect(onExtensionContact).toHaveBeenNthCalledWith(3, {});

    // A disconnect is not proof of liveness and must not record contact.
    await server.handleRequest({
      jsonrpc: '2.0',
      id: 5,
      method: 'browser.extension_disconnected',
      params: { extensionToken: 'native-token', payload: { reason: 'native_host_stdin_eof' } },
    });
    expect(onExtensionContact).toHaveBeenCalledTimes(4);
    expect(onExtensionDisconnected).toHaveBeenCalledWith('native_host_stdin_eof');
  });

  it('does not record contact for extension RPC calls that fail authentication', async () => {
    const onExtensionContact = vi.fn();
    const server = new BrowserGatewayRpcServer({
      service: {},
      userDataPath: '/tmp',
      extensionToken: 'native-token',
      onExtensionContact,
      registerCleanup: vi.fn(),
    });

    await expect(
      server.handleRequest({
        jsonrpc: '2.0',
        id: 1,
        method: 'browser.extension_poll_command',
        params: { extensionToken: 'wrong-token', payload: {} },
      }),
    ).rejects.toThrow();
    expect(onExtensionContact).not.toHaveBeenCalled();
  });

  it('rejects extension RPC calls with an invalid native-host token', async () => {
    const attachExistingTab = vi.fn();
    const server = new BrowserGatewayRpcServer({
      service: { attachExistingTab },
      userDataPath: '/tmp',
      extensionToken: 'native-token',
      registerCleanup: vi.fn(),
    });

    await expect(
      server.handleRequest({
        jsonrpc: '2.0',
        id: 1,
        method: 'browser.extension_attach_tab',
        params: {
          extensionToken: 'wrong-token',
          payload: {
            tabId: 42,
            windowId: 7,
            url: 'https://play.google.com/console',
          },
        },
      }),
    ).rejects.toThrow(/invalid browser extension host token/);
    expect(attachExistingTab).not.toHaveBeenCalled();
  });

  it('validates and forwards mutating browser gateway calls', async () => {
    const click = vi.fn().mockResolvedValue({ decision: 'requires_user', requestId: 'request-1' });
    const server = new BrowserGatewayRpcServer({
      service: { click },
      userDataPath: '/tmp',
      isKnownLocalInstance: () => true,
      registerCleanup: vi.fn(),
    });

    await expect(
      server.handleRequest({
        jsonrpc: '2.0',
        id: 1,
        method: 'browser.click',
        params: {
          instanceId: 'instance-1',
          payload: {
            profileId: 'profile-1',
            targetId: 'target-1',
            selector: 'button.publish',
          },
        },
      }),
    ).resolves.toEqual({ decision: 'requires_user', requestId: 'request-1' });
    expect(click).toHaveBeenCalledWith({
      instanceId: 'instance-1',
      profileId: 'profile-1',
      targetId: 'target-1',
      selector: 'button.publish',
    });
  });

  it('forwards browser.handle_dialog and refuses fields it does not support', async () => {
    const handleDialog = vi.fn().mockResolvedValue({ decision: 'allowed', outcome: 'succeeded' });
    const server = new BrowserGatewayRpcServer({
      service: { handleDialog },
      userDataPath: '/tmp',
      isKnownLocalInstance: () => true,
      registerCleanup: vi.fn(),
    });
    const call = (payload: Record<string, unknown>) => server.handleRequest({
      jsonrpc: '2.0',
      id: 1,
      method: 'browser.handle_dialog',
      params: { instanceId: 'instance-1', payload },
    });

    await expect(call({ profileId: 'profile-1', targetId: 'target-1', accept: false }))
      .resolves.toEqual({ decision: 'allowed', outcome: 'succeeded' });
    expect(handleDialog).toHaveBeenCalledWith({
      instanceId: 'instance-1',
      profileId: 'profile-1',
      targetId: 'target-1',
      accept: false,
    });
    // A prompt answer the gateway cannot type must not be silently dropped.
    await expect(call({ profileId: 'profile-1', targetId: 'target-1', accept: true, promptText: 'x' }))
      .rejects.toThrow();
    await expect(call({ profileId: 'profile-1', targetId: 'target-1' })).rejects.toThrow();
    expect(handleDialog).toHaveBeenCalledTimes(1);
  });

  it('validates and forwards human handoff browser gateway calls', async () => {
    const requestUserLogin = vi.fn().mockResolvedValue({
      decision: 'requires_user',
      requestId: 'request-login',
    });
    const pauseForManualStep = vi.fn().mockResolvedValue({
      decision: 'requires_user',
      requestId: 'request-manual',
    });
    const server = new BrowserGatewayRpcServer({
      service: { requestUserLogin, pauseForManualStep },
      userDataPath: '/tmp',
      isKnownLocalInstance: () => true,
      registerCleanup: vi.fn(),
    });

    await expect(
      server.handleRequest({
        jsonrpc: '2.0',
        id: 1,
        method: 'browser.request_user_login',
        params: {
          instanceId: 'instance-1',
          provider: 'claude',
          payload: {
            profileId: 'profile-1',
            targetId: 'target-1',
            reason: 'Please sign in to Google Play Console.',
          },
        },
      }),
    ).resolves.toEqual({ decision: 'requires_user', requestId: 'request-login' });
    expect(requestUserLogin).toHaveBeenCalledWith({
      instanceId: 'instance-1',
      provider: 'claude',
      profileId: 'profile-1',
      targetId: 'target-1',
      reason: 'Please sign in to Google Play Console.',
    });

    await expect(
      server.handleRequest({
        jsonrpc: '2.0',
        id: 2,
        method: 'browser.pause_for_manual_step',
        params: {
          instanceId: 'instance-1',
          payload: {
            profileId: 'profile-1',
            targetId: 'target-1',
            kind: 'unsupported',
          },
        },
      }),
    ).rejects.toThrow(/Invalid browser gateway RPC payload/);

    await expect(
      server.handleRequest({
        jsonrpc: '2.0',
        id: 3,
        method: 'browser.pause_for_manual_step',
        params: {
          instanceId: 'instance-1',
          provider: 'copilot',
          payload: {
            profileId: 'profile-1',
            targetId: 'target-1',
            kind: 'two_factor',
            reason: 'Enter the authenticator code.',
          },
        },
      }),
    ).resolves.toEqual({ decision: 'requires_user', requestId: 'request-manual' });
    expect(pauseForManualStep).toHaveBeenCalledWith({
      instanceId: 'instance-1',
      provider: 'copilot',
      profileId: 'profile-1',
      targetId: 'target-1',
      kind: 'two_factor',
      reason: 'Enter the authenticator code.',
    });
  });

  it('falls back to a short temp socket path when userData is too long for Unix sockets', async () => {
    if (process.platform === 'win32') {
      return;
    }

    const longUserDataPath = path.join(
      os.tmpdir(),
      'browser-gateway-rpc-server-spec',
      'a'.repeat(140),
    );
    fs.mkdirSync(longUserDataPath, { recursive: true });
    const server = new BrowserGatewayRpcServer({
      service: {},
      userDataPath: longUserDataPath,
      isKnownLocalInstance: () => true,
      registerCleanup: vi.fn(),
    });

    await server.start();
    const socketPath = server.getSocketPath();

    expect(socketPath).toBeTruthy();
    expect(socketPath).not.toContain(longUserDataPath);
    expect(Buffer.byteLength(socketPath!, 'utf-8')).toBeLessThanOrEqual(100);

    await server.stop();
  });

  it('withdraws a credential response after handleRequest settles and before the local socket write', async () => {
    const store = new BrowserExtensionCommandStore();
    let authorized = true;
    const filling = store.sendCommand({
      command: 'type', timeoutMs: 1_000,
      payload: { selector: '#password', value: 'TEST_ONLY_PASSWORD_PLACEHOLDER', credentialOrigin: 'https://login.example.test', credentialProtection: 'password' },
      beforeDelivery: () => { if (!authorized) throw new Error('TEST_ONLY_SENSITIVE_ERROR_PLACEHOLDER'); },
    }).catch((error: unknown) => error as Error);
    const server = new BrowserGatewayRpcServer({ service: {}, userDataPath: os.tmpdir(), extensionToken: 'TEST_ONLY_NATIVE_TOKEN_PLACEHOLDER', extensionCommandStore: store, registerCleanup: vi.fn() });
    const original = server.handleRequest.bind(server);
    vi.spyOn(server, 'handleRequest').mockImplementation(async (request) => {
      const result = await original(request);
      authorized = false;
      return result;
    });
    await server.start();
    try {
      const response = await sendRaw(server.getSocketPath()!, `${JSON.stringify({ jsonrpc: '2.0', id: 'credential-poll', method: 'browser.extension_poll_command', params: { extensionToken: 'TEST_ONLY_NATIVE_TOKEN_PLACEHOLDER', payload: { timeoutMs: 1, extensionVersion: '0.2.18', extensionStartedAt: Date.now() } } })}\n`);
      expect(response).toMatchObject({ id: 'credential-poll', result: null });
      expect(await filling).toMatchObject({ message: 'credential_delivery_rejected' });
      expect(store.describeQueue('local')).toMatchObject({ queuedCount: 0, inFlightCount: 0 });
      expect(JSON.stringify(response)).not.toContain('TEST_ONLY_PASSWORD_PLACEHOLDER');
      expect(JSON.stringify(response)).not.toContain('TEST_ONLY_SENSITIVE_ERROR_PLACEHOLDER');
    } finally {
      await server.stop();
    }
  });

  it('returns a JSON-RPC error for malformed socket input', async () => {
    const server = new BrowserGatewayRpcServer({
      service: {},
      userDataPath: os.tmpdir(),
      isKnownLocalInstance: () => true,
      registerCleanup: vi.fn(),
    });

    await server.start();
    try {
      const response = await sendRaw(server.getSocketPath()!, '{not-json}\n');

      expect(response).toMatchObject({
        jsonrpc: '2.0',
        id: null,
        error: {
          message: 'Invalid Browser Gateway RPC request JSON',
        },
      });
    } finally {
      await server.stop();
    }
  });

  it('rejects raw socket requests that exceed the configured envelope limit', async () => {
    const server = new BrowserGatewayRpcServer({
      service: {},
      userDataPath: os.tmpdir(),
      isKnownLocalInstance: () => true,
      registerCleanup: vi.fn(),
      maxPayloadBytes: 1,
    });

    await server.start();
    try {
      const response = await sendRaw(
        server.getSocketPath()!,
        `${JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'browser.health',
          params: {
            instanceId: 'instance-1',
            payload: {
              value: 'x'.repeat(20_000),
            },
          },
        })}\n`,
      );

      expect(response).toMatchObject({
        jsonrpc: '2.0',
        id: null,
        error: {
          message: 'Browser Gateway RPC request too large',
        },
      });
    } finally {
      await server.stop();
    }
  });
});

describe('BrowserGatewayRpcServer forward-compatible validation', () => {
  beforeEach(() => {
    BrowserReliabilityEvents._resetForTesting();
  });

  function makeServer(service: Record<string, unknown>): BrowserGatewayRpcServer {
    return new BrowserGatewayRpcServer({
      service,
      userDataPath: '/tmp',
      isKnownLocalInstance: () => true,
      registerCleanup: vi.fn(),
    });
  }

  it('accepts the advertised optional extractionHint on browser.snapshot', async () => {
    const snapshot = vi.fn().mockResolvedValue({ decision: 'allowed' });
    const server = makeServer({ snapshot });

    await server.handleRequest({
      jsonrpc: '2.0',
      id: 1,
      method: 'browser.snapshot',
      params: {
        instanceId: 'instance-1',
        payload: {
          profileId: 'profile-1',
          targetId: 'target-1',
          extractionHint: 'campaign budget field state',
        },
      },
    });

    expect(snapshot).toHaveBeenCalledWith(
      expect.objectContaining({ extractionHint: 'campaign budget field state' }),
    );
  });

  it('strips unknown additive optional fields instead of hard-failing, and records the skew', async () => {
    const snapshot = vi.fn().mockResolvedValue({ decision: 'allowed' });
    const server = makeServer({ snapshot });

    await server.handleRequest({
      jsonrpc: '2.0',
      id: 1,
      method: 'browser.snapshot',
      params: {
        instanceId: 'instance-1',
        payload: {
          profileId: 'profile-1',
          targetId: 'target-1',
          futureOptionalField: 'from a newer bridge',
        },
      },
    });

    expect(snapshot).toHaveBeenCalledTimes(1);
    expect(snapshot.mock.calls[0][0]).not.toHaveProperty('futureOptionalField');
    const events = getBrowserReliabilityEvents().recent();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      kind: 'schema_skew_stripped',
      detail: { method: 'browser.snapshot', droppedKeys: ['futureOptionalField'] },
    });
  });

  it('still rejects type errors on known fields', async () => {
    const snapshot = vi.fn();
    const server = makeServer({ snapshot });

    await expect(server.handleRequest({
      jsonrpc: '2.0',
      id: 1,
      method: 'browser.snapshot',
      params: {
        instanceId: 'instance-1',
        payload: { profileId: 'profile-1', targetId: 42 },
      },
    })).rejects.toThrow('Invalid browser gateway RPC payload');
    expect(snapshot).not.toHaveBeenCalled();
  });

  it('never strips unknown keys from security-critical methods', async () => {
    const requestGrant = vi.fn();
    const server = makeServer({ requestGrant });

    await expect(server.handleRequest({
      jsonrpc: '2.0',
      id: 1,
      method: 'browser.request_grant',
      params: {
        instanceId: 'instance-1',
        payload: {
          profileId: 'profile-1',
          targetId: 'target-1',
          proposedGrant: {
            mode: 'per_action',
            allowedOrigins: [],
            allowedActionClasses: ['read'],
            allowExternalNavigation: false,
            autonomous: false,
          },
          restrictToSafeOrigins: true,
        },
      },
    })).rejects.toThrow('Invalid browser gateway RPC payload');
    expect(requestGrant).not.toHaveBeenCalled();
    expect(getBrowserReliabilityEvents().recent()).toHaveLength(0);
  });

  it('tolerates an advisory contract field in the params envelope', async () => {
    const snapshot = vi.fn().mockResolvedValue({ decision: 'allowed' });
    const server = makeServer({ snapshot });

    await server.handleRequest({
      jsonrpc: '2.0',
      id: 1,
      method: 'browser.snapshot',
      params: {
        instanceId: 'instance-1',
        contract: { protocolVersion: 99 },
        payload: { profileId: 'profile-1', targetId: 'target-1' },
      } as never,
    });

    expect(snapshot).toHaveBeenCalledTimes(1);
  });
});

describe('BrowserGatewayRpcServer tool-surface continuity', () => {
  beforeEach(() => {
    BrowserReliabilityEvents._resetForTesting();
    BrowserToolRevealStore._resetForTesting();
  });

  function makeServer(): BrowserGatewayRpcServer {
    return new BrowserGatewayRpcServer({
      service: {},
      userDataPath: '/tmp',
      isKnownLocalInstance: () => true,
      registerCleanup: vi.fn(),
    });
  }

  it('round-trips revealed tool names per instance', async () => {
    const server = makeServer();
    await server.handleRequest({
      jsonrpc: '2.0',
      id: 1,
      method: 'browser.tool_reveal_record',
      params: {
        instanceId: 'instance-1',
        payload: { names: ['browser.evaluate', 'browser.wait_for'] },
      },
    });

    const mine = await server.handleRequest({
      jsonrpc: '2.0',
      id: 2,
      method: 'browser.tool_reveal_get',
      params: { instanceId: 'instance-1', payload: {} },
    });
    const other = await server.handleRequest({
      jsonrpc: '2.0',
      id: 3,
      method: 'browser.tool_reveal_get',
      params: { instanceId: 'instance-2', payload: {} },
    });

    expect(mine).toEqual({
      revealedNames: ['browser.evaluate', 'browser.wait_for'],
    });
    expect(other).toEqual({ revealedNames: [] });
  });

  it('reports full parity when the forwarder surface matches this build', async () => {
    const server = makeServer();
    const tools = createBrowserMcpTools({ call: async () => null });

    const result = await server.handleRequest({
      jsonrpc: '2.0',
      id: 1,
      method: 'browser.report_tool_surface',
      params: {
        instanceId: 'instance-1',
        payload: {
          names: tools.map((tool) => tool.name),
          revealedNames: [],
          protocolVersion: BROWSER_GATEWAY_RPC_PROTOCOL_VERSION,
          surfaceHash: computeBrowserToolSurfaceHash(tools),
        },
      },
    }) as { parity: Record<string, unknown> };

    expect(result.parity).toMatchObject({
      missing: [],
      extra: [],
      surfaceHashMatch: true,
      protocolVersionMatch: true,
    });
    expect(getBrowserReliabilityEvents().recent()).toHaveLength(0);
  });

  it('flags missing tools and contract skew with reliability events', async () => {
    const server = makeServer();
    const tools = createBrowserMcpTools({ call: async () => null });
    const names = tools
      .map((tool) => tool.name)
      .filter((name) => name !== 'browser.evaluate');

    const result = await server.handleRequest({
      jsonrpc: '2.0',
      id: 1,
      method: 'browser.report_tool_surface',
      params: {
        instanceId: 'instance-1',
        payload: {
          names,
          revealedNames: [],
          protocolVersion: BROWSER_GATEWAY_RPC_PROTOCOL_VERSION + 1,
          surfaceHash: 'stale-bridge-hash',
        },
      },
    }) as { parity: { missing: string[]; surfaceHashMatch: boolean } };

    expect(result.parity.missing).toEqual(['browser.evaluate']);
    expect(result.parity.surfaceHashMatch).toBe(false);
    const kinds = getBrowserReliabilityEvents().recent().map((event) => event.kind);
    expect(kinds).toContain('contract_mismatch');
    expect(kinds).toContain('tool_surface_diff');
  });
});

function sendRaw(socketPath: string, raw: string): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(socketPath);
    let buffer = '';
    socket.on('connect', () => {
      socket.write(raw);
    });
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf-8');
    });
    socket.on('end', () => {
      try {
        resolve(JSON.parse(buffer.trim()) as Record<string, unknown>);
      } catch (error) {
        reject(error);
      }
    });
    socket.on('error', reject);
  });
}
