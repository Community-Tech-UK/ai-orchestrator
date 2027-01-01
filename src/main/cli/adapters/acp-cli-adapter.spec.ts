import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * One stable logger instance so tests can assert on what the adapter logged.
 * `getLogger` is called at module scope, so a factory returning a fresh object
 * per call would hand the adapter a spy no test can reach.
 */
const loggerMock = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn(),
  debug: vi.fn(),
  error: vi.fn(),
}));

vi.mock('../../logging/logger', () => ({
  getLogger: () => loggerMock,
}));

import { PermissionRegistry } from '../../orchestration/permission-registry';
import type {
  AcpJsonRpcRequest,
  AcpJsonRpcSuccessResponse,
} from '../../../shared/types/cli.types';
import {
  createInitializedAgentHarness,
  FakeAcpProcess,
  TestAcpCliAdapter,
} from './acp-cli-adapter.test-helpers';
import { normalizeAcpModelId } from './acp-cli-adapter';
import { setAcpAttachmentStoreDirForTesting } from './acp-attachment-store';
import { isRecoverableAcpPromptTurnError } from '../../instance/instance-communication-adapter-helpers';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

describe('normalizeAcpModelId', () => {
  it('strips the [...] attribute block from the ACP model id', () => {
    expect(normalizeAcpModelId('composer-2.5[fast=true]')).toBe('composer-2.5');
    expect(normalizeAcpModelId('gpt-5.3-codex[reasoning=medium,fast=false]')).toBe('gpt-5.3-codex');
    expect(normalizeAcpModelId('claude-opus-4-8[thinking=true,effort=high]')).toBe('claude-opus-4-8');
  });

  it('maps the Cursor `default` sentinel to our `auto` id', () => {
    expect(normalizeAcpModelId('default[]')).toBe('auto');
    expect(normalizeAcpModelId('default')).toBe('auto');
  });

  it('passes through a bare id and rejects empty/missing input', () => {
    expect(normalizeAcpModelId('composer-2.5')).toBe('composer-2.5');
    expect(normalizeAcpModelId('')).toBeUndefined();
    expect(normalizeAcpModelId(undefined)).toBeUndefined();
  });
});

