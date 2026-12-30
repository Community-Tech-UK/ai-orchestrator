import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import * as net from 'node:net';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

vi.mock('electron', () => ({
  app: { getPath: () => os.tmpdir() },
}));

vi.mock('../logging/logger', () => ({
  getLogger: () => ({
    debug: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
  }),
}));

vi.mock('../db/better-sqlite3-driver', () => ({
  defaultDriverFactory: vi.fn(() => {
    throw new Error('better-sqlite3 should not be touched when toolFactory is injected');
  }),
}));

vi.mock('../operator/operator-schema', () => ({
  createOperatorTables: vi.fn(),
}));

vi.mock('../operator/operator-database', () => ({
  defaultOperatorDbPath: () => '/tmp/never-opened.db',
}));

import {
  OrchestratorToolsRpcServer,
  _resetOrchestratorToolsRpcServerForTesting,
  getOrchestratorToolsRpcServer,
} from './orchestrator-tools-rpc-server';
import type { McpServerToolDefinition } from './mcp-server-tools';
import { createNodeConnectionToolDefinitions } from './orchestrator-node-connection-tools';

const KNOWN_INSTANCE = 'instance-known';

function makeServer(overrides: Partial<ConstructorParameters<typeof OrchestratorToolsRpcServer>[0]> = {}): {
  server: OrchestratorToolsRpcServer;
  toolHandler: Mock<McpServerToolDefinition['handler']>;
} {
  const toolHandler = vi.fn(async (args: unknown) => ({ echoed: args }));
  const tools: McpServerToolDefinition[] = [
    {
      name: 'git_batch_pull',
      description: 'test tool',
      inputSchema: { type: 'object' },
      handler: toolHandler,
    },
  ];
  const server = new OrchestratorToolsRpcServer({
    userDataPath: fs.mkdtempSync(path.join(os.tmpdir(), 'ot-rpc-test-')),
    isKnownLocalInstance: (id) => id === KNOWN_INSTANCE,
    toolFactory: () => tools,
    registerCleanup: () => undefined,
    ...overrides,
  });
  return { server, toolHandler };
}

