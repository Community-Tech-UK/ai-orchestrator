import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NODE_TO_COORDINATOR } from '../main/remote-node/worker-node-rpc';
import { WorkerExtensionRelay } from './worker-extension-relay';
import { recoverWorkerExtensionRelay } from './worker-extension-relay-recovery';

function makeRelay() {
  const sendRequest = vi.fn(async () => ({ ok: true }));
  const logger = {
    info: vi.fn(),
    warn: vi.fn(),
  };
  let now = 1_000;
  const relay = new WorkerExtensionRelay({
    config: {
      enabled: true,
      socketPath: '/tmp/aio-extension-relay.sock',
      extensionToken: 'extension-token',
    },
    sendRequest,
    logger,
    now: () => now,
  });
  return {
    relay,
    sendRequest,
    logger,
    setNow: (value: number) => {
      now = value;
    },
  };
}

describe('WorkerExtensionRelay', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    vi.useRealTimers();
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  function tempSocketPath(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aio-relay-'));
    tempDirs.push(dir);
    return path.join(dir, 'relay.sock');
  }

  function listen(socketPath: string): Promise<net.Server> {
    return new Promise<net.Server>((resolve, reject) => {
      const server = net.createServer((socket) => socket.end());
      server.once('error', reject);
      server.listen(socketPath, () => {
        server.off('error', reject);
        resolve(server);
      });
    });
  }

  function close(server: net.Server): Promise<void> {
    return new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  }

  it('forwards attach-tab RPC to the coordinator relay method', async () => {
    const { relay, sendRequest } = makeRelay();

    await relay.handleExtensionRpcRequest({
      jsonrpc: '2.0',
      id: 1,
      method: 'browser.extension_attach_tab',
      params: {
        extensionToken: 'extension-token',
        extensionOrigin: 'chrome-extension://abc/',
        payload: {
          tabId: 1,
          windowId: 2,
          url: 'https://example.com',
        },
      },
    });

    expect(sendRequest).toHaveBeenCalledWith(
      NODE_TO_COORDINATOR.BROWSER_EXT_ATTACH_TAB,
      {
        extensionOrigin: 'chrome-extension://abc/',
        payload: {
          tabId: 1,
          windowId: 2,
          url: 'https://example.com',
        },
      },
    );
  });

  it('forwards poll-command RPC with a timeout that outlives the coordinator poll hold', async () => {
    const { relay, sendRequest } = makeRelay();

    await relay.handleExtensionRpcRequest({
      method: 'browser.extension_poll_command',
      params: {
        extensionToken: 'extension-token',
        payload: { timeoutMs: 1000 },
      },
    });

    // Poll window + 10s headroom: if the relay gave up BEFORE the coordinator
    // answered, a command handed over at the last moment would be dropped.
    expect(sendRequest).toHaveBeenCalledWith(
      NODE_TO_COORDINATOR.BROWSER_EXT_POLL_COMMAND,
      { timeoutMs: 1000 },
      11_000,
    );
  });

  it('defaults the poll-forward timeout window when the extension omits timeoutMs', async () => {
    const { relay, sendRequest } = makeRelay();

    await relay.handleExtensionRpcRequest({
      method: 'browser.extension_poll_command',
      params: {
        extensionToken: 'extension-token',
        payload: {},
      },
    });

    expect(sendRequest).toHaveBeenCalledWith(
      NODE_TO_COORDINATOR.BROWSER_EXT_POLL_COMMAND,
      {},
      20_000,
    );
  });

  it('records the last authenticated extension contact in its summary', async () => {
    const { relay, setNow } = makeRelay();

    await relay.handleExtensionRpcRequest({
      method: 'browser.extension_poll_command',
      params: {
        extensionToken: 'extension-token',
        payload: { timeoutMs: 1000 },
      },
    });
    expect(relay.getSummary()).toMatchObject({
      lastExtensionContactAt: 1_000,
      forwardsRuntimeEvidence: true,
    });

    setNow(2_500);
    await relay.handleExtensionRpcRequest({
      method: 'browser.extension_command_result',
      params: {
        extensionToken: 'extension-token',
        payload: {
          commandId: 'cmd-1',
          ok: true,
          result: { done: true },
        },
      },
    });

    expect(relay.getSummary()).toMatchObject({
      lastExtensionContactAt: 2_500,
    });
  });

  it('records extension version and service-worker start time from authenticated messages', async () => {
    const { relay, sendRequest } = makeRelay();

    await relay.handleExtensionRpcRequest({
      method: 'browser.extension_poll_command',
      params: {
        extensionToken: 'extension-token',
        payload: {
          timeoutMs: 1000,
          extensionVersion: '0.2.1',
          extensionStartedAt: 1_700_000_000_000,
        },
      },
    });

    expect(relay.getSummary()).toMatchObject({
      extensionVersion: '0.2.1',
      extensionReloadedAt: 1_700_000_000_000,
    });
    expect(sendRequest).toHaveBeenLastCalledWith(
      NODE_TO_COORDINATOR.BROWSER_EXT_POLL_COMMAND,
      {
        timeoutMs: 1000,
        extensionVersion: '0.2.1',
        extensionStartedAt: 1_700_000_000_000,
      },
      11_000,
    );

    await relay.handleExtensionRpcRequest({
      method: 'browser.extension_poll_command',
      params: {
        extensionToken: 'extension-token',
        payload: { timeoutMs: 1000, extensionStartedAt: 1_700_000_000_100 },
      },
    });

    expect(relay.getSummary()).not.toHaveProperty('extensionVersion');
    expect(relay.getSummary()).toMatchObject({
      extensionReloadedAt: 1_700_000_000_100,
    });
    expect(sendRequest).toHaveBeenLastCalledWith(
      NODE_TO_COORDINATOR.BROWSER_EXT_POLL_COMMAND,
      {
        timeoutMs: 1000,
        extensionStartedAt: 1_700_000_000_100,
      },
      11_000,
    );
  });

  describe('with several Chrome profiles', () => {
    const PROFILE_A = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';
    const PROFILE_B = 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb';

    function poll(relay: WorkerExtensionRelay, extensionInstanceId: string, extensionStartedAt: number) {
      return relay.handleExtensionRpcRequest({
        method: 'browser.extension_poll_command',
        params: {
          extensionToken: 'extension-token',
          payload: { timeoutMs: 1000, extensionVersion: '0.2.42', extensionStartedAt, extensionInstanceId },
        },
      });
    }

    it('forwards the profile id on polls and strips it from the tab payload', async () => {
      const { relay, sendRequest } = makeRelay();

      await poll(relay, PROFILE_A, 100);
      expect(sendRequest).toHaveBeenLastCalledWith(
        NODE_TO_COORDINATOR.BROWSER_EXT_POLL_COMMAND,
        { timeoutMs: 1000, extensionVersion: '0.2.42', extensionStartedAt: 100, extensionInstanceId: PROFILE_A },
        11_000,
      );

      await relay.handleExtensionRpcRequest({
        method: 'browser.extension_attach_tab',
        params: {
          extensionToken: 'extension-token',
          payload: { tabId: 1, windowId: 2, url: 'https://example.com', extensionInstanceId: PROFILE_A },
        },
      });
      // The coordinator's tab schema is strict: the id must travel beside the
      // payload, never inside it.
      expect(sendRequest).toHaveBeenLastCalledWith(
        NODE_TO_COORDINATOR.BROWSER_EXT_ATTACH_TAB,
        { extensionInstanceId: PROFILE_A, payload: { tabId: 1, windowId: 2, url: 'https://example.com' } },
      );

      await relay.handleExtensionRpcRequest({
        method: 'browser.extension_disconnected',
        params: {
          extensionToken: 'extension-token',
          payload: { reason: 'native_host_stdin_eof', extensionInstanceId: PROFILE_A },
        },
      });
      expect(sendRequest).toHaveBeenLastCalledWith(
        NODE_TO_COORDINATOR.BROWSER_EXT_DISCONNECTED,
        { reason: 'native_host_stdin_eof', extensionInstanceId: PROFILE_A },
      );
    });

    it('moves the reload time only when one profile restarts, not on every alternating poll', async () => {
      const { relay } = makeRelay();

      await poll(relay, PROFILE_A, 100);
      await poll(relay, PROFILE_B, 200);
      expect(relay.getSummary()).toMatchObject({ extensionReloadedAt: 200 });

      await poll(relay, PROFILE_A, 100);
      await poll(relay, PROFILE_B, 200);
      expect(relay.getSummary()).toMatchObject({ extensionReloadedAt: 200 });

      // Profile A's service worker restarts.
      await poll(relay, PROFILE_A, 300);
      await poll(relay, PROFILE_B, 200);
      expect(relay.getSummary()).toMatchObject({ extensionReloadedAt: 300 });
    });

    it('keeps the reload time through a disconnect notice and the next poll', async () => {
      const { relay } = makeRelay();
      await poll(relay, PROFILE_A, 100);

      await relay.handleExtensionRpcRequest({
        method: 'browser.extension_disconnected',
        params: {
          extensionToken: 'extension-token',
          payload: { reason: 'native_host_stdin_eof', extensionInstanceId: PROFILE_A },
        },
      });
      expect(relay.getSummary()).toMatchObject({ extensionReloadedAt: 100, extensionVersion: '0.2.42' });

      await poll(relay, PROFILE_A, 100);
      expect(relay.getSummary()).toMatchObject({ extensionReloadedAt: 100 });
    });
  });

  it.each([-1, 1.5])(
    'does not normalize malformed extension start evidence at %s',
    async (extensionStartedAt) => {
      const { relay, sendRequest } = makeRelay();

      await relay.handleExtensionRpcRequest({
        method: 'browser.extension_poll_command',
        params: {
          extensionToken: 'extension-token',
          payload: {
            timeoutMs: 1000,
            extensionVersion: '0.2.17',
            extensionStartedAt,
          },
        },
      });

      expect(relay.getSummary()).not.toHaveProperty('extensionReloadedAt');
      expect(sendRequest).toHaveBeenLastCalledWith(
        NODE_TO_COORDINATOR.BROWSER_EXT_POLL_COMMAND,
        { timeoutMs: 1000, extensionVersion: '0.2.17' },
        11_000,
      );
    },
  );

  it('logs extension first-contact, contact lost, contact resumed, and poll heartbeats', async () => {
    const { relay, logger, setNow } = makeRelay();

    await relay.handleExtensionRpcRequest({
      method: 'browser.extension_poll_command',
      params: {
        extensionToken: 'extension-token',
        payload: { timeoutMs: 1000 },
      },
    });

    expect(logger.info).toHaveBeenCalledWith(
      '[WorkerExtensionRelay] Browser extension first contact',
      expect.objectContaining({ socketPath: '/tmp/aio-extension-relay.sock' }),
    );

    for (let poll = 2; poll <= 500; poll += 1) {
      setNow(1_000 + poll);
      await relay.handleExtensionRpcRequest({
        method: 'browser.extension_poll_command',
        params: {
          extensionToken: 'extension-token',
          payload: { timeoutMs: 1000 },
        },
      });
    }

    expect(logger.info).toHaveBeenCalledWith(
      '[WorkerExtensionRelay] Browser extension poll heartbeat',
      expect.objectContaining({ pollCount: 500 }),
    );

    setNow(92_000);
    relay.getSummary();

    expect(logger.warn).toHaveBeenCalledWith(
      '[WorkerExtensionRelay] Browser extension contact lost',
      expect.objectContaining({ lastExtensionContactAt: 1_500 }),
    );

    setNow(93_000);
    await relay.handleExtensionRpcRequest({
      method: 'browser.extension_poll_command',
      params: {
        extensionToken: 'extension-token',
        payload: { timeoutMs: 1000 },
      },
    });

    expect(logger.info).toHaveBeenCalledWith(
      '[WorkerExtensionRelay] Browser extension contact resumed',
      expect.objectContaining({ lastExtensionContactAt: 93_000 }),
    );
  });

  it('returns a null poll result when the coordinator is unavailable', async () => {
    const sendRequest = vi.fn(async () => {
      throw new Error('worker_not_registered');
    });
    const relay = new WorkerExtensionRelay({
      config: {
        enabled: true,
        socketPath: '/tmp/aio-extension-relay.sock',
        extensionToken: 'extension-token',
      },
      sendRequest,
    });

    await expect(relay.handleExtensionRpcRequest({
      method: 'browser.extension_poll_command',
      params: {
        extensionToken: 'extension-token',
        payload: { timeoutMs: 1000 },
      },
    })).resolves.toBeNull();
  });

  // Regression: windows-pc 2026-09-25 20:01. A tab-inventory flood exhausted the
  // coordinator's shared rate budget, so `browser.ext.pollCommand` came back as
  // `browser_extension_relay_rate_limited`. Returning `null` for that made the
  // extension treat a refused poll as a healthy idle poll and re-issue it 250ms
  // later, driving into the same rejection while queued commands timed out —
  // with the channel still reporting "polling 2s ago". A coordinator refusal must
  // surface so the extension's poll-error path backs the poll off instead.
  it('surfaces a coordinator rejection on poll instead of calling it an empty queue', async () => {
    const sendRequest = vi.fn(async () => {
      throw new Error(
        'RPC error -32603: browser_extension_relay_rate_limited:node-1:control',
      );
    });
    const relay = new WorkerExtensionRelay({
      config: {
        enabled: true,
        socketPath: '/tmp/aio-extension-relay.sock',
        extensionToken: 'extension-token',
      },
      sendRequest,
    });

    await expect(relay.handleExtensionRpcRequest({
      method: 'browser.extension_poll_command',
      params: {
        extensionToken: 'extension-token',
        payload: { timeoutMs: 1000 },
      },
    })).rejects.toThrow('browser_extension_relay_rate_limited');
  });

  it('still reports an empty queue when the poll merely timed out', async () => {
    const sendRequest = vi.fn(async () => {
      throw new Error('worker_request_timeout:browser.ext.pollCommand');
    });
    const relay = new WorkerExtensionRelay({
      config: {
        enabled: true,
        socketPath: '/tmp/aio-extension-relay.sock',
        extensionToken: 'extension-token',
      },
      sendRequest,
    });

    await expect(relay.handleExtensionRpcRequest({
      method: 'browser.extension_poll_command',
      params: {
        extensionToken: 'extension-token',
        payload: { timeoutMs: 1000 },
      },
    })).resolves.toBeNull();
  });

  it('forwards command-result RPC without passing the extension token upstream', async () => {
    const { relay, sendRequest } = makeRelay();

    await relay.handleExtensionRpcRequest({
      method: 'browser.extension_command_result',
      params: {
        extensionToken: 'extension-token',
        payload: {
          commandId: 'cmd-1',
          ok: false,
          error: 'failed',
        },
      },
    });

    expect(sendRequest).toHaveBeenCalledWith(
      NODE_TO_COORDINATOR.BROWSER_EXT_COMMAND_RESULT,
      {
        commandId: 'cmd-1',
        ok: false,
        error: 'failed',
      },
    );
  });

  it('forwards the extension\'s answer on its tab claim with a command result', async () => {
    const { relay, sendRequest } = makeRelay();
    await relay.handleExtensionRpcRequest({
      method: 'browser.extension_command_result',
      params: {
        extensionToken: 'extension-token',
        payload: { commandId: 'cmd-1', ok: false, error: 'refused', sessionClaimed: true },
      },
    });
    expect(sendRequest).toHaveBeenCalledWith(
      NODE_TO_COORDINATOR.BROWSER_EXT_COMMAND_RESULT,
      { commandId: 'cmd-1', ok: false, error: 'refused', sessionClaimed: true },
    );
  });

  it('acks command-result locally and retries once after a transient relay failure', async () => {
    vi.useFakeTimers();
    const sendRequest = vi.fn()
      .mockRejectedValueOnce(new Error('coordinator_not_connected'))
      .mockResolvedValueOnce({ ok: true });
    const relay = new WorkerExtensionRelay({
      config: {
        enabled: true,
        socketPath: '/tmp/aio-extension-relay.sock',
        extensionToken: 'extension-token',
      },
      sendRequest,
    });

    await expect(relay.handleExtensionRpcRequest({
      method: 'browser.extension_command_result',
      params: {
        extensionToken: 'extension-token',
        payload: {
          commandId: 'cmd-1',
          ok: true,
          result: { done: true },
        },
      },
    })).resolves.toEqual({ ok: true, queued: true });
    expect(sendRequest).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(3_000);

    expect(sendRequest).toHaveBeenCalledTimes(2);
    expect(sendRequest).toHaveBeenLastCalledWith(
      NODE_TO_COORDINATOR.BROWSER_EXT_COMMAND_RESULT,
      {
        commandId: 'cmd-1',
        ok: true,
        result: { done: true },
      },
    );
  });

  it('re-sends a command result with backoff until the coordinator accepts it', async () => {
    vi.useFakeTimers();
    const sendRequest = vi.fn()
      .mockRejectedValueOnce(new Error('coordinator_not_connected'))
      .mockRejectedValueOnce(new Error('coordinator_not_connected'))
      .mockRejectedValueOnce(new Error('coordinator_not_connected'))
      .mockResolvedValueOnce({ ok: true });
    const relay = new WorkerExtensionRelay({
      config: {
        enabled: true,
        socketPath: '/tmp/aio-extension-relay.sock',
        extensionToken: 'extension-token',
      },
      sendRequest,
    });

    await expect(relay.handleExtensionRpcRequest({
      method: 'browser.extension_command_result',
      params: {
        extensionToken: 'extension-token',
        payload: { commandId: 'cmd-1', ok: true, result: { done: true } },
      },
    })).resolves.toEqual({ ok: true, queued: true });

    // Backoff: 3s then 6s — the executed result survives TWO more transient
    // RPC failures instead of evaporating after one fire-and-forget retry.
    await vi.advanceTimersByTimeAsync(3_000);
    expect(sendRequest).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(sendRequest).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(12_000);
    expect(sendRequest).toHaveBeenCalledTimes(4);
    // Success: no further sends.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sendRequest).toHaveBeenCalledTimes(4);
  });

  it('gives up re-sending a command result after exhausting retries', async () => {
    vi.useFakeTimers();
    const sendRequest = vi.fn(async () => {
      throw new Error('coordinator_not_connected');
    });
    const logger = { info: vi.fn(), warn: vi.fn() };
    const relay = new WorkerExtensionRelay({
      config: {
        enabled: true,
        socketPath: '/tmp/aio-extension-relay.sock',
        extensionToken: 'extension-token',
      },
      sendRequest,
      logger,
    });

    await relay.handleExtensionRpcRequest({
      method: 'browser.extension_command_result',
      params: {
        extensionToken: 'extension-token',
        payload: { commandId: 'cmd-1', ok: true },
      },
    });

    // 3s + 6s + 12s + 24s of retries, then a logged drop — never an infinite loop.
    await vi.advanceTimersByTimeAsync(120_000);
    expect(sendRequest).toHaveBeenCalledTimes(5);
    expect(logger.warn).toHaveBeenCalledWith(
      '[WorkerExtensionRelay] Dropping command result after exhausted retries',
      expect.objectContaining({ commandId: 'cmd-1' }),
    );
  });

  it('does not resurrect result retries after stop()', async () => {
    vi.useFakeTimers();
    let rejectInFlight: ((error: Error) => void) | undefined;
    const sendRequest = vi.fn()
      .mockRejectedValueOnce(new Error('coordinator_not_connected'))
      .mockImplementationOnce(() => new Promise((_resolve, reject) => {
        rejectInFlight = reject;
      }));
    const relay = new WorkerExtensionRelay({
      config: {
        enabled: true,
        socketPath: '/tmp/aio-extension-relay.sock',
        extensionToken: 'extension-token',
      },
      sendRequest,
    });

    await relay.handleExtensionRpcRequest({
      method: 'browser.extension_command_result',
      params: {
        extensionToken: 'extension-token',
        payload: { commandId: 'cmd-1', ok: true },
      },
    });
    // First retry fires and its send is now in flight (timer already removed
    // itself from the tracked set — the exact window stop() cannot see).
    await vi.advanceTimersByTimeAsync(3_000);
    expect(sendRequest).toHaveBeenCalledTimes(2);

    await relay.stop();
    // The in-flight send fails AFTER stop: its .catch must not schedule a
    // fresh retry timer into the stopped relay.
    rejectInFlight!(new Error('coordinator_not_connected'));
    await vi.advanceTimersByTimeAsync(120_000);
    expect(sendRequest).toHaveBeenCalledTimes(2);
  });

  it('forwards command-received acks and disconnect notices upstream', async () => {
    const { relay, sendRequest } = makeRelay();

    await relay.handleExtensionRpcRequest({
      method: 'browser.extension_command_received',
      params: {
        extensionToken: 'extension-token',
        payload: { commandId: 'cmd-7' },
      },
    });
    expect(sendRequest).toHaveBeenCalledWith(
      NODE_TO_COORDINATOR.BROWSER_EXT_COMMAND_RECEIVED,
      { commandId: 'cmd-7' },
    );

    await relay.handleExtensionRpcRequest({
      method: 'browser.extension_disconnected',
      params: {
        extensionToken: 'extension-token',
        payload: { reason: 'native_host_stdin_eof' },
      },
    });
    expect(sendRequest).toHaveBeenCalledWith(
      NODE_TO_COORDINATOR.BROWSER_EXT_DISCONNECTED,
      { reason: 'native_host_stdin_eof' },
    );
  });

  it('swallows upstream failures for receipts and disconnect notices', async () => {
    const sendRequest = vi.fn(async () => {
      throw new Error('coordinator_not_connected');
    });
    const relay = new WorkerExtensionRelay({
      config: {
        enabled: true,
        socketPath: '/tmp/aio-extension-relay.sock',
        extensionToken: 'extension-token',
      },
      sendRequest,
    });

    await expect(relay.handleExtensionRpcRequest({
      method: 'browser.extension_command_received',
      params: {
        extensionToken: 'extension-token',
        payload: { commandId: 'cmd-7' },
      },
    })).resolves.toEqual({ ok: false });
    await expect(relay.handleExtensionRpcRequest({
      method: 'browser.extension_disconnected',
      params: {
        extensionToken: 'extension-token',
        payload: { reason: 'native_host_stdin_eof' },
      },
    })).resolves.toEqual({ ok: false });
  });

  it('rejects requests with an invalid extension token', async () => {
    const { relay } = makeRelay();

    await expect(relay.handleExtensionRpcRequest({
      method: 'browser.extension_poll_command',
      params: {
        extensionToken: 'wrong-token',
        payload: {},
      },
    })).rejects.toThrow('invalid_extension_relay_token');
  });

  it('does not steal a live Unix socket owned by another relay', async () => {
    if (process.platform === 'win32') {
      return;
    }
    const socketPath = tempSocketPath();
    const owner = await listen(socketPath);
    const relay = new WorkerExtensionRelay({
      config: { enabled: true, socketPath, extensionToken: 'extension-token' },
      sendRequest: vi.fn(),
    });

    await relay.start();

    expect(relay.isRunning()).toBe(false);
    expect(fs.existsSync(socketPath)).toBe(true);
    await close(owner);
  });

  it('logs relay start and stop lifecycle events with the socket path', async () => {
    if (process.platform === 'win32') {
      return;
    }
    const socketPath = tempSocketPath();
    const logger = {
      info: vi.fn(),
      warn: vi.fn(),
    };
    const relay = new WorkerExtensionRelay({
      config: { enabled: true, socketPath, extensionToken: 'extension-token' },
      sendRequest: vi.fn(),
      logger,
    });

    await relay.start();
    await relay.stop();

    expect(logger.info).toHaveBeenCalledWith(
      '[WorkerExtensionRelay] Relay started',
      { socketPath },
    );
    expect(logger.info).toHaveBeenCalledWith(
      '[WorkerExtensionRelay] Relay stopped',
      { socketPath },
    );
  });

  it('uses the dedicated relay restart before registration and heartbeat publication', async () => {
    const events: string[] = [];
    const summary = { enabled: true, running: true, lastExtensionContactAt: 100 };
    const restart = vi.fn(async () => { events.push('restart'); });
    const reconfigure = vi.fn(async () => { events.push('reconfigure'); });

    const result = await recoverWorkerExtensionRelay({
      config: {
        enabled: true,
        socketPath: '/tmp/aio-extension-relay.sock',
        extensionToken: 'extension-token',
      },
      relay: {
        getSummary: vi.fn(() => summary),
        restart,
        reconfigure,
      } as never,
      forceRegistrationCheck: () => { events.push('registration'); },
      sendHeartbeat: async () => { events.push('heartbeat'); },
    });

    expect(result).toEqual({ before: summary, after: summary });
    expect(events).toEqual(['restart', 'registration', 'heartbeat']);
    expect(restart).toHaveBeenCalledOnce();
    expect(reconfigure).not.toHaveBeenCalled();
  });

  it('recovers without waiting for an accepted idle relay socket to disconnect', async () => {
    if (process.platform === 'win32') {
      return;
    }
    const socketPath = tempSocketPath();
    const config = { enabled: true, socketPath, extensionToken: 'extension-token' };
    const relay = new WorkerExtensionRelay({ config, sendRequest: vi.fn() });
    await relay.start();
    const client = net.createConnection(socketPath);
    client.on('error', () => undefined);
    await new Promise<void>((resolve) => client.once('connect', resolve));
    const clientClosed = new Promise<void>((resolve) => client.once('close', () => resolve()));
    const forceRegistrationCheck = vi.fn();
    const sendHeartbeat = vi.fn(async () => undefined);
    let recovered = false;
    const recovery = recoverWorkerExtensionRelay({
      config,
      relay,
      forceRegistrationCheck,
      sendHeartbeat,
    }).then((result) => {
      recovered = true;
      return result;
    });

    try {
      await new Promise((resolve) => setTimeout(resolve, 250));
      expect(recovered).toBe(true);
      const result = await recovery;
      await clientClosed;
      expect(result.before).toMatchObject({ enabled: true, running: true });
      expect(result.after).toMatchObject({ enabled: true, running: true });
      expect(client.destroyed).toBe(true);
      expect(forceRegistrationCheck).toHaveBeenCalledOnce();
      expect(sendHeartbeat).toHaveBeenCalledOnce();
    } finally {
      client.destroy();
      await recovery.catch(() => undefined);
      await relay.stop();
    }
  });

  async function relayRoundTrip(
    relayOptions: {
      expectedExtensionVersion?: string;
      workerBuildId?: string;
      configure?: (relay: WorkerExtensionRelay) => void;
      sendRequest: () => Promise<unknown>;
    },
    method: string,
    payload: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const socketPath = tempSocketPath();
    const relay = new WorkerExtensionRelay({
      config: { enabled: true, socketPath, extensionToken: 'extension-token' },
      sendRequest: vi.fn(relayOptions.sendRequest),
      ...(relayOptions.expectedExtensionVersion
        ? { expectedExtensionVersion: relayOptions.expectedExtensionVersion }
        : {}),
      ...(relayOptions.workerBuildId ? { workerBuildId: relayOptions.workerBuildId } : {}),
      logger: { info: vi.fn(), warn: vi.fn() },
    });
    relayOptions.configure?.(relay);
    await relay.start();
    try {
      const client = net.createConnection(socketPath);
      let reply = '';
      client.on('data', (chunk) => {
        reply += chunk.toString('utf8');
      });
      const closed = new Promise<void>((resolve) => client.once('close', () => resolve()));
      await new Promise<void>((resolve) => client.once('connect', () => resolve()));
      client.write(`${JSON.stringify({
        jsonrpc: '2.0',
        id: 7,
        method,
        params: { extensionToken: 'extension-token', payload },
      })}\n`);
      await closed;
      return JSON.parse(reply.trim()) as Record<string, unknown>;
    } finally {
      await relay.stop();
    }
  }

  it('names the extension version its build ships with beside a poll reply', async () => {
    if (process.platform === 'win32') {
      return;
    }
    const reply = await relayRoundTrip(
      { expectedExtensionVersion: '0.2.40', workerBuildId: 'build-1', sendRequest: async () => null },
      'browser.extension_poll_command',
      { timeoutMs: 10 },
    );
    // Siblings of `result`: older native hosts pass `result` on as the command.
    expect(reply).toEqual({
      jsonrpc: '2.0',
      id: 7,
      result: null,
      expectedExtensionVersion: '0.2.40',
      workerBuildId: 'build-1',
    });
  });

  it('names the version a leased test install put in the folder', async () => {
    if (process.platform === 'win32') {
      return;
    }
    const moved = await relayRoundTrip(
      {
        expectedExtensionVersion: '0.2.40',
        configure: (relay) => relay.setExpectedExtensionVersion('0.2.41'),
        sendRequest: async () => null,
      },
      'browser.extension_poll_command',
      { timeoutMs: 10 },
    );
    expect(moved['expectedExtensionVersion']).toBe('0.2.41');
  });

  it('adds no expected version to other replies, or when the build has none', async () => {
    if (process.platform === 'win32') {
      return;
    }
    const attach = await relayRoundTrip(
      { expectedExtensionVersion: '0.2.40', workerBuildId: 'build-1', sendRequest: async () => ({ ok: true }) },
      'browser.extension_attach_tab',
      { tabId: 1 },
    );
    expect(attach).not.toHaveProperty('expectedExtensionVersion');
    expect(attach).not.toHaveProperty('workerBuildId');

    const poll = await relayRoundTrip(
      { sendRequest: async () => null },
      'browser.extension_poll_command',
      { timeoutMs: 10 },
    );
    expect(poll).not.toHaveProperty('expectedExtensionVersion');
  });

  it('records browser command traffic so a self-update waits for it to settle', async () => {
    const { relay, sendRequest, setNow } = makeRelay();
    expect(relay.getLastCommandActivityAt()).toBe(0);

    sendRequest.mockResolvedValueOnce(null as never);
    await relay.handleExtensionRpcRequest({
      method: 'browser.extension_poll_command',
      params: { extensionToken: 'extension-token', payload: {} },
    });
    expect(relay.getLastCommandActivityAt()).toBe(0); // an empty poll is not activity

    setNow(5_000);
    sendRequest.mockResolvedValueOnce({ id: 'cmd-1', command: 'snapshot' } as never);
    await relay.handleExtensionRpcRequest({
      method: 'browser.extension_poll_command',
      params: { extensionToken: 'extension-token', payload: {} },
    });
    expect(relay.getLastCommandActivityAt()).toBe(5_000);

    setNow(9_000);
    await relay.handleExtensionRpcRequest({
      method: 'browser.extension_command_result',
      params: { extensionToken: 'extension-token', payload: { commandId: 'cmd-1', ok: true } },
    });
    expect(relay.getLastCommandActivityAt()).toBe(9_000);
  });

  it('survives a client that disconnects before the response is written', async () => {
    if (process.platform === 'win32') {
      return;
    }
    const socketPath = tempSocketPath();
    let releaseResponse!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseResponse = resolve;
    });
    const sendRequest = vi.fn(async () => {
      await gate;
      return { ok: true };
    });
    const relay = new WorkerExtensionRelay({
      config: { enabled: true, socketPath, extensionToken: 'extension-token' },
      sendRequest,
    });
    await relay.start();

    const client = net.createConnection(socketPath);
    client.on('error', () => undefined);
    await new Promise<void>((resolve) => client.once('connect', () => resolve()));
    client.write(`${JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'browser.extension_attach_tab',
      params: { extensionToken: 'extension-token', payload: { tabId: 1 } },
    })}\n`);
    await vi.waitFor(() => expect(sendRequest).toHaveBeenCalled());

    // Client dies before the relay can write its response. Destroy and
    // release in the same tick so the relay dispatches its write before it
    // observes the FIN — that write fails with EPIPE at the OS level, which
    // crashed the whole worker process before the socket error listener
    // existed (same stack as the 2026-06-11 Windows worker crash).
    client.destroy();
    releaseResponse();
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(relay.isRunning()).toBe(true);
    await relay.stop();
  });

  it('cleans up a stale Unix socket file before listening', async () => {
    if (process.platform === 'win32') {
      return;
    }
    const socketPath = tempSocketPath();
    const owner = await listen(socketPath);
    await close(owner);
    const relay = new WorkerExtensionRelay({
      config: { enabled: true, socketPath, extensionToken: 'extension-token' },
      sendRequest: vi.fn(),
    });

    await relay.start();

    expect(relay.isRunning()).toBe(true);
    await relay.stop();
  });
});
