import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  appendNativeHostErrorLog,
  createNativeMessageFrame,
  parseNativeMessageFrame,
  handleBrowserExtensionNativeMessage,
  runNativeMessageLoop,
  sendBrowserExtensionDisconnected,
} from './browser-extension-native-host';
import { PassThrough } from 'node:stream';

describe('browser extension native host', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps native host runtime files electron-free for worker builds', () => {
    const files = [
      'browser-extension-native-host.ts',
      'browser-extension-native-runtime.ts',
    ];

    for (const file of files) {
      const source = fs.readFileSync(path.join(__dirname, file), 'utf-8');
      expect(source).not.toMatch(/from ['"]electron['"]|require\(['"]electron['"]\)/);
    }
  });

  it('encodes and decodes Chrome native messaging frames', () => {
    const frame = createNativeMessageFrame({ type: 'ok', value: 'hello' });

    expect(frame.readUInt32LE(0)).toBe(Buffer.byteLength(JSON.stringify({ type: 'ok', value: 'hello' })));
    expect(parseNativeMessageFrame(frame)).toEqual({ type: 'ok', value: 'hello' });
  });

  it('forwards attach_tab messages to Browser Gateway extension RPC', async () => {
    const send = vi.fn().mockResolvedValue({ decision: 'allowed' });

    await expect(handleBrowserExtensionNativeMessage({
      message: {
        type: 'attach_tab',
        extensionVersion: '0.2.17',
        extensionStartedAt: 1_700_000_000_000,
        tab: {
          tabId: 42,
          windowId: 7,
          url: 'https://play.google.com/console',
          title: 'Google Play Console',
          text: 'Release dashboard',
          screenshotBase64: 'cG5n',
          capturedAt: 1000,
        },
      },
      extensionOrigin: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/',
      runtimeConfig: {
        socketPath: '/tmp/browser.sock',
        extensionToken: 'native-token',
        updatedAt: 1,
      },
      send,
    })).resolves.toEqual({
      ok: true,
      ackType: 'attach_tab',
      result: { decision: 'allowed' },
    });
    expect(send).toHaveBeenCalledWith({
      socketPath: '/tmp/browser.sock',
      method: 'browser.extension_attach_tab',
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
        extensionVersion: '0.2.17',
        extensionStartedAt: 1_700_000_000_000,
      },
    });
  });

  it('forwards tab inventory messages as existing-tab attachments', async () => {
    const send = vi.fn()
      .mockResolvedValueOnce({ decision: 'allowed', data: { targetId: 'target-1' } })
      .mockResolvedValueOnce({ decision: 'allowed', data: { targetId: 'target-2' } });

    await expect(handleBrowserExtensionNativeMessage({
      message: {
        type: 'tab_inventory',
        extensionVersion: '0.2.17',
        extensionStartedAt: 1_700_000_000_000,
        tabs: [
          {
            tabId: 42,
            windowId: 7,
            url: 'https://play.google.com/console',
            title: 'Google Play Console',
          },
          {
            tabId: 43,
            windowId: 7,
            url: 'https://example.com/settings',
            title: 'Settings',
          },
        ],
        // Read fresh after the payloads were built: tab 44 opened meanwhile.
        openTabs: [{ windowId: 7, tabId: 42 }, { windowId: 7, tabId: 43 }, { windowId: 7, tabId: 44 }],
      },
      extensionOrigin: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/',
      runtimeConfig: {
        socketPath: '/tmp/browser.sock',
        extensionToken: 'native-token',
        updatedAt: 1,
      },
      send,
    })).resolves.toEqual({
      ok: true,
      ackType: 'tab_inventory',
      result: {
        attached: 2,
        results: [
          { decision: 'allowed', data: { targetId: 'target-1' } },
          { decision: 'allowed', data: { targetId: 'target-2' } },
        ],
      },
    });
    expect(send).toHaveBeenNthCalledWith(1, {
      socketPath: '/tmp/browser.sock',
      method: 'browser.extension_attach_tab',
      extensionToken: 'native-token',
      extensionOrigin: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/',
      payload: {
        tabId: 42,
        windowId: 7,
        url: 'https://play.google.com/console',
        title: 'Google Play Console',
        extensionVersion: '0.2.17',
        extensionStartedAt: 1_700_000_000_000,
      },
    });
    expect(send).toHaveBeenNthCalledWith(2, {
      socketPath: '/tmp/browser.sock',
      method: 'browser.extension_attach_tab',
      extensionToken: 'native-token',
      extensionOrigin: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/',
      payload: {
        tabId: 43,
        windowId: 7,
        url: 'https://example.com/settings',
        title: 'Settings',
        // Only the last tab carries the fresh list of open tabs, so the gateway
        // can drop tabs Chrome has closed once every listed tab has been attached.
        inventory: {
          tabs: [{ windowId: 7, tabId: 42 }, { windowId: 7, tabId: 43 }, { windowId: 7, tabId: 44 }],
          attached: [{ windowId: 7, tabId: 42 }, { windowId: 7, tabId: 43 }],
        },
        extensionVersion: '0.2.17',
        extensionStartedAt: 1_700_000_000_000,
      },
    });
  });

  it.each([
    ['is absent', undefined],
    ['is malformed', [{ windowId: 7, tabId: 'x' }]],
    ['is too long', Array.from({ length: 201 }, (_, index) => ({ windowId: 7, tabId: index }))],
  ])('sends no tab list when the fresh open-tab list %s, so nothing is dropped', async (_label, openTabs) => {
    const send = vi.fn().mockResolvedValue({ decision: 'allowed', data: {} });

    await handleBrowserExtensionNativeMessage({
      message: {
        type: 'tab_inventory',
        tabs: [{ tabId: 42, windowId: 7, url: 'https://example.com/settings' }],
        ...(openTabs === undefined ? {} : { openTabs }),
      },
      runtimeConfig: { socketPath: '/tmp/browser.sock', extensionToken: 'native-token', updatedAt: 1 },
      send,
    });

    expect(send).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(send.mock.calls)).not.toContain('inventory');
  });

  it('sends an empty inventory on its own when Chrome has no web tab open', async () => {
    const send = vi.fn().mockResolvedValue({ pruned: 1 });

    await expect(handleBrowserExtensionNativeMessage({
      message: { type: 'tab_inventory', extensionVersion: '0.2.63', extensionInstanceId: 'profilea0001', tabs: [], openTabs: [] },
      runtimeConfig: { socketPath: '/tmp/browser.sock', extensionToken: 'native-token', updatedAt: 1 },
      send,
    })).resolves.toEqual({ ok: true, ackType: 'tab_inventory', result: { attached: 0, results: [{ pruned: 1 }] } });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({
      method: 'browser.extension_attach_tab',
      payload: expect.objectContaining({ emptyInventory: true, extensionInstanceId: 'profilea0001' }),
    }));
  });

  it('sends nothing for an empty inventory whose open-tab list is missing, so nothing is dropped', async () => {
    const send = vi.fn();

    await handleBrowserExtensionNativeMessage({
      message: { type: 'tab_inventory', tabs: [] },
      runtimeConfig: { socketPath: '/tmp/browser.sock', extensionToken: 'native-token', updatedAt: 1 },
      send,
    });

    expect(send).not.toHaveBeenCalled();
  });

  it('sends no tab list when an attach in the inventory fails, so nothing is dropped', async () => {
    const send = vi.fn()
      .mockRejectedValueOnce(new Error('gateway_unreachable'));

    await expect(handleBrowserExtensionNativeMessage({
      message: {
        type: 'tab_inventory',
        tabs: [
          { tabId: 42, windowId: 7, url: 'https://play.google.com/console' },
          { tabId: 43, windowId: 7, url: 'https://example.com/settings' },
        ],
      },
      runtimeConfig: { socketPath: '/tmp/browser.sock', extensionToken: 'native-token', updatedAt: 1 },
      send,
    })).rejects.toThrow('gateway_unreachable');

    expect(send).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(send.mock.calls)).not.toContain('inventory');
  });

  it('polls Browser Gateway for queued commands and returns them to Chrome', async () => {
    const send = vi.fn().mockResolvedValue({
      id: 'command-1',
      command: 'click',
      target: {
        tabId: 42,
        windowId: 7,
      },
      payload: {
        selector: '#continue',
      },
      createdAt: 1000,
    });

    await expect(handleBrowserExtensionNativeMessage({
      message: {
        type: 'poll_command',
        timeoutMs: 25,
      },
      runtimeConfig: {
        socketPath: '/tmp/browser.sock',
        extensionToken: 'native-token',
        updatedAt: 1,
      },
      send,
    })).resolves.toEqual({
      type: 'browser_command',
      command: {
        id: 'command-1',
        command: 'click',
        target: {
          tabId: 42,
          windowId: 7,
        },
        payload: {
          selector: '#continue',
        },
        createdAt: 1000,
      },
    });
    expect(send).toHaveBeenCalledWith({
      socketPath: '/tmp/browser.sock',
      method: 'browser.extension_poll_command',
      extensionToken: 'native-token',
      payload: {
        timeoutMs: 25,
      },
      // Poll window + 15s buffer: the socket must outlive the relay's own
      // poll-forward budget or a freshly dequeued command is dropped.
      timeoutMs: 15_025,
    });
  });

  it('forwards extension runtime identity with poll requests', async () => {
    const send = vi.fn().mockResolvedValue(null);

    await expect(handleBrowserExtensionNativeMessage({
      message: {
        type: 'poll_command',
        timeoutMs: 25,
        extensionVersion: '0.2.1',
        extensionStartedAt: 1_700_000_000_000,
      },
      runtimeConfig: {
        socketPath: '/tmp/browser.sock',
        extensionToken: 'native-token',
        updatedAt: 1,
      },
      send,
    })).resolves.toEqual({
      type: 'browser_command',
      command: null,
    });

    expect(send).toHaveBeenCalledWith(expect.objectContaining({
      method: 'browser.extension_poll_command',
      payload: {
        timeoutMs: 25,
        extensionVersion: '0.2.1',
        extensionStartedAt: 1_700_000_000_000,
      },
    }));
  });

  it('passes on the extension version a worker relay expects', async () => {
    const sendPoll = vi.fn().mockResolvedValue({ result: null, expectedExtensionVersion: '0.2.40' });

    await expect(handleBrowserExtensionNativeMessage({
      message: { type: 'poll_command', timeoutMs: 25 },
      runtimeConfig: { socketPath: '/tmp/browser.sock', extensionToken: 'native-token', updatedAt: 1 },
      sendPoll,
    })).resolves.toEqual({
      type: 'browser_command',
      command: null,
      expectedExtensionVersion: '0.2.40',
    });
    expect(sendPoll).toHaveBeenCalledWith(expect.objectContaining({ method: 'browser.extension_poll_command' }));
  });

  it('flags itself stale when the relay runs a different worker build', async () => {
    const sendPoll = vi.fn().mockResolvedValue({ result: null, workerBuildId: 'build-new' });
    const runtimeConfig = { socketPath: '/tmp/browser.sock', extensionToken: 'native-token', updatedAt: 1 };

    await expect(handleBrowserExtensionNativeMessage({
      message: { type: 'poll_command' },
      runtimeConfig,
      sendPoll,
      ownWorkerBuildId: 'build-old',
    })).resolves.toEqual({
      type: 'browser_command',
      command: null,
      nativeHostStale: true,
      workerBuildId: 'build-new',
    });

    // Same build, or a host with no build id of its own (Electron, aio-mcp): not stale.
    for (const ownWorkerBuildId of ['build-new', undefined]) {
      await expect(handleBrowserExtensionNativeMessage({
        message: { type: 'poll_command' },
        runtimeConfig,
        sendPoll,
        ...(ownWorkerBuildId ? { ownWorkerBuildId } : {}),
      })).resolves.toEqual({ type: 'browser_command', command: null });
    }
  });

  it('ignores a malformed relay build id', async () => {
    const sendPoll = vi.fn().mockResolvedValue({ result: null, workerBuildId: 'x'.repeat(65) });
    await expect(handleBrowserExtensionNativeMessage({
      message: { type: 'poll_command' },
      runtimeConfig: { socketPath: '/tmp/browser.sock', extensionToken: 'native-token', updatedAt: 1 },
      sendPoll,
      ownWorkerBuildId: 'build-old',
    })).resolves.toEqual({ type: 'browser_command', command: null });
  });

  it('reads the expected version from a real relay socket reply', async () => {
    if (process.platform === 'win32') {
      return;
    }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aio-native-host-'));
    const socketPath = path.join(dir, 'relay.sock');
    const server = net.createServer((socket) => {
      socket.once('data', () => {
        socket.end(`${JSON.stringify({ jsonrpc: '2.0', id: 1, result: null, expectedExtensionVersion: '0.2.40' })}\n`);
      });
    });
    await new Promise<void>((resolve) => server.listen(socketPath, () => resolve()));
    try {
      await expect(handleBrowserExtensionNativeMessage({
        message: { type: 'poll_command', timeoutMs: 25 },
        runtimeConfig: { socketPath, extensionToken: 'native-token', updatedAt: 1 },
      })).resolves.toEqual({
        type: 'browser_command',
        command: null,
        expectedExtensionVersion: '0.2.40',
      });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each([
    ['absent', undefined],
    ['not a version', '0.2.40; reload'],
    ['not a string', 40],
  ])('drops an expected extension version that is %s', async (_label, expectedExtensionVersion) => {
    const sendPoll = vi.fn().mockResolvedValue({ result: { id: 'command-1' }, expectedExtensionVersion });

    await expect(handleBrowserExtensionNativeMessage({
      message: { type: 'poll_command', timeoutMs: 25 },
      runtimeConfig: { socketPath: '/tmp/browser.sock', extensionToken: 'native-token', updatedAt: 1 },
      sendPoll,
    })).resolves.toEqual({ type: 'browser_command', command: { id: 'command-1' } });
  });

  it('acks command receipt fire-and-forget without blocking the frame chain', async () => {
    // The RPC never resolves — the reply must still come back immediately,
    // otherwise a stalled coordinator head-of-line blocks the command result
    // (and next poll) queued behind this frame.
    const send = vi.fn().mockReturnValue(new Promise(() => undefined));

    await expect(handleBrowserExtensionNativeMessage({
      message: {
        type: 'command_received',
        commandId: 'command-9',
      },
      runtimeConfig: {
        socketPath: '/tmp/browser.sock',
        extensionToken: 'native-token',
        updatedAt: 1,
      },
      send,
    })).resolves.toEqual({
      ok: true,
      ackType: 'command_received',
      commandId: 'command-9',
    });
    expect(send).toHaveBeenCalledWith({
      socketPath: '/tmp/browser.sock',
      method: 'browser.extension_command_received',
      extensionToken: 'native-token',
      payload: {
        commandId: 'command-9',
      },
    });
  });

  it('swallows receipt forward failures instead of emitting an error reply', async () => {
    // A lost receipt already degrades to receipt_missing at the coordinator;
    // an {ok:false} reply here would (on old extension builds) be misread as
    // a poll error and spawn a concurrent second command.
    const send = vi.fn().mockRejectedValue(new Error('ECONNREFUSED'));

    await expect(handleBrowserExtensionNativeMessage({
      message: {
        type: 'command_received',
        commandId: 'command-9',
      },
      runtimeConfig: {
        socketPath: '/tmp/browser.sock',
        extensionToken: 'native-token',
        updatedAt: 1,
      },
      send,
    })).resolves.toEqual({
      ok: true,
      ackType: 'command_received',
      commandId: 'command-9',
    });
  });

  it('forwards the Chrome profile id with every message', async () => {
    const send = vi.fn().mockResolvedValue(null);
    const profileId = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';

    await handleBrowserExtensionNativeMessage({
      message: {
        type: 'poll_command',
        timeoutMs: 25,
        extensionVersion: '0.2.42',
        extensionStartedAt: 1_700_000_000_000,
        extensionInstanceId: profileId,
      },
      runtimeConfig: { socketPath: '/tmp/browser.sock', extensionToken: 'native-token', updatedAt: 1 },
      send,
    });
    await handleBrowserExtensionNativeMessage({
      message: {
        type: 'attach_tab',
        tab: { tabId: 42, windowId: 7, url: 'https://example.com/' },
        extensionInstanceId: 'not:a valid id',
      },
      runtimeConfig: { socketPath: '/tmp/browser.sock', extensionToken: 'native-token', updatedAt: 1 },
      send,
    });

    expect(send.mock.calls[0]![0].payload).toMatchObject({ extensionInstanceId: profileId });
    // A malformed id is dropped rather than forwarded into the tab payload.
    expect(send.mock.calls[1]![0].payload).not.toHaveProperty('extensionInstanceId');
  });

  it('names its Chrome profile in the disconnect it sends when Chrome closes the port', async () => {
    if (process.platform === 'win32') {
      return;
    }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aio-native-host-'));
    tempDirs.push(dir);
    const socketPath = path.join(dir, 'gateway.sock');
    const requests: { method: string; params: { payload: Record<string, unknown> } }[] = [];
    const server = net.createServer((socket) => {
      socket.once('data', (chunk) => {
        requests.push(JSON.parse(chunk.toString('utf-8').split('\n')[0]!));
        socket.end(`${JSON.stringify({ jsonrpc: '2.0', id: 1, result: null })}\n`);
      });
    });
    await new Promise<void>((resolve) => server.listen(socketPath, () => resolve()));
    const input = new PassThrough();
    const output = new PassThrough();
    try {
      const loop = runNativeMessageLoop({
        runtimeConfig: { socketPath, extensionToken: 'native-token', updatedAt: 1 },
        input,
        output,
      });
      input.write(createNativeMessageFrame({
        type: 'poll_command',
        timeoutMs: 0,
        extensionVersion: '0.2.42',
        extensionStartedAt: 1,
        extensionInstanceId: 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa',
      }));
      input.end();
      await loop;
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }

    expect(requests.map((request) => request.method)).toEqual([
      'browser.extension_poll_command',
      'browser.extension_disconnected',
    ]);
    expect(requests[1]!.params.payload).toEqual({
      reason: 'native_host_stdin_eof',
      extensionInstanceId: 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa',
    });
  });

  it('reads the runtime file again after Harness restarts on a new socket (LT-1314)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aio-native-host-'));
    tempDirs.push(dir);
    const socketName = (name: string) => (process.platform === 'win32'
      ? `\\\\.\\pipe\\aio-native-host-test-${process.pid}-${name}`
      : path.join(dir, `${name}.sock`));
    const oldSocket = socketName('old');
    const newSocket = socketName('new');
    const configPath = path.join(dir, 'runtime.json');
    fs.writeFileSync(configPath, JSON.stringify({ socketPath: oldSocket, extensionToken: 'old-token', updatedAt: 1 }));
    const requests: { method: string; params: { extensionToken: string } }[] = [];
    const server = net.createServer((socket) => {
      socket.once('data', (chunk) => {
        requests.push(JSON.parse(chunk.toString('utf-8').split('\n')[0]!));
        socket.end(`${JSON.stringify({ jsonrpc: '2.0', id: 1, result: null })}\n`);
      });
    });
    const input = new PassThrough();
    const output = new PassThrough();
    const replies: Record<string, unknown>[] = [];
    output.on('data', (chunk: Buffer) => replies.push(parseNativeMessageFrame(chunk) as Record<string, unknown>));
    try {
      const loop = runNativeMessageLoop({
        runtimeConfig: { socketPath: oldSocket, extensionToken: 'old-token', updatedAt: 1 },
        configPath,
        input,
        output,
      });
      // The old Harness is gone: nothing listens on the socket this process started with.
      input.write(createNativeMessageFrame({ type: 'poll_command', timeoutMs: 0 }));
      await vi.waitFor(() => expect(replies).toHaveLength(1));
      // The restarted Harness listens on a new socket and rewrites the runtime file.
      await new Promise<void>((resolve) => server.listen(newSocket, () => resolve()));
      fs.writeFileSync(configPath, JSON.stringify({ socketPath: newSocket, extensionToken: 'new-token', updatedAt: 2 }));
      input.write(createNativeMessageFrame({ type: 'poll_command', timeoutMs: 0 }));
      await vi.waitFor(() => expect(replies).toHaveLength(2));
      input.write(createNativeMessageFrame({ type: 'poll_command', timeoutMs: 0 }));
      await vi.waitFor(() => expect(replies).toHaveLength(3));
      input.end();
      await loop;
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }

    // The first failure finds the file unchanged. The next one, after the rewrite, reads the new file, so the
    // poll after that gets through, and so does the disconnect sent when Chrome closes the port.
    expect(replies[0]).toMatchObject({ ok: false, ackType: 'poll_command' });
    expect(replies[1]).toMatchObject({ ok: false, ackType: 'poll_command' });
    expect(replies[2]).toMatchObject({ type: 'browser_command', command: null });
    expect(requests.map((request) => [request.method, request.params.extensionToken])).toEqual([
      ['browser.extension_poll_command', 'new-token'],
      ['browser.extension_disconnected', 'new-token'],
    ]);
    expect(fs.readFileSync(path.join(dir, 'native-host-error.log'), 'utf-8')).toContain('runtime config reloaded');
  });

  it('reports channel disconnects best-effort and swallows transport failures', async () => {
    const send = vi.fn().mockResolvedValue({ ok: true });
    await sendBrowserExtensionDisconnected({
      runtimeConfig: {
        socketPath: '/tmp/browser.sock',
        extensionToken: 'native-token',
        updatedAt: 1,
      },
      reason: 'native_host_stdin_eof',
      send,
    });
    expect(send).toHaveBeenCalledWith({
      socketPath: '/tmp/browser.sock',
      method: 'browser.extension_disconnected',
      extensionToken: 'native-token',
      payload: {
        reason: 'native_host_stdin_eof',
      },
      timeoutMs: 3_000,
    });

    // The gateway being gone must not throw out of the shutdown path.
    const failingSend = vi.fn().mockRejectedValue(new Error('ECONNREFUSED'));
    await expect(sendBrowserExtensionDisconnected({
      runtimeConfig: {
        socketPath: '/tmp/browser.sock',
        extensionToken: 'native-token',
        updatedAt: 1,
      },
      reason: 'native_host_stdin_eof',
      send: failingSend,
    })).resolves.toBeUndefined();
  });

  it('forwards command result messages to Browser Gateway extension RPC', async () => {
    const send = vi.fn().mockResolvedValue({ ok: true });

    await expect(handleBrowserExtensionNativeMessage({
      message: {
        type: 'command_result',
        commandId: 'command-1',
        ok: true,
        result: {
          text: 'Done',
        },
      },
      runtimeConfig: {
        socketPath: '/tmp/browser.sock',
        extensionToken: 'native-token',
        updatedAt: 1,
      },
      send,
    })).resolves.toEqual({
      ok: true,
      ackType: 'command_result',
      commandId: 'command-1',
      result: { ok: true },
    });
    expect(send).toHaveBeenCalledWith({
      socketPath: '/tmp/browser.sock',
      method: 'browser.extension_command_result',
      extensionToken: 'native-token',
      payload: {
        commandId: 'command-1',
        ok: true,
        result: {
          text: 'Done',
        },
      },
    });
  });

  it('forwards the extension\'s answer on its tab claim with a failed command, and nothing that is not a yes or no', async () => {
    const send = vi.fn().mockResolvedValue({ ok: true });
    const runtimeConfig = { socketPath: '/tmp/browser.sock', extensionToken: 'native-token', updatedAt: 1 };
    await handleBrowserExtensionNativeMessage({
      message: { type: 'command_result', commandId: 'command-1', ok: false, error: 'refused', sessionClaimed: true },
      runtimeConfig, send,
    });
    await handleBrowserExtensionNativeMessage({
      message: { type: 'command_result', commandId: 'command-2', ok: false, error: 'refused', sessionClaimed: 'yes' },
      runtimeConfig, send,
    });
    expect(send.mock.calls.map(([input]) => input.payload)).toEqual([
      { commandId: 'command-1', ok: false, error: 'refused', sessionClaimed: true },
      { commandId: 'command-2', ok: false, error: 'refused' },
    ]);
  });

  it('appends native-host fatal startup diagnostics next to runtime config with a size cap', () => {
    const nativeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aio-native-host-'));
    tempDirs.push(nativeDir);
    const configPath = path.join(nativeDir, 'runtime-relay.json');
    const logPath = path.join(nativeDir, 'native-host-error.log');

    appendNativeHostErrorLog({
      configPath,
      message: 'first startup failure',
      now: () => 1_000,
      maxBytes: 180,
    });
    appendNativeHostErrorLog({
      configPath,
      message: 'second startup failure '.repeat(8),
      now: () => 2_000,
      maxBytes: 180,
    });

    const log = fs.readFileSync(logPath, 'utf-8');
    expect(Buffer.byteLength(log, 'utf-8')).toBeLessThanOrEqual(180);
    expect(log).toContain('second startup failure');
    expect(log).not.toContain('first startup failure');
  });

});