describe('AcpCliAdapter', () => {
  beforeEach(() => {
    PermissionRegistry._resetForTesting();
  });

  afterEach(() => {
    PermissionRegistry._resetForTesting();
  });

  it('does not advertise resume until the ACP agent proves loadSession support', () => {
    const proc = new FakeAcpProcess();
    const adapter = new TestAcpCliAdapter(proc, {
      command: process.execPath,
      args: [],
      requestTimeoutMs: 100,
      workingDirectory: '/tmp',
    });

    expect(adapter.getRuntimeCapabilities().supportsResume).toBe(false);
  });

  it('advertises a resident process without enabling live steer semantics', () => {
    const proc = new FakeAcpProcess();
    const adapter = new TestAcpCliAdapter(proc, {
      command: process.execPath,
      args: [],
      requestTimeoutMs: 100,
      workingDirectory: '/tmp',
    });

    expect(adapter.getAdapterCapabilities()).toEqual({
      residentSession: true,
      liveInterrupt: false,
      liveSteer: false,
    });
  });

  it('initializes the ACP transport and opens a new session', async () => {
    const proc = createInitializedAgentHarness();

    const adapter = new TestAcpCliAdapter(proc, {
      command: process.execPath,
      workingDirectory: '/tmp',
    });

    const statusHandler = vi.fn();
    adapter.on('status', statusHandler);

    await expect(adapter.spawn()).resolves.toBe(4242);
    expect(proc.receivedMessages[0]).toMatchObject({
      method: 'initialize',
    });

    const initializeRequest = proc.receivedMessages.find((message) =>
      'method' in message && message.method === 'initialize',
    ) as AcpJsonRpcRequest | undefined;
    const sessionNewRequest = proc.receivedMessages.find((message) =>
      'method' in message && message.method === 'session/new',
    ) as AcpJsonRpcRequest | undefined;

    expect(initializeRequest?.params).toMatchObject({
      protocolVersion: 1,
      clientInfo: expect.objectContaining({ name: 'ai-orchestrator' }),
    });
    expect(sessionNewRequest?.params).toMatchObject({
      cwd: '/tmp',
    });
    expect(adapter.getSessionId()).toBe('sess-acp-1');
    expect(adapter.getRuntimeCapabilities().supportsResume).toBe(true);
    expect(statusHandler).toHaveBeenCalledWith('ready');

    proc.exit();
  });

  it('fills the MCP server arrays OpenCode requires before session/new', async () => {
    const proc = new FakeAcpProcess();
    proc.onRequest('initialize', (message) => {
      proc.respond(message.id, {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true, mcpCapabilities: { http: true } },
      });
    });
    proc.onRequest('session/new', (message) => {
      proc.respond(message.id, { sessionId: 'sess-mcp-arrays' });
    });

    const adapter = new TestAcpCliAdapter(proc, {
      command: process.execPath,
      workingDirectory: '/tmp',
      mcpServers: [
        { name: 'lsp', command: 'node', args: ['lsp.js'] },
        { name: 'remote', type: 'http', url: 'https://mcp.example/mcp' },
      ],
    });

    await adapter.spawn();

    const sessionNewRequest = proc.receivedMessages.find((message) =>
      'method' in message && message.method === 'session/new',
    ) as AcpJsonRpcRequest | undefined;
    expect(sessionNewRequest?.params).toMatchObject({
      mcpServers: [
        { name: 'lsp', command: 'node', args: ['lsp.js'], env: [] },
        { name: 'remote', type: 'http', url: 'https://mcp.example/mcp', headers: [] },
      ],
    });

    proc.exit();
  });

  it('authenticates with the configured ACP method before opening a session', async () => {
    const proc = new FakeAcpProcess();
    proc.onRequest('initialize', (message) => {
      proc.respond(message.id, {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true },
        authMethods: [{ id: 'cursor_login', name: 'Cursor Login' }],
      });
    });
    proc.onRequest('authenticate', (message) => {
      proc.respond(message.id, null);
    });
    proc.onRequest('session/new', (message) => {
      proc.respond(message.id, { sessionId: 'sess-authenticated' });
    });

    const adapter = new TestAcpCliAdapter(proc, {
      command: process.execPath,
      workingDirectory: '/tmp',
      authMethodId: 'cursor_login',
    });

    await expect(adapter.spawn()).resolves.toBe(4242);

    const requests = proc.receivedMessages.filter((message) =>
      'method' in message && 'id' in message,
    ) as AcpJsonRpcRequest[];
    expect(requests.map((request) => request.method)).toEqual([
      'initialize',
      'authenticate',
      'session/new',
    ]);
    expect(requests[1]?.params).toEqual({ methodId: 'cursor_login' });
    expect(adapter.getSessionId()).toBe('sess-authenticated');

    proc.exit();
  });

  it('fails before session creation when the configured ACP auth method is not advertised', async () => {
    const proc = new FakeAcpProcess();
    proc.onRequest('initialize', (message) => {
      proc.respond(message.id, {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true },
        authMethods: [{ id: 'different_login', name: 'Different Login' }],
      });
    });
    proc.onRequest('session/new', (message) => {
      proc.respond(message.id, { sessionId: 'must-not-open' });
    });

    const adapter = new TestAcpCliAdapter(proc, {
      command: process.execPath,
      workingDirectory: '/tmp',
      authMethodId: 'cursor_login',
    });

    await expect(adapter.spawn()).rejects.toThrow(
      "ACP agent did not advertise configured authentication method 'cursor_login'.",
    );
    expect(proc.receivedMessages).not.toContainEqual(
      expect.objectContaining({ method: 'session/new' }),
    );
  });

  it('records confirmed native resume proof when session/load succeeds', async () => {
    const proc = createInitializedAgentHarness();

    const adapter = new TestAcpCliAdapter(proc, {
      command: process.execPath,
      workingDirectory: '/tmp',
      resume: true,
      sessionId: 'sess-existing',
    });

    await adapter.spawn();

    const loadRequest = proc.receivedMessages.find((message) =>
      'method' in message && message.method === 'session/load',
    ) as AcpJsonRpcRequest | undefined;

    expect(loadRequest?.params).toMatchObject({
      sessionId: 'sess-existing',
      cwd: '/tmp',
    });
    expect(adapter.getSessionId()).toBe('sess-existing');
    expect(adapter.getResumeAttemptResult()).toMatchObject({
      source: 'native',
      confirmed: true,
      requestedSessionId: 'sess-existing',
      actualSessionId: 'sess-existing',
      requestedCursor: expect.objectContaining({
        transport: 'acp',
        sessionId: 'sess-existing',
        workspacePath: '/tmp',
      }),
    });

    proc.exit();
  });

  it('records unconfirmed native resume proof when the agent lacks loadSession support', async () => {
    const proc = new FakeAcpProcess();
    proc.onRequest('initialize', (message) => {
      proc.respond(message.id, {
        protocolVersion: 1,
        agentCapabilities: {},
        authMethods: [],
      });
    });

    const adapter = new TestAcpCliAdapter(proc, {
      command: process.execPath,
      workingDirectory: '/tmp',
      resume: true,
      sessionId: 'sess-existing',
    });

    await expect(adapter.spawn()).rejects.toThrow(/does not advertise loadSession support/);
    expect(adapter.getResumeAttemptResult()).toMatchObject({
      source: 'native',
      confirmed: false,
      requestedSessionId: 'sess-existing',
      reason: 'ACP agent does not advertise loadSession support.',
    });

    proc.exit();
  });

  it('translates ACP session updates into output, tool_use, and tool_result events', async () => {
    const proc = createInitializedAgentHarness();

    proc.onRequest('session/prompt', (message) => {
      proc.notify('session/update', {
        sessionId: 'sess-acp-1',
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'Hello ' },
        },
      });
      proc.notify('session/update', {
        sessionId: 'sess-acp-1',
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'call-1',
          title: 'Read config',
          kind: 'read',
          status: 'pending',
          rawInput: { path: 'package.json' },
        },
      });
      proc.notify('session/update', {
        sessionId: 'sess-acp-1',
        update: {
          sessionUpdate: 'tool_call_update',
          toolCallId: 'call-1',
          status: 'completed',
          content: [
            {
              type: 'content',
              content: { type: 'text', text: 'Found package.json' },
            },
          ],
        },
      });
      proc.notify('session/update', {
        sessionId: 'sess-acp-1',
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'world' },
        },
      });
      proc.respond(message.id, {
        stopReason: 'end_turn',
        usage: {
          inputTokens: 3,
          outputTokens: 4,
          totalTokens: 7,
          costUsd: 0.01,
        },
      });
    });

    const adapter = new TestAcpCliAdapter(proc, {
      command: process.execPath,
      workingDirectory: '/tmp',
    });

    await adapter.spawn();

    const outputHandler = vi.fn();
    const toolUseHandler = vi.fn();
    const toolResultHandler = vi.fn();
    adapter.on('output', outputHandler);
    adapter.on('tool_use', toolUseHandler);
    adapter.on('tool_result', toolResultHandler);

    const response = await adapter.sendMessage({ role: 'user', content: 'hello' });

    expect(response.content).toBe('Hello world');
    expect(response.usage).toMatchObject({
      inputTokens: 3,
      outputTokens: 4,
      totalTokens: 7,
      cost: 0.01,
    });
    expect(toolUseHandler).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'call-1',
        name: 'Read config',
      }),
    );
    expect(toolResultHandler).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'call-1',
        name: 'Read config',
        result: 'Found package.json',
      }),
    );
    expect(outputHandler).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'assistant',
        content: 'Hello ',
      }),
    );
    expect(outputHandler).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'tool_result',
        content: 'Found package.json',
      }),
    );

    // Regression: the tool_use output metadata MUST carry a `name` (ACP kind)
    // and `title` so the renderer's ActivityDebouncer can light up the
    // "Gathering context" / "Searching the codebase" progress pill for
    // Copilot/Cursor sessions — not just for Claude.
    expect(outputHandler).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'tool_use',
        content: 'Read config',
        metadata: expect.objectContaining({
          name: 'read',
          title: 'Read config',
          kind: 'read',
          transport: 'acp',
        }),
      }),
    );

    proc.exit();
  });

  it('LT-196: tool_use carries the command and tool_result carries is_error, so the miner can mine ACP sessions', async () => {
    // Copilot/Cursor/Grok all spawn through this adapter. Two gaps kept the
    // correction miner from ever mining them: the `tool_use` metadata had no
    // command (so the miner never opened an invocation at all), and the
    // `tool_result` metadata had a `status` string but no `is_error`.
    const proc = createInitializedAgentHarness();

    proc.onRequest('session/prompt', (message) => {
      const update = (payload: Record<string, unknown>) =>
        proc.notify('session/update', { sessionId: 'sess-acp-1', update: payload });
      update({
        sessionUpdate: 'tool_call',
        toolCallId: 'bad-1',
        title: '`grep --bogus-flag x`',
        kind: 'execute',
        status: 'pending',
        rawInput: { command: 'grep --bogus-flag x' },
      });
      update({
        sessionUpdate: 'tool_call_update',
        toolCallId: 'bad-1',
        status: 'failed',
        rawOutput: { stderr: 'grep: unrecognized option --bogus-flag' },
      });
      // A terminal failure that renders NO output at all (exit-code-only).
      // Nothing would close the miner's invocation without a fallback record.
      update({
        sessionUpdate: 'tool_call',
        toolCallId: 'quiet-fail',
        title: '`false`',
        kind: 'execute',
        status: 'pending',
        rawInput: { command: 'false' },
      });
      update({ sessionUpdate: 'tool_call_update', toolCallId: 'quiet-fail', status: 'failed' });
      update({
        sessionUpdate: 'tool_call',
        toolCallId: 'cancel-1',
        title: '`sleep 60`',
        kind: 'execute',
        status: 'pending',
        rawInput: { command: 'sleep 60' },
      });
      update({
        sessionUpdate: 'tool_call_update',
        toolCallId: 'cancel-1',
        status: 'cancelled',
        rawOutput: { stdout: 'partial output before cancel' },
      });
      // Cancelled with NO output: the sixth combination. Neither a visible
      // result (nothing to render) nor a fallback record (no outcome to
      // report) — deliberately zero closing messages.
      update({
        sessionUpdate: 'tool_call',
        toolCallId: 'cancel-quiet',
        title: '`sleep 90`',
        kind: 'execute',
        status: 'pending',
        rawInput: { command: 'sleep 90' },
      });
      update({ sessionUpdate: 'tool_call_update', toolCallId: 'cancel-quiet', status: 'cancelled' });
      proc.respond(message.id, { stopReason: 'end_turn' });
    });

    const adapter = new TestAcpCliAdapter(proc, {
      command: process.execPath,
      workingDirectory: '/tmp',
    });
    await adapter.spawn();

    const outputs: { type: string; content: string; metadata?: Record<string, unknown> }[] = [];
    adapter.on('output', (m: { type: string; content: string; metadata?: Record<string, unknown> }) => outputs.push(m));

    await adapter.sendMessage({ role: 'user', content: 'go' });

    // The command must reach the tool_use, or the miner drops the call before
    // it ever looks at an outcome.
    const use = outputs.find((o) => o.type === 'tool_use' && o.metadata?.['toolCallId'] === 'bad-1');
    expect(use?.metadata?.['input']).toEqual({ command: 'grep --bogus-flag x' });

    const failed = outputs.find((o) => o.type === 'tool_result' && o.metadata?.['toolCallId'] === 'bad-1');
    expect(failed?.metadata).toMatchObject({ is_error: true });

    // `cancelled` is neither outcome: no is_error at all, so the miner reads it
    // as unobserved rather than as a confirmed fix (+0.15 confidence).
    const cancelled = outputs.find((o) => o.type === 'tool_result' && o.metadata?.['toolCallId'] === 'cancel-1');
    expect(cancelled).toBeDefined();
    expect(cancelled?.metadata).not.toHaveProperty('is_error');

    // A call WITH output gets exactly one closing message — the visible
    // tool_result. No second record to race it and be dropped as an orphan.
    expect(outputs.some((o) => o.type === 'tool_outcome'
      && o.metadata?.['tool_use_id'] === 'bad-1')).toBe(false);

    // A terminal failure with NO output emits no visible tool_result, so the
    // invisible record is the one closing message instead of zero.
    expect(outputs.some((o) => o.type === 'tool_result'
      && o.metadata?.['toolCallId'] === 'quiet-fail')).toBe(false);
    const quietFail = outputs.find((o) => o.type === 'tool_outcome'
      && o.metadata?.['tool_use_id'] === 'quiet-fail');
    expect(quietFail?.metadata).toMatchObject({ is_error: true });

    // Cancelled produces neither: no visible result, and no fallback record.
    expect(outputs.some((o) => o.type === 'tool_outcome'
      && o.metadata?.['tool_use_id'] === 'cancel-1')).toBe(false);

    // Cancelled with no output at all: zero closing messages of either kind.
    expect(outputs.some((o) => o.type === 'tool_result'
      && o.metadata?.['toolCallId'] === 'cancel-quiet')).toBe(false);
    expect(outputs.some((o) => o.type === 'tool_outcome'
      && o.metadata?.['tool_use_id'] === 'cancel-quiet')).toBe(false);

    proc.exit();
  });

  it('emits one tool_result per call from ACP content snapshots, not one per update', async () => {
    // Copilot re-sends the whole output on every `tool_call_update` (ACP
    // replaces `content`), so emitting per update stored each call's result two
    // or three times — frames shaped like a recorded Copilot shell call.
    const proc = createInitializedAgentHarness();
    const text = (value: string) => [{ type: 'content', content: { type: 'text', text: value } }];

    proc.onRequest('session/prompt', (message) => {
      const update = (payload: Record<string, unknown>) =>
        proc.notify('session/update', { sessionId: 'sess-acp-1', update: payload });
      update({ sessionUpdate: 'tool_call', toolCallId: 'snap', title: 'Check debounce', kind: 'execute', status: 'pending' });
      update({ sessionUpdate: 'tool_call_update', toolCallId: 'snap', status: 'in_progress', content: text('1:export const A = 300;\n') });
      update({ sessionUpdate: 'tool_call_update', toolCallId: 'snap', status: 'in_progress', content: text('1:export const A = 300;\n') });
      update({
        sessionUpdate: 'tool_call_update', toolCallId: 'snap', status: 'completed',
        content: text('1:export const A = 300;\n<exit code 0>'),
      });
      // A terminal update without content keeps the last snapshot.
      update({ sessionUpdate: 'tool_call', toolCallId: 'quiet-end', title: 'Read file', kind: 'read', status: 'pending' });
      update({ sessionUpdate: 'tool_call_update', toolCallId: 'quiet-end', status: 'in_progress', content: text('file body') });
      update({ sessionUpdate: 'tool_call_update', toolCallId: 'quiet-end', status: 'completed' });
      // A call the turn ends before finishing still surfaces what it produced.
      update({ sessionUpdate: 'tool_call', toolCallId: 'unfinished', title: 'Run build', kind: 'execute', status: 'pending' });
      update({ sessionUpdate: 'tool_call_update', toolCallId: 'unfinished', status: 'in_progress', content: text('building…') });
      proc.respond(message.id, { stopReason: 'end_turn' });
    });

    const adapter = new TestAcpCliAdapter(proc, { command: process.execPath, workingDirectory: '/tmp' });
    await adapter.spawn();
    const outputs: { type: string; content: string; metadata?: Record<string, unknown> }[] = [];
    adapter.on('output', (m: { type: string; content: string; metadata?: Record<string, unknown> }) => outputs.push(m));
    const toolResultHandler = vi.fn();
    adapter.on('tool_result', toolResultHandler);

    await adapter.sendMessage({ role: 'user', content: 'go' });

    const resultsFor = (id: string) =>
      outputs.filter((o) => o.type === 'tool_result' && o.metadata?.['toolCallId'] === id);
    expect(resultsFor('snap').map((o) => o.content)).toEqual(['1:export const A = 300;\n<exit code 0>']);
    expect(resultsFor('snap')[0].metadata).toMatchObject({ status: 'completed', is_error: false });
    expect(resultsFor('quiet-end').map((o) => o.content)).toEqual(['file body']);
    expect(toolResultHandler).toHaveBeenCalledWith(expect.objectContaining({ id: 'quiet-end', result: 'file body' }));
    // Output was rendered, so no invisible fallback outcome record is needed.
    expect(outputs.some((o) => o.type === 'tool_outcome' && o.metadata?.['tool_use_id'] === 'quiet-end')).toBe(false);
    expect(resultsFor('unfinished').map((o) => o.content)).toEqual(['building…']);
    expect(resultsFor('unfinished')[0].metadata).not.toHaveProperty('is_error');

    proc.exit();
  });

  it('reports an active tool call until every parallel call has settled', async () => {
    // OpenCode runs `task` sub-agents in parallel; the first to finish must not
    // read as "no tool running" while its sibling is still in progress.
    const proc = createInitializedAgentHarness();

    proc.onRequest('session/prompt', (message) => {
      const update = (payload: Record<string, unknown>) =>
        proc.notify('session/update', { sessionId: 'sess-acp-1', update: payload });
      update({ sessionUpdate: 'tool_call', toolCallId: 'task-a', title: 'Research A', kind: 'think', status: 'in_progress' });
      update({ sessionUpdate: 'tool_call', toolCallId: 'task-b', title: 'Research B', kind: 'think', status: 'pending' });
      update({ sessionUpdate: 'tool_call_update', toolCallId: 'task-b', status: 'completed' });
      update({ sessionUpdate: 'tool_call_update', toolCallId: 'task-a', status: 'completed' });
      proc.respond(message.id, { stopReason: 'end_turn' });
    });

    const adapter = new TestAcpCliAdapter(proc, { command: process.execPath, workingDirectory: '/tmp' });
    await adapter.spawn();
    expect(adapter.hasActiveToolCalls()).toBe(false);
    const activeWhenSettled = new Map<string, boolean>();
    adapter.on('tool_result', (call: { id: string }) => activeWhenSettled.set(call.id, adapter.hasActiveToolCalls()));

    await adapter.sendMessage({ role: 'user', content: 'go' });

    expect([...activeWhenSettled]).toEqual([['task-b', true], ['task-a', false]]);
    expect(adapter.hasActiveToolCalls()).toBe(false);

    proc.exit();
  });

  it('reports provider-owned work while session/prompt is in flight', async () => {
    const proc = createInitializedAgentHarness();
    proc.onRequest('session/prompt', () => {
      /* held open until the assertion below */
    });

    const adapter = new TestAcpCliAdapter(proc, {
      command: process.execPath,
      workingDirectory: '/tmp',
      promptTimeoutMs: 60_000,
    });
    await adapter.spawn();

    expect(adapter.hasActiveTurn()).toBe(false);
    const pending = adapter.sendMessage({ role: 'user', content: 'investigate' });
    const prompt = await proc.waitForMessage((message) =>
      'method' in message && message.method === 'session/prompt',
    ) as AcpJsonRpcRequest;

    expect(adapter.hasActiveTurn()).toBe(true);
    proc.respond(prompt.id, { stopReason: 'end_turn' });
    await pending;
    expect(adapter.hasActiveTurn()).toBe(false);

    proc.exit();
  });

  it('surfaces an unsettled call once, before a failed turn rejects', async () => {
    const proc = createInitializedAgentHarness();
    proc.onRequest('session/prompt', (message) => {
      const update = (payload: Record<string, unknown>) =>
        proc.notify('session/update', { sessionId: 'sess-acp-1', update: payload });
      update({ sessionUpdate: 'tool_call', toolCallId: 'cut-off', title: 'Run tests', kind: 'execute', status: 'pending' });
      update({
        sessionUpdate: 'tool_call_update', toolCallId: 'cut-off', status: 'in_progress',
        content: [{ type: 'content', content: { type: 'text', text: '12 passing' } }],
      });
      proc.respondError(message.id, -32003, 'Prompt timed out');
    });
    const adapter = new TestAcpCliAdapter(proc, { command: process.execPath, workingDirectory: '/tmp' });
    await adapter.spawn();
    const events: string[] = [];
    adapter.on('output', (m: { type: string; content: string }) => {
      if (m.type === 'tool_result') events.push(`result:${m.content}`);
    });
    adapter.on('status', (status: string) => { if (status === 'idle') events.push('idle'); });

    await expect(adapter.sendMessage({ role: 'user', content: 'go' })).rejects.toThrow();

    expect(events.filter((e) => e.startsWith('result:'))).toEqual(['result:12 passing']);
    proc.exit();
  });

  it('counts each call output once in the estimated usage, however many snapshots arrive', async () => {
    const runTurn = async (snapshots: number) => {
      const proc = createInitializedAgentHarness();
      proc.onRequest('session/prompt', (message) => {
        const update = (payload: Record<string, unknown>) =>
          proc.notify('session/update', { sessionId: 'sess-acp-1', update: payload });
        const body = [{ type: 'content', content: { type: 'text', text: 'x'.repeat(4_000) } }];
        update({ sessionUpdate: 'tool_call', toolCallId: 'c', title: 'Read', kind: 'read', status: 'pending' });
        for (let i = 0; i < snapshots; i++) {
          update({ sessionUpdate: 'tool_call_update', toolCallId: 'c', status: 'in_progress', content: body });
        }
        update({ sessionUpdate: 'tool_call_update', toolCallId: 'c', status: 'completed', content: body });
        proc.respond(message.id, { stopReason: 'end_turn' });
      });
      const adapter = new TestAcpCliAdapter(proc, { command: process.execPath, workingDirectory: '/tmp' });
      await adapter.spawn();
      const response = await adapter.sendMessage({ role: 'user', content: 'go' });
      proc.exit();
      return response.usage?.outputTokens;
    };

    const single = await runTurn(0);
    expect(single).toBeGreaterThan(0);
    expect(await runTurn(3)).toBe(single);
  });

  it('renders Cursor rawOutput results and drops empty rawInput from tool arguments', async () => {
    // Frames recorded from a live `cursor-agent acp` session (2026-09-05):
    // grep / Read File arrive with `rawInput: {}`, and every result comes
    // back in `rawOutput`, never in `content`. Before this the adapter emitted
    // `result: ''` for all of them and `{ kind, rawInput: {} }` as arguments,
    // so the loop's repeat detectors saw one identical call repeated forever.
    const proc = createInitializedAgentHarness();

    proc.onRequest('session/prompt', (message) => {
      const update = (payload: Record<string, unknown>) =>
        proc.notify('session/update', { sessionId: 'sess-acp-1', update: payload });
      update({ sessionUpdate: 'tool_call', toolCallId: 'grep-1', title: 'grep', kind: 'search', status: 'pending', rawInput: {} });
      update({ sessionUpdate: 'tool_call', toolCallId: 'read-1', title: 'Read File', kind: 'read', status: 'pending', rawInput: {} });
      update({
        sessionUpdate: 'tool_call',
        toolCallId: 'exec-1',
        title: '`wc -l notes.txt`',
        kind: 'execute',
        status: 'pending',
        rawInput: { command: 'wc -l notes.txt' },
      });
      update({ sessionUpdate: 'tool_call', toolCallId: 'think-1', title: 'Thinking', kind: 'think', status: 'pending' });
      update({ sessionUpdate: 'tool_call_update', toolCallId: 'grep-1', status: 'completed', rawOutput: { totalMatches: 2, truncated: false } });
      update({ sessionUpdate: 'tool_call_update', toolCallId: 'read-1', status: 'completed', rawOutput: { content: 'alpha line one\nbeta line two\n' } });
      update({
        sessionUpdate: 'tool_call_update',
        toolCallId: 'exec-1',
        status: 'completed',
        rawOutput: { exitCode: 1, stdout: '       2 notes.txt\n', stderr: 'warn: x' },
      });
      update({ sessionUpdate: 'tool_call_update', toolCallId: 'think-1', status: 'completed' });
      proc.respond(message.id, { stopReason: 'end_turn' });
    });

    const adapter = new TestAcpCliAdapter(proc, {
      command: process.execPath,
      workingDirectory: '/tmp',
    });
    await adapter.spawn();

    const outputHandler = vi.fn();
    const toolUseHandler = vi.fn();
    const toolResultHandler = vi.fn();
    adapter.on('output', outputHandler);
    adapter.on('tool_use', toolUseHandler);
    adapter.on('tool_result', toolResultHandler);

    await adapter.sendMessage({ role: 'user', content: 'search' });

    // Arguments: `{ kind }` alone when rawInput is empty; rawInput kept when it has keys.
    expect(toolUseHandler).toHaveBeenCalledWith(expect.objectContaining({ id: 'grep-1', arguments: { kind: 'search' } }));
    expect(toolUseHandler).toHaveBeenCalledWith(expect.objectContaining({ id: 'read-1', arguments: { kind: 'read' } }));
    expect(toolUseHandler).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'exec-1', arguments: { kind: 'execute', rawInput: { command: 'wc -l notes.txt' } } }),
    );

    // Results: rendered from rawOutput.
    expect(toolResultHandler).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'grep-1', result: JSON.stringify({ totalMatches: 2, truncated: false }) }),
    );
    expect(toolResultHandler).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'read-1', result: 'alpha line one\nbeta line two\n' }),
    );
    expect(toolResultHandler).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'exec-1', result: '       2 notes.txt\n\n--- stderr ---\nwarn: x\n(exit code 1)' }),
    );
    expect(outputHandler).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'tool_result', content: 'alpha line one\nbeta line two\n' }),
    );
    // U1 step 5: `wc` ran and exited 1; the status is recorded, not judged (this
    // assertion used to be `is_error: true`).
    expect(outputHandler).toHaveBeenCalledWith(expect.objectContaining({
      type: 'tool_result',
      metadata: expect.objectContaining({
        toolCallId: 'exec-1', status: 'completed', is_error: false, exitCode: 1, isCheck: false, checkFailed: false,
      }),
    }));

    // Nothing captured at all: no `result` key, so downstream hashing fails open.
    const thinkResult = toolResultHandler.mock.calls.map(([call]) => call).find((call) => call.id === 'think-1');
    expect(thinkResult).toBeDefined();
    expect(thinkResult).not.toHaveProperty('result');

    proc.exit();
  });

  it('judges command results by the shared rule: exit status recorded, red checks failed, kills only on explicit evidence', async () => {
    const proc = createInitializedAgentHarness();
    proc.onRequest('session/prompt', (message) => {
      const update = (payload: Record<string, unknown>) =>
        proc.notify('session/update', { sessionId: 'sess-acp-1', update: payload });
      const run = (id: string, rawInput: Record<string, unknown> | undefined, rawOutput: Record<string, unknown>, status = 'completed') => {
        update({ sessionUpdate: 'tool_call', toolCallId: id, title: id, kind: 'execute', status: 'pending', ...(rawInput ? { rawInput } : {}) });
        update({ sessionUpdate: 'tool_call_update', toolCallId: id, status, rawOutput });
      };
      run('tests', { command: 'npm test' }, { exitCode: 1, stdout: '', stderr: '1 failing' });
      run('search', { command: 'rg missing src' }, { exitCode: 1, stdout: '', stderr: '' });
      run('chain', { command: 'git pull && npm test' }, { exitCode: 1, stdout: '', stderr: 'conflict' });
      run('voluntary', { command: './stop.sh' }, { exitCode: 137, stdout: '', stderr: 'chose to stop' });
      // Shape captured from `grok agent stdio`: the command comes back in rawOutput, with explicit kill flags.
      run('killed', undefined, { type: 'Bash', exit_code: 124, command: './slow.sh', signal: null, timed_out: true, output_for_prompt: 'exit: 124' });
      run('vanished', { command: 'ls' }, { stderr: 'could not start' }, 'failed');
      proc.respond(message.id, { stopReason: 'end_turn' });
    });
    const adapter = new TestAcpCliAdapter(proc, { command: process.execPath, workingDirectory: '/tmp' });
    await adapter.spawn();
    const results = new Map<string, Record<string, unknown>>();
    adapter.on('output', (message: { type: string; metadata?: Record<string, unknown> }) => {
      if (message.type === 'tool_result') results.set(String(message.metadata?.['toolCallId']), message.metadata ?? {});
    });

    await adapter.sendMessage({ role: 'user', content: 'run things' });

    expect(results.get('tests')).toMatchObject({ is_error: false, exitCode: 1, isCheck: true, checkFailed: true });
    expect(results.get('search')).toMatchObject({ is_error: false, exitCode: 1, isCheck: false, checkFailed: false });
    expect(results.get('chain')).toMatchObject({ is_error: false, exitCode: 1, isCheck: true, checkFailed: false });
    expect(results.get('voluntary')).toMatchObject({ is_error: false, exitCode: 137 });
    expect(results.get('killed')).toMatchObject({ is_error: true, exitCode: 124 });
    expect(results.get('vanished')).toMatchObject({ is_error: true, isCheck: false, checkFailed: false });
    expect(results.get('vanished')).not.toHaveProperty('exitCode');
    proc.exit();
  });

  it('treats available_commands_update + session_info_update as silent metadata, not chat output', async () => {
    // Regression: cursor-agent ACP sends `availableCommands` (camelCase per
    // the current spec) plus a `session_info_update` carrying the auto-
    // generated session title. Older code (a) treated the camelCase field
    // as malformed and emitted a red chat error, (b) returned an empty
    // command list and rendered "Available commands: none advertised." as
    // a system bubble, and (c) JSON.stringify'd the session_info_update
    // straight into the chat. All three should now stay out of the chat.
    const proc = createInitializedAgentHarness();

    proc.onRequest('session/prompt', (message) => {
      // Real cursor-agent payload (camelCase, populated list).
      proc.notify('session/update', {
        sessionId: 'sess-acp-1',
        update: {
          sessionUpdate: 'available_commands_update',
          availableCommands: [
            { name: 'simplify', description: 'Find low-info comments…' },
            { name: 'shell', description: 'Run a literal shell command.' },
          ],
        },
      });
      // Real cursor-agent auto-title metadata.
      proc.notify('session/update', {
        sessionId: 'sess-acp-1',
        update: {
          sessionUpdate: 'session_info_update',
          title: 'Orchestrator Optimizer',
        },
      });
      // Legacy ACP-draft payload (no commands array at all). Should also
      // stay silent — informational metadata, not a protocol violation.
      proc.notify('session/update', {
        sessionId: 'sess-acp-1',
        update: {
          sessionUpdate: 'available_commands_update',
        },
      });
      // Real model output continues normally.
      proc.notify('session/update', {
        sessionId: 'sess-acp-1',
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'Still alive.' },
        },
      });
      proc.respond(message.id, { stopReason: 'end_turn' });
    });

    const adapter = new TestAcpCliAdapter(proc, {
      command: process.execPath,
      workingDirectory: '/tmp',
    });
    await adapter.spawn();

    const outputs: { type: string; content: string; metadata?: Record<string, unknown> }[] = [];
    const errors: Error[] = [];
    adapter.on('output', (message: { type: string; content: string; metadata?: Record<string, unknown> }) => {
      outputs.push(message);
    });
    adapter.on('error', (error: Error) => errors.push(error));

    const response = await adapter.sendMessage({ role: 'user', content: 'hello' });

    expect(response.content).toBe('Still alive.');
    expect(errors).toHaveLength(0);

    // No "Malformed ACP available commands update" red bubble.
    const malformedBubble = outputs.find((o) =>
      typeof o.content === 'string' && o.content.includes('Malformed ACP available commands update'),
    );
    expect(malformedBubble).toBeUndefined();

    // No "Available commands: none advertised." follow-up bubble.
    const noneAdvertisedBubble = outputs.find((o) =>
      typeof o.content === 'string' && o.content.includes('none advertised'),
    );
    expect(noneAdvertisedBubble).toBeUndefined();

    // No raw-JSON dump of session metadata into the chat.
    const rawSessionInfoBubble = outputs.find((o) =>
      typeof o.content === 'string' && o.content.includes('"session_info_update"'),
    );
    expect(rawSessionInfoBubble).toBeUndefined();

    // The actual assistant content must still come through.
    expect(outputs).toContainEqual(
      expect.objectContaining({
        type: 'assistant',
        content: 'Still alive.',
      }),
    );

    proc.exit();
  });

  it('emits heartbeat for metadata-only session updates so Loop Mode stays alive', async () => {
    const proc = createInitializedAgentHarness();
    const heartbeats: number[] = [];

    proc.onRequest('session/prompt', (message) => {
      proc.notify('session/update', {
        sessionId: 'sess-acp-1',
        update: {
          sessionUpdate: 'session_info_update',
          title: 'Orchestrator Optimizer',
        },
      });
      proc.notify('session/update', {
        sessionId: 'sess-acp-1',
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'Still alive.' },
        },
      });
      proc.respond(message.id, { stopReason: 'end_turn' });
    });

    const adapter = new TestAcpCliAdapter(proc, {
      command: process.execPath,
      workingDirectory: '/tmp',
    });
    adapter.on('heartbeat', () => heartbeats.push(Date.now()));
    await adapter.spawn();
    await adapter.sendMessage({ role: 'user', content: 'hello' });

    expect(heartbeats.length).toBeGreaterThanOrEqual(2);
    proc.exit();
  });

  it('keeps assistant chunks on a stable turn id when ACP messageId changes per chunk', async () => {
    const proc = createInitializedAgentHarness();

    proc.onRequest('session/prompt', (message) => {
      proc.notify('session/update', {
        sessionId: 'sess-acp-1',
        update: {
          sessionUpdate: 'agent_message_chunk',
          messageId: 'agent-fragment-1',
          content: { type: 'text', text: 'I' },
        },
      });
      proc.notify('session/update', {
        sessionId: 'sess-acp-1',
        update: {
          sessionUpdate: 'agent_message_chunk',
          messageId: 'agent-fragment-2',
          content: { type: 'text', text: "'m " },
        },
      });
      proc.notify('session/update', {
        sessionId: 'sess-acp-1',
        update: {
          sessionUpdate: 'agent_message_chunk',
          messageId: 'agent-fragment-3',
          content: { type: 'text', text: 'ready' },
        },
      });
      proc.respond(message.id, { stopReason: 'end_turn' });
    });

    const adapter = new TestAcpCliAdapter(proc, {
      command: process.execPath,
      workingDirectory: '/tmp',
    });
    await adapter.spawn();

    const outputs: {
      id: string;
      type: string;
      content: string;
      metadata?: Record<string, unknown>;
    }[] = [];
    adapter.on('output', (message: {
      id: string;
      type: string;
      content: string;
      metadata?: Record<string, unknown>;
    }) => {
      outputs.push(message);
    });

    const response = await adapter.sendMessage({ role: 'user', content: 'hello' });

    const assistantOutputs = outputs.filter((message) => message.type === 'assistant');
    const streamingOutputs = assistantOutputs.filter((message) => message.metadata?.['streaming'] === true);
    const finalOutput = assistantOutputs.find((message) => message.metadata?.['streaming'] === false);

    expect(response.content).toBe("I'm ready");
    expect(streamingOutputs.map((message) => message.content)).toEqual([
      'I',
      "I'm ",
      "I'm ready",
    ]);
    expect(new Set(streamingOutputs.map((message) => message.id)).size).toBe(1);
    expect(finalOutput).toMatchObject({
      id: streamingOutputs[0]?.id,
      content: "I'm ready",
      metadata: expect.objectContaining({ streaming: false }),
    });
    expect(streamingOutputs.map((message) => message.metadata?.['acpMessageId'])).toEqual([
      'agent-fragment-1',
      'agent-fragment-2',
      'agent-fragment-3',
    ]);

    proc.exit();
  });

  it('appends agent_message_chunk tokens that arrive after session/prompt returns onto the same bubble', async () => {
    const proc = createInitializedAgentHarness();

    proc.onRequest('session/prompt', (message) => {
      proc.notify('session/update', {
        sessionId: 'sess-acp-1',
        update: {
          sessionUpdate: 'agent_message_chunk',
          messageId: 'agent-fragment-1',
          content: { type: 'text', text: 'Confirmed — f\n' },
        },
      });
      proc.notify('session/update', {
        sessionId: 'sess-acp-1',
        update: {
          sessionUpdate: 'agent_message_chunk',
          messageId: 'agent-fragment-2',
          content: { type: 'text', text: 'ix\n' },
        },
      });
      proc.respond(message.id, { stopReason: 'end_turn' });
    });

    const adapter = new TestAcpCliAdapter(proc, {
      command: process.execPath,
      workingDirectory: '/tmp',
    });
    await adapter.spawn();

    const outputs: {
      id: string;
      type: string;
      content: string;
      metadata?: Record<string, unknown>;
    }[] = [];
    adapter.on('output', (message: {
      id: string;
      type: string;
      content: string;
      metadata?: Record<string, unknown>;
    }) => {
      outputs.push(message);
    });

    const response = await adapter.sendMessage({ role: 'user', content: 'hello' });

    proc.notify('session/update', {
      sessionId: 'sess-acp-1',
      update: {
        sessionUpdate: 'agent_message_chunk',
        messageId: 'agent-fragment-3',
        content: { type: 'text', text: 'ing that line now.\n' },
      },
    });

    await vi.waitFor(() => {
      const assistantOutputs = outputs.filter((message) => message.type === 'assistant');
      expect(assistantOutputs.some((message) => message.content === 'Confirmed — fixing that line now.')).toBe(true);
      expect(new Set(assistantOutputs.map((message) => message.id)).size).toBe(1);
      expect(assistantOutputs.at(-1)).toMatchObject({
        id: response.id,
        content: 'Confirmed — fixing that line now.',
        metadata: expect.objectContaining({ streaming: false }),
      });
    });

    proc.exit();
  });

  it('drops user_message_chunk prompt echoes while a turn is in flight', async () => {
    const proc = createInitializedAgentHarness();

    proc.onRequest('session/prompt', (message) => {
      // Grok replays every prompt block (injected sentinels included) as
      // id-less user_message_chunk updates before streaming its answer.
      proc.notify('session/update', {
        sessionId: 'sess-acp-1',
        update: {
          sessionUpdate: 'user_message_chunk',
          content: { type: 'text', text: '[RTK AWARENESS]\ninjected block\n[/RTK AWARENESS]' },
        },
      });
      proc.notify('session/update', {
        sessionId: 'sess-acp-1',
        update: {
          sessionUpdate: 'user_message_chunk',
          content: { type: 'text', text: 'hello' },
        },
      });
      proc.notify('session/update', {
        sessionId: 'sess-acp-1',
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'Hi there' },
        },
      });
      proc.respond(message.id, { stopReason: 'end_turn' });
    });

    const adapter = new TestAcpCliAdapter(proc, {
      command: process.execPath,
      workingDirectory: '/tmp',
    });
    await adapter.spawn();

    const outputs: { type: string; content: string }[] = [];
    adapter.on('output', (message: { type: string; content: string }) => {
      outputs.push(message);
    });

    const response = await adapter.sendMessage({ role: 'user', content: 'hello' });

    expect(response.content).toBe('Hi there');
    expect(outputs.filter((message) => message.type === 'user')).toEqual([]);
    expect(outputs.filter((message) => message.content.includes('RTK AWARENESS'))).toEqual([]);
    expect(outputs).toContainEqual(
      expect.objectContaining({ type: 'assistant', content: 'Hi there' }),
    );

    proc.exit();
  });

  it('still emits user_message_chunk as a user message outside a prompt turn', async () => {
    const proc = createInitializedAgentHarness();

    const adapter = new TestAcpCliAdapter(proc, {
      command: process.execPath,
      workingDirectory: '/tmp',
    });
    await adapter.spawn();

    const outputHandler = vi.fn();
    adapter.on('output', outputHandler);

    // History replay (e.g. after session/load) arrives without a turn in flight.
    proc.notify('session/update', {
      sessionId: 'sess-acp-1',
      update: {
        sessionUpdate: 'user_message_chunk',
        content: { type: 'text', text: 'replayed user message' },
      },
    });

    await vi.waitFor(() => {
      expect(outputHandler).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'user', content: 'replayed user message' }),
      );
    });

    proc.exit();
  });

  it('does not glue history-replay assistant chunks onto a sticky turn before the first prompt', async () => {
    const proc = createInitializedAgentHarness();

    const adapter = new TestAcpCliAdapter(proc, {
      command: process.execPath,
      workingDirectory: '/tmp',
    });
    await adapter.spawn();

    const outputs: { id: string; type: string; content: string }[] = [];
    adapter.on('output', (message: { id: string; type: string; content: string }) => {
      outputs.push(message);
    });

    proc.notify('session/update', {
      sessionId: 'sess-acp-1',
      update: {
        sessionUpdate: 'agent_message_chunk',
        messageId: 'hist-1',
        content: { type: 'text', text: 'Old reply' },
      },
    });
    proc.notify('session/update', {
      sessionId: 'sess-acp-1',
      update: {
        sessionUpdate: 'agent_message_chunk',
        messageId: 'hist-2',
        content: { type: 'text', text: 'Later reply' },
      },
    });

    await vi.waitFor(() => {
      const assistantOutputs = outputs.filter((message) => message.type === 'assistant');
      expect(assistantOutputs.map((message) => message.content)).toEqual([
        'Old reply',
        'Later reply',
      ]);
      expect(new Set(assistantOutputs.map((message) => message.id))).toEqual(
        new Set(['hist-1', 'hist-2']),
      );
    });

    proc.exit();
  });

  it('coalesces retry_state updates into one system bubble and finalizes it on success', async () => {
    const proc = createInitializedAgentHarness();

    proc.onRequest('session/prompt', (message) => {
      proc.notify('_x.ai/session_notification', {
        sessionId: 'sess-acp-1',
        update: {
          sessionUpdate: 'retry_state',
          type: 'retrying',
          attempt: 1,
          max_retries: 15,
          reason: 'API error (status 429 Too Many Requests): free-usage-exhausted\n\nRequest URL: https://example.invalid/v1/responses',
        },
      });
      proc.notify('_x.ai/session_notification', {
        sessionId: 'sess-acp-1',
        update: {
          sessionUpdate: 'retry_state',
          type: 'retrying',
          attempt: 2,
          max_retries: 15,
          reason: 'API error (status 429 Too Many Requests): free-usage-exhausted',
        },
      });
      proc.notify('session/update', {
        sessionId: 'sess-acp-1',
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'made it through' },
        },
      });
      proc.respond(message.id, { stopReason: 'end_turn' });
    });

    const adapter = new TestAcpCliAdapter(proc, {
      command: process.execPath,
      workingDirectory: '/tmp',
    });
    await adapter.spawn();

    const outputs: { id: string; type: string; content: string; metadata?: Record<string, unknown> }[] = [];
    adapter.on('output', (message: { id: string; type: string; content: string; metadata?: Record<string, unknown> }) => {
      outputs.push(message);
    });

    const response = await adapter.sendMessage({ role: 'user', content: 'hello' });

    expect(response.content).toBe('made it through');

    const retryOutputs = outputs.filter((message) => message.metadata?.['source'] === 'acp-retry-state');
    expect(retryOutputs.map((message) => message.metadata?.['phase'])).toEqual([
      'retrying',
      'retrying',
      'recovered',
    ]);
    // One stable id so the renderer upserts a single bubble in place.
    expect(new Set(retryOutputs.map((message) => message.id)).size).toBe(1);
    expect(retryOutputs.every((message) => message.type === 'system')).toBe(true);
    expect(retryOutputs[0].content).toContain('retrying (attempt 1/15)');
    expect(retryOutputs[0].content).toContain('429');
    // Only the reason's first line is surfaced — no "Request URL" tail.
    expect(retryOutputs[0].content).not.toContain('Request URL');
    expect(retryOutputs[1].content).toContain('attempt 2/15');
    expect(retryOutputs[2].content).toContain('recovered');
    expect(retryOutputs[2].metadata?.['streaming']).toBe(false);

    proc.exit();
  });

  it('finalizes the retry bubble as exhausted when the provider gives up and the turn fails', async () => {
    const proc = createInitializedAgentHarness();

    proc.onRequest('session/prompt', (message) => {
      proc.notify('_x.ai/session_notification', {
        sessionId: 'sess-acp-1',
        update: {
          sessionUpdate: 'retry_state',
          type: 'retrying',
          attempt: 1,
          max_retries: 15,
          reason: 'API error (status 429 Too Many Requests): free-usage-exhausted',
        },
      });
      proc.notify('_x.ai/session_notification', {
        sessionId: 'sess-acp-1',
        update: {
          sessionUpdate: 'retry_state',
          type: 'exhausted',
          attempts: 15,
          reason: 'API error (status 429 Too Many Requests): free-usage-exhausted',
        },
      });
      proc.respondError(message.id, -32003, 'Rate limited');
    });

    const adapter = new TestAcpCliAdapter(proc, {
      command: process.execPath,
      workingDirectory: '/tmp',
    });
    await adapter.spawn();

    const outputs: { id: string; type: string; content: string; metadata?: Record<string, unknown> }[] = [];
    adapter.on('output', (message: { id: string; type: string; content: string; metadata?: Record<string, unknown> }) => {
      outputs.push(message);
    });

    await expect(adapter.sendMessage({ role: 'user', content: 'hello' })).rejects.toThrow(/Rate limited/);

    const retryOutputs = outputs.filter((message) => message.metadata?.['source'] === 'acp-retry-state');
    expect(retryOutputs.map((message) => message.metadata?.['phase'])).toEqual([
      'retrying',
      'exhausted',
    ]);
    expect(new Set(retryOutputs.map((message) => message.id)).size).toBe(1);
    expect(retryOutputs[1].content).toContain('gave up retrying');
    expect(retryOutputs[1].metadata?.['streaming']).toBe(false);

    proc.exit();
  });

  it('round-trips ACP permission requests through sendRaw responses', async () => {
    const proc = createInitializedAgentHarness();

    proc.onRequest('session/prompt', async (message) => {
      proc.request(51, 'session/request_permission', {
        sessionId: 'sess-acp-1',
        toolCall: {
          toolCallId: 'call-perm',
          title: 'Run tests',
          kind: 'execute',
        },
        options: [
          { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
          { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
        ],
      });

      const permissionResponse = await proc.waitForMessage((incoming) =>
        'id' in incoming
        && incoming.id === 51
        && 'result' in incoming,
      ) as AcpJsonRpcSuccessResponse;

      expect(permissionResponse.result).toEqual({
        outcome: {
          outcome: 'selected',
          optionId: 'allow-once',
        },
      });

      proc.notify('session/update', {
        sessionId: 'sess-acp-1',
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'Permission granted.' },
        },
      });

      proc.respond(message.id, { stopReason: 'end_turn' });
    });

    const adapter = new TestAcpCliAdapter(proc, {
      command: process.execPath,
      workingDirectory: '/tmp',
    });
    await adapter.spawn();

    const inputRequiredHandler = vi.fn(async (payload: { id: string }) => {
      await adapter.sendRaw('allow', payload.id);
    });
    adapter.on('input_required', inputRequiredHandler);

    const response = await adapter.sendMessage({ role: 'user', content: 'run tests' });

    expect(inputRequiredHandler).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'acp_permission:51',
      }),
    );
    expect(response.content).toBe('Permission granted.');

    proc.exit();
  });

  it('auto-allows session/request_permission when spawn yoloMode is set, without input_required', async () => {
    const proc = createInitializedAgentHarness();
    const inputRequiredHandler = vi.fn();

    proc.onRequest('session/prompt', async (message) => {
      proc.request(61, 'session/request_permission', {
        sessionId: 'sess-acp-1',
        toolCall: {
          toolCallId: 'call-yolo',
          title: 'Run tests',
          kind: 'execute',
        },
        options: [
          { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
          { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
        ],
      });

      const permissionResponse = await proc.waitForMessage((incoming) =>
        'id' in incoming
        && incoming.id === 61
        && 'result' in incoming,
      ) as AcpJsonRpcSuccessResponse;

      expect(permissionResponse.result).toEqual({
        outcome: {
          outcome: 'selected',
          optionId: 'allow-once',
        },
      });

      proc.notify('session/update', {
        sessionId: 'sess-acp-1',
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'Ran tests.' },
        },
      });
      proc.respond(message.id, { stopReason: 'end_turn' });
    });

    const adapter = new TestAcpCliAdapter(proc, {
      command: process.execPath,
      workingDirectory: '/tmp',
      permissionContext: { instanceId: 'acp-ephemeral-cursor-loop', yoloMode: true },
    });
    adapter.on('input_required', inputRequiredHandler);
    await adapter.spawn();

    const response = await adapter.sendMessage({ role: 'user', content: 'run tests' });

    expect(inputRequiredHandler).not.toHaveBeenCalled();
    expect(response.content).toBe('Ran tests.');

    proc.exit();
  });

  it('round-trips ACP elicitation requests through sendRaw responses', async () => {
    const proc = createInitializedAgentHarness();

    proc.onRequest('session/prompt', async (message) => {
      proc.request('ask-1', 'elicitation/create', {
        sessionId: 'sess-acp-1',
        mode: 'form',
        message: 'Choose a strategy',
        requestedSchema: {
          type: 'object',
          properties: {
            strategy: { type: 'string', title: 'Strategy' },
          },
          required: ['strategy'],
        },
      });

      const elicitationResponse = await proc.waitForMessage((incoming) =>
        'id' in incoming
        && incoming.id === 'ask-1'
        && 'result' in incoming,
      ) as AcpJsonRpcSuccessResponse;

      expect(elicitationResponse.result).toEqual({
        action: 'accept',
        content: {
          strategy: 'balanced',
        },
      });

      proc.notify('session/update', {
        sessionId: 'sess-acp-1',
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'Using balanced.' },
        },
      });
      proc.respond(message.id, { stopReason: 'end_turn' });
    });

    const adapter = new TestAcpCliAdapter(proc, {
      command: process.execPath,
      workingDirectory: '/tmp',
    });
    await adapter.spawn();

    const inputRequiredHandler = vi.fn(async (payload: { id: string }) => {
      await adapter.sendRaw('balanced', payload.id);
    });
    adapter.on('input_required', inputRequiredHandler);

    const response = await adapter.sendMessage({ role: 'user', content: 'choose' });

    expect(inputRequiredHandler).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'acp_elicitation:ask-1',
        metadata: expect.objectContaining({
          type: 'acp_elicitation',
          schema: expect.objectContaining({
            type: 'object',
          }),
        }),
      }),
    );
    expect(response.content).toBe('Using balanced.');

    proc.exit();
  });

  it('can resolve ACP permission requests through the permission registry bridge', async () => {
    const proc = createInitializedAgentHarness();

    const registry = PermissionRegistry.getInstance();
    registry.on('permission:requested', (request) => {
      registry.resolve(request.id, true, 'auto_approve');
    });

    proc.onRequest('session/prompt', async (message) => {
      proc.request('perm-77', 'session/request_permission', {
        sessionId: 'sess-acp-1',
        toolCall: {
          toolCallId: 'call-registry',
          title: 'Edit config',
          kind: 'edit',
        },
        options: [
          { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
          { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
        ],
      });

      const permissionResponse = await proc.waitForMessage((incoming) =>
        'id' in incoming
        && incoming.id === 'perm-77'
        && 'result' in incoming,
      ) as AcpJsonRpcSuccessResponse;

      expect(permissionResponse.result).toEqual({
        outcome: {
          outcome: 'selected',
          optionId: 'allow-once',
        },
      });

      proc.respond(message.id, { stopReason: 'end_turn' });
    });

    const adapter = new TestAcpCliAdapter(proc, {
      command: process.execPath,
      workingDirectory: '/tmp',
      permissionRegistry: registry,
      permissionContext: { instanceId: 'inst-acp' },
    });
    await adapter.spawn();

    await adapter.sendMessage({ role: 'user', content: 'edit config' });

    proc.exit();
  });

  it('reuses the same session across multiple prompt turns', async () => {
    const proc = createInitializedAgentHarness();

    let promptCount = 0;
    proc.onRequest('session/prompt', (message) => {
      promptCount += 1;
      proc.notify('session/update', {
        sessionId: 'sess-acp-1',
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: `turn-${promptCount}` },
        },
      });
      proc.respond(message.id, { stopReason: 'end_turn' });
    });

    const adapter = new TestAcpCliAdapter(proc, {
      command: process.execPath,
      workingDirectory: '/tmp',
    });
    await adapter.spawn();

    const first = await adapter.sendMessage({ role: 'user', content: 'first' });
    const second = await adapter.sendMessage({ role: 'user', content: 'second' });

    const promptRequests = proc.receivedMessages.filter((message) =>
      'method' in message && message.method === 'session/prompt',
    ) as AcpJsonRpcRequest[];

    expect(promptRequests).toHaveLength(2);
    expect(promptRequests[0]?.params).toMatchObject({ sessionId: 'sess-acp-1' });
    expect(promptRequests[1]?.params).toMatchObject({ sessionId: 'sess-acp-1' });
    expect(first.content).toBe('turn-1');
    expect(second.content).toBe('turn-2');

    proc.exit();
  });

  it('serializes image data URL attachments as ACP image blocks', async () => {
    const proc = createInitializedAgentHarness();

    let promptBlocks: unknown[] | undefined;
    proc.onRequest('session/prompt', (message) => {
      promptBlocks = (message.params as { prompt: unknown[] }).prompt;
      proc.respond(message.id, { stopReason: 'end_turn' });
    });

    const adapter = new TestAcpCliAdapter(proc, {
      command: process.execPath,
      workingDirectory: '/tmp',
    });
    await adapter.spawn();

    await adapter.sendInput('Inspect this screenshot', [
      {
        name: 'screenshot.png',
        type: 'image/png',
        size: 3,
        data: 'data:image/png;base64,QUJD',
      },
    ]);

    expect(promptBlocks).toEqual([
      { type: 'text', text: 'Inspect this screenshot' },
      {
        type: 'image',
        data: 'QUJD',
        mimeType: 'image/png',
        uri: 'attachment://screenshot.png',
      },
    ]);

    proc.exit();
  });

  it('references a durable copy of each image by file:// when persistImageAttachments is on', async () => {
    // A space, like the real macOS userData dir ("Application Support").
    const storeDir = join(mkdtempSync(join(tmpdir(), 'aio-acp-adapter-attachments-')), 'Application Support');
    setAcpAttachmentStoreDirForTesting(storeDir);
    try {
      const proc = createInitializedAgentHarness();

      let promptBlocks: { type: string; uri?: string; data?: string }[] | undefined;
      proc.onRequest('session/prompt', (message) => {
        promptBlocks = (message.params as { prompt: typeof promptBlocks }).prompt;
        proc.respond(message.id, { stopReason: 'end_turn' });
      });

      const adapter = new TestAcpCliAdapter(proc, {
        command: process.execPath,
        workingDirectory: '/tmp',
        persistImageAttachments: true,
      });
      await adapter.spawn();

      await adapter.sendInput('Inspect this screenshot', [
        { name: 'screenshot.png', type: 'image/png', size: 3, data: 'data:image/png;base64,QUJD' },
      ]);

      const imageBlock = promptBlocks?.find((block) => block.type === 'image');
      expect(imageBlock?.data).toBe('QUJD');
      // Unencoded: Copilot does not decode %20, so an encoded uri would miss the file.
      expect(imageBlock?.uri).toMatch(/^file:\/\//);
      const storedPath = imageBlock!.uri!.slice('file://'.length);
      expect(storedPath.startsWith(join(storeDir, 'sess-acp-1'))).toBe(true);
      expect(readFileSync(storedPath, 'utf8')).toBe('ABC');

      proc.exit();
    } finally {
      setAcpAttachmentStoreDirForTesting(null);
    }
  });

  it('keeps the inline-only image block when the durable copy cannot be written', async () => {
    const parent = mkdtempSync(join(tmpdir(), 'aio-acp-adapter-blocked-'));
    const blocker = join(parent, 'not-a-directory');
    writeFileSync(blocker, 'x');
    setAcpAttachmentStoreDirForTesting(blocker);
    try {
      const proc = createInitializedAgentHarness();

      let promptBlocks: unknown[] | undefined;
      proc.onRequest('session/prompt', (message) => {
        promptBlocks = (message.params as { prompt: unknown[] }).prompt;
        proc.respond(message.id, { stopReason: 'end_turn' });
      });

      const adapter = new TestAcpCliAdapter(proc, {
        command: process.execPath,
        workingDirectory: '/tmp',
        persistImageAttachments: true,
      });
      await adapter.spawn();

      await adapter.sendInput('Inspect this screenshot', [
        { name: 'screenshot.png', type: 'image/png', size: 3, data: 'data:image/png;base64,QUJD' },
      ]);

      expect(promptBlocks).toContainEqual({
        type: 'image',
        data: 'QUJD',
        mimeType: 'image/png',
        uri: 'attachment://screenshot.png',
      });

      proc.exit();
    } finally {
      setAcpAttachmentStoreDirForTesting(null);
    }
  });

  it('serializes binary data URL attachments as ACP blob resources', async () => {
    const proc = createInitializedAgentHarness();

    let promptBlocks: unknown[] | undefined;
    proc.onRequest('session/prompt', (message) => {
      promptBlocks = (message.params as { prompt: unknown[] }).prompt;
      proc.respond(message.id, { stopReason: 'end_turn' });
    });

    const adapter = new TestAcpCliAdapter(proc, {
      command: process.execPath,
      workingDirectory: '/tmp',
    });
    await adapter.spawn();

    await adapter.sendInput('Review the attachment', [
      {
        name: 'report.pdf',
        type: 'application/pdf',
        size: 8,
        data: 'data:application/pdf;base64,JVBERi0x',
      },
    ]);

    expect(promptBlocks).toEqual([
      { type: 'text', text: 'Review the attachment' },
      {
        type: 'resource',
        resource: {
          uri: 'attachment://report.pdf',
          mimeType: 'application/pdf',
          blob: 'JVBERi0x',
          title: 'report.pdf',
        },
      },
    ]);

    proc.exit();
  });

  it('injects the ACP system prompt only on the first prompt turn', async () => {
    const proc = createInitializedAgentHarness();

    const promptPayloads: { prompt: unknown[] }[] = [];
    proc.onRequest('session/prompt', (message) => {
      promptPayloads.push(message.params as { prompt: unknown[] });
      proc.respond(message.id, { stopReason: 'end_turn' });
    });

    const adapter = new TestAcpCliAdapter(proc, {
      command: process.execPath,
      workingDirectory: '/tmp',
      systemPrompt: 'Follow the orchestration rubric.',
    });
    await adapter.spawn();

    await adapter.sendMessage({ role: 'user', content: 'first turn' });
    await adapter.sendMessage({ role: 'user', content: 'second turn' });

    expect(promptPayloads).toHaveLength(2);
    expect(promptPayloads[0]).toMatchObject({
      sessionId: 'sess-acp-1',
      prompt: [
        {
          type: 'text',
          text: '[SYSTEM INSTRUCTIONS]\nFollow the orchestration rubric.\n[/SYSTEM INSTRUCTIONS]',
        },
        { type: 'text', text: 'first turn' },
      ],
    });
    expect(promptPayloads[1]).toMatchObject({
      sessionId: 'sess-acp-1',
      prompt: [
        { type: 'text', text: 'second turn' },
      ],
    });

    proc.exit();
  });

  // ============ Regression: ACP request hang prevention ============
  //
  // These cover the "Making edits / Processing…" hang observed when the
  // Copilot ACP agent stops responding mid-turn:
  //   - sendRequest now has a per-method timeout so pendingRequests can't
  //     accumulate forever,
  //   - interrupt()/cancelCurrentPrompt() actually rejects the in-flight
  //     session/prompt promise instead of fire-and-forgetting a notification,
  //   - sendInput() surfaces errors as `error` OutputMessages (previously the
  //     UI kept showing "Processing…" because thrown errors were swallowed).

  it('rejects session/prompt after promptTimeoutMs when the agent never responds', async () => {
    const proc = createInitializedAgentHarness();

    // Intentionally never respond to session/prompt — simulates the hang.
    proc.onRequest('session/prompt', () => {
      /* no-op: agent is "hung" */
    });

    const adapter = new TestAcpCliAdapter(proc, {
      command: process.execPath,
      workingDirectory: '/tmp',
      promptTimeoutMs: 50,
    });
    await adapter.spawn();

    await expect(
      adapter.sendMessage({ role: 'user', content: 'hello' }),
    ).rejects.toThrow(/session\/prompt request timed out after 50ms/);

    proc.exit();
  });

  it('keeps session/prompt alive when session updates arrive before promptTimeoutMs', async () => {
    const proc = createInitializedAgentHarness();

    proc.onRequest('session/prompt', (message) => {
      setTimeout(() => {
        proc.notify('session/update', {
          sessionId: 'sess-acp-1',
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'still ' },
          },
        });
      }, 30);

      setTimeout(() => {
        proc.notify('session/update', {
          sessionId: 'sess-acp-1',
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'working' },
          },
        });
      }, 90);

      setTimeout(() => {
        proc.respond(message.id, { stopReason: 'end_turn' });
      }, 120);
    });

    const adapter = new TestAcpCliAdapter(proc, {
      command: process.execPath,
      workingDirectory: '/tmp',
      promptTimeoutMs: 80,
      stallWarningMs: 0,
    });
    await adapter.spawn();

    const response = await adapter.sendMessage({ role: 'user', content: 'long active turn' });

    expect(response.content).toBe('still working');

    proc.exit();
  });

  it('keeps a prompt alive past promptTimeoutMs while an ACP tool is pending', async () => {
    const proc = createInitializedAgentHarness();

    proc.onRequest('session/prompt', (message) => {
      proc.notify('session/update', {
        sessionId: 'sess-acp-1',
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'long-suite',
          title: 'Run complete test suite',
          kind: 'execute',
          status: 'pending',
        },
      });

      setTimeout(() => {
        proc.notify('session/update', {
          sessionId: 'sess-acp-1',
          update: {
            sessionUpdate: 'tool_call_update',
            toolCallId: 'long-suite',
            status: 'completed',
          },
        });
        proc.notify('session/update', {
          sessionId: 'sess-acp-1',
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'suite complete' },
          },
        });
        proc.respond(message.id, { stopReason: 'end_turn' });
      }, 90);
    });

    const adapter = new TestAcpCliAdapter(proc, {
      command: process.execPath,
      workingDirectory: '/tmp',
      promptTimeoutMs: 40,
      activeToolTimeoutMs: 160,
      stallWarningMs: 0,
    });
    await adapter.spawn();

    const response = await adapter.sendMessage({ role: 'user', content: 'run tests' });

    expect(response.content).toBe('suite complete');
    proc.exit();
  });

  it('refreshes activeToolTimeoutMs while an ACP tool remains in progress', async () => {
    const proc = createInitializedAgentHarness();

    proc.onRequest('session/prompt', (message) => {
      proc.notify('session/update', {
        sessionId: 'sess-acp-1',
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'active-tool',
          title: 'Long active command',
          kind: 'execute',
          status: 'in_progress',
        },
      });

      setTimeout(() => {
        proc.notify('session/update', {
          sessionId: 'sess-acp-1',
          update: {
            sessionUpdate: 'tool_call_update',
            toolCallId: 'active-tool',
            status: 'in_progress',
          },
        });
      }, 40);
      setTimeout(() => {
        proc.notify('session/update', {
          sessionId: 'sess-acp-1',
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'still alive' },
          },
        });
        proc.respond(message.id, { stopReason: 'end_turn' });
      }, 90);
    });

    const adapter = new TestAcpCliAdapter(proc, {
      command: process.execPath,
      workingDirectory: '/tmp',
      promptTimeoutMs: 25,
      activeToolTimeoutMs: 70,
      stallWarningMs: 0,
    });
    await adapter.spawn();

    const response = await adapter.sendMessage({ role: 'user', content: 'run it' });

    expect(response.content).toBe('still alive');
    proc.exit();
  });

  it('cancels a pending ACP tool at activeToolTimeoutMs when it stays silent', async () => {
    const proc = createInitializedAgentHarness();

    proc.onRequest('session/prompt', () => {
      proc.notify('session/update', {
        sessionId: 'sess-acp-1',
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'stuck-tool',
          title: 'Stuck command',
          kind: 'execute',
          status: 'pending',
        },
      });
    });

    const adapter = new TestAcpCliAdapter(proc, {
      command: process.execPath,
      workingDirectory: '/tmp',
      promptTimeoutMs: 120,
      activeToolTimeoutMs: 50,
      stallWarningMs: 0,
    });
    await adapter.spawn();

    await expect(adapter.sendMessage({ role: 'user', content: 'run it' }))
      .rejects.toThrow(/session\/prompt request timed out after 50ms/);
    expect(proc.receivedMessages).toContainEqual(
      expect.objectContaining({ method: 'session/cancel' }),
    );
    proc.exit();
  });

  it('expires a renamed OpenCode task on the ordinary lease without child progress evidence', async () => {
    const proc = createInitializedAgentHarness();

    proc.onRequest('session/prompt', (message) => {
      proc.notify('session/update', {
        sessionId: 'sess-acp-1',
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'gate',
          title: 'task',
          kind: 'think',
          status: 'in_progress',
        },
      });
      setTimeout(() => {
        proc.notify('session/update', {
          sessionId: 'sess-acp-1',
          update: {
            sessionUpdate: 'tool_call_update',
            toolCallId: 'gate',
            title: 'C5a gate round 3 fresh',
            status: 'in_progress',
            rawInput: { description: 'C5a gate round 3 fresh', prompt: 'Verify the commit.' },
          },
        });
      }, 20);
      setTimeout(() => {
        proc.notify('session/update', {
          sessionId: 'sess-acp-1',
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'gate finished' },
          },
        });
        proc.respond(message.id, { stopReason: 'end_turn' });
      }, 90);
    });

    const adapter = new TestAcpCliAdapter(proc, {
      command: process.execPath,
      workingDirectory: '/tmp',
      promptTimeoutMs: 30,
      activeToolTimeoutMs: 40,
      delegatedTaskTimeoutMs: 500,
      stallWarningMs: 0,
    });
    await adapter.spawn();

    await expect(adapter.sendMessage({ role: 'user', content: 'run the gate' })).rejects.toMatchObject({ parentSilent: true });
    expect(proc.receivedMessages).toContainEqual(expect.objectContaining({ method: 'session/cancel' }));
    proc.exit();
  });

  it('reports the time limit, not silence, when a still-active child reaches the delegation ceiling', async () => {
    const proc = createInitializedAgentHarness();
    let childProgress: ((child: { sessionId: string; title: string; createdAt: number }) => void) | undefined;

    proc.onRequest('session/prompt', () => {
      proc.notify('session/update', {
        sessionId: 'sess-acp-1',
        update: { sessionUpdate: 'tool_call', toolCallId: 'gate', title: 'task', kind: 'think', status: 'in_progress' },
      });
      setTimeout(() => {
        proc.notify('session/update', {
          sessionId: 'sess-acp-1',
          update: {
            sessionUpdate: 'tool_call_update',
            toolCallId: 'gate',
            title: 'C5a gate round 3 fresh',
            status: 'in_progress',
            rawInput: { description: 'C5a gate round 3 fresh', prompt: 'Verify the commit.' },
          },
        });
      }, 10);
      // The child keeps working right up to the ceiling, so it never goes quiet for a whole inactivity window.
      for (const at of [40, 90, 130]) {
        setTimeout(() => childProgress?.({
          sessionId: 'child-1', title: 'C5a gate round 3 fresh (@agent subagent)', createdAt: Date.now(),
        }), at);
      }
    });

    const adapter = new TestAcpCliAdapter(proc, {
      command: process.execPath,
      workingDirectory: '/tmp',
      promptTimeoutMs: 30,
      activeToolTimeoutMs: 60,
      delegatedTaskTimeoutMs: 160,
      stallWarningMs: 0,
      childProgressSource: { start: (_parent, onProgress) => { childProgress = onProgress; return () => undefined; } },
    });
    await adapter.spawn();

    const failure = await adapter.sendMessage({ role: 'user', content: 'run the gate' }).catch((error: unknown) => error);
    expect(failure).toMatchObject({ delegatedTimeLimit: true, turnEnding: { reason: 'delegated_time_limit' } });
    expect(failure).not.toHaveProperty('parentSilent');
    proc.exit();
  });

  it.each(['completed', 'failed', 'cancelled'] as const)(
    'restores promptTimeoutMs after the last active ACP tool becomes %s',
    async (terminalStatus) => {
      const proc = createInitializedAgentHarness();

      proc.onRequest('session/prompt', () => {
        proc.notify('session/update', {
          sessionId: 'sess-acp-1',
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: 'completed-tool',
            title: 'Run command',
            kind: 'execute',
            status: 'pending',
          },
        });

        setTimeout(() => {
          proc.notify('session/update', {
            sessionId: 'sess-acp-1',
            update: {
              sessionUpdate: 'tool_call_update',
              toolCallId: 'completed-tool',
              status: terminalStatus,
            },
          });
        }, 20);
      });

      const adapter = new TestAcpCliAdapter(proc, {
        command: process.execPath,
        workingDirectory: '/tmp',
        promptTimeoutMs: 40,
        activeToolTimeoutMs: 160,
        stallWarningMs: 0,
      });
      await adapter.spawn();

      await expect(adapter.sendMessage({ role: 'user', content: 'run it' }))
        .rejects.toThrow(/session\/prompt request timed out after 40ms/);
      proc.exit();
    },
  );

  it('keeps the active-tool lease until every overlapping tool settles', async () => {
    const proc = createInitializedAgentHarness();

    proc.onRequest('session/prompt', (message) => {
      for (const toolCallId of ['first-tool', 'second-tool']) {
        proc.notify('session/update', {
          sessionId: 'sess-acp-1',
          update: {
            sessionUpdate: 'tool_call',
            toolCallId,
            title: toolCallId,
            kind: 'execute',
            status: 'pending',
          },
        });
      }

      setTimeout(() => {
        proc.notify('session/update', {
          sessionId: 'sess-acp-1',
          update: {
            sessionUpdate: 'tool_call_update',
            toolCallId: 'first-tool',
            status: 'completed',
          },
        });
      }, 20);
      setTimeout(() => {
        proc.notify('session/update', {
          sessionId: 'sess-acp-1',
          update: {
            sessionUpdate: 'tool_call_update',
            toolCallId: 'second-tool',
            status: 'completed',
          },
        });
        proc.notify('session/update', {
          sessionId: 'sess-acp-1',
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'both complete' },
          },
        });
        proc.respond(message.id, { stopReason: 'end_turn' });
      }, 90);
    });

    const adapter = new TestAcpCliAdapter(proc, {
      command: process.execPath,
      workingDirectory: '/tmp',
      promptTimeoutMs: 40,
      activeToolTimeoutMs: 160,
      stallWarningMs: 0,
    });
    await adapter.spawn();

    const response = await adapter.sendMessage({ role: 'user', content: 'run both' });

    expect(response.content).toBe('both complete');
    proc.exit();
  });

  it('does not carry an unterminated tool lease into the next prompt', async () => {
    const proc = createInitializedAgentHarness();
    let promptCount = 0;

    proc.onRequest('session/prompt', (message) => {
      promptCount += 1;
      if (promptCount !== 1) return;

      proc.notify('session/update', {
        sessionId: 'sess-acp-1',
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'unterminated-tool',
          title: 'Provider omitted terminal update',
          kind: 'execute',
          status: 'pending',
        },
      });
      proc.respond(message.id, { stopReason: 'end_turn' });
    });

    const adapter = new TestAcpCliAdapter(proc, {
      command: process.execPath,
      workingDirectory: '/tmp',
      promptTimeoutMs: 40,
      activeToolTimeoutMs: 160,
      stallWarningMs: 0,
    });
    await adapter.spawn();

    await adapter.sendMessage({ role: 'user', content: 'first turn' });
    await expect(adapter.sendMessage({ role: 'user', content: 'second turn' }))
      .rejects.toThrow(/session\/prompt request timed out after 40ms/);
    proc.exit();
  });

  it('sendInput leaves session/prompt timeouts retryable and returns to idle', async () => {
    const proc = createInitializedAgentHarness();

    proc.onRequest('session/prompt', () => {
      /* no-op: agent is "hung" */
    });

    const adapter = new TestAcpCliAdapter(proc, {
      command: process.execPath,
      workingDirectory: '/tmp',
      promptTimeoutMs: 50,
    });
    await adapter.spawn();

    const statuses: string[] = [];
    const outputs: { type: string; content: string; metadata?: Record<string, unknown> }[] = [];
    const errors: Error[] = [];
    adapter.on('status', (status: string) => statuses.push(status));
    adapter.on('output', (message: { type: string; content: string; metadata?: Record<string, unknown> }) => {
      outputs.push(message);
    });
    adapter.on('error', (error: Error) => errors.push(error));

    await adapter.sendInput('hello');

    expect(statuses).toEqual(['busy', 'idle']);
    expect(errors).toHaveLength(1);
    expect(errors[0]?.message).toMatch(/session\/prompt request timed out after 50ms/);
    expect(outputs).toContainEqual(
      expect.objectContaining({
        type: 'error',
        content: expect.stringContaining("couldn't finish this request."),
        metadata: expect.objectContaining({
          recoverable: true,
          retryKind: 'acp-prompt-timeout',
          errorPresentation: expect.objectContaining({
            rawDetail: expect.stringMatching(/session\/prompt request timed out after 50ms/),
          }),
        }),
      }),
    );

    proc.exit();
  });

  it('blames the agent, not a phantom tool call, when nothing was outstanding at the timeout', async () => {
    // Regression: the timeout text used to claim the agent "may be stuck on an
    // orphaned tool call or permission request" unconditionally. In the
    // incident this covers, the last tool call had completed ten minutes
    // earlier and cursor-agent simply stopped emitting updates, so the message
    // pointed the investigation at the wrong subsystem.
    const proc = createInitializedAgentHarness();

    proc.onRequest('session/prompt', () => {
      proc.notify('session/update', {
        sessionId: 'sess-acp-1',
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'gh-run-view',
          title: 'gh run view',
          kind: 'execute',
          status: 'pending',
        },
      });
      proc.notify('session/update', {
        sessionId: 'sess-acp-1',
        update: {
          sessionUpdate: 'tool_call_update',
          toolCallId: 'gh-run-view',
          status: 'completed',
        },
      });
      // ...and then silence.
    });

    const adapter = new TestAcpCliAdapter(proc, {
      command: process.execPath,
      workingDirectory: '/tmp',
      promptTimeoutMs: 40,
      activeToolTimeoutMs: 400,
      stallWarningMs: 0,
    });
    await adapter.spawn();

    await expect(adapter.sendMessage({ role: 'user', content: 'deploy it please' }))
      .rejects.toThrow(/No tool call or permission request was outstanding/);

    proc.exit();
  });

  it('does not blame a permission request left over from an earlier turn', async () => {
    // `pendingPermissionRequests` has no turn-boundary clear and a failed
    // response write leaks an entry, so without turn-scoping the next turn's
    // timeout would confidently blame a dead turn's permission request.
    const proc = createInitializedAgentHarness();

    proc.onRequest('session/prompt', () => {
      /* silent: the agent stops responding with nothing outstanding */
    });

    const adapter = new TestAcpCliAdapter(proc, {
      command: process.execPath,
      workingDirectory: '/tmp',
      promptTimeoutMs: 40,
      stallWarningMs: 0,
    });
    await adapter.spawn();

    // Strand a permission request from before this turn started.
    (adapter as unknown as {
      pendingPermissionRequests: Map<string, {
        key: string; rpcId: string; sessionId: string; title: string;
        kind: string; options: unknown[]; createdAt: number;
      }>;
    }).pendingPermissionRequests.set('stale', {
      key: 'stale',
      rpcId: 'stale-rpc',
      sessionId: 'sess-acp-1',
      title: 'Write file from a dead turn',
      kind: 'edit',
      options: [],
      createdAt: Date.now() - 60_000,
    });

    await expect(adapter.sendMessage({ role: 'user', content: 'deploy it please' }))
      .rejects.toThrow(/No tool call or permission request was outstanding/);

    proc.exit();
  });

  it('names the outstanding tool call when the active-tool lease expires', async () => {
    const proc = createInitializedAgentHarness();

    proc.onRequest('session/prompt', () => {
      proc.notify('session/update', {
        sessionId: 'sess-acp-1',
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'long-suite',
          title: 'Run complete test suite',
          kind: 'execute',
          status: 'pending',
        },
      });
    });

    const adapter = new TestAcpCliAdapter(proc, {
      command: process.execPath,
      workingDirectory: '/tmp',
      promptTimeoutMs: 200,
      activeToolTimeoutMs: 40,
      stallWarningMs: 0,
    });
    await adapter.spawn();

    await expect(adapter.sendMessage({ role: 'user', content: 'run tests' }))
      .rejects.toThrow(/Tool call Run complete test suite was still pending/);

    proc.exit();
  });

  it('rejects non-prompt ACP requests after requestTimeoutMs when the agent is silent', async () => {
    const proc = new FakeAcpProcess();
    // Respond to initialize but never to session/new — forces spawn() to hit
    // the request timeout for the latter.
    proc.onRequest('initialize', (message) => {
      proc.respond(message.id, {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true },
        authMethods: [],
      });
    });
    proc.onRequest('session/new', () => {
      /* no-op: agent stalls on session setup */
    });

    const adapter = new TestAcpCliAdapter(proc, {
      command: process.execPath,
      workingDirectory: '/tmp',
      requestTimeoutMs: 50,
    });

    await expect(adapter.spawn()).rejects.toThrow(/session\/new request timed out after 50ms/);
  });

  it('interrupt() cancels the in-flight prompt and rejects its promise locally', async () => {
    const proc = createInitializedAgentHarness();

    proc.onRequest('session/prompt', () => {
      /* intentionally never settle server-side */
    });

    const adapter = new TestAcpCliAdapter(proc, {
      command: process.execPath,
      workingDirectory: '/tmp',
      // Give it a very generous prompt timeout so we're sure the rejection
      // below comes from interrupt() and not the timeout watchdog.
      promptTimeoutMs: 60_000,
    });
    await adapter.spawn();

    const pending = adapter.sendMessage({ role: 'user', content: 'work' });

    // Wait for the session/prompt to actually land on the agent before cancelling.
    await proc.waitForMessage((message) =>
      'method' in message && message.method === 'session/prompt',
    );

    expect(adapter.interrupt()).toEqual({
      status: 'accepted',
      turnId: expect.any(String),
    });

    await expect(pending).rejects.toThrow(/cancelled by the client/);

    // A session/cancel notification must have been sent to the agent.
    const cancelSent = proc.receivedMessages.some((message) =>
      'method' in message && message.method === 'session/cancel',
    );
    expect(cancelSent).toBe(true);

    proc.exit();
  });

  it('sendInput settles idle after a client cancel instead of leaving the turn hanging', async () => {
    const proc = createInitializedAgentHarness();

    proc.onRequest('session/prompt', () => {
      /* intentionally never settle server-side */
    });

    const adapter = new TestAcpCliAdapter(proc, {
      command: process.execPath,
      workingDirectory: '/tmp',
      promptTimeoutMs: 60_000,
    });
    await adapter.spawn();

    const statuses: string[] = [];
    adapter.on('status', (status: string) => statuses.push(status));

    const pending = adapter.sendInput('work');
    await proc.waitForMessage((message) =>
      'method' in message && message.method === 'session/prompt',
    );

    expect(adapter.interrupt()).toEqual({
      status: 'accepted',
      turnId: expect.any(String),
    });

    await expect(pending).resolves.toBeUndefined();
    expect(statuses).toContain('idle');

    proc.exit();
  });

  it('rejects a duplicate send without emitting fatal events while the first turn stays active', async () => {
    const proc = createInitializedAgentHarness();

    // Hold the first prompt open; we don't want it to resolve before the
    // second sendInput tries to run.
    proc.onRequest('session/prompt', () => {
      /* no-op: keep turn in flight */
    });

    const adapter = new TestAcpCliAdapter(proc, {
      command: process.execPath,
      workingDirectory: '/tmp',
      promptTimeoutMs: 60_000,
    });
    await adapter.spawn();

    const outputs: { type: string; content: string }[] = [];
    adapter.on('output', (message: { type: string; content: string }) => {
      outputs.push({ type: message.type, content: message.content });
    });
    const statusEvents: string[] = [];
    adapter.on('status', (status: string) => statusEvents.push(status));
    // Register an `error` listener so EventEmitter's default "unhandled
    // error" behavior (rethrowing) doesn't kill the test. Real callers
    // (instance manager) always register one.
    const errorEvents: Error[] = [];
    adapter.on('error', (err: Error) => errorEvents.push(err));

    // Kick off the first turn without awaiting it (we don't want to block).
    const firstTurn = adapter.sendInput('first message').catch(() => {
      /* will eventually reject when we tear down */
    });

    // Wait until the agent sees the first prompt request before sending the second.
    await proc.waitForMessage((message) =>
      'method' in message && message.method === 'session/prompt',
    );

    await expect(adapter.sendInput('second message while busy'))
      .rejects.toThrow(/previous turn is still running/i);

    const errorOutputs = outputs.filter((m) => m.type === 'error');
    expect(errorOutputs).toHaveLength(0);
    expect(statusEvents).toEqual(['busy']);
    expect(errorEvents).toHaveLength(0);

    // Clean up the dangling first turn so the test process doesn't leak
    // a pending promise.
    adapter.interrupt();
    await firstTurn;

    proc.exit();
  });

  it('acquires a provider concurrency slot on spawn and releases on exit', async () => {
    const proc = createInitializedAgentHarness();

    const acquireCalls: string[] = [];
    const releaseCalls: string[] = [];
    const fakeRelease = vi.fn(() => {
      releaseCalls.push('released');
    });
    const fakeLimiter = {
      acquire: vi.fn(async (key: string) => {
        acquireCalls.push(key);
        return fakeRelease;
      }),
    };

    const adapter = new TestAcpCliAdapter(proc, {
      command: process.execPath,
      workingDirectory: '/tmp',
      concurrencyLimiter: fakeLimiter,
      concurrencyKey: 'copilot',
    });

    await adapter.spawn();
    expect(acquireCalls).toEqual(['copilot']);
    expect(releaseCalls).toEqual([]);

    proc.exit();
    // Process-exit path must free the slot even without an explicit terminate().
    expect(releaseCalls).toEqual(['released']);
  });

  it('refuses to spawn when the provider concurrency slot cannot be acquired', async () => {
    const proc = createInitializedAgentHarness();
    const acquireError = new Error('Timed out waiting 30ms for copilot slot');
    const fakeLimiter = {
      acquire: vi.fn(async () => {
        throw acquireError;
      }),
    };

    const adapter = new TestAcpCliAdapter(proc, {
      command: process.execPath,
      workingDirectory: '/tmp',
      concurrencyLimiter: fakeLimiter,
      concurrencyKey: 'copilot',
      concurrencyAcquireTimeoutMs: 30,
    });

    await expect(adapter.spawn()).rejects.toThrow(/copilot slot/);
    expect(proc.receivedMessages).toHaveLength(0);
  });

  it('releases the concurrency slot on terminate (and is idempotent)', async () => {
    const proc = createInitializedAgentHarness();

    const fakeRelease = vi.fn();
    const fakeLimiter = {
      acquire: vi.fn(async () => fakeRelease),
    };

    const adapter = new TestAcpCliAdapter(proc, {
      command: process.execPath,
      workingDirectory: '/tmp',
      concurrencyLimiter: fakeLimiter,
      concurrencyKey: 'copilot',
    });

    await adapter.spawn();
    await adapter.terminate(false);
    proc.exit();

    // Release must have been called exactly once overall — terminate + the
    // subsequent exit event should not double-release.
    expect(fakeRelease).toHaveBeenCalledTimes(1);
  });

  it('emits a stall_warning when a prompt turn receives no session/update for too long', async () => {
    const proc = createInitializedAgentHarness();

    // The agent accepts the prompt but never emits a session/update and
    // never settles the request. Simulates the "Making edits / Processing…"
    // hang pattern.
    proc.onRequest('session/prompt', () => {
      /* deliberately silent */
    });

    const adapter = new TestAcpCliAdapter(proc, {
      command: process.execPath,
      workingDirectory: '/tmp',
      stallWarningMs: 40,
      promptTimeoutMs: 60_000,
    });
    await adapter.spawn();

    const noticeOutputs: { type: string; content: string; metadata: Record<string, unknown> }[] = [];
    adapter.on('output', (message: { type: string; content: string; metadata: Record<string, unknown> }) => {
      if (message.metadata?.['source'] === 'acp-stall-warning') {
        noticeOutputs.push({ type: message.type, content: message.content, metadata: message.metadata });
      }
    });
    const stallEvents: Record<string, unknown>[] = [];
    adapter.on('stall_warning', (payload: Record<string, unknown>) => stallEvents.push(payload));

    const pending = adapter.sendMessage({ role: 'user', content: 'hang please' });
    // Wait for the first warning instead of sleeping a fixed 80ms: the
    // watchdog re-arms every intervalMs (40ms here), so a sleep of exactly
    // 2× the interval raced the second fire and flaked under suite load.
    await new Promise<void>((resolve) => {
      adapter.once('stall_warning', () => resolve());
    });

    expect(stallEvents).toHaveLength(1);
    expect(stallEvents[0]).toMatchObject({ adapter: expect.any(String), waitKind: 'unowned' });
    expect(noticeOutputs).not.toHaveLength(0);
    // `system`, not `error`: an in-flight wait the turn may still recover from
    // must not render as a red failure on every interactive ACP chat.
    expect(noticeOutputs[0]?.type).toBe('system');
    expect(noticeOutputs[0]?.metadata['watchdogWarning']).toBe(true);
    expect(noticeOutputs[0]?.content).toContain('keep waiting');
    expect(noticeOutputs[0]?.content).not.toMatch(/may be stuck|Cancel the turn/);

    // Let the pending promise drain so the test doesn't hang; cancel will
    // reject it locally now (fix #3).
    adapter.interrupt();
    await pending.catch(() => { /* expected */ });

    proc.exit();
  });

  it('names a long-running tool instead of calling a healthy turn stuck', async () => {
    // Regression guard in both directions. Suppressing the warning while a tool
    // is active would hide an agent that died holding a `pending` tool call
    // until the 60-minute activeToolTimeoutMs lease — the exact orphaned-tool
    // hang this adapter documents. Warning "this turn may be stuck" through a
    // legitimate long build would train the user to ignore the notice. So it
    // warns, but says what it is actually waiting on.
    const proc = createInitializedAgentHarness();

    proc.onRequest('session/prompt', (message) => {
      proc.notify('session/update', {
        sessionId: 'sess-acp-1',
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'long-build',
          title: 'npm run build',
          kind: 'execute',
          status: 'in_progress',
        },
      });

      setTimeout(() => {
        proc.notify('session/update', {
          sessionId: 'sess-acp-1',
          update: {
            sessionUpdate: 'tool_call_update',
            toolCallId: 'long-build',
            status: 'completed',
          },
        });
        proc.respond(message.id, { stopReason: 'end_turn' });
      }, 120);
    });

    const adapter = new TestAcpCliAdapter(proc, {
      command: process.execPath,
      workingDirectory: '/tmp',
      stallWarningMs: 30,
      promptTimeoutMs: 60_000,
      activeToolTimeoutMs: 60_000,
    });
    await adapter.spawn();

    const notices: { type: string; content: string }[] = [];
    adapter.on('output', (message: { type: string; content: string; metadata?: Record<string, unknown> }) => {
      if (message.metadata?.['source'] === 'acp-stall-warning') {
        notices.push({ type: message.type, content: message.content });
      }
    });
    const stallEvents: Record<string, unknown>[] = [];
    adapter.on('stall_warning', (payload: Record<string, unknown>) => stallEvents.push(payload));

    await adapter.sendMessage({ role: 'user', content: 'run the build' });

    // Fires repeatedly...
    expect(stallEvents.length).toBeGreaterThan(1);
    expect(stallEvents.every((event) => event['waitKind'] === 'tool')).toBe(true);
    // ...but the transcript gets exactly one notice per wait kind per turn.
    // `system` messages bypass both the output buffer's repeated-error
    // suppression and the renderer's identical-message collapse, so without the
    // latch a long legitimate tool run floods the buffer and evicts real
    // evidence from the window child-diagnostics reads.
    expect(notices).toHaveLength(1);
    expect(notices[0]?.type).toBe('system');
    expect(notices[0]?.content).toContain('npm run build');
    expect(notices[0]?.content).not.toContain('stuck');

    proc.exit();
  });

  it('does not emit a stall_warning when the agent stays responsive', async () => {
    const proc = createInitializedAgentHarness();

    proc.onRequest('session/prompt', (message) => {
      // Emit several updates well inside the stall threshold, then settle.
      const nudge = (text: string) => proc.notify('session/update', {
        sessionId: 'sess-acp-1',
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text },
        },
      });
      nudge('tick ');
      setTimeout(() => nudge('tock '), 20);
      setTimeout(() => {
        nudge('done');
        proc.respond(message.id, { stopReason: 'end_turn' });
      }, 40);
    });

    const adapter = new TestAcpCliAdapter(proc, {
      command: process.execPath,
      workingDirectory: '/tmp',
      stallWarningMs: 100,
    });
    await adapter.spawn();

    const stallEvents: Record<string, unknown>[] = [];
    adapter.on('stall_warning', (payload: Record<string, unknown>) => stallEvents.push(payload));

    const response = await adapter.sendMessage({ role: 'user', content: 'responsive please' });
    expect(response.content).toBe('tick tock done');
    expect(stallEvents).toHaveLength(0);

    proc.exit();
  });

  // LT-018: ACP reports real per-turn token counts, but they were only ever
  // attached to the response object. Nothing emitted a `context` event, so a
  // Copilot instance showed 0 % for its whole life and auto-compaction — which
  // keys off that number — could never fire.
  describe('LT-018 — context usage reaches the context bar', () => {
    function harnessRespondingWithUsage(usage: unknown) {
      const proc = createInitializedAgentHarness();
      proc.onRequest('session/prompt', (message) => {
        proc.respond(message.id, { stopReason: 'end_turn', usage });
      });
      return proc;
    }

    it('emits a context event with the session aggregate, accumulating across turns', async () => {
      const proc = harnessRespondingWithUsage({
        inputTokens: 900,
        outputTokens: 100,
        totalTokens: 1000,
      });
      const adapter = new TestAcpCliAdapter(proc, {
        command: process.execPath,
        workingDirectory: '/tmp',
      });
      await adapter.spawn();

      const contextEvents: Record<string, number>[] = [];
      adapter.on('context', (usage: Record<string, number>) => contextEvents.push(usage));

      await adapter.sendMessage({ role: 'user', content: 'one' });
      await adapter.sendMessage({ role: 'user', content: 'two' });

      expect(contextEvents).toHaveLength(2);
      // Aggregate, not per-turn: the second event must include the first turn.
      expect(contextEvents[0]).toMatchObject({ used: 1000, cumulativeTokens: 1000 });
      expect(contextEvents[1]).toMatchObject({ used: 2000, cumulativeTokens: 2000 });
      // A real, non-zero percentage against the declared window.
      expect(contextEvents[1]['total']).toBeGreaterThan(0);
      expect(contextEvents[1]['percentage']).toBeGreaterThan(0);

      proc.exit();
    });

    it('falls back to input+output when totalTokens is absent', async () => {
      const proc = harnessRespondingWithUsage({ inputTokens: 40, outputTokens: 60 });
      const adapter = new TestAcpCliAdapter(proc, {
        command: process.execPath,
        workingDirectory: '/tmp',
      });
      await adapter.spawn();

      const contextEvents: Record<string, number>[] = [];
      adapter.on('context', (usage: Record<string, number>) => contextEvents.push(usage));
      await adapter.sendMessage({ role: 'user', content: 'hi' });

      expect(contextEvents).toHaveLength(1);
      expect(contextEvents[0]).toMatchObject({ used: 100, cumulativeTokens: 100 });

      proc.exit();
    });

    it('emits nothing when the provider reports no usage — an absent bar beats a fake 0 %', async () => {
      const proc = harnessRespondingWithUsage(undefined);
      const adapter = new TestAcpCliAdapter(proc, {
        command: process.execPath,
        workingDirectory: '/tmp',
      });
      await adapter.spawn();

      const contextEvents: unknown[] = [];
      adapter.on('context', (usage: unknown) => contextEvents.push(usage));
      await adapter.sendMessage({ role: 'user', content: 'hi' });

      expect(contextEvents).toEqual([]);

      proc.exit();
    });
  });

  // LT-100: when the ACP server sends no `usage` at all on `session/prompt`,
  // Cursor/Grok/Copilot turns used to record ZERO cost (toCliUsage returned
  // `{ duration }` only, which normalizeUsage cannot turn into a billable
  // entry). James's decision: estimate, but never silently — fall back to
  // estimateTokens() over the material actually available and tag the result
  // isEstimated so no downstream surface can mistake it for a measurement.
  describe('LT-100 — estimated cost usage when the ACP server reports none', () => {
    function harnessRespondingWithUsage(usage: unknown) {
      const proc = createInitializedAgentHarness();
      proc.onRequest('session/prompt', (message) => {
        proc.notify('session/update', {
          sessionId: 'sess-acp-1',
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'Hello — I am here and ready to help.' },
          },
        });
        proc.respond(message.id, { stopReason: 'end_turn', usage });
      });
      return proc;
    }

    it('falls back to an estimate tagged isEstimated when usage is absent', async () => {
      const proc = harnessRespondingWithUsage(undefined);
      const adapter = new TestAcpCliAdapter(proc, {
        command: process.execPath,
        workingDirectory: '/tmp',
      });
      await adapter.spawn();

      const response = await adapter.sendMessage({ role: 'user', content: 'Say hello in one short sentence.' });

      expect(response.usage).toBeDefined();
      expect(response.usage?.isEstimated).toBe(true);
      expect(response.usage?.inputTokens).toBeGreaterThan(0);
      expect(response.usage?.outputTokens).toBeGreaterThan(0);
      expect(response.usage?.totalTokens).toBe(
        (response.usage?.inputTokens ?? 0) + (response.usage?.outputTokens ?? 0),
      );

      proc.exit();
    });

    it('does not tag a real, measured usage object as estimated', async () => {
      const proc = harnessRespondingWithUsage({ inputTokens: 3, outputTokens: 4, totalTokens: 7 });
      const adapter = new TestAcpCliAdapter(proc, {
        command: process.execPath,
        workingDirectory: '/tmp',
      });
      await adapter.spawn();

      const response = await adapter.sendMessage({ role: 'user', content: 'hi' });

      expect(response.usage?.isEstimated).toBeUndefined();
      expect(response.usage).toMatchObject({ inputTokens: 3, outputTokens: 4, totalTokens: 7 });

      proc.exit();
    });

    it('still emits nothing on the context event when usage is absent, even though cost now estimates (occupancy stays honest)', async () => {
      const proc = harnessRespondingWithUsage(undefined);
      const adapter = new TestAcpCliAdapter(proc, {
        command: process.execPath,
        workingDirectory: '/tmp',
      });
      await adapter.spawn();

      const contextEvents: unknown[] = [];
      adapter.on('context', (usage: unknown) => contextEvents.push(usage));
      const response = await adapter.sendMessage({ role: 'user', content: 'hi' });

      expect(response.usage?.isEstimated).toBe(true);
      expect(contextEvents).toEqual([]);

      proc.exit();
    });

    it('folds tool-call arguments and results into the estimate when usage is absent', async () => {
      const proc = createInitializedAgentHarness();
      proc.onRequest('session/prompt', (message) => {
        proc.notify('session/update', {
          sessionId: 'sess-acp-1',
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: 'call-1',
            title: 'Read config',
            kind: 'read',
            status: 'pending',
            rawInput: { path: 'package.json' },
          },
        });
        proc.notify('session/update', {
          sessionId: 'sess-acp-1',
          update: {
            sessionUpdate: 'tool_call_update',
            toolCallId: 'call-1',
            status: 'completed',
            content: [
              {
                type: 'content',
                content: { type: 'text', text: 'a fairly long rendered tool result body' },
              },
            ],
          },
        });
        proc.notify('session/update', {
          sessionId: 'sess-acp-1',
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'done' } },
        });
        proc.respond(message.id, { stopReason: 'end_turn' });
      });

      const bareProc = createInitializedAgentHarness();
      bareProc.onRequest('session/prompt', (message) => {
        bareProc.notify('session/update', {
          sessionId: 'sess-acp-1',
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'done' } },
        });
        bareProc.respond(message.id, { stopReason: 'end_turn' });
      });

      const withTools = new TestAcpCliAdapter(proc, { command: process.execPath, workingDirectory: '/tmp' });
      const withoutTools = new TestAcpCliAdapter(bareProc, { command: process.execPath, workingDirectory: '/tmp' });
      await withTools.spawn();
      await withoutTools.spawn();

      const responseWithTools = await withTools.sendMessage({ role: 'user', content: 'hello' });
      const responseWithoutTools = await withoutTools.sendMessage({ role: 'user', content: 'hello' });

      expect(responseWithTools.usage?.isEstimated).toBe(true);
      expect(responseWithoutTools.usage?.isEstimated).toBe(true);
      // Same response text ('done') in both cases, but the tool-call activity
      // adds real material to the estimate — the turn with tool calls must
      // estimate strictly more output tokens.
      expect(responseWithTools.usage?.outputTokens ?? 0).toBeGreaterThan(
        responseWithoutTools.usage?.outputTokens ?? 0,
      );

      proc.exit();
      bareProc.exit();
    });
  });
});