describe('OrchestratorToolsRpcServer.handleRequest', () => {
  afterEach(() => {
    _resetOrchestratorToolsRpcServerForTesting();
  });

  it('dispatches git_batch_pull to the matching tool handler with validated payload', async () => {
    const { server, toolHandler } = makeServer();

    const result = await server.handleRequest({
      jsonrpc: '2.0',
      id: 1,
      method: 'orchestrator_tools.git_batch_pull',
      params: {
        instanceId: KNOWN_INSTANCE,
        payload: { root: '/repo', concurrency: 4 },
      },
    });

    expect(toolHandler).toHaveBeenCalledOnce();
    expect(toolHandler.mock.calls[0]?.[0]).toEqual({ root: '/repo', concurrency: 4 });
    expect(result).toEqual({ echoed: { root: '/repo', concurrency: 4 } });
  });

  it('remembers the tools a session revealed, for that session only', async () => {
    const { server } = makeServer();
    const request = (instanceId: string, method: string, payload: Record<string, unknown>) => server.handleRequest({
      jsonrpc: '2.0', id: 40, method, params: { instanceId, payload },
    });

    await request(KNOWN_INSTANCE, 'orchestrator_tools.tool_reveal_record', { names: ['plan_queue_control'] });

    await expect(request(KNOWN_INSTANCE, 'orchestrator_tools.tool_reveal_get', {}))
      .resolves.toEqual({ revealedNames: ['plan_queue_control'] });
    await expect(request('unknown-instance', 'orchestrator_tools.tool_reveal_get', {}))
      .rejects.toThrow('unknown orchestrator-tools instance');
  });

  it('issues a remote node pairing for the calling local session only, with a validated payload', async () => {
    const issueRemoteNodePairing = vi.fn(async () => ({
      command: 'aio-worker pair "ai-orchestrator://remote-node/pair?host=mac"',
      link: 'ai-orchestrator://remote-node/pair?host=mac',
      connectionConfig: {},
      createdAt: 1,
      expiresAt: 2,
    }));
    const { server } = makeServer({
      issueRemoteNodePairing,
      toolFactory: (context) => createNodeConnectionToolDefinitions(context),
    });
    const request = (instanceId: string, payload: Record<string, unknown>) => server.handleRequest({
      jsonrpc: '2.0',
      id: 30,
      method: 'orchestrator_tools.issue_remote_node_pairing',
      params: { instanceId, payload },
    });

    await expect(request(KNOWN_INSTANCE, { label: ' ct-test-mac ', ttlMinutes: 30 }))
      .resolves.toMatchObject({ expiresAt: 2 });
    expect(issueRemoteNodePairing).toHaveBeenCalledWith({ label: 'ct-test-mac', ttlMinutes: 30, instanceId: KNOWN_INSTANCE });

    // Remote-worker agents and unknown callers are not known local instances.
    await expect(request('remote-instance', {})).rejects.toThrow('unknown orchestrator-tools instance');
    await expect(request(KNOWN_INSTANCE, { ttlMinutes: 61 })).rejects.toThrow();
    await expect(request(KNOWN_INSTANCE, { instanceId: 'someone-else' })).rejects.toThrow();
    expect(issueRemoteNodePairing).toHaveBeenCalledOnce();
  });

  it('routes loop RPC methods to the injected loop operations', async () => {
    const resume = vi.fn(() => ({
      loopRunId: 'loop-1',
      resumed: true,
      status: 'running',
      previousStatus: 'provider-limit',
      restoredFromCheckpoint: true,
    }));
    const close = vi.fn(() => ({
      loopRunId: 'loop-1',
      closed: true,
      previousStatus: 'paused',
      status: 'cancelled',
      startedAt: 1,
      endedAt: 1,
      goal: 'goal',
    }));
    const { server } = makeServer({
      loopOperations: { list: vi.fn(() => ({ count: 0, runs: [] })), resume, close },
    });

    const result = await server.handleRequest({
      jsonrpc: '2.0',
      id: 20,
      method: 'orchestrator_tools.loop.resume',
      params: { instanceId: KNOWN_INSTANCE, payload: { loopRunId: 'loop-1' } },
    });

    expect(resume).toHaveBeenCalledWith({ loopRunId: 'loop-1' });
    expect(result).toMatchObject({ loopRunId: 'loop-1', resumed: true });

    const closed = await server.handleRequest({
      jsonrpc: '2.0',
      id: 24,
      method: 'orchestrator_tools.loop.close',
      params: { instanceId: KNOWN_INSTANCE, payload: { loopRunId: 'loop-1' } },
    });

    expect(close).toHaveBeenCalledWith({ loopRunId: 'loop-1' });
    expect(closed).toMatchObject({ loopRunId: 'loop-1', closed: true, status: 'cancelled' });
  });

  it('refuses loop resume from an instance at the spawn-depth ceiling', async () => {
    const resume = vi.fn();
    const close = vi.fn(() => ({
      loopRunId: 'loop-1',
      closed: true,
      previousStatus: 'paused',
      status: 'cancelled',
      startedAt: 1,
      endedAt: 1,
      goal: 'goal',
    }));
    const list = vi.fn(() => ({ count: 0, runs: [] }));
    const { server } = makeServer({
      loopOperations: { list, resume, close },
      resolveSpawnEligibility: () => false,
    });

    await expect(
      server.handleRequest({
        jsonrpc: '2.0',
        id: 22,
        method: 'orchestrator_tools.loop.resume',
        params: { instanceId: KNOWN_INSTANCE, payload: { loopRunId: 'loop-1' } },
      }),
    ).rejects.toThrow(/spawn-depth limit/);
    expect(resume).not.toHaveBeenCalled();

    // Read-only discovery stays available to the same capped instance.
    await server.handleRequest({
      jsonrpc: '2.0',
      id: 23,
      method: 'orchestrator_tools.loop.list',
      params: { instanceId: KNOWN_INSTANCE, payload: {} },
    });
    expect(list).toHaveBeenCalledOnce();

    // Closing starts no agent work, so the same capped instance may still close a parked loop.
    await server.handleRequest({
      jsonrpc: '2.0',
      id: 25,
      method: 'orchestrator_tools.loop.close',
      params: { instanceId: KNOWN_INSTANCE, payload: { loopRunId: 'loop-1' } },
    });
    expect(close).toHaveBeenCalledOnce();
  });

  it('reports loop RPC as unavailable when no loop operations are wired', async () => {
    const { server } = makeServer();

    await expect(
      server.handleRequest({
        jsonrpc: '2.0',
        id: 21,
        method: 'orchestrator_tools.loop.list',
        params: { instanceId: KNOWN_INSTANCE, payload: {} },
      }),
    ).rejects.toThrow(/Loop CLI operations unavailable/);
  });

  it('rejects requests from unknown instances', async () => {
    const { server } = makeServer();

    await expect(
      server.handleRequest({
        jsonrpc: '2.0',
        id: 2,
        method: 'orchestrator_tools.git_batch_pull',
        params: {
          instanceId: 'instance-evil',
          payload: { root: '/repo' },
        },
      }),
    ).rejects.toThrow(/unknown orchestrator-tools instance/);
  });

  it('rejects unknown method names', async () => {
    const { server } = makeServer();

    await expect(
      server.handleRequest({
        jsonrpc: '2.0',
        id: 3,
        method: 'orchestrator_tools.evil_method',
        params: {
          instanceId: KNOWN_INSTANCE,
          payload: { root: '/repo' },
        },
      }),
    ).rejects.toThrow(/Unknown orchestrator-tools RPC method/);
  });

  it('rejects payloads that fail the git_batch_pull schema', async () => {
    const { server, toolHandler } = makeServer();

    await expect(
      server.handleRequest({
        jsonrpc: '2.0',
        id: 4,
        method: 'orchestrator_tools.git_batch_pull',
        params: {
          instanceId: KNOWN_INSTANCE,
          payload: { root: '' }, // min(1) violation
        },
      }),
    ).rejects.toThrow();
    expect(toolHandler).not.toHaveBeenCalled();
  });

  it('requires instanceId and payload in params', async () => {
    const { server } = makeServer();

    await expect(
      server.handleRequest({
        jsonrpc: '2.0',
        id: 5,
        method: 'orchestrator_tools.git_batch_pull',
        // `params` is typed `unknown`, so `null` is a legitimate value here —
        // this exercises the handler's own runtime validation, not a type error.
        params: null,
      }),
    ).rejects.toThrow(/params are required/);

    await expect(
      server.handleRequest({
        jsonrpc: '2.0',
        id: 6,
        method: 'orchestrator_tools.git_batch_pull',
        params: { payload: { root: '/repo' } },
      }),
    ).rejects.toThrow(/instanceId is required/);

    await expect(
      server.handleRequest({
        jsonrpc: '2.0',
        id: 7,
        method: 'orchestrator_tools.git_batch_pull',
        params: { instanceId: KNOWN_INSTANCE },
      }),
    ).rejects.toThrow(/payload is required/);
  });

  it('dispatches delete_automation to the matching tool with validated payload', async () => {
    const deleteHandler = vi.fn(async (args: unknown) => ({ deleted: true, echoed: args }));
    const { server } = makeServer({
      toolFactory: () => [
        {
          name: 'delete_automation',
          description: 'test tool',
          inputSchema: { type: 'object' },
          handler: deleteHandler,
        },
      ],
    });

    const result = await server.handleRequest({
      jsonrpc: '2.0',
      id: 30,
      method: 'orchestrator_tools.delete_automation',
      params: {
        instanceId: KNOWN_INSTANCE,
        payload: { id: 'auto-1' },
      },
    });

    expect(deleteHandler).toHaveBeenCalledOnce();
    expect(deleteHandler.mock.calls[0]?.[0]).toEqual({ id: 'auto-1' });
    expect(result).toMatchObject({ deleted: true });
  });

  it('dispatches update_automation to the matching tool with validated payload', async () => {
    const updateHandler = vi.fn(async (args: unknown) => ({ echoed: args }));
    const { server } = makeServer({
      toolFactory: () => [
        {
          name: 'update_automation',
          description: 'test tool',
          inputSchema: { type: 'object' },
          handler: updateHandler,
        },
      ],
    });

    const result = await server.handleRequest({
      jsonrpc: '2.0',
      id: 31,
      method: 'orchestrator_tools.update_automation',
      params: {
        instanceId: KNOWN_INSTANCE,
        payload: { id: 'auto-1', enabled: false },
      },
    });

    expect(updateHandler).toHaveBeenCalledOnce();
    expect(updateHandler.mock.calls[0]?.[0]).toEqual({ id: 'auto-1', enabled: false });
    expect(result).toEqual({ echoed: { id: 'auto-1', enabled: false } });
  });

  it('dispatches postpone_automation to the matching tool with validated payload', async () => {
    const postponeHandler = vi.fn(async (args: unknown) => ({ echoed: args }));
    const { server } = makeServer({
      toolFactory: () => [
        {
          name: 'postpone_automation',
          description: 'test tool',
          inputSchema: { type: 'object' },
          handler: postponeHandler,
        },
      ],
    });

    const result = await server.handleRequest({
      jsonrpc: '2.0',
      id: 32,
      method: 'orchestrator_tools.postpone_automation',
      params: {
        instanceId: KNOWN_INSTANCE,
        payload: { id: 'auto-1', delayMinutes: 60 },
      },
    });

    expect(postponeHandler).toHaveBeenCalledOnce();
    expect(postponeHandler.mock.calls[0]?.[0]).toEqual({ id: 'auto-1', delayMinutes: 60 });
    expect(result).toEqual({ echoed: { id: 'auto-1', delayMinutes: 60 } });
  });

  it('rejects postpone_automation payloads that fail the schema (no delay/until)', async () => {
    const postponeHandler = vi.fn();
    const { server } = makeServer({
      toolFactory: () => [
        {
          name: 'postpone_automation',
          description: 'test tool',
          inputSchema: { type: 'object' },
          handler: postponeHandler,
        },
      ],
    });

    await expect(
      server.handleRequest({
        jsonrpc: '2.0',
        id: 33,
        method: 'orchestrator_tools.postpone_automation',
        params: {
          instanceId: KNOWN_INSTANCE,
          payload: { id: 'auto-1' },
        },
      }),
    ).rejects.toThrow();
    expect(postponeHandler).not.toHaveBeenCalled();
  });

  it('dispatches request_doc_review to the matching tool by name', async () => {
    const requestHandler = vi.fn(async (args: unknown) => ({ reviewId: 'rev-1', echoed: args }));
    const { server } = makeServer({
      toolFactory: () => [
        {
          name: 'request_doc_review',
          description: 'test tool',
          inputSchema: { type: 'object' },
          handler: requestHandler,
        },
      ],
    });

    const result = await server.handleRequest({
      jsonrpc: '2.0',
      id: 40,
      method: 'orchestrator_tools.request_doc_review',
      params: {
        instanceId: KNOWN_INSTANCE,
        payload: { artifact_path: '.aio-review/plan.html', title: 'Plan review' },
      },
    });

    expect(requestHandler).toHaveBeenCalledOnce();
    expect(requestHandler.mock.calls[0]?.[0]).toEqual({
      artifact_path: '.aio-review/plan.html',
      title: 'Plan review',
    });
    expect(result).toEqual({
      reviewId: 'rev-1',
      echoed: { artifact_path: '.aio-review/plan.html', title: 'Plan review' },
    });
  });

  it('dispatches get_doc_review_result to the matching tool by name', async () => {
    const getResultHandler = vi.fn(async (args: unknown) => ({ found: true, echoed: args }));
    const { server } = makeServer({
      toolFactory: () => [
        {
          name: 'get_doc_review_result',
          description: 'test tool',
          inputSchema: { type: 'object' },
          handler: getResultHandler,
        },
      ],
    });

    const result = await server.handleRequest({
      jsonrpc: '2.0',
      id: 41,
      method: 'orchestrator_tools.get_doc_review_result',
      params: {
        instanceId: KNOWN_INSTANCE,
        payload: { review_id: 'rev-1' },
      },
    });

    expect(getResultHandler).toHaveBeenCalledOnce();
    expect(getResultHandler.mock.calls[0]?.[0]).toEqual({ review_id: 'rev-1' });
    expect(result).toEqual({ found: true, echoed: { review_id: 'rev-1' } });
  });

  it('dispatches run_on_node to the matching tool with validated payload', async () => {
    const runHandler = vi.fn(async (args: unknown) => ({ instanceId: 'inst-1', echoed: args }));
    const { server } = makeServer({
      toolFactory: () => [
        {
          name: 'run_on_node',
          description: 'test tool',
          inputSchema: { type: 'object' },
          handler: runHandler,
        },
      ],
    });

    const result = await server.handleRequest({
      jsonrpc: '2.0',
      id: 10,
      method: 'orchestrator_tools.run_on_node',
      params: {
        instanceId: KNOWN_INSTANCE,
        payload: {
          node: 'windows-pc',
          prompt: 'run the tests',
          requiresAndroid: true,
          androidDeviceKind: 'emulator',
        },
      },
    });

    expect(runHandler).toHaveBeenCalledOnce();
    expect(runHandler.mock.calls[0]?.[0]).toEqual({
      node: 'windows-pc',
      prompt: 'run the tests',
      requiresAndroid: true,
      androidDeviceKind: 'emulator',
    });
    expect(result).toMatchObject({ instanceId: 'inst-1' });
  });

  it('dispatches exec_on_node with validated exact argv', async () => {
    const handler = vi.fn(async (args: unknown) => ({ exitCode: 0, echoed: args }));
    const { server } = makeServer({
      toolFactory: () => [{
        name: 'exec_on_node', description: 'test tool',
        inputSchema: { type: 'object' }, handler,
      }],
    });

    const result = await server.handleRequest({
      jsonrpc: '2.0', id: 11, method: 'orchestrator_tools.exec_on_node',
      params: {
        instanceId: KNOWN_INSTANCE,
        payload: {
          node: 'windows-pc', executable: 'tool.exe', args: ['one two'],
          scriptSha256: 'b'.repeat(64),
        },
      },
    });

    expect(handler).toHaveBeenCalledWith({
      node: 'windows-pc', executable: 'tool.exe', args: ['one two'],
      scriptSha256: 'b'.repeat(64), timeoutMs: 30_000,
    });
    expect(result).toMatchObject({ exitCode: 0 });
  });

  it('dispatches host process tools and injects the configured operations', async () => {
    const listHostProcesses = vi.fn(async () => ({ processes: [] }));
    const stopLeftoverProcesses = vi.fn(async () => ({ results: [], summary: 'ok' }));
    const seen: Record<string, unknown>[] = [];
    const { server } = makeServer({
      listHostProcesses: listHostProcesses as never,
      stopLeftoverProcesses: stopLeftoverProcesses as never,
      toolFactory: (deps) => {
        seen.push(deps as unknown as Record<string, unknown>);
        return ['list_host_processes', 'stop_leftover_processes'].map((name) => ({
          name, description: 'test tool', inputSchema: { type: 'object' },
          handler: vi.fn(async (args: unknown) => ({ name, args })),
        }));
      },
    });

    const listed = await server.handleRequest({
      jsonrpc: '2.0', id: 21, method: 'orchestrator_tools.list_host_processes',
      params: { instanceId: KNOWN_INSTANCE, payload: { limit: 3 } },
    });
    const stopped = await server.handleRequest({
      jsonrpc: '2.0', id: 22, method: 'orchestrator_tools.stop_leftover_processes',
      params: { instanceId: KNOWN_INSTANCE, payload: { pids: [4242] } },
    });

    expect(listed).toEqual({ name: 'list_host_processes', args: { limit: 3 } });
    expect(stopped).toEqual({ name: 'stop_leftover_processes', args: { pids: [4242] } });
    expect(seen[0]).toMatchObject({ instanceId: KNOWN_INSTANCE, listHostProcesses, stopLeftoverProcesses });
  });

  it('dispatches release tool methods to the matching tool with validated payload', async () => {
    const releaseHandler = vi.fn(async (args: unknown) => ({ release: { committed: true }, echoed: args }));
    const authorizeReleaseMutation = vi.fn(async () => true);
    const { server } = makeServer({
      authorizeReleaseMutation,
      toolFactory: () => [
        {
          name: 'execute_android_play_release',
          description: 'test tool',
          inputSchema: { type: 'object' },
          handler: releaseHandler,
        },
      ],
    });

    const result = await server.handleRequest({
      jsonrpc: '2.0',
      id: 16,
      method: 'orchestrator_tools.execute_android_play_release',
      params: {
        instanceId: KNOWN_INSTANCE,
        payload: {
          appPath: '/repo/app',
          packageName: 'com.example.app',
          versionCode: 42,
          destinationTrack: 'internal',
          track: 'internal',
          aabPath: '/repo/app/build/app-release.aab',
          playServiceAccountJsonPath: '/creds/play.json',
          keystorePropertiesPath: 'keys/app-upload.keystore.properties',
        },
      },
    });

    expect(releaseHandler).toHaveBeenCalledOnce();
    expect(authorizeReleaseMutation).toHaveBeenCalledWith(expect.objectContaining({
      instanceId: KNOWN_INSTANCE,
      method: 'orchestrator_tools.execute_android_play_release',
    }));
    expect(releaseHandler.mock.calls[0]?.[0]).toMatchObject({
      packageName: 'com.example.app',
      versionCode: 42,
      track: 'internal',
    });
    expect(result).toMatchObject({ release: { committed: true } });
  });

  it('blocks release mutations without fresh operator authorization', async () => {
    const releaseHandler = vi.fn();
    const { server } = makeServer({
      authorizeReleaseMutation: vi.fn(async () => false),
      toolFactory: () => [{
        name: 'execute_ios_asc_finalization',
        description: 'test tool',
        inputSchema: { type: 'object' },
        handler: releaseHandler,
      }],
    });

    await expect(server.handleRequest({
      jsonrpc: '2.0',
      id: 160,
      method: 'orchestrator_tools.execute_ios_asc_finalization',
      params: {
        instanceId: KNOWN_INSTANCE,
        payload: {
          bundleId: 'com.example.app',
          buildNumber: '42',
          destination: 'app-store-submit',
        },
      },
    })).rejects.toThrow('release_operator_authorization_required');
    expect(releaseHandler).not.toHaveBeenCalled();
  });

  it.each([
    'graph_calendar_connect', 'graph_calendar_status', 'graph_calendar_list_accounts',
    'graph_calendar_list_calendars', 'graph_calendar_list_events', 'graph_calendar_create_event',
    'graph_calendar_update_event', 'graph_calendar_delete_event',
  ])('refuses retired global calendar RPC %s; calendars require an account connector', async (name) => {
    const { server, toolHandler } = makeServer();
    await expect(server.handleRequest({
      jsonrpc: '2.0', id: 161,
      method: `orchestrator_tools.${name}`,
      params: { instanceId: KNOWN_INSTANCE, payload: {} },
    })).rejects.toThrow(/Unknown orchestrator-tools RPC method/);
    expect(toolHandler).not.toHaveBeenCalled();
  });

  it('dispatches release readiness report requests to the matching tool', async () => {
    const readinessHandler = vi.fn(async (args: unknown) => ({ ready: false, echoed: args }));
    const { server } = makeServer({
      toolFactory: () => [
        {
          name: 'build_release_operational_readiness_report',
          description: 'test tool',
          inputSchema: { type: 'object' },
          handler: readinessHandler,
        },
      ],
    });

    const result = await server.handleRequest({
      jsonrpc: '2.0',
      id: 17,
      method: 'orchestrator_tools.build_release_operational_readiness_report',
      params: {
        instanceId: KNOWN_INSTANCE,
        payload: {
          expectedWorkerVersion: '2026.07.07',
          expectedExtensionVersion: '0.2.1',
          remoteNodes: [],
        },
      },
    });

    expect(readinessHandler).toHaveBeenCalledOnce();
    expect(readinessHandler.mock.calls[0]?.[0]).toMatchObject({
      expectedWorkerVersion: '2026.07.07',
      remoteNodes: [],
    });
    expect(result).toMatchObject({ ready: false });
  });

  it('rejects run_on_node payloads that fail the schema (missing prompt)', async () => {
    const runHandler = vi.fn();
    const { server } = makeServer({
      toolFactory: () => [
        {
          name: 'run_on_node',
          description: 'test tool',
          inputSchema: { type: 'object' },
          handler: runHandler,
        },
      ],
    });

    await expect(
      server.handleRequest({
        jsonrpc: '2.0',
        id: 11,
        method: 'orchestrator_tools.run_on_node',
        params: {
          instanceId: KNOWN_INSTANCE,
          payload: { node: 'windows-pc' },
        },
      }),
    ).rejects.toThrow();
    expect(runHandler).not.toHaveBeenCalled();
  });

  it('dispatches read_node_output to the matching tool with validated payload', async () => {
    const readHandler = vi.fn(async (args: unknown) => ({ status: 'idle', done: true, echoed: args }));
    const { server } = makeServer({
      toolFactory: () => [
        {
          name: 'read_node_output',
          description: 'test tool',
          inputSchema: { type: 'object' },
          handler: readHandler,
        },
      ],
    });

    const result = await server.handleRequest({
      jsonrpc: '2.0',
      id: 12,
      method: 'orchestrator_tools.read_node_output',
      params: {
        instanceId: KNOWN_INSTANCE,
        payload: { instanceId: 'inst-1', limit: 20 },
      },
    });

    expect(readHandler).toHaveBeenCalledOnce();
    expect(readHandler.mock.calls[0]?.[0]).toEqual({ instanceId: 'inst-1', limit: 20 });
    expect(result).toMatchObject({ done: true });
  });

  it('dispatches send_node_input to the matching tool with validated payload', async () => {
    const sendHandler = vi.fn(async (_args: unknown) => ({ instanceId: 'inst-1', status: 'busy', started: true }));
    const { server } = makeServer({
      toolFactory: () => [
        { name: 'send_node_input', description: 'test tool', inputSchema: { type: 'object' }, handler: sendHandler },
      ],
    });

    const result = await server.handleRequest({
      jsonrpc: '2.0',
      id: 13,
      method: 'orchestrator_tools.send_node_input',
      params: { instanceId: KNOWN_INSTANCE, payload: { instanceId: 'inst-1', message: 'again' } },
    });

    expect(sendHandler.mock.calls[0]?.[0]).toEqual({ instanceId: 'inst-1', message: 'again' });
    expect(result).toMatchObject({ started: true });
  });

  it('rejects send_node_input payloads that fail the schema (empty message, extra keys)', async () => {
    const sendHandler = vi.fn();
    const { server } = makeServer({
      toolFactory: () => [
        { name: 'send_node_input', description: 'test tool', inputSchema: { type: 'object' }, handler: sendHandler },
      ],
    });

    for (const payload of [{ instanceId: 'inst-1', message: '' }, { instanceId: 'inst-1', message: 'x', extra: 1 }]) {
      await expect(server.handleRequest({
        jsonrpc: '2.0',
        id: 14,
        method: 'orchestrator_tools.send_node_input',
        params: { instanceId: KNOWN_INSTANCE, payload },
      })).rejects.toThrow();
    }
    expect(sendHandler).not.toHaveBeenCalled();
  });

  it('dispatches list_remote_nodes to the matching tool with validated payload', async () => {
    const listHandler = vi.fn(async (args: unknown) => ({
      connectedCount: 1,
      totalCount: 1,
      nodes: [],
      echoed: args,
    }));
    const { server } = makeServer({
      toolFactory: () => [
        {
          name: 'list_remote_nodes',
          description: 'test tool',
          inputSchema: { type: 'object' },
          handler: listHandler,
        },
      ],
    });

    const result = await server.handleRequest({
      jsonrpc: '2.0',
      id: 14,
      method: 'orchestrator_tools.list_remote_nodes',
      params: {
        instanceId: KNOWN_INSTANCE,
        payload: {},
      },
    });

    expect(listHandler).toHaveBeenCalledOnce();
    expect(listHandler.mock.calls[0]?.[0]).toEqual({});
    expect(result).toMatchObject({ connectedCount: 1, totalCount: 1, nodes: [] });
  });

  it('rejects list_remote_nodes payloads with unexpected properties', async () => {
    const listHandler = vi.fn();
    const { server } = makeServer({
      toolFactory: () => [
        {
          name: 'list_remote_nodes',
          description: 'test tool',
          inputSchema: { type: 'object' },
          handler: listHandler,
        },
      ],
    });

    await expect(
      server.handleRequest({
        jsonrpc: '2.0',
        id: 15,
        method: 'orchestrator_tools.list_remote_nodes',
        params: {
          instanceId: KNOWN_INSTANCE,
          payload: { includeSecrets: true },
        },
      }),
    ).rejects.toThrow();
    expect(listHandler).not.toHaveBeenCalled();
  });

  it('dispatches download_from_node to the matching tool with validated payload', async () => {
    const downloadHandler = vi.fn(async (args: unknown) => ({ ok: true, echoed: args }));
    const { server } = makeServer({
      toolFactory: () => [
        {
          name: 'download_from_node',
          description: 'test tool',
          inputSchema: { type: 'object' },
          handler: downloadHandler,
        },
      ],
    });

    const result = await server.handleRequest({
      jsonrpc: '2.0',
      id: 51,
      method: 'orchestrator_tools.download_from_node',
      params: {
        instanceId: KNOWN_INSTANCE,
        payload: {
          node: 'windows-pc',
          remotePath: 'C:\\Users\\James\\Downloads\\file.docx',
          localPath: '_scratch/file.docx',
          overwrite: false,
        },
      },
    });

    expect(downloadHandler).toHaveBeenCalledOnce();
    expect(downloadHandler.mock.calls[0]?.[0]).toEqual({
      node: 'windows-pc',
      remotePath: 'C:\\Users\\James\\Downloads\\file.docx',
      localPath: '_scratch/file.docx',
      overwrite: false,
    });
    expect(result).toEqual({
      ok: true,
      echoed: {
        node: 'windows-pc',
        remotePath: 'C:\\Users\\James\\Downloads\\file.docx',
        localPath: '_scratch/file.docx',
        overwrite: false,
      },
    });
  });

  it('dispatches download_from_node without localPath so the tool can choose a workspace artifact path', async () => {
    const downloadHandler = vi.fn(async (args: unknown) => ({ ok: true, echoed: args }));
    const { server } = makeServer({
      toolFactory: () => [
        {
          name: 'download_from_node',
          description: 'test tool',
          inputSchema: { type: 'object' },
          handler: downloadHandler,
        },
      ],
    });

    const result = await server.handleRequest({
      jsonrpc: '2.0',
      id: 59,
      method: 'orchestrator_tools.download_from_node',
      params: {
        instanceId: KNOWN_INSTANCE,
        payload: {
          node: 'windows-pc',
          remotePath: 'C:\\Users\\James\\Downloads\\file.docx',
        },
      },
    });

    expect(downloadHandler).toHaveBeenCalledOnce();
    expect(downloadHandler.mock.calls[0]?.[0]).toEqual({
      node: 'windows-pc',
      remotePath: 'C:\\Users\\James\\Downloads\\file.docx',
    });
    expect(result).toEqual({
      ok: true,
      echoed: {
        node: 'windows-pc',
        remotePath: 'C:\\Users\\James\\Downloads\\file.docx',
      },
    });
  });

  it('rejects download_from_node payloads without a remotePath before invoking the tool', async () => {
    const downloadHandler = vi.fn();
    const { server } = makeServer({
      toolFactory: () => [
        {
          name: 'download_from_node',
          description: 'test tool',
          inputSchema: { type: 'object' },
          handler: downloadHandler,
        },
      ],
    });

    await expect(
      server.handleRequest({
        jsonrpc: '2.0',
        id: 52,
        method: 'orchestrator_tools.download_from_node',
        params: {
          instanceId: KNOWN_INSTANCE,
          payload: { node: 'windows-pc', localPath: '_scratch/file.docx' },
        },
      }),
    ).rejects.toThrow();
    expect(downloadHandler).not.toHaveBeenCalled();
  });

  it('dispatches file transfer helper tools to the matching tool with validated payloads', async () => {
    const listHandler = vi.fn(async (args: unknown) => ({ tool: 'list', args }));
    const findHandler = vi.fn(async (args: unknown) => ({ tool: 'find', args }));
    const infoHandler = vi.fn(async (args: unknown) => ({ tool: 'info', args }));
    const uploadHandler = vi.fn(async (args: unknown) => ({ tool: 'upload', args }));
    const { server } = makeServer({
      toolFactory: () => [
        { name: 'list_node_files', description: 'test tool', inputSchema: { type: 'object' }, handler: listHandler },
        { name: 'find_node_files', description: 'test tool', inputSchema: { type: 'object' }, handler: findHandler },
        { name: 'get_node_file_info', description: 'test tool', inputSchema: { type: 'object' }, handler: infoHandler },
        { name: 'upload_to_node', description: 'test tool', inputSchema: { type: 'object' }, handler: uploadHandler },
      ],
    });

    await server.handleRequest({
      jsonrpc: '2.0',
      id: 54,
      method: 'orchestrator_tools.list_node_files',
      params: { instanceId: KNOWN_INSTANCE, payload: { node: 'windows-pc', path: 'C:\\Users\\James\\Downloads' } },
    });
    await server.handleRequest({
      jsonrpc: '2.0',
      id: 55,
      method: 'orchestrator_tools.find_node_files',
      params: { instanceId: KNOWN_INSTANCE, payload: { node: 'windows-pc', extensions: ['.pdf'], limit: 5 } },
    });
    await server.handleRequest({
      jsonrpc: '2.0',
      id: 56,
      method: 'orchestrator_tools.get_node_file_info',
      params: { instanceId: KNOWN_INSTANCE, payload: { node: 'windows-pc', path: 'C:\\Users\\James\\Downloads\\a.pdf' } },
    });
    await server.handleRequest({
      jsonrpc: '2.0',
      id: 57,
      method: 'orchestrator_tools.upload_to_node',
      params: { instanceId: KNOWN_INSTANCE, payload: { node: 'windows-pc', localPath: '_scratch/a.pdf' } },
    });

    expect(listHandler).toHaveBeenCalledWith({ node: 'windows-pc', path: 'C:\\Users\\James\\Downloads' });
    expect(findHandler).toHaveBeenCalledWith({ node: 'windows-pc', extensions: ['.pdf'], limit: 5 });
    expect(infoHandler).toHaveBeenCalledWith({
      node: 'windows-pc',
      path: 'C:\\Users\\James\\Downloads\\a.pdf',
    });
    expect(uploadHandler).toHaveBeenCalledWith({ node: 'windows-pc', localPath: '_scratch/a.pdf' });
  });

  it('dispatches collect_browser_download to the matching tool with validated payload', async () => {
    const collectHandler = vi.fn(async (args: unknown) => ({ ok: false, echoed: args }));
    const { server } = makeServer({
      toolFactory: () => [
        {
          name: 'collect_browser_download',
          description: 'test tool',
          inputSchema: { type: 'object' },
          handler: collectHandler,
        },
      ],
    });

    const result = await server.handleRequest({
      jsonrpc: '2.0',
      id: 53,
      method: 'orchestrator_tools.collect_browser_download',
      params: {
        instanceId: KNOWN_INSTANCE,
        payload: {
          node: 'windows-pc',
          fileNameHint: 'invoice',
          extensions: ['.pdf'],
        },
      },
    });

    expect(collectHandler).toHaveBeenCalledOnce();
    expect(collectHandler.mock.calls[0]?.[0]).toEqual({
      node: 'windows-pc',
      fileNameHint: 'invoice',
      extensions: ['.pdf'],
    });
    expect(result).toEqual({
      ok: false,
      echoed: {
        node: 'windows-pc',
        fileNameHint: 'invoice',
        extensions: ['.pdf'],
      },
    });
  });

  it('dispatches settings.set to the matching tool with validated payload', async () => {
    const setHandler = vi.fn(async (args: unknown) => ({ ok: true, echoed: args }));
    const { server } = makeServer({
      toolFactory: () => [
        {
          name: 'set_setting',
          description: 'test tool',
          inputSchema: { type: 'object' },
          handler: setHandler,
        },
      ],
    });

    const result = await server.handleRequest({
      jsonrpc: '2.0',
      id: 40,
      method: 'orchestrator_tools.settings.set',
      params: {
        instanceId: KNOWN_INSTANCE,
        payload: { key: 'theme', value: 'light' },
      },
    });

    expect(setHandler).toHaveBeenCalledOnce();
    expect(setHandler.mock.calls[0]?.[0]).toEqual({ key: 'theme', value: 'light' });
    expect(result).toEqual({ ok: true, echoed: { key: 'theme', value: 'light' } });
  });

  it('rejects settings.set payloads with an empty key', async () => {
    const setHandler = vi.fn();
    const { server } = makeServer({
      toolFactory: () => [
        {
          name: 'set_setting',
          description: 'test tool',
          inputSchema: { type: 'object' },
          handler: setHandler,
        },
      ],
    });

    await expect(
      server.handleRequest({
        jsonrpc: '2.0',
        id: 41,
        method: 'orchestrator_tools.settings.set',
        params: {
          instanceId: KNOWN_INSTANCE,
          payload: { key: '', value: 'light' },
        },
      }),
    ).rejects.toThrow();
    expect(setHandler).not.toHaveBeenCalled();
  });

  it('rejects settings.set payloads with an omitted value before invoking the tool', async () => {
    const setHandler = vi.fn();
    const { server } = makeServer({
      toolFactory: () => [
        {
          name: 'set_setting',
          description: 'test tool',
          inputSchema: { type: 'object' },
          handler: setHandler,
        },
      ],
    });

    await expect(
      server.handleRequest({
        jsonrpc: '2.0',
        id: 43,
        method: 'orchestrator_tools.settings.set',
        params: {
          instanceId: KNOWN_INSTANCE,
          payload: { key: 'theme' },
        },
      }),
    ).rejects.toThrow();
    expect(setHandler).not.toHaveBeenCalled();
  });

  it('dispatches node_config.update to the matching tool with validated payload', async () => {
    const updateHandler = vi.fn(async (args: unknown) => ({ ok: true, echoed: args }));
    const { server } = makeServer({
      toolFactory: () => [
        {
          name: 'update_node_config',
          description: 'test tool',
          inputSchema: { type: 'object' },
          handler: updateHandler,
        },
      ],
    });

    const result = await server.handleRequest({
      jsonrpc: '2.0',
      id: 42,
      method: 'orchestrator_tools.node_config.update',
      params: {
        instanceId: KNOWN_INSTANCE,
        payload: { nodeId: 'windows-pc', extensionRelay: { enabled: true } },
      },
    });

    expect(updateHandler).toHaveBeenCalledOnce();
    expect(updateHandler.mock.calls[0]?.[0]).toEqual({
      nodeId: 'windows-pc',
      extensionRelay: { enabled: true },
    });
    expect(result).toMatchObject({ ok: true });
  });

  it('rejects read_node_output payloads that fail the schema (missing instanceId)', async () => {
    const readHandler = vi.fn();
    const { server } = makeServer({
      toolFactory: () => [
        {
          name: 'read_node_output',
          description: 'test tool',
          inputSchema: { type: 'object' },
          handler: readHandler,
        },
      ],
    });

    await expect(
      server.handleRequest({
        jsonrpc: '2.0',
        id: 13,
        method: 'orchestrator_tools.read_node_output',
        params: {
          instanceId: KNOWN_INSTANCE,
          payload: { limit: 20 },
        },
      }),
    ).rejects.toThrow();
    expect(readHandler).not.toHaveBeenCalled();
  });

  it('rate-limits per instance', async () => {
    const { server } = makeServer({ rateLimit: { maxRequests: 2, windowMs: 60_000 } });

    const ok1 = server.handleRequest({
      jsonrpc: '2.0',
      id: 1,
      method: 'orchestrator_tools.git_batch_pull',
      params: { instanceId: KNOWN_INSTANCE, payload: { root: '/r1' } },
    });
    const ok2 = server.handleRequest({
      jsonrpc: '2.0',
      id: 2,
      method: 'orchestrator_tools.git_batch_pull',
      params: { instanceId: KNOWN_INSTANCE, payload: { root: '/r2' } },
    });
    await expect(ok1).resolves.toBeDefined();
    await expect(ok2).resolves.toBeDefined();

    await expect(
      server.handleRequest({
        jsonrpc: '2.0',
        id: 3,
        method: 'orchestrator_tools.git_batch_pull',
        params: { instanceId: KNOWN_INSTANCE, payload: { root: '/r3' } },
      }),
    ).rejects.toThrow(/rate limit exceeded/);
  });
});

