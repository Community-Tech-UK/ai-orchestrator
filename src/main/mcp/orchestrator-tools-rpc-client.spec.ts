import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  OrchestratorToolsRpcClient,
  OrchestratorToolsTimeoutError,
  OrchestratorToolsUnavailableError,
} from './orchestrator-tools-rpc-client';

describe('OrchestratorToolsRpcClient', () => {
  const cleanups: Array<() => void | Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const cleanup = cleanups.pop();
      if (cleanup) {
        await cleanup();
      }
    }
  });

  it('throws OrchestratorToolsUnavailableError when env vars are missing', async () => {
    const client = new OrchestratorToolsRpcClient({ env: {} });
    await expect(
      client.call('orchestrator_tools.git_batch_pull', { root: '/r' }),
    ).rejects.toBeInstanceOf(OrchestratorToolsUnavailableError);
  });

  it('throws OrchestratorToolsUnavailableError when only one env var is set', async () => {
    const a = new OrchestratorToolsRpcClient({
      env: { AI_ORCHESTRATOR_ORCHESTRATOR_TOOLS_SOCKET: '/tmp/x.sock' },
    });
    await expect(
      a.call('orchestrator_tools.git_batch_pull', { root: '/r' }),
    ).rejects.toBeInstanceOf(OrchestratorToolsUnavailableError);

    const b = new OrchestratorToolsRpcClient({
      env: { AI_ORCHESTRATOR_INSTANCE_ID: 'inst-1' },
    });
    await expect(
      b.call('orchestrator_tools.git_batch_pull', { root: '/r' }),
    ).rejects.toBeInstanceOf(OrchestratorToolsUnavailableError);
  });

  it('throws OrchestratorToolsUnavailableError when the capability token is missing', async () => {
    const client = new OrchestratorToolsRpcClient({
      env: {
        AI_ORCHESTRATOR_ORCHESTRATOR_TOOLS_SOCKET: '/tmp/x.sock',
        AI_ORCHESTRATOR_INSTANCE_ID: 'inst-1',
        // AI_ORCHESTRATOR_ORCHESTRATOR_TOOLS_CAPABILITY deliberately absent —
        // simulates a child spawned before per-spawn capabilities existed.
      },
    });
    await expect(
      client.call('orchestrator_tools.git_batch_pull', { root: '/r' }),
    ).rejects.toBeInstanceOf(OrchestratorToolsUnavailableError);
  });

  it('sends a single line-delimited JSON-RPC envelope and resolves the parent reply', async () => {
    if (process.platform === 'win32') return;
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ot-client-test-'));
    const socketPath = path.join(tmpDir, 'ot.sock');
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

    const receivedLines: string[] = [];
    const server = net.createServer((socket) => {
      let buffer = '';
      socket.on('data', (chunk) => {
        buffer += chunk.toString('utf-8');
        const newline = buffer.indexOf('\n');
        if (newline === -1) return;
        receivedLines.push(buffer.slice(0, newline));
        socket.end(
          `${JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            result: { ok: true, called: 'parent' },
          })}\n`,
        );
      });
    });
    await new Promise<void>((resolve) => server.listen(socketPath, () => resolve()));
    cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));

    const client = new OrchestratorToolsRpcClient({
      env: {
        AI_ORCHESTRATOR_ORCHESTRATOR_TOOLS_SOCKET: socketPath,
        AI_ORCHESTRATOR_INSTANCE_ID: 'inst-roundtrip',
        AI_ORCHESTRATOR_ORCHESTRATOR_TOOLS_CAPABILITY: 'cap-roundtrip',
      },
    });

    const result = await client.call('orchestrator_tools.git_batch_pull', { root: '/repo' });

    expect(result).toEqual({ ok: true, called: 'parent' });
    expect(receivedLines).toHaveLength(1);
    const envelope = JSON.parse(receivedLines[0]!) as {
      jsonrpc: string;
      method: string;
      params: { instanceId: string; capability: string; payload: Record<string, unknown> };
    };
    expect(envelope.jsonrpc).toBe('2.0');
    expect(envelope.method).toBe('orchestrator_tools.git_batch_pull');
    expect(envelope.params).toEqual({
      instanceId: 'inst-roundtrip',
      capability: 'cap-roundtrip',
      payload: { root: '/repo' },
    });
  });

  it("rejects with the parent's error message when the response carries an error envelope", async () => {
    if (process.platform === 'win32') return;
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ot-client-err-'));
    const socketPath = path.join(tmpDir, 'ot.sock');
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

    const server = net.createServer((socket) => {
      socket.on('data', () => {
        socket.end(
          `${JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            error: { code: -32000, message: 'boom from parent' },
          })}\n`,
        );
      });
    });
    await new Promise<void>((resolve) => server.listen(socketPath, () => resolve()));
    cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));

    const client = new OrchestratorToolsRpcClient({
      env: {
        AI_ORCHESTRATOR_ORCHESTRATOR_TOOLS_SOCKET: socketPath,
        AI_ORCHESTRATOR_INSTANCE_ID: 'inst-err',
        AI_ORCHESTRATOR_ORCHESTRATOR_TOOLS_CAPABILITY: 'cap-err',
      },
    });

    await expect(client.call('orchestrator_tools.git_batch_pull', { root: '/r' })).rejects.toThrow(
      /boom from parent/,
    );
  });

  it.each(['client', 'call'] as const)('uses the %s timeout if the parent never replies', async (deadline) => {
    if (process.platform === 'win32') return;
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ot-client-to-'));
    const socketPath = path.join(tmpDir, 'ot.sock');
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

    // Track every accepted socket so we can destroy them in cleanup —
    // otherwise server.close() blocks forever waiting for half-open
    // connections from the deliberately-unresponsive parent.
    const acceptedSockets: net.Socket[] = [];
    const server = net.createServer((socket) => {
      acceptedSockets.push(socket);
      /* accept but never reply */
    });
    await new Promise<void>((resolve) => server.listen(socketPath, () => resolve()));
    cleanups.push(() => {
      for (const socket of acceptedSockets) {
        socket.destroy();
      }
      return new Promise<void>((resolve) => server.close(() => resolve()));
    });

    const client = new OrchestratorToolsRpcClient({
      env: {
        AI_ORCHESTRATOR_ORCHESTRATOR_TOOLS_SOCKET: socketPath,
        AI_ORCHESTRATOR_INSTANCE_ID: 'inst-slow',
        AI_ORCHESTRATOR_ORCHESTRATOR_TOOLS_CAPABILITY: 'cap-slow',
      },
      timeoutMs: deadline === 'client' ? 50 : 10_000,
    });

    const options = deadline === 'call' ? { timeoutMs: 50, signal: new AbortController().signal } : undefined;
    const failure = client.call('orchestrator_tools.git_batch_pull', { root: '/r' }, options);
    await expect(failure).rejects.toThrow(/timed out/);
    await expect(failure).rejects.toBeInstanceOf(OrchestratorToolsTimeoutError);
  });
  it('cancels an in-flight call and closes the parent socket when its caller aborts', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'connector-rpc-abort-'));
    const socketPath =
      process.platform === 'win32'
        ? `\\\\.\\pipe\\connector-abort-${Date.now()}`
        : path.join(directory, 'rpc.sock');
    cleanups.push(() => fs.rmSync(directory, { recursive: true, force: true }));
    let received!: () => void;
    const requestReceived = new Promise<void>((resolve) => {
      received = resolve;
    });
    let disconnected!: () => void;
    const peerClosed = new Promise<void>((resolve) => {
      disconnected = resolve;
    });
    const sockets: net.Socket[] = [];
    const server = net.createServer((socket) => {
      sockets.push(socket);
      socket.on('data', () => received());
      socket.once('close', () => disconnected());
    });
    await new Promise<void>((resolve) => server.listen(socketPath, resolve));
    cleanups.push(() => {
      sockets.forEach((socket) => socket.destroy());
      return new Promise<void>((resolve) => server.close(() => resolve()));
    });
    const controller = new AbortController();
    const client = new OrchestratorToolsRpcClient({
      env: {
        AI_ORCHESTRATOR_ORCHESTRATOR_TOOLS_SOCKET: socketPath,
        AI_ORCHESTRATOR_INSTANCE_ID: 'fixture',
        AI_ORCHESTRATOR_ORCHESTRATOR_TOOLS_CAPABILITY: 'PLACEHOLDER_CAPABILITY',
      },
      timeoutMs: 1000,
    });
    const pending = client.call(
      'connectors.graph',
      { name: 'example' },
      { signal: controller.signal },
    );
    const rejected = expect(pending).rejects.toThrow('cancelled');
    await requestReceived;
    controller.abort();
    await rejected;
    await peerClosed;
  });
});