describe('AcpCliAdapter truncated turns', () => {
  /** Verbatim from the 2026-09-03 cursor session that ended mid-turn. */
  const TRANSPORT_FAILURE =
    'Error: RetriableError: [canceled] http/2 stream closed with error code CANCEL (0x8)';

  function promptWith(proc: FakeAcpProcess, chunks: string[], result: Record<string, unknown>): void {
    proc.onRequest('session/prompt', (message) => {
      for (const text of chunks) {
        proc.notify('session/update', {
          sessionId: 'sess-acp-1',
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
        });
      }
      proc.respond(message.id, result);
    });
  }

  it('flags a turn whose stream was severed after real work, despite end_turn', async () => {
    const proc = createInitializedAgentHarness();
    // The agent reports a normal completion and drops the usage frame — exactly
    // what made the real incident indistinguishable from a finished turn.
    promptWith(proc, ['Traced the coordinator and edited the schema.', `\n\n${TRANSPORT_FAILURE}`], {
      stopReason: 'end_turn',
    });

    const adapter = new TestAcpCliAdapter(proc, {
      command: process.execPath,
      workingDirectory: '/tmp',
    });
    await adapter.spawn();

    const outputHandler = vi.fn();
    adapter.on('output', outputHandler);

    const response = await adapter.sendMessage({ role: 'user', content: 'go' });

    expect(response.metadata).toMatchObject({
      stopReason: 'end_turn',
      truncatedTurn: true,
      transportFailure: TRANSPORT_FAILURE,
    });

    const notices = outputHandler.mock.calls
      .map(([message]) => message)
      .filter((message) => message.metadata?.source === 'acp-transport-failure');
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({
      type: 'system',
      metadata: { truncatedTurn: true, recoverable: true, providerUsageReported: false },
    });
    expect(notices[0].content).not.toContain(TRANSPORT_FAILURE);
    expect(notices[0].metadata.errorPresentation.rawDetail).toBe(TRANSPORT_FAILURE);
    expect(notices[0].content).toContain('cut off');

    // The partial work is kept — truncation is not a reason to discard the turn.
    expect(response.content).toContain('Traced the coordinator');
    // And the loop's degraded path is deliberately untouched.
    expect(response.degradedReason).toBeUndefined();

    proc.exit();
  });

  it('leaves a healthy turn alone', async () => {
    const proc = createInitializedAgentHarness();
    promptWith(proc, ['All gates are green.'], {
      stopReason: 'end_turn',
      usage: { inputTokens: 3, outputTokens: 4, totalTokens: 7 },
    });

    const adapter = new TestAcpCliAdapter(proc, {
      command: process.execPath,
      workingDirectory: '/tmp',
    });
    await adapter.spawn();

    const outputHandler = vi.fn();
    adapter.on('output', outputHandler);

    const response = await adapter.sendMessage({ role: 'user', content: 'go' });

    expect(response.metadata).not.toHaveProperty('truncatedTurn');
    expect(response.metadata).not.toHaveProperty('transportFailure');
    expect(
      outputHandler.mock.calls.some(([m]) => m.metadata?.source === 'acp-transport-failure'),
    ).toBe(false);

    proc.exit();
  });

  /**
   * Verbatim from instance `uk95fj93z` (cursor/grok-4.6-high-fast, 2026-09-03):
   * a 73.9-minute turn with 1411 tool calls that the provider refused. It
   * reported `end_turn`, the app recorded a clean `busy -> idle`, and nothing
   * reached the log, so the plan it was implementing silently stopped a third
   * of the way through.
   */
  const PROVIDER_REFUSAL = 'Error: RetriableError: [resource_exhausted] Error';

  it('flags a turn the provider refused, despite end_turn', async () => {
    const proc = createInitializedAgentHarness();
    promptWith(proc, ['Implementing W1.4 and continuing through Wave 1.', `\n\n${PROVIDER_REFUSAL}`], {
      stopReason: 'end_turn',
      usage: { inputTokens: 23, outputTokens: 8149, totalTokens: 8172 },
    });

    const adapter = new TestAcpCliAdapter(proc, {
      command: process.execPath,
      workingDirectory: '/tmp',
    });
    await adapter.spawn();

    const outputHandler = vi.fn();
    adapter.on('output', outputHandler);

    const response = await adapter.sendMessage({ role: 'user', content: 'go' });

    expect(response.metadata).toMatchObject({
      stopReason: 'end_turn',
      truncatedTurn: true,
      providerRefusal: PROVIDER_REFUSAL,
    });
    // A refusal is not a severed stream, so it must not claim to be one.
    expect(response.metadata).not.toHaveProperty('transportFailure');

    const notices = outputHandler.mock.calls
      .map(([message]) => message)
      .filter((message) => message.metadata?.source === 'acp-provider-refusal');
    expect(notices).toHaveLength(1);
    expect(notices[0].content).not.toContain(PROVIDER_REFUSAL);
    expect(notices[0].metadata.errorPresentation.rawDetail).toBe(PROVIDER_REFUSAL);
    expect(notices[0].content).toContain('quota or capacity limit');

    // The partial work is kept, and the loop's degraded path stays untouched.
    expect(response.content).toContain('Implementing W1.4');
    expect(response.degradedReason).toBeUndefined();

    proc.exit();
  });
});