describe('OrchestratorToolsRpcServer.getInstanceCapability', () => {
  afterEach(() => {
    _resetOrchestratorToolsRpcServerForTesting();
  });

  it('returns null for an instance that is not known locally (never mints for a guessed id)', () => {
    const { server } = makeServer();
    expect(server.getInstanceCapability('instance-unknown')).toBeNull();
  });

  it('returns a token for a known local instance, stable across repeated calls', () => {
    const { server } = makeServer();
    const first = server.getInstanceCapability(KNOWN_INSTANCE);
    const second = server.getInstanceCapability(KNOWN_INSTANCE);
    expect(first).toBeTruthy();
    expect(first).toBe(second);
  });

  it('mints different tokens for two different instances', () => {
    const { server } = makeServer({ isKnownLocalInstance: () => true });
    expect(server.getInstanceCapability('instance-a')).not.toBe(server.getInstanceCapability('instance-b'));
  });

  it('mints for an instance still being recovered but serves it only once published', async () => {
    let published = false;
    const { server, toolHandler } = makeServer({
      isKnownLocalInstance: (id) => published && id === 'instance-pending',
      canMintInstanceCapability: (id) => id === 'instance-pending',
    });
    expect(server.getInstanceCapability('instance-pending')).toBeTruthy();
    expect(server.getInstanceCapability('instance-unknown')).toBeNull();
    const request = {
      jsonrpc: '2.0' as const,
      id: 1,
      method: 'orchestrator_tools.git_batch_pull' as const,
      params: { instanceId: 'instance-pending', payload: { root: '/repo' } },
    };
    await expect(server.handleRequest(request)).rejects.toThrow('unknown orchestrator-tools instance');
    expect(toolHandler).not.toHaveBeenCalled();

    published = true;
    await expect(server.handleRequest(request)).resolves.toBeDefined();
    expect(toolHandler).toHaveBeenCalledOnce();
  });
});