describe('AcpCliAdapter missing-usage escalation', () => {
  beforeEach(() => {
    loggerMock.warn.mockClear();
    loggerMock.info.mockClear();
  });

  /** Drive one turn, resolving `session/prompt` with `result`. */
  async function runTurn(
    proc: FakeAcpProcess,
    adapter: TestAcpCliAdapter,
    result: Record<string, unknown>,
  ): Promise<void> {
    proc.onRequest('session/prompt', (message) => {
      proc.notify('session/update', {
        sessionId: 'sess-acp-1',
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'done' } },
      });
      proc.respond(message.id, result);
    });
    await adapter.sendMessage({ role: 'user', content: 'go' });
  }

  const WITH_USAGE = {
    stopReason: 'end_turn',
    usage: { inputTokens: 3, outputTokens: 4, totalTokens: 7 },
  };
  const WITHOUT_USAGE = { stopReason: 'end_turn' };

  it('warns when a session that was reporting usage stops reporting it', async () => {
    const proc = createInitializedAgentHarness();
    const adapter = new TestAcpCliAdapter(proc, {
      command: process.execPath,
      workingDirectory: '/tmp',
    });
    await adapter.spawn();

    await runTurn(proc, adapter, WITH_USAGE);
    expect(loggerMock.warn).not.toHaveBeenCalled();

    // The usage frame goes missing — what a severed backend stream looks like.
    await runTurn(proc, adapter, WITHOUT_USAGE);

    const regressions = loggerMock.warn.mock.calls.filter(
      ([message, fields]) =>
        String(message).includes('no token usage') && fields?.reason === 'usage-regression',
    );
    expect(regressions).toHaveLength(1);

    // Bounded: a second dropped frame does not re-warn every turn.
    await runTurn(proc, adapter, WITHOUT_USAGE);
    expect(
      loggerMock.warn.mock.calls.filter(
        ([message, fields]) =>
          String(message).includes('no token usage') && fields?.reason === 'usage-regression',
      ),
    ).toHaveLength(1);

    proc.exit();
  });

  it('re-arms the warning for a session respawned on the same adapter', async () => {
    // terminate() must clear the per-session usage flags, or a respawned
    // session inherits "already warned" and its own dropped frame goes unseen.
    const proc = createInitializedAgentHarness();
    const adapter = new TestAcpCliAdapter(proc, {
      command: process.execPath,
      workingDirectory: '/tmp',
    });
    await adapter.spawn();
    await runTurn(proc, adapter, WITH_USAGE);
    await runTurn(proc, adapter, WITHOUT_USAGE);

    const regressionCount = (): number =>
      loggerMock.warn.mock.calls.filter(
        ([message, fields]) =>
          String(message).includes('no token usage') && fields?.reason === 'usage-regression',
      ).length;
    expect(regressionCount()).toBe(1);

    await adapter.terminate(false);
    await adapter.spawn();
    // A fresh session: usage reported, then dropped again. Must warn again.
    await runTurn(proc, adapter, WITH_USAGE);
    await runTurn(proc, adapter, WITHOUT_USAGE);
    expect(regressionCount()).toBe(2);

    proc.exit();
  });

  it('stays at one info line for a short turn from an agent that never reports usage', async () => {
    const proc = createInitializedAgentHarness();
    const adapter = new TestAcpCliAdapter(proc, {
      command: process.execPath,
      workingDirectory: '/tmp',
    });
    await adapter.spawn();

    await runTurn(proc, adapter, WITHOUT_USAGE);
    await runTurn(proc, adapter, WITHOUT_USAGE);
    await runTurn(proc, adapter, WITHOUT_USAGE);

    expect(
      loggerMock.warn.mock.calls.filter(([message]) =>
        String(message).includes('no token usage'),
      ),
    ).toHaveLength(0);
    expect(
      loggerMock.info.mock.calls.filter(([message]) =>
        String(message).includes('context bar stays empty'),
      ),
    ).toHaveLength(1);

    proc.exit();
  });
});