describe('OrchestratorToolsRpcServer abort-signal plumbing', () => {
  afterEach(() => {
    _resetOrchestratorToolsRpcServerForTesting();
  });

  it('threads the handleRequest abortSignal through to the tool runtime context (WS: RPC cancellation)', async () => {
    const capturedContexts: unknown[] = [];
    const server = new OrchestratorToolsRpcServer({
      userDataPath: fs.mkdtempSync(path.join(os.tmpdir(), 'ot-rpc-abort-')),
      isKnownLocalInstance: (id) => id === KNOWN_INSTANCE,
      registerCleanup: () => undefined,
      toolFactory: (context) => {
        capturedContexts.push(context);
        return [{
          name: 'git_batch_pull',
          description: '',
          inputSchema: { type: 'object' },
          handler: async () => ({ ok: true }),
        }];
      },
    });
    const abortController = new AbortController();

    await server.handleRequest({
      jsonrpc: '2.0',
      id: 1,
      method: 'orchestrator_tools.git_batch_pull',
      params: { instanceId: KNOWN_INSTANCE, payload: { root: '/r' } },
    }, abortController.signal);

    expect(capturedContexts).toHaveLength(1);
    expect((capturedContexts[0] as { abortSignal?: AbortSignal }).abortSignal).toBe(abortController.signal);
  });

  it('handleRequest without an abortSignal argument leaves the tool context abortSignal undefined', async () => {
    const capturedContexts: unknown[] = [];
    const server = new OrchestratorToolsRpcServer({
      userDataPath: fs.mkdtempSync(path.join(os.tmpdir(), 'ot-rpc-abort-none-')),
      isKnownLocalInstance: (id) => id === KNOWN_INSTANCE,
      registerCleanup: () => undefined,
      toolFactory: (context) => {
        capturedContexts.push(context);
        return [{
          name: 'git_batch_pull',
          description: '',
          inputSchema: { type: 'object' },
          handler: async () => ({ ok: true }),
        }];
      },
    });

    await server.handleRequest({
      jsonrpc: '2.0',
      id: 1,
      method: 'orchestrator_tools.git_batch_pull',
      params: { instanceId: KNOWN_INSTANCE, payload: { root: '/r' } },
    });

    expect((capturedContexts[0] as { abortSignal?: AbortSignal }).abortSignal).toBeUndefined();
  });
});

describe('OrchestratorToolsRpcServer socket roundtrip', () => {
  let tmpDir: string;
  let server: OrchestratorToolsRpcServer;
  let toolHandler: Mock<McpServerToolDefinition['handler']>;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ot-rpc-sock-'));
    toolHandler = vi.fn(async () => ({ ok: true, ran: 'in parent' }));
    server = new OrchestratorToolsRpcServer({
      userDataPath: tmpDir,
      isKnownLocalInstance: (id) => id === KNOWN_INSTANCE,
      toolFactory: () => [
        {
          name: 'git_batch_pull',
          description: '',
          inputSchema: { type: 'object' },
          handler: toolHandler,
        },
      ],
      registerCleanup: () => undefined,
    });
    await server.start();
  });

  afterEach(async () => {
    await server.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    _resetOrchestratorToolsRpcServerForTesting();
  });

  /** Sends one line-delimited JSON-RPC request over a real socket and resolves with the parsed reply. */
  function sendOverSocket(socketPath: string, request: Record<string, unknown>): Promise<unknown> {
    return new Promise<unknown>((resolve, reject) => {
      const client = net.connect(socketPath);
      let buffer = '';
      const timer = setTimeout(() => {
        client.destroy();
        reject(new Error('socket roundtrip timed out'));
      }, 3000);
      client.on('connect', () => {
        client.write(`${JSON.stringify(request)}\n`);
      });
      client.on('data', (chunk) => {
        buffer += chunk.toString('utf-8');
        const newline = buffer.indexOf('\n');
        if (newline === -1) return;
        clearTimeout(timer);
        try {
          resolve(JSON.parse(buffer.slice(0, newline)));
        } catch (err) {
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      });
      client.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });
  }

  it('handles an actual JSON-RPC roundtrip over a real socket, authenticated by capability', async () => {
    if (process.platform === 'win32') {
      // Skip on Windows — uses named pipes, the test connect path differs.
      return;
    }
    const socketPath = server.getSocketPath();
    expect(socketPath).toBeTruthy();
    const capability = server.getInstanceCapability(KNOWN_INSTANCE);
    expect(capability).toBeTruthy();

    const response = await sendOverSocket(socketPath!, {
      jsonrpc: '2.0',
      id: 99,
      method: 'orchestrator_tools.git_batch_pull',
      params: {
        instanceId: KNOWN_INSTANCE,
        capability,
        payload: { root: '/repo' },
      },
    });

    expect(response).toEqual({
      jsonrpc: '2.0',
      id: 99,
      result: { ok: true, ran: 'in parent' },
    });
    expect(toolHandler).toHaveBeenCalledOnce();
  });

  it('rejects a real socket request with a missing capability token (fail closed — e.g. a child spawned before capabilities existed)', async () => {
    if (process.platform === 'win32') return;
    const socketPath = server.getSocketPath();

    const response = await sendOverSocket(socketPath!, {
      jsonrpc: '2.0',
      id: 100,
      method: 'orchestrator_tools.git_batch_pull',
      params: {
        instanceId: KNOWN_INSTANCE,
        // capability deliberately omitted
        payload: { root: '/repo' },
      },
    }) as { error?: { message: string } };

    expect(response.error?.message).toBe('invalid or missing orchestrator-tools capability token');
    expect(toolHandler).not.toHaveBeenCalled();
  });

  it('rejects a real socket request with a wrong capability token (fail closed)', async () => {
    if (process.platform === 'win32') return;
    const socketPath = server.getSocketPath();

    const response = await sendOverSocket(socketPath!, {
      jsonrpc: '2.0',
      id: 101,
      method: 'orchestrator_tools.git_batch_pull',
      params: {
        instanceId: KNOWN_INSTANCE,
        capability: 'forged-token',
        payload: { root: '/repo' },
      },
    }) as { error?: { message: string } };

    expect(response.error?.message).toBe('invalid or missing orchestrator-tools capability token');
    expect(toolHandler).not.toHaveBeenCalled();
  });

  it('handleRequest called directly (no socket) stays callable without a capability — preserves the existing direct-dispatch test surface', async () => {
    const result = await server.handleRequest({
      jsonrpc: '2.0',
      id: 102,
      method: 'orchestrator_tools.git_batch_pull',
      params: { instanceId: KNOWN_INSTANCE, payload: { root: '/repo' } },
    });

    expect(result).toEqual({ ok: true, ran: 'in parent' });
  });
});