describe('AcpCliAdapter liveness and failed-turn usage', () => {
  beforeEach(() => {
    PermissionRegistry._resetForTesting();
  });

  afterEach(() => {
    PermissionRegistry._resetForTesting();
  });

  it('emits no heartbeat for a turn the agent never sends a session/update for', async () => {
    const proc = createInitializedAgentHarness();
    proc.onRequest('session/prompt', (message) => {
      proc.respondError(message.id, -32003, 'Prompt timed out');
    });

    const adapter = new TestAcpCliAdapter(proc, {
      command: process.execPath,
      workingDirectory: '/tmp',
    });
    await adapter.spawn();

    let heartbeats = 0;
    adapter.on('heartbeat', () => { heartbeats++; });

    await expect(adapter.sendMessage({ role: 'user', content: 'hello' }))
      .rejects.toThrow(/Prompt timed out/);

    // A pending `session/prompt` is not evidence of life — only real inbound
    // provider traffic is.
    expect(heartbeats).toBe(0);

    proc.exit();
  });

  it('emits one heartbeat per valid inbound session/update', async () => {
    const proc = createInitializedAgentHarness();
    proc.onRequest('session/prompt', (message) => {
      proc.notify('session/update', {
        sessionId: 'sess-acp-1',
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'working' } },
      });
      // A different session's update must not count as this session's liveness.
      proc.notify('session/update', {
        sessionId: 'sess-other',
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'noise' } },
      });
      proc.respond(message.id, { stopReason: 'end_turn' });
    });

    const adapter = new TestAcpCliAdapter(proc, {
      command: process.execPath,
      workingDirectory: '/tmp',
    });
    await adapter.spawn();

    let heartbeats = 0;
    adapter.on('heartbeat', () => { heartbeats++; });

    await adapter.sendMessage({ role: 'user', content: 'hello' });

    expect(heartbeats).toBe(1);

    proc.exit();
  });

  it('attaches an estimated partial-usage snapshot when a turn fails after producing material', async () => {
    const proc = createInitializedAgentHarness();
    proc.onRequest('session/prompt', (message) => {
      proc.notify('session/update', {
        sessionId: 'sess-acp-1',
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'I read the file and started editing it.' },
        },
      });
      proc.respondError(message.id, -32003, 'Prompt timed out');
    });

    const adapter = new TestAcpCliAdapter(proc, {
      command: process.execPath,
      model: 'grok-4.6',
      workingDirectory: '/tmp',
    });
    await adapter.spawn();

    const failure = await adapter
      .sendMessage({ role: 'user', content: 'implement the plan' })
      .then(() => null)
      .catch((err: unknown) => err as Error & {
        partialUsage?: { totalTokens?: number; isEstimated?: boolean };
        partialModel?: string;
      });

    expect(failure).not.toBeNull();
    expect(failure!.partialUsage?.totalTokens).toBeGreaterThan(0);
    expect(failure!.partialUsage?.isEstimated).toBe(true);
    expect(failure!.partialModel).toBe('grok-4.6');

    proc.exit();
  });

  it('retains partial usage when the agent process dies mid-turn', async () => {
    // The `'exit'` handler nulls `currentPrompt` synchronously before it
    // rejects the pending request, so an adapter that re-read the field after
    // the await lost a crashed turn's material entirely. Distinct from the
    // respondError tests above: those leave the process alive.
    const proc = createInitializedAgentHarness();
    proc.onRequest('session/prompt', () => {
      proc.notify('session/update', {
        sessionId: 'sess-acp-1',
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'I read the file and started editing it.' },
        },
      });
      setTimeout(() => proc.exit(1, null), 0);
    });

    const adapter = new TestAcpCliAdapter(proc, {
      command: process.execPath,
      model: 'grok-4.6',
      workingDirectory: '/tmp',
    });
    await adapter.spawn();

    const failure = await adapter
      .sendMessage({ role: 'user', content: 'implement the plan' })
      .then(() => null)
      .catch((err: unknown) => err as Error & {
        partialUsage?: { totalTokens?: number; isEstimated?: boolean };
        partialModel?: string;
      });

    expect(failure).not.toBeNull();
    expect(failure!.message).toMatch(/exited/);
    expect(failure!.partialUsage?.totalTokens).toBeGreaterThan(0);
    expect(failure!.partialUsage?.isEstimated).toBe(true);
    expect(failure!.partialModel).toBe('grok-4.6');
  });

  it('invents no usage when a failed turn produced nothing to estimate from', async () => {
    // A realistic, non-empty iteration prompt. The prompt alone estimates to a
    // positive input count, so this only stays uncharged because the attach is
    // gated on observed assistant/tool material — spec Required Behaviour 7.
    const proc = createInitializedAgentHarness();
    proc.onRequest('session/prompt', (message) => {
      proc.respondError(message.id, -32003, 'Prompt timed out');
    });

    const adapter = new TestAcpCliAdapter(proc, {
      command: process.execPath,
      model: 'grok-4.6',
      workingDirectory: '/tmp',
    });
    await adapter.spawn();

    const failure = await adapter
      .sendMessage({ role: 'user', content: 'implement the plan in docs/plans/example_plan.md' })
      .then(() => null)
      .catch((err: unknown) => err as Error & { partialUsage?: unknown; partialModel?: unknown });

    expect(failure).not.toBeNull();
    expect(failure!.partialUsage).toBeUndefined();
    expect(failure!.partialModel).toBeUndefined();

    proc.exit();
  });

  it('invents no usage when the child dies before the agent says anything', async () => {
    const proc = createInitializedAgentHarness();
    proc.onRequest('session/prompt', () => {
      setTimeout(() => proc.exit(1, null), 0);
    });

    const adapter = new TestAcpCliAdapter(proc, {
      command: process.execPath,
      model: 'grok-4.6',
      workingDirectory: '/tmp',
    });
    await adapter.spawn();

    const failure = await adapter
      .sendMessage({ role: 'user', content: 'implement the plan in docs/plans/example_plan.md' })
      .then(() => null)
      .catch((err: unknown) => err as Error & { partialUsage?: unknown; partialModel?: unknown });

    expect(failure).not.toBeNull();
    expect(failure!.partialUsage).toBeUndefined();
    expect(failure!.partialModel).toBeUndefined();
  });

  it('counts only tool activity as material when the agent produced no text', async () => {
    const proc = createInitializedAgentHarness();
    proc.onRequest('session/prompt', (message) => {
      proc.notify('session/update', {
        sessionId: 'sess-acp-1',
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'tool-1',
          title: 'Read docs/plans/example_plan.md',
          status: 'in_progress',
        },
      });
      proc.respondError(message.id, -32003, 'Prompt timed out');
    });

    const adapter = new TestAcpCliAdapter(proc, {
      command: process.execPath,
      model: 'grok-4.6',
      workingDirectory: '/tmp',
    });
    await adapter.spawn();

    const failure = await adapter
      .sendMessage({ role: 'user', content: 'implement the plan in docs/plans/example_plan.md' })
      .then(() => null)
      .catch((err: unknown) => err as Error & {
        partialUsage?: { totalTokens?: number; isEstimated?: boolean };
      });

    expect(failure).not.toBeNull();
    expect(failure!.partialUsage?.totalTokens).toBeGreaterThan(0);
    expect(failure!.partialUsage?.isEstimated).toBe(true);

    proc.exit();
  });
});

describe('AcpCliAdapter agent-exit rejection (plan 2026-09-26)', () => {
  it('defers to exit recovery: a pending prompt rejected by agent exit emits no error or error status', async () => {
    const proc = createInitializedAgentHarness();
    proc.onRequest('session/prompt', () => {
      /* keep the turn in flight until the process dies */
    });

    const adapter = new TestAcpCliAdapter(proc, {
      command: process.execPath,
      workingDirectory: '/tmp',
      promptTimeoutMs: 60_000,
    });
    await adapter.spawn();

    const statusEvents: string[] = [];
    adapter.on('status', (status: string) => statusEvents.push(status));
    const errorEvents: Error[] = [];
    adapter.on('error', (err: Error) => errorEvents.push(err));
    const outputs: { type: string }[] = [];
    adapter.on('output', (message: { type: string }) => outputs.push(message));

    const pending = adapter.sendInput('work');
    await proc.waitForMessage((message) =>
      'method' in message && message.method === 'session/prompt',
    );
    proc.stderr.write(' Exiting… ');
    // PassThrough delivers 'data' asynchronously — let it land before exit.
    await new Promise((resolve) => setTimeout(resolve, 0));
    proc.exit(0, null);

    // Swallowed, not rejected: the exit event owns the recovery decision.
    await expect(pending).resolves.toBeUndefined();
    expect(errorEvents).toHaveLength(0);
    expect(statusEvents).not.toContain('error');
    expect(outputs.filter((m) => m.type === 'error')).toHaveLength(0);
    expect(adapter.getStderrTail()).toContain('Exiting');
  });

  it('returns to idle when the agent fails the turn because a tool permission was refused', async () => {
    // Incident 16 Nov 2026: Harness refused a repeated MiMo tool call (doom_loop),
    // OpenCode failed the whole prompt with this text, and the session was marked
    // broken and its process killed, although the agent and its conversation were fine.
    const proc = createInitializedAgentHarness();
    proc.onRequest('session/prompt', (message) => {
      proc.respondError(message.id, -32603, 'Internal error: The user rejected permission to use this specific tool call.');
    });

    const adapter = new TestAcpCliAdapter(proc, {
      command: process.execPath,
      workingDirectory: '/tmp',
      promptTimeoutMs: 60_000,
    });
    await adapter.spawn();

    const statusEvents: string[] = [];
    adapter.on('status', (status: string) => statusEvents.push(status));
    const errorEvents: Error[] = [];
    adapter.on('error', (err: Error) => errorEvents.push(err));
    const outputs: { type: string; content: string }[] = [];
    adapter.on('output', (message: { type: string; content: string }) => outputs.push(message));

    await adapter.sendInput('work');

    expect(statusEvents).toEqual(['busy', 'idle']);
    expect(errorEvents).toHaveLength(1);
    expect(isRecoverableAcpPromptTurnError(errorEvents[0].message)).toBe(true);
    // Resending the same request is refused again, so the turn must not say "try again".
    expect((errorEvents[0] as NodeJS.ErrnoException).code).toBe('permission-refused');
    const shown = outputs.filter((message) => message.type === 'error').map((message) => message.content).join(' ');
    expect(shown).toContain('a tool call was refused');
    expect(shown).not.toContain('try again');

    proc.exit();
  });

  it('returns to idle, not error, when the provider refuses a prompt as too long (LT-1407)', async () => {
    // Settling `error` first made the instance revoke the overflow recovery that must compact and resend.
    const proc = createInitializedAgentHarness();
    proc.onRequest('session/prompt', (message) => {
      proc.respondError(message.id, -32603, 'Prompt is too long: 250000 tokens exceeds the maximum of 200000 tokens');
    });

    const adapter = new TestAcpCliAdapter(proc, { command: process.execPath, workingDirectory: '/tmp', promptTimeoutMs: 60_000 });
    await adapter.spawn();

    const statusEvents: string[] = [];
    adapter.on('status', (status: string) => statusEvents.push(status));
    const errorEvents: Error[] = [];
    adapter.on('error', (err: Error) => errorEvents.push(err));

    await adapter.sendInput('work');

    expect(statusEvents).toEqual(['busy', 'idle']);
    expect(errorEvents).toHaveLength(1);
    expect(errorEvents[0].message).toContain('Prompt is too long');

    proc.exit();
  });

  it('still surfaces non-exit turn failures as an error status and error event', async () => {
    const proc = createInitializedAgentHarness();
    proc.onRequest('session/prompt', (message) => {
      proc.respondError(message.id, -32000, 'model exploded');
    });

    const adapter = new TestAcpCliAdapter(proc, {
      command: process.execPath,
      workingDirectory: '/tmp',
      promptTimeoutMs: 60_000,
    });
    await adapter.spawn();

    const statusEvents: string[] = [];
    adapter.on('status', (status: string) => statusEvents.push(status));
    const errorEvents: Error[] = [];
    adapter.on('error', (err: Error) => errorEvents.push(err));

    await adapter.sendInput('work');

    expect(statusEvents).toContain('error');
    expect(errorEvents).toHaveLength(1);
    expect(errorEvents[0].message).toContain('model exploded');

    proc.exit();
  });
});