describe('OrchestratorToolsRpcServer spawn-eligibility scoping (#18a/#19)', () => {
  afterEach(() => {
    _resetOrchestratorToolsRpcServerForTesting();
  });

  function threeToolServer(resolveSpawnEligibility?: (id: string) => boolean) {
    const tools: McpServerToolDefinition[] = ['git_batch_pull', 'list_remote_nodes', 'run_on_node', 'exec_on_node', 'read_node_output'].map(
      (name) => ({
        name,
        description: `test ${name}`,
        inputSchema: { type: 'object' },
        handler: vi.fn(async (args: unknown) => ({ name, args })),
      }),
    );
    return new OrchestratorToolsRpcServer({
      userDataPath: fs.mkdtempSync(path.join(os.tmpdir(), 'ot-rpc-scope-')),
      isKnownLocalInstance: (id) => id === KNOWN_INSTANCE,
      toolFactory: () => tools,
      registerCleanup: () => undefined,
      resolveSpawnEligibility,
    });
  }

  it('strips run_on_node for an instance that is no longer spawn-eligible', async () => {
    const server = threeToolServer(() => false);
    await expect(
      server.handleRequest({
        jsonrpc: '2.0',
        id: 1,
        method: 'orchestrator_tools.run_on_node',
        params: { instanceId: KNOWN_INSTANCE, payload: { prompt: 'do a thing' } },
      }),
    ).rejects.toThrow(/run_on_node tool unavailable/);
  });

  it('strips exec_on_node from the leaf toolset', async () => {
    const server = threeToolServer(() => false);
    await expect(server.handleRequest({
      jsonrpc: '2.0', id: 6, method: 'orchestrator_tools.exec_on_node',
      params: {
        instanceId: KNOWN_INSTANCE,
        payload: { node: 'windows-pc', executable: 'tool.exe', args: [] },
      },
    })).rejects.toThrow(/exec_on_node tool unavailable/);
  });

  it('still exposes the non-spawn tools to an ineligible instance', async () => {
    const server = threeToolServer(() => false);
    const result = await server.handleRequest({
      jsonrpc: '2.0',
      id: 2,
      method: 'orchestrator_tools.read_node_output',
      params: { instanceId: KNOWN_INSTANCE, payload: { instanceId: 'remote-1' } },
    });
    expect(result).toMatchObject({ name: 'read_node_output' });
  });

  it('dispatches account_trial with the configured lease service and withholds it from an instance at the spawn-depth limit', async () => {
    const accountTrial = { reserve: vi.fn(), startSession: vi.fn(), release: vi.fn(), status: vi.fn() };
    const seen: Record<string, unknown>[] = [];
    const make = (eligible: boolean) => new OrchestratorToolsRpcServer({
      userDataPath: fs.mkdtempSync(path.join(os.tmpdir(), 'ot-rpc-trial-')),
      isKnownLocalInstance: (id) => id === KNOWN_INSTANCE,
      accountTrial: accountTrial as never,
      toolFactory: (deps) => {
        seen.push(deps as unknown as Record<string, unknown>);
        return ['account_trial', 'run_on_node'].map((name) => ({
          name, description: `test ${name}`, inputSchema: { type: 'object' }, handler: vi.fn(async (args: unknown) => ({ name, args })),
        }));
      },
      registerCleanup: () => undefined,
      resolveSpawnEligibility: () => eligible,
    });
    const call = (server: OrchestratorToolsRpcServer, payload: Record<string, unknown>) => server.handleRequest({
      jsonrpc: '2.0', id: 41, method: 'orchestrator_tools.account_trial', params: { instanceId: KNOWN_INSTANCE, payload },
    });

    await expect(call(make(true), { action: 'status' })).resolves.toEqual({ name: 'account_trial', args: { action: 'status' } });
    expect(seen[0]).toMatchObject({ instanceId: KNOWN_INSTANCE, accountTrial });
    await expect(call(make(false), { action: 'status' })).rejects.toThrow(/account_trial tool unavailable/);
  });

  it('dispatches codex_test_profile with the configured fixture service and withholds it from an instance at the spawn-depth limit', async () => {
    const codexTestProfile = { create: vi.fn(), status: vi.fn(), claim: vi.fn(), remove: vi.fn() };
    const seen: Record<string, unknown>[] = [];
    const make = (eligible: boolean) => new OrchestratorToolsRpcServer({
      userDataPath: fs.mkdtempSync(path.join(os.tmpdir(), 'ot-rpc-codex-test-profile-')),
      isKnownLocalInstance: (id) => id === KNOWN_INSTANCE,
      codexTestProfile: codexTestProfile as never,
      toolFactory: (deps) => {
        seen.push(deps as unknown as Record<string, unknown>);
        return ['codex_test_profile', 'run_on_node'].map((name) => ({
          name, description: `test ${name}`, inputSchema: { type: 'object' }, handler: vi.fn(async (args: unknown) => ({ name, args })),
        }));
      },
      registerCleanup: () => undefined,
      resolveSpawnEligibility: () => eligible,
    });
    const call = (server: OrchestratorToolsRpcServer, payload: Record<string, unknown>) => server.handleRequest({
      jsonrpc: '2.0', id: 42, method: 'orchestrator_tools.codex_test_profile', params: { instanceId: KNOWN_INSTANCE, payload },
    });

    await expect(call(make(true), { action: 'status' })).resolves.toEqual({ name: 'codex_test_profile', args: { action: 'status' } });
    expect(seen[0]).toMatchObject({ instanceId: KNOWN_INSTANCE, codexTestProfile });
    await expect(call(make(false), { action: 'status' })).rejects.toThrow(/codex_test_profile tool unavailable/);
  });

  it('keeps the host process tools for an ineligible (leaf) instance', async () => {
    const server = new OrchestratorToolsRpcServer({
      userDataPath: fs.mkdtempSync(path.join(os.tmpdir(), 'ot-rpc-scope-')),
      isKnownLocalInstance: (id) => id === KNOWN_INSTANCE,
      toolFactory: () => ['list_host_processes', 'stop_leftover_processes', 'run_on_node'].map((name) => ({
        name, description: `test ${name}`, inputSchema: { type: 'object' }, handler: vi.fn(async () => ({ name })),
      })),
      registerCleanup: () => undefined,
      resolveSpawnEligibility: () => false,
    });
    const call = (method: string, payload: Record<string, unknown>) => server.handleRequest({
      jsonrpc: '2.0', id: 31, method, params: { instanceId: KNOWN_INSTANCE, payload },
    });
    await expect(call('orchestrator_tools.list_host_processes', {})).resolves.toEqual({ name: 'list_host_processes' });
    await expect(call('orchestrator_tools.stop_leftover_processes', { pids: [42] })).resolves.toEqual({ name: 'stop_leftover_processes' });
    await expect(call('orchestrator_tools.run_on_node', { prompt: 'x' })).rejects.toThrow(/run_on_node tool unavailable/);
  });

  it('still exposes list_remote_nodes to an ineligible instance', async () => {
    const server = threeToolServer(() => false);
    const result = await server.handleRequest({
      jsonrpc: '2.0',
      id: 5,
      method: 'orchestrator_tools.list_remote_nodes',
      params: { instanceId: KNOWN_INSTANCE, payload: {} },
    });
    expect(result).toMatchObject({ name: 'list_remote_nodes' });
  });

  it('keeps run_on_node when the instance is still spawn-eligible', async () => {
    const server = threeToolServer(() => true);
    const result = await server.handleRequest({
      jsonrpc: '2.0',
      id: 3,
      method: 'orchestrator_tools.run_on_node',
      params: { instanceId: KNOWN_INSTANCE, payload: { prompt: 'do a thing' } },
    });
    expect(result).toMatchObject({ name: 'run_on_node' });
  });

  it('keeps the full toolset when no eligibility resolver is wired', async () => {
    const server = threeToolServer(undefined);
    const result = await server.handleRequest({
      jsonrpc: '2.0',
      id: 4,
      method: 'orchestrator_tools.run_on_node',
      params: { instanceId: KNOWN_INSTANCE, payload: { prompt: 'do a thing' } },
    });
    expect(result).toMatchObject({ name: 'run_on_node' });
  });
});

describe('OrchestratorToolsRpcServer singleton', () => {
  afterEach(() => {
    _resetOrchestratorToolsRpcServerForTesting();
  });

  it('returns the same instance from getOrchestratorToolsRpcServer', () => {
    const a = getOrchestratorToolsRpcServer({ registerCleanup: () => undefined });
    const b = getOrchestratorToolsRpcServer({ registerCleanup: () => undefined });
    expect(a).toBe(b);
  });
});
